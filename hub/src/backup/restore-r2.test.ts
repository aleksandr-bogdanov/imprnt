import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { asJob, startJob, stopAsked } from "../chat/jobs.ts";
import { chatOf } from "../chat/lifecycle.ts";
import { eraseAndRecord } from "../chat/tombstone.ts";
import { ADMIN_LOGIN, machineLogin } from "../home.ts";
import { ensureLogin, grantLogin } from "../install.ts";
import { connect } from "../store/postgres.ts";
import { syncRun } from "../sync/run.ts";
import { ZONE } from "../sync/test-sync.ts";
import { copyNow } from "./copy.ts";
import { readRecovery } from "./keys.ts";
import { restoreWhole } from "./restore.ts";
import { backupRig, pausing } from "./test-backup.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);
async function until(check: () => boolean): Promise<void> {
  for (let n = 0; n < 2000 && !check(); n++) await Bun.sleep(10);
  expect(check()).toBe(true);
}

releaseTest("[BK16][BK17] main recovery closes added-machine admission, waits for its stopper and fences old and new connections through deletion cleanup", async () => {
  const r = await backupRig();
  const person = await r.person("Mara Lind", "4242", true);
  await syncRun(r.main);
  const chat = await r.h.chat(person, "discord", "attic-chat");
  await r.added("attic");
  const login = machineLogin("attic");
  const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  await ensureLogin(r.h.t.home, admin, login);
  await grantLogin(admin, login);
  await r.h.sql`update machines set login = ${login} where machine = 'attic'`;
  await r.h.sql`update chats set machine = 'attic' where id = ${chat.id}`;
  const returningMain = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  const remote = connect(r.h.t.home, login, undefined, 1);
  try {
    const pid = Number((await remote`select pg_backend_pid() as pid`)[0].pid);
    setting(r.h, { backupFull: "off" });
    await copyNow(r.deps);
    await eraseAndRecord(r.h.sql, (await chatOf(r.h.sql, chat.id))!, r.h.t.clock.now());
    const note = join(r.vault(person), "wiki/people/mara-lind.md");
    rmSync(note);
    rmSync(join(r.vault(person), ZONE), { recursive: true });
    const job = { chat: null, machine: "attic", kind: "sync", label: "Sync", at: r.h.t.clock.now() };
    let stopped = false;
    expect(await startJob(remote, job, async () => { stopped = true; })).not.toBeNull();
    const duringStop: unknown[] = [];
    const services = { ...r.h.t.services, async stop(part: "repair" | "chats" | "board" | "database") {
      await r.h.t.services.stop(part);
      if (part === "board") duringStop.push(await asJob(remote, job, new AbortController(), async () => "admitted during shutdown", () => r.h.t.clock.now()));
    } };
    const whole = { ...r.deps, machine: null, recovery: readRecovery(r.h.t.home)!, address: "127.0.0.1", services };
    expect(await restoreWhole(whole)).toMatchObject({ ok: false, step: line("restoreStepStop") });
    expect(duringStop).toEqual([null]);
    expect(existsSync(note)).toBe(false);
    expect(stopped).toBe(false);
    let ran = false;
    expect(await asJob(remote, job, new AbortController(), async () => { ran = true; }, () => r.h.t.clock.now())).toBeNull();
    expect(ran).toBe(false);
    const stopping: Promise<unknown>[] = [];
    await stopAsked(remote, "attic", () => r.h.t.clock.now(), async () => {}, (p) => { stopping.push(p); });
    await Promise.all(stopping);
    expect(stopped).toBe(true);
    const extraction = pausing(r.h.t, "restic", "restore");
    // Clone the shared copy after database replacement and login recreation, before deletion cleanup.
    const copies = pausing(r.h.t, "git", "clone");
    await r.h.sql.close({ timeout: 0 });
    const restoring = restoreWhole(whole);
    const refusedConnection = async () => {
      const fresh = connect(r.h.t.home, login, undefined, 1);
      try { let refused = false; try { await fresh`select 1`; } catch { refused = true; } expect(refused).toBe(true); } finally { await fresh.close({ timeout: 0 }); }
    };
    try {
      await until(extraction.reached);
      expect((await admin`select 1 from pg_stat_activity where pid = ${pid}`).length).toBe(0);
      expect(await asJob(admin, job, new AbortController(), async () => { ran = true; }, () => r.h.t.clock.now())).toBeNull();
      await refusedConnection();
      extraction.go();
      await until(copies.reached);
      expect((await admin`select closed from machines where machine = 'attic'`)[0].closed).toBe(false);
      expect((await admin`select id from chats where id = ${chat.id}`).length).toBe(1);
      await refusedConnection();
    } finally { extraction.go(); copies.go(); await restoring; }
    expect(await restoring).toMatchObject({ ok: true });
    expect(duringStop).toEqual([null, null]);
    // The fence must not be mistaken for a bad password and rotate the main machine's credentials.
    expect((await returningMain`select id from chats where id = ${chat.id}`).length).toBe(0);
    const fresh = connect(r.h.t.home, login, undefined, 1);
    try {
      expect((await fresh`select id from chats where id = ${chat.id}`).length).toBe(0);
      expect(await asJob(fresh, job, new AbortController(), async () => "resumed", () => r.h.t.clock.now())).toEqual({ done: "resumed" });
    } finally { await fresh.close({ timeout: 0 }); }
  } finally { await returningMain.close({ timeout: 0 }); await remote.close({ timeout: 0 }); await admin.close({ timeout: 0 }); }
}, 120_000);

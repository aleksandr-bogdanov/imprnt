import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { household, until } from "../chat/test-lifecycle.ts";
import { personFolder, vaultPath } from "../home.ts";
import { syncedCopies } from "./copies.ts";
import { commit, put, sh, syncRig, ZONE } from "./test-sync.ts";
import { syncRun } from "./run.ts";
import { syncTick } from "./loop.ts";
import { retire } from "../machines/retire.ts";

afterEach(doneAll, 60_000);

test("[SY23][SY08] each note counts once while files keep failing and the last successful sync stays put", async () => {
  const r = await syncRig();
  const vault = r.vault(await r.person("Mara Lind", "111"));
  const lastGood = r.main.clock.now();
  expect((await syncRun(r.main)).copies[0]?.state).toBe("ok");
  r.h.t.clock.advance(1000);
  rmSync(join(r.h.t.bin, "git-annex"));
  put(vault, "files/scan.pdf", "scan");
  commit(vault, "wiki/life/plans.md", "# Plans\n");
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonFiles" }, sent: 1 });
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "failed", sent: 0 });
  commit(vault, "wiki/life/trip.md", "# Trip\n");
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "failed", sent: 1 });
  expect((await r.h.sql`select last_ok_at from sync_copies where machine = ${r.main.machine}`)[0].last_ok_at).toEqual(lastGood);
});

test("[SY21][SY14] a file still goes in the same round when a vault writer holds the lock briefly", async () => {
  const r = await syncRig();
  const vault = r.vault(await r.person("Mara Lind", "111"));
  mkdirSync(join(vault, "files"));
  expect((await syncRun(r.main)).copies[0]?.state).toBe("ok");
  put(vault, "files/scan.pdf", "scan");
  const lock = join(vault, ".git", "imprnt.lock");
  writeFileSync(lock, String(process.pid));
  const run = syncRun(r.main);
  await Bun.sleep(2000);
  rmSync(lock);
  expect((await run).copies[0]).toMatchObject({ state: "ok", sent: 1, unsent: false });
  expect(await r.h.sql`select 1 from warnings where kind = 'sync-failed'`).toHaveLength(0);
});

test("[PC30][CT17] a pre-turn Git lookup ends when its turn is stopped", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const vault = join(personFolder(h.t.home, mara.id), "vault");
  mkdirSync(vault, { recursive: true }); sh(vault, "init", "-q");
  const marker = join(h.t.root, "git-started");
  const git = join(h.t.bin, "git");
  rmSync(git);
  writeFileSync(git, `#!${process.execPath}\nimport {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(marker)}, String(process.pid)); await new Promise(() => {});`);
  chmodSync(git, 0o755);
  h.discord.say(chat.place, "111", "Hello");
  expect(await until(h, () => existsSync(marker))).toBe(true);
  const { readFileSync } = await import("node:fs");
  const pid = Number(readFileSync(marker, "utf8"));
  const stop = () => { try { process.kill(-pid, "SIGKILL"); } catch {} };
  onDone(async () => stop());
  const stopping = h.stop();
  try { expect(await Promise.race([stopping.then(() => true), Bun.sleep(2000).then(() => false)])).toBe(true); }
  finally { stop(); await stopping; }
  expect(h.t.engines.calls()).toEqual([]);
}, 120_000);

releaseTest("[SY21][IH30] files with no proven remote copy prevent a safe sync result and retirement even after every note was sent", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true);
  await syncRun(r.main);
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const v = vaultPath(attic.t.home, mara);
  // The main machine cannot accept annex content; neither loose files nor an existing files repository are safe.
  rmSync(join(r.h.t.bin, "git-annex"));
  put(v, "files/scan.pdf", "private scan");
  put(v, `${ZONE}/_files/plan.png`, "shared plan");
  sh(`${v}/${ZONE}/_files`, "init", "-q");
  const run = await syncRun(attic.deps);
  expect(run.copies.map((c) => [c.state, c.reason?.key, c.unsent])).toEqual([
    ["failed", "syncReasonFiles", null], ["failed", "syncReasonFiles", null],
  ]);
  const retiring = retire({ home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock,
    vaultCopies: syncedCopies(r.h.t.home, r.h.t.programs, r.h.t.clock, r.h.sql), goneAfterDays: 7 }, "attic", "retired", r.h.t.clock.now());
  for (let i = 0; i < 200 && !(await r.h.sql`select 1 from sync_requests where machine = 'attic' and done_at is null`).length; i++) await Bun.sleep(10);
  await syncTick(attic.deps, { lastFull: null });
  r.h.t.clock.advance(1000);
  expect(await retiring).toMatchObject({ ok: false });
  expect((await r.h.sql`select state from machines where machine = 'attic'`)[0].state).toBe("joined");
  expect((await r.h.sql`select result from sync_requests where machine = 'attic' and done_at is not null`).every((q: any) => q.result.unsynced > 0 && q.result.failed.length > 0)).toBe(true);
}, 120_000);


releaseTest("[SY18][SY21] an attachment warning still lets earlier shared copies receive later notes in one round", async () => {
  const r = await syncRig();
  const first = await r.person("Mara Lind", "111", true);
  const second = await r.person("Ivo Reed", "222", true);
  await syncRun(r.main);
  const a = join(r.vault(first), ZONE), b = join(r.vault(second), ZONE);
  put(a, "_files/plan.png", "only binary copy");
  rmSync(join(r.h.t.bin, "git-annex"));
  commit(b, "house/new.md", "A later shared note\n");
  const result = await syncRun(r.main);
  expect(readFileSync(join(a, "house/new.md"), "utf8")).toBe("A later shared note\n");
  expect(result.copies.find((c) => c.copy === `zone:${first}`)).toMatchObject({ state: "failed", reason: { key: "syncReasonFiles" }, unsent: null });
}, 120_000);

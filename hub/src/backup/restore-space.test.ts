import { machineHeaders } from "../machines/request.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { asJob, startJob } from "../chat/jobs.ts";
import { chatOf } from "../chat/lifecycle.ts";
import { eraseAndRecord } from "../chat/tombstone.ts";
import { syncRun } from "../sync/run.ts";
import { ZONE } from "../sync/test-sync.ts";
import { ADMIN_LOGIN, DATABASE_NAME, machineLogin, homeAt } from "../home.ts";
import { keyOf } from "../machines/joined.ts";
import { applyVerifier, scramVerifier } from "../machines/verifier.ts";
import { setAccess } from "../machines/join.ts";
import { grantLogin, writePassword } from "../install.ts";
import { backupTick } from "./loop.ts";
import { RESTORE_LOCK } from "./keep.ts";
import { connect } from "../store/postgres.ts";
import type { Part } from "../services.ts";
import { copyNow } from "./copy.ts";
import { configText, keyFile, parseRecovery, readRecovery, recoveryFile, recoveryText, writeKeys, writeRecovery } from "./keys.ts";
import { rcloneConfig } from "./programs.ts";
import { restoreWhole, type FreeSpace } from "./restore.ts";
import { backupRig, failingOn, filesUnder, type BackupRig } from "./test-backup.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);
const SLOW = 240_000;

for (const state of ["configured", "absent"] as const) releaseTest(`[BK34][X09] late space refusal restores ${state} backup settings before restarting writers`, async () => {
  const { r, person, running, stops } = await rig({ job: false });
  const home = r.h.t.home;
  const dest = join(r.h.t.root, "recovery-destination");
  cpSync(r.dest, dest, { recursive: true });
  const rec = parseRecovery(readRecovery(home)!)!;
  const recovery = recoveryText({ ...rec, config: `[testdest]\ntype = alias\nremote = recovery-root:\n\n[recovery-root]\ntype = alias\nremote = ${dest}\n` });
  const files = [rcloneConfig(home), keyFile(home, "notes"), keyFile(home, "chats"), recoveryFile(home)];
  if (state === "configured") {
    // The current household uses different keys too; recovery must not leave those behind on refusal.
    writeKeys(home, { notes: "CURRENTNOTESKEY", chats: "CURRENTCHATSKEY" });
    await writeRecovery(home, r.h.sql);
  } else {
    await r.h.t.services.stop("database");
    for (const p of [home.database, home.passwords]) rmSync(p, { recursive: true, force: true });
    for (const p of files) rmSync(p);
  }
  const settings = () => files.map((p) => existsSync(p) ? { bytes: readFileSync(p), mode: statSync(p).mode & 0o777 } : null);
  const before = settings();
  const originalCopies = filesUnder(r.dest);
  const recoveryCopies = filesUnder(dest);
  const note = join(r.vault(person), "wiki/people/mara-lind.md");
  rmSync(note);
  const starts: Part[] = [];
  const result = await restoreWhole({ ...r.deps, machine: null, recovery, address: "127.0.0.1",
    freeSpace: (dir) => dir === home.root ? 0 : Number.MAX_SAFE_INTEGER,
    services: { ...r.h.t.services,
      async running(part) { return part === "database" ? r.h.t.services.running(part) : running.has(part); },
      async stop(part) { stops.push(part); running.delete(part); await r.h.t.services.stop(part); },
      async start(part) {
        if (part === "database") return r.h.t.services.start(part);
        // Check before any writer is let back in, not only after restoreWhole returns.
        expect(settings()).toEqual(before);
        starts.push(part); running.add(part); return "started";
      },
    },
  });
  expect(result).toMatchObject({ ok: false, step: line("restoreStepFiles") });
  if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
  expect(settings()).toEqual(before);
  expect(starts).toEqual(["board", "chats", "repair"]);
  expect(stops).toEqual(["repair", "chats", "board"]);
  expect(existsSync(note)).toBe(false);
  expect(readdirSync(join(home.root, "backup/tmp"))).toEqual([]);
  if (state === "configured") {
    r.h.t.clock.advance(86_400_000);
    expect(await copyNow(r.deps, { manual: true })).toMatchObject({ full: "ok" });
    expect(filesUnder(r.dest).length).toBeGreaterThan(originalCopies.length);
    expect(filesUnder(dest)).toEqual(recoveryCopies);
    expect(await store(r)).toMatchObject({ limit: -1, writes: true });
  } else expect(existsSync(join(home.data, "PG_VERSION"))).toBe(false);
}, SLOW);

for (const kind of ["daily", "full"] as const) releaseTest(`[BK16][BK34] preflight uses the recovery destination's ${kind} copy when the live remote name points elsewhere`, async () => {
  const r = await backupRig();
  const person = await r.person("Mara Lind", "4242");
  setting(r.h, { backupDaily: kind === "daily" ? "on" : "off", backupFull: kind === "full" ? "on" : "off" });
  expect(await copyNow(r.deps)).toMatchObject({ [kind]: "ok" });
  const dest = join(r.h.t.root, "recovery-destination");
  cpSync(r.dest, dest, { recursive: true });
  const rec = parseRecovery(readRecovery(r.h.t.home)!)!;
  // The recovery config also needs its alias's dependency. Neither section is installed during preflight.
  const recovery = recoveryText({ ...rec, config: `[testdest]\ntype = alias\nremote = recovery-root:\n\n[recovery-root]\ntype = alias\nremote = ${dest}\n` });
  r.h.t.clock.advance(86_400_000);
  setting(r.h, { backupDaily: kind === "daily" ? "off" : "on", backupFull: kind === "full" ? "off" : "on" });
  expect(await copyNow(r.deps)).toMatchObject({ [kind === "daily" ? "full" : "daily"]: "ok" });
  const note = join(r.vault(person), "wiki/people/mara-lind.md");
  rmSync(note);
  const before = configText(r.h.t.home);
  const stops: Part[] = [];
  const result = await restoreWhole({ ...r.deps, machine: null, recovery, address: "127.0.0.1",
    services: { ...r.h.t.services, async stop(part) { stops.push(part); await r.h.t.services.stop(part); } },
    freeSpace: () => { expect(configText(r.h.t.home)).toBe(before); return 0; },
  });
  if (kind === "daily") {
    expect(result).toMatchObject({ ok: true });
    expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  } else {
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
    expect(stops).toEqual([]);
    expect(configText(r.h.t.home)).toBe(before);
    expect(existsSync(note)).toBe(false);
    expect(await store(r)).toMatchObject({ limit: -1, writes: true });
  }
  expect(readdirSync(join(r.h.t.home.root, "backup/tmp"))).toEqual([]);
}, SLOW);

releaseTest("[BK17][CH26][BK34] a space-refused retry preserves an incomplete restore's fence until deletion records apply", async () => {
  const r = await backupRig();
  const person = await r.person("Mara Lind", "4242", true);
  await syncRun(r.main);
  const chat = await r.h.chat(person, "discord", "boiler");
  setting(r.h, { backupDaily: "off" });
  expect(await copyNow(r.deps)).toMatchObject({ full: "ok" });
  await eraseAndRecord(r.h.sql, (await chatOf(r.h.sql, chat.id))!, r.h.t.clock.now());
  rmSync(join(r.vault(person), ZONE), { recursive: true });
  const fail = failingOn(r.h.t, "git", "clone"); fail.fail();
  const whole = { ...r.deps, machine: null, recovery: readRecovery(r.h.t.home)!, address: "127.0.0.1", services: r.h.t.services };
  expect(await restoreWhole(whole)).toMatchObject({ ok: false, step: line("restoreStepShared") });
  const admin = connect(r.h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    expect((await admin`select id from chats where id = ${chat.id}`).length).toBe(1);
    expect((await admin`select chat from tombstones where chat = ${chat.id}`).length).toBe(1);
    expect((await store(r)).limit).toBe(0);
    const login = machineLogin(r.h.t.machine);
    const credentials = async () => ({
      password: readFileSync(join(r.h.t.home.passwords, login)),
      mode: statSync(join(r.h.t.home.passwords, login)).mode & 0o777,
      verifier: (await admin`select * from login_verifiers where login = ${login}`)[0],
      role: (await admin`select * from pg_authid where rolname = ${login}`)[0],
    });
    const before = await credentials();
    const result = await restoreWhole({ ...whole, freeSpace: (dir) => dir === r.h.t.home.root ? 0 : Number.MAX_SAFE_INTEGER });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
    expect(await credentials()).toEqual(before);
    const writer = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
    let ran = false;
    try {
      await asJob(writer, { chat: chat.id, machine: r.h.t.machine, kind: "sync", label: "Sync", at: r.h.t.clock.now() },
        new AbortController(), async () => { ran = true; }, () => r.h.t.clock.now()).catch(() => null);
    } finally { await writer.close({ timeout: 0 }); }
    expect(ran).toBe(false);
    expect(await store(r)).toMatchObject({ limit: 0, writes: false });
    fail.work();
    expect(await restoreWhole(whole)).toMatchObject({ ok: true });
    expect((await admin`select id from chats where id = ${chat.id}`).length).toBe(0);
    expect(await store(r)).toMatchObject({ limit: -1, writes: true });
  } finally { await admin.close({ timeout: 0 }); }
}, SLOW);

/** A main machine with a full copy, its programs running, a retiring machine already closed, and a job running if `job`. */
async function rig(o: { job: boolean }) {
  const r = await backupRig();
  const person = await r.person("Mara Lind", "4242");
  setting(r.h, { backupDaily: "off" });
  await copyNow(r.deps);
  await r.h.sql`insert into machines (machine, name, kind, state, asked_at, closed) values ('attic', 'attic', 'added', 'retiring', now(), true)`;
  if (o.job) expect(await startJob(r.h.sql, { chat: null, machine: r.h.t.machine, kind: "sync", label: "Sync", at: r.h.t.clock.now() }, () => {})).not.toBeNull();
  // The repair, the chats and the Board run; a restore that stops one and starts it is seen through the seam.
  const running = new Set<Part>(["repair", "chats", "board"]);
  const stops: Part[] = [];
  const services = {
    ...r.h.t.services,
    async stop(part: Part) { stops.push(part); running.delete(part); if (part === "database") await r.h.t.services.stop(part); },
    async running(part: Part) { return part === "database" ? r.h.t.services.running(part) : running.has(part); },
    async start(part: Part) { if (part === "database") return r.h.t.services.start(part); running.add(part); return "started" as const; },
  };
  const whole = (freeSpace: FreeSpace) => restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery: readRecovery(r.h.t.home)!, services, address: "127.0.0.1", freeSpace });
  return { r, person, running, stops, whole };
}

/** The store as a writer finds it: its fence, its machines' gates, and whether a writer's own login gets in. */
async function store(r: BackupRig) {
  const admin = connect(r.h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  const writer = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  try {
    const limit = Number((await admin`select datconnlimit from pg_database where datname = ${DATABASE_NAME}`)[0].datconnlimit);
    const closed = Object.fromEntries((await admin`select machine, closed from machines order by machine` as { machine: string; closed: boolean }[]).map((m) => [m.machine, m.closed]));
    const jobs = (await admin`select stop_asked from jobs where stopped_at is null` as { stop_asked: boolean }[]).map((j) => j.stop_asked);
    let writes = true;
    try { await writer`select 1`; } catch { writes = false; }
    return { limit, closed, jobs, writes };
  } finally { await admin.close({ timeout: 0 }); await writer.close({ timeout: 0 }); }
}

test("[BK34] a whole restore whose full copy has no room refuses in one line before it stops or fences anything", async () => {
  const { r, running, stops, whole } = await rig({ job: true });
  const result = await whole(() => 0);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
  expect(stops).toEqual([]);
  expect([...running].sort()).toEqual(["board", "chats", "repair"]);
  expect(await store(r)).toEqual({ limit: -1, closed: { attic: true, [r.h.t.machine]: false }, jobs: [false], writes: true });
}, SLOW);

test("[BK34] a whole restore refused for space only after its pick opens the store and starts the programs it stopped", async () => {
  const { r, person, running, stops, whole } = await rig({ job: false });
  // What the run writes is known only once it is read: the note is gone here, and the home has no room for it.
  rmSync(join(r.vault(person), "wiki/people/mara-lind.md"));
  const result = await whole((dir) => (dir === r.h.t.home.root ? 0 : Number.MAX_SAFE_INTEGER));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
  expect(stops).toEqual(["repair", "chats", "board"]);
  expect([...running].sort()).toEqual(["board", "chats", "repair"]);
  // The machine it closed opens again; the retiring one stays closed.
  expect(await store(r)).toEqual({ limit: -1, closed: { attic: true, [r.h.t.machine]: false }, jobs: [], writes: true });
}, SLOW);

test("[BK34] a whole restore of a lost store refused for space after its pick starts the programs it stopped", async () => {
  const { r, person, running, stops, whole } = await rig({ job: false });
  await r.h.t.services.stop("database");
  for (const p of [r.h.t.home.database, r.h.t.home.passwords]) rmSync(p, { recursive: true, force: true });
  rmSync(join(r.vault(person), "wiki/people/mara-lind.md"));
  const result = await whole((dir) => (dir === r.h.t.home.root ? 0 : Number.MAX_SAFE_INTEGER));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
  expect(stops).toEqual(["repair", "chats", "board"]);
  expect([...running].sort()).toEqual(["board", "chats", "repair"]);
  // No store was made: the pick comes first where the store is lost.
  expect(existsSync(join(r.h.t.home.data, "PG_VERSION"))).toBe(false);
}, SLOW);

for (const where of ["scratch", "home"] as const) test(`[BK34] a ${where}-space refusal returns a surviving stopped database to stopped`, async () => {
  const { r, person, running, stops, whole } = await rig({ job: false });
  const admin = connect(r.h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try { await admin.unsafe(`alter database ${DATABASE_NAME} connection limit 7`); } finally { await admin.close(); }
  await r.h.t.services.stop("database");
  const note = join(r.vault(person), "wiki/people/mara-lind.md");
  rmSync(note);
  const result = await whole((dir) => where === "scratch" || dir === r.h.t.home.root ? 0 : Number.MAX_SAFE_INTEGER);
  expect(result).toMatchObject({ ok: false });
  if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
  expect(await r.h.t.services.running("database")).toBe(false);
  expect(stops).toEqual(["repair", "chats", "board", "database"]);
  expect([...running].sort()).toEqual(["board", "chats", "repair"]);
  expect(existsSync(note)).toBe(false);
  // The surviving store is intact when the owner starts it again, including its finite connection limit.
  await r.h.t.services.start("database");
  expect(await store(r)).toEqual({ limit: 7, closed: { attic: true, [r.h.t.machine]: false }, jobs: [], writes: true });
  // A successful restore from the same stopped state deliberately starts the recovered machine.
  await r.h.t.services.stop("database");
  expect(await whole(() => Number.MAX_SAFE_INTEGER)).toMatchObject({ ok: true });
  expect(await r.h.t.services.running("database")).toBe(true);
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
}, SLOW);

for (const state of ["fresh", "existing"] as const) for (const where of ["scratch", "home"] as const)
test(`[BK34][BK33] a ${where}-space refusal in the ${state} added-machine home preserves both machines' credentials`, async () => {
  const r = await backupRig({ listen: "127.0.0.1" });
  await r.h.sql`update machines set address = '127.0.0.1' where kind = 'main'`;
  setting(r.h, { backupDaily: "off" });
  const attic = await r.addedBackup("attic");
  const login = machineLogin("attic");
  const admin = connect(r.h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    const password = writePassword(attic.t.home, login);
    // A surviving delivery copy on main must not be forgotten by a refused rejoin either.
    writePassword(r.h.t.home, login, password);
    await applyVerifier(admin, login, scramVerifier(password));
    await grantLogin(admin, login);
    await setAccess(r.h.t.home, admin, login, "127.0.0.1", true);
    await r.h.sql`update machines set login = ${login}, address = '127.0.0.1' where machine = 'attic'`;
    await backupTick(attic.deps, { lastProbe: 0 });
    mkdirSync(join(attic.t.home.files, "9"), { recursive: true });
    writeFileSync(join(attic.t.home.files, "9", "note.txt"), "an archived attachment\n");
    expect(await copyNow(attic.deps)).toMatchObject({ full: "ok" });
    await writeRecovery(r.h.t.home, r.h.sql);
    const recovery = readRecovery(r.h.t.home)!;
    const home = state === "fresh" ? homeAt(join(attic.t.root, "replacement")) : attic.t.home;
    mkdirSync(home.root, { recursive: true });
    if (state === "existing") rmSync(join(home.files, "9", "note.txt"));
    const paths = [join(home.root, "key"), join(home.root, "household.json"), join(home.passwords, login),
      rcloneConfig(home), keyFile(home, "notes"), keyFile(home, "chats")];
    const local = () => paths.map((p) => existsSync(p) ? { bytes: readFileSync(p), mode: statSync(p).mode & 0o777 } : null);
    const remote = async () => ({
      machine: (await admin`select * from machines where machine = 'attic'`)[0],
      verifier: (await admin`select * from login_verifiers where login = ${login}`)[0],
      role: (await admin`select * from pg_authid where rolname = ${login}`)[0],
      access: readFileSync(join(r.h.t.home.data, "pg_hba.conf")),
      password: existsSync(join(r.h.t.home.passwords, login)) ? readFileSync(join(r.h.t.home.passwords, login)) : null,
    });
    const authenticates = async () => {
      const response = await fetch(`http://127.0.0.1:${r.board.port}/backup/keys`, {
        method: "POST", headers: machineHeaders({ machine: "attic", key: keyOf(attic.t.home) }),
        body: JSON.stringify({ machine: "attic", key: keyOf(attic.t.home) }),
      });
      const status = response.status;
      await response.text();
      const sql = connect(attic.t.home, login, undefined, 1);
      let database = false;
      try { database = (await sql`select 1 as n`)[0].n === 1; } catch {} finally { await sql.close({ timeout: 0 }); }
      return { status, database };
    };
    expect(await authenticates()).toEqual({ status: 200, database: true });
    const denied = await fetch(`http://127.0.0.1:${r.board.port}/backup/reading`, {
      method: "POST", headers: machineHeaders({ machine: "attic", proof: "not the recovery proof" }),
      body: JSON.stringify({ machine: "attic", proof: "not the recovery proof" }),
    });
    expect(denied.status).toBe(404);
    await denied.text();
    const before = { local: local(), remote: await remote() };
    const running = new Set<Part>(["repair", "chats"]);
    const starts: Part[] = [];
    let checked = false;
    const result = await restoreWhole({ home, programs: attic.t.programs, machine: "attic", clock: r.h.t.clock,
      recovery, address: "127.0.0.1", services: { ...attic.t.services,
        async running(part) { return running.has(part); },
        async stop(part) { running.delete(part); },
        async start(part) { starts.push(part); running.add(part); return "started"; },
      },
      freeSpace: async (dir) => {
        if (where === "scratch" || dir === home.root) {
          checked = true;
          // Even a fresh home reads under the household lock before it replaces any credentials.
          const held = (await admin`select pg_try_advisory_lock(${RESTORE_LOCK}) as held`)[0].held;
          if (held) await admin`select pg_advisory_unlock(${RESTORE_LOCK})`;
          expect(held).toBe(false);
          return 0;
        }
        return Number.MAX_SAFE_INTEGER;
      },
    });
    expect(checked).toBe(true);
    expect(result).toMatchObject({ ok: false, step: line("restoreStepFiles") });
    if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
    expect(await authenticates()).toEqual({ status: 200, database: true });
    expect({ local: local(), remote: await remote() }).toEqual(before);
    expect([...running].sort()).toEqual(["chats", "repair"]);
    expect(starts).toEqual(where === "scratch" ? [] : ["chats", "repair"]);
    expect(existsSync(join(home.files, "9", "note.txt"))).toBe(false);
    // The streamed lock also ends on refusal; removal must not stay held by a departed reader.
    let released = false;
    for (let n = 0; n < 100 && !released; n++) {
      released = (await admin`select pg_try_advisory_lock(${RESTORE_LOCK}) as held`)[0].held;
      if (!released) await Bun.sleep(20);
    }
    if (released) await admin`select pg_advisory_unlock(${RESTORE_LOCK})`;
    expect(released).toBe(true);
    if (state === "fresh" && where === "home") {
      // A retry still skips a newer copy the household already found bad before taking its new identity.
      r.h.t.clock.advance(86_400_000);
      writeFileSync(join(attic.t.home.files, "9", "note.txt"), "a later copy found bad\n");
      expect(await copyNow(attic.deps, { manual: true })).toMatchObject({ full: "ok" });
      await admin`update backup_copies set bad = true where machine = 'attic' and made_at = ${r.h.t.clock.now()}`;
      expect(await restoreWhole({ home, programs: attic.t.programs, machine: "attic", clock: r.h.t.clock,
        recovery, address: "127.0.0.1", services: attic.t.services,
      })).toMatchObject({ ok: true });
      expect(readFileSync(join(home.files, "9", "note.txt"), "utf8")).toBe("an archived attachment\n");
      const restored = connect(home, login, undefined, 1);
      try { expect((await restored`select 1 as n`)[0].n).toBe(1); } finally { await restored.close({ timeout: 0 }); }
      expect(await authenticates()).toEqual({ status: 404, database: false });
    }
  } finally { await admin.close({ timeout: 0 }); }
}, SLOW);

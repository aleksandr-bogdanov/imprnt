import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { syncRun } from "../sync/run.ts";
import { ZONE, sh } from "../sync/test-sync.ts";
import { backupRig, failingOn, pausing, snapshotsAt, type BackupRig } from "./test-backup.ts";
import { copyNow, ownConnection } from "./copy.ts";
import { checkArchives, goodRuns, removeOld } from "./keep.ts";
import { filesIn, restoreFile, restoreWhole } from "./restore.ts";
import { backupTick } from "./loop.ts";
import { readRecovery } from "./keys.ts";
import { lineLike } from "../test-lines.ts";

const SLOW = 240_000;
const DAY = 86_400_000;
const CLOSE = { connection: "close" };
afterEach(doneAll);
async function person(r: BackupRig, shared = false) {
  const id = await r.person("Mara Lind", "4242", shared);
  if (shared) {
    const synced = await syncRun(r.main);
    expect(synced.copies.filter((c) => c.state === "failed")).toEqual([]);
    expect(existsSync(join(r.h.t.home.root, "zone.git", "HEAD"))).toBe(true);
  }
  return { id, vault: r.vault(id), note: join(r.vault(id), "wiki/people/mara-lind.md") };
}
async function copyId(r: BackupRig, kind = "daily") {
  return Number((await r.h.sql`select id from backup_copies where kind = ${kind} and archive = 'notes' order by id desc limit 1`)[0].id);
}
const whole = (r: BackupRig) => restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery: readRecovery(r.h.t.home)!, services: r.h.t.services, address: "127.0.0.1" });
const attempt = (html: string) => html.match(/name="attempt" value="([^"]+)"/)?.[1] ?? "";

releaseTest("[BK26][BK12][BK15] a failed archive check excludes later uploads from the picker and retention until a passing check", async () => {
  const r = await backupRig(); await person(r);
  setting(r.h, { backupFull: "off", backupDailyKeep: 1 });
  await copyNow(r.deps); await checkArchives(r.deps, true);
  const fail = failingOn(r.h.t, "restic", "check"); fail.fail();
  expect(await checkArchives(r.deps, true)).toBe(false);
  r.h.t.clock.advance(DAY); await copyNow(r.deps);
  const id = await copyId(r);
  expect(await goodRuns(r.h.sql, (await r.active()).id, r.h.t.machine, { checked: false })).toEqual([]);
  expect(await filesIn(r.deps, id)).toEqual([]);
  expect((await r.board.get("/backup", CLOSE)).html).not.toContain(`/backup?copy=${id}`);
  await removeOld(r.deps);
  expect(snapshotsAt(r.deps, r.dest, "notes").length).toBe(2);
  fail.work(); await checkArchives(r.deps, true); await removeOld(r.deps);
  expect(snapshotsAt(r.deps, r.dest, "notes").length).toBe(1);
}, SLOW);

test("[BK16][BK26] whole recovery rejects unreadable daily data and tries the older full run", async () => {
  const r = await backupRig(); const { note } = await person(r);
  setting(r.h, { backupDaily: "off" }); await copyNow(r.deps);
  setting(r.h, { backupDaily: "on", backupFull: "off" });
  r.h.t.clock.advance(DAY); writeFileSync(note, "new daily only\n"); await copyNow(r.deps);
  const daily = await copyId(r);
  const fail = failingOn(r.h.t, "restic", "--read-data"); fail.fail();
  rmSync(note);
  expect(await whole(r)).toMatchObject({ ok: true });
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  const sql = ownConnection(r.deps);
  try { expect((await sql`select bad from backup_copies where id = ${daily}`)[0]?.bad ?? true).toBe(true); }
  finally { await sql.close(); }
}, SLOW);

releaseTest("[BK37] collection saves uncommitted zone edits and a refused save fails the copy", async () => {
  const r = await backupRig(); const { vault } = await person(r, true);
  setting(r.h, { backupFull: "off" });
  const zone = join(vault, ZONE);
  writeFileSync(join(zone, "house/boiler.md"), "not committed or sent\n");
  expect((await copyNow(r.deps)).daily).toBe("ok");
  expect(sh(zone, "show", "HEAD:house/boiler.md")).toBe("not committed or sent\n");
  writeFileSync(join(zone, "house/boiler.md"), "second edit\n");
  failingOn(r.h.t, "git", "commit").fail();
  expect((await copyNow(r.deps)).daily).toBe("failed");
}, SLOW);

test("[BK21][BK26] Retry rereads a bad copy, another restore keeps its failure, and two presses consume one attempt", async () => {
  const r = await backupRig(); const { note } = await person(r);
  const other = join(note, "..", "other.md"); writeFileSync(other, "other\n");
  setting(r.h, { backupFull: "off" }); await copyNow(r.deps); const id = await copyId(r);
  rmSync(note); rmSync(other);
  const fail = failingOn(r.h.t, "restic", "dump"); fail.fail();
  await r.board.post("/backup/restore", { copy: String(id), file: note }, CLOSE);
  const before = await r.board.get("/backup", CLOSE); const retry = attempt(before.html); expect(retry).not.toBe("");
  fail.work();
  // Another copy can succeed without settling this failed action.
  r.h.t.clock.advance(DAY); writeFileSync(other, "other\n"); await copyNow(r.deps); const second = await copyId(r); rmSync(other);
  await r.board.post("/backup/restore", { copy: String(second), file: other }, CLOSE);
  expect(attempt((await r.board.get("/backup", CLOSE)).html)).toBe(retry);
  const form = { machine: r.h.t.machine, work: "restore", attempt: retry };
  await Promise.all([r.board.post("/backup/retry", form, CLOSE), r.board.post("/backup/retry", form, CLOSE)]);
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  expect(readdirSync(join(note, "..")).filter((n) => n.includes("restored"))).toEqual([]);
  expect((await r.h.sql`select bad from backup_copies where id = ${id}`)[0].bad).toBe(false);
  expect(attempt((await r.board.get("/backup", CLOSE)).html)).toBe("");
}, SLOW);

for (const mode of ["whole machine", "one file"] as const) test(`[BK34] full recovery refuses scratch space before any sealed download (${mode})`, async () => {
  // Each recovery has its own home.
  const r = await backupRig(); const { note } = await person(r);
  setting(r.h, { backupDaily: "off" }); await copyNow(r.deps);
  const paused = pausing(r.h.t, "rclone", "copyto");
  const reading = mode === "whole machine"
    ? restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery: readRecovery(r.h.t.home)!, services: r.h.t.services, address: "127.0.0.1", freeSpace: () => 0 })
    : restoreFile({ ...r.deps, freeSpace: (dir) => dir === r.h.t.home.root ? Number.MAX_SAFE_INTEGER : 0 }, await copyId(r, "full"), note);
  // Release even a mutant that downloads before checking, then assert it never reached the download.
  const timer = setTimeout(() => paused.go(), 1000);
  try {
    const result = await reading;
    if (typeof result === "string") expect(result).toMatch(lineLike("backupNoSpace"));
    else {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(lineLike("backupNoSpace"));
    }
    expect(paused.reached()).toBe(false);
  } finally { clearTimeout(timer); paused.go(); await reading; }
}, SLOW);

releaseTest("[BK12] retention bounds the online machine while an offline machine keeps its copies", async () => {
  const r = await backupRig(); await person(r);
  setting(r.h, { backupFull: "off", backupDailyKeep: 1 });
  const attic = await r.addedBackup("attic"); await backupTick(attic.deps, { lastProbe: 0 }); await copyNow(attic.deps);
  for (let i = 0; i < 3; i++) { r.h.t.clock.advance(DAY); await backupTick(r.deps, { lastProbe: 0 }); }
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(1);
  expect(snapshotsAt(r.deps, r.dest, "chats", "attic").length).toBe(1);
  expect((await r.h.sql`select 1 from backup_requests where machine = 'attic' and done_at is null`).length).toBeGreaterThan(0);
}, SLOW);

test("[BK08] Back up now with both switches off makes full copies without daily repositories", async () => {
  const r = await backupRig(); await person(r);
  setting(r.h, { backupFull: "off", backupDaily: "off" });
  for (const a of ["notes", "chats"]) rmSync(join(r.dest, "imprnt-hub-backup", a), { recursive: true });
  await r.board.post("/backup/now", {}, CLOSE); await backupTick(r.deps, { lastProbe: 0 });
  expect((await r.h.sql`select archive from backup_copies where kind = 'full' order by archive`).map((c: { archive: string }) => c.archive)).toEqual(["chats", "notes"]);
}, SLOW);

test("[BK27] a failed forced full copy is due tomorrow despite a recent successful full copy", async () => {
  const r = await backupRig(); await person(r); setting(r.h, { backupDaily: "off" });
  await copyNow(r.deps);
  const fail = failingOn(r.h.t, "rclone", "rcat"); fail.fail();
  expect((await copyNow(r.deps, { manual: true })).full).toBe("failed"); fail.work();
  expect((await copyNow(r.deps)).full).toBe("not-due");
  r.h.t.clock.advance(DAY);
  expect((await copyNow(r.deps)).full).toBe("ok");
}, SLOW);

test("[BK15] two picker reads have exclusive scratch folders and both finish", async () => {
  const r = await backupRig(); const { note } = await person(r);
  setting(r.h, { backupFull: "off" }); await copyNow(r.deps); const id = await copyId(r);
  const paused = pausing(r.h.t, "restic", "ls");
  const reads = [filesIn(r.deps, id), filesIn(r.deps, id)];
  const all = Promise.allSettled(reads);
  try {
    for (let i = 0; i < 200 && readdirSync(join(r.h.t.home.root, "backup/tmp")).filter((n) => n.startsWith("list-")).length < 2; i++) await Bun.sleep(10);
    expect(readdirSync(join(r.h.t.home.root, "backup/tmp")).filter((n) => n.startsWith("list-")).length).toBe(2);
  } finally { paused.go(); await all; }
  for (const result of await all) { expect(result.status).toBe("fulfilled"); if (result.status === "fulfilled") expect(result.value).toContain(note); }
}, SLOW);

releaseTest("[BK13][X25] failed unpublished halves are cleaned on retry without touching published runs", async () => {
  const r = await backupRig(); await person(r); await copyNow(r.deps);
  setting(r.h, { backupDaily: "off" });
  const marker = join(r.h.t.root, "refuse-cleanup"); writeFileSync(marker, "");
  for (const tool of ["restic", "rclone"]) {
    const real = Bun.which(tool, { PATH: process.env.PATH })!;
    rmSync(join(r.h.t.bin, tool));
    writeFileSync(join(r.h.t.bin, tool), `#!/bin/sh
bad=0; upload=0; cleanup=0
for a in "$@"; do
  case "$a" in *chats*) bad=1;; esac
  case "$a" in backup|rcat) upload=1;; forget|deletefile) cleanup=1;; esac
done
if [ "$bad" = 1 ] && [ "$upload" = 1 ]; then exit 1; fi
if [ "$cleanup" = 1 ] && [ -e '${marker}' ]; then exit 1; fi
exec '${real}' "$@"
`, { mode: 0o755 });
  }
  r.h.t.clock.advance(DAY);
  setting(r.h, { backupDaily: "on", backupFullPeriod: "1 day" });
  expect(await copyNow(r.deps, { manual: true })).toMatchObject({ daily: "failed", full: "failed" });
  expect(snapshotsAt(r.deps, r.dest, "notes").length).toBe(2);
  expect((await r.h.sql`select due from backup_work where work = 'cleanup'`)[0].due).toBe(true);
  rmSync(marker);
  // No new copy need succeed to clean the failed run; the cleanup has its own retry.
  setting(r.h, { backupDaily: "off", backupFull: "off" });
  r.h.t.clock.advance(16 * 60_000); await backupTick(r.deps, { lastProbe: 0 });
  expect(snapshotsAt(r.deps, r.dest, "notes").length).toBe(1);
  expect(readdirSync(join(r.dest, "imprnt-hub-backup/full", r.h.t.machine, "notes")).length).toBe(1);
  expect((await r.h.sql`select due from backup_work where work = 'cleanup'`)[0].due).toBe(false);
}, SLOW);

releaseTest("[BK15][BK20] Board stop cancels and awaits setup, picker reads and local restores", async () => {
  for (const operation of ["setup", "picker", "restore", "clock"] as const) {
    const r = await backupRig(); const { note } = await person(r);
    setting(r.h, { backupFull: "off" }); await copyNow(r.deps); const id = await copyId(r);
    const paused = pausing(r.h.t, "restic", operation === "setup" ? "cat" : operation === "picker" || operation === "clock" ? "ls" : "dump");
    const running = (operation === "setup" ? r.board.post("/backup/setup", { destination: "testdest" }, CLOSE)
      : operation === "picker" || operation === "clock" ? r.board.get(`/backup?copy=${id}`, CLOSE)
      : r.board.post("/backup/restore", { copy: String(id), file: note }, CLOSE)).catch(() => null);
    let stopped: Promise<void> | null = null;
    try {
      for (let i = 0; i < 400 && !paused.reached(); i++) await Bun.sleep(10);
      expect(paused.reached()).toBe(true);
      expect((await r.h.sql`select count(*)::int as n from jobs where kind = 'backup' and stopped_at is null`)[0].n).toBeGreaterThan(0);
      if (operation === "clock") {
        r.h.t.clock.advance(30 * 60_000);
        expect(await Promise.race([running.then(() => true), Bun.sleep(4000).then(() => false)])).toBe(true);
      }
      stopped = r.board.stop();
      const promptly = await Promise.race([stopped.then(() => true), Bun.sleep(4000).then(() => false)]);
      expect(promptly).toBe(true);
      expect((await r.h.sql`select count(*)::int as n from jobs where kind = 'backup' and stopped_at is null`)[0].n).toBe(0);
      expect((await r.h.sql`select bad from backup_copies where id = ${id}`)[0].bad).toBe(false);
    } finally { paused.go(); await running; await stopped; }
    await doneAll();
  }
}, SLOW);

releaseTest("[BK26] zone repository and git reads, full listing and extraction invalidate only unreadable copies", async () => {
  const r = await backupRig(); const { note } = await person(r, true); await copyNow(r.deps);
  for (const word of ["config", "ls-tree", "show"]) {
    await r.h.sql`update backup_copies set bad = false`;
    const id = await copyId(r);
    const fail = failingOn(r.h.t, "git", word); fail.fail();
    if (word === "show") await r.board.post("/backup/restore", { copy: String(id), file: "zone:house/boiler.md" }, CLOSE);
    else await filesIn(r.deps, id);
    expect((await r.h.sql`select bad from backup_copies where id = ${id}`)[0].bad).toBe(true);
    fail.work();
  }
  for (const word of ["-t", "-x"]) {
    await r.h.sql`update backup_copies set bad = false`;
    const id = await copyId(r, "full"); const fail = failingOn(r.h.t, "tar", word); fail.fail();
    if (word === "-t") await filesIn(r.deps, id);
    else await r.board.post("/backup/restore", { copy: String(id), file: note }, CLOSE);
    expect((await r.h.sql`select bad from backup_copies where id = ${id}`)[0].bad).toBe(true);
    fail.work();
  }
}, SLOW);

test("[BK15][BK20][BK33] Board stop cancels backup work waiting for an archive or setup lock", async () => {
  for (const mode of ["picker", "setup"] as const) {
    const r = await backupRig(); await person(r); setting(r.h, { backupFull: "off" });
    if (mode === "picker") await copyNow(r.deps);
    const own = ownConnection(r.deps), lock = mode === "picker" ? 214_033 : 214_022;
    await own`select pg_advisory_lock(${lock})`;
    const reading = (mode === "picker" ? r.board.get(`/backup?copy=${await copyId(r)}`, CLOSE) : r.board.post("/backup/setup", { destination: "testdest" }, CLOSE)).catch(() => null);
    let stopped: Promise<void> | null = null;
    try {
      let waiting = false;
      const query = mode === "picker" ? "select pg_try_advisory_lock_shared%" : "select pg_advisory_xact_lock%";
      for (let i = 0; i < 1000; i++) {
        waiting = (await own`select 1 from pg_stat_activity where pid <> pg_backend_pid() and query like ${query}`).length > 0;
        if (waiting) break;
        await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
      stopped = r.board.stop();
      expect(await Promise.race([stopped.then(() => true), Bun.sleep(4000).then(() => false)])).toBe(true);
    } finally { await own`select pg_advisory_unlock(${lock})`; await reading; await stopped; await own.close(); }
  }
}, SLOW);

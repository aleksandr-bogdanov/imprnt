import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { join } from "node:path";
import { readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { copyNow, ownConnection, workOf } from "./copy.ts";
import { whileReading } from "./restore.ts";
import { checkArchives } from "./keep.ts";
import { askNow, backupTick, lastDailyTime, startBackup } from "./loop.ts";
import { backupRig, refusing, snapshotsAt, unreachableWhile, type BackupRig } from "./test-backup.ts";
import { readFileSync } from "node:fs";
import { retire } from "../machines/retire.ts";
import { syncedCopies } from "../sync/copies.ts";
import { startMachine } from "../machines/runtime.ts";
import { openApps } from "../chat/runtime.ts";
import type { Runner } from "../runner.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 180_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

async function mara(r: BackupRig): Promise<void> { await r.person("Mara Lind", "4242"); }

const requests = async (r: BackupRig) => (await r.h.sql`select machine, done_at is not null as done from backup_requests order by id`).map((q: { machine: string; done: boolean }) => `${q.machine}:${q.done}`);

releaseTest("[BK05][BK36] when the daily time passes in the Backup page's zone, the main machine asks every machine for its copy, and each makes it", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off", backupZone: "Asia/Tokyo" });
  const attic = await r.addedBackup("attic");
  // 03:00 in Tokyo is 18:00 UTC the day before.
  expect(lastDailyTime(new Date("2026-12-01T18:30:00Z"), "03:00", "Asia/Tokyo")).toEqual({ day: "2026-12-02", at: new Date("2026-12-01T18:00:00Z") });
  r.h.t.clock.advance(new Date("2026-12-01T17:59:00Z").getTime() - r.h.t.clock.now().getTime());
  await backupTick(r.deps, { lastProbe: 0 });
  // The day before's time passed with the destination already there: that day was asked at the first tick.
  expect((await r.h.sql`select day from backup_days`).map((d: { day: string }) => d.day)).toEqual(["2026-12-01"]);
  await backupTick(attic.deps, { lastProbe: 0 });
  r.h.t.clock.advance(2 * MIN);
  await backupTick(r.deps, { lastProbe: 0 });
  expect((await r.h.sql`select day from backup_days order by day`).map((d: { day: string }) => d.day)).toEqual(["2026-12-01", "2026-12-02"]);
  expect((await requests(r)).filter((q: string) => q.endsWith("false"))).toEqual(["attic:false"]);
  await backupTick(attic.deps, { lastProbe: 0 });
  expect((await requests(r)).filter((q: string) => q.endsWith("false"))).toEqual([]);
  expect(snapshotsAt(r.deps, r.dest, "chats", "attic").length).toBe(2);
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(2);
}, SLOW);

test("[BK38] a machine asleep or off at the daily time makes its missed copy as soon as it runs again", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off", backupZone: "UTC" });
  const attic = await r.addedBackup("attic");
  await backupTick(attic.deps, { lastProbe: 0 });
  // Both machines run, and are asleep across the next 03:00.
  r.h.t.clock.advance(17 * HOUR);
  expect(r.h.t.clock.now().toISOString()).toBe("2026-12-01T02:00:00.000Z");
  r.h.t.clock.advance(3 * HOUR);
  expect(await r.h.sql`select * from backup_requests`).toEqual([]);
  // The main machine wakes: its first tick asks for the copy it missed, and makes its own.
  const main = startBackup(r.deps);
  r.h.t.clock.advance(1000);
  await main.idle();
  await main.stop();
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(1);
  expect((await requests(r)).sort()).toEqual([`${r.h.t.machine}:true`, "attic:false"].sort());
  // The attic wakes later: the request waited for it.
  r.h.t.clock.advance(2 * HOUR);
  const attics = startBackup(attic.deps);
  r.h.t.clock.advance(1000);
  await attics.idle();
  await attics.stop();
  expect(snapshotsAt(r.deps, r.dest, "chats", "attic").length).toBe(1);
}, SLOW);

test("[BK08] Back up now: every machine copies at once", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off" });
  const attic = await r.addedBackup("attic");
  await askNow(r.deps);
  await backupTick(r.deps, { lastProbe: 0 });
  await backupTick(attic.deps, { lastProbe: 0 });
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(1);
  expect(snapshotsAt(r.deps, r.dest, "chats", "attic").length).toBe(1);
  expect((await requests(r)).sort()).toEqual([`${r.h.t.machine}:true`, "attic:true"].sort());
}, SLOW);

test("[BK05] an idle tick admits no job: backup work is a job only when it runs", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off" });
  await copyNow(r.deps);
  await checkArchives(r.deps);
  const state = { lastProbe: 0 };
  for (let i = 0; i < 5; i++) { r.h.t.clock.advance(1000); await backupTick(r.deps, state); }
  expect((await r.h.sql`select count(*)::int as n from jobs where kind = 'backup'`)[0].n).toBe(0);
  // The day's request is work: one job for the copy, one for the removal after it, and nothing more.
  await askNow(r.deps);
  await r.h.sql`insert into backup_days (day, asked_at) values ('2026-11-30', ${r.h.t.clock.now()})`;
  // While a restore reads, the removal waits, leaves its day for later, and is not tried again every second.
  const own = ownConnection(r.deps);
  try {
    await whileReading(own, async () => {
      for (let i = 0; i < 3; i++) { r.h.t.clock.advance(1000); await backupTick(r.deps, state); }
    });
  } finally { await own.close(); }
  expect((await r.h.sql`select removed_at from backup_days`)[0].removed_at).toBeNull();
  expect((await r.h.sql`select count(*)::int as n from jobs where kind = 'backup'`)[0].n).toBe(2);
  r.h.t.clock.advance(61_000);
  await backupTick(r.deps, state);
  expect((await r.h.sql`select removed_at is not null as done from backup_days`)[0].done).toBe(true);
  expect((await r.h.sql`select count(*)::int as n from jobs where kind = 'backup'`)[0].n).toBe(3);
}, SLOW);

test("[BK08] Back up now makes a copy even with the daily copy off and the full copy not due: the full copy", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupDaily: "off" });
  expect((await copyNow(r.deps)).full).toBe("ok");
  r.h.t.clock.advance(HOUR);
  expect((await copyNow(r.deps)).full).toBe("not-due");
  await askNow(r.deps);
  await backupTick(r.deps, { lastProbe: 0 });
  expect(readdirSync(join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes")).length).toBe(2);
}, SLOW);

test("[BK05][BK25] a copy runs as a job its stop reaches: the runtime's stop ends its programs and gives its request back; a copy that broke ends its request and stays due", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off" });
  // restic's backup hangs here until it is ended.
  const real = Bun.which("restic", { PATH: process.env.PATH })!;
  rmSync(join(r.h.t.bin, "restic"));
  writeFileSync(join(r.h.t.bin, "restic"), `#!/bin/sh\nfor a in "$@"; do [ "$a" = backup ] && exec /bin/sleep 300; done\nexec '${real}' "$@"\n`, { mode: 0o755 });
  await askNow(r.deps);
  const loop = startBackup(r.deps);
  r.h.t.clock.advance(1000);
  for (let i = 0; i < 200 && !(await r.h.sql`select 1 from jobs where kind = 'backup' and stopped_at is null`).length; i++) await Bun.sleep(25);
  expect((await r.h.sql`select label from jobs where kind = 'backup' and stopped_at is null`).map((j: { label: string }) => j.label)).toEqual([line("jobBackup")]);
  const at = Date.now();
  await loop.stop();
  expect(Date.now() - at).toBeLessThan(10_000);
  expect((await r.h.sql`select count(*)::int as n from jobs where kind = 'backup' and stopped_at is null`)[0].n).toBe(0);
  expect((await r.h.sql`select started_at, done_at from backup_requests`)[0]).toEqual({ started_at: null, done_at: null });
  // A copy that throws: its request ends, failed, and the copy stays due.
  rmSync(join(r.h.t.bin, "restic"));
  symlinkSync(real, join(r.h.t.bin, "restic"));
  const stage = join(r.h.t.home.root, "backup", "stage");
  rmSync(stage, { recursive: true, force: true });
  symlinkSync(r.h.t.root, stage);
  await backupTick(r.deps, { lastProbe: 0 }).catch(() => {});
  expect((await r.h.sql`select ok, done_at is not null as done from backup_requests`)[0]).toEqual({ ok: false, done: true });
  expect((await workOf(r.h.sql, r.h.t.machine, "daily"))!.due).toBe(true);
}, SLOW);

test("[BK25] a failed copy stays due: retried after the first retry wait, doubling up to the longest, and at once when the destination answers again", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off", backupFirstRetry: 15, backupLongestRetry: 20 });
  const state = { lastProbe: 0 };
  const undo = refusing(join(r.h.t.home.root, "backup", "keys", "notes"), 0);
  await askNow(r.deps);
  await backupTick(r.deps, state);
  const at = r.h.t.clock.now().getTime();
  let w = (await workOf(r.h.sql, r.h.t.machine, "daily"))!;
  expect([w.due, w.unreachable, new Date(w.next_try_at!).getTime() - at]).toEqual([true, false, 15 * MIN]);
  r.h.t.clock.advance(14 * MIN);
  await backupTick(r.deps, state);
  expect((await workOf(r.h.sql, r.h.t.machine, "daily"))!.tries).toBe(1);
  r.h.t.clock.advance(MIN);
  await backupTick(r.deps, state);
  w = (await workOf(r.h.sql, r.h.t.machine, "daily"))!;
  // The second wait doubles, up to the longest.
  expect([w.tries, new Date(w.next_try_at!).getTime() - r.h.t.clock.now().getTime()]).toEqual([2, 20 * MIN]);
  undo();
  // The destination goes away: the next failure says so, and once it answers again the copy runs, long before its wait.
  const net = unreachableWhile(r.h.t);
  net.off();
  r.h.t.clock.advance(20 * MIN);
  await backupTick(r.deps, state);
  w = (await workOf(r.h.sql, r.h.t.machine, "daily"))!;
  expect([w.tries, w.unreachable]).toEqual([3, true]);
  r.h.t.clock.advance(MIN);
  await backupTick(r.deps, state);
  expect((await workOf(r.h.sql, r.h.t.machine, "daily"))!.tries).toBe(3);
  net.on();
  r.h.t.clock.advance(MIN);
  await backupTick(r.deps, state);
  w = (await workOf(r.h.sql, r.h.t.machine, "daily"))!;
  expect(w.due).toBe(false);
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(1);
}, SLOW);

test("[BK23] General gets one line when an archive has had no good copy for the warning time, and one more when a good copy lands", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupDaily: "off", backupFull: "off", backupWarningTime: 48 });
  const posts = async () => (await r.h.sql`select text from posts order by id`).map((p: { text: string }) => p.text);
  r.h.t.clock.advance(47 * HOUR);
  await backupTick(r.deps, { lastProbe: 0 });
  expect(await posts()).toEqual([]);
  r.h.t.clock.advance(HOUR);
  await backupTick(r.deps, { lastProbe: 0 });
  await backupTick(r.deps, { lastProbe: 0 });
  const machine = r.h.t.machine;
  expect(await posts()).toEqual([
    `-# ${line("lineBackupNoGood", { archive: "notes", machine: machine, age: "2 days" })}`,
    `-# ${line("lineBackupNoGood", { archive: "chats", machine: machine, age: "2 days" })}`,
  ]);
  setting(r.h, { backupDaily: "on" });
  await copyNow(r.deps);
  await checkArchives(r.deps);
  await backupTick(r.deps, { lastProbe: 0 });
  expect((await posts()).slice(2)).toEqual([
    `-# ${line("lineBackupWorks", { archive: "notes", machine: machine })}`,
    `-# ${line("lineBackupWorks", { archive: "chats", machine: machine })}`,
  ]);
}, SLOW);

test("[BK15][BK05] a file's restore this machine took when it stopped is its to make again at its next start; a machine retired ends what it was asked", async () => {
  const r = await backupRig();
  await mara(r);
  const v = r.vault(Number((await r.h.sql`select id from people`)[0].id));
  setting(r.h, { backupFull: "off" });
  await copyNow(r.deps);
  const copy = Number((await r.h.sql`select id from backup_copies where archive = 'notes' limit 1`)[0].id);
  const note = join(v, "wiki/people/mara-lind.md");
  rmSync(note);
  // Taken by a process that ended before it answered.
  await r.h.sql`insert into backup_restores (machine, copy, file, asked_at, started_at) values (${r.h.t.machine}, ${copy}, ${note}, ${r.h.t.clock.now()}, ${r.h.t.clock.now()})`;
  await backupTick(r.deps, { lastProbe: 0 });
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  expect((await r.h.sql`select done_at is not null as done from backup_restores`)[0].done).toBe(true);
  // A machine asked for a copy and a file, retired before it answered: both end, said.
  const attic = await r.addedBackup("attic");
  await askNow(r.deps);
  await r.h.sql`insert into backup_restores (machine, copy, file, asked_at) values ('attic', ${copy}, ${note}, ${r.h.t.clock.now()})`;
  const done = await retire({ home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock, vaultCopies: syncedCopies(r.h.t.home, r.h.t.programs, r.h.t.clock, r.h.sql), goneAfterDays: 0 }, "attic", "gone", r.h.t.clock.now());
  expect(done?.ok).toBe(true);
  expect((await r.h.sql`select ok, done_at is not null as done from backup_requests where machine = 'attic'`)).toEqual([{ ok: false, done: true }]);
  expect((await r.h.sql`select said from backup_restores where machine = 'attic'`)[0].said).toEqual({ text: line("backupRestoreRetired", { machine: "Attic" }) });
  void attic;
}, SLOW);

test("[BK20][BK05] installing the tools is part of the copy its stop reaches: a stop ends an install that does not end", async () => {
  const r = await backupRig();
  await mara(r);
  rmSync(join(r.h.t.bin, "restic"));
  // The job exists before the installer starts. Stop only once the installer is listening.
  let installing: AbortSignal | undefined;
  const hangs: Runner = { run: (_c, o) => new Promise((resolve) => {
    installing = o?.signal;
    installing?.addEventListener("abort", () => resolve(1), { once: true });
  }) };
  await askNow(r.deps);
  const loop = startBackup({ ...r.deps, runner: hangs });
  r.h.t.clock.advance(1000);
  for (let i = 0; i < 200 && !installing; i++) await Bun.sleep(25);
  expect(installing?.aborted).toBe(false);
  expect(await r.h.sql`select 1 from jobs where kind = 'backup' and stopped_at is null`).toHaveLength(1);
  const at = Date.now();
  await loop.stop();
  expect(Date.now() - at).toBeLessThan(10_000);
  expect(installing?.aborted).toBe(true);
  expect((await r.h.sql`select count(*)::int as n from jobs where kind = 'backup' and stopped_at is null`)[0].n).toBe(0);
}, SLOW);

test("[BK23] the backup's lines to General are the Hub's own lines on its chat app: a small grey line on Discord", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupDaily: "off", backupFull: "off", backupWarningTime: 1 });
  const rt = startMachine({ home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock, machine: r.h.t.machine, log: r.h.t.log, services: r.h.t.services, tailscale: r.h.t.tailscale, programs: r.h.t.programs, apps: await openApps(r.h.t.home, r.h.sql) });
  try {
    r.h.t.clock.advance(HOUR);
    for (let i = 0; i < 100 && !(await r.h.sql`select 1 from posts where kind = 'lineBackupNoGood'`).length; i++) { r.h.t.clock.advance(1000); await rt.idle(); }
  } finally { await rt.stop(); }
  expect((await r.h.sql`select text from posts where kind = 'lineBackupNoGood' order by id`).map((p: { text: string }) => p.text)[0]).toBe(`-# ${line("lineBackupNoGood", { archive: "notes", machine: r.h.t.machine, age: "1 hours" })}`);
}, SLOW);

import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { warnings } from "../store/store.ts";
import { said } from "../sync/run.ts";
import { copyNow, workOf } from "./copy.ts";
import { checkArchives, goodRuns, lastGood, removeOld } from "./keep.ts";
import { backupTick } from "./loop.ts";
import { backupRig, failingOn, filesUnder, refusing, restoreInto, snapshotsAt, type BackupRig } from "./test-backup.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 180_000;
const DAY = 86_400_000;

async function mara(r: BackupRig): Promise<string> {
  const id = await r.person("Mara Lind", "4242");
  return r.vault(id);
}

/** A copy now and then a day later, `n` times, on the machine of `deps`. */
async function days(r: BackupRig, deps: BackupRig["deps"], n: number): Promise<void> {
  for (let i = 0; i < n; i++) { await copyNow(deps); r.h.t.clock.advance(DAY); }
}

const runsOf = (r: BackupRig, archive: "notes" | "chats", machine: string) => snapshotsAt(r.deps, r.dest, archive, machine).map((s) => s.tags.find((t) => t.startsWith("run="))).sort();

releaseTest("[BK12][X25] the main machine keeps each machine's newest daily copies up to the daily count and removes the rest, never by age; a busy machine never removes another's copies", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off", backupDailyKeep: 2 });
  // Both machines copy chats only, so their copies sit side by side in one archive.
  await r.h.sql`insert into backup_ticks (machine, notes, chats, settings) values (${r.h.t.machine}, false, true, false)`;
  const attic = await r.addedBackup("attic");
  await backupTick(attic.deps, { lastProbe: 0 });
  // A copy of the main machine's, old by then, and four of the attic's.
  await copyNow(r.deps);
  r.h.t.clock.advance(400 * DAY);
  await days(r, attic.deps, 4);
  const kept = runsOf(r, "chats", "attic").slice(-2);
  expect(await removeOld(r.deps)).toBe("ok");
  expect(runsOf(r, "chats", "attic")).toEqual(kept);
  expect(snapshotsAt(r.deps, r.dest, "chats", r.h.t.machine).length).toBe(1);
  await days(r, r.deps, 2);
  expect(await removeOld(r.deps)).toBe("ok");
  expect(snapshotsAt(r.deps, r.dest, "chats", r.h.t.machine).length).toBe(2);
  expect((await r.h.sql`select count(*)::int as n from backup_copies where machine = ${r.h.t.machine} and removed_at is not null`)[0].n).toBe(1);
}, SLOW);

test("[BK13] the newest full copies up to the full count stay, the rest are removed from the destination", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupDaily: "off", backupFullPeriod: "1 day", backupFullKeep: 1 });
  await days(r, r.deps, 2);
  const dir = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes");
  const both = readdirSync(dir).sort();
  expect(both.length).toBe(2);
  expect(await removeOld(r.deps)).toBe("ok");
  expect(readdirSync(dir)).toEqual([both[1]!]);
  expect(readdirSync(join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "chats")).length).toBe(1);
  // The removed run's status goes with it: what is kept of it stays the count.
  expect(readdirSync(join(r.dest, "imprnt-hub-backup", "runs", r.h.t.machine))).toEqual([`${both[1]!.split(".")[0]}.full`]);
}, SLOW);

/** Flips one byte of a file, in its middle unless `at` says where: its size and name stay, its content does not. */
function flip(file: string, at?: number): void {
  const b = readFileSync(file);
  b[at ?? Math.floor(b.length / 2)]! ^= 0xff;
  writeFileSync(file, b);
}

releaseTest("[BK29][BK12] a notes copy and the chats copy made with it are removed together; a run with one of them only counts for nothing, and never takes the last copy of an archive", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFull: "off", backupDailyKeep: 1 });
  await days(r, r.deps, 1);
  // The second run's chats copy fails: its key cannot be read, so the archive takes no new copy.
  const undo = refusing(join(r.h.t.home.root, "backup", "keys", "chats"), 0);
  expect(await copyNow(r.deps)).toMatchObject({ daily: "failed" });
  undo();
  const notes = runsOf(r, "notes", r.h.t.machine);
  const chats = runsOf(r, "chats", r.h.t.machine);
  expect([notes.length, chats.length]).toEqual([1, 1]);
  // At a count of one the whole first run stays: the newer run has no chats copy, so it is not a copy of the household.
  expect(await removeOld(r.deps)).toBe("ok");
  expect([runsOf(r, "notes", r.h.t.machine), runsOf(r, "chats", r.h.t.machine)]).toEqual([notes, chats]);
  r.h.t.clock.advance(DAY);
  await days(r, r.deps, 1);
  const third = runsOf(r, "chats", r.h.t.machine).at(-1)!;
  expect(await removeOld(r.deps)).toBe("ok");
  // A whole newer run: the older published run goes whole.
  expect([runsOf(r, "notes", r.h.t.machine), runsOf(r, "chats", r.h.t.machine)]).toEqual([[third], [third]]);
}, SLOW);

releaseTest("[BK29][BK13] full copies made together are removed together, and a full copy whose upload failed never counts", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupDaily: "off", backupFullPeriod: "1 day", backupFullKeep: 1 });
  const folder = (a: string) => join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, a);
  await days(r, r.deps, 1);
  const first = { notes: readdirSync(folder("notes")), chats: readdirSync(folder("chats")) };
  // The second run's chats upload fails at the destination: nothing of it stays there.
  const undo = refusing(folder("chats"));
  expect((await copyNow(r.deps)).full).toBe("failed");
  undo();
  expect(readdirSync(folder("chats"))).toEqual(first.chats);
  expect(readdirSync(folder("notes"))).toEqual(first.notes);
  expect(await removeOld(r.deps)).toBe("ok");
  expect(readdirSync(folder("chats"))).toEqual(first.chats);
  expect(readdirSync(folder("notes")).sort()[0]).toBe(first.notes[0]);
  r.h.t.clock.advance(DAY);
  await days(r, r.deps, 1);
  expect(await removeOld(r.deps)).toBe("ok");
  const [n, c] = [readdirSync(folder("notes")), readdirSync(folder("chats"))];
  expect([n.length, c.length]).toEqual([1, 1]);
  expect(n[0]!.split(".")[0]).toBe(c[0]!.split(".")[0]);
  expect(n[0]).not.toBe(first.notes[0]);
}, SLOW);

test("[BK12][BK29] a copy restic could not read whole is not kept as a copy, and never counts as one, even where removing it failed", async () => {
  const r = await backupRig();
  const v = await mara(r);
  setting(r.h, { backupFull: "off" });
  const undo = refusing(join(v, "wiki", "people", "mara-lind.md"), 0);
  expect((await copyNow(r.deps)).daily).toBe("failed");
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine)).toEqual([]);
  expect((await r.h.sql`select count(*)::int as n from backup_copies where archive = 'notes'`)[0].n).toBe(0);
  // Its removal fails too: the snapshot stays, with the run's tags, and still no status names its run.
  const forget = failingOn(r.h.t, "restic", "forget");
  forget.fail();
  r.h.t.clock.advance(60_000);
  expect((await copyNow(r.deps)).daily).toBe("failed");
  forget.work();
  undo();
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(1);
  expect(existsSync(join(r.dest, "imprnt-hub-backup", "runs", r.h.t.machine))).toBe(false);
  expect(await goodRuns(r.h.sql, (await r.active()).id, r.h.t.machine, { checked: false })).toEqual([]);
}, SLOW);

releaseTest("[BK12][BK26] a newer run a check found bad never pushes out the last good one; once a newer good one stands, the bad one goes", async () => {
  const r = await backupRig();
  const v = await mara(r);
  setting(r.h, { backupFull: "off", backupDailyKeep: 1 });
  await days(r, r.deps, 1);
  expect(await checkArchives(r.deps, true)).toBe(true);
  const good = runsOf(r, "notes", r.h.t.machine);
  // The next run adds a file large enough for a pack of its own, which then changes at the destination.
  mkdirSync(join(v, "files"), { recursive: true });
  writeFileSync(join(v, "files", "scan.bin"), randomBytes(1_500_000));
  const data = join(r.dest, "imprnt-hub-backup", "notes", "data");
  const before = new Set(filesUnder(data));
  await days(r, r.deps, 1);
  const added = filesUnder(data).filter((f) => !before.has(f)).sort((x, y) => statSync(join(data, y)).size - statSync(join(data, x)).size)[0]!;
  chmodSync(join(data, added), 0o600);
  flip(join(data, added), 10);
  expect(await checkArchives(r.deps, true)).toBe(false);
  expect(await removeOld(r.deps)).toBe("ok");
  const both = runsOf(r, "notes", r.h.t.machine);
  expect(both.length).toBe(2);
  expect(both).toContain(good[0]);
  // The pack reads whole again, and a check says so: the newer run is good, and the older one goes.
  flip(join(data, added), 10);
  expect(await checkArchives(r.deps, true)).toBe(true);
  expect(await removeOld(r.deps)).toBe("ok");
  expect(runsOf(r, "notes", r.h.t.machine)).toEqual([both.find((x) => x !== good[0])]);
}, SLOW);

releaseTest("[BK30] removing a daily copy deletes only the data no kept copy uses", async () => {
  const r = await backupRig();
  const v = await mara(r);
  setting(r.h, { backupFull: "off", backupDailyKeep: 1 });
  mkdirSync(join(v, "files"), { recursive: true });
  writeFileSync(join(v, "files", "big.bin"), randomBytes(600_000));
  await days(r, r.deps, 1);
  rmSync(join(v, "files", "big.bin"));
  await days(r, r.deps, 1);
  const data = join(r.dest, "imprnt-hub-backup", "notes", "data");
  const size = () => filesUnder(data).reduce((n, f) => n + statSync(join(data, f)).size, 0);
  const before = size();
  expect(await removeOld(r.deps)).toBe("ok");
  expect(before - size()).toBeGreaterThan(500_000);
  const kept = snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine);
  expect(kept.length).toBe(1);
  const back = restoreInto(r.deps, r.dest, "notes", kept[0]!.id, r.h.t.root);
  expect(filesUnder(back)).toContain(join(v, "wiki/people/mara-lind.md").slice(1));
}, SLOW);

releaseTest("[BK32][BK21] a removed copy still at the destination is a failed removal: the Backup page says why until a removal works", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupDaily: "off", backupFullPeriod: "1 day", backupFullKeep: 1, timeZone: "UTC" });
  await days(r, r.deps, 2);
  const dir = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes");
  const undo = refusing(dir);
  expect(await removeOld(r.deps)).toBe("failed");
  expect(readdirSync(dir).length).toBe(2);
  const w = (await warnings(r.h.sql)).find((x) => x.kind === "backup-failed")!;
  expect(said(w.what)).toBe(line("backupRemovalFailed", { headline: line("backupRemovalHeadline"), reasons: line("backupReasonStill"), time: "2 Dec 2026 at 09:00", when: "at 2 Dec 2026 at 09:15" }));
  undo();
  // Its retry comes after the first retry wait.
  r.h.t.clock.advance(16 * 60_000);
  await backupTick(r.deps, { lastProbe: 0 });
  expect((await warnings(r.h.sql)).filter((x) => x.kind === "backup-failed")).toEqual([]);
  expect(readdirSync(dir).length).toBe(1);
  // A listing the destination refuses is a failure, never an empty folder.
  const full = join(r.dest, "imprnt-hub-backup", "full");
  const shut = refusing(full, 0);
  expect(await removeOld(r.deps)).toBe("failed");
  shut();
  expect((await workOf(r.h.sql, r.h.t.machine, "remove"))!.reason).toEqual({ key: "backupReasonUnreachable" });
}, SLOW);

releaseTest("[BK32][BK30] a forget or prune that fails is a failed removal, and the prune runs again with the next one", async () => {
  const r = await backupRig();
  const v = await mara(r);
  setting(r.h, { backupFull: "off", backupDailyKeep: 1 });
  mkdirSync(join(v, "files"), { recursive: true });
  writeFileSync(join(v, "files", "big.bin"), randomBytes(600_000));
  await days(r, r.deps, 1);
  rmSync(join(v, "files", "big.bin"));
  await days(r, r.deps, 1);
  const data = join(r.dest, "imprnt-hub-backup", "notes", "data");
  const size = () => filesUnder(data).reduce((n, f) => n + statSync(join(data, f)).size, 0);
  const before = size();
  // restic retries a destination that refuses a delete for many minutes: a prune that fails is stood in for here.
  const prune = failingOn(r.h.t, "restic", "prune");
  prune.fail();
  expect(await removeOld(r.deps)).toBe("failed");
  prune.work();
  expect((await workOf(r.h.sql, r.h.t.machine, "remove"))!.reason).toEqual({ key: "backupReasonPrune" });
  expect(size()).toBe(before);
  // Nothing is left to forget now, and the prune still runs.
  expect(await removeOld(r.deps)).toBe("ok");
  expect(before - size()).toBeGreaterThan(500_000);
}, SLOW);

test("[BK26] each archive is checked with its first copy and every check period after; a failed check or an unreadable full copy makes its copies not good", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupCheckPeriod: 7 });
  // An attachment large enough to sit in a pack of its own data, which no tree of the archive shares.
  mkdirSync(join(r.h.t.home.files, "1"), { recursive: true });
  writeFileSync(join(r.h.t.home.files, "1", "scan.bin"), randomBytes(1_500_000));
  await copyNow(r.deps);
  const dest = (await r.active()).id;
  expect(await lastGood(r.deps, dest, r.h.t.machine, "notes")).toBeNull();
  // A new destination is checked with its first copy, not a period later.
  expect(await checkArchives(r.deps)).toBe(true);
  expect(await lastGood(r.deps, dest, r.h.t.machine, "notes")).not.toBeNull();
  // A full copy and a part of the chats archive changed at the destination, each at its own size.
  const full = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes");
  flip(join(full, readdirSync(full)[0]!));
  const packs = join(r.dest, "imprnt-hub-backup", "chats", "data");
  // A pack's blobs come first and its header last (restic docs, "Pack format"): a byte of the attachment's data in the
  // largest pack, which only a read of the data finds.
  const largest = filesUnder(packs).sort((x, y) => statSync(join(packs, y)).size - statSync(join(packs, x)).size)[0]!;
  chmodSync(join(packs, largest), 0o600);
  flip(join(packs, largest), 10);
  r.h.t.clock.advance(6 * DAY);
  expect(await checkArchives(r.deps)).toBe(true);
  expect(await lastGood(r.deps, dest, r.h.t.machine, "chats")).not.toBeNull();
  r.h.t.clock.advance(DAY);
  expect(await checkArchives(r.deps)).toBe(false);
  expect(await lastGood(r.deps, dest, r.h.t.machine, "chats")).toBeNull();
  expect((await r.h.sql`select bad from backup_copies where kind = 'full' and archive = 'notes'`)[0].bad).toBe(true);
  expect((await workOf(r.h.sql, r.h.t.machine, "check"))?.due).toBe(true);
}, SLOW);

releaseTest("[BK07] a machine makes a full copy with its next copy once the full copy period has passed since its last", async () => {
  const r = await backupRig();
  await mara(r);
  setting(r.h, { backupFullPeriod: "2 days" });
  expect((await copyNow(r.deps)).full).toBe("ok");
  r.h.t.clock.advance(DAY);
  expect((await copyNow(r.deps)).full).toBe("not-due");
  r.h.t.clock.advance(DAY);
  expect((await copyNow(r.deps)).full).toBe("ok");
  expect(readdirSync(join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes")).length).toBe(2);
}, SLOW);

releaseTest("[BK27] a full copy that fails leaves the daily copy standing, and is due again the next day", async () => {
  const r = await backupRig();
  await mara(r);
  const full = join(r.dest, "imprnt-hub-backup", "full");
  mkdirSync(full);
  const undo = refusing(full);
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok", full: "failed" });
  undo();
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(1);
  r.h.t.clock.advance(60 * 60_000);
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok", full: "not-due" });
  r.h.t.clock.advance(DAY);
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok", full: "ok" });
}, SLOW);

import type { SQL } from "bun";
import { readSettings, type Settings } from "../settings/settings.ts";
import type { Said, WarningSaid } from "../store/store.ts";
import { FULL_NAME, ownConnection, partsOf, rclone, remoteSize, remoteSum, restic, shownTime, statusPath, workFailed, workOk, type BackupDeps, type Dest, type Work } from "./copy.ts";
import { ARCHIVES, inUse, type Archive } from "./keys.ts";

// What the main machine keeps, and whether it reads back (BK12 BK13 BK29 BK30 BK32 BK33 BK35 BK26). Once a day, after
// the copies, it keeps each machine's newest good runs up to the daily count and its newest good full runs up to the
// full count, for each archive on its own, and removes the rest, never by age, and only at the active destination:
// copies at an earlier one stay there. Which runs are good is `isGood`, the one definition every part of the backup
// asks; a notes copy and the chats copy made with it go together. A run that is not good counts for nothing, and goes
// only once every archive it holds has newer good runs kept, so the last good copy of an archive is never removed by a
// run a check or a read found bad, nor by one that never landed whole. Removing a daily copy is
// restic's forget and prune, which deletes only data no kept copy uses; a forget or prune that failed is a failed
// removal. Every removal prunes, so data a failed prune left, or a run that never got its status forgot, goes with
// the next one. A removed copy still at the destination is a removal that
// failed, said on the Backup page until one works. While a restore reads an archive, removal waits. Each archive is
// checked every Archive check period, and at a new destination with its first copy: restic reads every pack's data
// (restic 0.19.1 docs, "Checking integrity and consistency", --read-data), and a full copy is read whole and compared
// with its size and the SHA-256 recorded as it was sent. A failed archive check makes every daily copy of that archive
// there not good, those made after it too, until a check passes; a failed read makes its one copy not good; a check
// that passes makes each copy it read good again.

/** The advisory lock a restore holds shared while it reads an archive, and removal takes alone (BK33). */
export const RESTORE_LOCK = 214_033;

interface Snapshot { id: string; time: string; tags?: string[] }

const tagOf = (s: Snapshot, name: string) => s.tags?.find((t) => t.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;

async function snapshots(d: BackupDeps, dest: Dest, archive: Archive, signal?: AbortSignal): Promise<Snapshot[] | null> {
  const r = await restic(d, dest, archive, ["snapshots", "--json"], signal);
  if (r.code !== 0) return null;
  try { return JSON.parse(r.out) as Snapshot[]; } catch { return null; }
}

interface Listed { Path: string; Name: string; Size: number }

/** Every full copy at a destination; empty where none was made yet (rclone's exit code 3, "Directory not found"). */
async function fullCopies(d: BackupDeps, dest: Dest, signal?: AbortSignal): Promise<Listed[] | null> {
  const r = await rclone(d, ["lsjson", "-R", "--files-only", `${dest.remote}/full`], signal);
  if (r.code === 3) return [];
  if (r.code !== 0) return null;
  try { return JSON.parse(r.out) as Listed[]; } catch { return null; }
}

/**
 * The runs to remove of one machine (BK12 BK13 BK29): `has` gives the archives each run has something in, `whole` the
 * runs every archive of whose name landed. For each archive, the newest whole runs holding it up to `keep` stay; any
 * other run goes when, for every archive it has something in, newer whole runs are kept.
 */
export function toRemove(has: Map<string, Set<Archive>>, whole: Set<string>, keep: number): string[] {
  const oldestKept = new Map<Archive, string>();
  const kept = new Set<string>();
  for (const a of ARCHIVES) {
    const runs = [...whole].filter((r) => partsOf(r).includes(a)).sort().reverse().slice(0, keep);
    for (const r of runs) kept.add(r);
    if (runs.length) oldestKept.set(a, runs.at(-1)!);
  }
  return [...has].filter(([r, in_]) => !kept.has(r) && [...in_].every((a) => oldestKept.has(a) && r < oldestKept.get(a)!)).map(([r]) => r);
}

export type Removal = "ok" | "failed" | "waiting";

/** The removal (BK12 BK13 BK29 BK30 BK32 BK33 BK35), under the restore lock taken alone; "waiting" while a restore holds it. */
export async function removeOld(d: BackupDeps, signal?: AbortSignal): Promise<Removal> {
  const own = ownConnection(d);
  try {
    if (!(await own`select pg_try_advisory_lock(${RESTORE_LOCK}) as ok` as { ok: boolean }[])[0]!.ok) return "waiting";
    try { return await remove(d, signal); } finally { await own`select pg_advisory_unlock(${RESTORE_LOCK})`; }
  } finally { await own.close({ timeout: 0 }).catch(() => {}); }
}

async function remove(d: BackupDeps, signal?: AbortSignal): Promise<Removal> {
  const s = readSettings(d.home.settings).settings;
  const at = d.clock.now();
  const dest = (await inUse(d.sql)).find((x) => x.state === "active");
  if (!dest) return "ok";
  const why: { key: Said["key"] | null } = { key: null };
  const failed = (k: Said["key"]) => { why.key ??= k; };
  // Each run goes from being recoverable first: its status goes before its copies, so a removal cut short never leaves
  // a status naming copies that are gone.
  const statuses = await rclone(d, ["lsf", "-R", "--files-only", `${dest.remote}/runs`], signal);
  // None yet is rclone's exit code 3, "Directory not found"; a status listing that failed removes nothing.
  const listed = statuses.code === 0 || statuses.code === 3;
  const published = new Set(statuses.code === 0 ? statuses.out.split("\n").filter(Boolean) : []);
  if (!listed) failed("backupReasonUnreachable");
  const unpublish = async (m: string, run: string, kind: string) => {
    if (!published.has(`${m}/${run}.${kind}`) || (await rclone(d, ["deletefile", statusPath(dest, m, run, kind)], signal)).code === 0) return true;
    failed("backupReasonStill");
    return false;
  };
  const whole = async (m: string, kind: string) => new Set((await goodRuns(d.sql, dest.id, m, { kind, checked: false })).map((r) => r.run));

  // The daily copies, by machine and run.
  const lists = new Map<Archive, Snapshot[]>();
  for (const a of ARCHIVES) {
    const l = await snapshots(d, dest, a, signal);
    if (l === null) failed("backupReasonUnreachable");
    else lists.set(a, l);
  }
  if (listed && lists.size === ARCHIVES.length) {
    const byMachine = new Map<string, Map<string, Map<Archive, Snapshot[]>>>();
    for (const [a, l] of lists) for (const snap of l) {
      const m = tagOf(snap, "machine");
      const run = tagOf(snap, "run");
      if (!m || !run) continue;
      const runs = byMachine.get(m) ?? new Map<string, Map<Archive, Snapshot[]>>();
      const parts = runs.get(run) ?? new Map<Archive, Snapshot[]>();
      parts.set(a, [...(parts.get(a) ?? []), snap]);
      runs.set(run, parts);
      byMachine.set(m, runs);
    }
    const gone = new Map<Archive, string[]>(ARCHIVES.map((a) => [a, []]));
    for (const [m, runs] of byMachine) {
      const has = new Map([...runs].map(([r, p]) => [r, new Set(p.keys())]));
      for (const r of toRemove(has, await whole(m, "daily"), s.backupDailyKeep)) {
        if (await unpublish(m, r, "daily")) for (const [a, snaps] of runs.get(r)!) gone.get(a)!.push(...snaps.map((x) => x.id));
      }
    }
    for (const [a, ids] of gone) {
      if (ids.length && (await restic(d, dest, a, ["forget", ...ids], signal)).code !== 0) failed("backupReasonForget");
      if ((await restic(d, dest, a, ["prune"], signal)).code !== 0) failed("backupReasonPrune");
      if (!ids.length) continue;
      const after = await snapshots(d, dest, a, signal);
      if (after === null) { failed("backupReasonUnreachable"); continue; }
      const left = new Set(after.map((x) => x.id));
      if (ids.some((id) => left.has(id))) failed("backupReasonStill");
      const removed = ids.filter((id) => !left.has(id));
      if (removed.length) await d.sql`update backup_copies set removed_at = ${at} where destination = ${dest.id} and archive = ${a} and ref in ${d.sql(removed)} and removed_at is null`;
    }
  }

  // The full copies (BK13 BK29), by machine and run, a file not finished among them.
  const files = await fullCopies(d, dest, signal);
  if (files === null) failed("backupReasonUnreachable");
  else if (listed) {
    const byMachine = new Map<string, Map<string, Map<Archive, string[]>>>();
    for (const f of files) {
      const [m, a, ...rest] = f.Path.split("/");
      const name = rest.join("/");
      const run = name.match(FULL_NAME)?.[1] ?? name.match(/^(.+)\.partial$/)?.[1];
      if (!m || !run || !(ARCHIVES as readonly string[]).includes(a!)) continue;
      const runs = byMachine.get(m) ?? new Map<string, Map<Archive, string[]>>();
      const parts = runs.get(run) ?? new Map<Archive, string[]>();
      parts.set(a as Archive, [...(parts.get(a as Archive) ?? []), f.Path]);
      runs.set(run, parts);
      byMachine.set(m, runs);
    }
    const gone: string[] = [];
    for (const [m, runs] of byMachine) {
      const has = new Map([...runs].map(([r, p]) => [r, new Set(p.keys())]));
      for (const r of toRemove(has, await whole(m, "full"), s.backupFullKeep)) if (await unpublish(m, r, "full")) for (const paths of runs.get(r)!.values()) gone.push(...paths);
    }
    for (const p of gone) if ((await rclone(d, ["deletefile", `${dest.remote}/full/${p}`], signal)).code !== 0) failed("backupReasonStill");
    if (gone.length) {
      const after = await fullCopies(d, dest, signal);
      if (after === null) failed("backupReasonUnreachable");
      else {
        const left = new Set(after.map((f) => f.Path));
        if (gone.some((p) => left.has(p))) failed("backupReasonStill");
        const removed = gone.filter((p) => !left.has(p)).map((p) => `${dest.remote}/full/${p}`);
        if (removed.length) await d.sql`update backup_copies set removed_at = ${at} where destination = ${dest.id} and ref in ${d.sql(removed)} and removed_at is null`;
      }
    }
  }
  if (signal?.aborted) return "failed";
  if (!why.key) { await workOk(d.sql, d.machine, "remove", at); return "ok"; }
  await workFailed(d.sql, s, d.machine, "remove", { key: why.key }, at, { what: (w) => removalLine(s, w) });
  return "failed";
}

/** The removal's failure as the Backup page says it (BK32). */
export function removalLine(s: Settings, w: Work): WarningSaid {
  return {
    key: "backupRemovalFailed",
    slots: {
      headline: { key: "backupRemovalHeadline" }, reasons: w.reason ?? { key: "backupReasonStill" },
      time: shownTime(s, new Date(w.failing_since ?? 0)), when: { key: "backupAtTime", slots: { time: shownTime(s, new Date(w.next_try_at ?? 0)) } },
    },
  };
}

/**
 * The archive checks (BK26 BK22): each archive at each destination in use whose last check is older than the Archive
 * check period, or which holds copies and was never checked; restic reads every pack's data, and each full copy there
 * is read whole and compared with its recorded size and SHA-256. Each copy is good or not as its check said. True when
 * every check that ran passed.
 */
export async function checkArchives(d: BackupDeps, force = false, signal?: AbortSignal): Promise<boolean> {
  const s = readSettings(d.home.settings).settings;
  const at = d.clock.now();
  const due = await dueChecks(d, force);
  if (!due.length) return true;
  let all = true;
  for (const { dest, archive: a, copies } of due) {
    const daily = (await restic(d, dest, a, ["check", "--read-data"], signal)).code === 0;
    if (signal?.aborted) return all;
    await d.sql`update backup_copies set bad = ${!daily} where destination = ${dest.id} and archive = ${a} and kind = 'daily' and removed_at is null`;
    let ok = daily;
    for (const c of copies.filter((c) => c.kind === "full")) {
      const good = (await remoteSize(d, c.ref, signal)) === Number(c.size) && (await remoteSum(d, c.ref, signal)) === c.sha256;
      if (signal?.aborted) return all;
      await d.sql`update backup_copies set bad = ${!good} where id = ${c.id}`;
      ok &&= good;
    }
    // The archive's check is restic's: a full copy's is its own (`bad`).
    await d.sql`insert into backup_checks (destination, archive, at, ok) values (${dest.id}, ${a}, ${at}, ${daily})
                on conflict (destination, archive) do update set at = excluded.at, ok = excluded.ok`;
    if (!ok) all = false;
  }
  if (all) await workOk(d.sql, d.machine, "check", at);
  else await workFailed(d.sql, s, d.machine, "check", { key: "backupReasonCheck" }, at);
  return all;
}

/** The archives whose check is due now, with their copies: never checked and holding copies, or checked a period ago. */
export async function dueChecks(d: BackupDeps, force: boolean): Promise<{ dest: Dest; archive: Archive; copies: { id: number; kind: string; ref: string; size: number; sha256: string }[] }[]> {
  const s = readSettings(d.home.settings).settings;
  const at = d.clock.now();
  const out = [];
  for (const dest of await inUse(d.sql)) {
    for (const a of ARCHIVES) {
      const last = (await d.sql`select at from backup_checks where destination = ${dest.id} and archive = ${a}` as { at: Date }[])[0];
      const copies = (await d.sql`select id, kind, ref, size, sha256 from backup_copies where destination = ${dest.id} and archive = ${a} and removed_at is null` as { id: number; kind: string; ref: string; size: number; sha256: string }[]);
      const due = last ? at.getTime() - new Date(last.at).getTime() >= s.backupCheckPeriod * 86_400_000 : copies.length > 0;
      if (due || (force && copies.length)) out.push({ dest, archive: a, copies });
    }
  }
  return out;
}

/** A copy a read found unreadable, or not the bytes that were sent: not good until a check passes again (BK26). */
export async function markBad(sql: SQL, copy: number): Promise<void> {
  await sql`update backup_copies set bad = true where id = ${copy}`;
}

/** One part of a run as goodness sees it: its archive and format, whether a read found it bad, and the latest check of its archive there (null for none). */
export interface PartState { archive: Archive; kind: string; bad: boolean; check: boolean | null }

/**
 * The one definition of a good run (BK26 BK29 BK22 BK12 BK15 BK16): every part its name holds landed, and none of them
 * found bad by a read; a daily part is not good either while the latest check of its archive at its destination
 * failed, copies made after that check among them, until a check passes. `checked` also asks that each archive was
 * checked there. Removal keeps these runs, the switch and General's lines wait for them, the picker shows them and a
 * restore reads them; a whole restore, which may have no store, judges its candidates by what it read of them.
 */
export function isGood(run: string, parts: PartState[], o: { checked?: boolean } = {}): boolean {
  return partsOf(run).length > 0 && partsOf(run).every((a) => parts.some((p) => p.archive === a))
    && parts.every((p) => !p.bad && !(p.kind === "daily" && p.check === false) && (!o.checked || p.check !== null));
}

export interface GoodRun { run: string; kind: string; at: Date; parts: Archive[] }

/** The good runs of one machine at one destination as the store has them, newest first (`isGood`); `checked` unless false. */
export async function goodRuns(sql: SQL, dest: number, machine: string, o: { kind?: string; checked?: boolean } = {}): Promise<GoodRun[]> {
  const rows = await sql`select c.run, c.kind, c.archive, c.made_at, c.bad, k.ok as check from backup_copies c
                         left join backup_checks k on k.destination = c.destination and k.archive = c.archive
                         where c.destination = ${dest} and c.machine = ${machine} and c.removed_at is null` as { run: string; kind: string; archive: Archive; made_at: Date; bad: boolean; check: boolean | null }[];
  const runs = new Map<string, { run: string; kind: string; at: Date; parts: PartState[] }>();
  for (const r of rows) {
    const run = runs.get(`${r.kind}:${r.run}`) ?? { run: r.run, kind: r.kind, at: new Date(r.made_at), parts: [] };
    run.parts.push({ archive: r.archive, kind: r.kind, bad: r.bad, check: r.check });
    runs.set(`${r.kind}:${r.run}`, run);
  }
  return [...runs.values()]
    .filter((r) => (o.kind === undefined || r.kind === o.kind) && isGood(r.run, r.parts, { checked: o.checked !== false }))
    .sort((x, y) => y.run.localeCompare(x.run))
    .map((r) => ({ run: r.run, kind: r.kind, at: r.at, parts: r.parts.map((p) => p.archive) }));
}

/** When the newest good run holding one machine's archive at one destination was made, or null (BK23 BK21). */
export async function lastGood(d: { sql: SQL }, dest: number, machine: string, archive: Archive): Promise<Date | null> {
  return (await goodRuns(d.sql, dest, machine)).find((r) => r.parts.includes(archive))?.at ?? null;
}

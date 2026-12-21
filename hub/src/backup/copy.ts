import { moveHistory } from "./history.ts";
import { goodRuns } from "./keep.ts";
import type { SQL } from "bun";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ChatApp, Platform } from "../chat/app.ts";
import type { Clock } from "../clock.ts";
import { linkFree, machineLogin, type Home } from "../home.ts";
import type { Log } from "../log.ts";
import { joinedTo } from "../machines/joined.ts";
import type { Machine } from "../prerequisites.ts";
import type { Runner } from "../runner.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { settleWarnings, type Said, type WarningSaid } from "../store/store.ts";
import { machineShown } from "../sync/copies.ts";
import { contentsOf, dumpDatabase, ticksOf, unsentBundles, type Contents } from "./contents.ts";
import { ARCHIVES, fetchKeys, inUse, keyLeaf, type Archive } from "./keys.ts";
import { backupFolder, installTools, literal, pipeline, runTool, toolEnv, toolPath, within, type Ran } from "./programs.ts";

// One machine's copy (BK09 BK10 BK07 BK25 BK27): a daily copy of each archive it copies is a restic backup into that
// archive's repository at each destination in use, tagged with the machine and the run it belongs to; a full copy, once
// the full copy period has passed since the machine's last one, is one sealed file per archive. A run's name says which
// archives it holds. Only once every one of them landed in one format at a destination is the run's status written
// there, and its copies into the store: a run is recoverable by that status alone, read at the destination with the
// recovery file, and an incomplete one, such as a snapshot restic left with files it could not read, never is (BK29
// BK16). A daily copy that fails stays due and is tried again after the first retry wait, doubling up to the longest,
// and at once when the destination answers again; a full copy that fails waits for the next day, and the daily copy
// stands.

export interface BackupDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  /** This machine's name in the household. */
  machine: string;
  /** Where restic, rclone, openssl, tar and git are: the machine's own PATH. */
  programs: Machine;
  /** What installs the backup's tools at setup (BK20). */
  runner?: Runner;
  /** Whose install commands those are: this machine's own platform when none. */
  platform?: NodeJS.Platform;
  log?: Log;
  apps?: Partial<Record<Platform, ChatApp>>;
  /** A connection of the store's of its own, which the restore lock is held on (BK33); this machine's login when none. */
  own?: () => SQL;
  /** Called between the two database dumps, where a test writes to show both read one snapshot (BK28). */
  between?: () => Promise<void>;
}

export interface Dest { id: number; remote: string; name: string; state: string }

export const NOT_RUN: Ran = { code: -1, out: "", bytes: new Uint8Array(), err: "", stopped: false };

/** restic on one archive at one destination, through rclone, with that archive's key: the one way restic starts. */
export async function restic(d: Pick<BackupDeps, "home" | "programs">, dest: Pick<Dest, "remote">, archive: Archive, args: string[], signal?: AbortSignal): Promise<Ran> {
  const program = toolPath(d.programs, "restic");
  const rclone = toolPath(d.programs, "rclone");
  const key = keyLeaf(d.home, archive);
  if (!program || !rclone || !key) return NOT_RUN;
  return await runTool([program, "-r", `rclone:${dest.remote}/${archive}`, "--password-file", key, "-o", `rclone.program=${rclone}`,
    "--cache-dir", join(backupFolder(d.home), "cache"), "--retry-lock", "2m", ...args], { env: toolEnv(d.home, d.programs), ...(signal ? { signal } : {}) });
}

/** rclone with the Hub's own config; `stdin` is what `rcat` writes. */
export async function rclone(d: Pick<BackupDeps, "home" | "programs">, args: string[], signal?: AbortSignal, stdin?: Uint8Array): Promise<Ran> {
  const program = toolPath(d.programs, "rclone");
  if (!program) return NOT_RUN;
  return await runTool([program, ...args], { env: toolEnv(d.home, d.programs), ...(signal ? { signal } : {}), ...(stdin ? { stdin } : {}) });
}

/** Whether a destination answers now. */
export const reachable = async (d: Pick<BackupDeps, "home" | "programs">, dest: Pick<Dest, "remote">, signal?: AbortSignal) =>
  (await rclone(d, ["lsf", "--max-depth", "1", "--contimeout", "30s", "--timeout", "60s", "--retries", "1", dest.remote], signal)).code === 0;

/** A time as restic and a file name take it: UTC, to the second. */
const stampOf = (at: Date) => at.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");

/** A run's name: when it was made, then a random part, two runs in one second being two, then the archives it holds. */
export const runName = (at: Date, parts: Archive[]) => `${stampOf(at)}-${randomBytes(4).toString("hex")}-${parts.map((a) => a[0]).join("")}`;

/** The archives a run holds, from its name. */
export const partsOf = (run: string): Archive[] => { const p = run.split("-").at(-1) ?? ""; return ARCHIVES.filter((a) => p.includes(a[0]!)); };

/** One part of a run as its status holds it: a daily copy's snapshot and the paths it holds, or a full copy's file. */
export interface Part { ref: string; home?: string; paths?: string[]; size?: number; sha256?: string }

/** Where a run's status is at a destination: one file per machine, run and format, written after its last part landed. */
export const statusPath = (dest: Pick<Dest, "remote">, machine: string, run: string, kind: string) => `${dest.remote}/runs/${machine}/${run}.${kind}`;

/** The folder of one machine's full copies of an archive at a destination. */
export const fullFolder = (dest: Pick<Dest, "remote">, machine: string, archive: Archive) => `${dest.remote}/full/${machine}/${archive}`;

/** A full copy's file: its run, then the SHA-256 of the sealed file as it was sent, which the name keeps (BK26). */
export const FULL_NAME = /^(.+)\.([0-9a-f]{64})\.tar\.enc$/;

/** The date in the Backup page's zone (BK36), as 2026-11-30. */
export const dayIn = (at: Date, zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/** Whether the full copy period has passed since `last` (BK07): days, weeks or calendar months. */
export function periodPassed(period: string, last: Date | null, now: Date): boolean {
  if (!last) return true;
  const [n, unit] = period.split(" ") as [string, string];
  const next = new Date(last);
  if (unit.startsWith("month")) next.setUTCMonth(next.getUTCMonth() + Number(n));
  else next.setTime(next.getTime() + Number(n) * (unit.startsWith("week") ? 7 : 1) * 86_400_000);
  return now.getTime() >= next.getTime();
}

/** A time as the household reads it, in its zone (BD10). */
export const shownTime = (s: Settings, at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: s.timeZone, dateStyle: "medium", timeStyle: "short" }).format(at);

export interface Work { machine: string; work: string; action: string; due: boolean; tries: number; failing_since: Date | null; next_try_at: Date | null; unreachable: boolean; reason: Said | null; last_ok_at: Date | null; not_before: string | null; attempt: string | null; args: Record<string, unknown> | null }

/** A work that is one at a time on a machine: its copies, its check, its removal. */
export async function workOf(sql: SQL, machine: string, work: string): Promise<Work | null> {
  return (await sql`select * from backup_work where machine = ${machine} and work = ${work} and action = ''` as Work[])[0] ?? null;
}

const ACTIONS: Record<string, Said["key"]> = { daily: "backupActionDaily", full: "backupActionFull", check: "backupActionCheck", remove: "backupRemovalHeadline", cleanup: "backupRemovalHeadline", setup: "backupActionSetUp", restore: "backupActionRestore", yandex: "backupActionYandex" };

/** What a failure's line on the Backup page is kept under: its work, and its action where the work is many. */
export const failureSubject = (work: string, action = "") => (action ? `${work}:${action}` : work);

/**
 * A work that landed: no longer due, and its failure gone from the Backup page, in one transaction (BK21). With an
 * action, only that action's failure is settled, and nothing of it is kept.
 */
export async function workOk(sql: SQL, machine: string, work: string, at: Date, action = ""): Promise<void> {
  await sql.begin(async (tx) => {
    if (action) await tx`delete from backup_work where machine = ${machine} and work = ${work} and action = ${action}`;
    else {
      await tx`insert into backup_work (machine, work, due, tries, last_ok_at) values (${machine}, ${work}, false, 0, ${at})
               on conflict (machine, work, action) do update set due = false, tries = 0, failing_since = null, next_try_at = null, unreachable = false, reason = null,
                 last_ok_at = excluded.last_ok_at, not_before = null, attempt = null, args = null`;
    }
    await settleWarnings(tx as unknown as SQL, machine, ["backup-failed"], [], at, failureSubject(work, action));
  });
}

/**
 * A work that failed (BK25 BK21): it stays due, its next try after the first retry wait, doubling with each failure up
 * to the longest; `notBefore` instead holds it to a later day (BK27). The Backup page shows it with its Retry, written
 * in the transaction that records the failure, with what the work was asked to do (`args`) and a name of this failure
 * of its own, which the Retry names: a later failure of the same work is another one. `action` keeps a failure of one
 * action apart from another's of the same work.
 */
export async function workFailed(sql: SQL, s: Settings, machine: string, work: string, reason: Said, at: Date, o: { unreachable?: boolean; notBefore?: string; what?: (w: Work) => WarningSaid; args?: Record<string, unknown>; action?: string } = {}): Promise<Work> {
  const name = await machineShown(sql, machine);
  const action = o.action ?? "";
  return await sql.begin(async (tx) => {
    const was = (await tx`select tries from backup_work where machine = ${machine} and work = ${work} and action = ${action} for update` as { tries: number }[])[0];
    const tries = (was?.tries ?? 0) + 1;
    const wait = Math.min(s.backupFirstRetry * 2 ** (tries - 1), s.backupLongestRetry) * 60_000;
    const next = new Date(at.getTime() + wait);
    const row = (await tx`insert into backup_work (machine, work, action, due, tries, failing_since, next_try_at, unreachable, reason, not_before, attempt, args)
              values (${machine}, ${work}, ${action}, true, ${tries}, ${at}, ${next}, ${o.unreachable ?? false}, ${reason}, ${o.notBefore ?? null}, ${randomUUID()}, ${o.args ?? null})
              on conflict (machine, work, action) do update set due = true, tries = excluded.tries, failing_since = coalesce(backup_work.failing_since, excluded.failing_since),
                next_try_at = excluded.next_try_at, unreachable = excluded.unreachable, reason = excluded.reason, not_before = excluded.not_before,
                attempt = excluded.attempt, args = excluded.args
              returning *` as Work[])[0]!;
    await settleWarnings(tx as unknown as SQL, machine, ["backup-failed"], [{
      kind: "backup-failed", subject: failureSubject(work, action),
      what: o.what?.(row) ?? { key: "backupActionFailed", slots: { machine: name, action: { key: ACTIONS[work] ?? "backupActionDaily" }, line: reason, n: tries, time: shownTime(s, at) } },
      todo: { key: "backupRetry" }, facts: [],
    }], at, failureSubject(work, action));
    return row;
  });
}

export interface CopyResult { daily: "ok" | "failed" | "off" | "stopped"; full: "ok" | "failed" | "off" | "not-due" | "stopped"; run: string }

/** The scratch folder a copy stages its database parts and bundles in, emptied before and after. */
function stage(home: Home): string {
  const dir = join(backupFolder(home), "stage");
  if (linkFree(home.root, dir) === "ok") rmSync(dir, { recursive: true, force: true });
  backupFolder(home);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

/** The full copy period has passed, or a full copy failed, a forced one among them, and nothing holds it to a later day (BK07 BK27). */
async function fullDue(d: BackupDeps, s: Settings, now: Date): Promise<boolean> {
  if (s.backupFull === "off") return false;
  const w = await workOf(d.sql, d.machine, "full");
  if (w?.not_before && dayIn(now, s.backupZone) < w.not_before) return false;
  return !!w?.due || periodPassed(s.backupFullPeriod, w?.last_ok_at ? new Date(w.last_ok_at) : null, now);
}

/**
 * The SHA-256 of a file at a destination, read from its data: without `--download` rclone asks the backend, and one
 * without SHA-256, as Yandex Disk keeps MD5 only, returns no hash; with it, the file is downloaded and hashed locally,
 * which works for any remote (rclone 1.75.0, "rclone hashsum --help").
 */
export async function remoteSum(d: Pick<BackupDeps, "home" | "programs">, path: string, signal?: AbortSignal): Promise<string | null> {
  const r = await rclone(d, ["hashsum", "sha256", "--download", path], signal);
  const sum = r.code === 0 ? r.out.trim().split(/\s+/)[0] ?? "" : "";
  return /^[0-9a-f]{64}$/.test(sum) ? sum : null;
}

/** The size of a file at a destination, or null when it cannot be listed. */
export async function remoteSize(d: Pick<BackupDeps, "home" | "programs">, path: string, signal?: AbortSignal): Promise<number | null> {
  const r = await rclone(d, ["lsjson", path], signal);
  try { return r.code === 0 ? (JSON.parse(r.out) as { Size: number }[])[0]?.Size ?? null : null; } catch { return null; }
}

/**
 * A full copy on its way (BK10 BK11 BK26): tar's output through openssl into rclone, the Hub in the middle counting the
 * sealed file's size and SHA-256 as it passes. It lands under a name of its own first; only once all three ended well
 * and the destination holds those very bytes does it take its full name, which carries the SHA-256. Anything less is
 * removed with the run, so a short file never counts as a copy.
 */
async function sendFull(d: BackupDeps, dest: Dest, archive: Archive, run: string, c: Contents, signal?: AbortSignal): Promise<Part | null> {
  const tar = toolPath(d.programs, "tar");
  const openssl = toolPath(d.programs, "openssl");
  const rc = toolPath(d.programs, "rclone");
  const key = keyLeaf(d.home, archive);
  if (!tar || !openssl || !rc || !key) return null;
  const folder = fullFolder(dest, d.machine, archive);
  const partial = `${folder}/${run}.partial`;
  const rel = (p: string) => p.replace(/^\/+/, "");
  const hash = new Bun.CryptoHasher("sha256");
  let size = 0;
  const sent = await pipeline([
    // Names given to tar to archive are taken literally by bsdtar and GNU tar alike; exclusions are patterns.
    // A name left out anywhere under a folder: tar's `*` takes in the slashes between (GNU tar and bsdtar alike).
    [tar, "-cf", "-", "-C", "/", ...c.excludes.map((e) => `--exclude=${literal(rel(e))}`), ...c.named.map((n) => `--exclude=${literal(rel(n.under))}/*/${literal(n.name)}`), ...c.paths.map(rel)],
    [openssl, "enc", "-aes-256-cbc", "-pbkdf2", "-salt", "-pass", `file:${key}`],
    [rc, "rcat", partial],
  ], { env: toolEnv(d.home, d.programs), ...(signal ? { signal } : {}), tap: { after: 1, see: (chunk) => { hash.update(chunk); size += chunk.length; } } });
  const sha256 = hash.digest("hex");
  const whole = sent.ok && (await remoteSize(d, partial, signal)) === size && (await remoteSum(d, partial, signal)) === sha256;
  const ref = `${folder}/${run}.${sha256}.tar.enc`;
  // What did land and is not whole goes with the run's cleanup (`cleanUnpublished`).
  return whole && (await rclone(d, ["moveto", partial, ref], signal)).code === 0 ? { ref, size, sha256, home: d.home.root } : null;
}

/**
 * A run's parts in one format, all landed at a destination: its status written there, then its copies into the store
 * in one transaction (BK29 BK16). False when the status could not be written, and the run is not recoverable there.
 */
async function publish(d: BackupDeps, dest: Dest, run: string, kind: "daily" | "full", parts: Map<Archive, Part>, at: Date, signal?: AbortSignal): Promise<boolean> {
  const status = new TextEncoder().encode(JSON.stringify(Object.fromEntries(parts)));
  if ((await rclone(d, ["rcat", statusPath(dest, d.machine, run, kind)], signal, status)).code !== 0) return false;
  await d.sql.begin(async (tx) => {
    for (const [a, p] of parts) {
      await tx`insert into backup_copies (destination, machine, archive, kind, run, made_at, ref, size, sha256) values (${dest.id}, ${d.machine}, ${a}, ${kind}, ${run}, ${at}, ${p.ref}, ${p.size ?? null}, ${p.sha256 ?? null})`;
    }
  });
  return true;
}

/**
 * This machine's runs at a destination that never got their status (X25 BK29 BK13): each snapshot and full copy file
 * of them goes, a published run's never. A machine makes one run at a time, so once its run ended, every run of its
 * own with no status there failed, its halves that landed kept by nothing. False when something could not be looked
 * at or removed: the next copy's cleanup tries again.
 */
async function cleanUnpublished(d: BackupDeps, dest: Dest, signal: AbortSignal): Promise<boolean> {
  const statuses = await rclone(d, ["lsf", "--files-only", `${dest.remote}/runs/${d.machine}`], signal);
  // None yet is rclone's exit code 3, "Directory not found".
  if (statuses.code !== 0 && statuses.code !== 3) return false;
  const published = new Set(statuses.code === 0 ? statuses.out.split("\n").filter(Boolean) : []);
  // Retention removes a published status before its files. Those runs remain retention's work, even if a failed
  // deletion left a half behind: cleanup owns only runs that were never published.
  for (const row of await d.sql`select distinct run, kind from backup_copies where destination = ${dest.id} and machine = ${d.machine}` as { run: string; kind: string }[]) published.add(`${row.run}.${row.kind}`);
  const runOf = (tags: string[] = []) => tags.find((t) => t.startsWith("run="))?.slice(4) ?? null;
  let clean = true;
  for (const a of ARCHIVES) {
    const listed = await restic(d, dest, a, ["snapshots", "--json", "--tag", `machine=${d.machine}`], signal);
    let snaps: { id: string; tags?: string[] }[] | null = null;
    try { snaps = listed.code === 0 ? JSON.parse(listed.out) : listed.code === 10 ? [] : null; } catch { /* unread */ }
    const left = (snaps ?? []).filter((x) => { const run = runOf(x.tags); return run && !published.has(`${run}.daily`); }).map((x) => x.id);
    if (!snaps || (left.length && (await restic(d, dest, a, ["forget", ...left], signal)).code !== 0)) clean = false;
    const folder = fullFolder(dest, d.machine, a);
    const files = await rclone(d, ["lsf", "--files-only", folder], signal);
    if (files.code !== 0 && files.code !== 3) { clean = false; continue; }
    for (const f of files.code === 0 ? files.out.split("\n").filter(Boolean) : []) {
      const run = f.match(FULL_NAME)?.[1] ?? f.match(/^(.+)\.partial$/)?.[1];
      if (run && !published.has(`${run}.full`) && (await rclone(d, ["deletefile", `${folder}/${f}`], signal)).code !== 0) clean = false;
    }
  }
  return clean;
}

/** Failed unpublished cleanup stays due independently of the next copy (X25 BK13). */
export async function cleanRuns(d: BackupDeps, signal?: AbortSignal): Promise<void> {
  const ok = await within(d.clock, 10, signal, async (limit) => {
    let clean = true;
    for (const dest of await inUse(d.sql)) clean = (await cleanUnpublished(d, dest, limit)) && clean;
    return clean;
  });
  if (signal?.aborted) return;
  if (ok) await workOk(d.sql, d.machine, "cleanup", d.clock.now());
  else await workFailed(d.sql, readSettings(d.home.settings).settings, d.machine, "cleanup", { key: "backupReasonStill" }, d.clock.now());
}

/**
 * This machine's copy now, to every destination in use (BK22): the daily copy when it is on, and with it a full copy
 * when one is due. Back up now always makes one: with the daily copy off, the full copy, due or not, with both copies
 * off too, as it needs no archive's repository (BK08). Each copy lands as its own row; a failure is recorded on the
 * machine's work, never thrown. A stop leaves the work due. The halves of a run that never got its status go after it,
 * within the job's stop and its time.
 */
export async function copyNow(d: BackupDeps, o: { manual?: boolean; signal?: AbortSignal } = {}): Promise<CopyResult> {
  const s = readSettings(d.home.settings).settings;
  const at = d.clock.now();
  const forced = !!o.manual && s.backupDaily === "off";
  const wantFull = forced || (await fullDue(d, s, at));
  const result: CopyResult = { daily: s.backupDaily === "on" ? "ok" : "off", full: s.backupFull === "off" && !forced ? "off" : wantFull ? "ok" : "not-due", run: "" };
  if (result.daily === "off" && result.full !== "ok") return result;
  const dests = await inUse(d.sql);
  if (!dests.length) return result;
  const fail = async (reason: Said["key"] | Said, unreachable = false) => {
    const words: Said = typeof reason === "string" ? { key: reason } : reason;
    if (o.signal?.aborted) {
      // Stopped, not failed: the work stays due and runs again at once.
      for (const w of ["daily", "full"] as const) if (result[w] === "ok") { result[w] = "stopped"; await d.sql`insert into backup_work (machine, work, due, next_try_at) values (${d.machine}, ${w}, true, ${at}) on conflict (machine, work, action) do update set due = true, next_try_at = excluded.next_try_at`; }
      return result;
    }
    if (result.daily === "ok") { result.daily = "failed"; await workFailed(d.sql, s, d.machine, "daily", words, at, { unreachable }); }
    if (result.full === "ok") { result.full = "failed"; await workFailed(d.sql, s, d.machine, "full", words, at, { unreachable, notBefore: dayIn(new Date(at.getTime() + 86_400_000), s.backupZone) }); }
    return result;
  };
  const tools = await installTools(d, o.signal);
  if (tools !== true) return await fail(tools || "backupReasonTools");
  if (!(await fetchKeys(d.home, d.sql, o.signal))) return await fail("backupReasonNoKeys");
  const dir = stage(d.home);
  try {
    const ticks = await ticksOf(d.sql, d.machine);
    const secrets = s.backupSecrets === "on";
    const main = joinedTo(d.home) === null;
    const staged = main && (ticks.notes || ticks.chats) ? await dumpDatabase(d.home, d.programs, d.machine, dir, { at, ...(d.between ? { between: d.between } : {}), ...(o.signal ? { signal: o.signal } : {}) }) : {};
    if (staged === null) return await fail("backupReasonDump");
    const bundles = await unsentBundles(d.home, d.sql, d.programs, dir, o.signal);
    // Changes that could not be collected are a failed copy: the copy without them never stands in for one with them (BK37).
    if (bundles === null) return await fail("backupReasonUnsent");
    const contents = new Map<Archive, Contents>();
    for (const a of ARCHIVES) { const c = await contentsOf(d.home, d.sql, a, ticks, staged, bundles, secrets); if (c) contents.set(a, c); }
    if (!contents.size) return result;
    const run = runName(at, [...contents.keys()]);
    result.run = run;
    await d.sql`insert into backup_runs (machine, run) values (${d.machine}, ${run}) on conflict (machine) do update set run = excluded.run`;
    let dailyBad: Said["key"] | null = null;
    let fullBad: Said["key"] | null = null;
    const why = async (dest: Dest) => ((await reachable(d, dest, o.signal)) ? "backupReasonCopy" : "backupReasonUnreachable") as Said["key"];
    for (const dest of dests) {
      const landed = { daily: new Map<Archive, Part>(), full: new Map<Archive, Part>() };
      for (const [archive, c] of contents) {
        if (result.daily === "ok") {
          // Paths named to restic are taken as they are; an exclusion is a pattern, so its own characters are escaped.
          const r = await restic(d, dest, archive, ["backup", "--json", "--host", d.machine, "--tag", `machine=${d.machine}`, "--tag", `run=${run}`,
            "--time", at.toISOString().slice(0, 19).replace("T", " "), ...c.excludes.flatMap((e) => ["--exclude", literal(e)]),
            ...c.named.flatMap((n) => ["--exclude", `${literal(n.under)}/**/${literal(n.name)}`]), "--", ...c.paths], o.signal);
          const summary = r.out.trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((j) => j?.message_type === "summary");
          // restic exits 3 when some files could not be read, and stores the rest: never recoverable, as no status
          // names it, and it goes with the run's cleanup.
          if (r.code === 0 && summary?.snapshot_id) landed.daily.set(archive, { ref: summary.snapshot_id, paths: c.paths, home: d.home.root });
          else dailyBad = await why(dest);
        }
        if (result.full === "ok") {
          const sent = await sendFull(d, dest, archive, run, c, o.signal);
          if (sent) landed.full.set(archive, sent);
          else fullBad = await why(dest);
        }
      }
      if (result.daily === "ok" && landed.daily.size === contents.size && !(await publish(d, dest, run, "daily", landed.daily, at, o.signal))) dailyBad = await why(dest);
      if (result.full === "ok" && landed.full.size === contents.size && !(await publish(d, dest, run, "full", landed.full, at, o.signal))) fullBad = await why(dest);
    }
    if (o.signal?.aborted) return await fail("backupReasonCopy");
    if (result.daily === "ok") {
      if (dailyBad) { result.daily = "failed"; await workFailed(d.sql, s, d.machine, "daily", { key: dailyBad }, at, { unreachable: dailyBad === "backupReasonUnreachable" }); }
      else await workOk(d.sql, d.machine, "daily", at);
    }
    if (result.full === "ok") {
      // A full copy that failed is due again the next day; the daily copy stands (BK27).
      if (fullBad) { result.full = "failed"; await workFailed(d.sql, s, d.machine, "full", { key: fullBad }, at, { notBefore: dayIn(new Date(at.getTime() + 86_400_000), s.backupZone) }); }
      else await workOk(d.sql, d.machine, "full", at);
    }
    // A published, good whole run contains the exact snapshot selected for removal.
    if (main && ticks.notes && ticks.chats && staged.old?.length && !o.signal?.aborted) {
      const landed = await Promise.all(dests.map((dest) => goodRuns(d.sql, dest.id, d.machine, { checked: false })));
      if (landed.some((runs) => runs.some((r) => r.run === run && r.parts.includes("chats")))) {
        await moveHistory(d.sql, d.home.settings, staged.old, at, d.log, o.signal);
      }
    }
    return result;
  } finally {
    if (result.run && !o.signal?.aborted) await cleanRuns(d, o.signal);
    if (linkFree(d.home.root, dir) === "ok") rmSync(dir, { recursive: true, force: true });
  }
}

/** The connection the restore lock is held on: one of its own, never the shared one whose statements go one at a time. */
export const ownConnection = (d: Pick<BackupDeps, "home" | "machine" | "own">): SQL => d.own?.() ?? connect(d.home, machineLogin(d.machine), undefined, 1);

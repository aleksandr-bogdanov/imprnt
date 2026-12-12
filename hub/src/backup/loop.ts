import { asJob } from "../chat/jobs.ts";
import { toGeneral } from "../chat/posts.ts";
import { joinedTo } from "../machines/joined.ts";
import { allowed, readSettings, type Settings } from "../settings/settings.ts";
import { machineShown } from "../sync/copies.ts";
import { line } from "../text/catalog.ts";
import { ticksOf } from "./contents.ts";
import { cleanRuns, copyNow, dayIn, partsOf, reachable, workFailed, workOf, type BackupDeps } from "./copy.ts";
import { checkArchives, dueChecks, goodRuns, lastGood, removeOld } from "./keep.ts";
import { SETUP_LOCK } from "./destinations.ts";
import { ARCHIVES, fetchKeys, inUse, writeRecovery, type Archive } from "./keys.ts";
import { answerRestores } from "./restore.ts";

// When copies are made (BK05 BK08 BK36 BK38 BK25), on every machine's own tick, as its vault sync is: the main machine
// asks every machine for its copy once the daily time has passed in the Backup page's zone, through the store, and
// each machine answers the requests made for it at its next tick. A request waits in the store for a machine that is
// off, and the main machine, started after a daily time it missed, asks at its first tick. A copy that failed is tried
// again when its wait has passed, and at once when its destination answers again, looked at once a minute. The main
// machine then checks the archives, finishes a switch of destination, removes old copies after the day's copies, and
// tells General of an archive with no good copy for the warning time (BK26 BK22 BK12 BK23). Each piece of backup work
// is a job of the household's General, as the sync's merges are (CH17 IH30): a retirement and the runtime's stop end it
// through its stopper, which reaches every program it runs, and wait for it.

export interface Loop { idle(): Promise<void>; stop(): Promise<void> }

export function startBackup(d: BackupDeps): Loop {
  let running: Promise<void> | null = null;
  let stopped = false;
  const stop = new AbortController();
  const state: TickState = { lastProbe: 0 };
  const stopTick = d.clock.every(1000, () => {
    if (running || stopped) return;
    running = backupTick(d, state, stop.signal).catch((e) => { d.log?.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { running = null; });
  });
  return {
    idle: async () => { await running; },
    async stop() { stopped = true; stopTick(); stop.abort(); await running; },
  };
}

export interface TickState { lastProbe: number; started?: boolean; removalWaits?: number }

/** The instant the daily time last passed, and its date, in `zone` (BK36). */
export function lastDailyTime(now: Date, time: string, zone: string): { day: string; at: Date } {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const offset = (t: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - t;
  };
  const on = (day: string) => {
    const [y, mo, da] = day.split("-").map(Number) as [number, number, number];
    const wall = Date.UTC(y, mo - 1, da, h, m);
    let t = wall - offset(wall);
    t = wall - offset(t);
    return new Date(t);
  };
  let day = dayIn(now, zone);
  let at = on(day);
  if (at > now) { day = dayIn(new Date(at.getTime() - 86_400_000), zone); at = on(day); }
  return { day, at };
}

/** Back up now: one request for every machine the Hub expects, each of which makes a copy (BK08). */
export async function askNow(d: Pick<BackupDeps, "sql" | "clock">): Promise<void> {
  await d.sql`insert into backup_requests (machine, asked_at, manual) select machine, ${d.clock.now()}, true from machines where state = 'joined'`;
}

/** The main machine's daily asks: once the daily time has passed, every machine is asked once for that day (BK05 BK38). */
async function askDaily(d: BackupDeps, s: Settings): Promise<void> {
  if (s.backupDaily === "off" && s.backupFull === "off") return;
  const { day, at } = lastDailyTime(d.clock.now(), s.backupTime, s.backupZone);
  // A destination picked after that time had nothing to copy then.
  const first = (await d.sql`select min(picked_at) as at from backup_destinations` as { at: Date | null }[])[0]?.at;
  if (!first || new Date(first) > at) return;
  await d.sql.begin(async (tx) => {
    const made = await tx`insert into backup_days (day, asked_at) values (${day}, ${d.clock.now()}) on conflict (day) do nothing returning day`;
    if (made.length) await tx`insert into backup_requests (machine, asked_at) select machine, ${d.clock.now()} from machines where state = 'joined'`;
  });
}

/**
 * Runs a piece of backup work as a job of the household's General (CH17 IH30): admitted through the job seam, its stop
 * reaching the work through one signal, together with the runtime's. Null, with nothing run, when no job is admitted.
 */
export async function backupJob<T>(d: BackupDeps, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<{ done: T } | null> {
  const chat = (await d.sql`select id from chats where general and state = 'open' and gone_at is null order by person, id limit 1` as { id: number }[])[0];
  if (!chat) return null;
  const stop = new AbortController();
  const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  // Not a Stop on the Board: a stopped copy would only be asked again; a retirement and the runtime stop it.
  const r = await asJob(d.sql, { chat: Number(chat.id), kind: "backup", label: line("jobBackup"), machine: d.machine, at: d.clock.now(), cancellable: false }, stop, () => work(both), () => d.clock.now());
  return r && "done" in r ? { done: r.done as T } : null;
}

/** One tick of a machine's backup. */
export async function backupTick(d: BackupDeps, state: TickState, signal?: AbortSignal): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const main = joinedTo(d.home) === null;
  if (!state.started) {
    // A request or a file's restore this machine took and never finished, as a process that ended would leave, is this
    // machine's to make again.
    await d.sql`update backup_requests set started_at = null where machine = ${d.machine} and started_at is not null and done_at is null`;
    await d.sql`update backup_restores set started_at = null where machine = ${d.machine} and started_at is not null and done_at is null`;
    state.started = true;
  }
  if (!main) await fetchKeys(d.home, d.sql, signal);
  if (main) await askDaily(d, s);
  await answer(d, state, signal);
  const cleanup = await workOf(d.sql, d.machine, "cleanup");
  if (cleanup?.due && cleanup.next_try_at && new Date(cleanup.next_try_at) <= d.clock.now()) await backupJob(d, signal, (sig) => cleanRuns(d, sig));
  // A file a person restores from this machine's copy on the Backup page (BK15).
  if ((await d.sql`select 1 from backup_restores where machine = ${d.machine} and started_at is null limit 1`).length) await backupJob(d, signal, (sig) => answerRestores(d, sig));
  if (!main) return;
  // A job only for work that runs now: an idle tick admits none.
  const check = await workOf(d.sql, d.machine, "check");
  const force = !!check?.due && check.next_try_at !== null && new Date(check.next_try_at) <= d.clock.now();
  if ((await dueChecks(d, force)).length) await backupJob(d, signal, (sig) => checkArchives(d, force, sig));
  await switchDone(d);
  const remove = await removalDue(d, state);
  if (remove) await backupJob(d, signal, (sig) => removal(d, state, remove, sig));
  await tell(d, s);
}

/**
 * This machine's requests, and its copy still due once its wait has passed or its destination answers again (BK25). A
 * request taken always ends with its outcome: one a stop interrupted is given back to be made at the next start.
 */
async function answer(d: BackupDeps, state: TickState, signal?: AbortSignal): Promise<void> {
  const now = d.clock.now();
  if (!(await d.sql`select 1 from backup_requests where machine = ${d.machine} and started_at is null limit 1`).length) {
    // A full copy that failed waits for the next day's request (BK27); only the daily copy is tried again here.
    const w = await workOf(d.sql, d.machine, "daily");
    if (!w?.due) return;
    // Running a failed backup again by itself is the Backups permission (X08): off, the failure stays on the Backup
    // page with its Retry, which a person presses.
    if (!allowed(d.home.settings, "backups")) return;
    let go = w.next_try_at !== null && new Date(w.next_try_at) <= now;
    if (!go && w.unreachable && now.getTime() - state.lastProbe >= 60_000) {
      state.lastProbe = now.getTime();
      const dests = await inUse(d.sql);
      go = dests.length > 0 && (await Promise.all(dests.map((x) => reachable(d, x, signal)))).every(Boolean);
    }
    if (!go) return;
  }
  await backupJob(d, signal, async (sig) => {
    const claimed = await d.sql`update backup_requests set started_at = ${d.clock.now()} where machine = ${d.machine} and started_at is null returning id, manual` as { id: number; manual: boolean }[];
    const ids = claimed.map((q) => Number(q.id));
    let ok = false;
    try {
      const r = await copyNow(d, { manual: claimed.some((q) => q.manual), signal: sig });
      if (r.daily === "stopped" || r.full === "stopped") {
        if (ids.length) await d.sql`update backup_requests set started_at = null where id in ${d.sql(ids)}`;
        return;
      }
      ok = r.daily !== "failed" && r.full !== "failed";
    } catch (e) {
      // A copy that broke stays due, its failure on the Backup page with its Retry.
      await workFailed(d.sql, readSettings(d.home.settings).settings, d.machine, "daily", { key: "backupReasonCopy" }, d.clock.now());
      if (ids.length) await d.sql`update backup_requests set done_at = ${d.clock.now()}, ok = false where id in ${d.sql(ids)}`;
      throw e;
    }
    if (ids.length) await d.sql`update backup_requests set done_at = ${d.clock.now()}, ok = ${ok} where id in ${d.sql(ids)}`;
  });
}

/** Which archives a machine copies: those its ticks name, and those its last run held, unsent shared changes among them (BK37). */
async function archivesOf(d: BackupDeps, machine: string): Promise<Archive[]> {
  const t = await ticksOf(d.sql, machine);
  const last = (await d.sql`select run from backup_runs where machine = ${machine}` as { run: string }[])[0]?.run;
  const held = last ? partsOf(last) : [];
  return ARCHIVES.filter((a) => held.includes(a) || (a === "notes" ? t.notes || t.settings : t.chats));
}

/** The machines the Hub expects. */
async function machinesOf(d: BackupDeps): Promise<string[]> {
  return (await d.sql`select machine from machines where state = 'joined' order by machine` as { machine: string }[]).map((m) => m.machine);
}

/**
 * A new destination takes over once it holds, from every machine, one good run with every archive that machine copies
 * (BK22), never two halves of two runs: the old one stops by itself, its copies stay there (BK35), and the recovery file
 * is written again to open the new one (BK39). Decided under the lock a setup press holds, with both destinations
 * looked at again inside it, so a destination picked meanwhile is never the one that takes over.
 */
async function switchDone(d: BackupDeps): Promise<void> {
  const dests = await inUse(d.sql);
  const trial = dests.find((x) => x.state === "trial");
  const active = dests.find((x) => x.state === "active");
  if (!trial || !active) return;
  for (const m of await machinesOf(d)) {
    const need = await archivesOf(d, m);
    if (!(await goodRuns(d.sql, trial.id, m)).some((r) => need.every((a) => r.parts.includes(a)))) return;
  }
  const switched = await d.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${SETUP_LOCK})`;
    const still = await tx`select 1 from backup_destinations where (id = ${trial.id} and state = 'trial') or (id = ${active.id} and state = 'active')`;
    if (still.length !== 2) return false;
    await tx`update backup_destinations set state = 'stopped', stopped_at = ${d.clock.now()} where id = ${active.id}`;
    await tx`update backup_destinations set state = 'active', switched_from = ${active.id} where id = ${trial.id}`;
    return true;
  });
  if (switched) await writeRecovery(d.home, d.sql);
}

/**
 * Whether removal runs now (BK12 BK32 BK33): after the completed copies, without waiting for offline machines,
 * and again when a failed one's wait has passed; a minute after it last found a restore reading. The day it is for, or
 * true for a retry.
 */
async function removalDue(d: BackupDeps, state: TickState): Promise<string | true | null> {
  if (d.clock.now().getTime() < (state.removalWaits ?? 0)) return null;
  const day = (await d.sql`select day, asked_at from backup_days where removed_at is null order by day limit 1` as { day: string; asked_at: Date }[])[0];
  if (day) {
    return day.day;
  }
  const w = await workOf(d.sql, d.machine, "remove");
  return w?.due && w.next_try_at !== null && new Date(w.next_try_at) <= d.clock.now() ? true : null;
}

/** The removal, and the day it was for marked done; a restore reading, or a stop, leaves the day for later. */
async function removal(d: BackupDeps, state: TickState, day: string | true, signal: AbortSignal): Promise<void> {
  const r = await removeOld(d, signal);
  if (r === "waiting") { state.removalWaits = d.clock.now().getTime() + 60_000; return; }
  if (signal.aborted || day === true) return;
  await d.sql`update backup_days set removed_at = ${d.clock.now()} where removed_at is null and day <= ${day}`;
}

/** An age as General says it: whole days from two on, else hours. */
const age = (ms: number) => ms >= 2 * 86_400_000 ? line("backupAgeDays", { days: Math.floor(ms / 86_400_000) }) : line("backupAgeHours", { hours: Math.floor(ms / 3_600_000) });

/**
 * General's two lines (BK23): an archive of a machine with no good copy at the active destination for the warning
 * time is said once to each person, and once a good copy lands again, that it works again, to the same people (X35).
 */
async function tell(d: BackupDeps, s: Settings): Promise<void> {
  const active = (await inUse(d.sql)).find((x) => x.state === "active");
  if (!active) return;
  const picked = new Date((await d.sql`select picked_at from backup_destinations where id = ${active.id}` as { picked_at: Date }[])[0]!.picked_at);
  const now = d.clock.now();
  const people = (await d.sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id));
  for (const m of await machinesOf(d)) {
    for (const a of await archivesOf(d, m)) {
      const cause = `backup:${a}:${m}`;
      const good = await lastGood(d, active.id, m, a);
      const since = good ?? picked;
      const machine = await machineShown(d.sql, m);
      const archive = a === "notes" ? "backupNotes" : "backupChats";
      if (now.getTime() - since.getTime() >= s.backupWarningTime * 3_600_000) {
        await d.sql.begin(async (tx) => {
          for (const p of people) {
            const fresh = await tx`insert into told (cause, person, at) values (${cause}, ${p}, ${now}) on conflict do nothing returning person`;
            if (fresh.length) await toGeneral(tx, d.apps ?? {}, p, "lineBackupNoGood", { archive: line(archive), machine, age: age(now.getTime() - since.getTime()) }, now);
          }
        });
      } else if (good) {
        await d.sql.begin(async (tx) => {
          const told = await tx`delete from told where cause = ${cause} returning person` as { person: number }[];
          for (const t of told) await toGeneral(tx, d.apps ?? {}, Number(t.person), "lineBackupWorks", { archive: line(archive), machine }, now);
        });
      }
    }
  }
}

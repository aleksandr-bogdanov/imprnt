import type { SQL, TransactionSQL } from "bun";
import { HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { leaderGone } from "../engines/process-tree.ts";
import { stopRecoveredEngine } from "../engines/processes.ts";
import type { Clock } from "../clock.ts";
import type { Preset } from "../engines/presets.ts";
import type { SessionJobs } from "../engines/session.ts";
import { line } from "../text/catalog.ts";
import { slotRules, takeSlot, type Waiter } from "../slots/slots.ts";
import type { ChatApp, Platform } from "./app.ts";

// The jobs a chat started (CH17): each a row in the store with its chat, its kind and what a person reads it as, and a
// way to stop it, held by the process on the machine that runs it. Today's turns and harvests register here; workers,
// council seats and moves register the same way. An archive or a delete asks every job of the chat to stop; each
// machine's chats stop their own and record when each one stopped.

/** The jobs that run an engine for a chat: its turns, its harvests, its handovers, its workers, the sync's merges of a note and what its person's plugins ask a model. */
export const ENGINE_JOBS = ["turn", "harvest", "handover", "worker", "merge", "fix", "image", "plugin"];

/** How each running job of this process stops: a turn through its driver, a harvest through its signal. */
const STOPPERS = new Map<number, () => void | Promise<void>>();

export interface JobRow { id: number; chat: number; kind: string; label: string; machine: string; started_at: Date; stop_asked: boolean; stopped_at: Date | null; cancellable: boolean; stop_by: string | null; slot?: string | null; pid?: number | null }

/**
 * A job that runs an engine names the engine and login it really runs on, which a plan's reading keeps clear of (LG27),
 * and what it waits in line as when it finds no slot (SL23); a harvest that may give its slot to a person's message
 * yields (SL17). `own` is work in the chat's kept-running session, the session itself included, which takes the chat's
 * own slot (SL08).
 */
export interface NewJob { chat: number | null; kind: string; label: string; machine: string; at: Date; cancellable?: boolean; engine?: string; login?: string | null; waiter?: Waiter; yields?: boolean; own?: boolean; holder?: string; launchOwner?: { marker: string; boot: string } }

/**
 * The process that holds a job's stopper when it is not the chats': self-repair's supervisor, a program of its own
 * (SR03). The chats' stop leaves such a job to its holder, which alone can end its work; a job of no chat is the
 * machine's own work, which a retirement waits for as it waits for every job there (IH30).
 */
export const SUPERVISOR = "repair";

/** The jobs that hold a slot on their machine while they run: every one that runs an engine, a kept-running session too (SL08). */
const slotted = (kind: string) => kind === "session" || ENGINE_JOBS.includes(kind);

/**
 * Registers a job that starts now, with how it stops; null when its chat admits none. Admission and a chat's closing
 * are one gate in the store: a job is admitted only while its chat is open, or being made for its starting brief, with
 * its channel there (CH37), and
 * a turn not while the chat's conversation is being changed (CH17 CH44), and no job while a turn of it whose engine
 * may still run holds it (CT17). It holds the chat's row as it is admitted, so a closing or a hold that comes after it
 * finds it, and one that came before refuses it.
 */
export async function startJob(sql: SQL, job: NewJob, stop: () => void | Promise<void>): Promise<number | null> {
  const admitted = await admit(sql, job, stop);
  return admitted === null || admitted === "full" ? null : admitted.id;
}

/**
 * Admits a job as `startJob` does, and gives its chat's row as it was when the job was admitted; "full" when it runs an
 * engine and its machine has no slot for it now, so it waits (SL13).
 */
async function admit(sql: SQL, job: NewJob, stop: () => void | Promise<void>): Promise<{ id: number; chat: Record<string, unknown> } | "full" | null> {
  // One transaction, its own or a savepoint of the caller's, so the row is held between reading the hold and admitting.
  const atomically = <T>(fn: (tx: SQL) => Promise<T>): Promise<T> => ("savepoint" in sql ? (sql as TransactionSQL).savepoint(fn) : sql.begin(fn)) as Promise<T>;
  const admitted = await atomically(async (tx) => {
    // Core's harvests run one chat at a time across the household (HV33), under the same admission as their slots.
    if (job.kind === "harvest") {
      await tx`select pg_advisory_xact_lock(hashtext('imprnt-hub-harvest'))`;
      if ((await tx`select 1 from jobs where kind = 'harvest' and stopped_at is null limit 1`).length) return "full" as const;
    }
    // A machine being retired admits no job either (IH30): its row is held as the job is admitted, as the chat's is.
    if ((await tx`select closed from machines where machine = ${job.machine} for share` as { closed: boolean }[])[0]?.closed) return null;
    // An archived chat is still harvested, and what that saved is shown there with its Undo (HV29 HV13); it takes no other work.
    const c = job.chat === null ? [{ chat: {} }] : await tx`select to_jsonb(c) as chat from chats c where id = ${job.chat}
                       and (state in ('open', 'making') or (state = 'archived' and ${job.kind} in ('harvest', 'zone'))) and gone_at is null
                       and (${job.kind} <> 'turn' or not changing) for share` as { chat: Record<string, unknown> }[];
    if (!c[0]) return null;
    // Read once the row is held, so a hold written before it is seen (CT17). A worker's engine works in a conversation
    // and a folder of its own, so only a turn of the chat's own holds it.
    if ((await tx`select 1 from turn_records where chat = ${job.chat} and owner = 'message' and ended is null and shown = 'alive' limit 1`).length) return null;
    // Its slot, taken in this transaction with its row (SL08 SL13).
    const rules = slotted(job.kind) && job.chat !== null ? slotRules(job.machine) : null;
    const slot = rules === null ? null : await takeSlot(tx, { ...job, chat: job.chat! }, rules);
    if (slot === "full") return "full" as const;
    // Codex key runs without a named login use the household engine home too (LG27).
    const login = job.login ?? (job.engine === "codex" ? HOUSEHOLD_LOGIN : null);
    const j = await tx`insert into jobs (chat, kind, label, machine, started_at, cancellable, engine, login, slot, yields, held_by)
                       values (${job.chat}, ${job.kind}, ${job.label}, ${job.machine}, ${job.at}, ${job.cancellable ?? true}, ${job.engine ?? null}, ${login},
                               ${slot}, ${job.yields ?? false}, ${job.holder ?? null}) returning id` as { id: number }[];
    if (job.launchOwner) await tx`insert into engine_processes (marker, machine, boot, owner_pid, job)
      values (${job.launchOwner.marker}, ${job.machine}, ${job.launchOwner.boot}, ${process.pid}, ${j[0]!.id})`;
    return { id: Number(j[0]!.id), chat: c[0].chat };
  });
  if (admitted === null || admitted === "full") return admitted;
  STOPPERS.set(admitted.id, stop);
  return admitted;
}

/**
 * Runs work as a job of its chat: its stop aborts the work and resolves only once the work has ended, and the job is
 * recorded stopped only then (CH17 CH23). The work is given its chat's row as admitted. Null, with nothing run, when
 * the chat admits no job; `full` when its machine has no slot for it now, and it waits (SL13).
 */
export async function asJob<T>(sql: SQL, job: NewJob, stop: AbortController, work: (chat: Record<string, unknown>, job: number) => Promise<T>, at: () => Date): Promise<{ done: T; full?: never } | { full: true; done?: never } | null> {
  let finished!: () => void;
  const ended = new Promise<void>((resolve) => { finished = resolve; });
  const admitted = await admit(sql, job, () => { stop.abort(); return ended; });
  if (admitted === null) return null;
  if (admitted === "full") return { full: true };
  try { return { done: await work(admitted.chat, admitted.id) }; } finally {
    if (job.launchOwner) await sql`delete from engine_processes where marker = ${job.launchOwner.marker}`;
    await endJob(sql, admitted.id, at());
    finished();
  }
}

/** The jobs taken over on each machine, by id: no runtime stop leaves their work running (WK20). */
const ADOPTED = new Map<number, string>();
const RECOVERED = new Set<number>();

/**
 * A job a process that ended left with work still running, taken over with a way to stop that work, as a worker whose
 * engine outlived its Hub (WK20); `release` lets it go once the work is shown gone by itself.
 */
export function adopt(id: number, machine: string, stop: () => Promise<void>): void {
  if (STOPPERS.has(id)) return;
  // Concurrent requests share a stop; a refused ownership check must be tried again next time.
  let ending: Promise<void> | null = null;
  STOPPERS.set(id, () => (ending ??= stop().finally(() => { ending = null; })));
  ADOPTED.set(id, machine);
}
export const release = (id: number): void => { STOPPERS.delete(id); ADOPTED.delete(id); RECOVERED.delete(id); };

/** Release fallback stoppers before their record owners settle an engine that ended by itself. */
export async function releaseRecoveredJobs(sql: SQL, machine: string): Promise<void> {
  for (const id of RECOVERED) if (ADOPTED.get(id) === machine && !(await sql`select 1 from engine_processes p
    where p.job = ${id} or p.record in (select r.id from turn_records r where r.job = ${id} and r.ended is null) limit 1`).length) release(id);
}

/** After owner-specific recovery, give every remaining saved engine job a working Stop (CH17 CT17). */
export async function adoptEngineJobs(sql: SQL, machine: string, boot: string, holder: string | null = null): Promise<void> {
  // Card presses survive their reader. Reconcile them even when the turn runs in a kept session.
  await sql`update jobs j set stop_asked = true from turn_records r join messages m on m.id = r.message
    join cards c on c.message = case when m.carried > 0 then m.carry_of else m.id end
    where r.job = j.id and j.machine = ${machine} and j.stopped_at is null and c.stop_asked`;
  const rows = await sql`select j.id as job, p.pid, p.boot, p.owner_pid from engine_processes p
    join jobs j on j.id = p.job or j.id in (select r.job from turn_records r where r.id = p.record and r.ended is null)
    where p.machine = ${machine} and j.machine = ${machine} and j.stopped_at is null and j.held_by is not distinct from ${holder}` as { job: number; pid: number | null; boot: string; owner_pid: number }[];
  const jobs = new Map<number, typeof rows>();
  for (const row of rows) { const id = Number(row.job); jobs.set(id, [...(jobs.get(id) ?? []), row]); }
  await releaseRecoveredJobs(sql, machine);
  for (const [id, launches] of jobs) {
    if (holding(id) || !boot || launches.some((r) => r.boot !== boot || r.pid === null || !leaderGone(Number(r.owner_pid)))) continue;
    adopt(id, machine, async () => {
      if (!(await stopRecoveredEngine(sql, machine, boot, Number(launches[0]!.pid), { job: id }))) return;
      release(id);
    });
    RECOVERED.add(id);
  }
}

/** Ends the work of every job taken over on a machine, through its stopper, and waits for it, as a runtime stops (WK20). */
export async function stopAdopted(sql: SQL, machine: string, at: () => Date, only?: ReadonlySet<number>): Promise<void> {
  const mine = [...ADOPTED].filter(([id, m]) => m === machine && (!only || only.has(id))).map(([id]) => id);
  await Promise.all(mine.map(async (id) => {
    await STOPPERS.get(id)?.();
    await endJob(sql, id, at());
  }));
}

/** A recorded group is gone only when the operating system says so; an uncertain lookup keeps the job (HV16). */
export function processMayRun(pid: number | null): boolean {
  if (pid === null) return false;
  if (!Number.isInteger(Number(pid)) || Number(pid) <= 1) return true;
  try { process.kill(-Number(pid), 0); return true; } catch (e) { return (e as { code?: string }).code !== "ESRCH"; }
}

/** Whether this process holds a job's stopper: its work runs here, so nothing else ends it. */
export const holding = (id: number): boolean => STOPPERS.has(id);

/** Changes a chat's conversation only while no turn of it runs, holding its row so that none is admitted meanwhile (CH44 EN15). */
export async function betweenTurns(sql: SQL, chat: number, work: (tx: SQL) => Promise<void>): Promise<boolean> {
  return await sql.begin(async (tx) => {
    await tx`select id from chats where id = ${chat} for update`;
    if ((await tx`select 1 from jobs where chat = ${chat} and kind in ('turn', 'handover') and stopped_at is null limit 1`).length) return false;
    await work(tx);
    return true;
  });
}

/** The process a job's agent runs as, as it starts, which its machine measures (SL27). */
export async function ranAs(sql: SQL, job: number, pid: number): Promise<void> {
  await sql`update jobs set pid = ${pid} where id = ${job}`;
}

/** A job that ended by itself, or was stopped. */
export async function endJob(sql: SQL, id: number, at: Date): Promise<boolean> {
  // Every release path respects outstanding cleanup. A kept session holds only its unfinished
  // answering turn; a completed turn releases its own job while the session stays alive.
  if (!(await sql`update jobs set stopped_at = coalesce(stopped_at, ${at}) where id = ${id}
    and not exists (select 1 from engine_processes p where p.job = ${id}
      or p.record in (select r.id from turn_records r where r.job = ${id} and r.ended is null)) returning id`).length) return false;
  STOPPERS.delete(id);
  ADOPTED.delete(id);
  RECOVERED.delete(id);
  return true;
}

/** What else a chat's closing ends in its own transaction, such as the workers waiting to start (WK30), as each unit registers it. */
type Closing = (tx: SQL, chat: number, state: "archiving" | "deleting", at: Date | null, apps?: Partial<Record<Platform, ChatApp>>) => Promise<void>;
const CLOSING: Closing[] = [];
export const onClosing = (fn: Closing): void => { CLOSING.push(fn); };

/**
 * Closes a chat, for an archive or a delete, and asks every running job of it to stop, in one transaction: a job
 * admitted before it is in the list, and none is admitted after it (CH17 CH23). The jobs asked, which the archived
 * line names.
 */
export async function closeChat(sql: SQL, chat: number, state: "archiving" | "deleting", at: Date | null = null, apps: Partial<Record<Platform, ChatApp>> = {}): Promise<JobRow[]> {
  return await sql.begin(async (tx) => {
    // What the closing ends, and the lines it tells, go with the change of state, once: a step run again after it
    // committed changes nothing more (X35).
    if ((await tx`update chats set state = ${state} where id = ${chat} and state <> ${state} returning id`).length) for (const fn of CLOSING) await fn(tx, chat, state, at, apps);
    return await tx`update jobs set stop_asked = true where chat = ${chat} and stopped_at is null returning *` as JobRow[];
  });
}

/**
 * Closes or opens job admission on a machine. Closing also asks every running job there to stop, in one transaction:
 * a job admitted before it is in the list, and none is admitted after it, until it opens again (IH30).
 */
export async function closeMachine(sql: SQL, machine: string, closed: boolean): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`update machines set closed = ${closed} where machine = ${machine}`;
    if (closed) await tx`update jobs set stop_asked = true where machine = ${machine} and stopped_at is null`;
  });
}

/** How many jobs run on a machine. */
export async function jobsOn(sql: SQL, machine: string): Promise<number> {
  return (await sql`select count(*)::int as n from jobs where machine = ${machine} and stopped_at is null` as { n: number }[])[0]!.n;
}

/** The running jobs of a chat. */
export async function runningJobs(sql: SQL, chat: number): Promise<JobRow[]> {
  return await sql`select * from jobs where chat = ${chat} and stopped_at is null order by id` as JobRow[];
}

/**
 * Stops each job of this machine that was asked to stop, through its own stopper, and records it stopped. A job this
 * process holds no stopper for was left by a process that ended, which ended it with it, unless its turn's record says
 * its engine may still run: that job ends when the engine is shown gone, and an archive waits for it (CH17 CT17). Only
 * the jobs `holder` holds: the chats' by default, the supervisor's by its own stop, each ended by its own process.
 */
export async function stopAsked(sql: SQL, machine: string, at: () => Date, stopped: (job: JobRow) => Promise<void>, track: (work: Promise<unknown>) => void, holder: string | null = null): Promise<void> {
  const rows = await sql`select j.*, (exists (select 1 from turn_records r where r.job = j.id and r.ended is null)
                           or exists (select 1 from engine_processes p where p.job = j.id)) as held
                         from jobs j where machine = ${machine} and stop_asked and stopped_at is null and held_by is not distinct from ${holder}` as (JobRow & { held: boolean })[];
  for (const r of rows) {
    const id = Number(r.id);
    if (!STOPPERS.has(id) && (r.held || processMayRun(r.pid ?? null))) continue;
    // A job takes its own time to stop, and holds up no other job's stop meanwhile.
    if (STOPPING.has(id)) continue;
    STOPPING.add(id);
    const stop = STOPPERS.get(id);
    track((async () => {
      try {
        if (stop) await stop();
        if (await endJob(sql, id, at())) await stopped(r);
      } finally { STOPPING.delete(id); }
    })());
  }
}

const STOPPING = new Set<number>();

/**
 * The jobs a holder's process left when it ended, ended now that it runs again: their work ended with it (SR03 SL13).
 * Only those this process holds no stopper for. The ones still open: an engine of theirs may still run (CT17).
 */
export async function endLeft(sql: SQL, machine: string, holder: string, at: Date): Promise<number[]> {
  const rows = await sql`select id from jobs where machine = ${machine} and held_by = ${holder} and stopped_at is null` as { id: number }[];
  const open: number[] = [];
  for (const r of rows) if (STOPPERS.has(Number(r.id)) || !(await endJob(sql, Number(r.id), at))) open.push(Number(r.id));
  return open;
}

/** A job stopped on the Board, as its chat would stop it (BD52 BD53 BD55): its chat gets one line once it has stopped. */
export async function stopFromBoard(sql: SQL, id: number): Promise<boolean> {
  return (await sql`update jobs set stop_asked = true, stop_by = 'board' where id = ${id} and stopped_at is null and cancellable returning id`).length > 0;
}

/**
 * A kept-running chat's session as a job of its chat (CH17 IH30 EN33): its whole life, idle or answering, admitted
 * through the one gate and stopped through its stopper, which an archive, a delete, a retirement and the runtime wait on.
 */
export const sessionJobs = (sql: SQL, machine: string, clock: Clock): SessionJobs => ({
  admit: (chat: number, preset: Preset, login: string | null, stop: () => Promise<void>) =>
    startJob(sql, { chat, kind: "session", label: line("jobSession"), machine, at: clock.now(), cancellable: false, engine: preset.engine, login, own: true }, stop),
  end: async (job: number) => { await endJob(sql, job, clock.now()); },
  ran: (job: number, pid: number) => ranAs(sql, job, pid),
});

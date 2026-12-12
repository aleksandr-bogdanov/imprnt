import { serviceBun } from "../service-bun.ts";
import type { SQL, SpawnOptions } from "bun";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { machineName } from "../home.ts";
import { bootId } from "../machine.ts";
import { bunScript } from "../bun-run.ts";
import type { TurnDeps, TurnInput } from "./driver.ts";
import { endGroup, groupAbsent, groupGone, launchLeader, leaderGone, markerGone, reapTree, sweepMarker, TURN_MARKER } from "./process-tree.ts";

/** Cancellation is armed at spawn, before any registration write or protocol handshake can wait. */
export interface Limits {
  signal?: AbortSignal;
  deadline?: { clock: Clock; ms: number; needed?: () => boolean };
}
type Options<I extends SpawnOptions.Writable, O extends SpawnOptions.Readable, E extends SpawnOptions.Readable> =
  SpawnOptions.SpawnOptions<I, O, E>;

/** The one launch boundary: a group, an inherited marker, cancellation and full physical completion. */
export function spawnProcess<const I extends SpawnOptions.Writable, const O extends SpawnOptions.Readable, const E extends SpawnOptions.Readable>(
  command: string[], options: Options<I, O, E>, limits: Limits = {}, marker = crypto.randomUUID(),
) {
  const child = Bun.spawn(command, { ...options, env: { ...(options.env ?? process.env), [TURN_MARKER]: marker }, detached: true });
  let stopped = false, timedOut = false, complete = false, ending = false;
  const stop = () => { ending = true; if (!complete) endGroup(child.pid); };
  const abort = () => { stopped = true; stop(); };
  limits.signal?.addEventListener("abort", abort, { once: true });
  if (limits.signal?.aborted) abort();
  let cancelDeadline = () => {};
  if (limits.deadline) {
    const { clock, ms, needed } = limits.deadline;
    cancelDeadline = clock.every(ms, () => {
      cancelDeadline();
      if (!needed || needed()) { timedOut = true; stop(); }
    });
  }
  const disarm = () => { cancelDeadline(); limits.signal?.removeEventListener("abort", abort); };
  const reaped = reapTree(child, marker).finally(() => { complete = true; disarm(); });
  const exited = reaped.then(() => child.exited);
  return { child, marker, reaped, exited, stop, disarm, get ending() { return ending; }, get stopped() { return stopped; }, get timedOut() { return timedOut; } };
}

/** Recovery identity is independent of optional event records. Save the marker before spawn; retain the
 * row until physical cleanup and the PID write both finish. An inert launcher waits on a private
 * pipe until that write commits, then starts the engine inside its recorded group. A slow store must never delay cancellation. */
export async function spawnEngine<const I extends SpawnOptions.Writable, const O extends SpawnOptions.Readable, const E extends SpawnOptions.Readable>(
  deps: Pick<TurnDeps, "sql" | "boot">, input: Pick<TurnInput, "job" | "record">,
  command: string[], options: Options<I, O, E>, limits: Limits,
) {
  const { sql } = deps;
  // A name is found only in the caller's isolated environment, never on the gate's own PATH. A path that is not there
  // is started anyway and fails in the gate, which reports a failed start before anything was handed over (CT02).
  const program = Bun.which(command[0]!, { PATH: options.env?.PATH ?? "" });
  if (!program && !command[0]!.includes("/")) throw Object.assign(new Error("Program could not be found"), { code: "PROGRAM_NOT_FOUND" });
  if (program) command = [program, ...command.slice(1)];
  const marker = crypto.randomUUID();
  const job = input.job || null, record = input.record ?? null;
  const boot = await (deps.boot ?? bootId)();
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, job, record)
    values (${marker}, coalesce((select machine from jobs where id = ${job}),
      (select machine from turn_records where id = ${record}), ${machineName()}), ${boot}, ${process.pid}, ${job}, ${record})`;
  let opened!: () => void, started = false, attempting = false, failed = false;
  const opening = new Promise<void>((resolve) => { opened = resolve; });
  let launched;
  try { launched = spawnProcess(bunScript(serviceBun(options.env?.PATH ?? process.env.PATH ?? ""), join(import.meta.dir, "launch.ts")), {
    ...options, cwd: import.meta.dir, env: { HOME: import.meta.dir, PATH: "/usr/bin:/bin", LANG: "C" },
    ipc(message) {
      if (message === "starting") attempting = true;
      if (message === "started") started = true;
      if (message === "failed") failed = true;
      if (message === "started" || message === "failed") opened();
    },
    onDisconnect() { opened(); },
  }, limits, marker); }
  catch (error) { await sql`delete from engine_processes where marker = ${marker}`; throw error; }
  const { child, reaped } = launched;
  const written = sql.begin(async tx => {
    await tx`update engine_processes set pid = ${child.pid} where marker = ${marker}`;
    if (job !== null) await tx`update jobs set pid = ${child.pid} where id = ${job}`;
  });
  const forgotten = (async () => {
    await reaped;
    await written.catch(() => {});
    await sql.begin(async tx => {
      await tx`delete from engine_processes where marker = ${marker}`;
      if (job !== null) await tx`update jobs set pid = null where id = ${job} and pid = ${child.pid}
        and not exists (select 1 from engine_processes where job = ${job} and pid is not null)`;
    });
  })();
  void forgotten.catch(() => {});
  const registered = written.then(async () => {
    if (!launched.ending && child.exitCode === null) {
      try { child.send({ command, cwd: options.cwd ?? process.cwd(), env: { ...(options.env ?? process.env), [TURN_MARKER]: marker } }); }
      catch { opened(); } // A gate killed before delivery never started the engine.
    }
    await opening;
    if (!started) throw Object.assign(new Error("Engine start could not be confirmed"), {
      code: attempting && !failed ? "ENGINE_START_UNCERTAIN" : "ENGINE_EXEC_FAILED",
    });
  }).catch(async (error) => {
    launched.stop(); await forgotten;
    if (!attempting) throw Object.assign(new Error("Engine program could not be started"), { code: "ENGINE_EXEC_FAILED" });
    throw error;
  });
  void registered.catch(() => {});
  return Object.assign(launched, { registered, forgotten });
}

/** Only orphaned launches on this machine's known current boot can be signalled (CT17).
 * A surviving owner may still be draining events or settling a job after the engine leader exits. */
export async function recoverEngines(sql: SQL, machine: string, boot: string): Promise<void> {
  const rows = await sql`select marker, pid, owner_pid, boot, job, record from engine_processes where machine = ${machine}
    order by pid is null` as { marker: string; pid: number | null; owner_pid: number; boot: string; job: number | null; record: number | null }[];
  // A launch that held a group speaks for its turn before one that never got one, which alone would mean nothing ran.
  for (const row of rows) {
    if (!row.boot || !boot) {
      // An unreadable boot is no reason to retain an operation whose owner, group and marker
      // are all gone (also after reboot). Observe only: unknown identities must never be signalled.
      if (!leaderGone(Number(row.owner_pid)) || (row.pid !== null && !groupAbsent(Number(row.pid))) || !markerGone(row.marker)) continue;
    } else if (row.boot === boot) {
      if (!leaderGone(Number(row.owner_pid))) continue;
      const leader = row.pid === null ? null : launchLeader(Number(row.pid), row.marker);
      if (leader === "launch" || leader === "unknown") continue;
      // Only a group a marked member still shows to be the launch's is signalled: a gone leader's number may since be
      // another group's, and one a live leader without the marker holds is another process's (CT17).
      if (leader === "orphaned") { endGroup(Number(row.pid)); await groupGone(Number(row.pid)); }
      await sweepMarker(row.marker);
    }
    // A previous known boot proves the launch gone; never signal a number reused by this boot.
    await sql.begin(async (tx) => {
      await tx`delete from engine_processes where marker = ${row.marker}`;
      // A group never written never started the engine, which was handed nothing (CT02). One written was the turn's
      // engine, now shown gone: the record says so, never by taking a number that may be another process's now (CT17).
      // A launch of the record that holds a group and is still saved speaks for the turn, whatever this one says.
      if (row.pid === null) await tx`update turn_records set handed = false where id = ${row.record} and pid is null and not engine_gone and ended is null
        and not exists (select 1 from engine_processes where record = ${row.record} and pid is not null)`;
      else await tx`update turn_records set engine_gone = true where id = ${row.record} and (pid is null or pid = ${row.pid}) and ended is null`;
      await tx`update jobs set pid = null where id = ${row.job} and pid = ${row.pid}
        and not exists (select 1 from engine_processes where job = ${row.job} and pid is not null)`;
    });
  }
}

/** Recovery must leave both the engine and its record/folder to a surviving writer. */
export async function engineOwnerAlive(sql: SQL, machine: string, boot: string, record: number, group: number | null): Promise<boolean> {
  if (!boot) return false;
  const owners = await sql`select owner_pid from engine_processes where machine = ${machine} and boot = ${boot}
    and (record = ${record} or pid = ${group})` as { owner_pid: number }[];
  return owners.some((r) => !leaderGone(Number(r.owner_pid)));
}

/** Stop the whole recovered operation, including exports in other groups, before its owner settles it. */
export async function stopRecoveredEngine(sql: SQL, machine: string, boot: string, group: number, operation: { job?: number | null; record?: number } = {}): Promise<boolean> {
  if (!boot) return false;
  const job = operation.job ?? null, record = operation.record ?? null;
  const rows = await sql`with recursive associated as (
    select * from engine_processes where machine = ${machine}
      and ((${job}::bigint is null and ${record}::bigint is null and pid = ${group})
        or job = ${job} or record = ${record}
        or record in (select id from turn_records where job = ${job}))
    union
    select p.* from engine_processes p join associated a on p.job = a.job or p.record = a.record
      where p.machine = ${machine}
  ) select * from associated` as { marker: string; pid: number | null; boot: string; owner_pid: number }[];
  // No saved launch left: every one is deleted only once its group and marker are shown gone, so the caller's
  // number can only be a dead one or one reused since, and neither is signalled.
  if (!rows.length) return true;
  if (rows.some((r) => r.boot !== boot || !leaderGone(Number(r.owner_pid)))) return false;
  // Only groups a marked process still shows to be their launch's: the live leader, or once it has gone a member.
  const leaders = rows.flatMap((r) => r.pid === null ? [] : [{ pid: Number(r.pid), is: launchLeader(Number(r.pid), r.marker) }]);
  if (leaders.some((l) => l.is === "unknown")) return false;
  const groups = new Set(leaders.flatMap((l) => l.is === "launch" || l.is === "orphaned" ? [l.pid] : []));
  for (const pid of groups) endGroup(pid);
  await Promise.all([...groups].map(groupGone));
  for (const row of rows) await sweepMarker(row.marker);
  await recoverEngines(sql, machine, boot);
  return true;
}

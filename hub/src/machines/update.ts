import { availableRelease, releaseVersion } from "./releases.ts";
import type { SQL } from "bun";
import { machineLogin, type Home } from "../home.ts";
import { connect } from "../store/postgres.ts";
import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import type { Runner } from "../runner.ts";
import type { Part, Services } from "../services.ts";
import type { Said } from "../store/store.ts";
import type { LineKey } from "../text/catalog.ts";
import { expectedMachines } from "./machines.ts";
import { holdStarts, quiet } from "../slots/slots.ts";
import { managerEnv } from "../service-manager.ts";

// Update on the Board (IH29 BD50): one update request per machine the Hub expects. Each machine's own runtime takes its
// request, installs the household's pinned release through the runner seam, starts again every program of the Hub
// that ran before (IH17), and reports each step and its result. A machine whose update failed keeps its older version,
// and its card offers Retry.

/** Both products are installed from the household's one pinned release (IH24 IH36). */
export const updateCommand = (version: string) => ["npm", "i", "-g", `imprnt@${version}`, `imprnt-hub@${version}`];
export const installCommand = (home: Home, deferStart = false) => ["imprnt-hub", "install", "--home", home.root, "--refresh", ...(deferStart ? ["--defer-start"] : [])];

/** The Hub's own programs an update starts again; its database is Postgres, which the update leaves running. */
const PROGRAMS: Part[] = ["board", "chats"];

export interface UpdateRow {
  id: number;
  machine: string;
  asked_at: Date;
  state: "asked" | "running" | "done" | "failed";
  step: LineKey | null;
  plan: string[];
  version: string | null;
  target_version: string | null;
  cause: Said | null;
  ended_at: Date | null;
}

/**
 * Asks an update of every machine the Hub expects, or of one for a Retry; a machine with one running is not asked
 * twice. A machine that is off keeps its request waiting until it comes back, so a later press moves that waiting
 * request to the newer version instead of waiting for it: the main machine and every other machine update now, and the
 * absent one takes the household's newest pressed version when it returns (IH29 BD50).
 */
export async function askUpdate(sql: SQL, at: Date, only?: string, offered?: string): Promise<string[]> {
  return await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('household-update'))`;
    const previous = only ? (await tx`select target_version, state from updates where machine = ${only} order by id desc limit 1`)[0] : null;
    const target = offered ?? previous?.target_version ?? await availableRelease(tx);
    if (!releaseVersion(target)) return [];
    const asked: string[] = [];
    for (const m of await expectedMachines(tx)) {
      if (only !== undefined && m.machine !== only) continue;
      // A joined machine can be ahead of the household's selection; it must install that exact release too (IH36).
      if (m.version === target && previous?.state !== "failed") continue;
      const made = await tx`insert into updates (machine, asked_at, step, target_version) values (${m.machine}, ${at}, 'updateStepAsked', ${target})
        on conflict (machine) where state in ('asked', 'running') do nothing returning id`;
      // One not started yet is the newer press's: the machine never installs a version a later press replaced.
      const moved = made.length || only !== undefined ? [] : await tx`update updates set asked_at = ${at}, target_version = ${target}
        where machine = ${m.machine} and state = 'asked' and target_version is distinct from ${target} returning id`;
      if (made.length || moved.length) asked.push(m.machine);
    }
    return asked;
  });
}

/** Each machine's newest update, for its card. */
export async function lastUpdates(sql: SQL): Promise<Map<string, UpdateRow>> {
  const rows = await sql`select distinct on (machine) * from updates order by machine, id desc` as UpdateRow[];
  return new Map(rows.map((r) => [r.machine, r]));
}

export interface UpdateDeps {
  home: Home;
  sql: SQL;
  machine: string;
  clock: Clock;
  log: Log;
  runner: Runner;
  /** Rollback is still attempted once after foreground cancellation. */
  recoveryRunner?: Runner;
  services: Services;
  /** The Hub's version on this machine, read after the commands ran. */
  version(): string;
  /** Joining installs before its first service start; the join starts them after all of its steps succeed. */
  deferStart?: boolean;
}

/** Backend holding this updater's machine lock; passed to command leases, never persisted as a process id. */
type Updating = UpdateDeps & { owner: number };

/** The command that puts a version back, for an update whose programs did not run again (IH29). */
export const restoreCommand = updateCommand;

/** The updater and supervisor serialize service decisions; a dead updater releases this connection's lock. */
export async function withUpdateLock<T>(home: Home, machine: string, run: (sql: SQL) => Promise<T>): Promise<T | null> {
  const sql = connect(home, machineLogin(machine), undefined, 1);
  try {
    if (!(await sql`select pg_try_advisory_lock(hashtext(${`update:${machine}`})) as held`)[0].held) return null;
    return await run(sql);
  } finally { await sql.close(); }
}

/**
 * This machine's update program, which runs apart from the programs it stops: it takes the waiting update, installs the
 * new version, then stops and starts again every Hub program that ran before (IH17). An install, a stop or a start that
 * fails is a failed update, and goes through one recovery: the version from before is installed again and every
 * program that ran before is started and checked, so the machine keeps running its older version (IH29). A recovery
 * that fails is recorded as such. It records each step and the result.
 */
export async function runUpdate(d: UpdateDeps): Promise<void> {
  await withUpdateLock(d.home, d.machine, async (sql) => {
    // A surviving command owns this second lock until its children are gone. Recovery waits before touching
    // the installation, even when the updater's own connection has already disappeared (IH29).
    await sql`select pg_advisory_lock(hashtext(${`installer:${d.machine}`}))`;
    await sql`select pg_advisory_unlock(hashtext(${`installer:${d.machine}`}))`;
    const owner = Number((await sql`select pg_backend_pid() as pid`)[0].pid);
    const left = (await sql`select * from updates where machine = ${d.machine} and state = 'running'`)[0];
    const own = { ...d, sql, owner };
    if (left) await recover(own, Number(left.id), left.before_version, left.programs, { key: "updateCauseInterrupted" });
    await claimedUpdate(own);
  });
}

/** An interrupted package replacement can leave no readable version; failure must still release Retry. */
function installedVersion(d: UpdateDeps): string | null {
  try { const version = d.version(); return releaseVersion(version) ? version : null; }
  catch { return null; }
}

const partOf = (p: Part) => ({ key: p === "board" ? "partBoard" : p === "repair" ? "partRepair" : "partChats" } as const);
const notStopped = (p: Part): Said => ({ key: "updateCauseNotStopped", slots: { part: partOf(p) } });
const stop = (d: UpdateDeps, p: Part) => d.services.stop(p).then(() => true, () => false);
async function start(d: UpdateDeps, p: Part): Promise<Said | null> {
  const started = await d.services.start(p).then(() => true, () => false);
  return started && (await d.services.running(p)) ? null : { key: "updateCauseStopped", slots: { part: partOf(p) } };
}
async function run(d: Updating, command: string[]): Promise<number> {
  d.log.write("info", "logUpdateCommand", { machine: d.machine, command: command.join(" ") });
  const deadline = new AbortController();
  const clear = d.clock.every(10 * 60_000, () => deadline.abort());
  try { return await d.runner.run(command, {
    signal: deadline.signal,
    cwd: d.home.root,
    env: { ...managerEnv({ path: process.env.PATH ?? "/usr/bin:/bin", home: process.env.HOME ?? d.home.root }),
      ...(process.env.IMPRNT_HUB_FAKES === "1" ? { IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT ?? "" } : {}) },
    lease: { home: d.home, machine: d.machine, owner: d.owner },
  }).then(code => deadline.signal.aborted ? -1 : code).catch(() => -1);
  } finally { clear(); }
}

async function supervise(d: UpdateDeps): Promise<Said | null> {
  if (d.deferStart || !d.services.starts) return null;
  // Keep a recovery host alive at every step. Once chats are back they can recover an interruption
  // during repair's own restart; until then repair stays alive, deferred by the updater's lock.
  if (await d.services.running("chats")) {
    if (!(await stop(d, "repair"))) return notStopped("repair");
  }
  return await start(d, "repair");
}

/** Recovery is also used after a dead updater: its prior version and running programs were saved before any change. */
async function recover(d: Updating, id: number, before: string | null, ran: Part[], failed: Said, stopped: ReadonlySet<Part> = new Set(ran)): Promise<void> {
  let broken: Said | null = before !== null && (await run({ ...d, runner: d.recoveryRunner ?? d.runner }, restoreCommand(before))) !== 0
    ? { key: "updateCauseNotRestored", slots: { version: before } } : null;
  for (const p of ran) {
    const down = stopped.has(p) && !(await stop(d, p)) ? notStopped(p) : await start(d, p);
    broken ??= down;
  }
  const repair = await supervise(d);
  broken ??= repair;
  const cause: Said = broken ? { key: "updateCauseNotRecovered", slots: { cause: failed, what: broken } } : failed;
  // A join may read the main machine as soon as recovery finishes, before its next runtime tick.
  const installed = installedVersion(d);
  await d.sql.begin(async tx => {
    await tx`update updates set state = 'failed', step = null, cause = ${cause}, ended_at = ${d.clock.now()} where id = ${id} and state = 'running'`;
    await tx`update machines set version = ${installed} where machine = ${d.machine}`;
  });
}

/** The update's two commands, ten minutes each, and its restarts: past this the starts go on by themselves. */
const HELD_MS = 25 * 60_000;

/**
 * Lets the agents working here finish before anything is replaced under them (IH29). The request stays asked meanwhile,
 * so an updater that dies in the wait has changed nothing and the next one waits again. A join runs no chats yet.
 */
async function claimedUpdate(d: Updating): Promise<void> {
  const { sql, machine } = d;
  if (d.deferStart || !(await d.services.running("chats"))) return await takeUpdate(d);
  if (!(await sql`update updates set step = 'updateStepWaiting' where machine = ${machine} and state = 'asked' returning id`).length) return;
  try {
    await quiet(sql, machine, d.clock);
    await holdStarts(sql, machine, d.clock.now(), HELD_MS);
    await takeUpdate(d);
  } finally { await holdStarts(sql, machine, d.clock.now(), 0).catch(() => { /* it ends by itself */ }); }
}

async function takeUpdate(d: Updating): Promise<void> {
  const { sql } = d;
  const [request] = await sql`select target_version from updates where machine = ${d.machine} and state = 'asked' order by id limit 1`;
  if (!request) return;
  if (!releaseVersion(request.target_version)) {
    await sql`update updates set state = 'failed', step = null, cause = ${{ key: "updateCauseInstall" }}, ended_at = ${d.clock.now()} where machine = ${d.machine} and state = 'asked'`;
    return;
  }
  const plan = [updateCommand(request.target_version), installCommand(d.home, d.deferStart)];
  const before = installedVersion(d);
  const ran: Part[] = [];
  for (const p of PROGRAMS) if (await d.services.running(p)) ran.push(p);
  // The recovery inputs and claim commit together, before installing or stopping any program (IH17 IH29).
  // Claimed only for the version read above: a press that moved the request to a newer one meanwhile is taken next time.
  const taken = await sql`update updates set state = 'running', step = 'updateStepInstalling', plan = ${sql.array(plan.map((c) => c.join(" ")), "text")},
                          before_version = ${before}, programs = ${sql.array(ran, "text")}
                          where id = (select id from updates where machine = ${d.machine} and state = 'asked' order by id limit 1) and state = 'asked'
                            and target_version = ${request.target_version} returning id` as { id: number }[];
  const id = taken[0]?.id;
  if (id === undefined) return;
  const stopped = new Set<Part>();
  let failed: Said | null = null;
  for (const command of plan) if ((await run(d, command)) !== 0) { failed = { key: "updateCauseInstall" }; break; }
  if (failed === null) {
    await sql`update updates set step = 'updateStepRestarting' where id = ${id}`;
    for (const p of ran) {
      if (!(await stop(d, p))) { failed = notStopped(p); break; }
      stopped.add(p);
      if ((failed = await start(d, p))) break;
    }
  }
  if (failed === null) failed = await supervise(d);
  const version = failed === null ? installedVersion(d) : null;
  if (failed === null && version !== request.target_version) failed = { key: "updateCauseInstall" };
  if (failed === null) {
    await sql.begin(async tx => {
      await tx`update updates set state = 'done', step = null, version = ${version}, ended_at = ${d.clock.now()} where id = ${id}`;
      await tx`update machines set version = ${version} where machine = ${d.machine}`;
    });
    return;
  }
  await recover(d, id, before, ran, failed, stopped);
}

import { bootId } from "../machine.ts";
import { recoverEngines } from "../engines/processes.ts";
import { retainLogs } from "../log-retention.ts";
import { pruneHistory } from "../store/store.ts";
import type { SQL } from "bun";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Platform } from "../chat/app.ts";
import { refuseListeners } from "../listen.ts";
import { runCheck } from "../check.ts";
import type { Clock } from "../clock.ts";
import type { TurnDeps } from "../engines/driver.ts";
import { linkFree, machineLogin, writeInHome, type Home } from "../home.ts";
import { ensureDatabase, migrate } from "../install.ts";
import type { Log } from "../log.ts";
import type { Machine } from "../prerequisites.ts";
import type { Services } from "../services.ts";
import { allowed, readSettings, type Settings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import type { Finding, MachineHealth, Said } from "../store/store.ts";
import type { Tailscale } from "../tailscale.ts";
import { connectionObserver, copiesObserver, deferredObserver, hourglassObserver, partsObserver, stallObserver, startPart, type ObserveDeps, type Observer } from "./observe.ts";
import { keepFailed, repairAll, type Repair, type Tried } from "./repair.ts";
import { coreRulesObserver, divergedObserver } from "./copies.ts";
import { planFixes } from "./fix.ts";
import { personProblems } from "./person.ts";
import { withUpdateLock } from "../machines/update.ts";
import { joinedTo } from "../machines/joined.ts";
import { grafanaObserver } from "../grafana/observe.ts";
import { expireChartFacts, type GrafanaDeps } from "../grafana/grafana.ts";
import type { Runner } from "../runner.ts";
import { adoptEngineJobs, asJob, endJob, endLeft, holding, stopAdopted, stopAsked, SUPERVISOR } from "../chat/jobs.ts";
import { line } from "../text/catalog.ts";
import { slotsFrom } from "../slots/slots.ts";

// Each machine's own self-repair (SR01 SR03), in two hosts. The supervisor is a program of its own, a part like the
// chats, so it can start the chats, start the database and make a missing one before anything asks the database: it
// looks every minute at its parts and the turns' two clocks (SR04 SR05), and every Check every minutes runs this
// machine's check and the slow repairs, copies, Core's rules and Grafana, as background work a pass never waits for,
// which a shutdown aborts (SR08 SR10 SR35). The chats host the repairs that act through their own adapters: a silent
// connection reconnected (SR34) and a ⏳ left after an answer (SR07), and the planning of Fix with an agent (SR21).
// Both run on the one engine with kinds of their own.

export interface RepairRuntimeDeps {
  home: Home;
  /** The store, once it answers; null while it does not. */
  db: () => Promise<SQL | null>;
  clock: Clock;
  machine: string;
  log: Log;
  services: Services;
  tailscale: Tailscale;
  programs: Machine;
  /** The engine driver's deps but the store, for the merge agent of a diverged copy (SR35). */
  turn?: Omit<TurnDeps, "sql">;
  runner?: Runner;
  /** How this machine measures its disk; the system's own unless a test hands a reading (SR16). */
  health?: () => MachineHealth;
  /** Grafana's API and the port probe, the real ones unless a test hands fakes (page 217). */
  grafana?: Pick<GrafanaDeps, "api" | "portFree" | "version" | "platform">;
  /** More observers, looked at only at a check run or when a try of theirs is due. */
  slow?: Observer[];
}

/** The supervisor's every-minute observers. */
export const FAST: Observer[] = [partsObserver, stallObserver, deferredObserver];
/** Its check-run observers, and when a try of theirs is due. */
export const SLOW: Observer[] = [copiesObserver, divergedObserver, coreRulesObserver];

/** What a supervisor keeps between its passes. */
export interface SuperState {
  since: Date;
  checkedAt: Date | null;
  /** The database's own tries while the store that keeps tries does not answer (SR30). */
  dbTries: DbTry[];
  /** The slow work running now, which no pass waits for and a shutdown aborts. */
  slow: { done: Promise<void>; stop: AbortController } | null;
  /** Whether this start of self-repair applied its version's tables (IH17). */
  migrated?: boolean;
  /**
   * The jobs the supervisor before this one left that could not end at its start: an engine of theirs may still run.
   * Each ends once its engine is shown gone, and a Stop or this supervisor's stop ends that engine first (CT17 SL13 IH30).
   */
  left?: Set<number>;
  /** Whether this start of self-repair ended the jobs a supervisor before it left (SR03). */
  started?: boolean;
}

/** One try at the database while the store did not answer: when, whether it made or started it, and its cause when it failed. */
export interface DbTry { at: string; kind: "part-stopped" | "database-missing"; cause: Said | null; lastError: string | null }

/** The database's tries while the store does not answer, kept in the home so a restart of self-repair forgets none (SR30). */
const triesFile = (home: Home) => join(home.root, "repair", "database-tries.json");
function readTries(home: Home): DbTry[] {
  if (linkFree(home.root, triesFile(home), "file") !== "ok") return [];
  try { return JSON.parse(readFileSync(triesFile(home), "utf8")) as DbTry[]; } catch { return []; }
}
function keepTries(home: Home, tries: DbTry[]): void {
  const dir = join(home.root, "repair");
  if (linkFree(home.root, dir) === "absent") mkdirSync(dir, { mode: 0o700 });
  writeInHome(home, triesFile(home), JSON.stringify(tries));
}

/** The failed tries since the last that worked. */
const sinceWorked = (tries: DbTry[]) => tries.slice(tries.map((t) => !t.cause).lastIndexOf(true) + 1);

/** Runs observers, then the engine over what they found: `first` are repairs found before the store answered. */
async function observe(d: { home: Home; clock: Clock; machine: string; log: Log }, o: ObserveDeps, observers: Observer[], checkRun: boolean, first: Repair[] = [], also: string[] = []): Promise<void> {
  const repairs = [...first];
  const findings: Finding[] = [];
  const warns: string[] = [];
  const records: (() => Promise<void>)[] = [];
  const skipped: string[] = [];
  for (const ob of observers) {
    if (o.signal?.aborted) return;
    // One observer that cannot look holds up none of the others: its kinds are left as they are this pass.
    let got: Awaited<ReturnType<Observer["look"]>>;
    try { got = await ob.look(o); } catch (e) {
      d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) });
      skipped.push(...ob.kinds);
      continue;
    }
    if (Array.isArray(got)) { repairs.push(...got); warns.push(...(ob.warns ?? [])); continue; }
    repairs.push(...got.repairs);
    findings.push(...got.findings);
    warns.push(...(got.warns ?? ob.warns ?? []));
    if (got.record) records.push(got.record);
  }
  // One try per problem: one found before the store answered stands for the same one found again.
  const seen = new Set<string>();
  const one = repairs.filter((r) => { const k = `${r.kind}:${r.part}`; if (seen.has(k)) return false; seen.add(k); return true; });
  await repairAll({ sql: o.sql, clock: d.clock, machine: d.machine, settingsFile: d.home.settings, log: d.log }, one, [...new Set(observers.flatMap((x) => x.kinds).concat(first.map((r) => r.kind), also))].filter((k) => !skipped.includes(k)), checkRun,
    findings, warns);
  for (const r of records) await r();
}

const waitMs = (s: Settings, done: number) => (s.repairWaits[Math.min(done - 1, s.repairWaits.length - 1)] ?? 5) * 60_000;

/**
 * The main machine's database before anything asks it (SR04 SR08): made by its install step where it is missing, which
 * only creates, and started where it is stopped, each under its permission. Each try is kept here, its time, kind and
 * cause, until the store answers and holds them (`reconcile`).
 */
async function databaseFirst(d: RepairRuntimeDeps, st: SuperState, s: Settings, checkRun: boolean): Promise<Repair | null> {
  if (joinedTo(d.home) || !d.services.starts) return null;
  const missing = !existsSync(join(d.home.data, "PG_VERSION"));
  if (!missing && (await d.services.running("database"))) return null;
  if (!allowed(d.home.settings, missing ? "installSteps" : "ownPrograms")) return null;
  const now = d.clock.now();
  const open = sinceWorked(st.dbTries);
  const n = open.length;
  const due = n === 0 || (n < s.repairTries ? now.getTime() >= new Date(open[n - 1]!.at).getTime() + waitMs(s, n) : checkRun);
  if (!due) return null;
  const part = startPart(d, "database", d.machine);
  let tried: Tried;
  try {
    if (missing) {
      await ensureDatabase({ home: d.home, services: d.services, machine: d.machine, clock: d.clock }, (await d.tailscale.address()) ?? "127.0.0.1");
      tried = { ok: true };
    } else tried = await part.run();
  } catch (e) {
    d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) });
    tried = { ok: false, cause: { key: "repairCauseCreate" } };
  }
  st.dbTries.push({ at: now.toISOString(), kind: missing ? "database-missing" : "part-stopped", cause: tried.ok === true ? null : tried.cause, lastError: tried.ok === false ? tried.lastError ?? null : null });
  const done = { ...part, run: async () => tried };
  return missing ? { ...done, ...missingWords(d) } : done;
}

/** A missing database as a repair says it. */
const missingWords = (d: Pick<RepairRuntimeDeps, "machine">) => ({ kind: "database-missing", problem: { key: "problemDatabaseMissing" as const, slots: { machine: d.machine } }, repair: { key: "repairCreateDatabase" as const }, permission: "installSteps" as const });

/**
 * The database's tries made while the store did not answer, written into it before they are forgotten (SR11): the
 * ones that failed since the last that worked, each with its time, and the last cause, as the engine keeps any repair's
 * tries, with its warning where they reached Repair tries. This pass's own try then goes to the engine, at once, as
 * one more; a database that came back without one, whoever started it, ends them as gone, the warning with them (X06).
 */
async function reconcile(d: RepairRuntimeDeps, sql: SQL, s: Settings, tries: DbTry[], first: Repair | null): Promise<void> {
  const failed = sinceWorked(first ? tries.slice(0, -1) : tries);
  const deps = { sql, clock: d.clock, machine: d.machine, settingsFile: d.home.settings, log: d.log };
  for (const kind of new Set(failed.map((t) => t.kind))) {
    const mine = failed.filter((t) => t.kind === kind);
    const last = mine.at(-1)!;
    const part = startPart(d, "database", d.machine);
    await keepFailed(deps, s, kind === "database-missing" ? { ...part, ...missingWords(d) } : part, mine.map((t) => new Date(t.at)), last.cause!, last.lastError);
  }
  if (first) await sql`update repairs set next_at = ${d.clock.now()} where machine = ${d.machine} and kind = ${first.kind} and part = ${first.part}`;
}

/** One supervisor pass: the database first, then the store's parts and clocks; the check and slow repairs as background work. */
export async function superPass(d: RepairRuntimeDeps, st: SuperState): Promise<{ checked: boolean }> {
  slotsFrom(d.machine, d.home.settings);
  const s = readSettings(d.home.settings).settings;
  // Refuse before any service is started, including the database that cannot yet answer a check (IH20).
  await refuseListeners(d.home, d.machine, await d.tailscale.address(),
    joinedTo(d.home) || await d.services.running("database") ? await d.db() : null);
  const now = d.clock.now();
  retainLogs(d.home, now);
  const checkRun = st.checkedAt === null || now.getTime() - st.checkedAt.getTime() >= s.checkEvery * 60_000;
  // The schedule of check runs goes on while the store does not answer, so a database down for long is tried once per
  // check run, not each minute (SR12).
  if (checkRun) st.checkedAt = now;
  st.dbTries = readTries(d.home);
  const first = await databaseFirst(d, st, s, checkRun);
  keepTries(d.home, st.dbTries);
  const sql = await d.db();
  if (!sql) return { checked: false };
  // Repair remains alive while updates stop chats. Its service decisions share the updater's lock,
  // so it defers to a live updater and launches recovery itself when an updater disappeared (IH17 IH29).
  let recover = false;
  const result = await withUpdateLock(d.home, d.machine, async () => {
    // Recovery may be the first work after upgrading an older store, while chats are still stopped (IH17 IH29).
    if (!st.migrated && !joinedTo(d.home)) { await migrate(d.home); st.migrated = true; }
    // Board history past its limit goes on the main machine, which keeps it (X25).
    if (!joinedTo(d.home)) await pruneHistory(sql, now);
    if ((await sql`select 1 from updates where machine = ${d.machine} and state = 'running'`).length) {
      st.slow?.stop.abort();
      await st.slow?.done;
      recover = true;
      return { checked: false };
    }
    // The tries made while the store did not answer go into it; they are forgotten here only once it holds them and the
    // database runs, and till then they time the next try (SR11 SR30).
    if (st.dbTries.length) {
      await reconcile(d, sql, s, st.dbTries, first);
      if (await d.services.running("database")) { st.dbTries = []; keepTries(d.home, []); }
    }
    // Recover surviving merge engines before ending jobs left by the old supervisor.
    const boot = await (d.turn?.boot ?? bootId)();
    await recoverEngines(sql, d.machine, boot);
    await adoptEngineJobs(sql, d.machine, boot, SUPERVISOR);
    if (!st.started) { st.left = new Set(await endLeft(sql, d.machine, SUPERVISOR, now)); st.started = true; }
    for (const id of st.left ?? []) if (!holding(id) && await endJob(sql, id, now)) st.left!.delete(id);
    const o: ObserveDeps = { home: d.home, sql, clock: d.clock, machine: d.machine, services: d.services, programs: d.programs, since: st.since, holder: SUPERVISOR,
      ...(d.turn ? { turn: { ...d.turn, sql } } : {}), ...(d.runner ? { runner: d.runner } : {}) };
    // A missing database is looked at here alone, before the store answers: once it answers, one not found is gone.
    await observe(d, o, FAST, checkRun, first ? [first] : [], joinedTo(d.home) ? [] : ["database-missing"]);
    const slow = [...SLOW, grafanaObserver({ tailscale: d.tailscale, ...d.grafana }), ...(d.slow ?? [])];
    const due = new Set((await sql`select distinct kind from repairs where machine = ${d.machine} and next_at <= ${now}` as { kind: string }[]).map((r) => r.kind));
    const looked = slow.filter((x) => checkRun || x.kinds.some((k) => due.has(k)));
    if (!st.slow && (checkRun || looked.length)) {
      const stop = new AbortController();
      // A job of the machine, held by the supervisor: a retirement asks it to stop and waits until its work has ended;
      // a machine being retired admits none, so nothing of it starts (IH30).
      const done = asJob(sql, { chat: null, kind: "repair", label: line("jobRepair"), machine: d.machine, at: now, cancellable: false, holder: SUPERVISOR }, stop, async () => {
        if (checkRun) await runCheck({ home: d.home, tailscale: d.tailscale, clock: d.clock, machine: d.machine, log: d.log, programs: d.programs });
        // The chart facts past the Keep chart history for go at each check run of the main machine (GF18).
        if (checkRun && !joinedTo(d.home)) await expireChartFacts(sql);
        await observe(d, { ...o, signal: stop.signal }, looked, checkRun);
        // What only a person can fix, said in plain words at each check run (SR16).
        if (checkRun && !stop.signal.aborted) await personProblems({ ...d, sql });
      }, () => d.clock.now()).then(() => {}).catch((e) => { d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { st.slow = null; });
      st.slow = { done, stop };
    }
    return { checked: checkRun };
  });
  if (recover && d.services.starts) await d.services.startUpdate();
  return result ?? { checked: false };
}

export interface RepairRuntime { idle(): Promise<void>; stop(): Promise<void> }

/** Runs passes one each minute on the Hub's clock, never two at once; its stop aborts the slow work and waits for it. */
function every(clock: Clock, log: Log, pass: () => Promise<unknown>, slow: () => SuperState["slow"], now = false): RepairRuntime {
  let running: Promise<unknown> | null = null;
  let stopped = false;
  const go = () => {
    if (running || stopped) return;
    running = pass().catch((e) => { log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { running = null; });
  };
  const stopTick = clock.every(60_000, go);
  if (now) go();
  return {
    idle: async () => { await running; await slow()?.done; },
    async stop() {
      stopped = true;
      stopTick();
      slow()?.stop.abort();
      await running;
      await slow()?.done;
    },
  };
}

/**
 * The jobs the supervisor holds that were asked to stop, a retirement's or a closing chat's ask among them, stopped
 * through their own stoppers and recorded stopped only once their work has ended (IH30 CH17).
 */
export async function stopHeld(d: Pick<RepairRuntimeDeps, "db" | "machine" | "clock">): Promise<void> {
  const sql = await d.db();
  if (!sql) return;
  const ends: Promise<unknown>[] = [];
  await stopAsked(sql, d.machine, () => d.clock.now(), async () => {}, (work) => ends.push(work), SUPERVISOR);
  await Promise.all(ends);
}

/** The supervisor of `imprnt-hub repair`: its first pass at once, then one each minute; a stop asked of its work, each second. */
export function startSupervisor(d: RepairRuntimeDeps): RepairRuntime {
  const st: SuperState = { since: d.clock.now(), checkedAt: null, dbTries: [], slow: null };
  let stopping: Promise<void> | null = null;
  const stopTick = d.clock.every(1000, () => {
    // Its own slow work, and the engines an earlier supervisor left, which it holds the stoppers of (CT17 IH30).
    if ((!st.slow && !st.left?.size) || stopping) return;
    stopping = stopHeld(d).catch((e) => { d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { stopping = null; });
  });
  const r = every(d.clock, d.log, () => superPass(d, st), () => st.slow, true);
  return {
    idle: r.idle,
    async stop() {
      stopTick(); await stopping; await r.stop();
      // No engine of a job it holds runs on past it, as no work of a runtime does (WK20 IH30).
      const sql = st.left?.size ? await d.db() : null;
      if (sql) await stopAdopted(sql, d.machine, () => d.clock.now(), st.left);
    },
  };
}

/**
 * The store for the supervisor, opened once it answers and given up when it stops answering, so a database that was
 * down is reached again at the next pass. Never another machine's or the environment's: this machine's own login.
 */
export function storeWhenUp(home: Home, machine: string): { db: () => Promise<SQL | null>; close(): Promise<void> } {
  let sql: SQL | null = null;
  return {
    async db() {
      // A pool from before a restart of the database fails its first ask: it is given up, and a new one asked once.
      for (let i = 0; i < 2; i++) {
        try {
          sql ??= connect(home, machineLogin(machine), undefined, 4);
          await sql`select 1`;
          return sql;
        } catch {
          await sql?.close({ timeout: 0 }).catch(() => {});
          sql = null;
        }
      }
      return null;
    },
    async close() { await sql?.close({ timeout: 0 }).catch(() => {}); },
  };
}

// ---- The chats' own repairs ----

export interface ChatRepairDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  machine: string;
  log: Log;
  services: Services;
  programs: Machine;
  /** The chats' reconnect of one platform's adapter (SR34). */
  reconnect: (platform: Platform) => void;
  /** The card loop's pass over one chat's cards (SR07). */
  keepCards: (chat: number) => Promise<void>;
  /** The engine's deps, for Fix with an agent on this machine (SR21). */
  turn?: TurnDeps;
}

export const CHAT_OBSERVERS: Observer[] = [connectionObserver, hourglassObserver];

export interface ChatState { since: Date; checkedAt: Date | null; slow: SuperState["slow"] }

/** One pass of the chats' repairs; the fixes pressed are planned as background work no pass waits for (SR21). */
export async function chatPass(d: ChatRepairDeps, st: ChatState): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const now = d.clock.now();
  const checkRun = st.checkedAt === null || now.getTime() - st.checkedAt.getTime() >= s.checkEvery * 60_000;
  if (checkRun) st.checkedAt = now;
  const o: ObserveDeps = { home: d.home, sql: d.sql, clock: d.clock, machine: d.machine, services: d.services, programs: d.programs, since: st.since, reconnect: d.reconnect, keepCards: d.keepCards };
  await observe(d, o, CHAT_OBSERVERS, checkRun);
  if (d.turn && !st.slow) {
    const stop = new AbortController();
    const done = planFixes({ sql: d.sql, clock: d.clock, machine: d.machine, turn: d.turn, signal: stop.signal })
      .catch((e) => { d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { st.slow = null; });
    st.slow = { done, stop };
  }
}

/** The chats' repairs, one pass each minute beside the chats; a yes on a fix's question runs the fix here (SR21). */
export function startChatRepairs(d: ChatRepairDeps): RepairRuntime {
  const st: ChatState = { since: d.clock.now(), checkedAt: null, slow: null };
  const r = every(d.clock, d.log, () => chatPass(d, st), () => st.slow);
  return r;
}

import { setTimeout as sleep } from "node:timers/promises";
import { flushGaps } from "./text/gaps.ts";
import { beginEngineInspection, inspectEngines } from "./engines/install.ts";
import { versionProblem } from "./program-versions.ts";
import type { SQL } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Clock } from "./clock.ts";
import { HubError } from "./errors.ts";
import { machineLogin, type Home } from "./home.ts";
import { listening, wider, widerParts } from "./listen.ts";
import { joinedTo } from "./machines/joined.ts";
import type { Log } from "./log.ts";
import { readHealth, runnerHealth } from "./machine.ts";
import { noteEngineVersions, lookAtEngines, noteNewVersions, type EngineLook } from "./engines/programs.ts";
import { botRights } from "./chat/rights.ts";
import type { Machine } from "./prerequisites.ts";
import { readSettings } from "./settings/settings.ts";
import { answers, connect } from "./store/postgres.ts";
import { checkLockKey, recordCheck, warningKey, type Finding, type Outage, type Said, type WarningSaid } from "./store/store.ts";
import type { Tailscale } from "./tailscale.ts";
import { line, type Line } from "./text/catalog.ts";
import { slotCount } from "./slots/slots.ts";
import { SECRET_KINDS, secretFindings } from "./secrets/check.ts";
import { presetId, presetName, type Agents } from "./engines/presets.ts";

// The Hub's check: one function, which the CLI runs, the Board's Check again runs, and the Board runs by itself every
// Check every minutes (BD16 BD17 BD18 BD44). It finds what is wrong now and records it: a warning stays until a check
// sees its cause gone (X06). H1 checks that the settings parse, the database answers, Tailscale is up, and the Board and
// the database listen only on the Tailscale address and the machine itself (IH20 IH25); the bot's rights too (IH15).

/** The kinds of warning this check owns: it inspects each on every run, and it removes only these (X06). */
export const CHECK_KINDS = ["preset-unused", "program-version", "settings-unreadable", "tailscale-down", "listens-wide", "database-silent", "engine-missing", "engine-old", "engine-unread", "bot-rights", "bot-feature-rights", "slots-below-minimum", "annex-missing", ...SECRET_KINDS] as const;

export interface CheckDeps {
  signal?: AbortSignal;
  home: Home;
  tailscale: Tailscale;
  clock: Clock;
  /** The machine this check runs on, which its warnings are scoped to. */
  machine: string;
  log: Log;
  /** Where the running Board's servers are bound, when the Board runs this check. */
  board?: () => string[];
  /** Where this machine's programs are: the engine programs are looked for on its PATH (IH16). */
  programs: Machine;
}

export interface CheckResult {
  /** True only when every required bot-rights check answered successfully. */
  rightsPassed: boolean;
  startedAt: Date;
  endedAt: Date;
  findings: Finding[];
  /** This check's engine observations, retained for foreground offers even when newer warnings supersede them. */
  engineFindings: Finding[];
  /** Whether the findings reached the store; they cannot while the database does not answer. */
  recorded: boolean;
  /** False when the check itself failed before it ended (BD17). */
  finished: boolean;
  /** Why it did not finish, as a catalog line. */
  reason?: Line;
}

const finding = (kind: Exclude<(typeof CHECK_KINDS)[number], "engine-missing" | "engine-old" | "engine-unread" | "bot-rights">, subject: string, what: WarningSaid, todo: Said, facts: Said[] = []): Finding => ({ kind, subject, what, todo, facts });

/** The listens-wide warning of one part (IH20). */
export const listensWide = (part: "board" | "database", addresses: string[]) => finding("listens-wide", part,
  { key: "listensWideWhat", slots: { part: { key: part === "board" ? "partBoard" : "partDatabase" }, addresses: addresses.join(", ") } },
  { key: "listensWideTodo" },
  [{ key: "factAddresses", slots: { addresses: addresses.join(", ") } }]);

/** What to do follows the cause: a refused login is repaired by giving it a new password, not by starting the database (BD21). */
const databaseSilent = (why: "notRunning" | "loginRefused" | "noAnswer") => finding("database-silent", "",
  { key: "databaseSilentWhat" }, { key: why === "loginRefused" ? "databaseLoginTodo" : "databaseSilentTodo" },
  [{ key: "factReason", slots: { reason: { key: why === "notRunning" ? "reasonNotRunning" : why === "loginRefused" ? "reasonLoginRefused" : "reasonNoAnswer" } } }]);

/**
 * An outage seen by a check that could not record it is kept in the home, with the time it was first seen, until the
 * first check that reaches the database writes it and its end to the history (X06 BD25), whichever process runs it.
 * That check removes the file only once the history is committed, while it still holds the check lock, so the next
 * check neither loses the outage nor writes it twice.
 */
const outageFile = (home: Home) => `${home.root}/database-outage.json`;

function noteOutage(home: Home, at: Date, what: Said): void {
  if (existsSync(outageFile(home))) return;
  mkdirSync(home.root, { recursive: true });
  writeFileSync(outageFile(home), JSON.stringify({ since: at.toISOString(), what }));
}

function readOutage(home: Home): Outage | null {
  if (!existsSync(outageFile(home))) return null;
  const o = JSON.parse(readFileSync(outageFile(home), "utf8")) as { since: string; what: Said };
  return { since: new Date(o.since), what: o.what };
}

/**
 * What the check sees now, in the order a person reads it: the settings, Tailscale, the database, where each part
 * listens, then each engine program a preset uses (IH16 EN21).
 */
/** How long a preset may go with no chat turn on it before the Board says so (EN35). */
export const UNUSED_DAYS = 30;

/**
 * Each preset on which no chat has run a turn for 30 days, counted from when it was made when it is younger: one
 * warning each, for a person's information, which goes once a turn runs on it or it is removed (EN35). Remove is on
 * the preset's card, so the warning offers no press.
 */
export async function unusedPresets(sql: SQL, a: Agents, now: Date): Promise<Finding[]> {
  const since = new Date(now.getTime() - UNUSED_DAYS * 86_400_000);
  const used = new Set((await sql`select distinct preset_id from turns where chat is not null and at > ${since}` as { preset_id: string }[]).map((r) => r.preset_id));
  // A preset with no time it was made is not judged: the Hub stamps one on every preset as it starts (EN36).
  return a.presets.filter((p) => !used.has(presetId(p)) && p.madeAt !== undefined && new Date(p.madeAt) <= since)
    .map((p) => ({ kind: "preset-unused", subject: presetId(p), what: { key: "presetUnusedWhat", slots: { preset: presetName(p), days: UNUSED_DAYS } }, todo: { key: "presetUnusedTodo" }, facts: [] }));
}

async function observe(deps: CheckDeps, sql: SQL | null, silent: Finding | null): Promise<{ findings: Finding[]; engines: EngineLook; keep: string[]; rightsPassed: boolean }> {
  const findings: Finding[] = [];
  const read = readSettings(deps.home.settings);
  if (read.problem) findings.push(finding("settings-unreadable", "", { key: "settingsUnreadableWhat" }, { key: "settingsUnreadableTodo" }, [{ key: "factReason", slots: { reason: read.problem } }]));
  const tailscale = await deps.tailscale.address(deps.signal);
  if (tailscale === null) findings.push(finding("tailscale-down", "", { key: "tailscaleDownWhat", slots: { machine: deps.machine } }, { key: "tailscaleDownTodo", slots: { machine: deps.machine } }));
  if (silent) findings.push(silent);
  const listened = await listening(deps.home, tailscale, sql, deps.board?.());
  const wide = widerParts(listened, tailscale);
  // An added machine serves no Board, and the database it reaches is the main machine's: its addresses are judged by
  // that machine's Tailscale address, as the main machine records it (IH10 IH20).
  const added = joinedTo(deps.home) !== null;
  const owner = added && sql ? (await sql`select address from machines where kind = 'main'` as { address: string | null }[])[0]?.address ?? null : tailscale;
  const database = added ? wider(listened.database, owner) : wide.database;
  if (!added && wide.board.length) findings.push(listensWide("board", wide.board));
  if (database.length) findings.push(listensWide("database", database));
  const backup = !!Bun.which("restic", { PATH: deps.programs.path }) || !!(sql && (await sql`select 1 from backup_destinations where state in ('active', 'trial') limit 1`).length);
  for (const program of backup ? ["git", "restic"] as const : ["git"] as const) {
    const problem = await versionProblem(deps.programs, program, deps.signal);
    if (problem) findings.push(problem);
  }
  const engines = await lookAtEngines(deps.programs, deps.clock, deps.machine, read.agents.presets, deps.home, deps.signal);
  findings.push(...engines.findings);
  // The bot's rights on each chat app, which only a check that reaches the store can ask about (IH15).
  const rights = sql ? await botRights(deps.home, sql) : { findings: [], keep: [], passed: false };
  findings.push(...rights.findings);
  // Max working chats below the minimum runs as the minimum, and the check says so (SL11).
  if (sql) {
    const count = await slotCount(sql, read, deps.machine);
    const name = (await sql`select name from machines where machine = ${deps.machine}` as { name: string }[])[0]?.name ?? deps.machine;
    if (count.set < count.minimum) findings.push({ kind: "slots-below-minimum", subject: "", what: { key: "slotsBelowWhat", slots: { machine: name, set: count.set, least: count.minimum } }, todo: { key: "slotsBelowTodo" }, facts: [] });
  }
  // A preset no chat has used for a while, for information; the main machine's check alone looks, as it holds the settings (EN35).
  if (sql && !added) findings.push(...await unusedPresets(sql, read.agents, deps.clock.now()));
  // A secret a part needs that is not set, and one this machine holds and cannot read (SE19).
  if (sql) findings.push(...await secretFindings(deps.home, sql, read, deps.machine, !added));
  // The vaults' files sync with git-annex, which the install offers; a machine without it is warned of (SY21).
  if (!Bun.which("git-annex", { PATH: deps.programs.path })) findings.push({ kind: "annex-missing", subject: "", what: { key: "annexMissingWhat", slots: { machine: deps.machine } }, todo: { key: "annexMissingTodo" }, facts: [] });
  return { findings, engines, keep: rights.keep, rightsPassed: rights.passed };
}

export async function runCheck(deps: CheckDeps): Promise<CheckResult> {
  const startedAt = deps.clock.now();
  let findings: Finding[] = [];
  let engineFindings: Finding[] = [];
  let sql: SQL | null = null;
  const cancelled = (): CheckResult => ({ startedAt, endedAt: deps.clock.now(), findings: [], engineFindings: [], recorded: false, finished: false, rightsPassed: false });
  try {
    if (deps.signal?.aborted) return cancelled();
    deps.log.write("debug", "logCheckStarted");
    let silent: Finding | null = null;
    try {
      // One connection, so the check lock below is held by the session that records.
      sql = connect(deps.home, machineLogin(deps.machine), undefined, 1);
      const a = await answers(sql);
      if (!a.ok) silent = databaseSilent(a.why);
    } catch {
      silent = databaseSilent("noAnswer");
    }
    if (silent || !sql) {
      // Nothing to reconcile against: the findings are shown as seen, and the outage waits for the first check that records.
      const why = silent ?? databaseSilent("noAnswer");
      findings = (await observe(deps, null, why)).findings;
      if (deps.signal?.aborted) return cancelled();
      const endedAt = deps.clock.now();
      noteOutage(deps.home, endedAt, why.what);
      deps.log.write("warning", "logCheckUnrecorded", { count: findings.length });
      return { startedAt, endedAt, findings, engineFindings, recorded: false, finished: true, rightsPassed: false };
    }
    // One check of this machine at a time, from before it observes until its record is committed (X06): a check never
    // reconciles the warnings with observations older than another check's record. Closing the connection lets go.
    while (!(await sql`select pg_try_advisory_lock(hashtext(${checkLockKey(deps.machine)})) as held`)[0].held) {
      if (deps.signal?.aborted) return cancelled();
      await sleep(50, undefined, { signal: deps.signal }).catch(() => {});
    }
    if (deps.signal?.aborted) return cancelled();
    await flushGaps(deps.home, sql, deps.log);
    const token = await beginEngineInspection(sql, deps.home, deps.machine);
    const seen = await observe(deps, sql, null);
    if (deps.signal?.aborted) return cancelled();
    findings = seen.findings;
    engineFindings = seen.engines.findings;
    const endedAt = deps.clock.now();
    const outage = readOutage(deps.home);
    // An engine whose version could not be read keeps the warning it had: the check did not see that cause go (X06).
    const keep = [...seen.engines.unread.map((e) => warningKey(deps.machine, "engine-old", e)), ...seen.keep];
    const health = { ...await readHealth(deps.home.root), ...await runnerHealth(sql, deps.machine, endedAt) };
    if (deps.signal?.aborted) return cancelled();
    findings = await recordCheck(sql, { machine: deps.machine, startedAt, endedAt, findings, owns: CHECK_KINDS, health, outage, keep, engineObservation: token });
    await inspectEngines({ ...deps, sql }, { look: seen.engines, token });
    await noteNewVersions(sql, deps.machine, seen.engines.versions, endedAt);
    await noteEngineVersions(sql, deps.machine, seen.engines.read);
    if (outage) rmSync(outageFile(deps.home));
    deps.log.write(findings.length ? "warning" : "info", "logCheckEnded", { count: findings.length });
    return { startedAt, endedAt, findings, engineFindings, recorded: true, finished: true, rightsPassed: seen.rightsPassed };
  } catch (e) {
    // The log keeps the error's own words; what a person sees is a catalog line (X18).
    try { deps.log.write("error", "logCheckFailed", { reason: String((e as Error).message ?? e) }); } catch { /* the log itself failed */ }
    const reason = e instanceof HubError ? e.line : line("reasonUnexpected");
    return { startedAt, endedAt: deps.clock.now(), findings, engineFindings, recorded: false, finished: false, rightsPassed: false, reason };
  } finally {
    await sql?.close().catch(() => {});
  }
}

import { DEFAULT_MODEL, DEFAULT_PRESET, FIRST_PRESETS, findPreset, presetId, presetName, setHouseholdMachine } from "./engines/presets.ts";
import { offerEngines } from "./engines/install.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { upgradeProgress } from "./chat/progress-upgrade.ts";
import { upgradeNames } from "./chat/names.ts";
import { upgradePresets } from "./chat/switch-chats.ts";
import { systemClock } from "./clock.ts";
import type { SQL } from "bun";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_LOGIN, DATABASE_NAME, DATABASE_PORT, inHome, machineLogin, vaultPath, writeInHome, type Home } from "./home.ts";
import { refuseListeners } from "./listen.ts";
import { HubError } from "./errors.ts";
import { runCheck } from "./check.ts";
import type { Clock } from "./clock.ts";
import type { Log } from "./log.ts";
import { versionProblem } from "./program-versions.ts";
import { INSTALL_COMMANDS, missingPrograms, PROGRAM_NAMES, type Machine } from "./prerequisites.ts";
import type { Runner } from "./runner.ts";
import { installCommandRefusal, installCommandsRefusal, runInstallCommand, shown, recordManualInstall, terminalOf } from "./install-command.ts";
import { household, makeVault } from "./chat/people.ts";
import { joinZone } from "./zone/join.ts";
import { loginsHere, machines } from "./chat/setup.ts";
import { boardAddress } from "./logins/lines.ts";
import { providerName } from "./logins/state.ts";
import { sharedFolder } from "./sync/copies.ts";
import { voiceStage } from "./voice/install.ts";
import { renderServices, writeServices, PARTS, labelOf, ServiceError, type Part, type Services } from "./services.ts";
import { readSettings, saveAgents, saveSettings, underSettingsLock, SETTING_KEYS, SETTINGS, type SettingKey } from "./settings/settings.ts";
import { answers, connect, runPg } from "./store/postgres.ts";
import { makeTables, tables } from "./store/store.ts";
import type { Tailscale } from "./tailscale.ts";
import { isGap, line, type Line } from "./text/catalog.ts";
import { said } from "./text/said.ts";
import { joinHousehold } from "./machines/join.ts";
import { joinedTo } from "./machines/joined.ts";
import { listHeld, moveOldValues, readValue, setSecret, writeValue } from "./secrets/store.ts";
import { moveToolTokens } from "./tools/logins.ts";
import { mainMachine } from "./machines/machines.ts";
import { keepVerifier } from "./machines/verifier.ts";
import type { VaultCopies } from "./machines/vault-copies.ts";

// `imprnt hub install`: on a main machine it makes the Hub's own database, its tables and this machine's own login,
// each login's password in its own file (IH05 IH18), and the services (IH03). It checks Tailscale before anything else
// (IH25), then asks which kind of machine this is (IH23), then checks the programs it needs, Core already present (IH01 IH24),
// and a second run changes nothing and says so (IH19).

export const STAGES = ["database", "vaults", "zone", "services", "grafana", "voice"] as const;

export interface InstallDeps {
  /** A join prepares definitions but registers nothing for boot until its final service start (IH36). */
  deferStart?: boolean;
  signal?: AbortSignal;
  home: Home;
  tailscale: Tailscale;
  services: Services;
  platform: NodeJS.Platform;
  machine: string;
  /** The program the Board's service runs. */
  hub: { bun: string; cli: string };
  log: Log;
  /** Where this machine's programs are looked for. */
  programs: Machine;
  clock: Clock;
  say(...lines: Line[]): void;
  /** Shows a question and waits for its answer; null when no answer will come. */
  ask(question: Line, options?: { secret?: boolean; signal?: AbortSignal }): Promise<string | null>;
  /** Runs the commands that install a missing program, after a yes (IH24). */
  runner: Runner;
  /** Whether the person's terminal can take sudo's password prompt: this process's own unless a test hands its answer (IH24). */
  terminal?: () => boolean;
  /** One update rollback, bounded separately from the interrupted forward work. */
  recoveryRunner?: Runner;
  /** Where an added machine gets its copy of every vault (IH06): the sync's own unless a test hands a fake. */
  vaultCopies?: VaultCopies;
  /** Installed Hub version, read again after a join installs the household release. */
  version?: () => string;
}

const REFUSED = 2;
/** Grafana's step's own time in a refresh, which the Update gives ten minutes in all (IH37). */
export const GRAFANA_REFRESH_MS = 4 * 60_000;
/** How long a person's install waits for Docker Desktop to answer once it is opened (GF01). */
const DOCKER_DESKTOP_WAIT_MS = 2 * 60_000;

/** Foreground cancellation must reach detached installers before the CLI exits. */
export async function install(deps: InstallDeps, stage?: string, dry = false, refresh = false): Promise<number> {
  const stop = new AbortController();
  const signal = deps.signal ? AbortSignal.any([deps.signal, stop.signal]) : stop.signal;
  const recoveryStop = new AbortController();
  let interrupted = 0;
  const cancel = (code: number) => {
    interrupted ||= code;
    // The failed forward command gets one bounded rollback; another interrupt stops that rollback too.
    if (signal.aborted) recoveryStop.abort();
    stop.abort();
  };
  const interrupt = () => cancel(130);
  const terminate = () => cancel(143);
  const hangup = () => cancel(129);
  process.on("SIGHUP", hangup);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  // Every stage uses this runner, including stages that do not pass their own stop signal.
  const boundedRunner = (foreground?: AbortSignal): Runner => ({ async run(command, opts) {
    const deadline = new AbortController();
    const clear = deps.clock.every(10 * 60_000, () => deadline.abort());
    const stopped = AbortSignal.any([deadline.signal, ...(foreground ? [foreground] : []), ...(opts?.signal ? [opts.signal] : [])]);
    try {
      const code = await deps.runner.run(command, { ...opts, signal: stopped });
      if (opts?.interactive && code === 130) cancel(130);
      return code;
    }
    finally { clear(); }
  } });
  try {
    const code = await installSteps({ ...deps, signal, say: (...lines) => { if (!signal.aborted) deps.say(...lines); }, runner: boundedRunner(signal), recoveryRunner: boundedRunner(recoveryStop.signal), ask: async (q, options) => {
      if (signal.aborted) return null;
      let cancel!: () => void;
      const stopped = new Promise<null>(resolve => { cancel = () => resolve(null); signal.addEventListener("abort", cancel, { once: true }); });
      try { return await Promise.race([deps.ask(q, { ...options, signal }), stopped]); }
      finally { signal.removeEventListener("abort", cancel); }
    } }, stage, dry, refresh);
    return interrupted || (signal.aborted ? REFUSED : code);
  } catch (error) {
    if (error instanceof ServiceError && error.interrupted) cancel(130);
    if (signal.aborted) return interrupted || REFUSED;
    // The manager's own cause, said as a refusal rather than a crash. A cause that names its own next step, such as an
    // administrator's, goes in a line without "run the install again", which would be a second, contradicting step (X35).
    if (error instanceof ServiceError) throw new HubError("SERVICE_FAILED", line(isGap(error.said.key) ? "installServiceRefused" : "installServiceFailed", { cause: said(error.said) }));
    throw error;
  } finally {
    process.removeListener("SIGHUP", hangup);
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
  }
}

async function installSteps(deps: InstallDeps, stage?: string, dry = false, refresh = false): Promise<number> {
  const { home, say } = deps;
  if (deps.platform === "win32") { say(line("installWindows")); return REFUSED; }
  if (stage !== undefined && !(STAGES as readonly string[]).includes(stage)) {
    say(line("installUnknownStage", { stage, stages: STAGES.join(", ") }));
    return REFUSED;
  }
  if (dry) {
    say(line("installDry"));
    const words = { database: "installDryDatabase", vaults: "installDryVaults", zone: "installDryZone", services: "installDryServices", grafana: "installDryGrafana", voice: "installDryVoice" } as const;
    for (const one of stage ? [stage as keyof typeof words] : STAGES) say(line(words[one]));
    return 0;
  }
  // Preview and argument validation finish before legacy credentials can move.
  moveOldValues(home);
  const address = await deps.tailscale.address(deps.signal);
  if (address === null) { say(line("installTailscaleDown")); return REFUSED; }
  const kind = refresh ? (joinedTo(home) ? "added" : "main") : (await deps.ask(line("installAsk")))?.trim().toLowerCase();
  if (kind !== "main" && kind !== "added") { say(line("installNoAnswer")); return REFUSED; }
  if (deps.signal?.aborted || !(await prerequisites(deps, refresh)) || deps.signal?.aborted) return REFUSED;
  // An added machine joins the household its person names, and makes no database of its own (IH22).
  if (kind === "added") {
    // An update's refresh renews this machine's services and registrations, with no join and no questions.
    if (refresh) { await servicesStage(deps); return 0; }
    if (!(await joinHousehold(deps))) return REFUSED;
    const checked = await onboarding(deps);
    if (deps.signal?.aborted) return REFUSED;
    say(...checked);
    return 0;
  }
  // A refresh answers nothing, so its operator grant never waits on a password at a terminal its process may have.
  if (!(await deps.tailscale.setOperator(refresh ? { ...deps, terminal: () => false } : deps))) { say(line("installTailscaleOperatorFailed")); return REFUSED; }

  let changed = false;
  // An optional part that was not set up, its command failed or refused or its folder behind a link, has said why, so
  // the install never ends saying everything was already in place (IH24).
  let failed = false;
  if (deps.signal?.aborted) return REFUSED;
  if (stage === "vaults" || stage === "zone") {
    const made = await copiesStage(deps, stage);
    if (made === null) return REFUSED;
    changed = made;
  }
  if (!stage || stage === "database") changed = await databaseStage(deps, address);
  if (deps.signal?.aborted) return REFUSED;
  if (!stage || stage === "services") changed = await servicesStage(deps) || changed;
  if (deps.signal?.aborted) return REFUSED;
  // Before the people, whose General chats are made on the household's setup.
  if (!stage && !refresh) {
    const chosen = await firstSetupStep(deps);
    if (chosen === null) return REFUSED;
    changed = chosen || changed;
    changed = (await settingsStep(deps, address)) || changed;
  }
  // The household's people, their General chats and vaults, the Discord folders, and the bot's rights (IH26 IH27 IH28 IH15).
  if (deps.signal?.aborted) return REFUSED;
  if (!stage) changed = (await household(deps)) || changed;
  if (deps.signal?.aborted) return REFUSED;
  // The optional parts: one that fails stops neither the other nor the steps after them, only the install's last line.
  if (!stage || stage === "voice") {
    const made = await voiceStage(deps);
    if (made === null && stage) return REFUSED;
    if (made === null) failed = true;
    else changed = made || changed;
  }
  if (deps.signal?.aborted) return REFUSED;
  if (!stage || stage === "grafana") {
    const made = await grafanaStage(deps, refresh);
    if (made === null && (stage || refresh)) return REFUSED;
    if (made === null) failed = true;
    else if (made !== false) changed = true;
  }
  // This machine's self-repair, which keeps the others running from now on (SR03 SR04).
  if (deps.signal?.aborted) return REFUSED;
  if (!stage && !refresh && (await startParts(deps.services, deps.home, deps.signal)) === "started") changed = true;
  // A key a rerun supplies is a change like any other, so the done line follows it (IH19).
  if (deps.signal?.aborted) return REFUSED;
  if (!stage && !refresh) {
    const saved = await modelKeyStep(deps);
    if (saved === null) return REFUSED;
    changed = saved || changed;
  }
  // After the install the Hub checks what it runs on, the bot's rights and the engine programs its presets use among
  // them, and shows what it found (IH15 IH16).
  const checked = stage ? [] : await onboarding(deps);
  if (deps.signal?.aborted) return REFUSED;
  const signIn = stage || refresh ? [] : await signInLines(deps);
  if (failed) { say(line("installPartly"), ...checked, ...signIn); return REFUSED; }
  say(line(changed ? "installDone" : "installNothingChanged"), ...checked, ...signIn);
  deps.log.write("info", "logInstalled", { what: stage ?? line("logEveryStage") });
  return 0;
}

/**
 * Which AI a new household starts with: the one choice only a person makes, so it has no default and an install with no
 * answer stops here (X13 IH07). Saved with the default machine, which every whole install sets, so a household with
 * either, or with people, is asked nothing (IH19). True when a choice was saved; null when the install stops.
 */
async function firstSetupStep(deps: InstallDeps): Promise<boolean | null> {
  const { home, say } = deps;
  if (!deps.services.starts) return false;
  const { agents, problem } = readSettings(home.settings);
  if (problem || agents.householdMachine !== null || agents.household !== presetId(DEFAULT_PRESET)) return false;
  const sql = connect(home, machineLogin(deps.machine), undefined, 1);
  try {
    if ((await sql`select 1 from people limit 1`).length) return false;
    say(line("installAiHeader"), line("installAiClaude"), line("installAiChatGpt"), line("installAiOpenRouter"));
    for (;;) {
      const answer = (await deps.ask(line("installAiAsk")))?.trim().toLowerCase();
      if (deps.signal?.aborted) return null;
      if (answer === undefined) { say(line("installAiNone")); return null; }
      if (!Object.hasOwn(FIRST_PRESETS, answer)) continue;
      const preset = FIRST_PRESETS[answer as keyof typeof FIRST_PRESETS];
      const first = preset.pays === "plan" ? { ...preset, madeAt: deps.clock.now().toISOString() } : { ...preset };
      const saved = await underSettingsLock(sql, () => saveAgents(home.settings, readSettings(home.settings).version,
        (a) => ({ agents: { ...a, presets: [first], household: presetId(first), householdMachine: deps.machine }, said: line("settingsSaved") })));
      if (!saved.ok) { say(saved.line); return null; }
      say(line("installAiChosen", { setup: presetName(first) }));
      if (first.pays === "plan") say(line("installAiOwn", { tab: line("tabKeys") }));
      return true;
    }
  } finally { await sql.close(); }
}

/**
 * How to sign in, while the household's setup is paid by a plan no machine has a login for (LG03): the engine's own
 * login runs in the chats program, started from the Board, so an abandoned or failed one is started there again.
 */
async function signInLines(deps: InstallDeps): Promise<Line[]> {
  if (!deps.services.starts || deps.signal?.aborted) return [];
  const { agents, settings } = readSettings(deps.home.settings);
  const preset = agents.household ? findPreset(agents, agents.household) : undefined;
  if (preset?.pays !== "plan") return [];
  const sql = connect(deps.home, machineLogin(deps.machine), undefined, 1);
  try {
    const held = [...await loginsHere(deps.home, sql, deps.machine), ...(await machines(sql)).flatMap((m) => m.logins)];
    // A person's own login answers their chats as the household's does everyone's (LG02).
    if (held.some((l) => l === preset.engine || l.startsWith(`${preset.engine}/`))) return [];
  } finally { await sql.close(); }
  return [line("installAiSignIn", { provider: String(providerName(agents, preset.engine)), address: boardAddress(settings, deps.machine), page: preset.engine, button: line("buttonLogIn") })];
}

/**
 * The OpenRouter setup needs a key from an account with credit, supplied once or later on the Board (X13 IH07). True
 * when it saved one; null when the install was stopped, which says nothing about a question it never finished asking.
 */
async function modelKeyStep(deps: InstallDeps): Promise<boolean | null> {
  if (deps.signal?.aborted) return null;
  const { home } = deps;
  const { agents, problem } = readSettings(home.settings);
  const preset = agents.household ? findPreset(agents, agents.household) : undefined;
  if (problem || !preset || preset.model !== DEFAULT_MODEL || preset.provider !== "openrouter" || preset.pays !== "key" || !preset.key) return false;
  const name = `keys/${preset.key}`;
  if (readValue(home, name)) return false;
  const value = (await deps.ask(line("installModelKeyAsk", { setup: presetName(preset) }), { secret: true }))?.trim();
  if (deps.signal?.aborted) return null;
  if (!value) { deps.say(line("installModelNoKey")); return false; }
  const sql = connect(home, machineLogin(deps.machine), undefined, 1);
  try { await setSecret(sql, home, deps.machine, name, () => writeValue(home, name, value), "install", deps.clock.now()); }
  finally { await sql.close(); }
  deps.say(line("installModelKeySet"));
  return true;
}

/** Bot rights first (IH15), then the engine offers (IH16); a successful install is checked again. */
async function onboarding(deps: InstallDeps): Promise<Line[]> {
  if (deps.signal?.aborted) return [];
  let result = await runCheck(deps);
  if (!deps.signal?.aborted && result.rightsPassed && await offerEngines(deps, result.engineFindings)) result = await runCheck(deps);
  return result.findings.map(f => line("checkWarning", { what: said(f.what), todo: said(f.todo) }));
}

/** Named copy stages use the same creators as adding a person; existing copies stay intact (IH06 SZ20). */
async function copiesStage(d: InstallDeps, stage: "vaults" | "zone"): Promise<boolean | null> {
  const sql = connect(d.home, machineLogin(d.machine));
  let changed = false;
  try {
    for (const p of await sql`select id, name from people order by id` as { id: number; name: string }[]) {
      if (d.signal?.aborted) return null;
      const id = Number(p.id);
      const vault = vaultPath(d.home, id);
      if (stage === "vaults") {
        if (inHome(d.home, vault) === "ok") continue;
        const made = await makeVault(d, id, p.name, true, d.signal);
        if ("reason" in made) { d.say(line("installVaultFailed", { person: p.name, path: made.path, reason: made.reason })); return null; }
      } else {
        const folder = readSettings(d.home.settings).settings.zoneFolder;
        if (sharedFolder(d.home, vault) === folder && inHome(d.home, join(vault, folder)) === "ok") continue;
        const why = await joinZone({ ...d, sql, bun: d.hub.bun }, { id, name: p.name }, d.signal);
        if (why) { d.say(why); return null; }
      }
      changed = true;
    }
    return changed;
  } finally { await sql.close(); }
}

/**
 * The programs the Hub needs, before anything is made: the commands that install the missing ones on this machine are
 * shown and run after a yes; a no, or a command that fails, stops the install having made nothing (IH24).
 */
async function prerequisites(deps: InstallDeps, refresh = false): Promise<boolean> {
  const missing = await missingPrograms(deps.programs, deps.signal);
  if (missing.includes("git")) {
    const problem = await versionProblem(deps.programs, "git", deps.signal);
    if (problem) deps.say(said(problem.what), said(problem.todo));
  }
  // Once the programs are there, by this install or by hand, the run-this-by-hand line an update left goes (IH24).
  const found = async () => { await recordManualInstall(deps, "prerequisites", null); return true; };
  if (!missing.length) return await found();
  const table = INSTALL_COMMANDS[deps.platform];
  const names = missing.map((p) => PROGRAM_NAMES[p]).join(", ");
  if (!table) { deps.say(...missing.map((p) => line("installMissing", { program: PROGRAM_NAMES[p] }))); return false; }
  const commands = missing.flatMap((p) => table[p]);
  deps.say(line("installMissingList", { programs: names }), ...commands.map((c) => line("installCommand", { command: shown(c) })));
  // An update's refresh has no person at a terminal even when its process has one, as Grafana's stage takes it too.
  const refusal = installCommandsRefusal(commands, !refresh && terminalOf(deps));
  if (refusal) {
    if (refresh) await recordManualInstall(deps, "prerequisites", commands);
    deps.say(refusal); return false;
  }
  const yes = (await deps.ask(line("installRunAsk")))?.trim().toLowerCase();
  if (yes !== "y" && yes !== "yes") { deps.say(line("installRunNo", { programs: names })); return false; }
  for (const c of commands) {
    const failure = await runInstallCommand(deps.runner, c, deps.programs, deps);
    if (failure) { deps.say(failure); return false; }
  }
  const still = await missingPrograms(deps.programs, deps.signal);
  if (still.length) { deps.say(line("installStillMissing", { programs: still.map((p) => PROGRAM_NAMES[p]).join(", ") })); return false; }
  return await found();
}

/** A new password: hex, so it needs no quoting where Postgres takes it as a literal, and it is never on a command line. */
const newPassword = () => randomBytes(24).toString("hex");

/** A login's password into its own file, which only the Hub's account reads (IH18): a new one, or the one it was given. */
export function writePassword(home: Home, login: string, password = newPassword()): string {
  mkdirSync(home.passwords, { recursive: true, mode: 0o700 });
  chmodSync(home.passwords, 0o700);
  const file = join(home.passwords, login);
  writeInHome(home, file, password + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  return password;
}

/** The database stage: the cluster, the database, its tables and this machine's login. Returns whether it changed anything. */
async function databaseStage(deps: InstallDeps, address: string): Promise<boolean> {
  const { home, say } = deps;
  if (!deps.services.starts) { say(line("installStartLater", { stage: "database" })); return false; }
  const { made, changed, newLogins } = await ensureDatabase(deps, address);
  if (made) say(line("installDatabaseMade", { folder: home.database }));
  if (newLogins.length) say(line("installPasswordsSet", { logins: newLogins.join(", "), folder: home.passwords }));
  say(line("installDatabaseReady"));
  return changed;
}

/** Start the main machine's cluster, creating it only where missing, without probing or changing machine logins. */
export async function startDatabase(deps: Pick<InstallDeps, "home" | "services" | "machine" | "signal">, address: string): Promise<{ made: boolean; started: boolean }> {
  const { home } = deps;
  mkdirSync(home.root, { recursive: true, mode: 0o700 });
  chmodSync(home.root, 0o700);
  // The cluster's folders and the files it is configured by lie in the Hub's home, none of them a link, before
  // anything is made, written or started there: a link would lead initdb, the configuration and the server out (X42).
  for (const [path, leaf] of [[home.database, "folder"], [home.data, "folder"], [home.passwords, "folder"], [join(home.data, "postgresql.conf"), "file"], [join(home.data, "pg_hba.conf"), "file"]] as const) {
    if (inHome(home, path, leaf) === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path }));
  }
  let made = false;
  if (!existsSync(join(home.data, "PG_VERSION"))) {
    mkdirSync(home.database, { recursive: true, mode: 0o700 });
    writePassword(home, ADMIN_LOGIN);
    runPg("initdb", ["-D", home.data, "-U", ADMIN_LOGIN, `--pwfile=${join(home.passwords, ADMIN_LOGIN)}`, "--auth=scram-sha-256", "-E", "UTF8", "--locale=C"]);
    const listen = [...new Set([address, "127.0.0.1"])].join(",");
    writeInHome(home, join(home.data, "postgresql.conf"), [
      "",
      "# The Hub's own cluster: its socket in the Hub's home, and it listens only on Tailscale and the machine itself (IH20).",
      `listen_addresses = '${listen}'`,
      `port = ${DATABASE_PORT}`,
      `unix_socket_directories = '${home.database.replace(/'/g, "''")}'`,
      "",
    ].join("\n"), { append: true });
    made = true;
  }
  await refuseListeners(home, deps.machine, address);
  // A stop during initdb is seen only once it has ended: no service starts after it (IH16).
  deps.signal?.throwIfAborted();
  const started = (await deps.services.start("database", deps.signal)) === "started";
  // A service manager answers once the program is started, not once it takes connections: wait for the socket.
  if (started) await untilAnswers(home, deps.signal);
  return { made, started };
}

/**
 * The main machine's database, made where it is not there and started: the cluster, the database, its tables, this
 * machine's login and its row as the main machine. The install's database stage, and a whole restore's first step on a
 * machine that lost it (BK16).
 */
export async function ensureDatabase(deps: Pick<InstallDeps, "home" | "services" | "machine" | "clock" | "signal">, address: string): Promise<{ made: boolean; changed: boolean; newLogins: string[] }> {
  const { home } = deps;
  const { made, started } = await startDatabase(deps, address);
  const newLogins: string[] = made ? [ADMIN_LOGIN] : [];
  // One connection each, so the session setting below holds for every statement sent on it.
  const admin = connect(home, ADMIN_LOGIN, "postgres", 1);
  let changed = made || started;
  try {
    await quiet(admin);
    const dbs = await admin`select 1 from pg_database where datname = ${DATABASE_NAME}`;
    if (!dbs.length) { await admin.unsafe(`create database ${DATABASE_NAME} owner ${ADMIN_LOGIN}`); changed = true; }
  } finally { await admin.close(); }

  const hub = connect(home, ADMIN_LOGIN, DATABASE_NAME, 1);
  const login = machineLogin(deps.machine);
  try {
    await quiet(hub);
    const before = await hub`select table_name from information_schema.tables where table_schema = 'public'` as { table_name: string }[];
    if (tables().some((t) => !before.some((b) => b.table_name === t))) changed = true;
    await makeTables(hub);
    await upgradeNames(hub);
    await upgradeProgress(hub, deps.home.settings);
    await upgradePresets(hub, deps.home.settings, deps.clock.now());
    if (await ensureLogin(deps.home, hub, login)) { changed = true; newLogins.push(login); }
    await grantLogin(hub, login);
    // Every machine's login kept as its verifier, as the database holds it now: a household from before keeps every
    // password as it is, and its dump carries them, so a restore lets every machine in (SR25).
    for (const m of await hub`select login from machines where login is not null and state = 'joined'` as { login: string }[]) await keepVerifier(hub, m.login);
    // Every value this machine holds is listed in the store, the passwords the install just made among them (SE02 SE05).
    await listHeld(hub, home, deps.machine);
    await moveToolTokens(hub, home, deps.machine);
    // This machine is the household's main machine, which holds the store (IH10).
    await mainMachine(hub, deps.machine, deps.clock.now());
  } finally { await hub.close(); }
  return { made, changed, newLogins };
}

/** Waits, at most a minute, until the cluster takes a connection on its socket. */
export async function untilAnswers(home: Home, signal?: AbortSignal): Promise<void> {
  for (let i = 0; i < 120; i++) {
    signal?.throwIfAborted();
    const probe = connect(home, ADMIN_LOGIN, "postgres", 1);
    try { await probe`select 1`; return; } catch { await sleep(500, undefined, { signal }); } finally { await probe.close({ timeout: 0 }).catch(() => {}); }
  }
}

/**
 * An existing main machine's store, brought up to this Hub before anything serves, as its install does (decision 1):
 * the schema, each machine login's rights on what it adds, the list of what this machine holds, and the tool logins'
 * tokens moved from the database into the secret store. The chats and the Board run it at each start, one at a time.
 */
export async function upgradeStore(home: Home, machine: string): Promise<void> {
  if (joinedTo(home) || !existsSync(join(home.data, "PG_VERSION"))) return;
  const hub = connect(home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    await quiet(hub);
    await hub`select pg_advisory_lock(hashtext('imprnt-hub-store-upgrade'))`;
    await makeTables(hub);
    await upgradeNames(hub);
    await upgradeProgress(hub, home.settings);
    for (const m of await hub`select login from machines where login is not null and state <> 'retired'` as { login: string }[]) await grantLogin(hub, m.login);
    await underSettingsLock(hub, () => saveSettings(home.settings, {}, readSettings(home.settings).version));
    await upgradePresets(hub, home.settings, systemClock.now());
    await listHeld(hub, home, machine);
    await moveToolTokens(hub, home, machine);
  } finally { await hub.close(); }
}

/**
 * Turns off, for this one session, every log line that would hold a statement's text: a password is set in a statement,
 * so a logged statement, a logged slow statement or a logged failed statement would write it into the server's log (X27).
 */
export async function quiet(session: SQL): Promise<void> {
  for (const setting of ["log_statement = 'none'", "log_min_duration_statement = -1", "log_min_duration_sample = -1",
    "log_statement_sample_rate = 0", "log_transaction_sample_rate = 0", "log_duration = off", "log_min_error_statement = panic"]) {
    await session.unsafe(`set ${setting}`);
  }
}

/** What every machine's login may do in the Hub's database: its tables and their sequences, and nothing else. */
export async function grantLogin(admin: SQL, login: string): Promise<void> {
  await admin.unsafe(`grant connect on database ${DATABASE_NAME} to ${login}`);
  await admin.unsafe(`grant select, insert, update, delete on all tables in schema public to ${login}`);
  await admin.unsafe(`grant usage, select, update on all sequences in schema public to ${login}`);
}

/** A machine's own login, with a password in its own file; one that already works is left as it is. */
export async function ensureLogin(home: Home, admin: SQL, login: string): Promise<boolean> {
  const roles = await admin`select 1 from pg_roles where rolname = ${login}`;
  if (roles.length && existsSync(join(home.passwords, login))) {
    const own = connect(home, login);
    try { if ((await answers(own)).ok) { await keepVerifier(admin, login); return false; } } finally { await own.close(); }
  }
  const password = writePassword(home, login);
  await admin.unsafe(`${roles.length ? "alter" : "create"} role ${login} login password '${password}'`);
  // The store keeps the verifier the database made of it, never the password, so a restore makes the login again (SR25).
  await keepVerifier(admin, login);
  return true;
}

/**
 * The Hub's tables as this version has them, and every machine's login kept as its verifier, on the main machine's
 * database with its administrator: what an update brings, applied by the new version's own self-repair as it first
 * reaches the store (IH17 SR25). Each statement adds only what is missing.
 */
export async function migrate(home: Home): Promise<void> {
  const admin = connect(home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    await quiet(admin);
    // The same lock as `upgradeStore`: the chats and the Board may be upgrading the store at this moment.
    await admin`select pg_advisory_lock(hashtext('imprnt-hub-store-upgrade'))`;
    await makeTables(admin);
    await upgradeNames(admin);
    await upgradeProgress(admin, home.settings);
    await upgradePresets(admin, home.settings, systemClock.now());
    for (const m of await admin`select login from machines where login is not null and state = 'joined'` as { login: string }[]) await keepVerifier(admin, m.login);
  } finally { await admin.close({ timeout: 0 }).catch(() => {}); }
}

/**
 * The start of a machine's own programs, the one path an install, a join and a whole restore take (SR04 SR33): an
 * added machine's chats, then every machine's self-repair, which starts the rest it runs and keeps them running, the
 * main machine's Board and chats among them. "started" when it started anything, "running" when all ran already.
 */
export async function startParts(services: Services, home: Home, signal?: AbortSignal): Promise<"started" | "running" | "none"> {
  if (!services.starts) return "none";
  const parts: Part[] = joinedTo(home) ? ["chats", "repair"] : ["repair"];
  let started = false;
  for (const p of parts) {
    signal?.throwIfAborted();
    if ((await services.start(p, signal)) === "started") started = true;
  }
  signal?.throwIfAborted();
  return started ? "started" : "running";
}

/**
 * Grafana's stage on the main machine (GF01): its install step, Docker offered first where it is missing and installed
 * only after a yes; then its dashboards once it answers. Returns whether it changed anything; false when the person
 * said no to Docker; "waits" when a refresh left Grafana for the Board's check (IH37); or null when the step was
 * interrupted, or, on a person's install, when Grafana with Docker there or accepted was not set up and it said why: a
 * part not set up, after which a whole install goes on (IH24).
 */
async function grafanaStage(deps: InstallDeps, refresh = false): Promise<boolean | null | "waits"> {
  // Grafana reads the database, which a machine that cannot start its programs has not made.
  if (!deps.services.starts) return refresh ? null : false;
  const { apiOf, importSaved, installGrafana, syncDashboards } = await import("./grafana/grafana.ts");
  const { DOCKER_INSTALL, DOCKER_START, dockerProgram, dockerState } = await import("./grafana/docker.ts");
  const { dockerStartup } = await import("./grafana/startup.ts");
  const part = line("repairPartGrafana");
  // A refresh gives Grafana's step a time of its own, well inside the Update's ten minutes for the whole refresh, so a
  // Docker that answers but hangs ends as Grafana waiting, never as the Update's deadline (IH37).
  const budget = new AbortController();
  const clearBudget = refresh ? deps.clock.every(GRAFANA_REFRESH_MS, () => budget.abort()) : () => {};
  const signal = refresh ? (deps.signal ? AbortSignal.any([deps.signal, budget.signal]) : budget.signal) : deps.signal;
  const at = { programs: deps.programs, clock: deps.clock, signal };
  // Every command of the step stops with it, a refresh's within Grafana's own time.
  const runner: Runner = { run: (command, opts) => deps.runner.run(command, { ...opts, ...(signal ? { signal: opts?.signal ? AbortSignal.any([opts.signal, signal]) : signal } : {}) }) };
  // Whether a line already said why Grafana was not started, so a refresh adds no second one for the same cause (X35).
  let told = false;
  const tell = (...lines: Line[]): null => { deps.say(...lines); told = true; return null; };
  const down = async () => {
    if (!refresh || signal?.aborted) return false;
    const state = await dockerState(at);
    if (signal?.aborted || state === "running") return false;
    const key = state === "missing" ? "grafanaNoDocker" : state === "denied" ? "grafanaDockerDenied" : deps.platform === "darwin" ? "grafanaDockerSignIn" : "grafanaDockerStopped";
    deps.say(line(key, { machine: deps.machine }));
    // An Update never asks or installs, but Docker's install that needs an administrator stays on the Board as the
    // command to run by hand until an install or update finds Docker (IH24 GF01).
    const command = state === "missing" ? DOCKER_INSTALL[deps.platform] : undefined;
    if (command && installCommandRefusal(command, false)) await recordManualInstall(deps, "grafana", [command]);
    return told = true;
  };
  const steps = async (): Promise<boolean | null | "waits"> => {
    if (await down()) return "waits";
    if (deps.signal?.aborted) return null;
    const sql = connect(deps.home, machineLogin(deps.machine), undefined, 1);
    try {
      const g = { home: deps.home, sql, clock: deps.clock, machine: deps.machine, programs: deps.programs, tailscale: deps.tailscale, signal, platform: deps.platform };
      // Docker Desktop answers a while after it is opened, so a person's install waits for it a bounded time, on the
      // Hub's clock and until its stop, rather than find it stopped a moment later; past that, Grafana's step says so.
      const desktopAnswers = async () => {
        if ((await dockerState(g)) !== "stopped") return;
        const waited = new AbortController();
        const clear = deps.clock.every(DOCKER_DESKTOP_WAIT_MS, () => waited.abort());
        const until = deps.signal ? AbortSignal.any([deps.signal, waited.signal]) : waited.signal;
        deps.say(line("installDockerWaiting"));
        try {
          while (!until.aborted && (await dockerState({ ...g, signal: until })) === "stopped") await sleep(1000, undefined, { signal: until }).catch(() => {});
        } finally { clear(); }
      };
      // Docker's start at boot or sign-in. False once a line has said why it is not in place, which tells the cause.
      const startup = async () => {
        // A refresh found Docker answering and asks for no privilege (IH34): on Linux nothing runs, and a Docker that
        // stops meanwhile is found by Grafana's own step and said once (IH37).
        if (refresh && deps.platform === "linux") return true;
        const failure = await dockerStartup(g, runner);
        // A login item the Hub did not make is left as it is (X42); in a refresh Docker already answers, so Grafana's
        // step goes on and only Docker's start after a restart is in doubt (IH37 GF23).
        if (failure === "agent") { deps.say(line("repairDockerLoginItem", { Machine: deps.machine })); return refresh; }
        const start = DOCKER_START[deps.platform];
        if (failure === "admin" && start) {
          // Docker's start tried sudo without a password; the one sudo asked for is the person's terminal's to take, and
          // with none, the command goes to them to run by hand (IH24).
          const refusal = installCommandRefusal(start, !refresh && terminalOf(deps));
          if (refusal) {
            if (refresh) await recordManualInstall(deps, "grafana", [start]);
            deps.say(refusal); return false;
          }
          // sudo's own prompt says nothing of what it is for: the command and its purpose come first, as every other one's.
          deps.say(line("installDockerStart"), line("installCommand", { command: shown(start) }));
          const failed = await runInstallCommand(runner, start, deps.programs, deps, part);
          if (failed) deps.say(failed);
          return !failed;
        }
        if (failure) deps.say(line("repairDockerFailed", { Machine: deps.machine, cause: line(failure === "missing" ? "repairCauseInstallerMissing" : "repairCauseInstallerFailed") }));
        else if (!refresh && deps.platform === "darwin") await desktopAnswers();
        return !failure;
      };
      if (dockerProgram(deps.programs)) {
        await recordManualInstall(deps, "grafana", null);
        if (!(await startup())) return told = true, null;
      }
      let r = await installGrafana(g);
      if (!r.ok && r.why === "missing") {
        const machine = (await sql`select name from machines where machine = ${deps.machine}` as { name: string }[])[0]?.name ?? deps.machine;
        const command = DOCKER_INSTALL[deps.platform];
        const refusal = command && installCommandRefusal(command, !refresh && terminalOf(deps));
        if (refusal) {
          if (refresh) await recordManualInstall(deps, "grafana", [command!]);
          return tell(refusal);
        }
        const yes = (await deps.ask(line("grafanaNoDockerCli", { machine })))?.trim().toLowerCase();
        if ((yes !== "y" && yes !== "yes") || !command) { deps.say(line("grafanaDockerAsked")); return refresh ? (told = true, null) : false; }
        const failure = await runInstallCommand(runner, command, deps.programs, deps, part);
        if (failure) return tell(failure);
        await recordManualInstall(deps, "grafana", null);
        if (!(await startup())) return told = true, null;
        r = await installGrafana(g);
        // An install command that ended well but left no docker program names neither the part nor a next step itself.
        if (!r.ok && r.why === "missing") return tell(line("grafanaNoDockerAfter", { machine }));
      }
      if (refresh && !r.ok && await down()) return "waits";
      // A Grafana the person chose that was not set up, for any cause, has said why, and is a part that failed (IH24);
      // in a refresh that line is the one for its cause (X35).
      if (!r.ok) return r.said.length ? tell(...r.said) : null;
      deps.say(...r.said);
      // A first install's check writes its dashboards once the new Grafana answers (GF04).
      if (!refresh) return true;
      // The Update press authorizes its dashboards too, independently of automatic repair's permissions (IH37).
      const api = await apiOf(g, r.at);
      if (!api) return null;
      // A replacement container can be running before its HTTP API is ready. Bound probes and pauses together.
      const deadlineStop = new AbortController();
      const ready = AbortSignal.any([deadlineStop.signal, ...(signal ? [signal] : [])]);
      const deadline = setTimeout(() => deadlineStop.abort(), 30_000);
      try {
        while (!(await api.answers(ready))) {
          if (ready.aborted) return null;
          await sleep(250, undefined, { signal: ready }).catch(() => {});
        }
        if (ready.aborted) return null;
      } finally { clearTimeout(deadline); }
      signal?.throwIfAborted();
      await importSaved(g, api);
      signal?.throwIfAborted();
      await syncDashboards(g, api);
      return true;
    } finally { await sql.close(); }
  };
  try {
    if (!refresh) {
      try { return await steps(); }
      catch (error) {
        // A stop and the service manager's own cause are the install's own to say, as for every other stage.
        if (deps.signal?.aborted || error instanceof ServiceError) throw error;
        // Anything else that ends Grafana's step leaves the part not set up, said in one line, and the install goes on (IH24).
        try { deps.log.write("error", "logGrafanaFailed", { reason: String((error as Error)?.message ?? error) }); } catch { /* the log itself failed */ }
        deps.say(line("grafanaStepFailed", { cause: error instanceof HubError ? error.line.replace(/\.$/, "") : line("grafanaCauseUnexpected") }));
        return null;
      }
    }
    // An Update (`install --refresh`) never fails or rolls back on Grafana or Docker (IH37 GF23): short of an
    // interruption, any outcome that leaves Grafana not updated is said once, and the Board's check carries its warning
    // and repair. A person's install, first or run again, follows IH24 instead.
    try {
      const made = await steps();
      if (made !== null) return made;
    } catch (error) {
      if (deps.signal?.aborted) throw error;
      if (!budget.signal.aborted) deps.log.write("warning", "logGrafanaWaits", { machine: deps.machine, reason: error instanceof Error ? error.message : String(error) });
    }
    if (deps.signal?.aborted) return null;
    if (budget.signal.aborted) deps.log.write("warning", "logGrafanaOutOfTime", { machine: deps.machine, minutes: GRAFANA_REFRESH_MS / 60_000 });
    if (!told && !(await down())) deps.say(line("grafanaUpdateWaits", { machine: deps.machine }));
    return "waits";
  } finally { clearBudget(); }
}

/** Render this machine's services and register them for unattended boot without editing system boot configuration (IH03 IH04). */
async function servicesStage(deps: InstallDeps): Promise<boolean> {
  const parts: readonly Part[] = joinedTo(deps.home) ? ["chats", "repair"] : PARTS;
  const rendered = renderServices(deps.platform, deps.home, deps.hub, deps.programs).filter((r) => parts.includes(r.part));
  const { written } = writeServices(deps.home, rendered);
  if (deps.services.starts && !deps.deferStart) for (const part of parts) {
    if (deps.signal?.aborted) return false;
    await deps.services.register?.(part, deps.signal);
  }
  const labels = rendered.map((r) => r.label).join(", ");
  deps.say(line(written.length ? "installServicesWritten" : "installServicesSame", { labels, folder: deps.home.services }));
  return written.length > 0;
}

/** Shows every setting with its value, and lets the person change any of them now (IH07). */
async function settingsStep(deps: InstallDeps, address: string): Promise<boolean> {
  const { say } = deps;
  if (!deps.services.starts) { say(line("settingsNoStore")); return false; }
  const rows = () => {
    const now = readSettings(deps.home.settings).settings;
    return SETTING_KEYS.map((key) => {
      const def = SETTINGS[key];
      const text = (def.text as (v: unknown) => string)(now[key]);
      const value = key === "address" && !text ? `${line("settingAddressDefault")}, ${address}` : text || line("settingsNone");
      return line("installSettingRow", { setting: line(def.label), value, about: line(def.about) });
    });
  };
  const sql = connect(deps.home, machineLogin(deps.machine), undefined, 1);
  try {
  // Pin the main machine's zone even when every default is accepted (IH12 BD10).
  await underSettingsLock(sql, () => saveSettings(deps.home.settings, {}, readSettings(deps.home.settings).version));
  // New chats run on the main machine until the household picks another on the Board; a choice made before is kept (CH06).
  if (readSettings(deps.home.settings).agents.householdMachine === null) {
    await underSettingsLock(sql, () => saveAgents(deps.home.settings, readSettings(deps.home.settings).version, (a) => setHouseholdMachine(a, deps.machine)));
  }
  say(line("installSettingsHeader"), ...rows());
  let changed = false;
  for (;;) {
    const word = (await deps.ask(line("installSettingAsk")))?.trim() ?? "";
    if (!word) return changed;
    const key = SETTING_KEYS.find((k) => k.toLowerCase() === word.toLowerCase() || line(SETTINGS[k].label).toLowerCase() === word.toLowerCase());
    if (!key) { say(line("installSettingUnknown", { word })); continue; }
    const read = readSettings(deps.home.settings);
    const value = await deps.ask(line("installSettingValue", { setting: line(SETTINGS[key].label) }));
    if (value === null || deps.signal?.aborted) return changed;
    const saved = await underSettingsLock(sql, () => saveSettings(deps.home.settings, { [key]: value } as Partial<Record<SettingKey, string>>, read.version));
    if (!saved.ok) { say(line("installSettingRefused", { setting: line(SETTINGS[key].label), reason: saved.line })); continue; }
    if (saved.changed.length) changed = true;
    say(line("installSettingSaved", { setting: line(SETTINGS[key].label), value: value.trim() || line("settingsNone") }));
  }
  } finally { await sql.close(); }
}

/** Removes only this installation's services; the household's data stays in its home (IH04). */
export async function uninstallServices(services: Services): Promise<void> {
  await services.checkUninstall?.();
  if (services.uninstall) return services.uninstall();
  const programs = await services.programs();
  // Stop the supervisor first so it cannot recreate a part while it is being removed.
  for (const part of ["repair", "chats", "board", "database"] as const) {
    if (programs.some((p) => p.label === labelOf(part))) await services.removeProgram(labelOf(part));
  }
}

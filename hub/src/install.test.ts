import { install } from "./install.ts";
import { DEFAULT_PRESET, presetId, presetProblem, setHouseholdMachine } from "./engines/presets.ts";
import { readValue } from "./secrets/store.ts";
import { endLogins, machineLogins } from "./logins/command.ts";
import { testBoard } from "./board/test-board.ts";
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_LOGIN, DATABASE_NAME, DATABASE_PORT, machineLogin } from "./home.ts";
import { renderServices } from "./services.ts";
import { managerServices } from "./service-manager.ts";
import { readSettings, saveAgents } from "./settings/settings.ts";
import { connect, pgEnv, pgProgram } from "./store/postgres.ts";
import { loadPlugins } from "./plugins/registry.ts";
import { tables } from "./store/store.ts";
import { VIEWS } from "./grafana/views.ts";
import { accountCore, INSTALL_COMMANDS } from "./prerequisites.ts";
import { doneAll, FAKE_CORE, onDone, sources, testHome, testPlatform, type TestHome } from "./test-home.ts";
import { line } from "./text/catalog.ts";
import { lineLike } from "./test-lines.ts";

afterEach(doneAll);

const SLOW = 60_000;

/** Every file under a folder with its bytes, leaving out the database's own data, which Postgres writes by itself. */
function files(dir: string, skip: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (skip.some((s) => p.startsWith(s))) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[p] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

test("[IH05][IH19] run the install twice on a fresh machine: the first makes the database, its tables, its logins and starts it; the second changes nothing and says so", async () => {
  const t = testHome();
  const first = t.cli(["install"], "main\nopenrouter\n\n");
  expect(first.code).toBe(0);
  expect(first.out).toContain(line("installDatabaseMade", { folder: t.home.database }));
  expect(first.out).toContain(line("installDatabaseReady"));
  expect(first.out).toContain(line("installDone"));
  expect(first.out).not.toMatch(lineLike("installStartLater"));
  expect(await t.services.running("database")).toBe(true);
  const own = connect(t.home, machineLogin(t.machine));
  const made = (await own`select table_name from information_schema.tables where table_schema = 'public' order by 1`).map((r: any) => r.table_name);
  await loadPlugins(null);
  expect(made).toEqual([...tables(), ...VIEWS].sort());
  await own`insert into gaps (key, shown) values ('probe', 1)`;
  await own.close();

  const admin = connect(t.home, ADMIN_LOGIN, DATABASE_NAME);
  const state = async () => JSON.stringify({
    roles: await admin`select rolname, rolpassword from pg_authid where rolname like 'hub_%' order by 1`,
    dbs: await admin`select datname from pg_database order by 1`,
    tables: await admin`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
    gaps: await admin`select * from gaps`,
  });
  const before = await state();
  const keep = files(t.home.root, [t.home.data, t.home.logs, join(t.home.database, ".s.PGSQL")]);

  const second = t.cli(["install"], "main\n\n");
  expect(second.code).toBe(0);
  expect(second.out).not.toMatch(lineLike("installDatabaseMade"));
  expect(second.out).not.toMatch(lineLike("installPasswordsSet"));
  expect(second.out).toContain(line("installDatabaseReady"));
  expect(second.out).toContain(line("installServicesSame", { labels: "imprnt.hub.database, imprnt.hub.board, imprnt.hub.chats, imprnt.hub.repair", folder: t.home.services }));
  expect(second.out).toContain(line("installNothingChanged"));
  expect(await state()).toBe(before);
  expect(files(t.home.root, [t.home.data, t.home.logs, join(t.home.database, ".s.PGSQL")])).toEqual(keep);
  await admin.close();
}, SLOW);

test("[X13][IH07][X18] install on OpenRouter names its paid setup and asks for an OpenRouter key with credit, then keeps it on reinstall", async () => {
  const t = testHome();
  const key = "invented-openrouter-credit-key";
  // Main machine, OpenRouter, unchanged settings, no people yet, no voice, decline Docker, then the model key.
  const answers = ["main", "openrouter", "", "", "", "n", key];
  const said: string[] = [];
  let hidden = false;
  const code = await install({
    ...t, platform: process.platform, hub: { bun: process.execPath, cli: join(import.meta.dir, "cli.ts") }, terminal: () => true,
    say: (...lines) => said.push(...lines),
    ask: async (q, options) => {
      said.push(q);
      const value = answers.shift() ?? null;
      if (value === key) hidden = options?.secret === true && options.signal instanceof AbortSignal;
      return value;
    },
  });
  const r = { code, said };
  expect(hidden).toBe(true);
  expect(r.code).toBe(0);
  const agents = readSettings(t.home.settings).agents;
  expect(agents.presets).toEqual([{ engine: "opencode", model: "deepseek/deepseek-v4.1-flash", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" }]);
  expect(agents.household).toBe(presetId(DEFAULT_PRESET));
  expect(r.said).toContain(line("installModelKeyAsk", { setup: "OpenCode deepseek/deepseek-v4.1-flash" }));
  expect(readValue(t.home, "keys/openrouter")).toBe(key);
  expect(statSync(join(t.home.keys, "openrouter")).mode & 0o777).toBe(0o600);
  expect(r.said.join("\n")).not.toContain(key);
  const again = await t.install();
  expect(again.said.join("\n")).not.toMatch(lineLike("installModelKeyAsk"));
  expect(readValue(t.home, "keys/openrouter")).toBe(key);
}, SLOW);

test("[X13][IH07] install without a model key explains that the setup still needs one on the Board", async () => {
  const t = testHome();
  const r = await t.install();
  expect(r.said).toContain(line("installModelNoKey"));
  expect(readValue(t.home, "keys/openrouter")).toBeNull();
}, SLOW);

const PLANS = { claude: { engine: "claude-code", name: "Claude Code opus", provider: "Claude" }, chatgpt: { engine: "codex", name: "Codex gpt-6.1-sol", provider: "ChatGPT" } } as const;

for (const [ai, plan] of Object.entries(PLANS)) test(`[X13][IH07][IH19][LG03] a household that picks ${ai} starts on that plan with no key; the sign-in stays offered after a failed or abandoned one, and a rerun asks nothing`, async () => {
  const t = testHome();
  const r = await t.install(["main", ""], undefined, ai);
  expect(r.code).toBe(0);
  const signIn = (said: string[]) => said.filter((l) => l === line("installAiSignIn", { provider: plan.provider, address: `http://${t.machine}:${readSettings(t.home.settings).settings.port}`, page: plan.engine, button: line("buttonLogIn") }));
  const { agents } = readSettings(t.home.settings);
  expect(agents.presets).toHaveLength(1);
  expect(agents.presets[0]).toMatchObject({ engine: plan.engine, pays: "plan", effort: "medium" });
  expect(presetProblem(agents.presets[0])).toBeNull();
  expect(agents.household).toBe(presetId(agents.presets[0]!));
  expect(r.said).toContain(line("installAiChosen", { setup: plan.name }));
  expect(r.said.filter((l) => l === line("installAiOwn", { tab: line("tabKeys") }))).toHaveLength(1);
  expect(signIn(r.said)).toHaveLength(1);
  expect(r.said.join("\n")).not.toMatch(lineLike("installModelKeyAsk"));

  // The sign-in itself, from the page the install names, on this machine's chats.
  const b = await testBoard(t);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(async () => { endLogins(t.home); await sql.close(); });
  await sql`insert into in_touch (machine, at, logins) values (${t.machine}, ${t.clock.now()}, '{}')`;
  const login = async (then: "fail" | "wait" | "finish", state: string) => {
    t.engines.script({ login: { link: ai === "claude" ? "https://claude.ai/oauth/authorize?code=true" : "https://auth.openai.com/codex/device", code: "WXYZ-QRSTU", then } });
    await b.post(`/providers/${plan.engine}/login`, { machine: t.machine, login: "household" });
    await machineLogins({ sql, clock: t.clock, machine: t.machine, home: t.home, programs: t.programs });
    const now = async () => (await sql`select state from plan_logins order by id desc limit 1`)[0]?.state;
    for (let i = 0; i < 200 && (await now()) !== state; i++) await Bun.sleep(50);
    expect(await now()).toBe(state);
  };
  const settings = readFileSync(t.home.settings, "utf8");
  // One that failed, then one the person left open and never came back to.
  for (const [then, state] of [["fail", "failed"], ["wait", "waiting"]] as const) {
    await login(then, state);
    const again = await t.install();
    expect(again.said).not.toContain(line("installAiAsk"));
    expect(again.said).toContain(line("installNothingChanged"));
    expect(signIn(again.said)).toHaveLength(1);
  }
  t.clock.advance(16 * 60_000);
  await machineLogins({ sql, clock: t.clock, machine: t.machine, home: t.home, programs: t.programs });
  expect((await sql`select state from plan_logins order by id desc limit 1`)[0].state).toBe("expired");
  // Another machine that holds the login answers chats too.
  await sql`insert into in_touch (machine, at, logins) values ('attic', ${t.clock.now()}, ${sql.array([plan.engine], "text")})`;
  expect(signIn((await t.install()).said)).toHaveLength(0);
  await sql`delete from in_touch where machine = 'attic'`;
  await login("finish", "done");
  const signedIn = await t.install();
  expect(signedIn.said).not.toContain(line("installAiAsk"));
  expect(signIn(signedIn.said)).toHaveLength(0);
  expect(readFileSync(t.home.settings, "utf8")).toBe(settings);
}, SLOW);

test("[X13][IH07] the choice of AI has no default: Enter and another word ask again, no answer stops the install, and the next run asks again", async () => {
  const t = testHome();
  const answers = ["", "gemini"];
  const ask = (q: string) => q === line("installAsk") ? "main" : null;
  const said: string[] = [];
  const run = () => install({ ...t, platform: process.platform, hub: { bun: process.execPath, cli: join(import.meta.dir, "cli.ts") }, terminal: () => true,
    say: (...lines) => said.push(...lines), ask: async (q) => { said.push(q); return q === line("installAiAsk") ? answers.shift() ?? null : ask(q); } });
  expect(await run()).toBe(2);
  expect(said.filter((l) => l === line("installAiAsk"))).toHaveLength(3);
  expect(said.at(-1)).toBe(line("installAiNone"));
  expect(existsSync(t.home.settings)).toBe(false);
  answers.push("Claude");
  expect(await run()).toBe(0);
  expect(readSettings(t.home.settings).agents.presets.map((p) => p.engine)).toEqual(["claude-code"]);
}, SLOW);

test("[X13][IH19] a household from before the choice, with people and no setup of its own in its settings, is asked nothing and keeps its setup", async () => {
  const t = testHome();
  await t.install();
  rmSync(t.home.settings);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  await sql`insert into people (id, name, added_at) values (1, 'Mara Lind', ${t.clock.now()})`;
  const r = await t.install(["main", ""], undefined, "claude");
  expect(r.said).not.toContain(line("installAiAsk"));
  expect(readSettings(t.home.settings).agents.household).toBe(presetId(DEFAULT_PRESET));
}, SLOW);

/** The install driven through its real steps as a person at a terminal, answering each question by its words; null for the rest. */
async function installAnswering(t: TestHome, answer: (question: string) => string | null, signal?: AbortSignal) {
  const said: string[] = [];
  const code = await install({
    ...t, platform: process.platform, hub: { bun: process.execPath, cli: join(import.meta.dir, "cli.ts") }, signal, terminal: () => true,
    say: (...lines) => said.push(...lines),
    ask: async (q) => { said.push(q); return answer(q) ?? (q === line("installAiAsk") ? "openrouter" : null); },
  });
  return { code, said };
}

const KEY_ASK = "Paste an OpenRouter key";
const NO_KEY = line("installModelNoKey");

test("[IH19][IH07][X07] a rerun that saves the missing model key says the install changed, and the run after it changes nothing", async () => {
  const t = testHome();
  const key = "invented-openrouter-credit-key";
  expect((await t.install()).said).toContain(NO_KEY);
  const second = await installAnswering(t, (q) => q.startsWith("install: is this the main machine") ? "main" : q.includes(KEY_ASK) ? key : null);
  expect(second.code).toBe(0);
  expect(readValue(t.home, "keys/openrouter")).toBe(key);
  expect(second.said).not.toContain(line("installNothingChanged"));
  const saved = second.said.indexOf(line("installModelKeySet"));
  expect(saved).toBeGreaterThan(-1);
  expect(second.said.indexOf(line("installDone"))).toBeGreaterThan(saved);
  const third = await t.install();
  expect(third.said.join("\n")).not.toContain(KEY_ASK);
  expect(third.said).toContain(line("installNothingChanged"));
}, SLOW);

test("[X04][X35][IH07] an install stopped at the model key question gives no key advice and does not say it finished", async () => {
  const t = testHome();
  const stop = new AbortController();
  const r = await installAnswering(t, (q) => {
    if (q.includes(KEY_ASK)) { stop.abort(); return null; }
    return q.startsWith("install: is this the main machine") ? "main" : null;
  }, stop.signal);
  expect(r.said.join("\n")).toContain(KEY_ASK);
  expect(r.said).not.toContain(NO_KEY);
  expect(r.said).not.toContain(line("installDone"));
  expect(r.said).not.toContain(line("installNothingChanged"));
  expect(readValue(t.home, "keys/openrouter")).toBeNull();
}, SLOW);

test("[X04][X35][IH07] a rerun stopped at voice with a saved model key never announces completion", async () => {
  const t = testHome();
  await installAnswering(t, q => q.startsWith("install: is this the main machine") ? "main" : q.includes(KEY_ASK) ? "invented-credit-key" : null);
  expect(readValue(t.home, "keys/openrouter")).toBe("invented-credit-key");
  const stop = new AbortController();
  const r = await installAnswering(t, q => {
    if (q.includes("voice")) { stop.abort(); return null; }
    return q.startsWith("install: is this the main machine") ? "main" : null;
  }, stop.signal);
  expect(stop.signal.aborted).toBe(true);
  expect(r.code).not.toBe(0);
  expect(r.said).not.toContain(line("installDone"));
  expect(r.said).not.toContain(line("installNothingChanged"));
  expect(r.said).not.toContain(NO_KEY);
}, SLOW);

test("[IH18] each database login of the Hub gets its own password, in its own file that only the Hub's account can read", async () => {
  const t = testHome();
  const r = await t.install();
  expect(r.code).toBe(0);
  const login = machineLogin(t.machine);
  expect(r.said).toContain(line("installPasswordsSet", { logins: `${ADMIN_LOGIN}, ${login}`, folder: t.home.passwords }));
  expect(readdirSync(t.home.passwords).sort()).toEqual([ADMIN_LOGIN, login].sort());
  expect(statSync(t.home.passwords).mode & 0o777).toBe(0o700);
  const pw: Record<string, string> = {};
  for (const name of [ADMIN_LOGIN, login]) {
    const file = join(t.home.passwords, name);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    pw[name] = readFileSync(file, "utf8").trim();
    expect(pw[name]!.length).toBeGreaterThanOrEqual(32);
  }
  expect(pw[ADMIN_LOGIN] === pw[login]).toBe(false);
  const own = connect(t.home, login);
  expect((await own`select current_user as u`)[0].u).toBe(login);
  await own.close();
  // A login does not open with another login's password.
  const { SQL } = await import("bun");
  const wrong = new SQL({ path: join(t.home.database, `.s.PGSQL.${DATABASE_PORT}`), username: login, password: pw[ADMIN_LOGIN]!, database: DATABASE_NAME, max: 1 });
  // Bun's expect().rejects spins on a query, so the refusal is caught by hand.
  let refused = "";
  try { await wrong`select 1`; } catch (e) { refused = String(e); }
  expect(refused).toMatch(/password authentication failed/);
  await wrong.close();
  // A machine login whose file is gone gets a new password, and only it.
  rmSync(join(t.home.passwords, login));
  const again = await t.install();
  expect(again.said).toContain(line("installPasswordsSet", { logins: login, folder: t.home.passwords }));
  expect(readFileSync(join(t.home.passwords, ADMIN_LOGIN), "utf8").trim() === pw[ADMIN_LOGIN]).toBe(true);
}, SLOW);

test("[IH23] the install first asks whether this is the main machine of a new household or an added one, and guesses nothing", async () => {
  const t = testHome();
  const added = t.cli(["install"], "added\n");
  expect(added.out).toStartWith(line("installAsk"));
  expect(added.out).toContain(line("installNoMainAddress"));
  expect(added.code).toBe(2);
  expect(existsSync(t.home.root)).toBe(false);
  const none = t.cli(["install"], "");
  expect(none.out).toContain(line("installNoAnswer"));
  expect(none.code).toBe(2);
  const other = await t.install(["yes"]);
  expect(other.said).toEqual([line("installAsk"), line("installNoAnswer")]);
  expect(existsSync(t.home.root)).toBe(false);
}, SLOW);

test("[IH25] the install checks that Tailscale is up before anything else", async () => {
  const t = testHome();
  t.tailscale.current = null;
  const r = await t.install(["main", ""]);
  expect(r.code).toBe(2);
  // Not even the first question: Tailscale comes first.
  expect(r.said).toEqual([line("installTailscaleDown")]);
  expect(existsSync(t.home.root)).toBe(false);
  t.tailscale.current = "127.0.0.1";
  expect((await t.install()).code).toBe(0);
}, SLOW);

test("[IH07][BD02] every setting has a default, which the install shows and a person may change then", async () => {
  const t = testHome();
  const r = t.cli(["install"], `main\nopenrouter\n${line("settingCheckEvery")}\n15\n${line("settingLogLevel")}\nloud\n\n`);
  expect(r.code).toBe(0);
  expect(r.out).toContain(line("installSettingsHeader"));
  for (const row of [`  Board port: 1337. ${line("settingPortAbout")}`, `  ${line("settingCheckEvery")}: 60. `, `  ${line("settingFreshCheckAfter")}: 10. `, `  ${line("settingLogLevel")}: info. `, `  ${line("settingDashboards")}: not set. `, `  ${line("settingOtherNames")}: not set. `, `  Board address: ${line("settingAddressDefault")}, 127.0.0.1. `]) {
    expect(r.out).toContain(row);
  }
  expect(r.out).toContain(line("installSettingSaved", { setting: line("settingCheckEvery"), value: "15" }));
  expect(r.out).toContain(line("installSettingRefused", { setting: line("settingLogLevel"), reason: `Not saved: ${line("settingLogLevel")}: ${line("badLevel")}` }));
  // The file holds only what the person changed; everything else is its default in code.
  expect(JSON.parse(readFileSync(t.home.settings, "utf8"))).toEqual({ checkEvery: 15, afterAnswer: "line", timeZone: expect.any(String), householdMachine: t.machine });
  expect(readSettings(t.home.settings).settings).toMatchObject({ checkEvery: 15, freshCheckAfter: 10, port: 1337, logLevel: "info" });
}, SLOW);

test("[CH06] the install sets the household's default machine to the main machine; a run again keeps the one chosen since", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  expect(readSettings(t.home.settings).agents.householdMachine).toBe(t.machine);
  expect(saveAgents(t.home.settings, readSettings(t.home.settings).version, (a) => setHouseholdMachine(a, "studio")).ok).toBe(true);
  expect((await t.install()).code).toBe(0);
  expect(readSettings(t.home.settings).agents.householdMachine).toBe("studio");
}, SLOW);

test("[IH01] the install runs on a normal Mac or Linux machine with nothing written by hand first: no settings file, and its programs found in one place", async () => {
  const t = testHome();
  expect(existsSync(t.home.settings)).toBe(false);
  expect((await t.install()).code).toBe(0);
  expect(readSettings(t.home.settings).settings.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  // Each platform gets its own kind of service.
  const hub = { bun: "/usr/local/bin/bun", cli: "/opt/hub/cli.ts" };
  expect(renderServices("darwin", t.home, hub).map((s) => s.file.split("/").pop())).toEqual(["imprnt.hub.database.plist", "imprnt.hub.board.plist", "imprnt.hub.chats.plist", "imprnt.hub.repair.plist"]);
  expect(renderServices("linux", t.home, hub).map((s) => s.file.split("/").pop())).toEqual(["imprnt.hub.database.service", "imprnt.hub.board.service", "imprnt.hub.chats.service", "imprnt.hub.repair.service"]);
  // Another machine points the Hub at its own PostgreSQL programs.
  const bin = join(t.root, "pg-bin");
  mkdirSync(bin);
  symlinkSync(pgProgram("initdb"), join(bin, "initdb"));
  const saved = process.env.IMPRNT_HUB_PG_BIN;
  process.env.IMPRNT_HUB_PG_BIN = bin;
  try { expect(pgProgram("initdb")).toBe(join(bin, "initdb")); } finally {
    if (saved === undefined) delete process.env.IMPRNT_HUB_PG_BIN; else process.env.IMPRNT_HUB_PG_BIN = saved;
  }
}, SLOW);

test("[IH01] the install checks the programs it needs before it makes anything: a machine without PostgreSQL or git-annex is shown what installs them, and a no makes nothing", async () => {
  const t = testHome();
  const empty = join(t.root, "no-postgres");
  mkdirSync(empty);
  const r = t.cli(["install"], "main\n\n", { IMPRNT_HUB_PG_BIN: empty });
  expect(r.code).toBe(2);
  expect(r.out).toContain(line("installMissingList", { programs: "PostgreSQL 17" }));
  expect(r.out).not.toContain(line("installDone"));
  expect(existsSync(t.home.root)).toBe(false);
  rmSync(join(t.bin, "git-annex"));
  const said = (await t.install(["main", "n"])).said;
  expect(said).toContain(line("installMissingList", { programs: "git-annex" }));
  expect(said).toContain(line("installRunNo", { programs: "git-annex" }));
  expect(t.runner.ran).toEqual([]);
  expect(existsSync(t.home.root)).toBe(false);
}, SLOW);

test("[IH24] the install checks for Bun, Postgres, git, git-annex, shows the commands that install the missing ones on this machine, and runs them only after a yes; Core's setup never runs", async () => {
  // A no: nothing runs and nothing is made.
  const t = testHome({ core: false });
  rmSync(join(t.bin, "git-annex"));
  const no = await t.install(["main", "n"]);
  expect(no.code).toBe(2);
  const brew = testPlatform() === "darwin";
  expect(no.said).toContain(line("installMissingList", { programs: "git-annex" }));
  expect(no.said).toContain(brew ? "  brew install git-annex" : "  sudo apt-get install --yes git-annex");
  expect(no.said.join(" ")).not.toContain("bun add --global imprnt");
  expect(no.said).toContain(line("installRunAsk"));
  expect(t.runner.ran).toEqual([]);
  expect(existsSync(t.home.root)).toBe(false);
  expect(readdirSync(t.fakeHome)).toEqual([]);
  // A yes: each command runs through the runner, in the table's order; with the programs there the install goes on.
  const u: TestHome = testHome({
    core: false,
    runs: (command) => {
      if (command.includes("git-annex")) writeFileSync(join(u.bin, "git-annex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      return 0;
    },
  });
  rmSync(join(u.bin, "git-annex"));
  const yes = await u.install(["main", "y", ""]);
  expect(yes.code).toBe(0);
  expect(u.runner.ran).toEqual([brew ? ["brew", "install", "git-annex"] : ["sudo", "apt-get", "install", "--yes", "git-annex"]]);
  expect(yes.said).toContain(line("installDone"));
  // The Hub never installs Core: that is the preceding npm command.
  expect(existsSync(accountCore(u.programs))).toBe(false);
  // On macOS, Homebrew's post-install steps, which make a cluster of its own, are skipped.
  expect(INSTALL_COMMANDS.darwin!.postgres).toEqual([["brew", "install", "--skip-post-install", "postgresql@17"]]);
  // On Debian, the package's own `main` cluster is switched off before the server package comes.
  const debian = INSTALL_COMMANDS.linux!.postgres;
  const at = (word: string) => debian.findIndex((c) => c.some((a) => a.includes(word)));
  expect(at("create_main_cluster")).toBeGreaterThan(-1);
  expect(at("create_main_cluster")).toBeLessThan(at("postgresql-17"));
  expect(debian[at("create_main_cluster")]).toEqual(["sudo", "sed", "-i", "-E", "s/^#?[[:space:]]*create_main_cluster[[:space:]]*=.*/create_main_cluster = false/", "/etc/postgresql-common/createcluster.conf"]);
  // The Linux table is apt's; without a terminal, refuse before asking or starting sudo.
  const v = testHome({ runs: () => 1 });
  rmSync(join(v.bin, "git-annex"));
  const { install } = await import("./install.ts");
  const said: string[] = [];
  const answers = ["main", "yes"];
  const code = await install({
    home: v.home, tailscale: v.tailscale, services: v.services, platform: "linux", machine: v.machine, hub: { bun: "bun", cli: "cli" }, log: v.log,
    programs: v.programs, clock: v.clock, runner: v.runner, terminal: () => false, say: (...l) => said.push(...l), ask: async () => answers.shift() ?? null,
  });
  expect(code).toBe(2);
  expect(v.runner.ran).toEqual([]);
  expect(answers).toEqual(["yes"]);
  expect(said).toContain(line("installNeedsTerminal", { command: "sudo apt-get install --yes git-annex" }));
  expect(existsSync(v.home.root)).toBe(false);
}, SLOW);

// The suite's machines install as a person does at a terminal, so the shared setups that install first (chatHome,
// repairRig, the household rigs) end the same on a Linux machine as on a Mac.
for (const platform of ["darwin", "linux"] as const)
test(`[IH24][GF01] ${platform}: at a terminal, the install offers Docker's own install, and a no leaves only Grafana unset with the install done`, async () => {
  const was = process.env.IMPRNT_HUB_TEST_PLATFORM;
  process.env.IMPRNT_HUB_TEST_PLATFORM = platform;
  try {
    const t = testHome();
    const r = await t.install();
    expect(r.code, r.said.join("\n")).toBe(0);
    expect(r.said.some((l) => l.startsWith("install: Charts need Docker, which is not on "))).toBe(true);
    expect(r.said).toContain(line("grafanaDockerAsked"));
    expect(r.said).toContain(line("installDone"));
    expect(r.said.join("\n")).not.toMatch(lineLike("installNeedsTerminal"));
    expect(t.runner.ran).toEqual([]);
  } finally {
    if (was === undefined) delete process.env.IMPRNT_HUB_TEST_PLATFORM; else process.env.IMPRNT_HUB_TEST_PLATFORM = was;
  }
}, SLOW);

test("[IH24][GF01] the CLI's fake seams install as at a terminal, so a test's CLI install on Linux is offered Docker as on a Mac", async () => {
  const { seams } = await import("./cli.ts");
  const t = testHome();
  const s = seams(t.programs);
  const said: string[] = [];
  const code = await install({
    ...t, platform: "linux", hub: { bun: process.execPath, cli: join(import.meta.dir, "cli.ts") }, runner: s.runner, ...(s.terminal ? { terminal: s.terminal } : {}),
    say: (...l) => said.push(...l), ask: async (q) => { said.push(q); return q.includes("main machine") ? "main" : q === line("installAiAsk") ? "openrouter" : null; },
  });
  expect(code, said.join("\n")).toBe(0);
  expect(said.some((l) => l.startsWith("install: Charts need Docker, which is not on "))).toBe(true);
  expect(said.join("\n")).not.toMatch(lineLike("installNeedsTerminal"));
}, SLOW);

// Only a sudo command reads the terminal flag, and a Mac's install meets none of its own, so the CLI's Tailscale here
// has not granted the Hub's account operator access: its grant is sudo on every platform. Bun loads that one change to
// the CLI's own fake first; the programs the CLI starts never see it.
test("[IH24][IH25] the CLI hands its seams' terminal on to the install, so the operator grant's sudo is run, not refused", async () => {
  const t = testHome();
  const preload = join(t.root, "no-operator.ts");
  writeFileSync(preload, `import { FakeTailscale } from ${JSON.stringify(join(import.meta.dir, "tailscale.ts"))};
const grant = FakeTailscale.prototype.setOperator;
FakeTailscale.prototype.setOperator = function (d) { this.operator = null; return grant.call(this, d); };
`);
  const lane = process.env.IMPRNT_HUB_TEST_PORT ? { IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT } : {};
  const r = Bun.spawnSync([process.execPath, "--preload", preload, join(import.meta.dir, "cli.ts"), "install", "--home", t.home.root], {
    env: { ...pgEnv(), PATH: t.bin, HOME: t.fakeHome, IMPRNT_HUB_FAKES: "1", TMPDIR: t.root, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", ...lane },
    cwd: t.root, stdin: Buffer.from("main\nopenrouter\n"), stdout: "pipe", stderr: "pipe", timeout: 90_000,
  });
  const out = r.stdout.toString() + r.stderr.toString();
  expect(out).not.toMatch(lineLike("installNeedsTerminal"));
  expect(out).not.toContain(line("installTailscaleOperatorFailed"));
  expect(r.exitCode, out).toBe(0);
}, SLOW);

test("[IH02] Windows is not part of the Hub: the install refuses there and changes nothing", async () => {
  const t = testHome();
  const said: string[] = [];
  const answers = ["main", ""];
  const { install } = await import("./install.ts");
  const code = await install({
    home: t.home, tailscale: t.tailscale, services: t.services, platform: "win32", machine: t.machine, hub: { bun: "bun", cli: "cli" }, log: t.log,
    programs: t.programs, clock: t.clock, runner: t.runner,
    say: (...l) => said.push(...l), ask: async () => answers.shift() ?? null,
  });
  expect(code).toBe(2);
  expect(said).toEqual([line("installWindows")]);
  expect(existsSync(t.home.root)).toBe(false);
});

test("[IH03] the Hub's programs run as the machine's own services, never in Docker: launchd or systemd text, labelled imprnt.hub.<part>", async () => {
  const t = testHome();
  const hub = { bun: "/usr/local/bin/bun", cli: "/opt/hub/cli.ts" };
  const mac = renderServices("darwin", t.home, hub);
  expect(mac.map((s) => s.label)).toEqual(["imprnt.hub.database", "imprnt.hub.board", "imprnt.hub.chats", "imprnt.hub.repair"]);
  expect(mac[0]!.text).toContain("<key>Label</key><string>imprnt.hub.database</string>");
  expect(mac[0]!.text).toContain(`<string>${pgProgram("postgres")}</string>`);
  expect(mac[1]!.text).toContain(`<string>${t.home.root}</string>`);
  const linux = renderServices("linux", t.home, hub);
  expect(linux[1]!.text).toContain(`ExecStart=/usr/local/bin/bun /opt/hub/cli.ts board --home ${t.home.root}`);
  expect(linux[2]!.text).toContain(`ExecStart=/usr/local/bin/bun /opt/hub/cli.ts chats --home ${t.home.root}`);
  for (const s of [...mac, ...linux]) expect(s.text.toLowerCase()).not.toContain("docker");
  // The real seam on a machine whose PATH has no service manager starts nothing: it says so instead. The test's PATH
  // holds only its own programs, so no real manager is ever reached.
  const real = await import("./install.ts");
  const manager = managerServices({ platform: "linux", home: t.home, hub, programs: t.programs, clock: t.clock });
  expect(manager.starts).toBe(false);
  const said: string[] = [];
  const code = await real.install({ home: t.home, tailscale: t.tailscale, services: manager, platform: "linux", machine: t.machine, hub, log: t.log, programs: t.programs, clock: t.clock, runner: t.runner, say: (...l) => said.push(...l), ask: async () => said.length ? "" : "main" });
  expect(code).toBe(0);
  expect(said).toContain(line("installStartLater", { stage: "database" }));
  expect(existsSync(t.home.data)).toBe(false);
  expect(readdirSync(t.home.services).sort()).toEqual(["imprnt.hub.board.service", "imprnt.hub.chats.service", "imprnt.hub.database.service", "imprnt.hub.repair.service"]);
  // No program the Hub runs is Docker or its compose, but Grafana's, the one part that runs in Docker (GF01).
  // Catalog lines name Docker in recovery guidance; those are prose, not commands.
  for (const file of sources().filter((f) => !f.name.startsWith("grafana/") && !f.name.startsWith("text/"))) expect(file.text).not.toMatch(/["'`](docker|docker-compose|podman)\b/i);
});

test("[IH04] the install never edits system boot files; it registers its own services and enables Docker", async () => {
  const t = testHome();
  const outside = () => files(t.root, [t.home.root]);
  const before = outside();
  const r = t.cli(["install"], "main\nopenrouter\n\n");
  expect(r.code).toBe(0);
  expect(outside()).toEqual(before);
  expect(existsSync(join(t.fakeHome, "Library"))).toBe(false);
  expect(existsSync(join(t.fakeHome, ".config"))).toBe(false);
  expect(readdirSync(t.home.services).every((f) => f.startsWith("imprnt.hub."))).toBe(true);
  // No program the Hub runs touches a boot file. The one file under /etc of the machine it names is Debian's
  // createcluster.conf, which only keeps PostgreSQL's package from making a cluster of its own (IH24); the others are
  // inside Grafana's own containers, its configuration and its front's. Only the services seam calls the machine's
  // service manager to register the Hub for boot; Docker startup can only check or enable its existing service.
  for (const file of sources()) {
    expect(file.text).not.toMatch(/crontab|rc\.local|\/etc\/(?!postgresql-common\/createcluster\.conf"|sudoers\.d"|grafana\/|nginx\/)/);
    if (file.name !== "service-manager.ts" && file.name !== "mac-service-helper.ts") {
      // Docker's start is the one: run by startup.ts, and named in docker.ts for the person's terminal or by hand.
      const checked = file.name === "grafana/startup.ts" || file.name === "grafana/docker.ts" ? file.text
        .replace('"systemctl", "enable", "--now", "docker.service"', "")
        .replace('"systemctl", "is-enabled", "docker.service"', "")
        .replace('"systemctl", "is-active", "docker.service"', "") : file.text;
      expect(checked).not.toMatch(/launchctl|systemctl/);
    }
  }
}, SLOW);

test("[IH20] the database listens only on the machine's Tailscale address and on the machine itself", async () => {
  const t = testHome();
  t.tailscale.current = "100.64.0.7";
  expect((await t.install()).code).toBe(0);
  const conf = readFileSync(join(t.home.data, "postgresql.conf"), "utf8");
  const set = [...conf.matchAll(/^\s*listen_addresses\s*=\s*'([^']*)'/gm)].map((m) => m[1]);
  expect(set).toEqual(["100.64.0.7,127.0.0.1"]);
  expect(conf).toContain(`unix_socket_directories = '${t.home.database}'`);
}, SLOW);

test("[IH19] install --dry previews all or one stage without migrating credentials or writing a fresh home", async () => {
  const t = testHome();
  const fresh = t.cli(["install", "--dry"]);
  expect(fresh.code).toBe(0);
  expect(fresh.out).toContain(line("installDry"));
  expect(fresh.out).toContain(line("installDryVaults"));
  expect(existsSync(t.home.root)).toBe(false);
  mkdirSync(join(t.home.root, "keys"), { recursive: true });
  writeFileSync(join(t.home.root, "keys", "example"), "invented-legacy-value");
  const before = files(t.home.root);
  const stage = t.cli(["install", "vaults", "--dry"]);
  expect(stage.code).toBe(0);
  expect(stage.out).toContain(line("installDryVaults"));
  expect(stage.out).not.toContain("Offer Docker");
  expect(files(t.home.root)).toEqual(before);
  expect(t.cli(["install", "unknown-stage"]).code).toBe(2);
  expect(files(t.home.root)).toEqual(before);
});

test("[IH06][SZ20] named vaults and zone stages create missing copies through Core and keep existing notes", async () => {
  const t = testHome();
  symlinkSync(join(import.meta.dir, "..", "..", "src", "cli", "main.ts"), join(t.bin, "imprnt"));
  await t.install();
  const sql = connect(t.home, machineLogin(t.machine));
  try {
    const person = (await sql`insert into people (name, added_at) values ('Mara Lind', ${t.clock.now()}) returning id`)[0].id;
    const vault = join(t.home.people, String(person), "vault");
    expect((await t.install(["main"], "vaults")).code).toBe(0);
    expect(existsSync(join(vault, ".git"))).toBe(true);
    const before = files(vault);
    expect((await t.install(["main"], "vaults")).code).toBe(0);
    expect(files(vault)).toEqual(before);
    expect((await t.install(["main"], "zone")).code).toBe(0);
    expect(existsSync(join(vault, "wiki", "household", "_rules.md"))).toBe(true);
    const joined = files(vault);
    expect((await t.install(["main"], "zone")).code).toBe(0);
    expect(files(vault)).toEqual(joined);
  } finally { await sql.close(); }
}, SLOW);


test("[IH20] install database refuses a stopped wide listener before the service starts", async () => {
  const t = testHome();
  await t.install();
  await t.services.stop("database");
  appendFileSync(join(t.home.data, "postgresql.auto.conf"), "\nlisten_addresses = '*'\n");
  const starts: string[] = [];
  const start = t.services.start;
  t.services.start = async (part) => { starts.push(part); return await start(part); };
  await expect(t.install(["main"], "database")).rejects.toThrow("IH20");
  expect(starts).toEqual([]);
  expect(await t.services.running("database")).toBe(false);
}, SLOW);

test("[IH20] direct chats startup refuses a wide database before opening chats", async () => {
  const t = testHome();
  await t.install();
  appendFileSync(join(t.home.data, "postgresql.auto.conf"), "\nlisten_addresses = '*'\n");
  const child = t.cliRunning(["chats"]);
  const code = await Promise.race([child.exited, Bun.sleep(2000).then(() => null)]);
  // The fake keeps PostgreSQL socket-only: this proves the startup refusal, without exposing a test database.
  expect(code).toBe(2);
  expect(await new Response(child.stdout as ReadableStream<Uint8Array>).text()).not.toContain("The chats are running");
}, SLOW);

test("[IH25] install grants its account Tailscale operator access with one admin request, and retries need none", async () => {
  const t = testHome();
  t.tailscale.operator = null;
  const d = { programs: t.programs, clock: t.clock };
  expect(await t.tailscale.certificate(d)).toEqual({ why: "permission", account: "hub-user" });
  expect(t.tailscale.commands.some(c => c[0] === "cert")).toBe(true);
  // sudo asks for its password only on the person's terminal, so the request runs under a real pseudo-terminal.
  const driver = join(t.root, "operator.ts");
  writeFileSync(driver, `
import { FakeTailscale } from ${JSON.stringify(join(import.meta.dir, "tailscale.ts"))};
import { systemClock } from ${JSON.stringify(join(import.meta.dir, "clock.ts"))};
const tailscale = new FakeTailscale(), ran = [];
tailscale.operator = null;
const d = { programs: ${JSON.stringify(t.programs)}, clock: systemClock, runner: { async run(command, opts) { ran.push({ command, interactive: opts?.interactive === true }); return 0; } } };
const first = await tailscale.setOperator(d), again = await tailscale.setOperator(d);
const cert = await tailscale.certificate(d);
console.log("RESULT" + JSON.stringify({ first, again, ran, cert: "certificate" in cert }));`);
  const bridge = Bun.spawn(["/usr/bin/python3", "-c", "import os,pty,sys\ndef read(fd):\n data=os.read(fd,4096)\n if not data: raise OSError(\"terminal closed\")\n return data\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:],master_read=read)))", process.execPath, driver], {
    env: { HOME: t.fakeHome, PATH: t.bin, TERM: "dumb", IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! }, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
  onDone(async () => { try { process.kill(-bridge.pid, "SIGKILL"); } catch { /* ended */ } });
  const out = await Promise.race([new Response(bridge.stdout).text(), Bun.sleep(20_000).then(() => "timed out")]);
  expect(await bridge.exited, out).toBe(0);
  expect(JSON.parse(out.split("RESULT")[1]!.trim())).toEqual({ first: true, again: true, cert: true,
    ran: [{ command: ["sudo", "--", "tailscale", "set", "--operator=hub-user"], interactive: true }] });
}, SLOW);

test("[IH25] an administrator refusal stops install before it creates services or a database", async () => {
  const t = testHome({ runs: () => 1 });
  t.tailscale.operator = null;
  const result = await t.install(["main"], "database");
  expect(result.code).toBe(2);
  expect(result.said.join(" ")).toContain(line("installTailscaleOperatorFailed"));
  expect(existsSync(t.home.data)).toBe(false);
  expect(existsSync(t.home.services)).toBe(false);
}, SLOW);

test("[IH04] uninstall removes this home's service registrations and keeps its settings and database", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const settings = readFileSync(t.home.settings, "utf8");
  expect(readdirSync(t.home.services).some((file) => file.endsWith(".boot"))).toBe(true);
  expect(t.cli(["uninstall"]).code).toBe(0);
  expect(readdirSync(t.home.services)).toEqual([]);
  expect(readFileSync(t.home.settings, "utf8")).toBe(settings);
  expect(existsSync(join(t.home.data, "PG_VERSION"))).toBe(true);
  expect(await t.services.running("database")).toBe(false);
}, SLOW);

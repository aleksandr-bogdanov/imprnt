import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ADMIN_LOGIN, DATABASE_NAME, machineLogin, vaultPath } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { schema } from "../store/store.ts";
import { CLI, doneAll, onDone, testHome, type TestHome } from "../test-home.ts";
import { engineHome, HOUSEHOLD_LOGIN, runTurn, type TurnDeps, type TurnEvent, type TurnInput, type TurnResult } from "./driver.ts";
import { DRIVERS, SESSIONS } from "./engines.ts";
import { DEFAULT_PRESET, type Engine, type Preset } from "./presets.ts";
import { backoffMs, ENDS_BEFORE_WARNING, runSessionTurn, sessionFolder, Sessions } from "./session.ts";
import { line } from "../text/catalog.ts";
import { readSettings, saveAgents } from "../settings/settings.ts";
import { fakeLogin, sessionSetups, sessionTurns, type Call } from "./test-engine.ts";
import { closeChat, closeMachine, runningJobs, sessionJobs, stopAsked } from "../chat/jobs.ts";
import { openRecord } from "../chat/cutoff.ts";
import { turnIn } from "../chat/asker.ts";

// EN33 at the driver: each engine's kept-running mode, driven through the fake engine's session mode, which speaks each
// engine's documented long-lived format: several messages to one process, a kill, a start again that resumes, a stop.

afterEach(doneAll);
const SLOW = 60_000;

const CLAUDE: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" };
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const OPENCODE: Preset = { ...DEFAULT_PRESET, effort: "high" };
const ONE_EACH: Record<Engine, Preset> = { "claude-code": CLAUDE, codex: CODEX, opencode: OPENCODE };
const ENGINES = Object.keys(ONE_EACH) as Engine[];

async function machine(): Promise<{ t: TestHome; deps: TurnDeps; sessions: Sessions }> {
  const t = testHome();
  const r = await t.installed();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  mkdirSync(t.home.keys, { recursive: true });
  writeFileSync(join(t.home.keys, "openrouter"), "sk-or-v1-test-0123456789abcdef\n");
  fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  fakeLogin(engineHome(t.home, "codex", HOUSEHOLD_LOGIN), "codex");
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  const deps: TurnDeps = { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work };
  // A session is a job of its chat, so each chat number a test names is an open chat of this machine.
  const person = Number((await sql`insert into people (name, added_at) values ('Mara Lind', ${t.clock.now()}) returning id`)[0].id);
  await sql`insert into chats (id, person, platform, place, name, name_key, machine, added_at)
            select g, ${person}, 'discord', 'place-' || g, 'Chat ' || g, 'chat ' || g, ${t.machine}, ${t.clock.now()} from generate_series(1, 200) g`;
  const sessions = new Sessions(deps, sessionJobs(sql, t.machine, t.clock));
  onDone(async () => { await sessions.endAll(); await sql.close(); });
  return { t, deps, sessions };
}

const input = (t: TestHome, preset: Preset, extra: Partial<TurnInput> = {}): TurnInput =>
  ({ preset, prompt: "What is the budget?", person: "1", vault: join(t.root, "vault"), chat: 7, startWithinMs: 30_000, ...extra });

async function said(d: { t: TestHome; deps: TurnDeps; sessions: Sessions }, preset: Preset, extra: Partial<TurnInput> = {}): Promise<{ r: TurnResult; texts: string[]; events: TurnEvent[] }> {
  const texts: string[] = [];
  const events: TurnEvent[] = [];
  const r = await runSessionTurn(d.deps, d.sessions, input(d.t, preset, extra), SESSIONS[preset.engine], (e) => { events.push(e); if (e.kind === "text") texts.push(e.text); });
  return { r, texts, events };
}

const starts = (t: TestHome, engine: Engine): Call[] => t.engines.calls().filter((c) => c.engine === engine && c.session);
/** A process group this test may signal: the fake engine's own, never this process. */
const kill = (pid: number) => { if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } };

for (const mode of ["per-message", "kept"] as const) test(`[LG19] Claude's reported result cost survives a decreasing restored counter in ${mode} mode (review H1)`, async () => {
  const d = await machine();
  const run = async (session?: string | null) => mode === "kept"
    ? (await said(d, CLAUDE, { session })).r
    : runTurn(d.deps, input(d.t, CLAUDE, { session }), DRIVERS[CLAUDE.engine]);
  d.t.engines.script({ cost: 0.00241956, costTotal: 0.01214806, resultCosts: { "claude-haiku-5-5": 0.00241956 } });
  const a = await run();
  if (mode === "kept") await d.sessions.end(7);
  d.t.engines.script({ taskNotification: true, cost: 0.00210027, costTotal: 0.01182877, resultCosts: { "claude-haiku-5-5": 0.00210027 } });
  const b = await run(a.session);
  expect(b.ended).toBe("answered");
  expect(b.session).toBe(a.session);
  const rows = await d.deps.sql`select cost::float8 as cost, run_cost::float8 as total from turns order by id`;
  expect(rows.map((r: any) => r.cost)).toEqual([0.00241956, 0.00210027]);
  expect(rows.map((r: any) => r.total)).toEqual([0.01214806, 0.01182877]);
  d.t.engines.script({ cost: 0.003, resultCosts: { "claude-haiku-5-5": 0.001, "claude-sonnet-5-5": 0.002 } });
  expect((await run(b.session)).cost).toBe(0.003);
}, SLOW);

for (const mode of ["per-message", "kept"] as const) test(`[LG19][LG22] OpenCode records reasoning and cache writes in ${mode} mode (review H6)`, async () => {
  const d = await machine();
  const a = readSettings(d.t.home.settings).agents;
  a.prices = [{ model: OPENCODE.model, input: 2, output: 5, cached: 1, from: "2020-01-01" }];
  saveAgents(d.t.home.settings, readSettings(d.t.home.settings).version, () => ({ agents: a, said: line("turnStopped") }));
  d.t.engines.script({ steps: [{ text: "pong" }], tokens: { input: 100, output: 20, cached: 30, thought: 300, written: 200 } });
  const r = mode === "kept" ? (await said(d, OPENCODE)).r : await runTurn(d.deps, input(d.t, OPENCODE), DRIVERS.opencode);
  expect(r.ended).toBe("answered");
  expect(r.tokens).toEqual({ input: 300, output: 320, cached: 30 });
  const row = (await d.deps.sql`select input_tokens, output_tokens, cached_tokens, cost from turns order by id desc limit 1`)[0];
  expect([row.input_tokens, row.output_tokens, row.cached_tokens].map(Number)).toEqual([300, 320, 30]);
  expect(Number(row.cost)).toBeCloseTo((300 * 2 + 320 * 5 + 30) / 1e6, 10);
}, SLOW);

test("[EN33] on each engine a kept-running chat has one engine process of its own that takes each message without starting again, in its documented long-lived mode", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ conversation: true }] });
  for (const engine of ENGINES) {
    let session: string | null = null;
    const answers: string[] = [];
    for (const prompt of ["one", "two", "three"]) {
      const { r } = await said(d, ONE_EACH[engine], { prompt, session, chat: 10 + ENGINES.indexOf(engine) });
      expect(r.ended).toBe("answered");
      session = r.session;
      answers.push(r.text);
    }
    // One process answered all three, in one conversation that knows each turn before it.
    const s = starts(d.t, engine);
    expect(s.length).toBe(1);
    expect(sessionTurns(d.t.engines.dir, s[0]!.pid)).toEqual(["one", "two", "three"]);
    expect(answers).toEqual([1, 2, 3].map((n) => `conversation ${session}: turn ${n}`));
    // Each engine's own long-lived mode: Claude Code's streaming input, Codex's app server on stdio, OpenCode's ACP server.
    const args = s[0]!.args;
    if (engine === "claude-code") expect(args.join(" ")).toContain("--input-format stream-json");
    if (engine === "codex") expect(args.slice(0, 3)).toEqual(["app-server", "--listen", "stdio://"]);
    if (engine === "opencode") expect(args).toEqual(["acp"]);
  }
}, SLOW);

test("[EN33] a session that is killed starts again on the next message and resumes its conversation", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ conversation: true }] });
  for (const engine of ENGINES) {
    const chat = 20 + ENGINES.indexOf(engine);
    const first = await said(d, ONE_EACH[engine], { prompt: "remember 400", chat });
    expect(first.r.ended).toBe("answered");
    kill(starts(d.t, engine).at(-1)!.group);
    await d.sessions.get(chat)?.exited;
    // It ended on its own: counted, and due again at once.
    expect(d.sessions.ends.get(chat)?.inRow).toBe(1);
    expect(d.sessions.due(chat)).toBe(true);
    const next = await said(d, ONE_EACH[engine], { prompt: "what was it?", chat, session: first.r.session });
    expect(next.r.ended).toBe("answered");
    // A second process, on the same conversation, which counts the turn before the kill.
    expect(starts(d.t, engine).filter((c) => c.cwd === sessionFolder(d.t.work, chat)).length).toBe(2);
    expect(next.r.text).toBe(`conversation ${first.r.session}: turn 2`);
  }
}, SLOW);

test("[SL05] a Stop in the middle of a turn ends the session's process group and the turn as stopped; the session can start again at once on the same conversation", async () => {
  const d = await machine();
  for (const engine of ENGINES) {
    const chat = 30 + ENGINES.indexOf(engine);
    d.t.engines.script({ steps: [{ conversation: true }] });
    const first = await said(d, ONE_EACH[engine], { chat });
    const pid = starts(d.t, engine).at(-1)!.pid;
    const sleepFile = join(d.t.root, `sleep-${engine}`);
    d.t.engines.script({ steps: [{ text: "working" }, { sleep: sleepFile }] });
    const stop = new AbortController();
    const turn = said(d, ONE_EACH[engine], { chat, session: first.r.session, signal: stop.signal });
    for (let i = 0; i < 500 && !existsSync(sleepFile); i++) await Bun.sleep(10);
    const child = Number(await Bun.file(sleepFile).text());
    stop.abort();
    const { r } = await turn;
    expect(r.ended).toBe("stopped");
    // The engine and the command it started are gone with its group.
    for (const p of [pid, child]) expect(() => process.kill(p, 0)).toThrow();
    // A stop is no end on its own: no backoff, and the next start is at once.
    expect(d.sessions.due(chat)).toBe(true);
    d.t.engines.script({ steps: [{ conversation: true }] });
    const again = await said(d, ONE_EACH[engine], { chat, session: first.r.session });
    expect(again.r.text).toBe(`conversation ${first.r.session}: turn 3`);
  }
}, SLOW);

test("[SL05] a session that keeps ending is started again no faster than a backoff on the clock: a start asked for during it starts no process", async () => {
  expect([1, 2, 3, 4, 10].map(backoffMs)).toEqual([0, 5_000, 10_000, 20_000, 300_000]);
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const chat = 40;
  for (let n = 1; n <= 3; n++) {
    // Started with no message, as a kept-running chat's agent is, and ended by something outside the Hub; each start
    // after the first is asked for only once its backoff is over.
    if (n > 1) d.t.clock.advance(backoffMs(n - 1));
    const run = await d.sessions.ready(input(d.t, CLAUDE, { chat }), SESSIONS["claude-code"]);
    if (!("child" in run)) throw new Error("no session");
    kill(run.child.pid);
    await d.sessions.get(chat)?.left;
    expect(d.sessions.ends.get(chat)?.inRow).toBe(n);
  }
  // Within the 10 seconds of the third end, the one start path starts nothing, for the runtime or for a message.
  const before = starts(d.t, "claude-code").length;
  d.t.clock.advance(9_999);
  expect(d.sessions.cooling(chat)).toBe(true);
  const early = await d.sessions.ready(input(d.t, CLAUDE, { chat }), SESSIONS["claude-code"]);
  expect("later" in early && early.later).toBe(true);
  const turn = await said(d, CLAUDE, { chat });
  expect(turn.r.ended).toBe("not-started");
  expect(starts(d.t, "claude-code").length).toBe(before);
  d.t.clock.advance(1);
  expect(d.sessions.cooling(chat)).toBe(false);
  // An answer starts the count over.
  expect((await said(d, CLAUDE, { chat })).r.ended).toBe("answered");
  expect(starts(d.t, "claude-code").length).toBe(before + 1);
  expect(d.sessions.ends.get(chat)).toBeUndefined();
}, SLOW);

test("[EN25][SL04][EN21] the runtime's start, asked before its chat's session was refused its effort, starts none in that session's place; once a check reads another engine version, it starts one with no message", async () => {
  const d = await machine();
  const sessions = new Sessions({ ...d.deps, machine: d.t.machine }, sessionJobs(d.deps.sql, d.t.machine, d.t.clock));
  onDone(() => sessions.endAll());
  const listed = ["low", "medium", "high", "xhigh", "max"];
  const turbo: Preset = { ...CLAUDE, effort: "turbo" };
  const chat = 41;
  const kept = input(d.t, turbo, { chat, prompt: "" });
  const first = await sessions.ready(kept, SESSIONS["claude-code"], true);
  if (!("child" in first)) throw new Error("no session");
  // Claude Code warns that it ignores turbo, and the Hub ends that session.
  await first.left;
  expect(first.ignored).toEqual(listed);
  // A tick that passed its look at the refusal before the warning was read asks for the session now: none starts.
  expect(await sessions.ready(kept, SESSIONS["claude-code"], true)).toEqual({ refused: line("turnEffort", { effort: "turbo", model: "opus" }) });
  expect(starts(d.t, "claude-code")).toHaveLength(1);
  // A check reads a newer Claude Code on this machine, which takes turbo: the refusal is the older version's, and the
  // runtime's start opens a session on turbo with no message.
  d.t.engines.script({ claudeEfforts: [...listed, "turbo"] });
  await d.deps.sql`insert into engine_programs (machine, engine, version) values (${d.t.machine}, 'claude-code', '2.1.341')
                   on conflict (machine, engine) do update set version = excluded.version`;
  expect(await sessions.effortRefused(chat, turbo, "opus")).toBe(false);
  const next = await sessions.ready(kept, SESSIONS["claude-code"], true);
  expect("child" in next).toBe(true);
  for (let i = 0; i < 200 && starts(d.t, "claude-code").length < 2; i++) await Bun.sleep(10);
  expect(starts(d.t, "claude-code")).toHaveLength(2);
  expect(starts(d.t, "claude-code").at(-1)!.args).toContain("turbo");
}, SLOW);

test("[EN25][EN21] a kept session's turns record their list and their end as the engine version its process started on, also after a check reads a newer one", async () => {
  const d = await machine();
  const deps = { ...d.deps, machine: d.t.machine };
  const sessions = new Sessions(deps, sessionJobs(d.deps.sql, d.t.machine, d.t.clock));
  onDone(() => sessions.endAll());
  const setVersion = (v: string) => d.deps.sql`insert into engine_programs (machine, engine, version) values (${d.t.machine}, 'opencode', ${v})
                                               on conflict (machine, engine) do update set version = excluded.version`;
  await setVersion("2.1.4");
  d.t.engines.script({ efforts: ["default", "low", "high"], steps: [{ text: "ok" }] });
  const turn = (session: string | null) => runSessionTurn(deps, sessions, input(d.t, OPENCODE, { chat: 42, session }), SESSIONS.opencode);
  const first = await turn(null);
  expect(first.ended).toBe("answered");
  // A check reads a newer OpenCode while the session started on 2.1.4 still runs: its next turn is still 2.1.4's.
  await setVersion("2.1.9");
  expect((await turn(first.session)).ended).toBe("answered");
  expect(starts(d.t, "opencode")).toHaveLength(1);
  expect((await d.deps.sql`select engine_version from turns order by id`).map((r: { engine_version: string }) => r.engine_version)).toEqual(["2.1.4", "2.1.4"]);
  expect((await d.deps.sql`select version from model_efforts`).map((r: { version: string }) => r.version)).toEqual(["2.1.4"]);
}, SLOW);

test("[EN33][LG19] a session's turn ends with its own tokens and cost, also after restarting Claude (night H1)", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ tool: "Read", input: { file_path: "/x" } }, { text: "The budget is 400 euro." }], tokens: { input: 100, output: 7, cached: 3 }, cost: 0.25 });
  for (const engine of ENGINES) {
    const chat = 50 + ENGINES.indexOf(engine);
    const a = await said(d, ONE_EACH[engine], { chat });
    const b = await said(d, ONE_EACH[engine], { chat, session: a.r.session });
    for (const x of [a, b]) {
      expect(x.r.ended).toBe("answered");
      // OpenCode streams the answer in pieces: they make one text.
      expect(x.r.text).toBe("The budget is 400 euro.");
    }
    if (engine === "claude-code") {
      await d.sessions.end(chat);
      const c = await said(d, CLAUDE, { chat, session: b.r.session });
      expect([a.r.cost, b.r.cost, c.r.cost]).toEqual([0.25, 0.25, 0.25]);
    }
    expect(b.r.tokens.output).toBe(engine === "codex" ? 14 : 7);
  }
}, SLOW);

test("[EN33] a session's engine refuses on its own words, mapped as a turn per message maps them", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ refuse: { codex: "You've hit your usage limit.", opencode: { type: "provider.auth", status: 401, message: "bad key" } } }] });
  expect((await said(d, CODEX, { chat: 60 })).r.refused).toBe("plan");
  // OpenCode on a key: authentication refusal holds the key immediately (LG08).
  expect((await said(d, OPENCODE, { chat: 61 })).r.refused).toBe("login");
}, SLOW);

test("[EN33] the session works in its chat's own folder, which outlives its turns, and its Hub server is started once for every turn", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  await said(d, CLAUDE, { chat: 70, asker: 3, message: 99 });
  const call = starts(d.t, "claude-code").at(-1)!;
  expect(call.cwd).toBe(sessionFolder(d.t.work, 70));
  const mcp = JSON.parse(call.args[call.args.indexOf("--mcp-config") + 1]!).mcpServers.hub;
  // No turn's asker or message rides its launch: it reads each call's turn from the store (X43).
  expect(mcp.args).toContain("--kept");
  expect(mcp.args).not.toContain("--person");
  expect(mcp.args).not.toContain("--message");
  expect(existsSync(sessionFolder(d.t.work, 70))).toBe(true);
}, SLOW);

test("[EN33] a session whose engine says its conversation once, as it starts, before any message, still goes on with that conversation", async () => {
  const d = await machine();
  d.t.engines.script({ initOnce: true, steps: [{ conversation: true }] });
  const a = await said(d, CLAUDE, { chat: 80 });
  expect(a.r.session).not.toBeNull();
  const b = await said(d, CLAUDE, { chat: 80, session: a.r.session });
  expect(b.r.text).toBe(`conversation ${a.r.session}: turn 2`);
  expect(starts(d.t, "claude-code").length).toBe(1);
}, SLOW);

test("[EN33] OpenCode resumes a conversation only in the folder it was made in: a chat's session keeps one folder, so it resumes there", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ conversation: true }] });
  const a = await said(d, OPENCODE, { chat: 90 });
  // Another folder is refused (acp/error.ts); its internal session ID and path stay out of the shown reason.
  const elsewhere = await said(d, OPENCODE, { chat: 91, session: a.r.session });
  expect(elsewhere.r.ended).toBe("not-started");
  expect(elsewhere.r.reason).toBe(line("turnProviderFailed"));
  await d.sessions.end(90);
  const back = await said(d, OPENCODE, { chat: 90, session: a.r.session });
  expect(back.r.text).toBe(`conversation ${a.r.session}: turn 2`);
}, SLOW);

test("[EN33] a session that cannot open its conversation counts as one that ended, so it is started again no faster than its backoff", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ conversation: true }] });
  const made = await said(d, CODEX, { chat: 95 });
  await d.sessions.end(95);
  d.t.engines.script({ openFails: "the thread could not start" });
  for (let n = 1; n <= 3; n++) {
    if (n > 1) d.t.clock.advance(backoffMs(n - 1));
    const r = await d.sessions.ready(input(d.t, CODEX, { chat: 95, session: made.r.session }), SESSIONS.codex);
    expect("refused" in r && r.refused).toBe("the thread could not start");
    expect(d.sessions.ends.get(95)?.inRow).toBe(n);
  }
  expect(d.sessions.due(95)).toBe(false);
}, SLOW);

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const groupAlive = (pid: number) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

test("[EN33] a session's whole life is a job of its chat: admitted at the chat's gate, and an archive or a retirement stops it and waits until its process group is gone", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const run = await d.sessions.ready(input(d.t, CLAUDE, { chat: 100 }), SESSIONS["claude-code"]);
  if (!("child" in run)) throw new Error("no session");
  // Idle, with no message, it is a running job of its chat.
  expect((await runningJobs(d.deps.sql, 100)).map((j) => j.kind)).toEqual(["session"]);
  await closeChat(d.deps.sql, 100, "archiving");
  const work: Promise<unknown>[] = [];
  await stopAsked(d.deps.sql, d.t.machine, () => d.t.clock.now(), async () => {}, (p) => { work.push(p); });
  await Promise.all(work);
  // Recorded stopped only once its group is gone.
  expect(await runningJobs(d.deps.sql, 100)).toEqual([]);
  expect(groupAlive(run.child.pid)).toBe(false);
  // A closing chat admits none, and starts no process.
  const before = starts(d.t, "claude-code").length;
  const again = await d.sessions.ready(input(d.t, CLAUDE, { chat: 100 }), SESSIONS["claude-code"]);
  expect("refused" in again).toBe(true);
  expect(starts(d.t, "claude-code").length).toBe(before);
  // A machine being retired asks its sessions to stop, and admits none after.
  const other = await d.sessions.ready(input(d.t, CLAUDE, { chat: 101 }), SESSIONS["claude-code"]);
  if (!("child" in other)) throw new Error("no session");
  await d.deps.sql`insert into machines (machine, name, kind, state, asked_at) values (${d.t.machine}, 'main', 'main', 'joined', ${d.t.clock.now()}) on conflict do nothing`;
  await closeMachine(d.deps.sql, d.t.machine, true);
  await stopAsked(d.deps.sql, d.t.machine, () => d.t.clock.now(), async () => {}, (p) => { work.push(p); });
  await Promise.all(work);
  expect(groupAlive(other.child.pid)).toBe(false);
  expect("refused" in (await d.sessions.ready(input(d.t, CLAUDE, { chat: 102 }), SESSIONS["claude-code"]))).toBe(true);
}, SLOW);

test("[EN33] an engine that dies leaves nothing running: a command it started, even one holding its output open, ends with it, and the session is forgotten", async () => {
  const d = await machine();
  const chat = 110;
  const hold = join(d.t.root, "hold");
  d.t.engines.script({ steps: [{ holdOutput: hold }] });
  const turn = said(d, CLAUDE, { chat });
  for (let i = 0; i < 500 && !existsSync(hold); i++) await Bun.sleep(10);
  const child = Number(await Bun.file(hold).text());
  const engine = starts(d.t, "claude-code").at(-1)!.pid;
  // Only the engine is killed, never its group: what it started must go because the Hub reaps it.
  process.kill(engine, "SIGKILL");
  const { r } = await turn;
  expect(r.ended).not.toBe("answered");
  expect(alive(child)).toBe(false);
  expect(d.sessions.get(chat)).toBeUndefined();
  expect(await runningJobs(d.deps.sql, chat)).toEqual([]);
}, SLOW);

test("[EN33] opening a session has a deadline on the clock and takes a stop, and a stopping runtime ends a start that hangs before it waits for anything", async () => {
  const d = await machine();
  d.t.engines.script({ openHangs: true });
  let armed = false;
  d.deps.clock = { now: () => d.t.clock.now(), every: (ms, fn) => { if (ms === 30_000) armed = true; return d.t.clock.every(ms, fn); } };
  // The deadline: the engine never answers its handshake.
  const late = d.sessions.ready(input(d.t, CODEX, { chat: 120, startWithinMs: 30_000 }), SESSIONS.codex);
  for (let i = 0; i < 500 && !d.sessions.get(120); i++) await Bun.sleep(10);
  const first = d.sessions.get(120)!.child.pid;
  for (let i = 0; i < 500 && !armed; i++) await Bun.sleep(10);
  expect(armed).toBe(true);
  d.t.clock.advance(30_000);
  const r1 = await late;
  expect("late" in r1 && r1.late).toBe(true);
  expect(groupAlive(first)).toBe(false);
  // A stop during the handshake ends it at once, as a stopped turn.
  const stop = new AbortController();
  const turn = said(d, OPENCODE, { chat: 121, signal: stop.signal });
  for (let i = 0; i < 500 && !d.sessions.get(121); i++) await Bun.sleep(10);
  const second = d.sessions.get(121)!.child.pid;
  stop.abort();
  expect((await turn).r.ended).toBe("stopped");
  expect(groupAlive(second)).toBe(false);
  // The runtime stopping: the start that hangs is ended first, and the wait for it ends.
  const hung = d.sessions.ready(input(d.t, CODEX, { chat: 122 }), SESSIONS.codex);
  for (let i = 0; i < 500 && !d.sessions.get(122); i++) await Bun.sleep(10);
  const third = d.sessions.get(122)!.child.pid;
  await d.sessions.endAll();
  await hung;
  expect(groupAlive(third)).toBe(false);
}, SLOW);

test("[EN33] setup notifications do not suppress a first turn's startup deadline", async () => {
  const d = await machine();
  const asked = join(d.t.root, "config-asked");
  d.t.engines.script({ configHangs: asked });
  const updates: string[] = [];
  const turn = runSessionTurn(d.deps, d.sessions, input(d.t, OPENCODE, { chat: 125, startWithinMs: 30_000 }), SESSIONS.opencode, undefined,
    (raw) => { const update = (raw.params as { update?: { sessionUpdate?: string } } | undefined)?.update?.sessionUpdate; if (update) updates.push(update); });
  try {
    for (let i = 0; i < 500 && (!existsSync(asked) || !updates.includes("available_commands_update")); i++) await Bun.sleep(10);
    expect(existsSync(asked)).toBe(true);
    expect(updates).toContain("available_commands_update");
    const pid = d.sessions.get(125)!.child.pid;
    d.t.clock.advance(30_000);
    // Bound a regression failure locally so teardown still reaps the hung process and its turn.
    const r = await Promise.race([turn, Bun.sleep(3000).then(() => null)]);
    expect(r?.ended).toBe("timeout");
    expect(groupAlive(pid)).toBe(false);
    expect(sessionTurns(d.t.engines.dir, pid)).toHaveLength(0);
  } finally {
    await d.sessions.endAll();
    await turn;
  }
}, SLOW);

test("[EN33][MS19] OpenCode reasoning is model activity for the startup deadline but never answer text", async () => {
  const d = await machine();
  const finish = join(d.t.root, "finish-thought");
  d.t.engines.script({ steps: [{ thought: "Considering the note." }, { wait: finish }] });
  let thought = false;
  const turn = runSessionTurn(d.deps, d.sessions, input(d.t, OPENCODE, { chat: 126, startWithinMs: 30_000 }), SESSIONS.opencode, undefined,
    (raw) => { if ((raw.params as { update?: { sessionUpdate?: string } } | undefined)?.update?.sessionUpdate === "agent_thought_chunk") thought = true; });
  try {
    for (let i = 0; i < 500 && !thought; i++) await Bun.sleep(10);
    expect(thought).toBe(true);
    const pid = d.sessions.get(126)!.child.pid;
    d.t.clock.advance(30_000);
    writeFileSync(finish, JSON.stringify([{ text: "Saved." }]));
    const r = await turn;
    expect(r.ended).toBe("answered");
    expect(r.text).toBe("Saved.");
    expect(groupAlive(pid)).toBe(true);
  } finally { await d.sessions.endAll(); await turn; }
}, SLOW);

test("[EN33] an engine that exits before its turn is listening still ends that turn", async () => {
  const d = await machine();
  const chat = 130;
  const job = Number((await d.deps.sql`insert into jobs (chat, kind, label, machine, started_at) values (${chat}, 'turn', 'x', ${d.t.machine}, ${d.t.clock.now()}) returning id`)[0].id);
  const rec = await openRecord(d.deps.sql, { owner: "message", message: null, chat, job, machine: d.t.machine, at: d.t.clock.now(), preset: CLAUDE, presetId: "p", model: "opus" });
  d.t.engines.script({ diesAtStart: true });
  const turn = said(d, CLAUDE, { chat, record: rec });
  // The session's name goes on the record as its engine starts; the turn's next write waits on a lock this test holds
  // until the engine has exited.
  for (let i = 0; i < 500 && !(await d.deps.sql`select 1 from turn_records where id = ${rec} and folder is not null`).length; i++) await Bun.sleep(2);
  const other = connect(d.t.home, machineLogin(d.t.machine), undefined, 1);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const lock = other.begin(async (tx) => { await tx`select id from turn_records where id = ${rec} for update`; locked(); await held; });
  await isLocked;
  for (let i = 0; i < 500 && !d.sessions.get(chat); i++) await Bun.sleep(10);
  const run = d.sessions.get(chat)!;
  await run.exited;
  release();
  await lock;
  await other.close();
  const { r } = await turn;
  expect(r.ended).toBe("closed");
}, SLOW);

test("[EN02] a session runs only on the key it was started with: a key changed under the same name ends it and starts one on the new key", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const a = await said(d, OPENCODE, { chat: 140 });
  expect(a.r.ended).toBe("answered");
  const first = d.sessions.get(140)!.child.pid;
  writeFileSync(join(d.t.home.keys, "openrouter"), "sk-or-v1-test-another-key-9876\n");
  await said(d, OPENCODE, { chat: 140, session: a.r.session });
  const runs = starts(d.t, "opencode");
  expect(runs.length).toBe(2);
  expect(groupAlive(first)).toBe(false);
  expect(runs[1]!.credentials).toEqual({ HUB_OPENCODE_API_KEY: "keys/openrouter" });
}, SLOW);

test("[EN11][EN13] a person's own MCP servers changed on the Board reach their kept-running chat: the next turn starts the session again with the new list", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const a = await said(d, OPENCODE, { chat: 141 });
  expect(a.r.ended).toBe("answered");
  const first = d.sessions.get(141)!.child.pid;
  const saved = saveAgents(d.t.home.settings, readSettings(d.t.home.settings).version, (now) => ({ agents: { ...now, people: { ...now.people, "1": { ...now.people["1"], mcp: { notes: { command: "notes-server" } } } } }, said: line("turnStopped") }));
  expect(saved.ok).toBe(true);
  await said(d, OPENCODE, { chat: 141, session: a.r.session });
  expect(starts(d.t, "opencode").length).toBe(2);
  expect(groupAlive(first)).toBe(false);
}, SLOW);

test("[EN15] Codex resumes a conversation on the setup it is asked for, never the one it was made with: model, provider and effort go with every open", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ conversation: true }] });
  const a = await said(d, CODEX, { chat: 150 });
  expect(a.r.reported).toBe("gpt-5.5");
  const changed: Preset = { ...CODEX, model: "gpt-5.4", effort: "high" };
  const b = await said(d, changed, { chat: 150, session: a.r.session });
  expect(b.r.text).toBe(`conversation ${a.r.session}: turn 2`);
  const runs = starts(d.t, "codex");
  expect(runs.length).toBe(2);
  expect(sessionSetups(d.t.engines.dir, runs[0]!.pid)).toEqual([{ model: "gpt-5.5", effort: "medium" }]);
  expect(sessionSetups(d.t.engines.dir, runs[1]!.pid)).toEqual([{ model: "gpt-5.4", effort: "high" }]);
  // The model Codex says it runs reaches the turn, which settlement holds to the preset (EN28).
  expect(b.r.reported).toBe("gpt-5.4");
}, SLOW);

test("[EN15] OpenCode is asked for the setup's model and effort on every open, a return to the default effort included", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ conversation: true }] });
  const a = await said(d, OPENCODE, { chat: 160 });
  const plain: Preset = { ...OPENCODE, model: "qwen/qwen3-coder", effort: "default" };
  const b = await said(d, plain, { chat: 160, session: a.r.session });
  expect(b.r.text).toBe(`conversation ${a.r.session}: turn 2`);
  const runs = starts(d.t, "opencode");
  expect(sessionSetups(d.t.engines.dir, runs[0]!.pid)).toEqual([{ model: `${OPENCODE.provider}/${OPENCODE.model}`, effort: OPENCODE.effort }]);
  expect(sessionSetups(d.t.engines.dir, runs[1]!.pid)).toEqual([{ model: "openrouter/qwen/qwen3-coder", effort: "default" }]);
  // Back on the first model and effort, in a third process: each is chosen again.
  await d.sessions.end(160);
  await said(d, OPENCODE, { chat: 160, session: a.r.session });
  expect(sessionSetups(d.t.engines.dir, starts(d.t, "opencode")[2]!.pid)).toEqual([{ model: `${OPENCODE.provider}/${OPENCODE.model}`, effort: OPENCODE.effort }]);
}, SLOW);

test("[EN28] a kept-running Codex's and OpenCode's turn carries the model the engine says it runs", async () => {
  const d = await machine();
  d.t.engines.script({ model: "another-model", steps: [{ text: "ok" }] });
  expect((await said(d, CODEX, { chat: 170 })).r.reported).toBe("another-model");
  expect((await said(d, OPENCODE, { chat: 171 })).r.reported).toBe("another-model");
}, SLOW);

test("[PC18] OpenCode's tool is one step with the input it runs on, which comes after the call itself", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ tool: "bash", input: { command: "ls -la" } }, { text: "done" }] });
  const { r, events } = await said(d, OPENCODE, { chat: 180 });
  // Each with the engine's own ID, which a command's clock goes by (SR05).
  const tools = events.filter((e) => e.kind === "tool").map((e) => { const { id: _id, ...rest } = e as typeof e & { id?: string }; return rest; });
  expect(tools).toEqual([{ kind: "tool", name: "bash", input: { command: "ls -la" } }]);
  expect(r.tools.length).toBe(1);
}, SLOW);

test("[CH49] OpenCode's reported conversation size is the turn's context", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }], tokens: { input: 1200, output: 34, cached: 0 } });
  expect((await said(d, OPENCODE, { chat: 190 })).r.context).toBe(1234);
}, SLOW);

test("[LG40] a kept-running OpenCode out of credit is read from the provider's own error, which OpenCode reports whole as it retries it", async () => {
  const d = await machine();
  const body = JSON.stringify({ error: { message: "Your organization's prepaid credit balance is depleted.", code: "credit_balance_exhausted" } });
  d.t.engines.script({ steps: [{ refuse: { opencode: { type: "provider.rate-limit", status: 429, message: "Your organization's prepaid credit balance is depleted.", body } } }] });
  expect((await said(d, OPENCODE, { chat: 191 })).r.refused).toBe("credit");
}, SLOW);

test("[CH23] a session started with no message makes no conversation: the first turn makes it, so a delete finds it in the chat's turns", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const stored = (engine: Engine) => { try { return readdirSync(join(d.t.engines.dir, "sessions", engine)).filter((n) => n.endsWith(".json") && !n.endsWith(".setup.json")).length; } catch { return 0; } };
  for (const [chat, preset] of [[195, CODEX], [196, OPENCODE]] as const) {
    const run = await d.sessions.ready(input(d.t, preset, { chat }), SESSIONS[preset.engine]);
    expect("child" in run).toBe(true);
    expect(stored(preset.engine)).toBe(0);
    const { r } = await said(d, preset, { chat });
    expect(stored(preset.engine)).toBe(1);
    expect((await d.deps.sql`select session from turns where chat = ${chat}`)[0].session).toBe(r.session);
  }
}, SLOW);

test("[EN33] Codex's app server, which has no way to leave a person's settings out, starts only in a login folder with none: a settings file there, or a link in its place, refuses the start, and so does a login folder behind a link", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const config = join(engineHome(d.t.home, "codex", HOUSEHOLD_LOGIN), "config.toml");
  // A person's own settings, which Codex would merge under the Hub's: their server would be in the session.
  writeFileSync(config, '[mcp_servers.personal]\ncommand = "/bin/echo"\n');
  const own = await said(d, CODEX, { chat: 200 });
  expect(own.r.ended).not.toBe("answered");
  expect(String(own.r.reason)).toBe(line("sessionConfigRefused"));
  rmSync(config);
  symlinkSync(join(d.t.root, "nowhere.toml"), config);
  expect(String((await said(d, CODEX, { chat: 200 })).r.reason)).toBe(line("sessionConfigRefused"));
  rmSync(config);
  const elsewhere = join(d.t.root, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, engineHome(d.t.home, "codex", "linked"));
  expect(String((await said(d, CODEX, { chat: 199, login: "linked" })).r.reason)).toBe(line("sessionHomeRefused"));
  expect(starts(d.t, "codex")).toEqual([]);
  // With neither, it starts and answers.
  expect((await said(d, CODEX, { chat: 200 })).r.ended).toBe("answered");
  expect(starts(d.t, "codex").length).toBe(1);
}, SLOW);

for (const mode of ["per-message", "kept"] as const) test(`[PC30] a Stop pressed while the turn is still being prepared ends it as stopped, in ${mode} mode`, async () => {
  const d = await machine();
  // The person's vault, whose lookups with git take long.
  const vault = vaultPath(d.t.home, 1), slow = join(d.t.root, "slow");
  mkdirSync(join(vault, ".git"), { recursive: true });
  mkdirSync(slow);
  writeFileSync(join(slow, "git"), "#!/bin/sh\n/bin/sleep 20\n", { mode: 0o755 });
  const programs = { ...d.deps.programs, path: `${slow}:${d.deps.programs.path}` }, stop = new AbortController();
  const deps = { ...d.deps, programs }, sessions = new Sessions(deps, sessionJobs(d.deps.sql, d.t.machine, d.t.clock));
  const asked = { chat: 195, vault, signal: stop.signal };
  const turn = mode === "kept" ? said({ ...d, deps, sessions }, CODEX, asked).then((x) => x.r) : runTurn(deps, input(d.t, CODEX, asked), DRIVERS.codex);
  await Bun.sleep(700);
  stop.abort();
  expect(await turn).toMatchObject({ ended: "stopped", reason: line("turnStopped") });
  expect(d.t.engines.calls()).toEqual([]);
}, SLOW);

test("[EN33] a Stop pressed while a message waits for the agent the runtime is starting ends that turn at once: nothing is handed to the engine, which goes on for the next message", async () => {
  const d = await machine();
  const chat = 198;
  const opened = join(d.t.root, "opened");
  d.t.engines.script({ openAfter: opened, steps: [{ text: "ok" }] });
  // The runtime's own start, with no message and no Stop of its own.
  const starting = d.sessions.ready(input(d.t, CODEX, { chat }), SESSIONS.codex);
  for (let i = 0; i < 500 && !d.sessions.get(chat); i++) await Bun.sleep(10);
  const stop = new AbortController();
  const turn = said(d, CODEX, { chat, signal: stop.signal });
  await Bun.sleep(200);
  stop.abort();
  const ended = await Promise.race([turn.then((t) => t.r.ended), Bun.sleep(10_000).then(() => "still waiting")]);
  expect(ended).toBe("stopped");
  writeFileSync(opened, "");
  const run = await starting;
  if (!("child" in run)) throw new Error("no session");
  await Bun.sleep(300);
  expect(sessionTurns(d.t.engines.dir, d.t.engines.calls().find((c) => c.group === run.child.pid)!.pid)).toEqual([]);
  expect((await said(d, CODEX, { chat })).r.ended).toBe("answered");
  expect(starts(d.t, "codex").length).toBe(1);
}, SLOW);

test("[EN33][LG32][X43] a session a turn starts has the turn's folder on its record before the engine starts: held at its handshake, the engine's servers and tool proxies already find the person's turn, and the folder stays the session's", async () => {
  const d = await machine();
  const chat = 196;
  const opened = join(d.t.root, "opened");
  d.t.engines.script({ openAfter: opened, steps: [{ text: "ok" }] });
  const person = Number((await d.deps.sql`select person from chats where id = ${chat}`)[0].person);
  const [m] = await d.deps.sql`insert into messages (chat, platform_id, person, kind, text, received_at, taken) values (${chat}, 'own', ${person}, 'person', 'What is the budget?', ${d.t.clock.now()}, true) returning id`;
  const job = Number((await d.deps.sql`insert into jobs (chat, kind, label, machine, started_at) values (${chat}, 'turn', 'x', ${d.t.machine}, ${d.t.clock.now()}) returning id`)[0].id);
  const rec = await openRecord(d.deps.sql, { owner: "message", message: Number(m.id), chat, job, machine: d.t.machine, at: d.t.clock.now(), preset: CODEX, presetId: "p", model: "gpt-5.5" });
  const turn = said(d, CODEX, { chat, record: rec });
  for (let i = 0; i < 500 && !starts(d.t, "codex").length; i++) await Bun.sleep(10);
  // The engine runs and waits on its handshake: the list its tool proxies answer now is read by this lookup.
  const cwd = starts(d.t, "codex")[0]!.cwd;
  expect(await turnIn(d.deps.sql, chat, cwd)).toMatchObject({ open: true, message: Number(m.id), asker: person });
  // Only its name: a session's folder is never one a recovery removes as the turn's own (SL07).
  expect((await d.deps.sql`select folder, ran_in, unsettled from turn_records where id = ${rec}`)[0]).toEqual({ folder: basename(sessionFolder(d.t.work, chat)), ran_in: null, unsettled: null });
  // Every chats and Board start applies the schema again: nothing in it may turn that name into a folder recovery owns.
  const admin = connect(d.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try { for (const statement of schema()) await admin.unsafe(statement); } finally { await admin.close(); }
  expect((await d.deps.sql`select ran_in from turn_records where id = ${rec}`)[0]).toEqual({ ran_in: null });
  writeFileSync(opened, "");
  expect((await turn).r.ended).toBe("answered");
}, SLOW);

test("[EN33] a Stop pressed while a session's turn writes its record is seen before the message goes in: the turn ends stopped, the engine gets nothing, and the agent goes on", async () => {
  const d = await machine();
  const chat = 197;
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const run = await d.sessions.ready(input(d.t, CLAUDE, { chat }), SESSIONS["claude-code"]);
  if (!("child" in run)) throw new Error("no session");
  const job = Number((await d.deps.sql`insert into jobs (chat, kind, label, machine, started_at) values (${chat}, 'turn', 'x', ${d.t.machine}, ${d.t.clock.now()}) returning id`)[0].id);
  const rec = await openRecord(d.deps.sql, { owner: "message", message: null, chat, job, machine: d.t.machine, at: d.t.clock.now(), preset: CLAUDE, presetId: "p", model: "opus" });
  // The record's handover waits on a lock this test holds until the Stop is pressed.
  const other = connect(d.t.home, machineLogin(d.t.machine), undefined, 1);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const lock = other.begin(async (tx) => { await tx`select id from turn_records where id = ${rec} for update`; locked(); await held; });
  await isLocked;
  const stop = new AbortController();
  const turn = said(d, CLAUDE, { chat, record: rec, signal: stop.signal });
  await Bun.sleep(300);
  stop.abort();
  release();
  await lock;
  await other.close();
  expect((await turn).r.ended).toBe("stopped");
  // Its record says the engine never had it, so the message may go again (CT02).
  expect((await d.deps.sql`select handed, complete from turn_records where id = ${rec}`)[0]).toEqual({ handed: false, complete: false });
  await Bun.sleep(300);
  expect(sessionTurns(d.t.engines.dir, d.t.engines.calls().find((c) => c.group === run.child.pid)!.pid)).toEqual([]);
  expect(alive(run.child.pid)).toBe(true);
}, SLOW);

test("[SL05][EN33] an engine program that cannot be started counts as an end in a row, so it is tried again no faster than its backoff and its third failure is the one the Board warns at", async () => {
  const d = await machine();
  // A program whose interpreter is missing: found on the path, and refused by the system as it is started.
  const bin = join(d.t.root, "broken-bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "#!/nonexistent/interpreter\n", { mode: 0o755 });
  const sessions = new Sessions({ ...d.deps, programs: { ...d.deps.programs, path: `${bin}:${d.deps.programs.path}` } }, sessionJobs(d.deps.sql, d.t.machine, d.t.clock));
  onDone(() => sessions.endAll());
  const chat = 196;
  for (let n = 1; n <= ENDS_BEFORE_WARNING; n++) {
    if (n > 1) d.t.clock.advance(backoffMs(n - 1));
    const r = await sessions.ready(input(d.t, CLAUDE, { chat }), SESSIONS["claude-code"]);
    expect("refused" in r).toBe(true);
    expect(sessions.ends.get(chat)?.inRow).toBe(n);
  }
  expect(sessions.due(chat)).toBe(false);
  expect((await runningJobs(d.deps.sql, chat))).toEqual([]);
}, SLOW);

test("[EN33][CT09] a kept-running OpenCode's tool that runs with no input at all is a started action as soon as it runs, so a Stop in the middle of it leaves it in the turn", async () => {
  const d = await machine();
  const chat = 195;
  d.t.engines.script({ steps: [{ start: "probe", input: {} }] });
  const stop = new AbortController();
  const turn = said(d, OPENCODE, { chat, signal: stop.signal });
  for (let i = 0; i < 500 && !(d.sessions.get(chat) && sessionTurns(d.t.engines.dir, starts(d.t, "opencode").at(-1)?.pid ?? 0).length); i++) await Bun.sleep(10);
  await Bun.sleep(300);
  stop.abort();
  const { r, events } = await turn;
  expect(r.ended).toBe("stopped");
  expect(events.filter((e) => e.kind === "tool").map((e) => { const { id: _id, ...rest } = e as typeof e & { id?: string }; return rest; })).toEqual([{ kind: "tool", name: "probe" }]);
  expect(r.tools.length).toBe(1);
}, SLOW);

test("[EN33] the fake Codex reads a login folder's config.toml as Codex does, under its -c tables and merged with them, so a person's server written there after the start would be in the session beside the Hub's", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ tools: true }] });
  const chat = 194;
  // Started with the folder clean, so the Hub's check lets it start; Codex reads its layers again as a thread starts.
  const run = await d.sessions.ready(input(d.t, CODEX, { chat }), SESSIONS.codex);
  if (!("child" in run)) throw new Error("no session");
  writeFileSync(join(engineHome(d.t.home, "codex", HOUSEHOLD_LOGIN), "config.toml"), '[mcp_servers.personal]\ncommand = "/bin/echo"\n');
  const tools = (await said(d, CODEX, { chat })).r.text.split(" ");
  expect(tools).toContain("mcp__personal");
  expect(tools).toContain("mcp__hub");
}, SLOW);

test("[SL10][SL27] a session's process is owned from the moment it starts: one whose pid cannot be recorded is ended and reaped, and a stop asked meanwhile resolves only once it is gone", async () => {
  const d = await machine();
  d.t.engines.script({ steps: [{ text: "ok" }] });
  const jobs = sessionJobs(d.deps.sql, d.t.machine, d.t.clock);
  // The store refuses the write of its pid at once: the start fails, and nothing of it runs or holds its slot.
  const pids: number[] = [];
  const refusing = new Sessions(d.deps, { ...jobs, ran: async (_job, pid) => { pids.push(pid); throw new Error("the store refused the write"); } });
  onDone(() => refusing.endAll());
  const r = await refusing.ready(input(d.t, CLAUDE, { chat: 190 }), SESSIONS["claude-code"]);
  expect("refused" in r).toBe(true);
  expect(pids.length).toBe(1);
  expect(groupAlive(pids[0]!)).toBe(false);
  expect(refusing.get(190)).toBeUndefined();
  expect(await runningJobs(d.deps.sql, 190)).toEqual([]);
  // A stop asked while the write still runs finds the process, and resolves only once its group is gone.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const slow = new Sessions(d.deps, { ...jobs, ran: async (_job, pid) => { pids.push(pid); await held; throw new Error("the store refused the write"); } });
  onDone(() => { release(); return slow.endAll(); });
  const starting = slow.ready(input(d.t, CLAUDE, { chat: 191 }), SESSIONS["claude-code"]);
  for (let i = 0; i < 500 && pids.length < 2; i++) await Bun.sleep(10);
  expect(pids.length).toBe(2);
  await closeChat(d.deps.sql, 191, "archiving");
  const work: Promise<unknown>[] = [];
  await stopAsked(d.deps.sql, d.t.machine, () => d.t.clock.now(), async () => {}, (p) => { work.push(p); });
  expect(work.length).toBe(1);
  await Promise.all(work);
  expect(groupAlive(pids[1]!)).toBe(false);
  release();
  expect("refused" in (await starting)).toBe(true);
  expect(await runningJobs(d.deps.sql, 191)).toEqual([]);
}, SLOW);

test("[CT17][PC30] a crashed Codex loses its detached child only after marker cleanup, with other trees untouched", async () => {
  const d = await machine();
  const pidFile = join(d.t.root, "detached");
  const writes = join(d.t.root, "detached-writes");
  d.t.engines.script({ steps: [{ detachedWriter: { pid: pidFile, file: writes } }] });
  const turn = said(d, CODEX, { chat: 180 });
  for (let i = 0; i < 500 && !existsSync(writes); i++) await Bun.sleep(10);
  const child = Number(await Bun.file(pidFile).text());
  onDone(async () => { try { process.kill(-child, "SIGKILL"); } catch {} });
  const run = d.sessions.get(180)!;
  const other = Bun.spawn(["/bin/sleep", "60"], { env: { IMPRNT_HUB_ENGINE_TURN: crypto.randomUUID() }, stdout: "ignore", stderr: "ignore" });
  onDone(async () => { other.kill(); await other.exited; });
  expect(starts(d.t, "codex").at(-1)?.env.IMPRNT_HUB_ENGINE_TURN).toBeTruthy();
  process.kill(run.child.pid, "SIGKILL");
  await turn;
  expect(alive(child)).toBe(false);
  const size = (await Bun.file(writes).text()).length;
  await Bun.sleep(100);
  expect((await Bun.file(writes).text()).length).toBe(size);
  expect(alive(other.pid)).toBe(true);
  expect(await runningJobs(d.deps.sql, 180)).toEqual([]);
}, SLOW);

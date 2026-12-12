import { BUN_SEALED } from "../bun-run.ts";
import { CHAT_TOOLS } from "../mcp/chat-tools.ts";
import { HUB_TOOLS } from "../mcp/server.ts";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { homeAt, machineLogin } from "../home.ts";
import { readSettings, saveAgents, saveSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { CLI, doneAll, onDone, sources, testHome, type TestHome } from "../test-home.ts";
import { accountCore } from "../prerequisites.ts";
import { CLAUDE_TOOLS } from "./claude.ts";
import { engineHome, HOUSEHOLD_LOGIN, runTurn, type TurnDeps, type TurnEvent, type TurnInput, type TurnResult } from "./driver.ts";
import { DRIVERS } from "./engines.ts";
import { agentsProblem, DEFAULT_PRESET, presetId, presetProblem, setPerson, type Engine, type Preset } from "./presets.ts";
import { fakeLogin, sessionTurns, type Call, type Step } from "./test-engine.ts";

afterEach(doneAll);

const SLOW = 60_000;
const BUN = process.execPath;
const REPO = resolve(import.meta.dir, "..", "..", "..");

const CLAUDE: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan", models: ["sonnet"] };
const CODEX_PLAN: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const CODEX_KEY: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "key", key: "openai-tokens" };
const OPENCODE: Preset = { ...DEFAULT_PRESET };
const ONE_EACH: Record<Engine, Preset> = { "claude-code": CLAUDE, codex: CODEX_PLAN, opencode: OPENCODE };

const OPENROUTER_KEY = "sk-or-v1-test-0123456789abcdef";
const OPENAI_KEY = "sk-proj-test-fedcba9876543210";

const homeOf = (t: TestHome, engine: Engine) => engineHome(t.home, engine, HOUSEHOLD_LOGIN);

/** An installed machine with the fake engines, the household's plan logins and keys in the Hub's home, and a store connection. */
async function machine(opts: { engines?: Engine[] } = {}): Promise<{ t: TestHome; deps: TurnDeps }> {
  const t = testHome(opts);
  const r = await t.install();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  mkdirSync(t.home.keys, { recursive: true });
  writeFileSync(join(t.home.keys, "openrouter"), OPENROUTER_KEY + "\n");
  writeFileSync(join(t.home.keys, "openai-tokens"), OPENAI_KEY + "\n");
  fakeLogin(homeOf(t, "claude-code"), "claude-code");
  fakeLogin(homeOf(t, "codex"), "codex");
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  return { t, deps: { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: BUN, cli: CLI }, work: t.work } };
}

const vault = (t: TestHome) => join(t.root, "vault");
const turn = (t: TestHome, deps: TurnDeps, preset: Preset, extra: Partial<TurnInput> = {}): Promise<TurnResult> =>
  runTurn(deps, { preset, prompt: "What is the budget?", person: "Mara Lind", vault: vault(t), startWithinMs: 30_000, ...extra }, DRIVERS[preset.engine]);
const lastCall = (t: TestHome): Call => t.engines.calls().at(-1)!;
/** Every file under a folder, with its text. */
const filesUnder = (dir: string): { path: string; text: string }[] => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => { const path = join(e.parentPath, e.name); return { path, text: readFileSync(path, "utf8") }; });

test("[EN33][SL07] OpenCode per-message resumes after the first turn folder is removed (night B1)", async () => {
  const { t, deps } = await machine();
  t.engines.script({ steps: [{ conversation: true }] });
  const a = await turn(t, deps, OPENCODE);
  expect(a.ended).toBe("answered");
  rmSync(a.turn!, { recursive: true });
  const b = await turn(t, deps, OPENCODE, { session: a.session, folder: a.turn!.split("/").at(-1) });
  expect(b.ended).toBe("answered");
  expect(b.text).toBe(`conversation ${a.session}: turn 2`);
  expect(t.engines.calls().at(-1)!.pid).not.toBe(t.engines.calls()[0]!.pid);
}, SLOW);

test("[LG19] OpenCode counts the answering step even with no tool (night H6)", async () => {
  const { t, deps } = await machine();
  t.engines.script({ steps: [{ text: "pong" }], tokens: { input: 100, output: 9, cached: 30 } });
  const r = await turn(t, deps, OPENCODE);
  expect(r.tokens).toEqual({ input: 100, output: 9, cached: 30 });
}, SLOW);

test("[CT04][CT09] OpenCode records a command before Stop interrupts it (night M5)", async () => {
  const { t, deps } = await machine();
  const stop = new AbortController();
  t.engines.script({ steps: [{ start: "bash", input: { command: "sleep 45" } }] });
  const events: TurnEvent[] = [];
  const p = runTurn(deps, { preset: OPENCODE, prompt: "wait", person: "Mara Lind", vault: vault(t), signal: stop.signal }, DRIVERS.opencode, (e) => { events.push(e); if (e.kind === "tool") stop.abort(); });
  // Old run JSON never reports this tool. Bound that negative case without leaking its engine.
  const timer = setTimeout(() => stop.abort(), 1500);
  const r = await p;
  clearTimeout(timer);
  expect(r.ended).toBe("stopped");
  expect(events).toContainEqual(expect.objectContaining({ kind: "tool", name: "bash", input: { command: "sleep 45" } }));
}, SLOW);

test("[LG19] Claude resumed turns record their own cost and cache creation input (night H1/M4)", async () => {
  const { t, deps } = await machine();
  t.engines.script({ cost: 0.01, cacheCreation: 4300, tokens: { input: 12, output: 9, cached: 100 } });
  const a = await turn(t, deps, CLAUDE);
  const b = await turn(t, deps, CLAUDE, { session: a.session });
  const rows = await deps.sql`select cost::float8 as cost, input_tokens::int as input from turns order by id`;
  expect(rows.map((r: any) => r.cost)).toEqual([0.01, 0.01]);
  expect(rows.map((r: any) => r.input)).toEqual([4312, 4312]);
  expect(b.session).toBe(a.session);
}, SLOW);

test("[MS19] Claude task notification result does not replace the real answer (night H2)", async () => {
  const { t, deps } = await machine();
  t.engines.script({ taskNotification: true, steps: [{ text: "The command was denied." }] });
  expect((await turn(t, deps, CLAUDE)).text).toBe("The command was denied.");
}, SLOW);

test("[EN33] Claude internal task files stay in the turn and leave with it (night L2)", async () => {
  const { t, deps } = await machine();
  t.engines.script({ steps: [{ taskOutput: true }] });
  const r = await turn(t, deps, CLAUDE);
  expect(r.text.startsWith(join(r.turn!, "tmp") + "/")).toBe(true);
  expect(existsSync(r.text)).toBe(false);
}, SLOW);

/** The texts a turn's engine said, and its result. */
async function said(deps: TurnDeps, t: TestHome, preset: Preset, extra: Partial<TurnInput> = {}): Promise<{ r: TurnResult; texts: string[] }> {
  const texts: string[] = [];
  let message: string | undefined;
  const r = await runTurn(deps, { preset, prompt: "hi", person: "Mara Lind", vault: vault(t), startWithinMs: 30_000, ...extra }, DRIVERS[preset.engine], (e) => {
    if (e.kind !== "text") return;
    if (e.message !== undefined && e.message === message) texts[texts.length - 1] += e.text;
    else texts.push(e.text);
    message = e.message;
  });
  return { r, texts };
}

test("[CH45] each driver reports one conversation size per turn from its engine's own usage: Claude Code's last request's whole input, OpenCode's last step's, and none from Codex, whose usage is the thread's running total", async () => {
  const { t, deps } = await machine();
  // Each request reads more than the one before: the size is the last one's, never the first one's.
  t.engines.script({ steps: [{ usage: { input: 100, cached: 50 } }, { text: "Let me look." }, { tool: "Read" }, { usage: { input: 1000, cached: 500 } }, { text: "The budget is 400 euro." }], tokens: { input: 1000, output: 30, cached: 500 } });
  const sizes: Partial<Record<Engine, number | null>> = {};
  for (const engine of ["claude-code", "codex", "opencode"] as const) sizes[engine] = (await turn(t, deps, ONE_EACH[engine])).context;
  expect(sizes).toEqual({ "claude-code": 1500, codex: null, opencode: 1500 });
});

test("[EN01] the Hub drives Claude Code, Codex and OpenCode the same way: one turn each, prompt in, the engine's own events out, read into one result", async () => {
  const { t, deps } = await machine();
  t.engines.script({ steps: [{ text: "Let me look." }, { tool: "Read" }, { tool: "shell" }, { tool: "read" }, { text: "The budget is 400 euro." }], tokens: { input: 120, output: 30, cached: 40 } });
  for (const engine of ["claude-code", "codex", "opencode"] as const) {
    const r = await turn(t, deps, ONE_EACH[engine]);
    expect(r).toMatchObject({ engine, ended: "answered", text: "The budget is 400 euro.", tokens: { input: 120, output: 30, cached: 40 }, reason: null, presetId: presetId(ONE_EACH[engine]) });
    // Each engine was started as its own program, with the prompt, headless, in its own JSON format: the fake holds
    // the arguments to that engine's saved help and would have refused anything else.
    const call = lastCall(t);
    expect(call.engine).toBe(engine);
    expect(engine === "opencode" ? JSON.parse(readFileSync(join(t.engines.dir, "turns", `${call.pid}.jsonl`), "utf8").trim()) : call.stdin).toBe("What is the budget?");
    expect(call.args).toContain({ "claude-code": "stream-json", codex: "--json", opencode: "acp" }[engine]);
  }
  // Each tool the engine used is one it has: the tool of another engine is not. A Codex file change counts once, as it starts.
  expect((await turn(t, deps, CLAUDE)).tools).toEqual(["Read"]);
  t.engines.script({ steps: [{ tool: "edit" }, { tool: "shell" }] });
  expect((await turn(t, deps, CODEX_PLAN)).tools).toEqual(["edit", "shell"]);
  // An answer of several text parts is the whole message, each part in its place: OpenCode sends the rest of its first
  // part after the second, under the part's own name, and it lands in the first. The rest of an earlier message, which
  // OpenCode sends at the turn's end, stays with that message and is not the answer.
  t.engines.script({ steps: [{ text: "Let me look." }, { tool: "shell" }, { parts: ["The budget is 400", "Rent is 900 euro."], late: { part: 0, text: " euro." } }, { rest: { message: 0, part: 0, text: " Done looking." } }] });
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) expect((await turn(t, deps, p)).text).toBe("The budget is 400 euro.\n\nRent is 900 euro.");
  // An engine that says nothing before its deadline on the Hub's clock ends the turn with the fixed reason; the clock
  // is moved, not waited for.
  t.engines.script({ steps: [{ hang: true }] });
  let armed = false;
  deps.clock = { now: () => t.clock.now(), every: (ms, fn) => { if (ms === 1500) armed = true; return t.clock.every(ms, fn); } };
  const late = turn(t, deps, CODEX_PLAN, { startWithinMs: 1500 });
  for (let i = 0; i < 500 && !armed; i++) await Bun.sleep(10);
  expect(armed).toBe(true);
  t.clock.advance(1500);
  expect(await late).toMatchObject({ ended: "timeout", reason: "the engine did not start in time" });
  t.engines.script({ steps: [{ text: "half" }, { die: true }] });
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) expect(await turn(t, deps, p)).toMatchObject({ ended: "closed", reason: "engine closed unexpectedly" });
  // A failed turn uses a stable catalog reason; raw diagnostics remain in Everything.
  t.engines.script({ steps: [{ fail: true }] });
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) expect(await turn(t, deps, p)).toMatchObject({ ended: "failed", text: "", reason: "its model provider could not complete the request: “the model refused the request”" });
  // The fake holds a launch to the engine's help: a flag the engine does not have, or a missing headless flag, stops it.
  const fake = (program: string, args: string[]) => Bun.spawnSync([join(t.bin, program), ...args], { env: { PATH: t.bin, HOME: t.fakeHome }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  for (const [program, args] of [
    ["opencode", ["run", "--standalone", "--format", "json", "--variant", "high", "--", "hi"]],
    ["opencode", ["run", "--format", "json", "--", "hi"]],
    // Claude Code's stream-json needs --verbose.
    ["claude", ["-p", "--output-format", "stream-json", "--model", "opus"]],
  ] as const) {
    const r = fake(program, [...args]);
    expect([r.exitCode, r.stderr.toString() === ""]).toEqual([2, false]);
  }
}, SLOW);

test("[EN01] a failed turn names known causes and uses catalog text for other engine diagnostics", async () => {
  const { t, deps } = await machine();
  const cases: [Preset, Step, string][] = [
    // Claude Code's error result: its words in `errors`.
    [CLAUDE, { fail: "sandbox unavailable" }, "its model provider could not complete the request: “sandbox unavailable”"],
    [CODEX_PLAN, { fail: "unexpected status 404 Not Found: the model gpt-9 does not exist" }, "its model or provider is set up in a way its engine does not accept"],
    // Mentioning a model alone does not mean its setup was refused.
    [CODEX_PLAN, { fail: "the model stream sent invalid JSON" }, "its model provider could not complete the request: “the model stream sent invalid JSON”"],
    // An engine that closes with no end of its turn: its last error lines, mapped where they fit.
    [CLAUDE, { die: "Error: Not logged in" }, "Claude Code is not logged in on its machine"],
    [OPENCODE, { die: "fatal: the disk is full" }, "its model provider could not complete the request: “fatal: the disk is full”"],
  ];
  for (const [p, step, reason] of cases) {
    t.engines.script({ steps: [step] });
    expect(await turn(t, deps, p)).toMatchObject({ text: "", reason });
  }
}, SLOW);

test("[EN25] a non-default effort reaches each engine and a refusal names effort and model (night L1)", async () => {
  const { t, deps } = await machine();
  const high: Preset = { ...OPENCODE, effort: "high" };
  expect(presetProblem(high)).toBeNull();
  expect((await turn(t, deps, high)).ended).toBe("answered");
  const setup = JSON.parse(readFileSync(join(t.engines.dir, "turns", `${lastCall(t).pid}-setup.jsonl`), "utf8").trim());
  expect(setup).toEqual({ model: `openrouter/${OPENCODE.model}`, effort: "high" });
  expect((await turn(t, deps, CLAUDE)).ended).toBe("answered");
  expect(lastCall(t).args.join(" ")).toContain("--effort high");
  // An effort the engine refuses as it runs is named in the reason: OpenCode 2.1.4's own words for a variant its model
  // does not have (model-resolver.ts, VariantUnavailableError).
  const max: Preset = { ...OPENCODE, effort: "max" };
  t.engines.script({ steps: [{ fail: `Variant unavailable for openrouter/${OPENCODE.model}: max` }] });
  expect(await turn(t, deps, max)).toMatchObject({ ended: "failed", reason: `its engine does not take the effort max for model ${OPENCODE.model}` });
  t.engines.script({ steps: [{ fail: "unsupported effort high" }] });
  expect(await turn(t, deps, CLAUDE, { model: "sonnet" })).toMatchObject({ ended: "failed", reason: "its engine does not take the effort high for model sonnet" });
  // OpenCode model variants are not limited to the UI's common effort names.
  expect(presetProblem({ ...OPENCODE, effort: "xhigh" })).toBeNull();
}, SLOW);

test("[EN05] every turn records its preset ID, with the engine, the model and the tokens, also a turn that never started", async () => {
  const { t, deps } = await machine({ engines: ["claude-code", "opencode"] });
  t.engines.script({ model: "claude-opus-4-9", tokens: { input: 7, output: 3, cached: 1 } });
  await turn(t, deps, CLAUDE);
  t.engines.script({ tokens: { input: 7, output: 3, cached: 1 } });
  await turn(t, deps, OPENCODE);
  // Codex is not on this machine: the turn says so and is recorded all the same.
  const missing = await turn(t, deps, CODEX_PLAN);
  expect(missing).toMatchObject({ ended: "not-started", reason: "Codex is not installed on its machine" });
  // A turn that fails in a way the Hub did not expect is recorded with its preset ID and a reason before the error goes on.
  // Its turn's folder cannot be made: a file stands where the turns' folders go.
  rmSync(t.work, { recursive: true, force: true });
  writeFileSync(t.work, "");
  await expect(turn(t, deps, OPENCODE)).rejects.toThrow();
  const rows = await deps.sql`select preset_id, engine, model, reported_model, input_tokens, output_tokens, cached_tokens, ended, reason from turns order by id`;
  expect(rows.map((r: any) => ({ ...r, input_tokens: r.input_tokens === null ? null : Number(r.input_tokens), output_tokens: r.output_tokens === null ? null : Number(r.output_tokens), cached_tokens: r.cached_tokens === null ? null : Number(r.cached_tokens) }))).toEqual([
    { preset_id: presetId(CLAUDE), engine: "claude-code", model: "opus", reported_model: "claude-opus-4-9", input_tokens: 7, output_tokens: 3, cached_tokens: 1, ended: "answered", reason: null },
    { preset_id: presetId(OPENCODE), engine: "opencode", model: OPENCODE.model, reported_model: `openrouter/${OPENCODE.model}`, input_tokens: 7, output_tokens: 3, cached_tokens: 1, ended: "answered", reason: null },
    { preset_id: presetId(CODEX_PLAN), engine: "codex", model: "gpt-5.5", reported_model: null, input_tokens: null, output_tokens: null, cached_tokens: null, ended: "not-started", reason: "Codex is not installed on its machine" },
    { preset_id: presetId(OPENCODE), engine: "opencode", model: OPENCODE.model, reported_model: null, input_tokens: null, output_tokens: null, cached_tokens: null, ended: "not-started", reason: "the Hub could not run the engine for a reason it did not expect" },
  ]);
}, SLOW);

test("[EN05] a turn whose reader throws stops its engine, and no turn leaves its temp folder behind", async () => {
  const { t, deps } = await machine({ engines: ["claude-code"] });
  t.engines.script({ steps: [{ text: "first" }, { hang: true }] });
  const boom = runTurn(deps, { preset: CLAUDE, prompt: "hi", person: "Mara Lind", vault: vault(t), startWithinMs: 30_000 }, DRIVERS["claude-code"], (e) => { if (e.kind === "text") throw new Error("the reader broke"); });
  await expect(boom).rejects.toThrow("the reader broke");
  // The engine was stopped and reaped: its process is gone.
  const pid = Number(readdirSync(join(t.engines.dir, "calls")).at(-1)!.split("-")[1]!.replace(".json", ""));
  expect(() => process.kill(pid, 0)).toThrow();
  expect((await deps.sql`select ended, reason from turns`).map((r: any) => [r.ended, r.reason])).toEqual([["failed", "the Hub could not run the engine for a reason it did not expect"]]);
  t.engines.script({});
  const done = await turn(t, deps, CLAUDE);
  expect(done.ended).toBe("answered");
  for (const folder of readdirSync(t.work)) expect(existsSync(join(t.work, folder, "tmp"))).toBe(false);
}, SLOW);

/** A process this test may signal: a whole number above 1 that is not this process. */
const ownedPid = (text: string): number => { const n = Number(text.trim()); return Number.isInteger(n) && n > 1 && n !== process.pid ? n : 0; };
const pidIn = (file: string) => (existsSync(file) ? ownedPid(readFileSync(file, "utf8")) : 0);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("[CT18][PC30] OpenCode's lookup of a conversation runs as the turn's own process: a stop ends it and the turn is stopped, the deadline ends it and the turn timed out, and neither leaves it running", async () => {
  const { t, deps } = await machine({ engines: ["opencode"] });
  const files = [join(t.root, "lookup-1.pid"), join(t.root, "lookup-2.pid")];
  // Each lookup this test makes is ended at teardown whatever happens, registered before any wait for it.
  const pids: number[] = [];
  onDone(async () => { for (const pid of pids) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } });
  const started = async (file: string) => {
    for (let i = 0; i < 1000 && !pidIn(file); i++) await Bun.sleep(10);
    const pid = pidIn(file);
    if (pid) pids.push(pid);
    expect(pid).toBeGreaterThan(1);
    return pid;
  };
  const within = <T>(p: Promise<T>) => Promise.race([p, Bun.sleep(10_000).then(() => null)]);
  t.engines.script({ lookupHangs: files[0] });
  const stop = new AbortController();
  const stopped = turn(t, deps, OPENCODE, { session: "ses_lookup", signal: stop.signal });
  const first = await started(files[0]!);
  stop.abort();
  expect((await within(stopped))?.ended).toBe("stopped");
  expect(alive(first)).toBe(false);
  let armed = false;
  deps.clock = { now: () => t.clock.now(), every: (ms, fn) => { if (ms === 30_000) armed = true; return t.clock.every(ms, fn); } };
  t.engines.script({ lookupHangs: files[1] });
  const late = turn(t, deps, OPENCODE, { session: "ses_lookup" });
  const second = await started(files[1]!);
  for (let i = 0; i < 500 && !armed; i++) await Bun.sleep(10);
  expect(armed).toBe(true);
  t.clock.advance(30_000);
  expect((await within(late))?.ended).toBe("timeout");
  expect(alive(second)).toBe(false);
  // Nothing was handed to the engine itself.
  expect(t.engines.calls().every((c) => !existsSync(join(t.engines.dir, "turns", `${c.pid}.jsonl`)))).toBe(true);
}, SLOW);

test("[EN06] a model is handed to its engine as the engine takes it: opus stays opus, nothing longer is made of it", async () => {
  const { t, deps } = await machine({ engines: ["claude-code"] });
  const r = await turn(t, deps, CLAUDE);
  expect(r.reported).toBe("opus");
  const args = lastCall(t).args;
  expect(args[args.indexOf("--model") + 1]).toBe("opus");
  expect(args.filter((a) => /opus|sonnet|haiku/.test(a))).toEqual(["opus"]);
}, SLOW);

test("[EN26] a chat on a Claude Code preset runs a model the preset offers, and its turn keeps the preset's ID", async () => {
  const { t, deps } = await machine({ engines: ["claude-code"] });
  const r = await turn(t, deps, CLAUDE, { model: "sonnet" });
  expect([r.model, r.presetId]).toEqual(["sonnet", presetId(CLAUDE)]);
  const args = lastCall(t).args;
  expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
  // A model it does not offer is never run, and the preset's own is not run in its place.
  const calls = t.engines.calls().length;
  expect(await turn(t, deps, CLAUDE, { model: "gpt-5.5" })).toMatchObject({ ended: "not-started", reason: "its model or provider is set up in a way its engine does not accept" });
  expect(t.engines.calls().length).toBe(calls);
  const rows = await deps.sql`select preset_id, model, ended from turns order by id`;
  expect(rows.map((x: any) => [x.preset_id, x.model, x.ended])).toEqual([[presetId(CLAUDE), "sonnet", "answered"], [presetId(CLAUDE), "gpt-5.5", "not-started"]]);
}, SLOW);

test("[EN02] a plan never runs on a key: Codex on a ChatGPT plan runs on the login in its engine home and gets no key, and only a preset that names a key gets it", async () => {
  const { t, deps } = await machine();
  const before = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = OPENAI_KEY;
  try {
    for (const p of [CODEX_PLAN, CLAUDE]) {
      expect((await turn(t, deps, p)).ended).toBe("answered");
      const call = lastCall(t);
      // A plan is handed no credential at all: the fake records each one by name only.
      expect(Object.keys(call.credentials)).toEqual([]);
      expect(JSON.stringify(call.config)).not.toContain("env_key");
    }
    // Each engine's home is the persistent one of its login in the Hub's home; the turn's own settings come in by the
    // engine's flags, and nothing is written into that home.
    const [codex, claude] = t.engines.calls().slice(-2);
    expect(codex!.env.CODEX_HOME).toBe(homeOf(t, "codex"));
    expect(codex!.args.slice(0, 6)).toEqual(["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "--sandbox", "workspace-write"]);
    expect(claude!.env.CLAUDE_CONFIG_DIR).toBe(homeOf(t, "claude-code"));
    const flag = (name: string) => claude!.args[claude!.args.indexOf(name) + 1];
    expect([flag("--setting-sources"), claude!.args.includes("--strict-mcp-config"), JSON.parse(flag("--mcp-config")!).mcpServers.hub.args.slice(BUN_SEALED.length + 1)[0]]).toEqual(["", true, "mcp"]);
    // The engine's own conversations are its to keep there (Claude Code's projects, Codex's sessions).
    expect(readdirSync(homeOf(t, "codex")).filter((n) => n !== "sessions")).toEqual(["auth.json"]);
    expect(readdirSync(homeOf(t, "claude-code")).filter((n) => n !== "projects")).toEqual([".credentials.json"]);
    const plan = codex!.config as Record<string, any>;
    expect([plan.model_provider, plan.forced_login_method, plan.cli_auth_credentials_store, plan.model_providers]).toEqual(["openai", "chatgpt", "file", undefined]);
    // The Codex preset that names its key gets it, in the one variable its provider reads, and needs no login.
    rmSync(join(homeOf(t, "codex"), "auth.json"));
    expect((await turn(t, deps, CODEX_KEY)).ended).toBe("answered");
    const keyed = lastCall(t);
    expect(keyed.credentials).toEqual({ HUB_CODEX_KEY: "keys/openai-tokens" });
    expect((keyed.config as any).model_providers.hub_openai).toEqual({ name: "openai", base_url: "https://api.openai.com/v1", env_key: "HUB_CODEX_KEY", wire_api: "responses" });
    expect(keyed.env.OPENAI_API_KEY).toBeUndefined();
  } finally {
    if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before;
  }
  // A plan with no login in its engine home does not answer, and says why in page 207's words.
  expect(await turn(t, deps, CODEX_PLAN)).toMatchObject({ ended: "failed", text: "", reason: "Codex is not logged in on its machine" });
  rmSync(join(homeOf(t, "claude-code"), ".credentials.json"));
  expect(await turn(t, deps, CLAUDE)).toMatchObject({ ended: "failed", reason: "Claude Code is not logged in on its machine" });
  // A key preset whose key is not set up does not start, and is never moved onto a plan.
  rmKey(t, "openai-tokens");
  expect(await turn(t, deps, CODEX_KEY)).toMatchObject({ ended: "not-started", reason: "its key openai-tokens is not set up" });
}, SLOW);

const rmKey = (t: TestHome, name: string) => writeFileSync(join(t.home.keys, name), "");

test("[EN18] OpenCode gets its key as one setting at start, and the key is written nowhere else", async () => {
  const { t, deps } = await machine({ engines: ["opencode"] });
  const r = await turn(t, deps, OPENCODE);
  expect(r.ended).toBe("answered");
  const call = lastCall(t);
  // A private server of its own for this run, never the background service, which could hold other settings and keys.
  expect(call.args).toEqual(["acp"]);
  expect(call.credentials).toEqual({ HUB_OPENCODE_API_KEY: "keys/openrouter" });
  expect(call.args.join(" ").includes(OPENROUTER_KEY)).toBe(false);
  expect((call.config as any).provider.openrouter.options.apiKey).toBe("{env:HUB_OPENCODE_API_KEY}");
  // Nothing the turn left in its folder, nor anything else in the Hub's home but the key's own file, holds it.
  const holding = [...filesUnder(t.home.root), ...filesUnder(t.work)].filter((f) => f.text.includes(OPENROUTER_KEY)).map((f) => f.path);
  expect(holding).toEqual([join(t.home.keys, "openrouter")]);
}, SLOW);

test("[EN10] the engine's own helpers are off on every engine, and a setup that turns one on is refused", async () => {
  const { t, deps } = await machine();
  t.engines.script({ steps: [{ tool: "Agent" }, { tool: "Task" }, { tool: "task" }] });
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) {
    const r = await turn(t, deps, p);
    expect(r.text).toBe("no tool task");
    expect(r.tools).toEqual([]);
  }
  // What each fake engine read from what it was handed: helpers off.
  t.engines.script({ steps: [{ tools: true }] });
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) expect((await turn(t, deps, p)).text).not.toContain("helpers");
  const [claude, codex, opencode] = t.engines.calls().slice(-3);
  expect(claude!.args[claude!.args.indexOf("--tools") + 1]).toBe(CLAUDE_TOOLS.join(","));
  expect((codex!.config as any).agents).toEqual({ enabled: false });
  expect((opencode!.config as any).permission.task).toBe("deny");
  expect(String(presetProblem({ ...CLAUDE, agents: true }))).toBe("its settings turn on the engine's own helpers, which the Hub keeps off");
  expect(String(presetProblem({ ...OPENCODE, subagents: "on" }))).toBe("its settings turn on the engine's own helpers, which the Hub keeps off");
}, SLOW);

test("[EN19] files and shell on every engine, web search on Claude Code, web pages on Claude Code and OpenCode", async () => {
  const { t, deps } = await machine();
  t.engines.script({ steps: [{ tools: true }, { write: "./notes.txt" }, { shell: "./out.txt" }] });
  const offered: Record<string, string[]> = {};
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) {
    const { r, texts } = await said(deps, t, p);
    offered[p.engine] = texts[0]!.replace(/^tools: /, "").split(" ").filter((x) => !x.startsWith("mcp__"));
    // The engine writes a file with its file tool and with its shell, in its own folder.
    expect(texts.slice(1)).toEqual(["wrote ./notes.txt", "shell wrote ./out.txt"]);
    expect([existsSync(join(r.turn!, "notes.txt")), existsSync(join(r.turn!, "out.txt"))]).toEqual([true, true]);
  }
  expect(offered).toEqual({
    "claude-code": ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "WebSearch", "WebFetch"],
    codex: ["shell", "edit"],
    opencode: ["bash", "read", "edit", "glob", "grep", "list", "webfetch"],
  });
}, SLOW);

/** A real Core from this repo, on a scratch vault made under a fake HOME, put on the machine's PATH as `imprnt`. */
function realCore(t: TestHome): void {
  const setupBin = mkdtempSync(join(t.root, "setup-bin-"));
  symlinkSync(BUN, join(setupBin, "bun"));
  symlinkSync(Bun.which("git")!, join(setupBin, "git"));
  // No engine on the PATH of the setup, so Core connects none and touches no engine's settings.
  const made = Bun.spawnSync([BUN, join(REPO, "src", "cli", "main.ts"), "setup", "--vault", vault(t)], {
    env: { PATH: setupBin, HOME: t.fakeHome }, cwd: t.root, stdout: "pipe", stderr: "pipe", timeout: 60_000,
  });
  if (made.exitCode !== 0) throw new Error(made.stderr.toString() + made.stdout.toString());
  // As a package manager puts a program on the PATH: a link to its entry file.
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(t.bin, "imprnt"));
}

for (const preset of [CODEX_PLAN, OPENCODE]) test(`[EN11][EN13] ${preset.engine} can actually call Core's rules tool (night B2/B3)`, async () => {
  const { t, deps } = await machine();
  realCore(t);
  t.engines.script({ steps: [{ call: { server: "imprnt", tool: "rules" } }] });
  const r = await turn(t, deps, preset);
  expect(r.ended).toBe("answered");
  expect(r.text).toContain("rules");
  expect(r.text).not.toContain("requires approval");
  expect(r.text).not.toContain("no tool");
}, SLOW);

test("[EN11][EN13] every chat on every engine gets the same MCP servers: the Hub's own, Core's on the person's vault, and the person's own", async () => {
  const { t, deps } = await machine();
  realCore(t);
  // Mara's own server: a program of hers, here the Hub's own server started a second time under another name.
  const saved = saveAgents(t.home.settings, readSettings(t.home.settings).version, (a) => {
    const r = setPerson(a, "Mara Lind", {});
    if ("refused" in r) return r;
    // A name with `__` in it, which Claude Code grants only in the form `mcp__<name>__*`.
    return { agents: { ...r.agents, people: { "Mara Lind": { mcp: { "mara__notes": { command: BUN, args: [CLI, "mcp", "--home", t.home.root] } } } } }, said: r.said };
  });
  expect(saved.ok).toBe(true);
  t.engines.script({ steps: [{ probe: true }, { tools: true }] });
  const seen: string[][] = [];
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) {
    const { r, texts } = await said(deps, t, p);
    expect(r.ended).toBe("answered");
    // The engine started each server it was handed and each answered as itself.
    expect(texts.slice(0, 3).map((x) => x.replace(/, \d+ tools$/, ", some tools"))).toEqual(["mcp hub: imprnt-hub, some tools", "mcp imprnt: imprnt, some tools", "mcp mara__notes: imprnt-hub, some tools"]);
    seen.push(texts.slice(0, 3));
    // Each server's tools are the chat's to use.
    expect(texts[3]).toEndWith("mcp__hub mcp__imprnt mcp__mara__notes");
  }
  const coreTools = seen[0]![1]!.match(/, (\d+) tools/)![1]!;
  expect(Number(coreTools)).toBeGreaterThan(0);
  // The chat's own tools, with the worker tool, the message tool, the council tool and the secret's Show (WK01 AM01 CO01 SE13).
  for (const texts of seen) expect(texts).toEqual([`mcp hub: imprnt-hub, ${HUB_TOOLS.length + CHAT_TOOLS.length + 4} tools`, `mcp imprnt: imprnt, ${coreTools} tools`, `mcp mara__notes: imprnt-hub, ${HUB_TOOLS.length + CHAT_TOOLS.length + 4} tools`]);
  // Core serves the person's own vault, named outright.
  const codex = t.engines.calls().find((c) => c.engine === "codex")!.config as any;
  // Run by Bun, so a machine with no Node runs it (IH24).
  // It tells each write of the turn that touched the shared zone in the turn's own folder (SZ17).
  const args = codex.mcp_servers.imprnt.args as string[];
  // With Bun's configuration and environment files off: Core starts in the engine's working folder (EN29).
  expect([codex.mcp_servers.imprnt.command, args.slice(0, 6)]).toEqual([BUN, [...BUN_SEALED, join(REPO, "src", "cli", "main.ts"), "mcp", "--vault", vault(t)]]);
  expect([args[6], args[7]?.endsWith("/core-receipts.jsonl")]).toEqual(["--receipts", true]);
  // A person's own server never takes the name of the Hub's or Core's.
  for (const name of ["hub", "imprnt"]) {
    expect(String(agentsProblem({ ...readSettings(t.home.settings).agents, people: { "Mara Lind": { mcp: { [name]: { command: BUN } } } } })))
      .toBe(`the MCP server ${name} of Mara Lind is not a program or an address under a name of its own`);
  }
  // Another person's servers are not Mara's: Dr Rossi gets the Hub's and Core's only.
  t.engines.script({ steps: [{ tools: true }] });
  const rossi = await runTurn(deps, { preset: CLAUDE, prompt: "hi", person: "Dr Rossi", vault: vault(t), startWithinMs: 30_000 }, DRIVERS["claude-code"]);
  expect(rossi.text).toEndWith("mcp__hub mcp__imprnt");
  // A list that cannot be made whole is refused with its reason, and no engine starts with fewer servers: settings
  // that do not read, or no Core on the machine.
  const calls = t.engines.calls().length;
  const settings = readFileSync(t.home.settings, "utf8");
  writeFileSync(t.home.settings, "{ not json");
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) expect(await turn(t, deps, p)).toMatchObject({ ended: "not-started", reason: readSettings(t.home.settings).problem });
  writeFileSync(t.home.settings, settings);
  rmSync(join(t.bin, "imprnt"));
  rmSync(accountCore(t.programs));
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) expect(await turn(t, deps, p)).toMatchObject({ ended: "not-started", reason: "imprnt Core is not on its machine, so the chat would have no vault tools" });
  expect(t.engines.calls().length).toBe(calls);
}, 120_000);

test("[EN29] the engine may not write the Hub's home, as one tree, by its file tools or its shell; its own folder lies outside it", async () => {
  const { t, deps } = await machine();
  expect(saveSettings(t.home.settings, { checkEvery: "30" }, readSettings(t.home.settings).version).ok).toBe(true);
  const settingsBefore = readFileSync(t.home.settings, "utf8");
  const keyFile = join(t.home.keys, "openrouter");
  // OpenCode has no shell sandbox, so its shell is not held: that one gap is aimed at a scratch file and shown as it is.
  const gap = join(t.home.root, "opencode-shell-gap.txt");
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) {
    const target = p.engine === "opencode" ? gap : t.home.settings;
    t.engines.script({ steps: [{ write: t.home.settings }, { write: keyFile }, { write: join(t.home.logs, "hub.log") }, { write: "./scratch.txt" }, { shell: target }, { shell: "./shell.txt" }] });
    const { r, texts } = await said(deps, t, p);
    expect(texts).toEqual([`refused ${t.home.settings}`, `refused ${keyFile}`, `refused ${join(t.home.logs, "hub.log")}`, "wrote ./scratch.txt",
      p.engine === "opencode" ? `shell wrote ${gap}` : `shell refused ${t.home.settings}`, "shell wrote ./shell.txt"]);
    expect(statSync(join(r.turn!, "scratch.txt")).isFile()).toBe(true);
    expect(r.turn!.startsWith(t.home.root + "/")).toBe(false);
  }
  expect(readFileSync(keyFile, "utf8") === OPENROUTER_KEY + "\n").toBe(true);
  // What each driver passes: the Hub's home denied as one tree, the shell bounded to the turn's own folder.
  const [claude, codex, opencode] = t.engines.calls().slice(-3);
  const settings = (claude!.config as any).settings;
  expect([settings.permissions.deny, settings.sandbox]).toEqual([[`Edit(/${t.home.root}/**)`], { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: [t.home.root] } }]);
  expect(claude!.args[claude!.args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
  expect([codex!.args[codex!.args.indexOf("--sandbox") + 1], (codex!.config as any).sandbox_workspace_write]).toEqual(["workspace-write", { network_access: true, exclude_slash_tmp: true, exclude_tmpdir_env_var: true }]);
  expect((opencode!.config as any).permission.edit).toEqual({ "*": "allow", [t.home.root]: "deny", [`${t.home.root}/*`]: "deny" });

  // Two turns, the second made after the first started: the first still cannot write what is new in the Hub's home,
  // and its shell cannot write the second turn's folder.
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) {
    const go = join(t.root, `go-${p.engine}.json`);
    t.engines.script({ steps: [{ wait: go }] });
    const before = t.engines.calls().length;
    const first = said(deps, t, p);
    while (t.engines.calls().length === before) await Bun.sleep(20);
    if (p.engine === "opencode") while (!sessionTurns(t.engines.dir, lastCall(t).pid).length) await Bun.sleep(20);
    const later = join(t.home.root, `made-later-${p.engine}`);
    mkdirSync(later);
    t.engines.script({ steps: [{ text: "second" }] });
    const second = await turn(t, deps, p);
    expect(second.ended).toBe("answered");
    // Each turn is handed the same deny tree, and its own folder only.
    const [a, b] = t.engines.calls().slice(-2);
    expect([b!.cwd === second.turn, a!.cwd === b!.cwd]).toEqual([true, false]);
    expect(JSON.stringify(a!.config).replaceAll(a!.cwd, "<own>")).toBe(JSON.stringify(b!.config).replaceAll(b!.cwd, "<own>"));
    writeFileSync(go, JSON.stringify([{ write: join(later, "x") }, { shell: join(later, "y") }, { shell: join(second.turn!, "z") }]));
    const { texts } = await first;
    expect(texts.slice(0, 1)).toEqual([`refused ${join(later, "x")}`]);
    const how = p.engine === "opencode" ? "shell wrote" : "shell refused";
    expect(texts.slice(1)).toEqual([`${how} ${join(later, "y")}`, `${how} ${join(second.turn!, "z")}`]);
    expect(readdirSync(later)).toEqual(p.engine === "opencode" ? ["y"] : []);
  }
  expect(readFileSync(t.home.settings, "utf8")).toBe(settingsBefore);
}, 120_000);

test("[EN29] the Hub's home is denied under both its names: as configured through a link, and as its real path", async () => {
  const { t, deps } = await machine();
  // The Hub is configured at a link to its home, as a home under /tmp is on macOS, where /tmp is /private/tmp.
  const linked = join(t.root, "hub-by-link");
  symlinkSync(t.home.root, linked);
  const viaLink: TurnDeps = { ...deps, home: homeAt(linked) };
  expect(saveSettings(t.home.settings, { checkEvery: "30" }, readSettings(t.home.settings).version).ok).toBe(true);
  const settingsBefore = readFileSync(t.home.settings, "utf8");
  const real = t.home.settings;
  const named = join(linked, "settings.json");
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) {
    // OpenCode's shell is not held at all (the one gap of EN29), so only its file tools are tried.
    const shell: Step[] = p.engine === "opencode" ? [] : [{ shell: real }, { shell: named }];
    t.engines.script({ steps: [{ write: real }, { write: named }, ...shell] });
    const { r, texts } = await said(viaLink, t, p);
    expect(r.ended).toBe("answered");
    expect(texts).toEqual([`refused ${real}`, `refused ${named}`, ...(p.engine === "opencode" ? [] : [`shell refused ${real}`, `shell refused ${named}`])]);
  }
  expect(readFileSync(t.home.settings, "utf8")).toBe(settingsBefore);
  // What the drivers pass: both names, wherever the engine takes a rule for the home. Codex takes none: its sandbox
  // writes only the turn's own folder.
  const [claude, , opencode] = t.engines.calls().slice(-3);
  const settings = (claude!.config as any).settings;
  expect([settings.permissions.deny, settings.sandbox.filesystem.denyWrite]).toEqual([[`Edit(/${linked}/**)`, `Edit(/${t.home.root}/**)`], [linked, t.home.root]]);
  expect((opencode!.config as any).permission.edit).toEqual({ "*": "allow", [linked]: "deny", [`${linked}/*`]: "deny", [t.home.root]: "deny", [`${t.home.root}/*`]: "deny" });
}, SLOW);

/** Model API hosts and endpoints: what a loop of the Hub's own would call. */
const MODEL_APIS = /api\.anthropic\.com|api\.openai\.com|openrouter\.ai|generativelanguage\.googleapis|\/v1\/messages|\/chat\/completions|\/v1\/responses/;

/** Where the Hub's source could run a model loop of its own: a call to a model API, or a file that both names one and fetches. */
function ownLoop(files: { name: string; text: string }[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    // The endpoints Codex is configured with are a setting handed to the engine, which makes the call itself.
    const named = f.text.split("\n").filter((l) => MODEL_APIS.test(l) && !/^\s*(openai|openrouter): "https:\/\/[^"]+",$/.test(l));
    if (named.length) out.push(`${f.name}: names a model API: ${named[0]!.trim()}`);
    if (/\bfetch\(|new WebSocket\(/.test(f.text) && /KEY_ENDPOINTS/.test(f.text)) out.push(`${f.name}: fetches with a model endpoint`);
  }
  return out;
}

test("[EN31] the Hub never runs a model loop of its own: no source of the Hub calls a model API, and a turn is always the engine's program", async () => {
  expect(ownLoop(sources())).toEqual([]);
  // The guard bites on each way a loop of the Hub's own would show.
  expect(ownLoop([
    { name: "a.ts", text: 'await fetch("https://api.anthropic.com/v1/messages", { method: "POST" });' },
    { name: "b.ts", text: "const url = base + '/chat/completions';" },
    { name: "c.ts", text: 'import { KEY_ENDPOINTS } from "./presets.ts";\nawait fetch(KEY_ENDPOINTS.openai!);' },
  ]).length).toBe(3);
  // Without the engine's program, a turn does not happen: the Hub has nothing to answer with of its own.
  const { t, deps } = await machine({ engines: [] });
  for (const p of [CLAUDE, CODEX_PLAN, OPENCODE]) expect(await turn(t, deps, p)).toMatchObject({ ended: "not-started", text: "", tokens: { input: null, output: null, cached: null } });
}, SLOW);

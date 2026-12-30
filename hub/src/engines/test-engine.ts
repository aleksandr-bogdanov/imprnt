// Test-only: the fake engine. One script that answers as Claude Code, Codex or OpenCode, whichever it is started as,
// in that engine's own JSON event stream, from a script of steps the test writes. It first holds its arguments to the
// saved help of the engine version the Hub runs (`help/`: Claude Code 2.1.332, codex-cli 0.163.0, OpenCode 2.1.4) and
// exits with an error on a flag that engine does not have or a headless flag it lacks. Then it reads what the driver
// handed it the way that engine reads it (its flags, its home, its config overrides, its permission rules and sandbox),
// records it for the test, and honours exactly that: it starts the MCP servers it was given, offers only the tools it
// was allowed, refuses a file-tool write its rules deny and a shell write its sandbox does not allow, and refuses to
// answer on a plan with no login in its home. No test starts a real engine or reads a person's engine settings.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import type { Engine } from "./presets.ts";
import { opencodeReady } from "./opencode-ready.ts";

/** OpenCode 2.1.4 ConfigPluginSource.scan and Host.resolve, including Bun's extension/package resolution. */
export function openCodePluginEntry(directory: string): string | undefined {
  if (!existsSync(directory)) return;
  if (!statSync(directory).isDirectory()) {
    process.stderr.write(`configured plugin path must be a directory: ${directory}\n`);
    return;
  }
  for (const name of ["server", "index"]) {
    let entry: string;
    try { entry = Bun.resolveSync(resolve(directory, name), directory); }
    catch (e) {
      // Bun 1.3.10's ResolveMessage has the same code but is not an Error instance.
      if (e && typeof e === "object" && "code" in e && ["ENOENT", "ENOTDIR", "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_UNSUPPORTED_DIR_IMPORT"].includes(String(e.code))) continue;
      throw e;
    }
    const path = realpathSync(entry);
    const within = relative(realpathSync(directory), path);
    // The scanner drops an escaping selected entry; it does not try the lower-priority index.
    return within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within) ? undefined : path;
  }
}

export type Step =
  /** A text, as a message of its own. */
  | { text: string; splitAt?: number }
  /** OpenCode ACP reasoning activity, separate from answer text (2.1.4 acp/translate.ts). */
  | { thought: string }
  /**
   * The requests from here on read this many tokens: Claude Code's assistant messages after it carry it as their
   * usage, and OpenCode reports a step that read it; Codex reports usage only at the turn's end.
   */
  | { usage: { input: number; cached: number } }
  /**
   * One message of several text parts; `late` is the rest of one part, sent after them all, as OpenCode sends what a
   * message's final text adds to a part it already sent. The other engines write the whole message as one text.
   */
  | { parts: string[]; late?: { part: number; text: string } }
  /** OpenCode only: the rest of a part of the turn's message number `message` (from 0), sent at the turn's end. */
  | { rest: { message: number; part: number; text: string } }
  /** A tool run; `input` is what it was given, written in the engine's own shape. */
  | { tool: string; input?: Record<string, unknown> }
  /**
   * A tool that starts and never finishes: reported as the engine reports a tool that starts, then it waits until
   * killed. OpenCode reports a tool only once it ran, so it reports nothing.
   */
  | { start: string; input?: Record<string, unknown> }
  /** Starts a command that runs until killed, writes its process id to `pidFile`, and waits, as an engine whose shell runs a long command. */
  | { sleep: string }
  /** A detached user program that keeps writing after its engine dies unless the Hub ends it. */
  | { detachedWriter: { pid: string; file: string } }
  /** An orphaned grandchild in the engine's group, without a visible marker, that records and ignores TERM. */
  | { groupTree: string }
  /** As `sleep`, with a command that holds the engine's output open, as a command a shell started in the background does. */
  | { holdOutput: string }
  /** Calls a tool of one of the MCP servers it was handed, and writes the answer's text as a text. */
  | { call: { server: string; tool: string; arguments?: Record<string, unknown> } }
  /**
   * Calls several tools of one server in one session, as an engine keeps a server for its turn's whole life, and writes
   * each answer's text as a text, in order.
   */
  | { calls: { server: string; calls: { tool: string; arguments?: Record<string, unknown> }[] } }
  /**
   * Claude Code only: a tool's result as it reports one, a user message holding a `tool_result` block, which the Hub
   * reads no step from (Agent SDK's message types: SDKUserMessage).
   */
  | { toolResult: string; id?: string }
  /** Claude internal task output; its macOS default ignores TMPDIR. The fake system temp lives in fake HOME. */
  | { taskOutput: true }
  | { background: true }
  /** A write by the engine's file tool. */
  | { write: string }
  /** A write by a shell command the engine runs, which only a sandbox holds. */
  | { shell: string }
  /** Waits until the file exists, then runs the steps it holds. */
  | { wait: string }
  | { probe: true }
  | { tools: true }
  /** Ends the turn with the engine's own error: a fixed one, or these words. */
  | { fail: true | string }
  | { hang: true }
  /** As the first step: exits successfully having written nothing at all. */
  | { silent: true }
  /** Exits with no end, writing these words on its error stream when given. */
  | { die: true | string }
  /** Says the messages the turn read while it ran, each after the tool before it, as the engines that take one do (MS34). */
  | { read: true }
  /** Says which conversation the turn runs in and how many turns it has had, this one counted. */
  | { conversation: true }
  /**
   * Ends the turn as the engine's provider refusing it, in that engine's own words: Claude Code's assistant message with
   * its `error` and a failed result; Codex's error text; OpenCode 2.1.4's session error `{ type, message, status }`.
   */
  | { refuse: { claude?: string; codex?: string; opencode?: { type: string; status?: number; message: string; body?: string } } };

export interface Script {
  /** What `--version` answers, by engine. */
  version?: Partial<Record<Engine, string>>;
  /** The engines whose `--version` exits with an error and says nothing. */
  versionFails?: Engine[];
  /**
   * The model the engine says it ran: Claude Code's in its output, a kept-running Codex's and OpenCode's as they answer
   * an open (per message the other two say none); the one it was asked for otherwise.
   */
  model?: string;
  unavailableModel?: string;
  /** OpenCode: each MCP server's status as its plugin API lists it; unnamed ones connect after 50 ms. */
  mcpStates?: Record<string, string>;
  /**
   * OpenCode: how long, in milliseconds, the Hub's readiness hook waits in place of what the Hub asked, as OpenCode's
   * own clock running faster, so a test of its timeout does not wait its whole wall-clock time.
   */
  readyWaitMs?: number;
  efforts?: string[];
  /** Claude Code: the efforts it takes, as a newer version may take more; 2.1.337's when unset. */
  claudeEfforts?: string[];
  steps?: Step[];
  /** Steps for a prompt that holds `when`, the first that fits, in place of `steps`: a chat's turn and its worker's apart. */
  cases?: { when: string; steps: Step[] }[];
  tokens?: { input: number; output: number; cached: number; thought?: number; written?: number };
  /** Once it has written its end, it stays running until killed, as an engine that has answered and not yet exited. */
  lingers?: true;
  /** OpenCode's lookup of a conversation writes its process ID to this file and then never ends, as a lookup that hangs. */
  lookupHangs?: string;
  /** Claude Code only: this turn's cost, added to the session total its result reports. */
  cost?: number;
  /** Real Claude restored counters can decrease; per-result model costs are independent. */
  costTotal?: number;
  resultCosts?: Record<string, number>;
  /** Claude's result also counts input written into the prompt cache (night M4). */
  cacheCreation?: number;
  /** Claude's resumed background-task result, before the actual prompt's answer (night c1/s8w). */
  taskNotification?: true;
  /** Claude Code only: `rate_limit_info` of each `rate_limit_event` it writes after its start. */
  rateLimits?: Record<string, unknown>[];
  /** Codex only: the `rate_limits` of a `token_count` it writes into its session's rollout file in its home, and that line's time. */
  codexLimits?: Record<string, unknown>;
  codexAt?: string;
  /**
   * The engine's own login (Claude Code's `auth login`, Codex's `login --device-auth`): it writes its link and code,
   * reads a pasted code when `paste`, then finishes with a login in its home, fails, or waits until it is ended. With
   * `after`, it finishes only once that file is there, as a device login does once the person approves it in a browser.
   */
  login?: { link: string; code?: string; paste?: boolean; then: "finish" | "fail" | "wait"; keychain?: boolean; after?: string };
  /** Kept running, Claude Code only: it writes its `init` once, as it starts, before any message, and none at each turn. */
  initOnce?: true;
  /** Kept running, Codex and OpenCode: opening a conversation fails with these words, as the engine's error answer. */
  openFails?: string;
  /** Kept running, Codex and OpenCode: it never answers its handshake's `initialize`, as an engine that hangs as it starts. */
  openHangs?: true;
  /** Background work started before the first handshake answer or stream output. */
  startTree?: string;
  /** Kept running, OpenCode: it never answers `session/set_config_option`, and writes this file when asked it. */
  configHangs?: string;
  /** Kept running, Codex: it answers its handshake's `initialize` only once this file is there, as an engine slow to start. */
  openAfter?: string;
  /** Kept running: it exits as soon as it has recorded its start, before it reads any message. */
  diesAtStart?: true;
  /** The account a login's status names: Claude Code's `auth status` shows it as `email`; Codex's `login status` names none. */
  account?: string;
  /** Claude Code's `auth status`: the `projectsDirectory` it names, and how long it takes to answer, in milliseconds. */
  projectsDirectory?: string;
  statusDelay?: number;
}

/** Record the real group while the engine lives, so exit tests need not race a later ps lookup. */
const processGroup = () => Number(Bun.spawnSync(["/bin/ps", "-o", "pgid=", "-p", String(process.pid)], { env: {}, stdout: "pipe" }).stdout.toString().trim());

/**
 * One start of the fake engine, as it recorded itself. A variable that carries a credential is recorded by its name
 * only, its value never: `credentials` says, for each, which file of the holders' folder holds that same value, or null.
 */
export interface Call { engine: Engine; args: string[]; env: Record<string, string>; credentials: Record<string, string | null>; stdin: string; cwd: string; config: unknown; pid: number; group: number; session?: true }

/** A variable whose name says it carries a credential: a key, a token, a secret or a password. */
const CREDENTIAL = /(^|_)(API_?KEY|KEY|TOKEN|SECRET|PASSWORD)$/i;

/** The file beside the records that names the folder of holder files a credential is matched against: the Hub's store. */
const HOLDERS = "holders";

/** Every file under the holders' folder, by its path there, with its text. */
function holderFiles(dir: string): [string, string][] {
  const root = existsSync(join(dir, HOLDERS)) ? readFileSync(join(dir, HOLDERS), "utf8").trim() : "";
  if (!root || !existsSync(root)) return [];
  const out: [string, string][] = [];
  for (const name of readdirSync(root, { recursive: true }).map(String)) {
    try { out.push([name, readFileSync(join(root, name), "utf8")]); } catch { /* a folder, or gone meanwhile */ }
  }
  return out;
}

/** An environment as the fake records it: a credential's value replaced, and which holder file it matched. */
function sealed(dir: string, env: Record<string, string | undefined>): Pick<Call, "env" | "credentials"> {
  const out: Record<string, string> = {};
  const credentials: Record<string, string | null> = {};
  let files: [string, string][] | null = null;
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== "string") continue;
    if (!CREDENTIAL.test(k)) { out[k] = v; continue; }
    out[k] = "(credential)";
    files ??= holderFiles(dir);
    credentials[k] = files.find(([, text]) => text.trim() !== "" && text.trim() === v.trim())?.[0] ?? null;
  }
  return { env: out, credentials };
}

const PROGRAMS: Record<Engine, string> = { "claude-code": "claude", codex: "codex", opencode: "opencode" };
/** What each installed engine's `--version` answers: the versions whose help is in `help/`. */
const VERSIONS: Record<Engine, string> = { "claude-code": "2.1.332 (Claude Code)", codex: "codex-cli 0.163.0", opencode: "2.1.4" };

/**
 * Puts the fake engines in a test's bin folder; `dir` holds the script and the record of each start. Each is a first
 * line that has the system start Bun on this file, with no shell between; the folder it serves is noted beside it.
 */
export function installFakeEngines(bin: string, dir: string, bun: string, engines: readonly Engine[], holders?: string): void {
  mkdirSync(join(dir, "calls"), { recursive: true });
  writeFileSync(join(bin, FAKE_DIR), dir);
  if (holders) writeFileSync(join(dir, HOLDERS), holders);
  for (const e of engines) {
    const file = join(bin, PROGRAMS[e]);
    writeFileSync(file, `#!${bun} ${import.meta.path}\n`);
    chmodSync(file, 0o755);
  }
}

/** The file beside the fake engines that names the folder of their script and records. */
const FAKE_DIR = ".fake-engine";

export const writeScript = (dir: string, s: Script) => writeFileSync(join(dir, "script.json"), JSON.stringify(s));

/** The messages one kept-running start took, in order, each its own turn (EN33). */
export function sessionTurns(dir: string, pid: number): string[] {
  const file = join(dir, "turns", `${pid}.jsonl`);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string) : [];
}

/** Every start recorded in `dir`, oldest first. */
export function callsIn(dir: string): Call[] {
  const at = join(dir, "calls");
  return readdirSync(at).filter((n) => n.endsWith(".json")).sort().map((n) => JSON.parse(readFileSync(join(at, n), "utf8")) as Call);
}

/** The fake's stand-in for a keychain entry of a Claude config folder: never a file Claude Code or the Hub reads. */
const KEYCHAIN = ".fake-keychain";

/** A login in an engine home, as the engine's own login would leave it (making a real one is a later unit's). */
export function fakeLogin(engineHome: string, engine: "claude-code" | "codex"): void {
  mkdirSync(engineHome, { recursive: true });
  writeFileSync(join(engineHome, engine === "codex" ? "auth.json" : ".credentials.json"), JSON.stringify({ tokens: "test-login" }), { mode: 0o600 });
}

// ---- The help contract ----

type Arity = "none" | "one" | "optional" | "many";
interface Flag { name: string; arity: Arity }

/** Each flag the engine's saved help lists, under each of its spellings, with how many values it takes. */
function helpFlags(engine: Engine): Map<string, Flag> {
  const text = readFileSync(join(import.meta.dir, "help", `${PROGRAMS[engine]}.txt`), "utf8");
  const flags = new Map<string, Flag>();
  for (const row of text.split("\n")) {
    const m = row.match(/^ {2,6}(-[^\s,]+(?:, -[^\s,]+)*)(?: (<[^>]*>(?:\.\.\.)?|\[[^\]]*\]|string|choice))?(?: {2,}|$)/);
    if (!m) continue;
    const names = m[1]!.split(", ");
    const v = m[2];
    const arity: Arity = !v ? "none" : v.startsWith("[") ? "optional" : v.includes("...") ? "many" : "one";
    const flag = { name: names.find((n) => n.startsWith("--")) ?? names[0]!, arity };
    for (const n of names) flags.set(n, flag);
  }
  return flags;
}

/** The subcommand each engine is run headless with, and the flags it must have to answer in JSON with no screen. */
const HEADLESS: Record<Engine, { sub?: string; need: Record<string, string | true> }> = {
  // Claude Code 2.1.332 stops with "--output-format=stream-json requires --verbose" without it.
  "claude-code": { need: { "--print": true, "--output-format": "stream-json", "--verbose": true } },
  codex: { sub: "exec", need: { "--json": true } },
  opencode: { sub: "run", need: { "--standalone": true, "--format": "json" } },
};

interface Parsed { flags: Map<string, string[]>; rest: string[] }

/** The arguments read against the saved help; a problem is the error the engine would stop with. */
function parse(engine: Engine, args: string[]): Parsed | { problem: string } {
  const known = helpFlags(engine);
  const { sub, need } = HEADLESS[engine];
  let i = 0;
  if (sub) { if (args[0] !== sub) return { problem: `error: expected the ${sub} command` }; i = 1; }
  const out: Parsed = { flags: new Map(), rest: [] };
  for (; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") { out.rest.push(...args.slice(i + 1)); break; }
    if (!a.startsWith("-") || a === "-") { out.rest.push(a); continue; }
    const [spelt, inline] = a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, undefined];
    const flag = known.get(spelt);
    if (!flag) return { problem: `error: unknown option '${spelt}'` };
    const values = out.flags.get(flag.name) ?? [];
    if (inline !== undefined) values.push(inline);
    else if (flag.arity === "one") { if (i + 1 >= args.length) return { problem: `error: option '${spelt}' argument missing` }; values.push(args[++i]!); }
    else if (flag.arity === "optional") { if (i + 1 < args.length && !args[i + 1]!.startsWith("-")) values.push(args[++i]!); }
    else if (flag.arity === "many") { while (i + 1 < args.length && !args[i + 1]!.startsWith("-")) values.push(args[++i]!); }
    out.flags.set(flag.name, values);
  }
  for (const [name, value] of Object.entries(need)) {
    const got = out.flags.get(name);
    if (!got || (value !== true && got.at(-1) !== value)) return { problem: `error: a headless run needs ${name}${value === true ? "" : ` ${value}`}` };
  }
  return out;
}

// ---- What the engine was handed, read the way that engine reads it ----

type Server = { command?: string; args?: string[]; env?: Record<string, string>; url?: string; default_tools_approval_mode?: string };

interface Got {
  model: string;
  mcp: Record<string, Server>;
  tools: string[];
  helpersOff: boolean;
  /** Why it would not answer: a plan with no login in its home. */
  noLogin: boolean;
  canWrite(path: string): boolean;
  canShellWrite(path: string): boolean;
  config: unknown;
}

const one = (p: Parsed, name: string) => p.flags.get(name)?.at(-1);

/** The efforts Claude Code 2.1.337 takes; it names them when it ignores another. */
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/**
 * The effort Claude Code runs on, as 2.1.337's `--effort` parser reads it: the name trimmed and in any letter case,
 * "med" for medium, and "ultracode", which runs on xhigh. Any other is its default (""), after its warning on its error
 * stream quoting the name as given: it refuses no effort and goes on (`Unknown --effort value`).
 */
function claudeEffort(p: Parsed, takes = CLAUDE_EFFORTS): string {
  const asked = one(p, "--effort");
  if (asked === undefined) return "";
  const named = asked.trim().toLowerCase();
  const level = named === "med" ? "medium" : named;
  if (takes.includes(level)) return level;
  if (named === "ultracode") return "xhigh";
  process.stderr.write(`Warning: Unknown --effort value '${asked}' \u2014 ignoring it and using the default effort. Valid values: ${takes.join(", ")}.\n`);
  return "";
}
/** A path inside a folder, both read through their links, as the operating system resolves them. */
const real = (p: string): string => { try { return realpathSync(p); } catch { return p === dirname(p) ? p : join(real(dirname(p)), p.slice(dirname(p).length + 1)); } };
const under = (p: string, dir: string) => { const a = real(p), d = real(dir); return a === d || a.startsWith(d + "/"); };
const jsonOrFile = (v: string) => JSON.parse(v.trimStart().startsWith("{") ? v : readFileSync(v, "utf8"));

/** Claude Code's helpers, which a chat must not have (EN10). */
const CLAUDE_HELPERS = ["Agent", "Task"];
/** The tools Claude Code runs without an allow rule: reads in its working folder. */
const CLAUDE_READ_ONLY = ["Read", "Glob", "Grep"];

function readClaude(p: Parsed, env: Record<string, string>, cwd: string): Got {
  const settings = jsonOrFile(one(p, "--settings") ?? "{}") as { permissions?: { allow?: string[]; deny?: string[] }; sandbox?: any };
  const mcp: Record<string, Server> = {};
  for (const v of p.flags.get("--mcp-config") ?? []) Object.assign(mcp, jsonOrFile(v).mcpServers);
  const mode = one(p, "--permission-mode");
  const allow = settings.permissions?.allow ?? [];
  const allowed = (t: string) => mode === "bypassPermissions" || CLAUDE_READ_ONLY.includes(t) || allow.includes(t);
  const tools = (one(p, "--tools") ?? "").split(/[ ,]/).filter((t) => t && allowed(t));
  // `mcp__<name>__*` grants a server's tools whatever its name; the bare `mcp__<name>` only for a name with no `__`
  // that does not end in `_`, which Claude Code would read as another server's (permissions docs, MCP tools).
  const servers = Object.keys(mcp).filter((s) => mode === "bypassPermissions" || allow.includes(`mcp__${s}__*`)
    || (!s.includes("__") && !s.endsWith("_") && allow.includes(`mcp__${s}`)));
  // Edit rules hold every tool that edits files; `//path` is absolute, `/**` everything under it. A deny rule holds a
  // path by the name asked for and by the file it leads to (permissions docs, Symlinks), so both are read through links.
  const denied = (settings.permissions?.deny ?? []).flatMap((r) => { const m = r.match(/^(?:Edit|Write|NotebookEdit)\(\/(\/.*?)(\/\*\*)?\)$/); return m ? [{ path: m[1]!, tree: !!m[2] }] : []; });
  const deniedTo = (path: string) => denied.some((d) => (d.tree ? under(path, d.path) : real(path) === real(d.path)));
  const sandbox = settings.sandbox ?? {};
  const roots = [cwd, ...(p.flags.get("--add-dir") ?? []), ...(sandbox.filesystem?.allowWrite ?? [])];
  return {
    model: one(p, "--model") ?? "", mcp: Object.fromEntries(servers.map((s) => [s, mcp[s]!])),
    tools: [...tools, ...servers.map((s) => `mcp__${s}`)],
    helpersOff: !CLAUDE_HELPERS.some((h) => tools.includes(h)),
    noLogin: !existsSync(join(env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? "", ".claude"), ".credentials.json")) && !existsSync(join(env.CLAUDE_CONFIG_DIR ?? "", KEYCHAIN)),
    canWrite: (path) => tools.includes("Write") && !deniedTo(path),
    canShellWrite: (path) => {
      if (!tools.includes("Bash")) return false;
      // Unsandboxed, or free to retry unsandboxed, a shell command writes wherever the account can.
      if (sandbox.enabled !== true || sandbox.allowUnsandboxedCommands !== false) return true;
      return roots.some((r) => under(path, r)) && !(sandbox.filesystem?.denyWrite ?? []).some((d: string) => under(path, d)) && !deniedTo(path);
    },
    config: { args: p, settings, mcp, configDir: env.CLAUDE_CONFIG_DIR },
  };
}

/** Sets `a.b.c` in a config, as Codex's `-c` does. */
function setDotted(config: Record<string, any>, dotted: string, value: unknown): void {
  const keys = dotted.split(".");
  let at = config;
  for (const k of keys.slice(0, -1)) at = at[k] = typeof at[k] === "object" && at[k] !== null ? at[k] : {};
  at[keys.at(-1)!] = value;
}

/**
 * Merges a config layer into the one beneath it as Codex does: a table into a table key by key, all the way down, any
 * other value replacing what was there (codex-rs/config/src/merge.rs at rust-v0.163.0, merge_toml_values: "Merge config
 * `overlay` into `base`, giving `overlay` precedence").
 */
function mergeToml(base: Record<string, any>, overlay: Record<string, any>): Record<string, any> {
  const table = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
  for (const [k, v] of Object.entries(overlay)) base[k] = table(v) && table(base[k]) ? mergeToml(base[k], v) : v;
  return base;
}

function readCodex(p: Parsed, env: Record<string, string>, cwd: string): Got {
  const home = env.CODEX_HOME ?? join(env.HOME ?? "", ".codex");
  const file = join(home, "config.toml");
  // The user layer, its home's config.toml, under the layer of `-c` flags, which is built on its own and merged over it
  // (codex-rs/config/src/loader/mod.rs at rust-v0.163.0: build_cli_overrides_layer, then the user layer before the
  // session flags in load_config_layers_state).
  const user: Record<string, any> = !p.flags.has("--ignore-user-config") && existsSync(file) ? Bun.TOML.parse(readFileSync(file, "utf8")) as Record<string, any> : {};
  const flags: Record<string, any> = {};
  for (const kv of p.flags.get("--config") ?? []) {
    const at = kv.indexOf("=");
    // The value is TOML; one that does not parse is taken as the plain string, as the help says.
    let value: unknown;
    try { value = (Bun.TOML.parse(`v = ${kv.slice(at + 1)}`) as { v: unknown }).v; } catch { value = kv.slice(at + 1); }
    setDotted(flags, kv.slice(0, at), value);
  }
  for (const f of p.flags.get("--enable") ?? []) setDotted(flags, `features.${f}`, true);
  for (const f of p.flags.get("--disable") ?? []) setDotted(flags, `features.${f}`, false);
  const c = mergeToml(user, flags);
  const mode = one(p, "--sandbox") ?? c.sandbox_mode ?? "read-only";
  const ww = c.sandbox_workspace_write ?? {};
  // workspace-write writes the working root, the roots it is given, and by default TMPDIR and /tmp (Codex 0.163.0).
  const roots = [cwd, ...(ww.writable_roots ?? []), ...(p.flags.get("--add-dir") ?? []),
    ...(ww.exclude_tmpdir_env_var || !env.TMPDIR ? [] : [env.TMPDIR]), ...(ww.exclude_slash_tmp ? [] : ["/tmp"])];
  const writable = (path: string) => mode === "danger-full-access" || (mode === "workspace-write" && roots.some((r) => under(path, r)));
  const mcp = (c.mcp_servers ?? {}) as Record<string, Server>;
  const provider = c.model_providers?.[c.model_provider ?? "openai"];
  const keyed = typeof provider?.env_key === "string" && !!env[provider.env_key];
  return {
    model: one(p, "--model") ?? c.model, mcp,
    tools: [...(c.features?.shell_tool === false ? [] : ["shell"]), ...(mode === "read-only" ? [] : ["edit"]),
      ...(c.web_search === "disabled" ? [] : ["web_search"]), ...Object.keys(mcp).map((s) => `mcp__${s}`)],
    helpersOff: c.agents?.enabled === false,
    noLogin: !keyed && !existsSync(join(home, "auth.json")),
    // A file change goes through the same sandbox as the shell.
    canWrite: writable,
    canShellWrite: writable,
    config: c,
  };
}

/** A path inside a folder as OpenCode 2.1.4 tells it, by the paths as written and never through links (util/src/fs-util.ts, contains). */
const lexicallyUnder = (p: string, dir: string) => { const r = relative(dir, p); return r === "" || (!r.startsWith("/") && r !== ".." && !r.startsWith("../")); };
/** OpenCode's own wildcard: `*` stands for anything, `/` included (OpenCode 2.1.4, util/wildcard.ts). */
const wildcard = (input: string, pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "s").test(input);

function readOpenCode(p: Parsed, env: Record<string, string>, cwd: string): Got {
  const c = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}") as Record<string, any>;
  const perm = (c.permission ?? {}) as Record<string, unknown>;
  const allows = (k: string) => (k in perm ? perm[k] !== "deny" : perm["*"] !== "deny");
  const mcp: Record<string, Server> = {};
  const servers = (c.mcp?.servers ?? c.mcp ?? {}) as Record<string, any>;
  for (const [name, s] of Object.entries(servers)) {
    if (s.disabled) continue;
    mcp[name] = s.type === "remote" ? { url: s.url } : { command: s.command[0], args: s.command.slice(1), env: s.environment };
  }
  const builtins = ["bash", "read", "edit", "glob", "grep", "list", "webfetch", "websearch", "task"].filter(allows);
  const ref = (one(p, "--model") ?? "").split("#")[0]!;
  return {
    model: ref.split("/").slice(1).join("/"), mcp,
    // 2.1.4 keeps Code Mode tools out of the native list even when execute is denied (core/src/tool.ts).
    tools: [...builtins, ...Object.keys(mcp).filter((s) => allows(`${s}_*`) && (servers[s].codemode === false || allows("execute"))).map((s) => `mcp__${s}`)],
    helpersOff: !builtins.includes("task"),
    noLogin: false,
    canWrite: (path) => {
      if (!builtins.includes("edit")) return false;
      const edit = perm.edit;
      if (typeof edit === "string") return edit !== "deny";
      // A path in the working folder is matched relative to it, any other by its absolute path, both as written with no
      // link followed (core/src/file-access.ts); the last match wins.
      const resource = lexicallyUnder(path, cwd) ? relative(cwd, path) || "." : path;
      let decision = "deny";
      for (const [pattern, v] of Object.entries((edit ?? {}) as Record<string, string>)) if (wildcard(resource, pattern)) decision = v;
      return decision !== "deny";
    },
    // OpenCode has no shell sandbox: a shell it may run writes wherever the account can.
    canShellWrite: () => builtins.includes("bash"),
    config: c,
  };
}

/** Starts one stdio MCP server as an engine would, and asks it what it is and which tools it has. */
async function probe(name: string, s: Server, env: Record<string, string>): Promise<string> {
  if (!s.command) return `mcp ${name}: an address`;
  const replies = await talk(s, env, [{ jsonrpc: "2.0", id: 2, method: "tools/list" }], 30_000);
  const info = replies[1]?.result?.serverInfo?.name ?? "no answer";
  const tools = replies[2]?.result?.tools;
  return `mcp ${name}: ${info}, ${Array.isArray(tools) ? tools.length : "no"} tools`;
}

/** Starts a server, initializes it, sends the requests (ids from 2) and reads until every one is answered. */
async function talk(s: Server, env: Record<string, string>, requests: { id: number; [k: string]: unknown }[], limitMs: number): Promise<Record<number, any>> {
  const child = Bun.spawn([s.command!, ...(s.args ?? [])], { env: { ...env, ...(s.env ?? {}) }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const send = (m: unknown) => { child.stdin.write(JSON.stringify(m) + "\n"); child.stdin.flush(); };
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-engine", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  for (const r of requests) send(r);
  const replies: Record<number, any> = {};
  const reader = child.stdout.getReader();
  let buffer = "";
  const limit = setTimeout(() => child.kill("SIGKILL"), limitMs);
  try {
    while (![1, ...requests.map((r) => r.id)].every((id) => id in replies)) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += new TextDecoder().decode(value);
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const m = JSON.parse(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 1);
        if (typeof m.id === "number") replies[m.id] = m;
      }
    }
  } finally {
    clearTimeout(limit);
    child.kill("SIGKILL");
    await child.exited;
  }
  return replies;
}

/**
 * One stdio MCP server a long-lived engine started and keeps for its whole life, as Claude Code, Codex and OpenCode
 * keep the servers they were configured with: every call of every turn goes to the same process.
 */
class Kept {
  readonly child: ReturnType<typeof Bun.spawn<"pipe", "pipe", "ignore">>;
  private next = 2;
  private waiting = new Map<number, (m: any) => void>();
  private ready: Promise<unknown>;
  constructor(s: Server, env: Record<string, string>) {
    this.child = Bun.spawn([s.command!, ...(s.args ?? [])], { env: { ...env, ...(s.env ?? {}) }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    void this.read();
    this.ready = this.ask(1, { method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-engine", version: "0" } } })
      .then(() => this.send({ jsonrpc: "2.0", method: "notifications/initialized" }));
  }
  private send(m: unknown) { this.child.stdin.write(JSON.stringify(m) + "\n"); this.child.stdin.flush(); }
  private ask(id: number, m: Record<string, unknown>): Promise<any> {
    return new Promise((resolve) => { this.waiting.set(id, resolve); this.send({ jsonrpc: "2.0", id, ...m }); });
  }
  private async read() {
    let buffer = "";
    for await (const chunk of this.child.stdout) {
      buffer += new TextDecoder().decode(chunk);
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const m = JSON.parse(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 1);
        if (typeof m.id === "number") { this.waiting.get(m.id)?.(m); this.waiting.delete(m.id); }
      }
    }
  }
  async call(tool: string, args: Record<string, unknown>): Promise<string> {
    await this.ready;
    const r = await this.ask(this.next++, { method: "tools/call", params: { name: tool, arguments: args } });
    if (r?.error) return `error: ${r.error.message}`;
    return (r?.result?.content ?? []).map((c: { text?: string }) => c.text ?? "").join("\n");
  }
}

/** The servers this run of the engine started, by name, kept until it ends. */
const RUN = new Map<string, Kept>();

/** The MCP server processes one kept-running start called, one line per call: the server's name and process ID. */
export function sessionServers(dir: string, pid: number): { server: string; pid: number }[] {
  const file = join(dir, "turns", `${pid}-mcp.jsonl`);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

/** The model and effort each turn of one kept-running start ran on, as the engine itself kept them. */
export function sessionSetups(dir: string, pid: number): { model: string; effort: string }[] {
  const file = join(dir, "turns", `${pid}-setup.jsonl`);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

/** Where the fake keeps the conversations it has had, beside its script: never in the engine home a test inspects. */
const sessionsDir = (engine: Engine, dir: string) => join(dir, "sessions", engine);

/**
 * Where Claude Code and Codex keep a conversation in their own home, the files the Hub looks for before it goes on with
 * one (CT18): Claude Code's `projects/<project>/<session>.jsonl`, Codex's `sessions/<y>/<m>/<d>/rollout-<time>-<id>.jsonl`.
 * The fake writes only that the conversation is there; what it holds stays beside the script.
 */
function homeFile(engine: Engine, env: Record<string, string>, cwd: string, session: string): string {
  if (engine === "claude-code") return join(env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? "", ".claude"), "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${session}.jsonl`);
  const day = new Date().toISOString().slice(0, 10).split("-");
  return join(env.CODEX_HOME ?? join(env.HOME ?? "", ".codex"), "sessions", ...day, `rollout-${new Date().toISOString().replace(/[:.]/g, "-")}-${session}.jsonl`);
}

/** Whether the engine's own home still has a conversation: a file in it named for the session, at any depth it keeps them. */
function inHome(engine: Engine, env: Record<string, string>, session: string): boolean {
  const root = engine === "claude-code" ? join(env.CLAUDE_CONFIG_DIR ?? "", "projects") : join(env.CODEX_HOME ?? "", "sessions");
  const walk = (dir: string, depth: number): boolean => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return false; }
    return names.some((n) => n === `${session}.jsonl` || n.endsWith(`-${session}.jsonl`) || (depth > 0 && walk(join(dir, n), depth - 1)));
  };
  return walk(root, 3);
}

/** The conversation a start goes on with, as each engine is told: Claude Code's --resume, Codex's exec resume, OpenCode's --session. */
function resumed(engine: Engine, p: Parsed): string | null {
  if (engine === "claude-code") return one(p, "--resume") ?? null;
  if (engine === "codex") return p.rest[0] === "resume" ? p.rest[1] ?? null : null;
  return one(p, "--session") ?? null;
}

/** A new conversation's ID, in the form each engine gives one. */
const newSession = (engine: Engine) => (engine === "opencode" ? `ses_${crypto.randomUUID().replace(/-/g, "").slice(0, 26)}` : crypto.randomUUID());

/**
 * The engine's own stream, in its own format. Only Claude Code's carries the model it ran, and each of its assistant
 * messages the usage of the request that wrote it (Agent SDK docs, "Track cost and usage"): `tokens` here.
 */
function writer(engine: Engine, model: string, session = "fake", tokens: { input: number; cached: number } = { input: 10, cached: 2 }, cost?: number, cacheCreation = 0, resultCosts?: Record<string, number>) {
  const out = (e: unknown) => process.stdout.write(JSON.stringify(e) + "\n");
  let usage = { input_tokens: tokens.input, cache_read_input_tokens: tokens.cached, cache_creation_input_tokens: 0, output_tokens: 1 };
  let last = "";
  let n = 0;
  // The last tool a Claude Code turn started, whose result a toolResult step reports.
  let lastTool = "tool_0";
  // OpenCode's ids: each message its own, each part sent live named for itself (cli/src/run/noninteractive.ts).
  let m = 0;
  const textPart = (message: string, id: string, text: string) => out({ type: "text", sessionID: session, part: { id, sessionID: session, messageID: message, type: "text", text } });
  return {
    begin() {
      if (engine === "claude-code") out({ type: "system", subtype: "init", session_id: session, model });
      else if (engine === "codex") { out({ type: "thread.started", thread_id: session }); out({ type: "turn.started" }); }
      else out({ type: "step_start", sessionID: session, part: { type: "step-start" } });
    },
    text(text: string, splitAt?: number) {
      last = text;
      if (engine === "claude-code") out({ type: "assistant", message: { model, content: [{ type: "text", text }], usage } });
      else if (engine === "codex") out({ type: "item.completed", item: { id: `item_${n++}`, type: "agent_message", text } });
      else textPart(`msg_${m++}`, `prt_evt${n++}`, text);
    },
    parts(parts: string[], late?: { part: number; text: string }) {
      if (engine !== "opencode") {
        const whole = parts.map((p, i) => (i === late?.part ? p + late.text : p));
        return this.text(whole.join("\n\n"));
      }
      const message = `msg_${m++}`;
      for (const p of parts) textPart(message, `prt_evt${n++}`, p);
      if (late) textPart(message, `prt_${message.replace(/^msg_/, "")}_text-${late.part}`, late.text);
    },
    reads(t: { input: number; cached: number }) {
      usage = { ...usage, input_tokens: t.input, cache_read_input_tokens: t.cached };
      if (engine === "opencode") out({ type: "step_finish", sessionID: session, part: { type: "step-finish", tokens: { input: t.input, output: 1, reasoning: 0, cache: { read: t.cached, write: 0 } } } });
    },
    rest(r: { message: number; part: number; text: string }) {
      if (engine === "opencode") textPart(`msg_${r.message}`, `prt_${r.message}_text-${r.part}`, r.text);
    },
    /** A tool as the engine reports it starting, and, when `finishes`, as it reports it done. */
    lastTool: () => lastTool,
    tool(name: string, input: Record<string, unknown> = {}, finishes = true) {
      if (engine === "claude-code") { lastTool = `tool_${n++}`; out({ type: "assistant", message: { model, content: [{ type: "tool_use", id: lastTool, name, input } ], usage } }); }
      else if (engine === "codex") {
        // Codex 0.163.0 starts a file change before it applies it and completes it after (core/src/tools/events.rs); a
        // plan's first version starts a `todo_list` item (exec's event_processor_with_jsonl_output.rs).
        if (name === "edit") {
          const id = `item_${n++}`;
          const changes = typeof input.path === "string" ? [{ path: input.path, kind: "update" }] : [];
          out({ type: "item.started", item: { id, type: "file_change", changes, status: "in_progress" } });
          if (finishes) out({ type: "item.completed", item: { id, type: "file_change", changes, status: "completed" } });
        } else if (name === "update_plan") out({ type: "item.started", item: { id: `item_${n++}`, type: "todo_list", items: [{ text: String(input.step ?? "a step"), completed: false }] } });
        else {
          const [, server, tool] = name.split("__");
          const item = name === "shell" ? { type: "command_execution", command: String(input.command ?? "true") }
            : name.startsWith("mcp__") ? { type: "mcp_tool_call", server, tool, arguments: input } : { type: "web_search", query: String(input.query ?? "") };
          const id = `item_${n++}`;
          out({ type: "item.started", item: { id, ...item } });
          // A command is reported again once it ran, with its output and exit code (exec_events.rs, CommandExecutionItem).
          if (name === "shell" && finishes) out({ type: "item.completed", item: { id, ...item, aggregated_output: String(input.output ?? ""), exit_code: 0, status: "completed" } });
        }
        // OpenCode reports a tool once it ran, completed (2.1.4, cli/src/run/noninteractive.ts): one that never finishes is never reported.
      } else if (finishes) out({ type: "tool_use", sessionID: session, part: { type: "tool", tool: name, state: { status: "completed", input } } });
    },
    end(tokens: { input: number; output: number; cached: number; thought?: number; written?: number }) {
      if (engine === "claude-code") out({ type: "result", subtype: "success", is_error: false, result: last, session_id: session, usage: { input_tokens: tokens.input, output_tokens: tokens.output, cache_read_input_tokens: tokens.cached, cache_creation_input_tokens: cacheCreation }, ...(cost === undefined ? {} : { total_cost_usd: cost }), ...(resultCosts === undefined ? {} : { model_usage_since_last_result: Object.fromEntries(Object.entries(resultCosts).map(([m, costUSD]) => [m, { costUSD }])) }) });
      else if (engine === "codex") out({ type: "turn.completed", usage: { input_tokens: tokens.input, cached_input_tokens: tokens.cached, output_tokens: tokens.output } });
      // OpenCode 2.1.4 run emits no step_finish for the answering step (night o1/s1 and p1).
    },
    /**
     * How each engine says it failed; `message` is its own words. Claude Code ends a run that failed with an error
     * subtype and its words in `errors`, and a refused login with the success subtype, `is_error` and its words in
     * `result` (agent-sdk/typescript, SDKResultMessage).
     */
    fail(message: string, login = false) {
      if (engine === "claude-code") {
        out(login ? { type: "result", subtype: "success", is_error: true, result: message, session_id: session }
          : { type: "result", subtype: "error_during_execution", is_error: true, errors: [message], session_id: session });
      }
      else if (engine === "codex") { out({ type: "error", message }); out({ type: "turn.failed", error: { message } }); }
      else out({ type: "error", error: { name: "UnknownError", data: { message } } });
    },
    refuse(r: Extract<Step, { refuse: unknown }>["refuse"]) {
      if (engine === "claude-code") {
        out({ type: "assistant", message: { model, content: [{ type: "text", text: "API Error" }], usage }, error: r.claude ?? "unknown" });
        out({ type: "result", subtype: "success", is_error: true, result: "API Error", session_id: session });
      } else if (engine === "codex") { out({ type: "error", message: r.codex ?? "" }); out({ type: "turn.failed", error: { message: r.codex ?? "" } }); }
      else {
        // OpenCode 2.1.4's session error, the provider's body under `response` (to-session-error.ts, providerError).
        const { body, ...rest } = r.opencode ?? { type: "unknown", message: "" };
        out({ type: "error", timestamp: Date.now(), sessionID: session, error: { ...rest, ...(body === undefined ? {} : { response: { body } }) } });
      }
    },
    limits(info: Record<string, unknown>) {
      if (engine === "claude-code") out({ type: "rate_limit_event", rate_limit_info: info, uuid: crypto.randomUUID(), session_id: session });
    },
  };
}

/** What each engine says when it has no login: Claude Code's result, and the status Codex's request gets without one. */
const NO_LOGIN: Partial<Record<Engine, string>> = {
  "claude-code": "Not logged in · Please run /login",
  codex: "unexpected status 401 Unauthorized: no login",
};

/** Waits until killed: a timer keeps the process alive, as an engine waiting on its model would be. */
const hang = () => new Promise<void>(() => { setInterval(() => {}, 60_000); });

async function waitFor(path: string): Promise<Step[]> {
  for (let i = 0; i < 600 && !existsSync(path); i++) await Bun.sleep(50);
  return JSON.parse(readFileSync(path, "utf8")) as Step[];
}

/**
 * A `token_count` with the plan's windows, as Codex keeps it in its session's rollout file in its home
 * (`sessions/<y>/<m>/<d>/rollout-<time>-<thread>.jsonl`, each line `{ timestamp, type, payload }`).
 */
function rollout(env: Record<string, string>, session: string, limits: Record<string, unknown>, at = "2026-11-30T09:00:00.000Z"): void {
  const dir = join(env.CODEX_HOME ?? join(env.HOME ?? "", ".codex"), "sessions", "2026", "11", "30");
  mkdirSync(dir, { recursive: true });
  const line = { timestamp: at, type: "event_msg", payload: { type: "token_count", info: null, rate_limits: limits } };
  writeFileSync(join(dir, `rollout-2026-11-30T09-00-00-${session}.jsonl`), JSON.stringify({ timestamp: line.timestamp, type: "session_meta", payload: { id: session } }) + "\n" + JSON.stringify(line) + "\n");
}

/** The login commands each engine's saved help lists (logins.txt): Claude Code's `auth login`, Codex's `login`. */
const LOGIN_ARGS: Partial<Record<Engine, { sub: string[]; flags: string[] }>> = {
  "claude-code": { sub: ["auth", "login"], flags: ["--claudeai", "--console", "--sso"] },
  codex: { sub: ["login"], flags: ["--device-auth", "-c", "--config"] },
};

/** A process that ends five seconds after the one that started it is gone, and after ten minutes at most. */
const ORPHAN_WATCH = `const parent = process.ppid; let gone = 0;
setInterval(() => { if (process.ppid !== parent) { gone ||= Date.now(); if (Date.now() - gone > 5000) process.exit(0); } }, 200);
setTimeout(() => process.exit(0), 600000);`;

/**
 * The engine's own login, as the script says: its link and code as that engine writes them, then its end. One that
 * waits ends by itself once the Hub that started it is gone, so a test killed midway leaves none behind.
 */
async function login(engine: Engine, dir: string, args: string[], script: Script): Promise<number> {
  const parent = process.ppid;
  const spec = LOGIN_ARGS[engine]!;
  const rest = args.slice(spec.sub.length);
  for (let i = 0; i < rest.length; i++) {
    if (!spec.flags.includes(rest[i]!)) { process.stderr.write(`error: unknown option '${rest[i]}'\n`); return 2; }
    if (rest[i] === "-c" || rest[i] === "--config") i++;
  }
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string"));
  writeFileSync(join(dir, "calls", `${Date.now()}-${process.pid}-login.json`), JSON.stringify({ engine, args, ...sealed(dir, env), stdin: "", cwd: process.cwd(), config: null }));
  const l = script.login ?? { link: "https://claude.ai/oauth/authorize?code=true", then: "finish" as const };
  if (engine === "codex") {
    process.stdout.write(`\nWelcome to Codex [v\u001b[90m0.163.0\u001b[0m]\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n1. Open this link in your browser and sign in to your account\n   \u001b[94m${l.link}\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94m${l.code ?? ""}\u001b[0m\n\n`);
  } else process.stdout.write(`Opening browser to sign in...\nIf the browser didn't open, visit: ${l.link}\n${l.paste ? "Paste code here if prompted > " : ""}`);
  // A login has a command of its own running, as a browser helper would: its process group holds both. It ends on its
  // own a few seconds after the login is gone, so a test that fails cannot leave it behind for long.
  const child = Bun.spawn([process.execPath, "-e", ORPHAN_WATCH], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  appendFileSync(join(dir, "login-children"), `${child.pid}\n`);
  if (l.paste) {
    const reader = Bun.stdin.stream().getReader();
    let got = "";
    while (!got.includes("\n")) { const { value, done } = await reader.read(); if (done) break; got += new TextDecoder().decode(value); }
    // Only that a code came: what was pasted is a credential, which no record of the fake's holds.
    if (got.trim()) writeFileSync(join(dir, "pasted"), "received");
  }
  if (l.then === "wait") await new Promise<void>(() => { setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 200); });
  // Approved in a browser, at a time of the test's choosing; a login whose Hub is gone ends with it.
  while (l.after && !existsSync(l.after)) { if (process.ppid !== parent) return 1; await Bun.sleep(50); }
  if (l.then === "fail") { process.stderr.write("Login failed\n"); return 1; }
  const home = engine === "codex" ? env.CODEX_HOME! : env.CLAUDE_CONFIG_DIR!;
  // Claude Code on macOS keeps its login in the keychain, one entry per config folder, and writes no credentials file
  // (Claude Code docs, Authentication): the fake keeps that one in a file of its own, which only it reads.
  if (l.keychain) writeFileSync(join(home, KEYCHAIN), "test-login", { mode: 0o600 });
  else fakeLogin(home, engine as "claude-code" | "codex");
  process.stdout.write("Login successful\n");
  return 0;
}


type Writer = ReturnType<typeof writer>;

/**
 * A command that runs until killed, as a long shell command does. Codex runs each command in a session of its own
 * (codex-rs/utils/pty/src/pipe.rs, rust-v0.163.0), which on macOS outlives the engine, so a Codex command is started
 * the same way. A command the Hub failed to end ends by itself 30 seconds after its engine, so no test leaves it behind.
 */
const longCommand = () => ["/bin/sh", "-c", `while kill -0 ${process.pid} 2>/dev/null; do /bin/sleep 1; done; /bin/sleep 30`];

/** A shell's background work can outlive both shell and engine and hold the engine's output open.
 * Omit the marker to exercise macOS protected-program behaviour on every test platform. */
export async function groupTree(file: string, home: string): Promise<void> {
  process.once("SIGTERM", () => { writeFileSync(file + ".engine-term", "term"); process.exit(0); });
  const grandchild = `
    const {writeFileSync, appendFileSync} = require("node:fs");
    const file = process.argv[1];
    process.on("SIGTERM", () => {
      appendFileSync(file + ".term", "term\\n");
      setTimeout(() => writeFileSync(file + ".grace", "finished cleanup"), 100);
    });
    const system = Bun.spawn(["/bin/sleep", "60"], {stdin:"ignore", stdout:"inherit", stderr:"ignore"});
    writeFileSync(file, JSON.stringify([process.pid, system.pid]));
    setTimeout(() => { system.kill("SIGKILL"); process.exit(); }, 60000);
  `;
  const parent = Bun.spawn([process.execPath, "-e", `
    Bun.spawn([process.execPath, "-e", ${JSON.stringify(grandchild)}, process.argv[1]], {stdin:"ignore", stdout:"inherit", stderr:"ignore"}).unref();
  `, file], { env: { HOME: home, PATH: "/usr/bin:/bin" }, stdin: "ignore", stdout: "inherit", stderr: "ignore" });
  await parent.exited;
  for (let i = 0; i < 500 && !existsSync(file); i++) await Bun.sleep(10);
}

/** Runs a turn's steps as the engine would: what each step writes, in the engine's own format; a code when it ends the process. */
function runner(c: { engine: Engine; w: Writer; got: Got; env: Record<string, string>; cwd: string; session: string; turns: () => number; call?: (name: string, s: Server, tool: string, args: Record<string, unknown>) => Promise<string>; between?: { toolEnded(): void; joined(): string[] } }) {
  const { engine, w, got, env, cwd, session, turns } = c;
  // A model passes on what a tool answered, such as a harvest's ID: a string "{{key}}" in a call's arguments is that
  // key's string in an earlier answer of the run.
  const said = new Map<string, string>();
  const fill = (v: unknown): unknown => typeof v === "string" && /^\{\{\w+\}\}$/.test(v) ? said.get(v.slice(2, -2)) ?? v
    : Array.isArray(v) ? v.map(fill) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v;
  const heard = (text: string) => { try { for (const [k, x] of Object.entries(JSON.parse(text) as Record<string, unknown>)) if (typeof x === "string") said.set(k, x); } catch { /* no answer to read */ } return text; };
  const callable = (server: string, tool: string, args: Record<string, unknown> = {}) => {
    if (!got.tools.includes(`mcp__${server}`)) { w.text(`no tool ${server}_${tool}`); return false; }
    if (engine === "codex" && got.mcp[server]?.default_tools_approval_mode !== "approve") {
      const message = "MCP tool call requires approval, but approval policy is never";
      process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "refused", type: "mcp_tool_call", server, tool, arguments: args, error: { message }, status: "failed" } }) + "\n");
      w.text(message);
      return false;
    }
    return true;
  };
  const run = async (steps: Step[]): Promise<number | null> => {
    for (const step of steps) {
      if ("text" in step) w.text(step.text, step.splitAt);
      else if ("thought" in step && engine === "opencode") process.stdout.write(JSON.stringify({ method: "session/update", params: { sessionId: session, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: step.thought } } } }) + "\n");
      else if ("parts" in step) w.parts(step.parts, step.late);
      else if ("rest" in step) w.rest(step.rest);
      else if ("usage" in step) w.reads(step.usage);
      else if ("toolResult" in step) {
        if (engine === "claude-code") process.stdout.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: step.id ?? w.lastTool(), content: step.toolResult }] }, session_id: session }) + "\n");
      }
      else if ("taskOutput" in step) {
        const file = join(env.CLAUDE_CODE_TMPDIR ?? join(env.HOME!, "system-tmp"), "claude-test", "tasks", "command.output");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "command output");
        w.text(file);
      }
      // Codex's plan tool is part of every Codex turn, offered or not.
      else if ("tool" in step) { if (got.tools.includes(step.tool) || (engine === "codex" && step.tool === "update_plan") || got.tools.includes(step.tool.split("__").slice(0, 2).join("__"))) { w.tool(step.tool, step.input); c.between?.toolEnded(); } else w.text(`no tool ${step.tool}`); }
      else if ("read" in step) w.text(`read meanwhile: ${(c.between?.joined() ?? []).join(" | ")}`);
      else if ("start" in step) { w.tool(step.start, step.input, false); await hang(); }
      else if ("detachedWriter" in step) {
        // The intermediate parent exits so recovery must find the writer by its inherited marker, not ancestry.
        const parent = Bun.spawn([process.execPath, "-e", `
          const child = Bun.spawn([process.execPath, "-e", 'const {appendFileSync}=require("node:fs"); setInterval(()=>appendFileSync(process.argv[1],"x"),10)', process.argv[2]],
            { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
          require("node:fs").writeFileSync(process.argv[1], String(child.pid));
          process.exit(0);
        `, step.detachedWriter.pid, step.detachedWriter.file], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
        await parent.exited;
        await hang();
      }
      else if ("groupTree" in step) await groupTree(step.groupTree, env.HOME!);
      else if ("sleep" in step) {
        const child = Bun.spawn(longCommand(), { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: engine === "codex" });
        writeFileSync(step.sleep, String(child.pid));
        await hang();
      }
      else if ("holdOutput" in step) {
        const child = Bun.spawn(longCommand(), { stdin: "ignore", stdout: "inherit", stderr: "ignore", detached: engine === "codex" });
        writeFileSync(step.holdOutput, String(child.pid));
        await hang();
      }
      else if ("calls" in step) {
        if (!step.calls.calls.every((x) => callable(step.calls.server, x.tool, x.arguments))) continue;
        const s = got.mcp[step.calls.server];
        if (!s) { w.text(`no server ${step.calls.server}`); continue; }
        const replies = await talk(s, env, step.calls.calls.map((x, i) => ({ jsonrpc: "2.0", id: i + 2, method: "tools/call", params: { name: x.tool, arguments: x.arguments ?? {} } })), 600_000);
        for (let i = 0; i < step.calls.calls.length; i++) {
          const r = replies[i + 2];
          w.text(r?.error ? `error: ${r.error.message}` : (r?.result?.content ?? []).map((x: { text?: string }) => x.text ?? "").join("\n"));
        }
      }
      else if ("call" in step) {
        if (!callable(step.call.server, step.call.tool, step.call.arguments)) continue;
        const s = got.mcp[step.call.server];
        const args = fill(step.call.arguments ?? {}) as Record<string, unknown>;
        // One run keeps each server it started for all its calls, as every engine does: a server's session lasts the
        // run. A kept-running start has its own, so none is started here for it.
        const one = () => RUN.get(step.call.server) ?? RUN.set(step.call.server, new Kept(s!, env)).get(step.call.server)!;
        w.text(!s ? `no server ${step.call.server}` : heard(c.call ? await c.call(step.call.server, s, step.call.tool, args) : await one().call(step.call.tool, args)));
      }
      else if ("write" in step || "shell" in step) {
        const target = "write" in step ? step.write : step.shell;
        const at = resolve(cwd, target);
        const may = "write" in step ? got.canWrite(at) : got.canShellWrite(at);
        const how = "write" in step ? "" : "shell ";
        if (may) { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, "written by the engine\n"); w.text(`${how}wrote ${target}`); } else w.text(`${how}refused ${target}`);
      } else if ("wait" in step) { const code = await run(await waitFor(step.wait)); if (code !== null) return code; }
      else if ("background" in step) {
        const foreground = env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS === "1";
        w.tool("Bash", { command: "sleep 0.2; echo finished", ...(foreground ? {} : { run_in_background: true }) });
        if (foreground) { await Bun.sleep(200); w.text("foreground task finished"); }
        else {
          // Real c2/h2-bg: a first result, then a notification, a second answer and more session cost before exit.
          w.text("background task started");
          w.end({ input: 10, output: 5, cached: 2 });
          await Bun.sleep(200);
          process.stdout.write(JSON.stringify({ type: "system", subtype: "task_notification", status: "completed", session_id: session }) + "\n");
          w.text("background task finished");
          process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "background task finished", session_id: session, total_cost_usd: 0.0035 }) + "\n");
          return 0;
        }
      }
      else if ("probe" in step) { for (const [name, s] of Object.entries(got.mcp)) w.text(await probe(name, s, env)); }
      else if ("tools" in step) w.text(`tools: ${got.tools.join(" ")}${got.helpersOff ? "" : " helpers"}`);
      else if ("fail" in step) { w.fail(step.fail === true ? "the model refused the request" : step.fail); return 1; }
      else if ("hang" in step) await hang();
      else if ("conversation" in step) w.text(`conversation ${session}: turn ${turns()}`);
      else if ("refuse" in step) { w.refuse(step.refuse); return 1; }
      else if ("die" in step) { if (step.die !== true) process.stderr.write(step.die + "\n"); return 3; }
    }
    return null;
  };
  return run;
}

export async function main(engine: Engine, dir: string, args: string[]): Promise<number> {
  const script: Script = existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {};
  // A login's status, as each engine's own prints it: Claude Code's as JSON (Claude Code docs, CLI reference, `claude
  // auth status`), Codex's as one line that names how it is logged in.
  const status = (engine === "claude-code" && args.join(" ") === "auth status") || (engine === "codex" && args.join(" ") === "login status");
  if (status) writeFileSync(join(dir, "calls", `${Date.now()}-${process.pid}-status.json`), JSON.stringify({ engine, args, ...sealed(dir, process.env), stdin: "", cwd: process.cwd(), config: null }));
  if (engine === "claude-code" && args.join(" ") === "auth status") {
    // Claude Code 2.1.332's object, in its order: the folders it uses come before the account's `email`, null when it
    // names none (published package @anthropic-ai/claude-code-linux-x64 2.1.332, the `auth status` command).
    if (script.statusDelay) await Bun.sleep(script.statusDelay);
    const config = process.env.CLAUDE_CONFIG_DIR ?? "";
    process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", analyticsDisabled: false, projectsDirectory: script.projectsDirectory ?? join(config, "projects"),
      configDirectory: config, loginExpiresAt: null, email: script.account ?? null, orgId: null, orgName: null, subscriptionType: "max", storedClaudeAiLogin: true }, null, 2) + "\n");
    return 0;
  }
  if (engine === "codex" && args.join(" ") === "login status") { process.stderr.write("Logged in using ChatGPT\n"); return 0; }
  // Each engine's own sign-out (Claude Code's `auth logout`, Codex's `logout`): the login it keeps in its home goes.
  if ((engine === "claude-code" && args.join(" ") === "auth logout") || (engine === "codex" && args.join(" ") === "logout")) {
    writeFileSync(join(dir, "calls", `${Date.now()}-${process.pid}-logout.json`), JSON.stringify({ engine, args, ...sealed(dir, process.env), stdin: "", cwd: process.cwd(), config: null }));
    const home = (engine === "codex" ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR) ?? "";
    for (const f of engine === "codex" ? ["auth.json"] : [".credentials.json", KEYCHAIN]) if (home) rmSync(join(home, f), { force: true });
    return 0;
  }
  const loginSpec = LOGIN_ARGS[engine];
  if (loginSpec && loginSpec.sub.every((a, i) => args[i] === a)) return await login(engine, dir, args, script);
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-v" || args[0] === "-V")) {
    if (script.versionFails?.includes(engine)) return 1;
    process.stdout.write((script.version?.[engine] ?? VERSIONS[engine]) + "\n");
    return 0;
  }
  // OpenCode's own lookup of a conversation: its data when it has it, else an error (2.1.4, handlers/session/export.ts).
  if (engine === "opencode" && args[0] === "session") {
    // Its declared flags only (ServerParams and --sanitize): anything else is refused as OpenCode's parser would.
    if (!["export", "delete"].includes(args[1] ?? "") || !args[2] || args.slice(3).some((a) => a !== "--standalone" && a !== "--sanitize")) { process.stderr.write("error: unknown option\n"); return 2; }
    if (script.lookupHangs) { writeFileSync(script.lookupHangs, String(process.pid)); await hang(); }
    if (args[1] === "delete") { rmSync(join(sessionsDir(engine, dir), `${args[2]}.json`), { force: true }); return 0; }
    const have = existsSync(join(sessionsDir(engine, dir), `${args[2]}.json`));
    if (have) { process.stdout.write(JSON.stringify({ info: { id: args[2] }, messages: existsSync(join(sessionsDir(engine, dir), `${args[2]}.export`)) ? JSON.parse(readFileSync(join(sessionsDir(engine, dir), `${args[2]}.export`), "utf8")) : [] }) + "\n"); return 0; }
    process.stderr.write(`Session not found: ${args[2]}\n`);
    return 1;
  }
  // Kept running (EN33): Claude Code's streaming input, Codex's app server, OpenCode's ACP server.
  if (SESSION_SUB[engine] ? args[0] === SESSION_SUB[engine] : args.includes("--input-format")) return await keptRunning(engine, dir, args);
  const parsed = parse(engine, args);
  if ("problem" in parsed) { process.stderr.write(parsed.problem + "\n"); return 2; }
  if (engine === "claude-code") claudeEffort(parsed, script.claudeEfforts);
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string"));
  const stdin = engine === "opencode" ? "" : await Bun.stdin.text();
  const cwd = resolve(process.cwd());
  const got = engine === "claude-code" ? readClaude(parsed, env, cwd) : engine === "codex" ? readCodex(parsed, env, cwd) : readOpenCode(parsed, env, cwd);
  // Record both the engine and its group leader; a test ends only the group it started.
  const call: Call = { engine, args, ...sealed(dir, env), stdin, cwd, config: got.config, pid: process.pid, group: processGroup() };
  writeFileSync(join(dir, "calls", `${Date.now()}-${process.pid}.json`), JSON.stringify(call));
  if (script.startTree) await groupTree(script.startTree, env.HOME!);
  // A conversation it was told to go on with must be one it has, in its own home; a new one gets an ID of its own.
  // OpenCode makes a missing one anew under the ID it was given (its help: `--session`, "or to create if it does not exist").
  const asked = resumed(engine, parsed);
  const dir2 = sessionsDir(engine, dir);
  const file = (id: string) => join(dir2, `${id}.json`);
  const has = (id: string) => existsSync(file(id)) && (engine === "opencode" || inHome(engine, env, id));
  if (engine === "opencode" && asked && existsSync(join(dir2, `${asked}.cwd`))) {
    const first = readFileSync(join(dir2, `${asked}.cwd`), "utf8");
    if (!existsSync(first)) {
      process.stdout.write(JSON.stringify({ type: "error", sessionID: "", error: { type: "unknown", message: `Location not found: ${first}` } }) + "\n");
      return 1;
    }
  }
  if (asked !== null && engine !== "opencode" && !has(asked)) { process.stderr.write(`No conversation found with session ID: ${asked}\n`); return 1; }
  const session = asked ?? newSession(engine);
  const prompt = engine === "opencode" ? parsed.rest.at(-1) ?? "" : stdin;
  const turns: string[] = asked !== null && has(asked) ? JSON.parse(readFileSync(file(asked), "utf8")) : [];
  turns.push(prompt);
  mkdirSync(dir2, { recursive: true });
  writeFileSync(file(session), JSON.stringify(turns));
  // OpenCode keeps a conversation's folder, the one it was made in, where `run` makes it (2.1.4 acp/service.ts reads it back).
  if (engine === "opencode" && !existsSync(join(dir2, `${session}.cwd`))) writeFileSync(join(dir2, `${session}.cwd`), cwd);
  if (engine !== "opencode" && !inHome(engine, env, session)) {
    const at = homeFile(engine, env, cwd, session);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, "");
  }
  const costFile = join(dir2, `${session}.cost`);
  const cost = script.costTotal ?? (script.cost === undefined ? undefined : script.cost + (engine === "claude-code" && existsSync(costFile) ? Number(readFileSync(costFile, "utf8")) : 0));
  if (engine === "claude-code" && cost !== undefined) writeFileSync(costFile, String(cost));
  const w = writer(engine, engine === "claude-code" ? script.model ?? got.model : got.model, session, script.tokens, cost, script.cacheCreation, script.resultCosts);
  const steps = script.cases?.find((c) => prompt.includes(c.when))?.steps ?? script.steps;
  // An engine that hangs before its first line is one that did not start in time.
  if (steps?.[0] && "hang" in steps[0]) await hang();
  if (steps?.[0] && "silent" in steps[0]) return 0;
  w.begin();
  if (engine === "claude-code" && script.taskNotification) {
    process.stdout.write(JSON.stringify({ type: "system", subtype: "task_notification", session_id: session, status: "stopped" }) + "\n");
    process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", num_turns: 0, session_id: session, origin: { kind: "task-notification" }, usage: { input_tokens: 0, output_tokens: 0 } }) + "\n");
  }
  if (got.noLogin) { w.fail(NO_LOGIN[engine]!, true); return 1; }
  for (const info of script.rateLimits ?? []) w.limits(info);
  if (engine === "codex" && script.codexLimits) rollout(env, session, script.codexLimits, script.codexAt);
  const run = runner({ engine, w, got, env, cwd, session, turns: () => turns.length });
  const code = await run(steps ?? [{ text: `answered on ${got.model}` }]);
  if (code !== null) return code;
  w.end(script.tokens ?? { input: 10, output: 5, cached: 2 });
  if (script.lingers) await hang();
  return 0;
}

// ---- Kept running (EN33): each engine's documented long-lived mode ----

/** The subcommand each engine's long-lived mode is, where it has one: Claude Code's is its headless start with streaming input. */
const SESSION_SUB: Partial<Record<Engine, string>> = { codex: "app-server", opencode: "acp" };

/**
 * The flags each long-lived mode takes, from the pinned source (help/ holds only the headless commands): Codex
 * rust-v0.163.0 cli/src/main.rs AppServerCommand (`--listen`, `--stdio`, `--strict-config`,
 * `--analytics-default-enabled`) and the root's global `-c`, `--enable`, `--disable`; OpenCode 2.1.4's `acp`
 * (`--login`, `--no-login`, its completions) and its global `--log-level`, `--print-logs`.
 */
const SESSION_FLAGS: Partial<Record<Engine, Record<string, Arity>>> = {
  codex: { "--listen": "one", "--stdio": "none", "--strict-config": "none", "--analytics-default-enabled": "none", "-c": "one", "--config": "one", "--enable": "one", "--disable": "one" },
  opencode: { "--login": "none", "--no-login": "none", "--log-level": "one", "--print-logs": "none" },
};

/** A long-lived mode's arguments read against its flags: Claude Code's through its saved help, which must name streaming input. */
function parseSession(engine: Engine, args: string[]): Parsed | { problem: string } {
  if (engine === "claude-code") {
    const p = parse(engine, args);
    if ("problem" in p) return p;
    return one(p, "--input-format") === "stream-json" ? p : { problem: "error: streaming input needs --input-format stream-json" };
  }
  const known = SESSION_FLAGS[engine]!;
  const out: Parsed = { flags: new Map(), rest: [] };
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    const arity = known[a];
    if (!arity) return { problem: `error: unexpected argument '${a}' found` };
    const name = a === "-c" ? "--config" : a;
    const values = out.flags.get(name) ?? [];
    if (arity === "one") { if (i + 1 >= args.length) return { problem: `error: a value is required for '${a}'` }; values.push(args[++i]!); }
    out.flags.set(name, values);
  }
  if (engine === "codex" && (out.flags.get("--listen")?.at(-1) ?? "stdio://") !== "stdio://" && !out.flags.has("--stdio")) return { problem: "error: only stdio here" };
  return out;
}

/**
 * Codex's app server and OpenCode's ACP server write each turn as notifications and a turn's end; the steps a turn runs
 * write through these, the same steps a per-message turn runs. Codex: `turn/started`, `item/started` and
 * `item/completed`, `turn/plan/updated`, `thread/tokenUsage/updated` with the thread's running totals, `turn/completed`
 * (rust-v0.163.0 app-server-protocol v2). OpenCode: `session/update`s, a message in more than one `agent_message_chunk`,
 * and the `session/prompt` response with its stop reason and usage, or an error (2.1.4 acp/translate.ts, turn.ts).
 */
function rpcWriter(engine: "codex" | "opencode", session: string, turnId: string, promptId: unknown, totals: { input: number; output: number; cached: number }): Writer {
  const out = (e: unknown) => process.stdout.write(JSON.stringify(e) + "\n");
  const note = (method: string, params: Record<string, unknown>) => out({ method, params });
  let n = 0;
  let used: number | null = null;
  const codexItem = (method: string, item: Record<string, unknown>) => note(method, { item, threadId: session, turnId, [method.endsWith("started") ? "startedAtMs" : "completedAtMs"]: Date.now() });
  const update = (u: Record<string, unknown>) => note("session/update", { sessionId: session, update: u });
  const w: Writer = {
    lastTool: () => "",
    begin() { if (engine === "codex") note("turn/started", { threadId: session, turn: { id: turnId, items: [], status: "inProgress", error: null } }); },
    text(text: string, splitAt?: number) {
      if (engine === "codex") codexItem("item/completed", { type: "agentMessage", id: `item_${n++}`, text });
      else {
        // One message in two deltas, as OpenCode streams it.
        const id = `msg_${n++}`;
        const cut = splitAt ?? Math.ceil(text.length / 2);
        for (const piece of [text.slice(0, cut), text.slice(cut)]) if (piece) update({ sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "text", text: piece } });
      }
    },
    parts(parts: string[], late?: { part: number; text: string }) { w.text(parts.map((p, i) => (i === late?.part ? p + late.text : p)).join("\n\n")); },
    reads(t) { used = t.input + t.cached; },
    rest() {},
    tool(name: string, input: Record<string, unknown> = {}, finishes = true) {
      if (engine === "opencode") {
        // As its input starts, with none yet; then the input it runs on as it is called, and once more as it ends
        // (2.1.4 acp/translate.ts `session.tool.input.started`, `session.tool.called`, `session.tool.success`).
        const id = `call_${n++}`;
        update({ sessionUpdate: "tool_call", toolCallId: id, name, title: name, kind: "other", status: "pending", rawInput: ["shell", "bash", "Bash"].includes(name) ? { cwd: process.cwd() } : {} });
        update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", kind: "other", title: name, rawInput: input });
        // Its completion carries what it gave back, not what it was given (acp/tool.ts at v2.1.4, completedToolUpdate).
        if (finishes) update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", kind: "other", title: name, rawOutput: {} });
        return;
      }
      if (name === "update_plan") { note("turn/plan/updated", { threadId: session, turnId, explanation: null, plan: [{ step: String(input.step ?? "a step"), status: "pending" }] }); return; }
      const [, server, tool] = name.split("__");
      const item = name === "shell" ? { type: "commandExecution", command: String(input.command ?? "true"), cwd: "/", status: "inProgress", commandActions: [] }
        : name === "edit" ? { type: "fileChange", changes: typeof input.path === "string" ? [{ path: input.path, kind: "update", diff: "" }] : [], status: "inProgress" }
        : name.startsWith("mcp__") ? { type: "mcpToolCall", server, tool, arguments: input, status: "inProgress" } : { type: "webSearch", query: String(input.query ?? "") };
      const id = `item_${n++}`;
      codexItem("item/started", { id, ...item });
      if (finishes) codexItem("item/completed", { id, ...item, status: "completed", ...(name === "shell" ? { aggregatedOutput: String(input.output ?? ""), exitCode: 0 } : {}) });
    },
    end(tokens: { input: number; output: number; cached: number; thought?: number; written?: number }) {
      if (engine === "codex") {
        totals.input += tokens.input; totals.output += tokens.output; totals.cached += tokens.cached;
        const b = (t: typeof tokens) => ({ totalTokens: t.input + t.output, inputTokens: t.input, cachedInputTokens: t.cached, cacheWriteInputTokens: 0, outputTokens: t.output, reasoningOutputTokens: 0 });
        note("thread/tokenUsage/updated", { threadId: session, turnId, tokenUsage: { total: b(totals), last: b(tokens), modelContextWindow: null } });
        note("turn/completed", { threadId: session, turn: { id: turnId, items: [], status: "completed", error: null } });
      } else {
        // The size of the conversation as its last request read it, before the prompt's answer (2.1.4 acp/turn.ts settle).
        update({ sessionUpdate: "usage_update", used: used ?? tokens.input + tokens.output, size: 200_000, cost: { amount: 0, currency: "USD" } });
        out({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn", usage: { inputTokens: tokens.input, outputTokens: tokens.output, totalTokens: tokens.input + tokens.output + tokens.cached + (tokens.thought ?? 0) + (tokens.written ?? 0), cachedReadTokens: tokens.cached, ...(tokens.thought === undefined ? {} : { thoughtTokens: tokens.thought }), ...(tokens.written === undefined ? {} : { cachedWriteTokens: tokens.written }) } } });
      }
    },
    fail(message: string) {
      if (engine === "codex") {
        note("error", { error: { message, codexErrorInfo: null }, willRetry: false, threadId: session, turnId });
        note("turn/completed", { threadId: session, turn: { id: turnId, items: [], status: "failed", error: { message, codexErrorInfo: null } } });
      } else out({ jsonrpc: "2.0", id: promptId, error: { code: -32603, message, data: { service: "session", errorName: "UnknownError" } } });
    },
    refuse(r: Extract<Step, { refuse: unknown }>["refuse"]) {
      if (engine === "codex") w.fail(r.codex ?? "");
      else {
        const e = r.opencode;
        // A failure OpenCode tries again is reported whole as each retry is scheduled; its prompt's answer names only its
        // type, its status and body left out (2.1.4 acp/translate.ts `session.retry.scheduled` and failure; ai/src/
        // provider-error.ts isRetryable: a rate limit, a provider's own failure, a transport failure, an unknown one).
        if (e && ["provider.rate-limit", "provider.internal", "provider.transport", "provider.unknown"].includes(e.type)) {
          const error = { type: e.type, message: e.message, ...(e.status === undefined ? {} : { status: e.status }), ...(e.body === undefined ? {} : { response: { body: e.body } }) };
          update({ sessionUpdate: "session_info_update", _meta: { "opencode/retry": { attempt: 2, nextRetryAt: new Date().toISOString(), error } } });
        }
        out({ jsonrpc: "2.0", id: promptId, error: e?.type === "provider.auth" ? { code: -32000, message: "provider authentication required", data: {} } : { code: -32603, message: e?.message ?? "", data: { service: "session", errorName: e?.type ?? "unknown" } } });
      }
    },
    limits() {},
  };
  return w;
}

/** OpenCode's config options as it answers them: the session's model, `provider/model`, and its effort (acp/config-option.ts). */
const opencodeOptions = (setup: { model: string; effort: string }, said?: string, efforts?: string[]) => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: said ?? setup.model, options: [] },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: setup.effort, options: (efforts ?? ["default", "low", "high"]).map((value) => ({ value, name: value })) },
];

/**
 * One kept-running start: it records itself once, then takes message after message on its input, each a turn run from
 * the script as it is at that turn's start, until its input closes or it is killed. Each message it took is recorded
 * beside the start, so a test sees one process answer several.
 */
async function keptRunning(engine: Engine, dir: string, args: string[]): Promise<number> {
  const parsed = parseSession(engine, args);
  if ("problem" in parsed) { process.stderr.write(parsed.problem + "\n"); return 2; }
  const claudeRuns = engine === "claude-code" ? claudeEffort(parsed, (existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) as Script : {}).claudeEfforts) : "";
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string"));
  const cwd = resolve(process.cwd());
  const store = sessionsDir(engine, dir);
  mkdirSync(store, { recursive: true });
  mkdirSync(join(dir, "turns"), { recursive: true });
  const file = (id: string) => join(store, `${id}.json`);
  const known = (id: string) => existsSync(file(id)) && (engine === "opencode" || inHome(engine, env, id));
  const readScript = (): Script => (existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {});
  let conversation: string | null = engine === "claude-code" ? one(parsed, "--resume") ?? null : null;
  if (conversation !== null && !known(conversation)) { process.stderr.write(`No conversation found with session ID: ${conversation}\n`); return 1; }
  let got = engine === "claude-code" ? readClaude(parsed, env, cwd) : null;
  // Claude Code started for one message reads it on the same input, so its start is recorded with it as that input.
  const single = engine === "claude-code" && env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS === "1";
  const started: Call = { engine, args, ...sealed(dir, env), stdin: "", cwd, config: got?.config ?? null, pid: process.pid, group: processGroup(), ...(single ? {} : { session: true as const }) };
  // Written whole under its name, so a test that reads the starts while this one starts never reads half of it.
  const at = join(dir, "calls", `${Date.now()}-${process.pid}.json`);
  const recorded = () => { writeFileSync(`${at}.tmp`, JSON.stringify(started)); renameSync(`${at}.tmp`, at); };
  if (!single) recorded();
  if (readScript().startTree) await groupTree(readScript().startTree!, env.HOME!);
  if (readScript().diesAtStart) return 0;
  const totals = { input: 0, output: 0, cached: 0 };
  // Claude Code's result carries the running cost of the whole process ("Track costs in streaming input mode").
  let spent = conversation && existsSync(join(store, `${conversation}.cost`)) ? Number(readFileSync(join(store, `${conversation}.cost`), "utf8")) : 0;
  // The model and effort the conversation runs on, as the engine keeps them with it: Codex's thread metadata, OpenCode's
  // session model and variant. Each turn records them.
  let setup: { model: string; effort: string } = { model: "", effort: "" };
  const setupFile = (id: string) => join(store, `${id}.setup.json`);
  const keep = (id: string) => writeFileSync(setupFile(id), JSON.stringify(setup));
  const kept = (id: string): typeof setup | null => (existsSync(setupFile(id)) ? JSON.parse(readFileSync(setupFile(id), "utf8")) : null);
  // The MCP servers it was given, each started at its first call and kept for its life, as an engine keeps them.
  const servers = new Map<string, Kept>();
  const call = async (name: string, s: Server, tool: string, args: Record<string, unknown>): Promise<string> => {
    let k = servers.get(name);
    if (!k) { k = new Kept(s, env); servers.set(name, k); }
    appendFileSync(join(dir, "turns", `${process.pid}-mcp.jsonl`), JSON.stringify({ server: name, pid: k.child.pid }) + "\n");
    return await k.call(tool, args);
  };
  /** Opens a conversation: the one named, which must be known, or a new one; the home file the Hub looks for is written. */
  const begin = (id: string | null): string => {
    const s = id ?? newSession(engine);
    if (!existsSync(file(s))) writeFileSync(file(s), "[]");
    if (engine !== "opencode" && !inHome(engine, env, s)) { const at = homeFile(engine, env, cwd, s); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, ""); }
    return s;
  };
  /** What came on its input and is not read yet, and what the turn running now read while it ran. */
  const waiting: Record<string, any>[] = [];
  let joined: string[] = [];
  /**
   * Claude Code reads what waits on its input once a tool has ended, writes each message back under its ID, and answers
   * it with the turn's one result; one no tool ended after is a turn of its own (2.1.332 and 2.1.358, watched with a second message
   * written during a command and during the last words). Codex adds a steered one at once (0.179.0).
   */
  const toolEnded = () => {
    if (engine === "claude-code") for (const m of waiting.splice(0)) {
      const text = String(m.message?.content ?? "");
      joined.push(text);
      if (args.includes("--replay-user-messages")) process.stdout.write(JSON.stringify({ type: "user", message: { role: "user", content: text }, session_id: conversation, parent_tool_use_id: null, uuid: m.uuid, isReplay: true }) + "\n");
    }
  };
  /** One message as one turn, on the conversation it goes on with. */
  const turn = async (prompt: string, w: (s: string, model: string) => Writer): Promise<number | null> => {
    const script = readScript();
    const s = conversation ??= begin(null);
    joined = [];
    // App-server uses the same rollout recorder as exec; quota readers observe its file between turns.
    if (engine === "codex" && script.codexLimits) rollout(env, s, script.codexLimits, script.codexAt);
    const turns: string[] = JSON.parse(readFileSync(file(s), "utf8"));
    turns.push(prompt);
    writeFileSync(file(s), JSON.stringify(turns));
    appendFileSync(join(dir, "turns", `${process.pid}.jsonl`), JSON.stringify(prompt) + "\n");
    const model = engine === "claude-code" ? script.model ?? got!.model : got!.model;
    appendFileSync(join(dir, "turns", `${process.pid}-setup.jsonl`), JSON.stringify(engine === "claude-code" ? { model, effort: claudeRuns } : setup) + "\n");
    const out = w(s, model);
    if (engine === "opencode") {
      const refuse = out.refuse;
      out.refuse = (cause) => {
        const e = cause.opencode;
        if (e) writeFileSync(join(store, `${s}.export`), JSON.stringify([{ type: "idle", outcome: "failed", error: { type: e.type, message: e.message, ...(e.status === undefined ? {} : { status: e.status }), ...(e.body === undefined ? {} : { response: { body: e.body } }) } }]));
        refuse(cause);
      };
    }
    if (script.steps?.[0] && "hang" in script.steps[0]) await hang();
    if (single && script.steps?.[0] && "silent" in script.steps[0]) return 3;
    if (!(engine === "claude-code" && script.initOnce)) out.begin();
    if (got!.noLogin) { out.fail(NO_LOGIN[engine]!, true); return null; }
    for (const info of script.rateLimits ?? []) out.limits(info);
    if (engine === "codex" && script.codexLimits) rollout(env, s, script.codexLimits, script.codexAt);
    const steps = script.cases?.find((c) => prompt.includes(c.when))?.steps ?? script.steps;
    const code = await runner({ engine, w: out, got: got!, env, cwd, session: s, turns: () => turns.length, call, between: { toolEnded, joined: () => joined } })(steps ?? [{ text: `answered on ${got!.model}` }]);
    // A step that ends a per-message run's process ends this turn; only `die` ends the process.
    if (code === 3) return code;
    if (code === null) out.end(script.tokens ?? { input: 10, output: 5, cached: 2 });
    return null;
  };
  if (engine === "claude-code" && readScript().initOnce) {
    conversation ??= begin(null);
    process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: conversation, model: got!.model }) + "\n");
  }
  const reply = (id: unknown, result: unknown) => process.stdout.write(JSON.stringify({ id, result }) + "\n");
  const update = (sessionId: unknown, u: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } }) + "\n");
  const refuse = (id: unknown, message: string) => process.stdout.write(JSON.stringify({ id, error: { code: -32602, message } }) + "\n");
  let n = 0;
  let running: string | null = null;
  /** Its input, read as it comes: what is written while a turn runs waits here, and a Codex steer is answered at once. */
  const lines = async function* (): AsyncGenerator<Record<string, any>> {
    let more = () => {};
    let closed = false;
    void (async () => {
      let buffer = "";
      const decoder = new TextDecoder();
      for await (const chunk of Bun.stdin.stream()) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf("\n")) >= 0) {
          const m = JSON.parse(buffer.slice(0, cut)) as Record<string, any>;
          buffer = buffer.slice(cut + 1);
          if (m.method !== "turn/steer") waiting.push(m);
          else if (running !== null && m.params.expectedTurnId === running) { joined.push(m.params.input[0].text); reply(m.id, { turnId: running }); }
          else refuse(m.id, "no active turn to steer");
        }
        more();
      }
      closed = true;
      more();
    })();
    for (;;) {
      while (waiting.length) yield waiting.shift()!;
      if (closed) return;
      await new Promise<void>((resolve) => { more = resolve; });
    }
  };
  for await (const m of lines()) {
    let code: number | null = null;
    if (engine === "claude-code") {
      if (m.type !== "user") continue;
      if (single && !started.stdin) { started.stdin = String(m.message?.content ?? ""); recorded(); }
      code = await turn(String(m.message?.content ?? ""), (s, model) => {
        const c = readScript().cost;
        if (c !== undefined) { spent = readScript().costTotal ?? spent + c; writeFileSync(join(store, `${s}.cost`), String(spent)); }
        return writer(engine, model, s, single ? readScript().tokens : undefined, c === undefined ? undefined : spent, readScript().cacheCreation, readScript().resultCosts);
      });
    } else if (engine === "codex") {
      const p = m.params ?? {};
      if (m.method === "initialize" && readScript().openHangs) continue;
      const after = m.method === "initialize" ? readScript().openAfter : undefined;
      for (let i = 0; after && i < 600 && !existsSync(after); i++) await Bun.sleep(50);
      if (m.method === "initialize") reply(m.id, { userAgent: "codex_cli_rs/0.163.0", codexHome: env.CODEX_HOME, platformFamily: "unix", platformOs: "macos" });
      else if (m.method === "thread/start" || m.method === "thread/resume") {
        if (readScript().openFails) { refuse(m.id, readScript().openFails!); continue; }
        if (m.method === "thread/resume" && !(typeof p.path === "string" ? existsSync(p.path) && p.path.includes(`-${p.threadId}.jsonl`) : known(String(p.threadId)))) { refuse(m.id, `no rollout found for thread id ${p.threadId}`); continue; }
        conversation = begin(m.method === "thread/resume" ? String(p.threadId) : null);
        const sandbox = typeof p.sandbox === "string" ? ["--sandbox", p.sandbox] : [];
        got = readCodex({ flags: new Map([...parsed.flags, ...(sandbox.length ? [["--sandbox", [sandbox[1]!]] as [string, string[]]] : [])]), rest: [] }, env, typeof p.cwd === "string" ? p.cwd : cwd);
        started.config = got.config;
        // A resumed thread goes on with the model, provider and effort it was made with unless the request names any
        // of them, which then all come from the request and the process's configuration (rust-v0.163.0 app-server
        // thread_processor.rs, merge_persisted_resume_metadata and has_model_resume_override).
        const c = got.config as Record<string, any>;
        const asked = p.model !== undefined || p.modelProvider !== undefined || p.config?.model !== undefined || p.config?.model_reasoning_effort !== undefined;
        const fresh = { model: String(p.model ?? p.config?.model ?? c.model ?? ""), effort: String(p.config?.model_reasoning_effort ?? c.model_reasoning_effort ?? "") };
        setup = m.method === "thread/resume" && !asked ? kept(conversation) ?? fresh : fresh;
        keep(conversation);
        got = { ...got, model: setup.model };
        writeFileSync(join(dir, "turns", `${process.pid}-${m.method.replace("/", "-")}.json`), JSON.stringify(p));
        reply(m.id, { thread: { id: conversation, status: { type: "idle" }, cwd: p.cwd ?? cwd }, model: readScript().model ?? setup.model, modelProvider: p.modelProvider ?? c.model_provider ?? "openai", cwd: p.cwd ?? cwd, reasoningEffort: setup.effort });
      } else if (m.method === "turn/start") {
        const turnId = `turn_${n++}`;
        reply(m.id, { turn: { id: turnId, items: [], status: "inProgress", error: null } });
        const text = (p.input ?? []).filter((i: any) => i.type === "text").map((i: any) => i.text).join("\n");
        running = turnId;
        code = await turn(text, (s) => rpcWriter("codex", s, turnId, null, totals));
        running = null;
      }
    } else {
      const p = m.params ?? {};
      if (m.method === "initialize" && readScript().openHangs) continue;
      if (m.method === "initialize" && readScript().lookupHangs) { writeFileSync(readScript().lookupHangs!, String(process.pid)); await hang(); }
      if (m.method === "initialize") reply(m.id, { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] });
      else if (m.method === "session/new" || m.method === "session/resume") {
        const lookup = readScript().lookupHangs;
        if (m.method === "session/resume" && lookup) { writeFileSync(lookup, String(process.pid)); await hang(); }

        if (readScript().openFails) { refuse(m.id, readScript().openFails!); continue; }
        if (m.method === "session/resume" && !known(String(p.sessionId))) { refuse(m.id, `session not found: ${p.sessionId}`); continue; }
        // OpenCode holds a conversation to the folder it was made in, and resumes it only there (2.1.4 acp/service.ts
        // getSession; acp/error.ts SessionDirectoryMismatchError's words).
        const made = join(store, `${p.sessionId}.cwd`);
        if (m.method === "session/resume" && existsSync(made) && readFileSync(made, "utf8") !== resolve(String(p.cwd))) { refuse(m.id, `session ${p.sessionId} does not belong to cwd: ${p.cwd}`); continue; }
        conversation = begin(m.method === "session/resume" ? String(p.sessionId) : null);
        if (m.method === "session/new") writeFileSync(join(store, `${conversation}.cwd`), resolve(String(p.cwd)));
        // A new session runs on the configured model at its default effort; a resumed one on the model and effort it
        // last ran (2.1.4 acp/sessions.ts attach, from `session.model`).
        const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}") as { model?: string };
        setup = m.method === "session/resume" ? kept(conversation) ?? { model: config.model ?? "", effort: "default" } : { model: config.model ?? "", effort: "default" };
        keep(conversation);
        const options = { configOptions: opencodeOptions(setup, readScript().model, readScript().efforts) };
        reply(m.id, m.method === "session/new" ? { sessionId: conversation, ...options } : options);
        // Outside any turn, as 2.1.4 announces a session's commands and its changed options (acp/sessions.ts attach:
        // `available_commands_update`, `config_option_update`).
        update(conversation, { sessionUpdate: "available_commands_update", availableCommands: [] });
      } else if (m.method === "session/set_config_option") {
        const hangs = readScript().configHangs;
        if (hangs) { writeFileSync(hangs, ""); continue; }
        if (String(p.sessionId) !== conversation) { refuse(m.id, `session not found: ${p.sessionId}`); continue; }
        // Another model drops the effort chosen for the one before; the same model keeps it (acp/config-option.ts
        // requireModel); an effort is the model's variant, "default" included (resolveChange). Kept with the session.
        if (p.configId === "model" && String(p.value).endsWith(readScript().unavailableModel ?? "\0")) { refuse(m.id, "Invalid model"); continue; }
        if (p.configId === "effort" && readScript().efforts && !readScript().efforts!.includes(String(p.value))) { refuse(m.id, `Invalid effort: ${p.value}`); continue; }
        if (p.configId === "model") setup = { model: String(p.value), effort: String(p.value) === setup.model ? setup.effort : "default" };
        else if (p.configId === "effort") setup = { ...setup, effort: String(p.value) };
        else { refuse(m.id, `unknown config option: ${p.configId}`); continue; }
        keep(conversation);
        reply(m.id, { configOptions: opencodeOptions(setup, readScript().model, readScript().efforts) });
        update(conversation, { sessionUpdate: "config_option_update", configOptions: opencodeOptions(setup, readScript().model, readScript().efforts) });
      } else if (m.method === "session/prompt") {
        got = readOpenCode({ flags: new Map([["--model", [`${setup.model}${setup.effort === "default" ? "" : `#${setup.effort}`}`]]]), rest: [] }, env, cwd);
        // 2.1.4 connects configured MCP servers asynchronously. The registry refresh trails connection.
        // Run the actual local readiness plugin against those independently observable states.
        const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}");
        const since = Date.now();
        let promptHook: (() => Promise<void>) | undefined;
        for (const entry of config.plugin ?? []) {
          if (!Array.isArray(entry)) continue;
          const file = openCodePluginEntry(entry[0]);
          if (!file || !readFileSync(file, "utf8").includes(opencodeReady.toString())) continue;
          const plugin = { setup: opencodeReady };
          const wait = readScript().readyWaitMs;
          await plugin.setup({ options: wait === undefined ? entry[1] : { ...entry[1], waitMs: wait },
            mcp: { list: async () => ({ data: Object.keys(got!.mcp).map((name) => ({ name, status: { status: readScript().mcpStates?.[name] ?? (Date.now() - since >= 50 ? "connected" : "pending") } })) }) },
            tool: { list: async () => Date.now() - since >= 100 ? Object.keys(got!.mcp).map((namespace) => ({ options: { namespace } })) : [] },
            session: { hook: async (_name: string, fn: () => Promise<void>) => { promptHook = fn; } },
          });
        }
        // A hook that throws fails the prompt before it is admitted, and the process goes on. ACP answers any failure
        // that is not its own with "Internal service failure" and the error's name, no service (2.1.4: the request
        // wrapper's last catch, acp/error.ts zzd then lka, `ACPServiceFailureError` as `internalError`).
        try { await promptHook?.(); } catch (e) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Internal error: Internal service failure", data: { errorName: (e as Error).name } } }) + "\n");
          continue;
        }
        if (Date.now() - since < 100) got.tools = got.tools.filter((name) => !name.startsWith("mcp__"));
        started.config = got.config;
        writeFileSync(`${at}.tmp`, JSON.stringify(started));
        renameSync(`${at}.tmp`, at);
        const text = (p.prompt ?? []).filter((i: any) => i.type === "text").map((i: any) => i.text).join("\n");
        code = await turn(text, (s) => rpcWriter("opencode", s, "", m.id, totals));
      }
    }
    if (code !== null) return code;
  }
  return 0;
}

if (import.meta.main) {
  // Started through a fake engine's first line: the program's own path comes first, then its arguments.
  const [started, ...args] = process.argv.slice(2);
  const program = resolve(started!);
  const engine = (Object.keys(PROGRAMS) as Engine[]).find((e) => PROGRAMS[e] === basename(program))!;
  main(engine, readFileSync(join(dirname(program), FAKE_DIR), "utf8"), args).then((code) => process.exit(code));
}

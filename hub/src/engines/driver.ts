import { serviceBun } from "../service-bun.ts";
import { engineProgram } from "./installed.ts";
import { spawnEngine } from "./processes.ts";
export { endGroup, killGroup, groupGone } from "./process-tree.ts";
import { redact, secretText } from "../secrets/redact.ts";
import type { SQL } from "bun";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import type { Clock } from "../clock.ts";
import { vaultPath, type Home } from "../home.ts";
import { coreCommand, type Machine } from "../prerequisites.ts";
import { BUN_SEALED } from "../bun-run.ts";
import { priceAt, type ListedModel } from "./openrouter.ts";
import { providerOf, turnCost, turnTokens } from "../logins/cost.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { ENGINE_NAMES, modelFor, presetId, type Engine, type Preset, type Price } from "./presets.ts";
import { recorder, reportCleaner } from "./record.ts";
import { engineVersionOn } from "./efforts.ts";
import { bootId } from "../machine.ts";
import { ranAs } from "../chat/jobs.ts";
import { CORE_MS, coreEnv } from "../zone/core.ts";
import { timeLimit } from "../sync/git.ts";
import { readValue, secretLock, secretRevision } from "../secrets/store.ts";
import { HubError } from "../errors.ts";

// The engine driver (seam 3): one turn of one engine, prompt in, events out. The Hub starts the engine's own program
// headless, with an argument array and an environment built from nothing, and reads the engine's own JSON event stream;
// it never runs a model loop of its own (EN31). Each engine is a Driver; runTurn drives all three the same way (EN01).

/** One server an engine is handed: a program it starts over stdio, or an address it reaches (EN11). */
export interface McpEntry { name: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string }

/** What a driver is given to start its engine for one turn. */
export interface Launch {
  /** The temporary directory owned and removed by this turn or kept session. */
  tmp?: string;
  /** The engine's own home for this login, inside the Hub's home: its login and its conversations (LG01). */
  engineHome: string;
  home: Home;
  preset: Preset;
  /** The model the turn runs: the preset's, or one it offers that the chat picked (EN26). */
  model: string;
  prompt: string;
  /** Its process serves many turns, not this one alone. */
  kept?: boolean;
  mcp: McpEntry[];
  /** The name of the environment variable the key travels in, for a preset that pays with a key; null on a plan (EN02 EN18). */
  keyVariable: string | null;
  /** The engine's own conversation to go on with, by its session ID; null starts a new one (H3's decision 4). */
  session: string | null;
  /**
   * A turn that changes nothing, as Fix with an agent's plan before its yes (SR21): every tool off by the engine's own
   * documented flags, no MCP server, so it can only read what its prompt hands it and answer.
   */
  readOnly?: boolean;
}

export interface Started {
  args: string[];
  /** The engine's own variables: where its home is and its switches, never a key's value. */
  env: Record<string, string>;
  /** What the engine reads on its input, when the prompt is not an argument. */
  stdin?: string;
  /** The MCP servers and the permission rules these arguments start it with (BD37): a rule with no tool allows it. */
  servers: string[];
  permissions: PermissionRule[];
}

export interface PermissionRule { tool: string | null; rule: string }

export type TurnEvent =
  /**
   * A text the engine wrote. Texts of one `message` make one answer, part by part; one with an `ordinal` is the rest
   * of that message's text part at that place, added to it. A text with no message is an answer of its own.
   */
  | { kind: "text"; text: string; message?: string; ordinal?: number }
  /** A tool the engine ran, with what it was given as the engine wrote it (the command, the file, the search), when it says. */
  | { kind: "tool"; name: string; input?: Record<string, unknown>; id?: string }
  /** A tool the engine started has ended, by the engine's own ID of it: what tells a running command from a silent model (SR05). */
  | { kind: "toolEnd"; id?: string }
  /** The engine read a message its person sent while it worked, by the Hub's ID of it: from here on it is in this turn (MS34). */
  | { kind: "took"; message: number }
  | { kind: "model"; model: string }
  | { kind: "efforts"; provider: string; model: string; efforts: string[] }
  /** The engine's own ID of the conversation the turn ran in, which the next turn resumes. */
  | { kind: "session"; id: string }
  /** `context` is the conversation's size as the engine counts it, from its own usage fields; null when it says none. */
  | { kind: "tokens"; input: number | null; output: number | null; cached: number | null; context: number | null }
  /**
   * The turn's end; a failed one carries the engine's own error, when it gives one, and `toolsDown` when the Hub's or
   * Core's own tools did not start, so the prompt never reached the model.
   */
  | { kind: "end"; ok: boolean; text?: string; error?: string; toolsDown?: true }
  /** What the turn cost as the engine reports it, in dollars at API prices (LG19). */
  | { kind: "cost"; usd: number; cumulative?: boolean }
  /** Why the engine's provider refused the turn, from the engine's documented error output (LG08 LG16 LG28 LG40). */
  | { kind: "refused"; as: Refusal }
  /** One plan window as the engine reported it: percent used where it says, and when it resets (LG14). */
  | { kind: "window"; window: Window };

/**
 * Whether an engine's error is macOS's for a keychain that is locked: the Security framework's
 * errSecInteractionNotAllowed (-25308, "User interaction is not allowed."), which a locked login keychain gives a
 * program that may not ask, or its own "keychain is locked" (Security framework, Result Codes). Its login is not gone:
 * only unlocking that Mac helps (SR16).
 */
export const keychainLocked = (said: string): boolean => /User interaction is not allowed|errSecInteractionNotAllowed|-25308|keychain (is|was) locked/i.test(said);

/** A refused login, a used-up plan, a key with no credit, or a provider that failed. */
export type Refusal = "login" | "plan" | "credit" | "provider";

/**
 * A plan window by its own name as the engine reports it (Claude's `five_hour`, `seven_day`, `seven_day_opus`,
 * `seven_day_sonnet`; Codex's by its length), its percent used where known, its reset, whether it refused the turn,
 * when the engine reported it where it says, and whether the engine reported that it has no such window.
 */
export interface Window { name: string; used: number | null; resets: Date | null; rejected: boolean; at?: Date; absent?: boolean }

export interface Driver {
  /** A request/response transport when the command's JSON output omits turn usage or tool starts. */
  conversation?(): import("./session.ts").SessionDriver;
  engine: Engine;
  /** The engine's program, found on the machine's PATH. */
  program: string;
  /** The variable a key reaches this engine in, when its preset pays with one. */
  keyVariable: string;
  start(l: Launch): Started;
  /** What one line of the engine's JSON stream says. */
  read(event: Record<string, unknown>): TurnEvent[];
  /** Whether its stream names each tool as it starts, before it runs: a turn the Hub cut is then known up to the cut (CT09). */
  startsReported: boolean;
  /** Why its provider refused a turn, from the words it ended with, its error stream's included, where it documents them. */
  refusal?(said: string): Refusal | null;
  /**
   * For an engine that runs on another effort than the one it was started with and says so only on its error stream:
   * the efforts it names when it ignores `effort`, the one the run was started with, read as its refusal of it (EN25);
   * null while it has said nothing of that effort.
   */
  effortIgnored?(said: string, effort: string): string[] | null;
  /** What the engine's exit says, for an engine whose stream has no end of its own. */
  exited?(code: number): TurnEvent[];
  /** The environment `--version` runs in: the engine's home pointed into an empty folder, so nothing of a person's is read. */
  versionEnv(dir: string): Record<string, string>;
  /**
   * Whether the engine still has one of its conversations, asked before a turn goes on with it, through the engine's
   * own record of it: an engine that makes a missing one anew would otherwise go on in an empty conversation (CT18).
   * `run` runs the engine's program for it as the turn's own process, which a stop and the deadline end (PC30).
   */
  has(l: { program: string; env: Record<string, string>; engineHome: string; cwd: string; run(args: string[]): Promise<number> }, session: string): Promise<boolean>;
  /** Erases one of its saved conversations in one of its homes; what it could not erase, as a person reads it (CH23 CH25). */
  erase(engineHome: string, session: string, run?: (args: string[]) => Promise<number>): Line[] | Promise<Line[]>;
}

export interface TurnResult {
  presetId: string;
  engine: Engine;
  /** The model the Hub asked for. */
  model: string;
  /** The model the engine said it ran, from its own output; null when its output format does not carry one. */
  reported: string | null;
  text: string;
  tools: string[];
  tokens: { input: number | null; output: number | null; cached: number | null };
  /** The conversation's size the engine last reported in the turn, or null (CH45). */
  context: number | null;
  /**
   * `stopped`: a person pressed Stop and the Hub ended the engine's process (PC30). `no-session`: the engine no longer
   * has the conversation the turn was to go on with, so nothing was handed to it (CT18).
   */
  ended: "answered" | "failed" | "not-started" | "timeout" | "closed" | "stopped" | "no-session";
  /** The process launch failed before the engine could receive input; its message may be sent again (CT02). */
  launchFailed?: true;
  /** Why it did not answer, in the catalog's words; raw engine diagnostics stay in its event log. */
  reason: Line | string | null;
  turn: string | null;
  /** The conversation the turn ran in, as the engine named it; null when it named none. */
  session: string | null;
  /** The cost the engine reported, or null (LG19). */
  cost: number | null;
  /** An engine's session total, kept apart from the turn's own cost. */
  costTotal?: number;
  /** Why a turn that did not answer was refused, read from the engine's own error; null for any other end. */
  refused: Refusal | null;
  /** The plan windows the engine reported during the turn. */
  windows: Window[];
  /** In-memory credential revision used by this run, never written to its records. */
  keyRevision?: string;
  /** The engine version its process was started on, as this machine's check last read it: its list and refusal are that version's (EN25). */
  engineVersion?: string;
  capabilities?: { provider: string; model: string; efforts: string[] };
}

export interface TurnDeps {
  home: Home;
  /** Where this machine's programs are: the engines are looked for on its PATH only, and its home is the engine's HOME. */
  programs: Machine;
  sql: SQL;
  clock: Clock;
  /** The Hub's own program, which an engine starts as the Hub's MCP server. */
  hub: { bun: string; cli: string };
  /** The folder each turn's own folder is made in, outside the Hub's home. */
  work: string;
  /** This boot of the machine, which a turn's record keeps (CT17); tests give their own. */
  boot?: () => Promise<string>;
  /** The machine the turns run on, whose engine version their effort lists and refusals belong to (EN25 EN21). */
  machine?: string;
  /** The models OpenRouter lists, with their prices; without it, or a model in it, the settings' price counts (LG22). */
  models?: () => Promise<ListedModel[]>;
}

export interface TurnInput {
  preset: Preset;
  /** A model the preset offers that the chat picked; the preset's own otherwise. */
  model?: string;
  prompt: string;
  /** The person the chat is theirs, whose own MCP servers it gets. */
  person: string;
  /** That person's vault, which Core's MCP server serves. */
  vault: string;
  /** The login the engine runs on: the household's unless a person has their own (LG02). */
  login?: string;
  /** Home holding the conversation when its paying login changes. */
  sessionLogin?: string;
  /** How long the engine has to say anything before the turn ends, on the Hub's clock. */
  startWithinMs?: number;
  /** The engine's conversation this turn goes on with; none starts a fresh one. */
  session?: string | null;
  /**
   * The folder that conversation was made in, by its name in the work folder: a kept-running session resumes it there,
   * as an engine resumes a conversation only where it was made (SL07).
   */
  folder?: string;
  /** The chat the turn answers in, which the Hub's own MCP server is told so its tools act there (AP21). */
  chat?: number;
  /** The person whose message the turn answers, who alone can answer a question it asks; none for background work (AP04). */
  asker?: number;
  /** Aborted when a person stops the turn: the engine's process and everything it started end at once (PC30). */
  signal?: AbortSignal;
  /**
   * Given, once the engine has its prompt, the way to hand it one more message while it works (MS34): false when it
   * takes none now. Never called for an engine that takes none during a turn.
   */
  adds?: (add: Add) => void;
  /** The message the turn answers, whose answer a file the agent sends goes out with (VN26). */
  message?: number;
  /** A handover's turn, which its record says, so it never counts as the chat's answer (BD29). */
  handover?: boolean;
  /** A harvest has Core's vault tools and Ask for sharing approvals, no person's authenticated tools (SZ09 X43). */
  harvest?: boolean;
  /** The row of `turn_records` this turn's events are stored in as they arrive, for a chat's message (CT04 CT09). */
  record?: number;
  /**
   * The chat a turn reads for without answering in it, as the image reader does (VN20): its record and its folder carry
   * the chat, so a delete finds them (CH23), and like a handover's it is never the chat's answer; its MCP server is told
   * no chat, so it has no chat tool.
   */
  readsFor?: number;
  /** The message a reader's turn works for without answering it: only its chart numbers follow that message (GF18). */
  readsMessage?: number;
  /**
   * The worker this turn is (WK01): its chat names its folder and its record, and its MCP servers are told the worker,
   * never the chat, so the Hub's own server gives it only what a worker has and the person's tools act only for the
   * person whose turn started it (WK11 WK19 X43).
   */
  worker?: number;
  /** A turn handed no MCP server at all, so no tool of it writes a vault, as the sync's merge of a note (SY24). */
  bare?: boolean;
  /** A turn with no tool at all, built in or MCP, that changes nothing (SR21): see `Launch.readOnly`. */
  readOnly?: boolean;
  /** The job the turn runs as, which records the engine's process as it starts, so its machine measures it (SL27). */
  job?: number;
}

/** Hands a running turn one more message, by the Hub's ID of it. */
export type Add = (message: number, prompt: string) => boolean;

/** The login a turn runs on when it names none: one that serves every person (LG02). */
export const HOUSEHOLD_LOGIN = "household";

/**
 * An engine's own home for one login: kept on this machine and never copied (LG01). A login's name is one plain word,
 * so no setting can lead it out of the Hub's home or into another login's.
 */
export function engineHome(home: Home, engine: Engine, login: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(login)) throw new Error(`${JSON.stringify(login)} is no login's name [login-name]`);
  return join(home.engines, engine, login);
}

/** The file in a turn's or a session's folder where its Core server tells each write that touched the shared zone (SZ17). */
export const RECEIPTS = "core-receipts.jsonl";

/**
 * The MCP servers every chat gets, on every engine, in this order (EN11 EN13): the Hub's own, Core's on the person's
 * vault, then the person's own servers from the settings. A list that cannot be made whole is refused, never shortened.
 */
export function mcpFor(deps: Pick<TurnDeps, "home" | "programs" | "hub">, input: Pick<TurnInput, "person" | "vault" | "chat" | "asker" | "message" | "readsFor" | "worker" | "harvest">, folder?: string, kept = false, coreEnv?: Record<string, string>): McpEntry[] | { refused: Line } {
  const { person, vault, chat, asker, worker } = input;
  const turn = folder === undefined ? undefined : { message: input.message, folder };
  const core = coreCommand(deps.programs, deps.hub.bun);
  if (!core) return { refused: line("turnNoCore") };
  const read = readSettings(deps.home.settings);
  if (read.problem) return { refused: read.problem };
  const hubChat = input.harvest ? input.readsFor : chat;
  const list: McpEntry[] = [
    { name: "hub", command: deps.hub.bun, args: [...BUN_SEALED, deps.hub.cli, "mcp", "--home", deps.home.root, ...(worker !== undefined ? ["--worker", String(worker)] : hubChat === undefined ? [] : ["--chat", String(hubChat)]), ...(asker === undefined || worker !== undefined ? [] : ["--person", String(asker)]),
      ...(input.harvest ? ["--harvest"] : []),
      // The message the turn answers, where Send a file stores a file (VN26).
      ...(turn?.message === undefined || worker !== undefined ? [] : ["--message", String(turn.message)]),
      // A kept-running chat's server lives as long as its session, through many turns and askers: it reads the turn's
      // message and asker from the store on each call, and is told only the session's own folder (EN33 X43).
      ...(kept && turn ? ["--kept"] : []),
      // The engine's own folder, on every chat launch, an approved fix's included: it names the one turn each call of
      // this engine belongs to, whatever else runs in the chat (X43), and where Send a file finds what the agent made.
      ...(turn === undefined || worker !== undefined ? [] : ["--folder", turn.folder])],
      // The engine starts this server with an environment built from nothing, so the database port a test lane names
      // (DATABASE_PORT) is handed on here, or the server would look for the cluster's socket under another port.
      ...(process.env.IMPRNT_HUB_TEST_PORT ? { env: { IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT } } : {}) },
    // Core tells each write of the turn in the turn's own folder, for its line (SZ17). It saves shared notes, so it runs
    // as Core's CLI does for the zone: in the environment of a vault whose repositories the Hub goes into, git's
    // settings the Hub's protected ones (SZ08 H11b). A worker's and a chat's go through the gate, so a removal or an
    // answer that needs the person's yes waits for their press where the model's yes is no person's word: in a worker,
    // and in every chat turn but one on the chat's own person's own message, also in a session kept running through
    // many turns (WK34 AM08 EN33 X43).
    // The gate starts Core in its own environment, so Core's is the gate's.
    coreEntry(deps, core, vault, folder, worker, chat, coreEnv, input.harvest),
  ];
  if (input.harvest) return list;
  const people = read.agents.people;
  // The image reader reads a photo for a chat and was started by no person's message of its own, so it gets none of
  // the person's own servers (X43 VN20).
  const own = input.readsFor === undefined && Object.hasOwn(people, person) ? people[person]?.mcp ?? {} : {};
  for (const [name, s] of Object.entries(own)) {
    if ("url" in s && s.login) list.push(toolProxy(deps, person, name, chat, worker, folder));
    else if ("url" in s) list.push({ name, url: s.url });
    else list.push({ name, command: s.command, ...(s.args ? { args: s.args } : {}), ...(s.env ? { env: s.env } : {}) });
  }
  return list;
}

/**
 * A person's tool that signs in or takes a key, as a chat gets it: the Hub's proxy, named for the tool, which alone
 * reads its address, login or key, and lets them act only in the person's own turns (LG29 LG33 X43). It is told only
 * the person, the chat and its engine's folder: the turn of that engine a call belongs to it reads from the store on
 * each call.
 */
function toolProxy(deps: Pick<TurnDeps, "home" | "hub">, person: string, name: string, chat?: number, worker?: number, folder?: string): McpEntry {
  return {
    name, command: deps.hub.bun,
    args: [...BUN_SEALED, deps.hub.cli, "tool", "--home", deps.home.root, "--name", name, "--person", person,
      ...(worker !== undefined ? ["--worker", String(worker)] : chat === undefined ? [] : ["--chat", String(chat), ...(folder === undefined ? [] : ["--folder", folder])])],
    // As the Hub's own server: the test lane's database port, and the fakes' switch that lets a test's tool listen on
    // the machine itself, reach the proxy through the engine's environment built from nothing.
    ...(process.env.IMPRNT_HUB_TEST_PORT || process.env.IMPRNT_HUB_FAKES === "1"
      ? { env: { ...(process.env.IMPRNT_HUB_TEST_PORT ? { IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT } : {}), ...(process.env.IMPRNT_HUB_FAKES === "1" ? { IMPRNT_HUB_FAKES: "1" } : {}) } } : {}),
  };
}

/** Core's server for a chat: Core itself, or the gate in front of it for a worker or a chat, with its receipts and environment. */
function coreEntry(deps: Pick<TurnDeps, "home" | "hub">, core: string[], vault: string, folder: string | undefined, worker: number | undefined, chat: number | undefined, coreEnv: Record<string, string> | undefined, harvest = false): McpEntry {
  const args = [...core.slice(1), "mcp", "--vault", vault, ...(folder === undefined ? [] : ["--receipts", join(folder, RECEIPTS)])];
  if (!harvest && worker === undefined && chat === undefined) return { name: "imprnt", command: core[0]!, args, ...(coreEnv ? { env: coreEnv } : {}) };
  const port: Record<string, string> = process.env.IMPRNT_HUB_TEST_PORT ? { IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT } : {};
  const env: Record<string, string> = { ...(coreEnv ?? {}), ...port };
  // A chat's gate is told its engine's folder, which names the turn it serves on each call (X43).
  const of = harvest ? ["--harvest"] : worker !== undefined ? ["--worker", String(worker)] : ["--chat", String(chat), ...(folder === undefined ? [] : ["--folder", folder])];
  return { name: "imprnt", command: deps.hub.bun, args: [...BUN_SEALED, deps.hub.cli, "core", "--home", deps.home.root, ...of, "--", core[0]!, ...args],
    ...(Object.keys(env).length ? { env } : {}) };
}

/** What an engine says when it does not take a thing: the thing named first, or the refusal first. */
const refused = (thing: string) => new RegExp(`\\b(${thing})\\b[^\\n]{0,60}\\b(unavailable|unsupported|not supported|does not exist|not found|unknown)\\b|\\b(unavailable|unsupported|invalid|unknown) (reasoning )?(${thing})\\b`, "i");
const NOT_LOGGED_IN = /not logged in|please run \/login|\b401\b|unauthori[sz]ed/i;
const EFFORT_REFUSED = refused("effort|variant");
const MODEL_REFUSED = refused("model|provider");

/**
 * A refused credential is a login refusal, whether it is a key or a plan login (SE19 LG08). A key has no plan window,
 * and a plan has no credit balance of its own.
 */
function refusalOn(preset: Preset, as: Refusal | null): Refusal | null {
  if (as === null) return null;
  if (preset.pays === "key") return as === "plan" ? "provider" : as;
  return as === "credit" ? "provider" : as;
}

/** A provider's explanation is a quoted value in a catalog line, never its raw response (X03 X18 SE04). */
export function reasonFrom(preset: Preset, said: string, model = preset.model): Line | string {
  if (keychainLocked(said)) return line("turnKeychainLocked");
  if (NOT_LOGGED_IN.test(said)) return preset.pays === "key" ? line("turnKeyRefused") : line("turnNotLoggedIn", { program: line(ENGINE_NAMES[preset.engine]) });
  if (EFFORT_REFUSED.test(said)) return line("turnEffort", { effort: preset.effort, model });
  if (MODEL_REFUSED.test(said)) return line("whyModel");
  const reason = providerReason(said);
  return reason ? line("turnProviderReason", { reason }) : line("turnProviderFailed");
}

/** Keep one short sentence, excluding request dumps, links, paths and credential-shaped values. */
function providerReason(said: string): string {
  const first = said.split(/[\r\n]/, 1)[0]!.split(/[{\[]|\b(?:request(?: body| payload| headers)?|response body|payload|headers|curl)\s*[:=]/i, 1)[0]!;
  const redacted = redact(first).split(/[.!?](?:\s|$)/, 1)[0]!;
  // An internal location diagnostic is not a provider explanation a person can act on.
  if (/(?:^|\s)(?:[A-Za-z]:[\\/]|[~/])\S/.test(redacted)) return "";
  const clean = redacted
    .replace(/\b(?:api[_-]?key|token|secret|password|passwd|pwd|auth)[\w-]*\s*[=:]\s*""/gi, "")
    .replace(/[\x00-\x1f\x7f`"“”]/g, "")
    .replace(/\s+/g, " ").trim().split(/[.!?](?:\s|$)/, 1)[0]!
    .replace(/[\s:;,!.?]+$/, "");
  return clean.length <= 160 ? clean : clean.slice(0, 157).replace(/\s+\S*$/, "") + "…";
}

const empty = (): TurnResult["tokens"] => ({ input: null, output: null, cached: null });

/**
 * The driver's one assembly of a turn's events into its result: live as the engine reports them, and from a turn's
 * stored record after a restart, so an answer written down before a cut is the same answer either way (CT01).
 */
export function assembly(result: TurnResult) {
  let end: Extract<TurnEvent, { kind: "end" }> | null = null;
  let parts: string[] = [];
  const messages = new Map<string, string[]>();
  return {
    take(e: TurnEvent) {
      if (e.kind === "text") {
        // The answer is the newest message the engine wrote, whole. A text of a message already begun adds to that
        // message, which may be an earlier one: OpenCode sends the rest of each message of the turn at its end.
        const known = e.message === undefined ? undefined : messages.get(e.message);
        const p = known ?? [];
        if (!known) { parts = p; if (e.message !== undefined) messages.set(e.message, p); }
        if (e.ordinal !== undefined && e.ordinal < p.length) p[e.ordinal] += e.text;
        else p.push(e.text);
      }
      else if (e.kind === "tool") result.tools.push(e.name);
      else if (e.kind === "model") result.reported = e.model;
      else if (e.kind === "efforts") result.capabilities = e;
      else if (e.kind === "session") result.session ??= e.id;
      else if (e.kind === "tokens") {
        const t = result.tokens;
        const add = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);
        result.tokens = { input: add(t.input, e.input), output: add(t.output, e.output), cached: add(t.cached, e.cached) };
        // The conversation's size is the last one reported: each step's request reads the whole conversation so far.
        result.context = e.context ?? result.context;
      } else if (e.kind === "cost") { if (e.cumulative) result.costTotal = e.usd; else result.cost = e.usd; }
      else if (e.kind === "end") end ??= e;
    },
    get end() { return end; },
    /** An answer the engine ended with: its end's text, else its newest message, parts as paragraphs. Nothing is taken out of it: it is what the person asked for (SE04). */
    answer(): string | null { return end?.ok ? end.text ?? parts.join("\n\n") : null; },
  };
}

/** A turn's result as its stored events give it: answered when they hold the engine's answer (CT01). */
export function replayed(events: TurnEvent[], r: Pick<TurnResult, "presetId" | "engine" | "model">): TurnResult {
  const result: TurnResult = { ...r, reported: null, text: "", tools: [], tokens: empty(), context: null, ended: "closed", reason: null, turn: null, session: null, cost: null, refused: null, windows: [] };
  const a = assembly(result);
  for (const e of events) a.take(e);
  const answer = a.answer();
  if (answer !== null) { result.ended = "answered"; result.text = answer; }
  return result;
}

/** What the turn owns while it runs, given back in one place however it ends. */
interface Owned { launch?: { stop(): void; forgotten: Promise<void> }; tmp?: string }

/**
 * Starts one turn of the preset's engine and reads it to its end; records the turn with its preset ID (EN05). However
 * the turn ends, its engine is stopped, its deadline cleared and its temp folder removed; an error the Hub did not
 * expect is recorded with the turn, then thrown.
 */
export async function runTurn(deps: TurnDeps, input: TurnInput, driver: Driver, onEvent?: (e: TurnEvent) => void, onFolder?: (dir: string) => void, onReported?: (event: Record<string, unknown>) => void): Promise<TurnResult> {
  if (driver.conversation) return (await import("./session.ts")).runOnce(deps, input, driver.conversation(), onEvent, onFolder, onReported);
  const { preset } = input;
  const model = modelFor(preset, input.model);
  const result = newResult(preset, model, input.model);
  result.engineVersion = await engineVersionOn(deps.sql, deps.machine, preset.engine);
  const own: Owned = {};
  let failure: { error: unknown } | null = null;
  try {
    await drive(deps, input, driver, model, result, own, onEvent, onFolder, onReported);
  } catch (error) {
    failure = { error };
    if (own.launch) result.ended = "failed";
    result.reason = line("turnUnexpected");
  } finally {
    if (own.launch) { own.launch.stop(); await own.launch.forgotten; }
    if (own.tmp) rmSync(own.tmp, { recursive: true, force: true });
  }
  await turnDone(deps, input, result);
  if (failure) throw failure.error;
  return result;
}

/** A turn's result as it starts: nothing heard yet, on the model asked for. */
export function newResult(preset: Preset, model: string | null, asked?: string): TurnResult {
  return { presetId: presetId(preset), engine: preset.engine, model: model ?? asked ?? preset.model, reported: null, text: "", tools: [], tokens: empty(), context: null, ended: "not-started", reason: null, turn: null, session: null, cost: null, refused: null, windows: [] };
}

/** Records a turn that ended, whichever way it ran: its tokens, its cost and the session it ran in (EN05 LG19 CH23). */
export async function turnDone(deps: TurnDeps, input: TurnInput, result: TurnResult): Promise<void> {
  // The session it ran in is kept with it, a failed or stopped turn's too, so a delete finds every one (CH23).
  const at = deps.clock.now();
  const record = { ...result, session: result.session ?? input.session ?? null };
  if (result.cost === null && result.costTotal !== undefined) {
    const before = record.session ? (await deps.sql`select run_cost from turns where engine = ${result.engine} and session = ${record.session} and run_cost is not null order by id desc limit 1`)[0]?.run_cost : null;
    // Older output has only the total. A decreasing counter without a per-result cost cannot tell us the spend.
    const delta = result.costTotal - Number(before ?? 0);
    result.cost = record.cost = delta >= 0 ? delta : null;
  }
  // A turn's tokens are its own, worked out once: Codex reports its session's running total, kept beside them (LG19).
  const usage = await turnTokens(deps.sql, record);
  const prices = readSettings(deps.home.settings).agents.prices;
  const live = input.preset.pays === "key" && deps.models ? priceAt((await deps.models()).find((m) => m.id === result.model || m.id === `${input.preset.provider}/${result.model}`), at) : null;
  const { cost, price } = turnCost(live ? [{ ...live, model: result.model }] : prices, { ...record, tokens: usage.tokens }, at);
  // The version its process was started on: a kept session outlives a check that reads a newer one.
  const version = result.engineVersion ?? await engineVersionOn(deps.sql, deps.machine, input.preset.engine);
  await recordTurn(deps.sql, at, { ...record, tokens: usage.tokens }, input.chat ?? input.readsFor, input.preset.pays, input.handover || input.readsFor !== undefined, { cost, price, provider: providerOf(input.preset), run: usage.run, worker: input.worker ?? null, version, message: input.message ?? input.readsMessage ?? null });
}

/**
 * What a preset needs on this machine before its engine starts: the engine's program, and for a preset that pays with
 * a key, that key. The one check a turn makes before a start, which a setup change uses to see whether a setup can run
 * (EN20 EN22).
 */
export function startable(deps: Pick<TurnDeps, "home" | "programs">, preset: Preset, driver: Pick<Driver, "program">): { program: string; key: string | null } | { refused: Line } {
  const program = engineProgram(deps.home, deps.programs, preset.engine);
  if (!program) return { refused: line("turnNoProgram", { program: line(ENGINE_NAMES[preset.engine]) }) };
  if (preset.pays !== "key") return { program, key: null };
  // Read from the secret store at each start, so the next start after a change uses the new value (SE09 SE14).
  const key = readValue(deps.home, `keys/${preset.key!}`)?.trim() ?? "";
  return key ? { program, key } : { refused: line("turnKeyMissing", { key: preset.key! }) };
}

/** Read a credential and its revision under the same lock as replacement (MS25). */
export async function credentialStart(deps: TurnDeps, preset: Preset, driver: Pick<Driver, "program">) {
  if (preset.pays !== "key") return startable(deps, preset, driver);
  return await deps.sql.begin(async (tx) => {
    const name = `keys/${preset.key!}`;
    await secretLock(tx, name);
    const ready = startable(deps, preset, driver);
    return { ...ready, keyRevision: await secretRevision(tx, deps.home, name) };
  });
}

async function drive(deps: TurnDeps, input: TurnInput, driver: Driver, model: string | null, result: TurnResult, own: Owned, onEvent?: (e: TurnEvent) => void, onFolder?: (dir: string) => void, onReported?: (event: Record<string, unknown>) => void): Promise<void> {
  const { preset } = input;
  // A model the preset does not offer is never swapped for another: the Hub picks no model by itself (EN26).
  if (model === null) { result.reason = line("whyModel"); return; }
  // The launch boundary arms cancellation when it starts the group, before PID registration or a handshake waits.
  const ready = preset.pays === "key" ? await credentialStart(deps, preset, driver) : startable(deps, preset, driver);
  result.keyRevision = "keyRevision" in ready ? ready.keyRevision : undefined;
  if ("refused" in ready) { result.reason = ready.refused; return; }
  const { program, key } = ready;
  // Named for its chat first, so a delete erases the chat's turn folders and no other's (CH23); named before the engine
  // starts, so the Hub's MCP server is told it: Send a file finds what the agent made there (VN26).
  const turn = join(deps.work, `${input.chat ?? input.readsFor ?? "x"}-${deps.clock.now().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}`);
  const checking = coreServerEnv(deps, input);
  const coreAt = checking && await checking;
  // A Stop pressed meanwhile ends the lookups too, which then say they ran out of time: it is the Stop that ended them (PC30).
  if (input.signal?.aborted) { result.ended = "stopped"; result.reason = line("turnStopped"); return; }
  if (coreAt && "refused" in coreAt) { result.reason = coreAt.refused; return; }
  const started = startOf(deps, input, driver, model, key === null ? null : driver.keyVariable, turn, false, coreAt);
  if ("refused" in started) { result.reason = started.refused; return; }

  mkdirSync(turn, { recursive: true, mode: 0o700 });
  chmodSync(turn, 0o700);
  result.turn = turn;
  // Named as soon as it is made, so a caller removes it however the turn ends, a throw included, and kept in the
  // turn's record, so a recovery removes it once the turn is shown gone, when the Hub died with it.
  onFolder?.(turn);
  const record = recorder(deps.sql, input.record, deps.boot ?? bootId);
  if (record) await record.folder(basename(turn));
  own.tmp = join(turn, "tmp");
  mkdirSync(own.tmp);
  mkdirSync(engineHome(deps.home, preset.engine, input.login ?? HOUSEHOLD_LOGIN), { recursive: true, mode: 0o700 });
  let refused: Refusal | null = null;
  // Built from nothing: no variable of the Hub's own process (a provider key, another engine's home) reaches the
  // engine. A key reaches it as one variable, only for a preset that pays with one (EN02 EN18).
  const env: Record<string, string> = {
    PATH: deps.programs.path, HOME: deps.programs.home, TMPDIR: own.tmp, LANG: "C.UTF-8",
    ...started.env,
    ...(key === null ? {} : { [driver.keyVariable]: key }),
  };
  const home = engineHome(deps.home, preset.engine, input.login ?? HOUSEHOLD_LOGIN);
  // A conversation to go on with that the engine no longer has is never handed anything: the turn waits (CT18). A
  // lookup the engine's program makes is the turn's own process: in a group of its own, ended with it by a stop or
  // by the deadline, and never left behind (PC30).
  if (input.session) {
    let late = false;
    const run = async (args: string[]): Promise<number> => {
      const launched = await spawnEngine(deps, input, [program, ...args], { cwd: turn, env, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
        { signal: input.signal, deadline: { clock: deps.clock, ms: input.startWithinMs ?? 120_000 } });
      const { child, forgotten: reaped } = launched;
      own.launch = launched;
      await launched.registered;
      // Recorded as the engine's group is, so a recovery after a hard stop keeps the turn's job and folder until it is gone.
      await record?.lookup(child.pid);
      try { return await launched.exited; } finally {
        late = launched.timedOut;
        launched.stop();
        await reaped;
        own.launch = undefined;
      }
    };
    const has = await driver.has({ program, env, engineHome: home, cwd: turn, run }, input.session);
    // A lookup ended by a stop or by its deadline says nothing of the conversation.
    if (input.signal?.aborted) { result.ended = "stopped"; result.reason = line("turnStopped"); return; }
    if (late) { result.ended = "timeout"; result.reason = line("turnTimeout"); return; }
    if (!has) { result.ended = "no-session"; result.reason = line("cutWhyUnknown"); return; }
  }
  // From here the engine may have its input: the prompt goes with its start, as an argument or on its input (CT02).
  if (record) await record.handing();
  // A group of its own, so a stop ends the engine and every command it started with it (PC30).
  let launched;
  let heard = false;
  try {
    launched = await spawnEngine(deps, input, [program, ...started.args], {
      cwd: turn, env, stdin: started.stdin === undefined ? "ignore" : new Blob([started.stdin]), stdout: "pipe", stderr: "pipe",
    }, { signal: input.signal, deadline: { clock: deps.clock, ms: input.startWithinMs ?? 120_000, needed: () => !heard } });
    own.launch = launched;
    await launched.registered;
  } catch (e) {
    // A process that never started never got its input: the one sure sign the message may go again (CT02).
    if (record && (!own.launch || (e as { code?: string })?.code === "ENGINE_EXEC_FAILED")) await record.notStarted();
    if (launched?.stopped) { result.ended = "stopped"; result.reason = line("turnStopped"); return; }
    if (launched?.timedOut) { result.ended = "timeout"; result.reason = line("turnTimeout"); return; }
    if ((e as { code?: string })?.code === "ENGINE_EXEC_FAILED") { result.launchFailed = true; result.reason = line("turnUnexpected"); return; }
    if (launched && (e as { code?: string })?.code === "ENGINE_START_UNCERTAIN") {
      // Registration has reaped this group; keep its identity so recovery can prove it gone,
      // while retaining that its input may have reached the engine.
      await record?.lookup(launched.child.pid);
      result.ended = "failed"; result.reason = line("turnUnexpected"); return;
    }
    throw e;
  }
  const { child } = launched;
  // Its process group, once its deadline runs: whether it may still run is judged by it after a restart (CT17).
  if (record) await record.started(child.pid);
  if (input.job !== undefined) await ranAs(deps.sql, input.job, child.pid);
  // Read as it comes: an engine that says it ignores the effort is ended at once, before it works on another (EN25).
  let errors = "";
  let ignored: string[] | null = null;
  const stderr = (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of child.stderr) {
        errors += decoder.decode(chunk, { stream: true });
        if (ignored === null && (ignored = driver.effortIgnored?.(errors, preset.effort) ?? null) !== null) launched.stop();
      }
    } catch { /* its end says the rest */ }
  })();
  const seen = assembly(result);
  const take = (e: TurnEvent) => {
    onEvent?.(e);
    if (e.kind === "refused") refused ??= e.as;
    // A reading with no time of its own is as of when it came, so a long turn's early reading never passes for a later one (LG16).
    else if (e.kind === "window") result.windows.push(e.window.at ? e.window : { ...e.window, at: deps.clock.now() });
    else seen.take(e);
  };
  const report = reportCleaner();
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = child.stdout.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    heard = true;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n")) >= 0) {
      const text = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (!text.startsWith("{")) continue;
      let event: unknown;
      try { event = JSON.parse(text); } catch { continue; }
      if (!event || typeof event !== "object" || Array.isArray(event)) continue;
      // Every event as the engine reported it, those no step is read from included (PC17), then the steps read from it.
      const events = driver.read(event as Record<string, unknown>);
      onReported?.(report(events, event as Record<string, unknown>));
      // Stored before the Hub acts on it, so a turn cut off later is judged by every step it took (CT04 CT09).
      await record?.events(events);
      for (const e of events) take(e);
    }
  }
  const code = await child.exited;
  const last = driver.exited?.(code) ?? [];
  await record?.events(last);
  await record?.done(launched.stopped && driver.startsReported);
  for (const e of last) take(e);
  // The last lines the engine wrote on its error stream: its own words when its JSON stream says nothing of why.
  await stderr;
  // A last line with no line end is whole once the stream ended.
  if (ignored === null && errors) ignored = driver.effortIgnored?.(`${errors}\n`, preset.effort) ?? null;
  const said = errors.trim().split("\n").slice(-3).join("\n").trim();
  concluded(result, preset, seen, { stopped: launched.stopped, timedOut: launched.timedOut, said, refused, refusal: driver.refusal, ignored });
}

/**
 * How a turn ended, from what it assembled and how its engine stopped: the one judgement of every turn, per message
 * or of a kept-running session (EN33).
 */
export function concluded(result: TurnResult, preset: Preset, seen: ReturnType<typeof assembly>, how: { stopped: boolean; timedOut: boolean; said: string; refused: Refusal | null; refusal?: (said: string) => Refusal | null; ignored?: string[] | null }): void {
  const { stopped, timedOut, said, refused } = how;
  // An engine that ran on another effort than its setup names refused that effort, whatever it answered: its answer is
  // not the setup's, and the efforts it named are its list for the model (EN25).
  if (how.ignored) {
    result.ended = "failed";
    result.text = "";
    result.reason = line("turnEffort", { effort: preset.effort, model: result.model });
    if (how.ignored.length) result.capabilities = { provider: preset.provider, model: result.model, efforts: how.ignored };
    return;
  }
  const answer = seen.answer();
  // An answer the engine wrote before a stop came is the answer: the model is not asked again (CT01).
  if (answer !== null) { result.ended = "answered"; result.text = answer; }
  else if (stopped) { result.ended = "stopped"; result.reason = line("turnStopped"); }
  else if (timedOut) { result.ended = "timeout"; result.reason = line("turnTimeout"); }
  else if (seen.end === null) { result.ended = "closed"; result.reason = said ? reasonFrom(preset, said, result.model) : line("turnClosed"); }
  else {
    // A failed turn's words are the engine's own error, never an answer to post.
    result.ended = "failed";
    const why = seen.end.error || said;
    result.reason = seen.end.toolsDown ? line("turnMcpNotReady") : why ? reasonFrom(preset, why, result.model) : line("turnClosed");
  }
  const words = [seen.end?.error, said].filter(Boolean).join("\n");
  if (result.ended === "failed" || result.ended === "closed") result.refused = refusalOn(preset, refused ?? how.refusal?.(words) ?? (NOT_LOGGED_IN.test(words) ? "login" : null));
  if (result.refused === "login" && preset.pays === "key") result.reason = line("turnKeyRefused");
}

/**
 * Every turn's record: its preset ID first, the engine and model it ran on, its tokens, how it ended and why (EN05), the
 * session it ran in (CH23), whether it wrote a handover (BD29), and the message it answered, whose move to the backups
 * starts its chart retention (GF18).
 */
export async function recordTurn(sql: SQL, at: Date, r: TurnResult, chat: number | null = null, pays: string | null = null, handover = false, priced: { cost: number | null; provider: string | null; price?: Price | null; run?: TurnResult["tokens"] | null; worker?: number | null; version?: string; message?: number | null } = { cost: null, provider: null }): Promise<void> {
  const version = priced.version ?? "";
  // Its cost, the price it used and who paid it are written with it, once (LG19): null is no price recorded.
  if (r.capabilities) {
    const c = r.capabilities;
    // The latest response of the version that ran replaces its old choices, including variants its catalog no longer
    // lists; the driver includes the current session's accepted effort (EN25).
    await sql`insert into model_efforts (engine, version, provider, model, efforts) values (${r.engine}, ${version}, ${c.provider}, ${c.model}, ${JSON.stringify(c.efforts)}::text::jsonb)
      on conflict (engine, version, provider, model) do update set efforts = excluded.efforts`;
  }
  const run = priced.run ?? null;
  const price = priced.price ?? null;
  await sql`insert into turns (at, preset_id, engine, model, reported_model, input_tokens, output_tokens, cached_tokens, ended, reason, chat, pays, session, handover, cost, provider, run_input, run_output, run_cached,
                               price_input, price_output, price_from, worker, run_cost, price_cached, engine_version, message)
            values (${at}, ${r.presetId}, ${r.engine}, ${r.model}, ${r.reported}, ${r.tokens.input}, ${r.tokens.output}, ${r.tokens.cached}, ${r.ended}, ${r.reason === null ? null : secretText(r.reason)}, ${chat ?? null}, ${pays}, ${r.session}, ${handover}, ${priced.cost}, ${priced.provider},
                    ${run?.input ?? null}, ${run?.output ?? null}, ${run?.cached ?? null}, ${price?.input ?? null}, ${price?.output ?? null}, ${price?.from ?? null}, ${priced.worker ?? null}, ${r.costTotal ?? null}, ${price?.cached ?? null}, ${version}, ${priced.message ?? null})`;
}

/**
 * The environment Core's server of a turn runs in on a person's own vault, once its repositories are checked; none for
 * a turn without servers, or on a vault that is no person's here or has no repository, where the Hub keeps nothing.
 */
export function coreServerEnv(deps: Pick<TurnDeps, "home" | "programs" | "clock">, input: Pick<TurnInput, "bare" | "readOnly" | "person" | "vault" | "signal">): ReturnType<typeof coreEnv> | undefined {
  const person = Number(input.person);
  const own = Number.isInteger(person) && input.vault === vaultPath(deps.home, person) && existsSync(join(input.vault, ".git"));
  // Nothing is waited for when there is nothing to check, so a turn starts in the same step as before.
  if (input.bare || input.readOnly || !own) return undefined;
  // Its lookups end at the turn's stop or at a deadline of their own on the Hub's clock, whichever comes first.
  const limit = timeLimit(deps.clock, CORE_MS / 60_000, input.signal);
  return coreEnv(deps, person, limit.signal, true).finally(limit.end);
}

/** The program the Hub runs as, whose `mcp` an engine starts as the Hub's own server. */
export const hubProgram = (programs: Machine) => ({ bun: serviceBun(programs.path), cli: join(import.meta.dir, "..", "cli.ts") });

/**
 * What an engine starts with for one turn: the one function a turn launches with and the Board describes (BD37).
 */
export function startOf(deps: Pick<TurnDeps, "home" | "programs" | "hub">, input: TurnInput, driver: Pick<Driver, "start">, model: string, keyVariable: string | null, turn?: string, kept = false, coreEnv?: Record<string, string>): Started | { refused: Line } {
  const mcp = input.bare || input.readOnly ? [] : mcpFor(deps, input, turn, kept, coreEnv);
  if ("refused" in mcp) return mcp;
  try {
    return driver.start({
      engineHome: engineHome(deps.home, input.preset.engine, input.login ?? HOUSEHOLD_LOGIN), home: deps.home,
      preset: input.preset, model, prompt: input.prompt, mcp, keyVariable, session: input.session ?? null, ...(turn ? { tmp: join(turn, "tmp") } : {}), ...(input.readOnly ? { readOnly: true } : {}), ...(kept ? { kept } : {}),
    });
  } catch (e) {
    // A file the driver writes into the working folder, which its agent can write too, met a link left there: the
    // engine does not start, and the turn says why, as any other start problem does.
    if (e instanceof HubError && e.code === "BEHIND_LINK") return { refused: line("sessionFileRefused") };
    throw e;
  }
}

/**
 * Erases what an engine home holds of one session: the entries `own` names, in the folders named, each to its depth.
 * Never through a link: each entry is read as itself, no linked folder is entered, and an entry is erased only when it
 * is no link and really lies inside the home. What it could not erase, and a linked folder it did not look into, which
 * may hold more of the session, are named (CH23 CH25).
 */
export function eraseIn(home: string, folders: [string, number][], own: (name: string) => boolean): Line[] {
  const left: Line[] = [];
  let root: string;
  try { root = realpathSync(home); } catch { return left; }
  const inside = (p: string) => { const real = realpathSync(dirname(p)); return real === root || real.startsWith(root + sep); };
  const walk = (dir: string, depth: number) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const entry = lstatSync(p);
      if (own(name)) {
        if (entry.isSymbolicLink() || !inside(p)) { left.push(line("partNotErased", { path: p })); continue; }
        try { rmSync(p, { recursive: true, force: true }); } catch { left.push(line("partNotErased", { path: p })); }
      } else if (entry.isSymbolicLink() && depth > 0) left.push(line("partNotErased", { path: p }));
      else if (entry.isDirectory() && depth > 0) walk(p, depth - 1);
    }
  };
  for (const [folder, depth] of folders) {
    const p = join(home, folder);
    const entry = lstatSync(p, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) left.push(line("partNotErased", { path: p }));
    else if (entry?.isDirectory()) walk(p, depth);
  }
  return left;
}

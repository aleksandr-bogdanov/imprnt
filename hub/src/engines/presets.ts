import { createHash } from "node:crypto";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { instructionsProblem, type Instruction } from "../instructions/instructions.ts";

// Agent setups (presets): the whole agent of a chat, which engine runs it, on which model, provider and effort, who pays,
// and when its chats compact (EN03). A chat picks one and nothing else of its agent. They live
// in the Hub's settings beside each person's default and the household's default (EN07 EN08), and are saved by the
// settings' one writer. A preset is named by its ID everywhere in code, and by its description, or its engine and model,
// wherever a person reads it: nobody types an ID (EN04).

export const ENGINES = ["claude-code", "codex", "opencode"] as const;
export type Engine = (typeof ENGINES)[number];

export const ENGINE_NAMES: Record<Engine, LineKey> = { "claude-code": "engineClaude", codex: "engineCodex", opencode: "engineOpenCode" };

/**
 * Validate the name only: engine and model support is decided by the engine on a run (EN25). It goes on every engine's
 * command line, the settings file and the Board's pages, so it is a short plain word: 1 to 32 letters, digits, "-" or "_".
 */
export function effortNamed(_engine: Engine, effort: unknown): effort is string {
  return typeof effort === "string" && EFFORT.test(effort);
}

const EFFORT = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * The efforts each engine takes before one of its runs listed its own for a model (EN25): Claude Code's are the values of
 * its --effort, Codex's those of model_reasoning_effort, and OpenCode's depend on the model, so only its default is known.
 */
const ENGINE_EFFORTS: Record<Engine, readonly string[]> = {
  "claude-code": ["low", "medium", "high", "xhigh", "max"], codex: ["low", "medium", "high", "xhigh"], opencode: ["default"],
};

const EFFORT_ORDER = ["default", "none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The efforts the Board offers for an engine, least first: what its runs listed, else what it is known to take, and always the one set now. */
export function effortsOf(engine: Engine, listed: readonly string[] = [], now?: string): string[] {
  const rank = (e: string) => { const i = EFFORT_ORDER.indexOf(e); return i < 0 ? EFFORT_ORDER.length : i; };
  const all = new Set([...(engine === "opencode" ? ["default"] : []), ...(listed.length ? listed : ENGINE_EFFORTS[engine]), ...(now ? [now] : [])]);
  return [...all].sort((a, b) => rank(a) - rank(b));
}

/** Who pays for each engine (EN02): Claude Code on a Claude plan, Codex on a ChatGPT plan or a key, OpenCode on a key. */
export const PAYS: Record<Engine, readonly ("plan" | "key")[]> = { "claude-code": ["plan"], codex: ["plan", "key"], opencode: ["key"] };

/** Where Codex sends a per-token key, by provider: a key preset on Codex names one of these providers (EN02). */
export const KEY_ENDPOINTS: Partial<Record<string, string>> = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

/** The provider a plan is with: a Claude plan serves Anthropic's models, a ChatGPT plan OpenAI's. */
export const PLAN_PROVIDER: Partial<Record<Engine, string>> = { "claude-code": "anthropic", codex: "openai" };

export interface Preset {
  engine: Engine;
  /** The model as its engine takes it, a short name such as "opus" included (EN06). */
  model: string;
  provider: string;
  effort: string;
  pays: "plan" | "key";
  /** The key it pays with, by its name in the Hub's keys folder: only on a preset that pays with a key. */
  key?: string;
  /** One line a person reads when a chat is set up (EN23). */
  description?: string;
  /** More models a chat on a Claude Code preset may pick (EN26). */
  models?: string[];
  /** How many tokens its model reads at once; a chat's history counts from it (MS11). Not part of the ID. */
  room?: number;
  /** When the Hub compacts the chats on it by itself, as typed ("size 200000"); none follows the household's (CH49). Part of the ID when set. */
  compaction?: string;
  /** The person, by ID, who asked a chat for this preset as a copy (EN34); none for one added on the Board or by an update. */
  madeBy?: string;
  /** When it was made, as an ISO time: where the 30 days of an unused preset start (EN34 EN35). Not part of the ID. */
  madeAt?: string;
  /** A plan preset's three lines, in percent of a plan window used (LG14 LG15 LG16 LG23). Not part of the ID. */
  background?: number;
  notice?: number;
  hold?: number;
  /** Set by the Board from the model's own listing when the preset is saved, never by a person: an OpenCode model sees images (VN20). Not part of the ID. */
  images?: boolean;
}

/** Page 208's defaults for a plan preset's three lines. */
export const PLAN_LINES = { background: 85, notice: 95, hold: 100 } as const;
export const linesOf = (p: Preset) => ({ background: p.background ?? PLAN_LINES.background, notice: p.notice ?? PLAN_LINES.notice, hold: p.hold ?? PLAN_LINES.hold });

/** One plan's login (LG02 LG10): the person it belongs to, or none for everyone, and the machines that keep it. */
export interface LoginSetting { engine: "claude-code" | "codex"; person?: string; machines?: string[] }

/** What a model costs per million tokens, in dollars, from a date on (LG22). */
export interface Price { model: string; input: number; output: number; cached?: number; from: string }

/** A preset's Room when it names none (page 207's settings). */
export const DEFAULT_ROOM = 200_000;
export const roomOf = (p: Preset): number => p.room ?? DEFAULT_ROOM;

/** The five settings the ID is made of (EN03). The rest names, describes or offers, and changes no ID. */
export const PRESET_SETTINGS = ["engine", "model", "provider", "effort", "pays"] as const;
const PRESET_PARTS = [...PRESET_SETTINGS, "compaction", "key", "description", "models", "room", "background", "notice", "hold", "images", "madeBy", "madeAt"];

export type Compaction = { mode: "off" } | { mode: "share"; percent: number } | { mode: "size"; tokens: number } | { mode: "quiet"; minutes: number };

/** A compaction as typed: off, share 80, size 200000 or quiet 120. */
export function parseCompaction(text: string): { value: Compaction } | { reason: Line } {
  const t = text.trim().toLowerCase();
  if (t === "off") return { value: { mode: "off" } };
  const m = t.match(/^(share|size|quiet)\s+(\d+)$/);
  const n = m ? Number(m[2]) : NaN;
  if (m?.[1] === "share" && n >= 1 && n <= 100) return { value: { mode: "share", percent: n } };
  if (m?.[1] === "size" && n >= 1000) return { value: { mode: "size", tokens: n } };
  if (m?.[1] === "quiet" && n >= 1 && n <= 100_000) return { value: { mode: "quiet", minutes: n } };
  return { reason: line("badCompaction") };
}

/** A compaction in the words it is typed as. A declaration, so the settings' table can name it while this module and theirs load each other. */
export function compactionText(c: Compaction): string {
  return c.mode === "off" ? "off" : c.mode === "share" ? `share ${c.percent}` : c.mode === "size" ? `size ${c.tokens}` : `quiet ${c.minutes}`;
}

/** The compaction a preset holds, as its words, or none: it follows the household's (CH49). */
export function compactionOfPreset(p: Pick<Preset, "compaction">): Compaction | null {
  if (p.compaction === undefined) return null;
  const c = parseCompaction(p.compaction);
  return "value" in c ? c.value : null;
}

/** Switches some engines read to turn on their own helpers; a setup that holds one is refused (EN10). */
const HELPER_SWITCHES = /^(agents?|subagents?|sub_agents?|tasks?|multi_?agents?|helpers?|councils?|teams?|workflows?)$/i;

/** Claude Code's models by their short names, each always the newest of its name; the first is recommended (EN06). */
export const CLAUDE_MODELS = ["opus", "fable", "sonnet", "haiku"] as const;

/** The effort a new setup starts on before its engine listed any (EN25): OpenCode's own default, else medium, which both plan engines take. */
export const START_EFFORT: Record<Engine, string> = { "claude-code": "medium", codex: "medium", opencode: "default" };

/**
 * The cheap paid model on OpenRouter this release names for a household that starts on an OpenRouter key (X13). A
 * household changes its setup on the Board; a new release may name a newer cheap model here.
 */
export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";

/**
 * The agent setup of a household that starts on an OpenRouter key (X13): OpenCode, using an account with credit. A
 * settings file that names no presets holds this one, so it stays what such a file means.
 */
export const DEFAULT_PRESET: Preset = { engine: "opencode", model: DEFAULT_MODEL, provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };

/**
 * What a new household may start on, by the word that picks it at the install (X13 IH07). Codex's model is the first its
 * own list offers on every ChatGPT plan (codex-rs/models-manager/models.json, rust-v0.163.0); a new release may name a
 * newer one here.
 */
export const FIRST_PRESETS: Record<"claude" | "chatgpt" | "openrouter", Preset> = {
  claude: { engine: "claude-code", model: CLAUDE_MODELS[0], provider: "anthropic", effort: START_EFFORT["claude-code"], pays: "plan", models: [...CLAUDE_MODELS] },
  chatgpt: { engine: "codex", model: "gpt-6.1-sol", provider: "openai", effort: START_EFFORT.codex, pays: "plan" },
  openrouter: DEFAULT_PRESET,
};

/**
 * OpenRouter's price of the default model, per million tokens, so a fresh household's turns record a real cost (LG22).
 * The cached-input price counts too: OpenCode's turns read most of their input from the provider's cache. A household
 * changes or removes it on the Board like any price it typed.
 */
export const DEFAULT_PRICE: Price = { model: DEFAULT_MODEL, input: 0.05, output: 0.48, cached: 0.018, from: "2026-01-01" };

/**
 * The ID: sha256 over the five settings as JSON with their keys in alphabetical order, its first sixteen hex characters,
 * so the same settings always give the same ID and any change gives another (EN04). A compaction of its own counts too,
 * so two presets that differ only in it are two; one that follows the household's keeps the ID the five give.
 */
export function presetId(p: Pick<Preset, (typeof PRESET_SETTINGS)[number]> & Pick<Preset, "compaction">): string {
  const canonical = JSON.stringify({ ...(p.compaction !== undefined ? { compaction: p.compaction } : {}), effort: p.effort, engine: p.engine, model: p.model, pays: p.pays, provider: p.provider });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/** How a person reads a preset: its description, else its engine and model (EN23). */
export function presetName(p: Preset): string {
  return p.description ?? line("presetNamed", { engine: line(ENGINE_NAMES[p.engine]), model: p.model });
}

/**
 * Whether a preset's model sees images, so a chat on it gets a photo as a file, never a reader's description (VN20).
 * Every Claude and Codex model does; for a model of OpenCode's providers the Board keeps what the provider lists.
 */
export const seesImages = (p: Pick<Preset, "engine" | "images">): boolean => p.images ?? p.engine !== "opencode";

/** The models a chat on this preset may run: its own first, then the ones it offers (EN26). Nothing is added by code (EN06). */
export function modelsOf(p: Preset): string[] {
  return [p.model, ...(p.models ?? []).filter((m) => m !== p.model)];
}

/** The model a chat runs: the one it picked, when the preset offers it, else the preset's own; null for one not offered. */
export function modelFor(p: Preset, asked?: string): string | null {
  if (asked === undefined) return p.model;
  return modelsOf(p).includes(asked) ? asked : null;
}

const WORD = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PERSON = /^[A-Za-z0-9_-]+$/;
const MODEL = /^[^\s\u0000-\u001f\u007f]+$/;

/** Why this value is no preset the Hub can run, as the fixed reason a person reads, or null when it is one. */
export function presetProblem(raw: unknown): Line | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return line("whyNotPreset");
  const p = raw as Record<string, unknown>;
  for (const name of Object.keys(p)) {
    if (HELPER_SWITCHES.test(name)) return line("whyHelpers");
    if (!PRESET_PARTS.includes(name)) return line("whyUnknownPart", { name });
  }
  if (!(ENGINES as readonly unknown[]).includes(p.engine)) return line("whyEngine");
  const engine = p.engine as Engine;
  const engineName = line(ENGINE_NAMES[engine]);
  if (typeof p.model !== "string" || !MODEL.test(p.model)) return line("whyModel");
  if (typeof p.provider !== "string" || !WORD.test(p.provider)) return line("whyModel");
  if (!effortNamed(engine, p.effort)) return line("whyEffortName");
  if (p.pays !== "plan" && p.pays !== "key") return line("whyPays", { engine: engineName, allowed: allowed(engine) });
  if (!PAYS[engine].includes(p.pays)) return line("whyPays", { engine: engineName, allowed: allowed(engine) });
  if (p.pays === "plan" && PLAN_PROVIDER[engine] !== p.provider) return line("whyModel");
  // Who pays is the preset's alone: a plan never carries a key it could move to by itself (EN02).
  if (p.pays === "plan" && p.key !== undefined) return line("whyKeyOnPlan");
  if (p.pays === "key" && (typeof p.key !== "string" || !WORD.test(p.key))) return line("whyNoKey");
  if (engine === "codex" && p.pays === "key" && !Object.hasOwn(KEY_ENDPOINTS, p.provider)) return line("whyModel");
  if (p.description !== undefined && (typeof p.description !== "string" || !p.description.trim() || /[\r\n]/.test(p.description))) return line("whyDescription");
  if (p.room !== undefined && (typeof p.room !== "number" || !Number.isInteger(p.room) || p.room < 1)) return line("whyRoom");
  for (const k of ["background", "notice", "hold"] as const) {
    const v = p[k];
    if (v !== undefined && (p.pays !== "plan" || typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 100)) return line("whyPlanLine");
  }
  if (p.images !== undefined && typeof p.images !== "boolean") return line("whyNotPreset");
  // Kept as its normal words, so the same compaction always gives the same ID (EN04).
  if (p.compaction !== undefined && (typeof p.compaction !== "string" || !("value" in parseCompaction(p.compaction)) || compactionText((parseCompaction(p.compaction) as { value: Compaction }).value) !== p.compaction)) return line("badCompaction");
  if (p.madeBy !== undefined && (typeof p.madeBy !== "string" || !PERSON.test(p.madeBy))) return line("whyNotPreset");
  if (p.madeAt !== undefined && (typeof p.madeAt !== "string" || Number.isNaN(Date.parse(p.madeAt)))) return line("whyNotPreset");
  if (p.models !== undefined) {
    if (engine !== "claude-code") return line("whyModelsNotClaude");
    if (!Array.isArray(p.models) || p.models.some((m) => typeof m !== "string" || !MODEL.test(m))) return line("whyModel");
  }
  return null;
}

const allowed = (engine: Engine) => line(PAYS[engine].length === 2 ? "payPlanOrKey" : PAYS[engine][0] === "plan" ? "payPlan" : "payKey");

/**
 * One of the person's own MCP servers: a program the engine starts, or an address it reaches (EN11). An address that
 * signs in or takes a key names that here, and the Hub's proxy reaches it for the chat, which never sees the address,
 * the login or the key (LG29 LG33).
 */
export type McpServer = { command: string; args?: string[]; env?: Record<string, string> } | { url: string; login?: ToolLogin; clientId?: string; scopes?: string[] };

/** How a tool is let in: the person signs in on its own site, or a fixed key typed on the Board (LG30 LG33). */
export type ToolLogin = "sign-in" | "key";

/** A person's own defaults (EN07): their agent setup, model and machine, and their own MCP servers (EN11). */
export interface PersonSetup {
  preset?: string;
  model?: string;
  machine?: string;
  mcp?: Record<string, McpServer>;
  /** The preset, by ID, this person's chats run on while their plan is used up; none is off (EN32). */
  fallback?: string;
  /** Their instructions, kept and switched on the Board (PL01 PL06). */
  instructions?: Instruction[];
  /** The seats a council of theirs gets when the chat names none (CO07). */
  council?: SeatSetting[];
  /** Saved seat lists they ask for by name (CO09). */
  councils?: Record<string, SeatSetting[]>;
  /** How many seats of their own default setup sit when they have no default council (CO07). */
  seats?: number;
  /** The model their chats are harvested with; none is each chat's own model (HV31). */
  harvestModel?: string;
  /** Whether the line of a daily harvest that saved notes comes with a notification; none is on (X32). */
  harvestAlert?: "on" | "off";
}

/** One seat of a saved council: a preset by ID, optionally a model it offers, a machine and an angle (CO07 CO09). */
export interface SeatSetting { setup: string; model?: string; machine?: string; angle?: string }

/** Everything about agent setups the settings hold. */
export interface Agents {
  presets: Preset[];
  /** The household's default preset, by ID: what a person with no default of their own gets (EN08). */
  household: string | null;
  /** The household's default machine, by ID: where a new chat runs when nobody names one and its person has none of their own; null is the main machine (CH06). */
  householdMachine: string | null;
  people: Record<string, PersonSetup>;
  /** The plan logins set up (LG02 LG10); a plan with none set runs on the household's login. */
  logins: LoginSetting[];
  prices: Price[];
}

export const DEFAULT_AGENTS = (): Agents => ({ presets: [{ ...DEFAULT_PRESET }], household: presetId(DEFAULT_PRESET), householdMachine: null, people: {}, logins: [], prices: [{ ...DEFAULT_PRICE }] });

const SERVER_NAME = /^[A-Za-z0-9_-]+$/;
const strings = (v: unknown): v is Record<string, string> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((s) => typeof s === "string");

/** The names of the servers every chat gets, which a person's own server may not take over (EN11). */
const HUB_SERVERS = ["hub", "imprnt"];

function serverProblem(name: string, raw: unknown): boolean {
  if (!SERVER_NAME.test(name) || HUB_SERVERS.includes(name.toLowerCase()) || typeof raw !== "object" || raw === null || Array.isArray(raw)) return true;
  const s = raw as Record<string, unknown>;
  if (typeof s.url === "string") {
    if (Object.keys(s).some((k) => !["url", "login", "clientId", "scopes"].includes(k))) return true;
    if (s.login !== undefined && s.login !== "sign-in" && s.login !== "key") return true;
    // A public client ID and scopes are what a sign-in asks with, so only a tool that signs in names them (LG30).
    if ((s.clientId !== undefined || s.scopes !== undefined) && s.login !== "sign-in") return true;
    if (s.clientId !== undefined && (typeof s.clientId !== "string" || !/^\S+$/.test(s.clientId))) return true;
    if (s.scopes !== undefined && (!Array.isArray(s.scopes) || s.scopes.some((x) => typeof x !== "string" || !/^\S+$/.test(x)))) return true;
    try { return !/^https?:$/.test(new URL(s.url).protocol); } catch { return true; }
  }
  if (typeof s.command !== "string" || !s.command) return true;
  if (Object.keys(s).some((k) => !["command", "args", "env"].includes(k))) return true;
  if (s.args !== undefined && (!Array.isArray(s.args) || s.args.some((a) => typeof a !== "string"))) return true;
  return s.env !== undefined && !strings(s.env);
}

/** The words a key or token goes by in a setting's name: alone, or between marks, as in API_KEY, --api-key or Authorization. */
const SECRET_NAME = /(^|[^a-z])(api[-_]?key|apikey|key|token|secret|password|passwd|pwd|credentials?|auth|authorization|bearer|cookie)([^a-z]|$)/i;

/**
 * Whether a name is one a key or token goes by, in any spelling: camel case (accessToken, APIKey) is split at its
 * capitals first, so it reads as snake case (access_Token, API_Key) and kebab case already does.
 */
const secretName = (name: string): boolean => SECRET_NAME.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2"));

/** Whether an address carries a user and password, or a query named for a key or token. */
function secretAddress(url: string): boolean {
  try {
    const u = new URL(url);
    return !!u.username || !!u.password || [...u.searchParams.keys()].some(secretName);
  } catch { return false; }
}

/**
 * Whether a person's server puts a key or token in its own settings (LG33 X43): an environment variable or a flag named
 * for one, an argument written as such a name and its value ("Authorization: Bearer ...", "API_KEY=..."), a bearer
 * value, or an address, its own or one in an argument, with a user and password or a query named for one. Code cannot
 * tell a secret from its value, so a setting is judged by the name it goes by; a key reaches a tool only through the
 * Hub's proxy, in its person's turns.
 */
function inlineCredential(raw: McpServer): boolean {
  if ("url" in raw) return secretAddress(raw.url);
  const env = raw.env ?? {};
  if (Object.keys(env).some(secretName) || Object.values(env).some(secretValue)) return true;
  return (raw.args ?? []).some((a) => secretValue(a)
    || (a.startsWith("-") && (secretName(a.split("=")[0]!) || (a.includes("=") && secretValue(a.slice(a.indexOf("=") + 1))))));
}

/** Whether a value carries a key by its look: a bearer value, a name for one and its value, or such an address. */
function secretValue(v: string): boolean {
  return /^bearer\s/i.test(v.trim()) || (v.match(/https?:\/\/\S+/gi) ?? []).some(secretAddress)
    || (/^\s*[A-Za-z0-9_-]+\s*[:=]/.test(v) && secretName(v.split(/[:=]/)[0]!));
}

/** What is wrong with these agent settings as a whole, or null: each preset, each name a default gives, each person's own servers. */
export function agentsProblem(a: Agents): Line | null {
  const ids = new Set<string>();
  for (const p of a.presets) {
    const why = presetProblem(p);
    if (why) return line("presetBad", { reason: why });
    const id = presetId(p);
    if (ids.has(id)) return line("presetsTwice", { preset: presetName(p) });
    ids.add(id);
  }
  if (a.household !== null && !ids.has(a.household)) return line("presetMissing", { what: line("usesHousehold") });
  for (const [person, s] of Object.entries(a.people)) {
    if (s.preset !== undefined && !ids.has(s.preset)) return line("presetMissing", { what: line("usesPerson", { person }) });
    if (s.model !== undefined) {
      const p = s.preset === undefined ? undefined : a.presets.find((x) => presetId(x) === s.preset);
      if (!p || modelFor(p, s.model) === null) return line("modelNotOffered", { model: s.model, preset: p ? presetName(p) : line("usesPerson", { person }) });
    }
    if (s.machine !== undefined && (typeof s.machine !== "string" || !WORD.test(s.machine))) return line("badMachineName", { person });
    if (s.fallback !== undefined && !ids.has(s.fallback)) return line("presetMissing", { what: line("usesFallback", { person }) });
    if (s.instructions !== undefined) { const why = instructionsProblem(s.instructions); if (why) return why; }
    const why = councilsProblem(a, person, s);
    if (why) return why;
    for (const [name, server] of Object.entries(s.mcp ?? {})) {
      if (serverProblem(name, server)) return line("badMcpServer", { name, person });
      if (inlineCredential(server)) return line("mcpInlineCredential", { name, person });
    }
  }
  return null;
}

/**
 * What is wrong with a person's saved councils, or null: each a list of 1 to 100 seats whose setups the settings hold,
 * each model one its setup offers, each machine one word; the number of default seats a whole number from 1 to 100.
 */
function councilsProblem(a: Agents, person: string, s: PersonSetup): Line | null {
  if (s.councils !== undefined && (typeof s.councils !== "object" || s.councils === null || Array.isArray(s.councils))) return line("badCouncils", { person });
  const lists: [string | null, unknown][] = [[null, s.council], ...Object.entries(s.councils ?? {})];
  if (s.seats !== undefined && (!Number.isInteger(s.seats) || s.seats < 1 || s.seats > 100)) return line("badCouncils", { person });
  for (const [name, seats] of lists) {
    if (seats === undefined && name === null) continue;
    if (!Array.isArray(seats) || !seats.length || seats.length > 100 || (name !== null && !name.trim())) return line("badCouncils", { person });
    for (const x of seats as SeatSetting[]) {
      if (typeof x !== "object" || x === null || Object.keys(x).some((k) => !["setup", "model", "machine", "angle"].includes(k))) return line("badCouncils", { person });
      const p = typeof x.setup === "string" ? findPreset(a, x.setup) : undefined;
      if (!p) return line("presetMissing", { what: name === null ? line("usesDefaultCouncil", { person }) : line("usesNamedCouncil", { person, council: name }) });
      if (x.model !== undefined && (typeof x.model !== "string" || modelFor(p, x.model) === null)) return line("modelNotOffered", { model: String(x.model), preset: presetName(p) });
      if (x.machine !== undefined && (typeof x.machine !== "string" || !WORD.test(x.machine))) return line("badCouncils", { person });
      if (x.angle !== undefined && typeof x.angle !== "string") return line("badCouncils", { person });
    }
  }
  return null;
}

/** The agent settings of a settings file: what it holds of `presets`, `household` and `people`, over the defaults. */
export function agentsFromFile(raw: Record<string, unknown>): { agents: Agents } | { reason: Line } {
  const a = DEFAULT_AGENTS();
  if (raw.presets !== undefined) {
    if (!Array.isArray(raw.presets)) return { reason: line("whyNotPreset") };
    a.presets = raw.presets as Preset[];
  }
  if (raw.household !== undefined) {
    if (raw.household !== null && typeof raw.household !== "string") return { reason: line("presetMissing", { what: line("usesHousehold") }) };
    a.household = raw.household as string | null;
  }
  if (raw.householdMachine !== undefined) {
    if (raw.householdMachine !== null && (typeof raw.householdMachine !== "string" || !WORD.test(raw.householdMachine))) return { reason: line("badHouseholdMachine") };
    a.householdMachine = raw.householdMachine as string | null;
  }
  if (raw.people !== undefined) {
    if (typeof raw.people !== "object" || raw.people === null || Array.isArray(raw.people)) return { reason: line("badPeople") };
    for (const [person, s] of Object.entries(raw.people as Record<string, unknown>)) {
      // A file from before instructions had this name.
      if (typeof s === "object" && s !== null && "plugins" in s) { const o = s as Record<string, unknown>; o.instructions ??= o.plugins; delete o.plugins; }
      if (typeof s !== "object" || s === null || Array.isArray(s) || Object.keys(s).some((k) => !["preset", "model", "machine", "mcp", "fallback", "instructions", "council", "councils", "seats", "harvestModel", "harvestAlert"].includes(k))) return { reason: line("badPeople") };
      const one = s as Record<string, unknown>;
      if ((one.harvestModel !== undefined && typeof one.harvestModel !== "string") || (one.harvestAlert !== undefined && one.harvestAlert !== "on" && one.harvestAlert !== "off")) return { reason: line("badPeople") };
      if ((one.preset !== undefined && typeof one.preset !== "string") || (one.model !== undefined && typeof one.model !== "string")) return { reason: line("badPeople") };
      if (one.mcp !== undefined && (typeof one.mcp !== "object" || one.mcp === null || Array.isArray(one.mcp))) return { reason: line("badPeople") };
    }
    a.people = raw.people as Record<string, PersonSetup>;
  }
  // A login's person names its engine home, so it is one plain word: no separator, no dots, never empty (LG04).
  if (raw.logins !== undefined) {
    const ok = Array.isArray(raw.logins) && raw.logins.every((l) => typeof l === "object" && l !== null && (l.engine === "claude-code" || l.engine === "codex")
      && Object.keys(l).every((k) => ["engine", "person", "machines"].includes(k)) && (l.person === undefined || (typeof l.person === "string" && PERSON.test(l.person)))
      && (l.machines === undefined || (Array.isArray(l.machines) && l.machines.every((m: unknown) => typeof m === "string" && WORD.test(m)))));
    if (!ok) return { reason: line("badLogins") };
    a.logins = raw.logins as LoginSetting[];
  }
  if (raw.prices !== undefined) {
    const n = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
    const ok = Array.isArray(raw.prices) && raw.prices.every((p) => typeof p === "object" && p !== null && typeof p.model === "string" && MODEL.test(p.model)
      && n(p.input) && n(p.output) && (p.cached === undefined || n(p.cached)) && typeof p.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.from) && !Number.isNaN(Date.parse(p.from))
      && Object.keys(p).every((k) => ["model", "input", "output", "cached", "from"].includes(k)));
    if (!ok) return { reason: line("badPrices") };
    a.prices = raw.prices as Price[];
  }
  const why = agentsProblem(a);
  return why ? { reason: why } : { agents: a };
}

export const findPreset = (a: Agents, id: string): Preset | undefined => a.presets.find((p) => presetId(p) === id);

/** The setup a person's new chats and councils use when they name none (EN07 EN08). */
export interface Chosen { id: string; preset: Preset; model: string; machine: string | null }

/**
 * A person's own default, else the household's; null with neither. Only this person's own entry is ever read, so nobody
 * gets another person's setup, and nothing is picked at random (EN07 EN08).
 */
export function presetFor(a: Agents, person: string): Chosen | null {
  const own = Object.hasOwn(a.people, person) ? a.people[person] : undefined;
  const id = own?.preset ?? a.household;
  if (id === null || id === undefined) return null;
  const preset = findPreset(a, id);
  if (!preset) return null;
  // A preset is the whole agent: a new chat runs its own model (EN07 EN03).
  return { id, preset, model: preset.model, machine: own?.machine ?? null };
}

/**
 * What still names a preset, each as the words a person reads (EN27). Chats and councils name presets too; their units
 * add them here, so the refusal always names everything that uses it.
 */
export function usesOf(a: Agents, id: string, names: Record<string, string> = {}): Line[] {
  const uses: Line[] = [];
  if (a.household === id) uses.push(line("usesHousehold"));
  // A person's entry is kept by their id; a person reads their name, as the store has it.
  for (const [person, s] of Object.entries(a.people)) if (s.preset === id) uses.push(line("usesPerson", { person: names[person] ?? person }));
  for (const [person, s] of Object.entries(a.people)) if (s.fallback === id) uses.push(line("usesFallback", { person: names[person] ?? person }));
  // A saved council that seats it names it too (EN27 CO07 CO09).
  for (const [person, s] of Object.entries(a.people)) {
    if (s.council?.some((x) => x.setup === id)) uses.push(line("usesDefaultCouncil", { person: names[person] ?? person }));
    for (const [name, seats] of Object.entries(s.councils ?? {})) if (seats.some((x) => x.setup === id)) uses.push(line("usesNamedCouncil", { person: names[person] ?? person, council: name }));
  }
  return uses;
}

export type Changed = { agents: Agents; said: Line } | { refused: Line };

/** Adds a preset the household made on the Board or a chat asked for, stamped with when it was made (EN34). */
export function addPreset(a: Agents, raw: unknown, at?: Date): Changed {
  // A setup added with no model at all is told the one thing it lacks.
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw) && (raw as Record<string, unknown>).model === undefined) return { refused: line("presetNotAdded", { reason: line("presetModelMissing") }) };
  const why = presetProblem(raw);
  if (why) return { refused: line("presetNotAdded", { reason: why }) };
  const p: Preset = { ...(raw as Preset), ...(at && (raw as Preset).madeAt === undefined ? { madeAt: at.toISOString() } : {}) };
  if (findPreset(a, presetId(p))) return { refused: line("presetThere", { preset: presetName(p) }) };
  return { agents: { ...a, presets: [...a.presets, p] }, said: line("presetAdded", { preset: presetName(p) }) };
}

/** Room changes history and compaction budgets, never the setup's identity (MS11 CH49). */
export function setRoom(a: Agents, id: string, value: string): Changed {
  const p = findPreset(a, id);
  if (!p) return { refused: line("presetGone") };
  const typed = value.replace(/[\s,_]/g, "");
  const next = { ...p, room: typed ? (/^\d+$/.test(typed) ? Number(typed) : NaN) : undefined };
  const why = presetProblem(next);
  if (why) return { refused: why };
  return { agents: { ...a, presets: a.presets.map(x => presetId(x) === id ? next : x) }, said: line("settingsSaved") };
}

/** Removes a preset, refused while anything still names it, naming what does (EN27). */
export function removePreset(a: Agents, id: string, names: Record<string, string> = {}): Changed {
  const p = findPreset(a, id);
  if (!p) return { refused: line("presetGone") };
  // Remove is on every card; the household default's says what comes first (EN27).
  if (a.household === id) return { refused: line("removeDefault") };
  const uses = usesOf(a, id, names);
  if (uses.length) return { refused: line("presetInUse", { preset: presetName(p), uses: uses.join(", ") }) };
  return { agents: { ...a, presets: a.presets.filter((x) => presetId(x) !== id) }, said: line("presetRemoved", { preset: presetName(p) }) };
}

/** The settings with every person set to a preset, or falling back to it, on the household's default instead, as its removal leaves them (EN27). */
export function withoutPreset(a: Agents, id: string): Agents {
  if (a.household === null || a.household === id) return a;
  return { ...a, people: Object.fromEntries(Object.entries(a.people).map(([person, s]) => {
    const own = { ...s };
    if (own.preset === id) { delete own.preset; delete own.model; }
    if (own.fallback === id) delete own.fallback;
    return [person, own];
  })) };
}

/** Sets the household's default, or none. */
export function setHousehold(a: Agents, id: string | null): Changed {
  const next = { ...a, household: id };
  const why = agentsProblem(next);
  return why ? { refused: line("defaultNotSaved", { reason: why }) } : { agents: next, said: line("settingsSaved") };
}

/** Sets the household's default machine by its ID; empty is the main machine. */
export function setHouseholdMachine(a: Agents, machine: string): Changed {
  const id = machine.trim();
  if (id && !WORD.test(id)) return { refused: line("defaultNotSaved", { reason: line("badHouseholdMachine") }) };
  return { agents: { ...a, householdMachine: id || null }, said: line("settingsSaved") };
}

/** Sets the model one person's chats are harvested with, empty for each chat's own, and their report alert (HV31 X32). */
export function setHarvest(a: Agents, person: string, s: { model: string; alert: string }): Changed {
  const own: PersonSetup = { ...(a.people[person] ?? {}) };
  if (s.model.trim()) own.harvestModel = s.model.trim(); else delete own.harvestModel;
  if (s.alert === "off") own.harvestAlert = "off"; else delete own.harvestAlert;
  return { agents: { ...a, people: { ...a.people, [person]: own } }, said: line("settingsSaved") };
}

/** Sets one person's own default setup and machine, and their fallback; an empty part goes back to the household's (EN07). */
export function setPerson(a: Agents, person: string, s: { preset?: string; machine?: string; fallback?: string }): Changed {
  const own: PersonSetup = { ...(a.people[person] ?? {}) };
  for (const k of ["preset", "machine", "fallback"] as const) {
    const v = s[k]?.trim();
    if (v) own[k] = v; else delete own[k];
  }
  // The default is a preset whole: a model of its own is what an older Hub kept, which its upgrade moves (EN07 EN36).
  delete own.model;
  const next = { ...a, people: { ...a.people, [person]: own } };
  const why = agentsProblem(next);
  return why ? { refused: line("defaultNotSaved", { reason: why }) } : { agents: next, said: line("settingsSaved") };
}

/** A change of the plan logins, prices or a preset's lines, as the settings file is read: refused as it would be refused there. */
function checked(next: Agents): Changed {
  const read = agentsFromFile({ ...next });
  return "reason" in read ? { refused: line("defaultNotSaved", { reason: read.reason }) } : { agents: read.agents, said: line("settingsSaved") };
}

/** Sets a plan preset's background work threshold, notice line and hold line; an empty one is page 208's default (LG14). */
export function setLines(a: Agents, id: string, typed: Partial<Record<"background" | "notice" | "hold", string>>): Changed {
  const p = findPreset(a, id);
  if (!p) return { refused: line("presetGone") };
  const next: Preset = { ...p };
  for (const k of ["background", "notice", "hold"] as const) {
    const v = typed[k]?.trim();
    if (v) next[k] = /^\d+$/.test(v) ? Number(v) : (v as unknown as number); else delete next[k];
  }
  return checked({ ...a, presets: a.presets.map((x) => (presetId(x) === id ? next : x)) });
}

/** Every place the settings name a preset by its ID, moved to the ID that takes its place. */
function renamed(a: Agents, from: string, to: Preset): Agents {
  const id = presetId(to);
  const seat = (x: SeatSetting): SeatSetting => {
    if (x.setup !== from) return x;
    const { model, ...rest } = x;
    return { ...rest, setup: id, ...(model !== undefined && modelFor(to, model) !== null ? { model } : {}) };
  };
  const people = Object.fromEntries(Object.entries(a.people).map(([person, s]) => {
    const own: PersonSetup = { ...s };
    if (own.preset === from) { own.preset = id; if (own.model !== undefined && modelFor(to, own.model) === null) delete own.model; }
    if (own.fallback === from) own.fallback = id;
    if (own.council) own.council = own.council.map(seat);
    if (own.councils) own.councils = Object.fromEntries(Object.entries(own.councils).map(([name, seats]) => [name, seats.map(seat)]));
    return [person, own];
  }));
  return { ...a, household: a.household === from ? id : a.household, people };
}

/**
 * Changes a preset in one press (EN04): its model and effort, its name, its key, the models a chat may pick, its room and,
 * on a plan, its three lines. An empty name, room or line goes back to its default. Another model or effort gives it
 * another ID, so everything in the settings that named it names the new one; its chats are moved by the caller.
 */
export function editPreset(a: Agents, id: string, typed: { model?: string; effort?: string; compaction?: string; description: string; key?: string; models?: string[]; images?: boolean; room: string; background?: string; notice?: string; hold?: string }): Changed {
  const p = findPreset(a, id);
  if (!p) return { refused: line("presetGone") };
  const next: Preset = { ...p };
  if (typed.model?.trim()) next.model = typed.model.trim();
  if (typed.effort?.trim()) next.effort = typed.effort.trim();
  const name = typed.description.trim();
  if (name) next.description = name; else delete next.description;
  if (p.pays === "key" && typed.key?.trim()) next.key = typed.key.trim();
  if (typed.models !== undefined) {
    // The preset's own model is always offered; it is not repeated in the list.
    const others = typed.models.filter((m) => m && m !== next.model);
    if (others.length) next.models = [next.model, ...others]; else delete next.models;
  }
  if (typed.images) next.images = true; else if (typed.images === false) delete next.images;
  if (typed.compaction !== undefined) {
    // Kept in its normal words; empty follows the household's (CH49). A value that does not parse is refused below.
    const c = typed.compaction.trim() ? parseCompaction(typed.compaction) : null;
    if (c === null) delete next.compaction; else next.compaction = "value" in c ? compactionText(c.value) : typed.compaction;
  }
  const room = typed.room.replace(/[\s,_]/g, "");
  if (room) next.room = /^\d+$/.test(room) ? Number(room) : NaN; else delete next.room;
  for (const k of ["background", "notice", "hold"] as const) {
    const v = typed[k]?.trim();
    if (p.pays === "plan" && v) next[k] = /^\d+$/.test(v) ? Number(v) : (v as unknown as number); else if (p.pays === "plan") delete next[k];
  }
  const why = presetProblem(next);
  if (why) return { refused: line("defaultNotSaved", { reason: why }) };
  const to = presetId(next);
  if (to !== id && findPreset(a, to)) return { refused: line("presetThere", { preset: presetName(findPreset(a, to)!) }) };
  const presets = a.presets.map((x) => (presetId(x) === id ? next : x));
  return checked(to === id ? { ...a, presets } : renamed({ ...a, presets }, id, next));
}

/**
 * Sets one plan's login (LG02 LG10): for everyone or for one person, kept on the machines named, else on every machine
 * the household's chats run on; with `remove`, takes it away.
 */
export function setLogin(a: Agents, l: { engine: string; person: string; machines: string; remove?: boolean }): Changed {
  const same = (x: LoginSetting) => x.engine === l.engine && (x.person ?? "") === l.person;
  const machines = l.machines.split(",").map((m) => m.trim()).filter(Boolean);
  const entry = { engine: l.engine, ...(l.person ? { person: l.person } : {}), ...(machines.length ? { machines } : {}) } as LoginSetting;
  return checked({ ...a, logins: [...a.logins.filter((x) => !same(x)), ...(l.remove ? [] : [entry])] });
}

/**
 * Sets one person's tool from the Board's Tool form (LG30 LG33): its address, whether it signs in or takes a key, and
 * for a sign-in a public client ID and scopes; with `remove`, takes it away. Refused as the settings file would be.
 */
export function setTool(a: Agents, t: { person: string; name: string; url: string; login: string; clientId: string; scopes: string; remove?: boolean }): Changed {
  const own: PersonSetup = { ...(a.people[t.person] ?? {}) };
  const mcp = { ...(own.mcp ?? {}) };
  if (t.remove) delete mcp[t.name];
  else {
    const scopes = t.scopes.split(/[\s,]+/).filter(Boolean);
    mcp[t.name] = { url: t.url, ...(t.login ? { login: t.login as ToolLogin } : {}), ...(t.clientId ? { clientId: t.clientId } : {}), ...(scopes.length ? { scopes } : {}) };
  }
  if (Object.keys(mcp).length) own.mcp = mcp; else delete own.mcp;
  return checked({ ...a, people: { ...a.people, [t.person]: own } });
}

/**
 * A copy of a preset with another model, effort or compaction (EN34 EN36): everything else of it stays, and it is named
 * after the preset and the difference, such as "Claude Code opus (high effort)". Who made it and when are the caller's.
 */
export function copyOf(base: Preset, change: { model?: string; effort?: string; compaction?: string | null }): Preset {
  const { madeBy: _by, madeAt: _at, description: _name, ...rest } = base;
  const next: Preset = { ...rest };
  const parts: Line[] = [];
  if (change.model !== undefined && change.model !== base.model) {
    next.model = change.model;
    // Whether a model sees images is read from its own listing; another model has not been read yet (VN20).
    delete next.images;
    parts.push(line("copyPartModel", { model: change.model }));
  }
  if (change.effort !== undefined && change.effort !== base.effort) { next.effort = change.effort; parts.push(line("copyPartEffort", { effort: change.effort })); }
  if (change.compaction !== undefined && (change.compaction ?? undefined) !== base.compaction) {
    if (change.compaction === null) delete next.compaction; else next.compaction = change.compaction;
    parts.push(line("copyPartCompaction", { compaction: change.compaction ?? line("copyCompactionHousehold") }));
  }
  return parts.length ? { ...next, description: line("presetCopyName", { preset: presetName(base), difference: parts.join(", ") }) } : base;
}

/**
 * The presets a chat on `base` may move to for another model or effort (EN34): the same engine, provider, payer and key,
 * with that model and effort; those that also keep its compaction and room first.
 */
export function presetsFitting(a: Agents, base: Preset, want: { model: string; effort: string }): Preset[] {
  const fits = a.presets.filter((p) => p.engine === base.engine && p.provider === base.provider && p.pays === base.pays && p.key === base.key
    && p.model === want.model && p.effort === want.effort && presetId(p) !== presetId(base));
  const same = (p: Preset) => (p.compaction === base.compaction ? 0 : 1) + (roomOf(p) === roomOf(base) ? 0 : 1);
  return fits.sort((x, y) => same(x) - same(y));
}

/**
 * The preset a chat names in plain words: its description, its engine and model, or a model it offers (EN24). Words that
 * fit a preset on a plan and one on a key are refused, never picked; so are words that fit several or none.
 */
export function presetNamedBy(a: Agents, words: string): { id: string; preset: Preset } | { refused: Line } {
  const w = words.trim().toLowerCase();
  const all = a.presets.map((p) => presetName(p)).join(", ");
  if (!w) return { refused: line("presetWordsNone", { words, presets: all }) };
  // A preset's whole name is that one preset, though the copies made from it start with it and run its engine and model (EN34).
  const whole = a.presets.filter((p) => presetName(p).toLowerCase() === w);
  if (whole.length === 1) return { id: presetId(whole[0]!), preset: whole[0]! };
  const fits = a.presets.filter((p) => [presetName(p), line("presetNamed", { engine: line(ENGINE_NAMES[p.engine]), model: p.model }), ...modelsOf(p)]
    .some((name) => name.toLowerCase() === w || name.toLowerCase().includes(w)));
  if (fits.length === 1) return { id: presetId(fits[0]!), preset: fits[0]! };
  if (!fits.length) return { refused: line("presetWordsNone", { words, presets: all }) };
  const named = fits.map((p) => presetName(p)).join(", ");
  const pays = new Set(fits.map((p) => p.pays));
  return { refused: line(pays.size > 1 ? "presetWordsPlanAndKey" : "presetWordsMany", { words, presets: named }) };
}

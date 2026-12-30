import { keychainLocked } from "./driver.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { line } from "../text/catalog.ts";
import { eraseIn, type Driver, type Launch, type Refusal, type TurnEvent } from "./driver.ts";
import type { SessionDriver, Speaker } from "./session.ts";

// Claude Code, driven headless: `claude -p --output-format stream-json`, its home the engine home of its login
// (CLAUDE_CONFIG_DIR), and the turn's own settings by its own flags, never written into that home: `--settings` for
// the permissions, `--mcp-config` with `--strict-mcp-config` for the servers, and
// `--setting-sources ""` so no user, project or local settings file loads.

/** The tools a chat on Claude Code has (EN19): files, shell, web search and web pages. Its own helpers are not among them (EN10). */
export const CLAUDE_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "WebSearch", "WebFetch"];

/**
 * The turn's settings (EN29 EN19 EN11): a chat's agent does whatever the Hub's account on the machine can, so there is no
 * sandbox and nothing denied, and the turn runs in `bypassPermissions`, the one mode that stops at no host or path.
 * Every tool it has and every MCP server it is handed is still allowed by name, the server's grant as `mcp__<name>__*`,
 * the one form Claude Code matches for every name.
 */
export function claudeSettings(l: Pick<Launch, "mcp">): { permissions: { allow: string[] }; sandbox: { enabled: false } } {
  return {
    permissions: { allow: [...CLAUDE_TOOLS, ...l.mcp.map((s) => `mcp__${s.name}__*`)] },
    sandbox: { enabled: false },
  };
}

/** What a tool was given, when the engine wrote it as an object. */
export const objectOf = (v: unknown): { input?: Record<string, unknown> } =>
  v && typeof v === "object" && !Array.isArray(v) ? { input: v as Record<string, unknown> } : {};

/**
 * The whole input one request read: its uncached part, what came from the cache and what went into it (the Messages
 * API's usage: input_tokens counts only what follows the last cache breakpoint); null when it says none.
 */
function inputOf(u: Record<string, unknown>): number | null {
  const read = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens].map((v) => (typeof v === "number" ? v : null));
  return read.every((x) => x === null) ? null : read.reduce<number>((a, b) => a + (b ?? 0), 0);
}

/**
 * What an assistant message's `error` says of the turn's provider (Agent SDK TypeScript reference, SDKAssistantMessage:
 * SDKAssistantMessageError; "A 429 against your quota is 'rate_limit'"): a refused login, a used-up plan, no credit, or
 * the provider failing.
 */
const ASSISTANT_ERRORS: Record<string, Refusal> = {
  authentication_failed: "login", oauth_org_not_allowed: "login",
  rate_limit: "plan", billing_error: "credit",
  server_error: "provider", overloaded: "provider",
};

/**
 * Its plan windows, from the stream's `rate_limit_event` (Agent SDK TypeScript reference, SDKRateLimitEvent:
 * `rate_limit_info` with `status`, `resetsAt` in Unix seconds and `utilization`). Each window keeps its own name, the
 * raw `rateLimitType`: `five_hour`, `seven_day`, `seven_day_opus` and `seven_day_sonnet` are each a limit of their own,
 * and `overage` is no plan window (claude-agent-sdk-python v0.2.189, types.py: RateLimitType; RateLimitInfo gives
 * `utilization` as a fraction from 0 to 1). The stream says no time of its own: a reading is as of when it is read. A refusal that names no window it knows still holds the plan until its reset.
 */
function windowOf(e: Record<string, unknown>): TurnEvent[] {
  const info = (e.rate_limit_info ?? {}) as { status?: unknown; resetsAt?: unknown; rateLimitType?: unknown; utilization?: unknown };
  const type = typeof info.rateLimitType === "string" ? info.rateLimitType : "";
  const rejected = info.status === "rejected";
  const name = CLAUDE_WINDOWS.includes(type) ? type : rejected && type !== "overage" ? "five_hour" : null;
  const out: TurnEvent[] = [];
  if (name) {
    out.push({ kind: "window", window: {
      name, used: typeof info.utilization === "number" ? info.utilization * 100 : rejected ? 100 : null,
      resets: typeof info.resetsAt === "number" ? new Date(info.resetsAt * 1000) : null, rejected,
    } });
  }
  if (rejected && type !== "overage") out.push({ kind: "refused", as: "plan" });
  return out;
}

const CLAUDE_WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

export const claudeDriver: Driver = {
  engine: "claude-code",
  program: "claude",
  // Claude Code runs on a Claude plan only (EN02): no key ever reaches it.
  keyVariable: "",
  // A tool_use block comes in the assistant message that asks for the tool, before it runs; its result comes after, in
  // a user message of its own (the Agent SDK's message stream, which `--output-format stream-json` writes).
  startsReported: true,
  start(l) {
    const servers: Record<string, unknown> = {};
    for (const s of l.mcp) servers[s.name] = s.url ? { type: "http", url: s.url } : { command: s.command, args: s.args ?? [], env: s.env ?? {} };
    const settings = claudeSettings(l);
    return {
      servers: l.mcp.map((s) => s.name),
      permissions: settings.permissions.allow.map((rule) => ({ tool: null, rule })),
      args: [
        "-p", "--output-format", "stream-json", "--verbose",
        "--model", l.model, "--effort", l.preset.effort,
        "--setting-sources", "", "--settings", JSON.stringify(settings),
        "--strict-mcp-config", "--mcp-config", JSON.stringify({ mcpServers: servers }),
        // Read only: "" turns every built-in tool off (CLI reference, --tools: `""` to disable all tools).
        "--tools", l.readOnly ? "" : CLAUDE_TOOLS.join(","),
        "--disable-slash-commands", "--permission-mode", "bypassPermissions",
        ...(l.session ? ["--resume", l.session] : []),
      ],
      env: {
        CLAUDE_CONFIG_DIR: l.engineHome,
        // Claude Code env-vars: removes run_in_background and automatic backgrounding in one-shot turns.
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
        // Claude's internal task files ignore TMPDIR on macOS (Claude Code environment-variable reference).
        ...(l.tmp ? { CLAUDE_CODE_TMPDIR: l.tmp } : {}),
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", DISABLE_AUTOUPDATER: "1",
      },
      // The prompt goes on its input: after `--tools`, which takes several values, an argument would be read as a tool.
      stdin: l.prompt,
    };
  },
  read(e) {
    const out: TurnEvent[] = [];
    if (e.type === "system" && e.subtype === "init" && typeof e.model === "string") out.push({ kind: "model", model: e.model });
    if (e.type === "system" && e.subtype === "init" && typeof e.session_id === "string") out.push({ kind: "session", id: e.session_id });
    if (e.type === "rate_limit_event") out.push(...windowOf(e));
    if (e.type === "assistant" && typeof e.error === "string" && Object.hasOwn(ASSISTANT_ERRORS, e.error)) out.push({ kind: "refused", as: ASSISTANT_ERRORS[e.error]! });
    if (e.type === "assistant") {
      const m = e.message as { model?: unknown; content?: unknown; usage?: Record<string, unknown> } | undefined;
      if (typeof m?.model === "string" && m.model && !e.parent_tool_use_id) out.push({ kind: "model", model: m.model });
      // The conversation's size is what the last request of the main loop read: each top-level assistant message
      // carries its own request's usage, whose input and cache counts are exact, while the result's usage is the
      // turn's sum over every request (Agent SDK docs, "Track cost and usage": per-step usage, cumulative result).
      if (m?.usage && !e.parent_tool_use_id) out.push({ kind: "tokens", input: null, output: null, cached: null, context: inputOf(m.usage) });
      for (const b of Array.isArray(m?.content) ? m.content : []) {
        const block = b as { type?: unknown; text?: unknown; name?: unknown; input?: unknown };
        if (block.type === "text" && typeof block.text === "string") out.push({ kind: "text", text: block.text });
        // A tool_use block carries what the tool was given as `input` (the Messages API's tool use content block).
        if (block.type === "tool_use" && typeof block.name === "string") out.push({ kind: "tool", name: block.name, ...objectOf(block.input), ...(typeof (block as { id?: unknown }).id === "string" ? { id: (block as { id: string }).id } : {}) });
      }
    }
    // A tool's result comes in a user message of its own, after the tool ran (Agent SDK: SDKUserMessage, a `tool_result` block).
    if (e.type === "user") {
      const m = e.message as { content?: unknown } | undefined;
      for (const b of Array.isArray(m?.content) ? m.content : []) {
        const r = b as { type?: unknown; tool_use_id?: unknown };
        if (r.type === "tool_result") out.push({ kind: "toolEnd", ...(typeof r.tool_use_id === "string" ? { id: r.tool_use_id } : {}) });
      }
    }
    if (e.type === "result") {
      // A resumed task notification can finish before the actual prompt starts (2.1.335, night c1/s8w).
      if ((e.origin as { kind?: string } | undefined)?.kind === "task-notification") return out;
      const u = (e.usage ?? {}) as Record<string, unknown>;
      const n = (v: unknown) => (typeof v === "number" ? v : null);
      const fresh = [n(u.input_tokens), n(u.cache_creation_input_tokens)];
      out.push({ kind: "tokens", input: fresh.every((x) => x === null) ? null : fresh.reduce<number>((a, b) => a + (b ?? 0), 0), output: n(u.output_tokens), cached: n(u.cache_read_input_tokens), context: null });
      // The turn's cost at API prices, also on a plan (SDKResultMessage: total_cost_usd, an estimate in dollars).
      if (typeof e.total_cost_usd === "number") out.push({ kind: "cost", usd: e.total_cost_usd, cumulative: true });
      // 2.1.335 reports per-result costs even when restoring an older session counter (night c1/s8w).
      const perResult = e.model_usage_since_last_result;
      if (perResult && typeof perResult === "object" && !Array.isArray(perResult)) {
        const costs = Object.values(perResult).map((u) => (u as { costUSD?: unknown } | null)?.costUSD);
        if (costs.every((c): c is number => typeof c === "number" && Number.isFinite(c) && c >= 0)) {
          out.push({ kind: "cost", usd: costs.reduce((a, b) => a + b, 0) });
        }
      }
      // A refused login ends with `subtype: "success"` and `is_error: true`, its result the why; an error subtype
      // (`error_during_execution` and the like) carries its why in `errors`.
      const errors = Array.isArray(e.errors) ? e.errors.filter((x): x is string => typeof x === "string") : [];
      const failed = e.is_error === true || (typeof e.subtype === "string" && e.subtype.startsWith("error"));
      const why = errors.length ? errors.join("\n") : String(e.result ?? "");
      // A login its keychain holds, locked: refused as a login, which the login's seam tells apart by these words (SR16).
      if (failed && keychainLocked(why) && !out.some((x) => x.kind === "refused")) out.push({ kind: "refused", as: "login" });
      out.push(failed ? { kind: "end", ok: false, error: why } : { kind: "end", ok: true, text: String(e.result ?? "") });
    }
    return out;
  },
  /**
   * Claude Code refuses no effort: one it does not know is a warning on its error stream, and the session runs on its
   * default effort (2.1.337: "Unknown --effort value '<effort>' ... ignoring it and using the default effort. Valid
   * values: low, medium, ..."). That warning is its refusal, and its valid values are its list.
   */
  effortIgnored(said, effort) {
    // The warning is its refusal once its line is whole, so a line read in parts is never taken half; the values it
    // names, when it names any, are its list. Only a line that starts with it, as Claude Code writes it, and quotes the
    // effort the run was started with is its refusal of that effort: no other words on its error stream hold a setup.
    const quoted = effort.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const warned = new RegExp(`^(?:Warning: )?Unknown --effort value '${quoted}'([^\n]*)\n`, "m").exec(said);
    if (!warned) return null;
    const values = /Valid values: ([^\n]*)/.exec(warned[1]!)?.[1]!.replace(/[.\s]+$/, "");
    return values ? values.split(",").map((e) => e.trim()).filter(Boolean) : [];
  },
  versionEnv: (dir) => ({ CLAUDE_CONFIG_DIR: dir, DISABLE_AUTOUPDATER: "1" }),
  /** Its transcript, `projects/<project>/<session>.jsonl` in its home (Claude Code's docs, "Explore the .claude directory"). */
  has: async (l, session) => {
    const projects = join(l.engineHome, "projects");
    try { return readdirSync(projects).some((p) => existsSync(join(projects, p, `${session}.jsonl`))); } catch { return false; }
  },
  /**
   * Everything it keeps of one session, each named by the session's ID (Claude Code's docs, "Explore the .claude
   * directory", Application data): in `projects/<project>/` the transcript `<session>.jsonl`, its set-aside copies
   * `<session>.orphaned-*` and `<session>.jsonl.superseded-*` and its folder `<session>/` (subagents, tool results, MCP
   * tasks); and the per-session `file-history/`, `session-env/`, `tasks/`, `debug/`, `image-cache/`, `uploads/` and
   * `dev-mods/` entries, which `claude purge` deletes with a project (2.1.332's help: purge).
   */
  erase: (home, session) => eraseIn(home, [["projects", 1], ...SESSION_FOLDERS.map((f): [string, number] => [f, 0])], (name) => name === session || name.startsWith(`${session}.`)),
};

const SESSION_FOLDERS = ["file-history", "session-env", "tasks", "debug", "image-cache", "uploads", "dev-mods"];

/**
 * Claude Code as a chat runs it, kept running or for one message (EN33 MS34): the same headless start with
 * `--input-format stream-json`, "realtime streaming input" (2.1.332's help), so one process takes each message as a
 * user message line on its input and ends each turn with its own `result` (Agent SDK, "Streaming input":
 * SDKUserMessage; "Track cost and usage": in streaming input mode each turn emits its own result). It says its
 * session and model once, in its `system` `init`. A user message written while a turn runs is read between two steps
 * of it, after a tool's result, and that turn's one result covers it; one that no further step came for is answered
 * in a turn of its own right after. `--replay-user-messages` writes each message back, under the ID it was given, at
 * the moment the model gets it (2.1.332 and 2.1.358, both watched).
 */
export const claudeSession: SessionDriver = {
  base: claudeDriver,
  startsReported: true,
  opensLookup: false,
  start(l) {
    const s = claudeDriver.start(l);
    const { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: _background, ...env } = s.env;
    return { ...s, env: l.kept ? env : s.env, args: [...s.args, "--input-format", "stream-json", "--replay-user-messages"], stdin: undefined };
  },
  speaker(): Speaker {
    let session: string | null = null;
    let model: string | null = null;
    const unread = new Map<string, number>();
    const said = (prompt: string) => ({ type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null, session_id: session ?? "" });
    return {
      open: async (_io, o) => { session = o.session; return { session: o.session }; },
      send: (io, prompt) => io.send(said(prompt)),
      add(io, message, prompt) {
        const uuid = randomUUID();
        unread.set(uuid, message);
        io.send({ ...said(prompt), uuid });
        return true;
      },
      holds: () => unread.size > 0,
      opening: () => [...(session ? [{ kind: "session", id: session } as const] : []), ...(model ? [{ kind: "model", model } as const] : [])],
      read(m) {
        const out = claudeDriver.read(m);
        const taken = m.type === "user" && m.isReplay === true ? unread.get(String(m.uuid)) : undefined;
        if (taken !== undefined) { unread.delete(String(m.uuid)); out.push({ kind: "took", message: taken }); }
        // Its result names the session too: a turn whose `init` came before it began still learns it (SDKResultMessage).
        if (m.type === "result" && typeof m.session_id === "string" && m.session_id) out.unshift({ kind: "session", id: m.session_id });
        for (const e of out) {
          if (e.kind === "session") session ??= e.id;
          if (e.kind === "model" && m.type === "system") model = e.model;
        }
        return out;
      },
    };
  },
};

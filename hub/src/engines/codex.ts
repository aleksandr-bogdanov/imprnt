import { linkFree } from "../home.ts";
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { objectOf } from "./claude.ts";
import { line, type Line } from "../text/catalog.ts";
import { eraseIn, type StreamDriver, type Launch, type PermissionRule, type Refusal, type TurnEvent } from "./driver.ts";
import type { Io, Opening, SessionDriver, Speaker } from "./session.ts";
import { KEY_ENDPOINTS, type Preset } from "./presets.ts";

// Codex, driven headless: `codex exec --json`, its home the engine home of its login (CODEX_HOME), where its login
// lives. The turn's own settings come in as `-c` overrides with `--ignore-user-config`, so the config.toml of that home
// is never read and nothing is written into it; Codex still reads its login from CODEX_HOME.

/** A TOML value, as `-c key=value` reads its value: strings, numbers, booleans, lists and inline tables. */
export function toml(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(toml).join(", ")}]`;
  if (value && typeof value === "object") return `{ ${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)} = ${toml(v)}`).join(", ")} }`;
  return JSON.stringify(String(value));
}

export const CODEX_KEY_VARIABLE = "HUB_CODEX_KEY";

/**
 * What a failed turn's words say of its provider, by Codex's own error texts (rust-v0.163.0). The plan used up:
 * UsageLimitReachedError's "You've hit your usage limit" (protocol/src/error.rs). No credit: QuotaExceeded's "Quota
 * exceeded. Check your plan and billing details.", which Codex gives only for an `insufficient_quota` or
 * `credit_balance_exhausted` error (codex-api/src/api_bridge.rs). A refused login: a refresh refused for good, each
 * of whose messages starts "Your access token could not be refreshed" (login/src/auth/manager.rs,
 * REFRESH_TOKEN_EXPIRED_MESSAGE and its siblings), also on its error stream at the end, or "unexpected status 401".
 * The provider failing: a 5xx, a dropped or unreadable stream, a failed connection, retries used up, high demand, a
 * model at capacity, a timeout or an upstream throttle, "rate limit exceeded: ..." (protocol/src/error.rs: Stream,
 * ResponseStreamFailed, ConnectionFailed, RetryLimit, InternalServerError, ServerOverloaded, RequestTimeout, and
 * RateLimitExceeded, "a retryable upstream rate limit received inside the response stream").
 */
export function codexRefusal(said: string): Refusal | null {
  if (/hit your usage limit/i.test(said)) return "plan";
  if (/quota exceeded\. check your plan and billing details/i.test(said)) return "credit";
  if (/access token could not be refreshed|unexpected status 401\b|not logged in/i.test(said)) return "login";
  if (/unexpected status 5\d\d\b|stream disconnected before completion|error while reading the server response|connection failed:|exceeded retry limit|experiencing high demand|at capacity|request timed out|rate limit exceeded:/i.test(said)) return "provider";
  return null;
}

/** The provider a preset runs on in Codex: its own on a plan, the Hub's named one that reads the key on a key (EN02). */
const codexProvider = (preset: Preset, keyed: boolean): string => (keyed ? `hub_${preset.provider}` : preset.provider);

/** A turn's configuration as `-c` overrides, the same for a turn per message and for a kept-running session. */
function codexSetup(l: Launch): { overrides: string[]; servers: string[]; permissions: PermissionRule[] } {
  const servers: Record<string, unknown> = {};
  // Codex 0.163.0 config.schema.json, McpServer: headless approval_policy=never otherwise refuses MCP calls.
  // https://developers.openai.com/codex/config-reference/#mcp_serversiddefault_tools_approval_mode
  for (const s of l.mcp) servers[s.name] = { ...(s.url ? { url: s.url } : { command: s.command, args: s.args ?? [], env: s.env ?? {} }), default_tools_approval_mode: "approve" };
  // On a plan Codex uses the ChatGPT login in its home, kept in a file there and never in the keychain; only a preset
  // that pays with a key names a provider that reads one, from the one variable the Hub sets (EN02).
  const provider = codexProvider(l.preset, l.keyVariable !== null);
  const paid = l.keyVariable === null
    ? { model_provider: l.preset.provider, forced_login_method: "chatgpt", cli_auth_credentials_store: "file" }
    : {
      model_provider: provider,
      model_providers: { [provider]: { name: l.preset.provider, base_url: KEY_ENDPOINTS[l.preset.provider] ?? "", env_key: l.keyVariable, wire_api: "responses" } },
    };
  const config: Record<string, unknown> = {
    model: l.model,
    model_reasoning_effort: l.preset.effort,
    ...paid,
    approval_policy: "never",
    web_search: "disabled",
    // Its own helpers are off (EN10).
    agents: { enabled: false },
    features: { apps: false, hooks: false, remote_plugin: false },
    memories: { generate_memories: false, use_memories: false },
    mcp_servers: servers,
  };
  const overrides = Object.entries(config).flatMap(([k, v]) => ["-c", `${k}=${toml(v)}`]);
  return {
    overrides, servers: l.mcp.map((s) => s.name),
    permissions: [{ tool: "sandbox", rule: "danger-full-access" },
      ...(["approval_policy", "web_search"] as const).map((k) => ({ tool: k, rule: toml(config[k]) }))],
  };
}

/** The items that are a tool's run, as exec writes them (exec_events.rs, ThreadItemDetails). */
const TOOL_ITEMS = ["command_execution", "file_change", "web_search", "mcp_tool_call"];

export const codexDriver: StreamDriver = {
  keyVariable: CODEX_KEY_VARIABLE,
  refusal: codexRefusal,
  start(l) {
    const { overrides, servers, permissions } = codexSetup(l);
    return {
      servers, permissions,
      // `exec resume <id>` goes on with a conversation; the options stay before the subcommand, as exec's usage puts them.
      // Read only: the read-only sandbox writes nothing and reaches no network (Codex docs, Sandbox and approvals), and the
      // shell tool is off (`features.shell_tool`).
      args: ["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "--sandbox", l.readOnly ? "read-only" : "danger-full-access", ...overrides,
        ...(l.readOnly ? ["-c", "features.shell_tool=false"] : []), ...(l.session ? ["resume", l.session] : []), "-"],
      env: { CODEX_HOME: l.engineHome },
      stdin: l.prompt,
    };
  },
  read(e) {
    const out: TurnEvent[] = [];
    const item = e.item as Record<string, unknown> | undefined;
    if (e.type === "thread.started" && typeof e.thread_id === "string") out.push({ kind: "session", id: e.thread_id });
    if (e.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") out.push({ kind: "text", text: item.text });
    // Every tool when it starts, before it runs, a file change too, and only then: its completion is the same call
    // (codex-rs/core/src/tools/events.rs: ToolEmitter::begin starts a file-change item before its caller applies the
    // patch, and finish completes it; exec's event_processor_with_jsonl_output.rs writes them as `item.started` and
    // `item.completed`, rust-v0.163.0). What each item was given, by its
    // own fields (codex-rs/exec/src/exec_events.rs: CommandExecutionItem.command, FileChangeItem.changes[].path,
    // WebSearchItem.query, McpToolCallItem.arguments). A plan's first version starts a `todo_list` item and each change
    // of it updates that item, each one a plan step; its completion at the turn's end is none.
    if ((e.type === "item.started" || e.type === "item.updated") && item?.type === "todo_list") out.push({ kind: "tool", name: "update_plan" });
    // A tool's completion is the same call ending (exec_events.rs: `item.completed` of the item `item.started` began).
    if (e.type === "item.completed" && item && TOOL_ITEMS.includes(String(item.type))) out.push({ kind: "toolEnd", ...(typeof item.id === "string" ? { id: item.id } : {}) });
    if (e.type === "item.started" && item) {
      const first = item.type === "file_change" && Array.isArray(item.changes) ? (item.changes[0] as { path?: unknown } | undefined) : undefined;
      const name = item.type === "command_execution" ? "shell" : item.type === "web_search" ? "web_search" : item.type === "file_change" ? "edit"
        : item.type === "mcp_tool_call" ? `mcp__${String(item.server)}__${String(item.tool)}` : null;
      const input = item.type === "command_execution" && typeof item.command === "string" ? { input: { command: item.command } }
        : item.type === "web_search" && typeof item.query === "string" ? { input: { query: item.query } }
        : typeof first?.path === "string" ? { input: { path: first.path } }
        : item.type === "mcp_tool_call" ? objectOf(item.arguments) : {};
      if (name) out.push({ kind: "tool", name, ...input, ...(typeof item.id === "string" ? { id: item.id } : {}) });
    }
    if (e.type === "turn.completed") {
      const u = (e.usage ?? {}) as Record<string, unknown>;
      const n = (v: unknown) => (typeof v === "number" ? v : null);
      // No conversation size: this usage is the thread's running total over all its requests (exec's
      // event_processor_with_jsonl_output.rs, usage_from_last_total reads ThreadTokenUsage.total, not .last), and its
      // input_tokens holds the cached input as well (protocol.rs, TokenUsage::non_cached_input; rust-v0.163.0). The
      // chat's stored text counts instead (CH45).
      out.push({ kind: "tokens", input: n(u.input_tokens), output: n(u.output_tokens), cached: n(u.cached_input_tokens), context: null }, { kind: "end", ok: true });
    }
    const error = e.type === "error" ? e.message : e.type === "turn.failed" ? (e.error as { message?: unknown } | undefined)?.message : undefined;
    const refusal = typeof error === "string" ? codexRefusal(error) : null;
    if (refusal) out.push({ kind: "refused", as: refusal });
    if (e.type === "turn.failed" || e.type === "error") out.push({ kind: "end", ok: false, ...(typeof error === "string" ? { error } : {}) });
    return out;
  },
  versionEnv: (dir) => ({ CODEX_HOME: dir }),
  /** Its rollout file, as `erase` finds it: `sessions/<y>/<m>/<d>/rollout-<time>-<thread>.jsonl`, or archived (rust-v0.163.0). */
  has: async (home, session) => {
    const mine = (name: string) => name.startsWith("rollout-") && (name.includes(`-${session}.jsonl`) || name.includes(`-${session}_`));
    const walk = (dir: string, depth: number): boolean => {
      let names: string[];
      try { names = readdirSync(dir); } catch { return false; }
      return names.some((n) => mine(n) || (depth > 0 && walk(join(dir, n), depth - 1)));
    };
    return walk(join(home, "sessions"), 3) || walk(join(home, "archived_sessions"), 3);
  },
  /**
   * Its rollout file: `sessions/<year>/<month>/<day>/rollout-<time>-<thread>.jsonl` under its home, `_<rollout>` before
   * the end after a revert and `.zst` after it once compressed, and the same names under `archived_sessions/`
   * (codex-rs/rollout, recorder.rs precompute_new_rollout_path and RolloutFileName, compression.rs, lib.rs
   * SESSIONS_SUBDIR and ARCHIVED_SESSIONS_SUBDIR, rust-v0.163.0).
   */
  erase: (home, session) => [
    ...eraseIn(home, [["sessions", 3], ["archived_sessions", 3]],
      (name) => name.startsWith("rollout-") && (name.includes(`-${session}.jsonl`) || name.includes(`-${session}_`))),
    ...outOfIndex(home, session),
    ...stateDatabase(home),
  ],
};

/**
 * Its session index, `session_index.jsonl` in its home: one JSON line per name given to a thread, `{ id, thread_name,
 * updated_at }`. The thread's lines go and every other thread's stay, written as Codex itself writes it, a whole new
 * file put in its place (codex-rs/rollout/src/session_index.rs, SESSION_INDEX_FILE and remove_thread_name_entries,
 * rust-v0.163.0). A file that is a link is not written through, nor is one at the new file's name.
 */
function outOfIndex(home: string, session: string): Line[] {
  const path = join(home, "session_index.jsonl");
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return [];
  if (!entry.isFile()) return [line("partNotErased", { path })];
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim());
  const id = (l: string) => { try { return (JSON.parse(l) as { id?: unknown }).id; } catch { return undefined; } };
  const kept = lines.filter((l) => id(l) !== session);
  if (kept.length === lines.length) return [];
  // The new file is made, never opened: a file or a link already at its name is left as it is, and the index with it.
  const next = `${path}.tmp`;
  try { writeFileSync(next, kept.map((l) => `${l}\n`).join(""), { mode: 0o600, flag: "wx" }); } catch { return [line("partNotErased", { path })]; }
  try { renameSync(next, path); } catch { rmSync(next, { force: true }); return [line("partNotErased", { path })]; }
  return [];
}

/**
 * Runtime databases live in its SQLite home, which defaults to codex_home (rust-v0.163.0, state/src/sqlite.rs and
 * core/src/config/mod.rs). They can retain conversation data; the Hub opens no engine's database, so deletion names
 * every database and sidecar that remains (CH25).
 */
function stateDatabase(home: string): Line[] {
  // Every runtime database in rust-v0.163.0 state/src/sqlite.rs, including recovery copies and WAL sidecars.
  const databases = ["state_5.sqlite", "logs_2.sqlite", "goals_1.sqlite", "memories_1.sqlite", "memories_v2_1.sqlite", "queue_1.sqlite", "thread_history_1.sqlite"];
  if (!lstatSync(home, { throwIfNoEntry: false })) return [];
  return readdirSync(home).filter((name) => databases.some((db) => name === db || name.startsWith(`${db}-`) || name.startsWith(`${db}.`)))
    .map((name) => line("partCodexState", { path: join(home, name) }));
}

/**
 * Codex kept running (EN33): `codex app-server`, its JSON-RPC 2.0 over stdio, one message per line, the "jsonrpc" field
 * left out (rust-v0.163.0: cli/src/main.rs AppServerCommand, `--listen stdio://` the default; app-server-protocol/src/
 * rpc.rs). The same `-c` overrides as a turn per message, which `-c` takes for every subcommand. Its handshake is
 * `initialize` then `initialized`; `thread/resume` with the thread's ID, or for a fresh conversation `thread/start` at
 * its first turn, opens the conversation in the session's folder with the same sandbox and approvals and the setup's
 * model, provider and effort; each message is a `turn/start`, whose items come as `item/started` and
 * `item/completed`, the thread's token totals as `thread/tokenUsage/updated`, and whose end is `turn/completed` with
 * the turn's status, `completed`, `failed` or `interrupted` (protocol/common.rs; v2/thread.rs, turn.rs, item.rs,
 * thread_data.rs). Its app server has no `--ignore-user-config`: a `config.toml` in the engine home of its login is read
 * as the user layer beneath the `-c` overrides, and its tables are merged with theirs key by key, so a server or a
 * writable root it names would stay (codex-rs/config/src/loader/mod.rs: load_config_layers_state pushes the user layer
 * before the session flags; merge.rs merge_toml_values, "Merge config `overlay` into `base`", recursively). The Hub
 * writes none there, so one that is there, a link to one included, is a person's and refused. `turn/steer` adds a
 * message to the running turn, which goes on until it has answered it too; its response says the turn took it, and an
 * error that no such turn runs (Codex docs, App Server, "Steer an active turn"; codex-cli 0.179.0, watched).
 */
export const codexSession: SessionDriver = {
  base: codexDriver,
  refusal: codexRefusal,
  homeRefused: (home) => (lstatSync(join(home, "config.toml"), { throwIfNoEntry: false }) ? line("sessionConfigRefused") : null),
  start(l) {
    const { overrides, servers, permissions } = codexSetup(l);
    return { servers, permissions, args: ["app-server", "--listen", "stdio://", ...overrides], env: { CODEX_HOME: l.engineHome } };
  },
  // ThreadResumeParams.path (rust-v0.163.0) resumes a rollout without borrowing that home's authentication.
  resumePath(root, home, session) {
    const walk = (dir: string, depth: number): string | null => {
      if (linkFree(root, dir) !== "ok") return null;
      for (const name of readdirSync(dir).sort().reverse()) {
        const path = join(dir, name);
        if (name.startsWith("rollout-") && (name.includes(`-${session}.jsonl`) || name.includes(`-${session}_`)) && linkFree(root, path, "file") === "ok") return path;
        if (depth && linkFree(root, path) === "ok") { const found = walk(path, depth - 1); if (found) return found; }
      }
      return null;
    };
    return walk(join(home, "sessions"), 3) ?? walk(join(home, "archived_sessions"), 3);
  },
  speaker(): Speaker {
    let thread: string | null = null;
    let model: string | null = null;
    let setup: Opening | null = null;
    let usage: Record<string, unknown> | null = null;
    let io: Io;
    // The turn running, and the messages for it. One is added once a tool has ended, when a step always follows: added
    // while the agent writes its answer, it would get an answer of its own that takes the first one's place.
    let running: string | null = null;
    const waiting = new Map<number, string>();
    const steered: number[] = [];
    /**
     * The setup every open names, as request overrides: a resumed thread otherwise goes on with the model, provider and
     * effort it was made with, whatever the process was started with (thread_processor.rs, merge_persisted_resume_metadata
     * and has_model_resume_override: any one of them sent takes none of the persisted ones; v2/thread.rs
     * ThreadResumeParams and ThreadStartParams `model`, `modelProvider`, `config`). Codex has no default effort to go
     * back to: every preset on it names one (EN25).
     */
    const thread0 = (o: Opening) => ({
      cwd: o.cwd, approvalPolicy: "never", sandbox: "danger-full-access",
      model: o.model, modelProvider: codexProvider(o.preset, o.keyed), config: { model_reasoning_effort: o.preset.effort },
    });
    /** The thread an open names, and the model Codex says it runs (ThreadStartResponse and ThreadResumeResponse `model`). */
    const opened = (r: Record<string, unknown>): string | null => {
      const id = (r.result as { thread?: { id?: unknown } } | undefined)?.thread?.id;
      const m = (r.result as { model?: unknown } | undefined)?.model;
      if (typeof m === "string" && m) model = m;
      return typeof id === "string" ? id : null;
    };
    return {
      async open(channel, o) {
        io = channel;
        setup = o;
        const init = await io.request("initialize", { clientInfo: { name: "imprnt_hub", title: "imprnt Hub", version: "0.0.0" }, ...(o.sessionPath ? { capabilities: { experimentalApi: true } } : {}) });
        if (init.error) return { failed: String(init.error.message ?? "") };
        io.send({ method: "initialized" });
        // A fresh thread is started by the first turn, never before: a thread no turn used is one a delete never finds (CH23).
        if (!o.session) return { session: null };
        const r = await io.request("thread/resume", { threadId: o.session, ...(o.sessionPath ? { path: o.sessionPath } : {}), ...thread0(o) });
        const id = opened(r as Record<string, unknown>);
        if (r.error || id === null) return { failed: String(r.error?.message ?? "") };
        thread = id;
        return { session: id };
      },
      add(_io, message, prompt) {
        if (running === null) return false;
        waiting.set(message, prompt);
        return true;
      },
      send: (io, prompt) => {
        // What the turn before was handed and did not read is the chat's next message, never this turn's as well.
        waiting.clear();
        steered.length = 0;
        const turn = () => { void io.request("turn/start", { threadId: thread, input: [{ type: "text", text: prompt, text_elements: [] }] }); };
        if (thread) return turn();
        void io.request("thread/start", thread0(setup!)).then((r) => {
          const id = r.error ? null : opened(r as Record<string, unknown>);
          if (id !== null) { thread = id; turn(); }
        });
      },
      // Each turn says the thread it runs and the model Codex runs it on, which settlement holds to the preset (EN28).
      opening: () => [...(thread ? [{ kind: "session", id: thread } as const] : []), ...(model ? [{ kind: "model", model } as const] : [])],
      read(m, answered) {
        const out: TurnEvent[] = [];
        const p = (m.params ?? {}) as Record<string, unknown>;
        const item = p.item as Record<string, unknown> | undefined;
        const fail = (message: string) => {
          const refusal = codexRefusal(message);
          if (refusal) out.push({ kind: "refused", as: refusal });
          out.push({ kind: "end", ok: false, error: message });
        };
        if ((answered === "turn/start" || answered === "thread/start") && m.error) fail(String((m.error as { message?: unknown }).message ?? ""));
        if (answered === "thread/start" && !m.error) {
          const id = opened(m);
          if (id === null) fail("");
          else { thread = id; out.push({ kind: "session", id }, ...(model ? [{ kind: "model", model } as const] : [])); }
        }
        if (answered === "turn/steer") {
          const message = steered.shift();
          if (!m.error && message !== undefined) out.push({ kind: "took", message });
        }
        if (m.method === "turn/started") running = String((p.turn as { id?: unknown } | undefined)?.id ?? "") || null;
        if (m.method === "turn/completed") running = null;
        // Each tool as it starts, before it runs, with what it was given (v2/item.rs ThreadItem: CommandExecution
        // `command`, FileChange `changes[].path`, McpToolCall `server` `tool` `arguments`, WebSearch `query`); a plan
        // step as each version of the plan comes (`turn/plan/updated`).
        if (m.method === "turn/plan/updated") out.push({ kind: "tool", name: "update_plan" });
        if (m.method === "item/started" && item) {
          const first = item.type === "fileChange" && Array.isArray(item.changes) ? (item.changes[0] as { path?: unknown } | undefined) : undefined;
          const name = item.type === "commandExecution" ? "shell" : item.type === "webSearch" ? "web_search" : item.type === "fileChange" ? "edit"
            : item.type === "mcpToolCall" ? `mcp__${String(item.server)}__${String(item.tool)}` : null;
          const input = item.type === "commandExecution" && typeof item.command === "string" ? { input: { command: item.command } }
            : item.type === "webSearch" && typeof item.query === "string" ? { input: { query: item.query } }
            : typeof first?.path === "string" ? { input: { path: first.path } }
            : item.type === "mcpToolCall" ? objectOf(item.arguments) : {};
          if (name) out.push({ kind: "tool", name, ...input, ...(typeof item.id === "string" ? { id: item.id } : {}) });
        }
        if (m.method === "item/completed" && item?.type === "agentMessage" && typeof item.text === "string") out.push({ kind: "text", text: item.text });
        if (m.method === "item/completed" && item && ["commandExecution", "fileChange", "webSearch", "mcpToolCall"].includes(String(item.type))) {
          out.push({ kind: "toolEnd", ...(typeof item.id === "string" ? { id: item.id } : {}) });
          for (const [message, prompt] of waiting) {
            steered.push(message);
            void io.request("turn/steer", { threadId: thread, expectedTurnId: running, input: [{ type: "text", text: prompt, text_elements: [] }] });
          }
          waiting.clear();
        }
        // The thread's running totals, as a turn per message reports them, which the turn's own tokens are worked out from (LG19).
        if (m.method === "thread/tokenUsage/updated") usage = ((p.tokenUsage as { total?: Record<string, unknown> } | undefined)?.total) ?? usage;
        if (m.method === "turn/completed") {
          const turn = (p.turn ?? {}) as { status?: unknown; error?: { message?: unknown } | null };
          const n = (v: unknown) => (typeof v === "number" ? v : null);
          if (usage) out.push({ kind: "tokens", input: n(usage.inputTokens), output: n(usage.outputTokens), cached: n(usage.cachedInputTokens), context: null });
          if (turn.status === "completed") out.push({ kind: "end", ok: true });
          else fail(typeof turn.error?.message === "string" ? turn.error.message : String(turn.status ?? ""));
        }
        return out;
      },
      // Nothing is left to ask with approvals at `never`; anything it asks anyway is refused (JSON-RPC's method not found).
      answer: (m) => ({ id: m.id, error: { code: -32601, message: "not answered by the Hub" } }),
    };
  },
};

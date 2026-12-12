import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { HubError } from "../errors.ts";
import { opencodeReady } from "./opencode-ready.ts";
import { homeAt, writeInHome, linkFree } from "../home.ts";
import { dirname, join } from "node:path";
import { objectOf } from "./claude.ts";
import { line } from "../text/catalog.ts";
import type { Driver, Refusal, TurnEvent } from "./driver.ts";
import type { Io, Opening, SessionDriver, Speaker } from "./session.ts";

// OpenCode, driven headless: `opencode run --standalone --format json`, a private server of its own for this run and
// never the background service, so no other configuration or key is in play. Its data, state and cache folders are the
// engine home of its login (the XDG folders it reads), and the turn's whole configuration comes in one variable for
// this one run, so nothing of the person's is loaded and nothing is written into that home.

/** The one variable OpenCode's key travels in; the configuration names it and never holds the key (EN18). */
export const OPENCODE_KEY_VARIABLE = "HUB_OPENCODE_API_KEY";

/**
 * The permissions, deny by default, last matching rule winning: files and shell, web pages, every MCP server handed
 * over (EN19 EN11), its own helpers denied by the one switch `task`, which OpenCode 2.1.4 reads as its `subagent`
 * action (EN10), and file edits denied in the Hub's home as one tree (EN29). OpenCode matches a path outside the
 * working folder by its absolute path as written, never through its links (2.1.4, core/src/file-access.ts), `*`
 * standing for anything, so the home is denied under each of its names. Its shell has no sandbox of its own, so the
 * shell is not held by these rules. Nothing is left to ask: a headless turn that asks waits for nobody.
 */
export function openCodePermissions(servers: string[], homeNames: string[]): Record<string, unknown> {
  const edit: Record<string, string> = { "*": "allow" };
  for (const n of homeNames) { edit[n] = "deny"; edit[`${n}/*`] = "deny"; }
  const permission: Record<string, unknown> = {
    "*": "deny", bash: "allow", read: { "*": "allow" }, list: "allow", glob: "allow", grep: "allow", edit, webfetch: "allow",
  };
  for (const s of servers) permission[`${s}_*`] = "allow";
  for (const k of ["task", "skill", "question", "doom_loop", "todowrite", "websearch"]) permission[k] = "deny";
  permission.external_directory = { "*": "allow" };
  return permission;
}

/**
 * What its error event says of its provider. The run's `error` is the session's error, `{ type, message, status,
 * response: { body } }` (OpenCode 2.1.4: cli/src/run/noninteractive.ts writes it whole; schema/src/session-error.ts;
 * core/src/session/to-session-error.ts sets its type from its reading of the provider's answer and keeps the
 * provider's body as `response.body`). No credit only where the provider's own body says so, read before any status:
 * OpenAI's 429 with `error.code` `credit_balance_exhausted`, "your organization's prepaid credit balance is depleted"
 * (OpenAI API docs, Error codes); OpenRouter's 402 with `error.metadata.limit_source`, `openrouter_credits` when the
 * balance cannot cover the request and `openrouter_key_limit` when the key's credit limit is used up, while
 * `openrouter_in_flight_budget` is a passing limit to retry (OpenRouter's API docs, Limits: "Handling 402 errors"). Any other quota, OpenCode's own free-usage
 * limit (`provider.free-limit`), an answer it could not read (`provider.invalid-output`), a throttle, a timeout, a
 * transport or internal error, or a 402 or 5xx without that is the provider failing; an auth type or a 401 a refused key.
 */
function openCodeRefusal(error: { type?: unknown; status?: unknown; response?: { body?: unknown } }): Refusal | null {
  const type = typeof error.type === "string" ? error.type : "";
  const status = typeof error.status === "number" ? error.status : null;
  if (NO_CREDIT.has(noCredit(error.response?.body))) return "credit";
  if (status === 401 || type === "provider.auth") return "login";
  if ((status !== null && (status >= 500 || status === 402 || status === 429)) || PROVIDER_FAILING.includes(type)) return "provider";
  return null;
}

const NO_CREDIT = new Set(["credit_balance_exhausted", "openrouter_credits", "openrouter_key_limit"]);
const PROVIDER_FAILING = ["provider.internal", "provider.transport", "provider.timeout", "provider.rate-limit", "provider.quota", "provider.free-limit", "provider.invalid-output"];

/** What a provider's error body names as its cause: OpenAI's `error.code`, else OpenRouter's `limit_source`, or "". */
function noCredit(body: unknown): string {
  if (typeof body !== "string") return "";
  try {
    const error = (JSON.parse(body) as { error?: { code?: unknown; metadata?: { limit_source?: unknown } } }).error;
    const cause = error?.code === "credit_balance_exhausted" ? error.code : error?.metadata?.limit_source;
    return typeof cause === "string" ? cause : "";
  } catch { return ""; }
}

/**
 * The servers whose tools the first step waits for: the Hub's and Core's own. A person's tool that fails, needs sign-in
 * or is slow never holds the prompt (LG35).
 */
export const ownServers = (names: string[]): string[] => names.filter((name) => name === "hub" || name === "imprnt");

/** How long the readiness hook waits for those servers before it refuses the prompt, inside the Hub's start deadline. */
const READY_WAIT_MS = 25_000;

export const opencodeDriver: Driver = {
  // run's JSON omits final usage and reports tools only after they finish (2.1.4). ACP reports both.
  conversation: () => opencodeSession,
  engine: "opencode",
  program: "opencode",
  keyVariable: OPENCODE_KEY_VARIABLE,
  // A tool is reported only once it ran (2.1.4, cli/src/run/noninteractive.ts emits `tool_use` on its success or failure).
  startsReported: false,
  start(l) {
    const dirs = xdg(l.engineHome);
    const model = `${l.preset.provider}/${l.model}`;
    const mcp: Record<string, unknown> = {};
    for (const s of l.mcp) {
      // 2.1.4 schema/src/mcp.ts defaults to Code Mode, whose execute tool is denied here. Expose tools directly.
      mcp[s.name] = s.url ? { type: "remote", url: s.url, codemode: false }
        : { type: "local", command: [s.command!, ...(s.args ?? [])], codemode: false, ...(s.env && Object.keys(s.env).length ? { environment: s.env } : {}) };
    }
    const own = ownServers(l.mcp.map((s) => s.name));
    // ConfigPluginSource.scan rejects configured files before loading (OpenCode 2.1.4).
    const plugin = l.tmp && own.length ? join(dirname(l.tmp), "hub-mcp-ready") : null;
    if (plugin) {
      const home = homeAt(dirname(l.tmp!));
      if (linkFree(home.root, plugin) === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: plugin }));
      // This folder belongs entirely to the Hub. Remove stale entries (unlinking child links, never
      // following them): OpenCode resolves server before index, including extensions and packages.
      rmSync(plugin, { recursive: true, force: true });
      mkdirSync(plugin, { mode: 0o700 });
      writeInHome(home, join(plugin, "index.js"), `export default { id: "hub-mcp-ready", setup: ${opencodeReady.toString()} };`, { fresh: true });
    }
    const config = {
      model,
      // Titles and summaries run on the same model: the engine's own pick of "a cheaper model" is a route nobody chose.
      small_model: model,
      enabled_providers: [l.preset.provider],
      provider: { [l.preset.provider]: { options: { apiKey: `{env:${OPENCODE_KEY_VARIABLE}}` } } },
      default_agent: "build",
      // Read only: every tool denied (OpenCode docs, Permissions: `"*": "deny"`).
      permission: l.readOnly ? { "*": "deny" } : openCodePermissions(l.mcp.map((s) => s.name), l.homeNames),
      mcp: { servers: mcp },
      plugin: plugin ? [[plugin, { servers: own, waitMs: READY_WAIT_MS }]] : [],
      autoupdate: false,
      share: "disabled",
      snapshot: false,
    };
    return {
      servers: l.mcp.map((s) => s.name),
      permissions: Object.entries(config.permission).map(([tool, v]) => line("permRule", { tool, rule: typeof v === "string" ? v : JSON.stringify(v) })),
      // "default" leaves the effort to the model; any other is the model's variant of that name, `provider/model#variant` (EN25).
      args: ["run", "--standalone", "--format", "json", "--model", l.preset.effort === "default" ? model : `${model}#${l.preset.effort}`, ...(l.session ? ["--session", l.session] : []), "--", l.prompt],
      env: {
        ...dirs,
        OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
        OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1", OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
      },
    };
  },
  read(e) {
    const out: TurnEvent[] = [];
    const part = e.part as Record<string, unknown> | undefined;
    if (typeof e.sessionID === "string") out.push({ kind: "session", id: e.sessionID });
    if (e.type === "text" && typeof part?.text === "string") {
      // Each text part comes once, whole, with its message; when the message's final text outgrew what was sent, the
      // rest comes as a part named for the message and that text's place in it (`prt_<message>_text-<n>`, 2.1.4,
      // cli/src/run/noninteractive.ts), which is added to that part.
      const message = typeof part.messageID === "string" ? part.messageID : undefined;
      const late = message && typeof part.id === "string" ? part.id.match(/_text-(\d+)$/) : null;
      const rest = late && part.id === `prt_${message!.replace(/^msg_/, "")}_text-${late[1]}` ? { ordinal: Number(late[1]) } : {};
      out.push({ kind: "text", text: part.text, ...(message ? { message } : {}), ...rest });
    }
    // A tool part's state holds what the tool was given as `input`: unverified against OpenCode's source, whose
    // message format could not be read for this; a part without it shows the step with no detail.
    // Reported only once it ran (see `startsReported`): its start and its end at once, so no command is left running.
    if (e.type === "tool_use" && typeof part?.tool === "string") out.push({ kind: "tool", name: part.tool, ...objectOf((part.state as { input?: unknown } | undefined)?.input) }, { kind: "toolEnd" });
    if (e.type === "step_finish") {
      const t = (part?.tokens ?? {}) as { input?: unknown; output?: unknown; cache?: { read?: unknown; write?: unknown } };
      const n = (v: unknown) => (typeof v === "number" ? v : null);
      // A step's whole input: what it read fresh, from the cache and into the cache.
      const read = [t.input, t.cache?.read, t.cache?.write].map(n);
      const context = read.every((x) => x === null) ? null : read.reduce<number>((a, b) => a + (b ?? 0), 0);
      out.push({ kind: "tokens", input: n(t.input), output: n(t.output), cached: n(t.cache?.read), context });
    }
    if (e.type === "error") {
      const error = (e.error ?? {}) as { message?: unknown; type?: unknown; status?: unknown; response?: { body?: unknown }; data?: { message?: unknown } };
      const why = typeof error.message === "string" ? error.message : error.data?.message;
      const refusal = openCodeRefusal(error);
      if (refusal) out.push({ kind: "refused", as: refusal });
      out.push({ kind: "end", ok: false, ...(typeof why === "string" ? { error: why } : {}) });
    }
    return out;
  },
  // Its stream has no end of its own: a turn that ran to its end exits with 0; any other exit is no end.
  exited: (code) => (code === 0 ? [{ kind: "end", ok: true }] : []),
  versionEnv: (dir) => ({ ...xdg(dir), OPENCODE_DISABLE_AUTOUPDATE: "1" }),
  /**
   * Asked of OpenCode itself, which keeps its conversations in its own database: `session export <id>` exits 0 with the
   * session's data only for one it has, and `--standalone`, its ServerParams, runs it on a private server as the turn
   * runs (2.1.4, cli/src/commands/commands.ts and handlers/session/export.ts, which exits 1 on any error). It must be
   * asked first: `run --session` makes a missing session anew under that ID (its help, and cli/src/session-target.ts).
   */
  has: async (l, session) => (await l.run(["session", "export", session, "--standalone"])) === 0,
  // Official CLI commands: session delete removes the session and its children; standalone keeps the server private.
  erase: async (home, session, run) => {
    // The CLI opens its database and sidecars itself. Check all of its XDG trees before delegating any write.
    const safe = (path: string): boolean => {
      const state = linkFree(home, path);
      if (state === "absent") return true;
      if (state !== "ok") return false;
      return readdirSync(path, { withFileTypes: true }).every((entry) => entry.isDirectory()
        ? safe(join(path, entry.name)) : linkFree(home, join(path, entry.name), "file") !== "refused");
    };
    if (!Object.values(xdg(home)).every(safe)) return [line("partNotErased", { path: home })];
    return run && await run(["session", "delete", session, "--standalone"]) === 0 ? [] : [line("partOpenCode")];
  },
};

/** The folders OpenCode keeps its own files in, all inside one home. */
function xdg(home: string): Record<string, string> {
  return { XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state"), XDG_CACHE_HOME: join(home, "cache") };
}

/**
 * Some providers put a leading <thinking> block in message text instead of ACP thought events. Hold the prefix
 * until its opening tag is decided, then discard through the closing tag (or the turn's end). Keep state per
 * message: tags can cross deltas, and a reasoning-only final message must still replace an earlier answer.
 */
function answerText() {
  const open = "<thinking>", close = "</thinking>";
  let pending = "", thinking = false, answer = false, stripped = false;
  return {
    push(delta: string): string {
      if (answer) return delta;
      pending += delta;
      for (;;) {
        if (thinking) {
          const end = pending.indexOf(close);
          if (end < 0) { pending = pending.slice(-(close.length - 1)); return ""; }
          pending = pending.slice(end + close.length);
          thinking = false;
        }
        const prefix = pending.trimStart();
        if (prefix.startsWith(open)) {
          pending = prefix.slice(open.length);
          thinking = stripped = true;
          continue;
        }
        if (open.startsWith(prefix)) return "";
        answer = true;
        const text = stripped ? prefix : pending;
        pending = "";
        return text;
      }
    },
    // An incomplete opening tag is ordinary text; an opened but unclosed reasoning block remains hidden.
    finish: () => thinking || answer ? "" : pending,
  };
}

/**
 * OpenCode kept running (EN33): `opencode acp`, which "starts OpenCode as an ACP-compatible subprocess that communicates
 * ... over JSON-RPC via stdio" (OpenCode's docs, ACP Support), on a private server of its own (2.1.4: cli/src/commands/
 * handlers/acp.ts starts it standalone; one JSON message per line, the Agent Client Protocol's ndJsonStream). The same
 * configuration in the same one variable as a turn per message. `initialize`, then `session/resume` in the folder the
 * conversation was made in, the only one OpenCode resumes it in (acp/service.ts, SessionDirectoryMismatchError), or, for
 * a fresh one, `session/new` at its first turn; then the setup's model and effort as the session's `model` and `effort`
 * options (acp/config-option.ts). Each message is a `session/prompt`, its steps `session/update`s (acp/translate.ts:
 * `agent_message_chunk` deltas of a message, `tool_call` as a tool's input starts and `tool_call_update` with the input
 * it runs on, before it runs), and its end the prompt's response with its stop reason and the turn's usage, or an error
 * (acp/turn.ts, error.ts).
 */
export const opencodeSession: SessionDriver = {
  base: opencodeDriver,
  startsReported: true,
  opensLookup: true,
  start(l) {
    const s = opencodeDriver.start(l);
    return { servers: s.servers, permissions: s.permissions, args: ["acp"], env: s.env };
  },
  speaker(): Speaker {
    let session: string | null = null;
    let setup: Opening | null = null;
    let model: string | null = null;
    let reported = false;
    // Whether a model step of this turn said anything yet: a prompt refused before one did never reached the model.
    // ACP also updates a session outside any turn, its commands and its options (acp/sessions.ts), which do not count.
    let heard = false;
    const texts = new Map<string | undefined, ReturnType<typeof answerText>>();
    // A tool's name from its `tool_call`, by its call ID, and whether it was told: its input comes in a later
    // `tool_call_update` (acp/translate.ts: `session.tool.input.started` sends the call with an empty input,
    // `session.tool.called` the update with the input it runs on), and a call is one tool however many updates it gets.
    const tools = new Map<string, { name: string; told: boolean }>();
    // The provider's whole error, which ACP keeps only in the retry it reports (acp/translate.ts
    // `session.retry.scheduled`: `session_info_update` with `_meta["opencode/retry"].error`, the session error with its
    // status and response body, schema/session-error.ts); its answer to the prompt names only the error's type.
    let structured: Record<string, unknown> | null = null;
    let io: Io;
    // The conversation's size as its last request read it (acp/turn.ts sendUsageUpdate: `usage_update.used`).
    let used: number | null = null;
    /** The model OpenCode says the session runs, `provider/model`, from the config options it answers with (acp/config-option.ts). */
    const selected = (r: unknown) => {
      const options = (r as { configOptions?: { id?: unknown; currentValue?: unknown }[] } | undefined)?.configOptions;
      const m = Array.isArray(options) ? options.find((o) => o.id === "model")?.currentValue : undefined;
      if (typeof m === "string" && m) model = m;
    };
    /**
     * The efforts the engine offers for the setup's model, from its config options, while the session runs that model;
     * the effort the session holds is one the engine took, listed among its variants or not (EN25).
     */
    const offered = (r: unknown): TurnEvent | null => {
      if (model !== `${setup!.preset.provider}/${setup!.model}`) return null;
      const options = (r as { configOptions?: { id: string; currentValue?: unknown; options?: { value: string }[] }[] } | undefined)?.configOptions;
      if (!options) return null;
      const effort = options.find((o) => o.id === "effort");
      const held = typeof effort?.currentValue === "string" ? [effort.currentValue] : [];
      return { kind: "efforts", provider: setup!.preset.provider, model: setup!.model, efforts: [...new Set(["default", ...(effort?.options?.map((o) => o.value) ?? []), ...held])] };
    };
    // What a resumed conversation's choice of setup said the engine offers: its replies come to `open`, not to `read`.
    let resumed: TurnEvent | null = null;
    /**
     * The model and effort of the setup, chosen on every open: a session goes on with the model it last ran, and an
     * effort is kept until another is chosen, "default" included (acp/sessions.ts attach takes `session.model`;
     * config-option.ts resolveChange keeps the variant of the same model; service.ts setSessionConfigOption).
     */
    const choose = async (io: Io, o: Opening): Promise<string | null> => {
      for (const [configId, value] of [["model", `${o.preset.provider}/${o.model}`], ["effort", o.preset.effort]]) {
        const r = await io.request("session/set_config_option", { sessionId: session, configId, value });
        if (r.error) return String(r.error.message ?? "");
        selected(r.result);
        resumed = offered(r.result) ?? resumed;
      }
      return null;
    };
    return {
      async open(channel, o) {
        io = channel;
        setup = o;
        const init = await io.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
        if (init.error) return { failed: String(init.error.message ?? "") };
        // A fresh conversation is made by the first turn, never before: one no turn used is one a delete never finds (CH23).
        if (!o.session) return { session: null };
        const r = await io.request("session/resume", { sessionId: o.session, cwd: o.cwd, mcpServers: [] });
        // A conversation it does not have is "session not found" (acp/error.ts, ACPSessionNotFoundError).
        if (r.error) return /session not found/i.test(String(r.error.message ?? "")) ? { missing: true } : { failed: String(r.error.message ?? "") };
        session = o.session;
        selected(r.result);
        const failed = await choose(io, o);
        return failed === null ? { session } : { failed };
      },
      send: (io, prompt) => {
        reported = false;
        heard = false;
        texts.clear();
        structured = null;
        used = null;
        const turn = () => { void io.request("session/prompt", { sessionId: session, prompt: [{ type: "text", text: prompt }] }); };
        if (session) return turn();
        void (async () => {
          const r = await io.request("session/new", { cwd: setup!.cwd, mcpServers: [] });
          const id = (r.result as { sessionId?: unknown } | undefined)?.sessionId;
          if (r.error || typeof id !== "string") return;
          session = id;
          selected(r.result);
          if ((await choose(io, setup!)) === null) turn();
        })();
      },
      // Each turn says the conversation and the model OpenCode runs it on, which settlement holds to the preset (EN28).
      opening: () => [...(session ? [{ kind: "session", id: session } as const] : []), ...(resumed ? [resumed] : [])],
      async read(m, answered) {
        const out: TurnEvent[] = [];
        const u = ((m.params as { update?: Record<string, unknown> } | undefined)?.update ?? {}) as Record<string, unknown>;
        const failed = (why: string) => out.push({ kind: "end", ok: false, error: why });
        // The first turn's own making of its conversation and its choice of setup: what fails there ends the turn.
        if (answered === "session/new" || answered === "session/set_config_option") {
          if (m.error) failed(String((m.error as { message?: unknown }).message ?? ""));
          else {
            const id = (m.result as { sessionId?: unknown } | undefined)?.sessionId;
            if (answered === "session/new" && typeof id === "string") out.push({ kind: "session", id });
            selected(m.result);
            const efforts = offered(m.result);
            if (efforts) out.push(efforts);
          }
        }
        if (m.method === "session/update") {
          if (["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "usage_update"].includes(String(u.sessionUpdate))) heard = true;
          const content = u.content as { type?: unknown; text?: unknown } | undefined;
          // A message comes in deltas: each adds to its message's one text, never a paragraph of its own.
          if (u.sessionUpdate === "agent_message_chunk" && content?.type === "text" && typeof content.text === "string") {
            const message = typeof u.messageId === "string" ? u.messageId : undefined;
            out.push({ kind: "text", text: content.text, ...(message !== undefined ? { message, ordinal: 0 } : {}) });
          }
          const id = typeof u.toolCallId === "string" ? u.toolCallId : null;
          const input = u.rawInput && typeof u.rawInput === "object" && Object.keys(u.rawInput).length ? objectOf(u.rawInput) : null;
          if (u.sessionUpdate === "tool_call" && id) tools.set(id, { name: typeof u.name === "string" ? u.name : typeof u.title === "string" ? u.title : "tool", told: false });
          // A tool is told once, as soon as it runs, with the input it runs on: its `in_progress` update, sent as it is
          // called, an empty input included, where the `pending` call before it only announces it (acp/tool.ts at
          // v2.1.4: pendingToolCall `pending`, runningToolUpdate `in_progress`, completedToolUpdate `completed`,
          // errorToolUpdate `failed`). One that ends with no update of its running is told then.
          const tool = id ? tools.get(id) : undefined;
          const runs = u.status === "in_progress" || u.status === "completed" || u.status === "failed";
          if (tool && !tool.told && runs && (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")) {
            tool.told = true;
            out.push({ kind: "tool", name: tool.name, ...(input ?? {}), ...(id ? { id } : {}) });
          }
          // Its end, completed or failed, ends its command's clock (acp/tool.ts: completedToolUpdate, errorToolUpdate).
          if (tool && tool.told && u.sessionUpdate === "tool_call_update" && (u.status === "completed" || u.status === "failed") && id) { out.push({ kind: "toolEnd", id }); tools.delete(id); }
          const retry = (u._meta as Record<string, { error?: unknown } | null> | undefined)?.["opencode/retry"];
          if (u.sessionUpdate === "session_info_update" && retry?.error && typeof retry.error === "object") structured = retry.error as Record<string, unknown>;
          if (u.sessionUpdate === "usage_update" && typeof u.used === "number") used = u.used;
        }
        if (answered === "session/prompt") {
          if (m.error) {
            const error = m.error as { code?: unknown; message?: unknown; data?: { errorName?: unknown; service?: unknown } };
            const why = String(error.message ?? "");
            // A failure of the session's own run names its service, "session" (acp/turn.ts HVd, a provider's error type
            // as its errorName). Any other failure of the prompt request is ACP's internal error with no service
            // ("Internal service failure", acp/error.ts zzd, through the request wrapper's last catch): the prompt was
            // never admitted. While the readiness hook guards the Hub's and Core's own servers, that is the hook
            // refusing it, so their tools did not start, which no provider is to blame for.
            if (error.code === -32603 && error.data?.service === undefined && !heard && ownServers(setup!.servers).length) {
              out.push({ kind: "end", ok: false, error: why, toolsDown: true });
              return out;
            }
            // Its answer names the provider's failure by the session error's type (acp/translate.ts failure); the same
            // failure retried came whole, with its status and body; a refused key is ACP's auth_required (acp/error.ts).
            const type = error.data?.errorName ?? (error.code === -32000 ? "provider.auth" : undefined);
            // ACP drops the response body for non-retryable quota errors. The documented session export keeps it
            // on the final idle message (2.1.4 schema/session-transfer.ts and session-message.ts). Read only this
            // turn's final marker; never mistake an older exhausted balance for this failure.
            if (type === "provider.quota" && structured?.type !== type && session) {
              try {
                const data = JSON.parse(await io.capture(["session", "export", session, "--standalone"]));
                const last = data.messages?.at(-1);
                if (last?.type === "idle" && last.error?.type === type) structured = last.error;
              } catch { /* No structured cause available: it remains a provider failure. */ }
            }
            const refusal = openCodeRefusal(structured && structured.type === type ? structured : { type });
            if (refusal) out.push({ kind: "refused", as: refusal });
            failed(why);
          } else {
            const r = (m.result ?? {}) as { stopReason?: unknown; usage?: Record<string, unknown> };
            const n = (v: unknown) => (typeof v === "number" ? v : null);
            // ACP 2.1.4 reports cache writes and reasoning separately, additional to input and output.
            const sum = (a: unknown, b: unknown) => n(a) === null && n(b) === null ? null : (n(a) ?? 0) + (n(b) ?? 0);
            if (r.usage || used !== null) out.push({ kind: "tokens", input: sum(r.usage?.inputTokens, r.usage?.cachedWriteTokens), output: sum(r.usage?.outputTokens, r.usage?.thoughtTokens), cached: n(r.usage?.cachedReadTokens), context: used });
            out.push(r.stopReason === "end_turn" || r.stopReason === "max_tokens" ? { kind: "end", ok: true } : { kind: "end", ok: false, error: String(r.stopReason ?? "") });
          }
        }
        // Config options can name a fallback even when model selection failed. Only a model step is evidence.
        if (!reported && model && out.some((e) => e.kind === "text" || e.kind === "tool" || e.kind === "tokens")) {
          reported = true;
          out.unshift({ kind: "model", model });
        }
        return out;
      },
      active: () => heard,
      // Redaction sees the whole original stream first, including reasoning and split credentials.
      filter(events) {
        return events.flatMap((e): TurnEvent[] => {
          if (e.kind === "text") {
            const stream = texts.get(e.message) ?? answerText();
            texts.set(e.message, stream);
            return [{ ...e, text: stream.push(e.text) }];
          }
          if (e.kind !== "end") return [e];
          const tail: TurnEvent[] = [];
          for (const [message, stream] of texts) {
            const text = stream.finish();
            if (text) tail.push({ kind: "text", text, ...(message !== undefined ? { message, ordinal: 0 } : {}) });
          }
          texts.clear();
          return [...tail, e];
        });
      },
      // Its permissions leave nothing to ask; a permission it asks anyway is cancelled, as a turn nobody watches would.
      answer: (m) => (m.method === "session/request_permission" ? { jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } } : { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not answered by the Hub" } }),
    };
  },
};

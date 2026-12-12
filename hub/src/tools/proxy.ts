import type { SQL } from "bun";
import { turnIn } from "../chat/asker.ts";
import { systemClock, type Clock } from "../clock.ts";
import { machineLogin, type Home } from "../home.ts";
import { joinedTo, thisMachine } from "../machines/joined.ts";
import { readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { line, type Line } from "../text/catalog.ts";
import { reply } from "../text/out.ts";
import { secure } from "./oauth.ts";
import { fetchToken, markMissing, markRefused, markWorks, ownTurn, readKey, readTokens, recordAsk, toolLogin, toolOf, usable, type ToolSpec } from "./logins.ts";

// The Hub's MCP proxy for one person's tool in one chat (LG29 LG32 LG33 LG35 X43): the engine starts it over stdio as
// it starts the Hub's own server, and the chat's MCP list names only it, never the tool's address, login or key. It
// answers the engine's `initialize` itself, so a tool that cannot be reached never holds a chat up, and forwards
// everything else to the tool over MCP's Streamable HTTP transport (revision 2025-06-18, Basic, Transports). Each call
// reads from the store the turn of the engine making it, by that engine's folder, and the person's token or key as it
// is now: only a turn that is the person's own carries it, and a call keeps what it read to its end, however long the
// proxy runs.

/** How long one call to a tool may take before the chat goes on without it: nothing waits on a tool for long (LG35). */
const CALL_WAIT_MS = 120_000;
/** How often a running proxy looks whether its person's login or key appeared or changed, or their turn began (LG32). */
export const WATCH_MS = 2_000;

const PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];

/** The proxy's launch: the Hub's home, the person whose tool this is, the tool, the chat it serves and its engine's folder. */
/** `wait` is how long one call may take, its session's opening included: 120 seconds unless a test says otherwise. */
/** `worker`: the worker this proxy serves, whose asker alone may use the tool (WK11 X43). */
/** `folder`: the folder of the engine that started it, whose turn alone each call belongs to (X43). */
export interface ProxyContext { home: Home; person: number; tool: string; chat: number | null; folder?: string | null; worker?: number; clock?: Clock; wait?: number }

/** A promise waited on no longer than the signal allows: the signal's reason once it fires first. */
const within = <T>(p: Promise<T>, signal: AbortSignal): Promise<T> => new Promise<T>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const off = () => reject(signal.reason);
  signal.addEventListener("abort", off, { once: true });
  p.then((v) => { signal.removeEventListener("abort", off); resolve(v); }, (e) => { signal.removeEventListener("abort", off); reject(e); });
});

type Msg = { jsonrpc?: string; id?: string | number | null; method?: unknown; params?: unknown };
type Answer = Record<string, unknown>;
type Posted = { status: number; auth: string | null; session?: string | null; answer?: Answer };

/**
 * The tool's session opened with one credential at one address, and the protocol it negotiated there: every request of
 * a call carries the session and protocol of the credential that call carries (Transports, Session Management).
 */
type Session = { id: string | null; protocol: string };
const isSession = (x: Session | Posted): x is Session => "protocol" in x;

/** What a call carries to the tool: the token or key, whether a refusal of it breaks a login, and that login's version. */
type Credential = { bearer: string; login: boolean; version: number };

/** The turn a call belongs to: whether it is the person's own, and the message it answers, for a fresh link (LG42). */
type Turn = { own: boolean; message: number | null };

/** A store read on a connection of its own, closed after: the proxy lives as long as the engine, across database restarts. */
async function withStore<T>(home: Home, f: (sql: SQL) => Promise<T>): Promise<T> {
  // On an added machine, its own login over Tailscale to the main machine's store, as the Hub's own server (IH22).
  const sql = connect(home, machineLogin(thisMachine(home)), undefined, 1);
  try { return await f(sql); } finally { await sql.close().catch(() => {}); }
}

/**
 * A documented refusal of the token, whatever HTTP status carries it (LG34): a 401, which MCP's authorization section
 * says an invalid or expired token gets; RFC 6750's `invalid_token` in a `WWW-Authenticate` header; or that error code
 * in a JSON-RPC error a tool answers with.
 */
export function refusedToken(r: Posted): boolean {
  if (r.status === 401 || /\berror="?invalid_token\b/.test(r.auth ?? "")) return true;
  const e = r.answer?.error as { message?: unknown; data?: { error?: unknown } } | undefined;
  return !!e && (e.data?.error === "invalid_token" || /\binvalid_token\b/.test(String(e.message ?? "")));
}

/** Reads an SSE answer as it streams and gives the message answering `id` once it comes, not waiting for the stream's end. */
async function sseAnswer(body: ReadableStream<Uint8Array>, id: unknown): Promise<Answer | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const found = (event: string): Answer | null => {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
    try { const m = data ? JSON.parse(data) : null; return m && m.id === id ? m as Answer : null; } catch { return null; }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return found(buffer);
      buffer += decoder.decode(value, { stream: true });
      let cut: RegExpExecArray | null;
      while ((cut = /\r?\n\r?\n/.exec(buffer))) {
        const m = found(buffer.slice(0, cut.index));
        buffer = buffer.slice(cut.index + cut[0].length);
        if (m) return m;
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export class Proxy {
  /** The protocol the engine asked for, which a session with the tool asks for too. */
  private protocol = PROTOCOL_VERSIONS[PROTOCOL_VERSIONS.length - 1]!;
  private readonly clock: Clock;
  private readonly wait: number;
  constructor(private readonly ctx: ProxyContext) { this.clock = ctx.clock ?? systemClock; this.wait = ctx.wait ?? CALL_WAIT_MS; }

  spec(): ToolSpec | null { return toolOf(readSettings(this.ctx.home.settings).agents, this.ctx.person, this.ctx.tool); }

  /**
   * The turn this call belongs to, read from the store now (X43): the open turn record of the engine that started the
   * proxy, by its folder, and the message it answers, whose asker the turn's is. Work with no chat is the person's own;
   * with no such record the proxy names no turn, so nothing is the person's own, whatever else runs in the chat.
   */
  private async turn(): Promise<Turn> {
    // A worker carries the asker of the turn that started it: the tool is the person's only when that asker is them (X43).
    if (this.ctx.worker !== undefined) {
      const w = (await withStore(this.ctx.home, (sql) => sql`select asker from workers where id = ${this.ctx.worker}`) as { asker: number | null }[])[0];
      return { own: !!w && w.asker !== null && Number(w.asker) === Number(this.ctx.person), message: null };
    }
    if (this.ctx.chat === null) return { own: true, message: null };
    const chat = this.ctx.chat;
    const now = await withStore(this.ctx.home, (sql) => turnIn(sql, chat, this.ctx.folder));
    return { own: now.open && ownTurn(this.ctx.person, now), message: now.message };
  }

  /** The token or key as it is now, for the tool's address now, or none (LG32 LG29). */
  async current(spec: ToolSpec): Promise<Credential | null> {
    if (spec.login === "key") {
      const key = readKey(this.ctx.home, spec);
      return key ? { bearer: key, login: false, version: 0 } : null;
    }
    // A tool login's tokens are held on the main machine: read there, or fetched from it with this machine's key (SE10).
    const held = joinedTo(this.ctx.home) ? await fetchToken(this.ctx.home, spec) : await withStore(this.ctx.home, async (sql) => {
      const row = await toolLogin(sql, spec.person, spec.name);
      const t = usable(row, spec) ? readTokens(this.ctx.home, spec.person, spec.name) : null;
      return t && t.version === Number(row!.version) ? { access: t.access, version: t.version } : null;
    });
    return held ? { bearer: held.access, login: true, version: held.version } : null;
  }

  /**
   * One JSON-RPC message to the tool in a session: its answer to `id`, with the status, `WWW-Authenticate` and session
   * it came with. An answer's body is read whatever its status, so a refusal in an error's body is seen (LG34).
   */
  private async post(url: string, bearer: string, s: Session, msg: unknown, id: unknown, signal: AbortSignal): Promise<Posted> {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}`, "mcp-protocol-version": s.protocol };
    if (s.id) headers["mcp-session-id"] = s.id;
    const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(msg), redirect: "error", signal });
    const base = { status: r.status, auth: r.headers.get("www-authenticate"), session: r.headers.get("mcp-session-id") };
    if (id === undefined || !r.body) { await r.body?.cancel().catch(() => {}); return base; }
    const answer = (r.headers.get("content-type") ?? "").includes("text/event-stream") ? await sseAnswer(r.body, id) : await r.json().catch(() => null) as Answer | null;
    if (answer && typeof answer === "object" && !Array.isArray(answer)) return { ...base, answer };
    return r.ok ? { ...base, status: 502 } : base;
  }

  /** The sessions open with the tool, by address and credential; only the newest credential's is kept for new calls. */
  private readonly sessions = new Map<string, Promise<Session | Posted>>();

  /**
   * The session for this credential at this address, opened once and shared by the calls that carry it
   * (Transports, Session Management); or the answer that refused it.
   */
  private open(url: string, bearer: string): Promise<Session | Posted> {
    const key = `${url}\n${bearer}`;
    const kept = this.sessions.get(key);
    if (kept) return kept;
    this.sessions.clear();
    const opening = (async (): Promise<Session | Posted> => {
      // Opening has one call's time, shared by the calls that wait on it; each of them waits only its own.
      const signal = AbortSignal.timeout(this.wait);
      const asked: Session = { id: null, protocol: this.protocol };
      const init = await this.post(url, bearer, asked, { jsonrpc: "2.0", id: "imprnt-hub-init", method: "initialize", params: { protocolVersion: asked.protocol, capabilities: {}, clientInfo: { name: "imprnt-hub", version: "0.0.0" } } }, "imprnt-hub-init", signal);
      if (init.status !== 200 || !init.answer || init.answer.error) return init;
      const v = (init.answer.result as Record<string, unknown> | undefined)?.protocolVersion;
      const s: Session = { id: init.session ?? null, protocol: typeof v === "string" ? v : asked.protocol };
      await this.post(url, bearer, s, { jsonrpc: "2.0", method: "notifications/initialized" }, undefined, signal);
      return s;
    })();
    this.sessions.set(key, opening);
    // A session that did not open is not kept: the next call tries again.
    opening.then((s) => { if (!isSession(s)) this.drop(url, bearer, opening); }, () => this.drop(url, bearer, opening));
    return opening;
  }

  /** Forgets this credential's session, only the one given when one is: another call's session is left alone. */
  private drop(url: string, bearer: string, only?: Promise<Session | Posted>): void {
    const key = `${url}\n${bearer}`;
    if (!only || this.sessions.get(key) === only) this.sessions.delete(key);
  }

  /**
   * Forwards one message with the credential read for it, in that credential's session; a call in flight keeps both
   * (LG32). One deadline covers the session's opening, the message and a session opened again (LG35).
   */
  private async forward(spec: ToolSpec, cred: Credential, msg: Msg, deadline?: AbortSignal): Promise<Posted> {
    const signal = deadline ?? AbortSignal.timeout(this.wait);
    const opening = this.open(spec.url, cred.bearer);
    const s = await within(opening, signal);
    if (!isSession(s)) return s;
    const r = await this.post(spec.url, cred.bearer, s, msg, msg.id, signal);
    // A session the tool ended is opened again once, that session only (Transports, Session Management, 4).
    if (r.status !== 404 || !s.id) return r;
    this.drop(spec.url, cred.bearer, opening);
    const again = await within(this.open(spec.url, cred.bearer), signal);
    return isSession(again) ? await this.post(spec.url, cred.bearer, again, msg, msg.id, signal) : again;
  }

  /**
   * The tool's whole list, every page of it followed by its `nextCursor` to the end (MCP 2025-06-18, Server, Tools,
   * Listing Tools; Utilities, Pagination), answered as one list, so the catalog kept is all of it. The whole listing has
   * one call's time: a tool that pages for longer holds no chat up (LG35).
   */
  private async listAll(spec: ToolSpec, cred: Credential, msg: Msg): Promise<Posted> {
    const signal = AbortSignal.timeout(this.wait);
    const tools: unknown[] = [];
    let cursor: unknown;
    for (;;) {
      const r = await this.forward(spec, cred, { ...msg, params: cursor === undefined ? {} : { cursor } }, signal);
      const result = r.answer?.result as { tools?: unknown; nextCursor?: unknown } | undefined;
      if (!r.answer || !result || refusedToken(r) || !Array.isArray(result.tools)) return r;
      tools.push(...result.tools);
      cursor = result.nextCursor;
      if (typeof cursor !== "string") return { ...r, answer: { ...r.answer, result: { ...result, tools, nextCursor: undefined } } };
    }
  }

  /** The answer to one message from the engine, or null for a notification. */
  async answer(raw: unknown): Promise<Answer | null> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: line("mcpBadRequest") } };
    const msg = raw as Msg;
    const id = msg.id ?? null;
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const refused = (text: Line) => ok({ content: [{ type: "text", text }], isError: true });
    if (msg.method === "initialize") {
      const asked = (msg.params as Record<string, unknown> | undefined)?.protocolVersion;
      if (typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked)) this.protocol = asked;
      // It says it tells of list changes, which a login that appears or changes sends (LG32).
      return ok({ protocolVersion: this.protocol, capabilities: { tools: { listChanged: true } }, serverInfo: { name: this.ctx.tool, version: "0.0.0" } });
    }
    if (!("id" in msg)) return null;
    if (msg.method === "ping") return ok({});
    const spec = this.spec();
    const call = msg.method === "tools/call";
    const list = msg.method === "tools/list";
    const not = (why: Line) => list ? ok({ tools: [] }) : call ? refused(why) : { jsonrpc: "2.0", id, error: { code: -32601, message: why } };
    if (!spec) return not(line("toolNotSetUp", { tool: this.ctx.tool }));
    // What the call belongs to is read once, here, and kept to its end.
    const turn = await this.turn();
    // A turn another person started runs without the person's tool: none listed, every call refused (X43 LG29 LG33).
    if (!turn.own) {
      // The engine now holds a list without the tool: the person's next own turn tells it the list changed (LG32).
      if (list && this.seen) this.seen = { ...this.seen, own: false };
      return not(line("toolNotYours", { tool: spec.name }));
    }
    const cred = await this.current(spec);
    // Nothing waits on a tool: with no working login the chat goes on without it, and a call asks for a link (LG35 LG42).
    const without = async (why: Line): Promise<Answer> => {
      if (list) return ok({ tools: await this.offered(spec) });
      if (call && turn.message !== null && spec.login === "sign-in") await withStore(this.ctx.home, (sql) => recordAsk(sql, turn.message!, spec.name));
      return call ? refused(why) : { jsonrpc: "2.0", id, error: { code: -32603, message: why } };
    };
    if (!cred) {
      if (spec.login === "key") return await without(line("toolNoKey", { tool: spec.name }));
      await withStore(this.ctx.home, (sql) => markMissing(sql, spec, this.clock.now()));
      return await without(line("toolNeedsLogin", { tool: spec.name }));
    }
    if (!secure(spec.url)) return await without(line("toolUnreachable", { tool: spec.name, why: line("toolWhyNotHttps") }));
    let r: Posted;
    try { r = list ? await this.listAll(spec, cred, msg) : await this.forward(spec, cred, msg); } catch { return await without(line("toolUnreachable", { tool: spec.name, why: line("toolWhyNetwork") })); }
    if (refusedToken(r)) {
      // The tool refused the token: the login is broken, unless a renewal replaced it meanwhile (LG34 LG32).
      this.drop(spec.url, cred.bearer);
      if (cred.login) await withStore(this.ctx.home, (sql) => markRefused(sql, spec.person, spec.name, cred.version, this.clock.now()));
      return await without(cred.login ? line("toolNeedsLogin", { tool: spec.name }) : line("toolUnreachable", { tool: spec.name, why: line("toolWhyAnswer", { status: r.status }) }));
    }
    if (!r.answer || r.status < 200 || r.status >= 300) return await without(line("toolUnreachable", { tool: spec.name, why: line("toolWhyAnswer", { status: r.status }) }));
    if (cred.login) {
      const tools = list ? (r.answer.result as Record<string, unknown> | undefined)?.tools : undefined;
      await withStore(this.ctx.home, (sql) => markWorks(sql, spec.person, spec.name, cred.version, this.clock.now(), Array.isArray(tools) ? tools : undefined));
    }
    return { ...r.answer, jsonrpc: "2.0", id };
  }

  /**
   * What a list offers while the tool cannot be used: its tools as it last listed them, which a chat may still ask for
   * and so get a link (LG42); with none kept, one tool that only answers with the login it needs.
   */
  private async offered(spec: ToolSpec): Promise<unknown[]> {
    const row = spec.login === "sign-in" ? await withStore(this.ctx.home, (sql) => toolLogin(sql, spec.person, spec.name)) : null;
    const kept: unknown = row?.tools ? JSON.parse(row.tools) : null;
    if (Array.isArray(kept) && kept.length) return kept;
    return [{ name: "sign_in", description: line("toolPlaceholder", { tool: spec.name }), inputSchema: { type: "object", properties: {} } }];
  }

  /** What the engine's last list could show: whether the turn was the person's own, and the credential then. */
  private seen: { own: boolean; bearer: string | null } | undefined;

  /**
   * Whether what a list shows changed since the last look (LG32): the person's own turn began after another person's or
   * none, or their login or key appeared or changed during their own turn. Then the tool's list is read again as any
   * listing is, so the catalog kept is the new login's. A change seen while the turn is not the person's own is not
   * taken as seen: it counts once a list may show it.
   */
  async changed(): Promise<boolean> {
    const spec = this.spec();
    const own = (await this.turn()).own;
    const bearer = spec && own ? (await this.current(spec))?.bearer ?? null : this.seen?.bearer ?? null;
    const before = this.seen;
    this.seen = { own, bearer };
    if (!before || !own) return false;
    if (before.own && (bearer === null || bearer === before.bearer)) return false;
    await this.answer({ jsonrpc: "2.0", id: "imprnt-hub-list", method: "tools/list" }).catch(() => null);
    return true;
  }
}

/**
 * Serves stdin until it closes; a slow call holds up no other message. Once the engine said it is initialized, a
 * login that appears or changes is told to it with `notifications/tools/list_changed`, so it lists the tool again
 * with no restart (MCP 2025-06-18, Server, Tools, List Changed Notification; LG32).
 */
export async function serveProxy(ctx: ProxyContext): Promise<void> {
  const proxy = new Proxy(ctx);
  let buffer = "";
  const decoder = new TextDecoder();
  // The requests still being answered; each leaves once it is.
  const waiting = new Set<Promise<void>>();
  const failed = (id: unknown) => ({ jsonrpc: "2.0", id: id ?? null, error: { code: -32603, message: line("toolUnreachable", { tool: ctx.tool, why: line("toolWhyNetwork") }) } });
  const clock = ctx.clock ?? systemClock;
  let watch: (() => void) | null = null;
  let looking = false;
  const look = async () => {
    if (looking) return;
    looking = true;
    try { if (await proxy.changed()) reply({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }); } catch { /* the store is back on a later look */ } finally { looking = false; }
  };
  try {
    for await (const chunk of Bun.stdin.stream()) {
      buffer += decoder.decode(chunk, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const text = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (!text) continue;
        let msg: unknown;
        try { msg = JSON.parse(text); } catch { msg = null; }
        const m = msg && typeof msg === "object" ? msg as Msg : null;
        if (m?.method === "notifications/initialized" && !watch) { void look(); watch = clock.every(WATCH_MS, () => void look()); }
        const one: Promise<void> = proxy.answer(msg).then((r) => { if (r) reply(r); }, () => { if (m?.id !== undefined) reply(failed(m?.id)); })
          .finally(() => { waiting.delete(one); });
        waiting.add(one);
      }
    }
  } finally { watch?.(); }
  await Promise.all(waiting);
}

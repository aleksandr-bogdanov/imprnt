// Test-only: a fake tool and a fake authorization server on 127.0.0.1, each its own Bun.serve on a random port. The
// authorization server plays RFC 8414 metadata, RFC 7591 registration, the authorization code with PKCE S256, tokens
// with an expiry, refresh with rotation, refusal and user info. The tool plays MCP's Streamable HTTP transport with RFC
// 9728 metadata and a 401 that points to it, and records which token each request carried.
import type { Server } from "bun";
import { createHash, randomBytes } from "node:crypto";

export interface Recorded { method: string; token: string | null; tool?: string; path: string; session: string | null }

export class FakeAuth {
  server: Server<unknown>;
  url: string;
  /** The account the next sign-in is for, as a person signing in on the tool's own site would choose. */
  account = "mara@example.test";
  /** Seconds a token lives. */
  expiresIn = 3600;
  /** Whether registration is offered. */
  registers = true;
  /**
   * The client secret registration gives, for a confidential client (RFC 7591 section 3.2.1, `client_secret`), which
   * each token request must then carry; none for a public client.
   */
  secret: string | null = null;
  /** Every refresh asked, with the refresh token it carried. */
  refreshes: string[] = [];
  /** Tokens the tool takes, with the account each is for. */
  readonly valid = new Map<string, string>();
  private readonly refreshTokens = new Map<string, { account: string; client: string }>();
  private readonly codes = new Map<string, { challenge: string; client: string; redirect: string; resource: string; account: string }>();
  readonly clients = new Map<string, string[]>();
  /** The authorization requests and token requests as they came. */
  readonly asked: URLSearchParams[] = [];
  readonly tokenForms: URLSearchParams[] = [];
  private n = 0;
  /** Waits a token request this long, in milliseconds. */
  tokenDelay = 0;
  /** The issuer its metadata names, its own unless a test says otherwise. */
  issuer: string | null = null;

  constructor() {
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => this.answer(r) });
    this.url = `http://127.0.0.1:${this.server.port}`;
  }

  private async answer(r: Request): Promise<Response> {
    const u = new URL(r.url);
    if (u.pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: this.issuer ?? this.url, authorization_endpoint: `${this.url}/authorize`, token_endpoint: `${this.url}/token`, userinfo_endpoint: `${this.url}/userinfo`,
        ...(this.registers ? { registration_endpoint: `${this.url}/register` } : {}), code_challenge_methods_supported: ["S256"], response_types_supported: ["code"],
      });
    }
    if (u.pathname === "/register" && r.method === "POST") {
      const body = await r.json() as { redirect_uris: string[] };
      if (body.redirect_uris.some((uri) => new URL(uri).protocol !== "https:")) return Response.json({ error: "invalid_redirect_uri" }, { status: 400 });
      const id = `client-${++this.n}`;
      this.clients.set(id, body.redirect_uris);
      return Response.json({ client_id: id, redirect_uris: body.redirect_uris, ...(this.secret ? { client_secret: this.secret, token_endpoint_auth_method: "client_secret_post" } : { token_endpoint_auth_method: "none" }) }, { status: 201 });
    }
    if (u.pathname === "/authorize") {
      const q = u.searchParams;
      this.asked.push(q);
      const client = q.get("client_id") ?? "";
      const redirect = q.get("redirect_uri") ?? "";
      if (!this.clients.get(client)?.includes(redirect) || q.get("code_challenge_method") !== "S256" || !q.get("resource")) return new Response("bad request", { status: 400 });
      const code = `code-${++this.n}`;
      this.codes.set(code, { challenge: q.get("code_challenge")!, client, redirect, resource: q.get("resource")!, account: this.account });
      const back = new URL(redirect);
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      return new Response(null, { status: 302, headers: { location: back.toString() } });
    }
    if (u.pathname === "/token" && r.method === "POST") {
      const f = new URLSearchParams(await r.text());
      this.tokenForms.push(f);
      if (this.tokenDelay) await Bun.sleep(this.tokenDelay);
      if (this.secret && f.get("client_secret") !== this.secret) return Response.json({ error: "invalid_client" }, { status: 401 });
      if (f.get("grant_type") === "authorization_code") {
        const c = this.codes.get(f.get("code") ?? "");
        this.codes.delete(f.get("code") ?? "");
        const challenge = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
        if (!c || c.client !== f.get("client_id") || c.redirect !== f.get("redirect_uri") || c.challenge !== challenge || c.resource !== f.get("resource")) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        return Response.json(this.issue(c.account, c.client));
      }
      if (f.get("grant_type") === "refresh_token") {
        const old = f.get("refresh_token") ?? "";
        this.refreshes.push(old);
        const held = this.refreshTokens.get(old);
        if (!held || held.client !== f.get("client_id")) return Response.json({ error: "invalid_grant" }, { status: 400 });
        // Rotated: the old refresh token is spent (OAuth 2.1 section 4.3.1).
        this.refreshTokens.delete(old);
        return Response.json(this.issue(held.account, held.client));
      }
      return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
    }
    if (u.pathname === "/userinfo") {
      const token = r.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      const account = this.valid.get(token);
      return account ? Response.json({ sub: account, email: account }) : new Response("", { status: 401 });
    }
    return new Response("not found", { status: 404 });
  }

  private issue(account: string, client: string): Record<string, unknown> {
    const access = `at-${++this.n}-${randomBytes(4).toString("hex")}`;
    const refresh = `rt-${this.n}-${randomBytes(4).toString("hex")}`;
    this.valid.set(access, account);
    this.refreshTokens.set(refresh, { account, client });
    return { access_token: access, token_type: "Bearer", expires_in: this.expiresIn, refresh_token: refresh };
  }

  /** Signs an account out on the tool's own site: every token and refresh token of it stops working. */
  signOut(account = this.account): void {
    for (const [k, v] of this.valid) if (v === account) this.valid.delete(k);
    for (const [k, v] of this.refreshTokens) if (v.account === account) this.refreshTokens.delete(k);
  }

  /** A person opening the link and signing in: the redirect the tool's site answers with, to the Board. */
  async signIn(link: string): Promise<URL> {
    const r = await fetch(link, { redirect: "manual" });
    const to = r.headers.get("location");
    if (r.status !== 302 || !to) throw new Error(`the sign-in answered ${r.status}`);
    return new URL(to);
  }

  stop(): void { this.server.stop(true); }
}

export class FakeTool {
  server: Server<unknown>;
  url: string;
  readonly calls: Recorded[] = [];
  /** A fixed key the tool takes, besides the auth server's tokens. */
  keys = new Set<string>();
  /** Waits a tools/call this long, in milliseconds. */
  callDelay = 0;
  /** Answers requests as an SSE stream; `open` keeps the stream open after the answer, as a server may. */
  sse: false | true | "open" = false;
  /** The resource its metadata names, its own address unless a test says otherwise; and the scopes it advertises. */
  resource: string | null = null;
  scopes: string[] | null = null;
  /**
   * How it refuses a token it does not take: MCP's 401; a JSON-RPC error naming `invalid_token` in a 200; or that error
   * in a 403 with no `WWW-Authenticate`.
   */
  refusal: "401" | "jsonrpc" | "403" = "401";
  /** Waits its metadata and its `initialize` answers this long, in milliseconds; and how often its metadata was asked. */
  metaDelay = 0;
  initDelay = 0;
  metaAsked = 0;
  /** The token each session it opened was opened with. */
  readonly issued = new Map<string, string | null>();
  /** Its tools, and how many one page of its list holds (all with none). */
  names = ["list_tasks"];
  pageSize: number | null = null;
  /** Streams left open, ended when the tool stops. */
  private readonly open: ReadableStreamDefaultController<Uint8Array>[] = [];
  private sessions = 0;

  constructor(readonly auth: FakeAuth | null) {
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => this.answer(r) });
    this.url = `http://127.0.0.1:${this.server.port}/mcp`;
  }

  private async answer(r: Request): Promise<Response> {
    const u = new URL(r.url);
    const base = `http://127.0.0.1:${this.server.port}`;
    if (u.pathname === "/.well-known/oauth-protected-resource/mcp" || u.pathname === "/.well-known/oauth-protected-resource") {
      this.metaAsked++;
      if (this.metaDelay) await Bun.sleep(this.metaDelay);
      return Response.json({ resource: this.resource ?? this.url, authorization_servers: this.auth ? [this.auth.url] : [], ...(this.scopes ? { scopes_supported: this.scopes } : {}) });
    }
    // It answers at its address and at the same path with a slash after it, as one server may serve two resources.
    if ((u.pathname !== "/mcp" && u.pathname !== "/mcp/") || r.method !== "POST") return new Response("not found", { status: 404 });
    const token = r.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
    const msg = await r.json() as { id?: unknown; method: string; params?: { name?: string; cursor?: string } };
    this.calls.push({ method: msg.method, token, path: u.pathname, session: r.headers.get("mcp-session-id"), ...(msg.params?.name ? { tool: msg.params.name } : {}) });
    const account = token ? (this.auth?.valid.get(token) ?? (this.keys.has(token) ? "key" : undefined)) : undefined;
    if (!account && (this.refusal === "401" || !token || !("id" in msg))) return new Response(JSON.stringify({ error: "invalid_token" }), { status: 401, headers: { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` } });
    if (!account) return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "invalid_token: the access token expired or was revoked" } }, { status: this.refusal === "403" ? 403 : 200 });
    if (!("id" in msg)) return new Response(null, { status: 202 });
    let result: unknown;
    if (msg.method === "initialize" && this.initDelay) await Bun.sleep(this.initDelay);
    if (msg.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-tasks", version: "1" } };
    else if (msg.method === "tools/list") {
      const from = Number(msg.params?.cursor ?? 0);
      const size = this.pageSize ?? this.names.length;
      const tools = this.names.slice(from, from + size).map((name) => ({ name, description: `Does ${name}`, inputSchema: { type: "object" } }));
      result = { tools, ...(from + size < this.names.length ? { nextCursor: String(from + size) } : {}) };
    } else if (msg.method === "tools/call") {
      if (this.callDelay) await Bun.sleep(this.callDelay);
      result = { content: [{ type: "text", text: `tasks of ${account}: water the plants` }] };
    } else return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no such method" } });
    const headers: Record<string, string> = msg.method === "initialize" ? { "mcp-session-id": `s-${++this.sessions}` } : {};
    if (headers["mcp-session-id"]) this.issued.set(headers["mcp-session-id"], token);
    const body = { jsonrpc: "2.0", id: msg.id, result };
    const event = `event: message\ndata: ${JSON.stringify(body)}\n\n`;
    if (this.sse === "open") {
      const stream = new ReadableStream<Uint8Array>({ start: (c) => { c.enqueue(new TextEncoder().encode(": first a comment\n\n" + event)); this.open.push(c); } });
      return new Response(stream, { headers: { ...headers, "content-type": "text/event-stream" } });
    }
    if (this.sse) return new Response(event, { headers: { ...headers, "content-type": "text/event-stream" } });
    return Response.json(body, { headers });
  }

  /** The tokens the tool's calls carried, in order. */
  tokens(method = "tools/call"): (string | null)[] { return this.calls.filter((c) => c.method === method).map((c) => c.token); }

  stop(): void {
    for (const c of this.open.splice(0)) { try { c.close(); } catch { /* closed */ } }
    this.server.stop(true);
  }
}

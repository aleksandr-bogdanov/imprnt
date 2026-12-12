import { createHash, randomBytes } from "node:crypto";
import { line, type Line } from "../text/catalog.ts";

// The Hub as an MCP client's OAuth client (LG30 LG31), following the MCP specification revision 2025-06-18, Basic,
// Authorization: the tool's Protected Resource Metadata (RFC 9728), found from the `resource_metadata` of its 401's
// `WWW-Authenticate` header; its authorization server's metadata (RFC 8414); Dynamic Client Registration (RFC 7591)
// as a public client, or the public client ID the tool's settings name, as the revision's section Dynamic Client
// Registration allows for a server that registers none; the authorization code with PKCE S256 (OAuth 2.1 draft 13,
// section 7.5.2); the `resource` parameter (RFC 8707) in both the authorization and the token request; and the
// refresh grant (OAuth 2.1, section 4.3), keeping a rotated refresh token. The same revision says every authorization
// server endpoint is HTTPS.

/** What a sign-in needs from discovery and registration, kept with it until it ends. */
export interface Discovered {
  authorization: string;
  token: string;
  userinfo: string | null;
  resource: string;
  clientId: string;
  clientSecret: string | null;
  /** The scopes asked for: the tool's settings', else those its resource metadata advertises; none asks for no scope. */
  scope: string | null;
}

/**
 * How long one request to a tool's sign-in server may take: the renewer and the lines run on the main machine's tick,
 * which a server that never answers would otherwise hold for every person.
 */
export const OAUTH_WAIT_MS = 15_000;

export interface Tokens { access: string; refresh: string | null; expiresIn: number | null; account: string | null }

/** A sign-in step that did not work, with why in the catalog's words. */
export class OAuthRefused extends Error {
  constructor(readonly why: Line, readonly refused = false) { super(why); }
}

/**
 * Whether an address may carry a sign-in: HTTPS, as the revision requires of every authorization server endpoint; and
 * with IMPRNT_HUB_FAKES=1 only, the machine itself over HTTP, where a test's fake tool and server listen (H3's decision 1).
 */
export function secure(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === "https:") return true;
    return process.env.IMPRNT_HUB_FAKES === "1" && u.protocol === "http:" && u.hostname === "127.0.0.1";
  } catch { return false; }
}

const b64url = (b: Buffer) => b.toString("base64url");

/** A PKCE pair: the verifier the Hub keeps and its S256 challenge (RFC 7636 section 4). */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

export const nonce = (): string => b64url(randomBytes(24));

async function getJson(url: string): Promise<Record<string, unknown> | null> {
  if (!secure(url)) return null;
  try {
    const r = await fetch(url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(OAUTH_WAIT_MS) });
    if (!r.ok) return null;
    const v = await r.json();
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * The tool's canonical URI (MCP 2025-06-18, Authorization, Canonical Server URI): scheme and host in lower case, no
 * fragment. A slash that ends a path is kept, as that section lets it be part of the resource, so `/mcp` and `/mcp/`
 * are two resources; a lone `/` is the empty path (RFC 3986 section 6.2.3) and is left out.
 */
export function canonical(url: string): string {
  const u = new URL(url);
  u.hash = "";
  const s = u.toString();
  return u.pathname === "/" && !u.search ? s.slice(0, -1) : s;
}

/** RFC 9728 section 3.1 and RFC 8414 section 3.1: the well-known name goes between the host and the path, and any query stays. */
export const wellKnown = (url: string, name: string): string => {
  const u = new URL(url);
  const path = u.pathname.replace(/\/$/, "");
  return `${u.origin}/.well-known/${name}${path}${u.search}`;
};

/**
 * The tool's authorization server and how to reach it: an MCP request with no token gets 401 and the metadata's
 * address in `WWW-Authenticate`; without one, RFC 9728's well-known address of the tool. The server's own metadata is
 * at RFC 8414's well-known address, else OpenID Connect's.
 */
async function discover(tool: string): Promise<{ resource: string; scopes: string[]; meta: Record<string, unknown> }> {
  if (!secure(tool)) throw new OAuthRefused(line("toolWhyNotHttps"));
  let pointed: string | null = null;
  try {
    const r = await fetch(tool, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(OAUTH_WAIT_MS),
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "imprnt-hub", version: "0.0.0" } } }),
    });
    pointed = r.headers.get("www-authenticate")?.match(/resource_metadata="([^"]+)"/)?.[1] ?? null;
    await r.body?.cancel().catch(() => {});
  } catch { throw new OAuthRefused(line("toolWhyNetwork")); }
  const prm = (pointed ? await getJson(pointed) : null) ?? await getJson(wellKnown(tool, "oauth-protected-resource"));
  const servers = prm?.authorization_servers;
  const issuer = Array.isArray(servers) && typeof servers[0] === "string" ? servers[0] : null;
  if (!prm || !issuer) throw new OAuthRefused(line("toolWhyNoMetadata"));
  // RFC 9728 section 3.3: the metadata's `resource` is identical to the address the tool was reached at, else it is
  // not this tool's and is not used.
  if (prm.resource !== tool) throw new OAuthRefused(line("toolWhyNotItself"));
  if (!secure(issuer)) throw new OAuthRefused(line("toolWhyNotHttps"));
  const meta = await getJson(wellKnown(issuer, "oauth-authorization-server")) ?? await getJson(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
  if (!meta || typeof meta.authorization_endpoint !== "string" || typeof meta.token_endpoint !== "string") throw new OAuthRefused(line("toolWhyNoMetadata"));
  // RFC 8414 section 3.3 (and OpenID Connect Discovery 1.0, section 4.3): the server's `issuer` is identical to the
  // issuer its metadata was asked of.
  if (meta.issuer !== issuer) throw new OAuthRefused(line("toolWhyNotItself"));
  if (!secure(meta.authorization_endpoint) || !secure(meta.token_endpoint)) throw new OAuthRefused(line("toolWhyNotHttps"));
  const scopes = Array.isArray(prm.scopes_supported) ? prm.scopes_supported.filter((x): x is string => typeof x === "string" && /^\S+$/.test(x)) : [];
  return { resource: tool, scopes, meta };
}

/** Whether two addresses are the same resource: equal once each is written canonically. */
export function sameAddress(a: string, b: string): boolean {
  try { return canonical(a) === canonical(b); } catch { return false; }
}

/**
 * Discovery, then the client: the public client ID the tool's settings name, else registration as a public client with
 * this redirect where the server offers it (RFC 7591 section 2, `token_endpoint_auth_method` none), else no sign-in.
 */
export async function prepare(tool: { url: string; clientId?: string; scopes?: string[] }, redirect: string): Promise<Discovered> {
  const { resource, scopes, meta } = await discover(tool.url);
  const userinfo = typeof meta.userinfo_endpoint === "string" && secure(meta.userinfo_endpoint) ? meta.userinfo_endpoint : null;
  const wanted = tool.scopes?.length ? tool.scopes : scopes;
  const found = { authorization: meta.authorization_endpoint as string, token: meta.token_endpoint as string, userinfo, resource, scope: wanted.length ? wanted.join(" ") : null };
  if (tool.clientId) return { ...found, clientId: tool.clientId, clientSecret: null };
  const registration = typeof meta.registration_endpoint === "string" ? meta.registration_endpoint : null;
  if (!registration || !secure(registration)) throw new OAuthRefused(line("toolWhyNoRegistration"));
  let client: Record<string, unknown>;
  try {
    const r = await fetch(registration, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(OAUTH_WAIT_MS), headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ client_name: "imprnt Hub", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    });
    if (!r.ok) throw new OAuthRefused(line("toolWhyAnswer", { status: r.status }));
    client = await r.json() as Record<string, unknown>;
  } catch (e) { throw e instanceof OAuthRefused ? e : new OAuthRefused(line("toolWhyNetwork")); }
  if (typeof client.client_id !== "string") throw new OAuthRefused(line("toolWhyNoRegistration"));
  return { ...found, clientId: client.client_id, clientSecret: typeof client.client_secret === "string" ? client.client_secret : null };
}

/** The link the person opens: the authorization request with PKCE, state, resource and scope (OAuth 2.1 section 4.1.1). */
export function authorizationLink(d: Discovered, redirect: string, state: string, challenge: string): string {
  const u = new URL(d.authorization);
  const q = { response_type: "code", client_id: d.clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state, resource: d.resource, ...(d.scope ? { scope: d.scope } : {}) };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

/** A token endpoint's answer, read as the tokens or as a refusal (OAuth 2.1 sections 3.2.3 and 3.2.4). */
async function tokenRequest(endpoint: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  if (!secure(endpoint)) throw new OAuthRefused(line("toolWhyNotHttps"));
  let r: Response;
  try {
    r = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(OAUTH_WAIT_MS), headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form) });
  } catch { throw new OAuthRefused(line("toolWhyNetwork")); }
  const body = await r.json().catch(() => ({})) as Record<string, unknown>;
  // An error answer (400 or 401) refuses the grant; a server error says nothing of it.
  if (r.status === 400 || r.status === 401) throw new OAuthRefused(line("toolWhyAnswer", { status: r.status }), true);
  if (!r.ok || typeof body.access_token !== "string") throw new OAuthRefused(line("toolWhyAnswer", { status: r.status }));
  return body;
}

const client = (id: string, secret: string | null) => ({ client_id: id, ...(secret ? { client_secret: secret } : {}) });

/** Reads the account a token is for: an ID token's claims, else the user-info endpoint, else none (LG41). */
async function accountOf(body: Record<string, unknown>, userinfo: string | null): Promise<string | null> {
  const pick = (c: Record<string, unknown>) => [c.email, c.preferred_username, c.name].find((v): v is string => typeof v === "string" && !!v) ?? null;
  if (typeof body.id_token === "string") {
    try { const found = pick(JSON.parse(Buffer.from(body.id_token.split(".")[1] ?? "", "base64url").toString("utf8"))); if (found) return found; } catch { /* no claims to read */ }
  }
  if (!userinfo) return null;
  try {
    const r = await fetch(userinfo, { headers: { authorization: `Bearer ${body.access_token}`, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(OAUTH_WAIT_MS) });
    return r.ok ? pick(await r.json() as Record<string, unknown>) : null;
  } catch { return null; }
}

const tokensOf = (body: Record<string, unknown>, account: string | null): Tokens => ({
  access: body.access_token as string,
  refresh: typeof body.refresh_token === "string" ? body.refresh_token : null,
  expiresIn: typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : null,
  account,
});

/** The code the browser brought back, exchanged with the verifier (OAuth 2.1 section 4.1.3). */
export async function exchange(s: { token: string; userinfo: string | null; resource: string; clientId: string; clientSecret: string | null; redirect: string; verifier: string }, code: string): Promise<Tokens> {
  const body = await tokenRequest(s.token, { grant_type: "authorization_code", code, redirect_uri: s.redirect, code_verifier: s.verifier, resource: s.resource, ...client(s.clientId, s.clientSecret) });
  return tokensOf(body, await accountOf(body, s.userinfo));
}

/** A renewal with the refresh token (OAuth 2.1 section 4.3); a server that rotates it gives the next one. */
export async function refresh(s: { token: string; resource: string; clientId: string; clientSecret: string | null }, refreshToken: string): Promise<Tokens> {
  const body = await tokenRequest(s.token, { grant_type: "refresh_token", refresh_token: refreshToken, resource: s.resource, ...client(s.clientId, s.clientSecret) });
  return tokensOf(body, null);
}

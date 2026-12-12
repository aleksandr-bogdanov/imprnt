import { returnAddress, returnProblem } from "./return-address.ts";
import type { SQL } from "bun";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import type { Agents, ToolLogin } from "../engines/presets.ts";
import { HubError } from "../errors.ts";
import { linkFree, writeInHome, type Home } from "../home.ts";
import { askMain, joinedTo } from "../machines/joined.ts";
import { keyHash } from "../machines/machines.ts";
import { readSettings, type Read } from "../settings/settings.ts";
import { settleWarnings, type Finding } from "../store/store.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { ChatApp, Platform } from "../chat/app.ts";
import { storeAnswer, toGeneral, type ChatRow } from "../chat/posts.ts";
import { boardAddress } from "../logins/lines.ts";
import { listSet, listUnset, readValue, removeValue, valuePath, writeValue } from "../secrets/store.ts";
import { authorizationLink, canonical, exchange, nonce, OAuthRefused, pkce, prepare, refresh, sameAddress, type Discovered } from "./oauth.ts";

// Tool logins (LG29 to LG42, X43): the Hub keeps each person's login to each tool, signs it in through the tool's own
// site with the Board as the redirect, renews it once on the main machine before it runs out, and tells the person once
// in General when it is broken or missing and once when it works again. Chats reach a tool only through the Hub's proxy
// (proxy.ts), which reads the login from here on each call. A login and a key each hold for the address they were made
// for, so a tool whose address changes needs a new one and the old one never reaches the new address.

/** One person's tool that signs in or takes a key, from their own MCP servers in the settings. */
export interface ToolSpec { person: number; name: string; url: string; login: ToolLogin; clientId?: string; scopes?: string[] }

/** Every person's tools that the Hub lets in, in the settings' order. */
export function toolsOf(a: Agents): ToolSpec[] {
  const out: ToolSpec[] = [];
  for (const [person, s] of Object.entries(a.people)) {
    if (!/^\d+$/.test(person)) continue;
    for (const [name, server] of Object.entries(s.mcp ?? {})) {
      if ("url" in server && server.login) out.push({ person: Number(person), name, url: server.url, login: server.login, ...(server.clientId ? { clientId: server.clientId } : {}), ...(server.scopes ? { scopes: server.scopes } : {}) });
    }
  }
  return out;
}

export const toolOf = (a: Agents, person: number, name: string): ToolSpec | null => toolsOf(a).find((t) => t.person === person && t.name === name) ?? null;

/**
 * Whether a turn is its person's own (X43 LG29 LG33): a person's message in their own chat, work no other person
 * started, such as their own harvest, whose turn names no asker, the reply to their own errand landing back in their
 * chat, and the news of a council they asked for (CO28). A turn another person asked, a council's another person asked
 * included, and any other turn on another chat's agent's message, runs without the person's tool logins and keys (AM08).
 */
export const ownTurn = (person: number, turn: { asker: number | null; agent: boolean; continues: number | null }): boolean =>
  turn.agent || turn.continues !== null ? turn.continues !== null && Number(turn.continues) === Number(person) : turn.asker === null || Number(turn.asker) === Number(person);

/** A tool's fixed key by its name in the secret store, which holds it, never the person's MCP file (LG33 SE21). */
export const keyName = (person: number, tool: string): string => `tool-keys/${person}/${tool}`;

/** Where a tool's fixed key sits in the store on this machine. */
export const keyFile = (home: Home, person: number, tool: string): string => valuePath(home, keyName(person, tool))!;

/**
 * The key saved for this tool at its address now, or none: the value holds the address it was typed for, then the key,
 * and a file behind a link is never read (LG33).
 */
export function readKey(home: Home, spec: ToolSpec): string | null {
  const [address = "", key = ""] = (readValue(home, keyName(spec.person, spec.name)) ?? "").split("\n");
  return sameAddress(address, spec.url) && key.trim() ? key.trim() : null;
}

/** Saves a key typed on the Board for the tool's address now, in the secret store, never through a link (LG33 SE21 IH22). */
export function saveKey(home: Home, spec: ToolSpec, key: string): void {
  writeValue(home, keyName(spec.person, spec.name), `${spec.url}\n${key}`);
}

export interface ToolLoginRow {
  person: number; tool: string; state: "missing" | "broken" | "signed-in" | "works";
  expires_at: Date | null; renewed_at: Date | null; broken_since: Date | null; checked_at: Date | null; account: string | null;
  client_id: string | null; token_endpoint: string | null; resource: string | null; tools: string | null;
  /** Which tokens in the store are current: each sign-in and renewal makes the next (SE04). */
  version: number | string;
  /** Whether the store holds a refresh token for it. */
  renewable: boolean;
}

/** A tool login by its name in the secret store, which holds its tokens on the main machine (SE02 SE04). */
export const loginName = (person: number, tool: string): string => `tool-logins/${person}/${tool}`;

/** A tool login's tokens as the store holds them, with the version of the row they belong to. */
export interface HeldTokens { access: string; refresh: string | null; clientSecret: string | null; version: number }

export function readTokens(home: Home, person: number, tool: string): HeldTokens | null {
  const raw = readValue(home, loginName(person, tool));
  if (raw === null) return null;
  try {
    const t = JSON.parse(raw) as HeldTokens;
    return typeof t.access === "string" && t.access ? t : null;
  } catch { return null; }
}

const writeTokens = (home: Home, person: number, tool: string, t: HeldTokens) => writeValue(home, loginName(person, tool), JSON.stringify(t));

/**
 * The main machine's side of an added machine's tool call (SE10): a machine proving itself with its key gets the access
 * token of a login a chat can use now at the address it names, and its version, so a refusal it sees breaks only that
 * one; else null.
 */
export async function tokenFor(sql: SQL, home: Home, read: Read, body: ToolAsk): Promise<{ access: string; version: number } | null> {
  const spec = await askedBy(sql, read, body);
  const row = spec ? await toolLogin(sql, spec.person, spec.name) : null;
  // Only for the address the asking proxy will call, which its own settings copy names: a copy older than the login's
  // gets nothing, and the login stays as it is (LG29).
  const bound = typeof body.url === "string" && sameAddress(row?.resource ?? "", body.url);
  const t = spec && bound && usable(row, spec) ? readTokens(home, spec.person, spec.name) : null;
  return t && t.version === Number(row!.version) ? { access: t.access, version: t.version } : null;
}

/** What an added machine asks the main machine about one person's tool, with its name and its key, and the address it calls. */
type ToolAsk = { machine?: unknown; key?: unknown; person?: unknown; tool?: unknown; url?: unknown };

/** The tool an ask names, when a joined added machine asks with its own key (IH22); else null. */
async function askedBy(sql: SQL, read: Read, body: ToolAsk): Promise<ToolSpec | null> {
  if (typeof body.machine !== "string" || typeof body.key !== "string" || typeof body.tool !== "string" || typeof body.person !== "number") return null;
  if (!(await sql`select 1 from machines where machine = ${body.machine} and kind = 'added' and state = 'joined' and key_hash = ${keyHash(body.key)}`).length) return null;
  return toolOf(read.agents, body.person, body.tool);
}

/**
 * The main machine's side of a sign-in an added machine's turn needs a link for (LG42): made here, where its callback
 * comes back to and its verifier and client secret are held (SE07 LG30); null for an ask that proves nothing.
 */
export async function signInFor(sql: SQL, home: Home, read: Read, machine: string, clock: Clock, body: ToolAsk): Promise<{ link: string } | null> {
  const spec = await askedBy(sql, read, body);
  if (!spec || spec.login !== "sign-in") return null;
  try { return { link: (await startSignIn(sql, home, read, machine, clock, spec)).link }; } catch { return null; }
}

/**
 * An added machine's proxy asks the main machine for the login's token (SE10), naming the address it will call, which
 * the main machine holds the login to (LG29).
 */
export const fetchToken = (home: Home, spec: ToolSpec) => askMain<{ access: string; version: number }>(home, "/secrets/tool", { person: spec.person, tool: spec.name, url: spec.url });

export async function toolLogin(sql: SQL, person: number, tool: string): Promise<ToolLoginRow | null> {
  return (await sql`select * from tool_logins where person = ${person} and tool = ${tool}` as ToolLoginRow[])[0] ?? null;
}

/** A login a chat can use: one the tool did not refuse, made for the tool's address now (LG29 LG34). */
export const usable = (r: ToolLoginRow | null, spec: ToolSpec): boolean =>
  !!r && Number(r.version) > 0 && r.state !== "broken" && r.state !== "missing" && sameAddress(r.resource ?? "", spec.url);

/**
 * The tool asked for with no login at all: noticed from the chat that asked (LG34). A login that is there is left as it
 * is, whatever address it was made for: the settings a proxy reads may be an older copy than the ones the login was
 * made under, so only the settings' own change retires a login (retireUnbound).
 */
export async function markMissing(sql: SQL, spec: ToolSpec, at: Date): Promise<void> {
  await sql`insert into tool_logins (person, tool, state, broken_since) values (${spec.person}, ${spec.name}, 'missing', ${at}) on conflict (person, tool) do nothing`;
}

/**
 * A login made for an address its tool no longer has, retired as the settings change, in the transaction that holds the
 * settings' lock: it is missing, and nothing of it is sent, renewed or shown again (LG29). A tool taken out of the
 * settings keeps its login, which no chat reaches.
 */
export async function retireUnbound(tx: SQL, home: Home, a: Agents, at: Date): Promise<void> {
  for (const r of await tx`select person, tool, resource from tool_logins where resource is not null for update` as { person: number; tool: string; resource: string | null }[]) {
    const spec = toolOf(a, Number(r.person), r.tool);
    if (!spec || sameAddress(r.resource ?? "", spec.url)) continue;
    // Its version moves on under the row's lock, as a Remove's does: a renewal or a call still on its way matches no
    // version, and brings nothing back.
    await tx`update tool_logins set state = 'missing', version = version + 1, broken_since = coalesce(broken_since, ${at}), renewable = false, expires_at = null,
               account = null, tools = null, resource = null, renewing_at = null
             where person = ${r.person} and tool = ${r.tool} and resource is not distinct from ${r.resource}`;
    // Its tokens go from the store, and the list shows it as not set (SE15).
    removeValue(home, loginName(Number(r.person), r.tool));
    await listUnset(tx, loginName(Number(r.person), r.tool));
  }
}

/**
 * The tool refused a token: the login is broken, but only if that token is still the one kept, so a call that started
 * before a renewal never breaks the renewed login (LG32 LG34).
 */
export async function markRefused(sql: SQL, person: number, tool: string, version: number, at: Date): Promise<void> {
  await sql`update tool_logins set state = 'broken', broken_since = coalesce(broken_since, ${at})
            where person = ${person} and tool = ${tool} and version = ${version}`;
}

/** A call that worked with the token kept: the login works, which ends a warning (LG36); a listing is kept whole. */
export async function markWorks(sql: SQL, person: number, tool: string, version: number, at: Date, tools?: unknown[]): Promise<void> {
  await sql`update tool_logins set state = 'works', broken_since = null, checked_at = ${at} where person = ${person} and tool = ${tool} and version = ${version}`;
  if (tools !== undefined) await sql`update tool_logins set tools = ${JSON.stringify(tools)} where person = ${person} and tool = ${tool} and version = ${version}`;
}

/** A turn that asked for a tool with no working login: its answer gets a fresh link (LG42). One per message and tool. */
export async function recordAsk(sql: SQL, message: number, tool: string): Promise<void> {
  await sql`insert into tool_asks (message, tool) values (${message}, ${tool}) on conflict do nothing`;
}

/**
 * A fresh link for each tool a turn asked for with no working login, made as the turn ends and before its answer is
 * stored, on the Hub's clock, so the answer carries it (LG42).
 */
export async function askLinks(d: Pick<ToolDeps, "sql" | "clock" | "home" | "machine">, message: number): Promise<void> {
  const asks = await d.sql`select a.tool, c.person from tool_asks a join messages m on m.id = a.message join chats c on c.id = m.chat
                           where a.message = ${message} and a.link is null` as { tool: string; person: number }[];
  if (!asks.length) return;
  const read = readSettings(d.home.settings);
  for (const a of asks) {
    const spec = toolOf(read.agents, Number(a.person), a.tool);
    if (spec) await d.sql`update tool_asks set link = ${await freshLink(d.sql, d.home, read, d.machine, d.clock, spec)} where message = ${message} and tool = ${a.tool}`;
  }
}

/**
 * The links a turn's tool asks made, stored as parts of its answer in the answer's own transaction, right after it, so
 * nothing lands between (LG42). As an answer to the person's own message, quiet hours do not hold them (X26).
 */
export async function storeAskLinks(tx: SQL, app: ChatApp | undefined, chat: ChatRow, message: number, at: Date): Promise<void> {
  const asks = await tx`delete from tool_asks where message = ${message} returning tool, link` as { tool: string; link: string | null }[];
  for (const a of asks.sort((x, y) => x.tool.localeCompare(y.tool))) {
    if (!a.link) continue;
    const words = line("lineToolAsked", { tool: a.tool, link: a.link });
    await storeAnswer(tx, chat, message, app ? app.hubLine(words) : words, app?.limit ?? 2000, at);
  }
}

/**
 * Where the browser comes back to: the Board (LG30), which on an added machine is the main machine's, at the address
 * the household joined it by.
 */
export const redirectOf = (_read: Read, home: Home, _machine: string): string => {
  const address = returnAddress(home);
  if (!("origin" in address)) throw new OAuthRefused(returnProblem(address));
  return `${address.origin}/tools/callback`;
};

/** A tool sign-in on its way by its name in the store, which holds its PKCE verifier and client secret (SE04). */
const signInName = (person: number, tool: string, id: number): string => `signins/${person}/${tool}/${id}`;

/** What the store holds of a sign-in on its way: the verifier only the Hub knows, and the client secret its tool's registration gave. */
interface SignInHeld { verifier: string; clientSecret: string | null }

function readSignIn(home: Home, person: number, tool: string, id: number): SignInHeld | null {
  try {
    const held = JSON.parse(readValue(home, signInName(person, tool, id)) ?? "null") as SignInHeld | null;
    return held && typeof held.verifier === "string" ? held : null;
  } catch { return null; }
}

/** Ends sign-ins, however they ended: each one's file and its row in the store's list go with it (LG06 LG07 SE02 SE04). */
async function endSignIns(sql: SQL, home: Home, ended: { id: number | string; person: number | string; tool: string }[]): Promise<void> {
  for (const r of ended) {
    const name = signInName(Number(r.person), r.tool, Number(r.id));
    removeValue(home, name);
    await sql`delete from secrets where name = ${name}`;
  }
}

/**
 * A new sign-in for a person's tool (LG30), on the main machine, where its callback comes back to: discovery and the
 * client, then a link to the tool's own sign-in with a PKCE challenge whose verifier only the store holds, beside the
 * client secret, listed while the sign-in is on its way (SE02 SE04). Each sign-in has its own link, which works for
 * Login link life (LG07). The sign-in is in the store, preparing, before anything is asked of the network, and gets its
 * link only if it is still there, so a Cancel pressed meanwhile wins (LG06). Throws OAuthRefused with why when the tool
 * cannot be signed in, or the sign-in was cancelled.
 */
export async function startSignIn(sql: SQL, home: Home, read: Read, machine: string, clock: Clock, spec: ToolSpec): Promise<{ id: number; link: string }> {
  const redirect = redirectOf(read, home, machine);
  const { verifier, challenge } = pkce();
  const state = nonce();
  const id = Number((await sql`insert into tool_signins (person, tool, state, nonce, redirect, asked_at)
                               values (${spec.person}, ${spec.name}, 'preparing', ${state}, ${redirect}, ${clock.now()}) returning id` as { id: number }[])[0]!.id);
  const name = signInName(spec.person, spec.name, id);
  const ended = async () => { await sql`delete from tool_signins where id = ${id}`; await endSignIns(sql, home, [{ id, person: spec.person, tool: spec.name }]); };
  const hold = (clientSecret: string | null) => writeValue(home, name, JSON.stringify({ verifier, clientSecret } satisfies SignInHeld));
  let d: Discovered;
  try {
    hold(null);
    await listSet(sql, name, machine, "sign-in", clock.now());
    d = await prepare(spec, redirect);
  } catch (e) { await ended(); throw e; }
  const link = authorizationLink(d, redirect, state, challenge);
  if (d.clientSecret) hold(d.clientSecret);
  const ready = await sql`update tool_signins set state = 'waiting', link = ${link}, client_id = ${d.clientId}, token_endpoint = ${d.token},
                            userinfo_endpoint = ${d.userinfo}, resource = ${d.resource} where id = ${id} and state = 'preparing' returning id`;
  if (!ready.length) { await ended(); throw new OAuthRefused(line("toolWhyCancelled")); }
  return { id, link };
}

/** Cancel on the Board: every sign-in of that tool on its way, waiting or exchanging its code, is deleted with its file (LG06). */
export async function cancelSignIns(sql: SQL, home: Home, person: number, tool: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    await oneAtATime(tx, person, tool);
    const ended = await tx`delete from tool_signins where person = ${person} and tool = ${tool} returning id, person, tool` as { id: number; person: number; tool: string }[];
    await endSignIns(tx, home, ended);
    return ended.length > 0;
  });
}

/**
 * One Cancel or finalization at a time per person and tool, taken before any sign-in row is locked: two of them then
 * never hold each other's rows.
 */
const oneAtATime = (tx: SQL, person: number, tool: string) => tx`select pg_advisory_xact_lock(hashtext('imprnt-hub-tool-signin'), hashtext(${`${person}/${tool}`}))`;

interface SignInRow { id: number; person: number; tool: string; redirect: string; client_id: string; token_endpoint: string; userinfo_endpoint: string | null; resource: string; asked_at: Date }

/**
 * The browser back from the tool's own sign-in (LG30): the code is exchanged with the verifier, the login kept for every
 * chat of the person, and the sign-in deleted. A link past its life, cancelled or used is refused (LG06 LG07). Change
 * keeps the old login until this one has its tokens (LG41).
 */
export async function signedIn(sql: SQL, home: Home, read: Read, clock: Clock, state: string, code: string | null): Promise<Line> {
  const now = clock.now();
  const life = read.settings.loginLinkLife * 60_000;
  // The sign-in is taken in one statement, so a link is used once and a Cancel pressed first wins.
  const taken = (await sql`update tool_signins set state = 'exchanging' where nonce = ${state} and state = 'waiting' returning *` as SignInRow[])[0];
  if (!taken) return line("toolNotOpen");
  const id = Number(taken.id);
  const held = readSignIn(home, Number(taken.person), taken.tool, id);
  await endSignIns(sql, home, [taken]);
  const clientSecret = held?.clientSecret ?? null;
  const done = () => sql`delete from tool_signins where id = ${id}`;
  if (!held) { await done(); return line("toolNotOpen"); }
  if (now.getTime() - new Date(taken.asked_at).getTime() >= life) { await done(); return line("toolLinkExpired", { tool: taken.tool }); }
  if (!code) { await done(); return line("toolSignInRefused", { tool: taken.tool, why: line("toolWhyAnswer", { status: 400 }) }); }
  let tokens;
  try {
    tokens = await exchange({ token: taken.token_endpoint, userinfo: taken.userinfo_endpoint, resource: taken.resource, clientId: taken.client_id, clientSecret, redirect: taken.redirect, verifier: held.verifier }, code);
  } catch (e) {
    await done();
    return line("toolSignInRefused", { tool: taken.tool, why: e instanceof OAuthRefused ? e.why : line("toolWhyNetwork") });
  }
  const expires = tokens.expiresIn === null ? null : new Date(now.getTime() + tokens.expiresIn * 1000);
  const installed = await sql.begin(async (tx) => {
    await oneAtATime(tx, taken.person, taken.tool);
    // The sign-in is deleted and rechecked in one statement, which a Cancel deleting it first wins against: then
    // nothing of it is installed (LG06).
    if (!(await tx`delete from tool_signins where id = ${id} and state = 'exchanging' returning id`).length) return false;
    // The tokens go into the store under the row's next version, then the row names that version, in the one
    // transaction that holds the row: a renewal that started before this sign-in matches no version (SE04 LG41).
    const was = (await tx`select version from tool_logins where person = ${taken.person} and tool = ${taken.tool} for update` as { version: number | string }[])[0];
    const version = Number(was?.version ?? 0) + 1;
    writeTokens(home, Number(taken.person), taken.tool, { access: tokens.access, refresh: tokens.refresh, clientSecret, version });
    await tx`insert into tool_logins (person, tool, state, version, renewable, expires_at, renewed_at, account, client_id, token_endpoint, resource, tools)
             values (${taken.person}, ${taken.tool}, 'signed-in', ${version}, ${tokens.refresh !== null}, ${expires}, ${now}, ${tokens.account}, ${taken.client_id}, ${taken.token_endpoint}, ${canonical(taken.resource)}, null)
             on conflict (person, tool) do update set state = 'signed-in', version = excluded.version, renewable = excluded.renewable, expires_at = excluded.expires_at,
               renewed_at = excluded.renewed_at, renewing_at = null, broken_since = null, account = excluded.account, client_id = excluded.client_id,
               token_endpoint = excluded.token_endpoint, resource = excluded.resource`;
    // Listed as set by the account the sign-in used, held by the main machine, where sign-ins run (SE12 LG41).
    const main = (await tx`select machine from machines where kind = 'main' limit 1` as { machine: string }[])[0]?.machine;
    if (main) await listSet(tx, loginName(Number(taken.person), taken.tool), main, tokens.account ? { account: tokens.account } : "install", now);
    // Every other sign-in of the same tool still on its way ends: the login they were for is here.
    await endSignIns(tx, home, await tx`delete from tool_signins where person = ${taken.person} and tool = ${taken.tool} returning id, person, tool` as SignInRow[]);
    return true;
  });
  return installed ? line("toolSignedIn", { tool: taken.tool }) : line("toolNotOpen");
}

export interface ToolDeps { sql: SQL; clock: Clock; machine: string; home: Home; apps: Partial<Record<Platform, ChatApp>> }

/** How long before a token runs out the Hub renews it: 5 minutes, or half its life when that is shorter. */
const MARGIN_MS = 5 * 60_000;
/** How long one renewal holds its claim: a renewal that could not reach the server is tried again after it. */
const CLAIM_MS = 60_000;

/**
 * The one renewer (LG31): on the main machine's tick, each login with a refresh token is renewed before it runs out,
 * and right away once a tool refused its token. Each renewal is claimed in one statement, so it runs once per person
 * and tool, whichever process ticks, and it changes only the credentials it claimed: a Change that landed meanwhile
 * stays (LG41). A refused renewal breaks the login (LG34); one that works ends a warning (LG36).
 */
export async function renewTools(d: Pick<ToolDeps, "sql" | "clock" | "home">): Promise<void> {
  const now = d.clock.now();
  await d.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('imprnt-hub-settings'))`;
    const read = readSettings(d.home.settings);
    if (!read.problem) await retireUnbound(tx, d.home, read.agents, now);
  });
  const due = await d.sql`select person, tool from tool_logins where renewable and token_endpoint is not null
                          and (state = 'broken' or (expires_at is not null and expires_at - least(${MARGIN_MS / 1000} * interval '1 second', (expires_at - coalesce(renewed_at, expires_at)) / 2) <= ${now}))
                          and (renewing_at is null or renewing_at <= ${new Date(now.getTime() - CLAIM_MS)})` as { person: number; tool: string }[];
  for (const r of due) {
    const row = (await d.sql`update tool_logins set renewing_at = ${now} where person = ${r.person} and tool = ${r.tool} and renewable
                             and (renewing_at is null or renewing_at <= ${new Date(now.getTime() - CLAIM_MS)}) returning *` as ToolLoginRow[])[0];
    if (!row) continue;
    const held = readTokens(d.home, Number(row.person), row.tool);
    if (!held?.refresh || held.version !== Number(row.version)) continue;
    // What changes, only while the row still names the tokens this renewal read: a sign-in or renewal meanwhile wins.
    const settle = (f: (tx: SQL) => Promise<void>) => d.sql.begin(async (tx) => {
      const now2 = (await tx`select version from tool_logins where person = ${r.person} and tool = ${r.tool} for update` as { version: number | string }[])[0];
      if (Number(now2?.version) === held.version) await f(tx);
    });
    try {
      const t = await refresh({ token: row.token_endpoint!, resource: row.resource ?? "", clientId: row.client_id ?? "", clientSecret: held.clientSecret }, held.refresh);
      const at = d.clock.now();
      const expires = t.expiresIn === null ? null : new Date(at.getTime() + t.expiresIn * 1000);
      await settle(async (tx) => {
        writeTokens(d.home, Number(row.person), row.tool, { access: t.access, refresh: t.refresh ?? held.refresh, clientSecret: held.clientSecret, version: held.version + 1 });
        await tx`update tool_logins set version = ${held.version + 1}, expires_at = ${expires}, renewed_at = ${at}, renewing_at = null,
                 state = 'works', broken_since = null, checked_at = ${at} where person = ${r.person} and tool = ${r.tool}`;
      });
    } catch (e) {
      // A refused renewal is a broken login, and its refresh token is spent; a server that did not answer is tried again.
      if (e instanceof OAuthRefused && e.refused) {
        await settle(async (tx) => {
          writeTokens(d.home, Number(row.person), row.tool, { ...held, refresh: null });
          await tx`update tool_logins set state = 'broken', broken_since = coalesce(broken_since, ${d.clock.now()}), renewable = false, renewing_at = null
                   where person = ${r.person} and tool = ${r.tool}`;
        });
      }
    }
  }
}

/** A sign-in past Login link life is deleted with its file, keeping nothing of it (LG07). */
async function expireSignIns(d: ToolDeps, read: Read): Promise<void> {
  await endSignIns(d.sql, d.home, await d.sql`delete from tool_signins where asked_at <= ${new Date(d.clock.now().getTime() - read.settings.loginLinkLife * 60_000)} returning id, person, tool` as SignInRow[]);
}

/**
 * A fresh link for a person's tool, or the Board's address where Log in says why none could be made. An added machine
 * has the main machine make the sign-in, so its callback finds what it holds (LG30 SE07).
 */
async function freshLink(sql: SQL, home: Home, read: Read, machine: string, clock: Clock, spec: ToolSpec): Promise<string> {
  const board = boardAddress(read.settings, joinedTo(home)?.main ?? machine);
  if (joinedTo(home)) return (await askMain<{ link: string }>(home, "/secrets/signin", { person: spec.person, tool: spec.name }))?.link ?? board;
  try { return (await startSignIn(sql, home, read, machine, clock, spec)).link; } catch { return board; }
}

/**
 * A broken or missing tool login: one line in General for its person with a fresh link, never one per chat, and the
 * Board's warning; a call or renewal that works ends both, with one line (LG34 LG36). General's lines follow quiet
 * hours (X26).
 */
async function toolLines(d: ToolDeps, read: Read): Promise<void> {
  const rows = await d.sql`select t.*, p.name from tool_logins t join people p on p.id = t.person order by t.person, t.tool` as (ToolLoginRow & { name: string })[];
  const findings: Finding[] = [];
  const now = d.clock.now();
  for (const r of rows) {
    const spec = toolOf(read.agents, Number(r.person), r.tool);
    if (!spec) continue;
    const person = Number(r.person);
    const cause = `tool|${r.tool}`;
    // The warning stays until a call or renewal works, a sign-in alone not proving it (LG36).
    const told = (await d.sql`select 1 from told where cause = ${cause} and person = ${person}`).length > 0;
    if (r.state === "signed-in" && told) findings.push({ kind: "tool-login", subject: `${person}/${r.tool}`, what: { key: "toolBrokenWhat", slots: { tool: r.tool, person: r.name } }, todo: { key: "toolBrokenTodo", slots: { person: r.name } }, facts: [] });
    if (r.state === "broken" || r.state === "missing") {
      findings.push({ kind: "tool-login", subject: `${person}/${r.tool}`, what: { key: "toolBrokenWhat", slots: { tool: r.tool, person: r.name } }, todo: { key: "toolBrokenTodo", slots: { person: r.name } }, facts: [] });
      const key: LineKey = r.state === "broken" ? "lineToolBroken" : "lineToolMissing";
      if ((await d.sql`insert into told (cause, person, at) values (${cause}, ${person}, ${now}) on conflict do nothing returning person`).length) {
        await toGeneral(d.sql, d.apps, person, key, { tool: r.tool, link: await freshLink(d.sql, d.home, read, d.machine, d.clock, spec) }, d.clock.now());
      }
    } else if (r.state === "works") {
      if ((await d.sql`delete from told where cause = ${cause} and person = ${person} returning person`).length) {
        await toGeneral(d.sql, d.apps, person, "lineToolBack", { tool: r.tool }, d.clock.now());
      }
    }
  }
  await settleWarnings(d.sql, d.machine, ["tool-login"], findings, now);
}

/** One pass of tool logins on the main machine: sign-ins past their life, the renewer, the lines. */
export async function toolLogins(d: ToolDeps): Promise<void> {
  const look = await d.sql`select exists (select 1 from tool_logins) or exists (select 1 from tool_signins) or exists (select 1 from warnings where kind = 'tool-login') as any` as { any: boolean }[];
  if (!look[0]?.any) return;
  const read = readSettings(d.home.settings);
  await expireSignIns(d, read);
  await renewTools(d);
  await toolLines(d, read);
}

/**
 * The one-time move of tool logins an existing store kept in its database into the secret store (decision 1): each
 * row's tokens and client secret go to its file, the columns are emptied in the same transaction, and the login is
 * listed as set by the account it signed in to; a sign-in on its way keeps its verifier and client secret in the store
 * the same way.
 */
export async function moveToolTokens(sql: SQL, home: Home, machine: string): Promise<void> {
  await sql.begin(async (tx) => {
    const rows = await tx`select person, tool, access, refresh, client_secret, account, renewed_at, version from tool_logins where access is not null or refresh is not null or client_secret is not null for update` as
      { person: number; tool: string; access: string | null; refresh: string | null; client_secret: string | null; account: string | null; renewed_at: Date | null; version: number | string }[];
    for (const r of rows) {
      const version = Number(r.version) + 1;
      if (r.access) writeTokens(home, Number(r.person), r.tool, { access: r.access, refresh: r.refresh, clientSecret: r.client_secret, version });
      await tx`update tool_logins set access = null, refresh = null, client_secret = null, version = ${r.access ? version : r.version}, renewable = ${!!(r.access && r.refresh)}
               where person = ${r.person} and tool = ${r.tool}`;
      if (r.access) await listSet(tx, loginName(Number(r.person), r.tool), machine, r.account ? { account: r.account } : "install", new Date(r.renewed_at ?? Date.now()));
    }
    for (const s of await tx`select id, person, tool, verifier, client_secret, asked_at from tool_signins where verifier is not null or client_secret is not null for update` as
      { id: number; person: number; tool: string; verifier: string | null; client_secret: string | null; asked_at: Date }[]) {
      const name = signInName(Number(s.person), s.tool, Number(s.id));
      writeValue(home, name, JSON.stringify({ verifier: s.verifier ?? "", clientSecret: s.client_secret } satisfies SignInHeld));
      await tx`update tool_signins set verifier = null, client_secret = null where id = ${s.id}`;
      await listSet(tx, name, machine, "sign-in", new Date(s.asked_at));
    }
  });
}

import { returnAddress } from "./return-address.ts";
import type { SQL } from "bun";
import { statSync } from "node:fs";
import { confirm, dot, esc, layout, t, time, toast, type Page } from "../board/html.ts";
import type { Clock } from "../clock.ts";
import type { Agents } from "../engines/presets.ts";
import { HubError } from "../errors.ts";
import type { Home } from "../home.ts";
import type { Read } from "../settings/settings.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { nonce, OAuthRefused } from "./oauth.ts";
import { setSecret } from "../secrets/store.ts";
import { cancelSignIns, keyFile, keyName, readKey, saveKey, signedIn, startSignIn, toolLogin, toolOf, toolsOf, usable, type ToolSpec } from "./logins.ts";

// The Board's tool logins (LG30 LG33 LG38 LG41 LG06 LG07): each person's page in Settings lists their tools with their
// state and the account each is signed in to, with Sign in, Cancel and Change account; a key tool takes its key there.
// The browser comes back from a tool's own sign-in to this Board's callback, which sends it on to that person's page.
// The same page's Tool form adds, changes and removes the person's tools.

/**
 * One tool's row as it decides it (LG30 LG33 LG41 LG06): a key tool's key set or not, with when; a sign-in tool's state,
 * its account, its sign-in on its way with the link to open, and its one press. The page draws it as HTML and the API
 * as data.
 */
export interface ToolRow {
  spec: ToolSpec; state: "ok" | "bad" | "idle";
  /** Its state in words, each a part of its line. */
  said: string[];
  /** A key tool's key, when one is set for the tool's address now. */
  keySet?: Date;
  /** A sign-in on its way, with the page to open once it has one. */
  waiting?: { link: string | null };
  /** A sign-in tool's one press. */
  press?: "login" | "change" | "cancel";
}

export async function toolRowOf(sql: SQL, page: Page, home: Home, spec: ToolSpec): Promise<ToolRow> {
  if (spec.login === "key") {
    // A key typed for another address of the tool is no key for this one (LG29).
    const set = readKey(home, spec) ? statSync(keyFile(home, spec.person, spec.name)).mtime : undefined;
    return { spec, state: set ? "ok" : "bad", said: [set ? t(page, "toolKeySet", { time: time(page, set) }) : t(page, "toolKeyNone")], ...(set ? { keySet: set } : {}) };
  }
  const login = await toolLogin(sql, spec.person, spec.name);
  const works = usable(login, spec);
  // A sign-in on its way can be cancelled while it is prepared and while it exchanges its code too (LG06).
  const waiting = (await sql`select link from tool_signins where person = ${spec.person} and tool = ${spec.name} order by id desc limit 1` as { link: string | null }[])[0];
  const said: string[] = [];
  if (login && works) {
    said.push(t(page, "toolRowWorks", { time: time(page, new Date(login.renewed_at ?? login.checked_at ?? 0)) }));
    said.push(login.account ? t(page, "toolAccount", { account: login.account }) : t(page, "toolAccountUnknown"));
  } else if (login?.broken_since) said.push(t(page, "toolRowBroken", { time: time(page, new Date(login.broken_since)) }));
  if (waiting) said.push(t(page, "toolRowWaiting"));
  return { spec, state: waiting ? "idle" : login && works ? "ok" : "bad", said, ...(waiting ? { waiting: { link: waiting.link } } : {}),
    press: waiting ? "cancel" : works ? "change" : "login" };
}

/** A tool's press by its route's last part, and its label. */
export const TOOL_PRESSES = { login: "buttonToolLogIn", change: "buttonToolChange", cancel: "buttonToolCancel" } as const;

/** One tool's row: its state, its account, its link while a sign-in waits, and its buttons. */
async function rowOf(sql: SQL, page: Page, home: Home, spec: ToolSpec, person: string, full = true): Promise<string> {
  const r = await toolRowOf(sql, page, home, spec);
  const hidden = `<input type="hidden" name="person" value="${spec.person}"><input type="hidden" name="tool" value="${esc(spec.name)}">`;
  const button = (action: string, key: Parameters<typeof t>[1]) => `<form method="post" action="/tools/${action}">${hidden}<button type="submit" formaction="/tools/${action}#tools">${t(page, key)}</button></form>`;
  const where = `/settings/people/${spec.person}#tools`;
  const head = t(page, "toolRowHead", { person, tool: spec.name });
  const mark = r.state === "ok" ? `<span class="dot ok" aria-hidden="true"></span>` : dot(r.state);
  if (spec.login === "key") {
    const id = `tool-${spec.person}-${esc(spec.name).replace(/[^a-zA-Z0-9-]/g, "-")}`;
    const form = `<form method="post" action="/tools/key#tools">${hidden}<div class="sec-set"><label for="${id}">${t(page, "toolKeyLabel")}</label><input id="${id}" type="password" name="key" value="" autocomplete="off"><button type="submit">${t(page, "buttonToolKey")}</button></div></form>`;
    return `<li><div class="tool-row"><p class="tool-state">${mark}<strong>${head}</strong>${full || r.keySet ? r.said[0] : `<a href="${where}">${r.said[0]}</a>`}</p>${full ? form : ""}</div></li>`;
  }
  const said = r.said.map((x) => x === t(page, "toolRowWaiting") && r.waiting?.link ? `${x} <a href="${esc(r.waiting.link)}">${t(page, "toolOpenLink")}</a>` : x);
  return `<li><div class="tool-row"><p class="tool-state">${mark}<strong>${head}</strong>${said.join(" · ") || (full ? t(page, "statusToolNever") : `<a href="${where}">${t(page, "toolRowNotSignedIn")}</a>`)}</p>${full && r.press ? `<div class="actions">${button(r.press, TOOL_PRESSES[r.press])}</div>` : ""}</div></li>`;
}

/** A person's tools on their page in Settings, each with its state, its account and its one press (LG38 LG41). */
export async function personTools(sql: SQL, page: Page, read: Read, home: Home, person: number, name: string): Promise<string> {
  const specs = toolsOf(read.agents).filter((s) => s.person === person);
  if (!specs.length) return "";
  const rows: string[] = [];
  for (const s of specs) rows.push(await rowOf(sql, page, home, s, name));
  return `${httpsNotice(page, home, specs)}<ul class="lines tool-list">${rows.join("")}</ul>`;
}

/** Why no tool can sign in from this Board, while it has no HTTPS address for the tool to come back to (LG30). */
function httpsNotice(page: Page, home: Home, specs: ToolSpec[]): string {
  const words = httpsWords(page, home, specs);
  return words ? `<p class="note">${words}</p>` : "";
}

/** A chat's page: the state of its person's tools, which its MCP list names (LG38); one not signed in links to the person's page, where Sign in is. */
export async function chatToolsSection(sql: SQL, page: Page, read: Read, home: Home, person: number): Promise<string> {
  const specs = toolsOf(read.agents).filter((s) => s.person === person);
  if (!specs.length) return "";
  const name = (await sql`select name from people where id = ${person}` as { name: string }[])[0]?.name ?? "";
  const rows: string[] = [];
  for (const s of specs) rows.push(await rowOf(sql, page, home, s, name, false));
  return `<h2>${t(page, "toolsHeading")}</h2><ul class="rows">${rows.join("")}</ul>`;
}

/** The outcomes of sign-ins that came back, by the id their clean result page names: none is ever read from the address. */
const RESULTS = new Map<string, Line>();

/** What a sign-in that came back did, by the id its result page named; empty for an id this Board does not hold. */
export const toolResult = (done: string | null): string => done ? esc(RESULTS.get(done) ?? "") : "";

/**
 * A press on a tool's row: Log in and Change start a sign-in and show its link (LG30 LG41), Cancel ends every sign-in
 * on its way keeping nothing (LG06), and a key is saved where keys are kept (LG33). Null for a press that names no tool
 * of the settings; else the notice, already safe to show.
 */
export async function toolPress(sql: SQL, read: Read, home: Home, machine: string, clock: Clock, action: string, form: { get(name: string): unknown }): Promise<ToolSaid | null> {
  const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : ""; };
  const spec = toolOf(read.agents, Number(text("person")) || 0, text("tool"));
  if (!spec) return null;
  if (action === "key") {
    if (spec.login !== "key") return null;
    // An empty field saves nothing, and the page says why.
    if (!text("key")) return { said: line("defaultNotSaved", { reason: line("statusToolKeyEmpty") }) };
    // Listed as typed on the Board, and handed to every machine whose chats may use it (SE12 SE21, decision 2).
    try { await setSecret(sql, home, machine, keyName(spec.person, spec.name), () => saveKey(home, spec, text("key")), "board", clock.now()); } catch (e) { if (e instanceof HubError) return { said: e.message }; throw e; }
    return { said: line("toolKeySaved") };
  }
  if (spec.login !== "sign-in") return null;
  if (action === "cancel") return { said: line((await cancelSignIns(sql, home, spec.person, spec.name)) ? "toolCancelled" : "toolNotOpen") };
  if (action !== "login" && action !== "change") return null;
  // The tool section gives this cause once, including after a press.
  if (!("origin" in returnAddress(home))) return { said: "" };
  try {
    const { link } = await startSignIn(sql, home, read, machine, clock, spec);
    return { said: line("toolOpenLink"), link };
  } catch (e) {
    return { said: line("toolSignInFailed", { why: e instanceof OAuthRefused ? e.why : line("toolWhyNetwork") }) };
  }
}

/** What a tool's press did: its line, and the sign-in page to open when it started one. */
export interface ToolSaid { said: string; link?: string }

/** A tool press's line as the person's page shows it: the sign-in page as a link to press. */
export const toolNoteHtml = (r: ToolSaid): string => r.link ? `<a href="${esc(r.link)}">${esc(r.said)}</a>` : esc(r.said);

/** Why no tool can sign in from this Board, while it has no HTTPS address for the tool to come back to (LG30); null when it can. */
export function httpsWords(page: Page, home: Home, specs: ToolSpec[]): string | null {
  const address = returnAddress(home);
  return specs.some((s) => s.login === "sign-in") && !("origin" in address) ? address.why === "permission" ? t(page, "toolHttpsPermission", { account: address.account }) : t(page, address.why === "disabled" ? "toolHttpsDisabled" : "toolHttpsUnavailable") : null;
}

/**
 * The browser back from the tool's own sign-in, with its code and state (LG30): handled, then sent on to a clean
 * result page, so neither the code nor the state stays in the browser's history (RFC 9700, section 4.3.1).
 */
export async function toolCallback(sql: SQL, home: Home, read: Read, clock: Clock, url: URL): Promise<string> {
  const state = url.searchParams.get("state") ?? "";
  // The person whose sign-in it was, read before the sign-in ends, so the result opens on their page.
  const person = state ? (await sql`select person from tool_signins where nonce = ${state}` as { person: number }[])[0]?.person : undefined;
  return resultPage(state ? await signedIn(sql, home, read, clock, state, url.searchParams.get("code")) : line("toolNotOpen"), person);
}

/** A clean result page for what a callback did, also one that could not be handled: its address names only an id. */
export function resultPage(said: Line, person?: number): string {
  const id = nonce();
  RESULTS.set(id, said);
  for (const old of RESULTS.keys()) { if (RESULTS.size <= 100) break; RESULTS.delete(old); }
  return person === undefined ? `/settings/people?done=${id}` : `/settings/people/${person}?done=${id}#tools`;
}

/**
 * The Settings page's Tool form (LG30 LG33): each person's tools, each with Remove asked once, and a folded form that
 * adds or changes one, open when a refused add came from it. The sign-in's client ID and scopes, which only some tools
 * that sign in want, fold away inside it.
 */
export function toolSettings(page: Page, a: Agents, hidden: string, people: { id: number; name: string }[], open = false, signIn = false, only?: number): string {
  const name = (id: string) => esc(people.find((p) => String(p.id) === id)?.name ?? id);
  const how = (login?: string): LineKey => (login === "sign-in" ? "toolFormSignIn" : login === "key" ? "toolFormKey" : "toolFormNeither");
  const entries = Object.entries(a.people).filter(([person]) => only === undefined || person === String(only)).flatMap(([person, s]) => Object.entries(s.mcp ?? {}).flatMap(([tool, server]) => ("url" in server ? [{ person, tool, server }] : [])));
  const items = entries.map(({ person, tool, server }) => `<li class="line-row"><span>${t(page, "toolEntry", { person: name(person), tool, url: server.url, how: line(how(server.login)) })}</span>` +
    confirm(t(page, "settingRemove"), t(page, "confirmRemoveTool", { tool, person: people.find((p) => String(p.id) === person)?.name ?? person }),
      `<form method="post" action="/presets/tool">${hidden}<input type="hidden" name="remove" value="yes"><input type="hidden" name="person" value="${esc(person)}"><input type="hidden" name="name" value="${esc(tool)}">` +
      `<button type="submit" formaction="/presets/tool#tools">${t(page, "settingRemove")}</button></form>`) + `</li>`).join("");
  const field = (id: string, label: LineKey, control: string) => `<div class="field"><label for="${id}">${t(page, label)}</label>${control}</div>`;
  const typed = `autocomplete="off" autocapitalize="off" spellcheck="false"`;
  const form = `<details class="fold set-add"${open ? " open" : ""}><summary>${t(page, "settingsAddTool")}</summary><form method="post" action="/presets/tool">${hidden}<div class="fields c2">` +
    // On a person's own page the tool is theirs; the page says whose.
    (only === undefined ? field("tool-person", "loginPerson", `<select id="tool-person" name="person">${people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>`) : `<input type="hidden" name="person" value="${only}">`) +
    field("tool-name", "toolFormName", `<input id="tool-name" ${typed} name="name" value="">`) +
    field("tool-url", "toolFormUrl", `<input id="tool-url" type="url" inputmode="url" ${typed} name="url" value="">`) +
    field("tool-login", "toolFormHow", `<select id="tool-login" name="login">${["sign-in", "key", ""].map((v) => `<option value="${v}">${t(page, how(v))}</option>`).join("")}</select>`) +
    `</div><details class="fold set-signin"${signIn ? " open" : ""}><summary>${t(page, "toolSignInDetails")}</summary><div class="fields c2">` +
    field("tool-client", "toolFormClientId", `<input id="tool-client" ${typed} name="clientId" value="">`) +
    field("tool-scopes", "toolFormScopes", `<input id="tool-scopes" ${typed} name="scopes" value="">`) +
    `</div></details><div class="actions"><button type="submit" formaction="/presets/tool#tools" formnovalidate>${t(page, "presetAdd")}</button></div></form></details>`;
  return `<p class="hint">${t(page, "toolSettingsAbout", { person: people.find((p) => p.id === only)?.name ?? people[0]?.name ?? "" })}</p>${items ? `<ul class="lines">${items}</ul>` : ""}${form}`;
}

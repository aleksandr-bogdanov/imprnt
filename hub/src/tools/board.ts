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

// The Board's tool logins (LG30 LG33 LG38 LG41 LG06 LG07): the Status page lists each person's tools with their state
// and the account each is signed in to, with Log in, Cancel and Change; a key tool takes its key here. The browser
// comes back from a tool's own sign-in to this Board's callback. The Settings page's Tool form adds, changes and removes
// a person's tool.

/** One tool's row: its state, its account, its link while a sign-in waits, and its buttons. */
async function rowOf(sql: SQL, page: Page, home: Home, spec: ToolSpec, person: string, full = true): Promise<string> {
  const hidden = `<input type="hidden" name="person" value="${spec.person}"><input type="hidden" name="tool" value="${esc(spec.name)}">`;
  const button = (action: string, key: Parameters<typeof t>[1]) => `<form method="post" action="/tools/${action}">${hidden}<button type="submit">${t(page, key)}</button></form>`;
  const head = t(page, "toolRowHead", { person, tool: spec.name });
  if (spec.login === "key") {
    // A key typed for another address of the tool is no key for this one (LG29).
    const said = readKey(home, spec) ? t(page, "toolKeySet", { time: time(page, statSync(keyFile(home, spec.person, spec.name)).mtime) }) : t(page, "toolKeyNone");
    const id = `tool-${spec.person}-${esc(spec.name).replace(/[^a-zA-Z0-9-]/g, "-")}`;
    const form = `<form method="post" action="/tools/key">${hidden}<div class="sec-set"><label for="${id}">${t(page, "toolKeyLabel")}</label><input id="${id}" type="password" name="key" value="" autocomplete="off"><button type="submit">${t(page, "buttonToolKey")}</button></div></form>`;
    const mark = readKey(home, spec) ? `<span class="dot ok" aria-hidden="true"></span>` : dot("bad");
    return `<li><div class="tool-row"><p class="tool-state">${mark}<strong>${head}</strong>${full || readKey(home, spec) ? said : `<a href="/tools">${said}</a>`}</p>${full ? form : ""}</div></li>`;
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
  if (waiting) said.push(waiting.link ? `${t(page, "toolRowWaiting")} <a href="${esc(waiting.link)}">${t(page, "toolOpenLink")}</a>` : t(page, "toolRowWaiting"));
  const press = waiting ? button("cancel", "buttonToolCancel") : works ? button("change", "buttonToolChange") : button("login", "buttonToolLogIn");
  const mark = waiting ? dot("idle") : login && works ? `<span class="dot ok" aria-hidden="true"></span>` : dot("bad");
  return `<li><div class="tool-row"><p class="tool-state">${mark}<strong>${head}</strong>${said.join(" · ") || (full ? t(page, "statusToolNever") : `<a href="/tools">${t(page, "toolRowNotSignedIn")}</a>`)}</p>${full ? `<div class="actions">${press}</div>` : ""}</div></li>`;
}

/** The Status page's tool logins: every person's tools that sign in or take a key (LG38 LG41). */
export async function toolsSection(sql: SQL, page: Page, read: Read, home: Home): Promise<string> {
  const specs = toolsOf(read.agents);
  if (!specs.length) return `<h2>${t(page, "toolsHeading")}</h2><p>${t(page, "toolsNone")}</p>`;
  const people = new Map((await sql`select id, name from people` as { id: number; name: string }[]).map((p) => [Number(p.id), p.name]));
  const rows: string[] = [];
  for (const s of specs) if (people.has(s.person)) rows.push(await rowOf(sql, page, home, s, people.get(s.person)!));
  return `<h2>${t(page, "toolsHeading")}</h2>${httpsNotice(page, home, specs)}<ul>${rows.join("")}</ul>`;
}

/** Why no tool can sign in from this Board, while it has no HTTPS address for the tool to come back to (LG30). */
function httpsNotice(page: Page, home: Home, specs: ToolSpec[]): string {
  const address = returnAddress(home);
  return specs.some((s) => s.login === "sign-in") && !("origin" in address) ? `<p class="note">${address.why === "permission" ? t(page, "toolHttpsPermission", { account: address.account }) : t(page, address.why === "disabled" ? "toolHttpsDisabled" : "toolHttpsUnavailable")}</p>` : "";
}

/** A chat's page: the state of its person's tools, which its MCP list names (LG38); one not signed in links to the tool logins page, where Log in is. */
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

/** The tools page: what a press or a sign-in did, then the tool logins. */
export async function toolsPage(sql: SQL, page: Page, read: Read, home: Home, notice?: string, done?: string | null): Promise<string> {
  const said = notice ?? (done ? esc(RESULTS.get(done) ?? "") : "");
  // It sits under Status, where each person's tool logins are listed.
  page.here = "/";
  page.crumb = `<a href="/">${t(page, "navStatus")}</a>`;
  // A saved key or a cancel only confirms the press; a sign-in's link, or why it failed, stays to be read and pressed.
  if (said) toast(page, said, said !== esc(line("toolKeySaved")) && said !== esc(line("toolCancelled")));
  const specs = toolsOf(read.agents);
  if (!specs.length) return layout(page, "toolsHeading", `<div class="empty-state"><p>${t(page, "toolsNone")}</p><p>${t(page, "toolsAddWhere")}</p><p class="go"><a href="/settings">${t(page, "navSettings")}</a></p></div>`);
  const people = new Map((await sql`select id, name from people` as { id: number; name: string }[]).map((p) => [Number(p.id), p.name]));
  const rows: string[] = [];
  for (const s of specs) if (people.has(s.person)) rows.push(await rowOf(sql, page, home, s, people.get(s.person)!));
  // The page is its own heading: no second "Tool logins" under the first.
  return layout(page, "toolsHeading", `<p class="soft">${t(page, "toolsAbout")}</p>${httpsNotice(page, home, specs)}<ul class="cards wide tool-list">${rows.join("")}</ul>`);
}

/**
 * A press on a tool's row: Log in and Change start a sign-in and show its link (LG30 LG41), Cancel ends every sign-in
 * on its way keeping nothing (LG06), and a key is saved where keys are kept (LG33). Null for a press that names no tool
 * of the settings; else the notice, already safe to show.
 */
export async function toolPress(sql: SQL, read: Read, home: Home, machine: string, clock: Clock, action: string, form: { get(name: string): unknown }): Promise<string | null> {
  const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : ""; };
  const spec = toolOf(read.agents, Number(text("person")) || 0, text("tool"));
  if (!spec) return null;
  if (action === "key") {
    if (spec.login !== "key") return null;
    // An empty field saves nothing, and the page says why.
    if (!text("key")) return esc(line("defaultNotSaved", { reason: line("statusToolKeyEmpty") }));
    // Listed as typed on the Board, and handed to every machine whose chats may use it (SE12 SE21, decision 2).
    try { await setSecret(sql, home, machine, keyName(spec.person, spec.name), () => saveKey(home, spec, text("key")), "board", clock.now()); } catch (e) { if (e instanceof HubError) return esc(e.message); throw e; }
    return esc(line("toolKeySaved"));
  }
  if (spec.login !== "sign-in") return null;
  if (action === "cancel") return esc(line((await cancelSignIns(sql, home, spec.person, spec.name)) ? "toolCancelled" : "toolNotOpen"));
  if (action !== "login" && action !== "change") return null;
  // The tool section gives this cause once, including after a press.
  if (!("origin" in returnAddress(home))) return "";
  try {
    const { link } = await startSignIn(sql, home, read, machine, clock, spec);
    return `<a href="${esc(link)}">${esc(line("toolOpenLink"))}</a>`;
  } catch (e) {
    return esc(line("toolSignInFailed", { why: e instanceof OAuthRefused ? e.why : line("toolWhyNetwork") }));
  }
}

/**
 * The browser back from the tool's own sign-in, with its code and state (LG30): handled, then sent on to a clean
 * result page, so neither the code nor the state stays in the browser's history (RFC 9700, section 4.3.1).
 */
export async function toolCallback(sql: SQL, home: Home, read: Read, clock: Clock, url: URL): Promise<string> {
  const state = url.searchParams.get("state") ?? "";
  return resultPage(state ? await signedIn(sql, home, read, clock, state, url.searchParams.get("code")) : line("toolNotOpen"));
}

/** A clean result page for what a callback did, also one that could not be handled: its address names only an id. */
export function resultPage(said: Line): string {
  const id = nonce();
  RESULTS.set(id, said);
  for (const old of RESULTS.keys()) { if (RESULTS.size <= 100) break; RESULTS.delete(old); }
  return `/tools?done=${id}`;
}

/**
 * The Settings page's Tool form (LG30 LG33): each person's tools, each with Remove asked once, and a folded form that
 * adds or changes one, open when a refused add came from it. The sign-in's client ID and scopes, which only some tools
 * that sign in want, fold away inside it.
 */
export function toolSettings(page: Page, a: Agents, hidden: string, people: { id: number; name: string }[], open = false, signIn = false): string {
  const name = (id: string) => esc(people.find((p) => String(p.id) === id)?.name ?? id);
  const how = (login?: string): LineKey => (login === "sign-in" ? "toolFormSignIn" : login === "key" ? "toolFormKey" : "toolFormNeither");
  const entries = Object.entries(a.people).flatMap(([person, s]) => Object.entries(s.mcp ?? {}).flatMap(([tool, server]) => ("url" in server ? [{ person, tool, server }] : [])));
  const items = entries.map(({ person, tool, server }) => `<li class="set-row"><span>${t(page, "toolEntry", { person: name(person), tool, url: server.url, how: line(how(server.login)) })}</span>` +
    confirm(t(page, "settingRemove"), t(page, "confirmRemoveTool", { tool, person: people.find((p) => String(p.id) === person)?.name ?? person }),
      `<form method="post" action="/presets/tool">${hidden}<input type="hidden" name="remove" value="yes"><input type="hidden" name="person" value="${esc(person)}"><input type="hidden" name="name" value="${esc(tool)}">` +
      `<button type="submit" formaction="/presets/tool#tools">${t(page, "settingRemove")}</button></form>`) + `</li>`).join("");
  const field = (id: string, label: LineKey, control: string) => `<div class="field"><label for="${id}">${t(page, label)}</label>${control}</div>`;
  const typed = `autocomplete="off" autocapitalize="off" spellcheck="false"`;
  const form = `<details class="fold set-add"${open ? " open" : ""}><summary>${t(page, "settingsAddTool")}</summary><form method="post" action="/presets/tool">${hidden}<div class="fields c2">` +
    field("tool-person", "loginPerson", `<select id="tool-person" name="person">${people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>`) +
    field("tool-name", "toolFormName", `<input id="tool-name" ${typed} name="name" value="">`) +
    field("tool-url", "toolFormUrl", `<input id="tool-url" type="url" inputmode="url" ${typed} name="url" value="">`) +
    field("tool-login", "toolFormHow", `<select id="tool-login" name="login">${["sign-in", "key", ""].map((v) => `<option value="${v}">${t(page, how(v))}</option>`).join("")}</select>`) +
    `</div><details class="fold set-signin"${signIn ? " open" : ""}><summary>${t(page, "toolSignInDetails")}</summary><div class="fields c2">` +
    field("tool-client", "toolFormClientId", `<input id="tool-client" ${typed} name="clientId" value="">`) +
    field("tool-scopes", "toolFormScopes", `<input id="tool-scopes" ${typed} name="scopes" value="">`) +
    `</div></details><div class="actions"><button type="submit" formaction="/presets/tool#tools" formnovalidate>${t(page, "presetAdd")}</button></div></form></details>`;
  return `<p class="hint">${t(page, "toolSettingsAbout")}</p>${items ? `<ul class="rows set-list">${items}</ul>` : ""}${form}`;
}

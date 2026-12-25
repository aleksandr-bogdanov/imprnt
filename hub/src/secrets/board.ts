import type { SQL } from "bun";
import { dot, esc, t, time, toast, type Page } from "../board/html.ts";
import type { Clock } from "../clock.ts";
import { HubError } from "../errors.ts";
import type { Home } from "../home.ts";
import type { Read } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { listed } from "../chat/posts.ts";
import { saveKey, toolOf } from "../tools/logins.ts";
import { consumers, entries, ownerName, secretName, usersOf, type Entry } from "./list.ts";
import { kindOf, readValue, removeSecret, setSecret, writeValue } from "./store.ts";

// The secrets' rows on Settings, Keys and logins (SE12 to SE15): every secret with its owner, its holder, set or not set, when and by whom,
// and what uses it. A value typed here is set or changed in its one place (SE06 SE14), shows only on a press of Show,
// on the page that press returns (SE13), and is removed only after the page names everything that still uses it (SE15).

/** What a person may type on the Board: a chat app's token, a per-token key, a tool's fixed key (SE06 SE21). */
const TYPED = new Set(["bot", "key", "tool-key"]);
/** What Remove takes: what was typed, and a tool login, which the tool's own sign-in sets again (SE15 SE07). */
const REMOVABLE = new Set([...TYPED, "tool-login"]);
/** What Show reveals: every value the main machine holds; never a plan login, which the Hub never reads, nor a plugin's secret (SE03 SE13 PG09). */
export const showable = (name: string): boolean => !["plan-login", "machine-key", "backup-key", "backup-login", "plugin-secret"].includes(kindOf(name) ?? "plan-login");

/** Who set a value, as the row says it (SE12): typed on the Board says only that, since the Board has no sign-in (X30). */
export function setWords(page: Page, e: Entry): string {
  if (e.setAt === null) return t(page, "secretNotSet");
  const at = time(page, e.setAt);
  if (e.setBy === "board") return t(page, "secretSetOnBoard", { time: at });
  return t(page, "secretSetBy", { time: at, who: setByWho(e.setBy) });
}

/** By whom a value was set, in words: the install, a join, a sign-in, or the account a sign-in used (SE12 LG41). */
export const setByWho = (by: string | null): string =>
  by === "join" ? line("secretByJoin") : by === "sign-in" ? line("secretBySignIn") : by?.startsWith("account:") ? by.slice(8) : line("secretByInstall");

/** Where a value goes in a line made from the catalog, so markup can go around the catalog's own words. */
const MARK = "\u0001";

const hiddenName = (e: Entry) => `<input type="hidden" name="name" value="${esc(e.name)}">`;

/** Whether a secret press's line stays on screen: a value set or removed only confirms the press and fades; anything else says why it did not happen. */
export const secretStays = (list: Entry[], notice: string): boolean =>
  !list.some((e) => notice === line("secretSaved", { secret: secretName(e.name) }) || notice === line("secretRemoved", { secret: secretName(e.name) }));

/** A list of users this long or longer folds under its count, so a row stays a few lines. */
export const FOLD_USERS = 4;

/**
 * One secret on one holder, as its row decides it (SE12 SE13 SE15): whose it is, what uses it, which presses it has,
 * and for a person's tool, whose page sets it. The page draws it as HTML and the API as data, from the same decisions.
 */
export interface SecretRowData {
  e: Entry; kind: string; owner: string; users: string[];
  /** Show, a typed value's field (Save or Change), Remove. */
  show: boolean; set: boolean; remove: boolean;
  /** A person's tool login or key: the person, by id, whose page sets it. */
  person?: string;
  /** The Discord servers the bot is in, for the bot's row. */
  servers: string | null;
  /** needs, keys, apps, plans, tools, or internal. */
  group: string;
}

/** Every secret's row, as Keys and logins lists them (SE12), and the people by id. */
export async function secretsData(sql: SQL, home: Home, read: Read, machine: string): Promise<{ rows: SecretRowData[]; people: Map<number, string> }> {
  const list = await entries(sql, home, read, machine);
  const people = new Map((await sql`select id, name from people` as { id: number; name: string }[]).map((p) => [Number(p.id), p.name]));
  const machines = new Map(list.map((e) => [e.holder, e.holderName]));
  const users = await consumers(sql);
  const servers = await sql`select distinct s.name from discord_servers s join accounts a on a.platform = 'discord'
    where s.id = a.server order by s.name` as { name: string }[];
  const rows = list.map((e): SecretRowData => {
    const kind = kindOf(e.name) ?? "";
    const isSet = e.setAt !== null;
    const person = kind === "tool-login" || kind === "tool-key" || kind === "plugin-secret" ? e.name.split("/")[kind === "plugin-secret" ? 2 : 1] : undefined;
    return {
      e, kind, owner: ownerName(e.name, people), users: usersOf(e.name, read, users, machines, e.holder),
      show: showable(e.name) && isSet, set: TYPED.has(kind) && kind !== "tool-key", remove: REMOVABLE.has(kind) && isSet,
      ...(person ? { person } : {}),
      servers: e.name === "bots/discord" && servers.length ? listed(servers.map((s) => s.name)) : null,
      group: !isSet && !["tool-login", "tool-key", "plugin-secret"].includes(kind) ? "needs" : GROUP_OF[kind] ?? "internal",
    };
  });
  return { rows, people };
}

/** The line under a secret's name: whose it is and where it is held, as the row's sentence has it after the name (SE12). */
export function whereWords(page: Page, d: SecretRowData): string {
  const after = t(page, "secretRowHead", { name: MARK, owner: d.owner, holder: d.e.holderName }).split(MARK)[1] ?? "";
  return after.startsWith(" · ") ? after.slice(3) : after;
}

/** What uses a secret, as its row says it: the users, or their count when the list is long (SE12). */
export const usedWords = (page: Page, users: string[]): string => users.length >= FOLD_USERS
  ? t(page, users.length === 1 ? "secretUsedCountOne" : "secretUsedCount", { n: users.length })
  : t(page, "secretUsedBy", { users: users.length ? listed(users) : line("partNothing") });

/** Where a person's tool login or key is set, as its row links to it (SE12 LG38). */
export const toolWhereWords = (page: Page, d: SecretRowData, people: Map<number, string>): string =>
  t(page, d.kind === "plugin-secret" ? "secretPluginWhere" : d.kind === "tool-key" ? "secretToolKeyWhere" : d.e.setAt !== null ? "secretLoginChange" : "secretLoginWhere", { person: people.get(Number(d.person)) ?? d.person ?? "" });

/**
 * One secret's row, its buttons, and its value when Show was pressed for it on this page. The row is one sentence (SE12)
 * drawn as lines: the secret and where it is held, when it was set and by whom, and what uses it; the dots between the
 * parts stay in the sentence and only the line breaks show.
 */
function rowOf(page: Page, d: SecretRowData, people: Map<number, string>, shown: { name: string; value: string } | null): string {
  const { e, users, servers } = d;
  // The secret's name is the row's title and where it is held a soft line under it; the sentence reads the same (SE12).
  const head = t(page, "secretRowHead", { name: MARK, owner: d.owner, holder: e.holderName });
  const [before = "", after = ""] = head.split(MARK);
  const sep = `<span class="sep"> · </span>`;
  const where = after.startsWith(" · ") ? `${sep}<span class="sec-line sec-where">${after.slice(3)}</span>` : `<span class="sec-line sec-where">${after}</span>`;
  const title = `<strong class="sec-name">${before}${esc(e.title)}</strong>${where}`;
  const usedLine = users.length >= FOLD_USERS
    ? `<details class="more sec-used"><summary>${t(page, users.length === 1 ? "secretUsedCountOne" : "secretUsedCount", { n: users.length })}</summary><p>${esc(listed(users))}</p></details>`
    : `<span class="sec-line">${t(page, "secretUsedBy", { users: users.length ? listed(users) : line("partNothing") })}</span>`;
  const isSet = e.setAt !== null;
  const id = `sec-${esc(e.name).replace(/[^a-zA-Z0-9-]/g, "-")}`;
  // The card's own anchor, apart from its field's id: a press on the card returns the page there.
  const card = `secret-${esc(e.name).replace(/[^a-zA-Z0-9-]/g, "-")}`;
  const isShown = shown !== null && shown.name === e.name;
  const show = !d.show ? ""
    : isShown ? `<a class="btn quiet" href="/settings/keys#${card}">${t(page, "buttonHide")}</a>`
    : `<form method="post" action="/secrets/show#${card}">${hiddenName(e)}<button type="submit" class="quiet">${t(page, "buttonShow")}</button></form>`;
  const setForm = `<form method="post" action="/secrets/set#${card}">${hiddenName(e)}<div class="sec-set">` +
    `<label for="${id}">${t(page, "secretValueLabel")}</label><input id="${id}" type="password" name="value" value="" autocomplete="off">` +
    `<button type="submit">${t(page, isSet ? "buttonSecretChange" : "buttonSecretSet")}</button></div></form>`;
  // Not set: the field is the point of the row. Set: changing it is one fold away.
  const set = !d.set ? "" : isSet ? `<details class="more sec-change"><summary>${t(page, "buttonSecretChange")}</summary>${setForm}</details>` : setForm;
  // Remove asks first, on the page its press returns, naming everything that still uses the secret (SE15).
  const remove = d.remove ? `<form method="post" action="/secrets/remove">${hiddenName(e)}<button type="submit" class="quiet">${t(page, "buttonSecretRemove")}</button></form>` : "";
  // The value in its own box, its words outside it.
  const value = isShown ? `<p class="sec-value">${t(page, "secretShownLabel", { secret: e.title, value: MARK }).replace(MARK, `</span><code>${esc(shown.value)}</code>`).replace(/^/, "<span>")}</p>` : "";
  const buttons = show || remove ? `<div class="actions">${show}${remove}</div>` : "";
  // A person's tool login and tool key are set on that person's page, so their rows lead there.
  const login = d.person ? `<p class="sec-go"><a href="${d.kind === "plugin-secret" ? `/settings/plugins/${esc(d.e.name.split("/")[1]!)}` : `/settings/people/${esc(d.person)}#tools`}">${toolWhereWords(page, d, people)}</a></p>` : "";
  return `<li><div class="sec-facts${isSet ? "" : " unset"}" id="${card}" data-land="${card}">${title}${sep}<span class="sec-line sec-state">${isSet ? "" : dot("bad")}${setWords(page, e)}</span>${sep}${usedLine}</div>` +
    `${servers ? `<p class="soft small">${t(page, "secretDiscordServer", { server: servers })}</p>` : ""}${value}${login}${set}${buttons}</li>`;
}

export interface SecretsView { notice?: string; shown?: { name: string; value: string }; confirm?: { name: string; users: string[] } }

/** Which group of Keys and logins a secret's row sits in: what needs a person first, then by kind, the Hub's own last. */
const GROUP_OF: Record<string, string> = { key: "keys", bot: "apps", "plan-login": "plans", "tool-key": "tools", "tool-login": "tools", "plugin-secret": "tools" };
const GROUPS: [string, Parameters<typeof t>[1]][] = [["needs", "keysGroupNeeds"], ["keys", "keysGroupKeys"], ["apps", "keysGroupApps"], ["plans", "keysGroupPlans"], ["tools", "keysGroupTools"]];

/** The secrets' rows for Keys and logins: what a press did, a remove to confirm, then the rows in their groups. */
export async function secretsBody(sql: SQL, page: Page, home: Home, read: Read, machine: string, v: SecretsView = {}): Promise<{ html: string; unset: number; keys: Record<string, Date | null> }> {
  const { rows: data, people } = await secretsData(sql, home, read, machine);
  const list = data.map((d) => d.e);
  if (v.notice) toast(page, esc(v.notice), secretStays(list, v.notice));
  // Keeping it comes first and Remove is the quiet one: the press that loses nothing is the easy one.
  const confirm = v.confirm
    ? `<div class="note strong sec-confirm"><p>${t(page, "secretBeforeRemove", { secret: secretName(v.confirm.name), users: v.confirm.users.length ? listed(v.confirm.users) : line("partNothing") })}</p>` +
      `<div class="actions"><a class="btn" href="/settings/keys">${t(page, "secretKeep")}</a>` +
      `<form method="post" action="/secrets/remove"><input type="hidden" name="name" value="${esc(v.confirm.name)}"><input type="hidden" name="yes" value="yes"><button type="submit" class="quiet">${t(page, "buttonSecretRemove")}</button></form></div></div>`
    : "";
  // What is not set needs a person, so it comes first, each row once; the Hub's own secrets fold away at the end.
  const unset = list.filter((e) => e.setAt === null).length;
  const row = (d: SecretRowData) => rowOf(page, d, people, v.shown ?? null);
  const keys: Record<string, Date | null> = {};
  for (const e of list) if (kindOf(e.name) === "key") keys[e.name.slice("keys/".length)] = e.setAt;
  const drawn = GROUPS.map(([id, label]) => {
    const rows = data.filter((d) => d.group === id).map(row).join("");
    return rows ? `<section class="sgrp" id="keys-${id}"><h2 class="sgrp-h">${t(page, label)}</h2><ul class="lines sec-list">${rows}</ul></section>` : "";
  }).join("");
  const internal = data.filter((d) => d.group === "internal");
  const shownInside = internal.some((d) => v.shown?.name === d.e.name || v.confirm?.name === d.e.name);
  const hub = internal.length ? `<details class="sgrp-fold" id="keys-internal"${shownInside ? " open" : ""}><summary><span class="sgrp-h">${t(page, "keysGroupInternal")}</span></summary><ul class="lines sec-list">${internal.map(row).join("")}</ul></details>` : "";
  return { unset, keys, html: confirm + (list.length ? drawn + hub : `<p class="empty">${t(page, "secretsNone")}</p>`) };
}

/** Every user of a secret, on every holder, named once (SE15). */
async function allUsers(sql: SQL, home: Home, read: Read, machine: string, name: string): Promise<string[]> {
  const list = (await entries(sql, home, read, machine)).filter((e) => e.name === name);
  const machines = new Map(list.map((e) => [e.holder, e.holderName]));
  const users = await consumers(sql);
  return [...new Set(list.flatMap((e) => usersOf(name, read, users, machines, e.holder)))];
}

/**
 * A press on the Secrets page (SE06 SE13 SE14 SE15): Set or Change writes the one value and lists it as set on the
 * Board; Show gives the page with that value; Remove first names every user, then removes it everywhere it is held.
 * Null for a press that names no secret of the list.
 */
export async function secretPress(sql: SQL, home: Home, read: Read, machine: string, clock: Clock, action: string, form: { get(name: string): unknown }): Promise<SecretsView | null> {
  const text = (k: string) => { const v = form.get(k); return typeof v === "string" ? v : ""; };
  const name = text("name").trim();
  const listedHere = (await entries(sql, home, read, machine)).some((e) => e.name === name);
  const kind = kindOf(name);
  if (!kind || !listedHere) return null;
  const said = secretName(name);
  if (action === "set") {
    if (!TYPED.has(kind)) return null;
    const value = text("value").trim();
    if (!value) return { notice: line("secretEmpty") };
    const [, person = "", tool = ""] = name.split("/");
    const spec = kind === "tool-key" ? toolOf(read.agents, Number(person), tool) : null;
    if (kind === "tool-key" && spec?.login !== "key") return null;
    try {
      await setSecret(sql, home, machine, name, () => spec ? saveKey(home, spec, value) : writeValue(home, name, value), "board", clock.now());
    } catch (e) { if (e instanceof HubError) return { notice: e.line }; throw e; }
    return { notice: line("secretSaved", { secret: said }) };
  }
  if (action === "show") {
    const raw = showable(name) ? readValue(home, name) : null;
    const value = raw === null ? null : shownValue(name, raw);
    if (value === null) return { notice: line("secretCannotShow", { secret: said }) };
    return { shown: { name, value } };
  }
  if (action === "remove") {
    if (!REMOVABLE.has(kind)) return null;
    if (text("yes") !== "yes") return { confirm: { name, users: await allUsers(sql, home, read, machine, name) } };
    // A tool login removed is no login: its chats get the tool's sign-in link again, never another login (SE15 X09).
    // Its row is held and its version moved on before its file goes, under the lock a renewal settles under, so a
    // renewal still on its way matches no version and brings nothing back (LG41).
    const [, person = "", tool = ""] = name.split("/");
    await removeSecret(sql, home, machine, name, kind !== "tool-login" ? undefined : async (tx) => {
      await tx`update tool_logins set state = 'missing', version = version + 1, broken_since = coalesce(broken_since, ${clock.now()}), renewable = false,
               expires_at = null, account = null, renewing_at = null where person = ${Number(person)} and tool = ${tool}`;
    });
    return { notice: line("secretRemoved", { secret: said }) };
  }
  return null;
}

/**
 * The value as a person uses it: a tool's key without the address it was typed for, a tool login's access token, a
 * sign-in's client secret, which its tool's registration gave; null for a sign-in whose tool gave none, as a public
 * client's gives none, whose verifier the Hub made and no person uses.
 */
export function shownValue(name: string, raw: string): string | null {
  const kind = kindOf(name);
  const field = (k: string) => { try { const v = (JSON.parse(raw) as Record<string, unknown>)[k]; return typeof v === "string" && v ? v : null; } catch { return null; } };
  if (kind === "tool-key") return raw.split("\n")[1]?.trim() ?? "";
  if (kind === "tool-login") return field("access") ?? "";
  if (kind === "sign-in") return field("clientSecret");
  return raw.trim();
}

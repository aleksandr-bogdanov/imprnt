import type { SQL } from "bun";
import { esc, layout, t, type Page } from "../board/html.ts";
import type { Home } from "../home.ts";
import { agentsFromFile, type Agents, type PersonSetup } from "../engines/presets.ts";
import { listed } from "../chat/posts.ts";
import { readSettings, saveAgents, underSettingsLock } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { PLUGIN_CHARACTERS, pluginOverflow, isOn, KIND_WORDS, PLUGIN_KINDS, pluginsOf, startText, type Plugin, type PluginKind } from "./plugins.ts";

// The plugin list on the Board (PL01 PL06 PL07 PL22): each person's Hub plugins with where each is on, a form to make
// or change one, and its switches for all their chats and for each chat. A change goes into the settings file through
// its one writer, so the main machine keeps it and every machine gets it (PL07). The list names the chats that still
// run with the old instructions: a chat's conversation keeps the start text it began with until its next fresh session.

interface PersonChats { id: number; name: string; chats: { id: number; name: string; session: string | null; start_print: string | null }[] }

/** The household's people with their open chats, as the store lists them. */
export async function pluginPeople(sql: SQL): Promise<PersonChats[]> {
  const people = await sql`select id, name from people order by id` as { id: number; name: string }[];
  const chats = await sql`select id, person, name, session, start_print from chats where state in ('open', 'making') order by id` as { id: number; person: number; name: string; session: string | null; start_print: string | null }[];
  return people.map((p) => ({ id: Number(p.id), name: p.name, chats: chats.filter((c) => Number(c.person) === Number(p.id)).map((c) => ({ ...c, id: Number(c.id) })) }));
}

/**
 * The chats of a person whose conversation started with other plugins or skills than the chat would start with now: a
 * chat with no conversation starts with the current ones, so it is never named (PL22).
 */
export function oldChats(home: Home, a: Agents, p: PersonChats): string[] {
  return p.chats.filter((c) => c.session !== null && (c.start_print ?? "") !== startText(home, p.id, c.id, a).print).map((c) => c.name);
}

/** Where a plugin is on, as the list says it (PL06). */
function where(p: Plugin, chats: PersonChats["chats"]): Line {
  // On for all their chats only with the person's own switch on, which a chat made later follows; each chat's own
  // switch counts where it has one.
  const on = chats.filter((c) => isOn(p, c.id));
  if (p.on && on.length === chats.length) return line("pluginOnAll", { name: p.name });
  return on.length ? line("pluginOnIn", { name: p.name, chats: listed(on.map((c) => c.name)) }) : line("pluginOff", { name: p.name });
}

export function pluginsPage(page: Page, home: Home, people: PersonChats[] | undefined, notice?: Line): string {
  const r = readSettings(home.settings);
  const version = `<input type="hidden" name="version" value="${esc(r.version)}">`;
  const kinds = (now?: PluginKind) => PLUGIN_KINDS.map((k) => `<option value="${k}"${k === now ? " selected" : ""}>${t(page, KIND_WORDS[k])}</option>`).join("");
  const form = (person: number, p?: Plugin) => `<form method="post" action="/plugins/save">${version}<input type="hidden" name="person" value="${person}">` +
    (p ? `<input type="hidden" name="was" value="${esc(p.name)}">` : "") +
    `<label>${t(page, "pluginName")} <input name="name" value="${esc(p?.name ?? "")}"></label> ` +
    `<label>${t(page, "pluginKind")} <select name="kind">${kinds(p?.kind)}</select></label><br>` +
    `<label>${t(page, "pluginText")}<br><textarea name="text" rows="6" cols="80">${esc(p?.text ?? "")}</textarea></label><br>` +
    `<button type="submit">${t(page, "pluginSave")}</button></form>`;
  const toggle = (person: number, p: Plugin, chat: number | null, to: string, label: string) =>
    `<form method="post" action="/plugins/switch" style="display:inline">${version}<input type="hidden" name="person" value="${person}"><input type="hidden" name="name" value="${esc(p.name)}">` +
    `<input type="hidden" name="chat" value="${chat ?? ""}"><input type="hidden" name="to" value="${to}"><button type="submit">${label}</button></form>`;
  const body = people === undefined ? `<p>${t(page, "storeUnreadable")}</p>` : people.map((person) => {
    const list = pluginsOf(r.agents, person.id);
    const over = pluginOverflow(list);
    const old = oldChats(home, r.agents, person);
    const items = list.map((saved) => {
      const p = over ? { ...saved, on: false, chats: {} } : saved;
      const all = `<p>${t(page, "pluginForAll")}: ${toggle(person.id, p, null, "on", t(page, "pluginOn"))} ${toggle(person.id, p, null, "off", t(page, "pluginOffButton"))}</p>`;
      const each = person.chats.map((c) => `<p>${t(page, "pluginForChat", { chat: c.name })}: ${toggle(person.id, p, c.id, "on", t(page, "pluginOn"))} ${toggle(person.id, p, c.id, "off", t(page, "pluginOffButton"))} ${toggle(person.id, p, c.id, "default", t(page, "pluginChatDefault"))}</p>`).join("");
      return `<li><p><strong>${esc(where(p, person.chats))}</strong> (${t(page, KIND_WORDS[p.kind])})</p>${all}${each}<details><summary>${t(page, "pluginText")}</summary>${form(person.id, p)}</details></li>`;
    }).join("");
    return `<h2>${esc(person.name)}</h2>` + (over ? `<p class="warning">${t(page, "pluginsOverWarning", { over, limit: PLUGIN_CHARACTERS })}</p>` : "") + (list.length ? `<ul>${items}</ul>` : `<p>${t(page, "pluginsNone")}</p>`) +
      (old.length ? `<p>${t(page, old.length === 1 ? "pluginsOldOne" : "pluginsOld", { chats: listed(old) })}</p>` : "") +
      `<h3>${t(page, "pluginNew")}</h3>${form(person.id)}`;
  }).join("");
  return layout(page, "pluginsHeading", `<p>${t(page, "pluginsAbout")}</p>` + (notice ? `<p class="notice">${esc(notice)}</p>` : "") + body);
}

type Form = (name: string) => string;

/** A person's plugins changed, checked as the settings file is read, so a change the file would refuse is never saved. */
function withPlugins(a: Agents, person: string, plugins: Plugin[]): Agents | { refused: Line } {
  const over = pluginOverflow(plugins);
  if (over) return { refused: line("pluginsOver", { over, limit: PLUGIN_CHARACTERS }) };
  const own: PersonSetup = { ...(a.people[person] ?? {}) };
  if (plugins.length) own.plugins = plugins; else delete own.plugins;
  const read = agentsFromFile({ presets: a.presets, household: a.household, people: { ...a.people, [person]: own }, logins: a.logins, prices: a.prices });
  return "reason" in read ? { refused: line("defaultNotSaved", { reason: read.reason }) } : read.agents;
}

/**
 * A press on the plugin list: Save makes a plugin or changes one, by the name it had (`was`); a switch sets it on or
 * off for all the person's chats, or for one chat, or gives that chat back to the person's switch (PL06). Under the
 * settings' one lock and its version, as every save of the settings (BD46 BD47). The line after a switch names the
 * chats that still run with the old instructions (PL22).
 */
export async function pressPlugins(sql: SQL, home: Home, path: string, text: Form): Promise<Line | null> {
  const person = text("person");
  if (!(await sql`select 1 from people where id = ${/^\d+$/.test(person) ? Number(person) : -1}`).length) return null;
  let named = "";
  let state: "on" | "off" | null = null;
  const saved = await underSettingsLock(sql, () => saveAgents(home.settings, text("version"), (a) => {
    const list = [...pluginsOf(a, person)];
    if (path === "/plugins/save") {
      const kind = text("kind") as PluginKind;
      const at = list.findIndex((p) => p.name === (text("was") || text("name")));
      const was = at >= 0 ? list[at]! : undefined;
      const p: Plugin = { name: text("name"), kind, text: text("text"), ...(was?.on !== undefined ? { on: was.on } : {}), ...(was?.chats ? { chats: was.chats } : {}) };
      if (at >= 0) list[at] = p; else list.push(p);
      named = p.name;
      const next = withPlugins(a, person, list);
      return "refused" in next ? next : { agents: next, said: line("pluginSaved", { name: p.name }) };
    }
    const at = list.findIndex((p) => p.name === text("name"));
    if (at < 0) return { refused: line("pluginMissing") };
    const p = { ...list[at]! };
    const to = text("to");
    const chat = text("chat");
    if (chat && !/^\d+$/.test(chat)) return { refused: line("pluginMissing") };
    if (!chat) p.on = to === "on";
    else {
      const chats = { ...(p.chats ?? {}) };
      if (to === "default") delete chats[chat]; else chats[chat] = to === "on";
      if (Object.keys(chats).length) p.chats = chats; else delete p.chats;
    }
    list[at] = p;
    named = p.name;
    state = (chat ? p.chats?.[chat] ?? p.on ?? false : p.on) ? "on" : "off";
    const next = withPlugins(a, person, list);
    return "refused" in next ? next : { agents: next, said: line("settingsSaved") };
  }));
  if (!saved.ok) return saved.line;
  if (state === null) return saved.said;
  const one = (await pluginPeople(sql)).find((p) => p.id === Number(person))!;
  const old = oldChats(home, readSettings(home.settings).agents, one);
  const shown = line(state === "on" ? "pluginStateOn" : "pluginStateOff");
  return old.length ? line(old.length === 1 ? "pluginChangedOne" : "pluginChanged", { name: named, state: shown, chats: listed(old) }) : line("pluginChangedNone", { name: named, state: shown });
}

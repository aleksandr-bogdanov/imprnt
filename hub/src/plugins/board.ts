import type { SQL } from "bun";
import type { Action, Form, Input, Item } from "../board/api/types.ts";
import type { PluginRowView, PluginSettingsView, PluginsView, SettingsList, SettingsRow, SettingsTable } from "../board/api/types-accounts.ts";
import { listed } from "../chat/posts.ts";
import { ln, press } from "../board/api/parts.ts";
import { controlHtml, esc, t, type Page } from "../board/html.ts";
import { switchControl } from "../board/settings/fields.ts";
import { switchPlugin, underSettingsLock } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import type { PluginDeps, Pressed, SettingsPart } from "./plugin.ts";
import { brokenPlugins, pluginNamed, pluginOn, plugins, pluginsOn, type Loaded } from "./registry.ts";
import { saveFields, settingsOf } from "./store.ts";

// The Plugins page (PG03 PG06): every plugin with its switch and, for each person, its settings. What a plugin declares
// is drawn here the same way for all of them, so neither the Board nor the Mac app knows any.

type Deps = Omit<PluginDeps, "id">;
/** What a press did, and whose form it was, so a refused one shows what was typed. */
export interface PluginPressed extends Pressed { plugin: string; person: number | null }

export const PLUGIN_PRESS = /^\/plugins\/([a-z][a-z0-9]{1,30})\/([a-z][a-zA-Z0-9-]*)$/;
const SWITCH = "switch", SAVE = "save", DO = "do-";

/** The page as data. */
export async function pluginsData(d: Deps, page: Page, pressed?: PluginPressed): Promise<PluginRowView[]> {
  const people = (await d.sql`select id, name from people order by id` as { id: number; name: string }[]).map((p) => ({ id: Number(p.id), name: p.name }));
  const rows: PluginRowView[] = [];
  for (const p of plugins()) {
    const on = pluginOn(d.home.settings, p.id);
    const missing = (p.needs ?? []).filter((n) => !Bun.which(n));
    const settings: PluginRowView["people"] = [];
    if (on && p.settings) for (const who of people) settings.push({ personId: who.id, person: who.name, settings: await settingsView(d, p, p.settings, page, who.id, pressed?.plugin === p.id && pressed.person === who.id ? pressed : undefined) });
    rows.push({
      id: p.id, name: p.name, about: p.about, on, own: p.own, state: missing.length ? "bad" : on ? "on" : "idle",
      line: missing.length ? ln(page, "pluginNeeds", { programs: listed(missing), machine: d.machine }) : on ? null : ln(page, "pluginStateOff"), ...(p.own ? { source: ln(page, "pluginOwn") } : {}),
      switch: { id: `plugin:${p.id}:switch`, title: p.name, apply: true, inputs: [{ id: "on", name: "on", label: ln(page, "pluginSwitch"), kind: "switch", value: on ? ["on"] : [] }], submit: press(SWITCH, ln(page, on ? "pluginSwitchOff" : "pluginSwitchOn"), `/plugins/${p.id}/${SWITCH}`) },
      people: settings,
    });
  }
  for (const b of brokenPlugins()) rows.push({ id: b.id, name: b.id, about: "", on: false, own: true, state: "bad", line: ln(page, "pluginBroken", { reason: b.why }), people: [] });
  return rows;
}

async function settingsView(d: Deps, p: Loaded, s: SettingsPart, page: Page, person: number, pressed?: Pressed): Promise<PluginSettingsView> {
  const deps = { ...d, id: p.id };
  if ("view" in s) { const v = await s.view(deps, page, person, pressed); return { items: [], forms: [], add: [], ...v }; }
  const now = await settingsOf(deps, person);
  const inputs = s.fields.map((f): Input => {
    const value = f.kind === "secret" ? "" : pressed?.typed?.[f.name] ?? now[f.name] ?? (f.kind === "choice" ? f.choices[0]?.value ?? "" : "");
    return { id: f.name, name: f.name, label: f.label, kind: f.kind, value: f.kind === "switch" ? value ? ["on"] : [] : [value], ...(f.help ? { help: f.help } : {}), ...(f.kind === "choice" ? { choices: f.choices } : {}) };
  });
  const does = (s.buttons ?? []).map((b) => press(b.name, b.label, `/plugins/${p.id}/${DO}${b.name}`, { person }, "default", b.confirm ? { confirm: b.confirm } : {}));
  return {
    items: does.length ? [{ id: `plugin:${p.id}:${person}:do`, title: p.name, controls: does }] : [], add: [],
    forms: inputs.length ? [{ id: `plugin:${p.id}:${person}`, title: p.name, inputs, submit: press(SAVE, ln(page, "settingsSave"), `/plugins/${p.id}/${SAVE}`, { person }) }] : [],
  };
}

/** Carries out a press; null when its plugin, person or thing is not there. */
export async function pressPlugin(d: Deps, path: string, text: (name: string) => string, all: (name: string) => string[]): Promise<PluginPressed | null> {
  const [, id, name] = PLUGIN_PRESS.exec(path)! as unknown as [string, string, string];
  const p = pluginNamed(id);
  if (!p) return null;
  if (name === SWITCH) {
    const on = text("on") === "on";
    const saved = await underSettingsLock(d.sql, () => switchPlugin(d.home.settings, id, on));
    return { plugin: id, person: null, ...(saved.ok ? { notice: line(on ? "pluginSwitchedOn" : "pluginSwitchedOff", { plugin: p.name }) } : { notice: saved.line, refused: true }) };
  }
  const person = Number(text("person")), s = p.settings;
  if (!s || !pluginOn(d.home.settings, id) || !Number.isInteger(person) || !(await d.sql`select 1 from people where id = ${person}`).length) return null;
  const deps = { ...d, id };
  const about = { plugin: id, person };
  if ("press" in s) { const did = await s.press(deps, name, person, text, all); return did && { ...did, ...about }; }
  if (name === SAVE) { await saveFields(deps, person, s.fields, text); return { ...about, notice: line("settingsSaved") }; }
  const b = s.buttons?.find((x) => DO + x.name === name);
  if (!b) return null;
  try { return { ...about, notice: await b.press(deps, person) }; } catch (e) { return { ...about, notice: line("pluginNotDone", { reason: String((e as Error)?.message ?? e) }), refused: true }; }
}

/** What each plugin switched on says on Status (PG04). One that breaks there says nothing. */
export async function pluginStatus(sql: SQL, settingsFile: string, page: Page): Promise<{ id: string; name: string; items: Item[] }[]> {
  const out: { id: string; name: string; items: Item[] }[] = [];
  for (const p of pluginsOn(settingsFile)) {
    const items = await sql.begin(async (tx) => await p.status?.(tx, page) ?? []).catch((): Item[] => []) as Item[];
    if (items.length) out.push({ id: p.id, name: p.name, items });
  }
  return out;
}

// ---- The same as the Board draws it ----

/** `one`: the plugin the page is opened at, and `shown` the list of its settings, when there are several. */
export function pluginsHtml(page: Page, view: Pick<PluginsView, "plugins">, one?: string, pressed?: PluginPressed, shown = pressed?.at): string {
  if (!view.plugins.length) return `<p class="empty">${t(page, "pluginsNone")}</p>`;
  const list = one ? view.plugins.filter((p) => p.id === one) : view.plugins;
  return `<ul class="cards wide">${list.map((p) => {
    const said = pressed?.plugin === p.id ? `<div class="note${pressed.refused ? " strong" : ""}" role="${pressed.refused ? "alert" : "status"}"><p>${esc(pressed.notice)}</p></div>` : "";
    const button = p.switch ? `<form method="post" action="${esc(p.switch.submit.path)}#${esc(p.id)}"><input type="hidden" name="on" value="${p.on ? "" : "on"}"><div class="actions"><button type="submit"${p.on ? "" : ` class="pri"`}>${esc(p.switch.submit.label)}</button></div></form>` : "";
    const people = p.people.map((w) => (p.people.length > 1 ? `<h3>${esc(w.person)}</h3>` : "") + settingsHtml(page, p.id, w.settings, pressed?.person === w.personId && pressed.typed ? pressed.at ?? ADD : undefined, shown)).join("");
    return `<li id="${esc(p.id)}"><p><strong>${esc(p.name)}</strong></p>${said}<p class="hint">${esc(p.about)}</p>${p.source ? `<p class="hint">${esc(p.source)}</p>` : ""}${p.line ? `<p>${esc(p.line)}</p>` : ""}${button}${people}</li>`;
  }).join("")}</ul>`;
}

type Choice = NonNullable<Input["choices"]>[number];
/** Where a refused press's words were typed: a list by its id, or the settings' own forms for something new. */
const ADD = "";
function settingsHtml(page: Page, id: string, v: PluginSettingsView, typed?: string, shown?: string): string {
  const choice = (form: Form, i: Input): string => {
    const option = (c: Choice) => `<option value="${esc(c.value)}"${c.value === i.value[0] ? " selected" : ""}>${esc(c.label)}</option>`;
    const groups = [...new Set(i.choices!.map((c) => c.group))];
    return `<select id="${esc(form.id)}-${esc(i.id)}" name="${esc(i.name)}" aria-label="${esc(i.label)}">${groups.map((g) => { const all = i.choices!.filter((c) => c.group === g).map(option).join(""); return g ? `<optgroup label="${esc(g)}">${all}</optgroup>` : all; }).join("")}</select>`;
  };
  const input = (form: Form, i: Input): string => {
    const at = `${esc(form.id)}-${esc(i.id)}`, value = esc(i.value[0] ?? "");
    if (i.kind === "checks") return `<div class="checks ticks">${i.choices!.map((c) => `<label><input type="checkbox" name="${esc(i.name)}" value="${esc(c.value)}"${i.value.includes(c.value) ? " checked" : ""}><span>${esc(c.label)}</span>${c.line ? `<span class="hint">${esc(c.line)}</span>` : ""}</label>`).join("")}</div>`;
    const control = i.kind === "choice" ? choice(form, i)
      : i.kind === "switch" ? switchControl(page, at, esc(i.name), i.value[0] === "on", esc(i.label))
      : i.kind === "textarea" ? `<textarea id="${at}" name="${esc(i.name)}" rows="5">${value}</textarea>`
      : `<input id="${at}" name="${esc(i.name)}"${i.kind === "secret" ? ` type="password"` : i.kind === "number" || i.kind === "time" ? ` type="${i.kind}"` : ""} value="${value}"${i.placeholder ? ` placeholder="${esc(i.placeholder)}"` : ""} autocomplete="off" autocapitalize="off" spellcheck="false">`;
    const drawn = `<div class="f"><label for="${at}">${esc(i.label)}</label>${control}${i.help || i.link ? `<p class="hint">${esc(i.help ?? "")}${i.link ? ` <a href="${esc(i.link.url)}" target="_blank" rel="noreferrer">${esc(i.link.label)}</a>` : ""}</p>` : ""}</div>`;
    return i.when ? `<div class="sub" data-when="${esc(i.when.input)}=${esc(i.when.values[0]!)}">${drawn}</div>` : drawn;
  };
  const hidden = (a: Action) => Object.entries(a.fields).flatMap(([k, all]) => all.map((x) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`)).join("");
  const form = (f: Form) => `<form method="post" action="${esc(f.submit.path)}" class="form">${hidden(f.submit)}${f.about ? `<p class="hint">${esc(f.about)}</p>` : ""}` +
    `${f.inputs.map((i) => input(f, i)).join("")}<div class="actions"><button type="submit"${f.submit.style === "primary" ? ` class="pri"` : ""} formaction="${esc(f.submit.path)}#${esc(id)}">${esc(f.submit.label)}</button></div></form>`;
  const fold = (f: Form, open: boolean) => `<details class="more"${open ? " open" : ""}><summary>${esc(f.title.replace(/\.\.\.$/, ""))}</summary><div class="more-body">${form(f)}</div></details>`;
  const items = v.items.map((b) => `<li><p><strong>${esc(b.title)}</strong></p>${b.subtitle ? `<p class="hint">${esc(b.subtitle)}</p>` : ""}${(b.lines ?? []).map((l) => `<p>${esc(l)}</p>`).join("")}<div class="actions">${b.controls.map(controlHtml).join("")}</div>${(b.forms ?? []).map((f) => fold(f, false)).join("")}</li>`).join("");
  // Each row's press has a form of its own beside the list's, which its button names.
  const rowHtml = (l: SettingsList, r: SettingsRow) => {
    const menu = l.form.inputs.find((i) => i.name === r.input);
    return `<div class="srow pick"><div class="srow-t"><span class="srow-l">${esc(r.name)}</span></div><div class="srow-c">${menu ? choice(l.form, menu) : `<span class="fixed">${esc(r.words ?? "")}</span>`}${r.line ? `<p class="hint">${esc(r.line)}</p>` : ""}` +
      `${l.form.inputs.filter((i) => menu && i.when?.input === menu.name).map((i) => input(l.form, i)).join("")}</div>${r.remove ? `<button type="submit" class="quiet minus" form="${esc(r.id)}" aria-label="${esc(r.remove.label)}" title="${esc(r.remove.label)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9"/></svg></button>` : ""}</div>`;
  };
  const table = (all: SettingsTable) => {
    const l = all.lists.find((x) => x.id === shown) ?? all.lists[0]!;
    return `<div class="sgrp list"><h3>${esc(all.title)}</h3>${all.lists.length > 1 ? `<div class="chips">${all.lists.map((x) => `<a href="/settings/plugins/${esc(id)}?list=${encodeURIComponent(x.id)}"${x === l ? ` aria-current="page"` : ""}>${esc(x.tab)}</a>`).join("")}</div>` : ""}` +
      `${l.lead ? `<p>${esc(l.lead)}</p>` : ""}<form method="post" action="${esc(l.form.submit.path)}#${esc(id)}" class="form" data-group>${hidden(l.form.submit)}<div class="srow pick head"><span>${esc(all.columns[0])}</span><span>${esc(all.columns[1])}</span></div><div class="sgrp-b">${l.rows.map((r) => rowHtml(l, r)).join("")}</div>` +
      `${l.lines.map((x) => `<p class="hint">${esc(x)}</p>`).join("")}<div class="actions group-save"><button type="submit">${esc(l.form.submit.label)}</button></div></form>` +
      l.rows.flatMap((r) => r.remove ? [`<form id="${esc(r.id)}" method="post" action="${esc(r.remove.path)}#${esc(id)}" hidden>${hidden(r.remove)}</form>`] : []).join("") +
      `${fold(l.add, typed === l.id)}${l.pick ? fold(l.pick, l.open === true && typed !== l.id && !!l.lead) : ""}</div>`;
  };
  return (v.about ? `<p class="hint">${esc(v.about)}</p>` : "") + (items ? `<ul class="cards">${items}</ul>` : v.empty ? `<p class="empty">${esc(v.empty)}</p>` : "") + v.forms.map(form).join("") + (v.table ? table(v.table) : "") + v.add.map((f) => fold(f, !v.items.length || typed === ADD)).join("");
}

import type { SQL } from "bun";
import type { Form, Input, Item } from "../board/api/types.ts";
import type { PluginRowView, PluginSettingsView, PluginsView } from "../board/api/types-accounts.ts";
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
export async function pressPlugin(d: Deps, path: string, text: (name: string) => string): Promise<PluginPressed | null> {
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
  if ("press" in s) { const did = await s.press(deps, name, person, text); return did && { ...did, ...about }; }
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

/** `one`: the plugin the page is opened at. */
export function pluginsHtml(page: Page, view: Pick<PluginsView, "plugins">, one?: string, pressed?: PluginPressed): string {
  if (!view.plugins.length) return `<p class="empty">${t(page, "pluginsNone")}</p>`;
  const list = one ? view.plugins.filter((p) => p.id === one) : view.plugins;
  return `<ul class="cards wide">${list.map((p) => {
    const said = pressed?.plugin === p.id ? `<div class="note${pressed.refused ? " strong" : ""}" role="${pressed.refused ? "alert" : "status"}"><p>${esc(pressed.notice)}</p></div>` : "";
    const button = p.switch ? `<form method="post" action="${esc(p.switch.submit.path)}#${esc(p.id)}"><input type="hidden" name="on" value="${p.on ? "" : "on"}"><div class="actions"><button type="submit"${p.on ? "" : ` class="pri"`}>${esc(p.switch.submit.label)}</button></div></form>` : "";
    const people = p.people.map((w) => (p.people.length > 1 ? `<h3>${esc(w.person)}</h3>` : "") + settingsHtml(page, p.id, w.settings, pressed?.person === w.personId && pressed.typed !== undefined)).join("");
    return `<li id="${esc(p.id)}"><p><strong>${esc(p.name)}</strong></p>${said}<p class="hint">${esc(p.about)}</p>${p.source ? `<p class="hint">${esc(p.source)}</p>` : ""}${p.line ? `<p>${esc(p.line)}</p>` : ""}${button}${people}</li>`;
  }).join("")}</ul>`;
}

function settingsHtml(page: Page, id: string, v: PluginSettingsView, typed: boolean): string {
  const input = (form: Form, i: Input): string => {
    const at = `${esc(form.id)}-${esc(i.id)}`, value = esc(i.value[0] ?? "");
    const control = i.kind === "choice" ? `<select id="${at}" name="${esc(i.name)}">${i.choices!.map((c) => `<option value="${esc(c.value)}"${c.value === i.value[0] ? " selected" : ""}>${esc(c.label)}</option>`).join("")}</select>`
      : i.kind === "switch" ? switchControl(page, at, esc(i.name), i.value[0] === "on", esc(i.label))
      : i.kind === "textarea" ? `<textarea id="${at}" name="${esc(i.name)}" rows="5">${value}</textarea>`
      : `<input id="${at}" name="${esc(i.name)}"${i.kind === "secret" ? ` type="password"` : i.kind === "number" || i.kind === "time" ? ` type="${i.kind}"` : ""} value="${value}" autocomplete="off" autocapitalize="off" spellcheck="false">`;
    const drawn = `<div class="f"><label for="${at}">${esc(i.label)}</label>${control}${i.help ? `<p class="hint">${esc(i.help)}</p>` : ""}</div>`;
    return i.when ? `<div class="sub" data-when="${esc(i.when.input)}=${esc(i.when.values[0]!)}">${drawn}</div>` : drawn;
  };
  const form = (f: Form) => `<form method="post" action="${esc(f.submit.path)}" class="form">${Object.entries(f.submit.fields).flatMap(([k, all]) => all.map((x) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`)).join("")}` +
    `${f.inputs.map((i) => input(f, i)).join("")}<div class="actions"><button type="submit"${f.submit.style === "primary" ? ` class="pri"` : ""} formaction="${esc(f.submit.path)}#${esc(id)}">${esc(f.submit.label)}</button></div></form>`;
  const fold = (f: Form, open: boolean) => `<details class="more"${open ? " open" : ""}><summary>${esc(f.title)}</summary><div class="more-body">${form(f)}</div></details>`;
  const items = v.items.map((b) => `<li><p><strong>${esc(b.title)}</strong></p>${b.subtitle ? `<p class="hint">${esc(b.subtitle)}</p>` : ""}${(b.lines ?? []).map((l) => `<p>${esc(l)}</p>`).join("")}<div class="actions">${b.controls.map(controlHtml).join("")}</div>${(b.forms ?? []).map((f) => fold(f, false)).join("")}</li>`).join("");
  return (v.about ? `<p class="hint">${esc(v.about)}</p>` : "") + (items ? `<ul class="cards">${items}</ul>` : v.empty ? `<p class="empty">${esc(v.empty)}</p>` : "") + v.forms.map(form).join("") + v.add.map((f) => fold(f, !v.items.length || typed)).join("");
}

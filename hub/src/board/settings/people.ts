import { GENERAL_LINES, LINE_TYPES, listed, QUIET } from "../../chat/posts.ts";
import { councilsForm } from "../../councils/board.ts";
import { ENGINE_NAMES, modelsOf, presetId, presetName, type Preset } from "../../engines/presets.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import { esc, t, type Page } from "../html.ts";
import { toolSettings } from "../../tools/board.ts";
import { machineOptions, numberInput } from "./fields.ts";
import { paneHead } from "./shell.ts";
import { LIMITS, type PersonRow, type SettingsView } from "./view.ts";

// The People tab (EN07 EN08 X26 BD49 BD60 PL06 LG38): one row per person with what their new chats run on and whether
// that is the household default or set for them, and each person's own page: their name, Runs on, quiet hours with the
// late warnings, councils, tools and Hub plugins. Add a person is a page of its own.

/** The kinds of message that still arrive in quiet hours under "Also urgent problems": the ones the Hub sends to a General. */
export const URGENT = LINE_TYPES.map(([k]) => k as string).filter((k) => GENERAL_LINES.has(k as LineKey));

const field = (id: string, label: string, control: string, hint = "") => `<div class="f"><label for="${id}">${label}</label>${control}${hint ? `<p class="hint">${hint}</p>` : ""}</div>`;

/** A person's own setup, when it is one the household still has. */
const ownSetup = (v: SettingsView, person: number): Preset | undefined => {
  const id = v.agents.people[String(person)]?.preset;
  return id === undefined ? undefined : v.agents.presets.find((p) => presetId(p) === id);
};
const household = (v: SettingsView) => v.agents.presets.find((p) => presetId(p) === v.agents.household);
/** A machine by its name: a person with none of their own gets the household's default machine, and a household with none the main one (CH06). */
const machineName = (v: SettingsView, id?: string) => {
  const m = id ?? v.agents.householdMachine;
  return m ? v.machines?.find((x) => x.machine === m)?.name ?? m : v.machines?.[0]?.name;
};

/** What a person's new chats run on, in one line, and whether it follows the household or is set for them (EN07 EN08). */
function runsOnLine(page: Page, v: SettingsView, p: PersonRow): { text: string; pill: string; none: boolean } {
  const s = v.agents.people[String(p.id)] ?? {};
  const own = ownSetup(v, p.id);
  const machine = machineName(v, s.machine);
  const on = (setup: Preset) => machine ? t(page, "personRowLine", { setup: presetName(setup), machine }) : t(page, "personRowLineNoMachine", { setup: presetName(setup) });
  if (s.preset !== undefined && !own) return { text: t(page, "personSetupGone", { person: p.name }), pill: "", none: true };
  if (own) return { text: on(own), pill: `<span class="pill own">${s.model ? t(page, "personSetForModel", { person: p.name, model: s.model }) : t(page, "personSetFor", { person: p.name })}</span>`, none: false };
  const h = household(v);
  if (!h) return { text: t(page, "personNoHousehold", { person: p.name }), pill: "", none: true };
  return { text: on(h), pill: `<span class="pill inherit">${t(page, "personFollows")}</span>`, none: false };
}

const appLine = (page: Page, p: PersonRow) => p.server_name ? t(page, "discordServerName", { server: p.server_name }) : p.app === "telegram" ? t(page, "appTelegram") : p.app === "discord" ? t(page, "appDiscord") : "";

/** Whether the tab waits on a person: nobody added, or someone whose new chats have nothing to run on. */
export const peopleNeed = (page: Page, v: SettingsView): boolean =>
  v.people !== undefined && (!v.people.length || v.people.some((p) => runsOnLine(page, v, p).none || p.zone_join));

const hiddenOf = (v: SettingsView) => `<input type="hidden" name="version" value="${esc(v.version)}">` +
  (v.people ?? []).map((p) => `<input type="hidden" name="person-label-${p.id}" value="${esc(p.name)}">`).join("") +
  v.agents.presets.map((p) => `<input type="hidden" name="setup-label-${esc(presetId(p))}" value="${esc(presetName(p))}">`).join("");

/** The people list: one row per person, linked to their page, and Add a person at the end. */
function list(page: Page, v: SettingsView): string {
  if (v.people === undefined) return `<p class="note">${t(page, "storeUnreadable")}</p>`;
  const rows = v.people.map((p) => {
    const r = runsOnLine(page, v, p);
    const s = v.agents.people[String(p.id)] ?? {};
    // Back to the household default in one press, keeping the person's machine and fallback.
    const back = ownSetup(v, p.id) || (s.preset !== undefined) ? `<form method="post" action="/presets/person">${hiddenOf(v)}<input type="hidden" name="person" value="${p.id}"><input type="hidden" name="from" value="list">` +
      `<input type="hidden" name="preset" value=""><input type="hidden" name="model" value=""><input type="hidden" name="machine" value="${esc(s.machine ?? "")}"><input type="hidden" name="fallback" value="${esc(s.fallback ?? "")}">` +
      `<button type="submit" class="quiet" formaction="/presets/person#person-${p.id}">${t(page, "personActionHousehold")}</button></form>` : "";
    const app = appLine(page, p);
    return `<li class="person-row" id="person-${p.id}" data-land="person-${p.id}"><a class="pr-open" href="/settings/people/${p.id}"><span class="pr-name">${esc(p.name)}${app ? ` <span class="soft">${app}</span>` : ""}</span>` +
      `<span class="pr-state">${r.none ? `<span class="ring" aria-hidden="true"></span>` : ""}${r.text} ${r.pill}</span>${p.zone_join ? `<span class="pr-state"><span class="ring" aria-hidden="true"></span>${esc(p.zone_join)}</span>` : ""}</a>` +
      (back ? `<div class="pr-act">${back}</div>` : "") + `</li>`;
  }).join("");
  return (v.people.length ? `<ul class="people">${rows}</ul>` : `<p class="empty">${t(page, "peopleNone")}</p>`) + `<a class="add-row" href="/settings/people/new">${t(page, "personAddHeading")}</a>`;
}

/** Add a person (BD49): the chat app, then its account ID and, for Discord, the server ID, each in a field of its own; a name and a vault. */
function addPage(page: Page, v: SettingsView): string {
  const general = v.notice !== undefined && v.notice.includes(line("personGeneralUse")) || (v.notice ?? "").startsWith(line("personGeneralThere").split(",")[0]!);
  // A refused Add comes back with what was typed; a press that posted the accounts line whole is read the same way (BD49).
  const pressed = v.press?.action === "/people/add" ? v.press : undefined;
  const [lineApp, lineAccount, lineServer] = (pressed?.accounts ?? "").split(/\s+/);
  const app = pressed?.app || lineApp || "discord";
  const kept = (value: string | undefined) => esc(value ?? "");
  const typed = `autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="numeric"`;
  return `<span class="set-at" id="add"></span><p class="lead">${t(page, "personAddAbout")}</p><form method="post" action="/people/add" class="form">` +
    `<fieldset class="f"><legend>${t(page, "personAddApp")}</legend><div class="seg" role="radiogroup" aria-label="${t(page, "personAddApp")}"><label><input type="radio" name="app" value="discord"${app === "discord" ? " checked" : ""}>${t(page, "appDiscord")}</label><label><input type="radio" name="app" value="telegram"${app === "telegram" ? " checked" : ""}>${t(page, "appTelegram")}</label></div></fieldset>` +
    field("account", t(page, "personAddAccountId"), `<input id="account" ${typed} name="account" value="${kept(pressed?.account || lineAccount)}">`, t(page, "personAddAccountHint")) +
    `<div class="sub" data-when="app=discord">${field("server", t(page, "personAddDiscordServer"), `<input id="server" ${typed} name="server" value="${kept(pressed?.server || lineServer)}">`, t(page, "personAddServerHint"))}</div>` +
    (general ? `<fieldset class="f"><legend>${t(page, "personGeneralChoice")}</legend><div class="checks"><label><input type="radio" name="general" value="use">${t(page, "personGeneralUse")}</label><label><input type="radio" name="general" value="rename">${t(page, "personGeneralRename")}</label></div></fieldset>` : "") +
    field("person-name", t(page, "personAddNameLabel"), `<input id="person-name" autocomplete="off" spellcheck="false" name="name" value="${kept(pressed?.name)}">`, t(page, "personAddNameHint")) +
    // A vault the person already has on this machine, used where it is; empty for a new one (IH26).
    `<details class="more"><summary>${t(page, "personVaultLabel")}</summary>${field("vault", t(page, "personVaultLabel"), `<input id="vault" autocomplete="off" autocapitalize="off" spellcheck="false" name="vault" value="${kept(pressed?.vault)}">`, t(page, "personVaultAbout"))}</details>` +
    `<div class="actions add-bar"><button type="submit" class="pri" formaction="/people/add#add">${t(page, "personAddButton")}</button><a class="btn quiet" href="/settings/people">${t(page, "addCancel")}</a></div></form>`;
}

/** A group of the person page: its heading, an anchor its presses land on, and its body. */
const group = (id: string, heading: string, inner: string) => `<section class="sgrp" id="${id}"><h2 class="sgrp-h">${heading}</h2><div data-land="${id}">${inner}</div></section>`;

/** Runs on: the setup, model, machine and fallback of a person's new chats, saved together (EN07 EN32). */
function runsOn(page: Page, v: SettingsView, p: PersonRow): string {
  const a = v.agents;
  const id = String(p.id);
  const s = a.people[id] ?? {};
  const own = ownSetup(v, p.id);
  const h = household(v);
  const setupOptions = `<option value="">${h ? t(page, "personHouseholdNow", { setup: presetName(h) }) : t(page, "personHouseholdNone")}</option>` +
    a.presets.map((x) => `<option value="${esc(presetId(x))}"${presetId(x) === s.preset ? " selected" : ""}>${esc(presetName(x))}</option>`).join("") +
    (s.preset !== undefined && !own ? `<option value="${esc(s.preset)}" selected>${t(page, "settingsPreviousSetup")}</option>` : "");
  const current = own ?? h;
  const models = current ? modelsOf(current) : [];
  // A select with one possible value is not drawn; its value is a line of text.
  const model = models.length > 1
    ? field(`model-${id}`, t(page, "personModel"), `<select id="model-${id}" name="model"><option value="">${t(page, "personModelSetup", { model: current!.model })}</option>${models.filter((m) => m !== current!.model).map((m) => `<option value="${esc(m)}"${m === s.model ? " selected" : ""}>${esc(m)}</option>`).join("")}</select>`)
    : `<input type="hidden" name="model" value="${esc(s.model ?? "")}">`;
  const machines = v.machines ?? [];
  const known = machines.some((m) => m.machine === s.machine);
  // Empty follows the household's default machine, which the choice names, so what an unset person gets is plain.
  const machine = machines.length > 1 || (s.machine && !known)
    ? field(`machine-${id}`, t(page, "personMachine"), `<select id="machine-${id}" name="machine"><option value="">${t(page, "personMachineHousehold", { machine: machineName(v) ?? line("personMachineMain") })}</option>` +
      machineOptions(page, v, s.machine) + `</select>`)
    : `<input type="hidden" name="machine" value="${esc(s.machine ?? "")}"><p class="hint">${t(page, "personMachineOnly", { machine: machines[0]?.name ?? line("personMachineMain") })}</p>`;
  // The fallback matters only when something of theirs pays with a plan (EN32).
  const plan = current?.pays === "plan" || (p.chats ?? []).some((c) => a.presets.find((x) => presetId(x) === c.preset)?.pays === "plan") || s.fallback !== undefined;
  const fallback = plan
    ? field(`fallback-${id}`, t(page, "personFallbackFor", { person: p.name }), `<select id="fallback-${id}" name="fallback"><option value="">${t(page, "fallbackWait")}</option>` +
      a.presets.filter((x) => presetId(x) !== (current ? presetId(current) : "")).map((x) => `<option value="${esc(presetId(x))}"${presetId(x) === s.fallback ? " selected" : ""}>${t(page, "fallbackSwitch", { setup: presetName(x) })}</option>`).join("") +
      (s.fallback && !a.presets.some((x) => presetId(x) === s.fallback) ? `<option value="${esc(s.fallback)}" selected>${t(page, "settingsPreviousSetup")}</option>` : "") + `</select>`)
    : `<input type="hidden" name="fallback" value="${esc(s.fallback ?? "")}">`;
  // A change applies to new chats only: the chats already running keep their own setup (CH06).
  const chats = (p.chats ?? []).length;
  const other = current ? (p.chats ?? []).filter((c) => c.preset !== presetId(current)).length : 0;
  const note = chats ? `<p class="hint">${other ? t(page, other === 1 ? "personChatsOtherOne" : "personChatsOther", { person: p.name, n: other }) : t(page, chats === 1 ? "personChatsKeepOne" : "personChatsKeep", { person: p.name, n: chats })}</p>` : "";
  return `<form method="post" action="/presets/person" class="form" data-group>${hiddenOf(v)}<input type="hidden" name="person" value="${esc(id)}">` +
    field(`preset-${id}`, t(page, "personDefault"), `<select id="preset-${id}" name="preset">${setupOptions}</select>`) + model + machine + fallback + note +
    `<div class="actions group-save"><button type="submit" formaction="/presets/person#runs-on" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

/** The plan login a person signs in with, as a line linking to Keys and logins, where logins are set (LG02). */
function planLogin(page: Page, v: SettingsView, p: PersonRow): string {
  const own = v.agents.logins.filter((l) => l.person === String(p.id));
  const lines = own.length ? own.map((l) => t(page, "personOwnLogin", { engine: line(ENGINE_NAMES[l.engine]), person: p.name })).join(". ") : t(page, "personHouseholdLogins");
  return `<p>${lines} <a href="/settings/keys#plan-logins">${t(page, own.length ? "personLoginsWhere" : "personAddOwnLogin", { person: p.name })}</a></p>`;
}

/** Quiet hours: from and until, what still reaches the person, and the late warnings in an Advanced fold (X26 MS13). */
function quiet(page: Page, p: PersonRow): string {
  const id = String(p.id);
  const m = p.quiet?.match(QUIET);
  const pad = (h?: string, mm?: string) => h === undefined ? "" : `${h.padStart(2, "0")}:${mm}`;
  const [from, until] = m ? [pad(m[1], m[2]), pad(m[3], m[4])] : ["", ""];
  const set = new Set(p.important);
  const mode = set.size === 0 ? "answers" : set.size === URGENT.length && URGENT.every((k) => set.has(k)) ? "urgent" : "custom";
  const types = LINE_TYPES.map(([key, label]) => `<label><input type="checkbox" name="important" value="${esc(key)}"${set.has(key) ? " checked" : ""}>${t(page, label)}</label>`).join("");
  const modes: [string, string][] = [["answers", t(page, "quietOnlyAnswers", { person: p.name })], ["urgent", t(page, "quietUrgent")], ["custom", t(page, "quietCustom")]];
  return `<form method="post" action="/people/quiet" class="form" data-group><input type="hidden" name="person" value="${esc(id)}">` +
    `<div class="pair">${field(`quiet-from-${id}`, t(page, "quietFrom"), `<input id="quiet-from-${id}" type="time" name="quiet-from" value="${from}">`)}${field(`quiet-to-${id}`, t(page, "quietUntil"), `<input id="quiet-to-${id}" type="time" name="quiet-to" value="${until}">`)}</div>` +
    `<p class="hint">${t(page, "personQuietHint")}</p>` +
    `<fieldset class="f"><legend>${t(page, "quietReaches", { person: p.name })}</legend><div class="checks">${modes.map(([v, l]) => `<label><input type="radio" name="important-mode" value="${v}"${v === mode ? " checked" : ""}>${l}</label>`).join("")}</div>` +
    `<div class="sub" data-when="important-mode=custom"><p class="hint">${t(page, "personImportant")}</p><div class="checks">${types}</div><input type="hidden" name="important" value=""></div></fieldset>` +
    `<details class="more"><summary>${t(page, "personLimitsName")}</summary><div class="more-body"><p class="hint">${t(page, "personLimitsAbout")}</p>` +
    LIMITS.map(([name, label]) => field(`${name}-${id}`, t(page, label), numberInput(page, `${name}-${id}`, name, (p as unknown as Record<string, number>)[name] ?? "", "unitSeconds", { min: 1, max: 86_400 }))).join("") +
    `</div></details><div class="actions group-save"><button type="submit" formaction="/people/quiet#quiet" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

/** Harvest: the model this person's chats are harvested with, and whether the daily harvest's line alerts them (HV31 X32). */
function harvest(page: Page, v: SettingsView, p: PersonRow): string {
  const id = String(p.id);
  const s = v.agents.people[id] ?? {};
  const alert = s.harvestAlert ?? "on";
  return `<form method="post" action="/presets/harvest" class="form" data-group>${hiddenOf(v)}<input type="hidden" name="person" value="${esc(id)}">` +
    field(`harvest-model-${id}`, t(page, "personHarvestModel"), `<input id="harvest-model-${id}" name="harvest-model" value="${esc(s.harvestModel ?? "")}" placeholder="${t(page, "personHarvestModelChat")}" autocomplete="off" spellcheck="false">`, t(page, "personHarvestModelAbout", { person: p.name })) +
    `<fieldset class="f"><legend>${t(page, "personHarvestAlert")}</legend><div class="checks">${(["on", "off"] as const).map((x) => `<label><input type="radio" name="harvest-alert" value="${x}"${x === alert ? " checked" : ""}>${t(page, x === "on" ? "personHarvestAlertOn" : "personHarvestAlertOff")}</label>`).join("")}</div></fieldset>` +
    `<div class="actions group-save"><button type="submit" formaction="/presets/harvest#harvest" formnovalidate>${t(page, "settingsSave")}</button></div></form>`;
}

/** A person's own page. */
function personPage(page: Page, v: SettingsView, p: PersonRow): string {
  const id = String(p.id);
  const app = appLine(page, p);
  const head = paneHead(page, esc(p.name), t(page, "personBlurb", { app: app || line("personAppUnknown"), person: p.name }), { href: "/settings/people", label: t(page, "settingsGroupPeople") });
  const join = p.zone_join ? `<p class="note">${esc(p.zone_join)}</p>` : "";
  // Their name, changed everywhere the Hub wrote it by one press (BD60).
  const rename = `<form method="post" action="/people/name"><input type="hidden" name="person" value="${esc(id)}">` +
    field(`name-${id}`, t(page, "personNameLabel"), `<div class="row"><input id="name-${id}" class="short" autocomplete="off" spellcheck="false" name="name" value="${esc(p.name)}"><button type="submit" formaction="/people/name#name">${t(page, "personRename")}</button></div>`) + `</form>`;
  const tools = (v.panes?.tools ?? "") + toolSettings(page, v.agents, hiddenOf(v), [{ id: p.id, name: p.name }], v.presetDraft?.action === "/presets/tool" && v.presetDraft.fields.remove !== "yes",
    Boolean(v.presetDraft?.action === "/presets/tool" && (v.presetDraft.fields.clientId || v.presetDraft.fields.scopes)), p.id);
  return head + join +
    group("runs-on", t(page, "personRunsOn"), runsOn(page, v, p) + planLogin(page, v, p)) +
    group("quiet", t(page, "personQuietName"), quiet(page, p)) +
    group("harvest", t(page, "chatHarvestHeading"), harvest(page, v, p)) +
    group("councils", t(page, "councilsHeading"), `<p class="hint">${t(page, "councilsAbout")}</p>` + councilsForm(page, v.agents, id, hiddenOf(v), (v.machines ?? []).map((m) => m.name))) +
    group("tools", t(page, "toolSettingsHeading"), tools) +
    group("plugins", t(page, "pluginsHeading"), v.panes?.plugins ?? `<p class="note">${t(page, "storeUnreadable")}</p>`) +
    group("name", t(page, "personRename"), rename);
}

/** The People tab, a person's page, or Add a person. */
export function peoplePane(page: Page, v: SettingsView, sub: string | undefined): { title: string; body: string } {
  if (sub === "new") return { title: t(page, "personAddHeading"), body: paneHead(page, t(page, "personAddHeading"), "", { href: "/settings/people", label: t(page, "settingsGroupPeople") }) + addPage(page, v) };
  const person = sub ? v.people?.find((p) => String(p.id) === sub) : undefined;
  if (person) return { title: esc(person.name), body: personPage(page, v, person) };
  return { title: t(page, "settingsGroupPeople"), body: `<span class="set-at" id="people-top"></span>${v.panes?.note ?? ""}${list(page, v)}` };
}

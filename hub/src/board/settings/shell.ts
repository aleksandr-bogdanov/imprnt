import { presetId, type Engine } from "../../engines/presets.ts";
import { DEFAULTS, SETTING_KEYS, SETTINGS, type SettingKey } from "../../settings/settings.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import { esc, layoutNamed, refused as refusedLine, t, toast, type Page } from "../html.ts";
import { saysLine } from "../pages.ts";
import { agentsPane, agentsStatus, comboOf } from "./agents.ts";
import { withPresetDraft } from "./draft.ts";
import { formGroups, refusedSetting, shownValue, advancedGroups } from "./fields.ts";
import { formPane, householdOn } from "./forms.ts";
import { keysPane, machinesPane } from "./places.ts";
import { peoplePane, peopleStatus } from "./people.ts";
import { TABS, type SettingsView, type Tab } from "./view.ts";

// Settings as seven tabs, each at its own address (BD06): below 900 pixels /settings is an index of the tabs with a
// status line each, and a tab is its own page with a link back; from 900 pixels the same list is a rail beside the tab.
// One response serves both, so no script is needed. A press is answered at its own route with the tab it belongs to,
// and its line lands where the press was, as the tab draws it.

const TAB_NAMES: Record<Tab, LineKey> = {
  agents: "tabAgents", people: "settingsGroupPeople", chats: "settingsGroupChats", machines: "settingsSectionMachines",
  keys: "tabKeys", household: "tabHousehold", advanced: "tabAdvanced",
};
const TAB_BLURBS: Record<Tab, LineKey> = {
  agents: "tabAgentsAbout", people: "tabPeopleAbout", chats: "tabChatsAbout", machines: "tabMachinesAbout",
  keys: "tabKeysAbout", household: "tabHouseholdAbout", advanced: "tabAdvancedAbout",
};
export const tabName = (page: Page, tab: Tab) => t(page, TAB_NAMES[tab]);

/** Where a press's answer is drawn: its tab, the page under it, and the element its line lands on. */
export interface Place { tab: Tab; sub?: string; at?: string }

/** Each press, by its route: the tab it belongs to, and where on it the answer lands. */
export function placeOf(v: SettingsView): Place {
  const p = v.press ?? (v.presetDraft ? { action: v.presetDraft.action, person: v.presetDraft.fields.person } : undefined);
  const tab = v.tab;
  if (!p) return { tab: tab ?? "agents", ...(v.sub ? { sub: v.sub } : {}) };
  const f = v.presetDraft?.fields ?? {};
  const person = p.person;
  const preset = f.preset ?? (p as { preset?: string }).preset;
  switch (p.action) {
    case "/settings": case "/settings/current": return { tab: tab ?? "advanced", at: "form-top" };
    case "/presets/add": return v.presetDraft || v.stale ? { tab: "agents", sub: `new/${comboOf(f.engine ?? "", f.pays ?? "")}`, at: "add" } : { tab: "agents" };
    case "/presets/edit": case "/presets/room": case "/presets/lines": case "/presets/remove": case "/presets/household":
      return { tab: "agents", ...(preset ? { at: `setup-${preset}` } : {}) };
    case "/presets/price": return { tab: "agents", at: "prices" };
    case "/presets/login": return { tab: "keys", at: "plan-logins" };
    case "/presets/person": return v.presetDraft?.fields.from === "list" || (p as { from?: string }).from === "list" ? { tab: "people", at: `person-${person}` } : { tab: "people", sub: person, at: "runs-on" };
    case "/presets/councils": return { tab: "people", sub: person, at: "councils" };
    case "/presets/tool": return { tab: "people", sub: person, at: "tools" };
    case "/people/quiet": return { tab: "people", sub: person, at: "quiet" };
    case "/people/name": return { tab: "people", sub: person, at: "name" };
    case "/people/add": return { tab: "people", sub: "new", at: "add" };
    case "/engine-install": { const id = setupOfEngine(v, p.group ?? ""); return { tab: "agents", ...(id ? { at: `setup-${id}` } : {}) }; }
  }
  if (p.action.startsWith("/machines/")) return { tab: "machines", at: p.machine && !["/machines/update", "/machines/yes", "/machines/remove-pending"].includes(p.action) ? `machine-${p.machine}` : p.action === "/machines/yes" || p.action === "/machines/remove-pending" ? "joins" : "machines" };
  return { tab: tab ?? "agents", ...(v.sub ? { sub: v.sub } : {}) };
}

/** One tab's status line, for the rail and the phone's index; needs marks a tab that waits on a person. */
interface Status { text: string; needs: boolean }

function statusOf(page: Page, v: SettingsView, tab: Tab): Status {
  const s = v.settings;
  switch (tab) {
    case "agents": return agentsStatus(page, v);
    case "people": return peopleStatus(page, v);
    case "chats": {
      const kept = t(page, s.keptRunning === "kept" ? "railChatsKept" : "railChatsPerMessage");
      return { text: `${kept}, ${t(page, s.whileWorking === "card" ? "railChatsCard" : "railChatsReaction")}`, needs: false };
    }
    case "machines": {
      const list = v.machines;
      if (v.panes?.machinesNeed) return { text: t(page, "railMachinesNeed"), needs: true };
      if (!list) return { text: t(page, "railUnreadable"), needs: false };
      const at = (m: string) => v.panes?.slots?.[m] ?? 5;
      if (list.length === 1) return { text: t(page, "railMachinesOne", { machine: list[0]!.name, chats: at(list[0]!.machine) }), needs: false };
      return { text: t(page, "railMachinesMany", { n: list.length, chats: list.reduce((n, m) => n + at(m.machine), 0) }), needs: false };
    }
    case "keys": {
      const unset = v.panes?.keysUnset;
      if (unset === undefined) return { text: t(page, "railUnreadable"), needs: false };
      return unset === 0 ? { text: t(page, "railKeysSet"), needs: false } : { text: t(page, unset === 1 ? "railKeysOne" : "railKeysMany", { n: unset }), needs: true };
    }
    case "household": {
      const { on, total } = householdOn(s);
      return { text: on === total ? t(page, "railHouseholdAll", { zone: s.timeZone }) : t(page, "railHousehold", { zone: s.timeZone, on, total }), needs: false };
    }
    case "advanced": {
      const n = advancedGroups().flatMap((g) => g.keys).filter((k) => shownValue(k, s) !== shownValue(k, DEFAULTS_ONCE())).length;
      return { text: n === 0 ? t(page, "railAdvancedNone") : t(page, n === 1 ? "railAdvancedOne" : "railAdvancedMany", { n }), needs: false };
    }
  }
}

let defaults: ReturnType<typeof DEFAULTS> | null = null;
/** The registry's defaults, read once; the time zone's default follows the machine, which a save never changes. */
const DEFAULTS_ONCE = () => (defaults ??= DEFAULTS());

/** The rail: the seven tabs with their status lines. On /settings it is the index a phone opens on. */
function rail(page: Page, v: SettingsView, current: Tab, index: boolean): string {
  const rows = TABS.map((tab) => {
    const st = statusOf(page, v, tab);
    return `<a class="rail-i" href="/settings/${tab}"${tab === current ? ` aria-current="page"` : ""}><span class="ri-n">${tabName(page, tab)}</span>` +
      `<span class="ri-s${st.needs ? " needs" : ""}">${st.needs ? `<span class="sr-only">${t(page, "railNeedsYou")} </span>` : ""}${st.text}</span></a>`;
  }).join("");
  const heading = index ? `<h1 class="rail-h">${t(page, "navSettings")}</h1>` : `<p class="rail-h">${t(page, "navSettings")}</p>`;
  return `<nav class="rail" aria-label="${t(page, "settingsRailLabel")}">${heading}${rows}</nav>`;
}

/** The beginnings of the lines that say a press did not happen, so they stay on screen until read. */
const refusals = () => [line("settingsBad", { setting: "\u0000", reason: "" }), line("personNotAdded", { reason: "\u0000" }), line("personNotRenamed", { reason: "\u0000" }), line("presetNotAdded", { reason: "\u0000" }), line("presetGone"), line("settingsNoStore"), line("retireRefused", { machine: "\u0000", left: "" }), line("presetInUse", { preset: "", uses: "\u0000" })]
  .map((l) => l.split("\u0000")[0]!);

/** A note placed first inside the element a press lands on, with the folds that hold it open; none when the page lacks it. */
function opened(html: string, at: string | undefined, note: string): { html: string; placed: boolean } {
  if (!at) return { html, placed: false };
  const id = esc(at).replace(/[^\w-]/g, "\\$&");
  const out = html.replace(new RegExp(`data-opens="${id}"`, "g"), (m) => `${m} open`);
  if (!note) return { html: out, placed: false };
  // An empty anchor, or the opening tag of the element that holds the place.
  const anchor = new RegExp(`<span class="set-at" id="${id}"></span>|<[a-z]+\\b[^>]*\\bdata-land="${id}"[^>]*>`);
  return anchor.test(out) ? { html: out.replace(anchor, (m) => m + note), placed: true } : { html: out, placed: false };
}

/** The pane's own head: Back on a phone, the title, and what the tab is for. */
export function paneHead(page: Page, title: string, blurb: string, back: { href: string; label: string }, h = "h1"): string {
  return `<a class="back" href="${back.href}">${back.label}</a><div class="pane-h"><${h}>${title}</${h}>${blurb ? `<p>${blurb}</p>` : ""}</div>`;
}

export function settingsPage(page: Page, v: SettingsView): string {
  const place = placeOf(v);
  const tab = place.tab;
  const index = v.index === true && !v.press;
  // The add-person invite is an ordinary link; only Discord's fixed authorize URL is linked.
  const invitation = v.notice?.match(/https:\/\/discord\.com\/oauth2\/authorize\?client_id=\d+&scope=bot%20applications.commands&permissions=\d+&guild_id=\d+/)?.[0];
  const words = v.notice === undefined ? "" : esc(v.notice);
  const said = invitation ? words.replace(esc(invitation), `<a href="${esc(invitation)}">${t(page, "discordInviteLink")}</a>`) : words;
  const adding = v.press?.action === "/people/add" && v.notice !== undefined;
  const added = adding && saysLine(v.notice!, "personAddedBoard");
  // A rename or an add with a part still to do stays in the page (BD60).
  const warned = (added && saysLine(v.notice!, "personAddedBoardWarned")) || (v.press?.action === "/people/name" && v.notice !== undefined && saysLine(v.notice, "personRenamedPart"));
  const refused = v.notice !== undefined && (v.stale || v.presetDraft !== undefined || (v.typed !== undefined && !v.current) || refusals().some((r) => v.notice!.startsWith(r)) || refusedLine(v.notice) || (adding && !added));
  const bad = refusedSetting(v);
  const inFlow = refused || warned || invitation !== undefined;
  const changedWords = v.notice === line("settingsSaved") && v.changed ? (v.changed.length ? t(page, "settingsSavedNamed", { settings: v.changed.map((k) => line(SETTINGS[k].label)).join(", ") }) : t(page, "settingsSavedNothing")) : said;
  if (said && !inFlow) toast(page, changedWords);
  // A note that lands inside a tab's one form offers Show current values as a press of that form, which already posts
  // every typed value; a form inside a form would end the outer one early.
  const inForm = formGroups(tab).length > 0 && place.at === "form-top";
  const draftFields = v.presetDraft ? `<input type="hidden" name="draft-action" value="${esc(v.presetDraft.action)}">` + Object.entries(v.presetDraft.fields).map(([k, value]) => `<input type="hidden" name="draft-${esc(k)}" value="${esc(value)}">`).join("") : "";
  const showCurrent = !v.stale ? "" : inForm ? `<div class="actions"><button type="submit" formaction="/settings/current" formnovalidate>${t(page, "settingsShowCurrent")}</button></div>`
    : `<form method="post" action="/settings/current"><input type="hidden" name="tab" value="${tab}">${SETTING_KEYS.filter((k) => v.typed?.[k] !== undefined).map((k) => `<input type="hidden" name="${k}" value="${esc(v.typed![k]!)}">`).join("")}${draftFields}<button type="submit">${t(page, "settingsShowCurrent")}</button></form>`;
  const flowNote = said && inFlow ? `<div class="note${refused ? " strong" : ""} set-note" role="${refused ? "alert" : "status"}"><p>${said}</p>${showCurrent}</div>` : "";
  const draft = v.presetDraft ?? (adding && !added ? { action: "/people/add", fields: Object.fromEntries((["app", "account", "server", "name", "vault", "accounts"] as const).map((k) => [k, v.press?.[k] ?? ""]).filter(([, x]) => x !== "")) } : undefined);
  const notes = (v.current ? `<p class="note strong set-note" role="status">${t(page, "settingsCurrentShown")}</p>` : "") +
    (v.copy ? `<p class="note strong set-note">${t(page, "settingsCopyNote")}</p>` : "");

  // A clean add returns to the list it added to; anything still to do stays on the add page.
  const kept = adding && added && !warned && !invitation ? undefined : place.sub;
  // A press for a person removed since the page was opened answers on the list.
  const sub = tab === "people" && kept && /^\d+$/.test(kept) && v.people && !v.people.some((p) => String(p.id) === kept) ? undefined : kept;
  const back = { href: "/settings", label: t(page, "navSettings") };
  let title = tabName(page, tab);
  let body: string;
  if (tab === "agents") ({ title, body } = agentsPane(page, v, sub, bad));
  else if (tab === "people") ({ title, body } = peoplePane(page, v, sub));
  else if (tab === "machines") body = machinesPane(page, v);
  else if (tab === "keys") body = keysPane(page, v);
  else ({ title, body } = formPane(page, v, tab, sub, bad));
  // A sub-page draws its own head with Back to its tab; a tab's head goes back to the index.
  const head = sub ? "" : paneHead(page, title, t(page, TAB_BLURBS[tab]), back, index ? "h2" : "h1");
  const restored = withPresetDraft(page, head + body, draft, v.current);
  const landed = opened(restored.html, place.at, flowNote);
  const top = landed.placed ? "" : flowNote;
  const lost = restored.lost ? `<div class="note set-note">${restored.lost}</div>` : "";
  page.here = "/settings";
  page.headless = true;
  page.script = true;
  page.bodyClass = `settings${index ? " is-index" : " is-tab"}`;
  const pane = `<section class="pane" aria-labelledby="pane-title">${top}${notes}${lost}${landed.html.replace(/<(h1|h2)>/, `<$1 id="pane-title">`)}</section>`;
  return layoutNamed(page, index ? line("navSettings") : `${line(TAB_NAMES[tab])}`, `<div class="set-shell" data-url="${index ? "/settings" : `/settings/${tab}${sub ? `/${esc(sub)}` : ""}`}">${rail(page, v, tab, index)}${pane}</div>`);
}

/** The tab a setting's save renders, from the form's own tab field, or the tab its first typed setting is drawn on. */
export function tabOfForm(form: { get(name: string): unknown }, typed: Partial<Record<SettingKey, string>>): Tab {
  const named = form.get("tab");
  if (typeof named === "string" && (TABS as readonly string[]).includes(named)) return named as Tab;
  const first = Object.keys(typed)[0] as SettingKey | undefined;
  return first && formGroups("chats").some((g) => g.keys.includes(first)) ? "chats" : first && formGroups("household").some((g) => g.keys.includes(first)) ? "household" : "advanced";
}

/** The setup an engine install press came from: the first setup on that engine, whose row holds the button. */
export const setupOfEngine = (v: SettingsView, engine: Engine | string) => { const p = v.agents.presets.find((x) => x.engine === engine); return p ? presetId(p) : undefined; };

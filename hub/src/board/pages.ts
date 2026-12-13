import { FIX_KINDS } from "../repair/fix.ts";
import { installDockerButton } from "../grafana/board.ts";
import { LINE_TYPES, QUIET_EXAMPLE } from "../chat/posts.ts";
import { ENGINE_NAMES, ENGINES, linesOf, modelsOf, presetId, presetName, roomOf, type Agents, type Engine } from "../engines/presets.ts";
import { atLeast } from "../log.ts";
import { imageReader } from "../voice/images.ts";
import { AFTER_ANSWER, DETAILS, SETTING_KEYS, SETTINGS, WHILE_WORKING, type Level, type SettingKey, type Settings } from "../settings/settings.ts";
import { SEEN_KINDS, type HistoryEntry, type MachineHealth, type Said, type Warning } from "../store/store.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { downloadsSection, type Download } from "../voice/board.ts";
import { toolSettings } from "../tools/board.ts";
import { card, esc, field, fold, kv, lab, layout, layoutNamed, meter, s, section, t, time, toast, type Page } from "./html.ts";
import { CHAT_ACTIONS, CHAT_SLOT, CHAT_SLOW, CHAT_TOOLS } from "./chats.ts";
import { said } from "../text/said.ts";
import { useButton } from "./slots.ts";
import { councilsForm } from "../councils/board.ts";

// The Board's pages. Status answers what needs action now, then how the providers and machines do (BD15). The pages
// whose things come in later units say there is nothing yet (BD06).

export interface StatusData {
  now: Date;
  machine: string;
  /** When the last check that ended ended, or null. */
  lastChecked: Date | null;
  running: boolean;
  /** The last check did not finish (BD17). */
  failed: boolean;
  /** Check again was just pressed. */
  pressed: boolean;
  /** What the store cannot answer now is undefined, and the page says it cannot be read now, never that there is none (X19). */
  warnings?: Warning[];
  /** The stored warnings could not be read; `warnings` then holds only what this Board's own last check found. */
  warningsUnread: boolean;
  reports?: { machine: string; at: Date; health: MachineHealth }[];
  history?: HistoryEntry[];
  historyNext?: string;
  logLevel: Level;
  freshMinutes: number;
  gapsBefore?: number;
  /** Each chat's cost over the Spend period: its sum, null when no price is recorded, and as words; and that period as its label names it (BD58 LG17). */
  costs?: { id: number; chat: string; words: string; sum: number | null }[];
  period?: string;
  /** Every provider with its windows or spend, its logins and its chats, as the Status page shows them (LG17). */
  providers?: string;
  /** Each person's tool logins, drawn by their own part; empty when no person has a tool that signs in or takes a key (LG38). */
  tools?: string;
  /** The questions that wait for a person's Yes or No, such as Grafana's new dashboard versions (GF22). */
  asks?: string;
  /** Only the top of Status: nothing has been read yet that the rest could show, and a press reads nothing (BD17). */
  topOnly?: boolean;
  /** The chats with a cut-off turn's question waiting for its person (CT20). */
  cutOff?: { id: number; name: string }[];
  /** Each machine's Send again after, in seconds (CT02). */
  sendAgain?: Record<string, number>;
  /** What a press on the page did, when it did not do it. */
  notice?: Line;
  /** The settings' version as the page read them, which its Use buttons save from (BD46). */
  settingsVersion?: string;
}

const value = (page: Page, v: string | null) => v === null ? `<span class="soft">${t(page, "notRecorded")}</span>` : esc(v);

/** A static state dot: teal for fine, ink for needs a person, grey for nothing known. */
const stateDot = (state: "ok" | "bad" | "idle") => `<span class="dot${state === "idle" ? "" : ` ${state}`}" aria-hidden="true"></span>`;

/** How many seconds a running check's page waits before it reads itself again: past the toast, short of the check. */
const CHECK_REFRESH = 8;

/** The newest history lines shown open; the rest of the page's lines fold under them. */
const HISTORY_OPEN = 10;

/** A repair's own line carries its time, which the history already shows beside it. */
function historyWords(w: Said): Said {
  if (w.key === "repairWorked") return { key: "statusRepairWorked", slots: { problem: w.slots?.problem ?? "", repair: w.slots?.repair ?? "" } };
  if (!w.slots) return w;
  return { ...w, slots: Object.fromEntries(Object.entries(w.slots).map(([k, v]) => [k, typeof v === "object" ? historyWords(v) : v])) };
}

/** A press that did what it said fades; one that did not stays until the page is left. */
const DONE_NOTICES = new Set<string>([line("settingsSaved"), line("repairFixAsked")]);

function warningCard(page: Page, d: StatusData, w: Warning): string {
  // Every warning keeps the time of its own observation (X19 BD45), small, with its facts folded behind it.
  const asOf = t(page, "checkedAsOf", { machine: w.machine, time: time(page, w.checkedAt) });
  const foot = w.facts.length
    ? `<details class="more st-facts"><summary><span class="st-asof">${asOf}</span> <span class="st-open">${t(page, "details")}</span></summary><ul>${w.facts.map((f) => `<li>${s(page, f)}</li>`).join("")}</ul></details>`
    : `<p class="st-asof">${asOf}</p>`;
  // A machine set above its recommended number has the Use button beside its warning (SL12).
  const use = w.kind === "slots-above" ? useButton(page, w.machine, Number(w.what.slots?.fits), d.settingsVersion ?? "") : "";
  // A council stuck closing has Finish from saved answers beside its warning, the council named by its key (CO39).
  const council = w.kind === "council-stuck" ? `<form method="post" action="/councils/${esc(w.key.slice(w.key.lastIndexOf(":") + 1))}/finish"><button type="submit">${t(page, "buttonFinish")}</button></form>` : "";
  // What code cannot repair for certain offers Fix with an agent (SR20).
  const fix = FIX_KINDS.has(w.kind) ? `<form method="post" action="/fix"><input type="hidden" name="key" value="${esc(w.key)}"><button type="submit">${t(page, "buttonFixWithAgent")}</button></form>` : "";
  const docker = w.kind === "grafana-no-docker" ? installDockerButton(page) : "";
  const seen = SEEN_KINDS.has(w.kind) ? `<form method="post" action="/seen"><input type="hidden" name="key" value="${esc(w.key)}"><button type="submit" class="quiet">${t(page, "seen")}</button></form>` : "";
  const actions = use + council + fix + docker + seen;
  return `<li><h3>${s(page, w.what)}</h3><p class="st-todo">${s(page, w.todo)}</p>${actions ? `<div class="actions">${actions}</div>` : ""}${foot}</li>`;
}

function machineCard(page: Page, d: StatusData, r: { machine: string; at: Date; health: MachineHealth }): string {
  const h = r.health;
  // A reading older than the page's limit says so (X19).
  const old = d.now.getTime() - r.at.getTime() > d.freshMinutes * 60_000;
  const share = (used: number, total: number) => total > 0 ? meter(used / total * 100) : "";
  const rows: [string, string][] = [
    [t(page, "machineRunner"), value(page, h.runner)],
    [t(page, "machineMemory"), t(page, "machineMemoryValue", { used: h.memoryUsedGb, free: h.memoryFreeGb, total: h.memoryTotalGb }) + share(h.memoryUsedGb, h.memoryTotalGb)],
    [t(page, "machineChats"), value(page, h.chatsLoaded === null ? null : String(h.chatsLoaded))],
    [t(page, "machineLoad"), t(page, "machineLoadValue", { load: h.load })],
    [t(page, "machineDisk"), t(page, "machineDiskValue", { used: h.diskUsedGb, free: h.diskFreeGb, total: h.diskTotalGb }) + share(h.diskUsedGb, h.diskTotalGb)],
    [t(page, "machineTemperature"), h.temperature === null ? value(page, null) : t(page, "statusTemperatureValue", { degrees: h.temperature })],
    [t(page, "machineLastReport"), t(page, old ? "asOf" : "atTime", { time: time(page, r.at) })],
  ];
  // Each machine's Send again after, changed here, in whole seconds (CT02). While a check runs the page reads itself
  // again, so the field rests until it ends rather than lose what was typed.
  const again = d.sendAgain?.[r.machine] ?? 30;
  const id = `send-again-${esc(r.machine.replace(/[^A-Za-z0-9_-]/g, "-"))}`;
  const off = d.running ? " disabled" : "";
  const sendAgain = `<form method="post" action="/machines/send-again"><input type="hidden" name="machine" value="${esc(r.machine)}">` +
    `<div class="field"><label for="${id}">${t(page, "machineSendAgain")}</label><div class="with-unit">` +
    `<input id="${id}" type="number" name="seconds" min="1" max="3600" step="1" inputmode="numeric" value="${again}"${off}>` +
    `<span class="unit">${t(page, "statusUnitSeconds")}</span><button type="submit"${off}>${t(page, "machineSendAgainSave")}</button></div></div></form>`;
  return `<article class="card st-mach"><h3>${stateDot(old ? "bad" : "ok")}${esc(r.machine)}</h3>${kv(rows)}${sendAgain}</article>`;
}

function historyList(page: Page, d: StatusData, unread: string): string {
  if (d.history === undefined) return unread;
  // Identical lines of the same minute are one row with their count.
  const rows: { at: string; what: Said; words: string; n: number }[] = [];
  for (const h of d.history.filter((x) => atLeast(x.level, d.logLevel))) {
    const what = historyWords(h.what);
    const at = time(page, h.at);
    const words = said(what);
    const last = rows.at(-1);
    if (last && last.at === at && last.words === words) last.n++;
    else rows.push({ at, what, words, n: 1 });
  }
  if (!rows.length) return `<p class="empty">${t(page, "noHistory")}</p>`;
  const row = (r: (typeof rows)[number]) => `<li><time>${esc(r.at)}</time> <span>${r.n > 1 ? t(page, "statusHistoryRepeated", { line: said(r.what, page.gaps), n: r.n }) : s(page, r.what)}</span></li>`;
  const rest = rows.slice(HISTORY_OPEN);
  const more = rest.length ? fold(t(page, rest.length === 1 ? "statusHistoryMoreOne" : "statusHistoryMore", { n: rest.length }), `<ul class="st-hist">${rest.map(row).join("")}</ul>`) : "";
  const older = d.historyNext ? `<p><a href="/?history=${esc(encodeURIComponent(d.historyNext))}">${t(page, "historyOlder")}</a></p>` : "";
  return `<div class="card st-history"><ul class="st-hist">${rows.slice(0, HISTORY_OPEN).map(row).join("")}</ul>${more}${older}</div>`;
}

function costList(page: Page, d: StatusData, unread: string): string {
  if (d.costs === undefined) return unread;
  if (!d.costs.length) return `<p class="empty">${t(page, "noChats")}</p>`;
  // The chats with a price first, dearest first; the ones with none fold into one line, never shown as 0 (BD58).
  const priced = d.costs.filter((c) => c.sum !== null).sort((a, b) => b.sum! - a.sum!);
  const none = d.costs.filter((c) => c.sum === null);
  const li = (c: (typeof d.costs)[number]) => `<li>${t(page, "costOfChat", { chat: c.chat, cost: c.words })}</li>`;
  return (priced.length ? `<ul class="rows st-costs">${priced.map(li).join("")}</ul>` : "") +
    (none.length ? fold(t(page, none.length === 1 ? "statusCostMoreNoneOne" : "statusCostMoreNone", { n: none.length }), `<ul class="rows st-costs">${none.map(li).join("")}</ul>`) : "");
}

export function statusPage(page: Page, d: StatusData): string {
  // The head: the last check and its two presses beside the title (BD16). While a check runs its words shimmer, and the
  // page reads itself again at Status's own address, since it may be the answer to a press at the press's (BD17).
  if (d.running) { page.refresh = CHECK_REFRESH; page.refreshTo ??= "/"; }
  const checked = d.lastChecked ? t(page, "checked", { time: time(page, d.lastChecked) }) : t(page, "neverChecked");
  page.aside = `<span class="st-when">${d.running ? `<span class="working">${t(page, "checkingNow")}</span>` : ""}<span>${checked}</span></span>` +
    `<form method="post" action="/check"><button type="submit">${t(page, "checkAgain")}</button></form>` +
    `<form method="post" action="/sync"><button type="submit" class="quiet">${t(page, "syncNow")}</button></form>`;
  if (d.pressed) toast(page, t(page, "checkPressed"));
  if (d.notice !== undefined) toast(page, esc(d.notice), !DONE_NOTICES.has(d.notice));
  const failed = !d.running && d.failed ? `<p class="note strong st-failed">${stateDot("bad")}${t(page, "checkDidNotFinish")}</p>` : "";
  if (d.topOnly) return layout(page, "navStatus", failed);

  const unread = `<p class="empty">${t(page, "storeUnreadable")}</p>`;
  const list = d.warnings ?? [];
  const asks = d.asks ?? "";
  const warnings = (d.warningsUnread ? unread : "") +
    (list.length || d.warningsUnread ? "" : `<p class="empty">${t(page, "noWarnings")}</p>`) +
    (list.length || asks ? `<ul class="cards st-warns">${list.map((w) => warningCard(page, d, w)).join("")}${asks}</ul>` : "");

  // What needs a person now: each chat whose cut-off turn waits for an answer, with Open (CT20).
  const cut = d.cutOff === undefined ? unread : d.cutOff.length
    ? `<ul class="cards st-cut">${d.cutOff.map((c) => `<li><p>${t(page, "statusCutOffChat", { chat: c.name })}</p> <a href="/chats/${c.id}">${t(page, "buttonOpen")}</a></li>`).join("")}</ul>`
    : `<p class="empty">${t(page, "statusCutOffNone")}</p>`;

  const machines = d.reports === undefined ? unread : d.reports.length
    ? `<div class="st-machs">${d.reports.map((r) => machineCard(page, d, r)).join("")}</div>`
    : `<p class="empty">${t(page, "notRecorded")}</p>`;

  // The tool logins rest while a check runs too: one of them may hold a key half typed.
  const tools = d.tools ? `<fieldset class="st-tools"${d.running ? " disabled" : ""}>${d.tools}</fieldset>` : "";

  // Each chat's cost over the spend period, from what its turns recorded (BD58), folded below the machines.
  const costs = section("costs", t(page, "costHeading", { period: d.period ?? "" }), costList(page, d, unread), { open: d.costs === undefined });

  // Grafana's charts follow everything the page says in words (GF09); the gap count closes the page.
  const charts = page.charts ?? "";
  page.charts = undefined;
  const body = failed +
    lab(t(page, "warningsHeading"), list.length ? `<b>${list.length}</b>` : "") + warnings +
    lab(t(page, "statusCutOffHeading")) + cut +
    lab(t(page, "providersHeading")) + (d.providers ?? unread) + tools +
    lab(t(page, "machinesHeading")) + machines +
    costs +
    lab(t(page, "historyHeading")) + historyList(page, d, unread) +
    charts;
  // The gap count includes the gap lines this very page shows (X03), so it is the last line made.
  const gaps = `<p class="st-gaps">${d.gapsBefore === undefined ? t(page, "gapCountUnreadable") : t(page, "gapCount", { n: d.gapsBefore + page.gaps.length })}</p>`;
  return layout(page, "navStatus", body + gaps);
}

/** A page whose things come with a later unit: it says there are none yet. */
/** What an empty page is for, said under its one line, so a person knows what would show there and what to do. */
const EMPTY_ABOUT: Partial<Record<LineKey, LineKey[]>> = {
  noWatchers: ["watchersAbout", "watchersNotYet"], noWorkers: ["workersAbout"],
  storeUnreadable: ["pageTryAgain"], workersUnreadable: ["pageTryAgain"],
};

export function emptyPage(page: Page, title: LineKey, says: LineKey): string {
  return layout(page, title, `<div class="empty-state"><p>${t(page, says)}</p>${(EMPTY_ABOUT[says] ?? []).map((k) => `<p>${t(page, k)}</p>`).join("")}</div>`);
}

/** A page that says one line already made from the catalog, such as a moved message's (GF19), with the way to the backups. */
export function emptyPageWith(page: Page, says: Line): string {
  return layout(page, "navDashboards", `<div class="empty-state"><p>${esc(says)}</p><p class="go"><a href="/backup">${t(page, "navBackup")}</a></p></div>`);
}

/** The dashboards: what they show and the way into Grafana, above the frames the page carries (GF09). */
export function dashboardsPage(page: Page, address: string): string {
  return layout(page, "navDashboards", `<div class="card dash-head"><p class="soft">${t(page, "dashboardsAbout")}</p><p class="go"><a href="${esc(address)}">${t(page, "dashboardsOpen")}</a></p></div>`);
}

export function notFoundPage(page: Page): string {
  return layout(page, "notFound", `<div class="empty-state"><p>${t(page, "notFoundAbout")}</p><p class="go"><a href="/">${t(page, "navStatus")}</a></p></div>`);
}

/** One of the household's people, as the store lists them, with what is set for them there (IH26 X26). */
export interface PersonRow { server_name?: string | null; id: number; name: string; quiet: string | null; important: string[]; zone_join?: string | null; ack_limit: number; start_limit: number; step_limit: number; delivery_limit: number; transcribe_limit: number }

/** A person's late limits, by the form field and the store's column (MS13 MS07). */
export const LIMITS: [string, LineKey][] = [["ack_limit", "personAckLimit"], ["start_limit", "personStartLimit"], ["step_limit", "personStepLimit"], ["delivery_limit", "personDeliveryLimit"], ["transcribe_limit", "personTranscribeLimit"]];

export interface PresetDraft { action: string; fields: Record<string, string> }

export interface SettingsView {
  settings: Settings;
  agents: Agents;
  /** The household's people from the store; undefined when it cannot be read now (X19). */
  people?: PersonRow[];
  version: string;
  copy: boolean;
  /** What the person typed, kept in the fields after a refused save (BD46). */
  typed?: Partial<Record<SettingKey, string>>;
  presetDraft?: PresetDraft;
  engineOffers?: Partial<Record<Engine, string>>;
  /** The efforts each engine, on the versions the household's machines run, listed for its models: the only choices Add an agent setup offers, by engine (EN25). */
  efforts?: { engine: string; effort: string }[];
  /** The line a save answered with. */
  notice?: Line;
  /** After Show current settings: the current values, with what was typed next to them (BD56). */
  current?: boolean;
  /** The save was refused because the page was older than the file (BD46). */
  stale?: boolean;
  /** The household's machines and Add a person, drawn by their own part of the Board (BD49 BD50 BD51). */
  extra?: string;
}

const shownValue = (key: SettingKey, settings: Settings) => (SETTINGS[key].text as (v: unknown) => string)(settings[key]);

export function settingsPage(page: Page, v: SettingsView): string {
  // The add-person invite is an ordinary link; only Discord's fixed authorize URL is linked.
  const invitation = v.notice?.match(/https:\/\/discord\.com\/oauth2\/authorize\?client_id=\d+&scope=bot%20applications.commands&permissions=\d+&guild_id=\d+/)?.[0];
  const words = v.notice === undefined ? "" : esc(v.notice);
  const notice = v.notice === undefined ? "" : `<p>${invitation ? words.replace(esc(invitation), `<a href="${esc(invitation)}">${t(page, "discordInviteLink")}</a>`) : words}</p>`;
  const currentNote = v.current ? `<p>${t(page, "settingsCurrentShown")}</p>` : "";
  const copyNote = v.copy ? `<p>${t(page, "settingsCopyNote")}</p>` : "";
  // The backup's settings are on the Backup page (page 214), never here.
  const fields = SETTING_KEYS.filter((key) => SETTINGS[key].where !== "backup").map((key) => {
    const def = SETTINGS[key];
    const now = shownValue(key, v.settings);
    const about = `<p>${t(page, def.about)}</p>`;
    if (def.where === "file") {
      const shown = now ? esc(now) : t(page, key === "address" ? "settingAddressDefault" : "settingsNone");
      // The zone's rules have their own page, reached from beside the Zone folder (SZ07).
      const rules = key === "zoneFolder" ? `<p><a href="/zone">${t(page, "zoneRulesLink")}</a></p>` : "";
      return `<div><h3>${t(page, def.label)}</h3>${about}<p>${shown}</p><p>${t(page, "settingsFileOnly")}</p>${rules}</div>`;
    }
    const typed = v.typed?.[key];
    // A refused save keeps what was typed in the field; Show current settings puts the current value there and what
    // was typed next to it.
    const inField = v.current || typed === undefined ? now : typed;
    const next = v.current && typed !== undefined && typed !== now ? `<p>${t(page, "settingsTyped", { value: typed })}</p>` : "";
    // An image reader named that is no setup, or one whose model does not see images, is shown as not valid (VN20).
    const reader = key === "imageReader" ? imageReader(v.agents, v.settings) : null;
    const invalid = typeof reader === "string" ? `<p>${t(page, "settingImageReaderInvalid", { why: reader })}</p>` : "";
    return `<div><h3><label for="${key}">${t(page, def.label)}</label></h3>${about}<input id="${key}" name="${key}" value="${esc(inField)}">${next}${invalid}</div>`;
  }).join("");
  const showCurrent = v.stale ? `<form method="post" action="/settings/current">${SETTING_KEYS.filter((k) => v.typed?.[k] !== undefined)
    .map((k) => `<input type="hidden" name="${k}" value="${esc(v.typed![k]!)}">`).join("")}${v.presetDraft ? `<input type="hidden" name="draft-action" value="${esc(v.presetDraft.action)}">` + Object.entries(v.presetDraft.fields).map(([k, value]) => `<input type="hidden" name="draft-${esc(k)}" value="${esc(value)}">`).join("") : ""}<button type="submit">${t(page, "settingsShowCurrent")}</button></form>` : "";
  const form = `<form method="post" action="/settings"><input type="hidden" name="version" value="${esc(v.version)}">${fields}<p><button type="submit">${t(page, "settingsSave")}</button></p></form>`;
  return layout(page, "navSettings", notice + showCurrent + currentNote + copyNote + form + withPresetDraft(page, agentsSection(page, v.agents, v.version, v.people, v.engineOffers, v.efforts), v.presetDraft, v.current) + (v.extra ?? ""));
}

/** Keep a refused form's controls, or show its typed values beside the current controls (BD46 BD56). */
function withPresetDraft(page: Page, html: string, draft?: PresetDraft, current = false): string {
  if (!draft) return html;
  const shown = new Set<string>();
  const shownValue = (name: string, value: string, control = "") => {
    // A selection's submitted value can be an ID or an empty default. Show the label the control gives it.
    const option = [...control.matchAll(/<option\b[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)]
      .find(m => m[1] === esc(value));
    if (option) return option[2]!.replace(/&(amp|lt|gt|quot);/g, entity => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' })[entity]!);
    if (name === "person") return draft.fields[`person-label-${value}`] ?? line("settingsPreviousPerson");
    if (name === "preset" || name === "fallback") {
      if (!value) return line(name === "preset" && draft.action === "/presets/person" ? "personHousehold" : "noneSet");
      return draft.fields[`setup-label-${value}`] ?? line("settingsPreviousSetup");
    }
    return value;
  };
  const restored = html.replace(/<form\b[^>]*>[\s\S]*?<\/form>/g, form => {
    if (!form.includes(`action="${esc(draft.action)}"`)) return form;
    // Several people or presets may have the same kind of form.
    for (const key of ["person", "preset"]) {
      const target = form.match(new RegExp(`<input[^>]*type="hidden"[^>]*name="${key}"[^>]*value="([^"]*)"`));
      if (target && target[1] !== esc(draft.fields[key] ?? "")) return form;
    }
    return form.replace(/<input\b[^>]*>|<select\b[^>]*>[\s\S]*?<\/select>|<textarea\b[^>]*>[\s\S]*?<\/textarea>/g, control => {
      const name = control.match(/name="([^"]+)"/)?.[1];
      if (!name || name === "version" || control.includes('type="hidden"') || !Object.hasOwn(draft.fields, name)) return control;
      shown.add(name);
      const value = draft.fields[name]!;
      if (current) return control + `<p>${t(page, "settingsTyped", { value: shownValue(name, value, control) })}</p>`;
      if (control.startsWith("<select")) {
        if (!control.includes(`value="${esc(value)}"`)) {
          const label = esc(shownValue(name, value));
          control = control.replace("</select>", () => `<option value="${esc(value)}">${label}</option></select>`);
        }
        return control.replace(/<option([^>]*)>/g, (_option, attrs: string) => {
          const match = attrs.match(/value="([^"]*)"/)?.[1] === esc(value);
          return `<option${attrs.replace(/ selected(?:="[^"]*")?/g, "")}${match ? " selected" : ""}>`;
        });
      }
      if (control.startsWith("<textarea")) return control.replace(/>[\s\S]*<\/textarea>$/, () => `>${esc(value)}</textarea>`);
      if (control.includes('type="checkbox"')) return control.replace(/ checked(?:="[^"]*")?/g, "").replace(/>$/, value ? " checked>" : ">");
      return control.replace(/ value="[^"]*"/g, "").replace(/>$/, () => ` value="${esc(value)}">`);
    });
  });
  // A deleted preset or person can remove the entire form. Keep every editable draft field visible anyway.
  const labels: Record<string, LineKey> = {
    preset: "personDefault", fallback: "personFallback", engine: "presetEngine", model: "presetModel", provider: "presetProvider", effort: "presetEffort",
    pays: "presetPays", key: "presetKey", description: "presetDescription", models: "presetModels", room: "presetRoom",
    images: "presetSeesImages", background: "presetBackground", notice: "presetNotice", hold: "presetHold", machine: "personMachine",
  };
  const unmatched = Object.entries(draft.fields).filter(([name]) => Object.hasOwn(labels, name) && !shown.has(name))
    .map(([name, value]) => `<p>${t(page, labels[name]!)}: ${t(page, "settingsTyped", { value: shownValue(name, value) })}</p>`).join("");
  return restored + unmatched;
}

/**
 * The agent setups, the household's default, and each of the household's people as the store lists them, with their
 * own default (EN07 EN08 EN23 EN27) and their quiet hours (X26): each change is a form of its own.
 */
function agentsSection(page: Page, a: Agents, version: string, list?: PersonRow[], offers: Partial<Record<Engine, string>> = {}, listed: { engine: string; effort: string }[] = []): string {
  const hidden = `<input type="hidden" name="version" value="${esc(version)}">` +
    (list ?? []).map(p => `<input type="hidden" name="person-label-${p.id}" value="${esc(p.name)}">`).join("") +
    a.presets.map(p => `<input type="hidden" name="setup-label-${esc(presetId(p))}" value="${esc(presetName(p))}">`).join("");
  const pays = (p: "plan" | "key") => t(page, p === "plan" ? "payPlan" : "payKey");
  const presets = a.presets.map((p) => {
    const parts = t(page, "presetPaysValue", { engine: t(page, ENGINE_NAMES[p.engine]), model: p.model, provider: p.provider, effort: p.effort, pays: pays(p.pays) });
    // A plan preset's three lines, each changed here (LG14).
    const l = linesOf(p);
    const lines = p.pays !== "plan" ? "" : `<form method="post" action="/presets/lines">${hidden}<input type="hidden" name="preset" value="${esc(presetId(p))}">` +
      (["background", "notice", "hold"] as const).map((k) => `<label>${t(page, PLAN_LINE_LABELS[k])} <input name="${k}" value="${l[k]}"></label> `).join("") +
      `<button type="submit">${t(page, "settingsSave")}</button></form>`;
    return `<li><p><strong>${esc(presetName(p))}</strong></p><p>${parts}</p><p>${t(page, "presetRoomValue", { room: roomOf(p).toLocaleString("en-US") })}</p>` + (p.images ? `<p>${t(page, "presetSeesImages")}</p>` : "") + lines + `<form method="post" action="/presets/room">${hidden}<input type="hidden" name="preset" value="${esc(presetId(p))}"><label>${t(page, "presetRoom")} <input name="room" value="${roomOf(p)}"></label><p>${t(page, "presetRoomAbout")}</p><button type="submit">${t(page, "settingsSave")}</button></form>` + (offers[p.engine] ?? "") +
      `<form method="post" action="/presets/remove">${hidden}<input type="hidden" name="preset" value="${esc(presetId(p))}"><button type="submit">${t(page, "presetRemove")}</button></form></li>`;
  }).join("");
  const options = (chosen: string | null | undefined, none: LineKey) => `<option value="">${t(page, none)}</option>` +
    a.presets.map((p) => `<option value="${esc(presetId(p))}"${presetId(p) === chosen ? " selected" : ""}>${esc(presetName(p))}</option>`).join("");
  const field = (name: string, label: LineKey, about?: LineKey, control?: string) =>
    `<div><h4><label for="${name}">${t(page, label)}</label></h4>${about ? `<p>${t(page, about)}</p>` : ""}${control ?? `<input id="${name}" name="${name}" value="">`}</div>`;
  // The model is typed, so the efforts an engine listed for any of its models are offered under that engine's name, and
  // any other name may be typed for the engine to judge (EN25).
  const efforts = listed.filter((l) => (ENGINES as readonly string[]).includes(l.engine))
    .map((l) => `<option value="${esc(l.effort)}">${t(page, ENGINE_NAMES[l.engine as Engine])}: ${esc(l.effort)}</option>`).join("");
  const add = `<h3>${t(page, "presetAddHeading")}</h3><form method="post" action="/presets/add">${hidden}` +
    field("engine", "presetEngine", undefined, `<select id="engine" name="engine">${ENGINES.map((e) => `<option value="${esc(e)}">${t(page, ENGINE_NAMES[e])}</option>`).join("")}</select>`) +
    field("model", "presetModel") + field("provider", "presetProvider") +
    field("effort", "presetEffort", undefined, `<input id="effort" name="effort" value="" list="effort-choices"><datalist id="effort-choices">${efforts}</datalist>`) +
    field("pays", "presetPays", undefined, `<select id="pays" name="pays"><option value="plan">${pays("plan")}</option><option value="key">${pays("key")}</option></select>`) +
    field("key", "presetKey", "presetKeyAbout") + field("description", "presetDescription") + field("models", "presetModels", "presetModelsAbout") + field("room", "presetRoom", "presetRoomAbout") + `<p><label><input type="checkbox" name="images" value="yes"> ${t(page, "presetSeesImages")}</label></p>` +
    field("background", "presetBackground", "presetLinesAbout") + field("notice", "presetNotice") + field("hold", "presetHold") +
    `<p><button type="submit">${t(page, "presetAdd")}</button></p></form>`;
  const household = `<h3>${t(page, "householdHeading")}</h3><p>${t(page, "householdAbout")}</p><form method="post" action="/presets/household">${hidden}` +
    `<select name="preset">${options(a.household, "noneSet")}</select><button type="submit">${t(page, "settingsSave")}</button></form>`;
  // The settings hold only what is set for a person, by their id; the list of people is the store's.
  const people = list === undefined ? `<p>${t(page, "storeUnreadable")}</p>` : list.map((person) => {
    const id = String(person.id);
    const s = Object.hasOwn(a.people, id) ? a.people[id]! : {};
    const own = s.preset === undefined ? undefined : a.presets.find((p) => presetId(p) === s.preset);
    const models = own ? modelsOf(own) : [];
    const types = LINE_TYPES.map(([key, label]) => `<label><input type="checkbox" name="important" value="${esc(key)}"${person.important.includes(key) ? " checked" : ""}> ${t(page, label)}</label>`).join(" ");
    // A person whose vault has not joined the shared notes yet: why, until a later try joins it (SZ20).
    const join = person.zone_join ? `<p class="notice">${esc(person.zone_join)}</p>` : "";
    return `<section><h4>${esc(person.name)}</h4>${person.server_name ? `<small>${t(page, "discordServerName", { server: person.server_name })}</small>` : ""}${join}<form method="post" action="/presets/person">${hidden}<input type="hidden" name="person" value="${esc(id)}">` +
      `<p>${t(page, "personDefault")} <select name="preset">${options(s.preset, "personHousehold")}</select></p>` +
      `<p>${t(page, "personModel")} <select name="model"><option value=""></option>${models.map((m) => `<option value="${esc(m)}"${m === s.model ? " selected" : ""}>${esc(m)}</option>`).join("")}</select></p>` +
      `<p>${t(page, "personMachine")} <input name="machine" value="${esc(s.machine ?? "")}"></p>` +
      // The setup this person's chats run on while their plan is used up; none is off (EN32).
      `<p>${t(page, "personFallback")} <select name="fallback">${options(s.fallback, "noneSet")}</select></p>` +
      `<button type="submit">${t(page, "settingsSave")}</button></form>` +
      // Their default council, named councils and default seats (CO07 CO09).
      councilsForm(page, a, id, hidden) +
      `<form method="post" action="/people/quiet"><input type="hidden" name="person" value="${esc(id)}">` +
      `<p><label>${t(page, "personQuiet", { example: QUIET_EXAMPLE })} <input name="quiet" value="${esc(person.quiet ?? "")}"></label></p>` +
      `<p>${t(page, "personImportant")}: ${types}</p>` +
      LIMITS.map(([name, label]) => `<p><label>${t(page, label)} <input name="${name}" value="${esc((person as unknown as Record<string, number>)[name] ?? "")}"></label></p>`).join("") +
      `<button type="submit">${t(page, "settingsSave")}</button></form></section>`;
  }).join("");
  return `<h2>${t(page, "presetsHeading")}</h2><p>${t(page, "presetsAbout")}</p><ul>${presets}</ul>${add}${household}` +
    `<h3>${t(page, "peopleHeading")}</h3><p><a href="/plugins">${t(page, "pluginsLink")}</a></p>${people}${loginsAndPrices(page, a, hidden, list ?? [])}`;
}

const PLAN_LINE_LABELS = { background: "presetBackground", notice: "presetNotice", hold: "presetHold" } as const;

/** Page 208's plan logins and prices, each set here (LG02 LG10 LG22 X16). */
function loginsAndPrices(page: Page, a: Agents, hidden: string, people: PersonRow[]): string {
  const who = (person?: string) => (person ? esc(people.find((p) => String(p.id) === person)?.name ?? person) : t(page, "loginEveryone"));
  const remove = (action: string, fields: { [field: string]: string }) => `<form method="post" action="${action}">${hidden}<input type="hidden" name="remove" value="yes">` +
    Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join("") + `<button type="submit">${t(page, "settingRemove")}</button></form>`;
  const logins = a.logins.map((l) => `<li>${t(page, "loginEntry", { engine: t(page, ENGINE_NAMES[l.engine]), person: who(l.person), machines: l.machines?.join(", ") || t(page, "loginEveryMachine") })}` +
    remove("/presets/login", { engine: l.engine, person: l.person ?? "", machines: "" }) + `</li>`).join("");
  const addLogin = `<form method="post" action="/presets/login">${hidden}<label>${t(page, "presetEngine")} <select name="engine">` +
    (["claude-code", "codex"] as const).map((e) => `<option value="${e}">${t(page, ENGINE_NAMES[e])}</option>`).join("") + `</select></label> ` +
    `<label>${t(page, "loginPerson")} <select name="person"><option value="">${t(page, "loginEveryone")}</option>${people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label> ` +
    `<label>${t(page, "loginMachines")} <input name="machines" value=""></label> <button type="submit">${t(page, "settingsSave")}</button></form>`;
  const prices = a.prices.map((p) => `<li>${t(page, "priceEntry", { model: p.model, input: p.input, output: p.output, from: p.from })}${p.cached === undefined ? "" : ` · ${t(page, "priceCachedEntry", { cached: p.cached })}`}${remove("/presets/price", { model: p.model, from: p.from, input: "", output: "" })}</li>`).join("");
  const addPrice = `<form method="post" action="/presets/price">${hidden}` + (["model", "input", "output", "cached", "from"] as const)
    .map((k) => `<label>${t(page, PRICE_LABELS[k])} <input name="${k}" value=""></label> `).join("") + `<button type="submit">${t(page, "settingsSave")}</button></form>`;
  return `<h3>${t(page, "loginsHeading")}</h3><p>${t(page, "loginsAbout")}</p><ul>${logins}</ul>${addLogin}` +
    `<h3>${t(page, "pricesHeading")}</h3><p>${t(page, "pricesAbout")}</p><ul>${prices}</ul>${addPrice}${toolSettings(page, a, hidden, people)}`;
}

const PRICE_LABELS = { model: "presetModel", input: "priceInput", output: "priceOutput", cached: "priceCached", from: "priceFrom" } as const;

/** One chat as its Board page shows it: its own progress choices (PC20) and Stop for its running turn (PC30). */
export interface ChatView { id: number; name: string; while_working: string | null; after_answer: string | null; detail: string | null; running: boolean; notice?: Line; before?: string; after?: string; downloads?: Download[] }

/** Each choice's name as a person reads it (PC10 PC12 PC17). */
const CHOICE_NAMES: Record<string, LineKey> = {
  card: "choiceCard", reaction: "choiceReaction", keep: "choiceKeep", line: "choiceLine", remove: "choiceRemove",
  off: "choiceOff", actions: "choiceActions", full: "choiceFull", trail: "choiceTrail", everything: "choiceEverything",
};

/** The notices of a press on a chat's page that say it did not happen: they stay until the page is read again. */
const CHAT_REFUSALS: LineKey[] = ["settingsBad", "lineSetupChangeRefused", "chatNotArchived", "chatNotOpen", "chatNotGone", "jobStopNotSent", "storeUnreadable"];
const saysLine = (notice: string, key: LineKey) => new RegExp(`^${line(key).replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[\\s\\S]*")}$`).test(notice);

/**
 * A chat's page: beside its name its state, Stop while a turn runs (PC30) and Restart (BD59); then its history on the
 * left and, on the right, its setup, its Agent card, its own choice for While it works, After the answer and Detail, or
 * the default (PC20), its setup forms, its tools, slowest answers and downloads. The parts come from chats.ts, marked
 * where each goes.
 */
export function chatPage(page: Page, c: ChatView, s: Settings): string {
  if (c.notice !== undefined) toast(page, esc(c.notice), CHAT_REFUSALS.some((k) => saysLine(c.notice!, k)));
  const select = (key: "whileWorking" | "afterAnswer" | "detail", column: "while_working" | "after_answer" | "detail", choices: readonly string[]) =>
    field(key, t(page, SETTINGS[key].label), `<select id="${key}" name="${key}">` +
      `<option value="">${t(page, "chatFollowDefault", { value: line(CHOICE_NAMES[String(s[key])]!) })}</option>` +
      choices.map((v) => `<option value="${esc(v)}"${c[column] === v ? " selected" : ""}>${t(page, CHOICE_NAMES[v]!)}</option>`).join("") + `</select>`, t(page, SETTINGS[key].about));
  const form = card(`<h2>${t(page, "chatProgressHeading")}</h2><p class="hint">${t(page, "chatProgressAbout")}</p><form method="post" action="/chats/${c.id}/progress">` +
    select("whileWorking", "while_working", WHILE_WORKING) + select("afterAnswer", "after_answer", AFTER_ANSWER) + select("detail", "detail", DETAILS) +
    `<div class="row"><button type="submit">${t(page, "settingsSave")}</button></div></form>`, "chat-progress");
  // Stop and Restart are emergency buttons: one press each, beside the state, Restart set apart from Stop (BD59).
  page.aside = (page.aside ?? "") + `<div class="chat-now">` + (c.running
    ? `<form method="post" action="/chats/${c.id}/stop"><button type="submit">${t(page, "chatStop")}</button></form>`
    : `<small class="chat-noturn">${t(page, "chatNoTurn")}</small>`) +
    `<form method="post" action="/chats/${c.id}/restart"><button type="submit" class="quiet">${t(page, "buttonRestart")}</button></form></div>`;
  const [setup, rest = ""] = (c.before ?? "").split(CHAT_TOOLS);
  const [tools, agent = ""] = rest.split(CHAT_ACTIONS);
  const [history, slow = ""] = (c.after ?? "").split(CHAT_SLOW);
  const top = setup!.includes(CHAT_SLOT) ? setup!.replace(CHAT_SLOT, () => agent + form) : agent + form + setup;
  const side = top + (tools!.trim() ? card(tools!, "chat-tools") : "") + slow + (c.downloads ? downloadsSection(page, c.downloads) : "");
  return layoutNamed(page, c.name, `<div class="two area-chats chat-page"><div class="chat-main">${history}</div><div class="chat-side">${side}</div></div>`);
}

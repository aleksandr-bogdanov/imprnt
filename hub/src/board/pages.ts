import { FIX_KINDS } from "../repair/fix.ts";
import { installDockerButton } from "../grafana/board.ts";
import { LINE_TYPES, QUIET_EXAMPLE } from "../chat/posts.ts";
import { DEFAULT_ROOM, ENGINE_NAMES, ENGINES, linesOf, modelsOf, presetId, presetName, roomOf, type Agents, type Engine } from "../engines/presets.ts";
import { atLeast } from "../log.ts";
import { imageReader } from "../voice/images.ts";
import { AFTER_ANSWER, DETAILS, SETTING_KEYS, SETTINGS, WHILE_WORKING, type Level, type SettingKey, type Settings } from "../settings/settings.ts";
import { SEEN_KINDS, type HistoryEntry, type MachineHealth, type Said, type Warning } from "../store/store.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { downloadsSection, type Download } from "../voice/board.ts";
import { toolSettings } from "../tools/board.ts";
import { card, esc, field, fold, kv, lab, layout, layoutNamed, meter, s, section, t, time, toast, type Page } from "./html.ts";
import { CHAT_ACTIONS, CHAT_NEEDS, CHAT_SLOT, CHAT_SLOW, CHAT_TOOLS } from "./chats.ts";
import { said } from "../text/said.ts";
import { useButton } from "./slots.ts";
import { councilsForm } from "../councils/board.ts";
// The Settings page's own parts.
import { KEY_ENDPOINTS } from "../engines/presets.ts";
import { valueKind, type WholeBad } from "../settings/settings.ts";
import { confirm, pill, seg, toc } from "./html.ts";
import { navOf } from "./html.ts";
import { part } from "./machines.ts";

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
  costs?: { id: number; chat: string; words: string; sum: number | null; plan?: boolean }[];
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
  /** The press answered with a line that says it was done, so its toast fades like any other done press. */
  done?: boolean;
  /** Each failed backup action's Retry, by its warning's key: the failure it names (BK21). */
  retries?: Record<string, { machine: string; work: string; attempt: string }>;
  /** Whether each machine is in touch now, as a login row judges it (LG10). */
  inTouch?: Record<string, boolean>;
  /** Each machine's Max working chats as the settings hold it now (SL12). */
  maxWorking?: Record<string, number>;
}

const value = (page: Page, v: string | null) => v === null ? `<span class="soft">${t(page, "notRecorded")}</span>` : esc(v);

/** A static state dot: teal for fine, ink for needs a person, grey for nothing known. */
const stateDot = (state: "ok" | "bad" | "idle") => `<span class="dot${state === "idle" ? "" : ` ${state}`}" aria-hidden="true"></span>`;

/** How many seconds a running check's page waits before it reads itself again: past the toast, short of the check. */
const CHECK_REFRESH = 8;

/** The history lines about a warning, each led by the word for what happened to it. */
const HISTORY_KINDS: Partial<Record<LineKey, LineKey>> = { historyRaised: "statusKindWarning", historyGone: "statusKindCleared", historySeen: "statusKindSeen" };

/** The newest history lines shown open; the rest of the page's lines fold under them. */
const HISTORY_OPEN = 10;

/** A repair's own line, and a backup failure's, carry their time, which the history already shows beside them. */
function historyWords(w: Said): Said {
  if (w.key === "repairWorked") return { key: "statusRepairWorked", slots: { problem: w.slots?.problem ?? "", repair: w.slots?.repair ?? "" } };
  if (w.key === "backupActionFailed") return { key: Number(w.slots?.n) === 1 ? "statusBackupFailedOnceShort" : "statusBackupFailedShort", slots: w.slots ?? {} };
  if (!w.slots) return w;
  return { ...w, slots: Object.fromEntries(Object.entries(w.slots).map(([k, v]) => [k, typeof v === "object" ? historyWords(v) : v])) };
}

/** A press that did what it said fades; one that did not stays until the page is left. */
const DONE_NOTICES = new Set<string>([line("settingsSaved"), line("repairFixAsked"), line("statusSyncAsked"), line("statusSeenDone"), line("statusSeenAlready")]);

/** A warning's subject, which the store keeps only inside its key. */
const subjectOf = (w: Warning) => { const at = w.key.indexOf(`/${w.kind}:`); return at < 0 ? "" : w.key.slice(at + w.kind.length + 2); };

/** Todos whose kind already carries itself out, or only says so: their warnings are for a person's information. */
const INFO_TODOS = new Set<LineKey>(["repairNoTodo", "lateTodo", "planNoticeTodo", "syncFailedTodo", "syncFilesTodo"]);

/** A backup failure's line as a warning: a first failure says once, not 1 times (BK21's line is the Backup page's). */
function warningWhat(w: Said): Said {
  if (w.key === "backupActionFailed" && Number(w.slots?.n) === 1) return { ...w, key: "statusBackupFailedOnce" };
  return w;
}

/** What a warning's person does, as Status words it beside the press it offers there. */
function warningTodo(w: Warning, login: boolean, retry: boolean): Said {
  if (w.todo.key === "backupRetry") return { key: retry ? "statusBackupRetryTodo" : "statusBackupRetryThere" };
  if (w.todo.key === "loginBrokenTodo" && login) return { key: "statusLoginTodo", slots: { machine: w.what.slots?.machine ?? w.machine } };
  if (w.todo.key === "programVersionTodo") return { key: "statusProgramTodo", slots: { machine: w.machine, ...w.todo.slots } };
  return w.todo;
}

/** A warning card and whether it asks a person for anything: a press, or a step of their own. */
function warningCard(page: Page, d: StatusData, w: Warning): { html: string; group: 0 | 1 | 2 } {
  // Every warning keeps the time of its own observation (X19 BD45), small, with its facts folded behind it.
  const asOf = t(page, "checkedAsOf", { machine: w.machine, time: time(page, w.checkedAt) });
  const foot = w.facts.length
    ? `<details class="more st-facts"><summary><span class="st-asof">${asOf}</span> <span class="st-open">${t(page, "details")}</span></summary><ul>${w.facts.map((f) => `<li>${s(page, f)}</li>`).join("")}</ul></details>`
    : `<p class="st-asof">${asOf}</p>`;
  const subject = subjectOf(w);
  // A machine set above its recommended number has the Use button beside its warning (SL12), answered here on Status.
  const use = w.kind === "slots-above" ? useButton(page, w.machine, Number(w.what.slots?.fits), d.settingsVersion ?? "", "status") : "";
  // A failed backup action has the Retry the Backup page has, naming the same failure (BK21).
  const r = w.kind === "backup-failed" ? d.retries?.[w.key] : undefined;
  const retry = r ? `<form method="post" action="/backup/retry"><input type="hidden" name="machine" value="${esc(r.machine)}"><input type="hidden" name="work" value="${esc(r.work)}"><input type="hidden" name="attempt" value="${esc(r.attempt)}"><button type="submit">${t(page, "backupRetry")}</button></form>`
    : w.kind === "backup-failed" ? `<a class="btn quiet" href="/backup">${t(page, "buttonOpen")}</a>` : "";
  // A plan's broken login has its Log in here, for the machine and login it names (LG03 LG11).
  const [provider, login, on] = w.kind === "login-broken" ? (() => { const p = subject.split("/"); return [p.slice(0, -2).join("/"), p.at(-2) ?? "", p.at(-1) ?? ""]; })() : ["", "", ""];
  const logIn = provider && !provider.startsWith("key:") && login && on
    ? `<form method="post" action="/providers/${esc(provider)}/login"><input type="hidden" name="machine" value="${esc(on)}"><input type="hidden" name="login" value="${esc(login)}"><button type="submit">${t(page, "buttonLogIn")}</button></form>` : "";
  // A place a todo names opens from the card: Secrets for a secret not set, Settings for a setup's program.
  const there = w.kind === "secret-not-set" ? "/secrets" : w.kind === "engine-missing" ? "/settings#setups" : "";
  const go = there ? `<a class="btn quiet" href="${there}">${t(page, "buttonOpen")}</a>` : "";
  // A council stuck closing has Finish from saved answers beside its warning, the council named by its key (CO39).
  const council = w.kind === "council-stuck" ? `<form method="post" action="/councils/${esc(w.key.slice(w.key.lastIndexOf(":") + 1))}/finish"><button type="submit">${t(page, "buttonFinish")}</button></form>` : "";
  // What code cannot repair for certain offers Fix with an agent (SR20).
  const fix = FIX_KINDS.has(w.kind) ? `<form method="post" action="/fix"><input type="hidden" name="key" value="${esc(w.key)}"><button type="submit">${t(page, "buttonFixWithAgent")}</button></form>` : "";
  const docker = w.kind === "grafana-no-docker" ? installDockerButton(page) : "";
  const seen = SEEN_KINDS.has(w.kind) ? `<form method="post" action="/seen"><input type="hidden" name="key" value="${esc(w.key)}"><button type="submit" class="quiet">${t(page, "seen")}</button></form>` : "";
  const actions = use + retry + logIn + council + fix + docker + go + seen;
  const todo = warningTodo(w, !!logIn, !!r);
  const said = s(page, todo);
  const group = actions ? 0 : said && !INFO_TODOS.has(todo.key) ? 1 : 2;
  return { html: `<li><h3>${s(page, warningWhat(w.what))}</h3><p class="st-todo">${said}</p>${actions ? `<div class="actions">${actions}</div>` : ""}${foot}</li>`, group };
}

/** A share at or past nine tenths is said in words beside its bar, so it never rests on the bar's look alone. */
const NEARLY_FULL = 90;
/** A temperature past this many degrees C is said to be hot beside it. */
const HOT = 80;

function machineCard(page: Page, d: StatusData, r: { machine: string; at: Date; health: MachineHealth }): string {
  const h = r.health;
  // A reading older than the page's limit says so (X19); a machine out of touch is grey, as its login rows say (LG10).
  const old = d.now.getTime() - r.at.getTime() > d.freshMinutes * 60_000;
  const touch = d.inTouch?.[r.machine] ?? true;
  const share = (used: number, total: number) => total > 0 ? meter(used / total * 100) : "";
  const full = (used: number, total: number) => total > 0 && used / total * 100 >= NEARLY_FULL ? ` ${pill(t(page, "statusNearlyFull"), "bad")}` : "";
  const rows: [string, string][] = [
    [t(page, "machineRunner"), value(page, h.runner)],
    [t(page, "machineMemory"), t(page, "machineMemoryValue", { used: h.memoryUsedGb, free: h.memoryFreeGb, total: h.memoryTotalGb }) + full(h.memoryUsedGb, h.memoryTotalGb) + share(h.memoryUsedGb, h.memoryTotalGb)],
    [t(page, "machineChats"), value(page, h.chatsLoaded === null ? null : String(h.chatsLoaded))],
    [t(page, "machineLoad"), t(page, "machineLoadValue", { load: h.load }) + `<span class="st-hint">${t(page, "statusLoadHint")}</span>`],
    [t(page, "machineDisk"), t(page, "machineDiskValue", { used: h.diskUsedGb, free: h.diskFreeGb, total: h.diskTotalGb }) + full(h.diskUsedGb, h.diskTotalGb) + share(h.diskUsedGb, h.diskTotalGb)],
    [t(page, "machineTemperature"), h.temperature === null ? value(page, null) : t(page, "statusTemperatureValue", { degrees: h.temperature }) + (h.temperature > HOT ? ` ${pill(t(page, "statusHot"), "bad")}` : "")],
    [t(page, "machineLastReport"), t(page, old ? "asOf" : "atTime", { time: time(page, r.at) })],
  ];
  // Each machine's Send again after, changed here, in whole seconds (CT02); the server says why a number is refused, so
  // the browser does not. While a check runs the page reads itself again, so the field rests until it ends rather than
  // lose what was typed. The press comes back to this card.
  const again = d.sendAgain?.[r.machine] ?? 30;
  const slug = esc(r.machine.replace(/[^A-Za-z0-9_-]/g, "-"));
  const id = `send-again-${slug}`;
  const off = d.running ? " disabled" : "";
  const sendAgain = `<form method="post" action="/machines/send-again#mach-${slug}"><input type="hidden" name="machine" value="${esc(r.machine)}">` +
    `<div class="field"><label for="${id}">${t(page, "machineSendAgain")}</label><div class="with-unit">` +
    `<input id="${id}" type="number" name="seconds" min="1" max="3600" step="1" inputmode="numeric" value="${again}"${off}>` +
    `<span class="unit">${t(page, "statusUnitSeconds")}</span><button type="submit" formnovalidate${off}>${t(page, "machineSendAgainSave")}</button></div>` +
    `<p class="hint">${t(page, d.running ? "statusRestWhileChecking" : "statusSendAgainHint")}</p></div></form>`;
  const state = old ? "bad" : touch ? "ok" : "idle";
  const offline = touch ? "" : ` ${pill(t(page, "statusOffline"))}`;
  return `<article class="card st-mach" id="mach-${slug}"><h3>${stateDot(state)}<a href="/settings#machine-${esc(r.machine)}">${esc(r.machine)}</a>${offline}</h3>${kv(rows)}${sendAgain}</article>`;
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
  // What happened to a warning leads its line in a small bold word, so a raised one and a cleared one tell apart at a glance.
  const words = (w: Said) => {
    const kind = HISTORY_KINDS[w.key];
    const inner = w.slots?.what;
    return kind && typeof inner === "object" ? `<b class="st-kind">${t(page, kind)}</b> ${s(page, inner)}` : s(page, w);
  };
  const row = (r: (typeof rows)[number]) => `<li><time>${esc(r.at)}</time> <span>${words(r.what)}${r.n > 1 ? ` ${t(page, "statusHistoryTimes", { n: r.n })}` : ""}</span></li>`;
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
  // A price that rounds to nothing is said to be under a cent, never 0.00 for a chat that used something.
  const words = (c: (typeof d.costs)[number]) => c.sum !== null && c.sum > 0 && c.sum < 0.005 ? t(page, c.plan ? "statusCostUnderCentApi" : "statusCostUnderCent") : c.words;
  const li = (c: (typeof d.costs)[number]) => `<li>${t(page, "costOfChat", { chat: c.chat, cost: words(c) })}</li>`;
  // What a plan's price means, said once above the list when a chat on a plan is in it.
  const about = d.costs.some((c) => c.plan) ? `<p class="hint">${t(page, "statusCostAbout")}</p>` : "";
  return about + (priced.length ? `<ul class="rows st-costs">${priced.map(li).join("")}</ul>` : "") +
    (none.length ? fold(t(page, none.length === 1 ? "statusCostMoreNoneOne" : "statusCostMoreNone", { n: none.length }), `<ul class="rows st-costs">${none.map(li).join("")}</ul>`) : "");
}

/** The period's whole beside the cost's heading: what keys spent, and what plans' use would cost at API prices. */
function costTotal(page: Page, d: StatusData): string | undefined {
  const priced = (d.costs ?? []).filter((c) => c.sum !== null);
  if (!priced.length) return undefined;
  const sum = (plan: boolean) => priced.filter((c) => !!c.plan === plan).reduce((a, c) => a + c.sum!, 0);
  const keys = priced.some((c) => !c.plan);
  const plans = priced.some((c) => c.plan);
  const amount = sum(false).toFixed(2);
  const plan = sum(true).toFixed(2);
  return t(page, keys && plans ? "statusCostTotal" : keys ? "statusCostTotalKeys" : "statusCostTotalPlans", { amount, plan });
}

export function statusPage(page: Page, d: StatusData): string {
  // The head: the last check and its two presses beside the title (BD16). While a check runs its words shimmer, and the
  // page reads itself again at Status's own address, since it may be the answer to a press at the press's (BD17).
  if (d.running) { page.refresh = CHECK_REFRESH; page.refreshTo ??= "/"; }
  const checked = d.lastChecked ? t(page, "checked", { time: time(page, d.lastChecked) }) : t(page, "neverChecked");
  page.aside = `<span class="st-when">${d.running ? `<span class="working">${t(page, "checkingNow")}</span>` : ""}<span>${checked}</span></span>` +
    `<form method="post" action="/check"><button type="submit"${d.running ? " disabled" : ""}>${t(page, "checkAgain")}</button></form>` +
    `<form method="post" action="/sync"><button type="submit" class="quiet">${t(page, "syncNow")}</button></form>`;
  if (d.pressed) toast(page, t(page, "checkPressed"));
  if (d.notice !== undefined) toast(page, esc(d.notice), !d.done && !DONE_NOTICES.has(d.notice));
  const failed = !d.running && d.failed ? `<p class="note strong st-failed">${stateDot("bad")}${t(page, "checkDidNotFinish")}</p>` : "";
  if (d.topOnly) return layout(page, "navStatus", failed);

  const unread = `<p class="empty">${t(page, "storeUnreadable")}</p>`;
  // A machine's number already at what fits has nothing left to Use, though its warning waits for the next check (SL12).
  const list = (d.warnings ?? []).filter((w) => !(w.kind === "slots-above" && d.maxWorking?.[w.machine] !== undefined && d.maxWorking[w.machine]! <= Number(w.what.slots?.fits)));
  const asks = d.asks ?? "";
  // The warnings with a press first, then those with a step for a person, in their order (a stranger's stays first,
  // MS02); the ones that only inform fold under them.
  const cards = list.map((w) => warningCard(page, d, w));
  const act = cards.filter((c) => c.group < 2).sort((a, b) => a.group - b.group).map((c) => c.html).join("");
  const info = cards.filter((c) => c.group === 2).map((c) => c.html);
  const warnings = (d.warningsUnread ? unread : "") +
    (list.length || d.warningsUnread ? "" : `<p class="empty">${t(page, "noWarnings")}</p>`) +
    (act || asks ? `<ul class="cards st-warns">${act}${asks}</ul>` : "") +
    (info.length ? fold(t(page, info.length === 1 ? "statusWarningsInfoOne" : "statusWarningsInfo", { n: info.length }), `<ul class="cards st-warns">${info.join("")}</ul>`, !act && !asks, "more st-info") : "");

  // What needs a person now: each chat whose cut-off turn waits for an answer, with Open (CT20).
  const cut = d.cutOff === undefined ? unread : d.cutOff.length
    ? `<ul class="cards st-cut">${d.cutOff.map((c) => `<li><p>${t(page, "statusCutOffChat", { chat: c.name })}</p> <a href="/chats/${c.id}">${t(page, "buttonOpen")}</a></li>`).join("")}</ul>`
    : `<p class="empty">${t(page, "statusCutOffNone")}</p>`;

  const machines = d.reports === undefined ? unread : d.reports.length
    ? `<div class="st-machs">${d.reports.map((r) => machineCard(page, d, r)).join("")}</div>`
    : `<p class="empty">${t(page, "notRecorded")}</p>`;

  // The tool logins rest while a check runs too: one of them may hold a key half typed.
  const tools = d.tools ? `<fieldset class="st-tools"${d.running ? " disabled" : ""}>${d.running ? d.tools.replace("</h2>", `</h2><p class="hint">${t(page, "statusRestWhileChecking")}</p>`) : d.tools}</fieldset>` : "";

  // Each chat's cost over the spend period, from what its turns recorded (BD58), folded below the machines.
  const total = costTotal(page, d);
  const costs = section("costs", t(page, "costHeading", { period: d.period ?? "" }), costList(page, d, unread), { open: d.costs === undefined, ...(total ? { meta: total } : {}) });

  // Grafana's charts follow everything the page says in words (GF09); the gap count sits in the footer.
  const charts = page.charts ?? "";
  page.charts = undefined;
  const body = failed +
    lab(t(page, "warningsHeading"), list.length ? pill(String(list.length), "bad") : "") + warnings +
    lab(t(page, "statusCutOffHeading")) + cut +
    lab(t(page, "providersHeading")) + (d.providers ?? unread) + tools +
    lab(t(page, "machinesHeading")) + machines +
    costs +
    lab(t(page, "historyHeading")) + historyList(page, d, unread) +
    charts;
  // The gap count includes the gap lines this very page shows (X03), so it is the last line made.
  page.foot = d.gapsBefore === undefined ? t(page, "gapCountUnreadable") : t(page, "gapCount", { n: d.gapsBefore + page.gaps.length });
  return layout(page, "navStatus", body);
}

/** A page whose things come with a later unit: it says there are none yet. */
/** What an empty page is for, said under its one line, so a person knows what would show there and what to do. */
const EMPTY_ABOUT: Partial<Record<LineKey, LineKey[]>> = {
  watchersNotInVersion: ["watchersAbout"], noWorkers: ["workersAbout"],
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
export function dashboardsPage(page: Page, address: string, answering = true): string {
  // With Grafana not answering no chart is framed, so the page says why the space under it is empty.
  const down = answering ? "" : `<p class="note">${t(page, "dashboardsDown")}</p>`;
  return layout(page, "navDashboards", `<div class="card dash-head"><p class="soft">${t(page, "dashboardsAbout")}</p>${down}<p class="go"><a href="${esc(address)}">${t(page, "dashboardsOpen")}</a></p></div>`);
}

/** Nothing at an address; under a page of the Board, such as a worker gone from Workers, the way back to that page too. */
export function notFoundPage(page: Page, path?: string): string {
  const under = path ? navOf(true).find((n) => n.path !== "/" && path.startsWith(`${n.path}/`)) : undefined;
  const back = under ? `<a href="${under.path}">${t(page, under.key)}</a>` : "";
  return layout(page, "notFound", `<div class="empty-state"><p>${t(page, "notFoundAbout")}</p><p class="go">${back}<a href="/">${t(page, "navStatus")}</a></p></div>`);
}

/** One of the household's people, as the store lists them, with what is set for them there (IH26 X26). */
export interface PersonRow { server_name?: string | null; id: number; name: string; quiet: string | null; important: string[]; zone_join?: string | null; ack_limit: number; start_limit: number; step_limit: number; delivery_limit: number; transcribe_limit: number }

/** A person's late limits, by the form field and the store's column (MS13 MS07). */
export const LIMITS: [string, LineKey][] = [["ack_limit", "personLimitAck"], ["start_limit", "personLimitStart"], ["step_limit", "personLimitStep"], ["delivery_limit", "personLimitDelivery"], ["transcribe_limit", "personLimitTranscribe"]];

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
  /** The household's joined machines, by the ID a person's default names and the name a person reads; undefined when the store cannot be read. */
  machines?: { machine: string; name: string }[];
  /** The press the page answers: its route, the person or machine it named, the group whose Save it was, and the accounts, name and vault typed into Add a person. */
  press?: { action: string; person?: string; machine?: string; group?: string; accounts?: string; name?: string; vault?: string };
  /** The settings a save changed, which its line names. */
  changed?: SettingKey[];
}

const shownValue = (key: SettingKey, settings: Settings) => (SETTINGS[key].text as (v: unknown) => string)(settings[key]);

/** A group of the Settings page: a section of its own in the page's index, its settings in parts, each part with a heading or a fold. */
interface SettingsGroup { id: string; label: LineKey; about?: LineKey; folds?: true; parts: { label?: LineKey; keys: SettingKey[] }[] }

/** The household's settings, grouped by what a person comes to change. A setting of the Board that no group names is drawn under Other, so it is never missing. */
const GROUPS: SettingsGroup[] = [
  { id: "household", label: "settingsGroupHousehold", parts: [{ keys: ["timeZone", "checkEvery", "freshCheckAfter", "logLevel"] }] },
  { id: "chats", label: "settingsGroupChats", parts: [
    { keys: ["keptRunning"] },
    { label: "settingsGroupCard", keys: ["whileWorking", "afterAnswer", "detail", "editPace", "idleTime"] },
    { label: "settingsGroupHistory", keys: ["chatHistoryDays", "historyHours", "historyMessages", "historySize", "compaction", "suggestShare", "deletePreviewTime"] },
  ] },
  { id: "permissions", label: "settingsGroupPermissions", about: "settingsGroupPermissionsAbout", parts: [
    { keys: ["ownPrograms", "stuckWork", "ownMessages", "installSteps", "voiceNotes", "backups", "overMemoryChats", "finishedHelpers", "vaultSync", "oldHistory"] },
  ] },
  { id: "voice", label: "settingsGroupVoice", parts: [{ keys: ["recognizer", "recognizerModel", "pieceLength", "retryWait", "retryWindow", "imageReader", "deleteAfter"] }] },
  { id: "limits", label: "settingsGroupLimits", folds: true, parts: [
    { label: "settingsGroupReading", keys: ["fileWait", "fastRead", "recentFor", "slowRead", "channelRead", "retryStart", "retryMost", "triesBeforeTelling"] },
    { label: "settingsGroupCutOff", keys: ["carryOnInARow", "lookAgainEvery"] },
    { label: "settingsGroupProviders", keys: ["providerRetry", "failuresBeforeTelling", "loginLinkLife", "chatgptReading", "creditRetry", "spendPeriod"] },
    { label: "settingsGroupWorkers", keys: ["failedHelperDays", "quietLine", "longAttemptLine", "checkpoint", "seatKeep", "mostSeats"] },
    { label: "settingsGroupBetweenChats", keys: ["hopLimit", "chainLimit", "messageLength"] },
    { label: "settingsGroupSync", keys: ["syncInterval", "noticeAfter", "longestRun", "sendTries"] },
    { label: "settingsGroupMachines", keys: ["joinKeyLife", "goneAfter", "diskNeeded"] },
    { label: "settingsGroupRepair", keys: ["repairTries", "repairWaits", "stallTime", "commandLimit", "repairsADay", "connectionWait"] },
  ] },
  { id: "dashboards", label: "navDashboards", parts: [{ keys: ["dashboards", "grafanaAddress", "grafanaPort", "chartHistory", "grafanaMemory", "grafanaFrontMemory"] }] },
];

/** The groups as drawn: every setting of the Board's Settings page in exactly one of them. */
function settingsGroups(): SettingsGroup[] {
  const named = new Set(GROUPS.flatMap((g) => g.parts.flatMap((p) => p.keys)));
  const other = SETTING_KEYS.filter((k) => SETTINGS[k].where === "board" && !named.has(k));
  if (!other.length) return GROUPS;
  return GROUPS.map((g) => g.id === "limits" ? { ...g, parts: [...g.parts, { label: "settingsGroupOther", keys: other }] } : g);
}

/** The word beside a whole number, from the refusal its setting names. */
const UNITS: Partial<Record<WholeBad, LineKey>> = {
  badMinutes: "unitMinutes", badSeconds: "unitSeconds", badHours: "unitHours", badDays: "unitDays", badMessages: "unitMessages", badPercent: "unitPercent",
  badTries: "unitTries", badCopies: "unitCopies", badCharacters: "unitCharacters", badSeats: "unitSeats", badYears: "unitYears", badMegabytes: "unitMegabytes", badGigabytes: "unitGigabytes",
};

/** The name of each word a closed setting takes, as a person reads it. The status card's choices are named as on a chat's page. */
const CHOICE_LINES: Record<string, LineKey> = {
  on: "switchOn", off: "switchOff", debug: "levelDebug", info: "levelInfo", warning: "levelWarning", error: "levelError",
  none: "recognizerNone", parakeet: "recognizerParakeet", deepgram: "recognizerDeepgram", "per-message": "keptPerMessage", kept: "keptKept",
};
const choiceLine = (key: SettingKey, value: string): LineKey | undefined =>
  (key === "whileWorking" || key === "afterAnswer" || key === "detail" ? CHOICE_NAMES : CHOICE_LINES)[value];

/** Every time zone the runtime knows, for the zone field's suggestions; any other name it accepts may still be typed. */
const ZONES: readonly string[] = (() => { try { return Intl.supportedValuesOf("timeZone"); } catch { return []; } })();

/** Compaction's typed forms, each a worked example a person can pick and change (CH49). */
const COMPACTIONS: [string, LineKey, Record<string, number>][] = [
  ["off", "compactionChoiceOff", {}], ["share 80", "compactionChoiceShare", { percent: 80 }], ["size 200000", "compactionChoiceSize", { tokens: 200_000 }], ["quiet 120", "compactionChoiceQuiet", { minutes: 120 }],
];

const typedAttrs = `autocomplete="off" autocapitalize="off" spellcheck="false"`;

/** A setting's control, by what its values are: a number with its unit, every choice as a segment, a zone with suggestions, or text. */
function settingControl(page: Page, key: SettingKey, value: string, a: Agents): { control: string; group: boolean } {
  const kind = valueKind(key);
  if (kind.kind === "whole") {
    const unit = UNITS[kind.bad];
    return { group: false, control: `<div class="with-unit"><input id="${key}" type="number" inputmode="numeric" min="${kind.min}" max="${kind.max}" step="1" name="${key}" value="${esc(value)}">${unit ? `<span class="unit">${t(page, unit)}</span>` : ""}</div>` };
  }
  if (kind.kind === "choice") {
    const options: [string, string][] = kind.choices.map((c) => [c, choiceLine(key, c) ? t(page, choiceLine(key, c)!) : esc(c)]);
    // A value no choice names, typed and refused or read from the file, stays chosen so a save keeps it (BD46).
    if (value && !kind.choices.includes(value)) options.push([value, esc(value)]);
    return { group: true, control: seg(key, options, value, t(page, SETTINGS[key].label)) };
  }
  if (kind.kind === "zone") {
    const zones = ZONES.includes(value) || !value ? ZONES : [value, ...ZONES];
    return { group: false, control: `<input id="${key}" list="${key}-zones" ${typedAttrs} name="${key}" value="${esc(value)}"><datalist id="${key}-zones">${zones.map((z) => `<option value="${esc(z)}">`).join("")}</datalist>` };
  }
  const empty = EMPTY_DEFAULT.has(key) ? ` placeholder="${t(page, "settingEmptyDefault")}"` : "";
  if (key === "imageReader") {
    // Any setup's name or ID may be typed (VN20); the setups whose model sees images are offered.
    const readers = a.presets.filter((p) => p.images === true).map((p) => `<option value="${esc(presetName(p))}">`).join("");
    return { group: false, control: `<input id="${key}" list="${key}-choices" ${typedAttrs}${empty} name="${key}" value="${esc(value)}"><datalist id="${key}-choices">${readers}</datalist>` };
  }
  if (key === "compaction") {
    const examples = COMPACTIONS.map(([v, l, slots]) => `<option value="${v}">${t(page, l, slots)}</option>`).join("");
    return { group: false, control: `<input id="${key}" list="${key}-choices" ${typedAttrs} name="${key}" value="${esc(value)}"><datalist id="${key}-choices">${examples}</datalist>` };
  }
  const type = key === "dashboards" ? `type="url" inputmode="url" ${typedAttrs} ` : key === "grafanaAddress" ? `inputmode="decimal" ${typedAttrs} ` : "";
  return { group: false, control: `<input id="${key}" ${type}${empty ? `${empty.trim()} ` : ""}name="${key}" value="${esc(value)}">` };
}

/**
 * Settings whose own names come from the specs, and a chat's question names them by: the Board labels each with what it
 * does, and its help line starts with that own name.
 */
const PLAIN: Partial<Record<SettingKey, LineKey>> = {
  fastRead: "plainFastRead", slowRead: "plainSlowRead", recentFor: "plainRecentFor", retryStart: "plainRetryStart", retryMost: "plainRetryMost",
  hopLimit: "plainHopLimit", chainLimit: "plainChainLimit", seatKeep: "plainSeatKeep", quietLine: "plainQuietLine", longAttemptLine: "plainLongAttemptLine",
  lookAgainEvery: "plainLookAgainEvery",
};

/** The Board's shorter help line of a setting whose control shows its unit or its choices beside it. */
const BOARD_HELP: Partial<Record<SettingKey, LineKey>> = {
  checkEvery: "helpCheckEvery",
  freshCheckAfter: "helpFreshCheckAfter",
  logLevel: "helpLogLevel",
  fileWait: "helpFileWait",
  fastRead: "helpFastRead",
  recentFor: "helpRecentFor",
  slowRead: "helpSlowRead",
  retryStart: "helpRetryStart",
  retryMost: "helpRetryMost",
  whileWorking: "helpWhileWorking",
  afterAnswer: "helpAfterAnswer",
  detail: "helpDetail",
  editPace: "helpEditPace",
  idleTime: "helpIdleTime",
  pieceLength: "helpPieceLength",
  retryWait: "helpRetryWait",
  channelRead: "helpChannelRead",
  deletePreviewTime: "helpDeletePreviewTime",
  providerRetry: "helpProviderRetry",
  loginLinkLife: "helpLoginLinkLife",
  chatgptReading: "helpChatgptReading",
  creditRetry: "helpCreditRetry",
  vaultSync: "helpVaultSync",
  keptRunning: "helpKeptRunning",
  overMemoryChats: "helpOverMemoryChats",
  ownPrograms: "helpOwnPrograms",
  stuckWork: "helpStuckWork",
  ownMessages: "helpOwnMessages",
  installSteps: "helpInstallSteps",
  oldHistory: "helpOldHistory",
  voiceNotes: "helpVoiceNotes",
  backups: "helpBackups",
  diskNeeded: "helpDiskNeeded",
  stallTime: "helpStallTime",
  commandLimit: "helpCommandLimit",
  connectionWait: "helpConnectionWait",
  chartHistory: "helpChartHistory",
  grafanaMemory: "helpGrafanaMemory",
  grafanaFrontMemory: "helpGrafanaFrontMemory",
};

/** The help line Settings shows for a setting: the Board's shorter one, or its own. */
export const settingHelp = (key: SettingKey): LineKey => BOARD_HELP[key] ?? SETTINGS[key].about;

/** Settings an empty field leaves to their own default, which the empty field says. */
const EMPTY_DEFAULT = new Set<SettingKey>(["recognizerModel", "imageReader"]);

/** A typed value as its control names it: a choice by its name, anything else as typed. */
const typedName = (page: Page, key: SettingKey, value: string) => choiceLine(key, value) ? t(page, choiceLine(key, value)!) : esc(value);

/** One setting: its name, its control, what it does in plain words (BD43), and what was typed or why it is not valid. Open: it holds a typed value the file does not. */
function settingField(page: Page, key: SettingKey, v: SettingsView, bad?: { key: SettingKey; reason: string }): { html: string; open: boolean } {
  const def = SETTINGS[key];
  const now = shownValue(key, v.settings);
  const typed = v.typed?.[key];
  // A refused save keeps what was typed in the field; Show current settings puts the current value there and what
  // was typed next to it.
  const inField = v.current || typed === undefined ? now : typed;
  const differs = typed !== undefined && typed !== now;
  const next = v.current && differs ? `<p class="hint typed">${t(page, "settingsTyped", { value: typedName(page, key, typed) })}</p>` : "";
  // An image reader named that is no setup, or one whose model does not see images, is shown as not valid (VN20).
  const reader = key === "imageReader" ? imageReader(v.agents, v.settings) : null;
  const invalid = typeof reader === "string" ? `<p class="hint typed">${t(page, "settingImageReaderInvalid", { why: reader })}</p>` : "";
  const built = settingControl(page, key, inField, v.agents);
  // The setting a save refused is marked at its own control, with why under it.
  const refused = bad?.key === key;
  const control = refused ? built.control.replace(`id="${key}"`, () => `id="${key}" aria-invalid="true"`) : built.control;
  const why = refused ? `<p class="hint bad">${esc(bad.reason)}</p>` : "";
  const plain = PLAIN[key];
  const name = plain ? t(page, plain) : t(page, def.label);
  const help = settingHelp(key);
  const about = plain ? t(page, "settingNamed", { name: line(def.label), about: line(help) }) : t(page, help);
  const label = built.group ? `<span class="k">${name}</span>` : `<label for="${key}">${name}</label>`;
  return { open: differs || invalid !== "" || refused, html: `<div class="field" id="set-${key}">${label}${control}${why}<p class="hint">${about}</p>${next}${invalid}</div>` };
}

/** What a closed group holds, beside its name: the zone, how many permissions are on. */
function groupMeta(page: Page, g: SettingsGroup, v: SettingsView): string {
  if (g.id === "household") return esc(v.settings.timeZone);
  if (g.id === "permissions") {
    const keys = g.parts.flatMap((p) => p.keys);
    return t(page, "settingsPermissionsOn", { on: keys.filter((k) => shownValue(k, v.settings) === "on").length, total: keys.length });
  }
  return "";
}

/** A count with its word, one or many. */
const counted = (page: Page, n: number, one: LineKey, many: LineKey) => n === 1 ? t(page, one) : t(page, many, { n });

/** The settings set at the install: shown with what they do, never changed here (X16). */
function installSection(page: Page, v: SettingsView): string {
  const rows = SETTING_KEYS.filter((key) => SETTINGS[key].where === "file").map((key) => {
    const now = shownValue(key, v.settings);
    const shown = now ? `<span class="mono">${esc(now)}</span>` : `<span class="soft">${t(page, key === "address" ? "settingAddressDefault" : "settingsNone")}</span>`;
    // The zone's rules have their own page, reached from beside the Zone folder (SZ07).
    const rules = key === "zoneFolder" ? ` <a href="/zone">${t(page, "zoneRulesLink")}</a>` : "";
    return `<div><dt>${t(page, SETTINGS[key].label)}</dt><dd>${shown}${rules}<p class="hint">${t(page, SETTINGS[key].about)}</p></dd></div>`;
  }).join("");
  return part("install", t(page, "settingsGroupInstall"), `<p class="hint">${t(page, "settingsFileOnly")}</p><dl class="kv">${rows}</dl>`);
}

/** Section ids of the parts drawn outside the household's form, by the press a refused draft came from. */
const DRAFT_SECTION: Record<string, string> = {
  "/presets/add": "setups", "/presets/room": "setups", "/presets/lines": "setups", "/presets/remove": "setups",
  "/presets/household": "people", "/presets/person": "people", "/presets/councils": "people", "/people/quiet": "people", "/people/name": "people",
  "/presets/login": "logins", "/presets/price": "logins", "/presets/tool": "tools", "/people/add": "add-person",
};

/** The presses on a person's own forms, by the part of their card each comes back to. */
const PERSON_PART: Record<string, "name" | "setup" | "councils" | "quiet"> = { "/people/name": "name", "/presets/person": "setup", "/presets/councils": "councils", "/people/quiet": "quiet" };

/** The setting a refused save named: the first typed value that does not parse, as the save reads them, with why. */
function refusedSetting(v: SettingsView): { key: SettingKey; reason: string } | undefined {
  if (!v.typed || v.current || v.stale || v.notice === undefined) return undefined;
  for (const key of SETTING_KEYS) {
    const typed = v.typed[key];
    if (typed === undefined) continue;
    const parsed = SETTINGS[key].parse(typed);
    if ("reason" in parsed) return { key, reason: parsed.reason };
  }
  return undefined;
}

/** Where a press's answer lands: the element its address's fragment names, and the section that holds it. */
function landing(v: SettingsView, bad?: { key: SettingKey }): { section?: string; at?: string } {
  const p = v.press ?? (v.presetDraft ? { action: v.presetDraft.action, person: v.presetDraft.fields.person } : undefined);
  if (!p) return {};
  if (p.action === "/settings") {
    const named = GROUPS.find((g) => g.id === p.group)?.id ?? (bad ? settingsGroups().find((g) => g.parts.some((x) => x.keys.includes(bad.key)))?.id : undefined);
    return { section: named, at: named };
  }
  // A press on a machine's own name or working chats comes back to its card; the machines' other presses to the section.
  if (p.action.startsWith("/machines/")) return { section: "machines", at: ["/machines/name", "/machines/slots", "/machines/slots-use"].includes(p.action) && p.machine ? `machine-${p.machine}` : "machines" };
  const section = DRAFT_SECTION[p.action];
  if (!section) return {};
  return { section, at: PERSON_PART[p.action] && p.person ? `person-${p.person}` : section };
}

/** The beginnings of the lines that say a press did not happen, so they stay on screen until read. */
const refusals = () => [line("settingsBad", { setting: "\u0000", reason: "" }), line("personNotAdded", { reason: "\u0000" }), line("personNotRenamed", { reason: "\u0000" }), line("presetNotAdded", { reason: "\u0000" }), line("presetGone"), line("settingsNoStore"), line("retireRefused", { machine: "\u0000", left: "" })]
  .map((l) => l.split("\u0000")[0]!);

/** A section drawn open, with a note placed first inside the element a press lands on, when the page has it. */
function opened(html: string, section: string | undefined, at: string | undefined, note: string): { html: string; placed: boolean } {
  const out = section ? html.replace(`<details class="section" id="${section}-part">`, () => `<details class="section" id="${section}-part" open>`) : html;
  if (!note || !at) return { html: out, placed: false };
  // The element the press named, or, when it is gone (a retired machine's card), the top of its section.
  for (const place of [at, section]) {
    if (!place) continue;
    const id = esc(place).replace(/[^\w-]/g, "\\$&");
    const anchor = new RegExp(`<span class="set-at" id="${id}"></span>|<li class="set-card" id="${id}">`);
    if (anchor.test(out)) return { html: out.replace(anchor, (m) => m + note), placed: true };
  }
  return { html: out, placed: false };
}

export function settingsPage(page: Page, v: SettingsView): string {
  // The add-person invite is an ordinary link; only Discord's fixed authorize URL is linked.
  const invitation = v.notice?.match(/https:\/\/discord\.com\/oauth2\/authorize\?client_id=\d+&scope=bot%20applications.commands&permissions=\d+&guild_id=\d+/)?.[0];
  const words = v.notice === undefined ? "" : esc(v.notice);
  const said = invitation ? words.replace(esc(invitation), `<a href="${esc(invitation)}">${t(page, "discordInviteLink")}</a>`) : words;
  const showCurrent = v.stale ? `<form method="post" action="/settings/current">${SETTING_KEYS.filter((k) => v.typed?.[k] !== undefined)
    .map((k) => `<input type="hidden" name="${k}" value="${esc(v.typed![k]!)}">`).join("")}${v.presetDraft ? `<input type="hidden" name="draft-action" value="${esc(v.presetDraft.action)}">` + Object.entries(v.presetDraft.fields).map(([k, value]) => `<input type="hidden" name="draft-${esc(k)}" value="${esc(value)}">`).join("") : ""}<button type="submit">${t(page, "settingsShowCurrent")}</button></form>` : "";
  // A person's add that did not add, or added with something still to do, keeps its words and what was typed.
  const adding = v.press?.action === "/people/add" && v.notice !== undefined;
  const added = adding && saysLine(v.notice!, "personAddedBoard");
  // A rename with a part still to do stays in the page, as an add with something still to do does (BD60).
  const warned = (added && saysLine(v.notice!, "personAddedBoardWarned")) || (v.press?.action === "/people/name" && v.notice !== undefined && saysLine(v.notice, "personRenamedPart"));
  const refused = v.notice !== undefined && (v.stale || v.presetDraft !== undefined || (v.typed !== undefined && !v.current) || refusals().some((r) => v.notice!.startsWith(r)) || (adding && !added));
  const bad = refusedSetting(v);
  const lands = landing(v, bad);
  // What a press did fades at the foot of the screen; a line saying it did not happen, or one with a step still to take,
  // stays in the page where the press lands, first in its section, until the person acts.
  const inFlow = refused || warned || invitation !== undefined;
  const changedWords = v.notice === line("settingsSaved") && v.changed ? (v.changed.length ? t(page, "settingsSavedNamed", { settings: v.changed.map((k) => line(SETTINGS[k].label)).join(", ") }) : t(page, "settingsSavedNothing")) : said;
  if (said && !inFlow) toast(page, changedWords);
  // A note that lands inside the household's form offers Show current settings as a press of that form, which already
  // posts every typed value; a form inside a form would end the outer one early.
  const inForm = settingsGroups().some((g) => g.id === lands.section);
  const current = v.stale && inForm ? `<div class="actions"><button type="submit" formaction="/settings/current" formnovalidate>${t(page, "settingsShowCurrent")}</button></div>` : showCurrent;
  const flowNote = said && inFlow ? `<div class="note${refused ? " strong" : ""} set-note" role="${refused ? "alert" : "status"}"><p>${said}</p>${current}</div>` : "";
  const draft = v.presetDraft ?? (adding && !added ? { action: "/people/add", fields: { accounts: v.press?.accounts ?? "", name: v.press?.name ?? "", vault: v.press?.vault ?? "" } } : undefined);
  // The page's own state reads first: a shown comparison says what it is.
  const notes = (v.current ? `<p class="note strong set-note" role="status">${t(page, "settingsCurrentShown")}</p>` : "") +
    (v.copy ? `<p class="note strong set-note">${t(page, "settingsCopyNote")}</p>` : "");

  // The Save of each group posts every group of the one form, which its line names by the first and the last.
  const drawn = settingsGroups();
  const span = { first: line(drawn[0]!.label), last: line(drawn.at(-1)!.label) };
  const groups = drawn.map((g) => {
    let open = false;
    const parts = g.parts.map((part) => {
      const fields = part.keys.map((key) => settingField(page, key, v, bad));
      const here = fields.some((f) => f.open);
      open ||= here;
      const grid = `<div class="fields set-fields">${fields.map((f) => f.html).join("")}</div>`;
      if (!part.label) return grid;
      return g.folds ? `<details class="fold set-part"${here ? " open" : ""}><summary>${t(page, part.label)}</summary>${grid}</details>` : `<h3 class="set-sub">${t(page, part.label)}</h3>${grid}`;
    }).join("");
    // Every Save of the one form posts every setting; the address's fragment brings the answer back to this group.
    // Its name and value tell the page which group's Save it was, so the answer opens that group.
    const save = `<div class="actions savebar"><button type="submit" name="at" value="${g.id}" formaction="/settings#${g.id}" formnovalidate>${t(page, "settingsSave")}</button><span class="hint">${t(page, "settingsSavesAll", span)}</span></div>`;
    const meta = groupMeta(page, g, v);
    return part(g.id, t(page, g.label), (g.about ? `<p class="hint">${t(page, g.about)}</p>` : "") + parts + save, { open, meta });
  });
  const form = `<form method="post" action="/settings"><input type="hidden" name="version" value="${esc(v.version)}">${groups.join("")}</form>`;

  const agents = agentsSection(page, v);
  const draftAt = v.presetDraft ? DRAFT_SECTION[v.presetDraft.action] : undefined;
  const open = (id: string) => draftAt === id || lands.section === id;
  const people = v.people ?? [];
  const body = part("setups", t(page, "presetsHeading"), agents.setups, { open: open("setups"), meta: esc(v.agents.presets.map(presetName).join(", ")) }) +
    part("people", t(page, "settingsGroupPeople"), agents.people, { open: open("people"), meta: esc(people.map((p) => p.name).join(", ")) }) +
    form +
    part("logins", t(page, "settingsGroupLogins"), agents.logins, { open: open("logins"), meta: [counted(page, v.agents.logins.length, "settingsLoginsOne", "settingsLoginsMany"), counted(page, v.agents.prices.length, "settingsPricesOne", "settingsPricesMany")].join(", ") }) +
    part("tools", t(page, "toolSettingsHeading"), agents.tools, { open: open("tools"), meta: counted(page, toolCount(v.agents), "settingsToolsOne", "settingsToolsMany") }) +
    (v.extra ?? "") + installSection(page, v);
  const restored = withPresetDraft(page, body, draft, v.current);
  const lost = restored.lost;
  // A note with no place of its own to land reads first on the page.
  const landed = opened(restored.html, lands.section, lands.at, flowNote);
  const html = landed.html;
  const topNote = landed.placed ? "" : flowNote;

  const index = toc(page, [...[["setups", "presetsHeading"], ["people", "settingsGroupPeople"]] as [string, LineKey][], ...settingsGroups().map((g) => [g.id, g.label] as [string, LineKey]),
    ...[["logins", "settingsGroupLogins"], ["tools", "toolSettingsHeading"], ["machines", "settingsSectionMachines"], ["add-person", "personAddHeading"], ["install", "settingsGroupInstall"]] as [string, LineKey][]]
    .map(([id, key]) => [id, t(page, key)]));
  // The settings pages the top nav does not hold, reached from here (BD06 SE12 SZ07).
  const more = `<nav class="set-more" aria-label="${t(page, "settingsOtherPages")}"><span class="soft">${t(page, "settingsOtherPages")}</span><a href="/plugins">${t(page, "pluginsLink")}</a><a href="/zone">${t(page, "zoneRulesHeading")}</a><a href="/secrets">${t(page, "secretsHeading")}</a></nav>`;
  return layout(page, "navSettings", `<div class="set-page">${topNote}${notes}${lost ? `<div class="note set-note">${lost}</div>` : ""}${index}${more}${html}</div>`);
}

/** How many tools the household's people have, each with its address. */
const toolCount = (a: Agents) => Object.values(a.people).reduce((n, s) => n + Object.values(s.mcp ?? {}).filter((x) => "url" in x).length, 0);

/** Keep a refused form's controls, or show its typed values beside the current controls (BD46 BD56); `lost` holds the typed values whose form is gone. */
function withPresetDraft(page: Page, html: string, draft?: PresetDraft, current = false): { html: string; lost: string } {
  if (!draft) return { html, lost: "" };
  const shown = new Set<string>();
  const unescape = (text: string) => text.replace(/&(amp|lt|gt|quot);/g, entity => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' })[entity]!);
  const shownValue = (name: string, value: string, control = "") => {
    // A selection's submitted value can be an ID or an empty default. Show the label the control gives it.
    const options = [...control.matchAll(/<option\b[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)];
    // A segment's radio is named by the words of its label.
    const radios = [...control.matchAll(/<label><input\b[^>]*value="([^"]*)"[^>]*>([^<]*)<\/label>/g)];
    const option = [...options, ...radios].find(m => m[1] === esc(value));
    if (option) return unescape(option[2]!);
    if (name === "person") return draft.fields[`person-label-${value}`] ?? line("settingsPreviousPerson");
    if (name === "preset" || name === "fallback") {
      if (!value) return line(name === "preset" && draft.action === "/presets/person" ? "personHousehold" : "noneSet");
      return draft.fields[`setup-label-${value}`] ?? line("settingsPreviousSetup");
    }
    return value;
  };
  const typedLine = (name: string, value: string, control: string) => `<p class="hint typed">${t(page, "settingsTyped", { value: shownValue(name, value, control) })}</p>`;
  const restored = html.replace(/<form\b[^>]*>[\s\S]*?<\/form>/g, form => {
    if (!form.includes(`action="${esc(draft.action)}"`)) return form;
    // Several people or presets may have the same kind of form.
    for (const key of ["person", "preset"]) {
      const target = form.match(new RegExp(`<input[^>]*type="hidden"[^>]*name="${key}"[^>]*value="([^"]*)"`));
      if (target && target[1] !== esc(draft.fields[key] ?? "")) return form;
    }
    // A segmented choice is radios in one group: restored as one control, its typed value checked.
    return form.replace(/<div class="seg"[^>]*>[\s\S]*?<\/div>|<input\b[^>]*>|<select\b[^>]*>[\s\S]*?<\/select>|<textarea\b[^>]*>[\s\S]*?<\/textarea>/g, control => {
      const name = control.match(/name="([^"]+)"/)?.[1];
      if (!name || name === "version" || control.includes('type="hidden"') || !Object.hasOwn(draft.fields, name)) return control;
      shown.add(name);
      const value = draft.fields[name]!;
      if (current) return control + typedLine(name, value, control);
      if (control.startsWith("<div")) {
        const checked = control.replace(/<input([^>]*)>/g, (_input, attrs: string) => {
          const match = attrs.match(/value="([^"]*)"/)?.[1] === esc(value);
          return `<input${attrs.replace(/ checked(?:="[^"]*")?/g, "")}${match ? " checked" : ""}>`;
        });
        return control.includes(`value="${esc(value)}"`) ? checked
          : checked.replace(/<\/div>$/, () => `<label><input type="radio" name="${esc(name)}" value="${esc(value)}" checked>${esc(value)}</label></div>`);
      }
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
      // Boxes of one name post one value each, kept one per line: each box is ticked when its own value was sent.
      if (control.includes('type="checkbox"')) {
        const own = control.match(/value="([^"]*)"/)?.[1];
        const on = own === undefined ? value !== "" : value.split("\n").some((sent) => esc(sent) === own);
        return control.replace(/ checked(?:="[^"]*")?/g, "").replace(/>$/, on ? " checked>" : ">");
      }
      return control.replace(/ value="[^"]*"/g, "").replace(/>$/, () => ` value="${esc(value)}">`);
    });
  });
  // A deleted preset or person can remove the entire form. Keep every editable draft field visible anyway.
  const labels: Record<string, LineKey> = {
    preset: "personDefault", fallback: "personFallback", engine: "presetEngine", model: "presetModel", provider: "presetProvider", effort: "presetEffort",
    pays: "presetPays", key: "presetKey", description: "presetDescription", models: "presetModels", room: "presetRoom",
    images: "presetSeesImages", background: "planLineBackground", notice: "planLineNotice", hold: "planLineHold", machine: "personMachine",
  };
  const lost = Object.entries(draft.fields).filter(([name]) => Object.hasOwn(labels, name) && !shown.has(name))
    .map(([name, value]) => `<p>${t(page, labels[name]!)}: ${t(page, "settingsTyped", { value: shownValue(name, value) })}</p>`).join("");
  return { html: restored, lost };
}

/** A form's Save, which brings its answer back to its own place on the page; the line under it says what it saves. */
const saveRow = (page: Page, action: string, at: string, key: LineKey = "settingsSave", part = false) =>
  `<div class="actions"><button type="submit" formaction="${action}#${at}" formnovalidate>${t(page, key)}</button>${part ? `<span class="hint">${t(page, "settingsSavesPart")}</span>` : ""}</div>`;

/** A labelled field of a form outside the household's settings: name above, control, plain words under it. */
const formField = (id: string, label: string, control: string, hint = "") =>
  `<div class="field"><label for="${id}">${label}</label>${control}${hint ? `<p class="hint">${hint}</p>` : ""}</div>`;

/** A whole number with its unit beside it; new attributes sit before the name, as a refused draft puts its value last. */
const numberInput = (page: Page, id: string, name: string, value: string | number, unit: LineKey | null, range: { min?: number; max?: number } = {}) =>
  `<div class="with-unit"><input id="${id}" type="number" inputmode="numeric"${range.min === undefined ? "" : ` min="${range.min}"`}${range.max === undefined ? "" : ` max="${range.max}"`} step="1" name="${name}" value="${esc(value)}">${unit ? `<span class="unit">${t(page, unit)}</span>` : ""}</div>`;

/**
 * The agent setups, the household's default, and each of the household's people as the store lists them, with their
 * own default (EN07 EN08 EN23 EN27) and their quiet hours (X26): each change is a form of its own.
 */
function agentsSection(page: Page, v: SettingsView): { setups: string; people: string; logins: string; tools: string } {
  const a = v.agents;
  const list = v.people;
  const offers = v.engineOffers ?? {};
  const listed = v.efforts ?? [];
  const machines = v.machines ?? [];
  const hidden = `<input type="hidden" name="version" value="${esc(v.version)}">` +
    (list ?? []).map(p => `<input type="hidden" name="person-label-${p.id}" value="${esc(p.name)}">`).join("") +
    a.presets.map(p => `<input type="hidden" name="setup-label-${esc(presetId(p))}" value="${esc(presetName(p))}">`).join("");
  const pays = (p: "plan" | "key") => t(page, p === "plan" ? "payPlan" : "payKey");
  // The default room in the same figures as the room pills.
  const roomAbout = t(page, "presetRoomAboutBoard", { tokens: DEFAULT_ROOM.toLocaleString("en-US") });
  const presets = a.presets.map((p, i) => {
    const id = presetId(p);
    const facts = `<dl class="kv">` + ([["presetEngine", t(page, ENGINE_NAMES[p.engine])], ["presetModel", `<span class="mono">${esc(p.model)}</span>`], ["presetProvider", esc(p.provider)],
      ["presetEffort", esc(p.effort)], ["presetPays", pays(p.pays)]] as [LineKey, string][]).map(([k, value]) => `<div><dt>${t(page, k)}</dt><dd>${value}</dd></div>`).join("") + `</dl>`;
    const pills = `<div class="chips">${pill(t(page, "presetRoomValue", { room: roomOf(p).toLocaleString("en-US") }))}${p.images ? pill(t(page, "presetSeesImages"), "on") : ""}</div>`;
    // A plan preset's three lines, each changed here (LG14).
    const l = linesOf(p);
    const lines = p.pays !== "plan" ? "" : `<form method="post" action="/presets/lines">${hidden}<input type="hidden" name="preset" value="${esc(id)}"><div class="fields c3">` +
      (["background", "notice", "hold"] as const).map((k) => formField(`${k}-${i}`, t(page, PLAN_LINE_LABELS[k]), numberInput(page, `${k}-${i}`, k, l[k], "unitPlanPercent", { min: 1, max: 100 }))).join("") +
      `</div><p class="hint">${t(page, "presetLinesAbout")}</p>${saveRow(page, "/presets/lines", "setups", "settingsSave", true)}</form>`;
    const room = `<form method="post" action="/presets/room">${hidden}<input type="hidden" name="preset" value="${esc(id)}">` +
      formField(`room-${i}`, t(page, "presetRoom"), numberInput(page, `room-${i}`, "room", roomOf(p), "unitTokens", { min: 1 }), roomAbout) + saveRow(page, "/presets/room", "setups", "settingsSave", true) + `</form>`;
    const remove = confirm(t(page, "presetRemove"), t(page, "confirmRemoveSetup", { setup: presetName(p) }),
      `<form method="post" action="/presets/remove">${hidden}<input type="hidden" name="preset" value="${esc(id)}"><button type="submit" formaction="/presets/remove#setups">${t(page, "presetRemove")}</button></form>`);
    return `<li class="set-card"><div class="card-head"><h3>${esc(presetName(p))}</h3></div>${pills}${facts}${offers[p.engine] ?? ""}` +
      `<details class="fold"><summary>${t(page, p.pays === "plan" ? "presetChange" : "presetChangeRoom")}</summary><div class="stack">${room}${lines}</div></details><div class="actions">${remove}</div></li>`;
  }).join("");
  const options = (chosen: string | null | undefined, none: LineKey) => `<option value="">${t(page, none)}</option>` +
    a.presets.map((p) => `<option value="${esc(presetId(p))}"${presetId(p) === chosen ? " selected" : ""}>${esc(presetName(p))}</option>`).join("");
  // The model is typed, so the efforts an engine listed for any of its models are offered under that engine's name, and
  // any other name may be typed for the engine to judge (EN25).
  const efforts = listed.filter((l) => (ENGINES as readonly string[]).includes(l.engine))
    .map((l) => `<option value="${esc(l.effort)}">${t(page, ENGINE_NAMES[l.engine as Engine])}: ${esc(l.effort)}</option>`).join("");
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
  const models = unique([...a.presets.flatMap(modelsOf), ...a.prices.map((p) => p.model)]).map((m) => `<option value="${esc(m)}">`).join("");
  const providers = unique([...a.presets.map((p) => p.provider), ...Object.keys(KEY_ENDPOINTS)]).map((m) => `<option value="${esc(m)}">`).join("");
  const plain = (id: string) => `<input id="${id}" ${typedAttrs} name="${id}" value="">`;
  const add = `<details class="fold set-add"${v.presetDraft?.action === "/presets/add" ? " open" : ""}><summary>${t(page, "presetAddHeading")}</summary><form method="post" action="/presets/add">${hidden}<div class="fields c2">` +
    formField("engine", t(page, "presetEngine"), `<select id="engine" name="engine">${ENGINES.map((e) => `<option value="${esc(e)}">${t(page, ENGINE_NAMES[e])}</option>`).join("")}</select>`) +
    `<div class="field"><span class="k">${t(page, "presetPays")}</span>${seg("pays", [["plan", pays("plan")], ["key", pays("key")]], "plan", t(page, "presetPays"))}</div>` +
    formField("model", t(page, "presetModel"), `<input id="model" list="model-choices" ${typedAttrs} name="model" value="">`) +
    formField("provider", t(page, "presetProvider"), `<input id="provider" list="provider-choices" ${typedAttrs} name="provider" value="">`) +
    formField("effort", t(page, "presetEffort"), `<input id="effort" list="effort-choices" ${typedAttrs} name="effort" value=""><datalist id="effort-choices">${efforts}</datalist>`) +
    // The model and provider suggestions follow the efforts': the efforts are the first list a page offers.
    `<datalist id="model-choices">${models}</datalist><datalist id="provider-choices">${providers}</datalist>` +
    formField("key", t(page, "presetKey"), plain("key"), t(page, "presetKeyAbout")) +
    formField("description", t(page, "presetDescription"), `<input id="description" name="description" value="">`) +
    formField("models", t(page, "presetModels"), plain("models"), t(page, "presetModelsAbout")) +
    formField("room", t(page, "presetRoom"), numberInput(page, "room", "room", "", "unitTokens", { min: 1 }), roomAbout) +
    `<div class="field"><label><input type="checkbox" name="images" value="yes"> ${t(page, "presetSeesImages")}</label></div></div>` +
    `<div class="fields c3">` + (["background", "notice", "hold"] as const).map((k) => formField(k, t(page, PLAN_LINE_LABELS[k]), numberInput(page, k, k, "", "unitPlanPercent", { min: 1, max: 100 }))).join("") +
    `</div><p class="hint">${t(page, "presetLinesAbout")}</p>${saveRow(page, "/presets/add", "setups", "presetAdd")}</form></details>`;
  const setups = `<p class="hint">${t(page, "presetsAbout")}</p><ul class="cards set-cards">${presets}</ul>${add}`;

  const household = `<div class="card set-household"><h3>${t(page, "householdHeading")}</h3><p class="hint">${t(page, "householdAbout")}</p><form method="post" action="/presets/household">${hidden}` +
    `<select aria-label="${t(page, "householdHeading")}" name="preset">${options(a.household, "noneSet")}</select>${saveRow(page, "/presets/household", "people", "settingsSave", true)}</form></div>`;
  const setupName = (id: string | undefined, none: LineKey) => {
    if (!id) return `<span class="soft">${t(page, none)}</span>`;
    const p = a.presets.find((x) => presetId(x) === id);
    return p ? esc(presetName(p)) : esc(id);
  };
  const machineName = (id?: string) => id ? esc(machines.find((m) => m.machine === id)?.name ?? id) : `<span class="soft">${t(page, "personMachineMain")}</span>`;
  // The settings hold only what is set for a person, by their id; the list of people is the store's.
  // A press on one of a person's forms comes back to that form open, saved or refused.
  const pressed = v.press ?? (v.presetDraft ? { action: v.presetDraft.action, person: v.presetDraft.fields.person } : undefined);
  const draftPerson = pressed && PERSON_PART[pressed.action] ? pressed.person : undefined;
  const people = list === undefined ? `<p class="note">${t(page, "storeUnreadable")}</p>` : `<ul class="cards wide set-people">` + list.map((person) => {
    const id = String(person.id);
    const s = Object.hasOwn(a.people, id) ? a.people[id]! : {};
    const own = s.preset === undefined ? undefined : a.presets.find((p) => presetId(p) === s.preset);
    const choices = own ? modelsOf(own) : [];
    const types = LINE_TYPES.map(([key, label]) => `<label><input type="checkbox" name="important" value="${esc(key)}"${person.important.includes(key) ? " checked" : ""}> ${t(page, label)}</label>`).join("");
    // A person whose vault has not joined the shared notes yet: why, until a later try joins it (SZ20).
    const join = person.zone_join ? `<p class="note">${esc(person.zone_join)}</p>` : "";
    const facts = `<dl class="kv">` + ([
      ["personDefault", setupName(s.preset, "personHousehold")],
      ["personModel", s.model ? `<span class="mono">${esc(s.model)}</span>` : `<span class="soft">${t(page, "personModelSetup")}</span>`],
      ["personMachine", machineName(s.machine)],
      ["personFallback", setupName(s.fallback, "noneSet")],
      ["personQuietName", person.quiet ? esc(person.quiet) : `<span class="soft">${t(page, "personQuietNone")}</span>`],
    ] as [LineKey, string][]).map(([k, value]) => `<div><dt>${t(page, k)}</dt><dd>${value}</dd></div>`).join("") + `</dl>`;
    const known = machines.some((m) => m.machine === s.machine);
    const machineOptions = `<option value="">${t(page, "personMachineMain")}</option>` + machines.map((m) => `<option value="${esc(m.machine)}"${m.machine === s.machine ? " selected" : ""}>${esc(m.name)}</option>`).join("") +
      (s.machine && !known ? `<option value="${esc(s.machine)}" selected>${esc(s.machine)}</option>` : "");
    const setup = `<form method="post" action="/presets/person">${hidden}<input type="hidden" name="person" value="${esc(id)}"><div class="fields c2">` +
      formField(`preset-${id}`, t(page, "personDefault"), `<select id="preset-${id}" name="preset">${options(s.preset, "personHousehold")}</select>`) +
      formField(`model-${id}`, t(page, "personModel"), `<select id="model-${id}" name="model"><option value="">${t(page, "personModelSetup")}</option>${choices.map((m) => `<option value="${esc(m)}"${m === s.model ? " selected" : ""}>${esc(m)}</option>`).join("")}</select>`) +
      formField(`machine-${id}`, t(page, "personMachine"), `<select id="machine-${id}" name="machine">${machineOptions}</select>`) +
      // The setup this person's chats run on while their plan is used up; none is off (EN32).
      formField(`fallback-${id}`, t(page, "personFallback"), `<select id="fallback-${id}" name="fallback">${options(s.fallback, "noneSet")}</select>`) +
      `</div>${saveRow(page, "/presets/person", `person-${id}`, "settingsSave", true)}</form>`;
    // Their default council, named councils and default seats (CO07 CO09).
    const councils = councilsForm(page, a, id, hidden, machines.map((m) => m.name));
    const quiet = `<form method="post" action="/people/quiet"><input type="hidden" name="person" value="${esc(id)}">` +
      formField(`quiet-${id}`, t(page, "personQuietName"), `<input id="quiet-${id}" ${typedAttrs} placeholder="${t(page, "personQuietPlaceholder", { example: QUIET_EXAMPLE })}" name="quiet" value="${esc(person.quiet ?? "")}">`, t(page, "personQuiet", { example: QUIET_EXAMPLE })) +
      // The line types are many: folded, with how many reach this person during quiet hours on the fold, which names them.
      `<details class="fold set-types"><summary>${t(page, person.important.length === 1 ? "personImportantSummaryOne" : "personImportantSummary", { count: person.important.length })}</summary>` +
      `<fieldset class="set-checks" aria-label="${t(page, "personImportant")}"><div class="checks">${types}</div></fieldset></details>` +
      `<h4>${t(page, "personLimitsName")}</h4><p class="hint">${t(page, "personLimitsAbout")}</p><div class="fields c2 set-limits">` +
      LIMITS.map(([name, label]) => formField(`${name}-${id}`, t(page, label), numberInput(page, `${name}-${id}`, name, (person as unknown as Record<string, number>)[name] ?? "", "unitSeconds", { min: 1, max: 86_400 }))).join("") +
      `</div>${saveRow(page, "/people/quiet", `person-${id}`, "settingsSave", true)}</form>`;
    const part = (key: LineKey, inner: string, open = false) => `<details class="fold set-part"${open ? " open" : ""}><summary>${t(page, key)}</summary>${inner}</details>`;
    const mine = draftPerson === id;
    // Their name, changed everywhere the Hub wrote it by one press (BD60).
    const rename = `<form method="post" action="/people/name"><input type="hidden" name="person" value="${esc(id)}">` +
      formField(`name-${id}`, t(page, "personNameLabel"), `<div class="row"><input id="name-${id}" class="short" autocomplete="off" spellcheck="false" name="name" value="${esc(person.name)}"><button type="submit" formaction="/people/name#person-${esc(id)}">${t(page, "personRename")}</button></div>`) + `</form>`;
    return `<li class="set-card" id="person-${esc(id)}"><div class="card-head"><h3>${esc(person.name)}</h3>${person.server_name ? `<span class="meta">${t(page, "discordServerName", { server: person.server_name })}</span>` : ""}</div>${join}${facts}${rename}` +
      part("personPartSetup", setup, mine && pressed?.action === "/presets/person") + part("councilsHeading", councils, mine && pressed?.action === "/presets/councils") + part("personPartQuiet", quiet, mine && pressed?.action === "/people/quiet") + `</li>`;
  }).join("") + `</ul>`;
  return { setups, people: household + people, ...loginsAndPrices(page, a, hidden, list ?? [], machines, v.presetDraft) };
}

const PLAN_LINE_LABELS = { background: "planLineBackground", notice: "planLineNotice", hold: "planLineHold" } as const;

/** Page 208's plan logins and prices, each set here (LG02 LG10 LG22 X16), and the people's tools. */
function loginsAndPrices(page: Page, a: Agents, hidden: string, people: PersonRow[], machines: { machine: string; name: string }[], draft?: PresetDraft): { logins: string; tools: string } {
  // An add form a refused add came from is drawn open; a refused remove posts to the same place and leaves it shut.
  const adding = (action: string) => draft?.action === action && draft.fields.remove !== "yes";
  const addFold = (summary: LineKey, action: string, form: string) => `<details class="fold set-add"${adding(action) ? " open" : ""}><summary>${t(page, summary)}</summary>${form}</details>`;
  const who = (person?: string) => (person ? esc(people.find((p) => String(p.id) === person)?.name ?? person) : t(page, "loginEveryone"));
  const remove = (action: string, sentence: string, fields: { [field: string]: string }) => confirm(t(page, "settingRemove"), sentence, `<form method="post" action="${action}">${hidden}<input type="hidden" name="remove" value="yes">` +
    Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join("") + `<button type="submit" formaction="${action}#logins">${t(page, "settingRemove")}</button></form>`);
  const logins = a.logins.map((l) => `<li class="set-row"><span>${t(page, "loginEntry", { engine: t(page, ENGINE_NAMES[l.engine]), person: who(l.person), machines: l.machines?.join(", ") || t(page, "loginEveryMachine") })}</span>` +
    remove("/presets/login", t(page, "confirmRemoveLogin"), { engine: l.engine, person: l.person ?? "", machines: "" }) + `</li>`).join("");
  // A login's machines are matched by the machine's id, so the hint lists ids, which a rename does not change.
  const machineNames = machines.map((m) => m.machine).join(", ");
  const addLogin = addFold("settingsAddLogin", "/presets/login", `<form method="post" action="/presets/login">${hidden}<div class="fields c3">` +
    formField("login-engine", t(page, "presetEngine"), `<select id="login-engine" name="engine">${(["claude-code", "codex"] as const).map((e) => `<option value="${e}">${t(page, ENGINE_NAMES[e])}</option>`).join("")}</select>`) +
    formField("login-person", t(page, "loginPerson"), `<select id="login-person" name="person"><option value="">${t(page, "loginEveryone")}</option>${people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>`) +
    formField("login-machines", t(page, "loginMachines"), `<input id="login-machines" ${typedAttrs} name="machines" value="">`, machineNames ? t(page, "loginMachinesHint", { machines: machineNames }) : "") +
    `</div>${saveRow(page, "/presets/login", "logins", "presetAdd")}</form>`);
  // A price reads as money and its date as the Board's other dates do; the form still posts the date as stored.
  const money = (n: number) => Number.isInteger(n) ? String(n) : n.toFixed(Math.max(2, (String(n).split(".")[1] ?? "").length));
  const day = (from: string) => { const d = new Date(`${from}T00:00:00Z`); return Number.isNaN(d.getTime()) ? from : new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" }).format(d); };
  const prices = a.prices.map((p) => `<li class="set-row"><span>${p.cached === undefined ? t(page, "priceEntry", { model: p.model, input: money(p.input), output: money(p.output), from: day(p.from) })
    : t(page, "priceCachedEntry", { model: p.model, input: money(p.input), output: money(p.output), cached: money(p.cached), from: day(p.from) })}</span>` +
    remove("/presets/price", t(page, "confirmRemovePrice", { model: p.model, from: day(p.from) }), { model: p.model, from: p.from, input: "", output: "" }) + `</li>`).join("");
  const models = [...new Set([...a.presets.flatMap(modelsOf), ...a.prices.map((p) => p.model)])].map((m) => `<option value="${esc(m)}">`).join("");
  const dollars = (k: string) => `<input id="price-${k}" type="number" inputmode="decimal" min="0" step="any" name="${k}" value="">`;
  const addPrice = addFold("settingsAddPrice", "/presets/price", `<form method="post" action="/presets/price">${hidden}<div class="fields c2">` +
    formField("price-model", t(page, "presetModel"), `<input id="price-model" list="price-models" ${typedAttrs} name="model" value=""><datalist id="price-models">${models}</datalist>`) +
    formField("price-from", t(page, "priceFrom"), `<input id="price-from" type="date" name="from" value="">`) +
    (["input", "output", "cached"] as const).map((k) => formField(`price-${k}`, t(page, PRICE_LABELS[k]), dollars(k))).join("") +
    `</div>${saveRow(page, "/presets/price", "logins", "presetAdd")}</form>`);
  const logins_ = `<h3 class="set-sub">${t(page, "loginsHeading")}</h3><p class="hint">${t(page, "loginsAbout")}</p>${logins ? `<ul class="rows set-list">${logins}</ul>` : ""}${addLogin}` +
    `<h3 class="set-sub">${t(page, "pricesHeading")}</h3><p class="hint">${t(page, "pricesAbout")}</p>${prices ? `<ul class="rows set-list">${prices}</ul>` : ""}${addPrice}`;
  return { logins: logins_, tools: toolSettings(page, a, hidden, people, draft?.action === "/presets/tool" && draft.fields.remove !== "yes", Boolean(draft?.action === "/presets/tool" && (draft.fields.clientId || draft.fields.scopes))) };
}

const PRICE_LABELS = { model: "presetModel", input: "priceInput", output: "priceOutput", cached: "priceCached", from: "priceFrom" } as const;

/** One chat as its Board page shows it: its own progress choices (PC20) and Stop for its running turn (PC30). */
export interface ChatView { id: number; name: string; while_working: string | null; after_answer: string | null; detail: string | null; running: boolean; notice?: Line; before?: string; after?: string; downloads?: Download[];
  /** The presses beside its name after Stop: Resume, Reopen or Restart, as its state offers them. */ head?: string }

/** What each choice of a chat's own does, in the words of the choices its select shows. */
const CHAT_CHOICE_ABOUT = { whileWorking: "chatWhileWorkingAbout", afterAnswer: "chatAfterAnswerAbout", detail: "chatDetailAbout" } as const;

/** Each choice's name as a person reads it (PC10 PC12 PC17). */
const CHOICE_NAMES: Record<string, LineKey> = {
  card: "choiceCard", reaction: "choiceReaction", keep: "choiceKeep", line: "choiceLine", remove: "choiceRemove",
  off: "choiceOff", actions: "choiceActions", full: "choiceFull", trail: "choiceTrail", everything: "choiceEverything",
};

/** The notices of a press on a chat's page that say it did not happen: they stay until the page is read again. */
const CHAT_REFUSALS: LineKey[] = ["settingsBad", "lineSetupChangeRefused", "chatNotArchived", "chatNotOpen", "chatNotGone", "jobStopNotSent", "storeUnreadable"];
const saysLine = (notice: string, key: LineKey) => new RegExp(`^${line(key).replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[\\s\\S]*")}$`).test(notice);

/**
 * A chat's page: beside its name its state, Stop while a turn runs (PC30) and Restart (BD59); then what needs a person,
 * an index of its cards, its history on the left and, on the right, its setup, its Agent card, its own choice for While it works, After the answer and Detail, or
 * the default (PC20), its setup forms, its tools, slowest answers and downloads. The parts come from chats.ts, marked
 * where each goes.
 */
export function chatPage(page: Page, c: ChatView, s: Settings): string {
  if (c.notice !== undefined) toast(page, esc(c.notice), CHAT_REFUSALS.some((k) => saysLine(c.notice!, k)));
  const select = (key: "whileWorking" | "afterAnswer" | "detail", column: "while_working" | "after_answer" | "detail", choices: readonly string[]) =>
    field(key, t(page, SETTINGS[key].label), `<select id="${key}" name="${key}">` +
      `<option value="">${t(page, "chatFollowDefault", { value: line(CHOICE_NAMES[String(s[key])]!) })}</option>` +
      choices.map((v) => `<option value="${esc(v)}"${c[column] === v ? " selected" : ""}>${t(page, CHOICE_NAMES[v]!)}</option>`).join("") + `</select>`, t(page, CHAT_CHOICE_ABOUT[key]));
  const form = card(`<h2>${t(page, "chatProgressHeading")}</h2><p class="hint">${t(page, "chatProgressAbout")}</p><form method="post" action="/chats/${c.id}/progress#progress">` +
    select("whileWorking", "while_working", WHILE_WORKING) + select("afterAnswer", "after_answer", AFTER_ANSWER) + select("detail", "detail", DETAILS) +
    `<div class="row"><button type="submit" class="pri">${t(page, "settingsSave")}</button></div></form>`, "chat-progress", "progress");
  // Stop and Restart are emergency buttons: one press each, beside the state, Restart set apart from Stop (BD59). Stop
  // shows exactly while a turn runs; with none, nothing is said, as the state beside it already says so.
  const now = (c.running ? `<form method="post" action="/chats/${c.id}/stop"><button type="submit">${t(page, "chatStop")}</button></form>` : "") + (c.head ?? "");
  page.aside = (page.aside ?? "") + (now ? `<div class="chat-now">${now}</div>` : "");
  const [needs, beforeTools = ""] = (c.before ?? "").includes(CHAT_NEEDS) ? (c.before ?? "").split(CHAT_NEEDS) : ["", c.before ?? ""];
  const [setup, rest = ""] = beforeTools.split(CHAT_TOOLS);
  const [tools, agent = ""] = rest.split(CHAT_ACTIONS);
  const [history, slow = ""] = (c.after ?? "").split(CHAT_SLOW);
  const top = setup!.includes(CHAT_SLOT) ? setup!.replace(CHAT_SLOT, () => agent + form) : agent + form + setup;
  // Downloads show only while one is still being tried (VN35).
  const side = top + (tools!.trim() ? card(tools!, "chat-tools") : "") + slow + (c.downloads?.length ? downloadsSection(page, c.downloads) : "");
  // The page's index: its cards are long, and on a phone they follow the whole history.
  const index = toc(page, [...(agent.includes(`id="agent"`) ? [["agent", t(page, "chatKeptLabel")] as [string, string]] : []),
    ["setup", t(page, "chatTocSetup")], ["progress", t(page, "chatViewSettingsHeading")], ["history", t(page, "chatTocHistory")]]);
  // What needs a person leads the page, above both columns, so a phone shows it before the history.
  return layoutNamed(page, c.name, `${needs ? `<div class="area-chats chat-needs-top">${needs}</div>` : ""}<div class="area-chats chat-index">${index}</div><div class="two area-chats chat-page"><div class="chat-main">${history}</div><div class="chat-side">${side}</div></div>`);
}

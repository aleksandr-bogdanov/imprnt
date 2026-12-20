import { FIX_KINDS } from "../repair/fix.ts";
import { atLeast } from "../log.ts";
import { AFTER_ANSWER, DETAILS, SETTINGS, WHILE_WORKING, type Level, type Settings } from "../settings/settings.ts";
import { SEEN_KINDS, type HistoryEntry, type MachineHealth, type Said, type Warning } from "../store/store.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { downloadsSection, type Download } from "../voice/board.ts";
import { card, controlHtml, esc, field, fold, kv, lab, layout, layoutNamed, meter, s, section, t, time, toast, type Page } from "./html.ts";
import { CHAT_ACTIONS, CHAT_NEEDS, CHAT_SLOT, CHAT_SLOW, CHAT_TOOLS } from "./chats.ts";
import { said } from "../text/said.ts";
import { ONLY_ON_THE_PAGE, link, ln, press, sd } from "./api/parts.ts";
import type { Control, Item as ItemView, Warning as WarningView } from "./api/types.ts";
import { pill, toc } from "./html.ts";
import { navOf } from "./html.ts";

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
  /** The questions that wait for a person's Yes or No, such as Grafana's new dashboard versions (GF22). */
  asks?: string;
  /** The other questions waiting for a yes, a machine that asks to join and a new Hub version, as the summary lists them (IH22 BD50). */
  askItems?: ItemView[];
  /** Only the top of Status: nothing has been read yet that the rest could show, and a press reads nothing (BD17). */
  topOnly?: boolean;
  /** The chats with a cut-off turn's question waiting for its person (CT20). */
  cutOff?: { id: number; name: string }[];
  /** Each machine's Send again after, in seconds (CT02). */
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

/** What happened to a warning, by the history line's key. */
const HISTORY_EVENTS: Partial<Record<LineKey, "raised" | "seen" | "cleared">> = { historyRaised: "raised", historyGone: "cleared", historySeen: "seen" };

/**
 * A history line as Status lists it, on the page and in the API alike (BD25): a line about a warning names what
 * happened to it, then the warning by its title and state as its card names it; any other line is its whole line.
 * `whole` is the line as stored, uncounted, for a tooltip.
 */
export function historyRowOf(page: Page, w: Said): { event?: "raised" | "seen" | "cleared"; kind?: string; title: string; value?: string; whole: string } {
  const shown = historyWords(w);
  const whole = said(shown);
  const event = HISTORY_EVENTS[w.key];
  const inner = w.slots?.what;
  if (!event || typeof inner !== "object") return { title: sd(page, shown), whole };
  const what = warningWhat(inner);
  const names = WARNING_NAMES[what.key];
  const slots = what.slots ? { slots: what.slots } : {};
  return {
    event, kind: ln(page, HISTORY_KINDS[w.key]!), whole,
    ...(names ? { title: capital(sd(page, { key: names[0], ...slots })), value: sd(page, { key: names[1], ...slots }) } : { title: sd(page, historyWords(inner)) }),
  };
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

/**
 * A warning named by its thing and where it is, then its state in a few words, made from the slots of its stored line
 * (BD21): the stored line's key picks the pair. A warning whose line has none is named by its whole line.
 */
const WARNING_NAMES: Partial<Record<LineKey, [LineKey, LineKey]>> = {
  strangerWhat: ["strangerTitle", "strangerValue"], slotsAboveWhat: ["slotsAboveTitle", "slotsAboveValue"], engineMissingWhat: ["engineMissingTitle", "engineMissingValue"],
  twiceWhat: ["twiceTitle", "twiceValue"], loginBrokenWhat: ["loginBrokenTitle", "loginBrokenValue"], backupActionFailed: ["backupFailedTitle", "backupFailedValue"],
  statusBackupFailedOnce: ["backupFailedTitle", "backupFailedOnceValue"], lostWhat: ["lostTitle", "lostValue"], syncFailedWhat: ["syncFailedTitle", "syncFailedValue"],
  harvestFailedWarning: ["harvestFailedTitle", "harvestFailedValue"], harvestBehindWarning: ["harvestFailedTitle", "harvestBehindValue"],
  harvestBehindWhy: ["harvestFailedTitle", "harvestBehindValue"], lateWhat: ["lateTitle", "lateValue"],
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The step a person takes that no press of the card does, where the todo also names a press. */
const STEPS: Partial<Record<string, LineKey>> = { stranger: "strangerStep", "lost-message": "lostStep" };

/** What a warning's presses need beyond the warning: the settings version Use saves from, and each failed backup's Retry. */
export interface WarningContext { settingsVersion?: string; retries?: StatusData["retries"]; maxWorking?: StatusData["maxWorking"] }

/** The warnings Status shows: a machine's number already at what fits has nothing left to Use (SL12). */
export const shownOnStatus = (list: Warning[], d: WarningContext) =>
  list.filter((w) => !(w.kind === "slots-above" && d.maxWorking?.[w.machine] !== undefined && d.maxWorking[w.machine]! <= Number(w.what.slots?.fits)));

/**
 * A warning with the presses its card offers, in the card's order, and its group (BD45 BD62). The page and the API both
 * draw it from here, so they cannot offer different presses. `onPage`: a Retry whose answer only the Backup page can
 * show is a press there; a program gets a link to the Backup page instead (MA15).
 */
export function warningOf(page: Page, d: WarningContext, w: Warning, onPage = false): WarningView {
  const subject = subjectOf(w);
  const controls: Control[] = [];
  // A machine set above its recommended number has Use beside its warning (SL12), answered here on Status.
  if (w.kind === "slots-above") {
    const fits = Number(w.what.slots?.fits);
    controls.push(press("use", ln(page, "buttonUseSlots", { fits }), "/machines/slots-use", { machine: w.machine, fits, version: d.settingsVersion ?? "", from: "status" }));
  }
  // A failed backup action has the Retry the Backup page has, naming the same failure (BK21).
  const r = w.kind === "backup-failed" ? d.retries?.[w.key] : undefined;
  if (r && !onPage && ONLY_ON_THE_PAGE.has(r.work)) controls.push(link("retry", ln(page, "backupRetry"), "/backup", true));
  else if (r) controls.push(press("retry", ln(page, "backupRetry"), "/backup/retry", { machine: r.machine, work: r.work, attempt: r.attempt }, "default", { timeout: 35 * 60 }));
  else if (w.kind === "backup-failed") controls.push(link("open", ln(page, "buttonOpen"), "/backup", true));
  // A plan's broken login has its Log in here, for the machine and login it names (LG03 LG11).
  const [provider, login, on] = w.kind === "login-broken" ? (() => { const p = subject.split("/"); return [p.slice(0, -2).join("/"), p.at(-2) ?? "", p.at(-1) ?? ""]; })() : ["", "", ""];
  const logIn = !!provider && !provider.startsWith("key:") && !!login && !!on;
  if (logIn) controls.push(press("login", ln(page, "buttonLogIn"), `/providers/${provider}/login`, { machine: on, login }));
  // A council stuck closing has Finish from saved answers, the council named by its key (CO39).
  if (w.kind === "council-stuck") controls.push(press("finish", ln(page, "buttonFinish"), `/councils/${w.key.slice(w.key.lastIndexOf(":") + 1)}/finish`));
  // A failed harvest has Try again beside its error (HV22 HV36).
  if (w.kind === "harvest-failed") controls.push(press("again", ln(page, "buttonTryAgain"), `/chats/${subject}/harvest-again`));
  // What code cannot repair for certain offers Fix with an agent (SR20).
  if (FIX_KINDS.has(w.kind)) controls.push(press("fix", ln(page, "buttonFixWithAgent"), "/fix", { key: w.key }));
  if (w.kind === "grafana-no-docker") controls.push(press("install", ln(page, "buttonInstall"), "/grafana/docker"));
  // A place a todo names opens from the card: a secret not set at its row in Keys and logins, or a person's tool on their
  // page; a missing program at its setups in Agents; a chat behind on its harvest at its Harvest card, which a program
  // draws itself.
  const tool = subject.match(/^tool-(?:keys|logins)\/(\d+)\//);
  const there = w.kind === "secret-not-set" ? (tool ? `/settings/people/${tool[1]}#tools` : `/settings/keys#secret-${subject.replace(/[^a-zA-Z0-9-]/g, "-")}`)
    : w.kind === "engine-missing" ? `/settings/agents#engine-${subject.split("/").at(-1) ?? ""}` : "";
  if (there) controls.push(link("open", ln(page, "buttonOpen"), there, true));
  if (w.kind === "harvest-behind" || w.kind === "harvest-failed") controls.push(link("open", ln(page, "buttonOpen"), `/chats/${subject}#harvest`, false));
  if (SEEN_KINDS.has(w.kind)) controls.push(press("seen", ln(page, "seen"), "/seen", { key: w.key }, "quiet"));
  const todo = warningTodo(w, logIn, !!r);
  const todoLine = sd(page, todo);
  const what = warningWhat(w.what);
  const whatLine = sd(page, what);
  const names = WARNING_NAMES[what.key];
  const group = controls.length ? 0 : todoLine && !INFO_TODOS.has(todo.key) ? 1 : 2;
  const step = STEPS[w.kind] ? sd(page, { key: STEPS[w.kind]!, ...(what.slots ? { slots: what.slots } : {}) }) : group === 1 ? todoLine : undefined;
  return {
    id: w.key, key: w.key, machine: w.machine, kind: w.kind, raisedAt: new Date(w.raisedAt).toISOString(), checkedAt: new Date(w.checkedAt).toISOString(),
    what: whatLine, todo: todoLine, asOf: ln(page, "checkedAsOf", { machine: w.machine, time: time(page, new Date(w.checkedAt)) }),
    facts: w.facts.map((f) => sd(page, f)),
    // A title that starts with a slot, such as a backup action's name, still starts a line with a capital.
    title: names ? capital(sd(page, { key: names[0], ...(what.slots ? { slots: what.slots } : {}) })) : whatLine,
    ...(names ? { value: sd(page, { key: names[1], ...(what.slots ? { slots: what.slots } : {}) }) } : {}),
    ...(step ? { step } : {}),
    group, controls,
  };
}

/**
 * A warning's card, drawn from the warning as the API answers it: named by its title and state, what to do, its presses,
 * and, folded, its whole line and its facts.
 */
function warningCard(page: Page, w: WarningView): string {
  // Every warning keeps the time of its own observation (X19 BD45), small, with its whole line and facts folded behind it.
  const more = [...(w.value ? [w.what] : []), ...w.facts];
  const foot = more.length
    ? `<details class="more st-facts"><summary><span class="st-asof">${esc(w.asOf)}</span> <span class="st-open">${t(page, "details")}</span></summary><ul>${more.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></details>`
    : `<p class="st-asof">${esc(w.asOf)}</p>`;
  const actions = w.controls.map(controlHtml).join("");
  const head = w.value ? `${esc(w.title)}: <span class="st-value">${esc(w.value)}</span>` : esc(w.title);
  return `<li><h3>${head}</h3><p class="st-todo">${esc(w.todo)}</p>${actions ? `<div class="actions">${actions}</div>` : ""}${foot}</li>`;
}

/** A question waiting for a yes, as a card beside the warnings: its line and its presses. */
const askCard = (a: ItemView) => `<li><h3>${esc(a.title)}</h3><div class="actions">${a.controls.map(controlHtml).join("")}</div></li>`;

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
  const slug = esc(r.machine.replace(/[^A-Za-z0-9_-]/g, "-"));
  const state = old ? "bad" : touch ? "ok" : "idle";
  const offline = touch ? "" : ` ${pill(t(page, "statusOffline"))}`;
  return `<article class="card st-mach" id="mach-${slug}"><h3>${stateDot(state)}<a href="/settings/machines#machine-${esc(r.machine)}">${esc(r.machine)}</a>${offline}</h3>${kv(rows)}</article>`;
}

function historyList(page: Page, d: StatusData, unread: string): string {
  if (d.history === undefined) return unread;
  // Identical lines of the same minute are one row with their count.
  const rows: { at: string; what: Said; words: string; n: number }[] = [];
  for (const h of d.history.filter((x) => atLeast(x.level, d.logLevel))) {
    const at = time(page, h.at);
    const words = said(historyWords(h.what));
    const last = rows.at(-1);
    if (last && last.at === at && last.words === words) last.n++;
    else rows.push({ at, what: h.what, words, n: 1 });
  }
  if (!rows.length) return `<p class="empty">${t(page, "noHistory")}</p>`;
  // What happened to a warning leads its line in a small bold word, so a raised one and a cleared one tell apart at a
  // glance; the warning follows by its title and state, its whole line in the tooltip.
  const words = (w: Said) => {
    const h = historyRowOf(page, w);
    return `<span title="${esc(h.whole)}">${h.kind ? `<b class="st-kind">${esc(h.kind)}</b> ` : ""}${esc(h.title)}${h.value ? `: ${esc(h.value)}` : ""}</span>`;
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
  const list = shownOnStatus(d.warnings ?? [], d);
  const asks = (d.askItems ?? []).map(askCard).join("") + (d.asks ?? "");
  // The warnings with a press first, then those with a step for a person, in their order (a stranger's stays first,
  // MS02); the ones that only inform fold under them.
  const cards = list.map((w) => warningOf(page, d, w, true));
  const act = cards.filter((c) => c.group < 2).sort((a, b) => a.group - b.group).map((c) => warningCard(page, c)).join("");
  const info = cards.filter((c) => c.group === 2).map((c) => warningCard(page, c));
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

  // Each chat's cost over the spend period, from what its turns recorded (BD58), folded below the machines.
  const total = costTotal(page, d);
  const costs = section("costs", t(page, "costHeading", { period: d.period ?? "" }), costList(page, d, unread), { open: d.costs === undefined, ...(total ? { meta: total } : {}) });

  // Grafana's charts follow everything the page says in words (GF09); the gap count sits in the footer.
  const charts = page.charts ?? "";
  page.charts = undefined;
  const body = failed +
    lab(t(page, "warningsHeading"), list.length ? pill(String(list.length), "bad") : "") + warnings +
    lab(t(page, "statusCutOffHeading")) + cut +
    lab(t(page, "providersHeading")) + (d.providers ?? unread) +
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
/** One chat as its Board page shows it: its own progress choices (PC20) and Stop for its running turn (PC30). */
export interface ChatView { id: number; name: string; while_working: string | null; after_answer: string | null; detail: string | null; running: boolean; notice?: Line; before?: string; after?: string; downloads?: Download[];
  /** The presses beside its name after Stop: Resume, Reopen or Restart, as its state offers them. */ head?: string }

/** What each choice of a chat's own does, in the words of the choices its select shows. */
const CHAT_CHOICE_ABOUT = { whileWorking: "chatWhileWorkingAbout", afterAnswer: "chatAfterAnswerAbout", detail: "chatDetailAbout" } as const;

/** Each choice's name as a person reads it (PC10 PC12 PC17). */
export const CHOICE_NAMES: Record<string, LineKey> = {
  card: "choiceCard", reaction: "choiceReaction", keep: "choiceKeep", line: "choiceLine", remove: "choiceRemove",
  off: "choiceOff", actions: "choiceActions", full: "choiceFull", trail: "choiceTrail", everything: "choiceEverything",
};

/** The notices of a press on a chat's page that say it did not happen: they stay until the page is read again. */
const CHAT_REFUSALS: LineKey[] = ["settingsBad", "lineSetupChangeRefused", "chatNotArchived", "chatNotOpen", "chatNotGone", "jobStopNotSent", "storeUnreadable"];
export const saysLine = (notice: string, key: LineKey) => new RegExp(`^${line(key).replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[\\s\\S]*")}$`).test(notice);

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

export { CHAT_CHOICE_ABOUT, CHAT_REFUSALS, CHECK_REFRESH, DONE_NOTICES, HISTORY_KINDS, HOT, NEARLY_FULL, costTotal, historyWords };

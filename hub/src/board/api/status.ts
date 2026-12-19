import type { SQL } from "bun";
import type { Agents } from "../../engines/presets.ts";
import { atLeast } from "../../log.ts";
import { providersOf } from "../../logins/board.ts";
import { FIX_KINDS } from "../../repair/fix.ts";
import { SEEN_KINDS, type Said, type Warning as Stored } from "../../store/store.ts";
import { said } from "../../text/said.ts";
import { time, type Page } from "../html.ts";
import { CHECK_REFRESH, DONE_NOTICES, HISTORY_KINDS, HOT, INFO_TODOS, NEARLY_FULL, costTotal, historyWords, subjectOf, warningTodo, warningWhat, type StatusData } from "../pages.ts";
import { ONLY_ON_THE_PAGE, link, ln, noticeOf, plain, press, sd, when } from "./kit.ts";
import type { Control, Item, StatusView, Warning } from "./types.ts";

// Status as data (BD15 BD16 BD17): the same StatusData the page draws, with the same decisions the page makes about
// which presses a warning offers and how its lines are worded. The two-way test holds them equal to the page (BD62).

/** What a warning's presses need beyond the warning: the settings version Use saves from, and each failed backup's Retry. */
export interface WarningContext { settingsVersion?: string; retries?: StatusData["retries"]; maxWorking?: StatusData["maxWorking"] }

/** A Grafana question waiting for a yes, as the store asks it (GF22). */
export interface GrafanaAsk { uid: string; name: string; asked: string }

/** The new versions of changed dashboards asked once, read as Status reads them (GF22). */
export const grafanaAsks = async (sql: SQL): Promise<GrafanaAsk[]> =>
  await sql`select uid, name, asked from grafana_dashboards where asked is not null and asked not like 'no:%' and asked not like 'taking:%' order by uid` as GrafanaAsk[];

/** The warnings Status shows: a machine's number already at what fits has nothing left to Use (SL12). */
export const shownOnStatus = (list: Stored[], d: WarningContext) =>
  list.filter((w) => !(w.kind === "slots-above" && d.maxWorking?.[w.machine] !== undefined && d.maxWorking[w.machine]! <= Number(w.what.slots?.fits)));

/** A warning with the presses its card offers, in the card's order, and its group (BD45 BD62). */
export function warningOf(page: Page, d: WarningContext, w: Stored): Warning {
  const subject = subjectOf(w);
  const controls: Control[] = [];
  if (w.kind === "slots-above") {
    const fits = Number(w.what.slots?.fits);
    controls.push(press("use", ln(page, "buttonUseSlots", { fits }), "/machines/slots-use", { machine: w.machine, fits, version: d.settingsVersion ?? "", from: "status" }));
  }
  const r = w.kind === "backup-failed" ? d.retries?.[w.key] : undefined;
  // A Retry whose answer is a value shown once, or a sign-in to follow, opens the Backup page in the browser (MA15).
  if (r && ONLY_ON_THE_PAGE.has(r.work)) controls.push(link("retry", ln(page, "backupRetry"), "/backup", true));
  else if (r) controls.push(press("retry", ln(page, "backupRetry"), "/backup/retry", { machine: r.machine, work: r.work, attempt: r.attempt }, "default", { timeout: 35 * 60 }));
  else if (w.kind === "backup-failed") controls.push(link("open", ln(page, "buttonOpen"), "/backup", true));
  const [provider, login, on] = w.kind === "login-broken" ? (() => { const p = subject.split("/"); return [p.slice(0, -2).join("/"), p.at(-2) ?? "", p.at(-1) ?? ""]; })() : ["", "", ""];
  const logIn = !!provider && !provider.startsWith("key:") && !!login && !!on;
  if (logIn) controls.push(press("login", ln(page, "buttonLogIn"), `/providers/${provider}/login`, { machine: on, login }));
  if (w.kind === "council-stuck") controls.push(press("finish", ln(page, "buttonFinish"), `/councils/${w.key.slice(w.key.lastIndexOf(":") + 1)}/finish`));
  if (FIX_KINDS.has(w.kind)) controls.push(press("fix", ln(page, "buttonFixWithAgent"), "/fix", { key: w.key }));
  if (w.kind === "grafana-no-docker") controls.push(press("install", ln(page, "buttonInstall"), "/grafana/docker"));
  const tool = subject.match(/^tool-(?:keys|logins)\/(\d+)\//);
  const there = w.kind === "secret-not-set" ? (tool ? `/settings/people/${tool[1]}#tools` : `/settings/keys#secret-${subject.replace(/[^a-zA-Z0-9-]/g, "-")}`)
    : w.kind === "engine-missing" ? `/settings/agents#engine-${subject.split("/").at(-1) ?? ""}` : "";
  if (there) controls.push(link("open", ln(page, "buttonOpen"), there, true));
  if (SEEN_KINDS.has(w.kind)) controls.push(press("seen", ln(page, "seen"), "/seen", { key: w.key }, "quiet"));
  const todo = warningTodo(w, logIn, !!r);
  const todoLine = sd(page, todo);
  return {
    id: w.key, key: w.key, machine: w.machine, kind: w.kind, raisedAt: new Date(w.raisedAt).toISOString(), checkedAt: new Date(w.checkedAt).toISOString(),
    what: sd(page, warningWhat(w.what)), todo: todoLine, asOf: ln(page, "checkedAsOf", { machine: w.machine, time: time(page, new Date(w.checkedAt)) }),
    facts: w.facts.map((f) => sd(page, f)),
    group: controls.length ? 0 : todoLine && !INFO_TODOS.has(todo.key) ? 1 : 2,
    controls,
  };
}

/** The Grafana questions Status shows beside the warnings, with Yes and No on the version each asks about (GF22 AP07). */
export const grafanaItems = (page: Page, asks: GrafanaAsk[]): Item[] => asks.map((a) => ({
  id: `grafana:${a.uid}:${a.asked}`, title: ln(page, "grafanaNewVersion", { name: a.name }),
  controls: [
    press("yes", ln(page, "buttonYes"), "/grafana/new-version", { uid: a.uid, version: a.asked, answer: "yes" }),
    press("no", ln(page, "buttonNo"), "/grafana/new-version", { uid: a.uid, version: a.asked, answer: "no" }, "quiet"),
  ],
}));

/** A machine's card: its last report's facts, said in words beside each bar (BD45 X19). */
function machineItem(page: Page, d: StatusData, r: NonNullable<StatusData["reports"]>[number]): Item {
  const h = r.health;
  const old = d.now.getTime() - r.at.getTime() > d.freshMinutes * 60_000;
  const touch = d.inTouch?.[r.machine] ?? true;
  const share = (used: number, total: number) => total > 0 ? { meter: Math.max(0, Math.min(100, Math.round(used / total * 100))), ...(used / total * 100 >= NEARLY_FULL ? { pill: ln(page, "statusNearlyFull") } : {}) } : {};
  const notRecorded = ln(page, "notRecorded");
  return {
    id: `machine:${r.machine}`, title: r.machine, state: old ? "bad" : touch ? "ok" : "idle", ...(touch ? {} : { stateLine: ln(page, "statusOffline") }),
    facts: [
      { id: "runner", label: ln(page, "machineRunner"), value: h.runner ?? notRecorded },
      { id: "memory", label: ln(page, "machineMemory"), value: ln(page, "machineMemoryValue", { used: h.memoryUsedGb, free: h.memoryFreeGb, total: h.memoryTotalGb }), ...share(h.memoryUsedGb, h.memoryTotalGb) },
      { id: "chats", label: ln(page, "machineChats"), value: h.chatsLoaded === null ? notRecorded : String(h.chatsLoaded) },
      { id: "load", label: ln(page, "machineLoad"), value: ln(page, "machineLoadValue", { load: h.load }), hint: ln(page, "statusLoadHint") },
      { id: "disk", label: ln(page, "machineDisk"), value: ln(page, "machineDiskValue", { used: h.diskUsedGb, free: h.diskFreeGb, total: h.diskTotalGb }), ...share(h.diskUsedGb, h.diskTotalGb) },
      { id: "temperature", label: ln(page, "machineTemperature"), value: h.temperature === null ? notRecorded : ln(page, "statusTemperatureValue", { degrees: h.temperature }),
        ...(h.temperature !== null && h.temperature > HOT ? { pill: ln(page, "statusHot") } : {}) },
      { id: "report", label: ln(page, "machineLastReport"), value: ln(page, old ? "asOf" : "atTime", { time: time(page, r.at) }) },
    ],
    controls: [link("machine", r.machine, `/settings/machines#machine-${r.machine}`, true)],
  };
}

function costsOf(page: Page, d: StatusData, unread: string): NonNullable<StatusView["costs"]> {
  const title = ln(page, "costHeading", { period: d.period ?? "" });
  if (d.costs === undefined) return { title, unread, priced: [] };
  if (!d.costs.length) return { title, empty: ln(page, "noChats"), priced: [] };
  const words = (c: (typeof d.costs)[number]) => c.sum !== null && c.sum > 0 && c.sum < 0.005 ? ln(page, c.plan ? "statusCostUnderCentApi" : "statusCostUnderCent") : plain(c.words);
  const item = (c: (typeof d.costs)[number]): Item => ({ id: `cost:${c.id}`, title: ln(page, "costOfChat", { chat: c.chat, cost: words(c) }), controls: [] });
  const priced = d.costs.filter((c) => c.sum !== null).sort((a, b) => b.sum! - a.sum!);
  const none = d.costs.filter((c) => c.sum === null);
  const total = costTotal(page, d);
  return {
    title, ...(total ? { total: plain(total) } : {}), ...(d.costs.some((c) => c.plan) ? { about: ln(page, "statusCostAbout") } : {}),
    priced: priced.map(item),
    ...(none.length ? { none: { title: ln(page, none.length === 1 ? "statusCostMoreNoneOne" : "statusCostMoreNone", { n: none.length }), items: none.map(item) } } : {}),
  };
}

function historyOf(page: Page, d: StatusData, unread: string): NonNullable<StatusView["history"]> {
  if (d.history === undefined) return { unread, rows: [] };
  const rows: { id: number; at: Date; time: string; what: Said; words: string; n: number }[] = [];
  for (const h of (d.history as (typeof d.history[number] & { id: number })[]).filter((x) => atLeast(x.level, d.logLevel))) {
    const what = historyWords(h.what);
    const at = time(page, h.at);
    // Lines are grouped by their words uncounted; each line shown counts its gaps once below, as the page's do (X03).
    const words = said(what);
    const last = rows.at(-1);
    if (last && last.time === at && last.words === words) last.n++;
    else rows.push({ id: h.id, at: h.at, time: at, what, words, n: 1 });
  }
  if (!rows.length) return { empty: ln(page, "noHistory"), rows: [] };
  return {
    rows: rows.map((r) => {
      const kind = HISTORY_KINDS[r.what.key];
      const inner = r.what.slots?.what;
      const led = kind && typeof inner === "object";
      return { id: `history:${r.id}`, at: r.at.toISOString(), time: r.time, ...(led ? { kind: ln(page, kind) } : {}), words: led ? sd(page, inner) : sd(page, r.what),
        ...(r.n > 1 ? { times: ln(page, "statusHistoryTimes", { n: r.n }) } : {}) };
    }),
    ...(d.historyNext ? { older: d.historyNext } : {}),
  };
}

/** Status as data, from what the page is drawn from; `asks` are the Grafana questions the page shows. */
export function statusView(page: Page, d: StatusData, agents: Agents, asks: GrafanaAsk[]): StatusView {
  const checked = d.lastChecked ? when(page, d.lastChecked) : null;
  const top: StatusView = {
    type: "status", path: "/", title: ln(page, "navStatus"), zoneLine: ln(page, "timesAre", { zone: page.zone }),
    ...(d.running ? { refresh: CHECK_REFRESH } : {}),
    ...(d.notice !== undefined ? { notice: noticeOf(d.notice, !d.done && !DONE_NOTICES.has(d.notice)) } : {}),
    complete: !d.warningsUnread,
    checked, checkedLine: checked ? ln(page, "checked", { time: checked.line }) : ln(page, "neverChecked"), running: d.running,
    ...(!d.running && d.failed ? { failed: ln(page, "checkDidNotFinish") } : {}),
    ...(d.pressed ? { pressedLine: ln(page, "checkPressed") } : {}),
    controls: [press("check", ln(page, "checkAgain"), "/check", {}, "primary", { timeout: 10, ...(d.running ? { disabled: true } : {}) }), press("sync", ln(page, "syncNow"), "/sync", {}, "quiet")],
  };
  if (d.topOnly || d.pressed) return { ...top, topOnly: true };
  const unread = ln(page, "storeUnreadable");
  const list = shownOnStatus(d.warnings ?? [], d);
  const all = list.map((w) => warningOf(page, d, w));
  const act = all.filter((w) => w.group < 2).sort((a, b) => a.group - b.group);
  const info = all.filter((w) => w.group === 2);
  const items = grafanaItems(page, asks);
  const providers = providersOf(agents);
  const view: StatusView = {
    ...top,
    warnings: {
      ...(d.warningsUnread ? { unread } : {}), ...(list.length || d.warningsUnread ? {} : { empty: ln(page, "noWarnings") }), act, info,
      ...(info.length ? { infoTitle: ln(page, info.length === 1 ? "statusWarningsInfoOne" : "statusWarningsInfo", { n: info.length }) } : {}),
    },
    asks: items,
    cutOff: d.cutOff === undefined ? { unread, items: [] } : d.cutOff.length
      ? { items: d.cutOff.map((c) => ({ id: `cutoff:${c.id}`, title: ln(page, "statusCutOffChat", { chat: c.name }), controls: [link("open", ln(page, "buttonOpen"), `/chats/${c.id}`, false)] })) }
      : { empty: ln(page, "statusCutOffNone"), items: [] },
    providers: d.providers === undefined ? { unread, items: [] } : providers.length
      ? { items: providers.map((p) => ({ id: `provider:${p.id}`, title: p.name, controls: [link("open", ln(page, "providerOpen"), `/providers/${p.id}`, true)] })) }
      : { empty: ln(page, "noProviders"), items: [] },
    machines: d.reports === undefined ? { unread, items: [] } : d.reports.length ? { items: d.reports.map((r) => machineItem(page, d, r)) } : { empty: ln(page, "notRecorded"), items: [] },
    costs: costsOf(page, d, unread),
    history: historyOf(page, d, unread),
  };
  // The gap count includes the gap lines this very answer shows (X03), so it is the last line made.
  view.foot = d.gapsBefore === undefined ? ln(page, "gapCountUnreadable") : ln(page, "gapCount", { n: d.gapsBefore + page.gaps.length });
  return view;
}

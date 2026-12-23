import { mailLine } from "../../mail/check.ts";
import type { SQL } from "bun";
import type { Agents } from "../../engines/presets.ts";
import { atLeast } from "../../log.ts";
import { providersOf, type Usage } from "../../logins/board.ts";
import type { Said } from "../../store/store.ts";
import { said } from "../../text/said.ts";
import { time, type Page } from "../html.ts";
import { CHECK_REFRESH, DONE_NOTICES, HOT, NEARLY_FULL, costTotal, historyRowOf, historyWords, shownOnStatus, warningOf, type StatusData } from "../pages.ts";
import { link, ln, noticeOf, plain, press, when } from "./kit.ts";
import type { Item, StatusView } from "./types.ts";

// Status as data (BD15 BD16 BD17): the same StatusData the page draws. A warning's presses and lines come from the
// page's own `warningOf`, which the page draws its cards from; the two-way test holds the rest equal to the page (BD62).

export { shownOnStatus, warningOf, type WarningContext } from "../pages.ts";

/** A Grafana question waiting for a yes, as the store asks it (GF22). */
export interface GrafanaAsk { uid: string; name: string; asked: string }

/** The new versions of changed dashboards asked once, read as Status reads them (GF22). */
export const grafanaAsks = async (sql: SQL): Promise<GrafanaAsk[]> =>
  await sql`select uid, name, asked from grafana_dashboards where asked is not null and asked not like 'no:%' and asked not like 'taking:%' order by uid` as GrafanaAsk[];

/** The Grafana questions Status shows beside the warnings, with Yes and No on the version each asks about (GF22 AP07). */
export const grafanaItems = (page: Page, asks: GrafanaAsk[]): Item[] => asks.map((a) => ({
  id: `grafana:${a.uid}:${a.asked}`, title: ln(page, "grafanaNewVersion", { name: a.name }),
  controls: [
    press("yes", ln(page, "buttonYes"), "/grafana/new-version", { uid: a.uid, version: a.asked, answer: "yes" }),
    press("no", ln(page, "buttonNo"), "/grafana/new-version", { uid: a.uid, version: a.asked, answer: "no" }, "quiet"),
  ],
}));

/** One item per chat with a cut-off turn waiting, named by its chat, with its state in a few words (CT20). */
export const cutOffItems = (page: Page, chats: { id: number; name: string }[]): Item[] => chats.map((k) => ({
  id: `cutoff:${k.id}`, title: ln(page, "statusCutOffChat", { chat: k.name }), name: k.name, value: ln(page, "statusCutOffValue"),
  controls: [link("open", ln(page, "buttonOpen"), `/chats/${k.id}`, false)],
}));

/** A machine's card: its last report's facts, said in words beside each bar, and the values behind them (BD45 BD69 X19). */
function machineItem(page: Page, d: StatusData, r: NonNullable<StatusData["reports"]>[number]): NonNullable<StatusView["machines"]>["items"][number] {
  const h = r.health;
  const old = d.now.getTime() - r.at.getTime() > d.freshMinutes * 60_000;
  const touch = d.inTouch?.[r.machine] ?? true;
  const share = (used: number, total: number) => total > 0 ? { meter: Math.max(0, Math.min(100, Math.round(used / total * 100))), ...(used / total * 100 >= NEARLY_FULL ? { pill: ln(page, "statusNearlyFull") } : {}) } : {};
  const notRecorded = ln(page, "notRecorded");
  return {
    id: `machine:${r.machine}`, title: r.machine, state: old ? "bad" : touch ? "ok" : "idle", ...(touch ? {} : { stateLine: ln(page, "statusOffline") }),
    touch: !touch ? "offline" : old ? "late" : "online",
    facts: [
      { id: "runner", label: ln(page, "machineRunner"), value: h.runner ?? notRecorded, ...(h.runner === null ? { missing: true } : {}) },
      { id: "memory", label: ln(page, "machineMemory"), value: ln(page, "machineMemoryValue", { used: h.memoryUsedGb, free: h.memoryFreeGb, total: h.memoryTotalGb }), ...share(h.memoryUsedGb, h.memoryTotalGb),
        used: h.memoryUsedGb, total: h.memoryTotalGb },
      { id: "chats", label: ln(page, "machineChats"), value: h.chatsLoaded === null ? notRecorded : String(h.chatsLoaded), ...(h.chatsLoaded === null ? { missing: true } : { number: h.chatsLoaded }) },
      { id: "load", label: ln(page, "machineLoad"), value: ln(page, "machineLoadValue", { load: h.load }), hint: ln(page, "statusLoadHint"), number: h.load },
      { id: "disk", label: ln(page, "machineDisk"), value: ln(page, "machineDiskValue", { used: h.diskUsedGb, free: h.diskFreeGb, total: h.diskTotalGb }), ...share(h.diskUsedGb, h.diskTotalGb),
        used: h.diskUsedGb, total: h.diskTotalGb },
      { id: "temperature", label: ln(page, "machineTemperature"), value: h.temperature === null ? notRecorded : ln(page, "statusTemperatureValue", { degrees: h.temperature }),
        ...(h.temperature !== null && h.temperature > HOT ? { pill: ln(page, "statusHot") } : {}), ...(h.temperature === null ? { missing: true } : { number: h.temperature }) },
      { id: "report", label: ln(page, "machineLastReport"), value: ln(page, old ? "asOf" : "atTime", { time: time(page, r.at) }), at: r.at.toISOString() },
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
  const sum = (plan: boolean) => priced.filter((c) => !!c.plan === plan).reduce((a, c) => a + c.sum!, 0);
  return {
    title, ...(total ? { total: plain(total) } : {}), ...(d.costs.some((c) => c.plan) ? { about: ln(page, "statusCostAbout") } : {}),
    ...(d.period ? { period: d.period } : {}), spent: sum(false), atApi: sum(true),
    priced: priced.map(item),
    ...(none.length ? { none: { title: ln(page, none.length === 1 ? "statusCostMoreNoneOne" : "statusCostMoreNone", { n: none.length }), items: none.map(item) } } : {}),
  };
}

function historyOf(page: Page, d: StatusData, unread: string): NonNullable<StatusView["history"]> {
  if (d.history === undefined) return { unread, rows: [] };
  const rows: { id: number; at: Date; time: string; what: Said; words: string; n: number }[] = [];
  for (const h of (d.history as (typeof d.history[number] & { id: number })[]).filter((x) => atLeast(x.level, d.logLevel))) {
    const at = time(page, h.at);
    // Lines are grouped by their words uncounted; each line shown counts its gaps once below, as the page's do (X03).
    const words = said(historyWords(h.what));
    const last = rows.at(-1);
    if (last && last.time === at && last.words === words) last.n++;
    else rows.push({ id: h.id, at: h.at, time: at, what: h.what, words, n: 1 });
  }
  if (!rows.length) return { empty: ln(page, "noHistory"), rows: [] };
  return {
    rows: rows.map((r) => {
      const { whole: _, ...shown } = historyRowOf(page, r.what);
      return { id: `history:${r.id}`, at: r.at.toISOString(), time: r.time, ...shown, ...(r.n > 1 ? { times: ln(page, "statusHistoryTimes", { n: r.n }) } : {}) };
    }),
    ...(d.historyNext ? { older: d.historyNext } : {}),
  };
}

/** Status as data, from what the page is drawn from; `asks` are the questions waiting for a yes, as the summary has them. */
export function statusView(page: Page, d: StatusData, agents: Agents, asks: Item[], usage?: Usage[]): StatusView {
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
  const providers = providersOf(agents);
  const used = new Map((usage ?? []).map((u) => [u.id, u]));
  const view: StatusView = {
    ...top,
    warnings: {
      ...(d.warningsUnread ? { unread } : {}), ...(list.length || d.warningsUnread ? {} : { empty: ln(page, "noWarnings") }), act, info,
      ...(info.length ? { infoTitle: ln(page, info.length === 1 ? "statusWarningsInfoOne" : "statusWarningsInfo", { n: info.length }) } : {}),
    },
    asks,
    cutOff: d.cutOff === undefined ? { unread, items: [] } : d.cutOff.length ? { items: cutOffItems(page, d.cutOff) } : { empty: ln(page, "statusCutOffNone"), items: [] },
    providers: d.providers === undefined ? { unread, items: [] } : providers.length
      ? { items: providers.map((p) => {
        const u = used.get(p.id);
        return { id: `provider:${p.id}`, title: p.name, controls: [link("open", ln(page, "providerOpen"), `/providers/${p.id}`, true)], ...(u ? { usage: u.usage, ...(u.bad ? { state: "bad" as const } : {}) } : {}) };
      }) }
      : { empty: ln(page, "noProviders"), items: [] },
    machines: d.reports === undefined ? { unread, items: [] } : d.reports.length ? { items: d.reports.map((r) => machineItem(page, d, r)) } : { empty: ln(page, "notRecorded"), items: [] },
    ...(d.mail?.length ? { mail: { title: ln(page, "mailHeading"), items: d.mail.map((m) => ({ id: `mailbox:${m.id}`, title: m.mailbox, lines: [mailLine(page, m)], controls: [] })) } } : {}),
    costs: costsOf(page, d, unread),
    history: historyOf(page, d, unread),
  };
  // The gap count includes the gap lines this very answer shows (X03), so it is the last line made.
  view.foot = d.gapsBefore === undefined ? ln(page, "gapCountUnreadable") : ln(page, "gapCount", { n: d.gapsBefore + page.gaps.length });
  view.gaps = d.gapsBefore === undefined ? null : d.gapsBefore + page.gaps.length;
  return view;
}

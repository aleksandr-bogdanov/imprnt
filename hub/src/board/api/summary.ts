import type { SQL } from "bun";
import type { CheckResult } from "../../check.ts";
import { hubVersion } from "../../machines/machines.ts";
import { readSettings, machineSlots } from "../../settings/settings.ts";
import type { Home } from "../../home.ts";
import { machineReports, warnings, type Warning as Stored } from "../../store/store.ts";
import { navOf, type Page } from "../html.ts";
import { storedMachineCards } from "../machines.ts";
import { tabName } from "../settings/shell.ts";
import { TABS } from "../settings/view.ts";
import { link, ln, plain, press, when } from "./kit.ts";
import { cutOffItems, grafanaAsks, grafanaItems, shownOnStatus, warningOf, type GrafanaAsk } from "./status.ts";
import type { Item, Meta, Summary } from "./types.ts";

// The summary a program that looks often reads (BD65), and what the API is (BD67). The summary reads what Status reads
// for what waits on a person, starts nothing, and says when the store did not answer rather than that all is fine.

/** What the summary needs of the running Board: its reads, and its own state of the check. */
export interface SummaryBoard {
  home: Home;
  machine: string;
  now(): Date;
  page(): Page;
  read<T>(f: (sql: SQL) => Promise<T>): Promise<T | undefined>;
  lastEnded(): Promise<{ at: Date | null; stored: Date | null | undefined }>;
  check(): { running: boolean; last: CheckResult | null };
  /** The warnings Status shows: the stored ones, and while the store cannot hold them, the check's own findings (X19). */
  shownWarnings(stored: Date | null | undefined, list: Stored[]): Stored[];
  /** Whether Grafana answered at the Board's last look, so its questions show as Status shows them (GF22). */
  grafanaUp(): boolean;
}

/** The pages the API draws; every other page opens in the browser. */
const NATIVE = new Set(["/", "/chats", "/workers", "/settings/machines", "/settings/agents", "/settings/chats", "/settings/household",
  "/settings/keys", "/settings/people", "/settings/plugins", "/backup"]);

export function metaOf(page: Page, machine: string): Meta {
  return {
    api: 1, hub: hubVersion(), machine, zone: page.zone, zoneLine: ln(page, "timesAre", { zone: page.zone }),
    nav: navOf(page.dashboards).map((n) => ({ id: n.path === "/" ? "status" : n.path.slice(1), path: n.path, label: ln(page, n.key), native: NATIVE.has(n.path) })),
    settings: TABS.map((tab) => ({ id: tab, path: `/settings/${tab}`, label: plain(tabName(page, tab)), native: NATIVE.has(`/settings/${tab}`) })),
  };
}

/**
 * The questions waiting for a yes, as Status and the summary list them: a machine that asks to join, a changed
 * dashboard's new version, a new Hub version (IH22 GF22 BD50).
 */
export function askItems(page: Page, cards: Awaited<ReturnType<typeof storedMachineCards>>, grafana: GrafanaAsk[], now: Date): Item[] {
  const asks: Item[] = [];
  for (const c of cards) {
    // A request past its time is gone at the next look that may change the store; here it is only left out.
    if (c.row.state !== "asking" || (c.row.join_expires_at && new Date(c.row.join_expires_at) <= now)) continue;
    const r = c.row;
    asks.push({ id: `join:${r.request_id}`, title: ln(page, "machineWantsToJoin", { machine: r.machine }), name: r.machine, value: ln(page, "machineJoinValue"), controls: [
      press("yes", ln(page, "machineYes"), "/machines/yes", { machine: r.machine, name: r.machine, request: r.request_id }, "primary"),
      press("refuse", ln(page, "machineRemovePending"), "/machines/remove-pending", { machine: r.machine, request: r.request_id }, "danger", { confirm: ln(page, "confirmRemovePending", { machine: r.machine }) }),
    ] });
  }
  asks.push(...grafanaItems(page, grafana));
  const available = cards.find((c) => c.available)?.available;
  if (available) {
    asks.push({ id: `update:${available}`, title: ln(page, "updateAvailable", { version: available }), controls: [
      press("update", ln(page, "updateButton"), "/machines/update", { version: available }, "primary", { confirm: ln(page, "confirmUpdate", { version: available }), timeout: 120 }),
    ] });
  }
  return asks;
}

export async function summaryOf(b: SummaryBoard): Promise<Summary> {
  const page = b.page();
  const now = b.now();
  const current = readSettings(b.home.settings);
  const { at: checked, stored } = await b.lastEnded();
  const got = await b.read(async (q) => ({
    warnings: await warnings(q),
    // Each failed backup action's Retry, named by the warning it belongs to, as Status names it (BK21).
    retries: Object.fromEntries((await q`select machine, work, attempt, case when action = '' then work else work || ':' || action end as subject from backup_work where attempt is not null` as { machine: string; work: string; attempt: string; subject: string }[])
      .map((r) => [`${r.machine}/backup-failed:${r.subject}`, { machine: r.machine, work: r.work, attempt: r.attempt }])),
    reports: await machineReports(q),
    cards: await storedMachineCards(q, now, current.settings.goneAfter),
    grafana: b.grafanaUp() ? await grafanaAsks(q) : [],
    // One item per chat cut off, however many of its questions are open, as Status shows it.
    cutOff: await q`select distinct c.id, c.name from questions k join chats c on c.id = k.chat where k.kind = 'cut-off' and k.state = 'open' order by c.id` as { id: number; name: string }[],
  }));
  const { running, last } = b.check();
  const context = {
    now, settingsVersion: current.version, retries: got?.retries,
    maxWorking: Object.fromEntries((got?.reports ?? []).map((r) => [r.machine, machineSlots(current, r.machine).maxWorking])),
  };
  const list = shownOnStatus(b.shownWarnings(stored, got?.warnings ?? []), context).map((w) => warningOf(page, context, w));
  const asks = askItems(page, got?.cards ?? [], got?.grafana ?? [], now);
  const cutOff = cutOffItems(page, got?.cutOff ?? []);
  const failed = last !== null && !last.finished && !(stored && stored > last.endedAt);
  const at = checked ? when(page, checked) : null;
  return {
    complete: got !== undefined && stored !== undefined,
    checked: at, checkedLine: at ? ln(page, "checked", { time: at.line }) : ln(page, "neverChecked"), running,
    ...(!running && failed ? { failed: ln(page, "checkDidNotFinish") } : {}),
    warnings: list, asks, cutOff,
    waiting: list.filter((w) => w.group < 2).length + asks.length + cutOff.length,
    zoneLine: ln(page, "timesAre", { zone: page.zone }),
  };
}

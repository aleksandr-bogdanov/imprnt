import type { Home } from "../../home.ts";
import { logsOf, type LogRead } from "../logs.ts";
import { time, type Page } from "../html.ts";
import { link, ln } from "./kit.ts";
import type { LogsView } from "./types-backup.ts";

// The Logs page as data (BD66): the logs it offers by name, the one shown, and its newest lines as the log holds them.

export function logsView(page: Page, home: Home, shown: LogRead): LogsView {
  return {
    type: "logs", path: `/logs?log=${shown.id}`, title: ln(page, "navLogs"), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    logs: logsOf(home).map((l) => ({ id: l.id, label: l.label, link: link(l.id, l.label, `/logs?log=${l.id}`, false) })),
    log: shown.id,
    heading: ln(page, "logsNewest", { n: shown.lines.length, log: shown.label, time: time(page, shown.at) }),
    ...(shown.lines.length ? {} : { empty: ln(page, "logsEmpty") }),
    entries: shown.lines,
    readAt: shown.at.toISOString(),
  };
}

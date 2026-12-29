import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { linkFree, type Home } from "../home.ts";
import { wantedParts } from "../repair/observe.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { esc, layout, t, time, type Page } from "./html.ts";

// The Logs page (BD66): the main machine's Hub log and each of its programs' logs, one at a time, picked by its name from
// the page's own list, never by a path. It shows the newest 500 lines as the log holds them, read from at most the last
// 256 KiB of the file, so a long log never fills the Board's memory.

export const LOG_LINES = 500;
export const LOG_BYTES = 256 * 1024;

const LABELS: Record<string, LineKey> = { hub: "logHub", database: "macPartDatabase", board: "macPartBoard", chats: "macPartChats", repair: "macPartRepair" };

/** The logs the page offers, in the order This Mac's programs list them. */
export const logsOf = (home: Home): { id: string; label: string }[] =>
  ["hub", ...wantedParts(home).filter((p) => p !== "repair"), "repair"].map((id) => ({ id, label: line(LABELS[id]!) }));

/** One log as the page shows it: its newest lines, none for a log not written yet or one behind a link. */
export interface LogRead { id: string; label: string; lines: string[]; at: Date }

export function readLog(home: Home, id: string, at: Date): LogRead | null {
  const log = logsOf(home).find((l) => l.id === id);
  if (!log) return null;
  const file = join(home.logs, `${id}.log`);
  if (linkFree(home.root, file, "file") !== "ok") return { ...log, lines: [], at };
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - LOG_BYTES);
    const bytes = Buffer.alloc(size - start);
    readSync(fd, bytes, 0, bytes.length, start);
    const all = bytes.toString("utf8").split("\n");
    // A read that starts inside the file starts inside a line: that piece is left out.
    if (start > 0) all.shift();
    if (all.at(-1) === "") all.pop();
    return { ...log, lines: all.slice(-LOG_LINES), at };
  } finally { closeSync(fd); }
}

export function logsPage(page: Page, home: Home, shown: LogRead): string {
  const pick = logsOf(home).map((l) => `<a href="/logs?log=${esc(l.id)}"${l.id === shown.id ? ` aria-current="page"` : ""}>${esc(l.label)}</a>`).join("");
  const body = `<nav class="chips logs-pick">${pick}</nav>` +
    (shown.lines.length
      ? `<p class="soft">${t(page, "logsNewest", { n: shown.lines.length, log: shown.label, time: time(page, shown.at) })}</p><pre class="log">${esc(shown.lines.join("\n"))}</pre>`
      : `<p class="note">${t(page, "logsEmpty")}</p>`);
  return layout(page, "navLogs", body);
}

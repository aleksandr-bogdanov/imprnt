import type { FileKind } from "../chat/app.ts";
import { KIND_NAMES } from "../chat/intake.ts";
import { line } from "../text/catalog.ts";
import { card, t, time, type Page } from "../board/html.ts";

// The Board's view of a chat's downloads still being tried after their message went on without them, read from the
// store, with each one's age, its tries and its last cause, until it arrives (VN35).

export interface Download { kind: FileKind; received_at: Date; tries: number; cause: string | null }

export function downloadsSection(page: Page, rows: Download[]): string {
  const items = rows.map((d) => `<li>${t(page, "stillDownloading", { kind: line(KIND_NAMES[d.kind]), time: time(page, new Date(d.received_at)), tries: d.tries, cause: d.cause ?? line("causeUnknown") })}</li>`);
  return card(`<h2>${t(page, "chatDownloadsHeading")}</h2>` + (items.length ? `<ul class="rows">${items.join("")}</ul>` : `<p class="empty">${t(page, "chatNoDownloads")}</p>`), "chat-downloads");
}

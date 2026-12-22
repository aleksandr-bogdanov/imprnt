import type { SQL } from "bun";
import { esc, t, type Page } from "../board/html.ts";
import { line, type Line } from "../text/catalog.ts";
import type { Home } from "../home.ts";
import { dashboardFiles, grafanaAt, grafanaUrl, type GrafanaAt } from "./grafana.ts";

/**
 * Grafana where the Board frames and links it: where its install put it, while the last check found it answering,
 * whatever repairs or permissions say (GF09). Null without it.
 */
export async function grafanaUp(sql: SQL, home: Home): Promise<GrafanaAt | null> {
  const at = grafanaAt(home);
  if (!at) return null;
  const row = (await sql`select answering from grafana_state` as { answering: boolean }[])[0];
  return row?.answering ? at : null;
}

// Grafana on the Board (GF09 GF22 GF19 GF01): its charts framed on Status, each chat's page, each provider's page and
// the Dashboards page, in the light theme (GF05); without Grafana no frame and no link. The new version of a dashboard
// somebody changed is asked here, once, with Yes and No.

/** The dashboard each page frames, by its file's uid. */
export const FRAMED = { status: "imprnt-hub-today", chat: "imprnt-hub-answer-speed", provider: "imprnt-hub-spending" } as const;

/** A dashboard's own title, from its file's words in the catalog; "Charts" for one the Hub does not ship. */
const titleOf = (page: Page, uid: string) => {
  const f = dashboardFiles().find((x) => x.uid === uid);
  return f ? esc(f.title) : t(page, "grafanaFrameTitle");
};

/** One dashboard's address in Grafana, in the light theme (GF05), narrowed by its variables and given a time range when one is named. */
export function dashboardUrl(at: GrafanaAt, uid: string, vars: Record<string, string> = {}, range?: { from: string; to: string }): string {
  const narrowed = Object.entries(vars).map(([k, v]) => `&var-${k}=${encodeURIComponent(v)}`).join("");
  const time = range ? `&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}` : "";
  return `${grafanaUrl(at)}/d/${encodeURIComponent(uid)}?theme=light${narrowed}${time}`;
}

/** The dashboard a chat's cost opens, narrowed to that chat (GF07 BD58). */
export const SPENDING = "imprnt-hub-spending";

/**
 * One dashboard framed under its own title, narrowed to a chat when one is named. The link to open it in Grafana itself
 * sits beside the title, unless the page already has one for every frame (Dashboards).
 */
export function frame(page: Page, at: GrafanaAt, uid: string, vars: Record<string, string> = {}, link = true): string {
  const src = dashboardUrl(at, uid, vars);
  const kiosk = src + "&kiosk";
  const open = link ? `<span><a href="${esc(src)}">${t(page, "grafanaOpen")}</a></span>` : "";
  return `<section class="gf-frame"><h2 class="lab"><span>${titleOf(page, uid)}</span>${open}</h2>` +
    `<div class="gf-box"><iframe src="${esc(kiosk)}" width="100%" height="480" loading="lazy"></iframe></div></section>`;
}

/** The Dashboards page's frames: every one of the Hub's dashboards; the page links Grafana once, above them. */
export const allFrames = (page: Page, at: GrafanaAt) => dashboardFiles().map((f) => frame(page, at, f.uid, {}, false)).join("");

/** The questions of GF22 on Status, beside the warnings: one per dashboard with a new version, each with Yes and No. */
export async function newVersionQuestions(sql: SQL, page: Page): Promise<string> {
  const asked = await sql`select uid, name, asked from grafana_dashboards where asked is not null and asked not like 'no:%' and asked not like 'taking:%' order by uid` as { uid: string; name: string; asked: string }[];
  // The form names the version it asks about, so a press on an older question approves nothing (AP07).
  return asked.map((a) => `<li class="gf-ask"><h3>${t(page, "grafanaNewVersion", { name: a.name })}</h3><form method="post" action="/grafana/new-version"><input type="hidden" name="uid" value="${esc(a.uid)}"><input type="hidden" name="version" value="${esc(a.asked)}">` +
    `<button type="submit" name="answer" value="yes">${t(page, "buttonYes")}</button> <button type="submit" name="answer" value="no" class="quiet">${t(page, "buttonNo")}</button></form></li>`).join("");
}

/** The Install button beside the warning that Docker is missing (GF01). */
/** What a chart's link to a message opens: its chat, or, for a message that moved to the backups, the line that says so (GF19). */
export async function messageLink(sql: SQL, id: number, shown: (at: Date) => string): Promise<{ chat: number } | { moved: Line } | null> {
  const m = (await sql`select chat, moved_at from messages where id = ${id}` as { chat: number; moved_at: Date | null }[])[0];
  if (!m) return null;
  return m.moved_at ? { moved: line("grafanaMoved", { date: shown(new Date(m.moved_at)) }) } : { chat: Number(m.chat) };
}

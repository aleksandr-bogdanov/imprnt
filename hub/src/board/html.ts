import type { Said } from "../store/store.ts";
import { line, isGap, type LineKey } from "../text/catalog.ts";
import { said } from "../text/said.ts";

// The Board's markup: server-rendered HTML with plain forms and no script, so every page and button works in a phone's
// browser (BD08). Every word on a page comes from the catalog through `t` or `s` (X18); `esc` is for values only.

export const esc = (v: string | number) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What one page render gathers: the household's zone, and the gap lines it shows (X03). */
export interface Page { zone: string; gaps: LineKey[]; dashboards: boolean; /** Grafana's charts framed on this page, when it has any (GF09). */ charts?: string }

export function t(page: Page, key: LineKey, slots: Record<string, string | number> = {}): string {
  if (isGap(key)) page.gaps.push(key);
  return esc(line(key, slots));
}

export function s(page: Page, one: Said): string {
  return esc(said(one, page.gaps));
}

/** A time in the household's zone (BD10). */
export function time(page: Page, at: Date): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: page.zone, dateStyle: "medium", timeStyle: "short" }).format(at);
}

const NAV: { key: LineKey; path: string }[] = [
  { key: "navStatus", path: "/" },
  { key: "navChats", path: "/chats" },
  { key: "navWorkers", path: "/workers" },
  { key: "navWatchers", path: "/watchers" },
  { key: "navDashboards", path: "/dashboards" },
  { key: "navBackup", path: "/backup" },
  { key: "navSettings", path: "/settings" },
];

/** The pages the Board has; Dashboards only with Grafana's address set (BD06). */
export const navOf = (dashboards: boolean) => NAV.filter((n) => n.path !== "/dashboards" || dashboards);

const STYLE = [
  "body{font-family:system-ui,sans-serif;margin:0 auto;padding:1rem;max-width:48rem;line-height:1.4}",
  "nav a{display:inline-block;margin:0 .75rem .5rem 0}",
  "button,input,select{font-size:1rem;padding:.4rem .6rem}",
  "input{box-sizing:border-box;max-width:100%}",
  "li{margin-bottom:.75rem}",
  "dt{font-weight:600}",
  "footer{margin-top:2rem;color:#555}",
].join("");

export function layout(page: Page, title: LineKey, body: string): string {
  return framed(page, t(page, title), body);
}

/** A page headed by a name a person gave, such as a chat's. */
export function layoutNamed(page: Page, name: string, body: string): string {
  return framed(page, esc(name), body);
}

function framed(page: Page, heading: string, body: string): string {
  const nav = navOf(page.dashboards).map((n) => `<a href="${n.path}">${t(page, n.key)}</a>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${t(page, "title")}</title><style>${STYLE}</style></head><body>` +
    `<header><strong>${t(page, "title")}</strong><nav>${nav}</nav></header>` +
    `<main><h1>${heading}</h1>${body}${page.charts ?? ""}</main>` +
    `<footer><p>${t(page, "timesAre", { zone: page.zone })}</p></footer></body></html>`;
}

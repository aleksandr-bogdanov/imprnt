import { readFileSync } from "node:fs";
import type { Said } from "../store/store.ts";
import { line, isGap, type LineKey } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import { WORDMARK } from "./brand.ts";
import type { Control } from "./api/types.ts";

// The Board's markup: server-rendered HTML with plain forms, so every page and button works in a phone's browser with
// no script (BD08); one stylesheet of its own does the look, and Settings adds one small script that only helps. Every word on a page comes from the catalog through `t` or
// `s` (X18); `esc` is for values only.

export const esc = (v: string | number) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What one page render gathers: the household's zone, and the gap lines it shows (X03). */
export interface Page {
  zone: string; gaps: LineKey[]; dashboards: boolean;
  /** Grafana's charts framed on this page, when it has any (GF09). */ charts?: string;
  /** The nav entry this page sits under, when its title is not one (a chat's page is under Chats). */ here?: string;
  /** A trail back to the page above, made from the catalog. */ crumb?: string;
  /** What sits beside the title: the page's state, its count, its last check. */ aside?: string;
  /** Seconds after which a page whose facts are still moving reads itself again. */ refresh?: number;
  /** Where that read goes, when the page answers a press at an address a read cannot open. */ refreshTo?: string;
  /** The notice at the foot of the screen, set by `toast`. */ toast?: string;
  /** A small line of the page's own under the footer's, already made from the catalog. */ foot?: string;
  /** A page that draws its own heading inside its body, as Settings does beside its rail. */ headless?: boolean;
  /** Classes on the body, which a page's own layout keys on. */ bodyClass?: string;
  /** Load Settings' small script, which shows save bars and warns before unsaved changes are left. */ script?: boolean;
}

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

/** The stylesheet and its fonts, served by the Board itself: the private network may have no way out to a font host. */
export const STYLESHEET = readFileSync(new URL("../../assets/board.css", import.meta.url), "utf8");
/** The stylesheet's address changes with its content, so a browser that kept a day's copy takes the new one at once. */
export const STYLESHEET_PATH = `/board.css?v=${Bun.hash(STYLESHEET).toString(36)}`;
/** Settings' script, served the same way: every page works without it. */
const SCRIPT = readFileSync(new URL("../../assets/settings.js", import.meta.url), "utf8");
const SCRIPT_PATH = `/settings.js?v=${Bun.hash(SCRIPT).toString(36)}`;
const FONTS = new Set([
  "golos-text-latin-wght-normal.woff2", "golos-text-latin-ext-wght-normal.woff2", "golos-text-cyrillic-wght-normal.woff2", "golos-text-cyrillic-ext-wght-normal.woff2",
  "jetbrains-mono-latin-wght-normal.woff2", "jetbrains-mono-latin-ext-wght-normal.woff2", "jetbrains-mono-cyrillic-wght-normal.woff2", "jetbrains-mono-cyrillic-ext-wght-normal.woff2",
]);

/** The Board's own files: the stylesheet and the fonts, each looked up by its exact name and never joined onto a path. */
export function asset(path: string): Response | null {
  const cached = { "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" };
  if (path === "/board.css") return new Response(STYLESHEET, { headers: { "content-type": "text/css; charset=utf-8", ...cached } });
  if (path === "/settings.js") return new Response(SCRIPT, { headers: { "content-type": "text/javascript; charset=utf-8", ...cached } });
  const font = path.match(/^\/fonts\/([a-z0-9-]+\.woff2)$/)?.[1];
  if (font && FONTS.has(font)) return new Response(Bun.file(new URL(`../../assets/fonts/${font}`, import.meta.url)), { headers: { "content-type": "font/woff2", ...cached } });
  return null;
}

export function layout(page: Page, title: LineKey, body: string): string {
  return framed(page, t(page, title), body, page.here ?? NAV.find((n) => n.key === title)?.path);
}

/** A page headed by a name a person gave, such as a chat's. */
export function layoutNamed(page: Page, name: string, body: string): string {
  return framed(page, esc(name), body, page.here);
}

/** A small chevron for the page menu's button; drawn, so it needs no font. */
const CHEVRON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3.5 6l4.5 4.5L12.5 6"/></svg>`;

function framed(page: Page, heading: string, body: string, here?: string): string {
  const pages = navOf(page.dashboards);
  const links = pages.map((n) => `<a href="${n.path}"${n.path === here ? ` aria-current="page"` : ""}>${t(page, n.key)}</a>`).join("");
  const site = t(page, "title");
  const current = pages.find((n) => n.path === here);
  // A page whose facts are still moving reads itself again; the pages that set it hold no field to type into.
  const refresh = page.refresh ? `<meta http-equiv="refresh" content="${Math.max(2, Math.round(page.refresh))}${page.refreshTo ? `; url=${esc(page.refreshTo)}` : ""}">` : "";
  const crumb = page.crumb ? `<div class="crumb">${page.crumb}</div>` : "";
  const aside = page.aside ? `<div class="aside">${page.aside}</div>` : "";
  // The pages are a row of links on a wide screen and one menu button on a phone: the menu is a disclosure, so it opens
  // with no script.
  const menu = `<details class="menu"><summary class="btn menu-btn">${current ? t(page, current.key) : t(page, "navPagesLabel")}${CHEVRON}</summary>` +
    `<nav class="menu-pages" aria-label="${t(page, "navPagesLabel")}">${links}</nav></details>`;
  const head = page.headless ? "" : `<div class="head"><h1>${heading}</h1>${aside}</div>`;
  const script = page.script ? `<script src="${SCRIPT_PATH}" defer></script>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>${heading === site ? site : `${heading} · ${site}`}</title>${refresh}` +
    `<link rel="preload" href="/fonts/golos-text-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="${STYLESHEET_PATH}">${script}</head>` +
    `<body${page.bodyClass ? ` class="${page.bodyClass}"` : ""}><header class="top"><a class="brand" href="/" aria-label="${site}">${WORDMARK}<span class="hub">${t(page, "brandHub")}</span></a>` +
    `<nav class="pages" aria-label="${t(page, "navPagesLabel")}">${links}</nav>${menu}</header><div class="wrap">` +
    `<main>${crumb}${head}${body}${page.charts ?? ""}</main>` +
    `<footer><p>${t(page, "timesAre", { zone: page.zone })}</p>${page.foot ? `<p>${page.foot}</p>` : ""}</footer></div>${page.toast ?? ""}</body></html>`;
}

// The parts pages are built from. Each takes markup already made from the catalog and values already escaped.

/** One object on the page: a surface with a hairline edge. */
export const card = (inner: string, cls = "", id?: string) => `<div class="card${cls ? ` ${cls}` : ""}"${id ? ` id="${id}"` : ""}>${inner}</div>`;

/** A group's small soft label, with its count or unit at the right. */
export const lab = (label: string, right = "") => `<h2 class="lab"><span>${label}</span>${right ? `<span>${right}</span>` : ""}</h2>`;

/** Label and value rows. */
export const kv = (rows: [string, string][]) => `<dl class="kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;

/** A field: its label above, the control, and the plain words of what it does under it (BD43). */
export const field = (id: string, label: string, control: string, hint = "") =>
  `<div class="field"><label for="${id}">${label}</label>${control}${hint ? `<p class="hint">${hint}</p>` : ""}</div>`;

/** A closed choice. Options are [value, label already escaped]; the chosen value is selected. */
export const select = (name: string, options: [string, string][], chosen: string | null | undefined, id = name) =>
  `<select id="${esc(id)}" name="${esc(name)}">${options.map(([v, l]) => `<option value="${esc(v)}"${v === (chosen ?? "") ? " selected" : ""}>${l}</option>`).join("")}</select>`;

/** Two to five named options, all visible, as radios: it works with no script and posts like a select. */
export const seg = (name: string, options: [string, string][], chosen: string | null | undefined, label = "") =>
  `<div class="seg" role="radiogroup"${label ? ` aria-label="${label}"` : ""}>${options.map(([v, l]) => `<label><input type="radio" name="${esc(name)}" value="${esc(v)}"${v === (chosen ?? "") ? " checked" : ""}>${l}</label>`).join("")}</div>`;

/** A fold for detail a person may want once; its summary says what is inside. */
export const fold = (summary: string, inner: string, open = false, cls = "more") => `<details class="${cls}"${open ? " open" : ""}><summary>${summary}</summary>${inner}</details>`;

/** A section of a long page that folds, with an anchor the page's index links to. */
export const section = (id: string, heading: string, inner: string, opts: { meta?: string; open?: boolean } = {}) =>
  `<details class="section" id="${id}"${opts.open ? " open" : ""}><summary><h2>${heading}</h2>${opts.meta ? `<span class="meta">${opts.meta}</span>` : ""}</summary><div class="in">${inner}</div></details>`;

/** A long page's index: pills that jump to its sections. */
export const toc = (page: Page, items: [string, string][]) => `<nav class="toc" aria-label="${t(page, "tocLabel")}">${items.map(([id, l]) => `<a href="#${id}">${l}</a>`).join("")}</nav>`;

/** A press or a link of an API answer as the Board draws it (BD62): a press is a form with its fields hidden in it, a link a quiet button. */
export function controlHtml(c: Control): string {
  if (c.type === "link") return `<a class="btn quiet" href="${esc(c.path)}">${esc(c.label)}</a>`;
  const fields = Object.entries(c.fields).flatMap(([name, values]) => values.map((v) => `<input type="hidden" name="${esc(name)}" value="${esc(v)}">`)).join("");
  const style = c.style === "quiet" || c.style === "danger" ? ` class="${c.style}"` : c.style === "primary" ? ` class="pri"` : "";
  const form = `<form method="post" action="${esc(c.path)}">${fields}<button type="submit"${style}${c.disabled ? " disabled" : ""}>${esc(c.label)}</button></form>`;
  return c.confirm ? confirm(esc(c.label), esc(c.confirm), form) : form;
}

/** A press that interrupts or removes something asks once, in place: the first press opens the sentence and the real button. */
export const confirm = (button: string, sentence: string, form: string) =>
  `<details class="confirm"><summary class="btn">${button}</summary><div class="in">${sentence ? `<span>${sentence}</span>` : ""}${form}</div></details>`;

/** A state dot: teal and breathing while something works, ink when it needs a person, grey when quiet. */
export const dot = (state: "on" | "bad" | "idle") => `<span class="dot${state === "idle" ? "" : ` ${state}`}" aria-hidden="true"></span>`;

/** A small pill holding a value; `on` is teal (working, chosen), `bad` is ink (needs a person). */
export const pill = (inner: string, kind: "" | "on" | "bad" = "") => `<span class="pill${kind ? ` ${kind}` : ""}">${inner}</span>`;

/**
 * What the last press did, at the foot of the screen: set on the page, drawn by the frame. A refusal stays; anything else
 * fades. One that stays can be put away: its Dismiss is a label for a box outside any form, so it works with no script.
 */
export function toast(page: Page, words: string, stays = false): void {
  page.toast = stays
    ? `<input type="checkbox" id="toast-x" class="toast-x" hidden><div class="toast stays" role="status"><span>${words}</span><label for="toast-x" class="toast-close">${t(page, "noticeDismiss")}</label></div>`
    : `<div class="toast" role="status">${words}</div>`;
}

/** The words every "Not saved: ..." line starts with, from the catalog. */
const NOT_SAVED = line("defaultNotSaved", { reason: "\u0001" }).split("\u0001")[0]!;

/** Whether a press's line says the press did not happen: such a toast stays until the page changes. */
export const refused = (words: string): boolean => words.startsWith(NOT_SAVED);

/** A share of a whole as a thin bar. Its number is always in words beside it, so the bar is hidden from screen readers. */
export const meter = (percent: number) => {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  return `<div class="meter${p >= 90 ? " hi" : ""}" aria-hidden="true"><i style="--v:${p}%"></i></div>`;
};

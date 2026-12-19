import { AsyncLocalStorage } from "node:async_hooks";
import { line, isGap, type LineKey } from "../../text/catalog.ts";
import { said as saidOf } from "../../text/said.ts";
import type { Said } from "../../store/store.ts";
import { refused, time, type Page } from "../html.ts";
import { CHAT_REFUSALS, saysLine } from "../pages.ts";
import type { Action, Answer, Link, Notice, When } from "./types.ts";

// The parts every API answer is made of. An API call runs the Board's own `answer()` inside `apiCall`, so the points
// where the Board turns data into HTML can tell it apart and answer with data instead (BD61 BD62).

export interface ApiCall {
  /** A read again by a program that looks often: it starts nothing (BD65). */
  refresh: boolean;
}
export const apiCall = new AsyncLocalStorage<ApiCall>();

/** A catalog line, counted as shown when it is a gap line, as `t` counts it on a page (X03). */
export const ln = (page: Page, key: LineKey, slots: Record<string, string | number> = {}): string => {
  if (isGap(key)) page.gaps.push(key);
  return line(key, slots);
};

/** A stored line made whole, its gap lines counted as `s` counts them on a page. */
export const sd = (page: Page, one: Said): string => saidOf(one, page.gaps);

/** Words a renderer already escaped for HTML, as a person reads them. */
export const plain = (html: string): string => html.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export const when = (page: Page, at: Date): When => ({ at: at.toISOString(), line: time(page, at) });

export const press = (id: string, label: string, path: string, fields: Record<string, string | number | undefined> = {}, style: Action["style"] = "default", more: Partial<Action> = {}): Action => ({
  id, type: "press", label, path,
  fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => [k, [String(v)]])),
  style, ...more,
});

export const link = (id: string, label: string, path: string, browser: boolean): Link => ({ id, type: "link", label, path, browser });

/** The backup work whose Retry the API leaves to the Backup page: its answer is a value shown once, or a sign-in to follow (MA15). */
export const ONLY_ON_THE_PAGE = new Set(["setup", "yandex"]);

/** The refusals no page-specific list names: a value or a change that was not taken. */
const REFUSALS: LineKey[] = [...CHAT_REFUSALS, "settingsBad", "lineSetupChangeRefused", "presetNotAdded", "defaultNotSaved", "personNotRenamed"];

/**
 * A press's line as a program reads it: `stale` for a save over a newer change (BD46), `invalid` for a value or change
 * refused, `done` when the Board's toast for it fades, `said` otherwise (BD64).
 */
export function noticeOf(said: string, stays: boolean, field?: string): Notice {
  const code = said === line("settingsStale") ? "stale" : refused(said) || REFUSALS.some((k) => saysLine(said, k)) ? "invalid" : stays ? "said" : "done";
  return { code, said, stays, ...(field && code === "invalid" ? { field } : {}) };
}

const STATUS = { missing: 404, unavailable: 503, "too-large": 413 } as const;
const SAYS = { missing: "notFound", unavailable: "storeUnreadable", "too-large": "apiTooLarge" } as const;

/** An answer that is no page: its code and one catalog line (BD64). */
export const errorAnswer = (code: keyof typeof STATUS): Response =>
  Response.json({ type: "error", code, said: line(SAYS[code]) } satisfies Answer, { status: STATUS[code] });

export const answerOf = (a: Answer, status = 200): Response => Response.json(a, { status });

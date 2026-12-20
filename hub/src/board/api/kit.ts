import { AsyncLocalStorage } from "node:async_hooks";
import { line, type LineKey } from "../../text/catalog.ts";
import { refused } from "../html.ts";
import { CHAT_REFUSALS, saysLine } from "../pages.ts";
import type { Answer, Notice } from "./types.ts";

export * from "./parts.ts";

// The parts every API answer is made of. An API call runs the Board's own `answer()` inside `apiCall`, so the points
// where the Board turns data into HTML can tell it apart and answer with data instead (BD61 BD62).

export interface ApiCall {
  /** A read again by a program that looks often: it starts nothing (BD65). */
  refresh: boolean;
}
export const apiCall = new AsyncLocalStorage<ApiCall>();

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

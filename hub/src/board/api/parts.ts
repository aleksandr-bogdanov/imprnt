import { line, isGap, type LineKey } from "../../text/catalog.ts";
import { said as saidOf } from "../../text/said.ts";
import type { Said } from "../../store/store.ts";
import { time, type Page } from "../html.ts";
import type { Action, Link, When } from "./types.ts";

// The pieces an answer's lines and presses are made of. They import no page, so a page can build its presses from the
// same data the API answers with (BD62) without a circle of imports.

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

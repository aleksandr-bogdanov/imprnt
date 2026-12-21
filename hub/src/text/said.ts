import type { Said } from "../store/store.ts";
import { CATALOG, isGap, line, type Line, type LineKey } from "./catalog.ts";

/** A slot a catalog line names. */
const SLOT = /\{(\w+)\}/g;

/**
 * Whether this catalog words a stored line as it was stored: its key is here and every slot its words name was stored,
 * in each line it holds too. Stored lines outlive the catalog that wrote them, and an older or newer Hub on another
 * machine writes to the same store, so a key may be gone, new, or worded now with a slot the line never had (BD25).
 */
export function fits(s: Said): boolean {
  const words = (CATALOG.en as Partial<Record<string, string>>)[s.key];
  if (words === undefined) return false;
  for (const m of words.matchAll(SLOT)) if (!(m[1]! in (s.slots ?? {}))) return false;
  return Object.values(s.slots ?? {}).every((v) => typeof v !== "object" || fits(v));
}

/**
 * A stored line made whole: its slots filled, a slot that holds another line filled with that line. A line this catalog
 * cannot word as stored says it came from another Hub version, so it never shows an empty slot or stops the page.
 * `gaps` collects every gap line shown.
 */
export function said(s: Said, gaps?: LineKey[]): Line {
  if (!fits(s)) return line("storedLineOther");
  if (gaps && isGap(s.key)) gaps.push(s.key);
  const slots: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(s.slots ?? {})) slots[name] = typeof value === "object" ? said(value, gaps) : value;
  return line(s.key, slots);
}

/**
 * A stored line that starts a sentence or a title. Its first letter is a capital when the catalog's words start it, or
 * a line held in its first slot does; a name in its first slot, a chat's or a person's, keeps its case as written.
 */
export function sentence(s: Said, gaps?: LineKey[]): string {
  const words = said(s, gaps);
  return startsWithName(s) ? words : words.charAt(0).toUpperCase() + words.slice(1);
}

function startsWithName(s: Said): boolean {
  if (!fits(s)) return false;
  const first = /^\{(\w+)\}/.exec(CATALOG.en[s.key as LineKey])?.[1];
  if (first === undefined) return false;
  const value = s.slots![first]!;
  return typeof value === "object" ? startsWithName(value) : true;
}

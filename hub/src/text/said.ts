import type { Said } from "../store/store.ts";
import { isGap, line, type Line, type LineKey } from "./catalog.ts";

/** A stored line made whole: its slots filled, a slot that holds another line filled with that line. `gaps` collects every gap line shown. */
export function said(s: Said, gaps?: LineKey[]): Line {
  if (gaps && isGap(s.key)) gaps.push(s.key);
  const slots: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(s.slots ?? {})) slots[name] = typeof value === "object" ? said(value, gaps) : value;
  return line(s.key, slots);
}

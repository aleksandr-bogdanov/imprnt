import { CATALOG, type LineKey } from "./text/catalog.ts";

/**
 * A catalog line as a pattern, for a test that checks a line without knowing every slot: the slots given are filled,
 * each other slot matches any text in one row. The test still reads the line's words from the catalog, so a rewording
 * edits no test.
 */
export function lineLike(key: LineKey, slots: Record<string, string | number> = {}): RegExp {
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(CATALOG.en[key].split(/(\{\w+\})/).map((part) => {
    const slot = /^\{(\w+)\}$/.exec(part)?.[1];
    if (slot === undefined) return escaped(part);
    return slot in slots ? escaped(String(slots[slot])) : "[^\\n]*?";
  }).join(""));
}

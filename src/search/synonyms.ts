import type { TagList } from "../check/tags.ts";
import { words } from "./words.ts";

/**
 * The tag list's synonym groups, by their words (RC12): every tag of a group, the tag and each synonym of it, one word
 * or several, stands for the group's one key, listed by its first word, longest first. The key holds a character no
 * word holds, so it never meets a real word.
 */
export type Synonyms = Map<string, { said: string[]; key: string }[]>;

/**
 * The groups, where two groups that share a tag once folded, such as "tax" and "taxes" or "café" and "cafe", are one
 * group, so which group a word belongs to never depends on the order of the tag list.
 */
export function synonymsOf(tags: TagList, fold: boolean): Synonyms {
  const parent = new Map<string, string>();
  const root = (x: string): string => { const p = parent.get(x) ?? x; return p === x ? x : root(p); };
  const join = (a: string, b: string) => { const [x, y] = [root(a), root(b)].sort() as [string, string]; if (x !== y) parent.set(y, x); };
  const saidOf = new Map<string, string>();
  for (const t of tags.known) {
    const said = words(t, fold).join(" ");
    if (!said) continue;
    saidOf.set(t, said);
    join(`tag:${tags.group(t)}`, `said:${said}`);
  }
  const groups = new Map<string, Set<string>>();
  for (const said of saidOf.values()) {
    const key = root(`said:${said}`);
    groups.set(key, (groups.get(key) ?? new Set()).add(said));
  }
  const out: Synonyms = new Map();
  for (const [key, all] of groups) {
    if (all.size < 2) continue;
    for (const said of all) {
      const ws = said.split(" ");
      out.set(ws[0]!, [...(out.get(ws[0]!) ?? []), { said: ws, key: `=${key}` }]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => b.said.length - a.said.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

const at = (ws: string[], i: number, said: string[]) => said.every((w, j) => ws[i + j] === w);

/**
 * Where a note's words name a synonym group: every group a place matches, also a shorter tag inside a longer one, such
 * as "insurance" inside "car insurance". Tags of one group that overlap are one place of that group (RC12).
 */
export function synonymPlaces(ws: string[], syn: Synonyms): { at: number; key: string; length: number }[] {
  const places: { at: number; key: string; length: number }[] = [];
  const endOf = new Map<string, number>();
  for (let i = 0; i < ws.length; i++) {
    for (const x of syn.get(ws[i]!) ?? []) {
      if (!at(ws, i, x.said) || (endOf.get(x.key) ?? 0) > i) continue;
      places.push({ at: i, key: x.key, length: x.said.length });
      endOf.set(x.key, i + x.said.length);
    }
  }
  return places;
}

import { replacePath } from "../notes/paths.ts";
import { markdownLines, parseNote, valuesOf } from "../notes/note.ts";
import { dataOf, REPLACED, lineFact, strikeless, tableRows } from "../save/facts.ts";
import { rewriteLinks, unlink } from "./links.ts";

/**
 * What a change may do to the text it moves, besides keeping it word for word: the ways code itself rewrites a line,
 * which the comparison applies to the text before, and what a person's yes lets go (VU20).
 */
export interface LossRules {
  /** Link targets that point elsewhere after the change: a merged or moved note, a repaired link (VU12 VU11 VU41). */
  links?: Record<string, string>;
  /** Link targets that become plain words, with those words: the links to a note a person said yes to delete (VU20 VU43). */
  plain?: Record<string, string>;
  /** Text code replaced word for word, such as a path into the vault made a link (VU45). */
  subs?: [string, string][];
  /** Lines code removes or rewrites at their exact positions, before counting what remains (VU20 VU38). */
  lines?: Record<string, Record<number, string>>;
  /** Permitted field wording changes; raw facts are counted before these are applied (VU13 VU20). */
  fields?: Record<string, Record<number, string>>;
}

const LINK = /(`+)[^`]*?\1|\[\[([^\n]+?)\]\]/g;

/** Paragraphs and field/list values share one counter, so a whole value can move between them. */
interface Units { lines: Map<string, number>; blocks: Map<string, number>; data: Map<string, number>; links: Map<string, number> }
const more = (m: Map<string, number>, k: string, n = 1) => { if (k) m.set(k, (m.get(k) ?? 0) + n); };
const normal = (s: string) => s.replace(/\s+/g, " ").trim();
const frontOf = (text: string) => {
  const note = parseNote(text);
  return note.problem ? parseNote(`---\n${note.front.join("\n")}\n---`) : note;
};

interface TextUnit { text: string; field?: string; heading?: string; isHeading?: boolean; headings?: string[]; said?: string | null; block?: boolean }

/** Whole field/list values, body lines and paragraphs; Harvest also reads fact annotations and table spelling (HV40). */
export function readUnits(text: string, facts = false, frontText = frontOf(text).frontText, omitTitle = false): TextUnit[] {
  const note = parseNote(text);
  const fields = Object.entries(frontOf(text).fields).flatMap(([field, value]) => valuesOf(value).map((text) => ({ field, text: normal(text) })));
  const units: TextUnit[] = [...fields, ...frontText.map((text) => ({ field: "", text: normal(text) }))];
  const body = markdownLines(text.slice(note.bodyAt));
  const rows = tableRows(body.map((l) => l.line));
  let block: TextUnit[] = [], heading = "";
  let titled = false;
  const parents: { level: number; text: string }[] = [];
  const end = () => {
    if (block.length) units.push({ text: block.map((u) => u.text).join("\n"), block: true, headings: block[0]!.headings });
    block = [];
  };
  for (const [i, l] of body.entries()) {
    const fact = facts && !l.code ? lineFact(strikeless(l.line).replace(REPLACED, ""), rows.has(i)) : null;
    const line = normal(l.heading?.text ?? fact?.text ?? l.line);
    if (l.heading || !line) end();
    if (!line) continue;
    if (l.heading) {
      heading = line;
      while (parents.length && parents.at(-1)!.level >= l.heading.level) parents.pop();
      const title = l.heading.level === 1 && !titled;
      if (l.heading.level === 1) titled = true;
      if (!omitTitle || !title) parents.push({ level: l.heading.level, text: line });
    }
    const unit = { text: line, heading, isHeading: !!l.heading, headings: parents.map((h) => h.text), said: fact?.said };
    units.push(unit);
    block.push(unit);
    // A moved field keeps its label and its complete value (VU20).
    const value = !heading && !l.code ? line.match(/^[A-Za-z_][\w-]*: (.+)$/)?.[1] : undefined;
    if (value) units.push({ text: value, field: "" });
  }
  end();
  return units.filter((u) => u.text);
}

function unitsOf(texts: string[], r: LossRules, before: boolean, fieldLines: Record<number, string> = {}): Units {
  const u: Units = { lines: new Map(), blocks: new Map(), data: new Map(), links: new Map() };
  for (let text of texts) {
    if (before) for (const [from, to] of r.subs ?? []) text = markdownLines(text).map((l) => l.code ? l.line : replacePath(l.line, from, to)).join("\n");
    if (before) {
      text = rewriteLinks(text, (target) => r.links?.[target] ?? null);
      for (const [target, title] of Object.entries(r.plain ?? {})) text = unlink(text, target, title);
    }
    // Count raw facts before interpreting or rewriting any frontmatter.
    for (const [k, n] of dataOf(text, true)) more(u.data, k, n);
    const frontText = frontOf(text).frontText;
    const fields = [...Object.values(frontOf(text).fields).flatMap(valuesOf), ...frontText];
    if (before) text = text.split("\n").map((l, i) => fieldLines[i] ?? l).join("\n");
    const note = parseNote(text);
    for (const unit of readUnits(text, false, frontText, before)) {
      if (unit.block || unit.field !== undefined) more(u.blocks, JSON.stringify([unit.headings ?? [], unit.text]));
      if (!unit.block) more(u.lines, JSON.stringify([unit.headings ?? [], unit.text]));
    }
    // Count links before field wording changes, once whether they came from fields or the body.
    const all = [...fields, text.slice(note.bodyAt)].join("\n");
    for (const l of markdownLines(all)) if (!l.code) for (const m of l.line.matchAll(LINK))
      if (m[2] !== undefined) more(u.links, normal(m[2]));
  }
  return u;
}

/** Match occurrences of each text without letting overlapping ancestor sets reuse the same copy. */
function contextualCounts(was: Map<string, number>, now: Map<string, number>, blocks: boolean): Map<string, number> {
  const counts = new Map<string, number>();
  const wanted = new Map<string, { key: string; parents: string[]; copies: number }[]>();
  for (const [key, copies] of was) {
    const [parents, text]: [string[], string] = JSON.parse(key);
    wanted.set(text, [...(wanted.get(text) ?? []), { key, parents, copies }]);
  }
  const destinations = [...now].map(([key, copies]) => ({ unit: JSON.parse(key) as [string[], string], copies }));
  for (const [text, groups] of wanted) {
    const slots: { parents: string[]; owner?: string[] }[] = [];
    for (const { unit: [parents, block], copies } of destinations) {
      let found = blocks ? 0 : Number(block === text);
      if (blocks) {
        const lines = block.split("\n"), linesWanted = text.split("\n");
        for (let i = 0; i <= lines.length - linesWanted.length; i++) {
          if (linesWanted.every((line, j) => line === lines[i + j])) { found++; i += linesWanted.length - 1; }
        }
      }
      for (let i = 0; i < found * copies; i++) slots.push({ parents });
    }
    const place = (parents: string[], seen: Set<string[]>): boolean => {
      if (seen.has(parents)) return false;
      seen.add(parents);
      const eligible = slots.filter((slot) => parents.every((h) => slot.parents.includes(h)));
      const free = eligible.find((slot) => slot.owner === undefined);
      if (free) { free.owner = parents; return true; }
      // An earlier, less constrained copy can move to another slot to make room for this one.
      for (const slot of eligible) {
        if (place(slot.owner!, seen)) { slot.owner = parents; return true; }
      }
      return false;
    };
    for (const group of groups) for (let i = 0; i < group.copies; i++) if (place(group.parents, new Set())) more(counts, group.key);
  }
  return counts;
}

/** Compare one original with its destinations; every occurrence must land (VU20 VC26). */
export function lost(before: string, after: string[], r: LossRules = {}, fields: Record<number, string> = {}): string[] {
  const was = unitsOf([before], r, true, fields);
  const now = unitsOf(after, r, false);
  const out: string[] = [];
  for (const k of ["blocks", "lines", "data", "links"] as const) {
    const contextual = k === "blocks" || k === "lines";
    const counts = contextual ? contextualCounts(was[k], now[k], k === "blocks") : now[k];
    for (const [value, n] of was[k]) {
      if ((counts.get(value) ?? 0) >= n) continue;
      const [headings, text]: [string[], string] = contextual ? JSON.parse(value) : [[], value];
      if (k === "lines" && out.includes(`the block "${text}"`)) continue;
      out.push(k === "lines" ? `the line ${text} under ${headings.join(" > ") || "no heading"}` : k === "data" ? value : k === "links" ? `the link to ${value}` : `the block "${text}"`);
    }
  }
  return out;
}

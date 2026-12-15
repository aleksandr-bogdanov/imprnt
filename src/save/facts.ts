import { markdownLines, parseNote, type Field } from "../notes/note.ts";

// A changed fact is a plain edit: the line or table row the note holds is replaced by the new one, in its place, so a
// model changes one line of a long note without sending the whole note (IG45). git keeps the old line, and Undo brings
// it back. A fact the writer tells about another member carries who said it and when, which Save writes (SZ37):
//   - Dose: 75 mg (said 2026-11-12 by Mara Lind)

/** A changed fact, as the model hands it to the Save tool (IG45). */
export interface Fact {
  /** The line or table row of the note's body this fact changes, as the note holds it, with or without its list mark. */
  replaces: string;
  /** The new line or table row. */
  line: string;
  /** The frontmatter field that holds this fact's current value, and that value (X17). */
  field?: string;
  value?: Field;
  /** A fact the writer tells about another member: the Save tool writes who said it, the vault's person, and when, now (SZ37). */
  told?: boolean;
}

const STAMP = / \(said ([0-9][0-9 T:.Z+-]*?) by ([^()]*)\)$/;
const REF = / \^([A-Za-z0-9-]+)[ \t]*(?=\|?[ \t]*$)/;
const PREFIX = /^(?:[ \t]*(?:[-*+][ \t]+|\d+[.)][ \t]+|>[ \t]?))*[ \t]*/;
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const quote = (line: string) => line.match(/^ {0,3}(?:>[ \t]?)+/)?.[0] ?? "";
/** Whether a line is a table's separator row, the line under its header. */
export const isSeparator = (line: string) => SEPARATOR.test(line.slice(quote(line).length));

/** Which lines of a body are table rows, the header row too: both spellings, with and without outer pipes. */
export function tableRows(lines: string[]): Set<number> {
  const code = markdownLines(lines.join("\n")).map((l) => l.code);
  const depth = lines.map((l) => quote(l).split(">").length - 1);
  const text = lines.map((l) => l.slice(quote(l).length));
  const rows = new Set<number>();
  for (let i = 0; i + 1 < text.length; i++) {
    if (code[i] || code[i + 1] || depth[i] !== depth[i + 1] || !text[i]!.includes("|") || !SEPARATOR.test(text[i + 1]!)) continue;
    if (!text[i + 1]!.includes("|") && !/^\s*\|/.test(text[i]!)) continue;
    const single = cellsOf(text[i + 1]!).length === 1;
    rows.add(i);
    let j = i + 2;
    for (; j < text.length && !code[j] && depth[j] === depth[i] && text[j]!.trim() && (text[j]!.includes("|") || single); j++) rows.add(j);
    i = j - 1;
  }
  return rows;
}

/** Read only unescaped delimiters; cell bytes, including padding and escapes, stay unchanged. */
function cellsOf(row: string): string[] {
  const cells: string[] = [];
  const text = row.slice(quote(row).length);
  let start = 0, escaped = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && !escaped) { cells.push(text.slice(start, i)); start = i + 1; }
    escaped = text[i] === "\\" && !escaped;
  }
  cells.push(text.slice(start));
  if (text.trimStart().startsWith("|")) cells.shift();
  if (start > 0 && !cells[cells.length - 1]!.trim()) cells.pop();
  return cells;
}
const rowOf = (cells: string[]) => `|${cells.join("|")}|`;
const inCell = (cell: string, change: (text: string) => string) => cell.replace(/^(\s*)(.*?)(\s*)$/, (_, left, text, right) => left + change(text) + right);
/** A row as a list of its cells, its stamp and block mark taken off, so both table spellings name the same row. */
const rowKey = (row: string) => {
  const cells = cellsOf(row).map((c) => c.replace(REF, "").trim());
  const last = cells.reduce((k, c, i) => (c ? i : k), -1);
  if (last >= 0) cells[last] = cells[last]!.replace(STAMP, "").trim();
  return cells.join(" | ");
};
/** A changed fact's new line as Save writes it: one list mark off, since the replaced line's own prefix goes in front. */
const listless = (line: string) => line.trim().replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "");

/**
 * A line with who said it and when after it, as a told fact carries it: inside the last cell of a table row, so the
 * row keeps its columns, else at the line's end (SZ37).
 */
export function withStamp(line: string, said: string, by: string, row: boolean): string {
  const stamp = ` (said ${said} by ${by})`;
  if (!row) return `${line.replace(/\s+$/, "")}${stamp}`;
  const cells = cellsOf(line);
  cells[cells.length - 1] = inCell(cells[cells.length - 1]!, (c) => c + stamp);
  return quote(line) + rowOf(cells);
}

/** Who said a line and when, or null: the mark at its end, before a block mark, else at the end of a table row's last cell with text (SZ37). */
export function stampOf(line: string): { stamp: string; said: string; by: string } | null {
  const m = line.trimEnd().replace(REF, "").match(STAMP) ?? (line.includes("|") ? cellsOf(line).map((c) => c.trim()).filter(Boolean).pop()?.match(STAMP) : null);
  return m ? { stamp: m[0], said: m[1]!, by: m[2]! } : null;
}

/** The text without its last copy of a stamp. */
const unstamp = (text: string, stamp: string) => { const at = text.lastIndexOf(stamp); return at < 0 ? text : text.slice(0, at) + text.slice(at + stamp.length); };
/** A line without its stamp, its list mark and a row's spacing, so a told line is found however the model spaced it. */
const bare = (l: string) => { const s = stampOf(l); return (s ? unstamp(l, s.stamp) : l).trim().replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "").replace(/^\||\|$/g, "").replace(/\s*\|\s*/g, "|").trim(); };

/**
 * The text with who told each told line and when, inside the fact, in a table row's last cell (SZ37); or the told
 * lines it lacks. Only the body is searched, so a told line never lands in the frontmatter, and a code line is never
 * a fact. A line that carries a stamp already keeps it: a second one would be read as when it was said.
 */
export function markTold(text: string, told: string[], at: string, person: string): string | { missing: string[] } {
  if (!told.length) return text;
  const bodyAt = parseNote(text).bodyAt;
  const lines = text.slice(bodyAt).split("\n");
  const rows = tableRows(lines);
  const code = markdownLines(lines.join("\n")).map((l) => l.code);
  const missing: string[] = [];
  for (const t of told) {
    const hits = bare(t) === "" ? [] : lines.flatMap((l, i) => (!code[i] && bare(l) === bare(t) ? [i] : []));
    const i = hits.find((j) => !stampOf(lines[j]!)) ?? hits[0];
    if (i === undefined) { missing.push(t); continue; }
    if (!stampOf(lines[i]!)) { const cr = lines[i]!.endsWith("\r") ? "\r" : ""; lines[i] = withStamp(lines[i]!.replace(/\r$/, ""), at, person, rows.has(i)) + cr; }
  }
  return missing.length ? { missing } : text.slice(0, bodyAt) + lines.join("\n");
}

/** What is wrong with a fact as given, or null. */
export function factProblem(f: Fact): string | null {
  if (typeof f.replaces !== "string" || !f.replaces.trim()) return "a changed fact names the line it replaces";
  if (typeof f.line !== "string" || !f.line.trim() || f.line.includes("\n")) return "a changed fact's new line is one line of text";
  // A fence would turn the lines after it into code, or code into lines read as facts.
  if (/^(?:`{3,}|~{3,})/.test(listless(f.line))) return "a changed fact's new line is a fact, never a code block's fence";
  if ((f.field === undefined) !== (f.value === undefined)) return "a changed fact names its frontmatter field and the field's value together";
  if (f.field !== undefined && (typeof f.field !== "string" || !/^[A-Za-z_][\w-]*$/.test(f.field))) return `${JSON.stringify(f.field)} is not a frontmatter field's name, such as "status"`;
  if (f.value !== undefined && typeof f.value !== "string" && !(Array.isArray(f.value) && f.value.every((v) => typeof v === "string"))) return "a frontmatter field's value is text or a list of texts";
  return null;
}

/**
 * Applies changed facts to the body the note holds, in order: each replaces the line it names with its new line, keeping
 * that line's list mark or quote, and sets its frontmatter field. A line is found as written, then without its list
 * mark, then without its stamp; never in a code block. A told fact's new line carries who said it and when (IG45 SZ37).
 */
export function applyFacts(body: string, facts: Fact[], teller: { person: string; at: string } | null): { body: string; fields: Record<string, Field>; missing: string[] } {
  const lines = body.split("\n");
  const fields: Record<string, Field> = {};
  const missing: string[] = [];
  const content = (l: string) => l.slice(l.match(PREFIX)![0].length).replace(/\r$/, "").replace(REF, "");
  const stampless = (l: string) => { const s = stampOf(l); return s ? unstamp(l, s.stamp) : l; };
  for (const fact of facts) {
    const want = fact.replaces.trim();
    const code = markdownLines(lines.join("\n")).map((l) => l.code);
    const rows = tableRows(lines);
    const tiers: ((l: string, i: number) => boolean)[] = [
      (l, i) => rows.has(i) ? rowKey(l) === rowKey(want) : l.trim() === want || content(l).trim() === want,
      (l, i) => !rows.has(i) && stampless(content(l)).trim() === stampless(content(want)).trim(),
    ];
    let at = -1;
    for (const tier of tiers) if ((at = lines.findIndex((l, i) => !code[i] && tier(l, i))) >= 0) break;
    if (at < 0) { missing.push(want); continue; }
    const cr = lines[at]!.endsWith("\r") ? "\r" : "";
    const row = rows.has(at);
    const line = row ? quote(lines[at]!) + rowOf(cellsOf(fact.line.trim())) : `${lines[at]!.match(PREFIX)![0]}${listless(fact.line)}`;
    lines[at] = (fact.told && teller ? withStamp(line, teller.at, teller.person, row) : line) + cr;
    if (fact.field !== undefined) fields[fact.field] = fact.value!;
  }
  return { body: lines.join("\n"), fields, missing };
}

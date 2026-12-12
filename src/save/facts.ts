import { spanOf } from "../notes/time.ts";
import { wikiLink } from "../notes/links.ts";
import { fingerprintOf, markdownLines, parseNote, valuesOf, type Field } from "../notes/note.ts";

// How a changed fact sits in a note's body (IG13 IG45 X17). The current line carries when it was said and by whom, and
// a block mark other lines link to:
//   - Dose: 75 mg (said 2026-11-12 by Dr Rossi) ^f1a2b3c
// The line it replaced stays, struck through, with a link to the current line:
//   - ~~Dose: 50 mg (said 2026-10-01 by Dr Rossi)~~ (replaced by [[#^f1a2b3c]])
// In a table, the replaced row stays with each cell struck through, and the current row follows it; a row carries the
// time and a successor link to the containing note in its last cell. Vault Maintenance reads the replaced lines as history (VU43), with `isReplaced`.

/** A changed fact, as the model hands it to the Save tool with when it was said and who said it (IG45). */
export interface Fact {
  /** The line or table row of the note's body this fact changes, as the note holds it, with or without its list mark. */
  replaces: string;
  /** The new line or table row. */
  line: string;
  /** When it was said, such as "2026-11-12", "2026-11-12 15:30" or "2026-11-12T15:30:00+01:00". */
  said: string;
  /** Who said it: the writer of the message, or the source. */
  by: string;
  /** The frontmatter field that holds this fact's current value, and that value (X17). */
  field?: string;
  value?: Field;
  /** A fact the writer tells about another member: the Save tool sets who said it, the vault's person, and when, now (SZ37). */
  told?: boolean;
  /** The person's answer when the order cannot be told: which of the two is current (IG45 X10). */
  current?: "new" | "old";
}

/** A held current fact changes neither body nor fields; its time authorizes no addition (HV40). */
export type FactOutcome =
  | { fact: Fact; is: "current"; held?: true }
  | { fact: Fact; is: "older"; currentLine: string }
  | { fact: Fact; is: "unclear"; old: string };

const STAMP = / \(said ([0-9][0-9 T:.Z+-]*?) by ([^()]*)\)$/;
const REF = / \^([A-Za-z0-9-]+)[ \t]*(?=\|?[ \t]*$)/;
export const REPLACED = / \(replaced by \[\[[^\]\n]+\]\]\)/g;
const PREFIX = /^(?:[ \t]*(?:[-*+][ \t]+|\d+[.)][ \t]+|>[ \t]?))*[ \t]*/;
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const quote = (line: string) => line.match(/^ {0,3}(?:>[ \t]?)+/)?.[0] ?? "";
/** Whether a line is a table's separator row, the line under its header. */
export const isSeparator = (line: string) => SEPARATOR.test(line.slice(quote(line).length));

/** -1 when a was said before b, 1 after, 0 when the order cannot be told: the same moment, or a coarser one that holds the other. */
function order(a: string, b: string): number {
  const [x, y] = [spanOf(a)!, spanOf(b)!];
  if (x.end <= y.start) return -1;
  if (y.end <= x.start) return 1;
  return 0;
}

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
/** A row as a list of its cells, struck through or not, so both table spellings name the same row. */
const rowKey = (row: string, unstamped = false) => {
  // The cells as `stampOf` reads them, so its stamp comes off the text it was read from (IG45 SZ37).
  const cells = unmarkedCells(unmarked(row)).map((c) => c.trim());
  const s = unstamped ? stampOf(row) : null;
  const last = cells.reduce((k, c, i) => (c ? i : k), -1);
  if (s && last >= 0) cells[last] = unstamp(cells[last]!, s.stamp).trim();
  return cells.join(" | ");
};
const rowOf = (cells: string[]) => `|${cells.join("|")}|`;
const inCell = (cell: string, change: (text: string) => string) => cell.replace(/^(\s*)(.*?)(\s*)$/, (_, left, text, right) => left + change(text) + right);
const unmarkedCells = (row: string) => cellsOf(row).map((c) => inCell(c, (text) => text.replace(REF, "").replace(REPLACED, "")));
const strike = (text: string) => (text ? `~~${text}~~` : text);
/**
 * A replaced line's text struck through. A leading tilde is escaped, so the line never starts with three tildes, which
 * would open a code block and turn the lines after it into code (SZ37 IG45).
 */
const struck = (text: string) => `~~${text.startsWith("~") ? "\\" : ""}${text}~~`;
/** A changed fact's new line as Save writes it: one list mark off, since the replaced line's own prefix goes in front. */
const listless = (line: string) => line.trim().replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "");

/**
 * A line with who said it and when after it, as a changed fact carries it: inside the last cell of a table row, so the
 * row keeps its columns, else at the line's end (IG45 SZ37).
 */
export function withStamp(line: string, said: string, by: string, row: boolean): string {
  const stamp = ` (said ${said} by ${by})`;
  if (!row) return `${line.replace(/\s+$/, "")}${stamp}`;
  const cells = cellsOf(line);
  cells[cells.length - 1] = inCell(cells[cells.length - 1]!, (c) => c + stamp);
  return quote(line) + rowOf(cells);
}

/**
 * Who said a line and when, as every reader takes it, or null: with the line's strike marks and replaced-by marks taken
 * off, the mark at its end, before a block mark, trailing space and a `\r` aside, else at the end of a table row's last
 * cell with text. The order of facts, a harvest's check against an Undo and the check of a mark the model typed all read
 * it here, so a mark one of them reads is never one another misses (IG45 SZ37 HV40).
 */
export function stampOf(line: string): { stamp: string; said: string; by: string } | null {
  const l = unmarked(line);
  const m = l.trimEnd().replace(REF, "").match(STAMP) ?? (l.includes("|") ? unmarkedCells(l).map((c) => c.trim()).filter(Boolean).pop()?.match(STAMP) : null);
  return m ? { stamp: m[0], said: m[1]!, by: m[2]! } : null;
}
/**
 * A line without its strike marks, as every reader takes a struck line's text: the `\~` Save writes after an opening
 * `~~` when the text starts with a tilde (`struck`) goes with them, so the text reads as the line it replaced.
 */
export const strikeless = (line: string) => line.replace(/~~\\(?=~)/g, "~~").replace(/~~/g, "");
/** A line with its strike marks and replaced-by marks taken off, as `stampOf` reads it. */
const unmarked = (line: string) => strikeless(line).replace(REPLACED, "");
/** The text without its last copy of a stamp. */
const unstamp = (text: string, stamp: string) => { const at = text.lastIndexOf(stamp); return at < 0 ? text : text.slice(0, at) + text.slice(at + stamp.length); };
/** A line as `stampOf` reads it, without its stamp: how a changed fact named without its stamp finds its line (IG45 SZ37). */
const stampFree = (line: string) => { const s = stampOf(line); return s ? unstamp(unmarked(line), s.stamp) : unmarked(line); };
/** Whether a line carries a stamp, read by `stampOf` itself, so a quick look never misses a mark a reader takes (SZ37). */
const hasStamp = (lines: string[]) => lines.some((l) => stampOf(l) !== null);

/** A line without its stamp, its line ending, list mark and a row's spacing aside, so a note's CRLF line is the same line in LF. */
const bare = (l: string) => { const s = stampOf(l); return (s ? unstamp(l, s.stamp) : l).trim().replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "").replace(/^\||\|$/g, "").replace(/\s*\|\s*/g, "|").trim(); };
/** A line and its stamp as a note holds them, or null for a line without one. */
const heldAs = (l: string) => { const s = stampOf(l)?.stamp; return s ? `${bare(l)}\n${s}` : null; };

/**
 * Each line outside a code block that holds a stamp, by its index, keyed as the line with its stamp: no reader takes a
 * code line as a fact, so a stamp there is never held and never checked (SZ37). A body with no line `stampOf` reads a
 * stamp on is never read further.
 */
function stampKeys(lines: string[]): Map<number, string> {
  const keys = new Map<number, string>();
  if (!hasStamp(lines)) return keys;
  const code = markdownLines(lines.join("\n")).map((l) => l.code);
  lines.forEach((l, i) => { const k = code[i] ? null : heldAs(l); if (k) keys.set(i, k); });
  return keys;
}

/** Every stamped line the notes' bodies hold, each with its stamp: the lines a text may keep word for word, in that note or another (SZ37). */
export function stampedLines(texts: Iterable<string>): Set<string> {
  const keys = new Set<string>();
  for (const t of texts) if (hasStamp(t.split("\n"))) for (const k of stampKeys(t.slice(parseNote(t).bodyAt).split("\n")).values()) keys.add(k);
  return keys;
}

/** The stamped lines of the notes, read once, and only when a line's stamp is not its own note's (SZ37). */
export function heldIn(texts: () => Iterable<string>): () => Set<string> {
  let held: Set<string> | undefined;
  return () => (held ??= stampedLines(texts()));
}

/**
 * The lines carrying a stamp that neither `prior`, the note before this write, nor another note of the vault held on
 * that same line; `vault` is read at most once, and only when `prior` lacks a line (SZ37).
 */
function typedIn(lines: string[], prior: string, vault: () => Set<string>, skip: Set<number> = new Set()): number[] {
  const held = stampedLines([prior]);
  let inVault: Set<string> | undefined;
  return [...stampKeys(lines)].filter(([i, k]) => !skip.has(i) && !held.has(k) && !(inVault ??= vault()).has(k)).map(([i]) => i);
}

/**
 * The lines of a body the model gave, or that Core puts in a body from outside one, that carry a stamp no note held on
 * that line: the vault writes that mark, never the model. Vault Maintenance checks with this, Save and a split's shared
 * half through `markTold`, the same pass, each on the text before Core rewrites a link in it (SZ37).
 */
export function typedStamps(body: string, vault: () => Set<string>, prior = "", skip?: Set<number>): string[] {
  const lines = body.split("\n");
  return typedIn(lines, prior, vault, skip).map((i) => lines[i]!.trim());
}

/**
 * The text with who told each told line and when, inside the fact, as a changed fact carries it: in a table row's
 * last cell (SZ37 IG45); or the told lines it lacks, and the lines carrying a stamp no note held on them. Only the body
 * is searched, so a told line never lands in the frontmatter. A told line is matched with any stamp taken off both
 * sides, to the first such line without a stamp, so a fact told again next to an earlier stamped copy is stamped too. A
 * line that carries a stamp already keeps it, never stamped again, since a second one would be read as when it was
 * said. With `every`, for a text the model gave whole, every body line, told or not, keeps a stamp only where `prior`,
 * the note before this write, or another note of the vault, read through `vault` only when `prior` lacks the line,
 * held that same line with that same stamp: copying a held line keeps its provenance, while the vault writes every new
 * mark, never the model. Without it, as for a changed fact the save stamped itself, a stamp is kept as it is. Save and
 * a split's shared half both stamp this way.
 */
export function markTold(text: string, told: string[], at: string, person: string, prior: string, every = false, vault: () => Set<string> = () => new Set()): string | { missing: string[]; stamped: string[] } {
  const bodyAt = parseNote(text).bodyAt;
  const lines = text.slice(bodyAt).split("\n");
  const rows = tableRows(lines);
  const code = told.length ? markdownLines(lines.join("\n")).map((l) => l.code) : [];
  const missing: string[] = [];
  const marked = new Set<number>();
  for (const t of told) {
    // A code line is never a fact, so a told line is never one.
    const hits = bare(t) === "" ? [] : lines.flatMap((l, i) => (!code[i] && bare(l) === bare(t) ? [i] : []));
    const i = hits.find((j) => !stampOf(lines[j]!)) ?? hits[0];
    if (i === undefined) { missing.push(t); continue; }
    if (!stampOf(lines[i]!)) { const cr = lines[i]!.endsWith("\r") ? "\r" : ""; lines[i] = withStamp(lines[i]!.replace(/\r$/, ""), at, person, rows.has(i)) + cr; marked.add(i); }
  }
  const stamped = every ? typedIn(lines, prior, vault, marked).map((i) => lines[i]!.trim()) : [];
  return missing.length || stamped.length ? { missing, stamped } : text.slice(0, bodyAt) + lines.join("\n");
}

/** A body line or table row that a later fact replaced. */
export function isReplaced(line: string): boolean {
  if (/^\s*\|/.test(line.slice(quote(line).length)) || (line.includes("|") && cellsOf(line).length > 1)) {
    const cells = unmarkedCells(line).map((c) => c.trim()).filter(Boolean);
    return cells.length > 0 && cells.every((c) => c.startsWith("~~") && c.endsWith("~~"));
  }
  return line.slice(line.match(PREFIX)![0].length).startsWith("~~");
}

/** Save's mark at a struck line's end naming the line that took its place by its block mark, before the line's own mark. */
const SUCCESSOR = / \(replaced by \[\[#\^([A-Za-z0-9-]+)\]\]\)(?: \^[A-Za-z0-9-]+)?[ \t]*$/;

/**
 * The line that took a struck line's place: for a table row the row under it, else the line Save's own mark names, never
 * a link the fact itself holds; null when there is none. That line may be struck in turn, by a later change (IG45).
 */
export function successorOf(lines: string[], i: number, rows: Set<number>): number | null {
  if (rows.has(i)) return rows.has(i + 1) ? i + 1 : null;
  const ref = SUCCESSOR.exec(lines[i]!.replace(/\r$/, ""))?.[1];
  const at = ref ? lines.findIndex((l, j) => j !== i && parse(l).ref === ref) : -1;
  return at < 0 ? null : at;
}

/**
 * A body line or table row as a harvest compares it with what a person undid: its words without the list mark, the
 * block mark and the time it was said, whitespace made single, with that time; null for a blank or replaced line (HV40).
 */
export function lineFact(line: string, row = /^\s*\|/.test(line)): { text: string; said: string | null } | null {
  if (!line.trim() || isReplaced(line)) return null;
  const one = (t: string) => t.replace(/\s+/g, " ").trim();
  const s = stampOf(line);
  if (row) {
    const cells = unmarkedCells(line.replace(/\r$/, "")).map((c) => c.trim());
    const last = cells.reduce((k, c, i) => (c ? i : k), -1);
    if (s && last >= 0) cells[last] = unstamp(cells[last]!, s.stamp);
    return { text: one(cells.join(" | ")), said: s?.said ?? null };
  }
  const p = parse(line);
  return { text: one((s ? unstamp(p.content, s.stamp) : p.content).replace(/^(?:[-*+]|\d+[.)])[ \t]+/, "")), said: p.said };
}

interface Parsed { prefix: string; content: string; ref: string | null; said: string | null }

function parse(line: string): Parsed {
  const prefix = line.match(PREFIX)![0];
  let content = line.slice(prefix.length).replace(/\r$/, "");
  const ref = content.match(REF)?.[1] ?? null;
  if (ref) content = content.replace(REF, "");
  return { prefix, content, ref, said: stampOf(line)?.said ?? null };
}

/** What is wrong with a fact as given, or null. */
export function factProblem(f: Fact): string | null {
  if (typeof f.replaces !== "string" || !f.replaces.trim()) return "a changed fact names the line it replaces";
  if (typeof f.line !== "string" || !f.line.trim() || f.line.includes("\n")) return "a changed fact's new line is one line of text";
  // A fence would turn the lines after it into code, or code into lines read as facts, read on the line Save writes (SZ37).
  if (/^(?:`{3,}|~{3,})/.test(listless(f.line))) return "a changed fact's new line is a fact, never a code block's fence";
  if (typeof f.said !== "string" || !spanOf(f.said)) return `when a fact was said is a real date or time, such as "2026-11-12" or "2026-11-12 15:30", not ${JSON.stringify(f.said)}`;
  if (typeof f.by !== "string" || !f.by.trim() || /[()\n|]/.test(f.by)) return "who said a fact is a name, without brackets";
  if (f.current !== undefined && f.current !== "new" && f.current !== "old") return "the person's answer on which fact is current is \"new\" or \"old\"";
  if ((f.field === undefined) !== (f.value === undefined)) return "a changed fact names its frontmatter field and the field's value together";
  if (f.field !== undefined && (typeof f.field !== "string" || !/^[A-Za-z_][\w-]*$/.test(f.field))) return `${JSON.stringify(f.field)} is not a frontmatter field's name, such as "status"`;
  if (f.value !== undefined && typeof f.value !== "string" && !(Array.isArray(f.value) && f.value.every((v) => typeof v === "string"))) return "a frontmatter field's value is text or a list of texts";
  return null;
}

/**
 * Applies changed facts to the body the note holds. The fact said later is current, whichever save came first; the
 * older one stays in the body, struck through, with a link to the current line. A fact whose order cannot be told, such
 * as against a line with no time, changes nothing and is answered as unclear, unless the person said which is current.
 * Only a current fact sets its frontmatter field (IG45 IG13 X17). `wrote` holds the lines of the new body Save wrote, so
 * Save can check the rest of the body as it was put together (SZ37).
 */
export function applyFacts(id: string, body: string, facts: Fact[]): { body: string; fields: Record<string, Field>; outcomes: FactOutcome[]; missing: string[]; wrote: Set<number> } {
  const lines = body.split("\n");
  const wrote = lines.map(() => false);
  const fields: Record<string, Field> = {};
  const outcomes: FactOutcome[] = [];
  const missing: string[] = [];
  for (const fact of facts) {
    const held = heldAlready(lines, fact);
    if (held) { outcomes.push(held.is === "current" ? { ...held, held: true } : held); continue; }
    const want = fact.replaces.trim();
    const code = markdownLines(lines.join("\n")).map((l) => l.code);
    const rows = tableRows(lines);
    // The line named most exactly wins, wherever it stands: as written, then with only its stamp off, and only then with
    // the strike marks off too, which an earlier line with a hand-written strike may match as well.
    const open = (i: number) => !code[i] && !isReplaced(lines[i]!);
    const stampOff = (content: string) => { const s = stampOf(content); return s ? unstamp(content, s.stamp) : content; };
    const tiers: ((l: string, i: number) => boolean)[] = [
      (l, i) => rows.has(i) ? [rowKey(l), rowKey(l, true)].includes(rowKey(want)) : [l.trim(), parse(l).content.trim()].includes(want),
      (l, i) => !rows.has(i) && stampOff(parse(l).content).trim() === want,
      (l, i) => !rows.has(i) && stampFree(parse(l).content).trim() === unmarked(want).trim(),
    ];
    let at = -1;
    for (const tier of tiers) if ((at = lines.findIndex((l, i) => open(i) && tier(l, i))) >= 0) break;
    if (at < 0) { missing.push(want); continue; }
    const row = rows.has(at);
    const oldSaid = stampOf(lines[at]!)?.said ?? null;
    const now = fact.said.trim();
    let is = oldSaid === null || !spanOf(oldSaid) ? 0 : -order(oldSaid, now);
    if (fact.current) is = fact.current === "new" ? 1 : -1;
    if (is === 0) { outcomes.push({ fact, is: "unclear", old: lines[at]!.trim() }); continue; }
    const stamp = ` (said ${now} by ${fact.by.trim()})`;
    if (row) {
      const prefix = quote(lines[at]!);
      const cells = cellsOf(withStamp(fact.line, now, fact.by.trim(), true));
      const current = is > 0 ? cells : unmarkedCells(lines[at]!);
      const replaced = (is > 0 ? unmarkedCells(lines[at]!) : cells).map((c) => inCell(c, strike));
      replaced[replaced.length - 1] = inCell(replaced[replaced.length - 1]!, (c) => `${c} (replaced by ${wikiLink(id, undefined, true)})`);
      lines.splice(at, 1, prefix + rowOf(replaced), prefix + rowOf(current));
      wrote.splice(at, 1, true, true);
      if (is > 0 && fact.field !== undefined) fields[fact.field] = fact.value!;
      outcomes.push(is > 0 ? { fact, is: "current" } : { fact, is: "older", currentLine: lines[at + 1]! });
      continue;
    }
    const old = parse(lines[at]!);
    const stamped = `${listless(fact.line)}${stamp}`;
    if (is > 0) {
      const ref = "f" + fingerprintOf(`${id}\0${fact.line}\0${now}`).slice(0, 6);
      // The replaced line keeps its own block mark, so a line replaced earlier still links to it.
      lines.splice(at, 1, `${old.prefix}${struck(old.content)} (replaced by ${wikiLink(`#^${ref}`)})${old.ref ? ` ^${old.ref}` : ""}`, `${old.prefix}${stamped} ^${ref}`);
      wrote.splice(at, 1, true, true);
      if (fact.field !== undefined) fields[fact.field] = fact.value!;
      outcomes.push({ fact, is: "current" });
    } else {
      const ref = old.ref ?? "f" + fingerprintOf(`${id}\0${old.content}`).slice(0, 6);
      lines.splice(at, 1, `${old.prefix}${struck(stamped)} (replaced by ${wikiLink(`#^${ref}`)})`, `${old.prefix}${old.content} ^${ref}`);
      wrote.splice(at, 1, true, true);
      outcomes.push({ fact, is: "older", currentLine: old.content });
    }
  }
  return { body: lines.join("\n"), fields, outcomes, missing, wrote: new Set(wrote.flatMap((w, i) => (w ? [i] : []))) };
}

/**
 * The outcome of a fact the body holds already, said at the same time by the same writer, current or replaced, so a
 * fact read again is never written twice (HV38 IG45); null when it does not hold it.
 */
function heldAlready(lines: string[], fact: Fact): FactOutcome | null {
  const stamp = ` (said ${fact.said.trim()} by ${fact.by.trim()})`;
  const rows = tableRows(lines);
  if (rows.size) {
    const cells = cellsOf(fact.line);
    cells[cells.length - 1] = inCell(cells[cells.length - 1]!, (c) => c + stamp);
    const row = lines.find((l, i) => rows.has(i) && rowKey(l) === rowKey(rowOf(cells)));
    if (row) {
      const ref = row.match(/\[\[[^\]]*#\^([A-Za-z0-9-]+)\]\]/)?.[1];
      const successor = ref ? lines.find((l) => l.match(REF)?.[1] === ref) : lines.slice(lines.indexOf(row) + 1).find((l) => !isReplaced(l));
      return isReplaced(row) ? { fact, is: "older", currentLine: successor?.trim() ?? "" } : { fact, is: "current" };
    }
  }
  const stamped = `${listless(fact.line)}${stamp}`;
  for (const l of lines) {
    const c = parse(l).content;
    if (c === stamped) return { fact, is: "current" };
    if (c.match(REPLACED) && c.replace(REPLACED, "") === struck(stamped)) {
      const ref = c.match(/\[\[[^\]]*#\^([A-Za-z0-9-]+)\]\]/)?.[1];
      return { fact, is: "older", currentLine: parse(lines.find((x) => ref && parse(x).ref === ref) ?? "").content };
    }
  }
  return null;
}

// A number or ID is a whole run of letters, digits and underscores that holds a digit, with its sign, joined by . , : / -.
const TOKEN = /(?<![\p{L}\p{N}_])[-+−]?[\p{L}\p{N}_]+(?:[.,:/-][\p{L}\p{N}_]+)*/gu;

/** The numbers and IDs of a text and its table rows, each counted as often as it occurs (IG14). */
export function dataOf(body: string, raw = false): Map<string, number> {
  const count = new Map<string, number>();
  const add = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);
  // Save excludes its fact pointers; Maintenance counts every token in the raw note (VU20).
  const lines = body.split("\n").map((l) => raw ? l : l.replace(REF, "").replace(REPLACED, "").replace(/\[\[#\^[A-Za-z0-9-]+\]\]/g, ""));
  for (const m of lines.join("\n").matchAll(TOKEN)) if (/\p{N}/u.test(m[0])) add(m[0]);
  for (const i of tableRows(lines)) add(`row ${rowKey(lines[i]!)}`);
  return count;
}

/** What a split must keep of a note (SZ30). */
export interface NoteData {
  /** Block marks and whole tables: each in exactly one half, as often as the note holds it. */
  once: Map<string, number>;
  /** Every number and ID of the body: never fewer in the halves. */
  body: Map<string, number>;
  /** Every number and ID of the frontmatter values: each at least once in the halves, however often the note repeats it. */
  fields: Map<string, number>;
  /**
   * The same values but the summary's: a body value a half moves into a field such as `policy` still counts toward the
   * body's count, one the summary restates never does, since a summary is in addition to the data, never instead of it.
   */
  stated: Map<string, number>;
}

/**
 * What a split must keep of a whole note (SZ30), by the marks code can tell without judging meaning. A number or ID is
 * a run that holds a digit or two capitals, such as `ABCD-EFGH`, counted in the body, and apart from it in every
 * frontmatter value but `source`, which names a record, and `updated`, the note's change date, which a split may set
 * anew: a summary restates the body, so each half writes its own. A link's target
 * names a note or a record, no data; the words it shows are the note's. Block marks and tables, each table one block
 * from its header to its last row as written, land in exactly one half. What code cannot tell, such as a lowercase ID,
 * the model keeps.
 */
export function noteData(text: string): NoteData {
  const n = parseNote(text);
  const data: NoteData = { once: new Map(), body: new Map(), fields: new Map(), stated: new Map() };
  const add = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const idsIn = (into: Map<string, number>) => (t: string) => {
    for (const m of t.replace(/\[\[[^\]\n|]*(?:\|([^\]\n]*))?\]\]/g, (_, shown: string | undefined) => ` ${shown ?? ""} `).matchAll(TOKEN)) if (/\p{N}|\p{Lu}.*\p{Lu}/u.test(m[0])) add(into, m[0]);
  };
  const ids = idsIn(data.body);
  for (const [k, v] of Object.entries(n.fields)) {
    if (k === "source" || k === "updated") continue;
    valuesOf(v).forEach(idsIn(data.fields));
    if (k !== "summary") valuesOf(v).forEach(idsIn(data.stated));
  }
  const lines = n.body.split("\n");
  const rows = tableRows(lines);
  // A table's separator line is no row, but part of its table: the block runs from its header to its last row.
  const inTable = (i: number) => rows.has(i) || (rows.has(i - 1) && !rows.has(i - 2) && SEPARATOR.test(lines[i]!.slice(quote(lines[i]!).length)));
  let table: string[] = [];
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && inTable(i)) { table.push(lines[i]!.trim()); ids(lines[i]!); continue; }
    if (table.length) add(data.once, `table ${table.join("\n")}`);
    table = [];
    if (i === lines.length) break;
    for (const m of lines[i]!.matchAll(/(?<!\S)\^([A-Za-z0-9-]+)(?=\s*$|\s*\|)/gm)) add(data.once, `^${m[1]}`);
    ids(lines[i]!);
  }
  return data;
}

/**
 * What an update drops from a note's body: each number, ID and table row the body holds fewer times after than before.
 * What the person asked to remove is taken off one occurrence for each time it is named; a named row takes its own
 * numbers with it (IG14 X11). A row is named "row a | b".
 */
export function dropped(before: string, after: string, asked: string[] = []): string[] {
  const lost = dataOf(before);
  for (const [k, n] of dataOf(after)) lost.set(k, (lost.get(k) ?? 0) - n);
  const take = (k: string) => lost.set(k, (lost.get(k) ?? 0) - 1);
  for (const a of asked) {
    const row = a.startsWith("row ");
    const text = a.replace(/^row /, "").trim();
    if (row || text.includes("|")) {
      take(`row ${rowKey(text)}`);
      for (const m of rowKey(text).matchAll(TOKEN)) if (/\p{N}/u.test(m[0])) take(m[0]);
    } else {
      for (const m of text.matchAll(TOKEN)) if (/\p{N}/u.test(m[0])) take(m[0]);
    }
  }
  return [...lost].filter(([, n]) => n > 0).map(([k]) => k);
}

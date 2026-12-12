import { createHash } from "node:crypto";
import { readLink } from "./links.ts";

// A note is a markdown file in `wiki/`: frontmatter fields between two `---` lines, then a body whose first `# heading`
// is its title (IG19). The frontmatter reader takes the YAML forms notes use: plain, quoted and null values, lists
// written `[a, b]` or as `- item` lines, `#` comments, and `>` or `|` text over several lines. Anything else is named
// with its line as not parsing, never guessed at, so the Save tool can refuse it and Vault Maintenance repair it.

export type Field = string | string[];

export interface Note {
  fields: Record<string, Field>;
  /** The first `# heading` outside code, or null when the note has none (IG19). */
  title: string | null;
  /** Everything after the frontmatter. */
  body: string;
  /** Why the frontmatter does not parse, naming the first line that does not, or null when it parses (IG48 VU13). */
  problem: string | null;
  /**
   * The frontmatter's lines as written, and where the text after them starts in the text as given, line endings and
   * all, so a change to the body keeps every other byte. Frontmatter with no closing line runs to the title, the first
   * `# ` line, so a repair can tell what it was meant to hold (VU13).
   */
  front: string[];
  bodyAt: number;
  /** Successfully read frontmatter fields, as half-open line ranges within front. */
  fieldLines: Record<string, [number, number]>;
  /** Comments and rejected entries that are not represented by parsed field values. */
  frontText: string[];
}

export function parseNote(text: string): Note {
  // A byte order mark that an editor puts before the first --- is no text of the note.
  const bom = text.startsWith("\uFEFF") ? 1 : 0;
  const lines = text.slice(bom).replace(/\r\n/g, "\n").split("\n");
  const fields: Record<string, Field> = {};
  const fieldLines: Record<string, [number, number]> = {};
  const frontText: string[] = [];
  let start = 0;
  let front: string[] = [];
  let problem: string | null = null;
  let after = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end < 0) {
      problem = "the frontmatter has no closing --- line";
      const title = lines.findIndex((l, i) => i > 0 && /^#\s/.test(l));
      front = lines.slice(1, title < 0 ? lines.length : title);
      after = title < 0 ? lines.length : title;
    } else {
      front = lines.slice(1, end);
      problem = readFields(front, fields, fieldLines, frontText);
      start = end + 1;
      after = start;
    }
  }
  const body = lines.slice(start).join("\n");
  const title = markdownLines(body).find((l) => l.heading?.level === 1)?.heading!.text ?? null;
  const raw = text.slice(bom).split("\n");
  const bodyAt = Math.min(text.length, bom + raw.slice(0, after).reduce((n, l) => n + l.length + 1, 0));
  return { fields, title, body, problem, front, bodyAt, fieldLines, frontText };
}

const KEY = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/;
const ITEM = /^[ \t]*-(?:[ \t]+(.*))?$/;
const skipped = (line: string) => !line.trim() || /^[ \t]*#/.test(line);

/** Reads the fields into `fields`, skipping each line that does not parse, and names the first such line. */
function readFields(lines: string[], fields: Record<string, Field>, spans: Note["fieldLines"], unread: string[]): string | null {
  let problem: string | null = null;
  const bad = (i: number) => {
    problem ??= `line ${i + 2} does not parse: ${lines[i]}`;
    unread.push(lines[i]!.replace(/^[\w-]+:\s*/, ""));
  };
  const keepComment = (text: string) => { const c = text.trim(); if (c.startsWith("#")) unread.push(c); };
  for (let i = 0; i < lines.length; i++) {
    if (skipped(lines[i]!)) { keepComment(lines[i]!); continue; }
    const m = lines[i]!.match(KEY);
    if (!m || m[1]! in fields) { bad(i); continue; }
    const start = i;
    const raw = m[2] ?? "";
    const block = raw.match(/^([|>])([+-]?)[ \t]*(?:#.*)?$/);
    if (block) {
      keepComment(raw.slice(raw.indexOf("#")));
      const text: string[] = [];
      while (i + 1 < lines.length && (!lines[i + 1]!.trim() || /^[ \t]/.test(lines[i + 1]!))) text.push(lines[++i]!);
      fields[m[1]!] = blockText(text, block[1] === ">", block[2]!);
      spans[m[1]!] = [start, i + 1];
      continue;
    }
    if (comment(raw)) {
      keepComment(raw);
      // No value on the key's line: a list of `- item` lines may follow, else the field is empty.
      const items: string[] = [];
      while (i + 1 < lines.length && (skipped(lines[i + 1]!) || ITEM.test(lines[i + 1]!))) {
        const item = lines[++i]!.match(ITEM);
        if (!item) { keepComment(lines[i]!); continue; }
        const v = scalar(item[1] ?? "", false, keepComment);
        if (v === undefined) bad(i);
        else if (v) items.push(v);
      }
      fields[m[1]!] = items.length ? items : "";
      spans[m[1]!] = [start, i + 1];
      continue;
    }
    const v = value(raw, keepComment);
    if (v === undefined) bad(i);
    else { fields[m[1]!] = v; spans[m[1]!] = [start, i + 1]; }
  }
  return problem;
}

/** True when a rest of a line holds nothing but spaces and a `#` comment. */
const comment = (rest: string) => /^[ \t]*(?:#.*)?$/.test(rest);

/** One `[[link]]` written without quotes is a value, not a YAML list. */
const LINK = /^\[\[[^\]]+\]\]/;

function value(raw: string, keepComment: (rest: string) => void): Field | undefined {
  const v = raw.trim();
  const link = v.match(LINK)?.[0];
  if (!v.startsWith("[") || (link && comment(v.slice(link.length)))) return scalar(v, false, keepComment);
  const { end, items: parts } = flow(v);
  if (end < 0 || !comment(v.slice(end + 1))) return undefined;
  const items = parts.map((s) => scalar(s.trim(), true));
  if (items.some((s) => s === undefined)) return undefined;
  keepComment(v.slice(end + 1));
  return (items as string[]).filter((s) => s !== "");
}

/**
 * A plain, quoted or null value, or undefined when it is none of these. A `#` after a space starts a comment; inside a
 * flow list nothing is a comment.
 */
function scalar(raw: string, inFlow = false, keepComment: (rest: string) => void = () => {}): string | undefined {
  const v = raw.trim();
  const q = v[0];
  if (q === '"' || q === "'") {
    let end = 1;
    for (; end < v.length; end++) {
      if (q === '"' && v[end] === "\\") end++;
      else if (v[end] === q) { if (q === "'" && v[end + 1] === "'") end++; else break; }
    }
    if (end >= v.length || !(inFlow ? !v.slice(end + 1).trim() : comment(v.slice(end + 1)))) return undefined;
    const inner = v.slice(0, end + 1);
    let parsed: string;
    try { parsed = q === "'" ? inner.slice(1, -1).replace(/''/g, "'") : JSON.parse(inner); } catch { return undefined; }
    keepComment(v.slice(end + 1));
    return parsed;
  }
  const link = v.match(LINK)?.[0];
  if (link) {
    if (!comment(v.slice(link.length))) return undefined;
    keepComment(v.slice(link.length));
    return link;
  }
  const end = inFlow ? -1 : v.search(/(^|[ \t])#/);
  const plain = (end < 0 ? v : v.slice(0, end)).trim();
  // These start YAML that notes do not use (maps, anchors, tags, text blocks), and ": " starts a map.
  if (/^[[\]{}&*!|>%@`]/.test(plain) || /:([ \t]|$)/.test(plain)) return undefined;
  if (end >= 0) keepComment(v.slice(end));
  return /^(?:~|null|Null|NULL)$/.test(plain) ? "" : plain;
}

/**
 * Walks a flow list from its opening bracket and returns the index of the bracket that closes it, or -1, and its items.
 * A quote opens only at an item's start, so an apostrophe inside a word is a letter; brackets and commas inside quotes
 * or a link's brackets do not count.
 */
function flow(v: string): { end: number; items: string[] } {
  const items: string[] = [];
  let cur = "";
  let quote = "";
  let depth = 0;
  for (let i = 0; i < v.length; i++) {
    const ch = v[i]!;
    if (quote) {
      // A backslash in double quotes escapes the next character, as JSON and YAML read it.
      if (quote === '"' && ch === "\\" && i + 1 < v.length) { cur += ch + v[++i]; continue; }
      if (ch === quote) quote = "";
      cur += ch;
      continue;
    }
    if ((ch === '"' || ch === "'") && !cur.trim()) quote = ch;
    else if (ch === "[" && depth++ === 0) continue;
    else if (ch === "]" && --depth === 0) { items.push(cur); return { end: i, items }; }
    else if (ch === "," && depth === 1) { items.push(cur); cur = ""; continue; }
    cur += ch;
  }
  return { end: -1, items };
}

/** The text of a `>` (folded) or `|` (literal) block, its lines' common indent removed, ended as its `-` or `+` says. */
function blockText(lines: string[], folded: boolean, chomp: string): string {
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)![0].length));
  const body = lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
  let text = folded ? body.join("\n").replace(/([^\n])\n(?=[^\n])/g, "$1 ").replace(/\n(\n+)/g, "$1") : body.join("\n");
  const trailing = text.match(/\n*$/)![0];
  text = text.slice(0, text.length - trailing.length);
  if (!text) return "";
  return chomp === "-" ? text : chomp === "+" ? text + "\n" + trailing : text + "\n";
}

export interface MarkdownLine {
  line: string;
  /** In a fenced or an indented code block. */
  code: boolean;
  /** The line's `#` heading, outside code. */
  heading: { level: number; text: string } | null;
}

/**
 * Each line of a markdown text, with whether it is code and its heading, so links, the title, the Archive section and
 * the note shapes all read code the same way. A line indented four spaces is code after a blank line, unless it
 * continues a list.
 */
export function markdownLines(text: string): MarkdownLine[] {
  let fence = "";
  let indented = false;
  let inList = false;
  let blankBefore = true;
  return text.split("\n").map((raw): MarkdownLine => {
    const line = raw.replace(/\r$/, "");
    const blank = !line.trim();
    const open = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    let code = true;
    if (fence) {
      if (open && open[0] === fence[0] && open.length >= fence.length) fence = "";
    } else if (open) {
      fence = open;
    } else if (!blank && /^(?: {4}|\t)/.test(line) && (indented || (blankBefore && !inList))) {
      indented = true;
    } else {
      code = indented && blank;
      if (!blank) {
        indented = false;
        if (/^\s*(?:[-*+]|\d+[.)])(?:\s|$)/.test(line)) inList = true;
        else if (blankBefore && !/^\s/.test(line)) inList = false;
      }
    }
    blankBefore = blank;
    const h = code ? null : line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
    return { line: raw, code, heading: h ? { level: h[1]!.length, text: h[2]! } : null };
  });
}

const INLINE_CODE = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;

/** Change only text between code spans, preserving every byte of each span. */
export function mapInlineText(line: string, change: (text: string) => string): string {
  let at = 0, out = "";
  for (const m of line.matchAll(INLINE_CODE)) {
    out += change(line.slice(at, m.index)) + m[0];
    at = m.index! + m[0].length;
  }
  return out + change(line.slice(at));
}

/** The text with code blocks removed and inline code masked out, since a link inside code is not a link (VC11). */
export function outsideCode(text: string): string {
  return markdownLines(text).map((l) => (l.code ? "" : l.line.replace(INLINE_CODE, "\u0000"))).join("\n");
}

/**
 * The targets of the `[[links]]` in a text outside code, an embed's `![[...]]` among them: each read up to its `]]` or
 * `|`, so a path with spaces, brackets or commas stays whole, and without its `#heading` or `#page` part.
 */
export function linksIn(text: string): string[] {
  return [...outsideCode(text).matchAll(/\[\[([^\n]+?)\]\]/g)].map((m) => readLink(m[1]!).path.split("#")[0]!.trim()).filter(Boolean);
}

/** The values of a field, one or many. */
export const valuesOf = (f: Field | undefined): string[] => (f === undefined ? [] : Array.isArray(f) ? f : f ? [f] : []);

/**
 * A body split into its Archive sections and the rest. An Archive section is a heading named Archive, down to the next
 * heading of the same or a higher level; its links are the allowed pointers into the raw records (IG50 VC42).
 */
export function splitArchive(body: string): { rest: string; archive: string } {
  const rest: string[] = [];
  const archive: string[] = [];
  let level = 0;
  for (const { line, heading: h } of markdownLines(body)) {
    if (h && level && h.level <= level) level = 0;
    if (h && !level && h.text.toLowerCase() === "archive") level = h.level;
    (level ? archive : rest).push(line);
  }
  return { rest: rest.join("\n"), archive: archive.join("\n") };
}

/** A text with a block added at its end: every byte before it kept, and a blank line between them. */
export function appended(text: string, block: string): string {
  return text + (!text || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n") + block;
}

/** How many words a text holds: runs without spaces that carry a letter or a digit (RL16 RL19). */
export const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * The note with its frontmatter written from these fields, in their order, and its body kept byte for byte. Code
 * rewrites frontmatter only when it changes a field, such as the old name joining the aliases (X17 IG15). Every value is
 * written in double quotes, a list as a flow list, and null comes back when the parser would not read the fields back
 * as given, so a caller refuses instead of writing a broken note.
 */
export function withFields(text: string, fields: Record<string, Field>): string | null {
  const lines = text.replace(/^\uFEFF/, "").split("\n");
  const bare = (l: string) => l.replace(/\r$/, "");
  const close = bare(lines[0] ?? "") === "---" ? lines.findIndex((l, i) => i > 0 && bare(l) === "---") : -1;
  const body = close < 0 ? text.replace(/^\uFEFF/, "") : lines.slice(close + 1).join("\n");
  const head = Object.entries(fields).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v)}`);
  const out = `---\n${head.join("\n")}\n---\n${close < 0 && body && !body.startsWith("\n") ? "\n" : ""}${body}`;
  const back = parseNote(out);
  return back.problem || JSON.stringify(back.fields) !== JSON.stringify(fields) ? null : out;
}

/** What tells one text of a note from another: Open gives it, and a whole-text update names it, so an update never writes over a change it did not read (X17). */
export const fingerprintOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

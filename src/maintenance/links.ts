import { appended, linksIn, markdownLines } from "../notes/note.ts";
import { readLink, wikiLink } from "../notes/links.ts";
import { tableRows } from "../save/facts.ts";

// How code rewrites links and names in a note's text, byte for byte everywhere else, so a link follows a note that
// moved or merged (VU11 VU12), a broken link points at its note (VU41) and a plain name becomes a link (VU14).

/** A link outside code or a span of inline code, which is left as it is. */
const PIECE = /(`+)[^`]*?\1|\[\[([^\]\n]+?)\]\]/g;

/** Applies `fn` to the text of each line outside code; a fenced or indented code line stays as it is. */
function outsideCodeLines(text: string, fn: (line: string, table: boolean) => string): string {
  const rows = tableRows(text.split("\n"));
  return markdownLines(text).map((l, i) => (l.code ? l.line : fn(l.line, rows.has(i)))).join("\n");
}

/**
 * The text with each link's target that `to` answers pointed elsewhere, its heading part and its words kept; a target
 * `to` answers null for stays. `to` is given an empty target for a same-note link, and the heading it names, if any. Code and inline code are left as they are.
 */
export function rewriteLinks(text: string, to: (target: string, heading: string | null) => string | null): string {
  return outsideCodeLines(text, (line, table) => line.replace(PIECE, (whole, tick: string | undefined, inner: string | undefined) => {
    if (tick || inner === undefined) return whole;
    const { path: left, alias, escaped } = readLink(inner);
    const hash = left.indexOf("#");
    const target = (hash < 0 ? left : left.slice(0, hash)).trim();
    const next = to(target, hash < 0 ? null : left.slice(hash + 1).trim());
    return next === null ? whole : wikiLink(next + (hash < 0 ? "" : left.slice(hash)), alias, table || escaped);
  }));
}

/**
 * Every note's links to notes that moved pointed at their new IDs at once, by one map from old ID to new: the notes
 * whose text changed, each with its new text, so every link follows a move, a merge or a switch (VU11 VU12 DC27 DC12).
 */
export function followLinks<N extends { id: string; text: string }>(notes: N[], to: (target: string, heading: string | null) => string | null, skip = new Set<string>()): { note: N; text: string }[] {
  return notes.flatMap((note) => {
    if (skip.has(note.id)) return [];
    const text = rewriteLinks(note.text, to);
    return text === note.text ? [] : [{ note, text }];
  });
}

/**
 * The text with every link to a note made plain words: its own words, or the note's title (VU43 VU20). `target` is the
 * note's ID, or which link targets reach it, such as a bare name that stands for it (SZ16 SZ38).
 */
export function unlink(text: string, target: string | ((target: string) => boolean), title: string): string {
  const is = typeof target === "string" ? (t: string) => t === target : target;
  return outsideCodeLines(text, (line) => line.replace(PIECE, (whole, tick: string | undefined, inner: string | undefined) => {
    if (tick || inner === undefined) return whole;
    const { path: left, alias: words } = readLink(inner);
    return is(left.split("#")[0]!.trim()) ? words?.trim() || title : whole;
  }));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a name stands as plain text in a line, as whole words outside links and inline code, or -1. */
function plainAt(line: string, name: string): number {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_])${escape(name)}(?![\\p{L}\\p{N}_])`, "u");
  let at = 0;
  for (const m of line.matchAll(PIECE)) {
    const hit = line.slice(at, m.index).search(word);
    if (hit >= 0) return at + hit;
    at = m.index! + m[0].length;
  }
  const hit = line.slice(at).search(word);
  return hit < 0 ? -1 : at + hit;
}

/**
 * The first mention of any of these names as plain text in a body, outside code and headings: the earliest one, and
 * the line it stands on, or null (VU14).
 */
export function firstPlain(body: string, names: string[]): { name: string; line: string } | null {
  for (const l of markdownLines(body)) {
    if (l.code || l.heading) continue;
    const hits = names.map((name) => ({ name, at: plainAt(l.line, name) })).filter((h) => h.at >= 0);
    // The earliest place, and at one place the longest name, so "Sam Miller" wins over "Sam".
    hits.sort((a, b) => a.at - b.at || b.name.length - a.name.length);
    if (hits.length) return { name: hits[0]!.name, line: l.line };
  }
  return null;
}

/** The body with the first plain mention of a name made a link to the note, its words kept as the link's words (VU14). */
export function linkFirst(body: string, name: string, target: string): string {
  let done = false;
  return outsideCodeLines(body, (line, table) => {
    if (done || /^\s{0,3}#{1,6}\s/.test(line)) return line;
    const at = plainAt(line, name);
    if (at < 0) return line;
    done = true;
    return `${line.slice(0, at)}${wikiLink(target, name, table)}${line.slice(at + name.length)}`;
  });
}

/**
 * The body with these links listed in its Archive section, one line each, added after the section's last line, or in
 * a new section at the end; `drop` takes out the lines of records that are gone (VU38 VU42 VU43 IG50).
 */
export function withArchive(body: string, add: string[], drop: string[] = [], removed?: number[]): string {
  const lines = body.split("\n");
  const marks = markdownLines(body);
  // A line goes when its link names a record that is gone, however its words are written.
  const gone = (l: string) => linksIn(l).some((t) => drop.includes(t));
  let start = -1;
  let level = 0;
  let end = lines.length;
  for (let i = 0; i < marks.length; i++) {
    const h = marks[i]!.heading;
    if (!h) continue;
    if (start >= 0 && h.level <= level) { end = i; break; }
    if (start < 0 && h.text.toLowerCase() === "archive") { start = i; level = h.level; }
  }
  const listed = new Set(linksIn(start < 0 ? "" : lines.slice(start, end).join("\n")).map((t) => t.replace(/\.md$/, "")));
  const items = add.filter((t) => !listed.has(t.replace(/\.md$/, ""))).map((t) => `- ${wikiLink(t)}`);
  if (start < 0) return items.length ? appended(body.replace(/\n*$/, "\n"), `## Archive\n\n${items.join("\n")}\n`) : body;
  const section = lines.slice(start, end).filter((l, i) => {
    if (i === 0 || !gone(l)) return true;
    removed?.push(start + i);
    return false;
  });
  let last = section.length - 1;
  while (last > 0 && !section[last]!.trim()) last--;
  const head = section.slice(0, last + 1);
  if (head.length === 1) head.push("");
  return [...lines.slice(0, start), ...head, ...items, ...section.slice(last + 1), ...lines.slice(end)].join("\n");
}

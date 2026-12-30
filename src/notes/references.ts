import { fingerprintIn } from "../vault/records.ts";
import { linksIn, parseNote, valuesOf } from "./note.ts";

// The files a record names, for Vault Check's missing files (VC39 IG05). Nothing is deleted by it: what keeps a file
// or a record is any text that holds its name (mentions.ts).

const LINK = /\[\[[^\n]+?\]\]/g;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The paths into `files/` that a text names, each whole: a link's target, up to its `]]`, `|` or `#`;
 * a frontmatter field's whole value, such as a card's `file`; and a path in plain text, or an absolute one into the
 * vault through one of `roots`, that runs to a space, a bracket, a quote, a comma or a `#`, without a closing `.` or
 * `:`, and carries a fingerprint the way core names a kept file, so prose such as `files/index.ts` names nothing.
 */
export function filesNamedIn(text: string, roots: readonly string[]): string[] {
  // Most texts name none, and the search below is the slowest part of a check.
  if (!/files[\\/]/.test(text)) return [];
  const out = new Set<string>();
  const under = (p: string) => p.startsWith("files/");
  for (const t of linksIn(text)) if (under(t)) out.add(t);
  const note = text.startsWith("---") ? parseNote(text) : null;
  const front = [...(note?.front ?? [])];
  const prose: string[] = [];
  for (const [key, value] of Object.entries(note?.fields ?? {})) {
    for (const v of valuesOf(value)) {
      if (!linksIn(v).length && under(v.trim())) out.add(v.trim());
      else prose.push(v);
    }
    const [start, end] = note!.fieldLines[key]!;
    front.fill("", start, end);
  }
  const remaining = note ? [...front, ...prose, text.slice(note.bodyAt)].join("\n") : text;
  const starts = new RegExp(`(?:(?<![\\p{L}\\p{N}_./-])|(?<=(?:${roots.map((p) => escaped(p.replaceAll("\\", "/"))).join("|") || "(?!)"})/))files/[^\\s\\][|()"'<>\`,;#]+`, "gu");
  // A JSON-escaped slash is one slash; a Windows backslash is a separator.
  for (const m of remaining.replace(LINK, (l) => " ".repeat(l.length)).replaceAll("\\/", "/").replaceAll("\\", "/").matchAll(starts)) {
    const bare = m[0].replace(/[.:]+$/, "");
    if (fingerprintIn(bare)) out.add(bare);
  }
  return [...out];
}

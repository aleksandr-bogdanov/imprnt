import { markdownLines } from "../notes/note.ts";

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/;

/**
 * A note's body as paragraphs: runs of lines between blank lines (RC18). A table or a list is one paragraph and stays
 * whole, also a list whose items have blank lines between them, and a code block stays whole with its blank lines.
 */
export function paragraphsOf(body: string): string[] {
  const lines = markdownLines(body);
  const out: string[] = [];
  let cur: string[] = [];
  let list = false;
  const end = () => {
    if (cur.length) out.push(cur.join("\n"));
    cur = [];
    list = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const { line, code } = lines[i]!;
    if (line.trim()) {
      if (!code && LIST_ITEM.test(line)) list = true;
      cur.push(line.replace(/\r$/, ""));
      continue;
    }
    if (!cur.length) continue;
    const next = lines.slice(i + 1).find((l) => l.line.trim());
    // A blank line inside code, or between the items of one list and what they hold, code included, does not end the paragraph.
    const goesOn = next !== undefined && ((code && next.code) || (list && (LIST_ITEM.test(next.line) || /^\s/.test(next.line))));
    if (goesOn) cur.push("");
    else end();
  }
  end();
  return out;
}

/**
 * The paragraphs a search scores and returns: a paragraph that is only heading lines joins the block after it, so a hit
 * carries a section's data under its heading, never the heading alone (RC18).
 */
export function searchParagraphsOf(body: string): string[] {
  const out: string[] = [];
  let heads: string[] = [];
  for (const p of paragraphsOf(body)) {
    if (markdownLines(p).every((l) => l.heading !== null)) heads.push(p);
    else { out.push([...heads, p].join("\n\n")); heads = []; }
  }
  if (heads.length) out.push(heads.join("\n\n"));
  return out;
}

/** A paragraph as a hit carries it: cut at the longest length, and saying so (RC19). */
export interface Paragraph { text: string; cut: boolean }

export function cutParagraph(text: string, longest: number): Paragraph {
  const chars = [...text];
  return chars.length > longest ? { text: chars.slice(0, longest).join(""), cut: true } : { text, cut: false };
}

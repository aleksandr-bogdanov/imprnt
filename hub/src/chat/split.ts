// An answer in parts that each fit one post (MS18 MS28). A part ends between lines, and a line longer than a post ends
// between words, so no part cuts a word, a link or a line of code. A quote or a code block is never cut: one that fits
// in a post starts a new post when it would cross the limit, and one too long for any post fills posts of its own,
// each piece a whole quote or a whole code block, so a phone copies it in one tap. What cannot fit a post unchanged, a
// single word, link or code line longer than the limit, goes as a file instead, and the post beside it says so.

/**
 * One block of an answer. A code block keeps its opening line whole and its closing line as written, or null when the
 * answer ends before one comes; `fence` is its run of backticks or tildes and `info` the first word after it.
 */
export type Block =
  | { kind: "text"; lines: string[] }
  | { kind: "quote"; lines: string[] }
  | { kind: "code"; open: string; close: string | null; fence: string; info: string; lines: string[] };

/** One post: a text, or a file's name and its text. */
export interface Part { text: string; file?: string }

/** An opening fence by CommonMark's rules: up to 3 spaces, then 3 or more backticks or tildes; a backtick fence's info has no backtick. */
const OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE = /^\s*>/;

/**
 * The one reading of an answer's blocks, which splitting and Telegram's entities both use. A fence closes only on a
 * line of the same character at least as long, with nothing after it but spaces (CommonMark 0.31.2, fenced code
 * blocks); one never closed runs to the end of the answer.
 */
export function blocks(text: string): Block[] {
  const out: Block[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const open = l.match(OPEN);
    if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) {
      const fence = open[1]!;
      const closes = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
      const body: string[] = [];
      let j = i + 1;
      for (; j < lines.length && !closes.test(lines[j]!); j++) body.push(lines[j]!);
      out.push({ kind: "code", open: l, close: j < lines.length ? lines[j]! : null, fence, info: open[2]!.trim().split(/\s+/)[0] ?? "", lines: body });
      i = j;
      continue;
    }
    const kind = QUOTE.test(l) ? "quote" : "text";
    const last = out.at(-1);
    if (last && last.kind === kind) last.lines.push(l);
    else out.push({ kind, lines: [l] });
  }
  return out;
}

const whole = (b: Block): string => (b.kind === "code" ? [b.open, ...b.lines, ...(b.close === null ? [] : [b.close])].join("\n") : b.lines.join("\n"));

/** The file a block goes as when it cannot fit a post unchanged: a code block as its code, named for its language. */
function asFile(b: Block): Part {
  if (b.kind === "code") return { text: b.lines.join("\n"), file: `code.${b.info.match(/^[\w+#.-]+$/) ? b.info : "txt"}` };
  return { text: b.lines.join("\n"), file: "answer.txt" };
}

/** Lines gathered into pieces of at most `room` characters each, or null when one line alone is longer. */
function gather(lines: string[], room: number): string[][] | null {
  if (lines.some((l) => l.length > room)) return null;
  const out: string[][] = [];
  let at: string[] = [];
  for (const l of lines) {
    if (at.length && [...at, l].join("\n").length > room) { out.push(at); at = []; }
    at.push(l);
  }
  if (at.length) out.push(at);
  return out;
}

/**
 * An inline link as CommonMark writes it, its words, its address and an optional title in quotes or brackets
 * (CommonMark 0.31.2, links): its spaces are never between words.
 */
const LINK = /\[[^\]]*\]\((?:[^()\s]|\([^()]*\))*(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g;
const HELD = "\u0000";

/** A line's words, each inline link one word whole. */
const wordsOf = (l: string): string[] =>
  l.replace(LINK, (link) => link.replaceAll(" ", HELD)).split(" ").map((w) => w.replaceAll(HELD, " "));

/**
 * A line longer than a post, in pieces that end between words: each piece as many whole words as fit, and a single
 * word or link longer than the limit as a file of its own (MS18).
 */
function byWords(l: string, limit: number): Part[] {
  const out: Part[] = [];
  let at: string | null = null;
  for (const word of wordsOf(l)) {
    if (word.length > limit) {
      if (at !== null && at.trim()) out.push({ text: at });
      at = null;
      out.push({ text: word, file: "answer.txt" });
      continue;
    }
    if (at !== null && at.length + 1 + word.length <= limit) { at += " " + word; continue; }
    if (at !== null && at.trim()) out.push({ text: at });
    at = word;
  }
  if (at !== null && at.trim()) out.push({ text: at });
  return out;
}

/**
 * A quote's lines, a line longer than a post ended between its words, each piece keeping the line's quote mark so it
 * stays a quote; a word too long for a post stays in its line, and the quote then goes as a file.
 */
function quoteLines(lines: string[], limit: number): string[] {
  return lines.flatMap((l) => {
    if (l.length <= limit) return [l];
    const mark = l.match(/^\s*>\s?/)![0];
    const pieces = byWords(l.slice(mark.length), limit - mark.length);
    return pieces.some((p) => p.file) ? [l] : pieces.map((p) => mark + p.text);
  });
}

/** A horizontal rule after an empty line or at a block's start, with the empty line after it; under words it marks a heading. */
const RULE = /(^|\n[ \t]*\n) {0,3}([-*_])(?:[ \t]*\2){2,}[ \t]*(?:\n[ \t]*\n|\n|$)/g;

/**
 * An agent's words in parts for Discord (MS28). Discord reads a quote line only by "> " with its space, on an empty
 * line too, and shows a horizontal rule as its characters, so each quote mark gets its space and a rule is left out,
 * never in a code block. Discord trims a message's end, so no part ends on an empty quote line.
 */
export function splitForDiscord(text: string, limit: number): Part[] {
  const shown = blocks(text.replace(/\r\n/g, "\n")).map((b) =>
    b.kind === "quote" ? b.lines.map((l) => l.replace(/^(\s*)>(?![ >])/, "$1> ")).join("\n") : b.kind === "text" ? whole(b).replace(RULE, "$1") : whole(b)).join("\n");
  // An answer of nothing but a rule still goes out as written.
  return splitAnswer(shown.trim() ? shown : text, limit).map((p) => (p.file ? p : { text: p.text.replace(/(?:\n\s*> *)+$/, "") }));
}

export function splitAnswer(text: string, limit: number): Part[] {
  const parts: Part[] = [];
  let at = "";
  const flush = () => { if (at.trim()) parts.push({ text: at }); at = ""; };
  const add = (piece: string) => {
    if (at && (at + "\n" + piece).length <= limit) { at += "\n" + piece; return; }
    flush();
    at = piece;
  };
  for (const b of blocks(text.replace(/\r\n/g, "\n"))) {
    const all = whole(b);
    // A block that fits in one post moves whole to the next post rather than being cut.
    if (all.length <= limit) { add(all); continue; }
    if (b.kind === "text") {
      // Prose goes line by line; a line longer than any post goes between its words.
      for (const l of b.lines) {
        if (l.length <= limit) { add(l); continue; }
        for (const p of byWords(l, limit)) {
          if (p.file) { flush(); parts.push(p); } else add(p.text);
        }
      }
      continue;
    }
    flush();
    // Each piece of a quote is a whole quote; each piece of a code block opens with its opening line and closes with a
    // fence as long as it, so the platform reads each piece as the same block.
    const close = b.kind === "code" ? b.close ?? b.fence : "";
    const room = b.kind === "code" ? limit - b.open.length - close.length - 2 : limit;
    const pieces = room > 0 ? gather(b.kind === "quote" ? quoteLines(b.lines, limit) : b.lines, room) : null;
    if (!pieces) { parts.push(asFile(b)); continue; }
    for (const p of pieces) parts.push({ text: b.kind === "code" ? [b.open, ...p, close].join("\n") : p.join("\n") });
  }
  flush();
  return parts.map((p) => (p.file ? p : { text: p.text.replace(/^\n+|\n+$/g, "") })).filter((p) => p.file || p.text.trim());
}

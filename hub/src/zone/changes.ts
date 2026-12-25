import type { Platform } from "../chat/app.ts";
import { line } from "../text/catalog.ts";
import type { CoreChanges } from "./turn-line.ts";

// What Show changes puts in the box under a save's line (X32): for each fact only what differs, in the note's own words,
// a sentence a bullet. What went is struck through, and what came in the middle of a kept sentence is bold.

type Fact = CoreChanges["facts"][number];
type Op = "same" | "out" | "in";
interface Part { op: Op; word: string }

/** Fewer kept words in a row than this between two changes are part of the change: "mg daily" says nothing alone. */
const KEPT = 3;
/** Beyond this many pairs of words two versions are shown whole, one out and one in. */
const MOST_PAIRS = 4_000_000;
/** The most characters of one bullet. */
const LONGEST = 1500;

const bare = (s: string): string => s.replace(/\*\*|~~/g, "");
const wordsOf = (s: string | null): string[] => s?.trim() ? s.trim().split(/\s+/) : [];
const run = (op: Op, words: string[]): Part[] => words.map((word) => ({ op, word }));

/** The words of two versions as one text: kept, out and in, a change's old words before its new ones. */
function compared(was: string[], now: string[]): Part[] {
  if (!was.length || !now.length || was.length * now.length > MOST_PAIRS) return [...run("out", was), ...run("in", now)];
  // A mark that closes a word is no change of the word.
  const plain = (w: string) => bare(w).replace(/[.,;:]+$/, "") || w;
  const a = was.map(plain), b = now.map(plain), wide = b.length + 1, most = new Uint32Array((a.length + 1) * wide);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    most[i * wide + j] = a[i] === b[j] ? most[(i + 1) * wide + j + 1]! + 1 : Math.max(most[(i + 1) * wide + j]!, most[i * wide + j + 1]!);
  const out: Part[] = [];
  let gone: string[] = [], came: string[] = [], kept: string[] = [];
  const settle = () => { out.push(...run("out", gone), ...run("in", came)); gone = []; came = []; };
  // A short kept run joins the change around it; one with nothing else in the text stands.
  const keep = () => { if (kept.length >= KEPT) { settle(); out.push(...run("same", kept)); } else { gone.push(...kept); came.push(...kept); } kept = []; };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { kept.push(now[j]!); i++; j++; continue; }
    keep();
    if (j >= b.length || (i < a.length && most[(i + 1) * wide + j]! >= most[i * wide + j + 1]!)) gone.push(was[i++]!);
    else came.push(now[j++]!);
  }
  keep();
  settle();
  return out;
}

/** Whether a sentence, or a part closed by a semicolon, ends between two words. A day such as "10." or a short title such as "Dr." ends none. */
const ends = (word: string, next: string): boolean => {
  const w = word.replace(/["”)*]+$/, "");
  if (w.endsWith(";")) return true;
  return /[.!?]$/.test(w) && !/^\W*(?:\p{Lu}\p{L}{0,2}|[\d.]{1,6})\.$/u.test(w) && /^[*("“„]*\p{Lu}/u.test(next);
};

/** One bullet: how it changed, and its words as the platform shows them. */
interface Bullet { how: "in" | "out" | "both"; text: string }

function bulletsOf(parts: Part[], platform: Platform): Bullet[] {
  const sentences: Part[][] = [[]];
  parts.forEach((p, i) => { sentences.at(-1)!.push(p); if (parts[i + 1] && ends(p.word, parts[i + 1]!.word)) sentences.push([]); });
  const rich = platform === "discord", struck = (s: string) => rich ? `~~${bare(s)}~~` : bare(s), cut = (s: string) => s.length > LONGEST ? `${s.slice(0, LONGEST)}...` : s;
  return sentences.flatMap((s): Bullet[] => {
    const ops = new Set(s.map((p) => p.op)), text = cut(s.map((p) => p.word).join(" "));
    if (!s.length || (ops.size === 1 && ops.has("same"))) return [];
    // A bold mark whose other half is in another sentence would bold the rest of the box.
    if (ops.size === 1) return [ops.has("out") ? { how: "out", text: struck(text) } : { how: "in", text: rich && text.split("**").length % 2 ? text : bare(text) }];
    const runs: Part[] = [];
    for (const p of s) { const last = runs.at(-1); if (last?.op === p.op) last.word += ` ${p.word}`; else runs.push({ ...p }); }
    return [{ how: "both", text: runs.map((r, i) => {
      const words = cut(bare(r.word));
      return r.op === "same" ? words : rich ? (r.op === "out" ? `~~${words}~~` : `**${words}**`) : r.op === "out" && runs[i + 1]?.op === "in" ? `${words} →` : r.op === "out" ? `(${words})` : words;
    }).join(" ") }];
  });
}

/** A line Core found gone and one it found new, neither with a name, are one line rewritten when half its words stayed. */
function joined(facts: Fact[]): Fact[] {
  const out = facts.map((f) => ({ ...f }));
  for (const gone of out.filter((f) => f.now === null && f.fact === null)) {
    const was = wordsOf(gone.was);
    const into = out.find((f) => { const now = new Set(wordsOf(f.now)); return f.note === gone.note && f.fact === null && f.was === null && !f.older && was.filter((w) => now.has(w)).length * 2 >= was.length; });
    if (into) { into.was = gone.was; out.splice(out.indexOf(gone), 1); }
  }
  return out;
}

/**
 * The box of a save's changes, at most `room` characters: what does not fit is counted in its last line. Null when no
 * fact changed. Several notes are each named above their own.
 */
export function changesBox(facts: Fact[], platform: Platform, room: number): string | null {
  const bold = (s: string) => platform === "discord" ? `**${bare(s)}**` : bare(s);
  const several = new Set(facts.map((f) => f.note)).size > 1;
  const lines: { text: string; bullet: boolean }[] = [];
  let note: string | null = null;
  for (const f of joined(facts)) {
    const bullets = bulletsOf(compared(wordsOf(f.was), wordsOf(f.now)), platform);
    if (!bullets.length) continue;
    if (lines.length) lines.push({ text: "", bullet: false });
    if (several && note !== f.note) lines.push({ text: platform === "discord" ? `__${bold(f.note)}__` : `${f.note}:`, bullet: false });
    note = f.note;
    const label = (how: Bullet["how"]) => bold(line(how === "out" ? "changesRemoved" : how === "both" ? "changesChanged" : f.older ? "changesOlder" : "changesAdded"));
    // One short change is one line; more stand under the fact's name.
    if (bullets.length === 1) { lines.push({ text: `${label(bullets[0]!.how)} ${f.fact ? `${f.fact}: ` : ""}${bullets[0]!.text}`, bullet: true }); continue; }
    if (f.fact) lines.push({ text: bold(f.fact), bullet: false });
    for (const how of ["in", "both", "out"] as const) {
      const mine = bullets.filter((b) => b.how === how);
      if (mine.length) lines.push({ text: label(how), bullet: false }, ...mine.map((b) => ({ text: `• ${b.text}`, bullet: true })));
    }
  }
  if (!lines.length) return null;
  const all = lines.filter((l) => l.bullet).length, fits = (n: number) => lines.slice(0, n).map((l) => l.text).join("\n");
  if (fits(lines.length).length <= room) return fits(lines.length);
  let n = lines.length;
  // A name or a label with nothing under it goes too.
  while (n > 0 && (fits(n).length > room - 60 || !lines[n - 1]!.bullet)) n--;
  const left = all - lines.slice(0, n).filter((l) => l.bullet).length;
  return `${fits(n)}\n\n${left === 1 ? line("changesLeftOne") : line("changesLeft", { n: left })}`;
}

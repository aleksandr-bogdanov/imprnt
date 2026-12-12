import { basename, join } from "node:path";
import { CoreError } from "../errors.ts";
import { gitRun, showEach } from "../git/git.ts";
import { markdownLines, parseNote, valuesOf } from "../notes/note.ts";
import { noteIdOf } from "../notes/wiki.ts";
import { changedPaths } from "../save/around.ts";
import { isReplaced, isSeparator, lineFact, REPLACED, strikeless, successorOf, tableRows } from "../save/facts.ts";
import { settingsOrDefaults } from "../settings/settings.ts";
import { readText } from "../check/findings.ts";
import { openVault } from "../vault/locate.ts";
import { isShared, ZONE_TOP_SKIPPED, zoneOf } from "../zone/zone.ts";
import { commitOf } from "./undo.ts";

// What a set of commits changed, as the Hub's line after a turn and its Show changes say it (X32): each note new,
// changed or removed, how many words a change took out of a note that was there, and each fact added or changed with
// its old value next to the new. Each commit is read against its own parent and only those changes are put together,
// so a commit between two of them that is not one of them, such as another chat's, is never counted. It reads, and
// writes nothing.

export interface NoteChange { id: string; title: string; change: "new" | "changed" | "removed"; shared: boolean; removed: number }
/** `older`: a value added already replaced, as Save writes a fact said before the one the note holds (IG45). */
export interface FactChange { note: string; fact: string | null; was: string | null; now: string; older?: true }
/** One step's change of a fact; `now` null where the step took it out. */
type Delta = Omit<FactChange, "now"> & { now: string | null };
export interface Changed { notes: NoteChange[]; facts: FactChange[] }

/** Frontmatter fields that say what a note is and where it sits, no fact of what it is about. */
const NOT_FACTS = new Set(["type", "kind", "tags", "summary", "updated", "source", "source_hash", "aliases", "domain", "ingested"]);

/** One note's text before and after one commit; null where it is not there. */
interface Step { before: string | null; after: string | null }

export function changedBy(folder: string, commits: string[]): Changed {
  const vault = openVault(folder);
  const zone = zoneOf(vault, settingsOrDefaults(vault));
  // Each commit in the repository that holds it, with Core's own reading of a commit; its paths named as the vault names them.
  const found = commits.map((c) => {
    try { return { dir: vault, sha: commitOf(vault, c), prefix: "" }; } catch (e) {
      if (!zone || !(e instanceof CoreError) || e.code !== "UNKNOWN_COMMIT") throw e;
      return { dir: zone.root, sha: commitOf(zone.root, c), prefix: `${zone.folder}/` };
    }
  });
  // In each repository's own order of its history, so a note's steps follow one another.
  const ordered = [...new Set(found.map((f) => f.dir))].flatMap((dir) => {
    const mine = new Map(found.filter((f) => f.dir === dir).map((f) => [f.sha, f]));
    return gitRun(dir, ["rev-list", "--topo-order", "--reverse", "HEAD"]).stdout.split("\n").filter((sha) => mine.has(sha)).map((sha) => mine.get(sha)!);
  });
  const steps = new Map<string, Step[]>();
  for (const f of ordered) {
    const parent = gitRun(f.dir, ["rev-parse", "--verify", "-q", `${f.sha}^`]).stdout.trim() || null;
    const paths = changedPaths(f.dir, parent, f.sha).map((p) => p.path)
      // The zone's rules, raw records and files are no notes, whatever their names (SZ22).
      .filter((p) => !(f.prefix && ZONE_TOP_SKIPPED.has(p.split("/")[0]!)) && noteIdOf(f.prefix + p) !== null);
    const before = parent ? showEach(f.dir, parent, paths) : paths.map(() => "");
    const after = showEach(f.dir, f.sha, paths);
    const there = (rev: string | null, p: string) => !!rev && gitRun(f.dir, ["cat-file", "-e", `${rev}:${p}`]).ok;
    paths.forEach((p, i) => {
      const id = noteIdOf(f.prefix + p)!;
      steps.set(id, [...(steps.get(id) ?? []), { before: there(parent, p) ? before[i]! : null, after: there(f.sha, p) ? after[i]! : null }]);
    });
  }
  const notes: NoteChange[] = [];
  const facts: FactChange[] = [];
  const titles = new Map<string, string>();
  for (const [id, s] of steps) {
    const first = s[0]!.before;
    const last = s.at(-1)!.after;
    // Made and taken out again by the same commits, or back as it was: no change of theirs.
    if (first === last) continue;
    const title = parseNote(last ?? first ?? "").title ?? basename(id);
    titles.set(id, title);
    const change = first === null ? "new" : last === null ? "removed" : "changed";
    const removed = change === "changed" ? s.reduce((n, x) => n + (x.before !== null && x.after !== null ? removedWords(x.before, x.after) : 0), 0) : 0;
    notes.push({ id, title, change, shared: isShared(zone, id), removed });
    if (last !== null) facts.push(...composed(s.flatMap((x) => (x.after === null ? [] : factsOf(title, x.before, x.after)))).flatMap((f) => (f.now === null ? [] : [{ ...f, now: f.now }])));
  }
  // A value names a note by a link, which the reader reads as its words: the link's own, else the note's title (X03).
  const titleOf = (target: string) => titles.get(target) ?? parseNote(readText(vault, join("wiki", `${target}.md`)) ?? "").title ?? basename(target).replace(/-/g, " ");
  const words = (v: string | null) => v === null ? null : v.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g, (_, target: string, shown?: string) =>
    shown?.trim() || titleOf(target.split("#")[0]!.trim()));
  return { notes, facts: facts.map((f) => ({ ...f, was: words(f.was), now: words(f.now)! })) };
}

/**
 * The facts of a note's steps put together: a value one step set and a later step changed again is one change, from
 * the value before the first to the value after the last, so "50 then 75 then 100" is was 50, now 100; one a step added
 * and a later step took out is none.
 */
function composed(list: Delta[]): Delta[] {
  const out: Delta[] = [];
  for (const f of list) {
    // Only a value that was there goes on from an earlier step's: an added line is new, whatever an earlier step took out.
    const earlier = f.was === null ? -1 : out.findIndex((o) => o.note === f.note && o.fact === f.fact && o.now === f.was);
    if (earlier < 0) { out.push(f); continue; }
    const e = out[earlier]!;
    if (e.was === f.now) out.splice(earlier, 1);
    else out[earlier] = { ...e, now: f.now };
  }
  return out;
}

/** A line as a reader compares it: its words without strike marks, a replaced line's link, its block mark, its time or a heading's mark. */
const plain = (line: string, row: boolean): string => lineFact(strikeless(line).replace(REPLACED, ""), row)?.text.replace(/^#{1,6}\s+/, "") ?? "";

/**
 * How many words the body before has that the body after does not, a fact now struck through counting as kept: the
 * lines both hold are set aside, then the words of the rest are compared, each as often as it stands there.
 */
function removedWords(before: string, after: string): number {
  // A link counts as the words it shows, so a link the save turned into its note's name takes nothing out.
  const shown = (l: string) => l.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g, (_, target: string, words?: string) => words?.trim() || basename(target.split("#")[0]!).replace(/-/g, " "));
  // Save's marks and stamps go before a link is read as its words, which would leave the words of its mark behind.
  const read = (body: string) => body.split("\n").map((l) => shown(plain(l, /^\s*\|/.test(l)))).filter(Boolean);
  const left = new Map<string, number>();
  for (const k of read(parseNote(after).body)) left.set(k, (left.get(k) ?? 0) + 1);
  const gone: string[] = [];
  for (const k of read(parseNote(before).body)) {
    if ((left.get(k) ?? 0) > 0) left.set(k, left.get(k)! - 1);
    else gone.push(k);
  }
  const words = (t: string) => t.toLowerCase().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
  const kept = new Map<string, number>();
  for (const [k, n] of left) for (let i = 0; i < n; i++) for (const w of words(k)) kept.set(w, (kept.get(w) ?? 0) + 1);
  let n = 0;
  for (const w of gone.flatMap(words)) {
    if ((kept.get(w) ?? 0) > 0) kept.set(w, kept.get(w)! - 1);
    else n++;
  }
  return n;
}

/** A fact's name and value, as "Dose: 75 mg" says them; no name when the line has none. */
function named(text: string): { fact: string | null; value: string } {
  const m = /^([^:|]{1,60}):\s+(.+)$/.exec(text);
  return m ? { fact: m[1]!.trim(), value: m[2]!.trim() } : { fact: null, value: text };
}

/**
 * A body's lines as facts are read from them: which are table rows, and which lines hold one. Every line of words does,
 * as the Save tool may replace any of them; a heading, a table's header and separator rows and a code block are the
 * note's frame, no fact (IG45).
 */
function readBody(body: string) {
  const lines = body.split("\n");
  const code = markdownLines(body).map((l) => l.code);
  const rows = tableRows(lines);
  const frame = (i: number) => /^ {0,3}#{1,6}(?:\s|$)/.test(lines[i]!) || isSeparator(lines[i]!) || (rows.has(i) && i + 1 < lines.length && isSeparator(lines[i + 1]!));
  return { lines, rows, code, isFact: (i: number) => !code[i] && !frame(i), text: (i: number) => plain(lines[i]!, rows.has(i)) };
}

/**
 * Each fact one step added, changed or took out: a frontmatter value that changed, a line that is new or gone, a line
 * the step struck through with the line Save's mark says took its place, followed through every line that replaced it
 * in the step, the old value next to the new, and a line added struck through already, as Save adds a fact said before
 * the one the note holds. Which line replaced which is only ever what Save marked, whatever the line's form, a heading
 * included.
 */
function factsOf(title: string, before: string | null, after: string): Delta[] {
  const out: Delta[] = [];
  const b = before === null ? null : parseNote(before);
  const a = parseNote(after);
  for (const [key, value] of Object.entries(a.fields)) {
    if (NOT_FACTS.has(key)) continue;
    const now = valuesOf(value).join(", ");
    const old = b && Object.hasOwn(b.fields, key) ? valuesOf(b.fields[key]).join(", ") : null;
    if (now !== old && now) out.push({ note: title, fact: key, was: old, now });
  }
  for (const [key, value] of Object.entries(b?.fields ?? {})) {
    const old = valuesOf(value).join(", ");
    if (!NOT_FACTS.has(key) && !Object.hasOwn(a.fields, key) && old) out.push({ note: title, fact: key, was: old, now: null });
  }
  const bb = readBody(b?.body ?? "");
  // Lines are matched as often as each stands there, never as a set: a second payment row the same as the first is a
  // fact of its own (VU20).
  const count = (texts: string[]) => texts.reduce((m, t) => m.set(t, (m.get(t) ?? 0) + 1), new Map<string, number>());
  const take = (m: Map<string, number>, t: string) => ((m.get(t) ?? 0) > 0 ? (m.set(t, m.get(t)! - 1), true) : false);
  // Any line Save can replace was current, a heading too; only lines of words are facts of their own.
  const live = count(bb.lines.flatMap((l, i) => (!bb.code[i] && !isReplaced(l) ? [bb.text(i)] : [])));
  const struck = count(bb.lines.flatMap((l, i) => (!bb.code[i] && isReplaced(l) ? [bb.text(i)] : [])));
  const ab = readBody(a.body);
  const kept = count(ab.lines.flatMap((_, i) => (ab.code[i] ? [] : [ab.text(i)])));
  for (let i = 0; i < bb.lines.length; i++) {
    const text = bb.text(i);
    if (bb.code[i] || !text || take(kept, text)) continue;
    if (bb.isFact(i) && !isReplaced(bb.lines[i]!)) { const o = named(text); out.push({ note: title, fact: o.fact, was: o.value, now: null }); }
  }
  // A line struck through now is first one that was struck already, then one that was current and the step replaced,
  // whichever copy stands where; any other was added struck. Each takes its match before the current lines do.
  const was = new Map(ab.lines.flatMap((l, i) => {
    if (!ab.isFact(i) || !isReplaced(l) || !ab.text(i)) return [];
    return [[i, take(struck, ab.text(i)) ? "struck" : take(live, ab.text(i)) ? "current" : "added"] as const];
  }));
  const used = new Set<number>();
  for (let i = 0; i < ab.lines.length; i++) {
    if (used.has(i) || !ab.isFact(i)) continue;
    const text = ab.text(i);
    if (!text) continue;
    if (isReplaced(ab.lines[i]!)) {
      // A line added already struck through is a value from before the one the note holds, added with that status.
      if (was.get(i) !== "current") {
        const o = named(text);
        if (was.get(i) === "added") out.push({ note: title, fact: o.fact, was: null, now: o.value, older: true });
        continue;
      }
      // A fact that was current before the step and is struck through now: the line at the end of its replacements is its value now.
      let at = successorOf(ab.lines, i, ab.rows);
      for (let n = 0; at !== null && isReplaced(ab.lines[at]!) && n < ab.lines.length; n++) { used.add(at); at = successorOf(ab.lines, at, ab.rows); }
      if (at === null) continue;
      used.add(at);
      const next = ab.text(at);
      if (!next || next === text) continue;
      const o = named(text);
      const n = named(next);
      out.push(o.fact !== null && o.fact === n.fact ? { note: title, fact: n.fact, was: o.value, now: n.value } : { note: title, fact: null, was: text, now: next });
      continue;
    }
    if (take(live, text)) continue;
    const n = named(text);
    out.push({ note: title, fact: n.fact, was: null, now: n.value });
  }
  return out;
}

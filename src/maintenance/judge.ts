import { basename } from "node:path";
import { linksTo, type WikiNoteRead } from "../check/findings.ts";
import { linksIn, markdownLines, parseNote, valuesOf, withFields, type Field } from "../notes/note.ts";
import { REASONS } from "../save/reasons.ts";
import { placeNew } from "../save/save.ts";
import type { Settings } from "../settings/settings.ts";
import { pairRests, summaryOf } from "./candidates.ts";
import type { Base } from "./change.ts";
import { bodyOf, headOf, titleOf } from "./fixes.ts";
import { followLinks, rewriteLinks, unlink } from "./links.ts";
import type { Candidate, Change, Judgement, StoredWrite } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// The model's judgement made into a change: code picks every path and rewrites every link (VU05). Nothing here writes:
// the change is checked before it is made (VU21). A judgement that names no choice its question takes, or one code
// cannot make, leaves the question open.

type Made = { change: Change } | { refused: string[] } | { settled: true };

interface Ctx { seen: Base; settings: Settings }

const refuse = (...why: string[]): Made => ({ refused: why });
/** A body the model wrote, as a note holds it under its frontmatter. */
const asBody = (text: string) => `\n${text.trim()}\n`;

export function judge(ctx: Ctx, cand: Candidate, j: Judgement): Made {
  const [a, b] = cand.notes.map((n) => ctx.seen.notes.find((x) => x.id === n.id)!);
  switch (cand.kind) {
    case "duplicate":
      if (j.same) return merge(ctx, a!, b!, j);
      if (j.different || j.uncertain) return { settled: true };
      break;
    case "length":
      if (j.split) return split(ctx, a!, j.split);
      if (j.trim !== undefined) return trim(a!, j.trim);
      if (j.remove) return remove(ctx, a!);
      if (j.fine) return { settled: true };
      break;
    case "summary":
      if (j.summary !== undefined) return shorten(ctx, a!, j.summary.trim());
  }
  return refuse(W.noChoice(cand.question));
}

/** A shorter summary, the rest of the note as it is (VU50). */
function shorten(ctx: Ctx, n: WikiNoteRead, summary: string): Made {
  if (!summary || summary.includes("\n") || summary.length > ctx.settings.longestSummary) return refuse(REASONS.badSummary(ctx.settings.longestSummary));
  const text = withFields(n.text, { ...n.fields, summary });
  if (text === null) return refuse(W.unwritable(n.id));
  return { change: { key: `summary:${n.id}`, what: W.summaryWritten(titleOf(n)), small: true, writes: [{ path: n.path, text }], rests: [summaryOf(n)], reads: [] } };
}

/** The other note's body as it joins the kept one: what stands before its first heading, then the rest, its title one level down. */
function headedParts(body: string): [string, string] {
  const lines = markdownLines(body);
  const first = lines.findIndex((l) => l.heading);
  const at = first < 0 ? lines.length : first;
  const title = lines.findIndex((l) => l.heading?.level === 1);
  return [lines.slice(0, at).map((l) => l.line).join("\n"),
    lines.slice(at).map((l, i) => at + i === title ? `## ${l.heading!.text}` : l.line).join("\n")];
}

/**
 * A merge: the kept note gets the body of both, or the merged body the model wrote, and the other note's title as
 * another name; the other note goes, and every link to it points to the kept one. A field the kept note has keeps its
 * value (VU12 VU19).
 */
function merge(ctx: Ctx, a: WikiNoteRead, b: WikiNoteRead, j: Judgement): Made {
  if (j.keep !== a.id && j.keep !== b.id) return refuse(W.notOfPair(String(j.keep)));
  const [k, o] = j.keep === a.id ? [a, b] : [b, a];
  let body = j.body;
  if (body === undefined) {
    const [intro, sections] = headedParts(bodyOf(k).trim() === bodyOf(o).trim() ? "" : bodyOf(o));
    body = [intro, bodyOf(k), sections].filter((s) => s.trim()).join("\n\n");
  }
  const union = (f: string) => [...new Set([...valuesOf(k.fields[f]), ...valuesOf(o.fields[f])])];
  const fields: Record<string, Field> = { ...k.fields };
  for (const [f, v] of Object.entries(o.fields)) if (fields[f] === undefined && f !== "type" && f !== "summary") fields[f] = v;
  const aliases = [...new Set(union("aliases").concat(o.title && o.title !== k.title ? [o.title] : []))];
  if (aliases.length) fields.aliases = aliases;
  for (const f of ["tags", "source"]) if (union(f).length) fields[f] = union(f);
  const text = withFields(`---\n---\n${asBody(body)}`, fields);
  if (text === null) return refuse(W.unwritable(k.id));
  const moved: Record<string, string> = { [o.id]: k.id };
  // A bare name that opened the other note opens the kept one.
  if (ctx.seen.notes.filter((n) => basename(n.id) === basename(o.id)).length === 1) moved[basename(o.id)] = k.id;
  const to = (t: string) => moved[t] ?? null;
  const links = followLinks(ctx.seen.notes, to, new Set([k.id, o.id])).map(({ note, text }) => ({ path: note.path, text }));
  return { change: {
    key: `merge:${[a.id, b.id].sort().join("|")}`, what: `merge ${titleOf(o)} into ${titleOf(k)}`, small: false,
    writes: [{ path: k.path, text: rewriteLinks(text, to) }, { path: o.path, remove: true }, ...links], rests: pairRests(a, b), reads: [], moved,
  } };
}

/**
 * A split: the long note keeps its path and every link to it, with the body the model gives it, and code places each
 * new note as the Save tool places one, from its type, area or project. A path another note holds is refused (VU43).
 */
function split(ctx: Ctx, n: WikiNoteRead, parts: NonNullable<Judgement["split"]>): Made {
  const writes: StoredWrite[] = [{ path: n.path, text: headOf(n) + asBody(parts.body) }];
  const reads: string[] = [];
  const why: string[] = [];
  const notes = new Map(ctx.seen.notes.map((x) => [x.id, x]));
  for (const p of parts.notes) {
    const at = placeNew(p, ctx.settings, notes, [p], (_code, _rule, _note, words) => why.push(words), W.newNote());
    if (!at) continue;
    if (notes.has(at.id) || writes.some((w) => w.path === at.path)) why.push(W.placeTaken(at.path));
    writes.push({ path: at.path, text: `${p.text.trimEnd()}\n` });
    reads.push(...valuesOf(parseNote(p.text).fields.project).flatMap(linksIn).map((id) => `wiki/${id}.md`));
  }
  if (why.length) return refuse(...why);
  return { change: { key: `split:${n.id}`, what: `split ${titleOf(n)} into ${parts.notes.length + 1} notes`, small: false, writes, rests: [n.text], reads } };
}

/** A long note's body replaced by a shorter one. Its key names the kind the Hub has words for (VU43). */
const trim = (n: WikiNoteRead, body: string): Made =>
  ({ change: { key: `compact:${n.id}`, what: `shorten ${titleOf(n)}`, small: false, writes: [{ path: n.path, text: headOf(n) + asBody(body) }], rests: [n.text], reads: [] } });

/** A long note deleted: every link to it becomes plain words, its title (VU43 VU19). */
function remove(ctx: Ctx, n: WikiNoteRead): Made {
  const opens = linksTo(ctx.seen.notes.map((o) => o.id), n.id);
  const links = ctx.seen.notes.filter((o) => o.id !== n.id).map((o) => ({ path: o.path, was: o.text, text: unlink(o.text, opens, titleOf(n)) }));
  return { change: {
    key: `delete:${n.id}`, what: `delete ${titleOf(n)}`, small: false,
    writes: [{ path: n.path, remove: true }, ...links.filter((l) => l.text !== l.was).map(({ path, text }) => ({ path, text }))], rests: [n.text], reads: [],
  } };
}

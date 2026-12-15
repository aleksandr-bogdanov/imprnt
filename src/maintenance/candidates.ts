import type { WikiNoteRead } from "../check/findings.ts";
import { valuesOf, wordCount } from "../notes/note.ts";
import { typeOf } from "../save/shape.ts";
import { searchEach } from "../search/search.ts";
import { readSettings } from "../settings/settings.ts";
import type { Base } from "./change.ts";
import { ownNotes, titleOf } from "./fixes.ts";
import type { Candidate, Settled } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// Code finds what it can only suspect, with no model, and asks the agent about a batch of it (VU03 VU04 VU49).

/** A note's summary as one text. */
export const summaryOf = (n: WikiNoteRead) => valuesOf(n.fields.summary).join(" ").trim();

/** The lines a merge of two notes rests on: their titles and other names (VU26). */
export const pairRests = (a: WikiNoteRead, b: WikiNoteRead) =>
  [a, b].flatMap((n) => [`${n.id}: ${n.title}`, `${n.id} aliases: ${valuesOf(n.fields.aliases).join(", ")}`]);

/** The ID of a question about two notes, the same whichever comes first. */
const pairOf = (a: string, b: string) => [a, b].sort().join("|");

/**
 * The run's questions, worst first and one kind after the other, up to the batch the settings allow, and how many are
 * left for the next run. What the agent or the person settled is not asked again while the notes stay as they were
 * (VU26 VU35 VU49).
 */
export function findAll(tree: string, seen: Base, isSettled: (s: Pick<Settled, "key" | "rests">) => boolean): { candidates: Candidate[]; more: number } {
  const settings = readSettings(tree);
  const notes = ownNotes(tree, seen).filter((n) => !n.problem);
  const show = (n: WikiNoteRead) => ({ id: n.id, title: titleOf(n), summary: summaryOf(n) });

  const duplicates: Candidate[] = [];
  for (const [a, b] of likelyPairs(tree, seen, notes, settings.longestQuestion)) {
    const pair = pairOf(a.id, b.id);
    if (isSettled({ key: `pair:${pair}`, rests: [a.text, b.text] }) || isSettled({ key: `merge:${pair}`, rests: pairRests(a, b) })) continue;
    duplicates.push({ id: `pair:${pair}`, kind: "duplicate", question: W.askPair(titleOf(a), titleOf(b)), notes: [show(a), show(b)] });
  }

  const long = notes.map((n) => ({ n, words: wordCount(n.body) }))
    .filter(({ n, words }) => words > settings.oversizedNoteWords && !["length", "split", "compact", "delete"].some((k) => isSettled({ key: `${k}:${n.id}`, rests: [n.text] })))
    .sort((a, b) => b.words - a.words)
    .map(({ n, words }): Candidate => ({ id: `length:${n.id}`, kind: "length", question: W.askLength(titleOf(n), words, settings.oversizedNoteWords), notes: [{ ...show(n), words }] }));

  const summaries = notes.filter((n) => summaryOf(n).length > settings.longestSummary && !isSettled({ key: `summary:${n.id}`, rests: [summaryOf(n)] }))
    .sort((a, b) => summaryOf(b).length - summaryOf(a).length)
    .map((n): Candidate => ({ id: `summary:${n.id}`, kind: "summary", question: W.askSummary(titleOf(n), settings.longestSummary), notes: [show(n)] }));

  const all = Array.from({ length: Math.max(duplicates.length, long.length, summaries.length) }, (_, i) => [duplicates[i], long[i], summaries[i]])
    .flat().filter((c) => c !== undefined);
  return { candidates: all.slice(0, settings.maintenanceQuestions), more: Math.max(all.length - settings.maintenanceQuestions, 0) };
}

/**
 * The pairs of notes that may be about the same one, the strongest first: the same title, then a shared other name,
 * then two that rank each other highest in search. A document's card is in none: each keeps its own document (VU12
 * VU39 DC02).
 */
function likelyPairs(tree: string, seen: Base, notes: WikiNoteRead[], longest: number): [WikiNoteRead, WikiNoteRead][] {
  const byId = new Map(notes.filter((n) => typeOf(n) !== "document").map((n) => [n.id, n]));
  const found = new Map<string, [WikiNoteRead, WikiNoteRead]>();
  const add = (x: string, y: string) => {
    const [a, b] = [x, y].sort().map((id) => byId.get(id));
    if (a && b && !found.has(pairOf(x, y))) found.set(pairOf(x, y), [a, b]);
  };
  for (const f of seen.findings) if (f.kind === "duplicate") add(f.about[0]!, f.about[1]!);
  for (const s of seen.sharedNames) s.notes.forEach((x, i) => s.notes.slice(i + 1).forEach((y) => add(x, y)));
  for (const [x, y] of rankedPairs(tree, [...byId.values()].filter((n) => typeOf(n)), longest)) add(x, y);
  return [...found.values()];
}

/**
 * The pairs of notes of the same type that rank each other highest in search, the best scores first, each note searched
 * by its title and summary: a person and an organisation are never one note (VU39).
 */
function rankedPairs(tree: string, notes: WikiNoteRead[], longest: number): [string, string][] {
  const types = new Map(notes.map((n) => [n.id, typeOf(n)]));
  const asked = notes.map((n) => ({ n, q: `${n.title ?? ""} ${summaryOf(n)}`.slice(0, longest).trim() })).filter((x) => /[\p{L}\p{N}]/u.test(x.q));
  // One read of the vault for every note's search, kept to the other notes of its type before the best is taken, so
  // notes of other types ranking higher never hide it.
  const results = searchEach(tree, asked.map(({ n, q }) => ({ q, only: (_: unknown, id: string) => id !== n.id && types.get(id) === typeOf(n) })), { hits: 1 });
  const top = new Map(asked.flatMap(({ n }, i) => results[i]!.hits.slice(0, 1).map((h) => [n.id, h] as const)));
  return [...top].filter(([a, hit]) => a < hit.id && top.get(hit.id)?.id === a)
    .sort(([, x], [, y]) => y.score + top.get(y.id)!.score - x.score - top.get(x.id)!.score)
    .map(([a, hit]) => [a, hit.id]);
}

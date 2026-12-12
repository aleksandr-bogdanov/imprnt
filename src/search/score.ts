import type { Settings } from "../settings/settings.ts";
import type { Question } from "./question.ts";
import { synonymPlaces, type Synonyms } from "./synonyms.ts";

/** One field of what is scored: its weight, how much its length holds it back, its words' counts and its length (RC10). */
export interface Field {
  weight: number;
  /** BM25's b for this field: 0 for a field that is never held back by its length. */
  b: number;
  counts: Map<string, number>;
  /** How many words it holds; a synonym's key adds none. */
  length: number;
}

/** What is scored: a note, or one paragraph of a note, by the same arithmetic (RC09 RC18). */
export interface Scored {
  fields: Field[];
  /** Where each searched word sits in the text, in words from its start, for nearness (RC14). */
  places: Map<string, number[]>;
}

/** A word's weight across the vault: rare words count more than common ones (RC09). */
export type Rarity = (word: string) => number;

/** BM25's rarity of a word that `having` of `all` notes hold: above zero, since no word is in more notes than there are. */
export const rarity = (all: number, having: number) => Math.log(1 + (all - having + 0.5) / (having + 0.5));

/**
 * The score of a note or a paragraph for the question's terms, BM25F (RC09 RC10): each field's count of a term is
 * weighed and held back by that field's length against its average, the fields are added, and the sum saturates once
 * by the repeat limit. Each synonym group is one term. Phrase terms add their matches without reducing the score of
 * a note that only holds the question's separate words (RC12). A
 * match of only some terms keeps a share of its score that grows with each term matched, from the least share for one
 * up to all of it (RC14). Matched terms within the nearness window in the text lift the score by a part of the rarer
 * term's weight, more the closer they are, and by at most the nearness weight times the score (RC14).
 */
export function score(item: Scored, q: Question, rare: Rarity, averages: number[], s: Settings): number {
  const held = item.fields.map((f, i) => 1 - f.b + f.b * (f.length / (averages[i] || 1)));
  const tfOf = (w: string) => item.fields.reduce((sum, f, i) => {
    const c = f.counts.get(w);
    return c ? sum + (f.weight * c) / held[i]! : sum;
  }, 0);
  const part = (w: string, tf: number) => (rare(w) * tf * (s.repeatLimit + 1)) / (tf + s.repeatLimit);
  let total = 0;
  const covered = new Set<string>();
  const matched: string[] = [];
  const terms = q.terms.filter((w) => !q.phrases.has(w) || q.words.has(w) || tfOf(w) > 0);
  for (const w of terms) {
    const tf = tfOf(w);
    if (tf > 0) {
      const weight = q.words.has(w) ? 1 : Math.max(1, q.phrases.get(w)?.length ?? 1);
      total += weight * part(w, tf); matched.push(w); covered.add(w);
      // Only an additional phrase term answers constituent words; an existing word group keeps its coverage.
      if (!q.words.has(w)) for (const own of q.phrases.get(w) ?? []) covered.add(own);
    }
  }
  if (total <= 0) return 0;
  if (terms.length > 1) total *= s.partialMatchShare + (1 - s.partialMatchShare) * (Math.max(0, covered.size - 1) / (terms.length - 1));
  let lift = 0;
  const near = matched.filter((w) => item.places.has(w));
  for (let x = 0; x < near.length; x++) {
    for (let y = x + 1; y < near.length; y++) {
      const gap = closest(item.places.get(near[x]!)!, item.places.get(near[y]!)!);
      if (gap < s.nearnessWindow) lift += s.nearnessWeight * Math.min(rare(near[x]!), rare(near[y]!)) * (1 - gap / s.nearnessWindow);
    }
  }
  return total + Math.min(lift, s.nearnessWeight * total);
}

/** The smallest distance between two ascending lists of places. */
function closest(a: number[], b: number[]): number {
  let best = Infinity;
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    best = Math.min(best, Math.abs(a[i]! - b[j]!));
    if (a[i]! < b[j]!) i++; else j++;
  }
  return best;
}

/**
 * A field from its parts, such as a title, a file name and each other name, or each paragraph of the text. A synonym
 * is found inside one part, never across two (RC12), and also counts as its group's key at its place. With `places`,
 * the places of the searched words are kept, counted across the parts, or of every word when `searched` is null.
 */
export function fieldOf(parts: string[][], weight: number, b: number, syn: Synonyms, searched: Set<string> | null, places?: Map<string, number[]>): Field {
  const counts = new Map<string, number>();
  let length = 0;
  const add = (w: string, i: number) => {
    counts.set(w, (counts.get(w) ?? 0) + 1);
    if (!places || (searched && !searched.has(w))) return;
    const at = places.get(w);
    if (at) at.push(i); else places.set(w, [i]);
  };
  for (const ws of parts) {
    ws.forEach((w, i) => add(w, length + i));
    for (const p of synonymPlaces(ws, syn)) add(p.key, length + p.at);
    length += ws.length;
  }
  return { weight, b, counts, length };
}

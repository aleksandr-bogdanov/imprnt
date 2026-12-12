import { CoreError } from "../errors.ts";
import type { Synonyms } from "./synonyms.ts";
import { GLUE, words } from "./words.ts";

/** Word terms and additional phrase groups; only groups found solely through a phrase may be optional (RC12). */
export interface Question { terms: string[]; words: Set<string>; phrases: Map<string, string[]> }

/** Find overlapping phrases in the typed word sequence; collapse groups only in the scoring terms. */
export function termsOf(question: string, syn: Synonyms, fold: boolean, longest: number): Question {
  if ([...question].length > longest) {
    throw new CoreError("BAD_SEARCH", `the question is longer than ${longest} characters. Ask with the words that matter.`);
  }
  const written = words(question.replace(/([\p{L}\p{M}\p{N}]+)['’](?:s|m|d|re|ve|ll)(?![\p{L}\p{M}\p{N}])/giu, (word, base: string) => GLUE.has(words(base, false)[0]!) ? base : word), false);
  if (!written.length) throw new CoreError("NO_WORD", "the question holds no word to search for. Ask with at least one word.");
  const folded = words(written.join(" "), fold);
  const kept = folded.filter((_, i) => !GLUE.has(written[i]!));
  const own = (w: string) => syn.get(w)?.find((x) => x.said.length === 1)?.key ?? w;
  const base = new Set((kept.length ? kept : folded).map(own));
  const phrases = new Map<string, string[]>();
  for (const group of syn.values()) for (const phrase of group) {
    if (phrase.said.length < 2) continue;
    const said = phrase.said.map(own);
    if (!folded.some((_, i) => phrase.said.every((w, j) => folded[i + j] === w))) continue;
    phrases.set(phrase.key, [...new Set([...(phrases.get(phrase.key) ?? []), ...said.filter((w) => base.has(w))])]);
  }
  return { terms: [...new Set([...base, ...phrases.keys()])], words: base, phrases };
}

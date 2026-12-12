// How text becomes the words a search compares: the same steps for a question, a note and a tag, so all three agree.
import { stem } from "./stem.ts";

/**
 * English glue words, dropped from a question (RC11). Only words that carry no subject: question words, articles,
 * pronouns, prepositions, conjunctions and the helping verbs. A word that could name a subject stays off the list, so
 * "may" (the month), "will" (a testament), "can", "mine", "us", "it" (a company's IT) and "who" (the health agency)
 * are not on it, nor "status" or "plan".
 */
export const GLUE = new Set([
  "what", "where", "how", "when", "which", "whom", "whose", "why",
  "a", "an", "the", "this", "that", "these", "those",
  "i", "me", "my", "myself", "we", "our", "ours", "you", "your", "yours", "he", "him", "his", "she", "her", "hers",
  "its", "they", "them", "their", "theirs",
  "and", "or", "but", "nor", "so", "than", "if", "then",
  "of", "to", "in", "on", "for", "with", "from", "by", "at", "as", "into", "onto", "about", "over", "under", "between", "through",
  "be", "am", "is", "are", "was", "were", "been", "being", "have", "has", "had", "do", "does", "did", "done",
  "could", "would", "shall", "should", "might", "must",
  "not", "no", "yes", "there", "here",
]);

/**
 * The words of a text (RC13): runs of letters of any alphabet and digits, folded by `folded`; a run with no letter or
 * digit is no word (RC20). An apostrophe joins a word ("don't" is "dont"). With `fold`, English word forms are folded
 * together, after the accents, so "Straße" and "Strasse" take one path. `stems` keeps the forms one search folded.
 */
export function words(text: string, fold: boolean, stems?: Map<string, string>): string[] {
  const out = folded(text).replace(/['\u2019]/g, "").split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (!fold) return out;
  if (!stems) return out.map(stem);
  // One search folds each distinct word once; the map lives only as long as that search (RC15).
  return out.map((w) => { let f = stems.get(w); if (f === undefined) stems.set(w, (f = stem(w))); return f; });
}

/** Latin letters with a stroke, and joined letters, which have no accent Unicode takes off; ß from a capital ẞ, which upper case keeps. */
const STROKES: Record<string, string> = { ł: "l", ø: "o", đ: "d", ħ: "h", æ: "ae", œ: "oe", ß: "ss" };

/**
 * A text without case, and without the accents of Latin, Cyrillic and Greek letters (RC13): é is e, ё is е, й is и, ł is
 * l, ø is o, æ is ae, ß is ss and a final ς is σ. The marks of other scripts are part of their letters and stay. Search
 * and the comparison of names use it alike (IG10).
 */
export function folded(text: string): string {
  const cased = text.normalize("NFD").toUpperCase().toLowerCase().replace(/[łøđħæœß]/g, (c) => STROKES[c]!).replace(/ς/g, "σ").normalize("NFD");
  return cased.replace(/([\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}])\p{M}+/gu, "$1").normalize("NFC");
}

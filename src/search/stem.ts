// English word forms (RC13): the first steps and the final step of the Snowball English stemmer, Porter2, as published
// at snowballstem.org/algorithms/english/stemmer.html: its exception words, step 1a (plurals), step 1b (-ed, -ing), step
// 1c (a final y) and step 5 (a final e, a double l). Steps 2 to 4, which cut derivations such as -ation, are left out:
// they fold words with different meanings together. Step 0 removes an apostrophe ending, and words() already joins
// apostrophes.

const VOWEL = /[aeiouy]/;
const isVowel = (c: string | undefined) => c !== undefined && VOWEL.test(c);

/** Words the published algorithm stems by a list, or leaves alone, before any step. */
const EXCEPTIONS: Record<string, string> = {
  skis: "ski", skies: "sky",
  idly: "idl", gently: "gentl", ugly: "ugli", early: "earli", only: "onli", singly: "singl",
  sky: "sky", news: "news", howe: "howe", atlas: "atlas", cosmos: "cosmos", bias: "bias", andes: "andes",
};

/** Bases whose -ing ending the published algorithm leaves intact. */
const KEEP_ING = new Set(["inn", "out", "cann", "herr", "earr", "even"]);

const DOUBLE = /(bb|dd|ff|gg|mm|nn|pp|rr|tt)$/;

/** Where the region after the first non-vowel that follows a vowel starts, looking from `from`. */
function after(w: string, from: number): number {
  for (let i = from + 1; i < w.length; i++) if (!isVowel(w[i]) && isVowel(w[i - 1])) return i + 1;
  return w.length;
}

/** Where R1 starts: as `after` from the start, or after one of the published prefixes. R2 is the same again in R1. */
function r1(w: string): number {
  for (const p of ["gener", "commun", "arsen", "past", "univers", "later", "emerg", "organ", "inter"]) if (w.startsWith(p)) return p.length;
  return after(w, 0);
}

/** A word ending in a short syllable: a non-vowel, a vowel, a non-vowel other than w, x or Y; or a vowel and a non-vowel that are the whole word, or past. */
function endsShort(w: string): boolean {
  const n = w.length;
  return w.endsWith("past") || (n === 2
    ? isVowel(w[0]) && !isVowel(w[1])
    : n > 2 && !isVowel(w[n - 3]) && isVowel(w[n - 2]) && !isVowel(w[n - 1]) && !"wxY".includes(w[n - 1]!));
}

/** One word of Latin letters a to z, folded; any other word, and a word of two letters or fewer, is left as it is. */
export function stem(word: string): string {
  if (word.length <= 2 || !/^[a-z]+$/.test(word)) return word;
  // Its own words only: "constructor" is a word, never the list's inherited function.
  if (Object.hasOwn(EXCEPTIONS, word)) return EXCEPTIONS[word]!;
  // A y that starts the word or follows a vowel is a consonant, marked Y so it is no vowel below.
  let w = "";
  for (const c of word) w += c === "y" && (w === "" || isVowel(w[w.length - 1])) ? "Y" : c;

  const one = r1(w), two = after(w, one);

  // Step 1a.
  if (w.endsWith("sses")) w = w.slice(0, -2);
  else if (w.endsWith("ied") || w.endsWith("ies")) w = w.length > 4 ? w.slice(0, -2) : w.slice(0, -1);
  else if (w.endsWith("us") || w.endsWith("ss")) { /* left as it is */ }
  else if (w.endsWith("s") && VOWEL.test(w.slice(0, -2))) w = w.slice(0, -1);

  // Step 1b: the longest of these endings.
  const end = ["eedly", "ingly", "edly", "eed", "ing", "ed"].find((e) => w.endsWith(e));
  if (end === "eed" || end === "eedly") {
    if (w.length - end.length >= one && !["proc", "exc", "succ"].includes(w.slice(0, -end.length))) w = w.slice(0, -end.length) + "ee";
  } else if (end) {
    const base = w.slice(0, -end.length);
    if (end === "ing" && /^[^aeiouy]y$/.test(base)) w = base[0] + "ie";
    else if (end === "ing" && KEEP_ING.has(base)) { /* left as it is */ }
    else if (VOWEL.test(base)) {
      w = base;
      if (/(at|bl|iz)$/.test(w)) w += "e";
      else if (DOUBLE.test(w)) {
        if (!/^[aeo].{2}$/.test(w)) w = w.slice(0, -1);
      } else if (one >= w.length && endsShort(w)) w += "e";
    }
  }

  // Step 1c: a final y after a consonant that is not the first letter is i.
  if (/[yY]$/.test(w) && w.length > 2 && !isVowel(w[w.length - 2])) w = w.slice(0, -1) + "i";

  // Step 5: a final e goes in R2, or in R1 when no short syllable comes before it; a final l in R2 after an l goes.
  if (w.endsWith("e") && (w.length - 1 >= two || (w.length - 1 >= one && !endsShort(w.slice(0, -1))))) w = w.slice(0, -1);
  else if (w.endsWith("ll") && w.length - 1 >= two) w = w.slice(0, -1);
  return w.replace(/Y/g, "y");
}

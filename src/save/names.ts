import { wordKey } from "../notes/slug.ts";
import { folded } from "../search/words.ts";

// Letters of the Cyrillic and Greek alphabets in Latin, so a name written in one of them matches its Latin
// transliteration (IG10). Case and accents are dropped by the same folding search uses.
const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", ґ: "g", д: "d", е: "e", ё: "e", є: "ye", ж: "zh", з: "z", и: "i", і: "i", ї: "yi", й: "y",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ў: "u", ф: "f", х: "kh", ц: "ts",
  ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya", ђ: "dj", ј: "j", љ: "lj", њ: "nj",
  ћ: "c", џ: "dz",
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x",
  ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};

/**
 * The form two names are compared in: folded, in Latin letters, words joined by hyphens, so "Мила Новак", "mila novak"
 * and "Míla Novák" are one name (IG10). It is a comparison key only, never a file name.
 */
export function nameKey(name: string): string {
  // A letter is looked up whole first, so й is y and not an и with a mark, then without its mark, so ά is a.
  return wordKey(folded([...name.normalize("NFC").toLowerCase()].map((ch) => LATIN[ch] ?? LATIN[ch.normalize("NFKD")[0]!] ?? ch).join("")));
}

/** A name without the words in brackets after it, such as "Dr Weber" for "Dr Weber (dentist)" (IG10 IG47). */
export const ownName = (name: string) => name.replace(/\s*\([^()]*\)\s*$/, "");

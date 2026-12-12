import { CoreError } from "../errors.ts";
import { line } from "../text/catalog.ts";

// The CLI's words: each command knows its flags, and takes a value only when it is named after its flag. A word that
// starts with a hyphen is never a value, `--help` and `-h` ask for the help and nothing else, and a word the command
// does not know is refused with the list of the ones it does (IG38).

export interface Parsed {
  /** The flags and their values, in the order given, so a flag can follow the one before it. */
  flags: [string, string | true][];
  /** The words that are not flags. */
  words: string[];
  help: boolean;
}

/** `valued` flags take the next word as their value; `bare` ones take none; `words` says whether plain words are taken. */
export function parseArgs(command: string, argv: string[], spec: { valued: string[]; bare?: string[]; words?: boolean }): Parsed {
  const out: Parsed = { flags: [], words: [], help: false };
  // Help asked anywhere, even where a value was due, shows the help and nothing else is read (IG38).
  if (argv.some((w) => w === "--help" || w === "-h")) return { ...out, help: true };
  const known = [...spec.valued, ...(spec.bare ?? []), "--help", "-h"];
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i]!;
    if (spec.valued.includes(w)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("-")) throw new CoreError("BAD_ARGUMENTS", line("needsValue", { word: w }));
      out.flags.push([w, v]);
      i++;
      continue;
    }
    if (spec.bare?.includes(w)) { out.flags.push([w, true]); continue; }
    if (w.startsWith("-") || !spec.words) throw new CoreError("BAD_ARGUMENTS", line("unknownWord", { word: w, command, words: known.join(", ") }));
    out.words.push(w);
  }
  return out;
}

/** The last value given for a flag. */
export const valueOf = (p: Parsed, flag: string): string | undefined => {
  const v = p.flags.filter(([f]) => f === flag).at(-1)?.[1];
  return typeof v === "string" ? v : undefined;
};

/** A flag's value as a number, or a refusal that says the flag takes one. */
export function numberOf(p: Parsed, flag: string): number | undefined {
  const v = valueOf(p, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new CoreError("BAD_ARGUMENTS", line("badNumber", { word: flag, value: v }));
  return n;
}

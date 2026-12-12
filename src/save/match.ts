import { basename } from "node:path";
import { nameKey, ownName } from "./names.ts";

/** A note, by the names a new note is compared with (IG09). */
export interface Named { id: string; title: string | null; aliases: string[] }

export interface Match {
  id: string;
  /** What matched, as the reply names it (IG12). */
  by: "title" | "file name" | "other name";
  /** The new note's name that matched. */
  name: string;
}

/** A note's names in the forms they are compared in, made once for every note a call compares. */
export type NameForms = ReturnType<typeof nameForms>[number];

export function nameForms(others: Named[]) {
  return others.map((n) => ({
    n,
    keys: [
      { key: nameKey(n.title ?? ""), by: "title" as const },
      { key: nameKey(basename(n.id)), by: "file name" as const },
      ...n.aliases.map((a) => ({ key: nameKey(a), by: "other name" as const })),
    ].filter((k) => k.key),
    // The words of the note's own names: its title and other names without their brackets, never its file name.
    own: [n.title ?? "", ...n.aliases].map((s) => ({ words: nameKey(ownName(s)).split("-"), by: s === n.title ? "title" as const : "other name" as const })),
  }));
}

/**
 * The notes that already cover a new note, found by title, file name and other names, compared folded and across
 * alphabets (IG09 IG10). A one-word name matches a note when it is a word of that note's own name, never of the words
 * in brackets after it. Return every candidate so an ambiguous name is refused for the model to decide (IG10).
 */
export function matchesOf(names: { title: string; fileName: string; aliases: string[] }, forms: NameForms[]): Match[] {
  const out: Match[] = [];
  const found = (id: string, by: Match["by"], name: string) => {
    if (!out.some((m) => m.id === id)) out.push({ id, by, name });
  };
  for (const name of [names.title, ownName(names.title), names.fileName, ...names.aliases]) {
    const key = nameKey(name);
    if (!key) continue;
    for (const f of forms) {
      const hit = f.keys.find((k) => k.key === key);
      if (hit) found(f.n.id, hit.by, name);
    }
    if (key.includes("-")) continue;
    const carriers = forms.filter((f) => f.own.some((o) => o.words.includes(key)));
    for (const f of carriers) found(f.n.id, f.own.find((o) => o.words.includes(key))!.by, name);
  }
  return out;
}

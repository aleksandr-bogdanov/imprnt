import { wordCount } from "../notes/note.ts";

/** The Vault Rules: one file in the hidden `.imprnt/`, so no engine loads it by itself, and in git (RL01). */
export const RULES_FILE = ".imprnt/rules.md";

const words = (text: string) => text.split(/\s+/).filter((w) => wordCount(w) > 0);

/**
 * How many words a change to the rules added and removed, counted as the words each side holds more of than the other,
 * so a word moved inside the file counts as neither.
 */
function wordChange(before: string, after: string): { added: number; removed: number } {
  const count = new Map<string, number>();
  for (const w of words(before)) count.set(w, (count.get(w) ?? 0) + 1);
  for (const w of words(after)) count.set(w, (count.get(w) ?? 0) - 1);
  let added = 0;
  let removed = 0;
  for (const n of count.values()) {
    if (n > 0) removed += n;
    else added -= n;
  }
  return { added, removed };
}

/** The line of every change to the Vault Rules, whoever made it (RL19). */
export function rulesChangedLine(vaultName: string, before: string, after: string): string {
  const { added, removed } = wordChange(before, after);
  return `The rules of ${vaultName} changed: ${added} words added, ${removed} removed.`;
}

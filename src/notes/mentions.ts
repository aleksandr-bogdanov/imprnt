import { CoreError } from "../errors.ts";
import { gitBytes } from "../git/git.ts";
import { fingerprintIn } from "../vault/records.ts";

/** Plain names and their fingerprint tokens protect files regardless of the surrounding spelling. */
export function holdsName(texts: readonly string[]): (name: string) => boolean {
  // Each text is searched on its own: joined, a large vault's records pass the longest string the runtime can hold.
  // A binary file read as text holds no name, as git judges binary: a NUL byte in its first 8,000 characters.
  const all = texts.filter((t) => !t.slice(0, 8000).includes("\u0000")).map((t) => t.toLowerCase());
  return (name) => {
    const plain = name.toLowerCase(), token = fingerprintIn(plain);
    return all.some((t) => t.includes(plain) || (token !== undefined && t.includes(token)));
  };
}

/**
 * Which of these names the vault's text held in its history, or in the texts touched `since` then. Full-context patches
 * include both versions of touched text, even when the mention itself did not change. Every name is looked for in one
 * pass that holds one text at a time, as a vault's whole history is larger than the memory a runtime has. Binary files
 * show as "Binary files differ" and hold no name.
 */
export function namesChanged(vault: string, names: readonly string[], since?: Date): Set<string> {
  const found = new Set<string>();
  if (!names.length) return found;
  const r = gitBytes(vault, ["log", "--full-history", "-m", "--format=", "-p", "--no-renames",
    "--unified=2147483647", ...(since ? [`--since-as-filter=${since.toISOString()}`] : []), "--", "wiki", "raw"]);
  if (!r.ok) throw new CoreError("GIT_FAILED", `git log failed in ${vault}: ${r.stderr.trim()}`);
  // With its full context a file is one hunk, and only a header line starts with these words: a text's own lines start
  // with a space, a plus or a minus.
  const HEADER = "diff --git ", HUNK = "\n@@ ";
  for (let at = 0; at >= 0 && at < r.out.length && found.size < names.length;) {
    const next = r.out.indexOf(`\n${HEADER}`, at);
    const end = next < 0 ? r.out.length : next;
    const hunk = r.out.indexOf(HUNK, at);
    if (hunk >= 0 && hunk < end) {
      const text = r.out.indexOf(10, hunk + 1);
      if (text >= 0 && text < end) {
        const holds = holdsName([r.out.subarray(text + 1, end).toString("utf8")]);
        for (const name of names) if (!found.has(name) && holds(name)) found.add(name);
      }
    }
    at = next < 0 ? -1 : next + 1;
  }
  return found;
}

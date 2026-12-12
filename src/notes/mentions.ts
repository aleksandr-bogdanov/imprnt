import { git } from "../git/git.ts";
import { fingerprintIn } from "../vault/records.ts";

/** Plain names and their fingerprint tokens protect files regardless of the surrounding spelling. */
export function holdsName(texts: readonly string[]): (name: string) => boolean {
  const all = texts.join("\u0000").toLowerCase();
  return (name) => {
    const plain = name.toLowerCase(), token = fingerprintIn(plain);
    return all.includes(plain) || (token !== undefined && all.includes(token));
  };
}

/** Full-context patches include both versions of touched text, even when the mention itself did not change. */
export function namesChanged(vault: string, since?: Date): (name: string) => boolean {
  let held: ReturnType<typeof holdsName> | undefined;
  return (name) => {
    if (!held) {
      let inText = false;
      const patch = git(vault, ["log", "--full-history", "-m", "--format=", "-p", "--text", "--no-renames",
        "--unified=2147483647", ...(since ? [`--since-as-filter=${since.toISOString()}`] : []), "--", "wiki", "raw"]);
      const lines = patch.split("\n").filter((line) => {
        if (line.startsWith("diff --git ")) inText = false;
        if (line.startsWith("@@ ")) { inText = true; return false; }
        return inText && /^[ +\-]/.test(line);
      }).map((line) => line.slice(1));
      held = holdsName(lines);
    }
    return held(name);
  };
}

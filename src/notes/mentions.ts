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

/** Full-context patches include both versions of touched text, even when the mention itself did not change. */
export function namesChanged(vault: string, since?: Date): (name: string) => boolean {
  let held: ReturnType<typeof holdsName> | undefined;
  return (name) => {
    if (!held) {
      let inText = false;
      // Binary files show as "Binary files differ" and hold no name. The patch is read line by line from its bytes, as
      // a vault's whole history can pass the longest string the runtime can hold.
      const r = gitBytes(vault, ["log", "--full-history", "-m", "--format=", "-p", "--no-renames",
        "--unified=2147483647", ...(since ? [`--since-as-filter=${since.toISOString()}`] : []), "--", "wiki", "raw"]);
      if (!r.ok) throw new CoreError("GIT_FAILED", `git log failed in ${vault}: ${r.stderr.trim()}`);
      const lines: string[] = [];
      for (let at = 0; at < r.out.length;) {
        let end = r.out.indexOf(10, at);
        if (end < 0) end = r.out.length;
        const line = r.out.subarray(at, end).toString("utf8");
        at = end + 1;
        if (line.startsWith("diff --git ")) inText = false;
        if (line.startsWith("@@ ")) { inText = true; continue; }
        if (inText && /^[ +\-]/.test(line)) lines.push(line.slice(1));
      }
      held = holdsName(lines);
    }
    return held(name);
  };
}

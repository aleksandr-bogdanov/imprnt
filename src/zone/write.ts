import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { commitOutside, git, gitRun, stageKept } from "../git/git.ts";
import { locked } from "../vault/lock.ts";
import { journaled, pairSide } from "../vault/pair.ts";
import { apply, asPerson, prepare, writeVault, type FileWrite } from "../vault/write.ts";
import { inZone, ZONE_FILES, ZONE_RESERVED, type Zone } from "./zone.ts";

// A write that touches the zone makes one commit in each repository it touched, the vault's and the zone's, both
// marked with the same mark, so Undo finds one from the other and reverts both or neither (SZ17).

/**
 * The trailer that marks every commit of one change that touched the zone: `<mark>/<n>`, where n is how many
 * repositories the change committed in, so Undo knows a commit whose counterpart it cannot find is half of a pair (SZ17).
 */
export const PAIR_TRAILER = "Imprnt-Pair";

/**
 * The trailer a move's commit carries, `<old ID> <new ID>`, and an Undo of it the other way: the receipt of where the
 * note went, which Undo reads to take the person's own links back with it (SZ38).
 */
export const MOVED_TRAILER = "Imprnt-Moved";

export interface SaveWrite {
  /** The vault's commit, or null when it changed nothing there. */
  commit: string | null;
  /** The zone's commit, or null when it changed nothing there. */
  zone: string | null;
}

/** A new mark for one change, or the one a caller gave, such as the Hub's for the press it runs (SZ17). */
export const newMark = (given?: string) => (given && /^[0-9a-f]{8,40}$/.test(given) ? given : randomBytes(8).toString("hex"));

/** Runs `call` with the vault and, when it has a zone Core writes, the zone to itself, always in that order, from its first read to its last write (SZ17). */
export const holdingBoth = <T>(vault: string, zone: Zone | null, call: () => T): T =>
  locked(vault, () => (zone?.rules ? locked(zone.root, call) : call()));

/**
 * Writes one change: its files in the zone into the zone's repository, the rest into the vault's, each as one commit.
 * Both are checked whole before either is written, their indexes included, then written under the pair's journal, so
 * when either cannot be written, or Core is killed between them, both are taken back: both commit or neither. A file
 * kept outside git that the change removes leaves inside the journal, before either commits (SZ17 SZ12 SZ14).
 */
export function writePair(vault: string, zone: Zone | null, files: FileWrite[], message: string, person: string | undefined, given?: string): SaveWrite & { mark: string | null } {
  const shared = zone ? files.filter((f) => inZone(zone, f.path)) : [];
  if (!shared.length) return { commit: writeVault(vault, files, message).commit, zone: null, mark: null };
  const z = zone!;
  return holdingBoth(vault, z, () => {
    const own = prepare(vault, files.filter((f) => !inZone(z, f.path)));
    const theirs = prepare(vault, shared, z);
    const mark = newMark(given);
    const sides = [own, theirs].filter((p) => changes(p)).length;
    const marked = `${message}\n\n${PAIR_TRAILER}: ${mark}/${sides}`;
    // What changed around Core is committed first, so the vault's head holds what each file of the pair held.
    commitOutside(vault);
    return journaled(vault, sides, [pairSide(vault, own, { mark }), pairSide(vault, theirs, { mark })], [own, theirs], () => {
      const a = apply(own, marked);
      const b = apply(theirs, marked, person);
      return { commit: a.commit, zone: b.commit, mark };
    });
  });
}

/**
 * Commits what was written in the vault's copy of the zone around Core's tools since its last commit, as the vault's
 * person, so it is in the zone's history and an Undo takes it back (X32 X39): staged as the vault's own audit stages,
 * a note its ignore rules hide included, and committed only for the paths it may hold. The zone's rules, which change
 * only on the Board, its files kept outside git and git's own files never are, even when staged before (SZ07). Null
 * when nothing was written, or the zone takes no write of Core's (SZ21). The caller holds the vault.
 */
export function commitZoneOutside(zone: Zone | null, person: string | undefined): string | null {
  if (!zone?.rules) return null;
  const allowed = (p: string) => !ZONE_RESERVED.has(p.split("/")[0]!) && p.split("/")[0] !== ZONE_FILES;
  return locked(zone.root, () => {
    stageKept(zone.root, ["."], allowed, () => true);
    const paths = git(zone.root, ["diff", "--cached", "--name-only", "-z", "--no-renames"]).split("\0").filter((p) => p && allowed(p));
    if (!paths.length) return null;
    git(zone.root, [...asPerson(person), "--literal-pathspecs", "commit", "-q", "--no-verify", "-m", "Written outside the Save tool", "--pathspec-from-file=-", "--pathspec-file-nul"], paths.join("\0") + "\0");
    return gitRun(zone.root, ["rev-parse", "HEAD"]).stdout.trim();
  });
}

/** Whether a prepared write changes anything git keeps. */
const changes = (p: ReturnType<typeof prepare>) => p.files.some((f) => {
  if (p.side.untracked(f.path)) return false;
  if (f.bytes === null) return gitRun(p.side.root, ["ls-files", "--error-unmatch", "--", f.full]).ok;
  try { return !readFileSync(f.full).equals(f.bytes); } catch { return true; }
});

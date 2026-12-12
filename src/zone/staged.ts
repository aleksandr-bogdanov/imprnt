import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, gitRun, showBytes } from "../git/git.ts";
import { parseNote } from "../notes/note.ts";
import { walk } from "../vault/records.ts";
import { asPerson, type FileWrite } from "../vault/write.ts";
import { ZONE_FILES, type Zone } from "./zone.ts";

// A harvest's own view of the zone (SZ09): a copy of the zone inside the harvest's own working copy, at the same
// folder, with the zone's files kept once, so the harvest reads every shared note and saves into the zone through the
// same tool under the same rules, while the zone itself is untouched. At its finish the view takes in the zone as it
// is then, so Vault Check reads the notes as both repositories will hold them, and the zone is written by the same
// writer as a save; a failed harvest's view goes with its working copy. The copy borrows the zone's history and is
// never one of the zone's own working trees, so the zone's repository stays as its sync checks it.

/** Makes the harvest's view of the zone in its working copy, from the zone as it is now; nothing when the vault has no zone Core writes. */
export function stageZone(zone: Zone | null, tree: string): void {
  if (!zone?.rules) return;
  git(tree, ["clone", "-q", "--shared", zone.root, join(tree, zone.folder)]);
  linkFiles(zone, join(tree, zone.folder));
}

/** The zone's files kept once, which git leaves out, in the view as the zone holds them, so a shared card finds its original (SZ22). */
function linkFiles(zone: Zone, staged: string): void {
  for (const p of originals(zone.root)) {
    if (existsSync(join(staged, p))) continue;
    mkdirSync(dirname(join(staged, p)), { recursive: true });
    // A file kept once is never changed, so the view may hold the same file; a copy where a link cannot be made.
    try { linkSync(join(zone.root, p), join(staged, p)); } catch { copyFileSync(join(zone.root, p), join(staged, p)); }
  }
}

/** The zone's files kept once, without the repository the sync may keep them in, `_files/.git`, which is no file of the zone's (SZ22 DC09). */
const originals = (root: string) => walk(root, ZONE_FILES).filter((p) => !p.split("/").includes(".git"));

const viewOf = (zone: Zone | null, tree: string): string | null =>
  zone?.rules && existsSync(join(tree, zone.folder, ".git")) ? join(tree, zone.folder) : null;

/**
 * Brings the zone as it is now into the harvest's view, merged as the vault's person: null when it took it in, else why
 * not. The caller holds the zone, so the view then holds the zone and what the harvest saved there, and nothing else.
 */
export function catchUpZone(zone: Zone | null, tree: string, person: string | undefined): string | null {
  const staged = viewOf(zone, tree);
  if (!staged) return null;
  git(staged, ["fetch", "-q", "--no-tags", zone!.root, "HEAD"]);
  const live = git(staged, ["rev-parse", "FETCH_HEAD"]).trim();
  if (!gitRun(staged, ["merge-base", "--is-ancestor", live, "HEAD"]).ok) {
    const r = gitRun(staged, [...asPerson(person), "merge", "-q", "--no-edit", "-m", "The shared notes as they are now", live]);
    if (!r.ok) {
      gitRun(staged, ["merge", "--abort"]);
      return "the shared notes changed the same lines meanwhile";
    }
  }
  linkFiles(zone!, staged);
  return null;
}

/**
 * What the harvest saved in the zone, once its view took the zone in: the writes that make the zone hold what the view
 * holds, as vault paths, its new files kept once included, and the shared notes it made or changed (SZ09 SZ22).
 */
export function zoneSaved(zone: Zone | null, tree: string): { writes: FileWrite[]; notes: { id: string; title: string; change: "new" | "changed" }[]; tip: string | null; commits: string[] } {
  const staged = viewOf(zone, tree);
  if (!staged) return { writes: [], notes: [], tip: null, commits: [] };
  const z = zone!;
  const live = git(z.root, ["rev-parse", "HEAD"]).trim();
  const tip = git(staged, ["rev-parse", "HEAD"]).trim();
  // The harvest's own saves in the zone, each its own commit marked as its counterpart in the vault is (SZ17).
  const commits = git(staged, ["rev-list", "--reverse", "--no-merges", `${live}..${tip}`]).split("\n").filter(Boolean);
  const parts = git(staged, ["diff", "--no-renames", "--name-status", "-z", live, "HEAD"]).split("\0").filter(Boolean);
  const writes: FileWrite[] = [];
  const notes: { id: string; title: string; change: "new" | "changed" }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [status, path] = [parts[i]!, parts[i + 1]!];
    const bytes = status === "D" ? null : showBytes(staged, "HEAD", path);
    writes.push({ path: `${z.folder}/${path}`, bytes });
    if (bytes && path.endsWith(".md") && !path.startsWith("_")) {
      notes.push({ id: `${z.id}/${path.slice(0, -3)}`, title: parseNote(Buffer.from(bytes).toString("utf8")).title ?? path.slice(0, -3), change: status === "A" ? "new" : "changed" });
    }
  }
  // A file kept once that the zone holds already, the same file, is no write; one that differs under the same name is,
  // so the writer refuses it before either repository moves (SZ17).
  for (const p of originals(staged)) {
    const bytes = readFileSync(join(staged, p));
    if (!existsSync(join(z.root, p)) || !readFileSync(join(z.root, p)).equals(bytes)) writes.push({ path: `${z.folder}/${p}`, bytes });
  }
  return { writes, notes, tip, commits };
}

/**
 * Makes the harvest's own commits the zone's history, once the writer has written what they hold: the view took in the
 * zone as it was at `base`, so the zone's line moves on from there to them, and the tree is the one just written; any
 * other is refused, and the pair is taken back (SZ09 SZ17).
 */
export function takeView(zone: Zone | null, tree: string, base: string): void {
  const staged = viewOf(zone, tree);
  if (!staged) return;
  const root = zone!.root;
  git(root, ["fetch", "-q", "--no-tags", staged, "HEAD"]);
  const tip = git(root, ["rev-parse", "FETCH_HEAD"]).trim();
  if (!gitRun(root, ["merge-base", "--is-ancestor", base, tip]).ok || git(root, ["rev-parse", "HEAD^{tree}"]).trim() !== git(root, ["rev-parse", `${tip}^{tree}`]).trim()) {
    throw new Error("the shared notes the harvest saved are not what was written");
  }
  git(root, ["reset", "-q", "--soft", tip]);
}

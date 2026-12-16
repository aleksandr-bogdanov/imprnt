import { lockFolder } from "./permissions.ts";
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check } from "../check/check.ts";
import { INDEX_FILE, REVIEW_FILE } from "../check/control.ts";
import type { Finding } from "../check/findings.ts";
import { TAGS_FILE } from "../check/tags.ts";
import { commitStaged, git, gitDirOf, gitRun, head, showEach } from "../git/git.ts";
import { cardFile } from "../documents/cards.ts";
import { parseNote } from "../notes/note.ts";
import { changedPaths } from "../save/around.ts";
import { walk } from "./records.ts";
import { writeVault, type FileWrite } from "./write.ts";

// A branch of the vault in its own working copy: a harvest writes one (HV33), and so does Vault Maintenance (VU09).
// This module does the branch's work: make it, join it onto the vault, check the joined copy, publish it, drop it. What
// may go in, and when a check's findings fail it, is the caller's.

export interface Branch {
  id: string;
  branch: string;
  /** The branch's own working copy, a git worktree, so its writes never land in the files other sessions use. */
  tree: string;
  /** The commit it started from. */
  base: string;
  /** The vault's files in `files/` when it started, which git does not hold. */
  files: string[];
}

/** Where branches' working copies live: in the vault's git folder, invisible to its commits and to Vault Check. */
export const branchesDir = (vault: string) => join(gitDirOf(vault), "imprnt-branch");

/** The vault's index, tag list and review list: never merged, Vault Check rebuilds them on the joined copy (HV33). */
const CONTROL = [INDEX_FILE, TAGS_FILE, REVIEW_FILE];

/** A branch's name from a moment, so the same clock gives the same name; a second one that second gets a number. */
export function newBranchId(vault: string, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");
  for (let n = 1; ; n++) {
    const id = n === 1 ? stamp : `${stamp}-${n}`;
    if (!existsSync(join(branchesDir(vault), id))) return id;
  }
}

/**
 * Makes a branch from the vault's HEAD in its own working copy, with the vault's files linked in: `files/` is
 * create-only, so a link never changes, and what the branch adds there reaches the vault's files only when it is
 * published. The caller holds the vault and has committed what was written around core.
 */
export function makeBranch(vault: string, id: string, kind: string): Branch {
  const b: Branch = { id, branch: `imprnt-${kind}/${id}`, tree: join(branchesDir(vault), id, "tree"), base: head(vault)!, files: walk(vault, "files") };
  try {
    git(vault, ["worktree", "add", "-q", "--no-checkout", "-b", b.branch, b.tree, b.base]);
    linkLarge(vault, b.tree);
    git(b.tree, ["reset", "-q", "--hard", b.base]);
    for (const p of b.files) linkInto(vault, b.tree, p);
  } catch (e) {
    dropBranch(vault, b);
    throw e;
  }
  return b;
}

/** A raw record this big is linked into a branch's working copy, never copied: a vault holds gigabytes of scans and recordings. */
const LARGE = 256 * 1024;

/**
 * Links the vault's large raw records into a branch's empty working copy, with the vault's own index beside them, so
 * the reset that fills the copy finds them there and writes the rest. Git compares each with the index: one that is not
 * what the commit holds is replaced by a new file, and the vault's own keeps its bytes. The index keeps its time, which
 * git reads to tell a file changed in the same moment.
 */
function linkLarge(vault: string, tree: string): void {
  const index = join(gitDirOf(vault), "index");
  if (!existsSync(index)) return;
  for (const p of git(vault, ["ls-files", "-z", "--", "raw"]).split("\0").filter(Boolean)) {
    const at = lstatSync(join(vault, p), { throwIfNoEntry: false });
    if (!at?.isFile() || at.size < LARGE) continue;
    mkdirSync(dirname(join(tree, p)), { recursive: true });
    linkSync(join(vault, p), join(tree, p));
  }
  const copy = join(gitDirOf(tree), "index");
  const { atime, mtime } = statSync(index);
  copyFileSync(index, copy);
  utimesSync(copy, atime, mtime);
}

const linkInto = (from: string, to: string, p: string) => {
  mkdirSync(dirname(join(to, p)), { recursive: true });
  chmodSync(join(from, p), 0o444);
  linkSync(join(from, p), join(to, p));
};

/**
 * The notes the branch deleted since it started. Documents count as a set: a card the branch changed or removed names
 * a document by the fingerprint its `file` value keeps, and that document is deleted when no card names it at the end,
 * whatever moved where. Two fingerprints name one document when one starts with the other, whatever the length setting
 * was when each was written. Any other note that left was deleted (DC12 DC27).
 */
export function deletedNotes(b: Branch): string[] {
  const end = head(b.tree)!;
  const changed = changedPaths(b.tree, b.base, end).filter((c) => c.path.startsWith("wiki/") && c.path.endsWith(".md"));
  const before = showEach(b.tree, b.base, changed.map((c) => c.path)).map((t) => cardFile(parseNote(t))?.short);
  const notes = git(b.tree, ["ls-tree", "-r", "--name-only", "-z", end, "--", "wiki"]).split("\0").filter((p) => p.endsWith(".md"));
  const named = showEach(b.tree, end, notes).flatMap((t) => cardFile(parseNote(t))?.short ?? []);
  return changed.flatMap((c, i) => {
    const short = before[i];
    if (!short) return c.status === "D" ? [c.path] : [];
    return named.some((n) => n.startsWith(short) || short.startsWith(n)) ? [] : [c.path];
  });
}

export type Joined =
  | { clashes: string[] }
  | {
    /** The joined commit, with Vault Check's rebuild of the control files on it, which the vault moves to when published. */
    tip: string;
    /** Vault Check's findings on the joined copy: its own notes, rules, settings, strays and files. */
    findings: Finding[];
    /** The branch's own changes to `files/`: what it added, and what it removed. */
    added: string[];
    removed: string[];
  };

/**
 * Joins the branch onto the vault as it is now, in the branch's working copy, and runs Vault Check there, so the vault
 * changes only when the caller publishes (HV33 HV35 VC09). A clash on a note leaves the vault's side and joins nothing.
 * The control files keep the vault's side, and the check rebuilds them on the joined copy. The copy's `files/` is the
 * vault's as it is now with the branch's own changes. A check that cannot finish throws, and nothing is joined. The
 * caller holds the vault.
 */
export function joinBranch(vault: string, b: Branch, opts: { message: string; keepEmpty: boolean; now: Date }): Joined {
  const current = head(vault)!;
  git(b.tree, ["checkout", "-q", "--detach", current]);
  const merge = gitRun(b.tree, ["merge", "--no-ff", "--no-commit", "-q", b.branch]);
  const unmerged = () => git(b.tree, ["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean);
  if (!merge.ok && !unmerged().length) return { clashes: [merge.stderr.trim()] };
  for (const f of CONTROL) {
    if (gitRun(b.tree, ["cat-file", "-e", `${current}:${f}`]).ok) git(b.tree, ["checkout", current, "--", f]);
    else git(b.tree, ["rm", "-q", "-f", "--ignore-unmatch", "--", f]);
  }
  const clashes = unmerged();
  if (clashes.length) {
    gitRun(b.tree, ["merge", "--abort"]);
    return { clashes };
  }
  if (!commitStaged(b.tree, opts.message)) {
    const merging = gitRun(b.tree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok;
    if (merging || opts.keepEmpty) git(b.tree, ["commit", "-q", "--no-verify", ...(merging ? [] : ["--allow-empty"]), "-m", opts.message]);
  }
  const inVault = new Set(walk(vault, "files"));
  const atStart = new Set(b.files);
  const inTree = walk(b.tree, "files");
  const added = inTree.filter((p) => !inVault.has(p) && !atStart.has(p));
  const removed = b.files.filter((p) => inVault.has(p) && !existsSync(join(b.tree, p)));
  // What the vault added or removed meanwhile is in the joined copy too.
  for (const p of inVault) if (!atStart.has(p) && !existsSync(join(b.tree, p))) linkInto(vault, b.tree, p);
  for (const p of inTree) if (atStart.has(p) && !inVault.has(p)) rmSync(join(b.tree, p));
  const result = check(b.tree, { now: opts.now });
  return { tip: head(b.tree)!, findings: result.findings, added, removed };
}

/**
 * Publishes a joined branch: the vault moves to its joined commit, so every commit of the branch stays one the Undo tool
 * reverts, and the branch's files are written into `files/`. Its removals of files there go only when the caller allows
 * them; removed notes are in the joined commit. The caller holds the vault.
 */
export function publish(vault: string, b: Branch, j: Extract<Joined, { tip: string }>, opts: { fileRemovals: boolean }): void {
  if (head(vault) !== j.tip) git(vault, ["merge", "--ff-only", "-q", j.tip]);
  const files: FileWrite[] = [
    ...j.added.map((p) => ({ path: p, bytes: readFileSync(join(b.tree, p)) })),
    ...(opts.fileRemovals ? j.removed.map((p) => ({ path: p, bytes: null })) : []),
  ];
  if (files.length) writeVault(vault, files, `${b.branch}: its files`);
}

/**
 * Brings the vault's commits into the branch's working copy, so the branch's later commits build on them: a change
 * written to both, such as one a person approved in a maintenance run, then joins as one change with no clash (VU09).
 * When it cannot merge cleanly, the branch stays as it was and the join reports the clash. The caller holds the vault.
 */
export function catchUp(vault: string, b: Branch, message: string): boolean {
  const r = gitRun(b.tree, ["merge", "-q", "--no-edit", "-m", message, head(vault)!]);
  if (!r.ok) gitRun(b.tree, ["merge", "--abort"]);
  return r.ok;
}

/** Deletes the branch, its working copy and everything kept beside it, published or not. */
export function dropBranch(vault: string, b: Pick<Branch, "id" | "branch" | "tree">): void {
  const folder = join(branchesDir(vault), b.id);
  if (existsSync(folder)) makeRemovable(folder);
  // Removing a read-only hard link on Windows first clears the read-only attribute, which the original in the vault
  // shares: each original keeps the mode it had.
  const modes = walk(vault, "files").map((p) => [join(vault, p), statSync(join(vault, p)).mode & 0o777] as const);
  gitRun(vault, ["worktree", "remove", "--force", b.tree]);
  gitRun(vault, ["branch", "-D", b.branch]);
  rmSync(folder, { recursive: true, force: true });
  for (const [file, mode] of modes) if ((statSync(file).mode & 0o777) !== mode) chmodSync(file, mode);
}

/** Open directories before descending; files may be hard-linked originals and must keep their permissions. */
function makeRemovable(folder: string): void {
  if (!lstatSync(folder).isDirectory()) return;
  let entries;
  if (process.platform === "win32") {
    try { entries = readdirSync(folder, { withFileTypes: true }); }
    catch { lockFolder(folder); entries = readdirSync(folder, { withFileTypes: true }); }
  } else {
    chmodSync(folder, 0o700);
    entries = readdirSync(folder, { withFileTypes: true });
  }
  for (const entry of entries) {
    if (entry.isDirectory()) makeRemovable(join(folder, entry.name));
  }
}

// What a caller records of its running branch sits beside the branch's working copy, as one JSON file, and goes with it.

const recordAt = (vault: string, id: string, name: string) => join(branchesDir(vault), id, name);

export function saveRecord(vault: string, id: string, name: string, value: unknown): void {
  const file = recordAt(vault, id, name);
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1));
  renameSync(`${file}.tmp`, file);
}

/** The record of a running branch, or null when there is none: the branch ended, or never started. */
export function loadRecord<T>(vault: string, id: string, name: string): T | null {
  const file = recordAt(vault, id, name);
  return /^[\w-]+$/.test(id) && existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
}

/** The branches whose record of this name is there. */
export const recordIds = (vault: string, name: string) =>
  existsSync(branchesDir(vault)) ? readdirSync(branchesDir(vault)).filter((id) => existsSync(recordAt(vault, id, name))) : [];

export const dropRecord = (vault: string, id: string, name: string) => rmSync(recordAt(vault, id, name), { force: true });

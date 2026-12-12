import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CoreError } from "../errors.ts";
import { commitOutside, commitStaged, git, gitDirOf, gitRun, head, stageVault } from "../git/git.ts";
import { ZONE_FILES, ZONE_RAW, ZONE_RESERVED, type Zone } from "../zone/zone.ts";
import { isCreateOnly, isDocumentFile, TOP_NAMES, vaultPath } from "./layout.ts";
import { locked } from "./lock.ts";

/**
 * A file to write, or with `bytes: null` a file to remove. A removed note or raw record is a change git keeps, so Undo
 * brings it back (X31 X11); whether a kept file may go is the caller's rule, such as a person's yes or the sweep (IG35 VU37).
 */
export interface FileWrite { path: string; bytes: Uint8Array | string | null }

export interface WriteResult {
  /** The commit of what was written outside core since the last commit, when there was any. */
  outside: string | null;
  /** The commit of this write, or null when every file already held these bytes. */
  commit: string | null;
  written: string[];
}

const toBytes = (b: Uint8Array | string | null) => b === null ? null : (typeof b === "string" ? Buffer.from(b, "utf8") : Buffer.from(b.buffer, b.byteOffset, b.byteLength));

/**
 * The repository a write lands in: the vault's own, or the shared zone's, its own repository inside `wiki/` (SZ06). Both
 * are written the same way; they differ in where their files are kept once, which stay out of git, and what a commit
 * holds: the vault commits everything changed around core first, the zone refuses a change of its files not committed.
 */
export interface Side {
  root: string;
  zone: Zone | null;
  createOnly: (path: string) => boolean;
  untracked: (path: string) => boolean;
  original: (path: string) => boolean;
}

const vaultSide = (vault: string): Side => ({
  root: vault, zone: null, createOnly: isCreateOnly,
  untracked: (p) => p.split("/")[0] === "files",
  original: (p) => p.startsWith("files/") || isDocumentFile(p),
});

/** The zone's side: its raw records and files kept once, its files out of git, as a vault's `raw/` and `files/` (SZ22). */
const zoneSide = (zone: Zone): Side => {
  const top = (p: string) => p.slice(zone.folder.length + 1).split("/")[0]!;
  return {
    root: zone.root, zone, createOnly: (p) => top(p) === ZONE_RAW || top(p) === ZONE_FILES,
    untracked: (p) => top(p) === ZONE_FILES,
    original: (p) => top(p) === ZONE_FILES || (!p.endsWith(".md") && p.slice(zone.folder.length + 1).startsWith("documents/")),
  };
};

/** The side a write lands on: the vault's own repository, or the zone's. */
export const sideOf = (vault: string, zone: Zone | null): Side => (zone ? zoneSide(zone) : vaultSide(vault));

/** A file to write, at its place on disk. */
interface Planned { path: string; full: string; bytes: Buffer | null }

/** A write checked whole and not yet applied: what one repository will hold (SZ17). */
export interface Prepared { side: Side; files: Planned[]; message?: string }

/**
 * The one way core writes into a vault. It commits what changed outside core first, checks every destination before it
 * writes the first file, writes each file to a temporary name and moves it into place, then commits once. Files in
 * `raw/` and `files/` are created once and never replaced. A path that is refused writes nothing at all. A caller that
 * plans the write from what the vault holds takes the lock around both, and the write runs inside it.
 */
export function writeVault(vault: string, files: FileWrite[], message: string): WriteResult {
  return locked(vault, () => {
    const p = prepare(vault, files);
    const r = apply(p, message);
    removeKept(p);
    return r;
  });
}

/**
 * Checks a write whole, before anything is written: every destination in the vault or, with `zone`, in the zone, which
 * is reached only through real folders inside the vault, by its own git folder (SZ06 SU24). In the zone, a path the
 * zone keeps for itself is refused, and so is a file whose change is not committed yet: it is not core's to commit.
 */
export function prepare(vault: string, files: FileWrite[], zone: Zone | null = null): Prepared {
  const side = zone ? zoneSide(zone) : vaultSide(vault);
  const planned = files.map((f) => ({ path: f.path, full: vaultPath(vault, f.path, { removal: f.bytes === null }), bytes: toBytes(f.bytes) }));
  if (zone) {
    const git = lstatSync(join(zone.root, ".git"), { throwIfNoEntry: false });
    if (!git?.isDirectory()) throw new CoreError("OUTSIDE_VAULT", `cannot write the shared notes: ${zone.folder}/.git is not a git folder of its own inside the vault.`);
    for (const f of planned) {
      if (!f.path.startsWith(`${zone.folder}/`)) throw new CoreError("OUTSIDE_VAULT", `refusing ${JSON.stringify(f.path)}: it is not in the shared notes.`);
      const top = f.path.slice(zone.folder.length + 1).split("/")[0]!.toLowerCase();
      if (ZONE_RESERVED.has(top)) throw new CoreError("NAME_TAKEN", `cannot write ${f.path}: the shared notes keep that name for themselves.`);
    }
  }
  for (const f of planned) checkDestination(side, f.path, f.full, f.bytes, side.createOnly(f.path));
  // An index another git holds stops a commit half way: it is seen before anything is written, in either repository (SZ17).
  if (existsSync(join(gitDirOf(side.root), "index.lock"))) throw new CoreError("VAULT_BUSY", `${zone ? "the shared notes are" : "the vault is"} being changed by another git program now. Nothing was written. Try again in a moment.`);
  if (zone) {
    const tracked = planned.filter((f) => !side.untracked(f.path)).map((f) => rel(side, f.path));
    const dirty = tracked.length ? gitRun(zone.root, ["--literal-pathspecs", "status", "--porcelain", "-z", "--untracked-files=all", "--", ...tracked]).stdout : "";
    if (dirty) throw new CoreError("ZONE_CHANGED", `the shared notes hold a change not committed yet at ${dirty.split("\0")[0]!.slice(3)}. Nothing was written.`);
  }
  return { side, files: planned };
}

const rel = (side: Side, path: string) => side.zone ? path.slice(side.zone.folder.length + 1) : path;

/**
 * Applies a prepared write and commits it, in the zone as `person`. A file kept once that a write removes stays until
 * `removeKept`, or for a pair is set aside by its journal first, so a write taken back never loses a binary git cannot
 * bring back (SZ17).
 */
export function apply(p: Prepared, message: string, person?: string): WriteResult {
  const { side } = p;
  const root = side.root;
  const outside = side.zone ? null : commitOutside(root);
  const tmpDir = join(gitDirOf(root), "imprnt-tmp");
  const written: string[] = [];
  for (const f of p.files) {
    if (f.bytes === null) {
      if (!existsSync(f.full) || side.untracked(f.path)) continue;
      rmSync(f.full);
      emptyFoldersGo(side, dirname(f.full));
      written.push(f.path);
      continue;
    }
    if (existsSync(f.full) && readFileSync(f.full).equals(f.bytes)) continue;
    mkdirSync(dirname(f.full), { recursive: true });
    mkdirSync(tmpDir, { recursive: true });
    const tmp = join(tmpDir, `${process.pid}-${written.length}`);
    writeFileSync(tmp, f.bytes);
    // A kept original is read-only, in files/ and beside its card, so a program that opens it cannot change it (DC26).
    const original = side.original(f.path);
    if (original) chmodSync(tmp, 0o444);
    if (side.createOnly(f.path)) {
      // A hard link is an exclusive create: it fails when the name exists, and the file appears whole or not at all.
      linkSync(tmp, f.full);
      rmSync(tmp);
    } else {
      // Windows refuses to rename over a read-only file, such as an evergreen file a replacement takes the name of (DC12).
      if (original && existsSync(f.full)) chmodSync(f.full, 0o644);
      renameSync(tmp, f.full);
    }
    written.push(f.path);
  }
  const tracked = written.filter((x) => !side.untracked(x));
  p.message = message;
  if (!tracked.length) return { outside, commit: null, written };
  if (!side.zone) {
    stageVault(root);
    return { outside, commit: commitStaged(root, message), written };
  }
  const paths = tracked.map((x) => rel(side, x));
  git(root, ["--literal-pathspecs", "add", "-A", "-f", "--", ...paths]);
  if (gitRun(root, ["diff", "--cached", "--quiet", "--", ...paths]).ok) return { outside, commit: null, written };
  git(root, [...asPerson(person), "commit", "-q", "--no-verify", "-m", message, "--", ...paths]);
  return { outside, commit: head(root), written };
}

/** Removes what a write took out of the files kept outside git, once every repository it touched has committed. */
export function removeKept(p: Prepared): void {
  for (const f of p.files) {
    if (f.bytes !== null || !p.side.untracked(f.path) || !existsSync(f.full)) continue;
    rmSync(f.full);
    emptyFoldersGo(p.side, dirname(f.full));
  }
}

/** The identity a zone commit carries: the vault's person, so Undo can say who changed a shared note since (SZ17 SZ20). */
export const ZONE_EMAIL = "vault@imprnt.invalid";

/** git's options that make a commit in the zone the vault's person's (SZ17). */
export const asPerson = (person: string | undefined): string[] =>
  person ? ["-c", `user.name=${person}`, "-c", `user.email=${ZONE_EMAIL}`] : [];

/**
 * A folder a removal left empty goes too, and the one holding it, so a folder whose last note moved is gone (VU11 VU19).
 * The vault's own top folders stay, and so does the zone's own folder.
 */
export function emptyFoldersGo(side: Side, dir: string): void {
  for (let at = dir; at !== side.root && dirname(at) !== at; at = dirname(at)) {
    if (!side.zone && dirname(at) === side.root && (TOP_NAMES as readonly string[]).includes(basename(at))) return;
    if (readdirSync(at).length) return;
    rmdirSync(at);
  }
}

function checkDestination(side: Side, path: string, full: string, bytes: Buffer | null, createOnly: boolean): void {
  const root = side.root;
  const filesStore = side.zone ? join(root, ZONE_FILES) : null;
  // A part of the way that is a file blocks the folder the write needs.
  for (let at = dirname(full); at !== root; at = dirname(at)) {
    if (existsSync(at) && !lstatSync(at).isDirectory()) throw taken(at.slice(root.length + 1), "a file");
    // The zone's `_files/` may be the sync's own file store, a git-annex repository (SY21 SZ22): it is the zone's.
    if (existsSync(join(at, ".git")) && at !== filesStore) throw new CoreError("OUTSIDE_VAULT", `cannot write ${path}: ${at.slice(root.length + 1)} is a nested repository that this vault does not read or commit. Move the destination into this vault's own folders, then try again.`);
  }
  // vaultPath has refused a link already, so what exists here is a file or something else.
  if (!existsSync(full)) return;
  if (!lstatSync(full).isFile()) throw taken(path, "a folder");
  // On a disk that ignores case, another name in another case is the same file: writing would replace it (IG07).
  if (!readdirSync(dirname(full)).includes(basename(full))) throw taken(path, "a file in another case");
  if (bytes !== null && createOnly && !readFileSync(full).equals(bytes)) {
    throw new CoreError("NAME_TAKEN", `cannot create ${path}: a different file already has that name, and a kept file is never replaced.`);
  }
}

const taken = (path: string, what: string) =>
  new CoreError("NAME_TAKEN", `cannot create ${path}: ${what} already has that name. Remove or rename it, then try again.`);

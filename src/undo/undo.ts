import { INDEX_FILE, REVIEW_FILE } from "../check/control.ts";
import { TAGS_FILE } from "../check/tags.ts";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CoreError } from "../errors.ts";
import { holdsName } from "../notes/mentions.ts";
import { fingerprintIn } from "../vault/records.ts";
import { isDocumentFile } from "../vault/layout.ts";
import { listWiki, noteIdOf } from "../notes/wiki.ts";
import { readSettings, SETTINGS_FILE, settingsOrDefaults } from "../settings/settings.ts";
import { commitOutside, git, gitRun, head, history, showEach, withRulesLine } from "../git/git.ts";
import { CHANGE_TRAILER } from "../maintenance/change.ts";
import { commitAround, type Around } from "../save/around.ts";
import { openVault } from "../vault/locate.ts";
import { requireReadable } from "../vault/readable.ts";
import { notAlone, pairOf, undoPairs } from "../zone/undo.ts";
import { holdingBoth } from "../zone/write.ts";
import { zoneOf } from "../zone/zone.ts";
import { locked } from "../vault/lock.ts";

export interface UndoResult {
  /** The new commit that reverts the given one. */
  commit: string;
  /** The zone's revert, when the change was a shared note's: both commits of a save are reverted, or neither (SZ17). */
  zone?: string;
  /** What was written around core's tools, committed first, with what it breaks (X39). */
  around: Around;
}

/**
 * Reverts any earlier commit of the vault, not only the last, as a new commit (X37). A revert that does not apply
 * cleanly is refused and leaves the vault as it was. Files in `files/` are outside git, so they stay, and so does a raw
 * record another note still names (IG46). A change that touched the shared zone is undone in both repositories or
 * neither (SZ17).
 */
export function undo(folder: string, commit: string, now: Date = new Date(), mark?: string): UndoResult {
  const vault = openVault(folder);
  const zone = zoneOf(vault, settingsOrDefaults(vault));
  // The zone is held with the vault from the first read to the last write (SZ17).
  return holdingBoth(vault, zone, () => {
    const pair = zone?.rules ? pairOf(vault, zone, commit) : (notAlone(vault, commit), null);
    if (!pair?.zone) return revert(vault, pair?.vault ?? commit, now);
    const around = audited(vault, now);
    return { ...undoPairs(vault, zone!, [pair], settingsOrDefaults(vault).person, now, mark), around };
  });
}

function revert(vault: string, commit: string, now: Date): UndoResult {
  const around = prepared(vault, now);
  const sha = commitOf(vault, commit);
  const { stays } = previewRevert(vault, sha, "HEAD");
  const r = gitRun(vault, ["revert", "--no-edit", sha]);
  if (!r.ok) {
    gitRun(vault, ["revert", "--abort"]);
    throw new CoreError("GIT_FAILED", `cannot undo ${sha.slice(0, 7)}: ${r.stderr.trim()} Nothing was changed.`);
  }
  if (stays.length) git(vault, ["checkout", "HEAD~1", "--", ...stays]);
  // An Undo that changes the Vault Rules says how many words it added and removed, like every change to them (RL19).
  const message = gitRun(vault, ["log", "-1", "--format=%B"]).stdout.trim();
  const full = withRulesLine(vault, message, "HEAD");
  if (full !== message || stays.length) git(vault, ["commit", "-q", "--amend", "--no-verify", "-m", full]);
  return { commit: head(vault)!, around };
}

/** A commit of the vault's history by its ID, as the change list and a save's answer give it, never a revision such as HEAD~1 (X37). */
export function commitOf(vault: string, commit: string): string {
  const sha = /^[0-9a-f]{4,40}$/i.test(commit) ? gitRun(vault, ["rev-parse", "--verify", "-q", `${commit}^{commit}`]).stdout.trim() : "";
  if (!sha || !gitRun(vault, ["merge-base", "--is-ancestor", sha, "HEAD"]).ok) {
    throw new CoreError("UNKNOWN_COMMIT", `${commit} is not a commit of this vault's history. Give the commit a save answered with.`);
  }
  return sha;
}

/**
 * The tree the vault would hold with `sha` reverted on top of `tip`, a commit or a tree, computed without changing
 * HEAD, the index or working files; and the raw records the revert would remove that must stay, because a note there
 * still names them (IG46). It refuses what cannot be undone, with nothing changed.
 */
export function previewRevert(vault: string, sha: string, tip: string): { tree: string; stays: string[] } {
  if (!gitRun(vault, ["rev-parse", "--verify", "-q", `${sha}^`]).ok || madeTheVault(vault).has(sha)) {
    throw new CoreError("FIRST_COMMIT", `${sha.slice(0, 7)} is the commit that made the vault, and undoing it would remove the vault. Nothing was changed. Undo a later commit.`);
  }
  if (gitRun(vault, ["rev-parse", "--verify", "-q", `${sha}^2`]).ok) {
    throw new CoreError("JOIN_COMMIT", `${sha.slice(0, 7)} joins a harvest or a Vault Maintenance run into the vault, which is undone by its own changes. Nothing was changed. Undo those, as the list of changes names them.`);
  }
  // References are checked in the revert's tree, after the note changes, and every protected record is kept (IG46).
  const preview = gitRun(vault, ["merge-tree", "--write-tree", `--merge-base=${sha}`, tip, `${sha}^`]);
  if (!preview.ok) throw new CoreError("UNDO_CONFLICT", `cannot undo ${sha.slice(0, 7)}: a later change touched the same lines. Nothing was changed. Undo the later change first, or change the note by a new save.`);
  const tree = preview.stdout.trim().split("\n")[0]!;
  const changed = git(vault, ["diff", "--no-renames", "--name-only", "-z", tip, tree]).split("\0").filter(Boolean);
  const gone = git(vault, ["diff", "--no-renames", "--name-only", "--diff-filter=D", "-z", tip, tree, "--", "raw"]).split("\0").filter(Boolean);
  // An evergreen file is a binary in git, no text that names a record (DC26).
  const retained = new Set(gone.filter((p) => !fingerprintIn(p.toLowerCase()) ||
    git(vault, ["log", "-1", "--diff-filter=A", "--format=%H", "--", p]).trim() !== sha));
  // The whole tree's text is read only when the undo would remove a raw record: nothing else can be kept by a mention.
  const paths = gone.length ? git(vault, ["ls-tree", "-r", "--name-only", "-z", tree, "--", "wiki", "raw"]).split("\0").filter((p) => p && !isDocumentFile(p)) : [];
  const listed = new Set(paths);
  // Shared repositories are unchanged by this revert and are not in the private repository's tree.
  const other = gone.length ? listWiki(vault, settingsOrDefaults(vault).sharedFolders).notes
    .filter((n) => !listed.has(n.path) && !changed.includes(n.path)).map((n) => readFileSync(join(vault, n.path), "utf8")) : [];
  const texts = gone.length ? [...showEach(vault, tree, paths), ...other] : [];
  const before = showEach(vault, tip, gone);
  // Records that stay are part of the reference set too. Follow their mentions until the plan stops changing.
  for (let count = gone.length ? -1 : 0; count !== retained.size;) {
    count = retained.size;
    const held = holdsName([...texts, ...before.filter((_, i) => retained.has(gone[i]!))]);
    for (const p of gone) if (held(basename(p).replace(/\.[^.]*$/, ""))) retained.add(p);
  }
  const stays = [...retained];
  if (changed.length && changed.every((p) => stays.includes(p)))
    throw new CoreError("UNDO_RECORDS_STAY", `${sha.slice(0, 7)} would change only raw records that must stay. Nothing was changed. Remove a raw record with a yes.`);
  if (!changed.length) throw new CoreError("ALREADY_UNDONE", `${sha.slice(0, 7)} is undone already: undoing it again changes nothing. Nothing was changed.`);
  return { tree, stays };
}

// Undo writes, so it first commits what was written around core and runs the Save tool's checks on it (X39).
function prepared(vault: string, now: Date): Around {
  for (const top of ["wiki", "raw"]) if (existsSync(join(vault, top))) requireReadable(vault, top);
  return audited(vault, now);
}

/**
 * What was written around core, committed and checked; when the settings do not parse, the Save tool's checks cannot
 * run, so it is committed as it is and the settings are named as what it breaks, for this Undo or a later one to mend
 * (X37 X39).
 */
function audited(vault: string, now: Date): Around {
  try {
    return commitAround(vault, now);
  } catch (e) {
    if (!(e instanceof CoreError) || e.code !== "BAD_SETTINGS") throw e;
    return { commit: commitOutside(vault), broken: [{ note: SETTINGS_FILE, reasons: [{ code: "BAD_SETTINGS", rule: "X39", note: SETTINGS_FILE, words: e.message }] }], files: [] };
  }
}

export interface Change {
  commit: string;
  /** When it was committed. */
  at: string;
  /** The commit's own words, which say what was saved (IG40). */
  words: string;
  /** The notes it touched, by their IDs. */
  notes: string[];
}

/**
 * The vault's recent changes, newest first, so a session can find the one to undo, such as "the dentist change from
 * yesterday" (X37): each with its time, its words and the notes it touched, only those of one note when `note` names
 * it. It reads git's history, and writes nothing unless the settings file does not parse.
 */
export function changes(folder: string, opts: { note?: string; limit?: number } = {}): Change[] {
  const vault = openVault(folder);
  // A settings file broken by hand stops every other tool, and only an Undo of its own edit mends it: so the list
  // commits that edit first, as written outside core, and lists it first.
  if (settingsBroken(vault)) locked(vault, () => commitOutside(vault));
  const out: Change[] = [];
  // The first commit and the one that made the vault (later, on a folder that held files) are no change to undo,
  // and a join is undone by its own commits.
  const made = madeTheVault(vault);
  // A change the person approved is made in the vault and in the run's copy alike, and the join brings both in: it is
  // one change, listed once, by its newest commit.
  const twins = new Set<string>();
  for (const e of history(vault, ["--min-parents=1", "--max-parents=1"])) {
    if (out.length >= (opts.limit ?? 20)) break;
    if (made.has(e.sha)) continue;
    const twin = twinOf(e.body);
    if (twin !== null) { if (twins.has(twin)) continue; twins.add(twin); }
    const paths = git(vault, ["show", "--name-only", "--no-renames", "-z", "--format=", e.sha]).split("\0").filter(Boolean);
    if (/^Vault Check: \d+ findings$/.test(e.body.trim()) && paths.length && paths.every((p) => [INDEX_FILE, REVIEW_FILE, TAGS_FILE].includes(p))) continue;
    const notes = paths.map(noteIdOf).filter((id) => id !== null);
    if (opts.note !== undefined && !notes.includes(opts.note)) continue;
    out.push({ commit: e.sha, at: e.at, words: e.body.trim(), notes });
  }
  return out;
}

/**
 * What tells an approved Vault Maintenance change's two commits, the vault's and the run's copy's, as one change: their
 * shared words, which name the change; null for any other commit.
 */
export const twinOf = (body: string): string | null => (body.includes(`\n${CHANGE_TRAILER}: `) ? body : null);

function settingsBroken(vault: string): boolean {
  try { readSettings(vault); return false; } catch (e) { if (e instanceof CoreError && e.code === "BAD_SETTINGS") return true; throw e; }
}

// Undoing the commit that added the settings file would leave no vault for any tool to open.
function madeTheVault(vault: string): Set<string> {
  return new Set(git(vault, ["log", "--format=%H", "--diff-filter=A", "--", SETTINGS_FILE]).split("\n").filter(Boolean));
}

/**
 * Undoes several changes, such as a turn's, in the order given, newest first, all or none (SZ17 X37). With the shared
 * zone, they are undone as one planned change in both repositories; else one revert each, as Undo does, once every
 * revert is previewed on what the ones before it leave, so one that cannot be undone refuses them all with nothing
 * reverted.
 */
export function undoAll(folder: string, commits: string[], now: Date = new Date(), mark?: string): { undone: string; commit: string; zone?: string }[] {
  const vault = openVault(folder);
  const settings = settingsOrDefaults(vault);
  const zone = zoneOf(vault, settings);
  return holdingBoth(vault, zone, () => {
    const keys = new Set<string>();
    const pairs = commits.map((c) => ({ c, pair: zone?.rules ? pairOf(vault, zone, c) : (notAlone(vault, c), null) }))
      .filter(({ c, pair }) => { const key = pair ? `${pair.vault}\u0000${pair.zone}` : c; return !keys.has(key) && !!keys.add(key); });
    if (!pairs.some((p) => p.pair?.zone)) {
      prepared(vault, now);
      let tip = git(vault, ["rev-parse", "HEAD^{tree}"]).trim();
      for (const { c, pair } of pairs) tip = previewRevert(vault, commitOf(vault, pair?.vault ?? c), tip).tree;
      return pairs.map(({ c, pair }) => ({ undone: c, commit: revert(vault, pair?.vault ?? c, now).commit }));
    }
    audited(vault, now);
    const r = undoPairs(vault, zone!, pairs.map(({ c, pair }) => pair ?? { vault: commitOf(vault, c), zone: null }), settings.person, now, mark);
    return pairs.map(({ c }) => ({ undone: c, commit: r.commit, zone: r.zone }));
  });
}

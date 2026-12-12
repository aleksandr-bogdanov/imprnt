import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { edgeBreaks, namesRecord, recordsNamedBy, see } from "../check/findings.ts";
import { cardFile } from "../documents/cards.ts";
import { ChangedSince, CoreError } from "../errors.ts";
import { git, gitRun, showBytes, showEach } from "../git/git.ts";
import { rewriteLinks, unlink } from "../maintenance/links.ts";
import { parseNote } from "../notes/note.ts";
import { previewRevert } from "../undo/undo.ts";
import type { FileWrite } from "../vault/write.ts";
import { MOVED_TRAILER, PAIR_TRAILER, writePair } from "./write.ts";
import { isShared, isZoneRecord, ZONE_FILES, ZONE_RAW, type Zone } from "./zone.ts";

// Undo of a change that touched the zone (SZ17 SZ38): its commit in the vault and its commit in the zone, found one
// from the other by the mark they share, are undone both or neither. The whole Undo is planned before either
// repository changes: each commit's revert previewed on what the ones before it leave, the files kept outside git moved
// back, a shared note never left linking a private one, and a record a note still names kept. Then it is written as
// one change, by the same writer as a save.

export interface Pair { vault: string | null; zone: string | null }

const commitIn = (dir: string, commit: string): string | null => {
  if (!/^[0-9a-f]{4,40}$/i.test(commit)) return null;
  const sha = gitRun(dir, ["rev-parse", "--verify", "-q", `${commit}^{commit}`]).stdout.trim();
  return sha && gitRun(dir, ["merge-base", "--is-ancestor", sha, "HEAD"]).ok ? sha : null;
};

/** A commit's mark and how many repositories its change committed in, or null for a change of one repository alone. */
const markOf = (dir: string, sha: string) => {
  const m = git(dir, ["log", "-1", "--format=%B", sha]).match(new RegExp(`^${PAIR_TRAILER}: ([0-9a-f]+)(?:/(\\d))?$`, "m"));
  return m ? { mark: m[1]!, sides: Number(m[2] ?? "2") } : null;
};

/** The commit in a repository that carries a mark, or null. */
export const marked = (dir: string, mark: string) =>
  gitRun(dir, ["log", "--format=%H", "-E", `--grep=^${PAIR_TRAILER}: ${mark}(/[0-9])?$`]).stdout.trim().split("\n").filter(Boolean)[0] ?? null;

/**
 * The commits of one change in the vault and in the zone, from either one; null when neither repository holds it. A
 * commit whose change committed in both, whose other half this vault does not hold, is refused: such as a shared
 * commit another person's save made, which this vault never undoes alone and never opens their vault for (SZ17 X36).
 */
export function pairOf(vault: string, zone: Zone, commit: string): Pair | null {
  const own = commitIn(vault, commit);
  const shared = own ? null : commitIn(zone.root, commit);
  if (!own && !shared) return null;
  const m = markOf(own ? vault : zone.root, (own ?? shared)!);
  const other = m ? marked(own ? zone.root : vault, m.mark) : null;
  if (m && m.sides === 2 && !other) throw new CoreError("PAIR_MISSING", `${commit.slice(0, 7)} changed this vault's notes and the shared notes together, and its other half is not in this vault. Nothing was undone.`);
  return own ? { vault: own, zone: other } : { vault: other, zone: shared };
}

/** Refuses a vault commit whose change committed in the zone too, when this vault's zone cannot be reached to undo that half (SZ17). */
export function notAlone(vault: string, commit: string): void {
  const own = commitIn(vault, commit);
  if (own && (markOf(vault, own)?.sides ?? 1) === 2) throw new CoreError("PAIR_MISSING", `${commit.slice(0, 7)} changed this vault's notes and the shared notes together, and the shared notes cannot be reached. Nothing was undone.`);
}

/**
 * Undoes these changes, in this order, as one: refused whole, with nothing changed, when a later change someone made
 * to one of the shared notes outside these changes is there (naming who), when a revert would clash, or when it
 * changes nothing. The caller holds the vault and the zone and has committed what was written around core.
 */
export function undoPairs(vault: string, zone: Zone, pairs: Pair[], me: string | undefined, now: Date, mark?: string): { commit: string; zone?: string } {
  const root = zone.root;
  const ours = new Set(pairs.flatMap((p) => (p.zone ? [p.zone] : [])));
  let vt = git(vault, ["rev-parse", "HEAD^{tree}"]).trim();
  let zt = git(root, ["rev-parse", "HEAD^{tree}"]).trim();
  const stays = new Set<string>();
  for (const p of pairs) {
    if (p.zone) {
      changedSince(root, p.zone, ours);
      if (!gitRun(root, ["rev-parse", "--verify", "-q", `${p.zone}^`]).ok) throw new CoreError("FIRST_COMMIT", `${p.zone.slice(0, 7)} is the commit that made the shared notes. Nothing was changed.`);
      const preview = gitRun(root, ["merge-tree", "--write-tree", `--merge-base=${p.zone}`, zt, `${p.zone}^`]);
      if (!preview.ok) throw new CoreError("UNDO_CONFLICT", `cannot undo ${p.zone.slice(0, 7)}: a later change touched the same lines. Nothing was changed.`);
      zt = preview.stdout.trim().split("\n")[0]!;
    }
    if (p.vault) {
      const r = previewRevert(vault, p.vault, vt);
      vt = r.tree;
      r.stays.forEach((x) => stays.add(x));
    }
  }
  const writes = [
    ...treeWrites(vault, "", vt).filter((w) => !(w.bytes === null && stays.has(w.path))),
    ...treeWrites(root, `${zone.folder}/`, zt),
    ...filesBack(vault, zone, pairs),
  ];
  const back = repaired(vault, zone, writes, now, movedBy(vault, zone, pairs));
  if (!writes.length) throw new CoreError("ALREADY_UNDONE", "these changes are undone already: undoing them again changes nothing. Nothing was changed.");
  const subject = (dir: string, sha: string) => git(dir, ["log", "-1", "--format=%s", sha]).trim();
  const first = pairs[0]!;
  const message = [
    `Revert "${first.vault ? subject(vault, first.vault) : subject(root, first.zone!)}"`, "",
    ...pairs.flatMap((p) => [p.vault, p.zone].filter((c): c is string => !!c).map((c) => `This reverts commit ${c}.`)),
    // Where each note went back to, so an Undo of this Undo takes the links along again.
    ...(back.size ? ["", ...[...back].map(([to, from]) => `${MOVED_TRAILER}: ${to} ${from}`)] : []),
  ].join("\n");
  const r = writePair(vault, zone, writes, message, me, mark);
  return { commit: (r.commit ?? r.zone)!, ...(r.zone ? { zone: r.zone } : {}) };
}

/** Refuses when a commit after `sha` that is not one of these changes touched one of its shared notes: the line names who (SZ17). */
function changedSince(root: string, sha: string, ours: Set<string>): void {
  const paths = git(root, ["show", "--no-renames", "--name-only", "-z", "--format=", sha]).split("\0").filter(Boolean);
  if (!paths.length) return;
  const later = git(root, ["log", "--no-merges", "--format=%an%x00%H", `${sha}..HEAD`, "--", ...paths]).split("\n").filter(Boolean).map((l) => l.split("\0"));
  for (const [author, commit] of later) {
    if (ours.has(commit!)) continue;
    const changed = git(root, ["show", "--no-renames", "--name-only", "-z", "--format=", commit!]).split("\0").find((p) => paths.includes(p)) ?? paths[0]!;
    const text = gitRun(root, ["show", `HEAD:${changed}`]).stdout || gitRun(root, ["show", `${sha}:${changed}`]).stdout;
    throw new ChangedSince(author!, parseNote(text).title ?? basename(changed, ".md"));
  }
}

/** The writes that make a repository's files what a tree holds, as vault paths. */
function treeWrites(dir: string, prefix: string, tree: string): FileWrite[] {
  const parts = git(dir, ["diff", "--no-renames", "--name-status", "-z", "HEAD", tree]).split("\0").filter(Boolean);
  const out: FileWrite[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const path = parts[i + 1]!;
    out.push({ path: `${prefix}${path}`, bytes: parts[i] === "D" ? null : showBytes(dir, tree, path) });
  }
  return out;
}

/**
 * The files kept outside git that the changes moved, moved back: one a note named in one place before the change and in
 * another after, by its `source`, its Archive section or a card's `file`, in `files/` or the zone's `_files/` (SZ12
 * SZ38 DC26).
 */
function filesBack(vault: string, zone: Zone, pairs: Pair[]): FileWrite[] {
  const out: FileWrite[] = [];
  const outside = (p: string) => p.startsWith("files/") || p.startsWith(`${zone.folder}/${ZONE_FILES}/`);
  const asPath = (t: string) => (isZoneRecord(zone, t) ? `wiki/${t}` : t);
  for (const p of pairs) {
    const sides: [string, string | null][] = [[vault, p.vault], [zone.root, p.zone]];
    const named = (rev: "before" | "after") => sides.flatMap(([dir, sha]) => {
      if (!sha) return [];
      const paths = git(dir, ["show", "--no-renames", "--name-only", "-z", "--format=", sha]).split("\0").filter((x) => x.endsWith(".md"));
      return showEach(dir, rev === "before" ? `${sha}^` : sha, paths).flatMap((t) => {
        if (!t) return [];
        const n = parseNote(t);
        return [...recordsNamedBy(n).map(asPath), ...(cardFile(n) ? [cardFile(n)!.path] : [])].filter(outside);
      });
    });
    const after = named("after");
    for (const was of new Set(named("before"))) {
      const now = after.find((a) => basename(a) === basename(was) && a !== was);
      if (!now || !existsSync(join(vault, now)) || out.some((w) => w.path === was)) continue;
      out.push({ path: was, bytes: readFileSync(join(vault, now)) }, { path: now, bytes: null });
    }
  }
  return out;
}

/** Where the changes moved notes, from their commits' receipts: each new ID with the ID it had (SZ38). */
function movedBy(vault: string, zone: Zone, pairs: Pair[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of pairs) for (const [dir, sha] of [[vault, p.vault], [zone.root, p.zone]] as const) {
    if (!sha) continue;
    for (const m of git(dir, ["log", "-1", "--format=%B", sha]).matchAll(new RegExp(`^${MOVED_TRAILER}: (\\S+) (\\S+)$`, "gm"))) out.set(m[2]!, m[1]!);
  }
  return out;
}

/**
 * Mends the planned Undo as a removal or a move back would be, on the whole note set it leaves: the person's own links
 * follow a note the Undo moves back to the ID it had, as the move's receipt names it; a shared note that would link a
 * private note, or a note the Undo takes out of the zone, names it in plain words; and a record or file any note left
 * may use stays, as every record does while a note that may use it cannot be read (SZ10 SZ38 SZ12). Returns where it
 * took each note back to.
 */
function repaired(vault: string, zone: Zone, writes: FileWrite[], now: Date, moved: Map<string, string>): Map<string, string> {
  const textOf = (path: string) => {
    const w = writes.find((x) => x.path === path);
    if (w) return w.bytes === null ? null : Buffer.from(w.bytes).toString("utf8");
    return existsSync(join(vault, path)) ? readFileSync(join(vault, path), "utf8") : null;
  };
  const set = (path: string, text: string) => {
    const at = writes.findIndex((x) => x.path === path);
    if (at >= 0) writes[at] = { path, bytes: text };
    else writes.push({ path, bytes: text });
  };
  const idOf = (path: string) => path.slice("wiki/".length, -".md".length);
  const note = (w: FileWrite) => w.path.startsWith("wiki/") && w.path.endsWith(".md") && !isRecordFile(zone, w.path);
  const gone = new Map(writes.filter((w) => w.bytes === null && note(w)).map((w) => [idOf(w.path), parseNote(existsSync(join(vault, w.path)) ? readFileSync(join(vault, w.path), "utf8") : "").title]));
  // A note the Undo moves back: the ID the move gave it gone, the ID it had made again.
  const made = new Set(writes.filter((w) => w.bytes !== null && note(w) && !existsSync(join(vault, w.path))).map((w) => idOf(w.path)));
  const across = new Map([...moved].filter(([to, from]) => gone.has(to) && made.has(from)));
  for (let round = 0; round < 3; round++) {
    const seen = see(vault, now, writes);
    let changed = false;
    for (const n of seen.notes) {
      if (isShared(zone, n.id)) continue;
      const next = rewriteLinks(n.text, (t) => across.get(t) ?? null);
      if (next !== n.text) { set(n.path, next); changed = true; }
    }
    const shared = new Set(seen.notes.filter((n) => isShared(zone, n.id)).map((n) => n.id));
    const breaks = edgeBreaks(zone, seen, shared).map((f) => [f.about[0]!, f.about[1]!] as const);
    for (const n of seen.notes) {
      if (!isShared(zone, n.id)) continue;
      for (const g of gone.keys()) if (n.text !== unlink(n.text, (t) => t === g || t === basename(g), "")) breaks.push([n.id, g]);
    }
    for (const [id, target] of breaks) {
      const path = `wiki/${id}.md`;
      const text = textOf(path);
      if (text === null) continue;
      const title = seen.notes.find((n) => n.id === target)?.title ?? gone.get(target) ?? basename(target);
      const next = unlink(text, (t) => t === target || (!t.includes("/") && t === basename(target)), title);
      if (next !== text) { set(path, next); changed = true; }
    }
    // A record stays while a note left may use it, or while a note that may cannot be read (SZ12).
    const blind = seen.unreadable.some((u) => u === "wiki" || u.startsWith("wiki/"));
    for (let i = writes.length - 1; i >= 0; i--) {
      const w = writes[i]!;
      if (w.bytes !== null || note(w) || !isRecordFile(zone, w.path)) continue;
      if (blind || seen.notes.some((n) => namesRecord(zone, n.text, w.path))) { writes.splice(i, 1); changed = true; }
    }
    if (!changed) return across;
  }
  return across;
}

/** Whether a vault path is a raw record or a file kept once: the vault's own, or the zone's (SZ22). */
const isRecordFile = (zone: Zone, path: string) =>
  path.startsWith("raw/") || path.startsWith("files/") || path.startsWith(`${zone.folder}/${ZONE_RAW}/`) || path.startsWith(`${zone.folder}/${ZONE_FILES}/`);

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { WikiNoteRead } from "../check/findings.ts";
import { fileOfCard } from "../documents/cards.ts";
import { git, showEach } from "../git/git.ts";
import { holdsName, namesChanged } from "../notes/mentions.ts";
import { markdownLines, parseNote } from "../notes/note.ts";
import { readSettings } from "../settings/settings.ts";
import { fingerprintIn, walk } from "../vault/records.ts";
import { rewriteLinks } from "./links.ts";
import type { Base } from "./change.ts";
import type { Change } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// What code fixes for certain, with no model: each a small fix of its own (VU23). Each fixer reads the run's copy as
// Vault Check last read it, so a fix sees the fixes made before it.

/** The vault's own notes, without the shared folder's, which a run reads and never changes (VU09 IG04). */
export function ownNotes(dir: string, seen: Base): WikiNoteRead[] {
  const shared = readSettings(dir).sharedFolders;
  return seen.notes.filter((n) => !shared.some((f) => n.path.startsWith(`${f}/`)));
}

/** The text before a note's body, as written, so a change to the body keeps every other byte. */
export const headOf = (n: WikiNoteRead) => n.text.slice(0, n.bodyAt);
/** A note's body as written, line endings and all. */
export const bodyOf = (n: WikiNoteRead) => n.text.slice(n.bodyAt);
/** A note as a person reads its name: its title, else its file name. */
export const titleOf = (n: WikiNoteRead) => n.title ?? basename(n.id);
const linesWith = (text: string, s: string) => text.split("\n").filter((l) => l.includes(s));

/**
 * Broken links, the ones Vault Check reports, that name a file name exactly one note has, written as a relative path,
 * a folder path or with its extension: each is pointed at that note (VU41).
 */
export function brokenLinkFixes(tree: string, seen: Base): Change[] {
  const byName = new Map<string, string[]>();
  for (const n of seen.notes) byName.set(basename(n.id), [...(byName.get(basename(n.id)) ?? []), n.id]);
  const broken = new Map<string, Set<string>>();
  for (const f of seen.findings) if (f.kind === "broken-link") broken.set(f.about[0]!, (broken.get(f.about[0]!) ?? new Set()).add(f.about[1]!));
  const out: Change[] = [];
  for (const n of ownNotes(tree, seen)) {
    for (const t of broken.get(n.id) ?? []) {
      const name = basename(t.replace(/\/+$/, "").replace(/\.md$/, ""));
      const one = byName.get(name);
      if (one?.length !== 1) continue;
      const to = one[0]!;
      const text = rewriteLinks(n.text, (x) => (x === t ? to : null));
      if (text === n.text) continue;
      out.push({ key: `link:${n.id}:${t}`, what: W.linkFixed(titleOf(n), t, to), small: true, writes: [{ path: n.path, text }], rests: linesWith(n.text, t), reads: [], moved: { [t]: to } });
    }
  }
  return out;
}

/** A note with a second title: each `# ` heading after the first becomes a `## ` heading (VU13). */
export function headingFixes(tree: string, seen: Base): Change[] {
  const out: Change[] = [];
  for (const n of ownNotes(tree, seen)) {
    const body = bodyOf(n);
    const marks = markdownLines(body);
    const titles = marks.map((l, i) => (l.heading?.level === 1 ? i : -1)).filter((i) => i >= 0);
    if (titles.length < 2) continue;
    const lines = body.split("\n");
    // Each later title becomes a heading, and the sections under it go one level down with it, so they stay its own.
    for (let i = titles[1]!; i < marks.length; i++) if (marks[i]!.heading && marks[i]!.heading!.level < 6) lines[i] = lines[i]!.replace(/^(\s{0,3})#/, "$1##");
    const text = headOf(n) + lines.join("\n");
    out.push({ key: `heading:${n.id}`, what: W.headingMade(titleOf(n)), small: true, writes: [{ path: n.path, text }], rests: titles.slice(1).map((i) => marks[i]!.line), reads: [] });
  }
  return out;
}

/**
 * The file sweep, with no yes: a file in `files/` goes once a card's `file` field named it, no record holds its name
 * now, and no record's text holding its name changed for the set days (VU37 DC22 IG35). Only the field gives the right
 * to remove it, read from git as the exact value; anything else that holds the name keeps the file. Nothing in it
 * depends on which other files exist, so one removal never changes another's.
 */
export function sweepFixes(tree: string, seen: Base, now: Date, days: number, pending = walk(tree, "files")): Change[] {
  const named = new Set(seen.notes.map(fileOfCard));
  const candidates = pending.filter((f) => fingerprintIn(f.toLowerCase()) && !named.has(f));
  if (!candidates.length) return [];
  const held = holdsName([...seen.notes.map((n) => n.text), ...walk(tree, "raw").map((p) => readFileSync(join(tree, p), "utf8"))]);
  const files = candidates.filter((f) => !held(f) && !held(basename(f)));
  if (!files.length) return [];
  const changed = cardFileChanges(tree);
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const old = files.filter((f) => changed.has(f) && changed.get(f)! < cutoff.getTime());
  const mentioned = namesChanged(tree, old.map((f) => basename(f)), cutoff);
  return old.filter((f) => !mentioned.has(basename(f))).map((f) => ({
      key: `sweep:${f}`, what: W.swept(basename(f), days), small: true,
      writes: [{ path: f, remove: true }], rests: [f], reads: [],
    }));
}

/** Exact card-field transitions, independent of the inventory and of any prose holding the same substring. */
function cardFileChanges(tree: string): Map<string, number> {
  const changed = new Map<string, number>();
  const log = git(tree, ["log", "--full-history", "--format=%H %ct %P", "--", "wiki"]).trim();
  for (const entry of log.split("\n").filter(Boolean)) {
    const [sha, time, parent] = entry.split(" ");
    const paths = git(tree, ["diff-tree", "--root", "--no-commit-id", "--no-renames", "-r", "--name-only", "-z", ...(parent ? [parent, sha!] : [sha!]), "--", "wiki"])
      .split("\0").filter((p) => p.endsWith(".md"));
    const before = showEach(tree, parent ?? `${sha}^`, paths).map((t) => fileOfCard(parseNote(t)));
    const after = showEach(tree, sha!, paths).map((t) => fileOfCard(parseNote(t)));
    paths.forEach((_, i) => {
      if (before[i] === after[i]) return;
      for (const file of [before[i], after[i]]) if (file?.startsWith("files/"))
        changed.set(file, Math.max(changed.get(file) ?? 0, Number(time) * 1000));
    });
  }
  return changed;
}

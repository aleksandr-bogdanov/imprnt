import { ABSOLUTE, replacePath } from "../notes/paths.ts";
import { wikiLink } from "../notes/links.ts";
import { readFileSync, statSync } from "node:fs";
import { basename, join, posix, win32 } from "node:path";
import { recordsNamedBy, type WikiNoteRead } from "../check/findings.ts";
import { fileOfCard } from "../documents/cards.ts";
import { git, showEach } from "../git/git.ts";
import { holdsName, namesChanged } from "../notes/mentions.ts";
import { linksIn, outsideCode, markdownLines, parseNote, splitArchive, valuesOf } from "../notes/note.ts";
import { typeOf } from "../save/shape.ts";
import { openRecord } from "../search/open.ts";
import { readSettings } from "../settings/settings.ts";
import { fingerprintIn, walk } from "../vault/records.ts";
import { rewriteLinks, withArchive } from "./links.ts";
import type { Base } from "./change.ts";
import type { Change, Listed } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// What code fixes for certain, with no model: each a small fix of its own (VU23). Each fixer reads the run's copy as
// Vault Check last read it, so a fix sees the fixes made before it.

/** The vault's notes and its own notes, without a shared folder's, which only the hub's shared zone tidies (VU31 IG04). */
function notesOf(dir: string, seen: Base): { all: WikiNoteRead[]; own: WikiNoteRead[] } {
  const shared = readSettings(dir).sharedFolders;
  return { all: seen.notes, own: seen.notes.filter((n) => !shared.some((f) => n.path.startsWith(`${f}/`))) };
}

/**
 * The raw record a link names, with or without its extension, as Open finds it, or null (VU38 VU42 VU48). A link to a
 * folder of raw records names the folder, which stands for every record in it (VC17).
 */
export function recordAt(dir: string, target: string): string | null {
  if (!target.startsWith("raw/")) return null;
  try { return openRecord(dir, target).path; } catch { /* a folder, or nothing */ }
  const folder = target.replace(/\/+$/, "");
  try { return statSync(join(dir, folder)).isDirectory() ? folder : null; } catch { return null; }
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
  const { all: notes, own } = notesOf(tree, seen);
  const byName = new Map<string, string[]>();
  for (const n of notes) byName.set(basename(n.id), [...(byName.get(basename(n.id)) ?? []), n.id]);
  const broken = new Map<string, Set<string>>();
  for (const f of seen.findings) if (f.kind === "broken-link") broken.set(f.about[0]!, (broken.get(f.about[0]!) ?? new Set()).add(f.about[1]!));
  const out: Change[] = [];
  for (const n of own) {
    for (const t of broken.get(n.id) ?? []) {
      const name = basename(t.replace(/\/+$/, "").replace(/\.md$/, ""));
      const one = byName.get(name);
      if (one?.length !== 1) continue;
      const to = one[0]!;
      const text = rewriteLinks(n.text, (x) => (x === t ? to : null));
      if (text === n.text) continue;
      out.push({ key: `link:${n.id}:${t}`, what: W.linkFixed(titleOf(n), t, to), small: true, writes: [{ path: n.path, text }], rests: linesWith(n.text, t), reads: [], loss: { links: { [t]: to } } });
    }
  }
  return out;
}

/**
 * Absolute paths of a machine in a note's body: one that points into the vault becomes a link, any other is listed
 * for the person (VU45).
 */
export function pathFixes(tree: string, vault: string, seen: Base): { changes: Change[]; listed: Listed[] } {
  const { all: notes, own } = notesOf(tree, seen);
  const ids = new Set(notes.map((n) => n.id));
  const changes: Change[] = [];
  const listed: Listed[] = [];
  for (const n of own) {
    const code = markdownLines(n.text).map((l) => l.code);
    const lines = n.text.split("\n");
    const paths = new Set([...outsideCode(n.text).matchAll(ABSOLUTE)].map((m) => m[0].replace(/[.:]+$/, "")));
    for (const p of paths) {
      const style = /^[A-Za-z]:[\\/]|^\\\\/.test(vault) ? win32 : posix;
      const from = style.relative(vault, p);
      const rel = from && !style.isAbsolute(from) && from !== ".." && !from.startsWith(`..${style.sep}`) ? from.split(style.sep).join("/") : null;
      // A body link into the raw records is itself a finding (VC42), so a path to a record is listed, not linked.
      const target = rel === null ? null : rel.startsWith("wiki/") && rel.endsWith(".md") && ids.has(rel.slice(5, -3)) ? rel.slice(5, -3) : rel.startsWith("files/") && exists(tree, rel) ? rel : null;
      if (target === null) { listed.push({ what: rel?.startsWith("raw/") ? W.rawPath(titleOf(n), p) : W.outsidePath(titleOf(n), p), about: [n.id, p] }); continue; }
      const link = wikiLink(target);
      const text = lines.map((l, i) => (code[i] ? l : replacePath(l, p, link))).join("\n");
      changes.push({ key: `path:${n.id}:${p}`, what: W.pathLinked(titleOf(n), p), small: true, writes: [{ path: n.path, text }], rests: linesWith(n.text, p), reads: [], loss: { subs: [[p, link]] } });
    }
  }
  return { changes, listed };
}

const exists = (dir: string, p: string) => { try { return statSync(join(dir, p)).isFile(); } catch { return false; } };

/** A note with a second title: each `# ` heading after the first becomes a `## ` heading (VU13). */
export function headingFixes(tree: string, seen: Base): Change[] {
  const out: Change[] = [];
  for (const n of notesOf(tree, seen).own) {
    const body = bodyOf(n);
    const marks = markdownLines(body);
    const titles = marks.map((l, i) => (l.heading?.level === 1 ? i : -1)).filter((i) => i >= 0);
    if (titles.length < 2) continue;
    const lines = body.split("\n");
    for (const i of titles.slice(1)) lines[i] = lines[i]!.replace(/^(\s{0,3})#/, "$1##");
    const text = headOf(n) + lines.join("\n");
    out.push({ key: `heading:${n.id}`, what: W.headingMade(titleOf(n)), small: true, writes: [{ path: n.path, text }], rests: titles.slice(1).map((i) => marks[i]!.line), reads: [], loss: {} });
  }
  return out;
}

/** A project note's project, by the note's `project` link or the project folder it sits in. */
export function projectOf(n: Pick<WikiNoteRead, "id" | "fields">): string | null {
  const linked = valuesOf(n.fields.project).flatMap(linksIn)[0];
  if (linked) return linked;
  const m = n.id.match(/^projects\/([^/]+)\//);
  return m ? `projects/${m[1]}` : null;
}

/**
 * Each project note's Archive section kept current: a line for each raw record a note of the project names that the
 * section does not list, and the line of a listed record that is gone taken out (VU38 IG50).
 */
export function archiveFixes(tree: string, seen: Base): Change[] {
  const { all: notes, own } = notesOf(tree, seen);
  const out: Change[] = [];
  for (const p of own) {
    if (typeOf(p) !== "project") continue;
    const members = notes.filter((n) => n.id === p.id || projectOf(n) === p.id);
    // Each record by the path it is kept under, however a link names it.
    const named = new Map<string, string>();
    for (const n of members) {
      for (const t of [...recordsNamedBy(n), ...linksIn(n.body)]) {
        const at = recordAt(tree, t);
        if (at && !named.has(at)) named.set(at, t);
      }
    }
    const listed = linksIn(splitArchive(p.body).archive).filter((t) => t.startsWith("raw/"));
    const has = new Set(listed.map((t) => recordAt(tree, t)).filter(Boolean));
    const add = [...named].filter(([at]) => !has.has(at)).map(([, t]) => t);
    const gone = listed.filter((t) => recordAt(tree, t) === null);
    const removed: number[] = [];
    const body = withArchive(bodyOf(p), add, gone, removed);
    if (body === bodyOf(p)) continue;
    const text = headOf(p) + body;
    const offset = headOf(p).split("\n").length - 1;
    const lines = Object.fromEntries(removed.map((i) => [offset + i, ""]));
    out.push({ key: `archive:${p.id}`, what: W.archiveKept(titleOf(p)), small: true, writes: [{ path: p.path, text }], rests: [...add, ...gone], reads: [], loss: { lines: { [p.path]: lines } } });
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
  const mentioned = namesChanged(tree, cutoff);
  return files.filter((f) => changed.has(f) && changed.get(f)! < cutoff.getTime()
    && !mentioned(basename(f))).map((f) => ({
      key: `sweep:${f}`, what: W.swept(basename(f), days), small: true,
      writes: [{ path: f, remove: true }], rests: [f], reads: [], loss: {},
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

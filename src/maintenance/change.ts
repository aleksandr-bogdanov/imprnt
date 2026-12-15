import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { findingKey, readText, see } from "../check/findings.ts";
import { gitRun } from "../git/git.ts";
import { fingerprintOf, parseNote, wordCount } from "../notes/note.ts";
import { noteIdOf } from "../notes/wiki.ts";
import { readRules, splitRules } from "../rules/rules.ts";
import { readShapes } from "../rules/shapes.ts";
import { NOT_A_BREAK } from "../save/around.ts";
import { shapeReasons } from "../save/shape.ts";
import { readSettings } from "../settings/settings.ts";
import { writeVault, type FileWrite } from "../vault/write.ts";
import type { Change, Done, Proposal, StoredWrite } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// Every change of a run goes through here: code computes it whole, checks what it would break, and writes it once, as
// its own commit, or refuses it and writes nothing (VU19 VU21 VU29).

/** The trailers of every commit a run makes, so an Undo of one is found in the history (VU35). */
export const CHANGE_TRAILER = "Maintenance-Change";
export const RESTS_TRAILER = "Maintenance-Rests";

/** What tells the lines a change rests on from other lines: the same lines in any order give the same stamp (VU26). */
export const restsOf = (lines: string[]) =>
  fingerprintOf([...new Set(lines.map((l) => l.replace(/\s+/g, " ").trim()))].sort().join("\n"));

const messageOf = (c: Change) => `Vault Maintenance: ${c.what}\n\n${CHANGE_TRAILER}: ${c.key}\n${RESTS_TRAILER}: ${restsOf(c.rests)}`;

const toWrites = (ws: StoredWrite[]): FileWrite[] =>
  ws.map((w) => ({ path: w.path, bytes: w.remove ? null : w.text! }));

/** Vault Check's reading of a folder before a change, which every change of one call compares with (VU21). */
export type Base = ReturnType<typeof see>;

/**
 * Why a change is refused, empty when it is allowed, or null when the folder already holds it: every new
 * problem it would add, all at once (VU21).
 */
function refusals(dir: string, now: Date, c: Change, base: Base, checkDir = dir): string[] | null {
  if (toWrites(c.writes).every((w) => {
    const path = join(dir, w.path);
    return w.bytes === null ? !existsSync(path) : existsSync(path) && readFileSync(path).equals(Buffer.from(w.bytes));
  })) return null;
  const out: string[] = [];
  // A shared folder is its own repository, which only the hub's shared zone writes (IG04).
  const shared = readSettings(dir).sharedFolders;
  for (const w of c.writes) if (shared.some((f) => w.path.startsWith(`${f}/`))) out.push(W.sharedFolder(basename(w.path)));
  // Duplicate pairs follow both notes, even when only the second moves. Link targets follow only
  // the findings of notes this change writes: an untouched note still holds its old link.
  const map = (s: string) => c.moved?.[s] ?? s;
  const written = new Set(c.writes.map((w) => noteIdOf(w.path)));
  const old = new Set(base.findings.map((f) => findingKey((f.kind === "duplicate" || written.has(f.about[0]!)) ? { ...f, about: f.about.map(map) } : f)));
  const fresh = see(checkDir, now, toWrites(c.writes)).findings.filter((f) => !old.has(findingKey(f)) && !NOT_A_BREAK.has(f.kind));
  out.push(...fresh.map((f) => W.newProblem(f.words)));

  // The Save tool's checks of each note it writes, against what that note broke before.
  const settings = readSettings(dir);
  const shapes = readShapes(splitRules(readRules(dir)).own).shapes;
  for (const w of c.writes) {
    const id = noteIdOf(w.path);
    if (w.remove || id === null) continue;
    const was = readText(dir, w.path);
    const name = was === null ? basename(id) : "";
    const known = new Set(was === null ? [] : shapeReasons(settings, shapes, id, was, name).map((r) => r.words));
    for (const r of shapeReasons(settings, shapes, id, w.text!, name)) if (!known.has(r.words)) out.push(W.newProblem(r.words));
  }
  return out;
}

/** Makes a small fix on the run's copy as its own commit, or refuses it and writes nothing (VU23 VU29). */
export function makeSmall(tree: string, now: Date, c: Change, base: Base): { done: Done } | { refused: string[] } | { nothing: true } {
  const why = refusals(tree, now, c, base);
  if (why === null) return { nothing: true };
  if (why.length) return { refused: why };
  const r = writeVault(tree, toWrites(c.writes), messageOf(c));
  return { done: { key: c.key, what: c.what, commit: r.commit } };
}

const fpAt = (dir: string, path: string) => {
  const t = readText(dir, path);
  return t === null ? null : fingerprintOf(t);
};

/**
 * The paths the vault changed outside the run since its branch started: a change of the run's copy there would clash
 * when the branch joins, so it waits for the next run. What an approved change wrote to both is no such change:
 * `written` holds what the vault was left holding then.
 */
export function movedInVault(vault: string, base: string, paths: string[], written: Record<string, string | null>): string[] {
  const expected = (path: string) => {
    if (path in written) return written[path];
    const r = gitRun(vault, ["show", `${base}:${path}`]);
    return r.ok ? fingerprintOf(r.stdout) : null;
  };
  return paths.filter((p) => fpAt(vault, p) !== expected(p));
}

const pathsOf = (c: Change) => [...new Set([...c.writes.map((w) => w.path), ...c.reads])];

/**
 * A proposal of a change, checked as it would be made, with what changes, was and now (VU24), and the fingerprint of
 * every path it reads or writes, so a yes after a change to any of them is refused (VU27). A path the vault changed
 * since the run started is not proposed: the run's copy no longer holds what the vault holds.
 */
export function propose(vault: string, tree: string, base: string, written: Record<string, string | null>, now: Date, c: Change, seen: Base, id: string): { proposal: Proposal } | { refused: string[] } | { nothing: true } {
  const why = refusals(tree, now, c, seen);
  if (why === null) return { nothing: true };
  if (why.length) return { refused: why };
  const moved = movedInVault(vault, base, pathsOf(c), written);
  if (moved.length) return { refused: [W.changedDuringRun(moved.map((p) => basename(p)))] };
  const read = pathsOf(c).map((path) => ({ path, tree: fpAt(tree, path) }));
  return { proposal: { id, change: c, preview: c.writes.map((w) => shown(w.path, readText(tree, w.path), w.remove ? null : w.text!)), read } };
}

/** The most characters of changed lines a preview shows on each side of one file. */
const MOST_SHOWN = 1000;

/**
 * One file of a proposal, small enough to read: each side starts with the note's title, then holds only the lines that
 * side alone has. A note that goes is its title, and a new one its title and size (VU24).
 */
function shown(path: string, was: string | null, now: string | null): Proposal["preview"][number] {
  const heading = (text: string) => `# ${parseNote(text).title ?? basename(path, ".md")}`;
  if (was === null || now === null) return { path, was: was === null ? null : heading(was), now: now === null ? null : `${heading(now)}\n${W.size(wordCount(now))}` };
  const side = (text: string, other: string) => {
    const there = new Set(other.split("\n"));
    const lines = text.split("\n").filter((l) => l.trim() && !there.has(l) && l !== heading(text)).join("\n");
    return [heading(text), lines.slice(0, MOST_SHOWN), ...(lines.length > MOST_SHOWN ? [W.cut(lines.length - MOST_SHOWN)] : [])].filter(Boolean).join("\n");
  };
  return { path, was: side(was, now), now: side(now, was) };
}

/**
 * Applies a change the person said yes to, on its own: refused when any path it reads or writes changed since the
 * proposal (VU27), checked against the run's copy, then committed in the vault, where it stays whatever the run does
 * (VU30), and the same on the run's copy, so its branch joins the vault with no clash.
 */
export function approve(vault: string, tree: string, base: string, written: Record<string, string | null>, now: Date, p: Proposal): { done: Done } | { refused: string[] } | { nothing: true } {
  const late = [...movedInVault(vault, base, p.read.map((r) => r.path), written), ...p.read.filter((r) => fpAt(tree, r.path) !== r.tree).map((r) => r.path)].map((p) => basename(p));
  if (late.length) return { refused: [W.tooLate(late)] };
  const c = p.change;
  const seen = see(vault, now);
  // Preserve the proposal's branch text, but check its writes against every note now in the live vault.
  const why = refusals(tree, now, c, seen, vault);
  if (why === null) return { nothing: true };
  if (why.length) return { refused: why };
  const { commit } = writeVault(vault, toWrites(c.writes), messageOf(c));
  writeVault(tree, toWrites(c.writes), messageOf(c));
  return { done: { key: c.key, what: c.what, commit } };
}

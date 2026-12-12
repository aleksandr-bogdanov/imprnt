import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { findingKey, readText, see } from "../check/findings.ts";
import { gitRun } from "../git/git.ts";
import { fingerprintOf, linksIn } from "../notes/note.ts";
import { noteIdOf } from "../notes/wiki.ts";
import { readRules, splitRules } from "../rules/rules.ts";
import { readShapes } from "../rules/shapes.ts";
import { commitAround, NOT_A_BREAK } from "../save/around.ts";
import { saveIn } from "../save/save.ts";
import { shapeReasons } from "../save/shape.ts";
import { readSettings } from "../settings/settings.ts";
import { locked } from "../vault/lock.ts";
import { writeVault, type FileWrite } from "../vault/write.ts";
import { lost } from "./loss.ts";
import { recordAt } from "./fixes.ts";
import type { Change, Done, Proposal, StoredWrite } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// Every change of a run goes through here: code computes it whole, compares before and after, and writes it once, as
// its own commit, or refuses it and writes nothing (VU19 VU20 VU21 VU29).

/** The trailers of every commit a run makes, so an Undo of one is found in the history (VU35). */
export const CHANGE_TRAILER = "Maintenance-Change";
export const RESTS_TRAILER = "Maintenance-Rests";

/** What tells the lines a change rests on from other lines: the same lines in any order give the same stamp (VU26). */
export const restsOf = (lines: string[]) =>
  fingerprintOf([...new Set(lines.map((l) => l.replace(/\s+/g, " ").trim()))].sort().join("\n"));

const messageOf = (c: Change) => `Vault Maintenance: ${c.what}\n\n${c.line ? `${c.line}\n\n` : ""}${CHANGE_TRAILER}: ${c.key}\n${RESTS_TRAILER}: ${restsOf(c.rests)}`;

const toWrites = (ws: StoredWrite[]): FileWrite[] =>
  ws.map((w) => ({ path: w.path, bytes: w.remove ? null : w.base64 !== undefined ? Buffer.from(w.base64, "base64") : w.text! }));

/** Vault Check's reading of a folder before a change, which every change of one call compares with (VU21). */
export type Base = ReturnType<typeof see>;

/**
 * Normalize a change, then return null if already settled, or its refusal reasons (empty when allowed): lost text
 * (VU20) or new problems (VU21). A kept record is never replaced: the one write helper refuses it.
 */
function refusals(dir: string, now: Date, c: Change, base: Base, checkDir = dir): string[] | null {
  // A move or merge can already be settled: a path being written must never also be removed.
  const kept = new Set(c.writes.filter((w) => !w.remove).map((w) => w.path));
  c.writes = c.writes.filter((w) => !w.remove || !kept.has(w.path));
  if (toWrites(c.writes).every((w) => {
    const path = join(dir, w.path);
    return w.bytes === null ? !existsSync(path) : existsSync(path) && readFileSync(path).equals(Buffer.from(w.bytes));
  })) return null;
  const out: string[] = [];
  // A shared folder is its own repository, which only the hub's shared zone writes (IG04 VU31).
  const shared = readSettings(dir).sharedFolders;
  for (const w of c.writes) if (shared.some((f) => w.path.startsWith(`${f}/`))) out.push(W.sharedFolder(basename(w.path)));
  const missing: string[] = [];
  const writes = c.writes.filter((w) => !w.path.startsWith("files/") && w.base64 === undefined);
  const after = new Map(writes.filter((w) => !w.remove).map((w) => [w.path, w.text!]));
  const destinations = new Map(Object.entries(c.loss.links ?? {}).map(([from, to]) => [`wiki/${from}.md`, `wiki/${to}.md`]));
  // Comparing each merge input separately with its destination enforces the maximum of their counts (VC26).
  for (const w of writes) {
    const was = readText(dir, w.path);
    if (was === null || c.letGo?.includes(w.path)) continue;
    const target = destinations.get(w.path) ?? w.path;
    const paths = c.becomes?.[w.path] ?? [target];
    const becomes = paths.map((p) => after.get(p) ?? (writes.some((w) => w.path === p && w.remove) ? "" : readText(dir, p) ?? ""));
    missing.push(...lost(was.split("\n").map((l, i) => c.loss.lines?.[w.path]?.[i] ?? l).join("\n"), becomes, c.loss, c.loss.fields?.[w.path]));
  }
  if (missing.length) out.push(W.loses([...new Set(missing)]));

  // Duplicate pairs follow both notes, even when only the second moves. Link targets follow only
  // the findings of notes this change writes: an untouched note still holds its old link.
  const map = (s: string) => c.loss.links?.[s] ?? s;
  const written = new Set(c.writes.map((w) => noteIdOf(w.path)));
  const old = new Set(base.findings.map((f) => findingKey((f.kind === "duplicate" || written.has(f.about[0]!)) ? { ...f, about: f.about.map(map) } : f)));
  const fresh = see(checkDir, now, toWrites(c.writes)).findings.filter((f) => !old.has(findingKey(f)) && !NOT_A_BREAK.has(f.kind));
  out.push(...fresh.map((f) => W.newProblem(f.words)));

  // The Save tool's checks of each note it writes, against what that note, or the note it came from, broke before.
  const settings = readSettings(dir);
  const shapes = readShapes(splitRules(readRules(dir)).own).shapes;
  const from = new Map(Object.entries(c.loss.links ?? {}).filter(([a]) => base.notes.some((n) => n.id === a)).map(([a, b]) => [b, a]));
  for (const w of c.writes) {
    const id = noteIdOf(w.path);
    if (w.remove || id === null) continue;
    const was = readText(dir, w.path);
    const source = was ?? (from.has(id) ? readText(dir, `wiki/${from.get(id)}.md`) : null);
    const name = was === null ? basename(id) : "";
    const known = new Set(source === null ? [] : shapeReasons(settings, shapes, id, source, name).map((r) => r.words));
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
  return paths.filter((p) => !p.startsWith("files/") && fpAt(vault, p) !== expected(p));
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
  const preview = c.writes.map((w) => ({
    path: w.path,
    was: w.base64 !== undefined ? null : readText(tree, w.path),
    now: w.remove ? null : w.base64 !== undefined ? W.binary(w.path) : w.text!,
  }));
  return { proposal: { id, change: c, preview, read } };
}

/**
 * Applies a change the person said yes to, on its own: refused when any path it reads or writes changed since the
 * proposal (VU27), checked against the run's copy, then committed in the vault, where it stays whatever the run does
 * (VU30), and the same on the run's copy, so its branch joins the vault with no clash. A note made from an unknown item
 * goes into the notes through the Save tool, with its checks, and the item goes in that same commit (VU40 VU29).
 */
export function approve(vault: string, tree: string, base: string, written: Record<string, string | null>, now: Date, p: Proposal): { done: Done } | { refused: string[] } | { nothing: true } {
  const late = [...movedInVault(vault, base, p.read.map((r) => r.path), written), ...p.read.filter((r) => fpAt(tree, r.path) !== r.tree).map((r) => r.path)].map((p) => basename(p));
  if (late.length) return { refused: [W.tooLate(late)] };
  const c = p.change;
  const seen = see(vault, now);
  // Another session can name an unused record after its removal was proposed. The approval holds the vault lock.
  if (c.key.startsWith("unrecord:")) {
    const record = c.key.slice("unrecord:".length);
    const linked = seen.notes.filter((n) => linksIn(n.text).some((target) => recordAt(vault, target) === record));
    if (linked.length) return { refused: [W.tooLate(linked.map((n) => basename(n.path)))] };
  }
  // Preserve the proposal's branch text, but check its writes against every note now in the live vault.
  const why = refusals(tree, now, c, seen, vault);
  if (why === null) return { nothing: true };
  if (why.length) return { refused: why };
  let commit: string | null = null;
  for (const dir of [vault, tree]) {
    if (!c.save) {
      const r = writeVault(dir, toWrites(c.writes), messageOf(c));
      commit ??= r.commit;
      continue;
    }
    // The note goes in through the Save tool, and the item's removal in the same commit (VU29).
    const s = c.save;
    const req = { notes: [{ text: s.text, area: s.area }], ...(s.file ? { source: { what: s.file.what, file: Buffer.from(s.file.base64, "base64"), ext: s.file.ext } } : {}), rulesRead: s.rules, message: messageOf(c), now };
    const a = locked(dir, () => saveIn(dir, req, commitAround(dir, now), undefined, toWrites(c.writes.filter((w) => !s.leaves.includes(w.path)))));
    if (a.status !== "saved") return { refused: a.status === "refused" ? a.reasons.map((r) => r.words) : [W.unwritable(s.text.slice(0, 40))] };
    commit ??= a.commit;
  }
  return { done: { key: c.key, what: c.what, commit } };
}

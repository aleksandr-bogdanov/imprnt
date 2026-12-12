import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitRun, head, showBytes } from "../git/git.ts";
import { locked } from "./lock.ts";
import { vaultPath } from "./layout.ts";
import { emptyFoldersGo, sideOf, type Prepared } from "./write.ts";

// A write into two repositories, the vault's and the zone's, survives a kill between them (SZ17 SZ14): before either is
// written, the vault keeps a journal of the pair in `.imprnt/`, and the files kept outside git that the write removes
// are set aside beside it. Each repository's line is known to return to the head it had then, and each file the write
// touches to what that head holds, so the journal holds no file's bytes. Every Core call that takes the vault, and
// Core's start, first finishes a pair whose repositories all moved, or takes back one that did not, before anything else.

/** The journal of the pair being written, and the files kept outside git it removes, set aside until it ends. Never committed. */
export const PAIR_JOURNAL = ".imprnt/pair.json";
export const PAIR_ASIDE = ".imprnt/pair-aside";

/**
 * One repository of the pair: `root` as a vault path ("" for the vault itself), the head it had, and how it shows it
 * moved: a commit carrying `mark`, or holding the commit `target`. `tracked` are its paths in git the write touches,
 * `created` the files kept outside git it makes, both as vault paths.
 */
export interface PairSide { root: string; zone: boolean; base: string | null; mark?: string; target?: string; tracked: string[]; created: string[] }

interface Journal { expect: number; sides: PairSide[]; aside: { from: string; to: string }[] }

/** A side of the pair from a write checked whole, as the journal keeps it. */
export function pairSide(vault: string, p: Prepared, how: { mark: string } | { target: string }): PairSide {
  const root = p.side.zone ? p.side.zone.folder : "";
  return {
    root, zone: !!p.side.zone, base: head(p.side.root), ...how,
    tracked: p.files.filter((f) => !p.side.untracked(f.path)).map((f) => f.path),
    created: p.files.filter((f) => f.bytes !== null && p.side.untracked(f.path) && !existsSync(f.full)).map((f) => f.path),
  };
}

/**
 * Runs `work`, the writes of a pair, under its journal: `expect` of its sides are to move, and the files kept outside
 * git that the writes `kept` remove leave first, set aside, so a removal that cannot be made stops the pair before
 * either repository moved, and one made is undone with it. When `work` throws, both are taken back. The caller holds both.
 */
export function journaled<T>(vault: string, expect: number, sides: PairSide[], kept: Prepared[], work: () => T): T {
  const removed = kept.flatMap((p) => p.files.filter((f) => f.bytes === null && p.side.untracked(f.path) && existsSync(f.full)).map((f) => ({ f, side: p.side })));
  const journal: Journal = { expect, sides, aside: removed.map(({ f }, i) => ({ from: f.path, to: `${PAIR_ASIDE}/${i}` })) };
  const file = vaultPath(vault, PAIR_JOURNAL);
  mkdirSync(dirname(file), { recursive: true });
  // One pair at a time: a journal still there is settled when the vault is taken, before anything is planned.
  writeFileSync(file, JSON.stringify(journal), { flag: "wx" });
  let out: T;
  try {
    journal.aside.forEach((a, i) => {
      mkdirSync(dirname(join(vault, a.to)), { recursive: true });
      renameSync(join(vault, a.from), join(vault, a.to));
      emptyFoldersGo(removed[i]!.side, dirname(join(vault, a.from)));
    });
    out = work();
  } catch (e) {
    takeBack(vault, journal);
    throw e;
  }
  ended(vault);
  return out;
}

/** Finishes or takes back the pair a journal left, when there is one: a pair whose sides all moved is finished. */
export function settlePair(vault: string): void {
  const file = join(vault, PAIR_JOURNAL);
  if (!existsSync(file)) return;
  const journal = JSON.parse(readFileSync(vaultPath(vault, PAIR_JOURNAL), "utf8")) as Journal;
  const zones = journal.sides.filter((s) => s.zone).map((s) => join(vault, s.root));
  const settle = () => (journal.sides.filter((s) => moved(vault, s)).length === journal.expect ? ended(vault) : takeBack(vault, journal));
  zones.length ? locked(zones[0]!, settle) : settle();
}

/** At Core's start: a pair a killed Core left is settled with the vault taken, as any call that takes it does. */
export function settleAtStart(vault: string): void {
  if (existsSync(join(vault, PAIR_JOURNAL))) locked(vault, () => {});
}

/** Whether a side moved: its line holds the pair's commit. */
function moved(vault: string, s: PairSide): boolean {
  const root = join(vault, s.root);
  const range = s.base ? [`${s.base}..HEAD`] : ["HEAD"];
  if (s.mark) return !!gitRun(root, ["log", "--format=%H", "-E", `--grep=^Imprnt-Pair: ${s.mark}/[0-9]$`, ...range]).stdout.trim();
  return !!s.target && gitRun(root, ["merge-base", "--is-ancestor", s.target, "HEAD"]).ok;
}

/** The pair is done: what was set aside goes, then the journal. */
function ended(vault: string): void {
  rmSync(join(vault, PAIR_ASIDE), { recursive: true, force: true });
  rmSync(join(vault, PAIR_JOURNAL), { force: true });
}

/**
 * Takes a pair back, whatever part of it was written: each repository's line returns to its head, each file the pair
 * touched holds what that head holds, put back as files, never through git's checkout; the files kept outside git it
 * made go and the ones it set aside come back. It never stops half way: every side is taken back (SZ17).
 */
function takeBack(vault: string, journal: Journal): void {
  for (const s of journal.sides) {
    const root = join(vault, s.root);
    const side = sideOf(vault, s.zone ? { folder: s.root, id: s.root.slice("wiki/".length), root, rules: null } : null);
    const rel = (p: string) => (s.root ? p.slice(s.root.length + 1) : p);
    if (s.base && head(root) !== s.base) gitRun(root, ["reset", "-q", "--soft", s.base]);
    for (const p of s.tracked) {
      try {
        const full = join(vault, p);
        const there = !!s.base && gitRun(root, ["cat-file", "-e", `${s.base}:${rel(p)}`]).ok;
        if (!there) { rmSync(full, { force: true }); continue; }
        mkdirSync(dirname(full), { recursive: true });
        const tmp = `${full}.imprnt-${process.pid}`;
        writeFileSync(tmp, showBytes(root, s.base!, rel(p)));
        if (side.original(p)) chmodSync(tmp, 0o444);
        renameSync(tmp, full);
      } catch { /* the next file and the other repository still go back */ }
    }
    if (s.base && s.tracked.length) gitRun(root, ["--literal-pathspecs", "reset", "-q", s.base, "--", ...s.tracked.map(rel)]);
    for (const p of s.created) rmSync(join(vault, p), { force: true });
  }
  for (const a of journal.aside) {
    try {
      mkdirSync(dirname(join(vault, a.from)), { recursive: true });
      if (existsSync(join(vault, a.to))) renameSync(join(vault, a.to), join(vault, a.from));
    } catch { /* the next file still comes back */ }
  }
  ended(vault);
}

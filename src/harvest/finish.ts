import { findingKey } from "../check/findings.ts";
import { git, head, showEach } from "../git/git.ts";
import { parseNote } from "../notes/note.ts";
import { noteIdOf } from "../notes/wiki.ts";
import { changedPaths, hasAround, commitAround, NOT_A_BREAK, type Around } from "../save/around.ts";
import { deletedNotes, dropBranch, joinBranch, publish } from "../vault/branch.ts";
import { realPlace } from "../vault/locate.ts";
import { locked } from "../vault/lock.ts";
import { apply, prepare, type Prepared } from "../vault/write.ts";
import { journaled, pairSide, type PairSide } from "../vault/pair.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { harvestTrailers } from "./point.ts";
import { endRecord, readRecord, type HarvestHandle, type HarvestRecord } from "./record.ts";
import { leftOut } from "./undone.ts";
import { requireReadable } from "../vault/readable.ts";
import { readSettings } from "../settings/settings.ts";
import { catchUpZone, takeView, zoneSaved } from "../zone/staged.ts";
import { holdingBoth } from "../zone/write.ts";
import { zoneOf } from "../zone/zone.ts";
import { FAILURE, HARVEST_WORDS, why } from "./words.ts";

export interface FinishRequest {
  /** Each piece of information worth keeping that the harvester could not save (HV19). */
  unsaved?: string[];
  now?: Date;
}

export interface HarvestedNote { id: string; title: string; change: "new" | "changed" }

export type FinishAnswer =
  | {
    status: "saved";
    text: string;
    /** The notes the harvest saved, from its branch, never from the model's words (HV13 HV20). */
    notes: HarvestedNote[];
    /** Each save's commit, which the Undo tool reverts (HV13 X37). */
    commits: string[];
    /** The changed facts whose order could not be told: ask the person which is current. No failure (HV37). */
    unclear: string[];
    /** What was written around core's tools, in the harvest's copy and in the vault, with what it breaks and its Undo (X39). */
    around: Around[];
  }
  | { status: "failed"; text: string; reasons: string[]; around: Around[] };

const idOf = (path: string) => noteIdOf(path) ?? path;

/**
 * Ends a harvest: all or nothing. It holds the harvest's copy from the start to the end, so no call of the harvest runs
 * meanwhile. Core publishes its branch only when every save went through, nothing is unsaved, it finished in time, and
 * the branch joined with the vault as it is now has no problem Vault Check did not find before it started; reminders
 * fail nothing, as with a save (IG05). Otherwise nothing merges. Either way its branch and copy are gone after (HV19
 * HV21 HV22 HV33 HV35 VC09). Code decides, from the record and the vault (HV20).
 */
export function finish(h: HarvestHandle, req: FinishRequest = {}): FinishAnswer {
  const vault = realPlace(h.vault);
  const first = readRecord({ vault, id: h.id });
  const now = req.now ?? new Date();
  // Only the call that held the copy and ended the run drops its branch: one that never got the copy ended nothing.
  let ended = false;
  try {
    return locked(first.tree, () => {
      const r = readRecord({ vault, id: h.id });
      try {
        const around: Around[] = [];
        const fail = (reasons: string[]): FinishAnswer => ({ status: "failed", reasons, text: HARVEST_WORDS.failed(reasons), around: around.filter(hasAround) });
        const reasons = verdict(r, now, req.unsaved ?? [], around);
        if (reasons.length) return fail(reasons);
        return merged(vault, r, now, around, fail);
      } finally {
        endRecord(vault, h.id);
        ended = true;
      }
    });
  } finally {
    if (ended) dropBranch(vault, first);
  }
}

/** Why the harvest fails before it is joined: what the record and its branch say (HV17 HV19 HV21 HV34 X39). */
function verdict(r: HarvestRecord, now: Date, unsaved: string[], around: Around[]): string[] {
  const reasons: string[] = [];
  if (now.getTime() - Date.parse(r.started) > r.limitMinutes * 60_000) reasons.push(FAILURE.pastLimit(r.limitMinutes));
  const what = unsaved.map((u) => u.trim()).filter(Boolean);
  if (what.length) reasons.push(FAILURE.unsaved(what));
  if (r.outstanding.length) reasons.push(FAILURE.notRedone(r.outstanding.map((x) => x.what)));
  try { requireReadable(r.tree); } catch (e) { return [...reasons, why(e)]; }
  // What the harvester wrote into its copy around the tools counts like a save, committed and checked as any core call does (X39).
  try { around.push(commitAround(r.tree, now)); } catch (e) { return [...reasons, FAILURE.unwritten(why(e))]; }
  const deleted = deletedNotes(r).map(idOf);
  if (deleted.length) reasons.push(FAILURE.deleted(deleted));
  return reasons;
}

function merged(vault: string, r: HarvestRecord, now: Date, around: Around[], fail: (reasons: string[]) => FinishAnswer): FinishAnswer {
  const tip = head(r.tree)!;
  // A vault whose settings cannot be read fails the harvest with the reason, before its zone is looked for (HV21).
  try { requireReadable(vault); } catch (e) { return fail([why(e)]); }
  const settings = readSettings(vault);
  const zone = zoneOf(vault, settings);
  // The vault and the zone are held from the first read to the last write, so the notes checked are the ones both
  // repositories hold once it is published (SZ09 SZ17).
  return holdingBoth(vault, zone, () => {
    try { requireReadable(vault); } catch (e) { return fail([why(e)]); }
    try { around.push(commitAround(vault, now)); } catch (e) { return fail([FAILURE.unwritten(why(e))]); }
    // A write into the copy after the finish step, such as by a tool still running, is not what was finished (HV21).
    // The harvest's own view of the zone is its own repository, checked as it is joined (SZ09).
    const status = git(r.tree, ["status", "--porcelain", "--", ".", ...(zone?.rules ? [`:(exclude)${zone.folder}`] : [])]);
    if (head(r.tree) !== tip || status.trim()) return fail([FAILURE.changedAfterFinish()]);
    // The view takes in the zone as it is now, so the final Check below reads the shared notes as they will be (SZ09 SZ10).
    const clash = catchUpZone(zone, r.tree, settings.person);
    if (clash) return fail([FAILURE.sameLines([clash])]);
    const shared = zoneSaved(zone, r.tree);
    const saved = [...notesOf(r, tip), ...shared.notes];
    const trailers = harvestTrailers(r.conversation, r.until);
    const commits = tip === r.base ? [] : git(r.tree, ["rev-list", "--reverse", "--no-merges", `${r.base}..${tip}`]).split("\n").filter(Boolean);
    // A harvest that wrote nothing, in the vault or the zone, of no named conversation, has nothing to join.
    if (commits.length || trailers || shared.writes.length) {
      const message = `Harvest: ${saved.length ? saved.map((n) => n.title).join(", ") : "nothing new"}${trailers ? `\n\n${trailers}` : ""}`;
      let joined;
      try { joined = joinBranch(vault, r, { message, keepEmpty: !!trailers, now }); } catch (e) { return fail([FAILURE.checkUnfinished(why(e))]); }
      // The vault's side stays: a clash on a note fails the harvest, and the vault is not touched (HV33).
      if ("clashes" in joined) return fail([FAILURE.sameLines(joined.clashes.map(idOf))]);
      const paths = changedPaths(r.tree, head(vault)!, joined.tip).map((c) => c.path).filter((p) => noteIdOf(p) !== null);
      const live = showEach(vault, head(vault)!, paths);
      const next = showEach(r.tree, joined.tip, paths);
      const { check } = leftOut(vault, undefined, r.point, r.restated);
      const undone = paths.flatMap((path, i) => {
        const reason = check({ id: idOf(path), path, before: live[i]!, after: next[i]!, item: null }, []);
        return reason ? [reason.words] : [];
      });
      if (undone.length) return fail(undone);
      const before = new Set(r.findings);
      const added = joined.findings.filter((f) => !before.has(findingKey(f)) && !NOT_A_BREAK.has(f.kind));
      if (added.length) return fail([FAILURE.problems(added.map((f) => f.words))]);
      // Both are published or neither, under the pair's journal: the zone's side is checked whole before the vault
      // moves, written by the writer of every save, and its history becomes the harvest's own commits, so each of the
      // harvest's saves keeps its commit in each repository it touched, both marked alike, for Undo (SZ09 SZ17).
      let theirs: Prepared | null = null;
      try { theirs = shared.writes.length ? prepare(vault, shared.writes, zone) : null; } catch (e) { return fail([FAILURE.unwritten(why(e))]); }
      const was = head(vault)!;
      const own: PairSide = { root: "", zone: false, base: was, target: joined.tip, tracked: changedPaths(vault, was, joined.tip).map((c) => c.path), created: joined.added.filter((p) => !existsSync(join(vault, p))) };
      const sides = [own, ...(theirs ? [pairSide(vault, theirs, { target: shared.tip! })] : [])];
      try {
        journaled(vault, sides.length, sides, [], () => {
          if (theirs) {
            apply(theirs, message, settings.person);
            takeView(zone, r.tree, sides[1]!.base!);
          }
          publish(vault, r, joined, { fileRemovals: false });
        });
      } catch (e) {
        return fail([FAILURE.unwritten(why(e))]);
      }
      if (theirs) commits.push(...shared.commits);
    }
    const updated = saved.filter((n) => n.change === "changed").map((n) => n.title);
    const made = saved.filter((n) => n.change === "new").map((n) => n.title);
    const unclear = r.unclear.map((u) => u.words);
    const text = [saved.length ? HARVEST_WORDS.saved(updated, made) : HARVEST_WORDS.nothing, ...unclear].join("\n");
    return { status: "saved", text, notes: saved, commits, unclear, around: around.filter(hasAround) };
  });
}

/** The notes the harvest's branch added or changed, with their titles as it left them (HV13). */
function notesOf(r: HarvestRecord, tip: string): HarvestedNote[] {
  return changedPaths(r.tree, r.base, tip)
    .filter((c) => c.status !== "D" && noteIdOf(c.path) !== null)
    .map((c) => ({ id: idOf(c.path), title: parseNote(git(r.tree, ["show", `${tip}:${c.path}`])).title ?? idOf(c.path), change: c.status === "A" ? "new" : "changed" }));
}

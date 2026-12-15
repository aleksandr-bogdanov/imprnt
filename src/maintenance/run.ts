import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { check } from "../check/check.ts";
import { requireReadable } from "../vault/readable.ts";
import { head } from "../git/git.ts";
import { writeVault } from "../vault/write.ts";
import { findingKey, readText, see } from "../check/findings.ts";
import { CoreError } from "../errors.ts";
import { fingerprintOf } from "../notes/note.ts";
import { NOT_A_BREAK, hasAround, commitAround, type Around } from "../save/around.ts";
import { readSettings, settingsOrDefaults } from "../settings/settings.ts";
import { catchUp, dropBranch, joinBranch, makeBranch, newBranchId, publish } from "../vault/branch.ts";
import { openVault, realPlace } from "../vault/locate.ts";
import { locked } from "../vault/lock.ts";
import { catchUpZone, stageZone } from "../zone/staged.ts";
import { holdingBoth } from "../zone/write.ts";
import { zoneOf } from "../zone/zone.ts";
import { approve, makeSmall, movedInVault, propose, type Base } from "./change.ts";
import { findAll } from "./candidates.ts";
import { brokenLinkFixes, headingFixes, sweepFixes } from "./fixes.ts";
import { judge } from "./judge.ts";
import { endRecord, readRecord, runningRecords, writeRecord, type RunHandle, type RunRecord } from "./record.ts";
import { recordSettled, settledBefore } from "./refused.ts";
import type { Candidate, Change, Done, Judgement, Listed, Proposal, Refused } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// A run of Vault Maintenance, as three plain calls the Maintenance tool wraps: start it, answer it, end it. Each call
// holds the vault only for its own writes, so saves never wait for a run (VU09), and holds the run's copy for its whole
// length, so two calls of one run never interleave. Core calls no model: the agent that called the tool judges, and
// the person's explicit yes or no comes as an answer (VU04 X10).

/** What a call of the run answers: what is still open, and what was done so far (VU24). */
export interface RunState {
  status: "running";
  run: RunHandle;
  /** The small fixes made so far on the run's branch, each its own commit (VU23 VU29). */
  fixed: Done[];
  /** The changes the person approved, each in the vault already (VU27 VU30). */
  stayed: Done[];
  /** The questions not answered yet (VU04), and how many more the next run has (VU49). */
  candidates: Candidate[];
  more: number;
  /** The proposals waiting for the person's yes or no, each with what changes, was and now (VU24). */
  proposals: { id: string; what: string; preview: Proposal["preview"] }[];
  /** What this call refused. */
  refused: Refused[];
  /** What was written in the vault around core's tools, committed first, with what it breaks and its Undo (X39). */
  around: Around[];
}

export type Failed = { status: "failed"; reasons: string[]; stayed: Done[]; text: string; around: Around[] };

export interface StartRequest {
  now?: Date;
}

export interface Answer {
  proposal: string;
  /** The person's explicit yes or no, which the agent passes on (X10). */
  answer: "yes" | "no";
}

export interface AnswerRequest {
  judgements?: Judgement[];
  answers?: Answer[];
  now?: Date;
}

export interface EndRequest {
  /** Why the model refused the work, when it did: the run fails (VU30). */
  modelRefused?: string;
  now?: Date;
}

export type EndAnswer = { status: "done"; changes: Done[]; listed: Listed[]; more: number; text: string; around: Around[] } | Failed;

const pastLimit = (r: RunRecord, now: Date) => now.getTime() - Date.parse(r.started) > r.limitMinutes * 60_000;

/**
 * Starts a run: one per vault at a time. It commits what was written around core, makes the run's own branch, fixes
 * there what code can fix for certain, each its own commit, and asks the batch of questions (VU03 VU09 VU23 VU49). A
 * run left past its time limit counts as failed, and the new one starts fresh (VU30).
 */
export function startRun(folder: string, req: StartRequest = {}): RunState {
  requireReadable(folder);
  const vault = openVault(folder);
  const now = req.now ?? new Date();
  const { rec: r, around } = holdingBoth(vault, zoneOf(vault, settingsOrDefaults(vault)), () => {
    for (const old of runningRecords(vault)) {
      if (!pastLimit(old, now)) throw new CoreError("MAINTENANCE_RUNNING", `a Vault Maintenance run (${old.id}) is going on in this vault since ${old.started}. Answer or end it, or wait until its time limit passes.`);
      locked(old.tree, () => endRecord(vault, old.id));
      dropBranch(vault, old);
    }
    const commit = commitAround(vault, now);
    const findings = see(vault, now).findings.map(findingKey);
    const b = makeBranch(vault, newBranchId(vault, now), "maintenance");
    // The shared notes are a repository of their own, so the run's copy gets its own view of them, as a harvest's does.
    try { stageZone(zoneOf(vault, readSettings(vault)), b.tree); } catch (e) { dropBranch(vault, b); throw e; }
    const rec: RunRecord = { ...b, started: now.toISOString(), limitMinutes: readSettings(vault).maintenanceTimeLimitMinutes, findings, candidates: [], more: 0, proposals: [], nextProposal: 1, written: {}, fixed: [], stayed: [], listed: [], refused: [] };
    writeRecord(vault, rec);
    return { rec, around: commit };
  });
  try {
    return locked(r.tree, () => fixAndFind(vault, r, now, around));
  } catch (e) {
    // A start that cannot finish leaves no run behind, so the next one can start.
    locked(r.tree, () => endRecord(vault, r.id));
    dropBranch(vault, r);
    throw e;
  }
}

/** The run's first work on its copy: code's own fixes, each its own commit, then the questions. */
function fixAndFind(vault: string, r: RunRecord, now: Date, around: Around): RunState {
  const isSettled = settledBefore(vault);
  let seen = see(r.tree, now);
  // Each fix is computed from the copy as the fixes before it left it, so two fixes of one note both hold; Vault Check
  // reads the copy again only after a fix went in.
  const small = (fixer: (seen: Base) => Change[]) => {
    const tried = new Set<string>();
    for (;;) {
      const c = fixer(seen).find((x) => !tried.has(x.key) && !isSettled(x));
      if (!c) return;
      tried.add(c.key);
      const made = makeSmall(r.tree, now, c, seen);
      if ("done" in made) { r.fixed.push(made.done); seen = see(r.tree, now); }
      else if ("refused" in made) r.refused.push({ what: c.what, why: made.refused });
    }
  };
  small((s) => brokenLinkFixes(r.tree, s));
  small((s) => headingFixes(r.tree, s));
  const swept = sweepFixes(r.tree, seen, now, readSettings(r.tree).fileSweepDays);
  small(() => swept);
  Object.assign(r, findAll(r.tree, seen, isSettled));
  writeRecord(vault, r);
  return state(vault, r, r.refused, [around]);
}

/**
 * Takes the model's judgements and the person's answers. A judgement is made into a change by code and checked: a
 * small fix is committed on the branch, anything else becomes a proposal (VU05 VU20 VU21 VU23). A yes applies its
 * change to the vault on its own, unless a note it reads or writes changed since (VU27); a no is recorded, so it is
 * never proposed again while what it rests on is unchanged (VU26).
 */
export function answerRun(h: RunHandle, req: AnswerRequest): RunState | Failed {
  const vault = openVault(h.vault);
  const now = req.now ?? new Date();
  const first = readRecord({ vault, id: h.id });
  return withRun(vault, first, now, (r) => answerIn(vault, r, req, now));
}

/**
 * Runs a call with the run's copy held, its record read again under the hold. A run past its time limit fails there,
 * its record ended under the hold and its branch dropped after (VU10 VU30).
 */
function withRun<T>(vault: string, first: RunRecord, now: Date, call: (r: RunRecord) => T | Failed, reasons?: (r: RunRecord) => string[] | null): T | Failed {
  let failed: Failed | null = null;
  const out = locked(first.tree, () => {
    const r = readRecord({ vault, id: first.id });
    const why = pastLimit(r, now) ? [W.pastLimit(r.limitMinutes)] : reasons?.(r) ?? null;
    if (why) {
      endRecord(vault, r.id);
      failed = failure(vault, r, why);
      return null;
    }
    return call(r);
  });
  if (failed || (out as Failed | null)?.status === "failed") dropBranch(vault, first);
  return failed ?? (out as T | Failed);
}

function answerIn(vault: string, r: RunRecord, req: AnswerRequest, now: Date): RunState {
  const refused: Refused[] = [];
  // What this call alone refuses, for the agent: a question or a proposal no run has, a judgement left open.
  const open: Refused[] = [];
  const around: Around[] = [];
  const settled: Candidate[] = [];
  for (const j of req.judgements ?? []) {
    const cand = r.candidates.find((c) => c.id === j.candidate);
    if (!cand) { open.push({ what: String(j.candidate), why: [W.noQuestion(String(j.candidate))] }); continue; }
    const seen = see(r.tree, now);
    const made = judge({ seen, settings: readSettings(r.tree) }, cand, j);
    // A judgement code cannot make into a change leaves the question open, for the model to answer again.
    if ("refused" in made) { open.push({ what: cand.question, why: made.refused }); continue; }
    const close = () => { r.candidates = r.candidates.filter((c) => c.id !== cand.id); };
    if ("settled" in made) {
      close();
      settled.push(cand);
      if (j.uncertain) r.listed.push({ what: W.uncertain(cand.question), about: cand.notes.map((n) => n.id) });
      continue;
    }
    const c = made.change;
    // A change the checks refuse leaves its question open too, for a judgement that adds no problem (VU21).
    if (!c.small) {
      const p = propose(vault, r.tree, r.base, r.written, now, c, seen, `p${r.nextProposal}-${c.key.split(":")[0]}`);
      if ("refused" in p) { open.push({ what: c.what, why: p.refused }); continue; }
      close();
      if ("proposal" in p) { r.nextProposal++; r.proposals.push(p.proposal); }
      continue;
    }
    const waiting = r.proposals.filter((p) => p.read.some((r) => c.writes.some((w) => w.path === r.path)));
    if (waiting.length) { open.push({ what: c.what, why: [W.waitingFor(waiting.map((p) => p.change.what))] }); continue; }
    const moved = movedInVault(vault, r.base, c.writes.map((w) => w.path), r.written);
    if (moved.length) { close(); refused.push({ what: c.what, why: [W.changedDuringRun(moved.map((p) => basename(p)))] }); continue; }
    const done = makeSmall(r.tree, now, c, seen);
    if ("refused" in done) { open.push({ what: c.what, why: done.refused }); continue; }
    close();
    if ("done" in done) r.fixed.push(done.done);
  }
  // Each answer rests on its notes as this call leaves them, so the run's own small fix does not bring a question back.
  if (settled.length) {
    const answers = settled.map((c) => ({ key: c.id, rests: c.notes.map((n) => readText(r.tree, `wiki/${n.id}.md`)!), what: c.question }));
    locked(vault, () => { around.push(commitAround(vault, now)); recordSettled(vault, answers, now, W.settledCommit(answers.length)); });
  }
  for (const a of req.answers ?? []) {
    const p = r.proposals.find((x) => x.id === a.proposal);
    if (!p) { open.push({ what: a.proposal, why: [W.noQuestion(a.proposal)] }); continue; }
    r.proposals = r.proposals.filter((x) => x.id !== p.id);
    if (a.answer === "no") {
      locked(vault, () => { around.push(commitAround(vault, now)); recordSettled(vault, [p.change], now, W.noCommit(p.change.what)); });
      continue;
    }
    const done = locked(vault, () => {
      around.push(commitAround(vault, now));
      const d = approve(vault, r.tree, r.base, r.written, now, p);
      if ("done" in d) catchUp(vault, r, W.caughtUp(p.change.what));
      return d;
    });
    if ("nothing" in done) continue;
    if (!("done" in done)) { refused.push({ what: p.change.what, why: done.refused }); continue; }
    r.stayed.push(done.done);
    // What the approved change left in the vault is no outside change to its notes (VU23).
    for (const w of p.change.writes) {
      const t = readText(vault, w.path);
      r.written[w.path] = t === null ? null : fingerprintOf(t);
    }
    // A question about a note that went has nothing left to ask.
    const gone = new Set(p.change.writes.filter((w) => w.remove).map((w) => w.path));
    r.candidates = r.candidates.filter((c) => !c.notes.some((n) => gone.has(`wiki/${n.id}.md`)));
    // What the vault held when the run started, as a merge left it: the kept note has the other's old problems (VU21).
    const map = p.change.moved ?? {};
    r.findings = r.findings.map((key) => {
      const [kind, ...about] = key.split("\u0000");
      const moved = about.map((x) => map[x] ?? x);
      return [kind, ...(kind === "duplicate" ? moved.sort() : moved)].join("\u0000");
    });
  }
  r.refused.push(...refused);
  writeRecord(vault, r);
  return state(vault, r, [...open, ...refused], around);
}

/**
 * Ends a run: its branch joins the vault only when the joined copy has no problem Vault Check did not find when it
 * started, and then every small fix is in the vault with its own commit (VU09 VU29). A run that fails merges none of
 * its small fixes, says why, and names exactly each approved change that stayed (VU30). Its branch goes either way.
 */
export function endRun(h: RunHandle, req: EndRequest = {}): EndAnswer {
  const vault = realPlace(h.vault);
  const now = req.now ?? new Date();
  const first = readRecord({ vault, id: h.id });
  const out = withRun(vault, first, now, (r): EndAnswer => {
    const around: Around[] = [];
    const zone = zoneOf(vault, settingsOrDefaults(vault));
    const why = holdingBoth(vault, zone, (): string[] | null => {
      try {
        requireReadable(vault);
        requireReadable(r.tree);
        around.push(commitAround(vault, now));
        catchUpZone(zone, r.tree, readSettings(vault).person);
        const joined = joinBranch(vault, r, { message: W.runMessage(r.fixed.length), keepEmpty: false, now });
        if ("clashes" in joined) return [W.clash(joined.clashes)];
        // A session may have named a pending removal since start. Check the joined text and history under the vault lock.
        const eligible = new Set(sweepFixes(r.tree, see(r.tree, now), now, readSettings(r.tree).fileSweepDays, joined.removed).map((c) => c.key));
        const retained = joined.removed.filter((p) => !eligible.has(`sweep:${p}`));
        if (retained.length) {
          writeVault(r.tree, retained.map((p) => ({ path: p, bytes: readFileSync(join(vault, p)) })), "Kept files newly mentioned during Maintenance");
          joined.removed = joined.removed.filter((p) => eligible.has(`sweep:${p}`));
          r.fixed = r.fixed.filter((c) => !retained.some((p) => c.key === `sweep:${p}`));
          joined.findings = check(r.tree, { now }).findings;
          joined.tip = head(r.tree)!;
        }
        const old = new Set(r.findings);
        const added = joined.findings.filter((f) => !old.has(findingKey(f)) && !NOT_A_BREAK.has(f.kind));
        if (added.length) return [W.problems(added.map((f) => f.words))];
        publish(vault, r, joined, { fileRemovals: true });
        return null;
      } catch (e) {
        return [e instanceof CoreError && e.code === "VAULT_UNREADABLE" ? e.message : W.checkUnfinished((e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim())];
      }
    });
    endRecord(vault, r.id);
    if (why) return failure(vault, r, why, around);
    const changes = [...r.fixed, ...r.stayed];
    const listed = [
      ...r.listed,
      ...r.refused.map((x) => ({ what: W.refusedChange(x.what, x.why), about: [] })),
      ...r.proposals.map((p) => ({ what: W.notAnswered(p.change.what), about: p.preview.map((x) => x.path) })),
    ];
    const more = r.more + r.candidates.length;
    return { status: "done", changes, listed, more, text: W.tidied(basename(vault), changes.map((c) => c.what), more), around: around.filter(hasAround) };
  }, () => {
    if (req.modelRefused !== undefined) return [W.modelRefused(req.modelRefused.trim() || "no reason given")];
    // A vault that cannot be read fails with the reason, before its settings are read for the shared folder.
    try { requireReadable(vault); return null; } catch (e) { return [(e as Error).message]; }
  });
  if (out.status === "done") dropBranch(vault, first);
  return out;
}

/** A failed run's answer: none of its small fixes merged, and each approved change that stayed is named (VU30). */
function failure(vault: string, r: RunRecord, reasons: string[], around: Around[] = []): Failed {
  return { status: "failed", reasons, stayed: r.stayed, text: W.failed(basename(vault), reasons.join("; "), r.stayed.map((d) => d.what)), around: around.filter(hasAround) };
}

/** A running reply. The batch and the small previews keep it short enough to read (VU24 VU49). */
const state = (vault: string, r: RunRecord, refused: Refused[], around: Around[]): RunState => ({
  status: "running", run: { vault, id: r.id }, fixed: r.fixed, stayed: r.stayed, candidates: r.candidates, more: r.more,
  proposals: r.proposals.map((p) => ({ id: p.id, what: p.change.what, preview: p.preview })), refused, around: around.filter(hasAround),
});

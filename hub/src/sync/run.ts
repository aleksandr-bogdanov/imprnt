import type { SQL } from "bun";
import { basename, join } from "node:path";
import type { Clock } from "../clock.ts";
import type { TurnDeps } from "../engines/driver.ts";
import { HubError } from "../errors.ts";
import { writeInHome, type Home } from "../home.ts";
import { joinedTo } from "../machines/joined.ts";
import type { Machine } from "../prerequisites.ts";
import type { Runner } from "../runner.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { settleWarnings, type Finding, type Said } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { said as saidOf } from "../text/said.ts";
import { toGeneral } from "../chat/posts.ts";
import { agentMerge, askUndo, besideIt, bothVersions, MERGE_SUBJECT, noteName, readIn, stillTwo } from "./clash.ts";
import { copiesOf, copyName, identity, keyPairs, machineShown, recorded, REMOTE, sharedFolder, there, zoneReference, type Copy, type Identity } from "./copies.ts";
import { syncFiles, type BadFile } from "./files.ts";
import { cloneInto, HUB_EMAIL, holdingVault, openRepo, sameReference, timeLimit, unfinished, unionSource, type Git, type GitOut, type Opened, type Refusal } from "./git.ts";

// One run of one machine's sync over its copies (SY03, decision 2): it checks the copy is the vault it should be, saves
// what agents wrote, takes the other copies' changes by a merge, never a rebase, and sends its own, taking and sending
// again up to Send tries (SY14), at most Longest run on one copy on each (SY17). It never resets, cleans, forces or
// overwrites (SY04): a change it cannot place stays where it is, and the copy fails with a reason from the catalog's one
// list (X05). Two versions of a note go to an agent (SY24); what it cannot merge stays in the note, and the sync stops
// on that copy until the note holds one (SY12 SY13). The zone's copies on one machine run as one round (SY18).

export interface SyncDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  /** This machine's name in the household. */
  machine: string;
  /** Where git and git-annex are: the machine's own PATH. */
  programs: Machine;
  /** Runner shared with this machine's install, backup and repair work. */
  runner?: Runner;
  /** The engine driver's deps, for an agent that merges two versions of a note (SY24); none and a clash stops. */
  turn?: TurnDeps;
  /** Ends the run, as self-repair's stop does, besides each copy's own time limit (SR35). */
  signal?: AbortSignal;
  /** The process that holds the merge agent's job, when it is not the chats' (SR03). */
  holder?: string;
}

export interface CopyResult {
  copy: string;
  state: "ok" | "skipped" | "failed";
  sent: number;
  taken: number;
  reason?: Said;
  /** The notes left holding two versions; none given keeps the ones a run before left. */
  clash?: string[];
  /** The merge commit whose notes the agent did not get to merge, which the next run asks again. */
  redo?: string | null;
  /** The reference's last commit, as this run saw it. */
  head?: string;
  /** Whether the copy holds changes the main machine's copy does not, looked at as the run ends; null when unknown (IH30). */
  unsent?: boolean | null;
  /** The files the files sync left where they are this run; none when it did not get to look (SY21). */
  badFiles?: BadFile[] | null;
}

export interface RunResult { off: boolean; copies: CopyResult[] }

const NAME = /^[^\0]+$/;

/** One run over the copies `only` keeps, every copy when none. */
/** A copy's time limit, ended sooner by the caller's own stop. */
const withStop = (l: { signal: AbortSignal; end: () => void }, signal?: AbortSignal) => (signal ? { ...l, signal: AbortSignal.any([l.signal, signal]) } : l);

export async function syncRun(d: SyncDeps, only?: (c: Copy) => boolean): Promise<RunResult> {
  const s = readSettings(d.home.settings).settings;
  if (s.vaultSync === "off") return { off: true, copies: [] };
  const all = (await copiesOf(d.home, d.sql)).filter((c) => !only || only(c));
  const out: CopyResult[] = [];
  // Each copy has one time limit, from the first work on it, the zone's first clone included, to the look at what it
  // has not sent after its last pass (SY17).
  const limits = new Map<string, { signal: AbortSignal; end: () => void }>();
  const limit = (c: Copy) => limits.get(c.id) ?? limits.set(c.id, withStop(timeLimit(d.clock, s.longestRun), d.signal)).get(c.id)!;
  try {
    for (const c of all.filter((c) => c.kind === "vault")) out.push(await record(d, c, await guarded(c, () => oneCopy(d, c, s, limit(c).signal)), s));
    const zones = all.filter((c) => c.kind === "zone");
    // A first clone that throws leaves each zone copy to fail on its own below.
    if (zones.length && !joinedTo(d.home)) await zoneReferenceFrom(d, zones, limit).catch(() => {});
    // One round: a copy that ran before another sent takes that change in the same run, so every copy holds it (SY18).
    const first: CopyResult[] = [];
    for (const c of zones) first.push(await guarded(c, () => oneCopy(d, c, s, limit(c).signal)));
    const last = first.map((r) => r.sent > 0).lastIndexOf(true);
    for (const [i, c] of zones.entries()) {
      let r = first[i]!;
      // An attachment warning does not invalidate the completed note exchange (SY18 SY21).
      if (i < last && (r.state === "ok" || r.reason?.key === "syncReasonFiles")) {
        const again = await guarded(c, () => oneCopy(d, c, s, limit(c).signal));
        r = { ...again, sent: r.sent + again.sent, taken: r.taken + again.taken };
      }
      out.push(await record(d, c, r, s));
    }
  } finally { for (const l of limits.values()) l.end(); }
  const at = d.clock.now();
  if (out.every((r) => r.state !== "failed")) {
    await d.sql`insert into sync_runs (machine, last_ok_at) values (${d.machine}, ${at}) on conflict (machine) do update set last_ok_at = excluded.last_ok_at`;
  }
  // A run that sent reports it, and the main machine nudges every other machine to take it now (SY22).
  for (const r of out) if (r.sent > 0) await d.sql`insert into sync_sent (machine, copy) values (${d.machine}, ${r.copy})`;
  return { off: false, copies: out };
}

/** A copy's work, whatever goes wrong in it: what throws fails that copy alone, with a reason from the list, and the others go on (SY08). */
async function guarded(c: Copy, work: () => Promise<CopyResult>): Promise<CopyResult> {
  try { return await work(); } catch (e) {
    return { copy: c.id, state: "failed", sent: 0, taken: 0, reason: { key: e instanceof HubError ? "syncReasonSave" : "syncReasonFailed" }, unsent: null };
  }
}

/** The zone's reference on the main machine, made once from its first copy there, which then syncs with it (SY18). */
async function zoneReferenceFrom(d: SyncDeps, zones: Copy[], limit: (c: Copy) => { signal: AbortSignal }): Promise<void> {
  const ref = zoneReference(d.home);
  if (there(ref)) return;
  for (const z of zones) {
    // Only a copy the Hub would go into itself is cloned from, on that copy's time.
    const signal = limit(z).signal;
    if (!there(join(z.path, ".git")) || "refused" in (await openRepo({ home: d.home, programs: d.programs, dir: z.path, remote: z.remote, signal }))) continue;
    await cloneInto({ home: d.home, programs: d.programs, from: z.path, into: ref, args: ["--bare", "--no-hardlinks", "--origin", REMOTE], forget: REMOTE, signal });
    return;
  }
}

/**
 * One copy, its whole work stopped once its time limit passes (SY17): its git, its git-annex and the look at what it
 * has not sent alike. A copy whose time ran out has failed, whatever its work said.
 */
async function oneCopy(d: SyncDeps, c: Copy, s: Settings, signal: AbortSignal): Promise<CopyResult> {
  const base = { copy: c.id, sent: 0, taken: 0 };
  if (c.unread) return { ...base, state: "failed", reason: { key: "syncReasonFailed" }, unsent: null };
  // A copy not made yet is skipped with no failure: the install and self-repair put it there (SY06).
  if (!there(c.path)) return { ...base, state: "skipped" };
  if (!there(join(c.path, ".git"))) return { ...base, state: "failed", reason: { key: "syncReasonNotVault" }, unsent: null };
  const opened = await openRepo({ home: d.home, programs: d.programs, dir: c.path, remote: c.remote, pairs: keyPairs(d.home), signal });
  // Nothing more touches a repository refused, then or later in the run: what it holds is not known (IH30).
  if ("refused" in opened) return { ...base, state: "failed", reason: { key: signal.aborted ? "syncReasonTime" : opened.refused }, unsent: null };
  let r = await copyWork(d, c, s, opened, signal);
  let filesKnownSafe = false;
  if (r.state === "ok") {
    const files = await syncFiles(d.home, d.sql, d.programs, c, s.sendTries, signal, d.clock);
    filesKnownSafe = files.safe;
    r = { ...r, sent: r.sent + files.sent, taken: r.taken + files.taken, badFiles: files.bad };
    if (!filesKnownSafe) r = { ...r, state: "failed", reason: { key: "syncReasonFiles" } };
    // A file only this machine holds that cannot be sent keeps the copy from counting as sent (IH30).
    else if (files.unsent) { r = { ...r, unsent: true }; return signal.aborted ? { ...r, state: "failed", reason: { key: "syncReasonTime" }, unsent: null } : r; }
  }
  r = { ...r, unsent: filesKnownSafe ? await unsentOf(d.home, c, opened.git) : null };
  return signal.aborted ? { ...r, state: "failed", reason: { key: "syncReasonTime" }, unsent: null } : r;
}

/** A failure for a command that failed: the copy's time ran out when it was stopped, else `key`. */
const failure = (r: GitOut, key: Said["key"]): Said["key"] => (r.stopped ? "syncReasonTime" : key);

/** A copy's failed result. */
const failed = (c: Copy, key: Said["key"], more: Partial<CopyResult> = {}): CopyResult => ({ copy: c.id, state: "failed", sent: 0, taken: 0, reason: { key }, ...more });

/** Whether a copy's reference is a path on this machine, the zone's on the main machine, rather than the Board's endpoint. */
const local = (c: Copy) => c.remote !== null && !/^https?:/.test(c.remote);

/**
 * The zone's reference on the main machine, opened and checked like any repository before a copy takes from it or
 * sends to it (SY16 SY07), with its line of changes and first commit; else why not.
 */
async function zoneTarget(d: SyncDeps, signal: AbortSignal): Promise<Identity | Refusal> {
  const ref = await openRepo({ home: d.home, programs: d.programs, dir: zoneReference(d.home), remote: null, bare: true, signal });
  return "refused" in ref ? ref.refused : await identity(d.sql, d.machine, "zone", ref.git);
}

/**
 * A copy other than the reference, checked before anything is taken into it or sent from it (SY07 SY03): its reference
 * named as it should be, on the line of changes the reference is on, and holding the reference's first commit; a zone
 * copy on the main machine with no reference named yet is pointed at it. Null when it holds; else why not.
 */
export async function checkedReference(d: SyncDeps, c: Copy, g: Git, branch: string, signal: AbortSignal): Promise<Said["key"] | null> {
  const url = (await g(["config", "--get", `remote.${REMOTE}.url`])).out.trim();
  const add = !url && c.kind === "zone" && !joinedTo(d.home) && there(c.remote!);
  if (!add && !sameReference(url, c.remote!)) return "syncReasonOther";
  const target = local(c) ? await zoneTarget(d, signal) : null;
  if (typeof target === "string") return target;
  // Asking the endpoint for its lines also has it check and record its reference's identity (serve.ts).
  const advertised = await g(["ls-remote", "--symref", c.remote!, "HEAD"]);
  if (advertised.code !== 0) return failure(advertised, "syncReasonFetch");
  const expected = advertised.out.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1];
  if (!expected) return "syncReasonFetch";
  if (expected !== branch) return "syncReasonLine";
  const known = target ?? await recorded(d.sql, c.kind === "zone" ? "zone" : c.id);
  if (!known) return "syncReasonFetch";
  const roots = await g(["rev-list", "--max-parents=0", "HEAD"]);
  if (roots.code !== 0) return failure(roots, "syncReasonFailed");
  if (!roots.out.split("\n").includes(known.root)) return "syncReasonOther";
  if (add && (await g(["remote", "add", REMOTE, c.remote!])).code !== 0) return "syncReasonFailed";
  return null;
}

async function copyWork(d: SyncDeps, c: Copy, s: Settings, o: Opened, signal: AbortSignal): Promise<CopyResult> {
  const g = o.git;
  const base = { copy: c.id, sent: 0, taken: 0 };
  const head = await g(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = head.out.trim();
  if (head.code !== 0 || !NAME.test(branch)) return failed(c, failure(head, "syncReasonLine"));
  if (unfinished(c.path)) return failed(c, "syncReasonUnfinished");

  // Which vault this is, checked before anything in it is saved, staged or committed, a remote added or anything
  // taken into it: another repository or another line of changes is never changed or sent (SY07 SY03).
  if (c.remote === null) {
    // The main machine's copy is the reference: the same line of changes and the same first commit as it had before.
    const known = await identity(d.sql, d.machine, c.id, g);
    if (typeof known === "string") return failed(c, known);
  } else {
    const refused = await checkedReference(d, c, g, branch, signal);
    if (refused) return failed(c, refused);
  }

  // Notes left with two versions stop this copy until a person or an agent merged them; then it carries on (SY12
  // SY13). Ones the agent did not get to merge are asked again first.
  const kept = (await d.sql`select clash, redo from sync_copies where machine = ${d.machine} and copy = ${c.id}` as { clash: string[]; redo: string | null }[])[0];
  const left = (kept?.clash ?? []).filter((n) => stillTwo(c.path, n));
  if (left.length) {
    const resolved = kept!.redo ? await resolveNotes(d, c, o, left, kept!.redo, signal) : failed(c, "syncTwoVersions", { clash: left, redo: null });
    if (resolved) return resolved;
  }

  // Saved with the vault to itself, so no write of Core's, and no change another machine sends to the main machine,
  // lands between its steps. While another writer holds it, nothing is saved this time: that writer commits its own.
  const saved = await holdingVault(d.home, c.path, false, async () => (await o.check()) ?? await save(d.home, c, g));
  if (typeof saved === "string") return failed(c, saved);
  if (saved === null) return failed(c, signal.aborted ? "syncReasonTime" : "syncReasonSave");
  // The reference sends nothing itself: the commits made in it since the last run are what every other machine takes.
  if (c.remote === null) {
    const now = (await g(["rev-parse", "--verify", "--quiet", "HEAD"])).out.trim();
    const last = (await d.sql`select head from sync_copies where machine = ${d.machine} and copy = ${c.id}` as { head: string | null }[])[0]?.head ?? null;
    const since = !now || now === last ? 0 : last && (await g(["merge-base", "--is-ancestor", last, now])).code === 0 ? await count(g, `${last}..${now}`) : 1;
    if (since === null) return failed(c, "syncReasonFailed");
    return { ...base, state: "ok", sent: since, head: now };
  }
  return await send(d, c, s, o, branch, signal);
}

/**
 * Takes the reference's changes and sends this copy's own, taking and sending again while another machine sent first,
 * up to Send tries (SY14). The copy is checked again before each merge and each send, and so is the zone's reference
 * on the main machine, which is sent to by its path (SY16).
 */
export async function send(d: SyncDeps, c: Copy, s: Settings, o: Opened, branch: string, signal: AbortSignal): Promise<CopyResult> {
  const g = o.git;
  const theirs = `refs/remotes/${REMOTE}/${branch}`;
  let sent = 0;
  let taken = 0;
  for (let i = 0; i < s.sendTries; i++) {
    const target = local(c) ? await zoneTarget(d, signal) : null;
    if (typeof target === "string") return failed(c, target, { taken });
    const fetched = await fetchFrom(g, c, branch);
    if (fetched.code !== 0) return failed(c, failure(fetched, "syncReasonFetch"), { taken });
    const behind = await count(g, `HEAD..${theirs}`);
    if (behind === null) return failed(c, "syncReasonFailed", { taken });
    if (behind > 0) {
      const merged = await mergeIn(d, c, o, theirs, signal);
      if (merged) return { ...merged, taken: merged.state === "failed" ? taken + behind : taken, sent };
      taken += behind;
    }
    const ahead = await count(g, `${theirs}..HEAD`);
    if (ahead === null) return failed(c, "syncReasonFailed", { taken });
    if (ahead === 0) return { copy: c.id, state: "ok", sent, taken };
    const again = (await o.check()) ?? (local(c) ? await zoneTarget(d, signal) : null);
    if (typeof again === "string") return failed(c, again, { taken });
    const merges = await agentMerges(g, `${theirs}..HEAD`);
    if (merges === null) return failed(c, "syncReasonFailed", { taken });
    const pushed = await g(["push", "--porcelain", "--quiet", c.remote!, `HEAD:refs/heads/${branch}`]);
    if (pushed.code === 0) {
      // Each agent's merge sent is now on the main machine, where its Undo reverts it, and only now is it offered (SY24).
      for (const m of merges) await askUndo(d, c, m.notes, m.commit);
      return { copy: c.id, state: "ok", sent: sent + ahead, taken };
    }
    if (pushed.stopped) return failed(c, "syncReasonTime", { taken });
    const said = pushed.out + pushed.err;
    // The main machine's copy holds changes it has not saved, or a file it keeps out where this change goes: its own
    // run saves them, and this one sends again next time (git-receive-pack refuses an update of a checked-out line
    // whose work tree is not clean, receive.denyCurrentBranch). The endpoint answers 409 for such a file as it does for
    // another machine's change landing first; this machine tells the two apart by finding nothing new to take.
    if (/\[remote rejected\] \((working directory has (un)?staged changes|up-to-date check failed)/i.test(said) || (/HTTP 409/.test(said) && await nothingNew(g, c, branch))) {
      if (joinedTo(d.home)) await d.sql`insert into sync_requests (machine, copy) select machine, ${c.kind === "zone" ? "zone" : c.id} from machines where kind = 'main'`;
      return failed(c, "syncReasonMainBusy", { taken });
    }
    // Another machine sent first, seen before sending, or by the main machine's endpoint, which answers 409 then: take its
    // change and send again (SY14; git-push, OUTPUT).
    if (/\[(remote )?rejected\]|HTTP 409/.test(said)) continue;
    return failed(c, "syncReasonSend", { taken });
  }
  return failed(c, "syncReasonKeptSending", { taken });
}

/** The reference's line of changes into this copy's own record of it, never into the copy's own line. */
export const fetchFrom = (g: Git, c: Copy, branch: string) => g(["fetch", "--quiet", "--no-tags", c.remote!, `+refs/heads/${branch}:refs/remotes/${REMOTE}/${branch}`]);

/** Whether the reference holds nothing this copy has not taken, looked at again now. */
async function nothingNew(g: Git, c: Copy, branch: string): Promise<boolean> {
  return (await fetchFrom(g, c, branch)).code === 0 && (await count(g, `HEAD..refs/remotes/${REMOTE}/${branch}`)) === 0;
}

/** The agents' merges the Hub committed in a range, each its commit and the notes it changed; null when git could not say. */
async function agentMerges(g: Git, range: string): Promise<{ commit: string; notes: string[] }[] | null> {
  const listed = await g(["log", "-z", "--no-merges", "--format=%H%x01%ae%x01%s", range]);
  if (listed.code !== 0) return null;
  const out: { commit: string; notes: string[] }[] = [];
  for (const e of listed.out.split("\0").filter(Boolean).reverse()) {
    const [commit, email, subject] = e.split("\x01");
    if (email !== HUB_EMAIL || !subject?.startsWith(MERGE_SUBJECT)) continue;
    const notes = await g(["diff-tree", "-r", "-z", "--no-commit-id", "--name-only", "--no-renames", commit!]);
    if (notes.code !== 0) return null;
    out.push({ commit: commit!, notes: notes.out.split("\0").filter(Boolean) });
  }
  return out;
}

/** How many commits a range holds; null when git could not say. */
async function count(g: Git, range: string): Promise<number | null> {
  const r = await g(["rev-list", "--count", range]);
  return r.code === 0 && /^\d+\s*$/.test(r.out) ? Number(r.out) : null;
}

/**
 * What a copy's own commits leave out: the shared folder inside a vault, a repository of its own, and the files
 * git-annex keeps (SZ06 SY21). A folder the copy's own ignore list leaves out already is not named again, since git
 * refuses an add that names an ignored path.
 */
export async function leftOut(home: Home, c: Copy, g: Git): Promise<string[]> {
  const shared = c.kind === "vault" ? sharedFolder(home, c.path) : null;
  const out: string[] = [];
  for (const f of [c.kind === "zone" ? "_files" : "files", ...(shared ? [shared] : [])]) {
    if (there(join(c.path, f)) && (await g(["check-ignore", "--quiet", "--", f])).code !== 0) out.push(`:(exclude)${f}`);
  }
  return out;
}

/**
 * Saves what agents wrote and nothing else: every change in the copy is one commit, the shared folder inside a vault
 * left out, since it is a repository of its own (SZ06). True when it committed, false when nothing changed, null when
 * the save failed.
 */
async function save(home: Home, c: Copy, g: Git): Promise<boolean | null> {
  const added = await g(["add", "--all", "--", ".", ...(await leftOut(home, c, g))]);
  if (added.code !== 0) return null;
  const staged = await g(["diff", "--cached", "--quiet", "--no-ext-diff"]);
  if (staged.code === 0) return false;
  if (staged.code !== 1) return null;
  const made = await g(["commit", "--quiet", "--no-verify", "-m", "Saved the notes agents wrote"]);
  return made.code === 0 ? true : null;
}

/**
 * What agents wrote in a copy saved as a run saves it, with the vault to itself (SY04 BK37): true when it committed,
 * false when nothing changed, null when the save failed, the copy was refused, or another writer holds the vault.
 */
export async function saveWork(home: Home, c: Copy, o: Opened): Promise<boolean | null> {
  const saved = await holdingVault(home, c.path, null, async () => (await o.check()) ?? await save(home, c, o.git));
  return typeof saved === "string" ? null : saved;
}

/**
 * Commits that `theirs` names, taken into a copy as a run takes the reference's (BK37 SY04): what agents wrote there
 * saved first, then a merge with the vault to itself, both versions of a note kept for the agent, never a reset; a
 * merge that leaves notes to settle is recorded as a run records it, and the sync carries on from there. True once
 * the commits are in the copy's history.
 */
export async function takeIn(d: SyncDeps, c: Copy, o: Opened, theirs: string, signal: AbortSignal): Promise<boolean> {
  if ((await saveWork(d.home, c, o)) === null) return false;
  const r = await mergeIn(d, c, o, theirs, signal);
  if (r) await record(d, c, r, readSettings(d.home.settings).settings);
  return r === null || !!r.clash?.length;
}

/** Whether a blob is text: no NUL in its first 8000 bytes, as git itself decides (xdiff-interface.c, buffer_is_binary). */
const isText = (raw: Uint8Array) => !raw.subarray(0, 8000).includes(0);

/**
 * Takes the other side by a merge with the vault to itself, from the merge until both versions of every conflict are
 * kept and committed, so no write lands between its steps (SY04). The strategy is named, an ignored file is never
 * overwritten (git-merge, "--no-overwrite-ignore"), which git's merge itself leaves to a fast-forward, so a merge that
 * would write where an ignored file is does not start, and the index, tag list and review list are merged by git's
 * union driver above any attribute of the repository's (SY11). Each conflict is sorted by its index stages before
 * anything is staged (git-ls-files, --unmerged): a note whose two versions are both text is left holding both, whole,
 * for the agent; anything else, such as a binary file or a file one side deleted, keeps this side's version where it is
 * and the other side's beside it, a deletion there as a file that says so, and the sync stops there until a person or
 * an agent keeps one (SY04 SY12 SY13). The agent is asked once the vault is free again.
 * Null when the merge is done; else the result: failed, or skipped while another writer holds the vault.
 */
async function mergeIn(d: SyncDeps, c: Copy, o: Opened, theirs: string, signal: AbortSignal): Promise<CopyResult | null> {
  const done = await holdingVault(d.home, c.path, null, () => mergeHeld(d, c, o, theirs));
  return await afterMerge(d, c, o, done, signal);
}

/** The merge of `mergeIn`, with the vault held by the caller; a clash settled by `resolve` when one is given (see `settleStages`). */
export async function mergeHeld(d: SyncDeps, c: Copy, o: Opened, theirs: string, resolve?: Resolve): Promise<CopyResult | Settled> {
  const g = o.git;
  const refused = await o.check();
  if (refused) return failed(c, refused);
  const attributes = await unionSource(d.home, g);
  if (!attributes) return failed(c, "syncReasonFailed");
  const changed = await g(["diff", "--name-only", "-z", "--no-renames", `HEAD...${theirs}`]);
  const ignored = await g(["ls-files", "-z", "--others", "--ignored", "--exclude-standard"]);
  if (changed.code !== 0 || ignored.code !== 0) return failed(c, failure(changed.code ? changed : ignored, "syncReasonFailed"));
  const coming = new Set(changed.out.split("\0"));
  if (ignored.out.split("\0").some((p) => p && coming.has(p))) return failed(c, "syncReasonInTheWay");
  const r = await g([`--attr-source=${attributes}`, "merge", "--no-edit", "--no-stat", "--quiet", "--ff", "--no-squash", "--no-autostash",
    "--no-verify-signatures", "--no-overwrite-ignore", "--strategy=ort", theirs]);
  if (r.code === 0) return { merge: "", notes: [], kept: [] };
  return await settleStages(d, c, o, r, resolve);
}

/**
 * A clash's one merged text, from its two versions as the stages hold them, each its blob and its text; null when it
 * has none yet, and nothing of the clash is then written or committed.
 */
export type Resolve = (path: string, ours: { sha: string; text: string }, theirs: { sha: string; text: string }) => string | null;

/**
 * The conflicts of a merge in progress, with the vault held by the caller, settled as the sync settles them (see
 * `mergeIn`) and committed as the merge: a merge self-repair found unfinished in a broken copy too (SR35).
 */
export async function settleStages(d: SyncDeps, c: Copy, o: Opened, r: GitOut = { err: "", code: 1, out: "", stopped: false, raw: new Uint8Array() }, resolve?: Resolve): Promise<CopyResult | Settled> {
  const g = o.git;
  {
    const stages = new Map<string, Partial<Record<"2" | "3", { mode: string; sha: string }>>>();
    for (const e of (await g(["ls-files", "--unmerged", "-z"])).out.split("\0")) {
      const m = e.match(/^(\d+) ([0-9a-f]+) ([123])\t([\s\S]+)$/);
      if (!m) continue;
      const st = stages.get(m[4]!) ?? {};
      if (m[3] !== "1") st[m[3] as "2" | "3"] = { mode: m[1]!, sha: m[2]! };
      stages.set(m[4]!, st);
    }
    // A merge git refused before it began, such as one of two unrelated histories, changed nothing here (SY07).
    if (!stages.size) return failed(c, /unrelated histories/.test(r.err) ? "syncReasonOther" : failure(r, "syncReasonFailed"));
    const regular = (x?: { mode: string }) => !!x && /^100(644|755)$/.test(x.mode);
    const notes: string[] = [];
    const kept: string[] = [];
    const sides: Record<string, { ours: string; theirs: string }> = {};
    // With a resolver, every clash is a note it merges, or nothing at all is written: no commit ever holds both versions
    // or a file kept beside, and the caller leaves the copy as it was (SR35).
    const texts = new Map<string, string>();
    for (const [path, st] of stages) {
      if (!resolve) break;
      const ours = st["2"] ? await g(["cat-file", "blob", st["2"].sha]) : null;
      const other = st["3"] ? await g(["cat-file", "blob", st["3"].sha]) : null;
      if (!(regular(st["2"]) && regular(st["3"]) && ours && other && isText(ours.raw) && isText(other.raw))) return failed(c, "syncTwoVersions");
      const text = resolve(path, { sha: st["2"]!.sha, text: ours.out }, { sha: st["3"]!.sha, text: other.out });
      if (text !== null) texts.set(path, text);
    }
    if (resolve && texts.size < stages.size) return failed(c, "syncTwoVersions");
    for (const [path, st] of stages) {
      const ours = st["2"] ? await g(["cat-file", "blob", st["2"].sha]) : null;
      const other = st["3"] && st["3"].mode !== "160000" ? await g(["cat-file", "blob", st["3"].sha]) : null;
      if (texts.has(path)) {
        writeInHome(d.home, join(c.path, path), texts.get(path)!);
        notes.push(path);
      } else if (regular(st["2"]) && regular(st["3"]) && ours && other && isText(ours.raw) && isText(other.raw)) {
        writeInHome(d.home, join(c.path, path), bothVersions(ours.out, other.out));
        notes.push(path);
        sides[path] = { ours: st["2"]!.sha, theirs: st["3"]!.sha };
      } else if (other) kept.push(besideIt(d.home, c.path, path, other.raw));
      else kept.push(st["3"] ? path : besideIt(d.home, c.path, path, new TextEncoder().encode(line("syncDeletedThere") + "\n")));
    }
    const beside = kept.filter((k) => !stages.has(k));
    if ((await g(["add", "--all", "--", ...stages.keys(), ...beside])).code !== 0 || (await g(["commit", "--quiet", "--no-verify", "--no-edit"])).code !== 0) return failed(c, "syncReasonFailed");
    const merge = await g(["rev-parse", "HEAD"]);
    return merge.code === 0 ? { merge: merge.out.trim(), notes, kept, sides } : failed(c, "syncReasonFailed");
  }
}

/**
 * Conflicts settled and committed: the commit, the notes left holding both versions with each one's two sides as the
 * stages held them, and the files kept beside them.
 */
export interface Settled { merge: string; notes: string[]; kept: string[]; sides?: Record<string, { ours: string; theirs: string }> }

/** What follows a merge with its conflicts settled: each note left holding both versions to the merge agent (SY24). */
export async function afterMerge(d: SyncDeps, c: Copy, o: Opened, done: CopyResult | Settled | null, signal: AbortSignal): Promise<CopyResult | null> {
  if (done === null) return { copy: c.id, state: "skipped", sent: 0, taken: 0 };
  if ("state" in done) return done;
  const unresolved = done.notes.length ? await resolveNotes(d, c, o, done.notes, done.merge, signal, done.sides) : null;
  if (!done.kept.length) return unresolved;
  return failed(c, "syncTwoVersions", { clash: [...done.kept, ...(unresolved?.clash ?? [])], redo: unresolved?.redo ?? null });
}

/**
 * Has an agent merge each note the merge commit `merge` left holding both versions, from that commit's two sides, and
 * commits the merges code accepts with the vault to itself, only while the copy is still one the Hub goes into and
 * HEAD and each note are still exactly as the merge was made from: a change written meanwhile is never overwritten
 * (SY04 SY24). Its Undo is offered once the commit is sent (`send`). A note changed since the merge is left to whoever
 * changes it. Null when every note is merged; else the failed result, which names the notes left and, when the agent
 * did not get to merge some, the merge commit the next run asks again with. `sides` are each note's two versions as a
 * pick's, a revert's or a rebase's stages held them, which no parent of its commit holds; a merge's are its parents'.
 */
async function resolveNotes(d: SyncDeps, c: Copy, o: Opened, notes: string[], merge: string, signal: AbortSignal, sides?: Settled["sides"]): Promise<CopyResult | null> {
  const g = o.git;
  const head = (await g(["rev-parse", "HEAD"])).out.trim();
  const merged = new Map<string, { text: string; was: string }>();
  const cannot: string[] = [];
  const later: string[] = [];
  for (const n of notes) {
    const [was, ours, theirs] = await Promise.all([`${merge}:${n}`, sides?.[n]?.ours ?? `${merge}^1:${n}`, sides?.[n]?.theirs ?? `${merge}^2:${n}`].map((x) => g(["cat-file", "blob", x])));
    if (was!.code !== 0 || ours!.code !== 0 || theirs!.code !== 0 || readIn(c.path, n) !== was!.out) { cannot.push(n); continue; }
    const text = await agentMerge(d, c, n, ours!.out, theirs!.out, signal);
    if (text === "later") later.push(n);
    else if (text === "cannot") cannot.push(n);
    else merged.set(n, { text, was: was!.out });
  }
  if (merged.size) {
    const paths = [...merged.keys()];
    const committed = await holdingVault(d.home, c.path, false, async () => {
      if (await o.check()) return false;
      if ((await g(["rev-parse", "HEAD"])).out.trim() !== head) return false;
      if ([...merged].some(([n, m]) => readIn(c.path, n) !== m.was)) return false;
      const status = await g(["status", "--porcelain", "--", ...paths]);
      if (status.code !== 0 || status.out.trim()) return false;
      for (const [n, m] of merged) writeInHome(d.home, join(c.path, n), m.text);
      if ((await g(["add", "--", ...paths])).code !== 0) return false;
      return (await g(["commit", "--quiet", "--no-verify", "-m", `${MERGE_SUBJECT}${paths.map((n) => noteName(c.path, n)).join(", ")}`, "--", ...paths])).code === 0;
    });
    if (!committed) later.push(...paths);
  }
  if (!cannot.length && !later.length) return null;
  return failed(c, "syncTwoVersions", { clash: [...cannot, ...later], redo: later.length ? merge : null });
}

const WHY = { name: "syncFileName", link: "syncFileLink", unreadable: "syncFileUnreadable", unwritable: "syncFileUnwritable", missing: "syncFileMissing", damaged: "syncFileDamaged" } as const;

/** Whether a copy holds changes the main machine's copy does not: commits not sent, or changes not saved; null when unknown (IH30). */
async function unsentOf(home: Home, c: Copy, g: Git): Promise<boolean | null> {
  if (c.remote === null) return false;
  const status = await g(["status", "--porcelain", "--", ".", ...(await leftOut(home, c, g))]);
  if (status.code !== 0) return null;
  if (status.out.trim()) return true;
  const branch = await g(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (branch.code !== 0) return null;
  const theirs = `refs/remotes/${REMOTE}/${branch.out.trim()}`;
  const n = await count(g, (await g(["rev-parse", "--verify", "--quiet", theirs])).code === 0 ? `${theirs}..HEAD` : "HEAD");
  return n === null ? null : n > 0;
}

/**
 * Keeps the copy's result in the store and on the Board: one warning per failed copy, naming the vault and the machine
 * as people call them, gone once a run works (SY08); once a copy has failed for Notice after, one line to the General of
 * the person whose copy it is, the zone's copy in a person's vault included, and no other until a run worked (SY15
 * X35), said in the transaction that marks it said. The notes left with two versions are kept through any other
 * failure, and cleared only by a run that found them merged (SY13).
 */
async function record(d: SyncDeps, c: Copy, r: CopyResult, s: Settings): Promise<CopyResult> {
  if (r.state === "skipped") return r;
  const at = d.clock.now();
  const name = await copyName(d.sql, c.id);
  const machine = await machineShown(d.sql, d.machine);
  // The files left where they are, one warning per copy naming each, kept to what the last look saw (SY21 SY08).
  if (r.badFiles) await settleWarnings(d.sql, d.machine, ["sync-files"], r.badFiles.length ? [{
    kind: "sync-files", subject: c.id, what: { key: "syncFilesWhat", slots: { vault: name, machine } }, todo: { key: "syncFilesTodo" },
    facts: r.badFiles.map((b) => ({ key: "syncFileFact", slots: { file: b.file ? basename(b.file) : name, why: { key: WHY[b.why] } } })),
  }] : [], at, c.id);
  if (r.state === "ok") {
    await d.sql`insert into sync_copies (machine, copy, ok, last_ok_at, head) values (${d.machine}, ${c.id}, true, ${at}, ${r.head ?? null})
                on conflict (machine, copy) do update set ok = true, reason = null, failing_since = null, last_ok_at = excluded.last_ok_at,
                  told = false, clash = '{}', redo = null, head = coalesce(excluded.head, sync_copies.head)`;
    await settleWarnings(d.sql, d.machine, ["sync-failed"], [], at, c.id);
    return r;
  }
  const keep = r.clash === undefined;
  const two = r.reason?.key === "syncTwoVersions";
  const notes = (r.clash ?? []).map((n) => noteName(c.path, n)).join(", ");
  const reason: Said = two ? { key: "syncTwoVersions", slots: { vault: name, notes } } : r.reason ?? { key: "syncReasonFailed" };
  // The main vault reports its note commits as sent even when its files fail (SY23).
  const rows = await d.sql`insert into sync_copies (machine, copy, ok, reason, failing_since, clash, redo, head) values (${d.machine}, ${c.id}, false, ${reason}, ${at}, ${d.sql.array(r.clash ?? [], "text")}, ${r.redo ?? null}, ${r.head || null})
                           on conflict (machine, copy) do update set ok = false, reason = excluded.reason, failing_since = coalesce(sync_copies.failing_since, excluded.failing_since),
                             head = coalesce(excluded.head, sync_copies.head),
                             clash = case when ${keep} then sync_copies.clash else excluded.clash end, redo = case when ${keep} then sync_copies.redo else excluded.redo end
                           returning failing_since` as { failing_since: Date }[];
  const f: Finding = two
    ? { kind: "sync-failed", subject: c.id, what: { key: "syncTwoVersions", slots: { vault: name, notes } }, todo: { key: "syncTwoVersionsTodo", slots: { machine, notes, vault: name } }, facts: [] }
    : { kind: "sync-failed", subject: c.id, what: { key: "syncFailedWhat", slots: { vault: name, machine } }, todo: { key: "syncFailedTodo", slots: { reason } }, facts: [] };
  await settleWarnings(d.sql, d.machine, ["sync-failed"], [f], at, c.id);
  const minutes = Math.floor((at.getTime() - new Date(rows[0]!.failing_since).getTime()) / 60_000);
  if (minutes >= s.noticeAfter) {
    await d.sql.begin(async (tx) => {
      const mine = await tx`update sync_copies set told = true where machine = ${d.machine} and copy = ${c.id} and not told returning copy`;
      if (mine.length) await toGeneral(tx, {}, c.person, "lineSyncFailing", { vault: said(name), machine, minutes, reason: said(reason) }, at);
    });
  }
  return { ...r, reason };
}

/** A stored line as its words. */
export const said = (s: Said): string => saidOf(s);


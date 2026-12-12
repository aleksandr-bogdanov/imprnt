import { serviceBun } from "../service-bun.ts";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ask } from "../chat/questions.ts";
import { entryChat } from "../chat/posts.ts";
import { linkFree, writeInHome } from "../home.ts";
import { joinedTo } from "../machines/joined.ts";
import { agentMerge } from "../sync/clash.ts";
import { copiesOf, keyPairs, machineShown, REMOTE, sharedFolder, vaultPath, type Copy } from "../sync/copies.ts";
import { holdingVault, openRepo, unfinished, type Opened } from "../sync/git.ts";
import { checkedReference, fetchFrom, leftOut, mergeHeld, settleStages, type CopyResult, type Resolve, type Settled, type SyncDeps } from "../sync/run.ts";
import { CORE_MS, runCore } from "../zone/core.ts";
import { checkAndHold, problemWords } from "../zone/turn-line.ts";
import type { Finding } from "../store/store.ts";
import "../zone/share.ts";
import { line } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import { brokenCopy, copyWords, type ObserveDeps, type Observer } from "./observe.ts";
import type { Tried } from "./repair.ts";

// The two repairs of a vault copy that go further than creating one (SR35 SR10): a broken copy that diverged is
// merged both ways, and Core's own part of the Vault Rules is restored by Core's own repair.

/**
 * The repositories inside a copy that are not its own, each synced under its own lock: the files git-annex keeps, and a
 * vault's shared folder. A snapshot leaves them out, and putting a copy back never touches them.
 */
function nested(d: ObserveDeps, c: Copy): string[] {
  const shared = c.kind === "vault" ? sharedFolder(d.home, c.path) : null;
  return [join(c.path, c.kind === "zone" ? "_files" : "files"), ...(shared ? [join(c.path, shared)] : [])];
}

/**
 * A copy's snapshot, inside the Hub's home and never inside the copy, made under the vault's lock: every folder on its
 * way checked for links, and its own folder made new, so nothing is ever written through a link or over another (X42).
 * Null when it could not be made safely.
 */
function snapshotOf(d: ObserveDeps, c: Copy, skip: string[]): string | null {
  const dir = join(d.home.root, "repair", "snapshots");
  for (const p of [join(d.home.root, "repair"), dir]) {
    const at = linkFree(d.home.root, p);
    if (at === "refused") return null;
    if (at === "absent") mkdirSync(p, { mode: 0o700 });
  }
  const snapshot = join(dir, `${c.id.replace(":", "-")}-${d.clock.now().getTime()}`);
  try { mkdirSync(snapshot, { mode: 0o700 }); } catch { return null; }
  cpSync(c.path, snapshot, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, filter: (src) => !skip.includes(src) });
  return snapshot;
}

/**
 * Puts a copy back exactly as its snapshot holds it, with the vault still held by the repair that changed it (SR35):
 * everything of the copy's own goes and comes back from the snapshot; the repositories inside it, never in the snapshot,
 * stay as they are. The snapshot, now the same as the copy, goes.
 */
function putBack(path: string, snapshot: string, skip: string[]): void {
  const clear = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (skip.includes(p)) continue;
      if (skip.some((k) => k.startsWith(p + "/")) && lstatSync(p).isDirectory()) clear(p);
      else rmSync(p, { recursive: true, force: true });
    }
  };
  clear(path);
  cpSync(snapshot, path, { recursive: true, verbatimSymlinks: true, force: true });
  rmSync(snapshot, { recursive: true, force: true });
}

/**
 * Ends the unfinished git operation in a copy without throwing anything away (SY04), with the vault held and HEAD on
 * no branch, so nothing of it is published. Its clashes, a merge's, a pick's, a revert's or a rebase's, are settled
 * by `resolve` from the two sides the operation's own stages hold (SY24): a merge is committed; a pick or a revert
 * ended with git's own --quit, which leaves the index and the files as they are; a rebase with a clash carried on to
 * its end, each clash on its way settled the same way, and one with none left saved where it stands and merged with
 * the branch it came from. No reset, no delete. The notes its clashes held; false when it could not be ended.
 */
async function endOperation(d: ObserveDeps, c: Copy, o: Opened, rebase: string | undefined, from: string, resolve: Resolve): Promise<false | string[]> {
  const g = o.git;
  const git = join(c.path, ".git");
  const clashes = async () => (await g(["diff", "--name-only", "--diff-filter=U"])).out.trim() !== "";
  const unmerged = await clashes();
  const merging = existsSync(join(git, "MERGE_HEAD"));
  const picking = existsSync(join(git, "CHERRY_PICK_HEAD")) || existsSync(join(git, "sequencer"));
  const reverting = existsSync(join(git, "REVERT_HEAD"));
  if (unmerged && !merging && !picking && !reverting && !rebase) return false;
  const notes: string[] = [];
  const took = (s: CopyResult | Settled): boolean => {
    if ("state" in s || s.kept.length) return false;
    notes.push(...s.notes.filter((n) => !notes.includes(n)));
    return true;
  };
  const settle = async () => took(await settleStages(syncDeps(d), c, o, undefined, resolve));
  if (merging) {
    if (!unmerged) return (await g(["commit", "--no-edit", "--no-verify"])).code === 0 ? notes : false;
    return (await settle()) ? notes : false;
  }
  if (unmerged && !rebase && !(await settle())) return false;
  if (picking) return (await g(["cherry-pick", "--quit"])).code === 0 ? notes : false;
  if (reverting) return (await g(["revert", "--quit"])).code === 0 ? notes : false;
  const rebasing = () => ["rebase-merge", "rebase-apply"].some((f) => existsSync(join(git, f)));
  if (rebase && unmerged) {
    // Carried on to its end, as the person who started it meant: each stop on a clash settled and committed, then on.
    for (let i = 0; i < 100 && rebasing(); i++) {
      if ((await clashes()) && !(await settle())) return false;
      if ((await g(["-c", "core.editor=true", "rebase", "--continue"])).code !== 0 && !(await clashes())) return false;
    }
    return rebasing() ? false : notes;
  }
  if (rebase) {
    if ((await g(["rebase", "--quit"])).code !== 0) return false;
    if ((await g(["add", "-A"])).code !== 0) return false;
    if ((await g(["diff", "--cached", "--quiet"])).code !== 0 && (await g(["commit", "--no-verify", "-m", "Saved where an unfinished rebase stood"])).code !== 0) return false;
    return took(await mergeHeld(syncDeps(d), c, o, from, resolve)) ? notes : false;
  }
  return !unfinished(c.path) ? notes : false;
}

/** A conflict marker line, its label left out: git names the sides, a rebuild names them its own way. */
const unlabelled = (text: string) => text.replace(/^(<{7}|>{7}|={7}|\|{7})(?: .*)?$/gm, "$1");

/**
 * Whether a conflicted file is exactly as git left it: its three versions merged again as git merges them, with
 * conflict markers, equal to the file but for the markers' labels. A file anyone changed since, a hunk settled by hand
 * or a line added, is not, and is left to that person with its warning (SY04); so is one with no common version.
 */
async function asGitLeftIt(g: Opened["git"], dir: string, path: string): Promise<boolean> {
  if (linkFree(dir, join(dir, path), "file") !== "ok") return false;
  const now = unlabelled(readFileSync(join(dir, path), "utf8"));
  // Both sides added it: git merged them over the empty blob, which every repository has.
  const base = (await g(["cat-file", "-e", `:1:${path}`])).code === 0 ? `:1:${path}` : "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
  // In each style git writes a conflict in, as the person's own git may have been set to (git-config, merge.conflictStyle).
  for (const style of [[], ["--diff3"], ["--zdiff3"]]) {
    const again = await g(["merge-file", "-p", ...style, "--object-id", `:2:${path}`, base, `:3:${path}`]);
    // merge-file exits with the number of conflicts; above 127, as 255, it failed.
    if (again.code >= 0 && again.code <= 127 && unlabelled(again.out) === now) return true;
  }
  return false;
}

const syncDeps = (d: ObserveDeps): SyncDeps => ({ home: d.home, sql: d.sql, clock: d.clock, machine: d.machine, programs: d.programs, ...(d.turn ? { turn: d.turn } : {}), ...(d.runner ? { runner: d.runner } : {}),
  ...(d.signal ? { signal: d.signal } : {}), ...(d.holder ? { holder: d.holder } : {}) });

/**
 * A vault or zone copy that is broken, an unfinished git operation left in it, and holds changes the others lack
 * (SR35): snapshotted, the operation ended, merged with the other copies' changes, each clash on the same lines merged
 * by the merge agent with its own checks that nothing is lost (SY24), and published as one commit, whose line with
 * Undo goes to the person, or every person for the zone.
 */
export const divergedObserver: Observer = {
  kinds: ["copy-diverged"],
  async look(d) {
    const machine = await machineShown(d.sql, d.machine);
    const out = [];
    for (const c of await copiesOf(d.home, d.sql)) {
      // The main machine's own copy too, which the others take from (SR35).
      if (c.unread || !brokenCopy(c.path)) continue;
      const name = await copyWords(d.sql, c.kind, c.person);
      out.push({
        kind: "copy-diverged", part: c.id, permission: "vaultSync" as const, partName: name,
        problem: { key: "problemDiverged" as const, slots: { vault: name, machine } },
        repair: { key: "repairMergeCopy" as const, slots: { vault: name } },
        run: () => mergeBothWays(d, c, said(name), machine),
      });
    }
    return out;
  },
};

/**
 * What one go at the repair came to: published as its commit, the clashes the agent has yet to merge, or failed: false
 * when the operation could not be ended, "merge" when a step after it failed.
 */
type Go = { commit: string; from: string } | { need: { path: string; key: string; ours: string; theirs: string }[] } | false | "merge";

/**
 * The repair of a diverged copy, prepared whole with the vault held and HEAD on no branch, so nothing is published
 * before it is all done (SR35): the operation ended and the other copies' changes merged, each clash merged by the
 * agent before anything holding it is committed; then one commit, its first parent the copy's line as it was and its
 * second the other copies' line as this machine took it, which Undo takes back to (sync/clash.ts); then sent, and only
 * then the copy's line moved to it. Any step that fails, throws or is stopped puts the copy back exactly as the
 * snapshot holds it, with the vault still held, and the warning stays. The merge agent runs between goes, with the
 * copy as it was and the vault free: a go that meets a clash it has no merge for yet puts the copy back, the agent
 * merges it, and the next go uses that merge.
 */
async function mergeBothWays(d: ObserveDeps, c: Copy, name: string, machine: string): Promise<Tried> {
  const fail: Tried = { ok: false, cause: { key: "repairCauseUnfinished" } };
  const merge: Tried = { ok: false, cause: { key: "repairCauseMerge" } };
  if (linkFree(d.home.root, c.path) !== "ok") return fail;
  const signal = d.signal ?? AbortSignal.timeout(30 * 60_000);
  const sync = syncDeps(d);
  const opened = await openRepo({ home: d.home, programs: d.programs, dir: c.path, remote: c.remote, pairs: keyPairs(d.home), signal });
  if ("refused" in opened) return fail;
  const g = opened.git;
  const git = join(c.path, ".git");
  const rebase = ["rebase-merge", "rebase-apply"].find((f) => existsSync(join(git, f)));
  // The line the copy is on: a rebase's own record of it, since HEAD is on none while it runs.
  const named = rebase ? join(git, rebase, "head-name") : null;
  const branch = named ? (linkFree(c.path, named, "file") === "ok" ? readFileSync(named, "utf8").trim().match(/^refs\/heads\/(.+)$/)?.[1] ?? null : null)
    : (await g(["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim() || null;
  if (!branch) return fail;
  const merged = new Map<string, string>();
  const keyOf = (ours: { sha: string }, other: { sha: string }) => `${ours.sha}:${other.sha}`;
  for (let i = 0; i < 20; i++) {
    if (signal.aborted) return fail;
    const go = await holdingVault<Go | "busy">(d.home, c.path, "busy", async () => {
      // A clash a person already began to settle by hand is left as it is, untouched: no snapshot and nothing put back.
      // Their edits are theirs (SY04).
      const unmerged = (await g(["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
      for (const f of unmerged) if (!(await asGitLeftIt(g, c.path, f))) return false;
      const skip = nested(d, c);
      const snapshot = snapshotOf(d, c, skip);
      if (!snapshot) return false;
      try {
        const go = await prepare(d, c, opened, rebase, branch, merged, keyOf, signal);
        if (typeof go === "object" && "commit" in go) return go;
        putBack(c.path, snapshot, skip);
        return signal.aborted ? "merge" : go;
      } catch {
        putBack(c.path, snapshot, skip);
        return "merge";
      }
    });
    if (go === "busy" || go === false) return fail;
    if (go === "merge") return merge;
    if ("need" in go) {
      // Merged by the agent with the copy as it was and the vault free; one it cannot merge leaves the copy as it is.
      for (const n of go.need) {
        if (merged.has(n.key)) continue;
        const text = await agentMerge(sync, c, n.path, n.ours, n.theirs, signal);
        if (text === "cannot" || text === "later") return merge;
        merged.set(n.key, text);
      }
      continue;
    }
    await d.sql`insert into sync_sent (machine, copy) values (${d.machine}, ${c.id})`;
    // One line with Undo, for its one commit: the notes it changed, as the copies it was merged with see them.
    const notes = (await g(["diff", "--name-only", go.from, go.commit])).out.split("\n").filter(Boolean);
    const people = c.kind === "zone" ? (await d.sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id)) : [c.person];
    const shows = line("repairCopyMerged", { Vault: name.charAt(0).toUpperCase() + name.slice(1), machine });
    for (const person of people) {
      const chat = await entryChat(d.sql, person);
      if (!chat) continue;
      await ask({ sql: d.sql, settingsFile: d.home.settings, clock: d.clock }, { chat: Number(chat.id), person, kind: "sync-merge", proposal: { copy: c.id, commit: go.commit, notes, shows } }, d.clock.now());
    }
    return { ok: true };
  }
  return merge;
}

/**
 * One go at the repair, with the vault held (see `mergeBothWays`): the commit it published, the clashes it has no
 * merge for yet, or false. It changes the copy; the caller puts it back unless the commit is published.
 */
async function prepare(d: ObserveDeps, c: Copy, o: Opened, rebase: string | undefined, branch: string,
  merged: Map<string, string>, keyOf: (ours: { sha: string }, other: { sha: string }) => string, signal: AbortSignal): Promise<Go> {
  const g = o.git;
  // The other copies' changes, taken into this copy's own record of their line, after the same checks a sync makes.
  let theirs: string | null = null;
  if (c.remote !== null) {
    if (await checkedReference(syncDeps(d), c, g, branch, signal)) return "merge";
    if ((await fetchFrom(g, c, branch)).code !== 0) return "merge";
    theirs = (await g(["rev-parse", "--verify", "--quiet", `refs/remotes/${REMOTE}/${branch}`])).out.trim() || null;
    if (!theirs) return "merge";
  }
  const need: { path: string; key: string; ours: string; theirs: string }[] = [];
  const resolve: Resolve = (path, ours, other) => {
    const key = keyOf(ours, other);
    const text = merged.get(key);
    if (text === undefined) need.push({ path, key, ours: ours.text, theirs: other.text });
    return text ?? null;
  };
  const before = (await g(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out.trim();
  if (!before) return false;
  // HEAD on no branch, a rebase told so too, so ending the operation commits nowhere anyone takes from.
  if (rebase) writeInHome(d.home, join(c.path, ".git", rebase, "head-name"), "detached HEAD\n");
  else if ((await g(["update-ref", "--no-deref", "HEAD", "HEAD"])).code !== 0) return false;
  const ended = await endOperation(d, c, o, rebase, before, resolve);
  if (ended === false) return need.length ? { need } : false;
  // What the operation left staged or changed, as a pick or a revert ended by --quit leaves it, saved on no branch
  // first, since a merge takes nothing into an index that differs from HEAD; it goes into the one commit below.
  const own = await leftOut(d.home, c, g);
  if ((await g(["add", "--all", "--", ".", ...own])).code !== 0) return "merge";
  if ((await g(["diff", "--cached", "--quiet"])).code !== 0 && (await g(["commit", "--quiet", "--no-verify", "-m", "Saved where the unfinished operation stood"])).code !== 0) return "merge";
  if (theirs && (await g(["merge-base", "--is-ancestor", theirs, "HEAD"])).code !== 0) {
    const m = await mergeHeld(syncDeps(d), c, o, theirs, resolve);
    if ("state" in m || m.kept.length) return need.length ? { need } : "merge";
  }
  // The whole repair as one commit: everything the copy now holds, but the repositories inside it.
  if ((await g(["add", "--all", "--", ".", ...own])).code !== 0) return "merge";
  const tree = (await g(["write-tree"])).out.trim();
  const made = await g(["commit-tree", tree, "-p", before, ...(theirs ? ["-p", theirs] : []), "-m", "Repaired: its changes and the other copies' changes merged"]);
  const commit = made.out.trim();
  if (made.code !== 0 || !commit) return "merge";
  if (c.remote !== null) {
    if (await o.check()) return "merge";
    if ((await g(["push", "--porcelain", "--quiet", c.remote, `${commit}:refs/heads/${branch}`])).code !== 0) return "merge";
    await g(["update-ref", `refs/remotes/${REMOTE}/${branch}`, commit]);
  }
  if ((await g(["update-ref", `refs/heads/${branch}`, commit, before])).code !== 0) return "merge";
  if ((await g(["symbolic-ref", "HEAD", `refs/heads/${branch}`])).code !== 0) return "merge";
  return { commit, from: theirs ?? before };
}

/** The line Core's setup says once it restored its part (RL12). */
const RESTORED = /^Core's rules in .+ are restored\.$/m;

/**
 * Vault Check on each person's vault, on the main machine, whose copy every other machine takes from (SR10 SR20 RL12).
 * Core's part of the Vault Rules reported missing, old or edited starts Core's own repair, its setup run again, which
 * restores it as one commit: its line goes to the vault's person with Undo, Core's own Undo of that commit. Every other
 * finding is no repair code can make for certain: one loud warning per vault, its findings in the fold, which offers Fix
 * with an agent, its question to that person alone (X36).
 */
export const coreRulesObserver: Observer = {
  kinds: ["core-rules"],
  warns: ["vault-broken"],
  async look(d) {
    if (joinedTo(d.home)) return [];
    const people = await d.sql`select id, name from people order by id` as { id: number; name: string }[];
    const repairs = [];
    const findings: Finding[] = [];
    for (const p of people) {
      if (d.signal?.aborted) break;
      const vault = vaultPath(d.home, Number(p.id));
      if (!existsSync(join(vault, ".git"))) continue;
      const core = { home: d.home, programs: d.programs, bun: serviceBun(d.programs.path), clock: d.clock };
      // Through the turns' own check, so what it commits of a running turn's writes stays that turn's (X32).
      const checked = await checkAndHold({ ...core, sql: d.sql, machine: d.machine, work: d.turn?.work ?? d.home.root }, Number(p.id), d.signal);
      if (checked === null) continue;
      const others = checked.filter((f) => f.kind !== "core-rules");
      const name = { key: "repairVaultOf" as const, slots: { person: p.name } };
      if (others.length) {
        findings.push({ kind: "vault-broken", subject: `vault:${p.id}`, what: { key: "repairVaultBroken", slots: { vault: name, n: others.length } }, todo: { key: "repairNoTodo" },
          facts: problemWords(others).map((l) => ({ key: "repairVaultFinding" as const, slots: { line: l } })) });
      }
      if (!checked.some((f) => f.kind === "core-rules")) continue;
      repairs.push({
        kind: "core-rules", part: String(p.id), permission: "installSteps" as const, partName: name,
        problem: { key: "repairProblemCoreRules" as const, slots: { vault: name } },
        repair: { key: "repairCoreRules" as const },
        async run(): Promise<Tried> {
          const opened = await openRepo({ home: d.home, programs: d.programs, dir: vault, remote: null, signal: d.signal ?? AbortSignal.timeout(CORE_MS) });
          if ("refused" in opened) return { ok: false, cause: { key: "repairCauseCore" } };
          const before = (await opened.git(["rev-parse", "HEAD"])).out.trim();
          const r = await runCore(core, Number(p.id), ["setup", "--vault", vault], d.signal);
          const after = (await opened.git(["rev-parse", "HEAD"])).out.trim();
          if (r.code !== 0 || after === before) return { ok: false, cause: { key: "repairCauseCore" } };
          // Core's commit, with Core's own line, and its Undo: Core's Undo tool on that commit (X37).
          const chat = await entryChat(d.sql, Number(p.id));
          const shows = r.out.match(RESTORED)?.[0] ?? line("repairCoreRulesDone", { vault: said(name) });
          if (chat) await ask({ sql: d.sql, settingsFile: d.home.settings, clock: d.clock }, { chat: Number(chat.id), person: Number(p.id), kind: "zone-undo", proposal: { shows, commits: [after] } }, d.clock.now());
          return { ok: true };
        },
      });
    }
    return { repairs, findings };
  },
};

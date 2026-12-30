import { probeFile } from "../vault/readable.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { devNull } from "node:os";
import { basename, join, resolve } from "node:path";
import { CoreError } from "../errors.ts";
import { isSystemFile } from "../vault/layout.ts";
import { RULES_FILE, rulesChangedLine } from "../rules/change.ts";

/** The identity a vault's commits carry when git has none configured: invented, so it names no real person or host. */
const FALLBACK_EMAIL = "vault@imprnt.invalid";

export interface GitResult { ok: boolean; stdout: string; stderr: string }

/**
 * Runs git in a folder. stdin is closed and terminal prompts are off, so git can never sit waiting for an answer nobody
 * sees (X04). The environment is passed on explicitly, so a changed HOME reaches git too. The person's global and the
 * system attributes files are off, so with the vault's own `* -text` no rule of theirs converts or filters a raw
 * record: it is kept byte for byte (IG27). Global ignores are off so outside writes enter history too (X39). Commit signing is off, so a signer that cannot run never stops a write (X01),
 * and a file's ctime, which a link to it changes, is no sign of a change, or git would read every large record a
 * harvest linked again (HV33). Paths come back as written, never in git's quoted octal, so a note's name is shown as the person wrote it.
 */
export function gitRun(dir: string, args: string[], input?: string): GitResult {
  const r = spawnGit(dir, args, input);
  return { ok: r.status === 0, stdout: r.stdout?.toString("utf8") ?? "", stderr: (r.stderr?.toString("utf8") ?? "") + (r.error ? String(r.error) : "") };
}

function spawnGit(dir: string, args: string[], input?: string) {
  // These commands emit diffs that Core reads; user display settings must not change their syntax.
  if (["diff", "diff-tree", "log", "show"].includes(args[0]!)) args = [args[0]!, "--no-color", "--no-ext-diff", ...args.slice(1)];
  return spawnSync("git", ["-C", dir, "-c", `core.attributesFile=${devNull}`, "-c", "core.excludesFile=", "-c", "commit.gpgsign=false", "-c", "core.quotePath=false", "-c", "core.trustctime=false", "-c", "color.ui=false", ...args], {
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ATTR_NOSYSTEM: "1" },
    maxBuffer: Infinity,
  });
}

/** A git command's output as bytes, for output too large to hold as one string. */
export function gitBytes(dir: string, args: string[]): { ok: boolean; out: Buffer; stderr: string } {
  const r = spawnGit(dir, args);
  return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr?.toString("utf8") ?? "") + (r.error ? String(r.error) : "") };
}

/** A file's bytes in a commit, exactly as git holds them, for a binary that reading it as text would change (DC26). */
export const showBytes = (dir: string, rev: string, path: string): Buffer => spawnGit(dir, ["cat-file", "blob", `${rev}:${path}`]).stdout;

/** Each path's text in a commit, read in one git call however many there are, or "" for a path the commit does not hold. */
export function showEach(dir: string, rev: string, paths: string[]): string[] {
  const r = spawnGit(dir, ["cat-file", "--batch"], paths.filter((p) => !p.includes("\n")).map((p) => `${rev}:${p}\n`).join(""));
  if (r.status !== 0) throw new CoreError("GIT_FAILED", `git cat-file failed in ${dir}: ${r.stderr.toString("utf8").trim()}`);
  let at = 0;
  return paths.map((p) => {
    // A name with a line break cannot go through the batch's lines; it is read on its own.
    if (p.includes("\n")) return gitRun(dir, ["show", `${rev}:${p}`]).stdout;
    const end = r.stdout.indexOf(10, at);
    const size = r.stdout.subarray(at, end).toString("utf8").match(/ (\w+) (\d+)$/);
    at = end + 1;
    if (!size) return "";
    const text = r.stdout.subarray(at, at + Number(size[2])).toString("utf8");
    at += Number(size[2]) + 1;
    return size[1] === "blob" ? text : "";
  });
}

/** Runs git and throws a CoreError with git's own reason when it fails. Nothing is retried (X09). */
export function git(dir: string, args: string[], input?: string): string {
  const r = gitRun(dir, args, input);
  if (!r.ok) throw new CoreError("GIT_FAILED", `git ${args[0]} failed in ${dir}: ${r.stderr.trim()}`);
  return r.stdout;
}

/**
 * The git folder of a working copy: `.git` itself, or for a worktree, such as a harvest's own working copy, the folder
 * its `.git` file names. Core's lock and temporary files live there, so each working copy has its own (HV33).
 */
export function gitDirOf(dir: string): string {
  const dot = join(dir, ".git");
  if (!existsSync(dot) || statSync(dot).isDirectory()) return dot;
  const named = readFileSync(dot, "utf8").match(/^gitdir: (.+?)\r?$/m)?.[1];
  return named ? resolve(dir, named) : dot;
}

export function head(dir: string): string | null {
  const r = gitRun(dir, ["rev-parse", "--verify", "-q", "HEAD"]);
  return r.ok ? r.stdout.trim() : null;
}

/** A commit of a vault's history: its sha, its committer time and its whole message. */
export interface LogEntry { sha: string; at: string; body: string }

/** The history of what HEAD holds, newest first, or none in a repository without commits; `only` limits it, as git log's options. */
export function history(dir: string, only: string[] = []): LogEntry[] {
  const log = gitRun(dir, ["log", "--format=%H%x00%cI%x00%B%x01", ...only]);
  if (!log.ok) return [];
  return log.stdout.split("\x01").map((e) => e.trim().split("\x00")).filter((p) => p.length === 3 && p[0])
    .map(([sha, at, body]) => ({ sha: sha!, at: at!, body: body! }));
}

/** What the Undo tool took back: each commit a later commit of the history reverts, with that revert (X37). */
export function reverts(entries: LogEntry[]): { undone: string; by: LogEntry }[] {
  return entries.flatMap((by) => [...by.body.matchAll(/This reverts commit ([0-9a-f]{40})/g)].map((m) => ({ undone: m[1]!, by })));
}

/** Commits what is staged with the message, or returns null when nothing is staged. */
export function commitStaged(dir: string, message: string): string | null {
  if (gitRun(dir, ["diff", "--cached", "--quiet"]).ok) return null;
  git(dir, ["commit", "-q", "--no-verify", "-m", message]);
  return head(dir);
}

/**
 * Commits every change made in the vault since the last commit, as its own commit, before core writes anything. So core
 * never overwrites or deletes bytes git does not hold. `files/` is left out even when the ignore file is missing, so
 * binaries never enter git. A git repository inside the vault, a shared folder or a stray one, is left out too: a shared
 * folder is committed in its own repository, and a stray one, which git could not add, is only reported (VC37).
 */
export function commitOutside(dir: string): string | null {
  stageVault(dir);
  return commitStaged(dir, withRulesLine(dir, "Written outside the Save tool"));
}

/** The journal of a pair being written and what it set aside, which belong to that write alone and are never committed (SZ17). */
const isPairJournal = (p: string) => p === ".imprnt/pair.json" || p.startsWith(".imprnt/pair-aside/");

/** Stage notes, raw bytes and control files despite ignore rules, excluding binaries, system files and nested repositories. */
export function stageVault(dir: string): void {
  stageKept(dir, ["wiki", "raw", ".imprnt"], (p) => !p.startsWith("files/") && !isPairJournal(p), (p) => /^(wiki|raw)\//.test(p));
  if (git(dir, ["diff", "--cached", "--name-only", "--", "files"]).trim()) git(dir, ["rm", "-r", "-q", "--cached", "--", "files"]);
}

/**
 * Stages every change of a repository's files that `keep` allows, those its ignore rules hide under `forced` too, past
 * system files and nested repositories. A file `waits` names that cannot be read waits on disk; any other must be
 * readable (VC44 VC05).
 */
export function stageKept(dir: string, forced: string[], keep: (p: string) => boolean, waits: (p: string) => boolean): void {
  // Only what differs from the index: what is staged already stays staged, and an unchanged file needs no look.
  // Git lists an untracked nested repository as one entry ending in a slash, without descending into it.
  const paths = [...new Set([
    ...git(dir, ["ls-files", "-z", "--modified", "--deleted", "--others", "--exclude-standard"]).split("\0"),
    ...git(dir, ["ls-files", "-z", "--modified", "--deleted", "--others", "--", ...forced]).split("\0"),
  ])].filter((p) => p && !p.endsWith("/") && !isSystemFile(basename(p)) && keep(p));
  const readable = paths.filter((p) => {
    if (!waits(p)) return true;
    try { probeFile(join(dir, p)); return true; }
    catch (e) { return !["EACCES", "EPERM"].includes((e as NodeJS.ErrnoException).code!); }
  });
  if (readable.length) git(dir, ["--literal-pathspecs", "add", "-A", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], readable.join("\0") + "\0");
}

/**
 * A commit message with the line that counts the words added to and removed from the Vault Rules, when the change
 * touches them (RL19): what is staged against HEAD, or the given commit against its parent. Else the message as it is.
 */
export function withRulesLine(dir: string, message: string, commit?: string): string {
  const diff = commit ? ["diff", "--name-only", `${commit}~1`, commit] : ["diff", "--cached", "--name-only"];
  if (!git(dir, [...diff, "--", RULES_FILE]).trim()) return message;
  const text = (rev: string) => gitRun(dir, ["show", `${rev}:${RULES_FILE}`]).stdout;
  return `${message}\n\n${rulesChangedLine(basename(dir), text(commit ? `${commit}~1` : "HEAD"), text(commit ?? ""))}`;
}

/** Gives a vault's repository commits that work on any machine: they carry an identity even where git has none. */
export function initRepo(dir: string, person: string): void {
  if (!gitRun(dir, ["config", "user.name"]).stdout.trim()) git(dir, ["config", "user.name", person]);
  if (!gitRun(dir, ["config", "user.email"]).stdout.trim()) git(dir, ["config", "user.email", FALLBACK_EMAIL]);
}

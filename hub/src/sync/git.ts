import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import type { Clock } from "../clock.ts";
import { devNull } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { spawnProcess } from "../engines/processes.ts";
import { HubError } from "../errors.ts";
import { inHome, linkFree, namedVaults, writeInHome, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import type { LineKey } from "../text/catalog.ts";
import { line } from "../text/catalog.ts";

// The one way the Hub goes into a repository (SY16 SY07 SY21): every git and git-annex command it runs, the sync's, the
// Board's git endpoint, Undo and the after-turn check alike, starts here. The repository is checked first: it lies in
// the Hub's home with no link on its way, its git folder is a real folder inside it with no link anywhere in it and its
// storage not borrowed from elsewhere (gitrepository-layout, "commondir" and "objects/info/alternates"), and every
// setting it holds itself, its own file and a work tree's own (git-config, "--worktree"), is on one short list of what
// Core's setup, git itself, git-annex and the Hub write there, its reference the very address the Hub wrote for it.
// Anything else, whatever it names, and the repository is refused before git does anything more in it, and once refused
// it stays refused for that handle: no later command runs there. Git's system and global settings are never read, so these are all the
// settings a command sees besides the Hub's own (git-config, GIT_CONFIG_GLOBAL and GIT_CONFIG_NOSYSTEM). The same check
// runs again before every step that writes (`check`). Each command starts with an argument array, never a shell, in an
// environment built from nothing (git, ENVIRONMENT VARIABLES), hooks pointed at an empty folder, in its own process
// group, ended at once when its copy's time runs out (SY17).

export interface GitOut { code: number; out: string; err: string; stopped: boolean; raw: Uint8Array }

/** One command in an opened repository: its arguments after `git`, and what it reads or adds to its environment. */
export type Git = (args: string[], o?: GitIn) => Promise<GitOut>;

/**
 * What one command reads and adds to its environment, and `into`, which takes its output piece by piece as it comes
 * instead of the whole of it in `out` and `raw`, for an output as large as a repository.
 */
export interface GitIn { stdin?: Uint8Array | Blob | number; env?: Record<string, string>; into?: (piece: Uint8Array) => void }

/** Why a repository is not gone into: a reason from the sync's one list (X05). */
export type Refusal = Extract<LineKey, "syncReasonOther" | "syncReasonProgram" | "syncReasonFailed" | "syncReasonTime" | "syncReasonLine">;

export interface Opened {
  git: Git;
  /** Annex plumbing, with the same checks, environment and process launcher as git. */
  annex: Git;
  /** The repository's checks again, before a step that writes: null while it is still one the Hub goes into; once not, never again. */
  check(): Promise<Refusal | null>;
  /** The environment its commands run in, for a program run beside git there: git-annex, the Board's backend. */
  env: Record<string, string>;
}

/** The commits the Hub makes carry the Hub as their author, a name that is no person's. */
const HUB_NAME = "imprnt Hub";
export const HUB_EMAIL = "hub@imprnt.invalid";

/** The Hub's own folder for the sync, in its home with no link on the way: the empty hooks folder and scratch files. */
export function syncFolder(home: Home): { root: string; hooks: string } {
  const root = join(home.root, "sync");
  const hooks = join(root, "no-hooks");
  for (const dir of [root, hooks]) {
    const at = inHome(home, dir);
    if (at === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: dir }));
    if (at === "absent") mkdirSync(dir, { mode: 0o700 });
  }
  return { root, hooks };
}

/**
 * The Hub's settings for every command, above all a repository holds (git-config, "GIT_CONFIG_COUNT"): no hooks; no
 * ignore or attributes file of the machine's own user; only the transports the sync uses, which run no helper program
 * (git-config, protocol.allow); a file's ctime no sign of a change, since a harvest's link to a record changes it
 * (git-config, core.trustctime; HV33); the Hub as the author of its commits; no recorded resolution reused (git-rerere), and no
 * housekeeping left running in the background after a command (git-config, gc.auto and maintenance.auto).
 */
function neutral(home: Home): [string, string][] {
  return [
    ["core.hooksPath", syncFolder(home).hooks], ["core.excludesFile", devNull], ["core.attributesFile", devNull],
    ["protocol.allow", "never"], ["protocol.file.allow", "always"], ["protocol.http.allow", "always"], ["protocol.https.allow", "always"],
    ["core.quotePath", "false"], ["core.trustctime", "false"], ["color.ui", "false"], ["user.name", HUB_NAME], ["user.email", HUB_EMAIL],
    ["rerere.enabled", "false"], ["gc.auto", "0"], ["maintenance.auto", "false"],
  ];
}

/** The environment git runs in: built from nothing, with the machine's own PATH and HOME, and these settings. */
function gitEnv(programs: Machine, pairs: [string, string][]): Record<string, string> {
  const env: Record<string, string> = {
    PATH: programs.path, HOME: programs.home, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull,
    GIT_ATTR_NOSYSTEM: "1", GIT_ASKPASS: "", SSH_ASKPASS: "", LC_ALL: "C", GIT_CONFIG_COUNT: String(pairs.length),
  };
  pairs.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}

/**
 * Starts one program in `dir` and reads it to its end, its whole process group ended once `signal` aborts, or once
 * `into` throws on a piece, which the command then throws.
 */
async function spawn(command: string[], dir: string, env: Record<string, string>, signal?: AbortSignal, stdin?: Uint8Array | Blob | number, into?: (piece: Uint8Array) => void): Promise<GitOut> {
  if (signal?.aborted) return { code: -1, out: "", err: "", stopped: true, raw: new Uint8Array() };
  const launched = spawnProcess(command, { cwd: dir, env, stdin: stdin ?? "ignore", stdout: "pipe", stderr: "pipe" }, { signal });
  const { child } = launched;
  const piecewise = async (sink: (piece: Uint8Array) => void) => {
    const reader = child.stdout.getReader();
    try { for (let p = await reader.read(); !p.done; p = await reader.read()) sink(p.value); } catch (e) { launched.stop(); throw e; }
    return new ArrayBuffer(0);
  };
  try {
    const [raw, err, code] = await Promise.all([into ? piecewise(into) : new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), launched.exited]);
    const bytes = new Uint8Array(raw);
    return { code: launched.stopped ? -1 : code, out: new TextDecoder().decode(bytes), err, stopped: launched.stopped, raw: bytes };
  } finally { launched.stop(); await launched.exited; }
}

/**
 * Whether the repository at `dir` keeps everything in its own git folder: in `base` with no link on the way, which
 * `linkFree` checks part by part, no link anywhere inside it, and nothing borrowed from another repository.
 */
function confined(home: Home, gitDir: string, annex = false, base?: string): boolean {
  if ((base ? linkFree(base, gitDir) : inHome(home, gitDir)) !== "ok") return false;
  if (["commondir", "objects/info/alternates", "objects/info/http-alternates"].some((f) => existsSync(join(gitDir, f)))) return false;
  if (!treesInside(gitDir)) return false;
  // git-annex runs its own hooks from the git folder whatever core.hooksPath says (git-annex, "HOOKS"; seen with the
  // real program): none may be there. Its content store is skipped, as each object is checked by key when used.
  if (annex && existsSync(join(gitDir, "hooks")) && readdirSync(join(gitDir, "hooks")).some((n) => n.endsWith("-annex"))) return false;
  const skip = annex ? join(gitDir, "annex", "objects") : null;
  const walk = (dir: string): boolean => readdirSync(dir, { withFileTypes: true }).every((e) => !e.isSymbolicLink() && (!e.isDirectory() || join(dir, e.name) === skip || walk(join(dir, e.name))));
  try { return walk(gitDir); } catch { return false; }
}

/**
 * Whether every linked work tree of the repository lies inside its own git folder, where Core keeps a harvest's
 * (HV33, src/vault/branch.ts): one elsewhere is a place outside the vault that git writes when its line is updated
 * (git-worktree, "DETAILS": each `worktrees/<id>/gitdir` names its work tree's `.git`).
 */
function treesInside(gitDir: string): boolean {
  const trees = join(gitDir, "worktrees");
  if (!existsSync(trees)) return true;
  try {
    const own = realpathSync(gitDir);
    return readdirSync(trees).every((id) => {
      const at = relative(own, resolve(trees, id, readFileSync(join(trees, id, "gitdir"), "utf8").trim()));
      return at !== "" && !at.startsWith("..") && !isAbsolute(at);
    });
  } catch { return false; }
}

/**
 * Whether a setting the repository holds itself is one the Hub goes in with: what git writes when it makes or clones a
 * repository (git-init, git-clone), the Hub's own remote's refspec and the line of changes that follows it, the commits' author
 * Core's setup writes, git-annex's own record (git-annex, "git-annex init"), and the push settings the Hub's endpoint uses (git-config, receive.*).
 */
function allowed(key: string, value: string, bare: boolean, own = false): boolean {
  if (key === "core.bare") return value === String(bare);
  if (/^branch\.[^.]+\.remote$/.test(key)) return own || value === "hub";
  // A vault a person named keeps the remotes they gave it: their address and what they fetch, never a program or
  // another address to send to. The Hub names the household's copy by its address in every command, so it never
  // fetches from or sends to them (IH26).
  if (own && /^remote\..+\.(url|fetch)$/.test(key) && !key.startsWith("remote.hub.")) return true;
  return ALLOWED.some((p) => p.test(key));
}

const ALLOWED = [
  /^core\.(repositoryformatversion|filemode|logallrefupdates|ignorecase|precomposeunicode)$/,
  /^remote\.hub\.fetch$/, /^branch\.[^.]+\.merge$/, /^user\.(name|email)$/, /^annex\.(uuid|version)$/,
  /^receive\.(denycurrentbranch|denynonfastforwards|denydeletes)$/,
];

/**
 * Opens the repository at `dir` for the Hub's commands, or says why not. `remote` is the address the Hub wrote for
 * its reference, the only one it may name, or null where the Hub wrote none, so neither git nor git-annex ever sends
 * anywhere else (git-config, remote.<name>.url; git-annex-sync). `pairs` are more settings for its commands, such as
 * the key an added machine proves itself with. `annex` names a files repository (SY21): a bare repository in the Hub's
 * home, `dir` itself, named to every command (git, GIT_DIR), with no work tree, so no git or git-annex command ever
 * reads or writes a files folder. Its settings are checked when it is opened and again where a round calls `check`, not
 * before every command: a setting planted between two commands could only come from a machine already compromised.
 * `base` confines it to itself instead of the home: a vault a person names, looked into before it is theirs (IH26). A
 * refusal for a setting names it.
 */
export async function openRepo(r: { home: Home; programs: Machine; dir: string; remote: string | null; bare?: boolean; annex?: boolean; pairs?: [string, string][]; signal?: AbortSignal; base?: string }): Promise<Opened | { refused: Refusal; setting?: string }> {
  const bare = r.annex ? true : r.bare ?? false;
  const program = Bun.which("git", { PATH: r.programs.path });
  if (!program) return { refused: "syncReasonFailed" };
  const gitDir = bare ? r.dir : join(r.dir, ".git");
  const placed: Record<string, string> = r.annex ? { GIT_DIR: gitDir } : {};
  let refusedOnce: Refusal | null = null;
  let setting: string | undefined;
  // A vault a person named, or one being looked into before it is (IH26).
  const own = !bare && (r.base !== undefined || [...namedVaults(r.home).values()].includes(r.dir));
  const look = async (): Promise<Refusal | null> => {
    if (!confined(r.home, gitDir, !!r.annex, r.base)) return "syncReasonOther";
    const listed = await spawn([program, "config", "--list", "--show-scope", "-z"], r.dir, { ...gitEnv(r.programs, []), ...placed }, r.signal);
    if (listed.stopped) return "syncReasonTime";
    if (listed.code !== 0) return "syncReasonFailed";
    const parts = listed.out.split("\0");
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const entry = parts[i + 1]!;
      const cut = entry.indexOf("\n");
      const key = (cut < 0 ? entry : entry.slice(0, cut)).toLowerCase();
      const value = cut < 0 ? "" : entry.slice(cut + 1);
      if (key === "remote.hub.url") { if (r.remote === null || !sameReference(value, r.remote)) return "syncReasonOther"; } else if (!allowed(key, value, bare, own)) { setting = key; return "syncReasonProgram"; }
    }
    return null;
  };
  const check = async (): Promise<Refusal | null> => (refusedOnce ??= await look());
  const refused = await check();
  if (refused) return { refused, ...(setting ? { setting } : {}) };
  const env = { ...gitEnv(r.programs, [...neutral(r.home), ...(r.pairs ?? [])]), ...placed };
  const git: Git = async (args, o = {}) => {
    // A folder swapped for a link meanwhile is never gone into, nor one a check refused.
    if (refusedOnce || (r.base ? linkFree(r.base, gitDir) : inHome(r.home, gitDir)) !== "ok") return { code: 128, out: "", err: "refused", stopped: false, raw: new Uint8Array() };
    return await spawn([program, ...args], r.dir, { ...env, ...(o.env ?? {}) }, r.signal, o.stdin, o.into);
  };
  const annex: Git = async (args, o = {}) => {
    const program = Bun.which("git-annex", { PATH: r.programs.path });
    if (!r.annex || !program || refusedOnce) return { code: 128, out: "", err: "refused", stopped: false, raw: new Uint8Array() };
    return await spawn([program, ...args], r.dir, { ...env, ...(o.env ?? {}) }, r.signal, o.stdin, o.into);
  };
  return { git, annex, env, check };
}

/**
 * Whether a copy's reference is the one the Hub wrote for it: the same repository on the main machine, whose Board may
 * have moved to another address or port since the copy was made, which is taken from the join (SY07).
 */
export function sameReference(url: string, wanted: string): boolean {
  const web = /^https?:\/\/[^/]+/;
  return url === wanted || (web.test(url) && web.test(wanted) && url.replace(web, "") === wanted.replace(web, ""));
}

/** `minutes` on the Hub's clock, from now: its signal aborts once they have passed, also when `stop` aborts (SY17). */
export function timeLimit(clock: Clock, minutes: number, stop?: AbortSignal): { signal: AbortSignal; end: () => void } {
  const limit = new AbortController();
  const deadline = clock.now().getTime() + minutes * 60_000;
  const end = clock.every(1000, () => { if (clock.now().getTime() >= deadline) limit.abort(); });
  return { signal: stop ? AbortSignal.any([limit.signal, stop]) : limit.signal, end };
}

/**
 * A clone into `into`, a place in the home not there yet, from `from`, with the same environment as every command.
 * `forget` names the remote the clone records, removed again: a reference itself syncs with nothing.
 */
export async function cloneInto(r: { home: Home; programs: Machine; from: string; into: string; args: string[]; pairs?: [string, string][]; signal?: AbortSignal; forget?: string }): Promise<GitOut> {
  const program = Bun.which("git", { PATH: r.programs.path });
  const parent = resolve(r.into, "..");
  if (!program || inHome(r.home, parent) !== "ok" || inHome(r.home, r.into) !== "absent") return { code: 128, out: "", err: "not cloned", stopped: false, raw: new Uint8Array() };
  const env = gitEnv(r.programs, [...neutral(r.home), ...(r.pairs ?? [])]);
  const made = await spawn([program, "clone", "--quiet", ...r.args, "--", r.from, r.into], parent, env, r.signal);
  if (made.code !== 0 || !r.forget) return made;
  return await forgetRemote({ ...r, dir: r.into, name: r.forget });
}

/**
 * Removes a remote a clone recorded, when it is there: the last step of making a reference, which syncs with nothing,
 * so one a restart cut short before it is finished by a later try (SZ20). Code 0 when the remote is gone.
 */
export async function forgetRemote(r: { home: Home; programs: Machine; dir: string; name: string; signal?: AbortSignal }): Promise<GitOut> {
  const program = Bun.which("git", { PATH: r.programs.path });
  if (!program || inHome(r.home, r.dir) !== "ok") return { code: 128, out: "", err: "not there", stopped: false, raw: new Uint8Array() };
  const env = gitEnv(r.programs, neutral(r.home));
  // From the folder above, so a repository that cannot be entered is git's failure to report, not a start that throws.
  const at = resolve(r.dir, "..");
  const has = await spawn([program, "-C", r.dir, "config", "--get", `remote.${r.name}.url`], at, env, r.signal);
  if (has.stopped || has.code !== 0) return { ...has, code: has.stopped ? -1 : 0 };
  return await spawn([program, "-C", r.dir, "config", "--remove-section", `remote.${r.name}`], at, env, r.signal);
}

/** What git-annex sets in a repository it was set up in: its own filter, which runs git-annex (git-annex, "git-annex init"). */
/** The vault's index, tag list and review list, kept by Vault Check (VC33). */
export const UNION = [".imprnt/index.md", ".imprnt/tags.md", ".imprnt/review.md"];

/**
 * The attributes the Hub's merges read (SY11 SY24): the repository's own, then in each attributes file git's own text
 * merge for every file, so no line of the vault's merges a note without both versions kept for the agent, then git's
 * union driver for the three files above, so only those merge by union (gitattributes: the last matching line wins, and
 * a deeper file wins over the top one; "Built-in merge drivers"). Given to the merge as its attributes source (git,
 * --attr-source), so nothing is written into the person's own files. A tree of the repository's objects; null when it
 * could not be made.
 */
export async function unionSource(home: Home, g: Git): Promise<string | null> {
  const index = join(syncFolder(home).root, `attributes-${process.pid}-${Math.random().toString(36).slice(2)}.index`);
  const env = { GIT_INDEX_FILE: index };
  try {
    if ((await g(["read-tree", "HEAD"], { env })).code !== 0) return null;
    const listed = await g(["ls-tree", "-r", "-z", "--name-only", "HEAD"]);
    if (listed.code !== 0) return null;
    const files = new Set([".gitattributes", ...listed.out.split("\0").filter((f) => f === ".gitattributes" || f.endsWith("/.gitattributes"))]);
    for (const file of files) {
      const union = file === ".gitattributes" ? UNION.map((p) => `/${p}`) : file === ".imprnt/.gitattributes" ? UNION.map((p) => p.replace(/^\.imprnt/, "")) : [];
      const was = await g(["cat-file", "blob", `HEAD:${file}`]);
      const text = (was.code === 0 ? was.out.replace(/\n?$/, "\n") : "") + ["* merge=text", ...union.map((p) => `${p} merge=union`)].join("\n") + "\n";
      const blob = await g(["hash-object", "-w", "--stdin"], { stdin: new TextEncoder().encode(text) });
      if (blob.code !== 0 || (await g(["update-index", "--add", "--cacheinfo", `100644,${blob.out.trim()},${file}`], { env })).code !== 0) return null;
    }
    const tree = await g(["write-tree"], { env });
    return tree.code === 0 ? tree.out.trim() : null;
  } finally { rmSync(index, { force: true }); }
}

/**
 * Runs `write` with the vault to itself, as Core holds it for each of its writes: one exclusive create of
 * `imprnt.lock` in the git folder, holding this process's id, removed after (X31). `busy`, with nothing run, when
 * another holds it. File sync can wait for a live writer, up to Core's default lock wait per try, so Vault Check
 * does not use up every send try while it holds the vault (SY14).
 */
export async function holdingVault<T>(home: Home, vault: string, busy: T, write: () => Promise<T>, wait?: AbortSignal): Promise<T> {
  const lock = join(vault, ".git", "imprnt.lock");
  const until = performance.now() + 10_000;
  for (;;) {
    const taken = takeLock(home, lock);
    if (taken === true) break;
    if (!wait || taken !== "held" || performance.now() >= until) return busy;
    await Bun.sleep(100);
    wait.throwIfAborted();
  }
  try { return await write(); } finally {
    // Only a lock this process holds is removed.
    try { if (readFileSync(lock, "utf8") === String(process.pid)) rmSync(lock, { force: true }); } catch { /* gone already */ }
  }
}

/**
 * Takes the vault's lock. One whose process is gone, as a hard kill or a power cut mid-sync leaves it, is taken over
 * as Core takes it over. Only a live holder warrants a wait. An unreadable lock stays in place.
 */
function takeLock(home: Home, lock: string): boolean | "held" {
  const take = () => { try { writeInHome(home, lock, String(process.pid), { fresh: true }); return true; } catch { return false; } };
  if (take()) return true;
  let pid: string;
  const state = inHome(home, lock, "file");
  if (state !== "ok") return state === "absent" && take();
  try { pid = readFileSync(lock, "utf8").trim(); } catch { return take(); }
  if (!/^\d+$/.test(pid)) return false;
  if (alive(Number(pid))) return "held";
  rmSync(lock, { force: true });
  return take();
}

/** Whether a process runs: one this account may not signal still runs. */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

/** What git leaves while a change is half done in a copy: a merge, a rebase, a pick, a revert, or a run of them (SY04). */
const UNFINISHED = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer"];

/** Whether a change is half done in the copy at `dir`. */
export const unfinished = (dir: string): boolean => UNFINISHED.some((f) => existsSync(join(dir, ".git", f)));

/**
 * Makes a bare files repository at `gitDir`, a place in the Hub's home not there yet. Made under another name and moved
 * into place, so a half-made one is never opened, and with no template, so no hook.
 */
export async function initAnnexRepo(home: Home, programs: Machine, gitDir: string, signal: AbortSignal): Promise<boolean> {
  const program = Bun.which("git", { PATH: programs.path });
  const parent = resolve(gitDir, "..");
  if (!program || inHome(home, parent) !== "ok" || inHome(home, gitDir) !== "absent") return false;
  const made = join(parent, `.new-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const env = { ...gitEnv(programs, neutral(home)), GIT_DIR: made };
  try {
    const r = await spawn([program, "init", "--quiet", "--template=", "--initial-branch=main", "--bare"], parent, env, signal);
    if (r.code !== 0) return false;
    try { renameSync(made, gitDir); } catch { return inHome(home, gitDir) === "ok"; }
    return true;
  } finally { rmSync(made, { recursive: true, force: true }); }
}

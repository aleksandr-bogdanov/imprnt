import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeSync, type Stats } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { dlopen } from "bun:ffi";
import type { Clock } from "../clock.ts";
import { linkFree, personFolder, writeInHome, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { keyPairs, type Copy } from "./copies.ts";
import { holdingVault, initAnnexRepo, openRepo, syncFolder, type Opened } from "./git.ts";

// A vault's `files/` and the zone's `_files/` sync with git-annex (SY21). Every files repository, a copy's and the main
// machine's reference alike, is a bare annex repository in the Hub's home: its git line names each file and its
// SHA-256 key as git-annex's own pointer, and its annex store keeps bytes under their key, checked by git-annex when
// they go in (git-annex-setkey) and again by its fsck. No git or git-annex command ever reads or writes a files folder:
// git-annex's unlocked files take any file whose text looks like a pointer for that pointer, and its thin files share
// their bytes with the store (git-annex-smudge, git-annex-unlock; seen with the real program), so the Hub reads the
// folder itself, hashing a file only when it is new or its size, time or inode changed, and writes each file that
// arrives as a read-only copy of its own (DC26). The reference keeps every version any copy sent, the current ones for
// good and the older ones for a time (SY26); a copy's store only holds bytes on their way and drops them once the
// reference proves it holds them, so only the reference keeps history.
// Facts about git-annex here were checked against the real program.

const KEY = /^SHA256-s(\d+)--([a-f0-9]{64})$/;
export const validKey = (key: string) => KEY.test(key);
export const filesDir = (c: Copy) => join(c.path, c.kind === "zone" ? "_files" : "files");

/** The Hub's folder of files repositories, in its home with no link on the way. */
function annexRoot(home: Home): string {
  const root = join(syncFolder(home).root, "annex");
  const at = linkFree(home.root, root);
  if (at === "refused") throw new Error("SYNC_FILES: annex folder behind a link");
  if (at === "absent") mkdirSync(root, { mode: 0o700 });
  return realpathSync(root);
}
/** The main machine's references, which the backup keeps (BK15). */
export const annexFolder = (home: Home) => join(syncFolder(home).root, "annex");

/**
 * The Hub's own folder for bytes on their way, beside the stores and on their disk, never in a person's folder. Each
 * name starts with the id of the process that made it, so what a stopped process left is known as such (SY17).
 */
function tmpRoot(home: Home): string {
  const at = join(annexRoot(home), "tmp");
  const there = linkFree(home.root, at);
  if (there === "refused") throw new Error("SYNC_FILES: temporary folder behind a link");
  if (there === "absent") mkdirSync(at, { mode: 0o700 });
  return at;
}
export const tmpPath = (home: Home, what: string) => join(tmpRoot(home), `${process.pid}-${what}-${crypto.randomUUID()}`);
const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code === "EPERM"; } };
/** Removes from `dir` what a process that no longer runs left there; this process's own and a running one's stay. */
function cleanLeftovers(home: Home, dir: string): void {
  if (linkFree(home.root, dir) !== "ok") return;
  for (const name of readdirSync(dir)) {
    const pid = Number(name.split("-")[0]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || running(pid)) continue;
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}
/** The Hub's folder of a person beside the vault, for bytes that must arrive on the vault's own disk when it is another one. */
const spareFolder = (home: Home, c: Copy) => join(personFolder(home, c.person), "files-arriving");
/** A copy's own files repository: one per copy on a machine. */
export const copyGitDir = (home: Home, c: Copy) => join(annexRoot(home), `${c.kind}-${c.person}.git`);
/** The main machine's reference of a vault's files, or of the zone's. */
export const referenceGitDir = (home: Home, kind: Copy["kind"], person: number) => join(annexRoot(home), kind === "zone" ? "reference-zone.git" : `reference-vault-${person}.git`);
export const REFERENCE = /^reference-(?:zone|vault-\d+)\.git$/;

/**
 * The settings every files command runs with (git-config, GIT_CONFIG_COUNT), none written in the repository: no address
 * git-annex may fetch from (git-annex, annex.security.allowed-url-schemes), and pushes to a reference that only move its
 * line forward (git-config, receive.*).
 */
const PAIRS: [string, string][] = [
  ["annex.security.allowed-url-schemes", ""], ["receive.denyNonFastForwards", "true"], ["receive.denyDeletes", "true"], ["http.receivepack", "true"],
];

export interface Files { home: Home; gitDir: string; opened: Opened; signal: AbortSignal }

const must = (ok: boolean): void => { if (!ok) throw new Error("SYNC_FILES: file exchange failed"); };

/** Opens a files repository, made first when it is not there yet. */
export async function openFiles(home: Home, programs: Machine, gitDir: string, pairs: [string, string][], signal: AbortSignal): Promise<Files> {
  if (linkFree(home.root, gitDir) === "absent") must(await initAnnexRepo(home, programs, gitDir, signal));
  must(linkFree(home.root, gitDir) === "ok");
  const real = realpathSync(gitDir);
  const opened = await openRepo({ home, programs, dir: real, remote: null, annex: true, pairs: [...PAIRS, ...pairs], signal });
  if ("refused" in opened) throw new Error("SYNC_FILES: repository refused");
  // init keeps an existing repository's identity and never enables a special remote (git-annex-init, --no-autoenable).
  if (linkFree(home.root, join(real, "annex")) === "absent") must((await opened.annex(["init", "--no-autoenable", "imprnt files"])).code === 0);
  return { home, gitDir: real, opened, signal };
}

/** The main machine's reference of a copy's files, made when it is not there yet. */
export const openReference = (home: Home, programs: Machine, kind: Copy["kind"], person: number, signal: AbortSignal) =>
  openFiles(home, programs, referenceGitDir(home, kind, person), [], signal);

// ---- The store: bytes by key, through git-annex's plumbing only.

/** Where each of `keys` is stored here (git-annex-contentlocation, --batch: an empty line for one not here). */
async function located(f: Files, keys: Iterable<string>): Promise<Map<string, string>> {
  const asked = [...new Set(keys)].filter(validKey);
  const out = new Map<string, string>();
  if (!asked.length) return out;
  const r = await f.opened.annex(["contentlocation", "--batch"], { stdin: new TextEncoder().encode(asked.join("\n") + "\n") });
  must(r.code === 0);
  const lines = r.out.split("\n");
  asked.forEach((key, i) => {
    const at = lines[i]?.trim();
    if (!at) return;
    const path = resolve(f.gitDir, at);
    if (basename(path) === key && linkFree(f.home.root, path, "file") === "ok") out.set(key, path);
  });
  return out;
}

/** The keys whose bytes are stored here, read from git-annex's store layout (objects/<hash>/<key>/<key>) and confirmed by it. */
async function storedKeys(f: Files): Promise<string[]> {
  const root = join(f.gitDir, "annex", "objects"), found: string[] = [];
  const walk = (at: string, depth: number): void => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.isDirectory() && depth < 4) walk(join(at, e.name), depth + 1);
      else if (e.isFile() && validKey(e.name)) found.push(e.name);
    }
  };
  if (linkFree(f.home.root, root) === "ok") walk(root, 0);
  return [...(await located(f, found)).keys()];
}

/** The stored file of a key here, or null. */
export const stored = async (f: Files, key: string): Promise<string | null> => (await located(f, [key])).get(key) ?? null;

/** Reads a stream to its end, `sink` given each piece; its key by size and SHA-256. */
async function keyOfStream(stream: ReadableStream<Uint8Array>, signal: AbortSignal, sink?: (chunk: Uint8Array) => Promise<void>): Promise<string> {
  const hash = createHash("sha256");
  let size = 0;
  const reader = stream.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      hash.update(next.value); size += next.value.length;
      if (sink) await sink(next.value);
    }
    signal.throwIfAborted();
    return `SHA256-s${size}--${hash.digest("hex")}`;
  } finally { signal.removeEventListener("abort", stop); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

/** What a stored file looked like when its bytes were last proven: its size, change time and inode. */
const looks = (path: string) => { const s = lstatSync(path); return `${s.size}:${s.mtimeMs}:${s.ino}`; };
const proofs = (f: Files) => join(f.gitDir, "imprnt-proven");
function proven(f: Files): Map<string, string> {
  const out = new Map<string, string>();
  if (linkFree(f.home.root, proofs(f), "file") !== "ok") return out;
  for (const l of readFileSync(proofs(f), "utf8").split("\n")) { const [k, v] = l.split(" "); if (k && v) out.set(k, v); }
  return out;
}
/**
 * Takes a key's bytes into a repository's store: spooled in the Hub's own folder, hashed on the way, then installed by
 * setkey, which checks them again and refuses bytes that are not the key's (git-annex-setkey; seen with the real
 * program). False when the bytes are not the key's; nothing is installed then. Proven at once when `prove`.
 */
export async function receive(f: Files, key: string, stream: ReadableStream<Uint8Array>, prove = false): Promise<boolean> {
  must(validKey(key));
  const tmp = tmpPath(f.home, "incoming");
  writeInHome(f.home, tmp, "", { fresh: true, mode: 0o600 });
  const writer = Bun.file(tmp).writer();
  try {
    if (await keyOfStream(stream, f.signal, async (chunk) => { writer.write(chunk); await writer.flush(); }) !== key) return false;
    await writer.end();
    if ((await f.opened.annex(["setkey", key, tmp])).code !== 0) return false;
    if (prove) {
      const at = await stored(f, key);
      must(!!at);
      writeInHome(f.home, proofs(f), `${key} ${looks(at!)}\n`, { append: true });
    }
    return true;
  } finally {
    try { await writer.end(); } catch { /* already closed */ }
    rmSync(tmp, { force: true });
  }
}

// ---- Parts: the bytes of a key a cut-off transfer left, kept so the next round carries on where it stopped (SY17).

/**
 * The Hub's folder of parts of a repository, beside the stores and outside every repository, so the backup never takes
 * them; each file is named by its key. A transfer of a big file over a slow line can outlast a round: what arrived stays.
 */
function partsOf(f: Files): string {
  const root = join(annexRoot(f.home), "parts"), at = join(root, basename(f.gitDir));
  for (const dir of [root, at]) {
    const there = linkFree(f.home.root, dir);
    if (there === "refused") throw new Error("SYNC_FILES: parts folder behind a link");
    if (there === "absent") mkdirSync(dir, { mode: 0o700 });
  }
  return at;
}
const sizeOf = (key: string) => Number(key.match(KEY)![1]);

/** How many bytes of a key wait in its part here; a part that is not a plain file, or longer than its key, is dropped. */
export function partOf(f: Files, key: string): number {
  must(validKey(key));
  const at = join(partsOf(f), key), there = linkFree(f.home.root, at, "file");
  if (there === "absent") return 0;
  const size = there === "ok" ? lstatSync(at).size : Infinity;
  if (size <= sizeOf(key)) return size;
  rmSync(at, { recursive: true, force: true });
  return 0;
}

/** Drops each part here of a key not in `wanted`: a file changed or removed since its transfer was cut off (SY17). */
function dropParts(f: Files, wanted: Set<string>): void {
  const dir = partsOf(f);
  for (const name of readdirSync(dir)) if (!wanted.has(name)) rmSync(join(dir, name), { recursive: true, force: true });
}

/** The parts a transfer is writing in this process: one transfer of a key at a time. */
const writing = new Set<string>();
class TooLong extends Error {}

/**
 * Takes the bytes of a key from byte `from` on into a repository's store through its part (SY17): each byte that arrives
 * is kept, so a transfer a round cuts off carries on in the next. Once the part holds as many bytes as the key names,
 * the whole is hashed again and installed by setkey (git-annex-setkey), or dropped when it is not the key's. "moved"
 * when the part is not at `from`, or another transfer of the key is writing it: nothing is written then. "short" when
 * the stream ended before the whole arrived. Proven at once when `prove`.
 */
export async function receivePart(f: Files, key: string, from: number, stream: ReadableStream<Uint8Array>, prove = false): Promise<"done" | "short" | "moved" | "bad"> {
  const at = join(partsOf(f), key), total = sizeOf(key);
  if (writing.has(at)) { await stream.cancel().catch(() => {}); return "moved"; }
  writing.add(at);
  try {
    if (partOf(f, key) !== from) { await stream.cancel().catch(() => {}); return "moved"; }
    let size = from;
    const fd = openSync(at, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
      await keyOfStream(stream, f.signal, async (chunk) => {
        if (size + chunk.length > total) throw new TooLong();
        writeSync(fd, chunk); size += chunk.length;
      });
    } catch (e) {
      if (!(e instanceof TooLong)) throw e;
      rmSync(at, { force: true });
      return "bad";
    } finally { closeSync(fd); }
    if (size < total) return "short";
    if (await keyOfStream(Bun.file(at).stream(), f.signal) !== key || (await f.opened.annex(["setkey", key, at])).code !== 0) {
      rmSync(at, { force: true });
      return "bad";
    }
    rmSync(at, { force: true });
    if (prove) {
      const placed = await stored(f, key);
      must(!!placed);
      writeInHome(f.home, proofs(f), `${key} ${looks(placed!)}\n`, { append: true });
    }
    return "done";
  } finally { writing.delete(at); }
}

// ---- How long the reference keeps a version (SY26).

/** How long the main machine's reference keeps a version after it stopped being current (SY26; a setting to come, SY27). */
export const KEEP_OLDER_MS = 90 * 24 * 60 * 60_000;

/**
 * When each older version of a reference and each part there was dated, on the main machine's own clock: a version
 * when the reference was first found holding it while its line did not name it, a part when it was last found grown,
 * with its size then. Never the commits' own times: those are other machines' clocks.
 */
interface Aging { versions: Record<string, number>; parts: Record<string, [number, number]> }
const agingFile = (f: Files) => join(f.gitDir, "imprnt-aging.json");
function readAging(f: Files): Aging {
  const none: Aging = { versions: {}, parts: {} };
  if (linkFree(f.home.root, agingFile(f), "file") !== "ok") return none;
  try {
    const a = JSON.parse(readFileSync(agingFile(f), "utf8")) as Aging;
    return a && typeof a.versions === "object" && typeof a.parts === "object" ? a : none;
  } catch { return none; }
}

/**
 * Drops from the main machine's reference each version older than `keep` (SY26): the version every file has in the
 * reference's line now is current and kept for good, and so is every version the line names, whatever its age. Any
 * other version is older from the moment the main machine finds its line no longer names it, or, for bytes that arrived
 * before any line named them, finds them stored; it is dropped once it has been older for `keep` and every added
 * machine has synced its copy since (`synced`, the earliest of their last good rounds), so a machine that was away and
 * still holds it takes the line that replaced or removed it first and never brings it back. A version named again is
 * current again, and its age starts anew when it next stops being. A part that has not grown for `keep`, or whose key is
 * stored already, goes too. The backup keeps what it took. A line that cannot be read drops nothing. The keys dropped.
 */
export async function expire(ref: Files, now: number, synced: number, keep = KEEP_OLDER_MS): Promise<string[]> {
  const was = readAging(ref), next: Aging = { versions: {}, parts: {} };
  const named = async () => { const h = await headOf(ref); const t = h ? await treeOf(ref, h) : new Map() as Tree; return t ? new Set(t.values()) : null; };
  const current = await named();
  if (!current) return [];
  const old: string[] = [];
  for (const key of await storedKeys(ref)) {
    if (current.has(key)) continue;
    const since = was.versions[key] ?? now;
    if (now - since >= keep && synced > since) old.push(key); else next.versions[key] = since;
  }
  const dir = partsOf(ref), parts = readdirSync(dir).filter(validKey);
  const held = await located(ref, parts);
  for (const key of parts) {
    const size = partOf(ref, key);
    if (linkFree(ref.home.root, join(dir, key), "file") !== "ok") continue;
    const [then, since] = was.parts[key] ?? [-1, now], grown = then === size ? since : now;
    if (held.has(key) || now - grown >= keep) rmSync(join(dir, key), { force: true });
    else next.parts[key] = [size, grown];
  }
  // The line is read again just before the drop: a version a line named meanwhile is current, and stays.
  const still = old.length ? await named() : current;
  if (!still) return [];
  const gone = old.filter((k) => !still.has(k));
  if (gone.length) must((await ref.opened.annex(["dropkey", "--force", "--batch"], { stdin: new TextEncoder().encode(gone.join("\n") + "\n") })).code === 0);
  writeInHome(ref.home, agingFile(ref), JSON.stringify(next), { mode: 0o600 });
  return gone;
}

/**
 * The keys of `wanted` a reference does not hold, by fresh proof: its stored file is there, and its bytes were hashed
 * since it last changed size, time or inode, so an unchanged file is never read again (SY21). A stored file whose bytes
 * are not its key's is moved aside by git-annex's own check (git-annex-fsck, --key) and counts as missing.
 */
export async function missingAt(f: Files, wanted: Iterable<string>): Promise<Set<string>> {
  const keys = [...new Set(wanted)];
  const held = await located(f, keys), seen = proven(f);
  const out = new Set<string>();
  for (const key of keys) {
    const path = held.get(key);
    if (!validKey(key) || !path) { out.add(key); continue; }
    const now = looks(path);
    if (seen.get(key) === now) continue;
    if (await keyOfStream(Bun.file(path).stream(), f.signal) === key) { writeInHome(f.home, proofs(f), `${key} ${now}\n`, { append: true }); continue; }
    await f.opened.annex(["fsck", "--numcopies=1", `--key=${key}`]);
    out.add(key);
  }
  return out;
}

// ---- Names: git commits whose files are git-annex pointers.

const pointer = (key: string) => `/annex/objects/${key}\n`;
const POINTER = /^\/annex\/objects\/(SHA256-s\d+--[a-f0-9]{64})\n?$/;
const blobId = (key: string) => createHash("sha1").update(`blob ${pointer(key).length}\0${pointer(key)}`).digest("hex");
type Tree = Map<string, string>;

/**
 * Each file of a commit and its key, or null when the commit holds anything but files that are git-annex pointers, so
 * no bytes ever travel as a git blob and nothing else is ever written into a folder.
 */
export async function treeOf(f: Files, commit: string, env?: Record<string, string>): Promise<Tree | null> {
  const listed = await f.opened.git(["ls-tree", "-r", "-z", "--full-tree", commit], env ? { env } : {});
  must(listed.code === 0);
  const entries: [string, string][] = [];
  for (const e of listed.out.split("\0").filter(Boolean)) {
    const m = e.match(/^100644 blob ([0-9a-f]{40})\t([\s\S]+)$/);
    if (!m) return null;
    entries.push([m[2]!, m[1]!]);
  }
  const blobs = [...new Set(entries.map(([, b]) => b))];
  const keys = new Map<string, string>();
  if (blobs.length) {
    const r = await f.opened.git(["cat-file", "--batch"], { stdin: new TextEncoder().encode(blobs.join("\n") + "\n"), ...(env ? { env } : {}) });
    must(r.code === 0);
    let at = 0;
    const text = (from: number, to: number) => new TextDecoder().decode(r.raw.subarray(from, to));
    for (const blob of blobs) {
      const end = r.raw.indexOf(10, at);
      const head = text(at, end).split(" ");
      if (head[0] !== blob || head[1] !== "blob") return null;
      const size = Number(head[2]);
      const key = text(end + 1, end + 1 + size).match(POINTER)?.[1];
      if (!key) return null;
      keys.set(blob, key);
      at = end + 1 + size + 1;
    }
  }
  return new Map(entries.map(([path, blob]) => [path, keys.get(blob)!]));
}

const sameTree = (a: Tree, b: Tree) => a.size === b.size && [...a].every(([p, k]) => b.get(p) === k);

/**
 * The file changes from `a` to `b`, as a person counts them (SY23): a file added, changed or removed is one, and a file
 * moved, its bytes gone from one name and come under another, is one too.
 */
export function changes(a: Tree, b: Tree): number {
  let n = 0;
  const gone = new Map<string, number>();
  for (const [p, k] of a) { if (!b.has(p)) gone.set(k, (gone.get(k) ?? 0) + 1); else if (b.get(p) !== k) n++; }
  for (const [p, k] of b) {
    if (a.has(p)) continue;
    n++;
    const left = gone.get(k) ?? 0;
    if (left) gone.set(k, left - 1);
  }
  for (const left of gone.values()) n += left;
  return n;
}

/**
 * A path the sync never carries, in a line or in a folder (SY21): one with a part outside the names every disk the Hub
 * runs on takes alike. A part is refused when it is empty, `.` or `..`, holds a control character, a backslash or `:`, ends in a
 * dot or a space, is a name Windows reserves (`CON`, `NUL`, `COM1`, ...; with any extension), is longer than 255 bytes, or
 * is `.git` in any case or form git or a disk takes for it (characters HFS+ ignores, the short name `git~1`; git's
 * verify_path, core.protectHFS and core.protectNTFS); and a path is refused when longer than 1024 bytes or absolute.
 * The same check guards what a folder sends, what the reference takes and what a line writes.
 */
export function refusedName(path: string): boolean {
  if (Buffer.byteLength(path) > 1024) return true;
  return path.split("/").some((part) => {
    if (part === "" || part === "." || part === ".." || /[\u0000-\u001f\u007f\\:]|[. ]$/.test(part) || Buffer.byteLength(part) > 255) return true;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)) return true;
    const p = part.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, "").toLowerCase();
    return p === ".git" || p === "git~1";
  });
}

/** A name as a disk that ignores case and how letters are composed (APFS, HFS+) sees it. */
const fold = (path: string) => path.normalize("NFD").toLowerCase();

/**
 * The paths, taken in `order`, that name a file or folder whose name differs only in case (or in how its letters are
 * composed) from one taken earlier in the same folder: two names one disk cannot keep apart.
 */
function caseClashes(order: Iterable<string>): Set<string> {
  const named = new Map<string, string>(), out = new Set<string>();
  for (const p of order) {
    const parts = p.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join("/"), was = named.get(fold(at));
      if (was === undefined) named.set(fold(at), at);
      else if (was !== at) { out.add(p); break; }
    }
  }
  return out;
}

/**
 * The paths of `tree` that `first` lacks and that differ only in case from one of `first`'s still in `tree`, or from
 * an earlier one of their own: the names refused where two lines meet, the line's own names kept first (SY21).
 */
function caseRefused(tree: Tree, first: Tree): string[] {
  const kept = [...first.keys()].filter((p) => tree.has(p)), added = [...tree.keys()].filter((p) => !first.has(p)).sort();
  return [...caseClashes([...kept, ...added])].filter((p) => !first.has(p));
}

/**
 * Whether a line's files hold a name the sync refuses, two names one disk cannot keep apart, or a file where another
 * file has a folder. No line this Hub makes does: `save` refuses the names and `joinTrees` settles the file and folder.
 */
export function unfit(tree: Tree): boolean {
  if ([...tree.keys()].some(refusedName) || caseClashes(tree.keys()).size) return true;
  const folders = new Set<string>();
  for (const p of tree.keys()) for (let i = p.indexOf("/"); i >= 0; i = p.indexOf("/", i + 1)) folders.add(p.slice(0, i));
  return [...tree.keys()].some((p) => folders.has(p));
}

/**
 * A commit of `files` on `parents`, every file a pointer to its key, and the names it left out: each refused name, and
 * each one git left out of the commit itself, which it does with no error for a name its own rules refuse (git-update-
 * index, "Ignoring path"), rules that differ by version and setting. So what was committed is read back, never assumed.
 */
async function commitOf(f: Files, wanted: Tree, parents: string[], message: string): Promise<{ commit: string; tree: Tree; dropped: string[] }> {
  const g = f.opened.git;
  const scratch = tmpPath(f.home, "commit");
  mkdirSync(scratch, { mode: 0o700 });
  const env = { GIT_INDEX_FILE: join(scratch, "index") };
  const files: Tree = new Map([...wanted].filter(([p]) => !refusedName(p)));
  try {
    // The pointers git does not hold yet, written as blobs (git-hash-object, --stdin-paths --no-filters).
    const keys = [...new Set(files.values())];
    if (keys.length) {
      const checked = await g(["cat-file", "--batch-check"], { stdin: new TextEncoder().encode(keys.map(blobId).join("\n") + "\n") });
      must(checked.code === 0);
      const lines = checked.out.split("\n");
      const absent = keys.filter((_, i) => lines[i]?.endsWith(" missing"));
      if (absent.length) {
        const paths = absent.map((k, i) => { const p = join(scratch, `p${i}`); writeInHome(f.home, p, pointer(k), { fresh: true }); return p; });
        must((await g(["hash-object", "-w", "--no-filters", "--stdin-paths"], { stdin: new TextEncoder().encode(paths.join("\n") + "\n") })).code === 0);
      }
    }
    const lines = [...files].map(([path, key]) => `100644 ${blobId(key)}\t${path}`);
    if (lines.length) must((await g(["update-index", "-z", "--add", "--index-info"], { env, stdin: new TextEncoder().encode(lines.join("\0") + "\0") })).code === 0);
    const tree = await g(["write-tree"], { env });
    must(tree.code === 0);
    const named = await g(["ls-tree", "-r", "-z", "--name-only", "--full-tree", tree.out.trim()]);
    must(named.code === 0);
    const kept = new Set(named.out.split("\0").filter(Boolean));
    const made = await g(["commit-tree", tree.out.trim(), ...parents.flatMap((p) => ["-p", p]), "-m", message]);
    must(made.code === 0);
    return { commit: made.out.trim(), tree: new Map([...files].filter(([p]) => kept.has(p))), dropped: [...wanted.keys()].filter((p) => !kept.has(p)) };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

async function headOf(f: Files): Promise<string | null> {
  const r = await f.opened.git(["rev-parse", "--verify", "--quiet", "refs/heads/main"]);
  return r.code === 0 ? r.out.trim() : null;
}
const moveHead = async (f: Files, to: string, from: string | null) =>
  must((await f.opened.git(["update-ref", "refs/heads/main", to, ...(from ? [from] : [ZERO])])).code === 0);
const ZERO = "0".repeat(40);

/** The name a version keeps when two copies changed one file: its key's start before the extension, so both stay. */
function variant(path: string, key: string): string {
  const name = basename(path), suffix = `.variant-${key.slice(-64, -56)}`;
  // The name stays within the names the sync carries (255 bytes a part, 1024 a path): the stem is cut, whole letters at
  // a time, and an extension too long to leave the stem room goes with it; where the folder leaves no room at all, the
  // version is kept in the nearest folder above that does. Never dropped for its length.
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const at = dir === "." ? "" : `${dir}/`, room = Math.min(255, 1024 - Buffer.byteLength(at)) - suffix.length;
    for (const ext of [extname(name), ""]) {
      const fits = cut(basename(name, ext), room - Buffer.byteLength(ext));
      if (fits !== null) return `${at}${fits}${suffix}${ext}`;
    }
    if (!at) return suffix.slice(1);
  }
}
/** `text` cut to at most `bytes` bytes of whole code points; null when not even nothing fits. */
function cut(text: string, bytes: number): string | null {
  if (bytes < 0) return null;
  let out = "";
  for (const ch of text) { if (Buffer.byteLength(out + ch) > bytes) break; out += ch; }
  return out;
}

/**
 * Two lines of files joined against their common start (SY21 SY04): a file both changed keeps both versions under
 * variant names, one changed and one removed keeps the changed one, so no join ever removes or overwrites a version.
 * A file on one side where the other has a folder of the same name keeps its version under a variant name too.
 */
export function joinTrees(base: Tree, ours: Tree, theirs: Tree): Tree {
  const out: Tree = new Map();
  for (const p of new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])) {
    const b = base.get(p), o = ours.get(p), t = theirs.get(p);
    if (o === t) { if (o) out.set(p, o); continue; }
    if (o === b) { if (t) out.set(p, t); continue; }
    if (t === b) { if (o) out.set(p, o); continue; }
    if (!o || !t) { out.set(p, (o ?? t)!); continue; }
    out.set(variant(p, o), o); out.set(variant(p, t), t);
  }
  const folders = new Set<string>();
  for (const p of out.keys()) for (let i = p.indexOf("/"); i >= 0; i = p.indexOf("/", i + 1)) folders.add(p.slice(0, i));
  for (const [p, k] of [...out]) if (folders.has(p)) { out.delete(p); out.set(variant(p, k), k); }
  return out;
}

/**
 * The commit that holds both `ours` and `theirs`, or the one that already does; and the names of `ours` left out of it
 * because they differ only in case from one of `theirs`.
 */
async function joined(f: Files, ours: string | null, theirs: string): Promise<{ commit: string; refused: string[] }> {
  const g = f.opened.git;
  if (!ours || ours === theirs) return { commit: theirs, refused: [] };
  if ((await g(["merge-base", "--is-ancestor", theirs, ours])).code === 0) return { commit: ours, refused: [] };
  if ((await g(["merge-base", "--is-ancestor", ours, theirs])).code === 0) return { commit: theirs, refused: [] };
  const base = await g(["merge-base", ours, theirs]);
  const [b, o, t] = await Promise.all([base.code === 0 ? treeOf(f, base.out.trim()) : new Map() as Tree, treeOf(f, ours), treeOf(f, theirs)]);
  must(!!b && !!o && !!t);
  const tree = joinTrees(b!, o!, t!), refused = caseRefused(tree, t!);
  for (const p of refused) tree.delete(p);
  return { commit: (await commitOf(f, tree, [ours, theirs], "Merged files")).commit, refused };
}

// ---- The folder, as the Hub last left it.

/** A file as this copy last saw it in the folder: its key, and its size, time and inode, so it is hashed only when one changed. */
interface Seen { key: string; size: number; mtimeMs: number; ino: number }
/**
 * The folder at this copy's last synced state: which folder it was, by the stamp the Hub put on it and its inode, or by
 * device, inode and birth time where no stamp could be put; and each file it held then.
 */
interface Kept { folder: string; ino?: number; stamp?: string | null; files: Record<string, Seen> }
/** A file the sync leaves where it is, and why; reported once, for as long as it stays so (SY08). */
export interface BadFile { file: string; why: "name" | "link" | "unreadable" | "unwritable" | "missing" | "damaged" }

const keptFile = (f: Files) => join(f.gitDir, "imprnt-folder.json");
function readKept(f: Files): Kept | null {
  if (linkFree(f.home.root, keptFile(f), "file") !== "ok") return null;
  try {
    const k = JSON.parse(readFileSync(keptFile(f), "utf8")) as Kept;
    if (typeof k.folder !== "string" || !k.files || typeof k.files !== "object") return null;
    // Only names the sync carries are ever written or removed from the record's word.
    for (const p of Object.keys(k.files)) if (refusedName(p)) delete k.files[p];
    return k;
  } catch { return null; }
}
const writeKept = (f: Files, k: Kept) => writeInHome(f.home, keptFile(f), JSON.stringify(k), { mode: 0o600 });
const same = (s: Stats, seen: Seen | undefined) => !!seen && s.isFile() && s.size === seen.size && s.mtimeMs === seen.mtimeMs && s.ino === seen.ino;
const seenOf = (s: Stats, key: string): Seen => ({ key, size: s.size, mtimeMs: s.mtimeMs, ino: s.ino });
const statOf = (path: string) => { try { return lstatSync(path); } catch { return null; } };

// The stamp is an extended attribute on the folder (getxattr(2), setxattr(2); APFS and ext4 both keep them), read and
// written without following a link. A remade folder lacks it, whatever inode or birth time the disk hands it.
const STAMP = "user.imprnt.folder";
type Xattr = { get(path: string): string | null; set(path: string, value: string): boolean };
let xattr: Xattr | null | undefined;
function xattrs(): Xattr | null {
  if (xattr !== undefined) return xattr;
  try {
    const c = (s: string) => Buffer.from(`${s}\0`);
    const name = c(STAMP);
    if (process.platform === "darwin") {
      const XATTR_NOFOLLOW = 1;
      const lib = dlopen("/usr/lib/libSystem.B.dylib", {
        getxattr: { args: ["ptr", "ptr", "ptr", "u64", "u32", "i32"], returns: "i64" },
        setxattr: { args: ["ptr", "ptr", "ptr", "u64", "u32", "i32"], returns: "i32" },
      });
      xattr = {
        get(path) { const b = Buffer.alloc(128); const n = Number(lib.symbols.getxattr(c(path), name, b, 128, 0, XATTR_NOFOLLOW)); return n > 0 ? b.subarray(0, n).toString() : null; },
        set(path, v) { const b = Buffer.from(v); return lib.symbols.setxattr(c(path), name, b, b.length, 0, XATTR_NOFOLLOW) === 0; },
      };
    } else if (process.platform === "linux") {
      const lib = dlopen("libc.so.6", {
        lgetxattr: { args: ["ptr", "ptr", "ptr", "u64"], returns: "i64" },
        lsetxattr: { args: ["ptr", "ptr", "ptr", "u64", "i32"], returns: "i32" },
      });
      xattr = {
        get(path) { const b = Buffer.alloc(128); const n = Number(lib.symbols.lgetxattr(c(path), name, b, 128)); return n > 0 ? b.subarray(0, n).toString() : null; },
        set(path, v) { const b = Buffer.from(v); return lib.symbols.lsetxattr(c(path), name, b, b.length, 0) === 0; },
      };
    } else xattr = null;
  } catch { xattr = null; }
  return xattr;
}
const stampOf = (dir: string) => { try { return xattrs()?.get(dir) ?? null; } catch { return null; } };
/** Puts a new stamp on the folder: its value, or null where the disk or system takes none. */
function stamp(dir: string): string | null {
  const v = crypto.randomUUID();
  try { return xattrs()?.set(dir, v) && stampOf(dir) === v ? v : null; } catch { return null; }
}

/**
 * Whether the folder is the one the record was made of (SY06): its stamp and its inode both as recorded, so a remade
 * folder never is, nor a copy of the folder restored or moved with its attributes. Where no stamp could be put, its
 * device, inode and birth time, and only with a birth time: without one nothing tells a remade folder from the old one
 * on a disk that hands an inode out again (ext4), so it counts as remade and removes nothing.
 */
export function sameFolder(k: { folder: string; ino?: number; stamp?: string | null } | null, s: { dev: number; ino: number; birthtimeMs: number }, mark: string | null): boolean {
  if (!k) return false;
  if (k.stamp) return mark === k.stamp && k.ino === s.ino;
  return s.birthtimeMs > 0 && k.folder === `${s.dev}:${s.ino}:${s.birthtimeMs}`;
}

/** Whether `path` is a bad file's or lies under one: the sync neither reads it nor writes it (SY08). */
const heldBy = (bad: BadFile[]) => (path: string) => bad.some((b) => b.file !== "" && (path === b.file || path.startsWith(`${b.file}/`)));

/** The folder's plain files and their stats, never following a link (IH22); what cannot be synced is listed apart. */
function walk(dir: string): { files: Map<string, Stats>; bad: BadFile[] } {
  const files = new Map<string, Stats>(), bad: BadFile[] = [];
  const go = (rel: string): void => {
    let names: string[];
    try { names = readdirSync(rel ? join(dir, rel) : dir).sort(); } catch (e) { if (!rel) throw e; bad.push({ file: rel, why: "unreadable" }); return; }
    for (const name of names) {
      const path = rel ? `${rel}/${name}` : name;
      let s: Stats;
      // A file listed but not looked at (a folder with no search permission) is unreadable, never gone: only one that
      // vanished since the listing is (SY21).
      try { s = lstatSync(join(dir, path)); } catch (e) { if ((e as { code?: string }).code !== "ENOENT") bad.push({ file: path, why: "unreadable" }); continue; }
      if (s.isSymbolicLink() || !(s.isFile() || s.isDirectory())) bad.push({ file: path, why: "link" });
      else if (refusedName(path)) bad.push({ file: path, why: "name" });
      else if (s.isDirectory()) go(path);
      else files.set(path, s);
    }
  };
  go("");
  return { files, bad };
}

/** A file's key, read once; null when it cannot be read. */
async function keyOfFile(path: string, signal: AbortSignal): Promise<string | null> {
  try { return await keyOfStream(Bun.file(path).stream(), signal); } catch (e) { if (signal.aborted) throw e; return null; }
}

/**
 * Saves the folder as it is now, one commit when something changed (SY21). A file is new, changed or moved by its
 * size, time and inode against the folder as the sync last left it, and hashed only then. The folder's changes are
 * joined with this copy's line from that last state, as another copy's are: a file the folder held then and lacks now is
 * removed, a version the line holds that never reached the folder (its bytes not here yet) stays the line's and is never
 * taken back by the older file still in the folder, and a file changed on both sides keeps both versions. A file the sync
 * cannot read now, or one under a folder it cannot read or a link, keeps its last version (SY08). A folder that is not
 * the one the sync last left, remade, restored or never seen, removes nothing: its files are joined with the line as if
 * they came from another copy. A folder the sync left that is now empty is a removal of each file, as taking back the
 * last shared file is (SZ12); the reference keeps their bytes as it keeps any older version (SY26). A name git leaves out of the commit stays in the folder,
 * reported, and is never recorded, so never removed.
 */
async function save(f: Files, dir: string): Promise<{ kept: Kept; bad: BadFile[]; saved: boolean }> {
  const before = readKept(f), s = lstatSync(dir);
  const fresh = !sameFolder(before, s, stampOf(dir));
  const mark = fresh || !before?.stamp ? stamp(dir) : before.stamp;
  const { files, bad } = walk(dir);
  const head = await headOf(f);
  const headTree = head ? await treeOf(f, head) : new Map() as Tree;
  must(!!headTree);
  const last = fresh ? {} : before!.files;
  const moved = new Map(Object.values(last).map((s) => [`${s.ino}:${s.size}:${s.mtimeMs}`, s.key]));
  const now: Tree = new Map(), seen: Record<string, Seen> = {};
  for (const [path, s] of files) {
    const key = same(s, last[path]) ? last[path]!.key : moved.get(`${s.ino}:${s.size}:${s.mtimeMs}`) ?? await keyOfFile(join(dir, path), f.signal);
    if (!key) { bad.push({ file: path, why: "unreadable" }); continue; }
    now.set(path, key); seen[path] = seenOf(s, key);
  }
  const held = heldBy(bad);
  for (const [path, s] of Object.entries(last)) if (!now.has(path) && held(path)) { now.set(path, s.key); seen[path] = s; }
  const tree = joinTrees(new Map(Object.entries(last).map(([p, s]) => [p, s.key])), now, headTree!);
  // A name of the folder's that differs only in case from one the line holds, or from an earlier one of its own, is
  // refused like any name outside the envelope: never sent, never recorded, so never removed (SY21).
  for (const p of caseRefused(tree, headTree!)) {
    tree.delete(p);
    if (seen[p]) { delete seen[p]; bad.push({ file: p, why: "name" }); }
  }
  let saved = false;
  if (!sameTree(tree, headTree!)) {
    const made = await commitOf(f, tree, head ? [head] : [], "Saved files");
    for (const p of made.dropped) if (seen[p]) { delete seen[p]; bad.push({ file: p, why: "name" }); }
    if (!sameTree(made.tree, headTree!)) { await moveHead(f, made.commit, head); saved = true; }
  }
  const kept: Kept = { folder: `${s.dev}:${s.ino}:${s.birthtimeMs}`, ino: s.ino, stamp: mark, files: seen };
  writeKept(f, kept);
  return { kept, bad, saved };
}

/**
 * Where `rel` lies in the folder at `root`: each folder on the way a real folder, made when `make` and missing, never a
 * link, and the place inside `root`; else why not (IH22).
 */
function inFolder(root: string, rel: string, make: boolean): { to: string } | { why: "name" | "link" | "unwritable" | "absent" } {
  if (refusedName(rel)) return { why: "name" };
  const parts = rel.split("/");
  let at = root;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    let s = statOf(at);
    if (!s) {
      if (!make) return { why: "absent" };
      try { mkdirSync(at, { mode: 0o700 }); } catch { return { why: "unwritable" }; }
      s = statOf(at);
    }
    if (!s || s.isSymbolicLink()) return { why: "link" };
    if (!s.isDirectory()) return { why: "unwritable" };
  }
  const to = join(at, parts.at(-1)!);
  return to.startsWith(root + sep) ? { to } : { why: "name" };
}

/**
 * Copies a stored file to `to` as a read-only file of its own: made in the Hub's own folder and moved into place whole,
 * or, where that folder is on another disk than the files, in the Hub's folder of the person; never in the files folder.
 * Moved only while `unchanged` still says the place is as the save saw it, checked after the copy, so a person's edit
 * made meanwhile is never written over: the next save keeps it as a version of its own.
 */
function arrive(home: Home, spare: string, from: string, to: string, unchanged: () => boolean): "placed" | "changed" | "unwritable" {
  for (const dir of [tmpRoot(home), spare]) {
    if (dir === spare) {
      const there = linkFree(home.root, spare);
      if (there === "refused") return "unwritable";
      if (there === "absent") { try { mkdirSync(spare, { mode: 0o700 }); } catch { return "unwritable"; } }
    }
    const tmp = join(dir, `${process.pid}-arriving-${crypto.randomUUID()}`);
    try {
      copyFileSync(from, tmp, constants.COPYFILE_EXCL);
      chmodSync(tmp, 0o444);
      if (!unchanged()) return "changed";
      renameSync(tmp, to);
      return "placed";
    } catch (e) { if ((e as { code?: string }).code !== "EXDEV") return "unwritable"; } finally { rmSync(tmp, { force: true }); }
  }
  return "unwritable";
}

/**
 * Brings the folder to `tree`, one file at a time: each file whose key differs from what the folder held is written as a
 * read-only copy of the stored bytes (DC26), never a link to them, so a write to it never reaches a stored version; each
 * file the folder held that `tree` lacks is removed. A file is written or removed only while it is still as the save saw
 * it; else it is left for the next save. A file under a bad one (`skip`), and `absent` keys, are left out. A name the
 * sync refuses, a link on the way or a place it cannot write is left out and returned, and the other files go on (SY08).
 */
function place(home: Home, dir: string, spare: string, kept: Kept, tree: Tree, sources: Map<string, string>, absent: Set<string>, skip: (p: string) => boolean): BadFile[] {
  const left: BadFile[] = [], root = realpathSync(dir);
  for (const p of Object.keys(kept.files).filter((p) => !tree.has(p) && !skip(p))) {
    const at = inFolder(root, p, false);
    if ("why" in at) { if (at.why === "absent") delete kept.files[p]; continue; }
    const s = statOf(at.to);
    if (s && !same(s, kept.files[p])) continue;
    if (s) { try { rmSync(at.to); } catch { left.push({ file: p, why: "unwritable" }); continue; } }
    delete kept.files[p];
    for (let d = dirname(p); d !== "."; d = dirname(d)) { try { rmdirSync(join(root, d)); } catch { break; } }
  }
  for (const [p, key] of tree) {
    if (kept.files[p]?.key === key || absent.has(key) || skip(p)) continue;
    const at = inFolder(root, p, true);
    if ("why" in at) { left.push({ file: p, why: at.why === "absent" ? "unwritable" : at.why }); continue; }
    const done = arrive(home, spare, sources.get(key)!, at.to, () => { const s = statOf(at.to); return s ? same(s, kept.files[p]) : kept.files[p] === undefined; });
    if (done === "unwritable") left.push({ file: p, why: "unwritable" });
    if (done === "placed") kept.files[p] = seenOf(lstatSync(at.to), key);
  }
  return left;
}

// ---- The reference: on the main machine by path, else through the Board.

interface Reference {
  /** Fetches the reference's line into `refs/remotes/hub/main`; its commit, or null while it has none. */
  fetch(f: Files): Promise<string | null>;
  missing(keys: Set<string>): Promise<Set<string>>;
  /** A key's bytes from byte `from` on, or null when the reference does not hold them. */
  get(key: string, from: number): Promise<ReadableStream<Uint8Array> | null>;
  /** Sends a key's bytes, from where the reference's part of them stops: false when they were not the key's. */
  put(key: string, path: string): Promise<boolean>;
  /** Moves the reference's line to this copy's, only forward; false when it moved meanwhile or refused it. */
  push(f: Files): Promise<boolean>;
  head(f: Files): Promise<string | null>;
}

/**
 * Whether a reference takes `commit` as its line (SY21): every commit it adds holds only pointers, under names the sync
 * carries and no disk mixes up (`unfit`), so no line ever writes outside a files folder or into a `.git` on any machine,
 * and every key they name that the reference's line does not name yet is held there by fresh proof, so no name ever
 * travels ahead of its bytes, in the tip or in the history beneath it. A key the line already names and the reference
 * lost is no reason to refuse: the copies that hold it send it again.
 */
export async function takes(ref: Files, commit: string, env?: Record<string, string>): Promise<boolean> {
  const head = await headOf(ref);
  const named = head ? new Set((await treeOf(ref, head))?.values() ?? []) : new Set<string>();
  const listed = await ref.opened.git(["rev-list", commit, ...(head ? [`^${head}`] : []), "--"], env ? { env } : {});
  if (listed.code !== 0) return false;
  const keys = new Set<string>();
  for (const c of listed.out.split("\n").filter(Boolean)) {
    const tree = await treeOf(ref, c, env);
    if (!tree || unfit(tree)) return false;
    for (const k of tree.values()) if (!named.has(k)) keys.add(k);
  }
  return (await missingAt(ref, [...keys])).size === 0;
}

function localReference(ref: Files): Reference {
  return {
    async fetch(f) {
      if (!(await headOf(ref))) return null;
      must((await f.opened.git(["fetch", "--quiet", "--no-tags", ref.gitDir, "+refs/heads/main:refs/remotes/hub/main"])).code === 0);
      return (await f.opened.git(["rev-parse", "refs/remotes/hub/main"])).out.trim();
    },
    missing: (keys) => missingAt(ref, keys),
    async get(key, from) { const at = await stored(ref, key); return at ? Bun.file(at).slice(from).stream() : null; },
    put: (key, path) => receive(ref, key, Bun.file(path).stream(), true),
    // The reference takes the copy's line into a side name with git's own fetch, so no hook of a receiving git runs,
    // and moves its line there only forward and only once it holds every new key.
    async push(f) {
      const g = ref.opened.git, side = "refs/imprnt/incoming";
      if ((await g(["fetch", "--quiet", "--no-tags", f.gitDir, `+refs/heads/main:${side}`])).code !== 0) return false;
      try {
        const now = (await g(["rev-parse", side])).out.trim(), was = await headOf(ref);
        if (was && (await g(["merge-base", "--is-ancestor", was, now])).code !== 0) return false;
        if (!await takes(ref, now)) return false;
        return (await g(["update-ref", "refs/heads/main", now, was ?? ZERO])).code === 0;
      } finally { await g(["update-ref", "-d", side]); }
    },
    head: () => headOf(ref),
  };
}

function boardReference(base: string, home: Home, signal: AbortSignal): Reference {
  const headers = { authorization: keyPairs(home)[0]?.[1].slice("Authorization: ".length) ?? "" };
  const call = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal, redirect: "error" });
  const head = async (f: Files) => {
    const r = await f.opened.git(["ls-remote", base, "refs/heads/main"]);
    must(r.code === 0);
    return r.out.split(/\s/)[0] || null;
  };
  return {
    async fetch(f) {
      if (!(await head(f))) return null;
      must((await f.opened.git(["fetch", "--quiet", "--no-tags", base, "+refs/heads/main:refs/remotes/hub/main"])).code === 0);
      return (await f.opened.git(["rev-parse", "refs/remotes/hub/main"])).out.trim();
    },
    async missing(keys) {
      const r = await call("/missing", { method: "POST", body: [...keys].join("\n") });
      must(r.ok);
      return new Set((await r.text()).split("\n").filter(Boolean));
    },
    async get(key, from) {
      const r = await call(`/content?key=${encodeURIComponent(key)}`, from ? { headers: { range: `bytes=${from}-` } } : {});
      if (r.status === 404) { await r.body?.cancel(); return null; }
      if (r.status !== (from ? 206 : 200) || r.body === null) { await r.body?.cancel(); must(false); }
      return r.body!;
    },
    // The main machine says how much of the key it holds from a transfer a round cut off, and only the rest goes.
    async put(key, path) {
      const part = await call(`/part?key=${encodeURIComponent(key)}`);
      const text = part.ok ? await part.text() : (await part.body?.cancel(), "");
      const from = /^\d+$/.test(text) ? Number(text) : -1;
      must(from >= 0 && from <= Bun.file(path).size);
      const r = await call(`/content?key=${encodeURIComponent(key)}&from=${from}`, { method: "PUT", body: Bun.file(path).slice(from).stream() });
      await r.body?.cancel();
      if (r.status === 422) return false;
      must(r.status === 204);
      return true;
    },
    async push(f) { return (await f.opened.git(["push", "--quiet", base, "refs/heads/main:refs/heads/main"])).code === 0; },
    head,
  };
}

/** The pause before a copy tries again in its round, after another machine moved the reference or a request failed. */
const AGAIN_MS = 200;

export interface FilesResult {
  safe: boolean;
  /**
   * The file changes this copy sent to the reference's line and took into its folder (SY23): a file added, changed or
   * removed counts once, and so does a file moved; bytes that travel are not changes of their own.
   */
  sent: number; taken: number;
  /** Files only this machine holds that the sync cannot send: retirement waits for them (IH30). */
  unsent: boolean;
  /** The files the sync left where they are, each once (SY08); null when the round did not get to look. */
  bad: BadFile[] | null;
}

/**
 * One copy's files, with its reference (SY21): save, take what the reference has and this copy does not, bytes first
 * and names after, send what this copy has and the reference does not, bytes first and names after, then prove the
 * reference holds every file of this copy and every version stored here. Up to `tries` times when another machine sent
 * first, the main machine was busy or a file changed meanwhile (SY14). One file that cannot be synced is left where it
 * is and reported, and the others sync (SY08). Safe only on that fresh proof (IH30). On the main machine, a round that
 * synced then drops the reference's versions older than it keeps (SY26), dated on `clock`.
 */
export async function syncFiles(home: Home, sql: SQL, programs: Machine, c: Copy, tries: number, signal: AbortSignal, clock: Clock): Promise<FilesResult> {
  let sent = 0, taken = 0, bad: BadFile[] | null = null;
  const unsafe = (): FilesResult => ({ safe: false, sent, taken, unsent: true, bad });
  try {
    const board = c.remote !== null && /^https?:/.test(c.remote);
    const local = board ? null : await openReference(home, programs, c.kind, c.person, signal);
    const ref = local ? localReference(local) : boardReference(`${c.remote}/annex`, home, signal);
    const dir = filesDir(c), gitDir = copyGitDir(home, c);
    const at = linkFree(home.root, dir);
    if (at === "refused") return unsafe();
    if (at === "absent") {
      // A folder never made here waits for the reference's first files; a removed one is made again and filled (H1).
      if (linkFree(home.root, gitDir) === "absent" && !(board ? await boardHas(`${c.remote}/annex/present`, home, signal) : await localReferenceHead(home, programs, c, signal))) return { safe: true, sent, taken, unsent: false, bad: [] };
      mkdirSync(dir, { mode: 0o700 });
    }
    const f = await openFiles(home, programs, gitDir, keyPairs(home), signal);
    // What a stopped round left on its way is removed first (SY17).
    for (const d of [tmpRoot(home), spareFolder(home, c)]) cleanLeftovers(home, d);
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt) { await Bun.sleep(AGAIN_MS); signal.throwIfAborted(); }
      const tried = await attemptOnce(f, ref, dir).catch((e) => { if (signal.aborted) throw e; return null; });
      if (tried && local) await expire(local, clock.now().getTime(), await lastSynced(sql, c));
      if (tried) return tried;
    }
    return unsafe();
  } catch { return unsafe(); }

  async function attemptOnce(f: Files, ref: Reference, dir: string): Promise<FilesResult | null> {
    const saved = await holdingVault(home, c.path, null, () => save(f, dir));
    if (!saved) return null;
    const found = [...saved.bad];
    const skip = heldBy(saved.bad);
    let kept = saved.kept;
    const theirs = await ref.fetch(f);
    const head = await headOf(f);
    const join = theirs ? await joined(f, head, theirs) : { commit: head, refused: [] };
    let target = join.commit;
    let tree = target ? await treeOf(f, target) : new Map() as Tree;
    must(!!tree);
    // A name of this folder's the join refused stays in the folder, out of the record so nothing removes it, reported.
    const refused = join.refused.filter((p) => kept.files[p]);
    for (const p of refused) { delete kept.files[p]; found.push({ file: p, why: "name" }); }
    // A version only this folder holds is never written over or removed by a line: the reference lacking it, it is kept
    // in the line, beside the incoming version or under its own name, and so sent before anything replaces it.
    const inLine = new Set(tree!.values()), keep: Tree = new Map(tree!);
    const risky = Object.entries(kept.files).filter(([p, s]) => !skip(p) && tree!.get(p) !== s.key && !inLine.has(s.key));
    const gone = risky.length ? await ref.missing(new Set(risky.map(([, s]) => s.key))) : new Set<string>();
    for (const [p, s] of risky) if (gone.has(s.key)) keep.set(keep.has(p) || caseRefused(new Map([...keep, [p, s.key]]), keep).length ? variant(p, s.key) : p, s.key);
    // A line this copy takes as it is still gets a file and a folder of one name settled, as any line it makes does.
    const settled = joinTrees(keep, keep, keep);
    if (!sameTree(settled, tree!)) {
      const made = await commitOf(f, settled, target ? [target] : [], "Kept files apart");
      target = made.commit; tree = made.tree;
    }
    // Bytes first: a file shows in the folder only once its bytes are stored here, never as anything else.
    const wants = [...tree!].filter(([p, k]) => kept.files[p]?.key !== k && !skip(p) && !refusedName(p));
    const needed = new Set(wants.map(([, k]) => k));
    dropParts(f, needed);
    const sources = await located(f, needed);
    const absent = new Set<string>();
    for (const key of needed) {
      if (sources.has(key)) continue;
      if (await fromFolder(f, dir, kept, key) || await fromReference(f, ref, key)) { const at = await stored(f, key); if (at) { sources.set(key, at); continue; } }
      absent.add(key);
    }
    for (const [p, k] of wants) if (absent.has(k)) found.push({ file: p, why: "missing" });
    const placed = await holdingVault(home, c.path, null, async () => {
      const now = readKept(f);
      if (!now || now.folder !== kept.folder || now.stamp !== kept.stamp) return null;
      for (const p of refused) delete now.files[p];
      const before: Tree = new Map(Object.entries(now.files).map(([p, s]) => [p, s.key]));
      const left = place(home, dir, spareFolder(home, c), now, tree!, sources, absent, skip);
      taken += changes(before, new Map(Object.entries(now.files).map(([p, s]) => [p, s.key])));
      if (target && target !== head) await moveHead(f, target, head);
      writeKept(f, now);
      kept = now;
      return left;
    });
    if (!placed) return null;
    found.push(...placed);
    // Send: every file of this copy and every version stored here, so a removed or replaced one is never left only here.
    let mine = await headOf(f);
    const theirsTree = theirs ? (await treeOf(f, theirs))! : new Map() as Tree, named = new Set(theirsTree.values());
    const lost = new Set([...absent].filter((k) => named.has(k)));
    const wanted = new Set([...(mine ? (await treeOf(f, mine))!.values() : []), ...await storedKeys(f)]);
    for (const key of await ref.missing(wanted)) {
      if (lost.has(key)) continue;
      let path = await stored(f, key);
      if (!path && await fromFolder(f, dir, kept, key)) path = await stored(f, key);
      // A file named in this copy's line whose bytes are here no more: changed or removed since the save, saved again first.
      if (!path) return null;
      if (await ref.put(key, path)) continue;
      // Refused: git-annex's own check says whether the bytes here are their key's. If they are, the round tries
      // again; if not, the check sets them aside and the file is reported (git-annex-fsck).
      if ((await f.opened.annex(["fsck", "--numcopies=1", `--key=${key}`])).code === 0) return null;
      const file = Object.entries(kept.files).find(([, s]) => s.key === key)?.[0];
      // A file still in the folder is read from there again next try; an earlier version stored here is gone.
      if (file) return null;
      found.push({ file: "", why: "damaged" });
    }
    // A commit of an earlier try that names a version whose bytes went before they were sent (the file was written
    // again) is folded into the tip, so the line never names bytes no copy holds, not even in its history.
    if (mine && mine !== theirs) {
      const early = (await f.opened.git(["rev-list", mine, ...(theirs ? [`^${theirs}`] : []), "--"])).out.split("\n").filter(Boolean);
      const names = new Set<string>();
      for (const c of early) for (const k of (await treeOf(f, c))?.values() ?? []) if (!lost.has(k)) names.add(k);
      if ((await ref.missing(names)).size) {
        const tip = (await commitOf(f, (await treeOf(f, mine))!, theirs ? [theirs] : [], "Saved files")).commit;
        await moveHead(f, tip, mine);
        mine = tip;
      }
    }
    if (mine && mine !== theirs) {
      if (!(await ref.push(f))) return null;
      sent += changes(theirsTree, (await treeOf(f, mine))!);
    }
    const proof = new Set([...(mine ? (await treeOf(f, mine))!.values() : []), ...await storedKeys(f)].filter((k) => !lost.has(k)));
    if ((await ref.missing(proof)).size) return null;
    if (mine && (await ref.head(f)) !== mine) return null;
    // Only the reference keeps history: bytes stored here go once it holds them (git-annex-dropkey).
    const held = await storedKeys(f);
    if (held.length) await f.opened.annex(["dropkey", "--force", "--batch"], { stdin: new TextEncoder().encode(held.join("\n") + "\n") });
    bad = found;
    // Only a file this folder holds that the sync cannot carry is unsent; one that could not arrive is at the reference.
    return { safe: true, sent, taken, unsent: refused.length > 0 || saved.bad.some((b) => b.why === "name" || b.why === "unreadable"), bad };
  }

  /** Stores a key here from the folder's file that held it at the save, read again and checked; false when it changed since. */
  async function fromFolder(f: Files, dir: string, kept: Kept, key: string): Promise<boolean> {
    const path = Object.entries(kept.files).find(([p, s]) => s.key === key && linkFree(home.root, join(dir, p), "file") === "ok")?.[0];
    if (!path) return false;
    try { return await receive(f, key, Bun.file(join(dir, path)).stream()); } catch (e) { if (signal.aborted) throw e; return false; }
  }

  /** Stores a key here from the reference, from where a part of it a cut-off round left stops (SY17). */
  async function fromReference(f: Files, ref: Reference, key: string): Promise<boolean> {
    const from = partOf(f, key);
    const stream = await ref.get(key, from);
    return !!stream && await receivePart(f, key, from, stream) === "done";
  }
}

/**
 * The earliest last good round of an added machine's copy of what a reference holds, a vault's or the zone's (every
 * person's zone copy has the one reference); a copy never made there does not count, and one never synced counts as
 * never. No added machine with such a copy: no limit.
 */
async function lastSynced(sql: SQL, c: Copy): Promise<number> {
  const rows = await sql`select s.last_ok_at from sync_copies s join machines m on m.machine = s.machine
                         where m.kind = 'added' and m.state = 'joined' and ${c.kind === "zone" ? sql`s.copy like 'zone:%'` : sql`s.copy = ${c.id}`}` as { last_ok_at: Date | null }[];
  return rows.reduce((at, r) => Math.min(at, r.last_ok_at ? new Date(r.last_ok_at).getTime() : -Infinity), Infinity);
}

/** Whether the main machine's reference holds anything yet: true, false on its 204, and a throw on any other answer. */
async function boardHas(url: string, home: Home, signal: AbortSignal): Promise<boolean> {
  const r = await fetch(url, { headers: { authorization: keyPairs(home)[0]?.[1].slice("Authorization: ".length) ?? "" }, signal, redirect: "error" });
  await r.body?.cancel();
  must(r.status === 200 || r.status === 204);
  return r.status === 200;
}

async function localReferenceHead(home: Home, programs: Machine, c: Copy, signal: AbortSignal): Promise<boolean> {
  return (await headOf(await openReference(home, programs, c.kind, c.person, signal))) !== null;
}

import { machineHeaders } from "../machines/request.ts";
import { HISTORY_FILE, type HistoryEntry } from "./history.ts";
import { upgradeNames } from "../chat/names.ts";
import type { SQL } from "bun";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { dropTombstoned, eraseSession } from "../chat/lifecycle.ts";
import { endLeft, SUPERVISOR } from "../chat/jobs.ts";
import { sessionsOf } from "../chat/sessions.ts";
import type { Clock } from "../clock.ts";
import type { Engine } from "../engines/presets.ts";
import { ADMIN_LOGIN, DATABASE_NAME, DATABASE_PORT, inHome, linkFree, machineLogin, writeInHome, type Home } from "../home.ts";
import { ensureDatabase, ensureLogin, grantLogin, quiet, startDatabase, startParts, writePassword } from "../install.ts";
import { joinedTo, keyOf, restoredMain, writeJoined } from "../machines/joined.ts";
import { forgetPassword, observedAddress, setAccess } from "../machines/join.ts";
import { keyHash } from "../machines/machines.ts";
import { retiredRows } from "../machines/retire.ts";
import type { Machine } from "../prerequisites.ts";
import type { Services } from "../services.ts";
import { readSettings } from "../settings/settings.ts";
import { connect, passwordOf } from "../store/postgres.ts";
import { afterRestore } from "../grafana/grafana.ts";
import { applyVerifier, scramVerifier, VERIFIER } from "../machines/verifier.ts";
import { randomBytes } from "node:crypto";
import { afterRestore as secretsAfterRestore } from "../secrets/check.ts";
import { makeTables } from "../store/store.ts";
import { cloneCopy, copiesOf, keyPairs, machineShown, zoneReference } from "../sync/copies.ts";
import { openRepo } from "../sync/git.ts";
import { takeIn, type SyncDeps } from "../sync/run.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { voicePaths } from "../voice/media.ts";
import { NOT_RUN, ownConnection, partsOf, rclone, restic, statusPath, workFailed, workOk, type BackupDeps, type Dest, type Part } from "./copy.ts";
import { goodRuns, isGood, markBad, RESTORE_LOCK, type PartState } from "./keep.ts";
import { LOGIN_FILES } from "./contents.ts";
import { addSections, configText, keyFile, keyLeaf, parseRecovery, recoveryFile, recoveryProof, recoveryText, sections, writeKeys, writeRecovery, type Archive, type RestoreCopy } from "./keys.ts";
import { backupFolder, gnuTar, literal, pipeline, rcloneConfig, toolEnv, toolPath, type Piped, type Ran } from "./programs.ts";

// Getting something back (BK15 BK16 BK17 BK33 BK34). One file, picked on the Backup page from any machine's daily or
// full copy, comes back on that machine under its own name when that file is gone, and beside it with a date when it is
// still there: never over it, never through a link; another machine's restore goes to it through the store. A whole
// machine comes back from the recovery file alone, at the CLI, from its selected run or the newest readable run at any
// destination the file names, daily or full: the main machine gets a fresh cluster with every machine's login, then its
// files and the database; an added machine proves itself with the recovery file and gets its login, then its files.
// Then the shared changes it had not sent go back into its zone copies, and every deleted chat's rows, files, voice
// notes and engine sessions go again, as its deletion record says (CH26), before anything starts. Every read of an
// archive holds the restore lock shared from before its first byte to its end, and removal waits. A full copy is
// fetched once into a scratch folder of the read's own, compared with its size and SHA-256, and only that file is
// opened; a restore from one first checks the machine has room for the sealed file, then for what it writes. A read of
// an archive's content that fails makes its copy not good, through `readOk` (BK26); a Retry reads a copy that is not
// good again before it restores from it.

/** Holds the restore lock shared while `work` reads an archive (BK33), on a connection of its own. */
export async function whileReading<T>(own: SQL, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  // A queued SQL lock cannot reliably be cancelled by the driver. Try without queuing, so the stop is observed
  // between attempts and the owned connection can close without waiting for removal.
  while (!(await own`select pg_try_advisory_lock_shared(${RESTORE_LOCK}) as held`)[0].held) { signal?.throwIfAborted(); await Bun.sleep(25); }
  try { signal?.throwIfAborted(); return await work(); } finally { await own`select pg_advisory_unlock_shared(${RESTORE_LOCK})`.catch(() => {}); }
}

/** `work` on the restore lock held shared on a connection of its own, closed after (BK33). */
async function reading<T>(d: BackupDeps, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const own = ownConnection(d);
  try { return await whileReading(own, work, signal); } finally { await own.close({ timeout: 0 }).catch(() => {}); }
}

/** The free space where a restore writes, in bytes: the disk's own answer, or a test's. */
export type FreeSpace = (dir: string) => number | Promise<number>;
const diskFree: FreeSpace = (dir) => { const s = statfsSync(dir); return Number(s.bavail) * Number(s.bsize); };

export interface CopyRow { id: number; destination: number; machine: string; archive: Archive; kind: string; run: string; ref: string; size: number | null; sha256: string | null; made_at: Date }

/** A copy still at its destination, with that destination and whether its run is good (`isGood`). */
async function copyRow(sql: SQL, id: number): Promise<{ copy: CopyRow; dest: Dest; good: boolean } | null> {
  const copy = (await sql`select * from backup_copies where id = ${id} and removed_at is null` as CopyRow[])[0];
  if (!copy) return null;
  const dest = (await sql`select id, remote, name, state from backup_destinations where id = ${copy.destination}` as Dest[])[0];
  if (!dest) return null;
  const good = (await goodRuns(sql, Number(copy.destination), copy.machine, { kind: copy.kind, checked: false })).some((r) => r.run === copy.run);
  return { copy: { ...copy, id: Number(copy.id) }, dest: { ...dest, id: Number(dest.id) }, good };
}

/** The Board's selected copy travels in the recovery file, so selection works even after the store is lost. */
export async function recoveryForCopy(d: BackupDeps, id: number): Promise<string | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const found = await copyRow(d.sql, id);
  if (!found?.good) return null;
  const text = await writeRecovery(d.home, d.sql);
  const rec = text && parseRecovery(text);
  if (!rec) return null;
  const { copy, dest } = found;
  return recoveryText({ ...rec, copy: { remote: dest.remote, machine: copy.machine, run: copy.run, kind: copy.kind as "daily" | "full" } });
}

/**
 * Whether a read of a copy's archive gave its content back; when it did not, the copy is not good until a check reads
 * it again (BK26). A stop, or a program that could not start here for want of a tool or a key, says nothing of the
 * archive, and marks nothing.
 */
type ReadResult = Ran | Piped | { code: number } | { ok: boolean } | null;

/** Every failed content read reaches this path, whether its store exists yet or is being restored. */
async function archiveRead(r: ReadResult, signal: AbortSignal | undefined, bad: () => Promise<void>): Promise<boolean> {
  const ok = r !== null && ("ok" in r ? r.ok : r.code === 0);
  const local = r && "err" in r && /No space left|Read-only file system|cannot spawn|ENOENT/i.test(r.err);
  if (!ok && r !== null && r !== NOT_RUN && !signal?.aborted && !("stopped" in r && r.stopped) && !local) await bad();
  return ok;
}
async function readOk(d: Pick<BackupDeps, "sql">, copy: CopyRow, r: ReadResult, signal?: AbortSignal): Promise<boolean> {
  return await archiveRead(r, signal, () => markBad(d.sql, copy.id));
}

/** Room for `need` bytes, measured where they go, or the line that refuses (BK34). */
async function room(free: FreeSpace | undefined, dir: string, need: number): Promise<Line | null> {
  const has = await (free ?? diskFree)(dir);
  return has < need ? line("backupNoSpace", { need: Math.max(1, Math.ceil(need / 1_048_576)), free: Math.floor(has / 1_048_576) }) : null;
}

/** A name as tar holds it: the path from the root, without its first slash. */
const rel = (p: string) => p.replace(/^\/+/, "");

/** A scratch folder made for one read alone, inside the backup's own: two reads never share one (BK15). */
const scratch = (home: Home, what: string) => mkdtempSync(join(backupFolder(home), "tmp", `${what}-`));

/** A full copy's sealed file fetched once to `file`, kept only when its size and SHA-256 are the ones recorded as it was sent (BK10 BK26). */
async function fetchFull(d: Pick<BackupDeps, "home" | "programs">, ref: string, sha256: string, size: number | null, file: string, signal?: AbortSignal): Promise<ReadResult> {
  const fetched = await rclone(d, ["copyto", ref, file], signal);
  if (fetched.code !== 0) return fetched.err.includes(file) && /Permission denied|Read-only file system|No space left/i.test(fetched.err) ? null : fetched;
  if (linkFree(d.home.root, file, "file") !== "ok") return null;
  const hash = new Bun.CryptoHasher("sha256");
  let n = 0;
  for await (const chunk of Bun.file(file).stream()) { if (signal?.aborted) return null; hash.update(chunk); n += chunk.length; }
  return { ok: hash.digest("hex") === sha256 && (size === null || n === Number(size)) };
}

/** A fetched sealed file opened with its archive's key into `last`; `see` is shown the tar stream as it passes. */
async function openSealed(d: Pick<BackupDeps, "home" | "programs">, file: string, archive: Archive, last: string[], signal?: AbortSignal, see?: (chunk: Uint8Array) => void) {
  const openssl = toolPath(d.programs, "openssl");
  const key = keyLeaf(d.home, archive);
  if (!openssl || !key) return null;
  return await pipeline([[openssl, "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-pass", `file:${key}`, "-in", file], last],
    { env: toolEnv(d.home, d.programs), ...(signal ? { signal } : {}), ...(see ? { tap: { after: 0, see } } : {}) });
}

/**
 * A full copy fetched into `dir`; its file, or null. One that does not read back is marked not good; one that does is
 * good again, as a check that read it whole would make it (BK26).
 */
async function sealedOf(d: BackupDeps, copy: CopyRow, dir: string, signal?: AbortSignal): Promise<string | null> {
  if (!toolPath(d.programs, "rclone") || !keyLeaf(d.home, copy.archive)) return null;
  const file = join(dir, "sealed");
  const fetched = copy.sha256 ? await fetchFull(d, copy.ref, copy.sha256, copy.size, file, signal) : { ok: false };
  if (!(await readOk(d, copy, fetched, signal))) return null;
  await d.sql`update backup_copies set bad = false where id = ${copy.id} and bad`;
  return file;
}

/** A free name beside `path`, dated with the copy's time: name.restored-2026-11-30-0300.md, then -2 and on. */
function datedBeside(home: Home, path: string, at: Date): string | null {
  const ext = extname(path);
  const stem = basename(path, ext);
  const stamp = at.toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  for (let n = 1; n < 100; n++) {
    const p = join(dirname(path), `${stem}.restored-${stamp}${n > 1 ? `-${n}` : ""}${ext}`);
    if (linkFree(home.root, p, "file") === "absent") return p;
  }
  return null;
}

/** The prefix a shared note carries in the picker: it lives in the zone's reference, and comes back into the zone. */
const ZONE = "zone:";

type ZoneGit = (args: string[]) => Promise<{ code: number; out: string; raw: Uint8Array }>;

/**
 * A copy's zone reference `from`, unpacked into the read's scratch folder: from the daily copy, or from the full copy's
 * sealed file fetched there already. Null, the copy marked not good, when the archive does not give it back.
 */
async function zoneOf(d: BackupDeps, copy: CopyRow, dest: Dest, dir: string, sealed: string | null, from: string, signal?: AbortSignal): Promise<ZoneGit | null> {
  const into = join(dir, "zone");
  mkdirSync(into, { mode: 0o700 });
  const tar = toolPath(d.programs, "tar");
  const r = copy.kind === "daily" ? await restic(d, dest, copy.archive, ["restore", copy.ref, "--target", into, "--include", literal(from)], signal)
    : sealed && tar ? await openSealed(d, sealed, copy.archive, [tar, "-x", "-f", "-", "-C", into, ...((await gnuTar(d.programs, d.home, signal)) ? ["--wildcards"] : []), literal(rel(from))], signal) : null;
  if (!(await readOk(d, copy, r, signal))) return null;
  if (!Bun.which("git", { PATH: d.programs.path })) return null;
  const opened = await openRepo({ home: d.home, programs: d.programs, dir: join(into, rel(from)), remote: null, bare: true, ...(signal ? { signal } : {}) });
  return (await readOk(d, copy, { ok: !("refused" in opened) }, signal)) && !("refused" in opened) ? (args) => opened.git(args) : null;
}

/**
 * Whether a place is a credential of the home at `root`, which no one-file restore offers or writes (SE03 SE14): the
 * store's values, the database passwords, the machine's key, the backup's own keys and config, and anywhere an engine's
 * login file by its name.
 */
const credentialOf = (root: string, p: string): boolean =>
  ["secrets", "passwords", "backup"].some((d) => p.startsWith(`${root}/${d}/`)) || p === `${root}/key` || (LOGIN_FILES as readonly string[]).includes(basename(p));

/**
 * The files a copy holds that a person may restore one by one (BK15): notes and files in the vaults, attachments,
 * voice notes, and the shared notes its zone reference holds; never git's own files, the engines' sessions or the
 * backup's own scratch. Read under the restore lock, from a good copy; one that does not read back is marked not good.
 */
export async function filesIn(d: BackupDeps, id: number, signal?: AbortSignal): Promise<string[]> {
  return await reading(d, async () => {
    const found = await copyRow(d.sql, id);
    if (!found?.good) return [];
    const { copy, dest } = found;
    const dir = scratch(d.home, "list");
    try {
      let all: string[];
      let paths: string[];
      let sealed: string | null = null;
      if (copy.kind === "daily") {
        const r = await restic(d, dest, copy.archive, ["ls", "--json", copy.ref], signal);
        if (!(await readOk(d, copy, r, signal))) return [];
        all = r.out.split("\n").flatMap((l) => { try { const e = JSON.parse(l) as { type?: string; path?: string }; return e.type === "file" && e.path ? [e.path] : []; } catch { return []; } });
        const metadata = await restic(d, dest, copy.archive, ["cat", "snapshot", copy.ref], signal);
        if (!(await readOk(d, copy, metadata, signal))) return [];
        try { paths = JSON.parse(metadata.out).paths; } catch { return []; }
      } else {
        const tar = toolPath(d.programs, "tar");
        sealed = tar ? await sealedOf(d, copy, dir, signal) : null;
        const listed = sealed && tar ? await openSealed(d, sealed, copy.archive, [tar, "-t", "-f", "-"], signal) : null;
        if (!sealed || !(await readOk(d, copy, listed, signal))) return [];
        paths = listed!.out.split("\n").filter(Boolean).map((p) => `/${p}`);
        all = paths.filter((p) => !p.endsWith("/"));
      }
      const source = sourceHome(paths);
      if (!source) return [];
      // These exclusions describe the archived home, not its ancestor directory names.
      const shown = all.filter((p) => p.startsWith(source + "/") && !/(^|\/)(\.git|zone\.git|engines|logs|backup)\//.test(p.slice(source.length + 1))
        && !p.endsWith(".bundle") && !credentialOf(source, p));
      const zone = join(source, "zone.git");
      const git = all.some((p) => p.startsWith(zone + "/")) ? await zoneOf(d, copy, dest, dir, sealed, zone, signal) : null;
      const r = git ? await git(["ls-tree", "-r", "--name-only", "HEAD"]) : null;
      const shared = r && (await readOk(d, copy, r, signal)) ? r.out.split("\n").filter(Boolean).map((p) => ZONE + p) : [];
      return [...shown.sort(), ...shared];
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, signal);
}

/** X25: read a copy's transcript without restoring any live rows or starting a chat. */
export async function archivedHistory(d: BackupDeps, id: number, signal?: AbortSignal): Promise<HistoryEntry[] | null> {
  return await reading(d, async () => {
    const found = await copyRow(d.sql, id);
    if (!found?.good || found.copy.archive !== "chats") return null;
    const { copy, dest } = found;
    const dir = scratch(d.home, "history");
    try {
      let result: ReadResult;
      if (copy.kind === "daily") {
        const meta = await restic(d, dest, "chats", ["cat", "snapshot", copy.ref], signal);
        if (!(await readOk(d, copy, meta, signal))) return null;
        let paths: string[];
        try { paths = JSON.parse(meta.out).paths; } catch { return null; }
        const source = sourceHome(paths);
        const file = source && join(source, "backup", "stage", HISTORY_FILE);
        if (!file || !paths.includes(file)) return null;
        result = await restic(d, dest, "chats", ["dump", copy.ref, file], signal);
      } else {
        const tar = toolPath(d.programs, "tar");
        const sealed = tar ? await sealedOf(d, copy, dir, signal) : null;
        if (!tar || !sealed) return null;
        const list = await openSealed(d, sealed, "chats", [tar, "-t", "-f", "-"], signal);
        if (!(await readOk(d, copy, list, signal))) return null;
        const paths = list!.out.split("\n").filter(Boolean).map((p) => `/${p}`);
        const source = sourceHome(paths);
        const file = source && join(source, "backup", "stage", HISTORY_FILE);
        if (!file || !paths.includes(file)) return null;
        result = await openSealed(d, sealed, "chats", [tar, "-x", "-O", "-f", "-", ...((await gnuTar(d.programs, d.home, signal)) ? ["--wildcards"] : []), literal(rel(file))], signal);
      }
      if (!(await readOk(d, copy, result, signal)) || !result || !("out" in result)) return null;
      let rows: HistoryEntry[];
      try {
        rows = JSON.parse(result.out);
        if (!Array.isArray(rows) || rows.some((r) => !r || !Number.isSafeInteger(Number(r.chat)) || typeof r.name !== "string" || typeof r.at !== "string" || typeof r.text !== "string" || (r.answer !== null && typeof r.answer !== "string"))) return null;
      } catch { return null; }
      const deleted = new Set((await d.sql`select chat from tombstones` as { chat: number }[]).map((r) => String(r.chat)));
      return rows.filter((r) => !deleted.has(String(r.chat)));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, signal);
}

/**
 * One file back from a copy (BK15 BK34 BK26): `file` is its place as the copy holds it, or a shared note's place in the
 * zone. Another machine's copy is restored by that machine, asked through the store. On this machine: its own name
 * when nothing is there, else a dated name beside it; never written over, never through a link. A full copy is read
 * whole and checked against its SHA-256 first, and one that does not read back is marked not good. The answer is a line.
 */
export async function restoreFile(d: BackupDeps & { freeSpace?: FreeSpace }, id: number, file: string, signal?: AbortSignal): Promise<Line> {
  return (await restoreOne(d, id, file, signal)).said;
}

/**
 * `restoreFile`'s line, and whether the file was restored here, handed to its machine, or not restored. A copy that is
 * not good is restored from only `again`, a Retry's: under the restore lock its data is read again first (a full copy's
 * as it is fetched), and the copy is good again when it reads (BK21 BK26).
 */
export async function restoreOne(d: BackupDeps & { freeSpace?: FreeSpace }, id: number, file: string, signal?: AbortSignal, again = false): Promise<{ said: Line; done: "restored" | "asked" | "failed" }> {
  const found = await copyRow(d.sql, id);
  if (!found || (!found.good && !again)) return { said: line("backupRestoreGone"), done: "failed" };
  if (found.copy.machine !== d.machine) {
    await d.sql`insert into backup_restores (machine, copy, file, asked_at) values (${found.copy.machine}, ${id}, ${file}, ${d.clock.now()})`;
    return { said: line("backupRestoreAsked", { machine: await machineShown(d.sql, found.copy.machine) }), done: "asked" };
  }
  const said = await reading(d, async () => {
    const still = await copyRow(d.sql, id);
    if (!still || (!still.good && !again)) return line("backupRestoreGone");
    if (!still.good && still.copy.kind === "daily") {
      // restic 0.19.1, "restic check --help": --tag limits the check to the run's snapshot, --read-data reads its data.
      const r = await restic(d, still.dest, still.copy.archive, ["check", "--read-data", "--tag", `run=${still.copy.run}`], signal);
      if (!(await readOk(d, still.copy, r, signal))) return line("backupRestoreFailed", { reason: line("backupReasonCopy") });
      await d.sql`update backup_copies set bad = false where id = ${id}`;
    }
    const dir = scratch(d.home, "restore");
    try { return await restoreHere(d, still.copy, still.dest, file, dir, signal); } finally { rmSync(dir, { recursive: true, force: true }); }
  }, signal);
  return { said, done: said === line("backupRestoredName") || said === line("backupRestoredDated") ? "restored" : "failed" };
}

async function restoreHere(d: BackupDeps & { freeSpace?: FreeSpace }, copy: CopyRow, dest: Dest, file: string, dir: string, signal?: AbortSignal): Promise<Line> {
  const tar = toolPath(d.programs, "tar");
  let sealed: string | null = null;
  let paths: string[];
  if (copy.kind === "full") {
    const scratchRoom = await room(d.freeSpace, dir, Number(copy.size ?? 0));
    if (scratchRoom) return scratchRoom;
    sealed = tar ? await sealedOf(d, copy, dir, signal) : null;
    if (!sealed) return line("backupRestoreFailed", { reason: line(!keyLeaf(d.home, copy.archive) ? "backupReasonCopy" : "backupReasonSum") });
    const listed = await openSealed(d, sealed, copy.archive, [tar!, "-t", "-f", "-"], signal);
    if (!(await readOk(d, copy, listed, signal))) return line("backupRestoreFailed", { reason: line("backupReasonCopy") });
    paths = listed!.out.split("\n").filter(Boolean).map((p) => `/${p}`);
  } else {
    const metadata = await restic(d, dest, copy.archive, ["cat", "snapshot", copy.ref], signal);
    if (!(await readOk(d, copy, metadata, signal))) return line("backupRestoreFailed", { reason: line("backupReasonCopy") });
    try { paths = JSON.parse(metadata.out).paths; } catch { return line("backupRestoreRefused"); }
  }
  // Read at the archived path, write at its counterpart in this machine's current home (BK15).
  const source = Array.isArray(paths) ? sourceHome(paths) : undefined;
  if (!source) return line("backupRestoreRefused");
  const shared = file.startsWith(ZONE);
  const zoneCopy = shared ? (await copiesOf(d.home, d.sql)).find((c) => c.kind === "zone") : null;
  if (shared && !zoneCopy) return line("backupRestoreRefused");
  const target0 = shared ? join(zoneCopy!.path, file.slice(ZONE.length)) : relocated(d.home, source, file);
  if (credentialOf(d.home.root, target0)) return line("backupRestoreRefused");
  const at = linkFree(d.home.root, target0, "file");
  const parent = linkFree(d.home.root, dirname(target0));
  if (at === "refused" || parent === "refused" || (shared && file.slice(ZONE.length).split("/").includes(".."))) return line("backupRestoreRefused");
  let bytes: Uint8Array | null = null;
  if (shared) {
    const git = await zoneOf(d, copy, dest, dir, sealed, join(source, "zone.git"), signal);
    const r = git ? await git(["show", `HEAD:${file.slice(ZONE.length)}`]) : null;
    bytes = r && (await readOk(d, copy, r, signal)) ? r.raw : null;
  } else if (copy.kind === "full") {
    const r = await openSealed(d, sealed!, copy.archive, [tar!, "-x", "-O", "-f", "-", ...((await gnuTar(d.programs, d.home, signal)) ? ["--wildcards"] : []), literal(rel(file))], signal);
    bytes = await readOk(d, copy, r, signal) ? r!.bytes : null;
  } else {
    const r = await restic(d, dest, copy.archive, ["dump", copy.ref, file], signal);
    bytes = await readOk(d, copy, r, signal) ? r.bytes : null;
  }
  if (bytes === null) return line("backupRestoreFailed", { reason: line("backupReasonCopy") });
  // Room for what is written, measured on it, before it is written (BK34).
  const writeRoom = await room(d.freeSpace, d.home.root, bytes.length);
  if (writeRoom) return writeRoom;
  const target = at === "absent" ? target0 : datedBeside(d.home, target0, new Date(copy.made_at));
  if (!target) return line("backupRestoreRefused");
  if (parent === "absent") mkdirSync(dirname(target0), { recursive: true, mode: 0o700 });
  try { writeInHome(d.home, target, bytes, { fresh: true }); } catch { return line("backupRestoreRefused"); }
  return line(at === "absent" ? "backupRestoredName" : "backupRestoredDated");
}

/** The action a file's restore is: that file from that copy, whose failure only its own success or Retry settles (BK21). */
export const restoreAction = (copy: number, file: string) => `${copy}:${file}`;

/**
 * This machine's restores asked through the store, each answered with its line (BK15). One that failed stays on the
 * Backup page with its Retry, which asks it again (BK21); one a stop cut short is given back, to be made again.
 */
export async function answerRestores(d: BackupDeps, signal?: AbortSignal): Promise<void> {
  const asked = await d.sql`update backup_restores set started_at = ${d.clock.now()} where machine = ${d.machine} and started_at is null returning id, copy, file` as { id: number; copy: number; file: string }[];
  for (const q of asked) {
    // Asked on a copy good then, or by a Retry: one found not good since is read again first.
    const r = await restoreOne(d, Number(q.copy), q.file, signal, true).catch(() => ({ said: line("backupRestoreFailed", { reason: line("backupReasonCopy") }), done: "failed" }));
    if (signal?.aborted) { await d.sql`update backup_restores set started_at = null where id = ${q.id} and done_at is null`; continue; }
    await d.sql`update backup_restores set done_at = ${d.clock.now()}, said = ${{ text: String(r.said) }} where id = ${q.id}`;
    const action = restoreAction(Number(q.copy), q.file);
    if (r.done === "restored") await workOk(d.sql, d.machine, "restore", d.clock.now(), action);
    else await workFailed(d.sql, readSettings(d.home.settings).settings, d.machine, "restore", { key: "backupReasonRestore" }, d.clock.now(), { args: { copy: Number(q.copy), file: q.file }, action });
  }
}

// ---- The whole restore (BK16 BK17) ----

export interface Whole {
  home: Home;
  programs: Machine;
  /** The machine to bring back: the recovery file's main machine when none is named. */
  machine: string | null;
  clock: Clock;
  recovery: string;
  /** An exact retained run; failure never silently selects a different copy. */
  copy?: RestoreCopy;
  /** What starts the main machine's database (seam 4). */
  services: Services;
  /** This machine's Tailscale address, where the main machine's database listens. */
  address: string;
  freeSpace?: FreeSpace;
}

export type WholeResult = { ok: true; at: Date } | { ok: false; step: Line; reason: Line };

const refused = (step: LineKey, reason: Line, slots: Record<string, Line> = {}): WholeResult => ({ ok: false, step: line(step, slots), reason });

/** A run picked to come back: where it is, its format, and its parts, a full copy's each fetched and checked already. */
interface Picked { remote: string; run: string; kind: "daily" | "full"; parts: [Archive, Part & { file?: string }][] }

/** A run's time, from its name. */
const runTime = (run: string) => new Date(run.slice(0, 16).replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"));

/**
 * A whole machine back from the recovery file (BK16 BK17 BK33 BK34). The keys and the destinations' sections go into
 * this home; the main machine gets its cluster made where it is gone, and an added machine its login and its place in
 * the household from the main machine's Board, proving itself with the recovery file. Then the selected run, or by default the newest run of the
 * machine that reads back, at any destination the file names and in either format, is restored into this home,
 * a file newer here kept; on the main machine the database comes back, every machine's login with it, the deletion
 * records a store that survived held kept; the shared changes not sent go back into the zone copies; and the deletion
 * records apply, all before anything starts. The restore lock is held from the first read of an archive to the end:
 * where the main machine's store is lost, nothing can remove, and the store is made only once a run is picked. A
 * refusal for space leaves the Hub as it was (BK34): checked before anything stops where the size is known then, and
 * otherwise opening again what it stopped.
 */
export async function restoreWhole(w: Whole): Promise<WholeResult> {
  const rec = parseRecovery(w.recovery);
  if (!rec) return refused("restoreStepRecovery", line("restoreReasonNotRecovery"));
  const copy = w.copy ?? rec.copy;
  const machine = w.machine ?? copy?.machine ?? rec.main;
  if (copy && (machine !== copy.machine || !rec.destinations.includes(copy.remote))) return refused("restoreStepCopies", line("restoreReasonNone"));
  w = { ...w, copy };
  if (!machine) return refused("restoreStepRecovery", line("restoreReasonNoMain"));
  if (machine !== rec.main && !rec.board?.match(/^(.+):(\d+)$/)) return refused("restoreStepHousehold", line("restoreReasonNoBoard"));
  const reading = machine === rec.main ? null : await readAtMain(machine, rec.board, rec.keys);
  if (machine !== rec.main && !reading) return refused("restoreStepHousehold", line("restoreReasonNoAnswer"));
  try { return await restoreMachine(w, rec, machine, reading); } finally { await reading?.close(); }
}

/** A recovery's read access is established before any writer or credential changes (BK33 BK34). */
async function restoreMachine(w: Whole, rec: NonNullable<ReturnType<typeof parseRecovery>>, machine: string, reading: Awaited<ReturnType<typeof readAtMain>>): Promise<WholeResult> {
  const main = machine === rec.main;
  const need: Archive[] = main ? ["notes"] : [];
  // What this restore stops, kept so that a refusal for space after the pick opens it again (BK34).
  const stopped: Stopped = { machines: [], parts: [], databaseRunning: false, settings: [] };
  // Stop the supervisor first, then every local writer, before touching files or replacing the store (BK16 BK17).
  // A refused stop leaves recovery paused; restarting against a partially restored store would lose more work.
  try {
    stopped.databaseRunning = main && await w.services.running("database");
    const live = main && !lost(w, main) && stopped.databaseRunning;
    const admin = live ? connect(w.home, ADMIN_LOGIN, DATABASE_NAME, 1) : null;
    try {
      // Where the copy's size is known before anything stops, its room is checked first: a refusal leaves the Hub as it was (BK34).
      const full = live || lost(w, main) || reading ? await roomFirst(w, rec.destinations, machine, need, admin ?? reading?.excluded ?? null, rec.config, reading?.signal) : null;
      if (reading?.signal.aborted) return refused("restoreStepHousehold", line("restoreReasonNoAnswer"));
      if (full) return refused("restoreStepFiles", full);
      // Recovery temporarily installs its destination and keys. A space refusal must return every overwritten
      // setting, including an absent file, before writers can use the live household's backup again (BK34 X09).
      for (const path of [rcloneConfig(w.home), keyFile(w.home, "notes"), keyFile(w.home, "chats"), ...(main ? [recoveryFile(w.home)] : [])]) {
        const at = linkFree(w.home.root, path, "file");
        if (at === "refused") return refused("restoreStepFiles", line("restoreReasonLink"));
        stopped.settings.push({ path, bytes: at === "ok" ? readFileSync(path) : null });
      }
      if (admin) stopped.machines.push(...await closeRestoreAdmission(admin));
    } finally { await admin?.close({ timeout: 0 }); }
    for (const part of ["repair", "chats", "board"] as const) {
      if (await w.services.running(part)) stopped.parts.push(part);
      await w.services.stop(part);
      if (await w.services.running(part)) return refused("restoreStepStop", line("restoreReasonRunning", { part }));
    }
  } catch (e) { return refused("restoreStepStop", line("restoreReasonSaid", { said: String((e as Error).message ?? e) })); }
  backupFolder(w.home);
  writeKeys(w.home, rec.keys);
  addSections(w.home, sections(rec.config));
  // The main machine keeps its recovery file again, as its setup made it: the Hub makes its own again (SE18).
  if (main) writeInHome(w.home, recoveryFile(w.home), w.recovery, { mode: 0o600 });
  const dir = scratch(w.home, "whole");
  let own: SQL | null = null;
  // The copies a read found unreadable, marked not good in the store once there is one: a lost one's restored first.
  const unread: Unread[] = [];
  try {
    // A replacement added home has no login yet. Hold the read lock through recovery proof, without
    // replacing the surviving machine's key, password or access, until both space checks have passed.
    let picked = lost(w, main) || !main ? await pick(w, rec.destinations, machine, need, dir, unread, reading?.excluded, reading?.signal) : null;
    if (reading && unread.length && !await reading.failed(unread)) return refused("restoreStepHousehold", line("restoreReasonNoAnswer"));
    if (reading?.signal.aborted) return refused("restoreStepHousehold", line("restoreReasonNoAnswer"));
    if (picked && "room" in picked) return await reopen(w, null, stopped, picked.room);
    if (picked && "ok" in picked) return picked;
    if (main) {
      try {
        // A surviving store needs only to start. An inherited fence rejects login probes, so install-time
        // login repair would rotate valid credentials before a late space refusal (BK34).
        const deps = { home: w.home, services: w.services, machine, clock: w.clock };
        if (lost(w, main)) await ensureDatabase(deps, w.address);
        else await startDatabase(deps, w.address);
      } catch (e) { return refused("restoreStepDatabase", line("restoreReasonSaid", { said: String((e as Error).message ?? e) })); }
    } else {
      if (reading!.signal.aborted) return refused("restoreStepHousehold", line("restoreReasonNoAnswer"));
      const joined = await rejoin(w, machine, rec.board, rec.keys);
      if (joined) return refused("restoreStepHousehold", joined);
    }
    own = main ? connect(w.home, ADMIN_LOGIN, DATABASE_NAME, 1) : connect(w.home, machineLogin(machine), undefined, 1);
    const sql: SQL = own;
    if (main) {
      // Close the same gate admissions lock, and let each remote holder stop its own work.
      // Refuse before extraction until every stopper has finished; retry keeps admission closed.
      stopped.machines.push(...await closeRestoreAdmission(sql));
      // The Board and self-repair end their leftover jobs only when they start again, and the restore keeps them
      // stopped: it ends this machine's jobs of theirs itself, now that it has stopped both. Every other job is
      // ended by its own holder's recovery, and the restore waits for it (BK16 SR03).
      for (const holder of ["board", SUPERVISOR]) await endLeft(sql, machine, holder, w.clock.now());
      if ((await sql`select 1 from jobs where stopped_at is null limit 1`).length)
        return refused("restoreStepStop", line("restoreReasonJobs"));
      // This database-level fence survives --clean and restored open machine rows. Block new
      // non-admin connections before ending existing ones, including idle added-machine pools.
      stopped.connectionLimit = Number((await sql`select datconnlimit from pg_database where datname = ${DATABASE_NAME}`)[0].datconnlimit);
      await sql.unsafe(`alter database ${DATABASE_NAME} connection limit 0`);
      await sql`select pg_terminate_backend(pid, 5000) from pg_stat_activity
        where datname = ${DATABASE_NAME} and usename <> ${ADMIN_LOGIN} and pid <> pg_backend_pid()`;
    }
    const result = await whileReading(sql, async () => {
      try {
        picked ??= await pick(w, rec.destinations, machine, need, dir, unread, sql);
        if ("room" in picked) return picked;
        return "ok" in picked ? picked : await bringBack(w, sql, machine, main, picked, unread);
      } finally {
        for (const u of unread) await sql`update backup_copies c set bad = true from backup_destinations t where t.id = c.destination and t.remote = ${u.remote} and c.ref = ${u.ref}`.catch(() => {});
      }
    });
    // Release the archive lock before undoing a database start made only for this attempt.
    return "room" in result ? await reopen(w, main ? sql : null, stopped, result.room) : result;
  } finally {
    await own?.close({ timeout: 0 }).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Close the household's gate before local shutdown, and again once a stopped or lost store is available. Returns the
 * machines it closed: one closed already, as a retiring one is (IH30), stays closed when a refusal opens the gate again.
 */
async function closeRestoreAdmission(sql: SQL): Promise<string[]> {
  return await sql.begin(async (tx) => {
    const closed = await tx`update machines set closed = true where not closed returning machine` as { machine: string }[];
    await tx`update jobs set stop_asked = true where stopped_at is null`;
    return closed.map((m) => m.machine);
  });
}

/** What a whole restore stopped: the machines whose admission it closed, and the programs that ran before it. */
interface Stopped {
  machines: string[]; parts: ("repair" | "chats" | "board")[]; databaseRunning: boolean; connectionLimit?: number;
  settings: { path: string; bytes: Uint8Array | null }[];
}

/**
 * A whole restore refused for space after its pick, before any archive's file is written, opens what it stopped again
 * (BK34): the store unfenced and the gate opened where it was the main machine's (`sql`), and the programs that ran
 * started.
 */
async function reopen(w: Whole, sql: SQL | null, stopped: Stopped, room: Line): Promise<WholeResult> {
  try {
    for (const { path, bytes } of stopped.settings) {
      if (bytes !== null) writeInHome(w.home, path, bytes, { mode: 0o600 });
      else {
        const at = linkFree(w.home.root, path, "file");
        if (at === "refused") return refused("restoreStepStart", line("restoreReasonLink"));
        if (at === "ok") rmSync(path);
      }
    }
    if (sql) {
      // An earlier restore may have replaced the rows but not applied deletion records yet. Its fence
      // belongs to that unfinished recovery; a space-refused retry must not reopen its restored rows.
      await sql.unsafe(`alter database ${DATABASE_NAME} connection limit ${stopped.connectionLimit}`);
      if (stopped.connectionLimit !== 0 && stopped.machines.length) await sql`update machines set closed = false where machine in ${sql(stopped.machines)}`;
      if (!stopped.databaseRunning) {
        await sql.close({ timeout: 0 });
        await w.services.stop("database");
        if (await w.services.running("database")) return refused("restoreStepStart", line("restoreReasonRunning", { part: "database" }));
      }
    }
    for (const part of [...stopped.parts].reverse()) await w.services.start(part);
  } catch (e) { return refused("restoreStepStart", line("restoreReasonSaid", { said: String((e as Error).message ?? e) })); }
  return refused("restoreStepFiles", room);
}

/** Whether the main machine's store is gone: then removal, which runs there alone, cannot run, and the store comes after the read. */
const lost = (w: Whole, main: boolean) => main && linkFree(w.home.root, join(w.home.data, "PG_VERSION"), "file") !== "ok";

/** A copy a whole restore found unreadable: where it is, and its snapshot or file. */
interface Unread { remote: string; ref: string }

/**
 * The run to bring back (BK16 BK10 BK39 BK26): every destination the recovery file names is read, each format on its
 * own, by the runs' status alone, which names only runs whose every part landed. Newest first, the first that is good
 * (`isGood`) by what its data read back as now: a daily one whose snapshots restic reads every pack of, or a full one
 * whose sealed files fetch whole into `dir` with their SHA-256 and list; a part that does not read is put in `unread`,
 * and the next run is tried. Its files go only into this Hub's home, through no link, and a full one needs room for
 * its sealed files, then for what it writes.
 */
async function pick(w: Whole, remotes: string[], machine: string, need: Archive[], dir: string, unread: Unread[], sql?: SQL | Set<string>, signal?: AbortSignal): Promise<Picked | WholeResult | { room: Line }> {
  const d = { home: w.home, programs: w.programs };
  const seen = { unreadable: false };
  const tar = toolPath(w.programs, "tar");
  for await (const f of runsOf(w, remotes, machine, need, sql, seen, undefined, signal)) {
    const dest = { remote: f.remote };
    const read: PartState[] = [];
    const readBack = async (a: Archive, p: Part, r: ReadResult) => {
      const ok = await archiveRead(r, signal, async () => { unread.push({ remote: f.remote, ref: p.ref }); });
      read.push({ archive: a, kind: f.kind, bad: !ok, check: null });
      return ok;
    };
    if (f.kind === "daily") {
      // restic 0.19.1, doc/045_working_with_repos.rst, "Checking integrity and consistency":
      // --read-data verifies the actual pack data. --tag selects the candidate snapshots for the structure check.
      for (const [a, p] of f.parts) {
        const metadata = await restic(d, dest, a, ["cat", "snapshot", p.ref], signal);
        const r = metadata.code === 0 ? await restic(d, dest, a, ["check", "--read-data", "--tag", `run=${f.run}`], signal) : metadata;
        if (!(await readBack(a, p, r))) break;
      }
      if (!isGood(f.run, read)) continue;
      for (const [a, p] of f.parts) {
        p.home ??= sourceHome(p.paths ?? []);
        if (!p.home) return refused("restoreStepFiles", line("restoreReasonLink"));
        const listed = await restic(d, dest, a, ["ls", "--json", p.ref], signal);
        if (listed.code !== 0) return refused("restoreStepFiles", line("restoreReasonUnreadable"));
        const files = listed.out.split("\n").flatMap((l) => { try { const n = JSON.parse(l); return n.type === "file" ? [n.path as string] : []; } catch { return []; } });
        if (outside(w.home, files.map((p0) => relocated(w.home, p.home!, p0)))) return refused("restoreStepFiles", line("restoreReasonLink"));
      }
      return f;
    }
    if (!tar || !toolPath(w.programs, "openssl")) return refused("restoreStepFiles", line("restoreReasonTool", { tool: !tar ? "tar" : "openssl" }));
    const sealedRoom = await room(w.freeSpace, dir, sealedSize(f));
    if (sealedRoom) return { room: sealedRoom };
    let writes = 0;
    for (const [a, p] of f.parts) {
      const file = join(dir, `${f.run}.${a}`);
      const listing = tarListing();
      const fetched = p.sha256 ? await fetchFull(d, p.ref, p.sha256, p.size ?? null, file, signal) : { ok: false };
      const valid = fetched && ("ok" in fetched ? fetched.ok : fetched.code === 0);
      const listed = valid ? await openSealed(d, file, a, [tar, "-t", "-f", "-"], signal, listing.see) : fetched;
      if (!(await readBack(a, p, listed))) break;
      const files = [...listing.files.keys()].map((n) => `/${n}`);
      p.home ??= sourceHome(listed && "out" in listed ? listed.out.split("\n").filter(Boolean).map((n) => `/${n}`) : []);
      if (!p.home || outside(w.home, files.map((n) => relocated(w.home, p.home!, n)))) return refused("restoreStepFiles", line("restoreReasonLink"));
      // What is written: each file not here whole, and what a file here grows by; one newer here is kept.
      for (const [n, size] of listing.files) { const here = lstatSync(relocated(w.home, p.home, `/${n}`), { throwIfNoEntry: false }); writes += here?.isFile() ? Math.max(0, size - here.size) : size; }
      p.file = file;
    }
    if (!isGood(f.run, read)) {
      for (const [a] of f.parts) rmSync(join(dir, `${f.run}.${a}`), { force: true });
      continue;
    }
    const writeRoom = await room(w.freeSpace, w.home.root, writes);
    if (writeRoom) return { room: writeRoom };
    return f;
  }
  return refused("restoreStepCopies", line(seen.unreadable ? "restoreReasonUnreadable" : "restoreReasonNone"));
}

/**
 * The runs of a machine a whole restore may bring back, newest first, each with its parts as its status names them: a
 * run the store knows as not good, or whose status does not parse, is passed over. `seen.unreadable` is set when a
 * destination could not be read.
 */
async function* runsOf(w: Whole, remotes: string[], machine: string, need: Archive[], sql: SQL | Set<string> | null | undefined, seen: { unreadable: boolean }, config?: string, signal?: AbortSignal): AsyncGenerator<Picked> {
  const d = { home: w.home, programs: w.programs };
  const read = (args: string[]) => rclone(d, [...(config ? ["--config", config] : []), ...args], signal);
  const found: { remote: string; run: string; kind: "daily" | "full" }[] = [];
  // A selected copy is the only run tried; it never falls back to another copy (BK16).
  for (const remote of w.copy ? [w.copy.remote] : remotes) {
    const r = await read(["lsf", "--files-only", `${remote}/runs/${machine}`]);
    // None there yet is rclone's exit code 3; a destination that cannot be read leaves the others to give a run.
    if (r.code !== 0) { seen.unreadable ||= r.code !== 3; continue; }
    for (const name of r.out.split("\n")) {
      const m = name.match(/^(.+)\.(daily|full)$/);
      if (m && (!w.copy || (remote === w.copy.remote && m[1] === w.copy.run && m[2] === w.copy.kind)) && partsOf(m[1]!).length && need.every((a) => partsOf(m[1]!).includes(a))) found.push({ remote, run: m[1]!, kind: m[2] as "daily" | "full" });
    }
  }
  found.sort((x, y) => y.run.localeCompare(x.run));
  for (const f of found) {
    if (sql instanceof Set) { if (sql.has(runKey(f))) continue; }
    else if (sql) {
      const stored = (await sql`select id from backup_destinations where remote = ${f.remote} order by id desc limit 1` as { id: number }[])[0];
      if (stored && (await sql`select 1 from backup_copies where destination = ${stored.id} and machine = ${machine} and run = ${f.run} and kind = ${f.kind} limit 1`).length
          && !(await goodRuns(sql, stored.id, machine, { checked: false, kind: f.kind })).some((r) => r.run === f.run)) continue;
    }
    const status = await read(["cat", statusPath({ remote: f.remote }, machine, f.run, f.kind)]);
    let parts: Partial<Record<Archive, Part>>;
    try { parts = status.code === 0 ? JSON.parse(status.out) : {}; } catch { continue; }
    // A status is written only once every part of its run landed (copy.ts, `publish`).
    yield { ...f, parts: partsOf(f.run).flatMap((a) => (parts[a] ? [[a, parts[a]!] as [Archive, Part]] : [])) };
  }
}

/** The bytes a full run's sealed files take, as its status records them. */
const sealedSize = (picked: Picked) => picked.parts.reduce((n, [, p]) => n + Number(p.size ?? 0), 0);

/**
 * The room a whole restore needs, checked before anything stops (BK34) where it is known then: when the first run
 * `pick` would try is a full one, whose sealed files it needs room for before it reads any. Whether a daily run reads
 * back, and what a full one writes, is known only from reading it, after the stop. The line that refuses, or null.
 */
async function roomFirst(w: Whole, remotes: string[], machine: string, need: Archive[], sql: SQL | Set<string> | null, recoveryConfig: string, signal?: AbortSignal): Promise<Line | null> {
  // Match the configuration the pick will use, without changing the running Hub's destinations (BK16 BK34).
  // A remote name can already exist here and point somewhere else, including through another alias.
  const dir = scratch(w.home, "preflight");
  try {
    const all = sections(configText(w.home));
    for (const [name, section] of sections(recoveryConfig)) all.set(name, section);
    const config = join(dir, "rclone.conf");
    writeInHome(w.home, config, [...all.values()].join("\n"), { mode: 0o600 });
    const seen = { unreadable: false };
    for await (const first of runsOf(w, remotes, machine, need, sql, seen, config, signal)) {
      if (seen.unreadable || first.kind === "daily" || !toolPath(w.programs, "tar") || !toolPath(w.programs, "openssl")) return null;
      return await room(w.freeSpace, join(backupFolder(w.home), "tmp"), sealedSize(first));
    }
    return null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Whether a path a run would write lies outside this Hub's home or behind a link in it (IH22). */
const outside = (home: Home, paths: string[]) => paths.some((p) => linkFree(home.root, p) === "refused" && linkFree(home.root, p, "file") === "refused");

/** Infer older copies only from complete archive roots or structured Hub paths, never an ancestor's name.
 * Every archived entry must fit the same home; an ambiguous or unrelated set is refused. */
function sourceHome(paths: string[]): string | undefined {
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) return undefined;
  const roots = new Set(paths.map((p) => p.replace(/\/$/, "").match(/^(.*)\/(?:settings\.json|backup\/stage(?:\/[^/]+)?|people\/\d+\/(?:vault|voice)(?:\/.*)?|files|engines|logs|zone\.git)$/)?.[1]).filter((p): p is string => !!p));
  const candidates = [...roots].filter((root) => paths.every((p) => p.startsWith(root + "/")));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** A path outside the archived home is refused, never interpreted relative to the replacement's home. */
function relocated(home: Home, source: string, path: string): string {
  if (!source.startsWith("/") || source === "/" || !path.startsWith(source + "/") || path.split("/").includes("..")) return "/";
  return join(home.root, path.slice(source.length + 1));
}

/**
 * The regular files a tar stream holds and their sizes, read from its headers as the stream passes (POSIX ustar and
 * pax, GNU long names, sizes in base 256 beyond eight gigabytes), never held whole.
 */
function tarListing(): { files: Map<string, number>; see(chunk: Uint8Array): void } {
  const files = new Map<string, number>();
  let held: Uint8Array = new Uint8Array(0);
  let skip = 0;
  let meta: { type: string; size: number; got: Uint8Array[] } | null = null;
  let next: { path?: string; size?: number } = {};
  const dec = new TextDecoder();
  const str = (b: Uint8Array) => { const end = b.indexOf(0); return dec.decode(end < 0 ? b : b.subarray(0, end)); };
  const num = (b: Uint8Array) => (b[0]! & 0x80 ? b.subarray(1).reduce((n, x) => n * 256 + x, b[0]! & 0x7f) : parseInt(str(b).trim() || "0", 8));
  return {
    files,
    see(chunk) {
      const b = held.length ? Buffer.concat([held, chunk]) : chunk;
      let at = 0;
      for (;;) {
        if (skip) {
          const n = Math.min(skip, b.length - at);
          if (meta) meta.got.push(b.slice(at, at + n));
          at += n;
          skip -= n;
          if (skip) break;
          if (meta) {
            const data = Buffer.concat(meta.got).subarray(0, meta.size);
            if (meta.type === "L") next.path = str(data);
            if (meta.type === "x") for (const r of dec.decode(data).split("\n")) { const m = r.match(/^\d+ (path|size)=(.*)$/); if (m) next = { ...next, [m[1]!]: m[1] === "size" ? Number(m[2]) : m[2] }; }
            meta = null;
          }
        }
        if (b.length - at < 512) break;
        const h = b.subarray(at, at + 512);
        at += 512;
        if (h.every((x) => x === 0)) continue;
        const type = String.fromCharCode(h[156]!);
        const own = num(h.subarray(124, 136));
        if ("xLgK".includes(type)) { meta = { type, size: own, got: [] }; skip = Math.ceil(own / 512) * 512; continue; }
        const size = next.size ?? own;
        if (type === "0" || type === "\0" || type === "7") {
          const prefix = str(h.subarray(345, 500));
          files.set(next.path ?? (prefix ? `${prefix}/${str(h.subarray(0, 100))}` : str(h.subarray(0, 100))), size);
        }
        next = {};
        skip = Math.ceil(size / 512) * 512;
      }
      held = b.slice(at);
    },
  };
}

/**
 * The picked run restored into this home, then the store, the zone copies and the deletion records (BK16 BK17).
 * The run's database parts and bundles land in the copy's staging folder, which a copy empties; the bundles move to a
 * folder of their own at once, and go only once each is in its copy (BK37).
 */
async function bringBack(w: Whole, own: SQL, machine: string, main: boolean, picked: Picked, unread: Unread[]): Promise<WholeResult> {
  const d = { home: w.home, programs: w.programs };
  const kept = main ? await own`select chat, at, erased from tombstones`.catch(() => []) as { chat: number; at: Date; erased: unknown }[] : [];
  const retired = main ? await own`select machine, retired_at, retired_as, retired_key_hash from machines where kind = 'added' and state = 'retired'`.catch(() => []) as Retirement[] : [];
  const stage = join(w.home.root, "backup", "stage");
  const bundles = join(w.home.root, "backup", "restored");
  if (linkFree(w.home.root, stage) === "ok") rmSync(stage, { recursive: true, force: true });
  const retain = (): boolean => {
    if (linkFree(w.home.root, bundles) === "refused") return false;
    for (const name of linkFree(w.home.root, stage) === "ok" ? readdirSync(stage).filter((n) => UNSENT.test(n)) : []) {
      const from = join(stage, name), to = join(bundles, `${picked.run}-${name}`);
      if (linkFree(w.home.root, from, "file") !== "ok" || linkFree(w.home.root, to, "file") === "refused") return false;
      if (linkFree(w.home.root, bundles) === "absent") mkdirSync(bundles, { mode: 0o700 });
      if (linkFree(w.home.root, to, "file") === "absent") renameSync(from, to);
    }
    return true;
  };
  const tar = toolPath(w.programs, "tar");
  for (const [a, p] of picked.parts) {
    const r = picked.kind === "daily" ? await restic(d, { remote: picked.remote }, a, ["restore", `${p.ref}:${p.home}`, "--target", w.home.root, "--overwrite", "if-newer"])
      : tar && p.file ? await openSealed(d, p.file, a, [tar, "-x", "-f", "-", "-C", w.home.root, "--strip-components", String(rel(p.home!).split("/").length), "--keep-newer-files"]) : null;
    // Keep bundles even if the other archive or a later step fails.
    if (!retain()) return refused("restoreStepShared", line("restoreReasonUnsent"));
    if (!(await archiveRead(r, undefined, async () => { unread.push({ remote: picked.remote, ref: p.ref }); }))) {
      return refused("restoreStepArchive", line("restoreReasonUnreadable"), { archive: line(a === "notes" ? "backupNotes" : "backupChats") });
    }
  }
  if (main) {
    const db = await restoreDatabase(w, own, kept, retired);
    if (db) return refused("restoreStepDatabase", db);
    restoredMain(w.home, machine);
  }
  const sources = [...new Set(picked.parts.map(([, p]) => p.home!))];
  for (const source of sources) if (source !== w.home.root) await relocateRows(own, w.home, source, machine, main);
  const unsent = await restoreCopies(w, own, machine, main, bundles);
  if (unsent) return refused("restoreStepShared", unsent);
  await applyDeletions(w.home, own, main, w, sources);
  // What did not come back shows as not set, and what the Hub makes is set again (SE18).
  await secretsAfterRestore(own, w.home, machine, w.clock.now());
  for (const dir of [stage, bundles]) if (linkFree(w.home.root, dir) === "ok") rmSync(dir, { recursive: true, force: true });
  // A recovery reopens remote writers once files, rows and deletion records agree; before that only a refusal for space
  // reopens them, which comes before anything is written (`reopen`).
  if (main) await own.unsafe(`alter database ${DATABASE_NAME} connection limit -1`);
  // The machine runs again as an install leaves it: its programs started on the same path (SR33 BK16).
  try { await startParts(w.services, w.home); } catch (e) { return refused("restoreStepStart", line("restoreReasonSaid", { said: String((e as Error).message ?? e) })); }
  return { ok: true, at: runTime(picked.run) };
}

/** A bundle of a zone copy's shared changes not sent, by its person (contents.ts, `unsentBundles`). */
const UNSENT = /zone-unsent-(\d+)\.bundle$/;

/** A run's identity across destinations and formats, including copies the store already found bad. */
const runKey = (r: { remote: string; run: string; kind: string }) => JSON.stringify([r.remote, r.run, r.kind]);

/**
 * A recovery-proven added machine borrows the main Hub's archive read lock, not its credentials (BK33 BK34).
 * The response stays open for the read; disconnecting releases the connection and its lock. A failed-read report
 * marks only this machine's named copies bad, without changing its credentials or household membership (BK26).
 */
export async function readingFor(home: Home, main: string, r: { machine?: unknown; proof?: unknown; unread?: unknown }, keys: Record<Archive, string> | null, signal: AbortSignal): Promise<Response | null> {
  if (!keys || typeof r.machine !== "string" || r.proof !== recoveryProof(keys, r.machine)) return null;
  const machine = r.machine;
  const sql = connect(home, machineLogin(main), undefined, 1);
  try {
    if (!(await sql`select 1 from machines where machine = ${machine} and kind = 'added' and state = 'joined' and login is not null`).length) {
      await sql.close({ timeout: 0 }); return null;
    }
    if (r.unread !== undefined) {
      if (!Array.isArray(r.unread) || !r.unread.every((u) => u && typeof u.remote === "string" && typeof u.ref === "string")) {
        await sql.close({ timeout: 0 }); return null;
      }
      for (const u of r.unread as Unread[]) await sql`update backup_copies c set bad = true from backup_destinations t
        where t.id = c.destination and t.remote = ${u.remote} and c.ref = ${u.ref} and c.machine = ${machine}`;
      await sql.close({ timeout: 0 });
      return Response.json({ ok: true });
    }
  } catch (e) { await sql.close({ timeout: 0 }); throw e; }
  const stop = new AbortController();
  const ended = () => stop.abort();
  signal.addEventListener("abort", ended, { once: true });
  if (signal.aborted) ended();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      void whileReading(sql, async () => {
        const excluded: string[] = [];
        for (const dest of await sql`select distinct on (remote) id, remote from backup_destinations order by remote, id desc`) {
          const good = new Set((await goodRuns(sql, dest.id, machine, { checked: false })).map((r) => runKey({ ...r, remote: dest.remote })));
          for (const r of await sql`select distinct run, kind from backup_copies where destination = ${dest.id} and machine = ${machine}`) {
            const key = runKey({ remote: dest.remote, run: r.run, kind: r.kind });
            if (!good.has(key)) excluded.push(key);
          }
        }
        stop.signal.throwIfAborted();
        controller.enqueue(new TextEncoder().encode(JSON.stringify(excluded) + "\n"));
        await new Promise<void>((resolve) => {
          stop.signal.addEventListener("abort", () => resolve(), { once: true });
          if (stop.signal.aborted) resolve();
        });
      }, stop.signal).catch((e) => { if (!stop.signal.aborted) controller.error(e); }).finally(async () => {
        signal.removeEventListener("abort", ended);
        await sql.close({ timeout: 0 }).catch(() => {});
      });
    },
    cancel() { ended(); },
  }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}

/** The read-only lock survives until the normal database read lock has finished, including a space refusal. */
async function readAtMain(machine: string, board: string | null, keys: Record<Archive, string>) {
  if (!board?.match(/^(.+):(\d+)$/)) return null;
  const stop = new AbortController();
  const timeout = setTimeout(() => stop.abort(), 30_000);
  try {
    const response = await fetch(`http://${board}/backup/reading`, {
      method: "POST", headers: machineHeaders({ machine, proof: recoveryProof(keys, machine) }), signal: stop.signal,
      body: JSON.stringify({ machine, proof: recoveryProof(keys, machine) }),
    });
    if (!response.ok || !response.body) { stop.abort(); return null; }
    const reader = response.body.getReader();
    let text = "";
    const decoder = new TextDecoder();
    while (!text.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) { stop.abort(); return null; }
      text += decoder.decode(chunk.value, { stream: true });
    }
    const excluded = new Set<string>(JSON.parse(text));
    // Losing the main Hub's lock is a refusal, never permission to rejoin after an unprotected read.
    void reader.read().then(() => stop.abort(), () => stop.abort());
    return {
      excluded, signal: stop.signal,
      async failed(unread: Unread[]): Promise<boolean> {
        try {
          const response = await fetch(`http://${board}/backup/reading`, {
            method: "POST", headers: machineHeaders({ machine, proof: recoveryProof(keys, machine) }), signal: stop.signal,
            body: JSON.stringify({ machine, proof: recoveryProof(keys, machine), unread }),
          });
          return response.ok && (await response.json() as { ok?: boolean }).ok === true;
        } catch { return false; }
      },
      async close() { stop.abort(); await reader.cancel().catch(() => {}); },
    };
  } catch { stop.abort(); return null; } finally { clearTimeout(timeout); }
}

/**
 * An added machine's place in the household again (BK16 IH22): its key, proven to the main machine's Board with the
 * recovery file, and its login's password from it; its name and the main machine's address as the recovery file has
 * them. Null when done, else why not.
 */
async function rejoin(w: Whole, machine: string, board: string | null, keys: Record<Archive, string>): Promise<Line | null> {
  const m = board?.match(/^(.+):(\d+)$/);
  if (!m) return line("restoreReasonNoBoard");
  const key = keyOf(w.home);
  try {
    // A new password, made here and kept here; the main machine gets only its verifier (SR33).
    const password = randomBytes(24).toString("hex");
    const res = await fetch(`http://${m[1]}:${m[2]}/backup/rejoin`, {
      method: "POST", headers: machineHeaders({ machine, proof: recoveryProof(keys, machine) }),
      body: JSON.stringify({ machine, key, proof: recoveryProof(keys, machine), verifier: scramVerifier(password) }), signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return line("restoreReasonNotTaken");
    const got = await res.json() as { login: string };
    if (got.login !== machineLogin(machine)) return line("restoreReasonNotTaken");
    writePassword(w.home, got.login, password);
    if (!joinedTo(w.home)) writeJoined(w.home, { machine, main: m[1]!, board: Number(m[2]) });
    return null;
  } catch { return line("restoreReasonNoAnswer"); }
}

/**
 * Main side of an added machine's whole restore (BK16 IH22): a joined added machine that proves it holds the recovery
 * file takes the key it sends as its own, and gets its login's password, the login made again where the store is new.
 * Its database access follows it to the address it asks from, as a join request's does, taken by the same check: the
 * old address's line goes, the new one's comes, and the store records it.
 */
export async function rejoinFor(home: Home, sql: SQL, r: { machine?: unknown; key?: unknown; proof?: unknown; verifier?: unknown; address: string | null }, keys: Record<Archive, string> | null): Promise<{ login: string } | null> {
  if (!keys || typeof r.machine !== "string" || typeof r.key !== "string" || !/^[0-9a-f]{64}$/.test(r.key) || r.proof !== recoveryProof(keys, r.machine)) return null;
  if (typeof r.verifier !== "string" || !VERIFIER.test(r.verifier)) return null;
  const row = (await sql`select login, address from machines where machine = ${r.machine} and kind = 'added' and state = 'joined'` as { login: string | null; address: string | null }[])[0];
  if (!row?.login) return null;
  const address = observedAddress(r.address);
  const admin = connect(home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    await quiet(admin);
    // Its login made again with the verifier of the password it made: the password stays on that machine (SR33).
    await applyVerifier(admin, row.login, r.verifier);
    forgetPassword(home, row.login);
    await grantLogin(admin, row.login);
    if (row.address !== address) await setAccess(home, admin, row.login, row.address, false);
    await setAccess(home, admin, row.login, address, true);
  } finally { await admin.close({ timeout: 0 }).catch(() => {}); }
  await sql`update machines set key_hash = ${keyHash(r.key)}, address = ${address} where machine = ${r.machine}`;
  return { login: row.login };
}

/**
 * The database back on the main machine: the notes part, its shape and every row but the chats' text, then that text,
 * through psql with no startup file (-X); the deletion records a store that survived held, kept; every request a
 * copy left taken made due again; and every machine's login made where it is gone, with what it may do.
 */
async function restoreDatabase(w: Whole, admin: SQL, kept: { chat: number; at: Date; erased: unknown }[], retired: Retirement[]): Promise<Line | null> {
  const psql = toolPath(w.programs, "psql");
  if (!psql) return line("restoreReasonTool", { tool: "psql" });
  const env = toolEnv(w.home, { ...w.programs, path: "/usr/bin:/bin" }, { PGPASSWORD: passwordOf(w.home, ADMIN_LOGIN) });
  const base = [psql, "-X", "-h", w.home.database, "-p", String(DATABASE_PORT), "-U", ADMIN_LOGIN, "-d", DATABASE_NAME, "-w", "-q", "-v", "ON_ERROR_STOP=1"];
  const stage = join(w.home.root, "backup", "stage");
  for (const file of ["notes-database.sql", "chats-database.sql"]) {
    if (linkFree(w.home.root, join(stage, file), "file") !== "ok") continue;
    // The notes part brings every table, and drops only those it knows: one made since, as a newer plugin's is, would
    // hold on to the tables it points at.
    if (file === "notes-database.sql") for (const { name } of await admin`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname = 'public'` as { name: string }[]) await admin.unsafe(`drop table if exists ${name} cascade`);
    const r = await pipeline([[...base, "-f", join(stage, file)]], { env });
    if (!r.ok) return line("restoreReasonSaid", { said: r.err.trim().split("\n").at(-1) ?? "psql" });
  }
  await quiet(admin);
  // The tables as this Hub has them, whatever the copy's had: what the copy lacks is added, as at an install.
  await makeTables(admin);
  await upgradeNames(admin);
  // Grafana brings back the saved dashboards once it answers (SR27).
  await afterRestore(admin);
  for (const t of kept) await admin`insert into tombstones (chat, at, erased) values (${t.chat}, ${t.at}, ${t.erased ?? null}) on conflict (chat) do nothing`;
  await admin`update backup_requests set started_at = null where started_at is not null and done_at is null`;
  await admin`update backup_restores set started_at = null where started_at is not null and done_at is null`;
  await retiredAgain(admin, retired);
  await machineLoginsBack(w.home, admin);
  return null;
}

/** A machine the store that survived had retired, as it was retired. */
type Retirement = { machine: string; retired_at: Date; retired_as: "retired" | "gone"; retired_key_hash: string | null };

/**
 * Each retire a store that survived held, made again in a restored copy older than it (IH30 IH33), before any login
 * comes back: the machine stays retired, gets no login, access line or secrets, and is told it is retired when it next
 * asks, as deleted chats stay deleted by their records (CH26). Its chats there are archived again, with the line.
 */
async function retiredAgain(admin: SQL, retired: Retirement[]): Promise<void> {
  for (const r of retired) {
    const row = (await admin`select machine, name, login from machines where machine = ${r.machine} and kind = 'added' and state = 'joined'` as { machine: string; name: string; login: string | null }[])[0];
    if (!row) continue;
    await admin.begin(async (tx) => {
      await retiredRows(tx, row, r.retired_as, new Date(r.retired_at), r.retired_key_hash);
      // The copy's verifier would let its login be made again; the restored mark is told again.
      if (row.login) await tx`delete from login_verifiers where login = ${row.login}`;
      await tx`update in_touch set gone_told = false where machine = ${r.machine}`;
    });
  }
}

/**
 * Every machine's login made again after a restore of the main machine's database (SR25 SR33): another machine's with
 * the verifier the dump carried, so it connects unchanged with the password it keeps; this machine's own made here.
 */
export async function machineLoginsBack(home: Home, admin: SQL): Promise<void> {
  const verifiers = new Map((await admin`select login, verifier from login_verifiers` as { login: string; verifier: string }[]).map((v) => [v.login, v.verifier]));
  for (const m of await admin`select login, address, kind from machines where login is not null and state = 'joined'` as { login: string; address: string | null; kind: string }[]) {
    // Another machine's login comes back with the verifier the dump carried, so that machine connects unchanged with
    // the password it keeps (SR25); this machine's own is made again here, its password kept here (SR33).
    // One with no verifier kept makes its own again when it rejoins: this machine never makes a password for it.
    const kept = m.kind === "added" ? verifiers.get(m.login) : undefined;
    if (m.kind === "added" && !kept) continue;
    if (kept) await applyVerifier(admin, m.login, kept);
    // Login probes are intentionally refused by the restore fence. Preserve the main machine's
    // local password instead of treating that refusal as an invalid credential and rotating it.
    else if (linkFree(home.root, join(home.passwords, m.login), "file") === "ok")
      await applyVerifier(admin, m.login, scramVerifier(passwordOf(home, m.login)));
    else await ensureLogin(home, admin, m.login);
    await grantLogin(admin, m.login);
    if (m.kind === "added") await setAccess(home, admin, m.login, m.address, true);
  }
}

/**
 * The vault copies a machine holds, made again where the restore did not bring them (BK16 BK37): an added machine's
 * vaults and zone copies from the main machine, as its join makes them, and on every machine each zone copy, which no
 * archive holds, from the zone's reference, the zone's `_files/` the archive brought kept in it. Then each staged
 * bundle of shared changes a copy kept and had not sent (SY12) goes into its copy as the sync takes the reference's
 * changes: what agents wrote there saved first, then merged, both versions of a note kept for the agent, never a reset;
 * the next run sends them. Null once every bundle is in, else why not; the staged bundles stay until then.
 */
async function restoreCopies(w: Whole, sql: SQL, machine: string, main: boolean, stage: string): Promise<Line | null> {
  // Archive-only binaries can create a vault's directories without its repository. Rebuild the
  // missing repositories around those bytes, vaults first so their shared-folder settings are known.
  const restoreCopy = async (c: Awaited<ReturnType<typeof copiesOf>>[number]): Promise<boolean> => {
    if (inHome(w.home, join(c.path, ".git")) === "ok") return c.kind === "zone"
      || (await cloneCopy(w.home, w.programs, c, keyPairs(w.home), AbortSignal.timeout(600_000))) === null;
    if (inHome(w.home, c.path) === "refused") return false;
    const dir = scratch(w.home, "clone");
    const into = join(dir, "copy");
    try {
      if (await cloneCopy(w.home, w.programs, { ...c, path: into }, keyPairs(w.home), AbortSignal.timeout(600_000))) return false;
      // Keep archived files where present; move only missing clone entries, checking every destination.
      const fill = (from: string, to: string): boolean => {
        const folder = inHome(w.home, from, "folder") === "ok";
        if (!folder && inHome(w.home, from, "file") !== "ok") return false;
        const state = inHome(w.home, to, folder ? "folder" : "file");
        if (state === "refused") return false;
        if (folder) {
          if (state === "absent") mkdirSync(to, { mode: 0o700 });
          return readdirSync(from).every((name) => fill(join(from, name), join(to, name)));
        }
        if (state === "absent") renameSync(from, to);
        return true;
      };
      if (inHome(w.home, dirname(c.path)) === "absent") mkdirSync(dirname(c.path), { recursive: true, mode: 0o700 });
      return fill(into, c.path);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  if (!main) for (const c of (await copiesOf(w.home, sql)).filter((c) => c.kind === "vault")) {
    if (!(await restoreCopy(c))) return line("restoreReasonVaults");
  }
  const zones = (await copiesOf(w.home, sql)).filter((c) => c.kind === "zone");
  for (const c of zones) if (!(await restoreCopy(c))) return line("restoreReasonVaults");
  const d: SyncDeps = { home: w.home, sql, clock: w.clock, machine, programs: w.programs };
  for (const name of inHome(w.home, stage) === "ok" ? readdirSync(stage) : []) {
    const person = name.match(UNSENT)?.[1];
    if (!person) continue;
    const c = zones.find((z) => z.person === Number(person));
    const opened = c ? await openRepo({ home: w.home, programs: w.programs, dir: c.path, remote: c.remote, pairs: keyPairs(w.home) }) : null;
    if (!c || !opened || "refused" in opened || (await opened.git(["fetch", "--quiet", join(stage, name), "HEAD"])).code !== 0) return line("restoreReasonUnsent");
    if (!(await takeIn(d, c, opened, "FETCH_HEAD", AbortSignal.timeout(600_000)))) return line("restoreReasonUnsent");
  }
  return null;
}

/**
 * The deletion records applied after the database is back (BK17 CH26): each deleted chat's files folder, its voice
 * notes and its engine sessions go, as its record and the rows a restored store brought back name them, every session
 * a chat's deletion erases among them; then the rows themselves go again on the main machine.
 */
async function applyDeletions(home: Home, sql: SQL, main: boolean, d: Pick<BackupDeps, "programs" | "clock">, sources: string[] = []): Promise<void> {
  const gone = await sql`select t.chat, t.erased, exists (select 1 from chats c where c.id = t.chat) as back from tombstones t` as { chat: number; erased: { sessions?: { engine: Engine; session: string }[]; paths?: string[] } | null; back: boolean }[];
  for (const t of gone) {
    const chat = Number(t.chat);
    const paths = [...(t.erased?.paths ?? []), ...(t.back ? await voicePaths(sql, chat) : [])];
    const sessions = [...(t.erased?.sessions ?? []), ...(t.back ? await sessionsOf(sql, chat) : [])];
    for (const old of paths) {
      const source = sources.find((s) => old.startsWith(s + "/"));
      const p = source ? relocated(home, source, old) : old;
      if (linkFree(home.root, p, "file") === "ok") rmSync(p);
    }
    for (const s of sessions) await eraseSession(home, s.engine, s.session, d);
    const dir = join(home.files, String(chat));
    if (linkFree(home.root, dir) === "ok") rmSync(dir, { recursive: true, force: true });
  }
  if (main) await dropTombstoned(sql);
}

/** Originals and transcripts belong to main; copies and placed worker outputs belong to the receiving chat (BK16 IH10 WK32). */
async function relocateRows(sql: SQL, home: Home, source: string, machine: string, main: boolean): Promise<void> {
  const prefix = source + "/", into = home.root + "/", start = prefix.length + 1;
  await sql.begin(async (tx) => {
    if (main) {
      await tx`update files set path = ${into} || substring(path from ${start}) where starts_with(path, ${prefix})`;
      await tx`update voices set words_path = ${into} || substring(words_path from ${start}) where starts_with(words_path, ${prefix})`;
    } else await tx`update files f set copy_path = ${into} || substring(f.copy_path from ${start}) from messages m, chats c
      where f.message = m.id and m.chat = c.id and c.machine = ${machine} and starts_with(f.copy_path, ${prefix})`;
    await tx`update worker_files f set placed = ${into} || substring(f.placed from ${start}) from workers w, chats c
      where f.worker = w.id and w.chat = c.id and c.machine = ${machine} and starts_with(f.placed, ${prefix})`;
    if (main) await tx`update worker_files set at_main = ${into} || substring(at_main from ${start}) where starts_with(at_main, ${prefix})`;
  });
}

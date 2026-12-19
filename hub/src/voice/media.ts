import type { SQL } from "bun";
import { closeSync, openSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { PlatformError, type ChatApp, type FileKind, type Platform } from "../chat/app.ts";
import { KIND_NAMES, PLATFORM_NAMES } from "../chat/intake.ts";
import { storeLine, type ChatRow } from "../chat/posts.ts";
import { HubError } from "../errors.ts";
import { linkFree, personFolder, type Home } from "../home.ts";
import type { Settings } from "../settings/settings.ts";
import { raiseIn, warningKey, type Finding } from "../store/store.ts";
import { line, type LineKey } from "../text/catalog.ts";

// Where what people send is kept (VN31 VN32), a download that fails (VN16 VN17), a lost message (VN18 VN19) and the
// delete setting (VN33). The bytes stay on the main machine, which downloads them; nothing here renames a file.

/** A time as a folder or file name: sortable, and the same on every file system. */
export const timeName = (at: Date) => at.toISOString().replace(/:/g, "-");

/**
 * A received file's name as the platform gave it, byte for byte. Only a name no file system can hold as one file (empty,
 * "." or "..", or one with a slash or a NUL) is kept as "file", so no name can lead outside its folder.
 */
export function diskName(name: string): string {
  return !name || name === "." || name === ".." || /[/\0]/.test(name) ? "file" : name;
}

/**
 * A path inside a folder made of names that each pass as a file's name, such as a worker's file in a sub-folder of
 * its output folder; null for one that would leave the folder or names nothing.
 */
export function diskPath(rel: string): string | null {
  const parts = rel.split("/");
  return parts.every((p) => diskName(p) === p) ? join(...parts) : null;
}

/** What a file system answers when it cannot hold a name: too long, or not a name it takes. */
const NAME_REFUSED = new Set(["ENAMETOOLONG", "EILSEQ", "EINVAL"]);

/** The folder a stored file goes in, made inside the Hub's home with no link on the way; throws when one is there. */
function folderIn(home: Home, folder: string): void {
  if (linkFree(home.root, folder) === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: folder }));
  // Only parts found missing are made here, under folders just checked to be no links.
  mkdirSync(folder, { recursive: true });
  if (linkFree(home.root, folder) !== "ok") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: folder }));
}

/**
 * Writes bytes to the first of `places` that holds no file yet, as one exclusive create, which never follows a link
 * there, so two files with one name never meet in one folder and none is written over; returns where it went.
 */
function writeNew(home: Home, places: (n: number) => string, bytes: Uint8Array): string {
  for (let n = 1; ; n++) {
    const path = places(n);
    folderIn(home, dirname(path));
    try { writeExclusive(home, path, bytes); return path; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

/** Remove a failed write only after this call exclusively created its file (VN31 CH23). */
function writeExclusive(home: Home, path: string, bytes: Uint8Array | string): void {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, bytes); }
  catch (error) {
    if (linkFree(home.root, path, "file") === "ok") rmSync(path);
    throw error;
  } finally { closeSync(fd); }
}

/** A voice note's words, written beside its audio as a new file: an old one there, a link above all, is never followed. */
export function writeWords(home: Home, path: string, words: string): void {
  folderIn(home, dirname(path));
  if (linkFree(home.root, path, "file") === "ok") rmSync(path);
  writeExclusive(home, path, words);
}

/**
 * Saves a downloaded file. A voice note goes into its person's own folder, named by the time it was sent and its chat,
 * beside the person's vault (VN31). Any other file goes into its chat's folder, in a folder named by the time it arrived,
 * under its own name; a second file of the same name that arrived at the same time goes into the next such folder (VN32).
 * A name the file system refuses is kept as "file"; any other failure throws, for the download's retry (VN16).
 */
export function saveBytes(home: Home, f: { kind: FileKind; name: string; chat: number; person: number | null; received_at: Date; sent_at?: Date | null }, bytes: Uint8Array, nested = false): string {
  const save = (name: string): string => {
    const arrived = new Date(f.received_at);
    if (f.kind === "voice" && f.person !== null) {
      const ext = name === "file" ? ".ogg" : extname(name) || ".ogg";
      const base = `${timeName(new Date(f.sent_at ?? arrived))}-chat-${f.chat}`;
      return writeNew(home, (n) => join(personFolder(home, f.person!), "voice", `${base}${n > 1 ? `-${n}` : ""}${ext}`), bytes);
    }
    const folder = join(home.files, String(f.chat), timeName(arrived));
    return writeNew(home, (n) => join(`${folder}${n > 1 ? `-${n}` : ""}`, name), bytes);
  };
  // A worker's file keeps its path inside its output folder, each part checked; any other file is one name (WK32 VN32).
  try { return save((nested && diskPath(f.name)) || diskName(f.name)); } catch (e) {
    if (!NAME_REFUSED.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
    return save("file");
  }
}

/** Stream a worker's file into an exclusive destination, with bounded memory and cleanup on interruption (WK32 CH23). */
export async function saveStream(home: Home, file: Parameters<typeof saveBytes>[1], stream: ReadableStream<Uint8Array>, signal?: AbortSignal, write: (fd: number, bytes: Uint8Array) => Promise<void> = async (fd, bytes) => { writeFileSync(fd, bytes); }): Promise<string> {
  const path = saveBytes(home, file, new Uint8Array(), true);
  const reader = stream.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", stop, { once: true });
  let fd: number | undefined;
  try {
    if (linkFree(home.root, path, "file") !== "ok") throw new Error(line("causeBehindLink", { path }));
    fd = openSync(path, "a");
    for (;;) {
      if (signal?.aborted) throw new Error(line("turnStopped"));
      const chunk = await reader.read();
      if (signal?.aborted) throw new Error(line("turnStopped"));
      if (chunk.done) return path;
      await write(fd, chunk.value);
    }
  } catch (error) {
    if (linkFree(home.root, path, "file") === "ok") rmSync(path);
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
    signal?.removeEventListener("abort", stop);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** The words file beside a voice note: the same name, ending in .txt (VN31). */
export const wordsPath = (audio: string) => join(dirname(audio), `${basename(audio, extname(audio))}.txt`);

/** The longest a download waits before its next try: the File wait, never longer than the Retry wait (VN16). */
export const downloadWaitMs = (s: Settings) => Math.min(s.fileWait, s.retryWait * 60) * 1000;

/** A failure in its own words, for the log: its status first, on one line, short, as a CDN's error page can be long. */
export function rawCause(e: unknown): string {
  const text = String((e as Error)?.message ?? e).replace(/\s+/g, " ").trim();
  const status = (e as { status?: number })?.status;
  const said = text.length > 300 ? `${text.slice(0, 299)}.` : text;
  return status ? `${status} ${said}`.trim() : said;
}

/**
 * A failed download or save as people see it: a fixed cause from the catalog, never the platform's, the file system's
 * or the store's own words, which hold paths and raw errors and go to the log only (X03 X18).
 */
export function fileCause(e: unknown, stage: "download" | "save", platform: Platform): string {
  if (stage === "save") {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "BEHIND_LINK") return line("copyLinked");
    if (code === "ENOSPC") return line("copyNoSpace");
    if (code === "EACCES" || code === "EPERM") return line("copyDenied");
    return line("causeSaveFailed");
  }
  const slots = { platform: line(PLATFORM_NAMES[platform]) };
  // A status of 0 is a request that never reached the platform.
  if (!(e instanceof PlatformError) || e.status === 0) return line("causeDownloadUnreached", slots);
  return line(e.status >= 500 ? "causeDownloadUnavailable" : "causeDownloadRefused", slots);
}

/** Copy failures are shown only as fixed causes, never filesystem or remote error text (X03). */
export function copyCause(e: unknown): string {
  const message = String((e as Error)?.message ?? e);
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "BEHIND_LINK" || /behind a link/.test(message)) return line("copyLinked");
  if (code === "ENOSPC") return line("copyNoSpace");
  if (code === "EACCES" || code === "EPERM") return line("copyDenied");
  if (/^[45]\d{2}\b/.test(message)) return line("copyUnavailable");
  return line("copyFailed");
}

/** A file as warnings and lines name it, with its message's chat and person. */
export interface MediaRow {
  id: number; message: number; kind: FileKind; name: string; chat: number; chat_name: string; platform: Platform; person: number | null;
  person_name: string | null; received_at: Date; cause: string | null; told_window: boolean;
}

/** A voice note or file that never reached the agent: one card each, Seen allowed, its last cause folded (VN18). */
export function lostFinding(f: MediaRow, how: "lostNotTranscribed" | "lostNotDownloaded", cause: string): Finding {
  return {
    kind: "lost-message", subject: `file-${f.id}`,
    what: { key: "lostWhat", slots: { kind: { key: KIND_NAMES[f.kind] }, person: f.person_name ?? "", chat: f.chat_name, how: { key: how } } },
    todo: { key: "lostTodo" }, facts: [{ key: "lostCause", slots: { cause } }],
  };
}

/**
 * A failed try after the retry window, or the window passing on the clock: the lost message is raised, again if Seen
 * hid it, so it comes back with the next failed try and never on a timer (VN19 X06). The window's line goes to the
 * person when `tell`, which its caller claims once (VN11 VN16).
 */
export async function pastWindow(tx: SQL, machine: string, app: ChatApp | undefined, chat: ChatRow, f: MediaRow, how: "lostNotTranscribed" | "lostNotDownloaded", cause: string, tell: boolean, words: { key: LineKey; slots: Record<string, string | number> }, at: Date): Promise<void> {
  await raiseIn(tx, machine, lostFinding(f, how, cause), at);
  if (tell) await storeLine(tx, app, chat, words.key, words.slots, at);
}

/** The media arrived: its lost message ends, and its going is written to history (VN19 X06). */
export async function mediaArrived(tx: SQL, machine: string, file: number, at: Date): Promise<void> {
  const gone = await tx`delete from warnings where key = ${warningKey(machine, "lost-message", `file-${file}`)} returning what` as { what: unknown }[];
  for (const g of gone) await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "historyGone", slots: { what: g.what } }})`;
}

/**
 * Records a failed download: its cause, its next try at most one Retry wait later, and with no end; once the retry
 * window has passed since the message came, the person is told once and the Board shows a lost message (VN16 VN18).
 */
export async function downloadFailed(sql: SQL, deps: { machine: string; apps: Partial<Record<Platform, ChatApp>> }, s: Settings, f: MediaRow, cause: string, at: Date): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`update files set tries = tries + 1, cause = ${cause}, next_try_at = ${new Date(at.getTime() + downloadWaitMs(s))} where id = ${f.id}`;
    if (at.getTime() - new Date(f.received_at).getTime() < s.retryWindow * 3_600_000) return;
    const chat = (await tx`select * from chats where id = ${f.chat}` as ChatRow[])[0]!;
    const tell = (await tx`update files set told_window = true where id = ${f.id} and not told_window returning id`).length > 0;
    await pastWindow(tx, deps.machine, deps.apps[f.platform], chat, f, "lostNotDownloaded", cause, tell, { key: "lineDownloadSlow", slots: { kind: line(KIND_NAMES[f.kind]), cause } }, at);
  });
}

/**
 * The download's retry window on the clock, by itself: once it has passed for a file whose download failed, the person
 * is told once and the Board shows a lost message, whenever its next try is due. Claimed only while the file is still
 * not saved, in the transaction that tells it, so a file saved since it was read raises nothing (VN16 VN18).
 */
export async function downloadWindows(sql: SQL, deps: { machine: string; apps: Partial<Record<Platform, ChatApp>> }, s: Settings, at: Date): Promise<void> {
  const due = await sql`select f.id from files f join messages m on m.id = f.message
                        where f.saved_at is null and not f.too_big and f.cause is not null and not f.told_window
                          and m.received_at <= ${new Date(at.getTime() - s.retryWindow * 3_600_000)} order by f.id` as { id: number }[];
  for (const d of due) {
    await sql.begin(async (tx) => {
      const f = (await tx`select f.*, m.chat, m.person, m.received_at, c.platform, c.name as chat_name, p.name as person_name from files f join messages m on m.id = f.message
                          join chats c on c.id = m.chat left join people p on p.id = m.person where f.id = ${d.id}` as MediaRow[])[0]!;
      if (!(await tx`update files set told_window = true where id = ${d.id} and saved_at is null and not told_window returning id`).length) return;
      const chat = (await tx`select * from chats where id = ${f.chat}` as ChatRow[])[0]!;
      await pastWindow(tx, deps.machine, deps.apps[f.platform], chat, f, "lostNotDownloaded", f.cause!, true, { key: "lineDownloadSlow", slots: { kind: line(KIND_NAMES[f.kind]), cause: f.cause! } }, at);
    });
  }
}

/**
 * A file over the platform's limit for a bot is never fetched: the person is told at once, naming that limit, and its
 * message does not wait for it (VN17). The Hub sets no limit of its own.
 */
export async function tooBig(tx: SQL, app: ChatApp | undefined, chat: ChatRow, file: number, kind: FileKind, at: Date): Promise<void> {
  if (!app?.fetchLimit) return;
  await tx`update files set too_big = true, next_try_at = null where id = ${file}`;
  const mb = Math.floor(app.fetchLimit / (1024 * 1024));
  await storeLine(tx, app, chat, "lineTooBig", { kind: line(KIND_NAMES[kind]), mb, platform: line(PLATFORM_NAMES[app.platform]) }, at);
}

/**
 * The delete setting (VN33): stored voice notes, their words and received files go once the chat has read them for the
 * set days, counted from when the answer to the message that carried them was stored: for a voice note whose words came
 * after its message went on, the message its words went with; for a file that came late, the message it went with; for
 * the file of a message a reply answers, the reply that carried it; else its own message; for a message cut off, its
 * carry-on that was answered (CT03). So a voice note whose words
 * are not ready is never deleted: its message went on without them, and nothing has carried them yet. Never by
 * default, never before the chat has read it, and never through a link.
 */
export async function deleteRead(sql: SQL, home: Home, s: Settings, at: Date): Promise<void> {
  for (const d of await dueToDelete(sql, s, at)) {
    // A copy on the added machine its chat runs on goes there first, and only then does the file count as deleted (IH10).
    if (d.copy_path !== null) continue;
    const paths = [d.path, ...(d.words_path ? [d.words_path] : [])];
    if (paths.some((p) => linkFree(home.root, p, "file") === "refused")) continue;
    for (const p of paths) if (linkFree(home.root, p, "file") === "ok") rmSync(p);
    // Its words go with it, the store's copy too: an expired note never supplies them again.
    await sql.begin(async (tx) => {
      await tx`update files set deleted_at = ${at} where id = ${d.id}`;
      await tx`update voices set words = null, pieces = null where file = ${d.id}`;
    });
  }
}

/** The stored files the delete setting takes now, with the machine their chat runs on and its copy there (VN33). */
export async function dueToDelete(sql: SQL, s: Settings, at: Date): Promise<{ id: number; path: string; words_path: string | null; copy_path: string | null; machine: string }[]> {
  if (!s.deleteAfter) return [];
  const before = new Date(at.getTime() - s.deleteAfter * 86_400_000);
  return await sql`select f.id, f.path, v.words_path, f.copy_path, c.machine from files f join messages m on m.id = f.message
                   join chats c on c.id = m.chat left join voices v on v.file = f.id
                   join messages r on r.id = (case when v.went_on is not null and v.state not in ('empty', 'none') then v.went_with
                                                   when f.missed_by is not null or m.kind = 'replied' then f.went_with
                                                   else f.message end)
                   where f.path is not null and f.deleted_at is null
                     and coalesce(r.answered_at, (select min(c.answered_at) from messages c where c.carry_of = r.id)) <= ${before}` as { id: number; path: string; words_path: string | null; copy_path: string | null; machine: string }[];
}

/** Where a chat's voice notes and their words are, for its delete (CH23 VN31). */
export async function voicePaths(sql: SQL, chat: number): Promise<string[]> {
  const rows = await sql`select f.path, v.words_path from files f join messages m on m.id = f.message left join voices v on v.file = f.id
                         where m.chat = ${chat} and f.kind = 'voice' and f.path is not null` as { path: string; words_path: string | null }[];
  return rows.flatMap((r) => [r.path, ...(r.words_path ? [r.words_path] : [])]);
}

/** A chat's downloads still being tried after its message went on without them, for the Board (VN35). */
export async function downloadsOf(sql: SQL, chat: number): Promise<{ kind: FileKind; received_at: Date; tries: number; cause: string | null }[]> {
  return await sql`select f.kind, m.received_at, case when f.saved_at is null then f.tries else f.copy_tries end as tries,
                     case when f.saved_at is null then f.cause else f.copy_cause end as cause from files f join messages m on m.id = f.message
                   where m.chat = ${chat} and f.told_missing and (f.saved_at is null or (f.copied_at is null and f.copy_cause is not null)) and f.deleted_at is null and not f.too_big order by f.id` as { kind: FileKind; received_at: Date; tries: number; cause: string | null }[];
}

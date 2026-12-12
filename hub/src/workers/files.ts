import { connectFile } from "./transfer.ts";
import type { SQL } from "bun";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { asJob } from "../chat/jobs.ts";
import type { Clock } from "../clock.ts";
import type { ChatRow } from "../chat/posts.ts";
import { linkFree, type Home } from "../home.ts";
import { joinedTo, keyOf } from "../machines/joined.ts";
import { keyHash } from "../machines/machines.ts";
import { readSettings } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { diskPath, saveStream } from "../voice/media.ts";
import { reportIfReady, type EndDeps, type WorkerRow } from "./workers.ts";

// A worker's output files reach its chat's own folder, on the chat's machine, before its own folder goes (WK32 WK35):
// each is written there by the one media writer, under its path inside the output folder, in a folder of the chat. A
// worker that ran on another machine hands them over through the main machine's files endpoint, which only an added
// machine calls, proving itself with its key (IH10): it sends what it made when it ran the worker, and fetches what was
// made for its chat when the chat runs there. The main machine is where they meet when both are added machines. A
// hand-over after the worker's own end is a file job of its chat, so an archive or a delete stops it first (CH17 CH23).

/** Credentials and file identity are checked before upgrading the file socket. */
export const FILE_HEADERS = { machine: "x-imprnt-machine", key: "x-imprnt-key", worker: "x-imprnt-worker", name: "x-imprnt-name", workerFile: "x-imprnt-worker-file" } as const;

function drop(home: Home, path: string): void {
  if (linkFree(home.root, path, "file") === "ok") rmSync(path);
}

/** Runs a hand-over as a file job of the worker's chat, which stops with it; nothing when the chat admits no job now. */
async function asFileJob(d: EndDeps, w: Pick<WorkerRow, "chat" | "name">, work: (d: EndDeps) => Promise<void>): Promise<void> {
  const stop = new AbortController();
  await asJob(d.sql, { chat: Number(w.chat), kind: "file", label: line("jobWorkerFiles", { name: w.name }), machine: d.machine, at: d.clock.now() }, stop,
    () => work({ ...d, signal: AbortSignal.any([stop.signal, ...(d.signal ? [d.signal] : [])]) }), () => d.clock.now());
}

/** Where the files a worker made are now: each in its chat's folder, or on its way there; its report follows once all are (WK32). */
export async function deliver(d: EndDeps, w: WorkerRow): Promise<void> {
  const { sql } = d;
  const zone = readSettings(d.home.settings).settings.timeZone;
  const rows = await sql`select * from worker_files where worker = ${w.id} and placed is null and at_main is null order by id` as { id: number; name: string }[];
  const chat = rows.length ? (await sql`select * from chats where id = ${w.chat}` as ChatRow[])[0] : null;
  if (chat) {
    const joined = joinedTo(d.home);
    const arrived = new Date(w.ended_at ?? d.clock.now());
    for (const f of rows) {
      const rel = diskPath(f.name);
      const path = rel && w.folder ? join(d.work, w.folder, "output", rel) : "";
      // A file no longer there to hand over is left out, so the report still goes.
      if (!path || linkFree(d.work, path, "file") !== "ok") { await sql`delete from worker_files where id = ${f.id}`; continue; }
      let at: string | null = null;
      let claimed = false;
      try {
        if (chat.machine === d.machine || !joined) {
          // Here on the chat's machine, or on the main machine, which holds it for the added machine its chat runs on.
          at = await saveStream(d.home, { kind: "file", name: f.name, chat: chat.id, person: null, received_at: arrived }, Bun.file(path).stream(), d.signal);
          const here = chat.machine === d.machine;
          claimed = (await sql`update worker_files set at_main = ${here ? null : at}, placed = ${here ? at : null}, cause = null
                               where id = ${f.id} and placed is null and at_main is null returning id`).length > 0;
        } else {
          // The main machine claims the file's row as it keeps the copy (workerFileIn).
          await push(d, w, f.name, path);
        }
      } catch (e) {
        // Tried again at the machine's next tick; the report waits for it.
        await sql`update worker_files set cause = ${String((e as Error)?.message ?? e).slice(0, 200)} where id = ${f.id} and placed is null and at_main is null`;
      } finally {
        // A copy whose claim did not commit, refused or failed, goes, as the receiver's and a fetch's do.
        if (at && !claimed) drop(d.home, at);
      }
    }
  }
  await sql.begin((tx) => reportIfReady(tx, w.id, d.clock.now(), zone));
}

/**
 * A hand-over after the worker's end, as a file job of its chat, only while a file of it is still to hand over; else
 * only its report, once every file is where it goes (WK32 CH17).
 */
export async function deliverLater(d: EndDeps, w: WorkerRow): Promise<void> {
  if ((await d.sql`select 1 from worker_files where worker = ${w.id} and placed is null and at_main is null limit 1`).length) return await asFileJob(d, w, (j) => deliver(j, w));
  if (!w.reported) await d.sql.begin((tx) => reportIfReady(tx, w.id, d.clock.now(), readSettings(d.home.settings).settings.timeZone));
}

/**
 * An added machine sends a file its worker made to the main machine, which keeps it in the chat's folder there: its
 * bytes as they are, one acknowledged piece at a time, so neither end reads ahead of the receiving disk;
 * the machine, its key, the worker and the file's name go as headers, the names encoded, proven before the socket opens.
 */
async function push(d: EndDeps, w: WorkerRow, name: string, file: string): Promise<string> {
  const j = joinedTo(d.home)!;
  const headers = { "content-type": "application/octet-stream", [FILE_HEADERS.machine]: encodeURIComponent(j.machine), [FILE_HEADERS.key]: keyOf(d.home), [FILE_HEADERS.worker]: String(w.id), [FILE_HEADERS.name]: encodeURIComponent(name) };
  const channel = await connectFile(`http://${j.main}:${j.board}/files`, headers, d.clock, d.signal);
  try {
    await channel.file(d.fileIO?.open(file) ?? Bun.file(file));
    const result = await channel.next();
    if (typeof result !== "string") throw new Error(line("copyFailed"));
    const { path } = JSON.parse(result) as { path?: unknown };
    if (typeof path !== "string") throw new Error(line("copyFailed"));
    channel.send("saved");
    return path;
  } finally { channel.close(); }
}

/**
 * The files workers made for this machine's chats that wait for it on the main machine. An added machine fetches each
 * into the chat's folder here, as a file job of the chat (WK32); on the main machine, a chat that runs here again, as
 * one reopened after its machine was retired, has them where they are already (CT23).
 */
export async function pulls(d: EndDeps): Promise<void> {
  const j = joinedTo(d.home);
  const zone = readSettings(d.home.settings).settings.timeZone;
  const rows = await d.sql`select f.id, f.name, f.at_main, w.id as worker, w.chat, w.name as worker_name, w.ended_at from worker_files f join workers w on w.id = f.worker join chats c on c.id = w.chat
                           where c.machine = ${d.machine} and f.placed is null and f.at_main is not null order by f.id` as { id: number; name: string; at_main: string; worker: number; chat: number; worker_name: string; ended_at: Date | null }[];
  for (const f of rows) {
    if (!j) {
      if ((await d.sql`update worker_files set placed = at_main, cause = null where id = ${f.id} and placed is null returning id`).length) await d.sql.begin((tx) => reportIfReady(tx, Number(f.worker), d.clock.now(), zone));
      continue;
    }
    await asFileJob(d, { chat: f.chat, name: f.worker_name }, async (job) => {
      let at: string | null = null;
      let claimed = false;
      try {
        const channel = await connectFile(`http://${j.main}:${j.board}/files`, {
          [FILE_HEADERS.machine]: encodeURIComponent(j.machine), [FILE_HEADERS.key]: keyOf(d.home), [FILE_HEADERS.workerFile]: String(f.id),
        }, job.clock, job.signal);
        try {
          at = await saveStream(d.home, { kind: "file", name: f.name, chat: Number(f.chat), person: null, received_at: new Date(f.ended_at ?? d.clock.now()) }, channel.stream(), job.signal, d.fileIO?.write);
          channel.send("saved");
        } finally { channel.close(); }
        // Kept only while its row still wants it: a chat deleted meanwhile took the row, and the copy goes (CH23).
        claimed = (await d.sql`update worker_files set placed = ${at}, cause = null where id = ${f.id} and placed is null returning id`).length > 0;
        if (claimed) await d.sql.begin((tx) => reportIfReady(tx, Number(f.worker), d.clock.now(), zone));
      } catch (e) {
        // A copy once claimed is where the file is, whatever fails after it; the report is tried again on the tick.
        if (!claimed) await d.sql`update worker_files set cause = ${String((e as Error)?.message ?? e).slice(0, 200)} where id = ${f.id}`;
      } finally {
        if (at && !claimed) drop(d.home, at);
      }
    });
  }
}

/** The added machine that proves itself with its key, as the main machine's store knows it, or null. */
const proven = async (sql: SQL, machine: unknown, key: unknown): Promise<boolean> =>
  typeof machine === "string" && typeof key === "string"
  && (await sql`select 1 from machines where machine = ${machine} and kind = 'added' and state = 'joined' and key_hash = ${keyHash(key)}`).length > 0;

/**
 * Main side: a file a worker on the added machine that proves itself made, sent as the request's body, kept in its chat's folder here under its
 * path in the output folder, each part of it checked, and its row claimed: where it is now, or null when the machine
 * or the worker is not that one's, the file is claimed already, or its chat is going (WK32 IH10 CH23). It is written
 * and claimed as a file job of the chat, and the claim reads the chat again under its row, so a copy written as a
 * delete came is removed, never left in a folder the delete erased.
 */
export async function workerFileIn(sql: SQL, home: Home, d: { machine: string; clock: Clock; fileIO?: import("./transfer.ts").FileIO }, r: { machine?: unknown; key?: unknown; worker?: unknown; name?: unknown }, body: () => Promise<Uint8Array | ReadableStream<Uint8Array>>): Promise<string | null> {
  if (!Number.isInteger(r.worker) || typeof r.name !== "string" || !(await proven(sql, r.machine, r.key))) return null;
  const w = (await sql`select id, chat, name, ended_at from workers where id = ${r.worker as number} and machine = ${r.machine as string}` as { id: number; chat: number; name: string; ended_at: Date | null }[])[0];
  if (!w) return null;
  const name = r.name;
  // Read only once the machine and its worker are proven.
  let kept: string | null = null;
  const stop = new AbortController();
  await asJob(sql, { chat: Number(w.chat), kind: "file", label: line("jobWorkerFiles", { name: w.name }), machine: d.machine, at: d.clock.now() }, stop, async () => {
    const bytes = await body();
    const stream = bytes instanceof Uint8Array ? new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }) : bytes;
    const at = await saveStream(home, { kind: "file", name, chat: Number(w.chat), person: null, received_at: new Date(w.ended_at ?? d.clock.now()) }, stream, stop.signal, d.fileIO?.write);
    // A copy whose claim did not commit, refused or failed, goes.
    let claimed = false;
    try {
      claimed = await sql.begin(async (tx) => {
        if (!(await tx`select 1 from worker_files where worker = ${w.id} and name = ${name} and placed is null and at_main is null for update`).length) return false;
        const c = (await tx`select machine from chats where id = ${w.chat} and state in ('open', 'making') for share` as { machine: string }[])[0];
        if (!c) return false;
        await tx`update worker_files set at_main = ${at}, placed = ${c.machine === d.machine ? at : null}, cause = null where worker = ${w.id} and name = ${name}`;
        return true;
      });
    } finally {
      if (claimed) kept = at;
      else drop(home, at);
    }
  }, () => d.clock.now());
  return kept;
}

/** Main side: where a worker's file is kept here for the added machine its chat runs on, proven by that machine's key; else null. */
export async function workerFileOut(sql: SQL, r: { machine?: unknown; key?: unknown; workerFile?: unknown }): Promise<string | null> {
  if (!Number.isInteger(r.workerFile) || !(await proven(sql, r.machine, r.key))) return null;
  const rows = await sql`select f.at_main from worker_files f join workers w on w.id = f.worker join chats c on c.id = w.chat
                         where f.id = ${r.workerFile as number} and c.machine = ${r.machine as string} and f.at_main is not null` as { at_main: string }[];
  return rows[0]?.at_main ?? null;
}

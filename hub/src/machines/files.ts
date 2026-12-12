import { machineHeaders } from "./request.ts";
import type { SQL } from "bun";
import { rmSync } from "node:fs";
import type { ChatApp, FileKind, Platform } from "../chat/app.ts";
import { asJob } from "../chat/jobs.ts";
import { storeLine, type ChatRow } from "../chat/posts.ts";
import { KIND_NAMES } from "../chat/intake.ts";
import type { Clock } from "../clock.ts";
import { linkFree, type Home } from "../home.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { copyCause, dueToDelete, downloadWaitMs, diskName, saveStream, mediaArrived, pastWindow, type MediaRow } from "../voice/media.ts";
import { joinedTo, keyOf } from "./joined.ts";
import { keyHash } from "./machines.ts";

// The files people attached reach the machine whose chat reads them (IH10): the main machine downloads each into its
// own home, and an added machine copies the ones its turns need from the main machine's Board, over Tailscale, proving
// itself with its key. A copy is a received file there: written by the one media writer under its original name
// (VN32), made as a file job of its chat within the File wait, tried again like a download when it fails (MS30 VN16),
// and removed by the delete setting and a chat's delete on that machine (VN33 CH23).

/** Main side: where a saved file is, for the joined added machine its chat runs on, proven by that machine's key; else null. */
export async function fileFor(sql: SQL, r: { machine?: unknown; key?: unknown; file?: unknown }): Promise<string | null> {
  if (typeof r.machine !== "string" || typeof r.key !== "string" || !Number.isInteger(r.file)) return null;
  const rows = await sql`select f.path from files f join messages m on m.id = f.message join chats c on c.id = m.chat
                         join machines k on k.machine = c.machine
                         where f.id = ${r.file as number} and f.path is not null and c.machine = ${r.machine}
                           and k.kind = 'added' and k.state = 'joined' and k.key_hash = ${keyHash(r.key)}` as { path: string }[];
  return rows[0]?.path ?? null;
}

export interface CopyDeps { signal?: AbortSignal; home: Home; sql: SQL; clock: Clock; machine: string; apps?: Partial<Record<Platform, ChatApp>> }

/** A saved file as its copy needs it. */
export interface Copied { id: number; kind: FileKind; name: string; path: string | null; copy_path: string | null }

export type Here = { path: string } | { stopped: true } | { failed: string };

/**
 * Where a saved file is on this machine: on the main machine where it was saved; on an added machine its own copy,
 * made now when there is none. The copy stops with `signal` too, the turn's, and is given up once the File wait passes
 * without it; a failed one is tried again later, at most one Retry wait on (MS30 VN16).
 */
export async function fileHere(d: CopyDeps, chat: number, f: Copied, signal?: AbortSignal, wait = true): Promise<Here> {
  if (f.path === null) return { failed: line("causeUnknown") };
  const joined = joinedTo(d.home);
  if (!joined) return { path: f.path };
  if (f.copy_path) return { path: f.copy_path };
  const s = readSettings(d.home.settings).settings;
  const own = new AbortController();
  const waited = new AbortController();
  const stopWait = d.clock.every(s.fileWait * 1000, () => waited.abort());
  const stopped = () => own.signal.aborted || !!signal?.aborted;
  try {
    const got = await asJob(d.sql, { chat, kind: "file", label: line("jobFile"), machine: d.machine, at: d.clock.now() }, own, async (): Promise<Here> => {
      const signalAll = AbortSignal.any([own.signal, waited.signal, ...(signal ? [signal] : [])]);
      let failed: string = line("causeUnknown");
      while (!signalAll.aborted) {
        let body: ReadableStream<Uint8Array> | null = null;
        try {
          await d.sql`update files set copy_tries = copy_tries + 1 where id = ${f.id}`;
          const res = await fetch(`http://${joined.main}:${joined.board}/files`, {
            method: "POST", headers: machineHeaders({ machine: joined.machine, key: keyOf(d.home) }),
            signal: signalAll,
            body: JSON.stringify({ machine: joined.machine, key: keyOf(d.home), file: Number(f.id) }),
          });
          if (!res.ok) { await res.body?.cancel(); throw new Error(`${res.status} ${res.statusText}`.trim()); }
          body = res.body;
          if (!body) throw new Error(line("causeUnknown"));
          if (stopped()) return { stopped: true };
          // A received file on this machine, as on the main one: its own name, in a folder of its chat named by the time
          // it arrived here; a link on the way is refused and counts as a failed try (VN16 VN32).
          return { path: await saveStream(d.home, { kind: f.kind, name: diskName(f.name), chat, person: null, received_at: d.clock.now() }, body, signalAll) };
        } catch (e) {
          if (!signalAll.aborted) failed = copyCause(e);
          if (stopped()) return { stopped: true };
        } finally {
          if (body && !body.locked) await body.cancel().catch(() => {});
        }
        if (!wait) break;
        if (!signalAll.aborted) await new Promise<void>((resolve) => {
          const done = () => { cancel(); signalAll.removeEventListener("abort", done); resolve(); };
          const cancel = d.clock.every(Math.min(1000, downloadWaitMs(s)), done);
          signalAll.addEventListener("abort", done, { once: true });
          if (signalAll.aborted) done();
        });
      }
      return stopped() ? { stopped: true } : { failed };
    }, () => d.clock.now());
    // A chat or machine that admits no job is closing, and its turn stops with it.
    const r = got?.done ?? { stopped: true as const };
    if ("failed" in r) {
      await d.sql.begin(async (tx) => {
        await tx`update files set copy_cause = ${r.failed}, copy_next_try_at = ${new Date(d.clock.now().getTime() + downloadWaitMs(s))} where id = ${f.id} and copied_at is null`;
        await copyWindow(tx, d, f.id, true);
      });
      return r;
    }
    if (!("path" in r)) return r;
    const kept = await d.sql.begin(async (tx) => {
      const rows = await tx`update files set copy_path = ${r.path}, copied_at = ${d.clock.now()}, copy_cause = null, copy_next_try_at = null
                            where id = ${f.id} and copied_at is null and deleted_at is null returning told_missing`;
      if (!rows.length) return false;
      await mediaArrived(tx, d.machine, f.id, d.clock.now());
      const c = (await tx`select * from chats where id = ${chat}` as ChatRow[])[0];
      if (rows[0].told_missing && c) await storeLine(tx, d.apps?.[c.platform], c, "lineFileArrived", { kind: line(KIND_NAMES[f.kind]) }, d.clock.now());
      return true;
    });
    if (kept) return r;
    // Another copy came first, or the delete setting took the file meanwhile: this one goes.
    if (linkFree(d.home.root, r.path, "file") === "ok") rmSync(r.path);
    const other = (await d.sql`select copy_path from files where id = ${f.id}` as { copy_path: string | null }[])[0]?.copy_path;
    return other ? { path: other } : { failed: line("causeUnknown") };
  } finally { stopWait(); }
}

/**
 * An added machine's files whose message went on without its copy, or whose main copy came late, due to be copied
 * again: each tried with no end, and once it is here the person is told it goes with their next message (MS30 VN16).
 */
export async function dueCopies(d: CopyDeps): Promise<(Copied & { chat: number })[]> {
  if (!joinedTo(d.home)) return [];
  const pending = await d.sql`select f.id from files f join messages m on m.id = f.message join chats c on c.id = m.chat
    where c.machine = ${d.machine} and f.copy_cause is not null and f.copied_at is null and f.deleted_at is null and not f.told_copy_window`;
  for (const f of pending) await d.sql.begin(tx => copyWindow(tx, d, Number(f.id), false));
  return await d.sql`select f.*, m.chat from files f join messages m on m.id = f.message join chats c on c.id = m.chat
                     where c.machine = ${d.machine} and f.path is not null and f.copied_at is null and f.deleted_at is null and f.told_missing
                       and (f.copy_next_try_at is null or f.copy_next_try_at <= ${d.clock.now()}) order by f.id` as (Copied & { chat: number })[];
}

/** One copy tried again in the background; the line that it arrived when it did. */
export async function copyAgain(d: CopyDeps, f: Copied & { chat: number }): Promise<void> {
  await fileHere(d, Number(f.chat), f, d.signal, false);
}

/**
 * The delete setting on an added machine: each copy of a file it takes is removed here first, and the main machine
 * marks the file deleted only once no copy is left (VN33). A copy behind a link is left, as on the main machine.
 */
export async function dropCopies(d: CopyDeps, s: Settings): Promise<void> {
  for (const f of await dueToDelete(d.sql, s, d.clock.now())) {
    if (f.copy_path === null || f.machine !== d.machine) continue;
    const at = linkFree(d.home.root, f.copy_path, "file");
    if (at === "refused") continue;
    if (at === "ok") rmSync(f.copy_path);
    await d.sql`update files set copy_path = null where id = ${f.id}`;
  }
}

/** Copies have their own retry window: the main download may already have succeeded (VN16 VN18). */
async function copyWindow(tx: SQL, d: CopyDeps, id: number, retry: boolean): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const f = (await tx`select f.*, m.chat, m.person, m.received_at, c.platform, c.name as chat_name, p.name as person_name
    from files f join messages m on m.id = f.message join chats c on c.id = m.chat left join people p on p.id = m.person
    where f.id = ${id} and f.copied_at is null and f.deleted_at is null and f.copy_cause is not null for update of f` as (MediaRow & { copy_cause: string; told_copy_window: boolean })[])[0];
  if (!f || (!retry && f.told_copy_window) || d.clock.now().getTime() - new Date(f.received_at).getTime() < s.retryWindow * 3_600_000) return;
  const c = (await tx`select * from chats where id = ${f.chat}` as ChatRow[])[0];
  if (!c) return;
  await tx`update files set told_copy_window = true where id = ${id}`;
  await pastWindow(tx, d.machine, d.apps?.[c.platform], c, f, "lostNotDownloaded", f.copy_cause, !f.told_copy_window,
    { key: "lineDownloadSlow", slots: { kind: line(KIND_NAMES[f.kind]), cause: f.copy_cause } }, d.clock.now());
}

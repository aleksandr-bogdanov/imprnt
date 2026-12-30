import type { SQL } from "bun";
import type { ChatApp, Platform } from "../chat/app.ts";
import { duration } from "../chat/cards.ts";
import { asJob } from "../chat/jobs.ts";
import { storeLine, type ChatRow } from "../chat/posts.ts";
import { shownTime } from "../chat/turns.ts";
import type { Clock } from "../clock.ts";
import { linkFree, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { settleWarnings, warningKey, type Finding } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { cuts, decode, ffmpegOf, RATE, wav } from "./audio.ts";
import { downloadWindows, mediaArrived, pastWindow, wordsPath, writeWords, type MediaRow } from "./media.ts";
import type { Heard, Recognizer } from "./recognizer.ts";
import type { Piece, VoiceRow } from "./words.ts";

// Transcribing voice notes (VN05 VN07 VN08 VN09 VN10 VN11 VN23 VN24 VN34): each try starts at the first piece with no
// words yet; a failed try is tried again a Retry wait later, by itself and with no end, while the recognizer fails;
// there is no retry button. One try per note runs at a time, on the main machine, which keeps the audio.

export interface VoiceDeps {
  sql: SQL;
  clock: Clock;
  home: Home;
  machine: string;
  programs: Machine;
  apps: Partial<Record<Platform, ChatApp>>;
  /** The household's one recognizer as the settings choose it now; a test hands the fake. */
  recognizer: (s: Settings) => Recognizer | null;
  /** Aborted when the chats stop: a try that runs then ends and records nothing. */
  signal?: AbortSignal;
}

/** The local recognizer loads its model for each piece, however short the recording (VN07). */
const pieceLimitMs = (p: Piece) => 15_000 + (p.to - p.from) * 1000;

/** The notes whose next try is due. */
export async function dueVoices(deps: Pick<VoiceDeps, "sql" | "clock">): Promise<number[]> {
  const rows = await deps.sql`select file from voices where state in ('waiting', 'failed') and next_try_at <= ${deps.clock.now()} order by file` as { file: number }[];
  return rows.map((r) => Number(r.file));
}

type Note = VoiceRow & MediaRow & { path: string; sent_at: Date | null; told_failed: boolean; told_window: boolean };

/**
 * One try of one note, as a job of its chat: an archive or a delete stops it and waits for it, and a chat closed admits
 * none (CH17 CH23).
 */
export async function transcribeVoice(deps: VoiceDeps, file: number): Promise<void> {
  const chat = (await deps.sql`select m.chat from files f join messages m on m.id = f.message where f.id = ${file}` as { chat: number }[])[0];
  if (!chat) return;
  const stop = new AbortController();
  const signal = deps.signal ? AbortSignal.any([stop.signal, deps.signal]) : stop.signal;
  await asJob(deps.sql, { chat: Number(chat.chat), kind: "voice", label: line("jobVoice"), machine: deps.machine, at: deps.clock.now() }, stop,
    () => tryNote({ ...deps, signal }, file), () => deps.clock.now());
}

/** A note with what its lines and warnings name, while its words are not ready. */
async function noteOf(sql: SQL, file: number): Promise<Note | undefined> {
  return (await sql`select v.*, f.id, f.message, f.kind, f.name, f.path, m.chat, m.person, m.received_at, m.sent_at, c.platform, c.name as chat_name, p.name as person_name,
                    v.told_window as told_window from voices v join files f on f.id = v.file join messages m on m.id = f.message join chats c on c.id = m.chat
                    left join people p on p.id = m.person where v.file = ${file} and v.state in ('waiting', 'failed')` as Note[])[0];
}

/**
 * The retry window on the clock, by itself: once it has passed for a note whose tries still fail, or a download that
 * still fails, the person is told once and the Board shows a lost message, whenever the next try is due (VN11 VN16 VN18).
 */
export async function voiceWindows(deps: VoiceDeps): Promise<void> {
  const s = readSettings(deps.home.settings).settings;
  const at = deps.clock.now();
  const due = await deps.sql`select v.file from voices v join files f on f.id = v.file join messages m on m.id = f.message
                             where v.state = 'failed' and not v.told_window and m.received_at <= ${new Date(at.getTime() - s.retryWindow * 3_600_000)} order by v.file` as { file: number }[];
  for (const d of due) {
    await deps.sql.begin(async (tx) => {
      const note = await noteOf(tx, Number(d.file));
      // Claimed only while the note still fails and was not told, in the transaction that tells it: words stored since
      // it was read raise nothing (VN18 VN19).
      if (!note || !(await tx`update voices set told_window = true where file = ${d.file} and state = 'failed' and not told_window returning file`).length) return;
      const chat = (await tx`select * from chats where id = ${note.chat}` as ChatRow[])[0]!;
      await pastWindow(tx, deps.machine, deps.apps[note.platform], chat, note, "lostNotTranscribed", note.cause ?? line("causeUnknown"), true, { key: "lineVoiceWindow", slots: { hours: s.retryWindow } }, at);
    });
  }
  await downloadWindows(deps.sql, deps, s, at);
}

/** Past the window: the lost message raised (again, after a Seen), and the person's line claimed and said once (VN11 VN19). */
async function windowPassed(tx: SQL, deps: VoiceDeps, s: Settings, chat: ChatRow, app: ChatApp | undefined, note: Note, cause: string, at: Date): Promise<void> {
  const tell = (await tx`update voices set told_window = true where file = ${note.file} and not told_window returning file`).length > 0;
  await pastWindow(tx, deps.machine, app, chat, note, "lostNotTranscribed", cause, tell, { key: "lineVoiceWindow", slots: { hours: s.retryWindow } }, at);
}

async function tryNote(deps: VoiceDeps, file: number): Promise<void> {
  const { sql } = deps;
  const s = readSettings(deps.home.settings).settings;
  const note = await noteOf(sql, file);
  if (!note) return;
  const chat = (await sql`select * from chats where id = ${note.chat}` as ChatRow[])[0]!;
  const app = deps.apps[note.platform];
  const recognizer = deps.recognizer(s);
  if (!recognizer) {
    // No recognizer set: the person is asked to type it, and the note goes on with its audio (VN23).
    await sql.begin(async (tx) => {
      const changed = await tx`update voices set state = 'none' where file = ${file} and state in ('waiting', 'failed') returning file`;
      if (changed.length) await storeLine(tx, app, chat, "lineNoRecognizer", {}, deps.clock.now());
    });
    return;
  }
  const ffmpeg = ffmpegOf(deps.programs);
  let pcm: Int16Array;
  try {
    if (!ffmpeg) throw new Error(line("causeNoFfmpeg"));
    // The audio is read only where the Hub keeps it, with no link on the way, so ffmpeg never reads outside the home (VN31).
    if (linkFree(deps.home.root, note.path, "file") === "refused") throw new Error(line("causeReadBehindLink", { path: note.path }));
    pcm = await decode(ffmpeg, note.path, deps.programs, deps.signal);
  } catch (e) { if (deps.signal?.aborted) return; return await failed(deps, s, chat, app, note, String((e as Error).message ?? e)); }
  const pieces: Piece[] = note.pieces ?? (() => {
    const at = cuts(pcm, s.pieceLength);
    return at.slice(0, -1).map((from, i) => ({ from: from / RATE, to: at[i + 1]! / RATE, words: null }));
  })();
  // From here transcription has started: a note whose recognizer works normally keeps its turn (VN36).
  await sql`update voices set pieces = ${pieces}, started = true where file = ${file}`;
  let retry = note.state === "waiting";
  for (const p of pieces) {
    if (p.words !== null) continue;
    const piece = wav(pcm, Math.round(p.from * RATE), Math.round(p.to * RATE));
    const limit = pieceLimitMs(p);
    let heard = await within(deps, recognizer, piece, limit);
    if (heard === "timeout" && retry && !deps.signal?.aborted) {
      retry = false;
      heard = await within(deps, recognizer, piece, limit);
    }
    if (deps.signal?.aborted) return;
    if (heard === "timeout") return await failed(deps, s, chat, app, note, line("causeTimedOut", { wait: Math.round(limit / 1000) }));
    if (!heard.ok) return await failed(deps, s, chat, app, note, heard.cause);
    p.words = heard.words;
    await sql`update voices set pieces = ${pieces} where file = ${file}`;
  }
  await finished(deps, s, chat, app, note, pieces);
}

/**
 * One piece's try, ended on the Hub's clock when it takes longer than its limit: then the recognizer is not answering
 * (VN07). It returns only once the recognizer has stopped and cleaned up after itself, so the try's job ends after it.
 */
async function within(deps: VoiceDeps, r: Recognizer, piece: Uint8Array, limitMs: number): Promise<Heard | "timeout"> {
  const stop = new AbortController();
  const signal = deps.signal ? AbortSignal.any([stop.signal, deps.signal]) : stop.signal;
  let late = false;
  const timer = deps.clock.every(limitMs, () => { late = true; stop.abort(); });
  try {
    const heard = await r.transcribe(piece, signal);
    return late ? "timeout" : heard;
  } catch (e) {
    return late ? "timeout" : { ok: false, cause: String((e as Error).message ?? e) };
  } finally { timer(); }
}

/**
 * A failed try: the next one a Retry wait later; the person told once, at once (VN07); after the retry window, once,
 * and the Board's lost message, raised again by each failed try after a Seen (VN11 VN18 VN19); and the Board's warning
 * of how long transcription has failed (VN09).
 */
async function failed(deps: VoiceDeps, s: Settings, chat: ChatRow, app: ChatApp | undefined, note: Note, cause: string): Promise<void> {
  if (deps.signal?.aborted) return;
  const { sql } = deps;
  const at = deps.clock.now();
  await sql.begin(async (tx) => {
    await tx`update voices set state = 'failed', tries = tries + 1, cause = ${cause}, next_try_at = ${new Date(at.getTime() + s.retryWait * 60_000)} where file = ${note.file}`;
    if (!note.told_failed) {
      await storeLine(tx, app, chat, "lineRecognizerFailed", { wait: s.retryWait * 60 }, at);
      await tx`update voices set told_failed = true where file = ${note.file}`;
    }
    if (at.getTime() - new Date(note.received_at).getTime() >= s.retryWindow * 3_600_000) await windowPassed(tx, deps, s, chat, app, note, cause, at);
  });
  const since = (await sql`select raised_at from warnings where key = ${warningKey(deps.machine, "recognizer-failed", "")}` as { raised_at: Date }[])[0]?.raised_at;
  const finding: Finding = {
    kind: "recognizer-failed", subject: "", what: { key: "recognizerFailedWhat", slots: { age: duration(at.getTime() - new Date(since ?? at).getTime()) } },
    todo: { key: "recognizerFailedTodo" }, facts: [{ key: "recognizerCause", slots: { cause } }],
  };
  await settleWarnings(sql, deps.machine, ["recognizer-failed"], [finding], at);
}

/**
 * Every piece has its words: they are kept beside the audio (VN31) and stamped (VN24). No words at all asks the person
 * to type it, with no retry (VN10). Words ready after their message went on are said in 1 line and go with the next
 * message (VN34). The first note that works after the recognizer failed ends the Board's warning and tells each
 * person once how many of their notes were waiting (VN08 VN09).
 */
async function finished(deps: VoiceDeps, s: Settings, chat: ChatRow, app: ChatApp | undefined, note: Note, pieces: Piece[]): Promise<void> {
  const { sql } = deps;
  const at = deps.clock.now();
  const words = pieces.map((p) => (p.words ?? "").trim()).filter(Boolean).join(" ");
  const path = wordsPath(note.path);
  if (words) {
    try { writeWords(deps.home, path, words + "\n"); } catch (e) { return await failed(deps, s, chat, app, note, String((e as Error).message ?? e)); }
  }
  await sql.begin(async (tx) => {
    const now = (await tx`update voices set state = ${words ? "done" : "empty"}, words = ${words}, words_path = ${words ? path : null}, pieces = ${pieces},
                         transcribed_at = coalesce(transcribed_at, ${at}) where file = ${note.file} returning went_on` as { went_on: number | null }[])[0]!;
    await mediaArrived(tx, deps.machine, note.file, at);
    // The recognizer's warning is claimed as it is taken away, in this transaction, so one note alone says it works again.
    const back = await tx`delete from warnings where key = ${warningKey(deps.machine, "recognizer-failed", "")} returning raised_at` as { raised_at: Date }[];
    if (back.length) {
      const what = { key: "recognizerFailedWhat", slots: { age: duration(at.getTime() - new Date(back[0]!.raised_at).getTime()) } };
      await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "historyGone", slots: { what } }})`;
      // The other notes the recognizer failed for are tried now, not a Retry wait from their last try.
      await tx`update voices set next_try_at = ${at} where state = 'failed'`;
      const waiting = await tx`select m.person, count(*)::int as n, max(f.id) as newest from voices v join files f on f.id = v.file join messages m on m.id = f.message
                               where v.state = 'failed' or v.file = ${note.file} group by m.person order by m.person` as { person: number; n: number; newest: number }[];
      for (const w of waiting) {
        const where = (await tx`select c.* from files f join messages m on m.id = f.message join chats c on c.id = m.chat where f.id = ${w.newest}` as ChatRow[])[0]!;
        await storeLine(tx, deps.apps[where.platform], where, "lineRecognizerBack", { notes: w.n }, at);
      }
    }
    if (!words) await storeLine(tx, app, chat, "lineNoWords", {}, at);
    // Whether its message went on without them is read now, with the words: it may have while they were made (VN34).
    else if (now.went_on !== null) await storeLine(tx, app, chat, "lineLateWords", { time: shownTime(new Date(note.sent_at ?? note.received_at), s.timeZone) }, at);
  });
}

import type { SQL } from "bun";
import { line, type Line } from "../text/catalog.ts";

// What a voice note's words do to its message's turn (VN02 VN36 VN34): the agent sees a voice note once its words
// exist; while the recognizer works normally the note keeps its turn, and it goes on without its words when the
// recognizer does not answer, or when transcription has not started a File wait after its audio was saved.

export interface Piece { from: number; to: number; words: string | null }
export interface VoiceRow { file: number; state: "waiting" | "failed" | "done" | "empty" | "none"; started: boolean; pieces: Piece[] | null; words: string | null; went_on: number | null }

/** The words so far: each piece's words in order, and a run of pieces with none said as the seconds it leaves out (VN11 VN36). */
export function wordsSoFar(pieces: Piece[] | null): string {
  if (!pieces) return "";
  const out: string[] = [];
  let gap = 0;
  const flush = () => { if (gap > 0) out.push(line("agentWordsGap", { gap: Math.round(gap) })); gap = 0; };
  for (const p of pieces) {
    if (p.words === null) { gap += p.to - p.from; continue; }
    flush();
    if (p.words.trim()) out.push(p.words.trim());
  }
  flush();
  return out.join(" ");
}

/** The voice notes of these files whose words are not ready yet. */
export async function pendingVoices(sql: SQL, files: { id: number; kind: string; saved_at: Date | null }[]): Promise<(VoiceRow & { saved_at: Date })[]> {
  const ids = files.filter((f) => f.kind === "voice" && f.saved_at).map((f) => Number(f.id));
  if (!ids.length) return [];
  return await sql`select v.*, f.saved_at from voices v join files f on f.id = v.file where v.file in ${sql(ids)} and v.state in ('waiting', 'failed')` as (VoiceRow & { saved_at: Date })[];
}

/** Whether a note whose words are not ready still holds its message's turn (VN36). */
export function keepsTurn(v: VoiceRow & { saved_at: Date }, now: Date, fileWaitMs: number): boolean {
  if (v.state === "failed") return false;
  return v.started || now.getTime() - new Date(v.saved_at).getTime() < fileWaitMs;
}

/**
 * The agent's lines for one saved voice note, after its place: its words marked as a voice note's (VN02); or, when they
 * are not ready, the words so far marked as coming, and the message is remembered as the one that went on without
 * them, so they go with the person's next message (VN36 VN34).
 */
export async function voiceLines(sql: SQL, file: number, message: number): Promise<Line[]> {
  const v = (await sql`select * from voices where file = ${file}` as VoiceRow[])[0];
  if (!v) return [];
  // Marked as gone on without its words only while they are still not ready, in one statement against their being
  // ready, so a note whose words just came is read with them (VN34).
  const going = v.state === "waiting" || v.state === "failed"
    ? (await sql`update voices set went_on = coalesce(went_on, ${message}) where file = ${file} and state in ('waiting', 'failed') returning *` as VoiceRow[])[0]
    : undefined;
  const now = going ?? (await sql`select * from voices where file = ${file}` as VoiceRow[])[0]!;
  if (now.state === "done") return [line("agentVoiceWords", { words: now.words ?? "" })];
  if (now.state === "empty") return [line("agentNoWords")];
  if (now.state === "none") return [line("agentNotTranscribed")];
  return [line("agentWordsComing", { words: wordsSoFar(now.pieces) })];
}

/**
 * Words that were ready after their message went on: they go with the next message of the same person in that chat,
 * never on their own and never with another person's (VN34). Only read here: they are the message's once its engine
 * takes the prompt, and stay that message's through a refused attempt, so its retry brings them again (MS25).
 */
export async function lateWords(sql: SQL, chat: number, person: number | null, message: number, time: (at: Date) => string): Promise<{ lines: Line[]; files: number[] }> {
  const rows = await sql`select v.file, v.words, f.name, o.sent_at, o.received_at from voices v join messages w on w.id = v.went_on
                         join files f on f.id = v.file join messages o on o.id = f.message
                         where w.chat = ${chat} and w.person = ${person} and w.id <> ${message} and v.state = 'done' and (v.went_with is null or v.went_with = ${message})
                           and w.outcome is distinct from 'withdrawn' order by v.file` as { file: number; words: string; name: string; sent_at: Date | null; received_at: Date }[];
  return {
    lines: rows.map((r) => line("agentLateWords", { name: r.name, time: time(new Date(r.sent_at ?? r.received_at)), words: r.words })),
    files: rows.map((r) => Number(r.file)),
  };
}

/**
 * What a message waits for while its media is not ready, for its status card (VN21): its download, or a voice note's
 * words. A file already marked missing holds the message only through the message's own File wait, as the turn loop
 * waits for it; after that the message goes on without it, and what holds it is something else (MS15).
 */
export async function mediaWait(sql: SQL, message: number, now: Date, fileWaitMs: number): Promise<"waitDownloading" | "waitTranscribing" | null> {
  const files = await sql`select f.kind, f.saved_at, f.too_big, f.told_missing, v.state, (select received_at from messages where id = ${message}) as received_at
                          from files f left join voices v on v.file = f.id
                          where f.message = ${message} or f.message in
                            (select o.id from messages m join messages o on o.chat = m.chat and o.platform_id = m.reply_to and o.kind = 'replied' where m.id = ${message})` as { kind: string; saved_at: Date | null; too_big: boolean; told_missing: boolean; state: string | null; received_at: Date }[];
  const waits = (f: (typeof files)[number]) => !f.told_missing || now.getTime() - new Date(f.received_at).getTime() < fileWaitMs;
  if (files.some((f) => !f.saved_at && !f.too_big && waits(f))) return "waitDownloading";
  if (files.some((f) => f.state === "waiting" || f.state === "failed")) return "waitTranscribing";
  return null;
}

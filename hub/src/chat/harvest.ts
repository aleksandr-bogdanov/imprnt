import type { SQL } from "bun";
import type { Refusal, Window } from "../engines/driver.ts";
import { isAgentMessage, speakerOf } from "../messages/messages.ts";
import type { ChatRow, HarvestFailure } from "./posts.ts";
import type { Setup } from "./setup.ts";
import { line } from "../text/catalog.ts";
import { settleWarnings } from "../store/store.ts";

// The harvest seam: a compact, and an engine change once it is done, run Core's harvest through an admitted engine session (CH43 EN22).

/**
 * A harvest's end: whether it saved, what, and, as a turn reports them, the refusal its engine gave and the plan windows
 * it reported, which are accounted as every engine run's (LG08 LG14 LG16).
 */
export interface Harvested { ok: boolean; saved: string[]; why?: string; refused?: Refusal | null; windows?: Window[]; keyRevision?: string;
  /** Why it failed, as the chat and the Board say it, and the engine's or Core's own words, which go only to the log (HV22 HV36 X29). */
  failure?: HarvestFailure; said?: string }

/** One message of a chat's talk as a harvest reads it: who spoke, their words, and the answer they got (AM22). */
export interface Talk { who: string | null; text: string; answer: string | null; at?: string; kind?: "hub" | "question"; decision?: { state: string; by: string | null; at: string | null }; source?: { post: number } | { question: number; stamp: string } }

export interface Harvester {
  /**
   * Harvests a chat's talk, the messages given, on the setup given, with the login it runs on: the chat's own, or the
   * new one when its own cannot run (EN22 LG02).
   */
  run(chat: ChatRow, setup: Setup & { login?: string }, signal: AbortSignal, talk: Talk[], job?: number, quiet?: boolean): Promise<Harvested>;
}

/**
 * The messages that report work done for a chat apart from its turns: background work's, a worker's, another chat's,
 * and a council's news (CH17 WK09 AM01 CO28).
 */
export const REPORTS = ["background", "worker", "errand", "agent", "council"];

/**
 * The words of a message as every reader outside the chat's own turn has them: a council's news by its council's label
 * and question, never its seats' answers (CO30). `council_label` and `council_question` are the council's of the message
 * or of the original a carry-on stands for.
 */
export const talkText = (r: { kind: string; text: string; council_label: string | null; council_question: string | null }): string =>
  r.kind === "council" ? line("talkCouncil", { label: r.council_label ?? "", question: r.council_question ?? "" }) : r.text;

/** The harvest's own lines, which say nothing of a person: a harvest that read them would find new talk in its own report (HV07). */
export const HARVEST_LINES = ["lineHarvesting", "lineHarvestingAgain", "lineNeverHarvest", "lineHarvestSkipped", "lineHarvestNothing", "lineHarvestedNothing", "lineHarvestAfterAll",
  "lineHarvestFailedAgain", "lineHarvestFailedCompact", "lineHarvestFailedPerson", "lineHarvestFailedLong"];

/** The Hub's posts a harvest never reads, beside every plugin's: a harvest has tools and no person beside it, so words from outside, such as a mail's, are none of its talk (ML30). */
export const NOT_TALK = ["answer", "lineAgentMessage", "writeSavedList", "writeFacts", "lineNoCompact", "lineCompacted", "lineHandover", "lineSuggestCompact",
  "lineSetupChangeDone", "lineSetupChangeRefused", "lineSetupChangeHeld", "lineHarvestFailed", ...HARVEST_LINES];

/** Characters per token: the one place the Hub measures text against a model's room without a tokenizer (MS11 CH45). */
export const CHARS_PER_TOKEN = 4;

/** Tokens a text takes, at CHARS_PER_TOKEN. */
export const tokensOf = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

/**
 * The talk a harvest reads: the chat's messages, from anyone, after the last one its last successful harvest covered and
 * up to `upTo`, oldest first, each with who spoke, another chat's message by its chat and its person (CH43 AM22). With
 * `since`, a point a person named, everything from that point on instead, what was harvested before included (HV38).
 */
export async function talkOf(sql: SQL, chat: { id: number; harvested_to: number | string | null }, upTo = Number.MAX_SAFE_INTEGER, most: number | null = null, since: Date | null = null): Promise<Talk[]> {
  const after = since ? 0 : chat.harvested_to ?? 0;
  // A withdrawn message, and another chat's message no turn took yet, is no part of the talk: it never reached the
  // agent, and the harvest never reads it (MS32 AM30). A carry-on that was answered stands for its original, with the
  // original's words and speaker and its own answer, as history reads it; an original whose carry-on was answered is
  // read through it, so a recovered answer is never passed over (HV07 CT03).
  const rows = await sql`select coalesce(o.kind, m.kind) as kind, coalesce(o.text, m.text) as text, m.answer, coalesce(o.sent_at, o.received_at, m.sent_at, m.received_at) as at,
                                (select jsonb_agg(jsonb_build_object('name', f.name, 'message', f.message, 'words', v.words,
                                          'at', case when f.message <> coalesce(o.id, m.id) then coalesce(src.sent_at, src.received_at) end,
                                          'path', coalesce(f.copy_path, f.path), 'deleted', f.deleted_at is not null or (f.copied_at is not null and f.copy_path is null)) order by f.id)
                                 from files f join messages src on src.id = f.message left join voices v on v.file = f.id
                                 where coalesce(v.went_with, f.went_with, f.message) in (o.id, m.id)
                                 and (f.kind = 'photo' or (v.state = 'done' and v.words is not null))) as media,
                                (select k.label from councils k where k.id = coalesce(o.council, m.council)) as council_label,
                                (select k.question from councils k where k.id = coalesce(o.council, m.council)) as council_question,
                                coalesce(o.from_name, m.from_name) as from_name, coalesce(o.from_person_name, m.from_person_name) as from_person_name, p.name
                         from messages m left join messages o on o.id = m.carry_of left join people p on p.id = coalesce(o.person, m.person)
                         where m.chat = ${chat.id} and m.moved_at is null and (coalesce(o.kind, m.kind) in ('person', 'brief') or coalesce(o.kind, m.kind) = any(${sql.array(REPORTS, "text")}))
                         and (m.kind <> 'carry-on' or m.answered_at is not null)
                         and not exists (select 1 from messages c where c.carry_of = m.id and c.answered_at is not null)
                         and m.id > ${after} and m.id <= ${upTo} and (${since}::timestamptz is null or coalesce(o.sent_at, o.received_at, m.sent_at, m.received_at) >= ${since})
                         and m.outcome is distinct from 'withdrawn'
                         and coalesce(o.outcome, m.outcome) is distinct from 'withdrawn' and reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id))
                         order by m.id limit ${most}` as { kind: string; text: string; answer: string | null; at: Date; from_name: string | null; from_person_name: string | null; name: string | null; council_label: string | null; council_question: string | null;
                           media: { name: string; message: number; words: string | null; at: string | null; path: string | null; deleted: boolean }[] | null }[];
  // The original may already be harvested. Late words travel with their carrier but keep their own time (VN34).
  const talk: Talk[] = rows.map((r) => ({ who: isAgentMessage(r.kind) ? speakerOf(r) : r.name, answer: r.answer,
    text: [talkText(r), ...(r.media ?? []).map(f => {
      if (f.words !== null) {
        const text = line("agentVoiceWords", { words: f.words });
        if (!f.at) return text;
        const sender = line("agentVoiceSource", { name: f.name, message: f.message });
        return line("agentHistoryMessage", { sender, time: new Date(f.at).toISOString(), text });
      }
      const kind = line("agentKindPhoto"), name = f.name;
      if (f.deleted || !f.path) return line(f.deleted ? "agentFileDeleted" : "agentFileMissing", { kind, name });
      return line(f.at ? "agentLateFile" : "agentFile", { kind, name, path: f.path });
    })].filter(Boolean).join("\n"), at: new Date(r.at).toISOString() }));
  // Questions can change after their message was harvested. Compare their exact state and version, independent
  // of message IDs and clocks, so a late press, edit or delivery is still due (HV07 AP15). A question
  // about mail holds a stranger's words (ML30).
  const questions = await sql`select q.id, q.state || ':' || q.version as stamp, q.shows, q.details, q.answer, q.state, q.subject->>'failed' as failure, q.decided_at, coalesce(q.decided_at, q.asked_at) as at, p.name as by_name
                              from questions q left join people p on p.id = q.by_person
                              where q.chat = ${chat.id} and (q.harvested is distinct from q.state || ':' || q.version or coalesce(q.decided_at, q.asked_at) >= ${since})
                              and q.plugin is null and q.kind <> 'compacted' and not (q.kind = 'zone-undo' and q.state = 'open' and q.buttons @> '[{"role":"look"}]'::jsonb)
                              order by coalesce(q.decided_at, q.asked_at), q.id limit ${most}` as
    { id: number; stamp: string; shows: string; details: string | null; answer: string | null; state: string; failure: string | null; decided_at: Date | null; at: Date; by_name: string | null }[];
  for (const q of questions) talk.push({ source: { question: Number(q.id), stamp: q.stamp }, who: null, kind: "question", text: [q.shows, q.details, q.state === "failed" ? line("questionFailed", { reason: q.failure ?? "" }) : null].filter(Boolean).join("\n"), answer: q.answer,
    at: new Date(q.at).toISOString(), decision: { state: q.state, by: q.by_name, at: q.decided_at ? new Date(q.decided_at).toISOString() : null } });
  // Answers and agent messages are already above. Progress cards are separate; save reports repeat the vault, and the
  // Hub's lines about a chat's own compacts and setup say nothing of a person: a harvester that takes its own last
  // failure for something worth keeping fails on it again (HV07).
  const posts = await sql`select id, text, delivered_at from posts where chat = ${chat.id} and (not harvested or delivered_at >= ${since}) and delivered_at is not null
                          and plugin is null and kind <> all(${sql.array(NOT_TALK, "text")}) order by delivered_at, id limit ${most}` as { id: number; text: string; delivered_at: Date }[];
  for (const p of posts) talk.push({ source: { post: Number(p.id) }, who: null, kind: "hub", text: p.text, answer: null, at: new Date(p.delivered_at).toISOString() });
  talk.sort((a, b) => a.at!.localeCompare(b.at!));
  return most === null ? talk : talk.slice(0, most);
}

/** Mark only the Hub events this successful harvest read, in the transaction advancing its message cursor. */
export async function coveredTalk(sql: SQL, talk: Talk[]): Promise<void> {
  for (const { source } of talk) {
    if (!source) continue;
    if ("post" in source) await sql`update posts set harvested = true where id = ${source.post}`;
    else await sql`update questions set harvested = ${source.stamp} where id = ${source.question} and state || ':' || version = ${source.stamp}`;
  }
}

/** Whether part of the chat's talk is not in the vault, counted from the store (CH43). */
export async function unharvested(sql: SQL, chat: { id: number; harvested_to: number | string | null }): Promise<boolean> {
  return (await talkOf(sql, chat, Number.MAX_SAFE_INTEGER, 1)).length > 0;
}

/** The last message of a chat's talk before the first one still waiting for its answer, or its last one when none waits (CH43). */
export const answeredTo = async (sql: SQL, chat: number): Promise<number> =>
  Number((await sql`select coalesce((select min(id) - 1 from messages where chat = ${chat} and (kind in ('person', 'brief') or kind = any(${sql.array(REPORTS, "text")})) and answer is null and outcome is null),
                                    (select max(id) from messages where chat = ${chat}), 0) as n` as { n: string }[])[0]!.n);

/** Whether a harvest now would read anything: talk still being answered is due, and is the next harvest's to read (HV01). */
export const harvestable = async (sql: SQL, chat: { id: number; harvested_to: number | string | null }): Promise<boolean> =>
  (await talkOf(sql, chat, await answeredTo(sql, chat.id), 1)).length > 0;

/**
 * The size of a chat's conversation in tokens: the context its engine reported for the chat's last turn, else, when the
 * engine reported none, the conversation's stored text since it last started fresh.
 */
export async function sizeOf(sql: SQL, chat: { id: number; size: number | string | null; compacted_to: number | string | null; handover: string | null }): Promise<number> {
  if (chat.size !== null) return Number(chat.size);
  const rows = await sql`select coalesce(sum(length(text) + coalesce(length(answer), 0)), 0)::bigint as n from messages
                         where chat = ${chat.id} and kind <> 'replied' and id > ${chat.compacted_to ?? 0}` as { n: string }[];
  return Math.ceil((Number(rows[0]!.n) + (chat.handover?.length ?? 0)) / CHARS_PER_TOKEN);
}

/**
 * A harvest of a chat has ended, in the caller's transaction: one that worked clears the chat's failure and its Board
 * error; one that failed keeps its reason, and whether the next harvest tries again, with an error on the Board, which
 * on a failure that needs a person carries Try again, until a later harvest of the chat works (HV22 HV36 X06). Gives
 * the failure the chat held before, so a harvest that works after one can say so (HV41).
 */
export async function harvestEnded(tx: SQL, machine: string, chat: ChatRow, failure: HarvestFailure | null, at: Date): Promise<HarvestFailure | null> {
  const before = ((await tx`select harvest_failed from chats where id = ${chat.id}`)[0]?.harvest_failed ?? null) as HarvestFailure | null;
  await tx`update chats set harvest_failed = ${failure ? { ...failure, at: at.toISOString() } : null} where id = ${chat.id}`;
  // A chat's error may have been raised on the machine it ran on before: one chat, one error.
  await tx`delete from warnings where kind = 'harvest-failed' and key like ${`%/harvest-failed:${chat.id}`} and machine <> ${machine}`;
  await settleWarnings(tx, machine, ["harvest-failed"], failure ? [{ kind: "harvest-failed", subject: String(chat.id),
    what: { key: "harvestFailedWarning", slots: { chat: chat.name, reason: { key: failure.key, ...(failure.slots ? { slots: failure.slots } : {}) } } },
    todo: { key: failure.again ? "harvestFailedTodoAgain" : "harvestFailedTodoPerson" }, facts: [] }] : [], at, String(chat.id));
  return before;
}

/** The model a person's chats are harvested with: their harvest model, else each chat's own (HV31). */
export const harvestModelOf = (people: Record<string, { harvestModel?: string }>, person: number | string): string | undefined => people[String(person)]?.harvestModel || undefined;

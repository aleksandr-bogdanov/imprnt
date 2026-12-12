import type { SQL } from "bun";
import { setTimeout as sleep } from "node:timers/promises";
import type { Log } from "../log.ts";
import { stillNeeded, retainedMessageFields, chatNeeded, pendingMerges } from "./history-needs.ts";
import { readSettings, type Settings } from "../settings/settings.ts";

// X25: the dump and this selection share one snapshot. Only unchanged, finished history may leave after
// that dump has landed. Engine files and the numeric turn ledger stay; a kept session keeps its conversation.
export interface OldMessage { id: number; chat: number; version: string; kind: "message" | "post" | "question" }
export { historyTranscript, type HistoryEntry } from "./history-transcript.ts";
export const HISTORY_BATCH = 100;
/** The fewest rows a slow batch shrinks to before its chat waits for another night. */
export const HISTORY_FLOOR = 5;
/** Milliseconds one batch may take, locks and recheck included, and any one of its statements. */
const HISTORY_DEADLINE = 200, HISTORY_STATEMENT = 150;
/** How long the smallest batch still too slow, or a batch a busy writer blocked, waits before its one more try. */
export const HISTORY_FLOOR_WAIT = 500;
export const HISTORY_FILE = "chat-history.json";

const children = ["posts", "cards", "files", "uploads", "turn_records", "tool_asks", "message_holds", "message_waits", "memory_holds"];
// Row versions detect edits and insertions without copying attachment bytes or event logs into memory again.
const family = `jsonb_build_array(m.xmin::text, ${children.map((table) => {
  const key = ["posts", "files", "uploads", "turn_records"].includes(table) ? "x.id" : table === "tool_asks" ? "x.tool" : "x.message";
  return `(select coalesce(jsonb_agg(jsonb_build_array(${key}, x.xmin::text) order by ${key}), '[]') from ${table} x where x.message = m.id)`;
}).join(", ")},
  (select coalesce(jsonb_agg(jsonb_build_array(v.file, v.xmin::text) order by v.file), '[]') from voices v join files f on f.id = v.file where f.message = m.id))`;

/** Finished messages beyond the age and history window before the earliest pending turn.
 * Later queued messages cannot displace that turn's context; history from that point onward stays too.
 * Harvest must have covered every message, Hub result and current question version (HV07 HV36).
 * A moved original may temporarily hold a quotation and retained voice words for a new reply (MS31).
 */
export async function oldMessages(sql: SQL, s: Settings, at: Date, captured?: OldMessage[]): Promise<OldMessage[]> {
  const cutoff = new Date(at.getTime() - s.chatHistoryDays * 86_400_000);
  const recent = new Date(at.getTime() - s.historyHours * 3_600_000);
  const ids = (kind: OldMessage["kind"]) => captured ? `{${captured.filter(r => r.kind === kind).map(r => r.id).join(",")}}` : null;
  // The pending boundary and fresh-session window are computed once per affected chat, not per message.
  return await sql.unsafe(`with chat_needs as materialized (
    select c.*, (${chatNeeded()}) as needed, (${chatNeeded(true)}) as extras_needed from chats c
    where ($7::bigint[] is null or c.id = any($7::bigint[]))),
    pending_merges as materialized (${pendingMerges()}), windows as materialized (
    select c.id, waiting.id as pending, array(select n.id from messages n where n.moved_at is null and n.chat = c.id and n.kind not in ('watcher', 'replied')
        and (waiting.id is null or n.id < waiting.id or n.kind = 'carry-on')
        and (n.kind <> 'carry-on' or n.answered_at is not null)
        and not exists (select 1 from messages carried where carried.carry_of = n.id and carried.answered_at is not null)
        and (n.id > coalesce(c.compacted_to, 0) or (n.kind = 'carry-on' and n.answered_at > c.compacted_at))
        and (n.outcome is null or n.outcome <> 'withdrawn') and reached(n.kind, n.id) order by n.id desc limit $3) as keep
      from chat_needs c left join lateral (select q.id from messages q where q.chat = c.id and q.moved_at is null
        and ((q.answer is null and q.outcome is null) or q.held is not null) order by q.id limit 1) waiting on true
      where ($4::bigint[] is null or c.id in (select chat from messages where id = any($4::bigint[]))))
    select m.id, m.chat, 'message' as kind, md5((${family})::text) as version from messages m join chat_needs c on c.id = m.chat join windows w on w.id = m.chat
    where not c.needed and ($4::bigint[] is null or m.id = any($4::bigint[]))
      and (m.moved_at is null or m.text <> '' or exists (select 1 from files f where f.message = m.id and f.description is not null)
        or exists (select 1 from voices v join files f on f.id = v.file where f.message = m.id and v.words is not null))
      and (w.pending is null or m.id < w.pending) and m.received_at < $1 and m.received_at < $2
      and (m.delivered_at < $1 or (m.answer = '' and m.answered_at is null) or (m.kind = 'replied' and m.outcome = 'context')
        or (m.outcome is not null))
      and not (${stillNeeded("message")}) and not (m.id = any(w.keep))
    union all select p.id, p.chat, 'post', p.xmin::text from posts p join chat_needs c on c.id = p.chat
    where not c.needed and not c.extras_needed and ($5::bigint[] is null or p.id = any($5::bigint[]))
      and p.message is null and p.stored_at < $1 and p.delivered_at < $1 and not (${stillNeeded("post")})
    union all select q.id, q.chat, 'question', q.xmin::text from questions q join chat_needs c on c.id = q.chat
    where not c.needed and not c.extras_needed and ($6::bigint[] is null or q.id = any($6::bigint[]))
      and coalesce(q.done_at, q.decided_at, q.asked_at) < $1 and q.asked_at < $1 and not (${stillNeeded("question")})`,
    [cutoff, recent, s.historyMessages, ids("message"), ids("post"), ids("question"),
      captured ? `{${[...new Set(captured.map(r => r.chat))].join(",")}}` : null]) as OldMessage[];
}

/** The live rows still match the backed-up version, and still need no action. Recheck under short write locks.
 * A stop is taken between batches: what committed stays moved, and the rest stays live for the next night. */
export async function moveHistory(sql: SQL, settingsFile: string, captured: OldMessage[], at: Date, log?: Log, signal?: AbortSignal): Promise<void> {
  if (!captured.length) return;
  // Wait at most 25ms for a busy writer. A slow recheck rolls back, leaving the
  // already-backed-up content live for another copy. Each pass considers at most one bounded batch.
  const chats = new Map<number, OldMessage[]>();
  for (const row of captured) {
    const rows = chats.get(row.chat) ?? [];
    rows.push(row);
    chats.set(row.chat, rows);
  }
  for (const [chat, rows] of chats) {
    // A batch too slow for its deadline is tried again at half its size, so a slow machine still moves history in
    // smaller steps. One that took under half a statement's deadline doubles the next, back up to a full batch, so a
    // passing stall does not slow the rest of the chat; a slower one keeps its size, as its double would likely fail
    // and hold the locks for nothing. Each attempt keeps the same short locks.
    let size = HISTORY_BATCH, retried = false;
    for (let offset = 0; offset < rows.length;) {
      if (signal?.aborted) return;
      const s = readSettings(settingsFile).settings;
      if (s.oldHistory !== "on") return;
      const batch = rows.slice(offset, offset + size);
      const started = performance.now();
      try { await sql.begin(async (tx) => {
        await tx.unsafe(`set local statement_timeout = '${HISTORY_STATEMENT}ms'`);
        await tx`set local lock_timeout = '25ms'`;
        const budget = () => { if (performance.now() - started > HISTORY_DEADLINE) throw new Error("HISTORY_BUSY"); };
        // Whole tables, not one chat's rows: some readers have no row a lock could hold (an open request, a slot wait,
        // the questions a worker lists) and some read other chats (a shared merge's Undo), so a row lock would let
        // them change under the recheck. A writer in another chat therefore costs a batch its one wait, never content.
        await tx.unsafe(`lock table messages, chats, ${children.join(", ")}, voices, jobs, questions, requests, slot_waits, workers in share row exclusive mode`);
        budget();
        const versions = new Map(batch.map((m) => [`${m.kind}:${m.id}`, m.version]));
        const ready = (await oldMessages(tx as unknown as SQL, s, at, batch)).filter((m) => versions.get(`${m.kind}:${m.id}`) === m.version);
        budget();
        if (!ready.length) return;
        for (const [kind, table] of [["post", "posts"], ["question", "questions"]] as const) {
          const ids = ready.filter((r) => r.kind === kind).map((r) => r.id);
          budget();
          if (kind === "question" && ids.length) await tx`update turn_records set question = null where question in ${tx(ids)}`;
          if (ids.length) await tx.unsafe(`delete from ${table} where id in (${ids.map((_, i) => `$${i + 1}`).join(",")})`, ids);
        }
        const ids = ready.filter((r) => r.kind === "message").map((m) => m.id);
        if (ids.length) {
          // Keep stamps and pointers for deletion, deduplication and charts. An empty completed answer must
          // stay non-null: null means an unanswered request to the turn and permission readers.
          budget();
          await tx`update voices set words = null, pieces = null where file in (select id from files where message in ${tx(ids)})`;
          budget();
          await tx`update files set description = null where message in ${tx(ids)}`;
          budget();
          await tx`update uploads set bytes = ${new Uint8Array()}, caption = null where message in ${tx(ids)}`;
          budget();
          await tx`update turn_records set events = '[]', checked = null, after_check = null where message in ${tx(ids)}`;
          budget();
          await tx`delete from cards where message in ${tx(ids)}`;
          budget();
          await tx`delete from posts where message in ${tx(ids)}`;
          budget();
          await tx`delete from tool_asks where message in ${tx(ids)}`;
          budget();
          await tx.unsafe(`update messages set ${retainedMessageFields()}, text = '',
            answer = case when answer is null then null else '' end, moved_at = coalesce(moved_at, $1) where id in (${ids.map((_, i) => `$${i + 2}`).join(",")})`, [at, ...ids]);
        }
        budget();
        // Each fact's retention starts once. Later batches and reloaded quotations cannot renew it.
        await tx`insert into chart_history_moves (chat, moved_at) values (${chat}, ${at}) on conflict do nothing`;
        budget();
        await tx`update chats set history_moved_at = ${at} where id in ${tx([...new Set(ready.map((m) => m.chat))])}`;
      });
      offset += batch.length;
      retried = false;
      if (performance.now() - started < HISTORY_STATEMENT / 2) size = Math.min(HISTORY_BATCH, size * 2);
      } catch (error) {
        const e = error as { message?: string; errno?: string };
        const slow = e.message === "HISTORY_BUSY" || e.errno === "57014";
        if (slow && batch.length > HISTORY_FLOOR) {
          size = Math.max(HISTORY_FLOOR, Math.floor(batch.length / 2));
          continue;
        }
        // The smallest batch still too slow, or one a writer kept from the tables, waits out a passing stall with no
        // lock held and is tried once more. A writer is not helped by fewer rows, so that batch keeps its size.
        const busy = e.errno === "55P03";
        if ((slow || busy) && !retried) {
          retried = true;
          await sleep(HISTORY_FLOOR_WAIT, undefined, signal ? { signal } : {}).catch(() => {});
          continue;
        }
        if (slow || busy) {
          const [row] = await sql`select name from chats where id = ${chat}`;
          log?.write("warning", "backupHistoryDeferred", { chat: row?.name ?? "", n: rows.length - offset });
          break;
        }
        throw error;
      }
    }
  }
}

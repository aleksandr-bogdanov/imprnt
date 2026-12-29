import { questionDeliveryPending, questionWorkPending } from "../chat/questions.ts";
import { NOT_TALK } from "../chat/harvest.ts";

// X25: each reader declares when it still needs a row's content. Both snapshot selection and the
// locked move consult this one catalog. Age and the fresh-session window are separate policy limits.
// Aliases are m (message), p (post), q (question); chat readers use the selected row's chat.
type Row = "message" | "post" | "question";
interface Reader {
  name: string;
  message?: string;
  post?: string;
  question?: () => string;
  chat?: (chat: string) => string;
  chatExtras?: (chat: string) => string;
  /** Metadata this reader needs after the content moves, assigned in the same transaction. */
  retain?: string;
}
/** The posts a harvest never reads, which therefore never wait for one. */
const notTalk = NOT_TALK.map((k) => `'${k}'`).join(", ");
const readers: Reader[] = [
  { name: "question action", question: () => questionWorkPending("q"),
    chat: (chat) => `exists (select 1 from questions decision where decision.chat = ${chat} and decision.kind not in ('zone-undo', 'sync-merge', 'compacted') and ${questionWorkPending("decision")})` },
  { name: "shared Undo receipt", question: () => `q.kind = 'sync-merge' and q.snapshot = 'undone'
      and q.subject->>'commit' in (select commit from pending_merges)` },
  { name: "question delivery", question: () => questionDeliveryPending("q") },
  { name: "harvest",
    message: "not (m.id <= coalesce(c.harvested_to, 0) or m.kind in ('replied', 'watcher') or m.outcome = 'withdrawn')",
    post: `not p.harvested and p.plugin is null and p.kind not in (${notTalk})`,
    question: () => "q.plugin is null and q.harvested is distinct from q.state || ':' || q.version" },
  { name: "running jobs", chat: (chat) => `exists (select 1 from jobs j where j.chat = ${chat} and j.stopped_at is null and j.kind not in ('session', 'backup'))` },
  { name: "open requests", chat: (chat) => `exists (select 1 from requests r where r.chat = ${chat} and r.state = 'open')` },
  { name: "progress cards", message: "m.held is not null or exists (select 1 from cards k where k.message = m.id and not k.settled)",
    chatExtras: (chat) => `exists (select 1 from cards k where k.chat = ${chat} and not k.settled)` },
  { name: "attached posts", message: `exists (select 1 from posts p where p.message = m.id and (p.delivered_at is null or p.delivered_at >= $1
      or (not p.harvested and p.plugin is null and p.kind not in (${notTalk}))))` },
  // The questions workers and council seats wait on are uncorrelated lookups, hashed once per statement: workers are
  // never deleted before their chat, so a per-question check would scan every finished worker for every question.
  { name: "turns and workers", message: `exists (select 1 from turn_records r where r.message = m.id and (r.ended is null or r.decided is null or r.unsettled is not null or r.held is not null))
      or exists (select 1 from slot_waits w where w.message = m.id)`,
    question: () => `exists (select 1 from turn_records r where r.question = q.id and (r.ended is null or r.decided is null or r.unsettled is not null or r.held is not null))
      or q.id in (select w.asked from workers w where w.asked is not null)
      or q.id in (select a from workers w cross join unnest(w.asking) a where a is not null)` },
  { name: "recovery and quotations", message: `exists (select 1 from messages n where n.moved_at is null and n.carry_of = m.id)
      or exists (select 1 from messages n where n.moved_at is null and n.chat = m.chat and n.reply_to = m.platform_id)
      or exists (select 1 from posts p join messages n on n.chat = p.chat and n.reply_to = p.platform_id and n.moved_at is null where p.message = m.id)`,
    post: "exists (select 1 from messages n where n.moved_at is null and n.chat = p.chat and n.reply_to = p.platform_id)" },
  { name: "deferred media", message: `exists (select 1 from files f join messages o on o.id = f.message where o.moved_at is null and f.message <> m.id and f.missed_by = m.id and f.went_with is null)
      or exists (select 1 from voices v join files f on f.id = v.file join messages o on o.id = f.message where o.moved_at is null and f.message <> m.id and v.went_on = m.id and v.went_with is null)
      or exists (select 1 from files f left join voices v on v.file = f.id where f.message = m.id
        and ((f.missed_by is not null and f.went_with is null) or (v.state = 'done' and v.went_on is not null and v.went_with is null)
          or exists (select 1 from messages n where n.moved_at is null and n.id in (f.went_with, v.went_with) and n.id <> m.id)
          or (f.path is null and f.deleted_at is null and not f.too_big) or (v.file is not null and v.state not in ('done', 'empty', 'none'))))` },
  // Each of the message's uploads looks up its own readers by the upload's key. The inner checks refer to the upload,
  // not the message, so the planner keeps them as indexed lookups instead of rebuilding a hash of every reader per message.
  { name: "upload readers", message: `exists (select 1 from uploads u where u.message = m.id and (
      exists (select 1 from files f join messages o on o.id = f.message
        where f.upload = u.id and f.upload is not null and f.message <> u.message and o.moved_at is null)
      or exists (select 1 from posts p left join messages o on o.id = p.message
        where p.upload = u.id and p.upload is not null and p.message is distinct from u.message and (p.message is null or o.moved_at is null))))` },
  // AM23: the key, original target and exact-word fingerprint suffice; no reader needs the sent text forever.
  { name: "agent send receipt", retain: "send_text_hash = case when send_key is not null then coalesce(send_text_hash, encode(sha256(convert_to(text, 'UTF8')), 'hex')) else send_text_hash end" },
];

export function stillNeeded(row: Row): string {
  return readers.flatMap((reader) => {
    const own = reader[row];
    return typeof own === "function" ? [own()] : own ? [own] : [];
  }).map((s) => `(${s})`).join(" or ");
}
export const chatNeeded = (extras = false): string => readers.flatMap(r => {
  const check = extras ? r.chatExtras : r.chat;
  return check ? [`(${check("c.id")})`] : [];
}).join(" or ");
export const pendingMerges = (): string => `select distinct subject->>'commit' as commit from questions other
  where other.kind = 'sync-merge' and ${questionWorkPending("other")}`;
export const retainedMessageFields = (): string => readers.flatMap((r) => r.retain ? [r.retain] : []).join(", ");

import type { SQL } from "bun";
import { talkText } from "../chat/harvest.ts";
import { questionView, type QuestionRow } from "../chat/questions.ts";
import { line } from "../text/catalog.ts";

export interface HistoryEntry { chat: number; name: string; at: string; text: string; answer: string | null }
interface Message extends HistoryEntry {
  id: number; platform_id: string; kind: string; carry_of: number | null; reply_to: string | null;
  moved_at: Date | null; answered_at: Date | null; outcome: string | null;
  council_label: string | null; council_question: string | null;
}
interface Post extends HistoryEntry { id: number; platform_id: string | null; message: number | null; kind: string; own_answer: boolean }
interface Media { id: number; message: number; carrier: number; words: string | null; description: string | null }

/** Each relation is read once. Indexed chronological streams and maps avoid a scan per message.
 * Work is linear in rows read plus the resulting text (including repeated quotations).
 */
export async function historyTranscript(sql: SQL, zone = "UTC"): Promise<HistoryEntry[]> {
  const messages = await sql`select m.id, m.chat, c.name, m.received_at::text as at, m.text, m.answer,
      m.platform_id, m.kind, m.carry_of, m.reply_to, m.moved_at, m.answered_at, m.outcome,
      k.label as council_label, k.question as council_question
    from messages m join chats c on c.id = m.chat left join councils k on k.id = m.council
    order by m.chat, m.received_at, m.id` as Message[];
  const posts = await sql`select p.id, p.chat, c.name, p.stored_at::text as at, p.text, null::text as answer,
      p.platform_id, p.message, p.kind, p.own_answer from posts p join chats c on c.id = p.chat
    order by p.chat, p.stored_at, p.id` as Post[];
  const media = await sql`select f.id, f.message, coalesce(v.went_with, f.went_with, f.message) as carrier,
      case when v.state = 'done' then v.words end as words, f.description
    from files f left join voices v on v.file = f.id order by f.id` as Media[];
  const questions = await sql`select q.*, p.name as by_name, c.name, q.asked_at::text as at
    from questions q join chats c on c.id = q.chat left join people p on p.id = q.by_person
    order by q.chat, q.asked_at, q.id` as (QuestionRow & { by_name: string | null; name: string; at: string })[];
  const cards = await sql`select message, shown, explanations from cards` as
    { message: number; shown: string | null; explanations: Record<string, { at: string; text: string }> }[];
  const progress = new Map(cards.map(c => {
    const lines = Object.values(c.explanations).map(e => e.text);
    if (c.shown) {
      const shown = JSON.parse(c.shown) as { text?: string; lead?: string | null };
      if (shown.lead) lines.push(shown.lead);
      if (shown.text) lines.push(shown.text);
    }
    return [c.message, [...new Set(lines)].join("\n")];
  }));
  const byId = new Map(messages.map(m => [m.id, m]));
  const key = (chat: number, platform: string | null) => `${chat}:${platform}`;
  const byPlatform = new Map(messages.map(m => [key(m.chat, m.platform_id), m]));
  const postByPlatform = new Map<string, Post>();
  const reached = new Set<number>();
  for (const p of posts) {
    if (p.platform_id && !postByPlatform.has(key(p.chat, p.platform_id))) postByPlatform.set(key(p.chat, p.platform_id), p);
    if (p.kind === "lineAgentMessage" && p.message !== null) reached.add(p.message);
  }
  const carried = new Set(messages.filter(m => m.carry_of !== null && m.answered_at !== null).map(m => m.carry_of));
  const ownMedia = new Map<number, Media[]>(), deliveredMedia = new Map<number, Media[]>();
  for (const f of media) {
    if (f.words === null && f.description === null) continue;
    for (const [map, id] of [[ownMedia, f.message], [deliveredMedia, f.carrier]] as const) {
      const entries = map.get(id) ?? [];
      entries.push(f);
      map.set(id, entries);
    }
  }
  const talk: HistoryEntry[] = [];
  const shownAnswers = new Set<number>();
  for (const m of messages) {
    if ((m.moved_at !== null && !m.text && !ownMedia.has(m.id)) || m.kind === "replied"
      || (m.kind === "carry-on" && m.answered_at === null) || carried.has(m.id)) continue;
    const o = byId.get(m.carry_of!) ?? m;
    if (["agent", "errand"].includes(o.kind) && !reached.has(o.id)) continue;
    const reply = key(m.chat, o.reply_to);
    const quoted = byPlatform.get(reply);
    const post = postByPlatform.get(reply);
    const quotedText = quoted ? (quoted.outcome !== "withdrawn" ? quoted.text : null) : post?.kind !== "secretShown" ? post?.text : null;
    const parts = [talkText({ ...o, kind: o.kind }), progress.get(o.id), ...(o.id !== m.id ? [progress.get(m.id)] : []), quotedText ? line("backupHistoryQuote", { text: quotedText }) : null];
    const seen = new Set<number>();
    // Each list is already in file order; at most three lists belong to one message.
    const lists = [deliveredMedia.get(o.id) ?? [], ...(o.id !== m.id ? [deliveredMedia.get(m.id) ?? []] : []),
      quoted && quoted.outcome !== "withdrawn" ? ownMedia.get(quoted.id) ?? [] : []];
    const offsets = lists.map(() => 0);
    while (true) {
      let next = -1;
      for (let i = 0; i < lists.length; i++) if (offsets[i]! < lists[i]!.length &&
        (next < 0 || Number(lists[i]![offsets[i]!]!.id) < Number(lists[next]![offsets[next]!]!.id))) next = i;
      if (next < 0) break;
      const f = lists[next]![offsets[next]!]!;
      offsets[next]!++;
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      if (f.words !== null) parts.push(line("agentVoiceWords", { words: f.words }));
      if (f.description !== null) parts.push(line("agentImageSeen", { description: f.description }));
    }
    shownAnswers.add(m.id);
    talk.push({ chat: m.chat, name: m.name, at: m.at, text: parts.filter(Boolean).join("\n"), answer: m.answer });
  }
  // A turn's answer shows once, whole, with its message: its own posts are only its parts, however it was split.
  // Notices, sent files' captions and login links are posts of the message with words of their own, so they stay.
  const lines = posts.filter(p => p.text !== "" && !(p.own_answer && p.message !== null && shownAnswers.has(p.message))).map(({ chat, name, at, text, answer }) => ({ chat, name, at, text, answer }));
  const choices = questions.map(q => {
    const view = questionView(q, zone);
    return { chat: q.chat, name: q.name, at: q.at, text: [view.lead, view.text, view.folded].filter(Boolean).join("\n"), answer: q.answer };
  });
  const streams = [talk, lines, choices], offsets = [0, 0, 0], out: HistoryEntry[] = [];
  const before = (a: HistoryEntry, b: HistoryEntry) => Number(a.chat) < Number(b.chat) || (a.chat === b.chat && Date.parse(a.at) < Date.parse(b.at));
  while (true) {
    let next = -1;
    for (let i = 0; i < streams.length; i++) if (offsets[i]! < streams[i]!.length &&
      (next < 0 || before(streams[i]![offsets[i]!]!, streams[next]![offsets[next]!]!))) next = i;
    if (next < 0) return out;
    out.push(streams[next]![offsets[next]!]!);
    offsets[next]!++;
  }
}

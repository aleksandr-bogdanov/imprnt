import type { SQL } from "bun";
import { holdsOutside, line, marked, shownTime, type Brought, type ChatRow, type Clock, type QuestionRow, type RepliedTo } from "imprnt-hub/plugin";
import { askMail } from "./ask.ts";
import { GIVEN, MOST_GIVEN } from "./give.ts";
import { settledDraft } from "./send.ts";
import { settled } from "./tell.ts";

// The posts about mail a chat's agent is given with its person's next message, each marked as another's words, with the
// mails' own texts (ML26 ML27). Before that message no agent with tools has seen them.

interface Post extends Pick<QuestionRow, "kind" | "state" | "subject" | "shows" | "done_at"> { at: Date; rows: number[]; mails: number[] }

const NOTHING: Brought = { lines: [] };
/** How long a turn waits for the mailbox before it goes on with the posts alone. */
const WAIT_SECONDS = 30;

/** What to hand over: the posts since the last turn, and what the message replies to, with the mails themselves. They are taken once the engine takes the message. */
export async function mailsFor(d: { sql: SQL; clock: Clock; most: number; zone: string }, chat: ChatRow, message: { id: number; person: number | null }, to: RepliedTo | null, signal: AbortSignal): Promise<Brought> {
  const { sql } = d;
  if (Number(message.person) !== Number(chat.person)) return NOTHING;
  // One that brings mails whole brings no other: those wait for their person's own next word (ML69).
  const [incoming] = await sql`select coalesce(sent_at, received_at) as at from messages where id = ${message.id} and not starts_with(platform_id, ${GIVEN})` as { at: Date }[];
  if (!incoming) return NOTHING;
  const replied = to ? (await sql`select mail from mail_posts where question = ${to.question} or post = ${to.post} order by id` as { mail: number }[]).map((x) => Number(x.mail)) : [];
  // A question comes as it stands in the chat, including what its person decided.
  // The store gives a list of numbers as a typed one, which JSON would write as an object.
  const all = (await sql`select coalesce(p.text, q.shows) as shows, coalesce(p.delivered_at, q.asked_at) as at, q.kind, q.state, q.subject, q.done_at, array_agg(x.id)::int[] as rows, array_agg(x.mail order by x.mail)::int[] as mails
      from mail_posts x left join posts p on p.id = x.post left join questions q on q.id = x.question
      where coalesce(p.chat, q.chat) = ${chat.id} and (p.delivered_at is not null or q.platform_id is not null) and (x.mail = any(${sql.array(replied, "bigint")}) or x.went_with is null or x.went_with = ${message.id})
        and coalesce(p.delivered_at, q.asked_at) <= ${incoming.at}
      group by p.id, q.id order by at desc` as Post[]).map((p) => ({
        ...p, shows: (p.kind === "mail-draft" ? settledDraft(p) : settled(p)) ?? p.shows, rows: [...p.rows], mails: [...p.mails],
      }));
  const answers = all.filter((p) => p.mails.some((m) => replied.includes(m))).slice(0, 1), since = all.filter((p) => !p.mails.some((m) => replied.includes(m)));
  if (!answers.length && !since.length) return NOTHING;
  // The Mail chat may have many: it gets the posts alone, and opens what it needs.
  const alone = (await sql`select 1 from mail_people where ${chat.id} = chat`).length > 0;
  const shown = (p: Post) => [line("agentMailPost", { time: shownTime(new Date(p.at), d.zone), numbers: p.mails.join(", ") }),
    ...(p.kind === "mail-draft" && p.state === "open" ? [line("agentMailDraft")] : []), marked(p.shows)];
  const some: Post[] = [];
  for (let left = d.most; some.length < since.length && (left -= since[some.length]!.shows.length) > 0;) some.push(since[some.length]!);
  // A line that lists many mails brings none of their texts.
  const wanted = [...new Set([...(alone && replied.length > 3 ? [] : replied), ...(alone ? [] : some.flatMap((p) => p.mails))])];
  // The mail the person asked about comes first, on its own, so a timeout on another loses none of it.
  const first = replied.length ? 1 : 0, until = d.clock.now().getTime() + WAIT_SECONDS * 1000;
  const texts: string[] = [];
  let left = MOST_GIVEN;
  for (const mails of [wanted.slice(0, first), wanted.slice(first)]) {
    const seconds = (until - d.clock.now().getTime()) / 1000;
    if (!mails.length || seconds <= 0 || left <= 0 || signal.aborted) continue;
    const got = await askMail(d, { person: Number(chat.person), chat: Number(chat.id) }, { action: "texts", mails, most: left }, seconds, signal);
    texts.push("why" in got ? line("agentMailNot", { reason: got.why }) : got.text);
    if ("text" in got) left -= got.text.length;
  }
  await holdsOutside(sql, Number(chat.id));
  const rows = all.flatMap((p) => p.rows);
  return {
    lines: [
      ...(some.length ? [line("agentMailPosts"), ...some.flatMap(shown)] : []),
      ...(since.length > some.length ? [line("agentMailOlder", { n: since.length - some.length })] : []),
      ...(answers.length ? [line("agentMailReply"), ...answers.flatMap(shown)] : []),
      ...texts,
    ],
    ...(replied.length ? { answers: true } : {}),
    async taken(sql) { await sql`update mail_posts set went_with = ${message.id} where id in ${sql(rows)} and went_with is null`; },
  };
}

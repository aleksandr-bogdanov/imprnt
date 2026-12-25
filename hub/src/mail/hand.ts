import type { SQL } from "bun";
import type { ChatRow } from "../chat/posts.ts";
import { shownTime } from "../chat/turns.ts";
import type { Clock } from "../clock.ts";
import { line } from "../text/catalog.ts";
import { askMail } from "./ask.ts";
import { marked } from "./content.ts";
import { GIVEN } from "./give.ts";

// The posts about mail a chat's agent is given with its person's next message, each marked as another's words, with the
// mails' own texts (ML26 ML27). Before that message no agent with tools has seen them.

interface Post { key: string; text: string; at: Date; rows: number[]; mails: number[] }

/** How long a turn waits for the mailbox before it goes on with the posts alone. */
const WAIT_SECONDS = 30;

/** What to hand over, and the ties it covers: those of posts since the last turn, and of the mails the message replies to. */
export async function mailsFor(d: { sql: SQL; clock: Clock; most: number; zone: string }, chat: ChatRow, message: { id: number; person: number | null }, replied: number[], signal: AbortSignal): Promise<{ lines: string[]; posts: number[] }> {
  const { sql } = d;
  if (Number(message.person) !== Number(chat.person)) return { lines: [], posts: [] };
  // One that brings mails whole brings no other: those wait for their person's own next word (ML69).
  if ((await sql`select 1 from messages where id = ${message.id} and starts_with(platform_id, ${GIVEN})`).length) return { lines: [], posts: [] };
  // Told as a post or as a question with buttons: to an agent both are the same.
  // The store gives a list of numbers as a typed one, which JSON would write as an object.
  const all = (await sql`select coalesce('p' || x.post, 'q' || x.question) as key, coalesce(p.text, q.shows) as text, coalesce(p.delivered_at, q.asked_at) as at, array_agg(x.id)::int[] as rows, array_agg(x.mail order by x.mail)::int[] as mails
      from mail_posts x left join posts p on p.id = x.post left join questions q on q.id = x.question
      where coalesce(p.chat, q.chat) = ${chat.id} and (p.delivered_at is not null or q.platform_id is not null) and (x.mail = any(${sql.array(replied, "bigint")}) or x.went_with is null or x.went_with = ${message.id})
      group by 1, 2, 3 order by 3 desc` as Post[]).map((p) => ({ ...p, rows: [...p.rows], mails: [...p.mails] }));
  const answers = all.filter((p) => p.mails.some((m) => replied.includes(m))).slice(0, 1), since = all.filter((p) => !p.mails.some((m) => replied.includes(m)));
  if (!answers.length && !since.length) return { lines: [], posts: [] };
  // The Mail chat may have many: it gets the posts alone, and opens what it needs.
  const alone = (await sql`select 1 from mail_people where ${chat.id} = chat`).length > 0;
  const shown = (p: Post) => [line("agentMailPost", { time: shownTime(new Date(p.at), d.zone), numbers: p.mails.join(", ") }), marked(p.text)];
  const some: Post[] = [];
  for (let left = d.most; some.length < since.length && (left -= since[some.length]!.text.length) > 0;) some.push(since[some.length]!);
  // A line that lists many mails brings none of their texts.
  const wanted = [...new Set([...(alone && replied.length > 3 ? [] : replied), ...(alone ? [] : some.flatMap((p) => p.mails))])];
  const got = wanted.length ? await askMail(d, { person: Number(chat.person), chat: Number(chat.id) }, { action: "texts", mails: wanted }, WAIT_SECONDS, signal) : null;
  await sql`update chats set holds_mail = true where id = ${chat.id}`;
  return {
    lines: [
      ...(some.length ? [line("agentMailPosts"), ...some.flatMap(shown)] : []),
      ...(since.length > some.length ? [line("agentMailOlder", { n: since.length - some.length })] : []),
      ...(answers.length ? [line("agentMailReply"), ...answers.flatMap(shown)] : []),
      ...(got ? ["why" in got ? line("agentMailNot", { reason: got.why }) : got.text] : []),
    ],
    posts: all.flatMap((p) => p.rows),
  };
}

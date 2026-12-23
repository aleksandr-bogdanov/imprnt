import type { SQL } from "bun";
import type { ChatRow } from "../chat/posts.ts";
import { shownTime } from "../chat/turns.ts";
import type { Clock } from "../clock.ts";
import { line } from "../text/catalog.ts";
import { askMail } from "./ask.ts";
import { marked } from "./content.ts";

// The posts about mail a chat's agent is given with its person's next message, each marked as another's words, with the
// mails' own texts (ML26 ML27). Before that message no agent with tools has seen them.

interface Post { id: number; text: string; delivered_at: Date; mails: number[]; report: boolean }

/** How long a turn waits for the mailbox before it goes on with the reports alone. */
const WAIT_SECONDS = 30;

/** What to hand over, and the posts it covers: those since the last turn, and the one the message replies to. */
export async function mailsFor(d: { sql: SQL; clock: Clock; most: number; zone: string }, chat: ChatRow, message: { id: number; person: number | null }, replied: number[], signal: AbortSignal): Promise<{ lines: string[]; posts: number[] }> {
  const { sql } = d;
  if (Number(message.person) !== Number(chat.person)) return { lines: [], posts: [] };
  const read = async (ids: number[] | null) => await sql`select p.id, p.text, p.delivered_at, array_agg(x.mail order by x.mail)::int[] as mails, bool_or(x.kind = 'report') as report
      from posts p join mail_posts x on x.post = p.id where p.chat = ${chat.id} and p.delivered_at is not null and (p.id = any(${sql.array(ids ?? [], "bigint")}) or (${ids === null} and (x.went_with is null or x.went_with = ${message.id}))) group by p.id order by p.id desc` as Post[];
  const answers = replied.length ? await read(replied) : [];
  const since = (await read(null)).filter((p) => !replied.includes(Number(p.id)));
  // A proposal for the folders waits for its answer in the Mail chat, where words correct it (ML08).
  const plan = (await sql`select 1 from questions where chat = ${chat.id} and kind = 'mail-folders' and state = 'open' limit 1`).length ? [line("agentMailPlan")] : [];
  if (!answers.length && !since.length) return { lines: plan, posts: [] };
  // The Mail chat may have many: it gets the posts alone, and opens what it needs.
  const alone = (await sql`select 1 from mail_people where chat = ${chat.id}`).length > 0;
  const shown = (p: Post) => [line("agentMailPost", { time: shownTime(new Date(p.delivered_at), d.zone), numbers: [...p.mails].join(", ") }), marked(p.text)];
  const some: Post[] = [];
  for (let left = d.most; some.length < since.length && (left -= since[some.length]!.text.length) > 0;) some.push(since[some.length]!);
  const wanted = [...new Set([...answers.filter((p) => p.report || p.mails.length === 1), ...(alone ? [] : some.filter((p) => p.report))].flatMap((p) => [...p.mails]))];
  const got = wanted.length ? await askMail(d, { person: Number(chat.person), chat: Number(chat.id) }, { action: "texts", mails: wanted }, WAIT_SECONDS, signal) : null;
  await sql`update chats set holds_mail = true where id = ${chat.id}`;
  return {
    lines: [
      ...(some.length ? [line("agentMailPosts"), ...some.flatMap(shown)] : []),
      ...(since.length > some.length ? [line("agentMailOlder", { n: since.length - some.length })] : []),
      ...(answers.length ? [line("agentMailReply"), ...answers.flatMap(shown)] : []),
      ...plan,
      ...(got ? ["why" in got ? line("agentMailNot", { reason: got.why }) : got.text] : []),
    ],
    posts: [...since, ...answers].map((p) => Number(p.id)),
  };
}

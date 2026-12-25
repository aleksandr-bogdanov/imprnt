import type { SQL } from "bun";
import { LIMITS, type Platform } from "../chat/app.ts";
import type { ChatRow } from "../chat/posts.ts";
import { ask, registerKind, type Choice, type Subject } from "../chat/questions.ts";
import { line } from "../text/catalog.ts";
import type { MailDeps, MailRow } from "./boxes.ts";
import { cut, tidy, unlinked } from "./parse.ts";
import { shortDay } from "./rules.ts";

// A large batch of old mail in lists (ML68): 1 for each place its mails belong in, with a line or a count for each sender,
// and a menu to say which are in the wrong place. Nothing is decided here: 1 press for the whole batch files the rest.

interface Row { label: string; mails: number[]; wrong?: boolean }
/** `inline` when it only counts each sender's mails. */
interface List { title: string; inline: boolean; rows: Row[] }
type ListSubject = Subject & { batch: string; list: List };

/** The most rows of a list: what a menu holds. */
const MOST_ROWS = 25;
/** From how many mails on a sender has 1 row in a list that tells what each mail says. */
const TOGETHER = 3;
const clean = (s: string, most: number): string => cut(unlinked(tidy(s)).replace(/[*`~|<>[\]\\_]/g, ""), most).trim();

/** Whether a mail of a large batch is told in a list: it needs nothing of its person, and no chat of its own or question tells it. */
export const inList = (m: MailRow, home: boolean): boolean => m.grouped && !home && m.answer!.sure !== "matter" && (m.live === "read" || m.live === "with");

/** The lists that tell these mails, by the place each belongs in; `placed` names it. */
export function listsOf(mails: MailRow[], placed: (m: MailRow) => string, zone: string, now: Date): List[] {
  const kinds = new Map<string, { title: string; inline: boolean; mails: MailRow[] }>();
  for (const m of mails) {
    const place = placed(m), counted = m.place === "receipts" || m.place === "newsletters", nothing = m.answer!.asks === "nothing";
    const title = counted ? place : line(nothing ? "mailListAdverts" : "mailListGlance", { place }), list = kinds.get(title) ?? { title, inline: counted || nothing, mails: [] };
    kinds.set(title, { ...list, mails: [...list.mails, m] });
  }
  // What may hold a surprise comes first.
  return [...kinds.values()].sort((a, b) => Number(a.inline) - Number(b.inline) || b.mails.length - a.mails.length).map(({ title, inline, mails }) => {
    const senders = new Map<string, MailRow[]>();
    for (const m of mails) senders.set(m.sender.toLowerCase(), [...senders.get(m.sender.toLowerCase()) ?? [], m]);
    const rows = [...senders.values()].sort((a, b) => b.length - a.length).flatMap((all): Row[] => {
      const sender = clean(all.find((m) => m.sender_name && m.sender_name.toLowerCase() !== m.sender.toLowerCase())?.sender_name ?? "", 40) || clean(all[0]!.sender, 60);
      const gist = (m: MailRow) => clean(m.answer!.gist ?? m.line!, 100);
      if (inline) return [{ label: line("mailListCount", { sender, n: all.length }), mails: all.map((m) => Number(m.id)) }];
      if (all.length >= TOGETHER) return [{ label: line("mailListSome", { sender, n: all.length, gist: gist(all[0]!) }), mails: all.map((m) => Number(m.id)) }];
      return all.map((m) => ({ label: line("mailListOne", { sender, day: shortDay(new Date(m.arrived_at), zone, now), gist: gist(m) }), mails: [Number(m.id)] }));
    });
    return { title: line("mailListTitle", { title, n: mails.length }), inline, rows };
  });
}

const WRONG = "❌ ";
/** A list as its chat shows it, and its menu; what was picked as wrong is marked in both, and picked again no more. */
function shown(l: List, platform: Platform): { shows: string; buttons: Choice[] } {
  const rows = l.rows.map((r) => (r.wrong ? WRONG : "") + r.label), title = platform === "discord" ? `**${l.title}**` : l.title;
  return { shows: [title, l.inline ? rows.join(" · ") : rows.map((r) => `- ${r}`).join("\n")].join("\n"), buttons: rows.map((r) => ({ label: cut(r, LIMITS.discord.label), role: "look", menu: line("menuMailWrong") })) };
}

registerKind("mail-list", {
  ownTool: true, async run() {}, settled: (q) => q.state === "open" ? null : q.state === "expired" ? line("mailQAgain", { line: q.shows }) : q.shows as never,
  /** A row was picked: it is wrong, or, picked again, it is not. */
  async look({ sql }, row, index) {
    await sql.begin(async (tx) => {
      const [q] = await tx`select q.subject, c.platform from questions q join chats c on c.id = q.chat where q.id = ${row.id} and q.state = 'open' for update of q` as { subject: ListSubject; platform: Platform }[];
      const r = q?.subject.list.rows[index];
      if (!q || !r) return;
      r.wrong = !r.wrong;
      await tx`update mails set doubted = ${r.wrong} where id = any(${tx.array(r.mails, "bigint")}) and grouped and live = 'read'`;
      const s = shown(q.subject.list, q.platform);
      await tx`update questions set shows = ${s.shows}, buttons = ${JSON.stringify(s.buttons)}::text::jsonb, subject = ${q.subject}, version = version + 1 where id = ${row.id}`;
    });
  },
});

/** Posts the lists of a batch, and ties each mail to the one it stands in. */
export async function tellLists(d: MailDeps, tx: SQL, chat: ChatRow, person: number, batch: Date, lists: List[]): Promise<void> {
  const room = LIMITS[chat.platform].text - 300;
  for (const l of lists) {
    // One message holds as many rows as its menu and its room.
    const parts: Row[][] = [[]];
    for (const r of l.rows) {
      const last = parts.at(-1)!;
      if (last.length === MOST_ROWS || last.reduce((n, x) => n + x.label.length + 5, 0) + r.label.length > room) parts.push([r]); else last.push(r);
    }
    for (const rows of parts) {
      const list = { ...l, rows }, s = shown(list, chat.platform);
      const id = await ask({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat: chat.id, person, kind: "mail-list", shows: l.title, buttons: s.buttons.slice(0, 1) }, d.clock.now());
      // Its whole text goes in here: a list never shows a result line, for which a question keeps as much room again.
      await tx`update questions set shows = ${s.shows}, subject = ${{ what: line("mailWhat"), batch: new Date(batch).toISOString(), list, silent: true } satisfies ListSubject}, buttons = ${JSON.stringify(s.buttons)}::text::jsonb where id = ${id}`;
      for (const m of rows.flatMap((r) => r.mails)) await tx`insert into mail_posts (mail, question, version, kind) values (${m}, ${id}, 1, 'line')`;
    }
  }
}

/** Takes the menus off a batch's lists, once it is filed. */
export const retireLists = async (tx: SQL, person: number, batch: Date, at: Date): Promise<void> => {
  await tx`update questions set state = 'approved', decided_at = ${at}, done_at = ${at}, version = version + 1 where kind = 'mail-list' and state = 'open' and person = ${person} and (subject->>'batch')::timestamptz = ${batch}`;
};

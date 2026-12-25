import type { SQL } from "bun";
import type { ChatApp, Platform } from "../chat/app.ts";
import { LIMITS } from "../chat/app.ts";
import { entryChat, inQuiet, listed, type ChatRow } from "../chat/posts.ts";
import { ask, registerKind, type Choice, type QuestionRow, type Subject } from "../chat/questions.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { said } from "../text/said.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { LOOK_MS, mailbox, mailboxes, type MailDeps, type MailRow } from "./boxes.ts";
import { debugOf, detailed } from "./debug.ts";
import { moveOf } from "./file.ts";
import { inList, retireLists } from "./lists.ts";
import { GIVE_MS } from "./give.ts";
import { mailChat } from "./reader.ts";
import { sendsFrom } from "./send.ts";
import { unlinked } from "./parse.ts";
import { dayIn, dayWords, shortDay, toldInChat } from "./rules.ts";
import { judgedOf, needsLine, stepOf, todoLine } from "./judge.ts";
import { folderOf, mattersOf, type Matter } from "./takes.ts";
import { addCase } from "./words.ts";

// Where a mail is told, how loudly, and how its stay ends (ML20 to ML25). Every mail has 1 home chat, its matter's or
// else the Mail chat, where it has its line, with no sound, and its buttons while it is open. A sound is made only by
// `pings`, on the days the rules gave. All of it is stored first, so nothing is told twice whatever stops in between.

export type How = "done" | "kept" | "answered" | "moved" | "closed" | "replaced" | "again" | "elsewhere" | "spam" | "skipped";

/** What a question about mail holds: its mail, and once it is over, how that came. */
type MailSubject = Subject & { mail?: number; /** The batch a press ends all of, or what its lists hold of it. */ batch?: string; grouped?: boolean; /** Set when it is for the old mails told above it in its own chat. */ above?: boolean; ended?: How; silent?: boolean; /** What it waits for its person to say or do. */ step?: string; /** After the press for all above: how many it ended, and the mails that stayed. */ done?: number; left?: number[] };
const ENDED: Record<How, LineKey> = {
  done: "mailQDone", kept: "mailQKept", answered: "mailQAnswered", moved: "mailQMoved", closed: "mailQClosed", replaced: "mailQReplaced", spam: "mailQSpam", again: "mailQAgain", elsewhere: "mailQElsewhere", skipped: "mailQSkipped",
};
const settled = (over: Partial<Record<QuestionRow["state"], LineKey>>) => (q: QuestionRow): Line | null => {
  const s = q.subject as MailSubject | null, key = s?.ended ? ENDED[s.ended] : q.state === "approved" && s?.step ? "mailQSkipped" : over[q.state];
  // Its first line says what is to do, which only one that was skipped still is.
  const shows = s?.step ? [...(key === "mailQSkipped" ? [s.step] : []), ...q.shows.split("\n").slice(1)].join("\n") : q.shows;
  return key ? line(key as "mailQDone", { line: shows }) : null;
};
// The mail loop acts on each press: it alone knows the mailbox. So a kind here runs nothing itself.
const own = { ownTool: true as const, async run() {}, pendingStates: ["chosen", "withdrawn"] as QuestionRow["state"][] };
registerKind("mail-open", { ...own, look: pressed, settled: settled({ approved: "mailQDone" }) });
registerKind("mail-alarm", { ...own, look: pressed, settled: settled({ approved: "mailQNotMe", withdrawn: "mailQMe" }) });
registerKind("mail-which", { ...own, look: pressed, settled: (q) => q.state === "open" ? null : line("mailQWhich", { line: q.shows, chat: q.answer ?? line("mailWhichNone") }) });
registerKind("mail-all", { ...own, settled: (q) => (q.subject as MailSubject).ended ? line("mailQAgain", { line: (q.subject as MailSubject).above ? "" : q.shows }) : (q.subject as MailSubject).above ? q.state === "open" ? null : q.shows as Line : q.state === "approved" ? line(q.buttons[0]!.label === line("buttonMailAll") || (q.subject as MailSubject).grouped ? "mailQAll" : "mailQOthers", { line: q.shows }) : null });
// It asks nothing: a mail told with the one it waits with.
registerKind("mail-told", { ...own, look: pressed, settled: settled({}) });

/** What a look at a mail's message does: its text, an answer, or leaving its sender's list. Nothing of it is decided. */
async function pressed(deps: { sql: SQL; clock: { now(): Date } }, row: QuestionRow, index: number, words?: string): Promise<void> {
  const label = row.buttons[index]?.label, mail = (row.subject as MailSubject).mail;
  if (label === line("buttonMailNot") || label === line("buttonMailNotMarked")) return await notThis(deps.sql, row);
  if (label === line("buttonMailReply")) return await toAgent(deps.sql, row, deps.clock.now());
  if (label === line("buttonMailTell")) return words?.trim() ? await toAgent(deps.sql, row, deps.clock.now(), words.trim()) : undefined;
  const action = label === line("buttonMailShow") ? "show" : label === line("buttonMailLeave") ? "leave" : label === line("buttonMailSpam") ? "spam" : null;
  // Done by the loop, which alone reaches the mailbox (ML59 ML62 ML67).
  if (action) await deps.sql`insert into mail_requests (person, chat, asked, asked_at) values (${row.person}, ${row.chat}, ${{ action, mail, question: Number(row.id) }}, ${deps.clock.now()})`;
}

/** Not this one was pressed: the 1 press for all leaves this mail out, or, pressed again, does not (ML70). */
async function notThis(sql: SQL, q: QuestionRow): Promise<void> {
  await sql.begin(async (tx) => {
    const [m] = await tx`update mails set doubted = not doubted where id = ${(q.subject as MailSubject).mail!} and live = 'read' and exists (select 1 from questions where id = ${q.id} and state = 'open') returning doubted` as { doubted: boolean }[];
    if (!m) return;
    const buttons = q.buttons.map((b) => b.label === line("buttonMailNot") || b.label === line("buttonMailNotMarked") ? { ...b, label: line(m.doubted ? "buttonMailNotMarked" : "buttonMailNot") } : b);
    await tx`update questions set buttons = ${JSON.stringify(buttons)}::text::jsonb, version = version + 1 where id = ${q.id}`;
  });
}

/** The buttons of a mail that waits for its person: `among` others that 1 press is for, it can be left out (ML70). Reply only where the Hub can send (ML66), Spam not under what needs them or is a receipt, nor where the host has no such folder (ML62). */
async function open(tx: SQL, m: MailRow, among = false): Promise<Choice[]> {
  const box = (await mailbox(tx, Number(m.mailbox)))!, a = m.answer;
  // What waits for a word or a deed of its person has the same buttons whatever that is.
  if (stepOf(m) !== null) return [a?.needs === "reply" && sendsFrom(box.host) ? { label: line("buttonMailReply"), role: "look" } : { label: line("buttonMailTell"), role: "look", box: true }, { label: line("buttonMailSkip"), role: "approve" }];
  const look = (key: "buttonMailNot" | "buttonMailNotMarked" | "buttonMailLeave" | "buttonMailSpam"): Choice => ({ label: line(key), role: "look" });
  return [
    { label: line("buttonMailGotIt"), role: "approve" }, ...(among ? [look(m.doubted ? "buttonMailNotMarked" : "buttonMailNot")] : []),
    ...(a && await leaves(tx, box.person, m) ? [look("buttonMailLeave")] : []),
    ...(a && a.kind !== "receipt" && await folderOf(tx, box, "junk", null) ? [look("buttonMailSpam")] : []),
  ];
}
const ALARM = (): Choice[] => [{ label: line("buttonMailMe"), role: "withdraw" }, { label: line("buttonMailNotMe"), role: "approve" }];

/** Reply was pressed, or something said in the box: the chat's agent gets it as its person's own message, which answers the mail's. A Reply comes once while one for that mail still waits for its answer (ML66 ML71). */
async function toAgent(sql: SQL, q: QuestionRow, at: Date, words?: string): Promise<void> {
  const mail = (q.subject as MailSubject).mail!, from = `mail-${words ? "tell" : "reply"}-${mail}-`;
  await sql.begin(async (tx) => {
    if (!(await tx`select 1 from questions where id = ${q.id} and state = 'open' for update`).length) return;
    if (!words && (await tx`select 1 from messages where chat = ${q.chat} and starts_with(platform_id, ${from}) and answer is null and outcome is null`).length) return;
    await tx`insert into messages (chat, platform_id, person, kind, text, sent_at, reply_to, received_at) values (${q.chat}, ${from + crypto.randomUUID()}, ${q.person}, 'person', ${words ?? line("mailReplyWanted", { mail })}, ${at}, ${q.platform_id}, ${at})`;
    await tx`update chats set last_message_at = ${at} where id = ${q.chat}`;
  });
}

const kindDeps = (d: MailDeps, sql: SQL) => ({ sql, settingsFile: d.home.settings, clock: d.clock });

/** Posts words about mails in a chat and ties each mail to them. */
export async function post(tx: SQL, chat: ChatRow, kind: LineKey, as: "line" | "told" | "log", mails: number[], text: string, at: Date, silent = true): Promise<void> {
  const [row] = await tx`insert into posts (chat, kind, text, stored_at, next_try_at, silent) values (${chat.id}, ${kind}, ${text.slice(0, LIMITS[chat.platform].text)}, ${at}, ${at}, ${silent}) returning id` as { id: number }[];
  for (const m of mails) await tx`insert into mail_posts (mail, post, kind) values (${m}, ${row!.id}, ${as})`;
}

/** Asks about a mail with its buttons, in place of what was asked about it before. */
async function asks(d: MailDeps, tx: SQL, chat: ChatRow, person: number, kind: "mail-open" | "mail-alarm" | "mail-which" | "mail-told", as: "line" | "told", mail: number, shows: string, own: Choice[], silent: boolean, with_: number[] = []): Promise<void> {
  const most = LIMITS[chat.platform].text - 300, buttons: Choice[] = [...own, { label: line("buttonMailShow"), role: "look" }];
  const now = d.clock.now(), [m] = kind === "mail-open" ? await tx`select answer from mails where id = ${mail}` as Pick<MailRow, "answer">[] : [], step = m ? stepOf(m) : null;
  if (step !== null) {
    const todo = todoLine(m!, chat.platform, now);
    if (!shows.startsWith(todo)) shows = `${todo}\n${m!.answer ? shows.replace(` ${needsLine(m!.answer, now)}`, "") : shows}`;
  }
  const id = await ask(kindDeps(d, tx), { chat: chat.id, person, kind, shows: shows.slice(0, most), buttons }, now);
  // Its own buttons are all it has: Withdraw means nothing for a mail.
  await tx`update questions set subject = ${{ what: line("mailWhat"), mail, silent, ...(step === null ? {} : { step }) } satisfies MailSubject}, buttons = ${JSON.stringify(buttons)}::text::jsonb where id = ${id}`;
  for (const m of [mail, ...with_]) await tx`insert into mail_posts (mail, question, version, kind) values (${m}, ${id}, 1, ${as})`;
}

/** Takes the buttons off what was asked about a mail, in 1 chat or in all, with how it ended. */
export async function retire(tx: SQL, mail: number, how: How, at: Date, chat: number | null = null): Promise<void> {
  await tx`update questions set state = 'expired', decided_at = ${at}, done_at = ${at}, subject = subject || ${JSON.stringify({ ended: how })}::text::jsonb, version = version + 1
           where state = 'open' and kind in ('mail-open', 'mail-alarm', 'mail-which', 'mail-told') and (subject->>'mail')::bigint = ${mail} and (${chat}::bigint is null or chat = ${chat})`;
}

/** Takes the buttons and menus for many old mails off once none of those mails is left to press for: a later batch took them (ML65). */
export async function retireBatches(tx: SQL, person: number, at: Date): Promise<void> {
  await tx`update questions q set state = 'expired', decided_at = ${at}, done_at = ${at}, subject = subject || ${JSON.stringify({ ended: "again" })}::text::jsonb, version = version + 1
           where q.person = ${person} and q.kind in ('mail-all', 'mail-list') and q.state = 'open' and case when (q.subject->>'above')::boolean
             then not exists (select 1 from mails m join questions x on x.kind = 'mail-open' and x.state = 'open' and (x.subject->>'mail')::bigint = m.id where x.chat = q.chat and x.id < q.id and m.live = 'read' and m.backlog_at is not null)
             else not exists (select 1 from mails m join mailboxes b on b.id = m.mailbox where b.person = q.person and m.backlog_at = (q.subject->>'batch')::timestamptz and m.live = 'read') end`;
}

/** Ends a mail's stay, with that of each mail that stays for it. */
export async function endMail(tx: SQL, mail: number, how: How, at: Date): Promise<void> {
  await tx`update mails set live = null, pings = '{}', ended = ${how}, ended_at = ${at}, tried_at = null, kept = kept or ${how === "kept"}, filed_at = null,
               give_at = case when ${["done", "kept", "answered", "skipped"].includes(how)} and answer->>'chat' is not null then ${new Date(at.getTime() + GIVE_MS)}::timestamptz end,
               state = case when state = 'unread' then 'told' else state end, place = coalesce(place, 'archive') where (id = ${mail} or (item = ${mail} and live = 'with')) and live is not null`;
  // Kept is its person's own word, and beats every test of where it rests.
  if (how === "kept") await tx`update mails m set place = case when t.folder is not null then 'matter' else 'archive' end, place_matter = case when t.folder is not null then t.id end
                                 from mails x left join mail_matters t on t.chat = x.chat or (x.chat is null and t.id = (x.answer->>'matter')::bigint) where m.id = ${mail} and x.id = m.id`;
  await retire(tx, mail, how, at);
  // The 1 press for a batch goes with the last mail it is for.
  await tx`update questions q set state = 'approved', decided_at = ${at}, done_at = ${at}, version = version + 1 from mails x join mailboxes b on b.id = x.mailbox
           where x.id = ${mail} and q.kind = 'mail-all' and q.state = 'open' and q.person = b.person and (q.subject->>'batch')::timestamptz = x.backlog_at
             and not exists (select 1 from mails m join mailboxes y on y.id = m.mailbox where y.person = b.person and m.backlog_at = x.backlog_at and m.live = 'read' and m.grouped = coalesce((q.subject->>'grouped')::boolean, false))`;
  for (const { id } of await tx`select q.id from questions q join mails x on x.id = ${mail} where q.kind = 'mail-all' and q.state = 'open' and q.chat = (x.answer->>'chat')::bigint and (q.subject->>'above')::boolean` as { id: number }[])
    if (!(await above(tx, id)).some((m) => !m.doubted)) await tx`update questions set state = 'approved', decided_at = ${at}, done_at = ${at}, shows = ${line("mailChatOver")}, version = version + 1 where id = ${id}`;
}

/** The old mails that only wait to be seen, told in its chat above what asks for 1 press for them all. */
const above = async (tx: SQL, question: number): Promise<MailRow[]> => await tx`select distinct m.* from mails m join questions x on x.kind = 'mail-open' and x.state = 'open' and (x.subject->>'mail')::bigint = m.id join questions q on q.id = ${question}
  where x.chat = q.chat and x.id < q.id and m.live = 'read' and m.backlog_at is not null` as MailRow[];

/** The most mails that the press for all lists as still to do. */
const MOST_LEFT = 10;

/** Says under the press for all in a chat how many are done, and names what is still to do there, each leading to its message (ML70). */
async function drawLeft(d: MailDeps, tx: SQL, question: number): Promise<void> {
  const [q] = await tx`select q.subject, c.platform, c.server, c.place from questions q join chats c on c.id = q.chat where q.id = ${question} for update of q` as { subject: MailSubject; platform: Platform; server: string | null; place: string }[];
  const ids = q!.subject.left!, zone = readSettings(d.home.settings).settings.timeZone;
  const open = await tx`select m.*, (select x.platform_id from questions x where x.kind = 'mail-open' and x.state = 'open' and (x.subject->>'mail')::bigint = m.id and x.chat = (select chat from questions where id = ${question}) order by x.id desc limit 1) as message
                        from mails m where m.id = any(${tx.array(ids, "bigint")}) and m.live is not null order by m.arrived_at desc, m.id desc` as (MailRow & { message: string | null })[];
  const rows = open.slice(0, MOST_LEFT).map((m) => {
    const what = (stepOf(m) ?? m.line!).slice(0, 80).replace(/[[\]]/g, "");
    return line("mailLeftOne", { what: q!.platform === "discord" && q!.server && m.message ? `[${what}](https://discord.com/channels/${q!.server}/${q!.place}/${m.message})` : what, day: shortDay(new Date(m.arrived_at), zone, d.clock.now()) });
  });
  const n = q!.subject.done! + ids.length - open.length, more = open.length - rows.length;
  const shows = open.length ? [line("mailChatLeft", { n, left: open.length }), ...rows, ...(more ? [line("mailBoardMore", { n: more })] : [])].join("\n") : line("mailChatDone", { n });
  await tx`update questions set shows = ${shows}, subject = ${{ ...q!.subject, done: n, left: open.map((m) => Number(m.id)) }}, version = version + 1 where id = ${question}`;
}

/** Asks in a matter's chat, under its old mails, for the 1 press that ends those that only wait to be seen (ML70). It takes the place of the one before. */
export async function askChat(d: MailDeps, tx: SQL, chat: number, person: number): Promise<void> {
  const now = d.clock.now(), [c] = await tx`select * from chats where id = ${chat} and state = 'open' and gone_at is null` as ChatRow[];
  if (!c) return;
  const button: Choice[] = [{ label: line("buttonMailAll"), role: "approve" }];
  const id = await ask(kindDeps(d, tx), { chat, person, kind: "mail-all", shows: line("mailChatWaits", { n: 0 }), buttons: button }, now), n = (await above(tx, id)).length;
  // One mail has its own Got it.
  if (n < 2) { await tx`delete from questions where id = ${id}`; return; }
  await tx`update questions set state = 'expired', decided_at = ${now}, done_at = ${now}, shows = ${line("mailQAgain", { line: "" })}, version = version + 1 where kind = 'mail-all' and state = 'open' and chat = ${chat} and id <> ${id} and (subject->>'above')::boolean`;
  await tx`update questions set shows = ${line("mailChatWaits", { n })}, subject = ${{ what: line("mailWhat"), above: true, silent: true } satisfies MailSubject}, buttons = ${JSON.stringify(button)}::text::jsonb where id = ${id}`;
}

/** Has an open mail that a later one settled or replaced wait with that one, whose Got it is for both (ML22). */
export async function joinMail(tx: SQL, mail: number, into: number, how: "closed" | "replaced", at: Date): Promise<void> {
  await tx`update mails set live = 'with', item = ${into}, pings = '{}' where (id = ${mail} or (item = ${mail} and live = 'with')) and live is not null`;
  await retire(tx, mail, how, at);
}

/** Asks for the 1 press that ends every mail of a batch that only waits to be seen: `label` says which, and `grouped` that it is for those its lists hold (ML65 ML68). */
export async function askAll(d: MailDeps, tx: SQL, chat: ChatRow, person: number, batch: Date, shows: string, label: Line, grouped: boolean): Promise<void> {
  const id = await ask(kindDeps(d, tx), { chat: chat.id, person, kind: "mail-all", shows, buttons: [{ label, role: "approve" }] }, d.clock.now());
  await tx`update questions set subject = ${{ what: line("mailWhat"), batch: new Date(batch).toISOString(), grouped, silent: true } satisfies MailSubject}, buttons = ${JSON.stringify([{ label, role: "approve" }])}::text::jsonb where id = ${id}`;
}

/** Whether 1 press can leave an advert's list: its sender never sent anything that mattered (ML59). */
async function leaves(tx: SQL, person: number, m: MailRow): Promise<boolean> {
  if (m.answer!.asks !== "nothing" || m.answer!.kind !== "advert" || !m.leaves || m.proof !== "proven" || m.answer!.sure !== "yes") return false;
  const [no] = await tx`select 1 from mails x join mailboxes b on b.id = x.mailbox where b.person = ${person} and lower(x.sender) = ${m.sender.toLowerCase()} and x.answer->>'asks' <> 'nothing'
                        union all select 1 from mail_left where person = ${person} and sender = ${m.sender.toLowerCase()} limit 1`;
  return !no;
}

/** The most a sound for a mail of today may still be away: one held until the morning. */
const SOON_MS = 86_400_000;
/** The mails of a matter's chat whose first message there comes with its sound. */
const SOUNDS_FIRST = (sql: SQL, now: Date) => sql`select s.id from mails s where s.state = 'told' and s.live in ('act', 'read') and s.chat is not null and s.pinged = 0 and s.pings[1] <= ${new Date(now.getTime() + SOON_MS)}`;

/** Tells every mail that was read, all of a look together (ML21), but what waits for its batch's lists (ML68). False when there is none, or no Mail chat to tell it in. */
export async function tellAll(d: MailDeps, person: number): Promise<boolean> {
  const s = readSettings(d.home.settings).settings;
  return await d.sql.begin(async (tx) => {
    const mine = await mailChat(tx, person);
    if (!mine) return false;
    let mails = (await tx`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'judged' order by m.backlog_rank nulls first, m.arrived_at, m.id for update of m` as MailRow[]).map((m) => ({ ...m, id: Number(m.id), item: m.item === null ? null : Number(m.item) }));
    if (!mails.length) return false;
    const at = d.clock.now();
    const matters = await mattersOf(tx, person);
    const debug = await debugOf(tx, person), boxes = await mailboxes(tx, person), moves = new Set<number>();
    if (debug) for (const m of mails) { const box = boxes.find((b) => b.id === Number(m.mailbox))!; if (box.approved_at !== null && await moveOf(tx, box, { ...m, live: null })) moves.add(m.id); }
    // What a chat shows of a mail. A sound in General has its line alone.
    const shown = (m: MailRow, home: string | null = null): string => debug ? detailed(m, { answer: m.answer, line: m.line!, place: m.place, home, moves: moves.has(m.id) }, matters, mine.platform, s.timeZone, at) : m.line!;
    const sounds = (m: MailRow): boolean => m.pings.some((p) => dayIn(new Date(p), s.timeZone) <= dayIn(at, s.timeZone));
    const homes = new Map<number, string>();
    for (const m of mails) {
      const c = matters.find((x) => x.chat !== null && x.chat === m.answer!.chat && !x.closed);
      if (c && toldInChat(judgedOf(m.answer!, false)) && (await tx`select 1 from chats where id = ${c.chat} and state = 'open' and gone_at is null for share`).length) homes.set(m.id, c.name);
    }
    mails = mails.filter((m) => !inList(m, homes.has(m.id)));
    if (!mails.length) return false;
    for (const m of mails) {
      const a = m.answer!;
      const chat = homes.has(m.id) ? (await tx`select * from chats where id = ${a.chat}` as ChatRow[])[0]! : null;
      // Told inside the message of the mail it adds to, when both came with this look.
      const lead = m.item !== null && a.effect === "adds" ? mails.find((x) => x.id === m.item) : undefined;
      const waits = m.live !== null && m.live !== "with";
      // One that waits by itself has a message and a Got it of its own, whatever it adds to.
      const same = mails.filter((x) => x.item === m.id && x.answer!.effect === "adds" && x.live === "with");
      const words = [shown(m), ...same.map((x) => x.line!)].join("\n"), among = m.backlog_at !== null && m.live === "read";
      const loud = sounds(m);
      const home = lead && sounds(lead) && m.live !== "with" ? undefined : homes.get(lead?.id ?? m.id);
      if (chat && (!lead || waits)) {
        // What pings with this look is asked with that sound, and not before it.
        if (waits && !loud) await asks(d, tx, chat, person, "mail-open", "line", m.id, words, await open(tx, m, among), true, same.map((x) => x.id));
        else if (!loud) await asks(d, tx, chat, person, "mail-told", "line", m.id, words, [], true, same.map((x) => x.id));
      }
      if (a.sure === "matter" && matters.length) await asks(d, tx, mine, person, "mail-which", "line", m.id, line("mailWhich", { line: shown(m) }), [...matters.slice(0, 5).map((c): Choice => ({ label: c.name.slice(0, 60), role: "choice" })), { label: line("mailWhichNone"), role: "withdraw" }], true);
      // A sound tells what waits with its mail, and no other that adds to it.
      else if (home) {
        // Told at home. Here is only a copy, for debug information, with no button, and none of a large batch.
        if (debug && !m.grouped) await post(tx, mine, "typeMailLine", "log", [m.id], shown(m, home), at);
      }
      // One from a batch asks with no sound, since its day is over.
      else if (m.live === "alarm" && !m.pings.length) await asks(d, tx, mine, person, "mail-alarm", "line", m.id, line("mailWasItYou", { line: m.line! }), ALARM(), true);
      else if (waits && m.live !== "alarm") await asks(d, tx, mine, person, "mail-open", "line", m.id, shown(m), await open(tx, m, among && !m.grouped), true);
      // Each has a message of its own, so a reply to it is about that mail.
      else await asks(d, tx, mine, person, "mail-told", "line", m.id, shown(m), [], true);
    }
    await tx`update mails set state = 'told', listed = true, grouped = false where id = any(${tx.array(mails.map((m) => m.id), "bigint")})`;
    return true;
  });
}

/** Makes the sounds that are due (ML23), but not in quiet hours: the first one, and one more while its mail is still open. */
export async function ping(d: MailDeps, person: number): Promise<void> {
  const s = readSettings(d.home.settings).settings, now = d.clock.now();
  const [p] = await d.sql`select quiet from people where id = ${person}` as { quiet: string | null }[];
  if (!p || inQuiet(p.quiet, now, s.timeZone)) return;
  const every = LOOK_MS;
  // Not before the look after its own is read too, since the next mail may settle it (ML21). A question about an account
  // waits for none, and a mailbox out of reach or a reader that waits holds a sound back for 1 look at most.
  const due = await d.sql`select m.id from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and b.state = 'on' and m.state = 'told' and m.live in ('act', 'read', 'alarm') and m.gone_at is null and m.pings[1] <= ${now}
                            and (m.live = 'alarm' or m.pings[1] <= ${new Date(now.getTime() - every)} or (b.looked_at > m.pings[1] - ${every} * interval '1 millisecond'
                              and not exists (select 1 from mails x join mailboxes y on y.id = x.mailbox where y.person = ${person} and x.state in ('new', 'judged') and x.gone_at is null))) order by m.arrived_at, m.id` as { id: number }[];
  for (const { id } of due) await d.sql.begin(async (tx) => {
    const [m] = await tx`select * from mails where id = ${id} and live is not null and pings[1] <= ${now} for update` as MailRow[];
    const general = await entryChat(tx, person);
    if (!m) return;
    const matter = m.live === "alarm" || !m.answer!.chat ? undefined : (await mattersOf(tx, person)).find((c) => c.chat === m.answer!.chat && !c.closed);
    const chat = matter ? (await tx`select * from chats where id = ${matter.chat}` as ChatRow[])[0]! : general;
    if (!chat) return;
    const first = m.pinged === 0;
    const same = first ? await tx`select id, line from mails where item = ${m.id} and live = 'with' order by arrived_at, id` as { id: number; line: string }[] : [];
    // Its message in the Mail chat keeps its buttons: either one ends it.
    await retire(tx, Number(m.id), "again", now, Number(chat.id));
    const shows = [first ? m.live === "alarm" ? line("mailWasItYou", { line: m.line! }) : matter ? await shownIn(d, tx, chat, person, m) : m.line! : line(m.live === "alarm" ? "mailWasItYouStill" : "mailStill", { line: m.line! }), ...same.map((x) => x.line)].join("\n");
    await asks(d, tx, chat, person, m.live === "alarm" ? "mail-alarm" : "mail-open", matter ? "line" : "told", Number(m.id), shows, m.live === "alarm" ? ALARM() : await open(tx, m), false, matter ? same.map((x) => Number(x.id)) : []);
    const later = m.pings.map((x) => new Date(x)).filter((x) => x > now);
    await tx`update mails set pinged = pinged + 1, pings = ${tx.array(first ? later.slice(0, 1).map((x) => x.toISOString()) : [], "timestamptz")} where id = ${id}`;
  });
}

/** A mail as a chat of its person shows it. */
export async function shownIn(d: MailDeps, tx: SQL, chat: ChatRow, person: number, m: MailRow): Promise<string> {
  if (!(await debugOf(tx, person))) return m.line!;
  const box = (await mailbox(tx, Number(m.mailbox)))!, moves = box.approved_at !== null && (await moveOf(tx, box, { ...m, live: null })) !== null;
  return detailed(m, { answer: m.answer, line: m.line!, place: m.place, home: null, moves }, await mattersOf(tx, person), chat.platform, readSettings(d.home.settings).settings.timeZone, d.clock.now());
}

/** Does what its person pressed (ML23 ML55). */
export async function taps(d: MailDeps): Promise<void> {
  const now = d.clock.now();
  for (const q of await d.sql`select * from questions where kind in ('mail-open', 'mail-alarm', 'mail-which', 'mail-all') and state in ('approved', 'chosen', 'withdrawn') and done_at is null order by id` as QuestionRow[]) await d.sql.begin(async (tx) => {
    if (!(await tx`update questions set done_at = ${now} where id = ${q.id} and done_at is null returning id`).length) return;
    if (q.kind === "mail-all" && (q.subject as MailSubject).above) {
      const all = await above(tx, Number(q.id)), done = all.filter((m) => !m.doubted);
      for (const m of done) await endMail(tx, Number(m.id), "done", now);
      const left = await tx`select distinct m.id, m.arrived_at from mails m join questions x on x.kind = 'mail-open' and x.state = 'open' and (x.subject->>'mail')::bigint = m.id where x.chat = ${q.chat} and x.id < ${q.id} and m.live is not null and m.backlog_at is not null order by m.arrived_at desc, m.id desc` as { id: number }[];
      await tx`update questions set subject = subject || ${JSON.stringify({ done: done.length, left: left.map((m) => Number(m.id)) })}::text::jsonb where id = ${q.id}`;
      await drawLeft(d, tx, Number(q.id));
      return;
    }
    if (q.kind === "mail-all") {
      const { batch, grouped = false } = q.subject as MailSubject, at = new Date(batch!);
      const all = await tx`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${q.person} and m.backlog_at = ${at} and m.live = 'read' and m.state = 'told' and m.grouped = ${grouped} order by m.arrived_at desc, m.id desc` as MailRow[];
      for (const m of all) if (!m.doubted) await endMail(tx, Number(m.id), "done", now);
      if (!grouped) return;
      await retireLists(tx, Number(q.person), at, now);
      // What its person called wrong is told by itself now, for them to say where it goes.
      const chat = await mailChat(tx, Number(q.person)), doubted = all.filter((m) => m.doubted);
      if (chat) for (const m of doubted) await asks(d, tx, chat, Number(q.person), "mail-open", "told", Number(m.id), `${await shownIn(d, tx, chat, Number(q.person), m)}\n${line("mailWrongAsk")}`, await open(tx, m), true);
      await tx`update mails set grouped = false, doubted = false where id = any(${tx.array(doubted.map((m) => Number(m.id)), "bigint")})`;
      return;
    }
    const mail = Number((q.subject as MailSubject).mail);
    const [m] = await tx`select * from mails where id = ${mail}` as MailRow[];
    // Its mailbox was removed meanwhile.
    if (!m) return;
    if (q.kind === "mail-which") {
      const matter = (await mattersOf(tx, Number(q.person))).find((c) => c.name.slice(0, 60) === q.answer);
      if (matter) {
        await tellIn(d, tx, Number(q.person), mail, matter);
        await addCase(tx, Number(q.person), m, line("mailCaseMatter", { matter: matter.name }), now);
      } else {
        const chat = m.live !== null && await mailChat(tx, Number(q.person));
        if (chat) await asks(d, tx, chat, Number(q.person), "mail-open", "told", mail, m.line!, await open(tx, m), true);
      }
      return;
    }
    if (q.kind === "mail-alarm" && q.state === "approved") {
      const general = await entryChat(tx, Number(q.person));
      if (general) await post(tx, general, "mailNotMe", "told", [mail], line("mailNotMe"), now, false);
      // It stays open, to be done with once the account is theirs again.
      await tx`update mails set live = 'act', pings = '{}' where id = ${mail}`;
      return;
    }
    await endMail(tx, mail, (q.subject as MailSubject).step ? "skipped" : "done", now);
  });
  for (const { id } of await d.sql`select q.id from questions q where q.kind = 'mail-all' and q.state = 'approved' and exists (select 1 from jsonb_array_elements_text(q.subject->'left') l join mails m on m.id = l::bigint where m.live is null)` as { id: number }[]) await d.sql.begin((tx) => drawLeft(d, tx, Number(id)));
}

/** Gives a mail the matter its person says it belongs to: told in that chat, and where it was told before says so (ML28). A matter with no chat only says where it rests. */
export async function tellIn(d: MailDeps, tx: SQL, person: number, mail: number, matter: Matter): Promise<void> {
  const now = d.clock.now();
  const [m] = await tx`select * from mails where id = ${mail} for update` as MailRow[];
  if (!m?.answer) return;
  await retire(tx, mail, "elsewhere", now);
  const waits = m.live !== null && m.live !== "with";
  const to = matter.chat !== null ? (await tx`select * from chats where id = ${matter.chat}` as ChatRow[])[0]! : waits ? await mailChat(tx, person) : null;
  const place = m.answer.kind === "advert" || m.answer.kind === "junk" || m.place === "newsletters" ? null : matter.folder ? "matter" : m.place === "matter" ? "archive" : null;
  const placed = { ...m, chat: matter.chat, answer: { ...m.answer, chat: matter.chat, matter: matter.id }, ...(place ? { place, place_matter: place === "matter" ? matter.id : null } : {}) } as MailRow;
  const words = to ? await shownIn(d, tx, to, person, placed) : "";
  if (to && waits) await asks(d, tx, to, person, "mail-open", "told", mail, words, await open(tx, m), true);
  else if (to) await asks(d, tx, to, person, "mail-told", "told", mail, words, [], true);
  await tx`update mails set chat = ${matter.chat}, answer = answer || ${JSON.stringify({ chat: matter.chat, matter: matter.id })}::text::jsonb,
             give_at = ${matter.chat !== null && m.live === null ? new Date(now.getTime() + GIVE_MS) : null} where id = ${mail}`;
  // It goes there also when it was put away already: that is its person's own word.
  if (place) await tx`update mails set place = ${place}, place_matter = ${place === "matter" ? matter.id : null}, kept = true, filed_at = null where id = ${mail}`;
}

/** Ends the stay of a mail its person answered elsewhere, and says so in the Mail chat. */
export async function endTold(d: MailDeps, person: number, mail: number): Promise<void> {
  await d.sql.begin(async (tx) => {
    const [m] = await tx`select line from mails where id = ${mail} and live is not null for update` as { line: string }[];
    if (!m) return;
    const mine = await mailChat(tx, person);
    await endMail(tx, mail, "answered", d.clock.now());
    if (mine) await post(tx, mine, "typeMailTold", "told", [mail], line("mailQAnswered", { line: m.line }), d.clock.now());
  });
}

/**
 * Notes on each mail that its line landed, since the post may go with its chat or its history later (ML43). One whose
 * line went with its chat before that is told once more (ML31).
 */
export async function landed(sql: SQL, now: Date): Promise<void> {
  await sql`update mails set reported_at = n.at from (select m.id, min(coalesce(p.delivered_at, q.asked_at)) as at from mails m join mail_posts x on x.mail = m.id and x.kind = 'line' left join posts p on p.id = x.post left join questions q on q.id = x.question
              where m.state in ('told', 'unread') and m.reported_at is null and (p.delivered_at is not null or (q.platform_id is not null and split_part(q.shown, ':', 2) ~ '^[0-9]+$' and split_part(q.shown, ':', 2)::int >= x.version)) group by m.id) n where mails.id = n.id`;
  await sql`update mails m set state = 'judged', listed = false where m.state = 'told' and m.reported_at is null and m.answer is not null and not exists (select 1 from mail_posts x where x.mail = m.id and x.kind = 'line')
              and m.id not in (${SOUNDS_FIRST(sql, now)}) and (m.live is distinct from 'with' or m.item is null or m.item not in (${SOUNDS_FIRST(sql, now)}))`;
  await sql`update mails m set listed = false where m.state = 'unread' and m.reported_at is null and m.listed and not exists (select 1 from mail_posts x where x.mail = m.id and x.kind = 'line')`;
}

/** Lists the mails nobody could read, each once: by who sent them alone, since a subject may hold a code (ML16). */
export async function tellUnread(d: MailDeps, person: number): Promise<void> {
  await d.sql.begin(async (tx) => {
    const mine = await mailChat(tx, person);
    const mails = await tx`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'unread' and not m.listed and m.gone_at is null order by m.arrived_at, m.id for update of m` as MailRow[];
    if (!mine) return;
    const zone = readSettings(d.home.settings).settings.timeZone, debug = await debugOf(tx, person);
    for (const m of mails) {
      const text = debug ? detailed(m, { answer: null, line: "", place: null, home: null, moves: false }, [], mine.platform, zone, d.clock.now()) : line("mailUnread", { address: m.sender || line("mailNoSender"), date: dayWords(new Date(m.arrived_at), zone) });
      await asks(d, tx, mine, person, "mail-open", "line", Number(m.id), text, await open(tx, m), true);
      await tx`update mails set listed = true, live = 'hand', line = ${line("mailUnreadBoard", { address: m.sender || line("mailNoSender") })} where id = ${m.id}`;
    }
  });
}

/** Says in the Mail chat, once for each mail, that mails wait while their reader may not run (ML47). */
export async function waits(d: MailDeps, person: number, why: Said): Promise<void> {
  await d.sql.begin(async (tx) => {
    const mine = await mailChat(tx, person);
    const mails = await tx`select m.id, m.sender from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'new' and not m.waits_told and m.gone_at is null order by m.arrived_at, m.id for update of m` as { id: number; sender: string }[];
    if (!mine || !mails.length) return;
    await post(tx, mine, "mailWaiting", "told", [], line("mailWaiting", { n: mails.length, reason: said(why), senders: listed([...new Set(mails.map((m) => m.sender || line("mailNoSender")))].slice(0, 10)) }), d.clock.now());
    await tx`update mails set waits_told = true where id = any(${tx.array(mails.map((m) => Number(m.id)), "bigint")})`;
  });
}

type Apps = Partial<Record<Platform, ChatApp>>;

/** The 1 pinned message of the Mail chat, edited in place: what is open, the soonest first, and the day's count (ML58). */
export async function drawBoard(d: MailDeps, apps: Apps, person: number): Promise<void> {
  const s = readSettings(d.home.settings).settings, now = d.clock.now();
  const mine = await mailChat(d.sql, person);
  const app = mine && apps[mine.platform];
  if (!mine?.place || !app) return;
  const open = await d.sql`select m.line, m.live, m.answer, m.arrived_at from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.live in ('act', 'alarm', 'hand') and m.gone_at is null` as Pick<MailRow, "line" | "live" | "answer" | "arrived_at">[];
  const due = (m: Pick<MailRow, "answer">): string => m.answer?.by === "now" ? "0" : m.answer?.by ?? "9";
  const today = dayIn(now, s.timeZone);
  const [{ unseen }] = await d.sql`select count(*)::int as unseen from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.live = 'read' and m.gone_at is null` as [{ unseen: number }];
  const [n] = await d.sql`select count(*)::int as came, count(m.reported_at)::int as told, max(b.looked_at) as looked from mailboxes b left join mails m on m.mailbox = b.id and m.state not in ('old', 'own') and m.backlog_at is null and to_char(m.found_at at time zone ${s.timeZone}, 'YYYY-MM-DD') = ${today} where b.person = ${person}` as { came: number; told: number; looked: Date | null }[];
  if (!n?.looked) return;
  const rows = open.sort((a, b) => due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0).map((m) => {
    const by = m.answer?.by, text = m.line!.slice(0, 80) + (m.line!.length > 80 ? "..." : "");
    return by === "now" ? line("mailBoardNow", { line: text }) : by ? line("mailBoardBy", { day: dayWords(new Date(by), "UTC"), line: text }) : line("mailBoardOpen", { line: text });
  });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: s.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(n.looked));
  const shown = rows.slice(0, 15);
  const text = [line("mailBoard", { n: rows.length }), ...shown, ...(rows.length > shown.length ? [line("mailBoardMore", { n: rows.length - shown.length })] : []), ...(unseen ? [line("mailBoardUnseen", { n: unseen })] : []), line("mailBoardToday", { came: n.came, told: n.told, time: clock })].join("\n");
  const [p] = await d.sql`select board, board_text from mail_people where person = ${person}` as { board: string | null; board_text: string | null }[];
  // Kept with its chat: another Mail chat gets its own.
  const at = p?.board?.startsWith(`${mine.id}:`) ? p.board.slice(p.board.indexOf(":") + 1) : null;
  if (at && p?.board_text === text) return;
  let r = at ? await app.edit(mine.place, at, text, {}) : null;
  if (!r || (!r.ok && r.gone)) { r = await app.post(mine.place, text, { silent: true }); if (r.ok) await app.pin?.(mine.place, r.id); }
  if (r.ok) await d.sql`update mail_people set board = ${`${mine.id}:${r.id}`}, board_text = ${text} where person = ${person}`;
}

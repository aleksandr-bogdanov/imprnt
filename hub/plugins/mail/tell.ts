import type { SQL } from "bun";
import { LIMITS, ask, entryChat, inQuiet, line, listed, readSettings, registerKind, said, tellAgent, type ChatApp, type ChatRow, type Choice, type KindDeps, type Line, type LineKey, type Platform, type QuestionRow, type Said, type Subject } from "imprnt-hub/plugin";
import { LOOK_MS, mailbox, mailboxes, type Mailbox, type MailDeps, type MailRow } from "./boxes.ts";
import { debugOf, detailed, titleOf } from "./debug.ts";
import { moveOf, relabel } from "./file.ts";
import { GIVE_MS } from "./give.ts";
import { mailChat } from "./reader.ts";
import { sendsFrom } from "./send.ts";
import { dayIn, dayWords, placeOf, shortDay, type Place } from "./rules.ts";
import { needsLine, stepOf, todoLine } from "./judge.ts";
import { filingOf, listOf, matterOf, mattersOf, placeWords, type Kind, type Matter } from "./takes.ts";
import { addCase } from "./words.ts";

// Where a mail is told, how loudly, and how its stay ends (ML20 to ML25). Every mail has 1 home chat, its matter's or
// else the Mail chat, where it has its line, with no sound, and its buttons while it is open. A sound is made only by
// `pings`, on the days the rules gave. All of it is stored first, so nothing is told twice whatever stops in between.

type Apps = Partial<Record<Platform, ChatApp>>;
export type How = "done" | "left" | "notLeft" | "kept" | "answered" | "moved" | "closed" | "replaced" | "again" | "elsewhere" | "spam" | "skipped";

/** What a question about mail holds: its mail, and once it is over, how that came. */
type MailSubject = Subject & { mail?: number; ended?: How; /** The chat it was moved to. */ to?: string; /** What it waits for its person to say or do. */ step?: string; /** Under the newest mail of its chat: how many the 1 press for all ends. */ all?: number; /** After that press: how many it ended, and the mails that stayed. */ done?: number; left?: number[]; /** Its message says that the buttons above are still to go. */ slow?: boolean; /** The adverts it ended whose lists can be left, and how each that was tried came out. */ lists?: List[]; tried?: { name: string; ok: boolean }[] };
interface List { mail: number; name: string }
const ENDED: Record<How, LineKey> = {
  done: "mailQDone", left: "mailQLeft", notLeft: "mailQNotLeft", kept: "mailQKept", answered: "mailQAnswered", moved: "mailQMoved", closed: "mailQClosed", replaced: "mailQReplaced", spam: "mailQSpam", again: "mailQAgain", elsewhere: "mailQElsewhere", skipped: "mailQSkipped",
};
export const settled = (q: Pick<QuestionRow, "kind" | "state" | "subject" | "shows">): Line | null => {
  const s = q.subject as MailSubject | null, key = s?.ended ? ENDED[s.ended] : q.kind === "mail-open" && q.state === "approved" ? s?.step ? "mailQSkipped" : "mailQDone" : null;
  // Its first line says what is to do, which only one that was skipped still is.
  let shows = s?.step ? [...(key === "mailQSkipped" ? [s.step] : []), ...q.shows.split("\n").slice(1)].join("\n") : q.shows;
  const drop: LineKey[] = key === "mailQMoved" ? ["mailDebugGoes", "mailDebugStays", "mailDebugReads"] : key === "mailQElsewhere" ? ["mailDebugReads"] : [];
  for (const fact of drop) shows = shows.replace(new RegExp(`\\n(?:-# \\*\\*)?${line(fact)}:.*`), "");
  return key === "mailQElsewhere" ? line(key, { line: shows, chat: s?.to ?? "" }) : key ? line(key as "mailQDone", { line: shows }) : null;
};
// The mail loop acts on each press: it alone knows the mailbox. So a kind here runs nothing itself.
const own = { ownTool: true as const, stays: true as const, async run() {}, pendingStates: ["chosen", "withdrawn"] as QuestionRow["state"][] };
registerKind("mail-open", { ...own, small: true, look: pressed, settled });
// What the 1 press for all came to (ML70): it asks nothing.
registerKind("mail-all", { ...own, tells: true, look: pressed, settled: (q) => q.state === "open" ? null : q.shows as Line });
// It asks nothing: a mail told with the one it waits with.
registerKind("mail-told", { ...own, small: true, look: pressed, settled });

/** What a look at a mail's message does: its text, an answer, or leaving its sender's list. Nothing of it is decided. */
async function pressed(deps: KindDeps, row: QuestionRow, index: number, words?: string): Promise<void> {
  const subject = row.subject as MailSubject, label = row.buttons[index]?.label, mail = row.kind === "mail-all" ? subject.lists?.[index]?.mail : subject.mail;
  if (label && row.buttons[index]!.menu) return await toChat(deps.main!, row, mail!, label);
  if (label === line("buttonMailNot") || label === line("buttonMailNotMarked")) return await notThis(deps.sql, row);
  if (label && subject.all && label === line("buttonMailAll", { n: subject.all })) return await endAbove(deps.main! as MailDeps, row);
  if (label === line("buttonMailReply")) return await toAgent(deps.main!, row);
  if (label === line("buttonMailTell")) return words?.trim() ? await toAgent(deps.main!, row, words.trim()) : undefined;
  const action = label === line("buttonMailShow") ? "show" : row.kind === "mail-all" || label === line("buttonMailLeave") ? "leave" : label === line("buttonMailSpam") ? "spam" : null;
  // Done by the loop, which alone reaches the mailbox (ML59 ML62 ML67).
  if (action && mail) await deps.sql`insert into mail_requests (person, chat, asked, asked_at) values (${row.person}, ${row.chat}, ${{ action, mail, question: Number(row.id) }}, ${deps.clock.now()})`;
}

/** Another chat was picked in the menu under a mail: it goes there, and the reader hears of it as a case (ML32). */
async function toChat(d: Omit<MailDeps, "id">, q: QuestionRow, mail: number, name: string): Promise<void> {
  await d.sql.begin(async (tx) => {
    if (!(await tx`select 1 from questions where id = ${q.id} and state = 'open' for update`).length) return;
    const [m] = await tx`select * from mails where id = ${mail}` as MailRow[], matter = m && (await mattersOf(tx, Number(q.person), Number(m.mailbox))).find((c) => inMenu(c) === name);
    const row = m && !matter ? (await listOf(tx, Number(m.mailbox))).find((l) => l.kind !== null && l.folder === name) : undefined;
    if (row) return await toFolder(d as MailDeps, tx, q, m!, row.kind!, row.folder);
    if (!matter) return;
    await tellIn(d as MailDeps, tx, Number(q.person), mail, matter);
    await addCase(tx, Number(q.person), m, line("mailCaseMatter", { matter: matter.name }), d.clock.now());
  });
}

const KIND_CASES = { newsletters: "mailCaseNewsletters", receipts: "mailCaseReceipts", seen: "mailCaseSeen" } as const satisfies Record<Kind, LineKey>;
/** A folder for mail of no chat was picked: it goes there once its person is done with it, and belongs to no chat. In the Mail chat its message stays where it is and says so (ML32). */
async function toFolder(d: MailDeps, tx: SQL, q: QuestionRow, m: MailRow, kind: Kind, folder: string): Promise<void> {
  const mail = Number(m.id), person = Number(q.person), box = (await mailbox(tx, Number(m.mailbox)))!;
  const [now] = await tx`update mails set place = ${kind}, place_matter = null, place_folder = null, kept = true, filed_at = null, tried_at = null where id = ${mail} returning *` as MailRow[];
  if (m.live !== null && Number((await mailChat(tx, person))?.id) === Number(q.chat)) {
    await tx`update mails set chat = null, answer = answer || '{"chat": null, "matter": null}'::jsonb where id = ${mail}`;
    const stays = await staysIn(tx, box, now!);
    for (const from of ["mailDebugGoes", "mailDebugStays"] as const) await relabel(tx, mail, from, stays === null ? "mailDebugGoes" : "mailDebugStays", stays ?? folder, true);
    // The same choices in the same order, so a press on the message as it was still means the same.
    const menu = box.approved_at === null ? folder : line("menuMailMoves", { folder });
    await tx`update questions set buttons = ${JSON.stringify(q.buttons.map((b) => b.menu ? { ...b, menu } : b))}::text::jsonb, version = version + 1 where id = ${q.id}`;
  } else await tellIn(d, tx, person, mail, { id: null, chat: null, name: folder, about: "", takes: "", folder: null });
  await addCase(tx, person, m, line(KIND_CASES[kind]), d.clock.now());
}

/** Leave out was pressed: the 1 press for all leaves this mail out, or, pressed again, does not (ML70). */
async function notThis(sql: SQL, q: QuestionRow): Promise<void> {
  await sql.begin(async (tx) => {
    const [m] = await tx`update mails set doubted = not doubted where id = ${(q.subject as MailSubject).mail!} and live = 'read' and exists (select 1 from questions where id = ${q.id} and state = 'open') returning doubted` as { doubted: boolean }[];
    if (!m) return;
    const buttons = q.buttons.map((b) => b.label === line("buttonMailNot") || b.label === line("buttonMailNotMarked") ? { ...b, label: line(m.doubted ? "buttonMailNotMarked" : "buttonMailNot") } : b);
    await tx`update questions set buttons = ${JSON.stringify(buttons)}::text::jsonb, version = version + 1 where id = ${q.id}`;
  });
}

/** The buttons of a mail that waits for its person. One that only waits to be seen can be left out of the 1 press for all (ML70). Reply only where the Hub can send (ML66), Spam only under junk, where the host has a folder for it (ML62). */
async function open(tx: SQL, m: MailRow): Promise<Choice[]> {
  const box = (await mailbox(tx, Number(m.mailbox)))!, a = m.answer;
  // What waits for a word or a deed of its person has the same buttons whatever that is.
  if (stepOf(m) !== null) return [a?.needs === "reply" && sendsFrom(box.host) ? { label: line("buttonMailReply"), role: "look" } : { label: line("buttonMailTell"), role: "look", box: true }, { label: line("buttonMailSkip"), role: "approve" }];
  const look = (key: "buttonMailNot" | "buttonMailNotMarked" | "buttonMailLeave" | "buttonMailSpam"): Choice => ({ label: line(key), role: "look" });
  return [
    { label: line("buttonMailDone"), role: "approve" }, ...(await leaves(tx, box.person, m) ? [look("buttonMailLeave")] : []),
    ...(m.live === "read" ? [look(m.doubted ? "buttonMailNotMarked" : "buttonMailNot")] : []),
    ...(a?.kind === "junk" && (await tx`select 1 from mail_folders where mailbox = ${box.id} and role = 'spam'`).length ? [look("buttonMailSpam")] : []),
  ];
}

/** A matter as the menu under a mail names it: its chat, or its folder when it has none. */
const inMenu = (m: Matter): string => `${m.chat === null ? "" : "#"}${m.name}`.slice(0, LIMITS.discord.label);
/** Where else a mail may belong, as a menu: the chats from A to Z and then the folders for mail of no chat, where those the person said nothing about are the first left out (ML32), on the platform that has menus; elsewhere its person says it in words. */
async function chatsMenu(tx: SQL, person: number, chat: ChatRow, mail: number): Promise<Choice[]> {
  if (chat.platform !== "discord") return [];
  const [{ mailbox }] = await tx`select mailbox from mails where id = ${mail}` as [{ mailbox: number }];
  const kinds = (await listOf(tx, Number(mailbox))).filter((l) => l.kind !== null).map((l) => l.folder);
  const matters = (await mattersOf(tx, person, Number(mailbox))).filter((c) => c.chat !== Number(chat.id)).sort((a, b) => Number(a.id === null) - Number(b.id === null)).slice(0, 25 - kinds.length).sort((a, b) => a.name.localeCompare(b.name)).map(inMenu);
  return [...new Set([...matters, ...kinds])].map((label) => ({ label, role: "look", menu: line("menuMailChat") }));
}

/** Reply was pressed, or something said in the box: the chat's agent gets it as its person's own message, which answers the mail's. A Reply comes once while one for that mail still waits for its answer (ML66 ML71). */
async function toAgent(d: Omit<MailDeps, "id">, q: QuestionRow, words?: string): Promise<void> {
  const mail = (q.subject as MailSubject).mail!, from = `mail-${words ? "tell" : "reply"}-${mail}-`;
  await d.sql.begin(async (tx) => {
    if (!(await tx`select 1 from questions where id = ${q.id} and state = 'open' for update`).length) return;
    if (!words && (await tx`select 1 from messages where chat = ${q.chat} and starts_with(platform_id, ${from}) and answer is null and outcome is null`).length) return;
    const [chat] = await tx`select * from chats where id = ${q.chat}` as ChatRow[];
    await tellAgent(d, tx, chat!, { key: from, text: words ?? line("mailReplyWanted", { mail }), person: Number(q.person), replyTo: q.platform_id });
  });
}

const kindDeps = (d: MailDeps, sql: SQL) => ({ sql, settingsFile: d.home.settings, clock: d.clock });

/** Posts words about mails in a chat and ties each mail to them. */
export async function post(tx: SQL, chat: ChatRow, kind: LineKey, as: "line" | "told" | "log", mails: number[], text: string, at: Date): Promise<void> {
  const [row] = await tx`insert into posts (chat, kind, plugin, text, stored_at, next_try_at) values (${chat.id}, ${kind}, 'mail', ${text.slice(0, LIMITS[chat.platform].text)}, ${at}, ${at}) returning id` as { id: number }[];
  for (const m of mails) await tx`insert into mail_posts (mail, post, kind) values (${m}, ${row!.id}, ${as})`;
}

/** Asks about a mail with its buttons, in place of what was asked about it before. */
async function asks(d: MailDeps, tx: SQL, chat: ChatRow, person: number, kind: "mail-open" | "mail-told", as: "line" | "told", mail: number, shows: string, own: Choice[], with_: number[] = []): Promise<void> {
  const most = LIMITS[chat.platform].text - 300, buttons: Choice[] = [...own, { label: line("buttonMailShow"), role: "look" }, ...await chatsMenu(tx, person, chat, mail)];
  const now = d.clock.now(), [m] = kind === "mail-open" ? await tx`select answer from mails where id = ${mail}` as Pick<MailRow, "answer">[] : [], step = m ? stepOf(m) : null;
  if (step !== null) {
    const todo = todoLine(m!, chat.platform, now);
    if (!shows.startsWith(todo)) shows = `${todo}\n${m!.answer ? shows.replace(` ${needsLine(m!.answer, now)}`, "") : shows}`;
  }
  const id = await ask(kindDeps(d, tx), { chat: chat.id, person, kind, shows: shows.slice(0, most), buttons }, now);
  // Its own buttons are all it has: Withdraw means nothing for a mail.
  await tx`update questions set subject = ${{ what: line("mailWhat"), mail, ...(step === null ? {} : { step }) } satisfies MailSubject}, buttons = ${JSON.stringify(buttons)}::text::jsonb where id = ${id}`;
  for (const m of [mail, ...with_]) await tx`insert into mail_posts (mail, question, version, kind) values (${m}, ${id}, 1, ${as})`;
}

/** Takes the buttons off what was asked about a mail, in 1 chat or in all, with how it ended. */
export async function retire(tx: SQL, mail: number, how: How, at: Date, chat: number | null = null, to: string | null = null): Promise<void> {
  await tx`update questions set state = 'expired', decided_at = ${at}, done_at = ${at}, subject = subject || ${JSON.stringify({ ended: how, ...(to ? { to } : {}) })}::text::jsonb, version = version + 1
           where state = 'open' and kind in ('mail-open', 'mail-told') and (subject->>'mail')::bigint = ${mail} and (${chat}::bigint is null or chat = ${chat})`;
}

/** Takes back all that was said about mails that are told afresh (ML65). */
export async function takeBack(tx: SQL, person: number, mails: number[]): Promise<void> {
  const ids = tx.array(mails, "bigint");
  const posts = (await tx`select x.post from mail_posts x where x.post is not null group by x.post having bool_and(x.mail = any(${ids}))` as { post: number }[]).map((p) => Number(p.post));
  await tx`with gone as (delete from posts where id = any(${tx.array(posts, "bigint")}) returning chat, platform_id) insert into mail_gone (chat, message) select chat, platform_id from gone where platform_id is not null`;
  await tx`with gone as (delete from questions where person = ${person} and kind like 'mail-%' and kind <> 'mail-draft' and (subject->>'mail')::bigint = any(${ids}) returning chat, platform_id) insert into mail_gone (chat, message) select chat, platform_id from gone where platform_id is not null`;
}

/** Takes the messages of mails that are told afresh off their platform, a few at a time. One the platform keeps is given up. */
export async function takeAway(d: MailDeps, apps: Apps): Promise<void> {
  for (const m of await d.sql`select g.id, g.message, c.platform, c.place from mail_gone g join chats c on c.id = g.chat order by g.id limit 50` as { id: number; message: string; platform: Platform; place: string | null }[]) {
    const did = m.place && apps[m.platform] ? await apps[m.platform]!.remove(m.place, m.message) : "refused";
    // Held back by the platform, or it did not answer: gone on with at the next round.
    if (did !== "done" && did !== "refused") return;
    await d.sql`delete from mail_gone where id = ${m.id}`;
  }
}

/** Has a mail's messages say that its chat's agent read it, once the agent answered the message that gave it (ML64). */
export async function readNoted(sql: SQL): Promise<void> {
  for (const m of await sql`select m.id, c.name, g.answered_at is not null as read from mails m join messages g on g.id = m.given_in join chats c on c.id = g.chat where g.answered_at is not null or g.outcome is not null` as { id: number; name: string; read: boolean }[]) {
    if (m.read) await relabel(sql, Number(m.id), "mailDebugReads", "mailDebugRead", `#${m.name}`);
    await sql`update mails set given_in = null where id = ${m.id}`;
  }
}

/** Ends a mail's stay, with that of each mail that stays for it. */
export async function endMail(tx: SQL, mail: number, how: How, at: Date): Promise<void> {
  const ended = await tx`update mails set live = null, pings = '{}', ended = ${how}, ended_at = ${at}, tried_at = null, kept = kept or ${how === "kept"}, filed_at = null, read_set = false,
               give_at = case when ${["done", "left", "notLeft", "kept", "answered", "skipped"].includes(how)} and answer->>'chat' is not null then ${new Date(at.getTime() + GIVE_MS)}::timestamptz end,
               state = case when state = 'unread' then 'told' else state end, place = coalesce(place, 'seen') where (id = ${mail} or (item = ${mail} and live = 'with')) and live is not null returning id` as { id: number }[];
  // Kept is its person's own word, and beats every test of where it rests.
  if (how === "kept") await tx`update mails m set place = case when l.id is not null then 'matter' else 'seen' end, place_matter = l.matter
                                 from mails x left join mail_matters t on t.chat = x.chat or (x.chat is null and t.id = (x.answer->>'matter')::bigint) left join mail_lists l on l.matter = t.id and l.mailbox = x.mailbox where m.id = ${mail} and x.id = m.id`;
  await retire(tx, mail, how, at);
  for (const { id } of ended) if (Number(id) !== mail) await retire(tx, Number(id), how, at);
}

/** The mails that only wait to be seen and that nobody left out, each with its message in its chat: those the 1 press for all is for (ML70). */
const WAITING = (tx: SQL) => tx`from mails m join questions x on x.kind = 'mail-open' and x.state = 'open' and (x.subject->>'mail')::bigint = m.id where m.live = 'read' and not m.doubted`;

/** Keeps the 1 press for all under the newest such mail of each of a person's chats, with their number, and under no other (ML70). 1 mail alone has its own Done. */
export async function carryAll(tx: SQL, person: number): Promise<void> {
  const rows = await tx`select x.id, x.version, x.buttons, x.subject, w.n from questions x left join (select x.chat, max(x.id) as id, count(*)::int as n ${WAITING(tx)} and x.person = ${person} group by x.chat having count(*) > 1) w on w.id = x.id
                        where x.person = ${person} and x.kind = 'mail-open' and x.state = 'open' and (w.id is not null or x.subject->>'all' is not null) order by x.id` as (Pick<QuestionRow, "id" | "version" | "buttons"> & { subject: MailSubject; n: number | null })[];
  for (const { id, version, buttons: had, subject, n } of rows) {
    const is = (k: number | null | undefined) => (b: Choice) => !!k && b.label === line("buttonMailAll", { n: k });
    if (n ? subject.all === n && had.some(is(n)) : false) continue;
    const { all, ...rest } = subject;
    // Last in the row of buttons, so a press on any other still means the same.
    const buttons = [...had.filter((b) => !is(all)(b)), ...(n ? [{ label: line("buttonMailAll", { n }), role: "look" } satisfies Choice] : [])];
    await tx`update questions set subject = ${n ? { ...rest, all: n } : rest}, buttons = ${JSON.stringify(buttons)}::text::jsonb, version = version + 1 where id = ${id} and version = ${version} and state = 'open'`;
  }
}

/** The most lists a press for all offers to leave: 2 rows of buttons on Discord. */
const MOST_LISTS = 10;

/** Mark all done was pressed: ends every mail that only waits to be seen, up to the one it stands under, and says what is left (ML70). */
async function endAbove(d: MailDeps, q: QuestionRow): Promise<void> {
  const now = d.clock.now(), person = Number(q.person);
  await d.sql.begin(async (tx) => {
    if (!(await tx`select 1 from questions where id = ${q.id} and state = 'open' for update`).length) return;
    const all = await tx`select m.* ${WAITING(tx)} and x.chat = ${q.chat} and x.id <= ${q.id} order by x.id` as MailRow[];
    if (!all.length) return;
    const lists: List[] = [];
    for (const m of all) {
      const name = m.sender_name.trim() || m.sender;
      if (lists.length < MOST_LISTS && !lists.some((l) => l.name === name) && await leaves(tx, person, m)) lists.push({ mail: Number(m.id), name });
      await endMail(tx, Number(m.id), "done", now);
    }
    const left = await tx`select distinct m.id from mails m join questions x on x.kind = 'mail-open' and x.state = 'open' and (x.subject->>'mail')::bigint = m.id where x.chat = ${q.chat} and m.live is not null` as { id: number }[];
    const id = await ask(kindDeps(d, tx), { chat: q.chat, person, kind: "mail-all", shows: line("mailChatDone", { n: all.length }), buttons: [] }, now);
    await tx`update questions set subject = ${{ what: line("mailWhat"), done: all.length, left: left.map((m) => Number(m.id)), lists } satisfies MailSubject} where id = ${id}`;
    await drawLeft(d, tx, id);
  });
}

/** Notes under a press for all how leaving a list came out: one that was left has its button no more (ML59). */
export async function listTried(d: MailDeps, tx: SQL, question: number, mail: number, ok: boolean): Promise<void> {
  const [q] = await tx`select subject from questions where id = ${question} and kind = 'mail-all' for update` as { subject: MailSubject }[], l = q?.subject.lists?.find((x) => x.mail === mail);
  if (!l) return;
  await tx`update questions set subject = ${{ ...q!.subject, lists: q!.subject.lists!.filter((x) => !ok || x !== l), tried: [...(q!.subject.tried ?? []).filter((t) => t.name !== l.name), { name: l.name, ok }] }} where id = ${question}`;
  await drawLeft(d, tx, question);
}

/** The most mails that the press for all lists as still to do. */
const MOST_LEFT = 10;

/** How many old messages a platform lets the Hub edit in 1 minute: Discord takes about 1 in 6 seconds. */
const EDITS_A_MINUTE = 10;
/** The messages of a chat's mails that still show the buttons they had. */
const stale = (tx: SQL) => tx`select count(*)::int from questions x where x.chat = q.chat and x.id < q.id and x.kind = 'mail-open' and x.state <> 'open' and x.platform_id is not null and x.shown is distinct from x.state || ':' || x.version`;

/** Says under the press for all in a chat how many are done, and names what is still to do there, each leading to its message (ML70). */
async function drawLeft(d: MailDeps, tx: SQL, question: number): Promise<void> {
  const [q] = await tx`select q.subject, c.platform, c.server, c.place, (${stale(tx)}) as stale from questions q join chats c on c.id = q.chat where q.id = ${question} for update of q` as { subject: MailSubject; platform: Platform; server: string | null; place: string; stale: number }[];
  const ids = q!.subject.left!, zone = readSettings(d.home.settings).settings.timeZone;
  const open = await tx`select m.*, (select x.platform_id from questions x where x.kind = 'mail-open' and x.state = 'open' and (x.subject->>'mail')::bigint = m.id and x.chat = (select chat from questions where id = ${question}) order by x.id desc limit 1) as message
                        from mails m where m.id = any(${tx.array(ids, "bigint")}) and m.live is not null order by m.arrived_at desc, m.id desc` as (MailRow & { message: string | null })[];
  const rows = open.slice(0, MOST_LEFT).map((m) => {
    const what = (stepOf(m) ?? m.line!).slice(0, 80).replace(/[[\]]/g, "");
    return line("mailLeftOne", { what: q!.platform === "discord" && q!.server && m.message ? `[${what}](https://discord.com/channels/${q!.server}/${q!.place}/${m.message})` : what, day: shortDay(new Date(m.arrived_at), zone, d.clock.now()) });
  });
  const n = q!.subject.done! + ids.length - open.length, more = open.length - rows.length;
  // Said while those edits take longer than a minute, since a button still there reads as a mail that is not done.
  const slow = q!.stale > EDITS_A_MINUTE;
  const shows = [line(open.length ? "mailChatDone" : "mailChatOver", { n }), ...(slow ? [line("mailChatSlow", { minutes: Math.ceil(q!.stale / EDITS_A_MINUTE) })] : []),
    ...(open.length ? [line("mailChatLeft", { left: open.length }), ...rows, ...(more ? [line("mailBoardMore", { n: more })] : [])] : []),
    ...(q!.subject.tried ?? []).map((t) => line(t.ok ? "mailLeft" : "mailNotLeft", { sender: t.name }))].join("\n");
  const buttons = (q!.subject.lists ?? []).map((l): Choice => ({ label: line("buttonMailLeaveOne", { sender: l.name }).slice(0, LIMITS.discord.label), role: "look" }));
  await tx`update questions set shows = ${shows}, buttons = ${JSON.stringify(buttons)}::text::jsonb, subject = ${{ ...q!.subject, done: n, slow, left: open.map((m) => Number(m.id)) }}, version = version + 1 where id = ${question}`;
}

/** Has an open mail that a later one settled or replaced wait with that one, whose Done is for both (ML22). */
export async function joinMail(tx: SQL, mail: number, into: number, how: "closed" | "replaced", at: Date): Promise<void> {
  await tx`update mails set live = 'with', item = ${into}, pings = '{}' where (id = ${mail} or (item = ${mail} and live = 'with')) and live is not null`;
  await retire(tx, mail, how, at);
}

/** Whether 1 press can leave an advert's list: its sender never sent anything that mattered (ML59). */
async function leaves(tx: SQL, person: number, m: MailRow): Promise<boolean> {
  if (m.answer?.asks !== "nothing" || m.answer.kind !== "advert" || !m.leaves || m.proof !== "proven" || m.answer.sure !== "yes") return false;
  const [no] = await tx`select 1 from mails x join mailboxes b on b.id = x.mailbox where b.person = ${person} and lower(x.sender) = ${m.sender.toLowerCase()} and x.answer->>'asks' <> 'nothing'
                        union all select 1 from mail_left where person = ${person} and sender = ${m.sender.toLowerCase()} limit 1`;
  return !no;
}

/** The most a sound for a mail of today may still be away: one held until the morning. */
const SOON_MS = 86_400_000;
/** The mails of a matter's chat whose first message there comes with its sound. */
const SOUNDS_FIRST = (sql: SQL, now: Date) => sql`select s.id from mails s where s.state = 'told' and s.live in ('act', 'read') and s.chat is not null and s.pinged = 0 and s.pings[1] <= ${new Date(now.getTime() + SOON_MS)}`;

/** Tells every mail that was read, all of a look together (ML21), but what a large batch files with no message (ML68). False when there is none, or no Mail chat to tell it in. */
export async function tellAll(d: MailDeps, person: number): Promise<boolean> {
  const s = readSettings(d.home.settings).settings;
  return await d.sql.begin(async (tx) => {
    const mine = await mailChat(tx, person);
    if (!mine) return false;
    const mails = (await tx`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'judged' order by m.backlog_rank nulls first, m.arrived_at, m.id for update of m` as MailRow[]).map((m) => ({ ...m, id: Number(m.id), item: m.item === null ? null : Number(m.item) }));
    if (!mails.length) return false;
    const at = d.clock.now();
    const matters = await mattersOf(tx, person, null);
    const debug = await debugOf(tx, person), boxes = await mailboxes(tx, person), stays = new Map<number, string | null>();
    const filings = new Map(await Promise.all(boxes.map(async (b) => [b.id, await filingOf(tx, b)] as const)));
    if (debug) for (const m of mails) stays.set(m.id, await staysIn(tx, boxes.find((b) => b.id === Number(m.mailbox))!, m));
    // What a chat shows of a mail. A sound in General has its line alone.
    const shown = (m: MailRow, home: string | null = null): string => debug ? detailed(m, { answer: m.answer, line: m.line!, goes: placeWords(filings.get(Number(m.mailbox))!, m), home, stays: stays.get(m.id) ?? null }, matters, mine.platform, s.timeZone, at) : m.line!;
    const sounds = (m: MailRow): boolean => m.pings.some((p) => dayIn(new Date(p), s.timeZone) <= dayIn(at, s.timeZone));
    const homes = new Map<number, string>();
    for (const m of mails) {
      const c = matters.find((x) => x.chat !== null && x.chat === m.answer!.chat);
      if (c && (await tx`select 1 from chats where id = ${c.chat} and state = 'open' and gone_at is null for share`).length) homes.set(m.id, c.name);
    }
    for (const m of mails) {
      const a = m.answer!;
      const chat = homes.has(m.id) ? (await tx`select * from chats where id = ${a.chat}` as ChatRow[])[0]! : null;
      // Told inside the message of the mail it adds to, when both came with this look.
      const lead = m.item !== null && a.effect === "adds" ? mails.find((x) => x.id === m.item) : undefined;
      const waits = m.live !== null && m.live !== "with";
      // One that waits by itself has a message and a Done of its own, whatever it adds to.
      const same = mails.filter((x) => x.item === m.id && x.answer!.effect === "adds" && x.live === "with");
      const words = [shown(m), ...same.map((x) => x.line!)].join("\n");
      const loud = sounds(m);
      const home = lead && sounds(lead) && m.live !== "with" ? undefined : homes.get(lead?.id ?? m.id);
      if (chat && (!lead || waits)) {
        // What its person is reminded of with this look is asked then, and not before it.
        if (waits && !loud) await asks(d, tx, chat, person, "mail-open", "line", m.id, words, await open(tx, m), same.map((x) => x.id));
        else if (!loud) await asks(d, tx, chat, person, "mail-told", "line", m.id, words, [], same.map((x) => x.id));
      }
      // A sound tells what waits with its mail, and no other that adds to it.
      if (home) {
        // Told at home. Here is only a copy, for debug information, with no button, and none of a large batch.
        if (debug && !m.grouped) await post(tx, mine, "typeMailLine", "log", [m.id], shown(m, home), at);
      }
      else if (waits) await asks(d, tx, mine, person, "mail-open", "line", m.id, shown(m), await open(tx, m));
      // Each has a message of its own, so a reply to it is about that mail.
      else await asks(d, tx, mine, person, "mail-told", "line", m.id, shown(m), []);
    }
    await tx`update mails set state = 'told', listed = true, grouped = false where id = any(${tx.array(mails.map((m) => m.id), "bigint")})`;
    await carryAll(tx, person);
    return true;
  });
}

/** Makes the sounds that are due (ML23), but not in quiet hours: the first one, and one more while its mail is still open. */
export async function ping(d: MailDeps, person: number): Promise<void> {
  const s = readSettings(d.home.settings).settings, now = d.clock.now();
  const [p] = await d.sql`select quiet from people where id = ${person}` as { quiet: string | null }[];
  if (!p || inQuiet(p.quiet, now, s.timeZone)) return;
  const every = LOOK_MS;
  // Not before the look after its own is read too, since the next mail may settle it (ML21).
  // A mailbox out of reach or a reader that waits holds a sound back for 1 look at most.
  const due = await d.sql`select m.id from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and b.state = 'on' and m.state = 'told' and m.live in ('act', 'read') and m.gone_at is null and m.pings[1] <= ${now}
                            and (m.pings[1] <= ${new Date(now.getTime() - every)} or (b.looked_at > m.pings[1] - ${every} * interval '1 millisecond'
                              and not exists (select 1 from mails x join mailboxes y on y.id = x.mailbox where y.person = ${person} and x.state in ('new', 'judged') and x.gone_at is null))) order by m.arrived_at, m.id` as { id: number }[];
  for (const { id } of due) await d.sql.begin(async (tx) => {
    const [m] = await tx`select * from mails where id = ${id} and live is not null and pings[1] <= ${now} for update` as MailRow[];
    const general = await entryChat(tx, person);
    if (!m) return;
    const matter = !m.answer!.chat ? undefined : (await mattersOf(tx, person, null)).find((c) => c.chat === m.answer!.chat);
    const chat = matter ? (await tx`select * from chats where id = ${matter.chat}` as ChatRow[])[0]! : general;
    if (!chat) return;
    const first = m.pinged === 0;
    const same = first ? await tx`select id, line from mails where item = ${m.id} and live = 'with' order by arrived_at, id` as { id: number; line: string }[] : [];
    // Its message in the Mail chat keeps its buttons: either one ends it.
    await retire(tx, Number(m.id), "again", now, Number(chat.id));
    const shows = [first ? matter ? await shownIn(d, tx, chat, person, m) : m.line! : line("mailStill", { line: m.line! }), ...same.map((x) => x.line)].join("\n");
    await asks(d, tx, chat, person, "mail-open", matter ? "line" : "told", Number(m.id), shows, await open(tx, m), matter ? same.map((x) => Number(x.id)) : []);
    const later = m.pings.map((x) => new Date(x)).filter((x) => x > now);
    await tx`update mails set pinged = pinged + 1, pings = ${tx.array(first ? later.slice(0, 1).map((x) => x.toISOString()) : [], "timestamptz")} where id = ${id}`;
  });
}

/** The folder a mail stays in when the Hub will not move it; null when it will. */
async function staysIn(tx: SQL, box: Mailbox, m: MailRow): Promise<string | null> {
  if (box.approved_at !== null && await moveOf(tx, box, { ...m, live: null })) return null;
  const [f] = await tx`select f.name, f.role from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${m.id} order by f.role is distinct from 'inbox', f.role is not null limit 1` as { name: string; role: string | null }[];
  return !f || f.role === "inbox" ? line("mailPlaceInbox") : f.name;
}

/** A mail as a chat of its person shows it. */
export async function shownIn(d: MailDeps, tx: SQL, chat: ChatRow, person: number, m: MailRow): Promise<string> {
  if (!(await debugOf(tx, person))) return m.line!;
  const box = (await mailbox(tx, Number(m.mailbox)))!, stays = await staysIn(tx, box, m);
  return detailed(m, { answer: m.answer, line: m.line!, goes: placeWords(await filingOf(tx, box), m), home: null, stays }, await mattersOf(tx, person, box.id), chat.platform, readSettings(d.home.settings).settings.timeZone, d.clock.now());
}

/** Has the mails that still wait in a mailbox follow its list once that changed (ML75), all but those their person gave a place themselves, and their messages say where they go now. */
export async function resort(tx: SQL, box: Mailbox): Promise<void> {
  const matters = await mattersOf(tx, box.person, box.id);
  const waiting = await tx`select m.*, i.place as lead_place, i.place_matter as lead_matter from mails m left join mails i on i.id = m.item where m.mailbox = ${box.id} and m.live is not null and m.answer is not null order by m.id for update of m` as (MailRow & { lead_place: Place | null; lead_matter: number | null })[];
  const now = new Map<number, Pick<MailRow, "place" | "place_matter">>();
  for (const m of waiting) {
    if (m.kept) continue;
    const a = m.answer!, own = matterOf(matters, a), item = m.item === null ? undefined : now.get(Number(m.item));
    const lead = m.lead_place && a.effect !== "closes" ? { place: item?.place ?? m.lead_place, matter: item ? item.place_matter : m.lead_matter } : null;
    const place = placeOf(a.kind, !!own?.folder, lead?.place ?? null);
    const to = { place, place_matter: place !== "matter" ? null : own?.folder ? own.id : lead!.matter };
    now.set(Number(m.id), to);
    await tx`update mails set place = ${to.place}, place_matter = ${to.place_matter} where id = ${m.id}`;
  }
  if (!(await debugOf(tx, box.person))) return;
  const filing = await filingOf(tx, box);
  for (const was of waiting) {
    const m = { ...was, ...now.get(Number(was.id)) }, stays = await staysIn(tx, box, m);
    for (const from of ["mailDebugGoes", "mailDebugStays"] as const) await relabel(tx, Number(m.id), from, stays === null ? "mailDebugGoes" : "mailDebugStays", stays ?? placeWords(filing, m), true);
  }
}

/** Does what its person pressed (ML23 ML70). */
export async function taps(d: MailDeps): Promise<void> {
  const now = d.clock.now();
  for (const q of await d.sql`select * from questions where kind = 'mail-open' and state in ('approved', 'chosen', 'withdrawn') and done_at is null order by id` as QuestionRow[]) await d.sql.begin(async (tx) => {
    if (!(await tx`update questions set done_at = ${now} where id = ${q.id} and done_at is null returning id`).length) return;
    const mail = Number((q.subject as MailSubject).mail);
    // Its mailbox was removed meanwhile.
    if (!(await tx`select 1 from mails where id = ${mail}`).length) return;
    await endMail(tx, mail, (q.subject as MailSubject).step ? "skipped" : "done", now);
  });
  for (const { id } of await d.sql`select q.id from questions q where q.kind = 'mail-all' and exists (select 1 from jsonb_array_elements_text(q.subject->'left') l join mails m on m.id = l::bigint where m.live is null)
                                or q.kind = 'mail-all' and q.subject->>'slow' = 'true' and (${stale(d.sql)}) = 0` as { id: number }[]) await d.sql.begin((tx) => drawLeft(d, tx, Number(id)));
}

/** Gives a mail the matter its person says it belongs to: told in that chat, and where it was told before says so (ML28). A matter with no chat only says where it rests. */
export async function tellIn(d: MailDeps, tx: SQL, person: number, mail: number, matter: Matter): Promise<void> {
  const now = d.clock.now();
  const [m] = await tx`select * from mails where id = ${mail} for update` as MailRow[];
  if (!m?.answer) return;
  await retire(tx, mail, "elsewhere", now, null, `${matter.chat === null ? "" : "#"}${matter.name}`);
  const waits = m.live !== null && m.live !== "with";
  const to = matter.chat !== null ? (await tx`select * from chats where id = ${matter.chat}` as ChatRow[])[0]! : waits ? await mailChat(tx, person) : null;
  const place = m.answer.kind === "junk" || m.place === "newsletters" ? null : matter.folder ? "matter" : m.place === "matter" ? "seen" : null;
  const placed = { ...m, chat: matter.chat, answer: { ...m.answer, chat: matter.chat, matter: matter.id }, ...(place ? { place, place_matter: place === "matter" ? matter.id : null } : {}) } as MailRow;
  const words = to ? await shownIn(d, tx, to, person, placed) : "";
  if (to && waits) await asks(d, tx, to, person, "mail-open", "told", mail, words, await open(tx, m));
  else if (to) await asks(d, tx, to, person, "mail-told", "told", mail, words, []);
  await tx`update mails set chat = ${matter.chat}, answer = answer || ${JSON.stringify({ chat: matter.chat, matter: matter.id })}::text::jsonb,
             give_at = ${matter.chat !== null && m.live === null ? new Date(now.getTime() + GIVE_MS) : null} where id = ${mail}`;
  await carryAll(tx, person);
  // It goes there also when it was put away already: that is its person's own word.
  if (place) await tx`update mails set place = ${place}, place_matter = ${place === "matter" ? matter.id : null}, kept = true, filed_at = null where id = ${mail}`;
}

/** Ends the stay of a mail its person answered elsewhere, and says so in the Mail chat. */
export async function endTold(d: MailDeps, person: number, mail: number): Promise<void> {
  await d.sql.begin(async (tx) => {
    const [m] = await tx`select line, answer from mails where id = ${mail} and live is not null for update` as Pick<MailRow, "line" | "answer">[];
    if (!m) return;
    const mine = await mailChat(tx, person);
    const now = d.clock.now(), words = m.answer?.step ? m.line!.replace(` ${needsLine(m.answer, now)}`, "") : m.line!;
    await endMail(tx, mail, "answered", now);
    if (mine) await post(tx, mine, "typeMailTold", "told", [mail], line("mailQAnswered", { line: words }), now);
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
      const text = debug ? detailed(m, { answer: null, line: "", goes: null, home: null, stays: null }, [], mine.platform, zone, d.clock.now()) : line("mailUnread", { address: m.sender || line("mailNoSender"), date: dayWords(new Date(m.arrived_at), zone) }) + (m.subject ? `\n${titleOf(m, mine.platform)}` : "");
      await asks(d, tx, mine, person, "mail-open", "line", Number(m.id), text, await open(tx, m));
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

/** The 1 pinned message of the Mail chat, edited in place: what is open, the soonest first, and the day's count (ML58). */
export async function drawBoard(d: MailDeps, apps: Apps, person: number): Promise<void> {
  const s = readSettings(d.home.settings).settings, now = d.clock.now();
  const mine = await mailChat(d.sql, person);
  const app = mine && apps[mine.platform];
  if (!mine?.place || !app) return;
  const open = await d.sql`select m.line, m.live, m.answer, m.arrived_at from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.live in ('act', 'hand') and m.gone_at is null` as Pick<MailRow, "line" | "live" | "answer" | "arrived_at">[];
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
  if (!r || (!r.ok && r.gone)) { r = await app.post(mine.place, text, {}); if (r.ok) await app.pin?.(mine.place, r.id); }
  if (r.ok) await d.sql`update mail_people set board = ${`${mine.id}:${r.id}`}, board_text = ${text} where person = ${person}`;
}

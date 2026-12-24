import type { SQL } from "bun";
import type { ChatApp, Platform } from "../chat/app.ts";
import { LIMITS } from "../chat/app.ts";
import { entryChat, inQuiet, listed, type ChatRow } from "../chat/posts.ts";
import { ask, registerKind, type Choice, type QuestionRow, type Subject } from "../chat/questions.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { said } from "../text/said.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { LOOK_MS, type MailDeps, type MailRow } from "./boxes.ts";
import { debugOf, detailed } from "./debug.ts";
import { mailChat, type Answer } from "./reader.ts";
import { unlinked } from "./parse.ts";
import { dayIn, toldInChat } from "./rules.ts";
import { judgedOf } from "./judge.ts";
import { mattersOf, type Matter } from "./takes.ts";
import { addCase } from "./words.ts";

// Where a mail is told, how loudly, and how its stay ends (ML20 to ML25). Every mail has 1 home chat, its matter's or
// else the Mail chat, where it has its line, with no sound, and its buttons while it is open. A sound is made only by
// `pings`, on the days the rules gave. All of it is stored first, so nothing is told twice whatever stops in between.

export type How = "done" | "kept" | "dropped" | "answered" | "moved" | "closed" | "replaced" | "date" | "left" | "again" | "elsewhere";

/** What a question about mail holds: its mail, and once it is over, how that came. */
type MailSubject = Subject & { mail?: number; ended?: How; silent?: boolean };
const ENDED: Record<How, LineKey> = {
  done: "mailQDone", kept: "mailQKept", dropped: "mailQDropped", answered: "mailQAnswered", moved: "mailQMoved", closed: "mailQClosed", replaced: "mailQReplaced", date: "mailQDate", left: "mailQLeft", again: "mailQAgain", elsewhere: "mailQElsewhere",
};
const settled = (over: Partial<Record<QuestionRow["state"], LineKey>>) => (q: QuestionRow): Line | null => {
  const key = (q.subject as MailSubject | null)?.ended ? ENDED[(q.subject as MailSubject).ended!] : over[q.state];
  return key ? line(key as "mailQDone", { line: q.shows }) : null;
};
// The mail loop acts on each press: it alone knows the mailbox. So a kind here runs nothing itself.
const own = { ownTool: true as const, async run() {}, pendingStates: ["chosen", "withdrawn"] as QuestionRow["state"][] };
registerKind("mail-open", { ...own, look: (deps, row) => answerWanted(deps.sql, row, deps.clock.now()), settled: settled({ approved: "mailQDone", chosen: "mailQKept", withdrawn: "mailQDropped" }) });
registerKind("mail-alarm", { ...own, settled: settled({ approved: "mailQNotMe", withdrawn: "mailQMe" }) });
registerKind("mail-which", { ...own, settled: (q) => q.state === "open" ? null : line("mailQWhich", { line: q.shows, chat: q.answer ?? line("mailWhichNone") }) });
registerKind("mail-adverts", { ownTool: true, settled: (q) => q.state === "open" ? null : line("mailAdverts", { names: listed((q.subject as unknown as { names: string[] }).names) }),
  async look(deps, row, index) {
    const sender = ((row.subject as { senders?: string[] } | null)?.senders ?? [])[index];
    // Done by the loop, which reads the address for it from the mail itself (ML59).
    if (sender) await deps.sql`insert into mail_requests (person, chat, asked, asked_at) values (${row.person}, ${row.chat}, ${{ action: "leave", sender }}, ${deps.clock.now()})`;
  } });

const OPEN = (a: Answer | null): Choice[] => [...(a?.asks === "act" && a.needs === "reply" ? [{ label: line("buttonMailReply"), role: "look" as const }] : []), { label: line("buttonMailGotIt"), role: "approve" }];
const ALARM = (): Choice[] => [{ label: line("buttonMailMe"), role: "withdraw" }, { label: line("buttonMailNotMe"), role: "approve" }];

/** Reply was pressed: the chat's agent gets it as its person's own message, which answers the mail's, unless one for that mail still waits for its answer (ML66). */
async function answerWanted(sql: SQL, q: QuestionRow, at: Date): Promise<void> {
  const mail = (q.subject as MailSubject).mail!, from = `mail-reply-${mail}-`;
  await sql.begin(async (tx) => {
    if (!(await tx`select 1 from questions where id = ${q.id} and state = 'open' for update`).length) return;
    if ((await tx`select 1 from messages where chat = ${q.chat} and starts_with(platform_id, ${from}) and answer is null and outcome is null`).length) return;
    await tx`insert into messages (chat, platform_id, person, kind, text, sent_at, reply_to, received_at) values (${q.chat}, ${from + crypto.randomUUID()}, ${q.person}, 'person', ${line("mailReplyWanted", { mail })}, ${at}, ${q.platform_id}, ${at})`;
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
async function asks(d: MailDeps, tx: SQL, chat: ChatRow, person: number, kind: "mail-open" | "mail-alarm" | "mail-which", as: "line" | "told", mail: number, shows: string, buttons: Choice[], silent: boolean, with_: number[] = []): Promise<void> {
  const most = LIMITS[chat.platform].text - 300;
  const id = await ask(kindDeps(d, tx), { chat: chat.id, person, kind, shows: shows.slice(0, most), buttons }, d.clock.now());
  // Its own buttons are all it has: Withdraw means nothing for a mail.
  await tx`update questions set subject = ${{ what: line("mailWhat"), mail, silent } satisfies MailSubject}, buttons = ${JSON.stringify(buttons)}::text::jsonb where id = ${id}`;
  for (const m of [mail, ...with_]) await tx`insert into mail_posts (mail, question, version, kind) values (${m}, ${id}, 1, ${as})`;
}

/** Takes the buttons off what was asked about a mail, in 1 chat or in all, with how it ended. */
export async function retire(tx: SQL, mail: number, how: How, at: Date, chat: number | null = null): Promise<void> {
  await tx`update questions set state = 'expired', decided_at = ${at}, done_at = ${at}, subject = subject || ${JSON.stringify({ ended: how })}::text::jsonb, version = version + 1
           where state = 'open' and kind in ('mail-open', 'mail-alarm', 'mail-which') and (subject->>'mail')::bigint = ${mail} and (${chat}::bigint is null or chat = ${chat})`;
}

/** Ends a mail's stay, with that of each mail that stays for it. */
export async function endMail(tx: SQL, mail: number, how: How, at: Date): Promise<void> {
  await tx`update mails set live = null, until = null, pings = '{}', ended = ${how}, ended_at = ${at}, tried_at = null, kept = kept or ${how === "kept"}, filed_at = null,
               state = case when state = 'unread' then 'told' else state end, place = coalesce(place, 'archive') where (id = ${mail} or (item = ${mail} and live = 'with')) and live is not null`;
  // Kept is its person's own word, and beats every test of where it rests.
  if (how === "kept") await tx`update mails m set place = case when t.folder is not null then 'matter' else 'archive' end, place_matter = case when t.folder is not null then t.id end
                                 from mails x left join mail_matters t on t.chat = x.chat or (x.chat is null and t.id = (x.answer->>'matter')::bigint) where m.id = ${mail} and x.id = m.id`;
  await retire(tx, mail, how, at);
}

const isAdvert = (m: MailRow): boolean => m.answer!.asks === "nothing" && m.live === null && m.place === "rubbish" && m.answer!.kind === "advert" && m.line === m.answer!.say;

/** The most a sound for a mail of today may still be away: one held until the morning. */
const SOON_MS = 86_400_000;
/** The mails of a matter's chat whose first message there comes with its sound. */
const SOUNDS_FIRST = (sql: SQL, now: Date) => sql`select s.id from mails s where s.state = 'told' and s.live in ('act', 'hold') and s.chat is not null and s.pinged = 0 and s.pings[1] <= ${new Date(now.getTime() + SOON_MS)}`;

/** Tells every mail that was read, all of a look together (ML21). False when there is none, or no Mail chat to tell it in. */
export async function tellAll(d: MailDeps, person: number): Promise<boolean> {
  const s = readSettings(d.home.settings).settings;
  return await d.sql.begin(async (tx) => {
    const mine = await mailChat(tx, person);
    if (!mine) return false;
    const mails = (await tx`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'judged' order by m.arrived_at, m.id for update of m` as MailRow[]).map((m) => ({ ...m, id: Number(m.id), item: m.item === null ? null : Number(m.item) }));
    if (!mails.length) return false;
    const at = d.clock.now();
    const matters = await mattersOf(tx, person);
    const lines: { id: number; text: string }[] = [];
    const adverts: MailRow[] = [];
    const debug = await debugOf(tx, person);
    // What the Mail chat shows of a mail. Its matter's chat and a sound have its line alone.
    const shown = (m: MailRow, home: string | null = null): string => debug ? detailed(m, { answer: m.answer, line: m.line!, place: m.place, home }, matters, mine.platform, s.timeZone, at) : m.line!;
    const sounds = (m: MailRow): boolean => m.pings.some((p) => dayIn(new Date(p), s.timeZone) <= dayIn(at, s.timeZone));
    const homes = new Map<number, string>();
    for (const m of mails) {
      const c = matters.find((x) => x.chat !== null && x.chat === m.answer!.chat && !x.closed);
      if (c && toldInChat(judgedOf(m.answer!, false)) && (await tx`select 1 from chats where id = ${c.chat} and state = 'open' and gone_at is null for share`).length) homes.set(m.id, c.name);
    }
    for (const m of mails) {
      const a = m.answer!;
      const chat = homes.has(m.id) ? (await tx`select * from chats where id = ${a.chat}` as ChatRow[])[0]! : null;
      // Told inside the message of the mail it adds to, when both came with this look.
      const lead = m.item !== null && a.effect === "adds" ? mails.find((x) => x.id === m.item) : undefined;
      const same = mails.filter((x) => x.item === m.id && x.answer!.effect === "adds");
      const words = [m.line!, ...same.map((x) => x.line!)].join("\n");
      const loud = sounds(m);
      const home = lead && sounds(lead) && m.live !== "with" ? undefined : homes.get(lead?.id ?? m.id);
      const waits = m.live !== null && m.live !== "with";
      if (chat && !lead) {
        // What pings with this look is asked with that sound, and not before it.
        if (waits && !loud) await asks(d, tx, chat, person, "mail-open", "line", m.id, words, OPEN(a), true, same.map((x) => x.id));
        else if (!loud) await post(tx, chat, "typeMailTold", "line", [m.id, ...same.map((x) => x.id)], words, at);
      }
      if (a.sure === "matter" && matters.length) await asks(d, tx, mine, person, "mail-which", "line", m.id, line("mailWhich", { line: shown(m) }), [...matters.slice(0, 5).map((c): Choice => ({ label: c.name.slice(0, 60), role: "choice" })), { label: line("mailWhichNone"), role: "withdraw" }], true);
      else if (isAdvert(m)) {
        adverts.push(m);
        // The day's shared line keeps the buttons to unsubscribe, so its debug information stands on its own.
        if (debug) await post(tx, mine, "typeMailLine", "log", [m.id], shown(m), at);
      }
      // A sound tells what waits with its mail, and no other that adds to it.
      else if (home) {
        // Told at home. Here is only a copy, for debug information, with no button.
        if (debug) await post(tx, mine, "typeMailLine", "log", [m.id], shown(m, home), at);
      }
      // One from a batch asks with no sound, since its day is over.
      else if (m.live === "alarm" && !m.pings.length) await asks(d, tx, mine, person, "mail-alarm", "line", m.id, line("mailWasItYou", { line: m.line! }), ALARM(), true);
      else if (waits && !lead && m.live !== "alarm") await asks(d, tx, mine, person, "mail-open", "line", m.id, shown(m), OPEN(a), true);
      else lines.push({ id: m.id, text: shown(m) });
    }
    while (lines.length) {
      const some = [lines.shift()!];
      // With debug information each has its own post, so a reply to it is about that mail.
      while (!debug && lines.length && [...some, lines[0]!].map((l) => l.text).join("\n").length <= LIMITS[mine.platform].text) some.push(lines.shift()!);
      await post(tx, mine, "typeMailLine", "line", some.map((l) => l.id), some.map((l) => l.text).join("\n"), at);
    }
    if (adverts.length) await advertLine(d, tx, mine, person, adverts, dayIn(at, s.timeZone));
    await tx`update mails set state = 'told', listed = true where id = any(${tx.array(mails.map((m) => m.id), "bigint")})`;
    // A matter that keeps coming with no chat of its own is offered one, once (ML60).
    for (const item of new Set(mails.filter((m) => m.item !== null).map((m) => m.item!))) {
      const [n] = await tx`select count(*)::int as n, bool_or(chat is not null or answer->>'matter' is not null) as has from mails where item = ${item} or id = ${item}` as { n: number; has: boolean }[];
      const [first] = await tx`select line from mails where id = ${item}` as { line: string }[];
      if (n!.n === 3 && !n!.has) await post(tx, mine, "mailNewChat", "told", [], line("mailNewChat", { line: first!.line }), at);
    }
    return true;
  });
}

/** The most names 1 day's line has a button for: a message holds 25. */
const MOST_NAMES = 20;

/** The day's adverts share 1 line, edited as they come, with a button to leave each list that can be left (ML59). */
async function advertLine(d: MailDeps, tx: SQL, mine: ChatRow, person: number, mails: MailRow[], day: string): Promise<void> {
  const name = (m: MailRow) => unlinked(m.sender_name.slice(0, 40).trim()) || m.sender || line("mailNoSender");
  const mayLeave = async (m: MailRow): Promise<boolean> => m.leaves && m.proof === "proven" && m.answer!.sure === "yes"
    // Never for one who ever sent something that mattered, nor one left already.
    && !(await tx`select 1 from mails x join mailboxes b on b.id = x.mailbox where b.person = ${person} and lower(x.sender) = ${m.sender.toLowerCase()} and x.answer->>'asks' <> 'nothing' limit 1`).length
    && !(await tx`select 1 from mail_left where person = ${person} and sender = ${m.sender.toLowerCase()}`).length;
  const [before] = await tx`select * from questions where chat = ${mine.id} and kind = 'mail-adverts' and state = 'open' and subject->>'day' = ${day} order by id desc limit 1` as QuestionRow[];
  const old = (before?.subject ?? { names: [], senders: [] }) as unknown as { names: string[]; senders: string[] };
  const names = [...new Set([...old.names, ...mails.map(name)])], senders = [...old.senders], buttons: Choice[] = before?.buttons ?? [];
  for (const m of mails) {
    const s = m.sender.toLowerCase();
    if (senders.length < MOST_NAMES && !senders.includes(s) && await mayLeave(m)) { senders.push(s); buttons.push({ label: line("buttonMailLeave", { sender: name(m) }).slice(0, 80), role: "look" }); }
  }
  const shows = line(senders.length ? "mailAdvertsLeave" : "mailAdverts", { names: listed(names) }).slice(0, LIMITS[mine.platform].text - 300);
  const subject = { what: line("mailWhat"), day, names, senders, silent: true };
  let id = before ? Number(before.id) : 0, version = before ? Number(before.version) + 1 : 1;
  if (before) await tx`update questions set shows = ${shows}, subject = ${subject}, buttons = ${JSON.stringify(buttons)}::text::jsonb, version = ${version} where id = ${id}`;
  else {
    // The day before's names lose their buttons, so one message alone offers them.
    await tx`update questions set state = 'expired', decided_at = ${d.clock.now()}, done_at = ${d.clock.now()}, version = version + 1 where chat = ${mine.id} and kind = 'mail-adverts' and state = 'open'`;
    id = await ask(kindDeps(d, tx), { chat: mine.id, person, kind: "mail-adverts", shows, buttons }, d.clock.now());
    // It asks nothing, so it has no Withdraw either.
    await tx`update questions set subject = ${subject}, buttons = ${JSON.stringify(buttons)}::text::jsonb where id = ${id}`;
  }
  for (const m of mails) await tx`insert into mail_posts (mail, question, version, kind) values (${m.id}, ${id}, ${version}, 'line')`;
}

/** Makes the sounds that are due (ML23), but not in quiet hours: the first one, and one more while its mail is still open. */
export async function ping(d: MailDeps, person: number): Promise<void> {
  const s = readSettings(d.home.settings).settings, now = d.clock.now();
  const [p] = await d.sql`select quiet from people where id = ${person}` as { quiet: string | null }[];
  if (!p || inQuiet(p.quiet, now, s.timeZone)) return;
  const every = LOOK_MS;
  // Not before the look after its own is read too, since the next mail may settle it (ML21). A question about an account
  // waits for none, and a mailbox out of reach or a reader that waits holds a sound back for 1 look at most.
  const due = await d.sql`select m.id from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and b.state = 'on' and m.state = 'told' and m.live in ('act', 'hold', 'alarm') and m.gone_at is null and m.pings[1] <= ${now}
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
    const shows = [first ? m.live === "alarm" ? line("mailWasItYou", { line: m.line! }) : m.line! : line(m.live === "alarm" ? "mailWasItYouStill" : "mailStill", { line: m.line! }), ...same.map((x) => x.line)].join("\n");
    await asks(d, tx, chat, person, m.live === "alarm" ? "mail-alarm" : "mail-open", matter ? "line" : "told", Number(m.id), shows, m.live === "alarm" ? ALARM() : OPEN(m.answer), false, matter ? same.map((x) => Number(x.id)) : []);
    const later = m.pings.map((x) => new Date(x)).filter((x) => x > now);
    await tx`update mails set pinged = pinged + 1, pings = ${tx.array(first ? later.slice(0, 1).map((x) => x.toISOString()) : [], "timestamptz")} where id = ${id}`;
  });
}

/** Does what its person pressed (ML23 ML55). */
export async function taps(d: MailDeps): Promise<void> {
  const now = d.clock.now();
  for (const q of await d.sql`select * from questions where kind in ('mail-open', 'mail-alarm', 'mail-which') and state in ('approved', 'chosen', 'withdrawn') and done_at is null order by id` as QuestionRow[]) await d.sql.begin(async (tx) => {
    if (!(await tx`update questions set done_at = ${now} where id = ${q.id} and done_at is null returning id`).length) return;
    const mail = Number((q.subject as MailSubject).mail);
    const [m] = await tx`select * from mails where id = ${mail}` as MailRow[];
    // Its mailbox was removed meanwhile.
    if (!m) return;
    if (q.kind === "mail-which") {
      const matter = (await mattersOf(tx, Number(q.person))).find((c) => c.name.slice(0, 60) === q.answer);
      if (matter) {
        await tellIn(d, tx, Number(q.person), mail, matter);
        await addCase(tx, Number(q.person), m, line("mailCaseMatter", { matter: matter.name }), now);
      }
      return;
    }
    if (q.kind === "mail-alarm" && q.state === "approved") {
      const general = await entryChat(tx, Number(q.person));
      if (general) await post(tx, general, "mailNotMe", "told", [mail], line("mailNotMe"), now, false);
      // It stays open, to be done with once the account is theirs again.
      await tx`update mails set live = 'act', until = null, pings = '{}' where id = ${mail}`;
      return;
    }
    await endMail(tx, mail, q.kind === "mail-alarm" || q.state === "approved" ? "done" : q.state === "chosen" ? "kept" : "dropped", now);
  });
}

/** Gives a mail the matter its person says it belongs to: told in that chat, and where it was told before says so (ML28). A matter with no chat only says where it rests. */
export async function tellIn(d: MailDeps, tx: SQL, person: number, mail: number, matter: Matter): Promise<void> {
  const now = d.clock.now();
  const [m] = await tx`select * from mails where id = ${mail} for update` as MailRow[];
  if (!m?.answer) return;
  await retire(tx, mail, "elsewhere", now);
  const open = m.live !== null && m.live !== "with";
  const to = matter.chat !== null ? (await tx`select * from chats where id = ${matter.chat}` as ChatRow[])[0]! : open ? await mailChat(tx, person) : null;
  if (to && open) await asks(d, tx, to, person, "mail-open", "told", mail, m.line!, OPEN(m.answer), true);
  else if (to) await post(tx, to, "typeMailTold", "told", [mail], m.line!, now);
  const place = m.answer.kind === "advert" || m.answer.kind === "junk" || m.place === "newsletters" ? null : matter.folder ? "matter" : m.place === "matter" ? "archive" : null;
  await tx`update mails set chat = ${matter.chat}, answer = answer || ${JSON.stringify({ chat: matter.chat, matter: matter.id })}::text::jsonb where id = ${mail}`;
  // It goes there also when it was put away already: that is its person's own word.
  if (place) await tx`update mails set place = ${place}, place_matter = ${place === "matter" ? matter.id : null}, kept = true, filed_at = null where id = ${mail}`;
}

/** Ends each stay whose day has passed, with 1 silent line (ML23): nothing leaves the inbox without a word, and nothing stays for ever. */
export async function passed(d: MailDeps, person: number): Promise<void> {
  const now = d.clock.now();
  for (const { id, live } of await d.sql`select m.id, m.live from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'told' and m.live is not null and m.until <= ${now} order by m.until, m.id` as { id: number; live: string }[])
    await endTold(d, person, Number(id), live === "act" || live === "alarm" ? "left" : "date");
}

/** Ends a stay the person did not end themselves, and says so in the Mail chat. */
export async function endTold(d: MailDeps, person: number, mail: number, how: "left" | "date" | "answered"): Promise<void> {
  await d.sql.begin(async (tx) => {
    const [m] = await tx`select line from mails where id = ${mail} and live is not null for update` as { line: string }[];
    if (!m) return;
    const mine = await mailChat(tx, person);
    await endMail(tx, mail, how, d.clock.now());
    if (mine) await post(tx, mine, "typeMailTold", "told", [mail], line(ENDED[how] as "mailQDate", { line: m.line }), d.clock.now());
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
      const text = debug ? detailed(m, { answer: null, line: "", place: null, home: null }, [], mine.platform, zone, d.clock.now()) : line("mailUnread", { address: m.sender || line("mailNoSender"), date: dayWords(new Date(m.arrived_at), zone) });
      await post(tx, mine, "mailUnread", "line", [Number(m.id)], text, d.clock.now());
      await tx`update mails set listed = true, live = 'hand', line = ${line("mailUnreadBoard", { address: m.sender || line("mailNoSender") })} where id = ${m.id}`;
    }
  });
}
export const dayWords = (at: Date, zone: string): string => new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "short", year: "numeric" }).format(at);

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
  const open = await d.sql`select m.line, m.live, m.answer, m.arrived_at from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.live is not null and m.live <> 'with' and m.gone_at is null` as Pick<MailRow, "line" | "live" | "answer" | "arrived_at">[];
  const due = (m: Pick<MailRow, "answer">): string => m.answer?.by === "now" ? "0" : m.answer?.by ?? "9";
  const today = dayIn(now, s.timeZone);
  const [n] = await d.sql`select count(*)::int as came, count(m.reported_at)::int as told, max(b.looked_at) as looked from mailboxes b left join mails m on m.mailbox = b.id and m.state not in ('old', 'own') and m.backlog_at is null and to_char(m.found_at at time zone ${s.timeZone}, 'YYYY-MM-DD') = ${today} where b.person = ${person}` as { came: number; told: number; looked: Date | null }[];
  if (!n?.looked) return;
  const rows = open.sort((a, b) => due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0).map((m) => {
    const by = m.answer?.by, text = m.line!.slice(0, 80) + (m.line!.length > 80 ? "..." : "");
    return by === "now" ? line("mailBoardNow", { line: text }) : by ? line("mailBoardBy", { day: dayWords(new Date(by), "UTC"), line: text }) : line("mailBoardOpen", { line: text });
  });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: s.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(n.looked));
  const shown = rows.slice(0, 15);
  const text = [line("mailBoard", { n: rows.length }), ...shown, ...(rows.length > shown.length ? [line("mailBoardMore", { n: rows.length - shown.length })] : []), line("mailBoardToday", { came: n.came, told: n.told, time: clock })].join("\n");
  const [p] = await d.sql`select board, board_text from mail_people where person = ${person}` as { board: string | null; board_text: string | null }[];
  // Kept with its chat: another Mail chat gets its own.
  const at = p?.board?.startsWith(`${mine.id}:`) ? p.board.slice(p.board.indexOf(":") + 1) : null;
  if (at && p?.board_text === text) return;
  let r = at ? await app.edit(mine.place, at, text, {}) : null;
  if (!r || (!r.ok && r.gone)) { r = await app.post(mine.place, text, { silent: true }); if (r.ok) await app.pin?.(mine.place, r.id); }
  if (r.ok) await d.sql`update mail_people set board = ${`${mine.id}:${r.id}`}, board_text = ${text} where person = ${person}`;
}

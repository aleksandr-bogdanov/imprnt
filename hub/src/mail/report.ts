import type { SQL } from "bun";
import type { ChatApp, Platform } from "../chat/app.ts";
import { LIMITS } from "../chat/app.ts";
import { householdName } from "../chat/names.ts";
import { listed, storeAnswer, toGeneral, type ChatRow } from "../chat/posts.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { MailDeps, Mailbox, MailRow } from "./boxes.ts";
import type { Content } from "./content.ts";
import { threadOf, type Verdict } from "./reader.ts";

// What the Hub posts about a mail, and where (ML19 ML20 ML21 ML22 ML23 ML24 ML25): the reader's words, with the real
// sender, the subject and the date added by code. Each post is stored in the transaction that stores the verdict, so a
// mail is reported once whatever stops in between.

/**
 * A stranger's or a model's words as a chat may show them (ML19): on one line, with nothing that formats it, mentions
 * anyone or can be pressed, and with no sign-in code.
 */
export function safe(words: string): string {
  const plain = words.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+|\bmailto:\S+/gi, line("mailLinkOut")).replace(/[*`~|<>[\]\\]/g, "").replace(/\s+/g, " ").trim();
  const code = /\b(?:codes?|passcode|otp|pin|tan|password|passwort|\S*code)\b|код|парол/i.test(plain);
  // A joiner that shows as nothing, so no program makes a link of a name with a dot in it.
  return (code ? plain.replace(/\b(?:[A-Z]{1,3}-)?\d{4,8}\b|\b\d{3}[ -]\d{3}\b/g, line("mailCodeOut")) : plain).replace(/(?<=[\p{L}\p{N}])\.(?=\p{L}{2,})/gu, ".⁠");
}

const bold = (p: Platform, s: string): string => p === "discord" ? `**${s}**` : s;
/** The sender's real address, whole and never a link where its platform would make one. */
const exact = (p: Platform, address: string): string => { const a = address.replace(/[`\s]/g, ""); return p === "discord" ? `\`${a}\`` : a; };
/** A deadline as a day in words: it is a date alone, the same in every time zone. */
const dueOf = (deadline: string): string => dayOf(new Date(Date.parse(deadline)), "UTC");
export const dayOf = (at: Date, zone: string): string => new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "short", year: "numeric" }).format(at);
export const senderOf = (m: Pick<MailRow, "sender_name" | "sender">): string => safe(m.sender_name).slice(0, 80) || safe(m.sender);
export const subjectOf = (m: Pick<MailRow, "subject">): string => safe(m.subject).slice(0, 200) || line("mailNoSubject");

export interface Told { folder: string | null; /** A question about where it belongs, or a chat that handles it but is archived. */ more: Line[] }

/** A mail's whole report in one chat (ML19). */
export function reportText(p: Platform, zone: string, m: MailRow, v: Verdict, c: Content, told: Told): string {
  const unread = c.attachments.filter((a) => !a.read).map((a) => safe(a.name).slice(0, 60));
  return [
    bold(p, safe(v.want)),
    line("mailReport", { sender: safe(v.who), address: exact(p, m.sender), date: dayOf(new Date(m.arrived_at), zone), subject: subjectOf(m) }),
    ...(m.confirmed ? [] : [line("mailUnconfirmed", { address: exact(p, m.sender) })]),
    ...(v.deadline ? [line("mailDeadline", { deadline: bold(p, dueOf(v.deadline)) })] : []),
    line("mailRecommend", { recommendation: safe(v.recommendation) }),
    ...(c.cut || c.pdfs.some((x) => x.cut) ? [line("mailCutSaid")] : []),
    ...(unread.length ? [line("mailAttachmentsUnread", { names: listed([...unread.slice(0, 4), ...(unread.length > 4 ? [line("mailMore", { n: unread.length - 4 })] : [])]) })] : []),
    ...(told.folder ? [line("mailGoesTo", { folder: safe(told.folder) })] : []),
    ...told.more,
  ].join("\n");
}

type Apps = Partial<Record<Platform, ChatApp>>;

/** Stores a mail's post in a chat and ties the mail to each part of it, so the mail waits for all of them (ML31). */
async function post(tx: SQL, chat: ChatRow, kind: LineKey, as: string, mails: number[], text: string, at: Date): Promise<void> {
  const [before] = await tx`select coalesce(max(id), 0) as id from posts where chat = ${chat.id}` as { id: number }[];
  await storeAnswer(tx, chat, null, text, LIMITS[chat.platform].text, at, kind);
  for (const m of mails) await tx`insert into mail_posts (mail, post, kind) select ${m}, id, ${as} from posts where chat = ${chat.id} and id > ${before!.id} and kind = ${kind} and message is null on conflict do nothing`;
}

/** An open chat of the person's, held as it is while a report is stored for it. */
const openChat = async (tx: SQL, id: number, person: number): Promise<ChatRow | null> =>
  (await tx`select * from chats where id = ${id} and person = ${person} and state = 'open' and gone_at is null for share` as ChatRow[])[0] ?? null;

export const chatName = async (sql: SQL, id: number): Promise<string | null> => {
  const [c] = await sql`select c.name, c.general, c.platform, p.name as person_name from chats c join people p on p.id = c.person where c.id = ${id}` as { name: string; general: boolean; platform: string; person_name: string }[];
  return c ? householdName(c, c.person_name) : null;
};

/**
 * Stores what the reader said and every post about it, at once (ML25): the report in the chat that handles the matter, or
 * whole in the Mail chat; and 1 line in General for one that cannot wait and has no chat of its own. Its line in the Mail
 * chat follows with those of the same look (`lines`).
 */
export async function report(d: MailDeps, apps: Apps, box: Mailbox, m: MailRow, v: Verdict, c: Content): Promise<void> {
  const zone = readSettings(d.home.settings).settings.timeZone;
  const at = d.clock.now();
  await d.sql.begin(async (tx) => {
    const [now] = await tx`select state from mails where id = ${m.id} for update` as { state: string }[];
    if (now?.state !== "new") return;
    const [mine] = await tx`select c.* from mail_people p join chats c on c.id = p.chat where p.person = ${box.person}` as ChatRow[];
    if (!mine) return;
    const folders = await tx`select path, name, role from mail_folders where mailbox = ${box.id}` as { path: string; name: string; role: string | null }[];
    const spam = folders.find((f) => f.role === "spam")?.path ?? null;
    const unsureChat = v.unsure === "chat" || v.unsure === "both";
    // One the person or the host already put aside stays there, so nobody is asked for its folder (ML31).
    const places = await tx`select p.path, f.role from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${m.id} order by (f.role = 'all') nulls first` as { path: string; role: string | null }[];
    const aside = !v.spam && places.length > 0 && !places.some((p) => p.role === "inbox" || p.role === "spam") ? places[0]!.path : null;
    const unsureFolder = !aside && (v.spam ? spam === null : v.folder === null || v.unsure === "folder" || v.unsure === "both");
    const folder = aside ?? (unsureFolder ? null : v.spam ? spam : v.folder);
    const nameOf = (path: string | null) => folders.find((f) => f.path === path)?.name ?? null;
    const chat = v.spam || unsureChat || v.chat === null ? null : await openChat(tx, v.chat, box.person);
    const asks = !v.spam && (unsureChat || unsureFolder);
    const guess = v.chat === null ? null : await chatName(tx, v.chat);
    const question = !asks ? [] : [line("mailAsks", { chat: guess ? safe(guess) : line("mailAsksNoChat"), folder: v.folder ? safe(nameOf(v.folder) ?? v.folder) : line("mailAsksNoFolder") })];
    if (!v.spam) {
      const before = chat ? null : (await threadOf(tx, m)).find((t) => t.chat !== null)?.chat ?? v.chat;
      const archived = before ? (await tx`select 1 from chats where id = ${before} and state in ('archiving', 'archived')`).length ? await chatName(tx, before) : null : null;
      const goes = box.read_state === "answered" && !aside ? nameOf(folder) : null;
      const text = (p: Platform, more: Line[]) => reportText(p, zone, m, v, c, { folder: goes, more });
      if (chat) await post(tx, chat, "mailReport", "report", [m.id], text(chat.platform, question), at);
      else await post(tx, mine, "mailReport", "report", [m.id], text(mine.platform, [...(archived ? [line("mailChatArchived", { chat: safe(archived) })] : []), ...question]), at);
      if (!chat && v.need === "soon") {
        const said = { sender: safe(v.who), want: safe(v.want), chat: safe((await chatName(tx, mine.id))!) };
        const [general] = await tx`select coalesce(max(id), 0) as id from posts` as { id: number }[];
        await toGeneral(tx, apps, box.person, "mailNeedsYou", { ...said, when: v.deadline ? line("mailNeedsBy", { deadline: dueOf(v.deadline) }) : line("mailNeedsSoon") }, at);
        await tx`insert into mail_posts (mail, post, kind) select ${m.id}, id, 'general' from posts where id > ${general!.id} and kind = 'mailNeedsYou'`;
      }
    }
    await tx`update mails set state = 'reported', verdict = ${v}, chat = ${chat?.id ?? null}, folder = ${folder}, asks = ${asks}, listed = ${!v.spam && !chat} where id = ${m.id}`;
  });
}

/** Lists the mails that have no line in the Mail chat yet, together in as few posts as hold them (ML21); false when there is no chat for them. */
export async function lines(d: MailDeps, person: number): Promise<boolean> {
  return await d.sql.begin(async (tx) => {
    const [mine] = await tx`select c.* from mail_people p join chats c on c.id = p.chat where p.person = ${person} and c.state = 'open' and c.gone_at is null` as ChatRow[];
    if (!mine) return false;
    const mails = await tx`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and not m.listed and m.state in ('reported', 'unread') order by m.arrived_at, m.id for update of m` as MailRow[];
    const said: { id: number; text: string }[] = [];
    for (const m of mails) {
      const slots = { sender: senderOf(m), subject: subjectOf(m) };
      const text = m.state === "unread" ? line("mailLineUnread", slots) : (m.verdict as Verdict).spam ? line("mailLineSpam", slots) : line("mailLines", { ...slots, chat: safe((await chatName(tx, Number(m.chat))) ?? "") });
      said.push({ id: Number(m.id), text });
    }
    while (said.length) {
      const some = [said.shift()!];
      while (said.length && [...some, said[0]!].map((s) => s.text).join("\n").length <= LIMITS[mine.platform].text) some.push(said.shift()!);
      await post(tx, mine, "mailLines", "line", some.map((s) => s.id), some.map((s) => s.text).join("\n"), d.clock.now());
      await tx`update mails set listed = true where id = any(${tx.array(some.map((s) => s.id), "bigint")})`;
    }
    return true;
  });
}

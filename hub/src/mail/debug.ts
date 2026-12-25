import type { SQL } from "bun";
import { HUB_LINES, type Platform } from "../chat/app.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { MailDeps, MailRow } from "./boxes.ts";
import { tidy, unlinked } from "./parse.ts";
import { mailChat, type Answer } from "./reader.ts";
import { needsKey, needsLine } from "./judge.ts";
import { listsOf, tellLists } from "./lists.ts";
import { dayIn, shortDay, type Needs, type Place } from "./rules.ts";
import { matterOf, mattersOf, placeWords, type Matter } from "./takes.ts";
import { askAll, post, retire } from "./tell.ts";

// Debug information under a mail's line (ML64): what it needs, who sent it, where it belongs and what is off with it. It
// only repeats what was decided. And the batches in which a person has their old mail go the way of new mail (ML65).

/** Whether the person's Mail chat shows debug information. */
export const debugOf = async (sql: SQL, person: number): Promise<boolean> => (await sql`select debug from mail_people where person = ${person}` as { debug: boolean }[])[0]?.debug ?? false;

/** What became of a mail, or would have. */
export interface Came { answer: Answer | null; line: string; place: Place | null; /** The chat it is told in, when that is not this one. */ home: string | null; /** Whether it leaves the inbox for its place once its person is done with it. */ moves: boolean }

const NEEDS = { reply: "mailNeedsReply", pay: "mailNeedsPay", send: "mailNeedsSend", decide: "mailNeedsDecide", check: "mailNeedsCheck" } as const satisfies Record<Needs, LineKey>;
const folderOf = (matters: Matter[], m: MailRow, a: Answer, place: Place): Line | string => placeWords(place, (m.place_matter === null ? m.place_folder : null) ?? matterOf(matters, a)?.folder ?? null);
const bold = (platform: Platform, s: string): string => platform === "discord" ? `**${s.replace(/\*/g, "")}**` : s;
/** One fact on a line of its own, small where the platform has small text. */
const fact = (platform: Platform, key: string, value: string | number): string => HUB_LINES[platform](String(value), `${key}:`);

/** A mail's line with its debug information. */
export function detailed(m: MailRow, c: Came, matters: Matter[], platform: Platform, zone: string, now: Date): string {
  const a = c.answer, address = m.sender || line("mailNoSender"), came = new Date(m.arrived_at);
  // Of a mail that deceives, gives orders or was not read only its address is shown: the rest is its sender's words (ML40 ML53).
  const bare = !a || m.proof === "failed" || a.orders || a.kind === "junk";
  const bareOf = (s: string, most: number): string => unlinked(tidy(s).slice(0, most)).replace(/[*`~|<>[\]\\]/g, "").trim();
  const who = (!bare && bareOf(m.sender_name, 60)) || address, title = bare ? "" : bareOf(m.subject, 150);
  const today = dayIn(came, zone) === dayIn(now, zone), day = shortDay(came, zone, now);
  // The line names its sender already, so only one in doubt is named again.
  const from = bare || m.proof === "unknown" ? [fact(platform, line("mailDebugFrom"), today ? who : `${who}, ${day}`)] : today ? [] : [fact(platform, line("mailDebugArrived"), day)];
  if (!a || !c.place) return [bold(platform, line("mailDebugUnread")), ...from, fact(platform, line("mailDebugNotRead"), line("mailDebugOpen"))].join("\n");
  const needs = a.asks === "act", place = folderOf(matters, m, a, c.place);
  // What has a line of its own below is not said twice.
  const words = c.line.replace(`${line("mailDoubt")} `, "").replace(` ${line("mailUnproven", { address })}`, "").replace(` ${needsLine(a, now)}`, "");
  return [
    words,
    ...(title ? [fact(platform, line("mailDebugTitle"), title)] : []),
    ...(needs ? [fact(platform, needsKey(a, now), a.step ?? line(a.bank ? "mailNeedsConfirm" : NEEDS[a.needs ?? "check"]))] : []),
    ...from,
    fact(platform, line(c.moves ? "mailDebugGoes" : "mailDebugBelongs"), place),
    ...(c.home ? [fact(platform, line("mailDebugToldIn"), c.home)] : []),
    ...(m.proof === "failed" ? [fact(platform, line("mailDebugCareful"), line("mailDebugFake"))] : m.proof === "unknown" && (a.asks !== "nothing" || a.kind === "junk") ? [fact(platform, line("mailDebugCareful"), line("mailDebugUnproven"))] : []),
    ...(a.sure === "mail" ? [fact(platform, line("mailDebugNotSure"), line("mailDebugDoubt"))] : []),
  ].join("\n");
}

/** The mail from before the mailbox was connected that no batch took yet, but junk, trash and what the person sent (ML65). */
const LEFT = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'old' and m.gone_at is null and not m.bare
  and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id and (f.role is null or f.role not in ('spam', 'trash', 'sent', 'drafts')))`;
const WAITING = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.backlog_at is not null and m.state in ('new', 'judged') and m.gone_at is null`;
/** What a batch still has to read or to tell by itself: what goes in its lists waits for the end. */
const GOING = (sql: SQL, person: number) => sql`${WAITING(sql, person)} and (m.state = 'new' or not m.grouped)`;
const count = async (sql: SQL, from: ReturnType<typeof LEFT>): Promise<number> => (await sql`select count(*)::int as n ${from}` as { n: number }[])[0]!.n;

const BATCH = 100, MOST_BATCH = 2_000;
/** The most mails of a batch told one by one, as new mail is; a larger one is told in lists (ML68). */
const ONE_BY_ONE = 20;

/** Which old mails a batch takes: `from` these alone, in this folder, the oldest first, and `again` those told before too. */
export interface Batch { number?: unknown; from?: number[] | null; folder?: string; oldest?: boolean; again?: boolean }

/** Makes old mails new ones, the next that are left unless the person named others, but not while a batch still runs. */
export async function nextOld(d: MailDeps, person: number, b: Batch, from: number): Promise<{ text: Line } | { why: Line }> {
  const told = await mailChat(d.sql, person);
  if (!told) return { why: line("mailPickChat") };
  return await d.sql.begin(async (tx) => {
    await tx`select 1 from mail_people where person = ${person} for update`;
    const waiting = await count(tx, WAITING(tx, person));
    if (waiting) return { why: line("mailOldRuns", { n: waiting }) };
    const most = Number.isInteger(b.number) && (b.number as number) > 0 ? Math.min(b.number as number, MOST_BATCH) : BATCH, ids = tx.array(b.from ?? [], "bigint"), named = !!b.from;
    // Junk and trash are taken only by that folder's name; what the person sent never is.
    const which = await tx`select m.id from mails m join mailboxes x on x.id = m.mailbox where x.person = ${person} and m.gone_at is null and not m.bare and (m.state = 'old' or (${!!b.again} and m.state in ('told', 'unread')))
                             and (not ${named} or m.id = any(${ids})) and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id
                               and (case when ${b.folder ?? ""} <> '' then lower(f.name) = ${b.folder ?? ""} else f.role is null or f.role not in ('spam', 'trash') end) and (f.role is null or f.role not in ('sent', 'drafts')))
                             order by case when ${!!b.oldest} then m.arrived_at end, m.arrived_at desc, m.id desc limit ${most}` as { id: number }[];
    const take = tx.array(which.map((m) => Number(m.id)), "bigint");
    const now = d.clock.now();
    // One told before is told afresh: what was said and asked of it then is over.
    for (const m of which) await retire(tx, Number(m.id), "again", now);
    await tx`delete from mail_posts where mail = any(${take})`;
    const took = (await tx`update mails set state = 'new', backlog_at = ${now}, tries = 0, tried_at = null, live = null, pings = '{}', pinged = 0, item = null, ended = null, ended_at = null, filed_at = null, reported_at = null, listed = false, doubted = false, grouped = ${which.length > ONE_BY_ONE}, backlog_rank = array_position(${take}, id) - 1 where id = any(${take}) returning id`).length;
    if (took) await tx`update mail_people set batch = ${now} where person = ${person}`;
    return took ? { text: line(told.id === from ? "mailOldStartedHere" : "mailOldStarted", { n: took }) } : { why: line(named || b.folder ? "mailOldNoSuch" : "mailOldNone") };
  });
}

/** Once a batch's last mail is told, says what it came to and how many are left. */
export async function endBatch(d: MailDeps, person: number): Promise<void> {
  if (!(await d.sql`select 1 from mail_people where person = ${person} and batch is not null`).length) return;
  await d.sql.begin(async (tx) => {
    const [{ batch }] = await tx`select batch from mail_people where person = ${person} for update` as [{ batch: Date | null }], chat = await mailChat(tx, person);
    if (!batch || !chat || await count(tx, GOING(tx, person))) return;
    // It is the last word on the batch, so a mail's own message with buttons goes first.
    if ((await tx`select 1 from mails m join mail_posts x on x.mail = m.id join questions q on q.id = x.question where m.backlog_at = ${batch} and q.chat = ${chat.id} and q.state = 'open' and q.platform_id is null limit 1`).length) return;
    await tx`update mail_people set batch = null where person = ${person}`;
    const all = await tx`select m.*, b.approved_at is not null as files from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.backlog_at = ${batch} order by m.arrived_at` as (MailRow & { files: boolean })[];
    if (!all.length) return;
    const zone = readSettings(d.home.settings).settings.timeZone, matters = await mattersOf(tx, person);
    const listed = all.filter((m) => m.grouped && m.state === "judged");
    await tellLists(d, tx, chat, person, batch, listsOf([...listed].reverse(), (m) => folderOf(matters, m, m.answer!, m.place!), zone, d.clock.now()));
    await tx`update mails set state = 'told', listed = true where id = any(${tx.array(listed.map((m) => Number(m.id)), "bigint")})`;
    const places = new Map<string, number>();
    // The lists say where theirs belong. Of the rest it says which chat told them.
    if (listed.length) for (const m of all) { const home = !m.grouped && m.answer?.chat && m.live !== "act" && matters.find((c) => c.chat === m.answer!.chat && !c.closed); if (home) { const key = line("mailOldToldIn", { chat: home.name }); places.set(key, (places.get(key) ?? 0) + 1); } }
    else for (const m of all) { const at = m.answer && m.place ? folderOf(matters, m, m.answer, m.place) : line("mailDebugNotRead"); places.set(at, (places.get(at) ?? 0) + 1); }
    const now = d.clock.now(), day = (m: { arrived_at: Date }) => shortDay(new Date(m.arrived_at), zone, now), first = day(all[0]!), last = day(all.at(-1)!);
    const need = all.filter((m) => m.live === "act").length, left = await count(tx, LEFT(tx, person));
    const facts: [string, string | number][] = [
      [line("mailOldArrived"), first === last ? first : line("mailOldDays", { from: first, to: last })], ...[...places].sort((a, b) => b[1] - a[1]),
      ...(need ? [[line("mailOldNeed"), need] as [string, number]] : []), [line("mailOldLeft"), left], ...(left ? [[line("mailOldMore"), line("mailOldSay", { n: all.length })] as [string, string]] : []),
    ];
    const words = [line(all.some((m) => m.files) ? "mailOldDone" : "mailOldDoneOff", { n: all.length }), ...facts.map(([key, value]) => fact(chat.platform, key, value))].join("\n");
    // 1 press for all that only wait to be seen; what needs its person has its own (ML65).
    if (listed.length) await askAll(d, tx, chat, person, batch, words, line(all.some((m) => m.files) ? "buttonMailFile" : "buttonMailSeen", { n: listed.length }), true);
    else if (all.some((m) => m.live === "read")) await askAll(d, tx, chat, person, batch, words, all.some((m) => m.live !== null && m.live !== "read" && m.live !== "with") ? line("buttonMailOthers", { n: all.filter((m) => m.live === "read").length }) : line("buttonMailAll"), false);
    else await post(tx, chat, "typeMailLine", "log", [], words, now);
  });
}

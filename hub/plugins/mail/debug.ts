import type { SQL } from "bun";
import { HUB_LINES, line, readSettings, type Line, type Platform } from "imprnt-hub/plugin";
import type { MailDeps, MailRow } from "./boxes.ts";
import { bold, tidy, unlinked } from "./parse.ts";
import { mailChat, type Answer } from "./reader.ts";
import { judgedOf, needsLine, todoLine } from "./judge.ts";
import { dayIn, shortDay, toldInChat, type Place } from "./rules.ts";
import { matterOf, mattersOf, placeWords, type Matter } from "./takes.ts";
import { askChat, post, takeBack } from "./tell.ts";

// Debug information under a mail's line (ML64): what it needs, who sent it, where it belongs and what is off with it. It
// only repeats what was decided. And the batches in which a person has their old mail go the way of new mail (ML65).

/** Whether the person's Mail chat shows debug information. */
export const debugOf = async (sql: SQL, person: number): Promise<boolean> => (await sql`select debug from mail_people where person = ${person}` as { debug: boolean }[])[0]?.debug ?? false;

/** What became of a mail, or would have. */
export interface Came { answer: Answer | null; line: string; place: Place | null; /** The chat it is told in, when that is not this one. */ home: string | null; /** The folder it stays in, when the Hub will not move it. */ stays: string | null }

const folderOf = (matters: Matter[], m: MailRow, a: Answer, place: Place): Line | string => placeWords(place, (m.place_matter === null ? m.place_folder : null) ?? matterOf(matters, a)?.folder ?? null);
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
  // The line names its sender already, but for one whose words are not shown.
  const from = bare ? [fact(platform, line("mailDebugFrom"), today ? who : `${who}, ${day}`)] : today ? [] : [fact(platform, line("mailDebugArrived"), day)];
  if (!a || !c.place) return [todoLine(m, platform, now), bold(platform, line("mailDebugUnread")), ...from, fact(platform, line("mailDebugNotRead"), line("mailDebugOpen"))].join("\n");
  const place = folderOf(matters, m, a, c.place), own = matterOf(matters, a);
  // What has a line of its own below is not said twice.
  const words = c.line.replace(`${line("mailDoubt")} `, "").replace(` ${needsLine(a, now)}`, "");
  const todo = todoLine(m, platform, now);
  return [
    ...(todo ? [todo] : []), words,
    ...(title ? [fact(platform, line("mailDebugTitle"), title)] : []),
    ...from,
    c.stays === null ? fact(platform, line("mailDebugGoes"), place) : fact(platform, line("mailDebugStays"), c.stays),
    ...(c.home ? [fact(platform, line("mailDebugToldIn"), `#${c.home}`)] : own && own.chat !== null ? [fact(platform, line("mailDebugReads"), `#${own.name}`)] : []),
    ...(m.proof === "failed" ? [fact(platform, line("mailDebugCareful"), line("mailDebugFake"))] : []),
    ...(a.sure === "mail" ? [fact(platform, line("mailDebugNotSure"), line("mailDebugDoubt"))] : []),
  ].join("\n");
}

/** The mail from before the mailbox was connected that no batch took yet, but junk, trash and what the person sent (ML65). */
const LEFT = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'old' and m.gone_at is null and not m.bare
  and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id and (f.role is null or f.role not in ('spam', 'trash', 'sent', 'drafts')))`;
const WAITING = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.backlog_at is not null and m.state in ('new', 'judged') and m.gone_at is null`;
/** What a batch still has to read or to tell: what it files with no message waits for the end. */
const GOING = (sql: SQL, person: number) => sql`${WAITING(sql, person)} and (m.state = 'new' or not m.grouped)`;
const count = async (sql: SQL, from: ReturnType<typeof LEFT>): Promise<number> => (await sql`select count(*)::int as n ${from}` as { n: number }[])[0]!.n;

const BATCH = 100, MOST_BATCH = 2_000;
/** The most mails of a batch that each have a message, as new mail has; of a larger one the unimportant are filed without (ML68). */
const ONE_BY_ONE = 20;

/** Which old mails a batch takes: `from` these alone, in this folder, the oldest first, and `again` those told before too. `open` takes all told before that its person is not done with, however many. */
export interface Batch { number?: unknown; from?: number[] | null; folder?: string; oldest?: boolean; again?: boolean; open?: boolean }

/** Makes old mails new ones, the next that are left unless the person named others, but not while a batch still runs. */
export async function nextOld(d: MailDeps, person: number, b: Batch, from: number): Promise<{ text: Line } | { why: Line }> {
  const told = await mailChat(d.sql, person);
  if (!told) return { why: line("mailPickChat") };
  return await d.sql.begin(async (tx) => {
    await tx`select 1 from mail_people where person = ${person} for update`;
    const waiting = await count(tx, WAITING(tx, person));
    if (waiting) return { why: line("mailOldRuns", { n: waiting }) };
    const most = Number.isInteger(b.number) && (b.number as number) > 0 ? Math.min(b.number as number, MOST_BATCH) : b.open ? MOST_BATCH : BATCH, ids = tx.array(b.from ?? [], "bigint"), named = !!b.from;
    // Junk and trash are taken only by that folder's name; what the person sent never is.
    const which = await tx`select m.id from mails m join mailboxes x on x.id = m.mailbox where x.person = ${person} and m.gone_at is null and not m.bare and (case when ${!!b.open} then m.state in ('told', 'unread') and m.live is not null else m.state = 'old' or (${!!b.again} and m.state in ('told', 'unread')) end)
                             and (not ${named} or m.id = any(${ids})) and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id
                               and (case when ${b.folder ?? ""} <> '' then lower(f.name) = ${b.folder ?? ""} else f.role is null or f.role not in ('spam', 'trash') end) and (f.role is null or f.role not in ('sent', 'drafts')))
                             order by case when ${!!b.oldest} then m.arrived_at end, m.arrived_at desc, m.id desc limit ${most}` as { id: number }[];
    const take = tx.array(which.map((m) => Number(m.id)), "bigint");
    const now = d.clock.now();
    const took = (await tx`update mails set state = 'new', backlog_at = ${now}, tries = 0, tried_at = null, live = null, pings = '{}', pinged = 0, item = null, ended = null, ended_at = null, filed_at = null, reported_at = null, listed = false, give_at = null, given_in = null, doubted = false, grouped = ${which.length > ONE_BY_ONE}, backlog_rank = array_position(${take}, id) - 1 where id = any(${take}) returning id`).length;
    // One told before is told afresh, so what was said of it then goes.
    if (took) await takeBack(tx, person, which.map((m) => Number(m.id)));
    if (took) await tx`update mail_people set batch = ${now} where person = ${person}`;
    return took ? { text: line(told.id === from ? "mailOldStartedHere" : "mailOldStarted", { n: took }) } : { why: line(named || b.folder || b.open ? "mailOldNoSuch" : "mailOldNone") };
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
    const now = d.clock.now(), quiet = all.filter((m) => m.grouped && m.state === "judged"), files = all.some((m) => m.files);
    // What matters to nobody has no message, so it is done with here.
    await tx`update mails set state = 'told', listed = true, reported_at = ${now}, live = null, pings = '{}', ended = 'done', ended_at = ${now} where id = any(${tx.array(quiet.map((m) => Number(m.id)), "bigint")})`;
    const by = (some: typeof all, key: (m: MailRow) => string) => { const n = new Map<string, number>(); for (const m of some) n.set(key(m), (n.get(key(m)) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]); };
    const home = (m: MailRow) => m.answer && toldInChat(judgedOf(m.answer, false)) ? matters.find((c) => c.chat !== null && c.chat === m.answer!.chat && !c.closed) : undefined;
    const day = (m: { arrived_at: Date }) => shortDay(new Date(m.arrived_at), zone, now), first = day(all[0]!), last = day(all.at(-1)!);
    const need = all.filter((m) => m.live === "act").length, unread = all.filter((m) => !m.answer).length, left = await count(tx, LEFT(tx, person));
    const facts: [string, string | number][] = [
      [line("mailOldArrived"), first === last ? first : line("mailOldDays", { from: first, to: last })],
      ...(quiet.length ? [[line("mailOldQuiet"), `${quiet.length} (${by(quiet, (m) => files ? folderOf(matters, m, m.answer!, m.place!) : line("mailPlaceInbox")).map(([place, n]) => `${place} ${n}`).join(", ")})`] as [string, string]] : []),
      ...by(all.filter((m) => !quiet.includes(m) && m.answer), (m) => { const c = home(m); return c ? line("mailOldToldIn", { chat: `#${c.name}` }) : line("mailOldToldHere"); }),
      ...(unread ? [[line("mailDebugNotRead"), unread] as [string, number]] : []), ...(need ? [[line("mailOldNeed"), need] as [string, number]] : []),
      [line("mailOldLeft"), left], ...(left ? [[line("mailOldMore"), line("mailOldSay", { n: all.length })] as [string, string]] : []),
    ];
    const words = [line(files ? "mailOldDone" : "mailOldDoneOff", { n: all.length }), ...facts.map(([key, value]) => fact(chat.platform, key, value))].join("\n");
    // In each chat that told some of them the 1 press for all comes last, under them, however few they were (ML70).
    for (const c of matters) if (c.chat !== null && (await tx`select 1 from questions q join mails m on m.id = (q.subject->>'mail')::bigint where q.kind = 'mail-open' and q.state = 'open' and q.chat = ${c.chat} and m.backlog_at = ${batch} limit 1`).length) await askChat(d, tx, c.chat, person);
    if (!(await askChat(d, tx, Number(chat.id), person, words))) await post(tx, chat, "typeMailLine", "log", [], words, now);
  });
}

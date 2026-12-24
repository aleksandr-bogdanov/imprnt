import type { SQL } from "bun";
import { HUB_LINES, type Platform } from "../chat/app.ts";
import type { ChatRow } from "../chat/posts.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { MailDeps, MailRow } from "./boxes.ts";
import { tidy, unlinked } from "./parse.ts";
import { mailChat, type Answer } from "./reader.ts";
import { dayIn, type Needs, type Place } from "./rules.ts";
import { matterOf, mattersOf, placeWords, type Matter } from "./takes.ts";
import { dayWords, post } from "./tell.ts";

// Debug information under a mail's line (ML64): what it needs, who sent it, where it belongs and what is off with it. It
// only repeats what was decided. And the old mail a person has judged in batches, to see how theirs would be sorted (ML65).

/** Whether the person's Mail chat shows debug information. */
export const debugOf = async (sql: SQL, person: number): Promise<boolean> => (await sql`select debug from mail_people where person = ${person}` as { debug: boolean }[])[0]?.debug ?? false;

/** What became of a mail, or would have. */
export interface Came { answer: Answer | null; line: string; place: Place | null; /** The chat it is told in, when that is not this one. */ home: string | null }

const NEEDS = { reply: "mailNeedsReply", pay: "mailNeedsPay", send: "mailNeedsSend", decide: "mailNeedsDecide", check: "mailNeedsCheck" } as const satisfies Record<Needs, LineKey>;
const folderOf = (matters: Matter[], a: Answer, place: Place): Line | string => placeWords(place, matterOf(matters, a)?.folder ?? null);
const bold = (platform: Platform, s: string): string => platform === "discord" ? `**${s.replace(/\*/g, "")}**` : s;
/** One fact on a line of its own, small where the platform has small text. */
const fact = (platform: Platform, key: string, value: string | number): string => HUB_LINES[platform](String(value), `${key}:`);
/** A day, with its year only when that is not this one. */
const shortDay = (at: Date, zone: string, now: Date): string => { const day = dayWords(at, zone), year = ` ${dayIn(now, zone).slice(0, 4)}`; return day.endsWith(year) ? day.slice(0, -year.length) : day; };

/** A mail's line with its debug information. */
export function detailed(m: MailRow, c: Came, matters: Matter[], platform: Platform, zone: string, now: Date): string {
  const a = c.answer, address = m.sender || line("mailNoSender"), came = new Date(m.arrived_at);
  // Of a mail that deceives, gives orders or was not read only its address is shown: the rest is its sender's words (ML40 ML53).
  const bare = !a || m.proof === "failed" || a.orders || a.kind === "junk";
  const who = (!bare && unlinked(tidy(m.sender_name).slice(0, 60)).replace(/[*`~|<>[\]\\]/g, "").trim()) || address;
  const from = fact(platform, line("mailDebugFrom"), dayIn(came, zone) === dayIn(now, zone) ? who : `${who}, ${shortDay(came, zone, now)}`);
  if (!a || !c.place) return [bold(platform, line("mailDebugUnread")), from, fact(platform, line("mailDebugNotRead"), line("mailDebugOpen"))].join("\n");
  const needs = a.asks === "act", place = folderOf(matters, a, c.place);
  // What has a line of its own below is not said twice.
  const words = c.line.replace(`${line("mailDoubt")} `, "").replace(` ${line("mailUnproven", { address })}`, "");
  const key = a.by && a.by !== "now" ? line("mailDebugNeedsBy", { day: shortDay(new Date(a.by), "UTC", now) }) : line("mailDebugNeeds");
  return [
    needs ? bold(platform, words) : words,
    // An answer from before the reader named the step has none.
    ...(needs ? [`${bold(platform, `${key}:`)} ${line(NEEDS[a.needs ?? "check"])}`] : []),
    from,
    fact(platform, line("mailDebugBelongs"), needs ? line("mailDebugOnceDone", { place }) : place),
    ...(c.home ? [fact(platform, line("mailDebugToldIn"), c.home)] : []),
    ...(m.proof === "failed" ? [fact(platform, line("mailDebugCareful"), line("mailDebugFake"))] : m.proof === "unknown" && (a.asks !== "nothing" || a.kind === "junk") ? [fact(platform, line("mailDebugCareful"), line("mailDebugUnproven"))] : []),
    ...(a.sure === "mail" ? [fact(platform, line("mailDebugNotSure"), line("mailDebugDoubt"))] : []),
  ].join("\n");
}

/** Posts what a batch made of an old mail, each on its own so a reply to it is about that mail. */
export async function tellOld(d: MailDeps, tx: SQL, chat: ChatRow, person: number, m: MailRow, c: Came): Promise<void> {
  await tx`update mails set logged = true where id = ${m.id}`;
  await post(tx, chat, "typeMailLine", "log", [Number(m.id)], detailed(m, c, await mattersOf(tx, person), chat.platform, readSettings(d.home.settings).settings.timeZone, d.clock.now()), d.clock.now());
}

/** The mail from before the mailbox was connected that no batch took yet, the newest first, but junk, trash and what the person sent (ML65). */
const LEFT = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'old' and m.gone_at is null and m.backlog_at is null
  and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id and (f.role is null or f.role not in ('spam', 'trash', 'sent', 'drafts')))`;
const WAITING = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.backlog_at is not null and not m.logged and m.gone_at is null`;
const count = async (sql: SQL, from: ReturnType<typeof LEFT>): Promise<number> => (await sql`select count(*)::int as n ${from}` as { n: number }[])[0]!.n;

const BATCH = 50, MOST_BATCH = 200;

/** Queues the next old mails to be judged into the Mail chat, unless a batch still runs. */
export async function nextOld(d: MailDeps, person: number, wanted: unknown): Promise<{ text: Line } | { why: Line }> {
  if (!await mailChat(d.sql, person)) return { why: line("mailPickChat") };
  return await d.sql.begin(async (tx) => {
    await tx`select 1 from mail_people where person = ${person} for update`;
    const waiting = await count(tx, WAITING(tx, person));
    if (waiting) return { why: line("mailOldRuns", { n: waiting }) };
    const most = Number.isInteger(wanted) && (wanted as number) > 0 ? Math.min(wanted as number, MOST_BATCH) : BATCH;
    const took = (await tx`update mails set backlog_at = ${d.clock.now()}, logged = false where id in (select m.id ${LEFT(tx, person)} order by m.arrived_at desc, m.id desc limit ${most}) returning id`).length;
    return took ? { text: line("mailOldStarted", { n: took }) } : { why: line("mailOldNone") };
  });
}

/** The next mail of a batch in this mailbox, the oldest first, so one sees what came before it. */
export const oldOf = async (sql: SQL, box: number): Promise<MailRow | null> =>
  (await sql`select * from mails where mailbox = ${box} and backlog_at is not null and not logged and gone_at is null order by arrived_at, id limit 1` as MailRow[])[0] ?? null;

/** Once a batch's last mail is judged, says what it came to and how many are left. */
export async function endBatch(d: MailDeps, tx: SQL, chat: ChatRow, person: number): Promise<void> {
  if (await count(tx, WAITING(tx, person))) return;
  const all = await tx`select m.trial, m.arrived_at from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.logged and m.backlog_at = (select max(x.backlog_at) from mails x join mailboxes y on y.id = x.mailbox where y.person = ${person}) order by m.arrived_at` as Pick<MailRow, "trial" | "arrived_at">[];
  if (!all.length) return;
  const zone = readSettings(d.home.settings).settings.timeZone, matters = await mattersOf(tx, person);
  const places = new Map<string, number>();
  for (const { trial: t } of all) { const at = t?.answer && t.place ? folderOf(matters, t.answer, t.place) : line("mailDebugNotRead"); places.set(at, (places.get(at) ?? 0) + 1); }
  const now = d.clock.now(), day = (m: { arrived_at: Date }) => shortDay(new Date(m.arrived_at), zone, now), first = day(all[0]!), last = day(all.at(-1)!);
  const need = all.filter((m) => m.trial?.answer?.asks === "act").length, left = await count(tx, LEFT(tx, person));
  const facts: [string, string | number][] = [
    [line("mailOldArrived"), first === last ? first : line("mailOldDays", { from: first, to: last })], ...[...places].sort((a, b) => b[1] - a[1]),
    ...(need ? [[line("mailOldNeed"), need] as [string, number]] : []), [line("mailOldLeft"), left], ...(left ? [[line("mailOldMore"), line("mailOldSay")] as [string, string]] : []),
  ];
  await post(tx, chat, "typeMailLine", "log", [], [line("mailOldDone", { n: all.length }), ...facts.map(([key, value]) => fact(chat.platform, key, value))].join("\n"), now);
}

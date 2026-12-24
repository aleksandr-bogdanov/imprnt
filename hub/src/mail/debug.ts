import type { SQL } from "bun";
import type { ChatRow } from "../chat/posts.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { MailDeps, MailRow } from "./boxes.ts";
import { tidy, unlinked } from "./parse.ts";
import { mailChat, type Answer } from "./reader.ts";
import { toldInChat, type Asks, type Kind, type Live, type Place } from "./rules.ts";
import { judgedOf } from "./judge.ts";
import { matterOf, mattersOf, placeWords, type Matter } from "./takes.ts";
import { dayWords, post } from "./tell.ts";

// Debug information under a mail's line (ML64): where it goes, how long it stays, whether it makes a sound, and why. It
// only repeats what was decided. And the old mail a person has judged in batches, to see how theirs would be sorted (ML65).

/** Whether the person's Mail chat shows debug information. */
export const debugOf = async (sql: SQL, person: number): Promise<boolean> => (await sql`select debug from mail_people where person = ${person}` as { debug: boolean }[])[0]?.debug ?? false;

/** What became of a mail, or would have. */
export interface Came { answer: Answer | null; line: string; place: Place | null; live: Live | null; until: Date | null; ping: Date | null }

const ASKS = { nothing: "mailDebugNothing", know: "mailDebugKnow", hold: "mailDebugHold", act: "mailDebugAct" } as const satisfies Record<Asks, LineKey>;
const KINDS = { letter: "mailDebugLetter", receipt: "mailDebugReceipt", reading: "mailDebugReading", advert: "mailDebugAdvert", junk: "mailDebugJunk", notice: "mailDebugNotice" } as const satisfies Record<Kind, LineKey>;
const folderOf = (matters: Matter[], a: Answer, place: Place): Line | string => placeWords(place, matterOf(matters, a)?.folder ?? null);

/** A mail's line with its debug information. */
export function detailed(m: MailRow, c: Came, matters: Matter[], moves: boolean, zone: string): string {
  const a = c.answer, date = dayWords(new Date(m.arrived_at), zone), address = m.sender || line("mailNoSender");
  if (!a || !c.place) return line("mailDebugUnread", { date, address });
  // Of a mail that deceives or gives orders only its address is shown: the rest is its sender's words (ML40 ML53).
  const bad = m.proof === "failed" || a.orders || a.kind === "junk";
  const head = bad ? line("mailDebugHeadBare", { date, address }) : line("mailDebugHead", { date, sender: unlinked(tidy(m.sender_name).slice(0, 60)) || address, subject: unlinked(tidy(m.subject).slice(0, 150)) });
  const matter = matterOf(matters, a);
  const does = [
    line(moves ? "mailDebugGoes" : "mailDebugWould", { place: folderOf(matters, a, c.place) }),
    c.live === "with" ? line("mailDebugWith") : c.live && c.until ? line("mailDebugStays", { day: dayWords(new Date(c.until.getTime() - 1), zone) }) : line("mailDebugLeaves"),
    c.ping ? line("mailDebugSound", { day: dayWords(c.ping, zone) }) : line("mailDebugSilent"),
    ...(matter?.chat && !matter.closed && toldInChat(judgedOf(a, false)) ? [line("mailDebugChat", { chat: matter.name })] : []),
  ];
  const why = [
    line(ASKS[a.asks]) + (a.by === null ? "" : ` ${a.by === "now" ? line("mailDebugNow") : line("mailDebugBy", { day: dayWords(new Date(a.by), "UTC") })}`),
    line(KINDS[a.kind]), ...(matter ? [line("mailDebugMatter", { matter: matter.name })] : []), ...(a.joins !== null ? [line("mailDebugJoins")] : []),
    line(m.proof === "proven" ? "mailDebugProven" : m.proof === "failed" ? "mailDebugFalse" : "mailDebugUnproven"),
    ...(a.sure === "yes" ? [] : [line(a.sure === "mail" ? "mailDebugDoubt" : "mailDebugDoubtMatter")]),
  ];
  return [head, c.line, does.join(" "), line("mailDebugWhy", { why: why.join(", ") })].join("\n");
}

/** Posts what a batch made of an old mail, each on its own so a reply to it is about that mail. */
export async function tellOld(d: MailDeps, tx: SQL, chat: ChatRow, person: number, m: MailRow, c: Came): Promise<void> {
  await tx`update mails set logged = true where id = ${m.id}`;
  await post(tx, chat, "typeMailLine", "log", [Number(m.id)], detailed(m, c, await mattersOf(tx, person), false, readSettings(d.home.settings).settings.timeZone), d.clock.now());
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
  await post(tx, chat, "typeMailLine", "log", [], line("mailOldDone", {
    n: all.length, from: dayWords(new Date(all[0]!.arrived_at), zone), to: dayWords(new Date(all.at(-1)!.arrived_at), zone),
    places: [...places].sort((a, b) => b[1] - a[1]).map(([place, n]) => `${place} ${n}`).join(", "), pings: all.filter((m) => m.trial?.pings).length, left: await count(tx, LEFT(tx, person)),
  }), d.clock.now());
}

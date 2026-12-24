import type { SQL } from "bun";
import { STEPS } from "../chat/lifecycle.ts";
import { freeName, nameKey } from "../chat/names.ts";
import { entryChat, type ChatRow } from "../chat/posts.ts";
import { personServer } from "../chat/servers.ts";
import { presetFor } from "../engines/presets.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { MailDeps, MailRow } from "./boxes.ts";
import { tidy, unlinked } from "./parse.ts";
import type { Answer } from "./reader.ts";
import { toldInChat, type Asks, type Kind, type Live, type Place } from "./rules.ts";
import { judgedOf } from "./judge.ts";
import { matterOf, mattersOf, placeWords, type Matter } from "./takes.ts";
import { dayWords, post } from "./tell.ts";

// The mail log (ML64): a chat that shows, for each mail, where it goes, how long it stays, whether it makes a sound, and
// why. It only repeats what was decided, so a log that is archived or gone holds up no mail.

/** The person's log, while it can take posts, also while it is still being made. */
export async function logChat(sql: SQL, person: number): Promise<ChatRow | null> {
  return (await sql`select c.* from mail_people p join chats c on c.id = p.log where p.person = ${person} and c.person = p.person and c.state in ('open', 'making') and c.gone_at is null` as ChatRow[])[0] ?? null;
}

/** Makes a chat about mail: one like any other, through the steps of one, that starts out knowing what it is for (ML05 ML64). */
export async function makeChat(d: MailDeps, person: number, called: Line, brief: Line, use: (tx: SQL, chat: number) => Promise<unknown>): Promise<void> {
  const agents = readSettings(d.home.settings).agents;
  const setup = presetFor(agents, String(person));
  const general = await entryChat(d.sql, person);
  const server = await personServer(d.sql, person);
  const at = d.clock.now();
  await d.sql.begin(async (tx) => {
    const name = await freeName(tx, called);
    const [chat] = await tx`insert into chats (person, platform, place, server, name, name_key, machine, preset, preset_follows, model, engine, state, added_at)
                            values (${person}, 'discord', null, ${server}, ${name}, ${nameKey(name)}, ${setup?.machine ?? agents.householdMachine ?? d.machine}, ${setup?.id ?? null}, true, null, ${setup?.preset.engine ?? null}, 'making', ${at}) returning id` as { id: number }[];
    for (const [i, step] of STEPS.entries()) await tx`insert into chat_steps (chat, step, ordinal, asked_from, result) values (${chat!.id}, ${step}, ${i}, ${general?.id ?? null}, ${step === "brief" ? { brief } : null})`;
    await use(tx, Number(chat!.id));
  });
}

/** Starts the log in the chat named, or else in the one there is, or in a new one. Gives why not. */
export async function startLog(d: MailDeps, person: number, named: string): Promise<Line | null> {
  const { sql } = d;
  const use = (tx: SQL, chat: number) => tx`insert into mail_people (person, log) values (${person}, ${chat}) on conflict (person) do update set log = excluded.log`;
  if (named) {
    const all = (await mattersOf(sql, person)).filter((m) => m.chat !== null);
    const chat = all.find((m) => m.name.toLowerCase() === named.toLowerCase());
    if (!chat) return line("mailAskNoChat", { chats: all.map((m) => m.name).join(", ") });
    await use(sql, chat.chat!);
    return null;
  }
  if (await logChat(sql, person)) return null;
  if (!(await sql`select 1 from accounts where person = ${person} and platform = 'discord'`).length) return line("mailLogPick");
  await makeChat(d, person, line("mailLogName"), line("mailLogBrief"), use);
  return null;
}

/** What became of a mail, or would have. */
export interface Came { answer: Answer | null; line: string; place: Place | null; live: Live | null; until: Date | null; ping: Date | null }

const ASKS = { nothing: "mailLogNothing", know: "mailLogKnow", hold: "mailLogHold", act: "mailLogAct" } as const satisfies Record<Asks, LineKey>;
const KINDS = { letter: "mailLogLetter", receipt: "mailLogReceipt", reading: "mailLogReading", advert: "mailLogAdvert", junk: "mailLogJunk", notice: "mailLogNotice" } as const satisfies Record<Kind, LineKey>;
const folderOf = (matters: Matter[], a: Answer, place: Place): Line | string => placeWords(place, matterOf(matters, a)?.folder ?? null);

function entry(m: MailRow, c: Came, matters: Matter[], moves: boolean, zone: string): string {
  const a = c.answer, date = dayWords(new Date(m.arrived_at), zone), address = m.sender || line("mailNoSender");
  if (!a || !c.place) return line("mailLogUnread", { date, address });
  // Of a mail that deceives or gives orders only its address is shown: the rest is its sender's words (ML40 ML53).
  const bad = m.proof === "failed" || a.orders || a.kind === "junk";
  const head = bad ? line("mailLogHeadBare", { date, address }) : line("mailLogHead", { date, sender: unlinked(tidy(m.sender_name).slice(0, 60)) || address, subject: unlinked(tidy(m.subject).slice(0, 150)) });
  const matter = matterOf(matters, a);
  const does = [
    line(moves ? "mailLogGoes" : "mailLogWould", { place: folderOf(matters, a, c.place) }),
    c.live === "with" ? line("mailLogWith") : c.live && c.until ? line("mailLogStays", { day: dayWords(new Date(c.until.getTime() - 1), zone) }) : line("mailLogLeaves"),
    c.ping ? line("mailLogSound", { day: dayWords(c.ping, zone) }) : line("mailLogSilent"),
    ...(matter?.chat && !matter.closed && toldInChat(judgedOf(a, false)) ? [line("mailLogChat", { chat: matter.name })] : []),
  ];
  const why = [
    line(ASKS[a.asks]) + (a.by === null ? "" : ` ${a.by === "now" ? line("mailLogNow") : line("mailLogBy", { day: dayWords(new Date(a.by), "UTC") })}`),
    line(KINDS[a.kind]), ...(matter ? [line("mailLogMatter", { matter: matter.name })] : []), ...(a.joins !== null ? [line("mailLogJoins")] : []),
    line(m.proof === "proven" ? "mailLogProven" : m.proof === "failed" ? "mailLogFalse" : "mailLogUnproven"),
    ...(a.sure === "yes" ? [] : [line(a.sure === "mail" ? "mailLogDoubt" : "mailLogDoubtMatter")]),
  ];
  return [head, c.line, does.join(" "), line("mailLogWhy", { why: why.join(", ") })].join("\n");
}

/** Posts a mail's entry, once, each on its own so a reply to it is about that mail. */
export async function logMail(d: MailDeps, tx: SQL, person: number, m: MailRow, c: Came, moves: boolean): Promise<void> {
  const chat = await logChat(tx, person);
  if (!(await tx`update mails set logged = true where id = ${m.id} and not logged returning id`).length || !chat) return;
  await post(tx, chat, "typeMailLine", "log", [Number(m.id)], entry(m, c, await mattersOf(tx, person), moves, readSettings(d.home.settings).settings.timeZone), d.clock.now());
}

/** The mail from before the mailbox was connected that no batch took yet, the newest first, but junk, trash and what the person sent (ML65). */
const LEFT = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'old' and m.gone_at is null and m.backlog_at is null
  and exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = m.id and (f.role is null or f.role not in ('spam', 'trash', 'sent', 'drafts')))`;
const WAITING = (sql: SQL, person: number) => sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.backlog_at is not null and not m.logged and m.gone_at is null`;
const count = async (sql: SQL, from: ReturnType<typeof LEFT>): Promise<number> => (await sql`select count(*)::int as n ${from}` as { n: number }[])[0]!.n;

const BATCH = 50, MOST_BATCH = 200;

/** Queues the next old mails to be judged into the log, unless a batch still runs. */
export async function nextOld(d: MailDeps, person: number, wanted: unknown): Promise<{ text: Line } | { why: Line }> {
  const why = await startLog(d, person, "");
  if (why) return { why };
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

/** Once a batch's last mail is in the log, says what it came to and how many are left. */
export async function endBatch(d: MailDeps, tx: SQL, person: number): Promise<void> {
  const chat = await logChat(tx, person);
  if (!chat || await count(tx, WAITING(tx, person))) return;
  const all = await tx`select m.trial, m.arrived_at from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.logged and m.backlog_at = (select max(x.backlog_at) from mails x join mailboxes y on y.id = x.mailbox where y.person = ${person}) order by m.arrived_at` as Pick<MailRow, "trial" | "arrived_at">[];
  if (!all.length) return;
  const zone = readSettings(d.home.settings).settings.timeZone, matters = await mattersOf(tx, person);
  const places = new Map<string, number>();
  for (const { trial: t } of all) { const at = t?.answer && t.place ? folderOf(matters, t.answer, t.place) : line("mailLogNotRead"); places.set(at, (places.get(at) ?? 0) + 1); }
  await post(tx, chat, "typeMailLine", "log", [], line("mailOldDone", {
    n: all.length, from: dayWords(new Date(all[0]!.arrived_at), zone), to: dayWords(new Date(all.at(-1)!.arrived_at), zone),
    places: [...places].sort((a, b) => b[1] - a[1]).map(([place, n]) => `${place} ${n}`).join(", "), pings: all.filter((m) => m.trial?.pings).length, left: await count(tx, LEFT(tx, person)),
  }), d.clock.now());
}

import { line, toGeneral, type Admitted, type ChatRow, type RunDeps, type Said } from "imprnt-hub/plugin";
import { answerAsked } from "./asked.ts";
import { boxName, enter, look, LOOK_MS, mailbox, mailboxes, type Mailbox, type MailRow } from "./boxes.ts";
import { count, countDue, mailWarnings } from "./check.ts";
import { contentOf, MOST_TEXT, placeOf, type Content } from "./content.ts";
import { giveMails } from "./give.ts";
import { fileMails, lookAgain, toFile } from "./file.ts";
import { endBatch } from "./debug.ts";
import { MailError, type Imap } from "./imap.ts";
import { contextOf, openFor, openMails, outcomeOf, settle } from "./judge.ts";
import { answerIn, answersIn, asked, mailChat, promptOf, readerOf, type Context } from "./reader.ts";
import { carryAll, drawBoard, endMail, endTold, joinMail, landed, ping, readNoted, takeAway, taps, tellAll, tellUnread, waits } from "./tell.ts";
import { sendDrafts } from "./send.ts";

// The mail loop of the main machine: for each person, one round after another of looking for new mail, reading it one at
// a time, telling all of a look together, and filing what nothing keeps in the inbox (ML11 ML15 ML31). Every step is
// written down as it is done, so a round that stops anywhere is gone on with by the next one.

export type MailRunDeps = RunDeps & { sees?: string | null };

/** How long a held reader waits before it is asked for again. */
const HELD_MS = 60_000;
/** How often what Status warns of is brought up to date. */
const WARN_MS = 60_000;
/** The most mails read before they are told, so a long queue does not hold up the first ones. */
const TOGETHER = 30;
/** The most mails of a batch read at once: each is an engine of its own on the machine that runs the chats. */
const AT_ONCE = 3;
/** The most mails of a large batch that 1 run reads, and the most characters they hold together. */
const IN_ONE = 10, MOST_IN_ONE = 40_000;

/** `one` when the work is about 1 mail or 1 count alone. */
type At = <T>(box: Mailbox, work: (imap: Imap) => Promise<T>, one?: boolean) => Promise<T | null>;

export class MailRuns {
  /** Until when a person's reading waits, for a plan, a login or a full machine. */
  private readonly held = new Map<number, { until: number; why: Said | null }>();
  private warnedAt = -Infinity;
  private readonly d: MailRunDeps;
  constructor(d: MailRunDeps) { this.d = { ...d, sees: d.sees ?? Bun.which("tesseract", { PATH: d.turn.programs.path }) }; }

  /** Answers what the chats ask and what people pressed, and starts a round for each person with a mailbox, none twice at once. */
  async tick(once: (key: string, work: () => Promise<unknown>) => void): Promise<void> {
    const { d } = this;
    await answerAsked(d, once);
    const now = d.clock.now().getTime();
    if (now - this.warnedAt >= WARN_MS) {
      this.warnedAt = now;
      await mailWarnings(d, (person) => this.held.get(person)?.why ?? null);
    }
    const people = [...new Set((await mailboxes(d.sql)).filter((b) => b.state === "on").map((b) => b.person))];
    once("mail-sent", () => sendDrafts(d));
    once("mail-given", () => giveMails(d));
    once("mail-gone", () => takeAway(d, d.apps));
    once("mail-told", async () => {
      await taps(d);
      await landed(d.sql, d.clock.now());
      await readNoted(d.sql);
      for (const person of people) { await ping(d, person); await carryAll(d.sql, person); await drawBoard(d, d.apps, person); }
    });
    for (const person of people) once(`mail:${person}`, () => this.round(person));
  }

  async round(person: number): Promise<void> {
    const { d } = this;
    const open = new Map<number, Imap>();
    const stopped = () => d.signal?.aborted ?? false;
    /** The host is out of reach or takes no password: its mailbox waits for the next look. */
    const lost = async (box: Mailbox, e: MailError): Promise<null> => {
      await open.get(box.id)?.close().catch(() => {});
      open.delete(box.id);
      const refused = e.trouble === "refused", now = d.clock.now(), why = e.message;
      await d.sql.begin(async (tx) => {
        const [was] = await tx`select refused from mailboxes where id = ${box.id} for update` as { refused: boolean }[];
        await tx`update mailboxes set away_since = coalesce(away_since, ${now}), away_why = ${why}, refused = refused or ${refused}, tried_at = ${now} where id = ${box.id}`;
        // Told once, until its host takes a password again (ML45).
        if (refused && was && !was.refused) await toGeneral(tx, d.apps, box.person, "mailRefusedLine", { host: box.host, mailbox: boxName(box) }, now);
      });
      return null;
    };
    /**
     * Works in a mailbox on this round's one connection to it. What its host refuses, or cannot do, is the caller's: it is
     * about that one thing alone. So is a line that breaks on work about `one` mail: the next one gets a new connection,
     * and only when that cannot be made is the mailbox away (ML16).
     */
    const at: At = async (box, work, one = false) => {
      let entered = false;
      try {
        if (open.get(box.id)?.over) open.delete(box.id);
        if (!open.has(box.id)) open.set(box.id, await enter(d.home, box));
        entered = true;
        return await work(open.get(box.id)!);
      } catch (e) {
        if (!(e instanceof MailError) || e.trouble === "no") throw e;
        if (!one || !entered) return await lost(box, e);
        await open.get(box.id)?.close().catch(() => {});
        open.delete(box.id);
        throw new MailError("no", e.message);
      }
    };
    try {
      for (let worked = true; worked && !stopped();) {
        worked = false;
        const every = LOOK_MS;
        for (const { id } of await mailboxes(d.sql, person)) {
          const box = await mailbox(d.sql, id);
          if (!box || box.state !== "on") continue;
          const now = d.clock.now();
          if (box.tried_at === null || now.getTime() - new Date(box.tried_at).getTime() >= every) {
            await d.sql`update mailboxes set tried_at = ${now} where id = ${id}`;
            // A look that cannot be finished found out nothing, whatever stopped it.
            if ((await at(box, (imap) => look(d, box, imap).then(async (n) => { await noted(d, box, imap); return n; })).catch((e) => { if (e instanceof MailError) return lost(box, e); throw e; })) !== null) {
              await d.sql`update mailboxes set looked_at = ${d.clock.now()}, away_since = null, away_why = null, refused = false where id = ${id}`;
              await followed(d, box);
            }
          }
          // Read again: the look may have ended out of reach, or the mailbox been removed on the Board meanwhile.
          const seen = await mailbox(d.sql, id);
          if (!seen || seen.away_since !== null) continue;
          if (seen.looked_at !== null && countDue(seen, d.clock.now())) await at(seen, (imap) => count(d, seen, imap), true).catch(async (e) => {
            if (!(e instanceof MailError)) throw e;
            // Its host refused the count alone: mail goes on, and the numbers stay as they were until the next one.
            d.log.write("error", "logMailFailed", { reason: e.message });
            await d.sql`update mailboxes set counted_at = ${d.clock.now()} where id = ${id}`;
          });
          const retry = new Date(d.clock.now().getTime() - every);
          if (await toFile(d.sql, seen, retry)) worked = (await at(seen, (imap) => fileMails(d, seen, imap, retry, stopped).then(async (did) => { await noted(d, seen, imap); return did; }), true).catch((e) => {
            // It broke off on 1 mail, which is noted with it: the rest go on.
            if (e instanceof MailError) return true;
            throw e;
          })) ?? false;
        }
        const [n] = await d.sql`select count(*)::int as n from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'judged' and not m.grouped` as { n: number }[];
        const readOne = n!.n < TOGETHER && !stopped() && await this.readNext(person, at, every);
        // A whole look is read before any of it is told, so mails of one matter come as one message. A batch is told as it is read, since its person waits for it.
        const told = readOne !== "new" && await tellAll(d, person);
        await tellUnread(d, person);
        worked ||= readOne !== false || told;
        if (!worked) await endBatch(d, person);
      }
    } finally { for (const imap of open.values()) await imap.close().catch(() => {}); }
  }

  /** Reads the person's oldest new mail, and what a batch took, a few at once, only once every other one is told (ML15 ML65); false when there is none, or none can be read now. */
  private async readNext(person: number, at: At, every: number): Promise<"new" | "batch" | false> {
    const { d } = this;
    const now = d.clock.now();
    if ((this.held.get(person)?.until ?? 0) > now.getTime()) return false;
    const chat = await mailChat(d.sql, person);
    const next = await d.sql`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and b.state = 'on' and b.away_since is null and m.state = 'new' and not m.bare and m.gone_at is null
                              and (m.tried_at is null or m.tried_at <= ${new Date(now.getTime() - every)})
                              and (m.backlog_at is null or not exists (select 1 from mails x join mailboxes y on y.id = x.mailbox where y.person = ${person} and x.state = 'judged' and x.backlog_at is null))
                              order by m.backlog_at is not null, m.backlog_rank, m.arrived_at, m.id limit ${AT_ONCE * IN_ONE}` as MailRow[];
    if (!chat || !next.length) return false;
    const reader = await readerOf(d, person);
    if (!reader) return false;
    const batch = next[0]!.backlog_at !== null, grouped = next[0]!.grouped, reads: Promise<boolean>[] = [];
    // Whatever goes wrong with a mail goes wrong with that one alone, so it holds up no other (ML16).
    const wrong = async (m: MailRow, e: unknown): Promise<boolean> => {
      if (d.signal?.aborted) return false;
      await this.failed(m, e instanceof MailError ? e.message : String(e));
      return true;
    };
    const alone = async (o: Fetched): Promise<boolean> => await this.read([o], chat, reader).catch((e) => wrong(o.m, e));
    let some: Fetched[] = [];
    const start = () => { const all = some; some = []; if (all.length) reads.push(all.length === 1 ? alone(all[0]!) : this.read(all, chat, reader).catch(async () => { let did = false; for (const o of all) did = await alone(o) || did; return did; })); };
    for (const m of grouped ? next.filter((m) => m.grouped) : next.slice(0, batch ? AT_ONCE : 1)) {
      // Fetched one after the other, on the round's 1 connection, and read side by side.
      try {
        const o = await this.fetched(m, (await mailbox(d.sql, Number(m.mailbox)))!, at);
        if (!o) { reads.push(Promise.resolve(true)); continue; }
        if (some.length && (!grouped || some[0]!.box.id !== o.box.id || some.length === IN_ONE || [...some, o].reduce((n, x) => n + x.c.text.length + x.c.files.reduce((k, f) => k + f.text.length, 0), 0) > MOST_IN_ONE)) start();
        some.push(o);
      } catch (e) { reads.push(wrong(m, e)); }
    }
    start();
    const did = await Promise.all(reads);
    // One that found no room beside the others is read next.
    if (!did.includes(true)) return false;
    this.held.delete(person);
    return batch ? "batch" : "new";
  }

  /** Counts a reading that failed on its mail: it is tried once more after the next look, then listed as not read (ML16). */
  private async failed(m: MailRow, reason: string): Promise<void> {
    this.d.log.write("error", "logMailFailed", { reason });
    await this.d.sql`update mails set tries = tries + 1, tried_at = ${this.d.clock.now()}, state = case when tries > 0 then 'unread' else state end where id = ${m.id} and state = 'new'`;
  }

  /** Fetches a mail with all its reader is told; null when it could not be fetched now. */
  private async fetched(m: MailRow, box: Mailbox, at: At): Promise<Fetched | null> {
    const { d } = this;
    const place = await placeOf(d.sql, m.id);
    const content = place && await at(box, async (imap) => { const c = await contentOf(imap, place, MOST_TEXT, d.sees ?? null); return c && { c, head: await imap.part(place, "HEADER", 1024 * 1024), answered: m.backlog_at !== null && await imap.replied(place), sent: await sentByThem(d, box, m, imap) }; }, true);
    if (!content) {
      // Not where the records say, or its mailbox broke off: read after the next look.
      if (place) await lookAgain(d.sql, box.id, place.path);
      await d.sql`update mails set tried_at = ${d.clock.now()} where id = ${m.id}`;
      return null;
    }
    const { c, head, answered, sent } = content;
    // An old mail may be read after a newer one, and says nothing new about that. In a run of several all have 1 list.
    const open = (await openMails(d.sql, box.person)).filter((o) => m.backlog_at === null || m.grouped || new Date(o.arrived_at) <= new Date(m.arrived_at));
    return { m, box, c, open, x: await contextOf(d, box, m, c, head, openFor(d, open), { answered, sent }) };
  }

  /** Has mails of one person read in 1 run, and stores what each came to: false when none may be read now. One of several with no answer is read by itself. */
  private async read(all: Fetched[], chat: ChatRow, setup: Admitted): Promise<boolean> {
    const { d } = this, one = all.length === 1, { x, box } = all[0]!, now = d.clock.now();
    // The open mails as they were when the first was fetched are what all their numbers mean.
    for (const o of all) { o.x.open = x.open; o.open = all[0]!.open; }
    const got = await asked(d, chat, setup, promptOf(...all as [Fetched]), (a) => { if (!one) return answersIn(a, all); const g = answerIn(a, x); return "wrong" in g ? g : [g]; });
    if ("waits" in got) {
      this.held.set(box.person, { until: now.getTime() + HELD_MS, why: got.waits });
      if (got.waits) await waits(d, box.person, got.waits);
      return false;
    }
    if (!("is" in got)) {
      if (!one) throw new Error("failed" in got ? got.failed : "");
      await this.failed(all[0]!.m, "failed" in got ? got.failed : line("logMailNoAnswer", { fields: got.none.join(", ") }));
      return true;
    }
    for (const [i, { m, box, c, x, open }] of all.entries()) {
      const g = got.is[i];
      if (!g) { if (!(await this.read([all[i]!], chat, setup))) return true; continue; }
      const row = async (id: number): Promise<MailRow | null> => open.find((o) => Number(o.id) === id && (m.backlog_at === null || new Date(o.arrived_at) <= new Date(m.arrived_at))) ?? null;
      const o = await outcomeOf(d, box, m, c, x, g.answer, row);
      await settle(d, box, m, o, (tx, mail, how) => joinMail(tx, mail, Number(m.id), how, d.clock.now()));
    }
    return true;
  }
}
/** Whether a mail that says it is from the person lies in their sent folder too, under the id it has: then they sent it themselves (ML53). */
async function sentByThem(d: MailRunDeps, box: Mailbox, m: MailRow, imap: Imap): Promise<boolean> {
  if (!m.message_id || !box.addresses.some((a) => a.toLowerCase() === m.sender.toLowerCase())) return false;
  const [sent] = await d.sql`select path, validity from mail_folders where mailbox = ${box.id} and role = 'sent'` as { path: string; validity: number }[];
  return !!sent && await imap.knows({ path: sent.path, validity: Number(sent.validity) }, m.message_id);
}

/** A mail as it was fetched, with the open mails its reader is told of. */
interface Fetched { m: MailRow; box: Mailbox; c: Content; x: Context; open: MailRow[] }

/** Notes how many mails lie in a mailbox's inbox, and how many of them unread, as its page and Status say it (ML43). */
async function noted(d: MailRunDeps, box: Mailbox, imap: Imap): Promise<void> {
  const { mails, unread } = await imap.inbox();
  await d.sql`update mailboxes set inbox = ${mails}, unread = ${unread} where id = ${box.id}`;
}

/** What a look showed of the person's own hand: a mail they answered or moved out of the inbox is done, one they put back stays (ML23 ML34). */
async function followed(d: MailRunDeps, box: Mailbox): Promise<void> {
  const { sql } = d;
  // An answer settles what waits for one. A mail that only waits to be seen may be older than the answer (ML65).
  for (const m of await sql`select distinct m.id from mails m join mailboxes b on b.id = m.mailbox join mails o on o.state = 'own' and o.arrived_at >= m.arrived_at
                              and exists (select 1 from mails x where (x.id = m.id or (x.item = m.id and x.live = 'with' and o.arrived_at >= x.arrived_at)) and x.message_id = any(o.refs)) join mailboxes w on w.id = o.mailbox and w.person = b.person
                            where b.person = ${box.person} and m.live = 'act' and m.state = 'told'` as { id: number }[]) await endTold(d, box.person, Number(m.id));
  const inInbox = sql`select p.mail from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mailbox = ${box.id} and f.role = 'inbox'`;
  await sql`update mails m set inboxed = true where m.mailbox = ${box.id} and m.live is not null and not m.inboxed and m.id in (${inInbox})`;
  for (const m of await sql`select m.id from mails m where m.mailbox = ${box.id} and m.state in ('told', 'unread') and m.live is not null and m.inboxed and m.id not in (${inInbox})` as { id: number }[]) await sql.begin(async (tx) => {
    await endMail(tx, Number(m.id), "moved", d.clock.now());
    // It is where they put it.
    await tx`update mails set filed_at = ${d.clock.now()} where id = ${m.id}`;
  });
  await sql`update mails m set live = 'hand', inboxed = true, ended = null, ended_at = null where m.mailbox = ${box.id} and m.live is null and m.filed_at is not null and m.gone_at is null and m.id in (${inInbox})`;
}

import type { ChatApp, Platform } from "../chat/app.ts";
import { toGeneral, type ChatRow } from "../chat/posts.ts";
import type { Admitted } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { answerAsked } from "./asked.ts";
import { boxName, enter, look, LOOK_MS, mailbox, mailboxes, type Mailbox, type MailRow } from "./boxes.ts";
import { count, countDue, mailWarnings } from "./check.ts";
import { contentOf, MOST_TEXT, placeOf } from "./content.ts";
import { fileMails, lookAgain, toFile } from "./file.ts";
import { endBatch } from "./debug.ts";
import { MailError, type Imap } from "./imap.ts";
import { contextOf, keyOut, openFor, openMails, outcomeOf, settle } from "./judge.ts";
import { answerIn, asked, mailChat, promptOf, readerOf, type ReadDeps } from "./reader.ts";
import { drawBoard, endMail, endTold, landed, passed, ping, post, taps, tellAll, tellUnread, waits } from "./tell.ts";
import { saveDue, saveSome } from "./save.ts";
import { sendDrafts } from "./send.ts";

// The mail loop of the main machine: for each person, one round after another of looking for new mail, reading it one at
// a time, telling all of a look together, and filing what nothing keeps in the inbox (ML11 ML15 ML31). Every step is
// written down as it is done, so a round that stops anywhere is gone on with by the next one.

export interface RunDeps extends ReadDeps { apps: Partial<Record<Platform, ChatApp>> }

/** How long a held reader waits before it is asked for again. */
const HELD_MS = 60_000;
/** How often what Status warns of is brought up to date. */
const WARN_MS = 60_000;
/** The most mails read before they are told, so a long queue does not hold up the first ones. */
const TOGETHER = 30;

/** `one` when the work is about 1 mail or 1 count alone. */
type At = <T>(box: Mailbox, work: (imap: Imap) => Promise<T>, one?: boolean) => Promise<T | null>;

export class MailRuns {
  /** Until when a person's reading waits, for a plan, a login or a full machine. */
  private readonly held = new Map<number, { until: number; why: Said | null }>();
  private warnedAt = -Infinity;
  private readonly d: RunDeps;
  constructor(d: RunDeps) { this.d = { ...d, sees: d.sees ?? Bun.which("tesseract", { PATH: d.turn.programs.path }) }; }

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
    once("mail-told", async () => {
      await taps(d);
      await landed(d.sql, d.clock.now());
      for (const person of people) { await passed(d, person); await ping(d, person); await drawBoard(d, d.apps, person); }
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
            if ((await at(box, (imap) => look(d, box, imap)).catch((e) => { if (e instanceof MailError) return lost(box, e); throw e; })) !== null) {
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
          if (await toFile(d.sql, seen, retry)) worked = (await at(seen, (imap) => fileMails(d, seen, imap, retry, stopped), true).catch((e) => {
            // It broke off on 1 mail, which is noted with it: the rest go on.
            if (e instanceof MailError) return true;
            throw e;
          })) ?? false;
        }
        const [n] = await d.sql`select count(*)::int as n from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'judged'` as { n: number }[];
        const readOne = n!.n < TOGETHER && !stopped() && await this.readNext(person, at, every);
        // A whole look is read before any of it is told, so mails of one matter come as one message.
        const told = !readOne && await tellAll(d, person);
        await tellUnread(d, person);
        worked ||= readOne || told;
        if (!worked) { await endBatch(d, person); worked = await this.save(person, at, every); }
      }
    } finally { for (const imap of open.values()) await imap.close().catch(() => {}); }
  }

  /** The next step of a copy made before the first move (ML52); false when there is none now. */
  private async save(person: number, at: At, every: number): Promise<boolean> {
    const { d } = this;
    for (const box of await mailboxes(d.sql, person)) {
      if (box.state !== "on" || box.away_since !== null || !saveDue(box, d.clock.now())) continue;
      if (await at(box, async (imap) => {
        const why = await saveSome(d, box, imap);
        // Nothing moves without the copy, so filing goes off; switched on again, the copy goes on from what is saved.
        if (why !== null) await d.sql.begin(async (tx) => {
          const chat = await mailChat(tx, person);
          await tx`update mailboxes set approved_at = null, saves = 'no' where id = ${box.id}`;
          if (chat) await post(tx, chat, "typeMailTold", "told", [], line("mailSaveFailed", { reason: why }), d.clock.now());
        });
        return true;
      }).catch(async (e) => {
        if (!(e instanceof MailError)) throw e;
        // Its host refused something the copy needs: tried again after the next look, not at once.
        d.log.write("error", "logMailFailed", { reason: e.message });
        await d.sql`update mailboxes set wait_until = ${new Date(d.clock.now().getTime() + every)} where id = ${box.id}`;
        return false;
      })) return true;
    }
    return false;
  }

  /** Reads the person's oldest new mail, and what a batch took only once every other one is told (ML15 ML65); false when there is none, or none can be read now. */
  private async readNext(person: number, at: At, every: number): Promise<boolean> {
    const { d } = this;
    const now = d.clock.now();
    if ((this.held.get(person)?.until ?? 0) > now.getTime()) return false;
    const chat = await mailChat(d.sql, person);
    const [m] = await d.sql`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and b.state = 'on' and b.away_since is null and m.state = 'new' and not m.bare and m.gone_at is null
                              and (m.tried_at is null or m.tried_at <= ${new Date(now.getTime() - every)})
                              and (m.backlog_at is null or not exists (select 1 from mails x join mailboxes y on y.id = x.mailbox where y.person = ${person} and x.state = 'judged' and x.backlog_at is null))
                              order by m.backlog_at is not null, m.arrived_at, m.id limit 1` as MailRow[];
    if (!chat || !m) return false;
    const reader = await readerOf(d, person);
    if (!reader) return false;
    const box = (await mailbox(d.sql, Number(m.mailbox)))!;
    // Whatever goes wrong from here on goes wrong with this one mail, so it holds up no other (ML16).
    try { return await this.readOne(m, box, chat, reader, at); } catch (e) {
      if (d.signal?.aborted) return false;
      await this.failed(m, e instanceof MailError ? e.message : String(e));
      return true;
    }
  }

  /** Counts a reading that failed on its mail: it is tried once more after the next look, then listed as not read (ML16). The subject of one nobody read may hold a key, so it is kept no longer (ML56). */
  private async failed(m: MailRow, reason: string): Promise<void> {
    this.d.log.write("error", "logMailFailed", { reason });
    await this.d.sql`update mails set tries = tries + 1, tried_at = ${this.d.clock.now()}, state = case when tries > 0 then 'unread' else state end, subject = case when tries > 0 then '' else subject end where id = ${m.id} and state = 'new'`;
  }

  private async readOne(m: MailRow, box: Mailbox, chat: ChatRow, setup: Admitted, at: At): Promise<boolean> {
    const { d } = this;
    const now = d.clock.now();
    const s = readSettings(d.home.settings).settings;
    const place = await placeOf(d.sql, m.id);
    const content = place && await at(box, async (imap) => { const c = await contentOf(imap, place, MOST_TEXT, d.sees ?? null); return c && { c, head: await imap.part(place, "HEADER", 1024 * 1024), answered: m.backlog_at !== null && await imap.replied(place) }; }, true);
    if (!content) {
      // Not where the records say, or its mailbox broke off: read after the next look.
      if (place) await lookAgain(d.sql, box.id, place.path);
      await d.sql`update mails set tried_at = ${now} where id = ${m.id}`;
      return true;
    }
    const { c, head, answered } = content;
    const open = await openMails(d.sql, box.person);
    const x = await contextOf(d, box, m, c, head, openFor(d, open));
    const wait = async (why: Said | null): Promise<boolean> => {
      this.held.set(box.person, { until: now.getTime() + HELD_MS, why });
      if (why) await waits(d, box.person, why);
      return false;
    };
    const got = await asked(d, chat, setup, promptOf(x, m, c), (a) => answerIn(a, x, keyOut));
    if ("waits" in got) return await wait(got.waits);
    this.held.delete(box.person);
    if ("failed" in got) { await this.failed(m, got.failed); return true; }
    if ("none" in got) { await this.failed(m, line("logMailNoAnswer", { fields: got.none.join(", ") })); return true; }
    const row = async (id: number): Promise<MailRow | null> => open.find((o) => Number(o.id) === id) ?? null;
    // Of what they sent before the mailbox was connected the Hub knows nothing, so an old mail's own mark says that it waits for no answer (ML65).
    const answer = answered && got.is.answer.needs === "reply" ? { ...got.is.answer, asks: "know" as const, by: null, needs: null } : got.is.answer;
    const o = await outcomeOf(d, box, m, c, x, answer, row);
    await settle(d, box, m, c, o, got.is.keys, (tx, mail, how) => endMail(tx, mail, how, now));
    return true;
  }
}

/** What a look showed of the person's own hand: a mail they answered or moved out of the inbox is done, one they put back stays (ML23 ML34). */
async function followed(d: RunDeps, box: Mailbox): Promise<void> {
  const { sql } = d;
  for (const m of await sql`select distinct coalesce(case when m.live = 'with' then m.item end, m.id) as id from mails m join mailboxes b on b.id = m.mailbox
                              join mails o on o.state = 'own' and m.message_id = any(o.refs) and o.arrived_at >= m.arrived_at join mailboxes w on w.id = o.mailbox and w.person = b.person
                            where b.person = ${box.person} and m.live is not null and m.live <> 'alarm' and m.state = 'told'` as { id: number }[]) await endTold(d, box.person, Number(m.id), "answered");
  const inInbox = sql`select p.mail from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mailbox = ${box.id} and f.role = 'inbox'`;
  await sql`update mails m set inboxed = true where m.mailbox = ${box.id} and m.live is not null and not m.inboxed and m.id in (${inInbox})`;
  for (const m of await sql`select m.id from mails m where m.mailbox = ${box.id} and m.state in ('told', 'unread') and m.live is not null and m.inboxed and m.id not in (${inInbox})` as { id: number }[]) await sql.begin(async (tx) => {
    await endMail(tx, Number(m.id), "moved", d.clock.now());
    // It is where they put it.
    await tx`update mails set filed_at = ${d.clock.now()} where id = ${m.id}`;
  });
  await sql`update mails m set live = 'hand', inboxed = true, ended = null, ended_at = null where m.mailbox = ${box.id} and m.live is null and m.filed_at is not null and m.gone_at is null and m.id in (${inInbox})`;
}

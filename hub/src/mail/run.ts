import type { ChatApp, Platform } from "../chat/app.ts";
import { toGeneral, type ChatRow } from "../chat/posts.ts";
import type { Admitted } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import { answerAsked } from "./asked.ts";
import type { Said } from "../store/store.ts";
import { dayOf, landed, lines, redraw, report, waits } from "./report.ts";
import { choices, mailChat, promptOf, read, readerOf, type ReadDeps } from "./reader.ts";
import { count, countDue, mailWarnings } from "./check.ts";
import { boxName, enter, look, mailbox, mailboxes, type Mailbox, type MailRow } from "./boxes.ts";
import { contentOf, placeOf } from "./content.ts";
import { firstRead, firstReadDue } from "./first.ts";
import { fileMails, lookAgain, toFile } from "./file.ts";
import { MailError, type Imap } from "./imap.ts";

// The mail loop of the main machine: for each person, one round after another of looking for new mail, reading it one at
// a time, reporting it and filing what was reported (ML11 ML15 ML31). Every step is written down as it is done, so a
// round that stops anywhere is gone on with by the next one.

export interface RunDeps extends ReadDeps { apps: Partial<Record<Platform, ChatApp>> }

/** How long a held reader waits before it is asked for again. */
const HELD_MS = 60_000;
/** How often what Status warns of is brought up to date. */
const WARN_MS = 60_000;
/** The most mails read before their lines are listed, so a long queue does not hold up the first ones' filing. */
const TOGETHER = 20;

type At = <T>(box: Mailbox, work: (imap: Imap) => Promise<T>) => Promise<T | null>;

export class MailRuns {
  /** Until when a person's reading waits, for a plan, a login or a full machine. */
  private readonly held = new Map<number, { until: number; why: Said | null }>();
  private warnedAt = -Infinity;
  constructor(private readonly d: RunDeps) {}

  /** Answers what the chats ask, and starts a round for each person with a mailbox, none twice at once. */
  async tick(once: (key: string, work: () => Promise<unknown>) => void): Promise<void> {
    await answerAsked(this.d, once);
    const now = this.d.clock.now().getTime();
    if (now - this.warnedAt >= WARN_MS) {
      this.warnedAt = now;
      await mailWarnings(this.d, (person) => this.held.get(person)?.why ?? null);
    }
    once("mail-posts", async () => { await landed(this.d.sql); await redraw(this.d, this.d.apps); });
    for (const person of new Set((await mailboxes(this.d.sql)).filter((b) => b.state === "on").map((b) => b.person))) once(`mail:${person}`, () => this.round(person));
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
    /** Works in a mailbox on this round's one connection to it. What its host refuses, or cannot do, is the caller's: it is about that one thing alone. */
    const at: At = async (box, work) => {
      try {
        if (open.get(box.id)?.over) open.delete(box.id);
        if (!open.has(box.id)) open.set(box.id, await enter(d.home, box));
        return await work(open.get(box.id)!);
      } catch (e) {
        if (!(e instanceof MailError) || e.trouble === "no") throw e;
        return await lost(box, e);
      }
    };
    try {
      for (let worked = true; worked && !stopped();) {
        worked = false;
        const every = readSettings(d.home.settings).settings.mailLook * 60_000;
        for (const { id } of await mailboxes(d.sql, person)) {
          const box = await mailbox(d.sql, id);
          if (!box || box.state !== "on") continue;
          const now = d.clock.now();
          if (box.tried_at === null || now.getTime() - new Date(box.tried_at).getTime() >= every) {
            await d.sql`update mailboxes set tried_at = ${now} where id = ${id}`;
            // A look that cannot be finished found out nothing, whatever stopped it.
            if ((await at(box, (imap) => look(d, box, imap)).catch((e) => { if (e instanceof MailError) return lost(box, e); throw e; })) !== null) await d.sql`update mailboxes set looked_at = ${d.clock.now()}, away_since = null, away_why = null, refused = false where id = ${id}`;
          }
          // Read again: the look may have ended out of reach, or the mailbox been removed on the Board meanwhile.
          const seen = await mailbox(d.sql, id);
          if (!seen || seen.away_since !== null) continue;
          if (seen.looked_at !== null && countDue(seen, d.clock.now())) await at(seen, (imap) => count(d, seen, imap)).catch(async (e) => {
            if (!(e instanceof MailError)) throw e;
            // Its host refused the count alone: mail goes on, and the numbers stay as they were until the next one.
            d.log.write("error", "logMailFailed", { reason: e.message });
            await d.sql`update mailboxes set counted_at = ${d.clock.now()} where id = ${id}`;
          });
          const retry = new Date(d.clock.now().getTime() - every);
          if (await toFile(d.sql, seen, retry)) worked = (await at(seen, (imap) => fileMails(d, seen, imap, retry, stopped))) ?? false;
        }
        const unlisted = Number((await d.sql`select count(*) as n from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and not m.listed and m.state in ('reported', 'unread')` as { n: number }[])[0]!.n);
        const readOne = unlisted < TOGETHER && !stopped() && await this.readNext(person, at, every);
        const listed = !readOne && unlisted > 0 && await lines(d, person);
        worked ||= readOne || listed;
        // The mail that was there before comes after every new one (ML07).
        if (!worked) worked = await this.firstStep(person, at);
      }
    } finally { for (const imap of open.values()) await imap.close().catch(() => {}); }
  }

  /** One step of a first read, or of what its proposal decided; false when there is none now. */
  private async firstStep(person: number, at: At): Promise<boolean> {
    const { d } = this;
    for (const box of await mailboxes(d.sql, person)) {
      if (box.state !== "on" || box.away_since !== null || !(await firstReadDue(d.sql, box))) continue;
      if (box.read_state === "asked" && (this.held.get(person)?.until ?? 0) > d.clock.now().getTime()) continue;
      const did = await at(box, (imap) => firstRead(d, box, imap));
      if (typeof did === "object" && did) this.held.set(person, { until: d.clock.now().getTime() + HELD_MS, why: did.waits });
      else if (did) return true;
    }
    return false;
  }

  /** Reads and reports the person's oldest new mail (ML15); false when there is none, or none can be read now. */
  private async readNext(person: number, at: At, every: number): Promise<boolean> {
    const { d } = this;
    const now = d.clock.now();
    if ((this.held.get(person)?.until ?? 0) > now.getTime()) return false;
    const chat = await mailChat(d.sql, person);
    const [m] = await d.sql`select m.* from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and b.state = 'on' and b.away_since is null and m.state = 'new' and m.gone_at is null
                              and (m.tried_at is null or m.tried_at <= ${new Date(now.getTime() - every)}) order by m.arrived_at, m.id limit 1` as MailRow[];
    if (!chat || !m) return false;
    const setup = await readerOf(d, person);
    if (!setup) return false;
    const box = (await mailbox(d.sql, Number(m.mailbox)))!;
    // Whatever goes wrong from here on goes wrong with this one mail, so it holds up no other (ML16).
    try { return await this.readOne(m, box, chat, setup, at); } catch (e) {
      if (d.signal?.aborted) return false;
      await this.failed(m, e instanceof MailError ? e.message : String(e));
      return true;
    }
  }

  /** Counts a reading that failed on its mail: it is tried once more after the next look, then listed as not read (ML16). */
  private async failed(m: MailRow, reason: string): Promise<void> {
    this.d.log.write("error", "logMailFailed", { reason });
    await this.d.sql`update mails set tries = tries + 1, tried_at = ${this.d.clock.now()}, state = case when tries > 0 then 'unread' else state end where id = ${m.id} and state = 'new'`;
  }

  private async readOne(m: MailRow, box: Mailbox, chat: ChatRow, setup: Admitted, at: At): Promise<boolean> {
    const { d } = this;
    const now = d.clock.now();
    const s = readSettings(d.home.settings).settings;
    const place = await placeOf(d.sql, m.id);
    const content = place && await at(box, (imap) => contentOf(imap, place, s.mailText));
    if (!content) {
      // Not where the records say, or its mailbox broke off: read after the next look.
      if (place) await lookAgain(d.sql, box.id, place.path);
      await d.sql`update mails set tried_at = ${now} where id = ${m.id}`;
      return true;
    }
    const choice = await choices(d.sql, box);
    const answer = await read(d, chat, setup, await promptOf(d.sql, box, m, content, choice, dayOf(now, s.timeZone)), choice);
    if ("waits" in answer) {
      this.held.set(box.person, { until: now.getTime() + HELD_MS, why: answer.waits });
      if (answer.waits) await waits(d, box.person, answer.waits);
      return false;
    }
    this.held.delete(box.person);
    if ("failed" in answer) await this.failed(m, answer.failed);
    else if ("verdict" in answer) await report(d, d.apps, box, m, answer.verdict, content);
    else await d.sql`update mails set state = 'unread' where id = ${m.id} and state = 'new'`;
    return true;
  }
}

import type { SQL } from "bun";
import { readSettings } from "../settings/settings.ts";
import type { Platform } from "../chat/app.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { LOOK_MS, type Mailbox, type MailRow } from "./boxes.ts";
import { keyPattern, maskOf, type Content } from "./content.ts";
import { domainOf, factsOf, ownerOf, PROVIDERS, type Facts } from "./facts.ts";
import { bold, envelope, unlinked } from "./parse.ts";
import type { Answer, Context, Open, ReadDeps } from "./reader.ts";
import { dayIn, nearer, pingAt, pingsOf, placeOf, shortDay, staysOf, type Judged, type Lead, type Needs } from "./rules.ts";
import { matterOf, mattersOf } from "./takes.ts";
import { closest } from "./words.ts";

// What becomes of a mail once it is read (ML13): the reader's answers, what no answer may pass, and the rules, stored at
// once. The guards are here, where nothing a mail or a person said can reach them: a sender the host disproved, an order
// to an assistant, changed bank details, a new way into an account, and a mail that would close what it may not.

const MINUTE = 60_000;

export const keyOut = (s: string, keys: string[]): string => keys.reduce((t, k) => t.replace(keyPattern(k), line("mailKeyOut")), s);

/** The mails that are open now, as the reader is shown them and may name; not those that only wait to be seen. */
export async function openMails(sql: SQL, person: number): Promise<(MailRow & { matter_name: string | null })[]> {
  return await sql`select m.*, coalesce(c.name, t.folder) as matter_name from mails m join mailboxes b on b.id = m.mailbox left join chats c on c.id = m.chat left join mail_matters t on t.id = (m.answer->>'matter')::bigint
                   where b.person = ${person} and (m.live in ('act', 'alarm') or (m.live = 'read' and m.answer->>'asks' = 'hold')) and m.gone_at is null order by m.arrived_at desc, m.id desc limit 40` as (MailRow & { matter_name: string | null })[];
}

const zoneOf = (d: ReadDeps): string => readSettings(d.home.settings).settings.timeZone;
/** Open mails as the reader is told of them. */
export const openFor = (d: ReadDeps, open: Awaited<ReturnType<typeof openMails>>): Open[] => open.map((o) => ({ id: Number(o.id), line: o.line!, arrived: dayIn(new Date(o.arrived_at), zoneOf(d)), by: o.answer!.by, matter: o.matter_name }));

/** All the reader is told beside a mail. */
export async function contextOf(d: ReadDeps, box: Mailbox, m: MailRow, c: Content, head: Buffer | null, open: Open[], answered = false): Promise<Context> {
  const { sql } = d;
  const own = (await sql`select addresses from mailboxes where person = ${box.person}` as { addresses: string[] }[]).flatMap((b) => b.addresses);
  const [{ name }] = await sql`select name from people where id = ${box.person}` as [{ name: string }];
  // Earlier mails of its own thread: those it says it answers, and those that answer the same.
  // Of an old mail also the later ones told already, which may have settled it (ML65).
  const thread = (await sql`select line, arrived_at > ${m.arrived_at} as later from mails where mailbox = ${box.id} and id <> ${m.id} and line is not null and state <> 'unread' and (arrived_at <= ${m.arrived_at} or ${m.backlog_at !== null})
                             and (message_id = any(${sql.array(m.refs, "text")}) or refs && ${sql.array([...m.refs, ...(m.message_id ? [m.message_id] : [])], "text")}) order by arrived_at desc limit 5` as { line: string; later: boolean }[]).map((r) => r.later ? line("mailReaderLater", { line: r.line }) : r.line);
  const facts: Facts = {
    ...await factsOf(sql, box.person, { id: Number(m.id), sender: m.sender, arrived_at: m.arrived_at, message_id: m.message_id }, head && envelope(head, own, box.host).replyTo, own, c.links),
    old: m.backlog_at !== null,
    answered: answered || (m.backlog_at !== null && !!m.message_id && (await sql`select 1 from mails o join mailboxes b on b.id = o.mailbox where b.person = ${box.person} and o.state = 'own' and ${m.message_id} = any(o.refs) and o.arrived_at >= ${m.arrived_at} limit 1`).length > 0),
    runs: c.attachments.filter((a) => a.runs).map((a) => a.name.slice(0, 80)), locked: c.attachments.filter((a) => a.locked).map((a) => a.name.slice(0, 80)), unread: c.attachments.filter((a) => !a.read && !a.runs && !a.locked).map((a) => a.name.slice(0, 80)),
  };
  return { person: name, today: dayIn(d.clock.now(), zoneOf(d)), own, matters: await mattersOf(sql, box.person), open, thread, ...await closest(sql, box.person, m), facts };
}

export interface Outcome { answer: Answer; judged: Judged; /** Its matter, when that has a row. */ matter: number | null; lead: (Lead & { id: number }) | null; line: string }

/** The answers with the guards laid over them. `row` gives a mail that is open, by its number. */
export async function outcomeOf(d: ReadDeps, box: Mailbox, m: MailRow, c: Content, x: Context, said: Answer, row: (id: number) => Promise<MailRow | null>): Promise<Outcome> {
  const a: Answer = { ...said };
  const before: Line[] = [], after: Line[] = [];
  const arrivedAt = new Date(m.arrived_at);
  // A sender the host disproved, or one that only claims to be the person, asks for nothing: it is told, and why (ML53).
  // The host's own junk, which it empties by itself, takes only what both the host and the reader found false (ML24).
  const false_ = m.proof === "failed" ? "mailFalse" : x.facts.self && m.proof !== "proven" ? "mailFalseSelf" : a.orders ? "mailOrders" : null;
  if (false_) Object.assign(a, { fake: m.proof === "failed" && said.kind === "junk", asks: "nothing", by: null, needs: null, kind: "junk", chat: null, matter: null, joins: null, effect: null, way: null, sure: "yes", bank: false } satisfies Partial<Answer>);
  const address = m.sender || line("mailNoSender");
  if (false_) before.push(line(false_, { address }));
  if (!false_) {
    if (x.facts.answered) {
      before.push(line("mailAnswered"));
      if (a.needs === "reply") Object.assign(a, { asks: "know", by: null, needs: null } satisfies Partial<Answer>);
    }
    // A day already past is as near as one can be.
    if (a.asks === "act" && a.by !== null && a.by !== "now" && a.by < x.today) a.by = "now";
    // A mail that says bank details changed comes with the warning before everything it asks (ML54).
    if (a.bank) { Object.assign(a, { asks: "act", by: "now", needs: "check", kind: a.kind === "advert" ? "notice" : a.kind }); before.push(line("mailBankChanged")); }
    // What the Hub did itself at this host, in the minutes it did it, is no question (ML55).
    const since = arrivedAt.getTime() - new Date(box.entered_at).getTime();
    if ((a.way === "app-password" || a.way === "sign-in") && m.proof === "proven" && (PROVIDERS[box.host] ?? []).includes(ownerOf(domainOf(m.sender))) && since > -5 * MINUTE && since < 15 * MINUTE) {
      Object.assign(a, { asks: "know", by: null, needs: null, way: null, root: false, joins: null, effect: null, sure: "yes" } satisfies Partial<Answer>);
      after.push(line("mailOwnDoing"));
    }
    if (a.way) Object.assign(a, { asks: "act", by: "now", needs: "check", chat: null, matter: null } satisfies Partial<Answer>);
  }
  // Of a false one the line is the Hub's own alone: neither the reader's words nor a file's name, which its sender chose.
  if (x.facts.runs.length && !false_) after.push(line("mailRuns", { names: x.facts.runs.slice(0, 3).map(unlinked).join(", ") }));
  // The Hub says itself what to do about bank details and accounts, never the mail.
  if (a.asks !== "act" || a.bank || a.way) a.step = null;
  if (a.step) after.unshift(needsLine(a, d.clock.now()));
  if (a.sure === "mail") before.push(line("mailDoubt"));
  let lead: Outcome["lead"] = null;
  if (a.joins !== null) {
    const t = await row(a.joins);
    if (t?.live && (a.effect === "adds" || mayEnd(m, a, t))) lead = { ...judgedOf(t.answer!, t.place === "matter"), arrived: dayIn(new Date(t.arrived_at), zoneOf(d)), live: t.live, place: t.place!, id: Number(t.id) };
    else Object.assign(a, { joins: null, effect: null } satisfies Partial<Answer>);
  }
  const own = matterOf(x.matters, a);
  const judged = judgedOf(a, !!own?.folder);
  return { answer: a, judged, matter: own?.id ?? null, lead, line: [...before, ...(false_ ? [] : [a.say]), ...after].join(" ") };
}

/**
 * Whether a mail may end the open one it names (ML22). Nothing but its person ends a "was this you?", and a warning about
 * an account or a bank account closes nothing: it is a matter of its own. Only a proven sender may, or at a host whose
 * check cannot be read the very same address, which anyone can write, so there no such warning is replaced either.
 */
const mayEnd = (m: MailRow, a: Answer, t: MailRow): boolean => t.live !== "alarm" && (m.proof === "proven" ? !(a.effect === "closes" && (a.way || a.bank))
  : m.proof === "none" && t.proof === "none" && m.sender !== "" && m.sender.toLowerCase() === t.sender.toLowerCase() && ![a, t.answer!].some((x) => x.way || x.bank));

/** "To do", with the day when there is one. */
export const needsKey = (a: Answer, now: Date): Line => a.by && a.by !== "now" ? line("mailDebugNeedsBy", { day: shortDay(new Date(a.by), "UTC", now) }) : line("mailDebugNeeds");
/** What a mail wants of its person, as its line ends with it. */
export const needsLine = (a: Answer, now: Date): Line => line("mailNeedsLine", { key: needsKey(a, now), step: a.step ?? "" });

const NEEDS = { reply: "mailNeedsReply", pay: "mailNeedsPay", send: "mailNeedsSend", decide: "mailNeedsDecide", check: "mailNeedsCheck" } as const satisfies Record<Needs, LineKey>;
/** The open step of a mail that is not over until its person says or does something, whatever that is (ML23); null for any other. */
export const stepOf = ({ answer: a }: Pick<MailRow, "answer">): string | null => !a ? line("mailStepUnread") : a.asks !== "act" ? null : a.step ?? line(a.bank ? "mailNeedsConfirm" : NEEDS[a.needs ?? "check"]);
/** That step as the first line of its message. */
export const todoLine = (m: Pick<MailRow, "answer">, platform: Platform, now: Date): string => { const step = stepOf(m); return step === null ? "" : bold(platform, `${m.answer ? needsKey(m.answer, now) : line("mailDebugNeeds")}: ${step}`); };

export const judgedOf = (a: Answer, folder: boolean): Judged => ({ asks: a.asks, by: a.by, kind: a.kind, fake: a.fake === true, chat: a.chat, folder, key: a.key !== null, alarm: a.way !== null, root: a.root, bank: a.bank, sure: a.sure !== "mail" });

/** What the rules make of an outcome, as the mail's row keeps it. An `old` mail makes no sound today (ML65). */
export function rowOf(o: Outcome, arrivedAt: Date, now: Date, zone: string, look: number, old = false) {
  const arrived = dayIn(arrivedAt, zone);
  const { judged: j, lead } = o;
  const adds = lead && o.answer.effect === "adds" ? lead : null;
  // What adds to an open mail makes no sound of its own, unless it brings a nearer day, or a warning about an account or a
  // bank account. A second question about the same new device is part of the first.
  const own = !adds || (j.alarm ? adds.live !== "alarm" : j.bank || j.root || nearer(j, arrived, adds));
  const place = placeOf(j, lead && o.answer.effect !== "closes" ? lead : null);
  const days = (o.answer.effect === "closes" ? [] : pingsOf(j, arrived, own)).filter((day) => !old || day > dayIn(now, zone));
  // The first one waits one more look, in case the next mail settles it. A question about an account does not.
  const pings = days.map((day) => { const at = pingAt(day, arrived, now, zone); return day <= arrived && !j.alarm ? new Date(at.getTime() + look) : at; });
  return { live: staysOf(j, adds), pings, place, place_matter: place === "matter" && j.folder ? o.matter : null, item: lead?.id ?? null };
}

/** Stores what a mail came to, and what it does to the one it joins. Told later, with all of the same look (ML21). */
export async function settle(d: ReadDeps, box: Mailbox, m: MailRow, c: Content, o: Outcome, keys: string[], end: (tx: SQL, mail: number, how: "closed" | "replaced") => Promise<void>): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const now = d.clock.now();
  const r = rowOf(o, new Date(m.arrived_at), now, s.timeZone, LOOK_MS, m.backlog_at !== null);
  await d.sql.begin(async (tx) => {
    const [was] = await tx`select state from mails where id = ${m.id} for update` as { state: string }[];
    if (was?.state !== m.state) return;
    const matter = r.place === "matter" ? r.place_matter ?? (await tx`select place_matter from mails where id = ${r.item}` as { place_matter: number | null }[])[0]?.place_matter ?? null : null;
    // The one it would wait with may have ended while this one was read.
    const live = r.live === "with" && !(await tx`select 1 from mails where id = ${r.item} and live is not null`).length ? "read" : r.live;
    await tx`update mails set state = 'judged', answer = ${o.answer}, mask = ${keys.length ? maskOf(c, keys) : null}, line = ${o.line}, subject = ${keyOut(m.subject, keys)}, item = ${r.item}, chat = ${o.answer.chat}, place = case when kept then place else ${r.place} end, place_matter = case when kept then place_matter else ${matter}::bigint end,
               live = ${live}, inboxed = exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${m.id} and f.role = 'inbox'), pings = ${tx.array(r.pings.map((p) => p.toISOString()), "timestamptz")} where id = ${m.id}`;
    if (o.lead && o.answer.effect === "closes") await end(tx, o.lead.id, "closed");
    if (o.lead && o.answer.effect === "replaces") await end(tx, o.lead.id, "replaced");
  });
}


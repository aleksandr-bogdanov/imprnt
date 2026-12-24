import type { SQL } from "bun";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import type { Mailbox, MailRow } from "./boxes.ts";
import { keyPattern, maskOf, type Content } from "./content.ts";
import { bankOf, domainOf, factsOf, ibans, ownerOf, PROVIDERS, type Facts } from "./facts.ts";
import { envelope } from "./parse.ts";
import type { Answer, Context, Doubt, Open, ReadDeps } from "./reader.ts";
import { dayIn, endOf, nearer, pingAt, pingsOf, placeOf, staysOf, type Judged, type Lead } from "./rules.ts";
import { matterOf, mattersOf } from "./takes.ts";
import { closest } from "./words.ts";

// What becomes of a mail once it is read (ML13): the reader's answers, what no answer may pass, and the rules, stored at
// once. The guards are here, where nothing a mail or a person said can reach them: a sender the host disproved, an order
// to an assistant, changed bank details, a new way into an account, and a mail that would close what it may not.

const MINUTE = 60_000;

export const keyOut = (s: string, keys: string[]): string => keys.reduce((t, k) => t.replace(keyPattern(k), line("mailKeyOut")), s);

/** The mails that are open now, as the reader is shown them and may name. */
export async function openMails(sql: SQL, person: number): Promise<(MailRow & { matter_name: string | null })[]> {
  return await sql`select m.*, coalesce(c.name, t.folder) as matter_name from mails m join mailboxes b on b.id = m.mailbox left join chats c on c.id = m.chat left join mail_matters t on t.id = (m.answer->>'matter')::bigint
                   where b.person = ${person} and m.live in ('act', 'hold', 'alarm', 'unsure') and m.gone_at is null order by m.arrived_at desc, m.id desc limit 40` as (MailRow & { matter_name: string | null })[];
}

const zoneOf = (d: ReadDeps): string => readSettings(d.home.settings).settings.timeZone;

/** All the reader is told beside a mail. */
export async function contextOf(d: ReadDeps, box: Mailbox, m: MailRow, c: Content, head: Buffer | null, open: Open[]): Promise<Context> {
  const { sql } = d;
  const own = (await sql`select addresses from mailboxes where person = ${box.person}` as { addresses: string[] }[]).flatMap((b) => b.addresses);
  const [{ name }] = await sql`select name from people where id = ${box.person}` as [{ name: string }];
  // Earlier mails of its own thread: those it says it answers, and those that answer the same.
  const thread = (await sql`select line from mails where mailbox = ${box.id} and id <> ${m.id} and line is not null
                             and (message_id = any(${sql.array(m.refs, "text")}) or refs && ${sql.array([...m.refs, ...(m.message_id ? [m.message_id] : [])], "text")}) order by arrived_at desc limit 5` as { line: string }[]).map((r) => r.line);
  const e = head ? envelope(head, own) : { replyTo: null, to: m.sent_to };
  const facts: Facts = {
    ...await factsOf(sql, box.person, { id: Number(m.id), sender: m.sender, arrived_at: m.arrived_at, message_id: m.message_id }, { replyTo: e.replyTo, to: e.to }, own, c.links),
    runs: c.attachments.filter((a) => a.runs).map((a) => a.name.slice(0, 80)), unread: c.attachments.filter((a) => !a.read && !a.runs).map((a) => a.name.slice(0, 80)),
  };
  return { person: name, today: dayIn(d.clock.now(), zoneOf(d)), own, matters: await mattersOf(sql, box.person), open, thread, ...await closest(sql, box.person, m), facts };
}

export interface Outcome { answer: Answer; judged: Judged; /** Its matter, when that has a row. */ matter: number | null; lead: (Lead & { id: number }) | null; line: string; payees: string[] }

/** The answers with the guards laid over them. `row` gives a mail that is open, by its number. */
export async function outcomeOf(d: ReadDeps, box: Mailbox, m: MailRow, c: Content, x: Context, said: Answer, doubt: Doubt | null, row: (id: number) => Promise<MailRow | null>): Promise<Outcome> {
  const { sql } = d;
  const a: Answer = { ...said };
  const before: Line[] = [], after: Line[] = [];
  const arrivedAt = new Date(m.arrived_at);
  // A sender the host disproved, or one that only claims to be the person, asks for nothing: it is told, and why (ML53).
  // The host's own junk, which it empties by itself, takes only what both the host and the reader found false (ML24).
  const false_ = m.proof === "failed" ? "mailFalse" : x.facts.self && m.proof !== "proven" ? "mailFalseSelf" : a.orders ? "mailOrders" : null;
  if (false_) Object.assign(a, { fake: m.proof === "failed" && said.kind === "junk", asks: "nothing", by: null, kind: "junk", chat: null, matter: null, joins: null, effect: null, way: null, sure: "yes", bank: false } satisfies Partial<Answer>);
  if (false_) before.push(line(false_, { address: m.sender }));
  let payees: string[] = [];
  if (!false_) {
    if (doubt?.way) a.way ??= doubt.way;
    if (doubt?.loses && a.sure === "yes") a.sure = "mail";
    // Bank details that differ from the ones before, or a mail about just that, come before everything it asks (ML54).
    const found = ibans([c.text, ...c.files.map((f) => f.text)].join("\n"));
    const bank = a.kind === "receipt" || a.bank ? await bankOf(sql, box.person, a.payee, m.sender, found) : "same";
    if (bank === "changed" || a.bank) { Object.assign(a, { asks: "act", by: "now", kind: a.kind === "advert" ? "notice" : a.kind }); before.push(line("mailBankChanged")); if (found.length) a.ibans = found; } else if (bank === "first" && a.asks === "act") after.push(line("mailBankFirst"));
    // One changed is remembered only once its person is done with it, so a second false one is no known one.
    if (m.proof === "proven" && bank !== "changed" && !a.bank) payees = found;
    // 3 codes or links to reset within an hour are somebody at the door (ML55).
    if (a.key === "code" || a.key === "link") {
      const [n] = await sql`select count(*)::int as n from mails m join mailboxes b on b.id = m.mailbox where b.person = ${box.person} and m.id <> ${m.id} and m.answer->>'key' in ('code', 'link')
                              and m.arrived_at between ${new Date(arrivedAt.getTime() - 60 * MINUTE)} and ${arrivedAt}` as { n: number }[];
      if (n!.n >= 2 && !a.way) { a.way = "other"; before.push(line("mailBurst", { n: n!.n + 1 })); }
    }
    // What the Hub did itself at this host, in the minutes it did it, is no question (ML55).
    const since = arrivedAt.getTime() - new Date(box.entered_at).getTime();
    if ((a.way === "app-password" || a.way === "sign-in") && m.proof === "proven" && (PROVIDERS[box.host] ?? []).includes(ownerOf(domainOf(m.sender))) && since > -5 * MINUTE && since < 15 * MINUTE) {
      Object.assign(a, { asks: "know", by: null, way: null, root: false, joins: null, effect: null, sure: "yes" } satisfies Partial<Answer>);
      after.push(line("mailOwnDoing"));
    }
    if (a.way) Object.assign(a, { asks: "act", by: "now", chat: null, matter: null } satisfies Partial<Answer>);
    if (x.facts.given) after.push(line("mailGiven", { address: x.facts.to!, domain: x.facts.given }));
    if (x.facts.like) after.push(line("mailLike", { domain: x.facts.like }));
    if (m.proof === "unknown" && a.asks !== "nothing") after.push(line("mailUnproven", { address: m.sender }));
  }
  // Of a false one the line is the Hub's own alone: neither the reader's words nor a file's name, which its sender chose.
  if (x.facts.runs.length && !false_) after.push(line("mailRuns", { names: x.facts.runs.slice(0, 3).join(", ") }));
  if (a.sure === "mail") before.push(line("mailDoubt"));
  let lead: Outcome["lead"] = null;
  if (a.joins !== null) {
    const t = await row(a.joins);
    // Only a sender the host proved may end what is open, and nothing but its person ends a "was this you?".
    if (t?.live && (a.effect === "adds" || (m.proof === "proven" && t.live !== "alarm"))) lead = { ...judgedOf(t.answer!, t.place === "matter"), arrived: dayIn(new Date(t.arrived_at), zoneOf(d)), live: t.live, place: t.place!, id: Number(t.id) };
    else Object.assign(a, { joins: null, effect: null } satisfies Partial<Answer>);
  }
  const own = matterOf(x.matters, a);
  const judged = judgedOf(a, !!own?.folder);
  return { answer: a, judged, matter: own?.id ?? null, lead, payees, line: [...before, ...(false_ ? [] : [a.say]), ...after].join(" ") };
}

export const judgedOf = (a: Answer, folder: boolean): Judged => ({ asks: a.asks, by: a.by, kind: a.kind, fake: a.fake === true, chat: a.chat, folder, key: a.key !== null, alarm: a.way !== null, root: a.root, sure: a.sure !== "mail" });

/** What the rules make of an outcome, as the mail's row keeps it. */
export function rowOf(o: Outcome, arrivedAt: Date, now: Date, zone: string, look: number) {
  const arrived = dayIn(arrivedAt, zone);
  const { judged: j, lead } = o;
  const adds = lead && o.answer.effect === "adds" ? lead : null;
  // One that closes an open mail stays no longer than that one does.
  const stays = o.answer.effect === "closes" ? null : staysOf(j, arrived, adds);
  const own = !adds || nearer(j, arrived, adds) || j.alarm;
  const place = placeOf(j, lead && o.answer.effect !== "closes" ? lead : null);
  const days = stays ? pingsOf(j, arrived, own) : [];
  // The first one waits one more look, in case the next mail settles it. A question about an account does not.
  const pings = days.map((day) => { const at = pingAt(day, arrived, now, zone); return day <= arrived && !j.alarm ? new Date(at.getTime() + look) : at; });
  return { live: stays?.live ?? null, until: stays?.until ? endOf(stays.until, zone) : null, pings, place, place_matter: place === "matter" && j.folder ? o.matter : null, item: lead?.id ?? null };
}

/** Stores what a mail came to, and what it does to the one it joins. Told later, with all of the same look (ML21). */
export async function settle(d: ReadDeps, box: Mailbox, m: MailRow, c: Content, o: Outcome, keys: string[], end: (tx: SQL, mail: number, how: "closed" | "replaced") => Promise<void>): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const now = d.clock.now();
  const r = rowOf(o, new Date(m.arrived_at), now, s.timeZone, s.mailLook * MINUTE);
  await d.sql.begin(async (tx) => {
    const [was] = await tx`select state from mails where id = ${m.id} for update` as { state: string }[];
    if (was?.state !== "new") return;
    const matter = r.place === "matter" ? r.place_matter ?? (await tx`select place_matter from mails where id = ${r.item}` as { place_matter: number | null }[])[0]?.place_matter ?? null : null;
    // The one it would wait with may have ended while this one was read.
    const live = r.live === "with" && !(await tx`select 1 from mails where id = ${r.item} and live is not null`).length ? null : r.live;
    await tx`update mails set state = 'judged', answer = ${o.answer}, mask = ${keys.length ? maskOf(c, keys) : null}, line = ${o.line}, subject = ${keyOut(m.subject, keys)}, item = ${r.item}, chat = ${o.answer.chat}, place = case when kept then place else ${r.place} end, place_matter = case when kept then place_matter else ${matter}::bigint end,
               live = ${live}, until = ${r.until}, pings = ${tx.array(r.pings.map((p) => p.toISOString()), "timestamptz")} where id = ${m.id}`;
    if (o.lead && o.answer.effect === "closes") await end(tx, o.lead.id, "closed");
    if (o.lead && o.answer.effect === "replaces") await end(tx, o.lead.id, "replaced");
    for (const iban of o.payees) await tx`insert into mail_banks (person, owner, payee, iban, at) values (${box.person}, ${ownerOf(domainOf(m.sender))}, ${o.answer.payee}, ${iban}, ${now}) on conflict do nothing`;
  });
}

/** Whether a mail leaves with no sound, so a second reader looks at it (ML57). */
export const leavesSilently = (o: Outcome, now: Date, zone: string, arrivedAt: Date): boolean => {
  const r = rowOf(o, arrivedAt, now, zone, 0);
  return r.live === null && r.pings.length === 0 && o.answer.kind !== "junk";
};

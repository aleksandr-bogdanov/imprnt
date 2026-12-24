import type { SQL } from "bun";
import { resolve4, resolve6 } from "node:dns/promises";
import type { Envelope } from "./parse.ts";

// What code can know exactly about a mail, for the reader and for the guards no answer of it may pass (ML53): the host's
// verdict on the sender, addresses and links that differ, senders never seen before or made to look like one that was,
// bank details against earlier ones, and which address of the person a sender was given.

export interface Facts {
  /** The first mail from this address in the person's mailboxes. */
  first: boolean;
  /** The domain answers go to, when it is not the sender's. */
  replies: string | null;
  /** The hosts its links lead to, but the sender's own. */
  links: string[];
  /** A known sender's domain that this one is nearly spelled as. */
  like: string | null;
  /** The person's address it came to, and the one domain that address had been given to when this sender is another. */
  to: string | null; given: string | null;
  /** It says it is from the person themselves. */
  self: boolean;
  /** A key that names the program only: what it carries that can only be run, and what could not be read. */
  runs: string[]; unread: string[];
}

export const domainOf = (address: string): string => address.slice(address.lastIndexOf("@") + 1).toLowerCase();
/** The part of a host its owner registered, near enough to compare two: its last 2 labels, or 3 under a short second one such as co.uk. */
export function ownerOf(host: string): string {
  const l = host.toLowerCase().replace(/\.$/, "").split(".");
  return l.slice(l.length > 2 && l.at(-1)!.length === 2 && l.at(-2)!.length <= 3 ? -3 : -2).join(".");
}

/** How many letters 2 names differ by, at most 3. */
function differ(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let k = 1; k <= b.length; k++) next.push(Math.min(row[k]! + 1, next[k - 1]! + 1, row[k - 1]! + (a[i - 1] === b[k - 1] ? 0 : 1)));
    row = next;
  }
  return Math.min(3, row[b.length]!);
}
/** The known domain another is nearly spelled as: 1 letter off, 2 in a long name. */
export function alike(domain: string, known: string[]): string | null {
  const own = ownerOf(domain);
  if (known.some((k) => ownerOf(k) === own)) return null;
  return known.map(ownerOf).find((k) => k.length >= 6 && differ(own, k) <= (k.length >= 12 ? 2 : 1)) ?? null;
}

/** What the person's earlier mails say about this one's sender and address. */
export async function factsOf(sql: SQL, person: number, mail: { id: number; sender: string; arrived_at: Date; message_id: string | null }, e: Pick<Envelope, "replyTo" | "to">, own: string[], links: string[]): Promise<Omit<Facts, "runs" | "unread">> {
  const domain = domainOf(mail.sender);
  const earlier = sql`from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.id <> ${mail.id} and m.arrived_at <= ${mail.arrived_at} and m.sender <> ''`;
  const seen = (await sql`select 1 ${earlier} and lower(m.sender) = ${mail.sender.toLowerCase()} limit 1`).length > 0;
  // Junk teaches nobody who the known senders are.
  const known = (await sql`select distinct lower(split_part(m.sender, '@', 2)) as d ${earlier} and m.answer->>'kind' is distinct from 'junk' and m.proof is distinct from 'failed'` as { d: string }[]).map((r) => r.d).filter(Boolean);
  const to = e.to ?? null;
  // An address is one sender's when each of its first mails came from there; one that everybody writes to is nobody's.
  const had = to ? (await sql`select lower(split_part(m.sender, '@', 2)) as d ${earlier} and m.sent_to = ${to} and m.answer->>'kind' is distinct from 'junk'` as { d: string }[]).map((r) => ownerOf(r.d)) : [];
  const given = had.length >= 3 && new Set(had).size === 1 && had[0] !== ownerOf(domain) ? had[0]! : null;
  return {
    first: !seen, replies: e.replyTo && ownerOf(domainOf(e.replyTo)) !== ownerOf(domain) ? domainOf(e.replyTo) : null,
    links: [...new Set(links.filter((h) => ownerOf(h) !== ownerOf(domain)))].slice(0, 10), like: alike(domain, known), to, given,
    // A note they sent themselves is in their sent mail too, under an id nobody else knows.
    self: own.some((a) => a.toLowerCase() === mail.sender.toLowerCase()) && !(mail.message_id && (await sql`select 1 from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'own' and m.message_id = ${mail.message_id} limit 1`).length),
  };
}

/** The bank accounts (IBAN) a text names, by their own check digits, so no other long number passes for one. */
export function ibans(text: string): string[] {
  const out = new Set<string>();
  for (const [found] of text.toUpperCase().matchAll(/\b[A-Z]{2}\d{2}(?:[  ]?[A-Z0-9]){11,30}\b/g)) {
    const all = found.replace(/[\s ]/g, "");
    // Words after it may have been taken along: the longest beginning that checks is it.
    for (let n = Math.min(34, all.length); n >= 15; n--) if (checks(all.slice(0, n))) { out.add(all.slice(0, n)); break; }
  }
  return [...out];
}
function checks(iban: string): boolean {
  let rest = 0;
  for (const c of iban.slice(4) + iban.slice(0, 4)) for (const d of /\d/.test(c) ? c : String(c.charCodeAt(0) - 55)) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}

/** A payee's bank details in a mail against those it had before: the same or none, its first, or others than before. */
export async function bankOf(sql: SQL, person: number, payee: string | null, sender: string, found: string[]): Promise<"same" | "first" | "changed"> {
  if (!found.length) return "same";
  const had = (await sql`select iban from mail_banks where person = ${person} and (owner = ${ownerOf(domainOf(sender))} or (${payee}::text is not null and lower(payee) = lower(${payee})))` as { iban: string }[]).map((r) => r.iban);
  return !had.length ? "first" : found.every((i) => had.includes(i)) ? "same" : "changed";
}

/** The mail programs' own hosts: whose notice of a new sign-in the Hub may have caused by connecting (ML55). */
export const PROVIDERS: Record<string, string[]> = { "imap.mail.me.com": ["apple.com", "icloud.com"], "imap.gmail.com": ["google.com"], "imap.yandex.com": ["yandex.com", "yandex.ru"] };

/** Whether an address a stranger gave is a public host, so a press never makes the Hub call into the household's own network. */
export async function publicHost(host: string): Promise<boolean> {
  const all = [...await resolve4(host).catch(() => [] as string[]), ...await resolve6(host).catch(() => [] as string[])];
  return all.length > 0 && all.every((a) => a.includes(":") ? /^2[0-9a-f]{3}:/i.test(a) || /^3[0-9a-f]{3}:/i.test(a)
    : !/^(?:0|10|127|169\.254|192\.168|192\.0\.0|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.1[89]|2(?:2[4-9]|[3-5]\d))\./.test(a));
}

import type { SQL } from "bun";
import { resolve4, resolve6 } from "node:dns/promises";

// What code can know exactly about a mail, for the reader and for the guards no answer of it may pass (ML53): the host's
// verdict on the sender, addresses and links that differ, and senders never seen before.

export interface Facts {
  /** The first mail from this address in the person's mailboxes. */
  first: boolean;
  /** The domain answers go to, when it is not the sender's. */
  replies: string | null;
  /** The hosts its links lead to, but the sender's own. */
  links: string[];
  /** It says it is from the person themselves. */
  self: boolean;
  /** The person answered it since. Known of an old mail alone: what becomes of a new one is followed (ML23 ML65). */
  answered: boolean;
  /** It came before its mailbox was connected and is sorted only now (ML65). */
  old: boolean;
  /** A key that names the program only: what it carries that can only be run, and what could not be read. */
  runs: string[]; unread: string[]; locked: string[];
}

export const domainOf = (address: string): string => address.slice(address.lastIndexOf("@") + 1).toLowerCase();
/** The part of a host its owner registered, near enough to compare two: its last 2 labels, or 3 under a short second one such as co.uk. */
export function ownerOf(host: string): string {
  const l = host.toLowerCase().replace(/\.$/, "").split(".");
  return l.slice(l.length > 2 && l.at(-1)!.length === 2 && l.at(-2)!.length <= 3 ? -3 : -2).join(".");
}

/** What the person's earlier mails say about this one's sender. */
export async function factsOf(sql: SQL, person: number, mail: { id: number; sender: string; arrived_at: Date; message_id: string | null }, replyTo: string | null, own: string[], links: string[]): Promise<Omit<Facts, "runs" | "unread" | "locked" | "answered" | "old">> {
  const domain = domainOf(mail.sender);
  return {
    first: !(await sql`select 1 from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.id <> ${mail.id} and m.arrived_at <= ${mail.arrived_at} and lower(m.sender) = ${mail.sender.toLowerCase()} limit 1`).length,
    replies: replyTo && ownerOf(domainOf(replyTo)) !== ownerOf(domain) ? domainOf(replyTo) : null,
    links: [...new Set(links.filter((h) => ownerOf(h) !== ownerOf(domain)))].slice(0, 10),
    // A note they sent themselves is in their sent mail too, under an id nobody else knows.
    self: own.some((a) => a.toLowerCase() === mail.sender.toLowerCase()) && !(mail.message_id && (await sql`select 1 from mails m join mailboxes b on b.id = m.mailbox where b.person = ${person} and m.state = 'own' and m.message_id = ${mail.message_id} limit 1`).length),
  };
}

/** The mail programs' own hosts: whose notice of a new sign-in the Hub may have caused by connecting (ML55). */
export const PROVIDERS: Record<string, string[]> = { "imap.mail.me.com": ["apple.com", "icloud.com"], "imap.gmail.com": ["google.com"], "imap.yandex.com": ["yandex.com", "yandex.ru"] };

/** Whether an address a stranger gave is a public host, so a press never makes the Hub call into the household's own network. */
export async function publicHost(host: string): Promise<boolean> {
  const all = [...await resolve4(host).catch(() => [] as string[]), ...await resolve6(host).catch(() => [] as string[])];
  return all.length > 0 && all.every((a) => a.includes(":") ? /^2[0-9a-f]{3}:/i.test(a) || /^3[0-9a-f]{3}:/i.test(a)
    : !/^(?:0|10|127|169\.254|192\.168|192\.0\.0|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.1[89]|2(?:2[4-9]|[3-5]\d))\./.test(a));
}

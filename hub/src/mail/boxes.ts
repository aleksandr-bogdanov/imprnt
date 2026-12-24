import type { SQL } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import type { Home } from "../home.ts";
import type { Log } from "../log.ts";
import { removeSecret, setSecret } from "../secrets/store.ts";
import { settleWarnings } from "../store/store.ts";
import { line, type Line } from "../text/catalog.ts";
import { MailError, type Folder, type Head, type Imap, type Numbered } from "./imap.ts";
import { settleMoves } from "./file.ts";
import { doorReady, enterBy, forget, keep, type Record as Kept } from "./keys.ts";
import { cut, envelope, printOf, type Proof } from "./parse.ts";
import type { Mask } from "./content.ts";
import type { Answer } from "./reader.ts";
import type { Live, Place } from "./rules.ts";
import type { Trial } from "./trial.ts";

// A person's mailboxes (ML02 to ML04) and the look that finds what is new in them (ML11 ML12). Every sign-in to a
// mailbox is made here, by the Hub's own code on the main machine.

export interface Mailbox {
  id: number; person: number; host: string; port: number; sign_in: string; addresses: string[]; state: "on" | "paused";
  /** What stands for its password at the keeper. */ door: string;
  trial: "none" | "asked" | "proposed" | "answered" | "withdrawn"; connected_at: Date; entered_at: Date; tried_at: Date | null; looked_at: Date | null;
  prefix: string; saves: "first" | "done" | "no"; away_since: Date | null; away_why: string | null; refused: boolean; question: number | null; counted_at: Date | null; received: number; reported: number; waiting: number;
}

export interface MailDeps { sql: SQL; home: Home; clock: Clock; machine: string; log: Log }

/** The hosts a person picks from; any other is typed as a server's name. */
export const HOSTS = { icloud: "imap.mail.me.com", gmail: "imap.gmail.com", yandex: "imap.yandex.com" } as const;
/** IMAP over TLS (RFC 8314). */
export const MAIL_PORT = 993;

/** The file in a home that names the tests' own host, read only with IMPRNT_HUB_FAKES=1 and only on this machine's loopback. */
export const FAKE_MAIL = "fake-mail.json";
function serverOf(home: Home, box: { host: string; port: number }): Pick<Kept, "host" | "port" | "secure"> {
  const file = join(home.root, FAKE_MAIL);
  if (process.env.IMPRNT_HUB_FAKES === "1" && existsSync(file)) {
    const port = (JSON.parse(readFileSync(file, "utf8")) as Record<string, number>)[box.host];
    if (port) return { host: "127.0.0.1", port, secure: false };
  }
  return { host: box.host, port: box.port, secure: true };
}

export const passwordOf = (box: { person: number; id: number }): string => `mailboxes/${box.person}/${box.id}`;

/** How a mailbox is called everywhere a person reads it: its first address. */
export const boxName = (box: { addresses: string[] }): string => box.addresses[0]!;

/** What a warning about a mailbox is about: it also says whose page has what to do. */
export const subjectOf = (box: Mailbox): string => `${box.person}/${box.id}`;

/** Signs in to a mailbox, by the keeper of its password. */
export const enter = (home: Home, box: Pick<Mailbox, "door">): Promise<Imap> => enterBy(home, box.door);

export async function mailboxes(sql: SQL, person?: number): Promise<Mailbox[]> {
  const rows = await sql`select * from mailboxes where ${person ?? null}::int is null or person = ${person ?? null} order by id` as Mailbox[];
  return rows.map((r) => ({ ...r, id: Number(r.id), person: Number(r.person) }));
}
export async function mailbox(sql: SQL, id: number): Promise<Mailbox | null> { return (await mailboxes(sql)).find((b) => b.id === id) ?? null; }

interface NewMailbox { host: string; port?: number; signIn: string; addresses: string[]; password: string }

/** What is wrong with what a person typed, or null. */
function wrong(n: NewMailbox): Line | null {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(n.host) || !Number.isInteger(n.port ?? MAIL_PORT) || (n.port ?? MAIL_PORT) < 1 || (n.port ?? MAIL_PORT) > 65535) return line("mailBadHost");
  if (!n.signIn.trim() || /[\r\n]/.test(n.signIn)) return line("mailBadSignIn");
  if (!n.addresses.length || !n.addresses.every((a) => /^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/.test(a))) return line("mailBadAddress");
  if (!n.password || /[^\x20-\x7e]/.test(n.password)) return line("mailBadPassword");
  return null;
}

/** Why a sign-in did not work, as the person who typed it is told. */
const whyNot = (e: unknown, host: string): Line => !(e instanceof MailError) ? line("mailNotReached", { host, reason: line("reasonUnexpected") })
  : e.trouble === "refused" ? line("mailRefused", { host }) : line("mailNotReached", { host, reason: e.message });

/** The folders the Hub looks in (ML11): all but drafts and those that only show other folders' mails. Of sent mail it takes what is new alone, to see its person's answers. All Mail comes last, so a mail that is new in the inbox is seen there first. */
const looked = (folders: Folder[]): Folder[] => folders.filter((f) => f.opens && !["drafts", "view"].includes(f.role ?? "")).sort((a, b) => Number(a.role === "all") - Number(b.role === "all"));

/**
 * Connects a mailbox (ML02): signs in once, and keeps it only when that worked and its host can move a mail safely.
 * Every folder's next number is kept with it, so what arrives from here on is new (ML10). Nothing in the mailbox changes.
 */
export async function connectMailbox(d: MailDeps, person: number, n: NewMailbox): Promise<{ id: number } | { why: Line }> {
  const given = { ...n, host: n.host.trim().toLowerCase(), signIn: n.signIn.trim(), addresses: n.addresses.map((a) => a.trim().toLowerCase()).filter(Boolean), password: n.password.trim() };
  const why = wrong(given);
  if (why) return { why };
  const port = given.port ?? MAIL_PORT;
  if ((await d.sql`select 1 from mailboxes where person = ${person} and host = ${given.host} and sign_in = ${given.signIn}`).length) return { why: line("mailAlready", { mailbox: given.addresses[0]! }) };
  if (!(await doorReady(d.home))) return { why: line("mailDoorMissing") };
  let imap: Imap | null = null, door: string | null = null, made = false;
  try {
    door = await keep(d.home, { ...serverOf(d.home, { host: given.host, port }), name: given.signIn, password: given.password });
    imap = await enterBy(d.home, door);
    if (!imap.canMove) return { why: line("mailCannotMove", { host: given.host }) };
    const folders: [Folder, { next: number; validity: number }][] = [];
    for (const f of looked(await imap.folders())) folders.push([f, await imap.state(f.path)]);
    const at = d.clock.now();
    const id = await d.sql.begin(async (tx) => {
      const [row] = await tx`insert into mailboxes (person, host, port, sign_in, door, addresses, prefix, connected_at, entered_at) values (${person}, ${given.host}, ${port}, ${given.signIn}, ${door}, ${tx.array(given.addresses, "text")}, ${imap!.prefix}, ${at}, ${at}) returning id` as { id: number }[];
      for (const [f, s] of folders) await tx`insert into mail_folders (mailbox, path, name, role, base, validity) values (${row!.id}, ${f.path}, ${f.name}, ${f.role}, ${s.next}, ${s.validity})`;
      return Number(row!.id);
    });
    made = true;
    await setSecret(d.sql, d.home, d.machine, passwordOf({ person, id }), null, "board", at);
    return { id };
  } catch (e) {
    if (!(e instanceof MailError)) throw e;
    return { why: whyNot(e, given.host) };
  } finally {
    await imap?.close();
    if (door && !made) await forget(d.home, door);
  }
}

/** Sets a mailbox's app password again, once its host took it (ML45). */
export async function changePassword(d: MailDeps, box: Mailbox, password: string): Promise<Line | null> {
  const why = wrong({ host: box.host, port: box.port, signIn: box.sign_in, addresses: box.addresses, password: password.trim() });
  if (why) return why;
  if (!(await doorReady(d.home))) return line("mailDoorMissing");
  let door: string | null = null;
  try {
    door = await keep(d.home, { ...serverOf(d.home, box), name: box.sign_in, password: password.trim() });
    await (await enterBy(d.home, door)).close();
  } catch (e) { if (door) await forget(d.home, door); return whyNot(e, box.host); }
  const at = d.clock.now();
  await d.sql`update mailboxes set door = ${door}, entered_at = ${at}, tried_at = null where id = ${box.id}`;
  await forget(d.home, box.door);
  await setSecret(d.sql, d.home, d.machine, passwordOf(box), null, "board", at);
  return null;
}

/** Forgets a mailbox, its records and its password; the mailbox itself stays as it is. */
export async function removeMailbox(d: MailDeps, box: Mailbox): Promise<void> {
  const name = passwordOf(box);
  await removeSecret(d.sql, d.home, d.machine, name, async (tx) => { await tx`delete from mailboxes where id = ${box.id}`; });
  await d.sql`delete from secrets where name = ${name}`;
  await forget(d.home, box.door);
  await settleWarnings(d.sql, d.machine, ["mail-missed"], [], d.clock.now(), subjectOf(box));
}

/**
 * One look in a mailbox (ML11): every folder whose host says something changed, and in it every mail not known there
 * yet, by its whole header (ML12). A new mail is recorded before anything else is done with it. Gives how many are new.
 */
export async function look(d: MailDeps, box: Mailbox, imap: Imap): Promise<number> {
  const { sql } = d;
  let found = 0;
  const folders = looked(await imap.folders());
  const rows = new Map((await sql`select * from mail_folders where mailbox = ${box.id}` as { path: string; base: number; validity: number; next: number; messages: number }[]).map((r) => [r.path, r]));
  // Read back without its records, as after a restore of the notes alone: what is there now is not new.
  const afresh = rows.size === 0;
  if (afresh) await sql`update mailboxes set connected_at = ${d.clock.now()} where id = ${box.id}`;
  for (const f of folders) {
    const s = await imap.state(f.path);
    let row = rows.get(f.path);
    if (row && Number(row.validity) === s.validity && Number(row.next) === s.next && Number(row.messages) === s.messages) continue;
    if (!row || Number(row.validity) !== s.validity) {
      // A folder made since, or one its host numbered afresh, whose mails are known by their headers.
      row = { path: f.path, base: afresh ? s.next : 0, validity: s.validity, next: 0, messages: -1 };
      await sql.begin(async (tx) => {
        await tx`delete from mail_places where mailbox = ${box.id} and path = ${f.path}`;
        await tx`insert into mail_folders (mailbox, path, name, role, base, validity) values (${box.id}, ${f.path}, ${f.name}, ${f.role}, ${row!.base}, ${s.validity})
                 on conflict (mailbox, path) do update set base = excluded.base, validity = excluded.validity, next = 0, messages = -1`;
      });
    }
    const here = { path: f.path, validity: s.validity, role: f.role };
    const there = await imap.uids(here);
    // Numbered afresh this very moment: the next look sees it.
    if (!there) continue;
    const known = new Set((await sql`select uid from mail_places where mailbox = ${box.id} and path = ${f.path}` as { uid: number }[]).map((r) => Number(r.uid)));
    const now = new Set(there);
    const left = [...known].filter((u) => !now.has(u));
    if (left.length) await sql`delete from mail_places where mailbox = ${box.id} and path = ${f.path} and uid = any(${sql.array(left, "bigint")})`;
    const base = Number(row.base);
    await imap.heads(here, there.filter((u) => !known.has(u) && (f.role !== "sent" || u >= base)), async (heads) => { found += await record(d, box, here, base, heads); });
    // Only now, so a look that broke off looks here again.
    await sql`update mail_folders set name = ${f.name}, role = ${f.role}, next = ${s.next}, messages = ${s.messages} where mailbox = ${box.id} and path = ${f.path}`;
  }
  // A folder that is gone holds nothing.
  const paths = folders.map((f) => f.path);
  await sql`delete from mail_places where mailbox = ${box.id} and path <> all(${sql.array(paths, "text")})`;
  await sql`delete from mail_folders where mailbox = ${box.id} and path <> all(${sql.array(paths, "text")})`;
  await settleMoves(sql, box.id, d.clock.now());
  const at = d.clock.now();
  await sql`update mails m set gone_at = null where mailbox = ${box.id} and gone_at is not null and exists (select 1 from mail_places p where p.mail = m.id)`;
  await sql`update mails m set gone_at = ${at} where mailbox = ${box.id} and gone_at is null and not exists (select 1 from mail_places p where p.mail = m.id)`;
  await sql`delete from mails where mailbox = ${box.id} and gone_at < ${new Date(at.getTime() - KEEP_GONE_MS)}`;
  return found;
}

/** How long the record of a mail that is nowhere in its mailbox any more is kept, for one that comes back. */
const KEEP_GONE_MS = 30 * 86_400_000;

async function record(d: MailDeps, box: Mailbox, f: Numbered & Pick<Folder, "role">, base: number, heads: Head[]): Promise<number> {
  const at = d.clock.now();
  return await d.sql.begin(async (tx) => {
    let found = 0;
    for (const h of heads) {
      // One its host will not serve has no header to be known by. It is told as not read, from where it lies (ML16).
      const print = h.head ? printOf(h.head) : `${f.path} ${f.validity} ${h.uid}`;
      const e = h.head ? envelope(h.head, box.addresses) : { sender: { name: "", address: "" }, subject: "", messageId: null, refs: [], proof: "unknown" as const, to: null, leave: null, received: true };
      const labels = h.labels.map((l) => l.toLowerCase());
      const own = !e.received || f.role === "sent" || (labels.includes("\\sent") && !labels.includes("\\inbox")) || labels.some((l) => l.startsWith("\\draft"));
      // A folder first seen since the mailbox was connected, or numbered afresh, may hold mail from long before it (ML10).
      const old = h.uid < base || (base === 0 && h.at !== null && h.at < new Date(box.connected_at));
      const state = own ? "own" : old ? "old" : h.head ? "new" : "unread";
      const made = await tx`insert into mails (mailbox, print, sender_name, sender, sent_to, subject, message_id, refs, proof, leaves, seen, arrived_at, found_at, state)
                            values (${box.id}, ${print}, ${cut(e.sender.name, 200)}, ${cut(e.sender.address, 320)}, ${e.to}, ${cut(e.subject, 500)}, ${e.messageId}, ${tx.array(e.refs.slice(-50), "text")}, ${e.proof}, ${e.leave !== null}, ${h.seen}, ${h.at ?? at}, ${at}, ${state})
                            on conflict (mailbox, print) do nothing returning id` as { id: number }[];
      const id = made[0]?.id ?? (await tx`select id from mails where mailbox = ${box.id} and print = ${print}` as { id: number }[])[0]!.id;
      if (made.length && state === "new") found++;
      await tx`insert into mail_places (mailbox, path, uid, mail) values (${box.id}, ${f.path}, ${h.uid}, ${id}) on conflict (mailbox, path, uid) do update set mail = excluded.mail`;
    }
    return found;
  });
}

/** A mail as its records hold it. */
export interface MailRow {
  id: number; mailbox: number; print: string; sender_name: string; sender: string; sent_to: string | null; subject: string; message_id: string | null; refs: string[]; proof: Proof; leaves: boolean; seen: boolean;
  arrived_at: Date; found_at: Date; state: "old" | "own" | "new" | "unread" | "judged" | "told"; answer: Answer | null; mask: Mask | null; line: string | null;
  item: number | null; chat: number | null; place: Place | null; place_matter: number | null; live: Live | null; until: Date | null; ended: string | null; ended_at: Date | null; pings: Date[]; pinged: number; trial: Trial | null;
  listed: boolean; reported_at: Date | null; waits_told: boolean; tries: number; tried_at: Date | null; left_why: string | null; flagged: boolean; kept: boolean; inboxed: boolean; filed_at: Date | null; gone_at: Date | null;
}

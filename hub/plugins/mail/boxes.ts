import type { SQL } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dropSecret, keepSecret, line, readSecret, settleWarnings, type Home, type Line, type PluginDeps } from "imprnt-hub/plugin";
import { Imap, MailError, type Folder, type Head, type Numbered, type Server } from "./imap.ts";
import { clearCopies, settleMoves } from "./file.ts";
import { cut, envelope, printOf, type Proof } from "./parse.ts";
import type { Answer } from "./reader.ts";
import type { Live, Place } from "./rules.ts";
import { NEW_LISTS } from "./schema.ts";
import { dropAlone } from "./takes.ts";

// A person's mailboxes (ML02 to ML04) and the look that finds what is new in them (ML11 ML12). Every sign-in to a
// mailbox is made here, by the Hub's own code on the main machine.

export interface Mailbox {
  id: number; person: number; host: string; port: number; sign_in: string; addresses: string[]; state: "on" | "paused";
  connected_at: Date; entered_at: Date; tried_at: Date | null; looked_at: Date | null;
  prefix: string; away_since: Date | null; away_why: string | null; refused: boolean; /** When its person let the Hub write in it. */ approved_at: Date | null; counted_at: Date | null; /** The mails in its inbox at the last look, and the unread ones; null before the first. */ inbox: number | null; unread: number | null;
}

export type MailDeps = PluginDeps;

/** How often the Hub looks in each mailbox (ML11). */
export const LOOK_MS = 5 * 60_000;
/** The hosts a person picks from; any other is typed as a server's name. */
export const HOSTS = { icloud: "imap.mail.me.com", gmail: "imap.gmail.com", yandex: "imap.yandex.com" } as const;
/** IMAP over TLS (RFC 8314). */
export const MAIL_PORT = 993;

/** The file in a home that names the tests' own host, read only with IMPRNT_HUB_FAKES=1 and only on this machine's loopback. */
export const FAKE_MAIL = "fake-mail.json";
function serverOf(home: Home, box: { host: string; port: number }): Server {
  const file = join(home.root, FAKE_MAIL);
  if (process.env.IMPRNT_HUB_FAKES === "1" && existsSync(file)) {
    const port = (JSON.parse(readFileSync(file, "utf8")) as Record<string, number>)[box.host];
    if (port) return { host: "127.0.0.1", port, secure: false };
  }
  return { host: box.host, port: box.port, secure: true };
}

/** A mailbox's app password, a secret by the mailbox's number (ML03). */
export const passwordOf = (home: Home, box: { person: number; id: number }): string | null => readSecret({ home, id: "mail" }, box.person, box.id);

/** How a mailbox is called everywhere a person reads it: its first address. */
export const boxName = (box: { addresses: string[] }): string => box.addresses[0]!;

/** What a warning about a mailbox is about: it also says whose page has what to do. */
export const subjectOf = (box: Mailbox): string => `${box.person}/${box.id}`;

/** Signs in to a mailbox. */
export async function enter(home: Home, box: Mailbox): Promise<Imap> {
  const password = passwordOf(home, box);
  if (!password) throw new MailError("refused", line("mailNoPassword"));
  return await Imap.signIn(serverOf(home, box), box.sign_in, password);
}

export async function mailboxes(sql: SQL, person?: number): Promise<Mailbox[]> {
  const rows = await sql`select * from mailboxes where ${person ?? null}::int is null or person = ${person ?? null} order by id` as Mailbox[];
  return rows.map((r) => ({ ...r, id: Number(r.id), person: Number(r.person) }));
}
export async function mailbox(sql: SQL, id: number): Promise<Mailbox | null> { return (await mailboxes(sql)).find((b) => b.id === id) ?? null; }

interface NewMailbox { host: string; port?: number; signIn: string; addresses: string[]; password: string }

/** An app password as the host takes it: Google shows its own in 4 groups, whose spaces are none of it. */
const pasted = (host: string, password: string): string => host.trim().toLowerCase() === HOSTS.gmail ? password.replace(/\s/g, "") : password.trim();

/** What is wrong with what a person typed, or null. */
function wrong(n: NewMailbox): Line | null {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(n.host) || !Number.isInteger(n.port ?? MAIL_PORT) || (n.port ?? MAIL_PORT) < 1 || (n.port ?? MAIL_PORT) > 65535) return line("mailBadHost");
  if (!n.signIn.trim() || /[\r\n]/.test(n.signIn)) return line("mailBadSignIn");
  if (!n.addresses.length || !n.addresses.every((a) => /^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/.test(a))) return line("mailBadAddress");
  if (!n.password || /[^\x20-\x7e]/.test(n.password)) return line("mailBadPassword");
  return null;
}

/** An account in 1 form, whichever way its sign-in name is typed: the host's own domain may be left out, Gmail reads over dots and what follows a plus, Yandex takes a hyphen for a dot. */
export function accountOf(host: string, signIn: string): string {
  const name = signIn.toLowerCase();
  if (host === HOSTS.icloud) return name.replace(/@(icloud|me|mac)\.com$/, "");
  if (host === HOSTS.yandex) { const own = name.replace(/@(yandex\.[a-z.]+|ya\.ru)$/, ""); return own.includes("@") ? own : own.replace(/\./g, "-"); }
  if (host !== HOSTS.gmail) return name;
  const own = name.replace(/@(gmail|googlemail)\.com$/, "");
  return own.includes("@") ? own : own.replace(/\+.*$/, "").replace(/\./g, "");
}

/** Why a sign-in did not work, as the person who typed it is told. */
const whyNot = (e: unknown, host: string): Line => !(e instanceof MailError) ? line("mailNotReached", { host, reason: line("reasonUnexpected") })
  : e.trouble === "setup" ? line("mailGmailNoAll") : e.trouble === "refused" ? line("mailRefused", { host }) : line("mailNotReached", { host, reason: e.message });

/** The folders the Hub looks in (ML11): all but drafts and those that only show other folders' mails. Of sent mail it takes what is new alone, to see its person's answers. All Mail comes last, so a mail that is new in the inbox is seen there first. */
const looked = (folders: Folder[]): Folder[] => folders.filter((f) => f.opens && !["drafts", "view"].includes(f.role ?? "")).sort((a, b) => Number(a.role === "all") - Number(b.role === "all"));

/**
 * Connects a mailbox (ML02): signs in once, and keeps it only when that worked and its host can move a mail safely.
 * Every folder's next number is kept with it, so what arrives from here on is new (ML10). Nothing in the mailbox changes.
 */
export async function connectMailbox(d: MailDeps, person: number, n: NewMailbox): Promise<{ id: number } | { why: Line }> {
  const given = { ...n, host: n.host.trim().toLowerCase(), signIn: n.signIn.trim(), addresses: n.addresses.map((a) => a.trim().toLowerCase()).filter(Boolean), password: pasted(n.host, n.password) };
  const why = wrong(given);
  if (why) return { why };
  const port = given.port ?? MAIL_PORT;
  const account = accountOf(given.host, given.signIn);
  if ((await d.sql`select 1 from mailboxes where host = ${given.host} and account = ${account}`).length) return { why: line("mailAlready", { mailbox: given.addresses[0]! }) };
  let imap: Imap | null = null;
  try {
    imap = await Imap.signIn(serverOf(d.home, { host: given.host, port }), given.signIn, given.password);
    if (!imap.canMove) return { why: imap.gmail ? line("mailGmailNoMove") : line("mailCannotMove", { host: given.host }) };
    const folders: [Folder, { next: number; validity: number }][] = [];
    // One that does not open now is looked at later, and what is in it then is old or new by its day.
    for (const f of looked(await imap.folders())) folders.push([f, await imap.state(f.path).catch((e) => { if (e instanceof MailError && e.trouble === "no" && f.role !== "inbox") return { next: 0, validity: 0 }; throw e; })]);
    const at = d.clock.now();
    const id = await d.sql.begin(async (tx) => {
      // Filing is 1 switch for all of a person's mail (ML08).
      const files = (await tx`select 1 from mailboxes where person = ${person} and approved_at is not null`).length > 0;
      const [row] = await tx`insert into mailboxes (approved_at, person, host, port, sign_in, account, addresses, prefix, connected_at, entered_at) values (${files ? at : null}, ${person}, ${given.host}, ${port}, ${given.signIn}, ${account}, ${tx.array(given.addresses, "text")}, ${imap!.prefix}, ${at}, ${at}) returning id` as { id: number }[];
      for (const [f, s] of folders) await tx`insert into mail_folders (mailbox, path, name, role, base, validity) values (${row!.id}, ${f.path}, ${f.name}, ${f.role}, ${s.next}, ${s.validity})`;
      for (const statement of NEW_LISTS) await tx.unsafe(statement);
      return Number(row!.id);
    });
    await keepSecret(d, person, id, given.password);
    return { id };
  } catch (e) {
    if (!(e instanceof MailError)) throw e;
    return { why: whyNot(e, given.host) };
  } finally { await imap?.close(); }
}

/** Sets a mailbox's app password again, once its host took it (ML45). */
export async function changePassword(d: MailDeps, box: Mailbox, typed: string): Promise<Line | null> {
  const password = pasted(box.host, typed);
  const why = wrong({ host: box.host, port: box.port, signIn: box.sign_in, addresses: box.addresses, password });
  if (why) return why;
  try { await (await Imap.signIn(serverOf(d.home, box), box.sign_in, password)).close(); } catch (e) { return whyNot(e, box.host); }
  const at = d.clock.now();
  await d.sql`update mailboxes set entered_at = ${at}, tried_at = null where id = ${box.id}`;
  await keepSecret(d, box.person, box.id, password);
  return null;
}

/** Switches filing on or off for all of a person's mailboxes (ML08). One that is on already stays on since the same time. */
export async function setFiling(d: MailDeps, person: number, files: boolean): Promise<void> {
  await d.sql`update mailboxes set approved_at = case when ${files} then coalesce(approved_at, ${d.clock.now()}) end where person = ${person}`;
}

/** Sets whether mail is filed out of the folders its person made too (ML72). Once it is, what they were already done with there is looked at again. */
export async function setOldFolders(d: MailDeps, person: number, on: boolean): Promise<void> {
  await d.sql.begin(async (tx) => {
    if (!(await tx`update mail_people set old_folders = ${on} where person = ${person} and old_folders <> ${on} returning person`).length || !on) return;
    await tx`update mails m set filed_at = null from mailboxes b where b.id = m.mailbox and b.person = ${person} and m.filed_at is not null and not m.reached and not exists (select 1 from mail_moves v where v.mail = m.id)`;
  });
}

/** Sets whether mail a person is done with is marked as read (ML77). */
export async function setMarkRead(d: MailDeps, person: number, on: boolean): Promise<void> {
  await d.sql`update mail_people set mark_read = ${on} where person = ${person}`;
}

/** Forgets a mailbox, its records and its password; the mailbox itself stays as it is. The folders of a person's last one are kept for the next they connect. */
export async function removeMailbox(d: MailDeps, box: Mailbox): Promise<void> {
  await dropSecret(d, box.person, box.id, async (tx) => {
    await tx`update mail_matters t set folder = l.folder from mail_lists l where l.matter = t.id and l.mailbox = ${box.id} and not exists (select 1 from mailboxes b where b.person = ${box.person} and b.id <> ${box.id})`;
    await tx`delete from mailboxes where id = ${box.id}`;
    await dropAlone(tx, box.person);
  });
  await settleWarnings(d.sql, d.machine, ["mail-missed"], [], d.clock.now(), subjectOf(box));
}

/**
 * One look in a mailbox (ML11): every folder whose host says something changed, and in it every mail not known there
 * yet, by its whole header (ML12). A new mail is recorded before anything else is done with it. A folder that will not
 * open keeps its records and holds up no other (ML63). Gives how many are new.
 */
export async function look(d: MailDeps, box: Mailbox, imap: Imap): Promise<number> {
  const { sql } = d;
  let found = 0;
  const all = await imap.folders(), folders = looked(all);
  const rows = new Map((await sql`select * from mail_folders where mailbox = ${box.id}` as FolderRow[]).map((r) => [r.path, r]));
  // Read back without its records, as after a restore of the notes alone: what is there now is not new.
  const afresh = rows.size === 0;
  if (afresh) await sql`update mailboxes set connected_at = ${d.clock.now()} where id = ${box.id}`;
  for (const f of folders) {
    try { found += await lookIn(d, box, imap, f, rows.get(f.path), afresh); } catch (e) {
      // Without the inbox a look found out nothing.
      if (!(e instanceof MailError) || e.trouble !== "no" || f.role === "inbox") throw e;
      await sql`insert into mail_folders (mailbox, path, name, role, base, validity, shut) values (${box.id}, ${f.path}, ${f.name}, ${f.role}, 0, 0, ${e.message}) on conflict (mailbox, path) do update set shut = excluded.shut`;
    }
  }
  // One left out of the list is gone only when it does not answer to its name either.
  for (const path of [...rows.keys()].filter((p) => !all.some((f) => f.path === p))) {
    if (await imap.state(path).then(() => true, (e) => { if (e instanceof MailError && e.trouble === "no") return false; throw e; })) throw new MailError("away", "its list of folders leaves some out");
  }
  // A folder that is gone holds nothing.
  const paths = folders.map((f) => f.path);
  await sql`delete from mail_places where mailbox = ${box.id} and path <> all(${sql.array(paths, "text")})`;
  await sql`delete from mail_folders where mailbox = ${box.id} and path <> all(${sql.array(paths, "text")})`;
  await clearCopies(sql, box, imap);
  await settleMoves(sql, box.id, d.clock.now());
  const at = d.clock.now();
  await sql`update mails m set gone_at = null where mailbox = ${box.id} and gone_at is not null and exists (select 1 from mail_places p where p.mail = m.id)`;
  await sql`update mails m set gone_at = ${at} where mailbox = ${box.id} and gone_at is null and not exists (select 1 from mail_places p where p.mail = m.id)`;
  await sql`delete from mails where mailbox = ${box.id} and gone_at < ${new Date(at.getTime() - KEEP_GONE_MS)}`;
  return found;
}

interface FolderRow { path: string; base: number; validity: number; next: number; messages: number; shut: string | null }

async function lookIn(d: MailDeps, box: Mailbox, imap: Imap, f: Folder, row: FolderRow | undefined, afresh: boolean): Promise<number> {
  const { sql } = d;
  let found = 0;
  const s = await imap.state(f.path);
  if (row && Number(row.validity) === s.validity && Number(row.next) === s.next && Number(row.messages) === s.messages && row.shut === null) return 0;
  if (!row || Number(row.validity) !== s.validity) {
    // A folder made since, or one its host numbered afresh, whose mails are known by their headers.
    row = { path: f.path, base: afresh ? s.next : 0, validity: s.validity, next: 0, messages: -1, shut: null };
    await sql.begin(async (tx) => {
      await tx`delete from mail_places where mailbox = ${box.id} and path = ${f.path}`;
      await tx`insert into mail_folders (mailbox, path, name, role, base, validity) values (${box.id}, ${f.path}, ${f.name}, ${f.role}, ${row!.base}, ${s.validity})
               on conflict (mailbox, path) do update set base = excluded.base, validity = excluded.validity, next = 0, messages = -1`;
    });
  }
  const here = { path: f.path, validity: s.validity, role: f.role };
  const there = await imap.uids(here);
  // Numbered afresh this very moment: the next look sees it.
  if (!there) return 0;
  // One whose header its host did not give is asked for again.
  const known = new Map((await sql`select p.uid, m.bare from mail_places p join mails m on m.id = p.mail where p.mailbox = ${box.id} and p.path = ${f.path}` as { uid: number; bare: boolean }[]).map((r) => [Number(r.uid), r.bare]));
  const now = new Set(there);
  const left = [...known.keys()].filter((u) => !now.has(u));
  if (left.length) await sql`delete from mail_places where mailbox = ${box.id} and path = ${f.path} and uid = any(${sql.array(left, "bigint")})`;
  const base = Number(row.base);
  await imap.heads(here, there.filter((u) => known.get(u) !== false && (f.role !== "sent" || u >= base)), async (heads) => { found += await record(d, box, here, base, heads); });
  const [bare] = await sql`select 1 from mail_places p join mails m on m.id = p.mail where p.mailbox = ${box.id} and p.path = ${f.path} and m.bare and m.tries < ${BARE_TRIES}`;
  // Only now, so a look that broke off looks here again.
  await sql`update mail_folders set name = ${f.name}, role = ${f.role}, next = ${s.next}, messages = ${bare ? -1 : s.messages}, shut = null where mailbox = ${box.id} and path = ${f.path}`;
  return found;
}

/** How long the record of a mail that is nowhere in its mailbox any more is kept, for one that comes back. */
const KEEP_GONE_MS = 30 * 86_400_000;
/** At how many looks in a row a mail's header is asked for before the mail is told as not read. */
const BARE_TRIES = 3;
/** How long before its mailbox was connected a mail came for it to be old wherever it turns up. Less may be the host's clock. */
const OLD_MS = 86_400_000;

async function record(d: MailDeps, box: Mailbox, f: Numbered & Pick<Folder, "role">, base: number, heads: Head[]): Promise<number> {
  const at = d.clock.now(), connected = new Date(box.connected_at).getTime();
  return await d.sql.begin(async (tx) => {
    let found = 0;
    // The copy of a move that broke off is that mail, also when its host added a line to it (ML33).
    const moving = await tx`select v.mail, v.since, v.made_uid, m.message_id, m.sender from mail_moves v join mails m on m.id = v.mail where m.mailbox = ${box.id} and v.to_path = ${f.path} and v.validity = ${f.validity} and v.done_at is null and v.step is not null` as { mail: number; since: number; made_uid: number | null; message_id: string | null; sender: string }[];
    const one = async (tx: SQL, h: Head): Promise<void> => {
      const e = h.head ? envelope(h.head, box.addresses, box.host) : { sender: { name: "", address: "" }, subject: "", messageId: null, refs: [], proof: "unknown" as const, leave: null, received: true };
      const labels = h.labels.map((l) => l.toLowerCase());
      const own = !e.received || f.role === "sent" || (labels.includes("\\sent") && !labels.includes("\\inbox")) || labels.some((l) => l.startsWith("\\draft"));
      // A folder first seen since the mailbox was connected, or numbered afresh, may hold mail from long before it, and
      // a person may put an old mail in any folder (ML10).
      const old = h.uid < base || (h.at !== null && h.at.getTime() < connected - (base === 0 ? 0 : OLD_MS));
      const state = own ? "own" : old ? "old" : "new";
      // One with no header is known by where it lies until its host gives it.
      const bare = `${f.path} ${f.validity} ${h.uid}`, print = h.head ? printOf(h.head) : bare;
      const copy = moving.find((v) => Number(v.made_uid) === h.uid || (v.made_uid === null && h.uid >= Number(v.since) && v.message_id !== null && v.message_id === e.messageId && v.sender === cut(e.sender.address, 320)));
      const [was] = await tx`select id from mails where mailbox = ${box.id} and print = ${print}` as { id: number }[];
      let id = copy ? Number(copy.mail) : was ? Number(was.id) : null;
      const [stood] = h.head ? await tx`select id from mails where mailbox = ${box.id} and print = ${bare}` as { id: number }[] : [];
      if (stood && id !== null) await tx`delete from mails where id = ${stood.id}`;
      const row = { print, sender_name: cut(e.sender.name, 200), sender: cut(e.sender.address, 320), subject: cut(e.subject, 500), message_id: e.messageId, refs: tx.array(e.refs.slice(-50), "text"), proof: e.proof, leaves: e.leave !== null, arrived_at: h.at ?? at };
      if (id === null && stood) {
        // Told as not read already: it is no new mail a second time.
        await tx`update mails set ${tx(row)}, bare = false, tries = 0, state = case when state in ('new', 'old', 'own') then ${state} else state end where id = ${stood.id}`;
        id = Number(stood.id);
      } else if (id === null) {
        id = Number((await tx`insert into mails ${tx({ ...row, mailbox: box.id, found_at: at, state, bare: !h.head, tries: h.head ? 0 : 1 })} returning id` as { id: number }[])[0]!.id);
        if (state === "new") found++;
      } else if (!h.head) await tx`update mails set tries = tries + 1, state = case when state = 'new' and tries + 1 >= ${BARE_TRIES} then 'unread' else state end where id = ${id} and bare`;
      await tx`insert into mail_places (mailbox, path, uid, mail) values (${box.id}, ${f.path}, ${h.uid}, ${id}) on conflict (mailbox, path, uid) do update set mail = excluded.mail`;
      if (f.role === "inbox") await tx`update mails set reached = true where id = ${id} and not reached`;
    };
    for (const h of heads) {
      const before = found;
      // One the store will not take is told as not read, and the others are recorded (ML16).
      try { await tx.savepoint((sp) => one(sp, h)); } catch (e) {
        if (!h.head) throw e;
        d.log.write("error", "logMailFailed", { reason: String(e) });
        found = before;
        await one(tx, { ...h, head: null, at: null });
      }
    }
    return found;
  });
}

/** A mail as its records hold it. */
export interface MailRow {
  id: number; mailbox: number; print: string; sender_name: string; sender: string; subject: string; message_id: string | null; refs: string[]; proof: Proof; leaves: boolean;
  arrived_at: Date; found_at: Date; state: "old" | "own" | "new" | "unread" | "judged" | "told"; answer: Answer | null; line: string | null;
  item: number | null; chat: number | null; place: Place | null; place_matter: number | null; /** The folder its person named for it, when that is no matter's. */ place_folder: string | null; live: Live | null; ended: string | null; ended_at: Date | null; pings: Date[]; pinged: number; /** When the batch that took it was asked for; null for a new mail (ML65). */ backlog_at: Date | null; backlog_rank: number | null; /** One of a large batch, told in a list; its person said there that its place is wrong (ML68). */ grouped: boolean; doubted: boolean;
  listed: boolean; reported_at: Date | null; waits_told: boolean; tries: number; tried_at: Date | null; left_why: string | null; flagged: boolean; flag_ours: boolean; bare: boolean; reached: boolean; kept: boolean; inboxed: boolean; filed_at: Date | null; gone_at: Date | null;
}

import type { SQL } from "bun";
import { MailError, type Imap } from "./imap.ts";
import { look, type MailDeps, type Mailbox } from "./boxes.ts";
import { foldersOf } from "./map.ts";
import { printOf } from "./parse.ts";
import type { Verdict } from "./reader.ts";

// Moving mail (ML31 to ML34): a mail leaves the inbox only once every post about it has landed, to a folder its mailbox
// has or its person named. Each move is written down before it is made and never made twice, and nothing here deletes a mail.

/** The mails of a mailbox whose posts have all landed and whose folder is known, not tried in vain since `after`. */
const FILEABLE = (sql: SQL, { id: box, read_state }: Mailbox, after: Date, answered = read_state === "answered") => sql`
  select m.id from mails m where m.mailbox = ${box} and m.state = 'reported' and m.listed and (m.told or ${answered}) and m.folder is not null and m.gone_at is null and (m.tried_at is null or m.tried_at <= ${after})
    and not exists (select 1 from mail_posts x join posts p on p.id = x.post where x.mail = m.id and p.delivered_at is null) order by m.arrived_at, m.id`;

/** Moves one mail between two folders of its mailbox, and keeps where it is now; `keeps` leaves it in `from` too. Null when it is not in `from` any more. */
export async function moveMail(d: MailDeps, box: Mailbox, imap: Imap, mail: number, from: { path: string; uid: number }, to: string, proposal: number | null = null, keeps = false): Promise<number | null> {
  // One move at a time in a mailbox: the loop's and one a person asks for never copy the same mail twice.
  const before = moving.get(box.id);
  let free!: () => void;
  moving.set(box.id, new Promise<void>((r) => { free = r; }));
  await before;
  try { return await moveNow(d, box, imap, mail, from, to, proposal, keeps); } finally { free(); }
}
const moving = new Map<number, Promise<void>>();

async function moveNow(d: MailDeps, box: Mailbox, imap: Imap, mail: number, from: { path: string; uid: number }, to: string, proposal: number | null, keeps: boolean): Promise<number | null> {
  const { sql } = d;
  if (!(await sql`select 1 from mail_places where mail = ${mail} and mailbox = ${box.id} and path = ${from.path} and uid = ${from.uid}`).length) return null;
  // A folder of the person's map that this mailbox has no mail in yet is made with its first one (ML48).
  const missing = (await foldersOf(sql, box)).find((f) => f.missing && f.path === to);
  if (missing) {
    if (!(await imap.folders()).some((f) => f.path === to)) await imap.create(missing.name);
    await look(d, box, imap);
  }
  // Gmail's All Mail holds every mail: one given a folder from there stays there too.
  const stays = keeps || (await sql`select 1 from mail_folders where mailbox = ${box.id} and path = ${from.path} and role = 'all'`).length > 0;
  const print = (await sql`select print from mails where id = ${mail}` as { print: string }[])[0]!.print;
  // A try that broke off is gone on with from where it began, so its copy is found and no second one is made.
  let move = (await sql`select id, since from mail_moves where mail = ${mail} and from_path = ${from.path} and to_path = ${to} and done_at is null order by id desc limit 1` as { id: number; since: number }[])[0];
  if (!move) {
    const there = (await sql`select uid from mail_places where mail = ${mail} and mailbox = ${box.id} and path = ${to} limit 1` as { uid: number }[])[0];
    const since = there ? Number(there.uid) : (await imap.state(to)).next;
    move = (await sql`insert into mail_moves (mail, from_path, to_path, since, proposal, was_there, asked_at) values (${mail}, ${from.path}, ${to}, ${since}, ${proposal}, ${!!there}, ${d.clock.now()}) returning id, since` as { id: number; since: number }[])[0]!;
  }
  const uid = await imap.move(from.path, from.uid, to, Number(move.since), (head) => printOf(head) === print, stays);
  await sql.begin(async (tx) => {
    if (uid === null) { await tx`delete from mail_moves where id = ${move.id}`; return; }
    if (!stays) await tx`delete from mail_places where mailbox = ${box.id} and path = ${from.path} and uid = ${from.uid}`;
    await tx`insert into mail_places (mailbox, path, uid, mail) values (${box.id}, ${to}, ${uid}, ${mail}) on conflict (mailbox, path, uid) do update set mail = excluded.mail`;
    await tx`update mail_moves set done_at = ${d.clock.now()} where id = ${move.id}`;
  });
  return uid === null ? null : Number(move.id);
}

/** Has the next look read a folder again, whatever its host says of it, since a mail was not where the records say. */
export const lookAgain = async (sql: SQL, box: number, path: string): Promise<void> => { await sql`update mail_folders set messages = -1 where mailbox = ${box} and path = ${path}`; };

/**
 * Files a mailbox's reported mails (ML31), until `stop` says so: flags one that needs the person (ML23), then moves it out
 * of the inbox, or out of spam when it is none, or into spam when it is (ML24). One a person or the host already put
 * somewhere else stays there. A mail waits until its person answered the first proposal for the folders (ML10), or said
 * themselves where it goes.
 */
export async function fileMails(d: MailDeps, box: Mailbox, imap: Imap, retryAfter: Date, stop: () => boolean): Promise<boolean> {
  const { sql } = d;
  let filed = false;
  for (const { id } of await FILEABLE(sql, box, retryAfter) as { id: number }[]) {
    if (stop()) break;
    const m = (await sql`select folder, verdict, flagged, told from mails where id = ${id}` as { folder: string; verdict: Verdict; flagged: boolean; told: boolean }[])[0]!;
    const places = await sql`select p.path, p.uid, f.role from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${id}` as { path: string; uid: number; role: string | null }[];
    const inSpam = places.find((p) => p.role === "spam");
    const at = places.find((p) => p.role === "inbox") ?? (m.told ? places.find((p) => p.role !== "all") ?? places[0] : m.verdict.spam ? (inSpam ? undefined : places[0]) : inSpam);
    try {
      if (m.verdict.need !== "no" && !m.flagged && places[0]) {
        await imap.flag((at ?? places[0]).path, Number((at ?? places[0]).uid), true);
        await sql`update mails set flagged = true where id = ${id}`;
      }
      if (at && at.path !== m.folder && (await moveMail(d, box, imap, Number(id), { path: at.path, uid: Number(at.uid) }, m.folder)) === null) {
        // Someone moved it meanwhile: the next look says where it is.
        await lookAgain(sql, box.id, at.path);
        await sql`update mails set tried_at = ${d.clock.now()} where id = ${id}`;
        continue;
      }
      await sql`update mails set state = 'filed', left_why = null where id = ${id}`;
      filed = true;
    } catch (e) {
      // The host said no to this one: it stays where it is, with why, and is tried again after the next look.
      if (!(e instanceof MailError) || e.trouble !== "no") throw e;
      await sql`update mails set tried_at = ${d.clock.now()}, left_why = ${e.message} where id = ${id}`;
    }
  }
  return filed;
}

/** Whether a mailbox has a mail to file now. */
export const toFile = async (sql: SQL, box: Mailbox, retryAfter: Date): Promise<boolean> => (await FILEABLE(sql, box, retryAfter) as unknown[]).length > 0;

/** Undoes a mail's last move (ML34): back to where it was, where it stays. Gives the folder, or null when there is none to undo. */
export async function undoMove(d: MailDeps, box: Mailbox, imap: Imap, mail: number): Promise<string | null> {
  const { sql } = d;
  const [move] = await sql`select id, from_path, to_path, was_there from mail_moves where mail = ${mail} and done_at is not null and undone_at is null order by id desc limit 1` as { id: number; from_path: string; to_path: string; was_there: boolean }[];
  if (!move) return null;
  const [at] = await sql`select uid from mail_places where mail = ${mail} and mailbox = ${box.id} and path = ${move.to_path}` as { uid: number }[];
  if (!at || (await moveMail(d, box, imap, mail, { path: move.to_path, uid: Number(at.uid) }, move.from_path, null, move.was_there)) === null) return null;
  // The way back is no move of its own to undo.
  await sql`update mail_moves set undone_at = ${d.clock.now()} where mail = ${mail} and undone_at is null and id >= ${move.id}`;
  return move.from_path;
}

import type { SQL } from "bun";
import { MailError, type Imap, type Spot } from "./imap.ts";
import { look, type MailDeps, type Mailbox, type MailRow } from "./boxes.ts";
import { placeOf } from "./content.ts";
import { printOf } from "./parse.ts";
import { folderOf } from "./takes.ts";

// Moving mail (ML31 to ML34): a mail leaves the inbox once nothing holds it there and its line has landed, to the place
// it rests in. Each move is written down before it is made and never made twice, and nothing here deletes a mail.

/** The move this one takes back, and whether the mail `stays` where it is too. */
interface Why { undoes?: number; stays?: boolean }

/** Moves one mail between two folders of its mailbox, and keeps where it is now. False when it is not in `from` any more. */
async function moveMail(d: MailDeps, box: Mailbox, imap: Imap, mail: number, from: Spot, to: string, why: Why = {}): Promise<boolean> {
  // One move at a time in a mailbox: the loop's and one a person asks for never copy the same mail twice.
  const before = moving.get(box.id);
  let free!: () => void;
  moving.set(box.id, new Promise<void>((r) => { free = r; }));
  await before;
  try { return await moveNow(d, box, imap, mail, from, to, why); } finally { free(); }
}
const moving = new Map<number, Promise<void>>();

async function moveNow(d: MailDeps, box: Mailbox, imap: Imap, mail: number, from: Spot, to: string, why: Why): Promise<boolean> {
  const { sql } = d;
  if ((await placeOf(sql, mail, from.path))?.uid !== from.uid) return false;
  // A folder this mailbox does not have yet is made with its first mail (ML51).
  if (!(await sql`select 1 from mail_folders where mailbox = ${box.id} and path = ${to}`).length) {
    if (!(await imap.folders()).some((f) => f.path === to)) await imap.create(to);
    await look(d, box, imap);
  }
  // Gmail's All Mail holds every mail: one given a folder from there stays there too.
  const stays = why.stays || (await sql`select 1 from mail_folders where mailbox = ${box.id} and path = ${from.path} and role = 'all'`).length > 0;
  const print = (await sql`select print from mails where id = ${mail}` as { print: string }[])[0]!.print;
  const known = await placeOf(sql, mail, to);
  // A try that broke off is gone on with from where it began, so its copy is found and no second one is made.
  let move = (await sql`select id, since, validity from mail_moves where mail = ${mail} and from_path = ${from.path} and to_path = ${to} and done_at is null order by id desc limit 1` as { id: number; since: number; validity: number }[])[0];
  if (!move) {
    const s = await imap.state(to);
    move = (await sql`insert into mail_moves (mail, from_path, to_path, since, validity, was_there, undoes, asked_at) values (${mail}, ${from.path}, ${to}, ${s.next}, ${s.validity}, ${known !== null}, ${why.undoes ?? null}, ${d.clock.now()}) returning id, since, validity` as { id: number; since: number; validity: number }[])[0]!;
  }
  const at = await imap.move(from, { path: to, validity: Number(move.validity), next: Number(move.since) }, known, (head) => printOf(head) === print, stays);
  await sql.begin(async (tx) => {
    if (at === null) { await tx`delete from mail_moves where id = ${move.id}`; return; }
    if (!stays) await tx`delete from mail_places where mailbox = ${box.id} and path = ${from.path} and uid = ${from.uid}`;
    await tx`insert into mail_places (mailbox, path, uid, mail) values (${box.id}, ${to}, ${at.uid}, ${mail}) on conflict (mailbox, path, uid) do update set mail = excluded.mail`;
    await tx`update mail_moves set done_at = ${d.clock.now()} where id = ${move.id}`;
    await settleMoves(tx, box.id, d.clock.now());
  });
  return at !== null;
}

/**
 * Notes as done each move whose mail lies where it was to go, also when the host's answer to it was lost, so it can be
 * undone (ML34); and as undone each one that a done move took back, with that way back itself.
 */
export async function settleMoves(sql: SQL, box: number, at: Date): Promise<void> {
  await sql`update mail_moves v set done_at = ${at} from mails m where m.id = v.mail and m.mailbox = ${box} and v.done_at is null
              and exists (select 1 from mail_places p where p.mail = v.mail and p.path = v.to_path)
              and not exists (select 1 from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = v.mail and p.path = v.from_path and f.role is distinct from 'all')`;
  await sql`update mail_moves v set undone_at = ${at} from mail_moves u join mails m on m.id = u.mail
              where m.mailbox = ${box} and u.mail = v.mail and u.undoes is not null and u.done_at is not null and u.undone_at is null and v.id between u.undoes and u.id`;
}

/** Has the next look read a folder again, whatever its host says of it, since a mail was not where the records say. */
export const lookAgain = async (sql: SQL, box: number, path: string): Promise<void> => { await sql`update mail_folders set messages = -1 where mailbox = ${box} and path = ${path}`; };

/** The mails nothing keeps in the inbox any more, whose every post landed, not tried in vain since `after`; none before the person approved the filing and the mailbox has its copy (ML52). */
const FILEABLE = (sql: SQL, { id: box, trial, saves }: Mailbox, after: Date) => sql`
  select m.* from mails m where m.mailbox = ${box} and ${trial === "answered" && saves !== "first"} and m.state = 'told' and m.live is null and m.filed_at is null and m.reported_at is not null and m.gone_at is null
    and (m.tried_at is null or m.tried_at <= ${after})
    and not exists (select 1 from mail_posts x left join posts p on p.id = x.post left join questions q on q.id = x.question where x.mail = m.id and ((p.id is not null and p.delivered_at is null and p.refused_at is null) or (q.id is not null and q.platform_id is null)))
  order by m.arrived_at, m.id`;

/** The mails whose mark a person sees is not what it should be: it is on while one waits for them (ML23). */
const MARKS = (sql: SQL, box: Mailbox, after: Date) => sql`select m.* from mails m where m.mailbox = ${box.id} and m.gone_at is null and m.state = 'told' and m.flagged <> (m.live is not null and m.live = 'act') and (m.tried_at is null or m.tried_at <= ${after}) order by m.id`;

/** Files what may leave the inbox and sets the marks, until `stop` says so. */
export async function fileMails(d: MailDeps, box: Mailbox, imap: Imap, retryAfter: Date, stop: () => boolean): Promise<boolean> {
  const { sql } = d;
  let did = false;
  // The host said no to this one: it stays where it is, with why, and is tried again after the next look.
  const each = async (m: MailRow, work: () => Promise<boolean>): Promise<void> => {
    try { did = (await work()) || did; } catch (e) {
      if (!(e instanceof MailError) || e.trouble !== "no") throw e;
      await sql`update mails set tried_at = ${d.clock.now()}, left_why = ${e.message} where id = ${m.id}`;
    }
  };
  for (const m of await MARKS(sql, box, retryAfter) as MailRow[]) {
    if (stop()) return did;
    await each(m, async () => {
      const at = await placeOf(sql, m.id);
      if (at) await imap.flag(at, m.live === "act");
      await sql`update mails set flagged = ${m.live === "act"} where id = ${m.id}`;
      return true;
    });
  }
  for (const m of await FILEABLE(sql, box, retryAfter) as MailRow[]) {
    if (stop()) return did;
    await each(m, async () => {
      const to = await folderOf(sql, box, m.place!, m.place_matter === null ? null : Number(m.place_matter));
      const places = (await sql`select p.path, p.uid, f.validity, f.role from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${m.id}` as (Spot & { role: string | null })[]).map((p) => ({ ...p, uid: Number(p.uid), validity: Number(p.validity) }));
      // One its person or the host put aside stays there, but for junk, for real mail in the junk, and for its person's own word.
      const at = places.find((p) => p.role === "inbox") ?? places.find((p) => m.place === "junk" ? p.role !== "spam" : p.role === "spam") ?? (m.kept ? places.find((p) => p.role !== "all") ?? places[0] : undefined);
      if (to && at && at.path !== to.path && !(await moveMail(d, box, imap, Number(m.id), at, to.path))) {
        // Someone moved it meanwhile: the next look says where it is.
        await lookAgain(sql, box.id, at.path);
        await sql`update mails set tried_at = ${d.clock.now()} where id = ${m.id}`;
        return false;
      }
      await sql`update mails set filed_at = ${d.clock.now()}, left_why = null where id = ${m.id}`;
      return true;
    });
  }
  return did;
}

/** Whether a mailbox has a mail to file or to mark now. */
export const toFile = async (sql: SQL, box: Mailbox, retryAfter: Date): Promise<boolean> => (await FILEABLE(sql, box, retryAfter) as unknown[]).length > 0 || (await MARKS(sql, box, retryAfter) as unknown[]).length > 0;

/** Undoes a mail's last move (ML34): back to where it was, where it stays. Gives the folder, or null when there is none to undo. */
export async function undoMove(d: MailDeps, box: Mailbox, imap: Imap, mail: number): Promise<string | null> {
  const { sql } = d;
  const [move] = await sql`select id, from_path, to_path, was_there from mail_moves where mail = ${mail} and done_at is not null and undone_at is null order by id desc limit 1` as { id: number; from_path: string; to_path: string; was_there: boolean }[];
  const at = move && await placeOf(sql, mail, move.to_path);
  return at && await moveMail(d, box, imap, mail, at, move.from_path, { undoes: Number(move.id), stays: move.was_there }) ? move.from_path : null;
}

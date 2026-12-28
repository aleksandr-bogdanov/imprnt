import type { SQL } from "bun";
import { line, type LineKey } from "imprnt-hub/plugin";
import { MailError, type Imap, type Made, type Spot } from "./imap.ts";
import { look, type MailDeps, type Mailbox, type MailRow } from "./boxes.ts";
import { placeOf } from "./content.ts";
import { printOf } from "./parse.ts";
import { filingOf, folderOf } from "./takes.ts";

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
  let move = (await sql`select * from mail_moves where mail = ${mail} and from_path = ${from.path} and to_path = ${to} and done_at is null order by id desc limit 1` as MoveRow[])[0];
  // The line broke on the command and a day of looks showed no copy: it was not made.
  if (move?.step === "sent" && d.clock.now().getTime() - new Date(move.asked_at).getTime() > 86_400_000) { await sql`delete from mail_moves where id = ${move.id}`; move = undefined; }
  if (!move) {
    const s = await imap.state(to);
    move = (await sql`insert into mail_moves (mail, from_path, to_path, since, validity, was_there, undoes, asked_at) values (${mail}, ${from.path}, ${to}, ${s.next}, ${s.validity}, ${known !== null}, ${why.undoes ?? null}, ${d.clock.now()}) returning *` as MoveRow[])[0]!;
  }
  const { id } = move;
  const made = move.made_uid === null ? null : { uid: Number(move.made_uid), validity: Number(move.made_validity) };
  const got = await imap.move(from, { path: to, validity: Number(move.validity), next: Number(move.since), step: move.step, made }, known, (head) => printOf(head) === print,
    async (m) => { await sql`update mail_moves set step = ${m.step}, made_uid = ${m.made?.uid ?? null}, made_validity = ${m.made?.validity ?? null} where id = ${id}`; }, stays);
  await sql.begin(async (tx) => {
    if (got === null) { await tx`delete from mail_moves where id = ${id}`; return; }
    if (!stays) await tx`delete from mail_places where mailbox = ${box.id} and path = ${from.path} and uid = ${from.uid}`;
    await tx`insert into mail_places (mailbox, path, uid, mail) values (${box.id}, ${to}, ${got.at.uid}, ${mail}) on conflict (mailbox, path, uid) do update set mail = excluded.mail`;
    // A host may add a line to a copy: that is the header the mail is known by from now on.
    const now = printOf(got.head);
    if (!stays && now !== print) await tx`update mails set print = ${now} where id = ${mail} and not exists (select 1 from mails x where x.mailbox = ${box.id} and x.print = ${now})`;
    await tx`update mail_moves set done_at = ${d.clock.now()} where id = ${id}`;
    await settleMoves(tx, box.id, d.clock.now());
  });
  return got !== null;
}
interface MoveRow { id: number; since: number; validity: number; asked_at: Date; step: Made["step"]; made_uid: number | null; made_validity: number | null }

/** Takes away the Hub's own copy where a move broke off and its person moved the mail itself meanwhile, so there is 1 again, where they put it (ML33). */
export async function clearCopies(sql: SQL, box: Mailbox, imap: Imap): Promise<void> {
  for (const v of await sql`select v.id, v.mail, v.to_path as path, m.print, coalesce(v.made_validity, v.validity) as validity, coalesce(v.made_uid, (select min(p.uid) from mail_places p where p.mail = v.mail and p.path = v.to_path and p.uid >= v.since)) as uid
                              from mail_moves v join mails m on m.id = v.mail where m.mailbox = ${box.id} and v.done_at is null and v.step is not null and not v.was_there
                                and not exists (select 1 from mail_places p where p.mail = v.mail and p.path = v.from_path)` as (Spot & { id: number; mail: number; print: string })[]) {
    if (v.uid === null) continue;
    const [kept] = await sql`select p.path, p.uid, f.validity from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${v.mail} and f.role is distinct from 'all' and (p.path <> ${v.path} or p.uid <> ${v.uid}) limit 1` as Spot[];
    if (!kept) continue;
    const copy = { path: v.path, uid: Number(v.uid), validity: Number(v.validity) };
    if (!(await imap.drop(copy, { path: kept.path, uid: Number(kept.uid), validity: Number(kept.validity) }, (head) => printOf(head) === v.print).catch((e) => { if (e instanceof MailError && e.trouble === "no") return false; throw e; }))) continue;
    await sql`delete from mail_places where mailbox = ${box.id} and path = ${copy.path} and uid = ${copy.uid}`;
    await sql`delete from mail_moves where id = ${v.id}`;
  }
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

/** What the Hub may file and mark: mail its person is done with, whenever that was, and mail found or taken by a batch since filing was switched on. Any other old mail stays where it is (ML08 ML09). */
const OURS = (sql: SQL, box: Mailbox) => sql`(m.ended in ('done', 'skipped', 'answered') or greatest(m.found_at, m.backlog_at, m.ended_at) > ${box.approved_at})`;

/**
 * The mails nothing keeps in the inbox any more, whose every post landed, and those their person gave a place, not tried
 * in vain since `after`: only what is the Hub's to file (ML08), unless it is their own word.
 */
const FILEABLE = (sql: SQL, box: Mailbox, after: Date) => sql`
  select m.* from mails m where m.mailbox = ${box.id} and ${box.approved_at !== null} and m.filed_at is null and m.gone_at is null and not m.bare and (m.kept or ${OURS(sql, box)})
    and ((m.kept and m.place is not null and m.live is null and m.state <> 'judged') or (m.state = 'told' and m.live is null and m.reported_at is not null))
    and (m.tried_at is null or m.tried_at <= ${after})
    and not exists (select 1 from mail_posts x left join posts p on p.id = x.post left join questions q on q.id = x.question where x.mail = m.id and x.kind <> 'log' and ((p.id is not null and p.delivered_at is null and p.refused_at is null) or (q.id is not null and q.platform_id is null)))
  order by m.arrived_at, m.id`;

/** The move that puts a mail where it rests, or null when it stays where it is: while it is open and when it lies nowhere the Hub takes mail from. */
export async function moveOf(sql: SQL, box: Mailbox, m: MailRow): Promise<{ from: Spot; to: string } | null> {
  if (m.live !== null || !m.place) return null;
  const to = folderOf(await filingOf(sql, box), m);
  const places = (await sql`select p.path, p.uid, f.validity, f.role, (select bool_and(l.matter is null and l.kind is null) from mail_lists l where l.mailbox = f.mailbox and lower(l.folder) = lower(f.name)) is true as alone
                                from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${m.id}` as (Spot & { role: string | null; /** On the list with nothing: no mail is taken out of it (ML73). */ alone: boolean })[]).map((p) => ({ ...p, uid: Number(p.uid), validity: Number(p.validity) }));
  // One sorted afresh for its person leaves the folder the Hub itself put it in.
  const [put] = m.backlog_at === null ? [] : await sql`select to_path as path from mail_moves where mail = ${m.id} and done_at is not null and undone_at is null order by id desc limit 1` as { path: string }[];
  // One that never was in the inbox leaves a folder its person made only where they said so (ML72).
  const old = m.reached ? undefined : places.find((p) => p.role === null && !p.alone);
  const own = old && (await sql`select 1 from mail_people where person = ${box.person} and old_folders`).length ? old : undefined;
  // One its person took out of the inbox stays where they put it, and so does one the host put aside, but for junk, for
  // real mail in the junk, and for its person's own word. One that lies only where a host keeps what is archived, or with
  // everything else it holds, was put in no folder by anyone, so it goes to its own, unless its person just archived it.
  const archived = m.ended !== "moved" && places.every((p) => p.role === "all" || p.role === "archive") ? places[0] : undefined;
  const from = places.find((p) => p.role === "inbox") ?? (put && places.find((p) => p.path === put.path && !p.alone)) ?? own ?? (m.reached || m.answer?.kind === "junk" ? undefined : places.find((p) => p.role === "spam")) ?? archived ?? (m.kept ? places.find((p) => p.role !== "all") ?? places[0] : undefined);
  return to && from && from.path !== to.path ? { from, to: to.path } : null;
}

/** The mails whose mark a person sees is not what it should be: it is on while one waits for them (ML23), and only the Hub's own is taken off. */
const MARKS = (sql: SQL, box: Mailbox, after: Date) => sql`select m.* from mails m where m.mailbox = ${box.id} and ${box.approved_at !== null} and m.gone_at is null and m.state = 'told' and ${OURS(sql, box)}
  and m.flagged <> (m.live is not null and m.live = 'act') and (m.tried_at is null or m.tried_at <= ${after}) order by m.id`;

/** The mails a person is done with that were not marked as read yet, folder by folder (ML77). */
const TO_READ = (sql: SQL, box: Mailbox, after: Date) => sql`select m.* from mails m where m.mailbox = ${box.id} and exists (select 1 from mail_people where person = ${box.person} and mark_read)
  and m.ended is not null and m.live is null and not m.read_set and not m.bare and m.gone_at is null and (m.tried_at is null or m.tried_at <= ${after})
  order by (select min(p.path) from mail_places p where p.mail = m.id), m.id`;

/** Files what may leave the inbox and sets the marks, until `stop` says so. */
export async function fileMails(d: MailDeps, box: Mailbox, imap: Imap, retryAfter: Date, stop: () => boolean): Promise<boolean> {
  const { sql } = d;
  let did = false;
  // The host said no to this one, or broke off on it: it stays where it is, with why, and is tried again after the next look.
  const each = async (m: MailRow, work: () => Promise<boolean>): Promise<void> => {
    try { did = (await work()) || did; } catch (e) {
      if (!(e instanceof MailError)) throw e;
      await sql`update mails set tried_at = ${d.clock.now()}, left_why = ${e.message} where id = ${m.id}`;
      if (e.trouble !== "no") throw e;
    }
  };
  for (const m of await MARKS(sql, box, retryAfter) as MailRow[]) {
    if (stop()) return did;
    await each(m, async () => {
      const at = await placeOf(sql, m.id), on = m.live === "act";
      const ours = at !== null && (on || m.flag_ours) && await imap.flag(at, on);
      await sql`update mails set flagged = ${on}, flag_ours = ${on && ours} where id = ${m.id}`;
      return true;
    });
  }
  for (const m of await TO_READ(sql, box, retryAfter) as MailRow[]) {
    if (stop()) return did;
    await each(m, async () => {
      // A mail may lie in several folders. On Gmail what it says in one it says in All Mail too.
      const places = await sql`select p.path, p.uid, f.validity, f.role from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${m.id}` as (Spot & { role: string | null })[];
      const own = places.filter((p) => p.role !== "all");
      for (const p of own.length ? own : places) await imap.read({ path: p.path, uid: Number(p.uid), validity: Number(p.validity) });
      await sql`update mails set read_set = true where id = ${m.id}`;
      return true;
    });
  }
  for (const m of await FILEABLE(sql, box, retryAfter) as MailRow[]) {
    if (stop()) return did;
    await each(m, async () => {
      const go = await moveOf(sql, box, m);
      if (go && !(await moveMail(d, box, imap, Number(m.id), go.from, go.to))) {
        // Someone moved it meanwhile: the next look says where it is.
        await lookAgain(sql, box.id, go.from.path);
        await sql`update mails set tried_at = ${d.clock.now()} where id = ${m.id}`;
        return false;
      }
      await sql`update mails set filed_at = ${d.clock.now()}, left_why = null where id = ${m.id}`;
      if (go) await moved(sql, box, Number(m.id), go.to);
      return true;
    });
  }
  return did;
}

/** Changes the words before a fact under a mail in all its settled messages, and the fact itself when there is a new one (ML64); or in those that still wait for a press. */
export async function relabel(sql: SQL, mail: number, from: LineKey, to: LineKey, value?: string, open = false): Promise<void> {
  const was = new RegExp(`${line(from)}:(\\**) ([^\\n]*)`);
  for (const q of await sql`select id, shows from questions where kind in ('mail-open', 'mail-told') and (state = 'open') = ${open} and (subject->>'mail')::bigint = ${mail}` as { id: number; shows: string }[]) {
    const shows = q.shows.replace(was, (_, bold: string, old: string) => `${line(to)}:${bold} ${value ?? old}`);
    if (shows !== q.shows) await sql`update questions set shows = ${shows}, version = version + 1 where id = ${q.id}`;
  }
}
async function moved(sql: SQL, box: Mailbox, mail: number, path: string): Promise<void> {
  const [f] = await sql`select name from mail_folders where mailbox = ${box.id} and path = ${path}` as { name: string }[];
  for (const key of ["mailDebugGoes", "mailDebugStays", "mailDebugMoved"] as const) await relabel(sql, mail, key, "mailDebugMoved", f?.name ?? path);
}

/** Puts a mail its person ended where it rests, at once and whether or not its mailbox is filed: they pressed for this one (ML62). */
export async function moveNamed(d: MailDeps, box: Mailbox, imap: Imap, mail: number): Promise<void> {
  const [m] = await d.sql`select * from mails where id = ${mail}` as MailRow[], go = m && await moveOf(d.sql, box, m);
  if (!go || !(await moveMail(d, box, imap, mail, go.from, go.to))) return;
  await d.sql`update mails set filed_at = ${d.clock.now()}, left_why = null where id = ${mail}`;
  await moved(d.sql, box, mail, go.to);
}

/** Whether a mailbox has a mail to move or to mark now. */
export const toFile = async (sql: SQL, box: Mailbox, retryAfter: Date): Promise<boolean> => (await FILEABLE(sql, box, retryAfter) as unknown[]).length > 0 || (await MARKS(sql, box, retryAfter) as unknown[]).length > 0 || (await TO_READ(sql, box, retryAfter) as unknown[]).length > 0;

/** Undoes a mail's last move (ML34): back to where it was, where it stays. Gives the folder, or null when there is none to undo. */
export async function undoMove(d: MailDeps, box: Mailbox, imap: Imap, mail: number): Promise<string | null> {
  const { sql } = d;
  const [move] = await sql`select id, from_path, to_path, was_there from mail_moves where mail = ${mail} and done_at is not null and undone_at is null order by id desc limit 1` as { id: number; from_path: string; to_path: string; was_there: boolean }[];
  const at = move && await placeOf(sql, mail, move.to_path);
  return at && await moveMail(d, box, imap, mail, at, move.from_path, { undoes: Number(move.id), stays: move.was_there }) ? move.from_path : null;
}

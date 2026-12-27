import type { SQL } from "bun";
import { readFileSync } from "node:fs";
import { holdsOutside, line, marked, saidOnce, stillWaiting, tellAgent, type ChatRow } from "imprnt-hub/plugin";
import { enter, mailbox, type MailDeps, type MailRow } from "./boxes.ts";
import { attachmentBytes, contentOf, markedMail, MOST_FILE_BYTES, placeOf } from "./content.ts";
import { instructionsOf } from "./goes-by.ts";
import { MailError, type Imap } from "./imap.ts";

// Once its person is done with a mail told in its matter's chat, that chat's agent gets it whole, as if they had dropped
// the saved mail there: its text and each attachment, as files (ML69).

/** How long more presses are waited for, so that a few in a row come as 1 message. */
export const GIVE_MS = 60_000;
/** How long until a mail that could not be fetched is tried again, and until its line has to do. */
const RETRY_MS = 5 * 60_000, LOST_MS = 86_400_000;
/** The most mails of 1 message, and the most characters of theirs, what one repeats of another not counted. */
const MOST = 25;
export const MOST_GIVEN = 60_000;
/** The most characters of a mail's own text. */
const WHOLE = 1_000_000;

type GiveDeps = MailDeps & { sees?: string | null; signal?: AbortSignal };
interface Whole { mail: number; skipped: boolean; files: { name: string; bytes: Uint8Array }[] }

/** Gives each chat the mails its person is done with there. */
export async function giveMails(d: GiveDeps): Promise<void> {
  const chats = await d.sql`select distinct (m.answer->>'chat')::bigint as chat from mails m where m.give_at <= ${d.clock.now()}` as { chat: number }[];
  for (const { chat } of chats) {
    if (d.signal?.aborted) return;
    const [c] = await d.sql`select * from chats where id = ${chat} and state = 'open' and gone_at is null` as ChatRow[];
    if (!c) { await d.sql`update mails set give_at = null where give_at is not null and (answer->>'chat')::bigint = ${chat}`; continue; }
    // One that waits for its next try holds up no other.
    const mails = await d.sql`select * from mails where give_at <= ${new Date(d.clock.now().getTime() + GIVE_MS)} and (answer->>'chat')::bigint = ${chat} order by arrived_at, id limit ${MOST}` as MailRow[];
    // A message of theirs that still waits for its turn takes these too, as long as it has room.
    const waits = await stillWaiting(d.sql, chat, GIVEN), has = waits ? await textsOf(d.sql, waits) : [];
    const into = waits && has.length < MOST && sizeOf(has) < MOST_GIVEN ? waits : null;
    const got = await wholes(d, mails.slice(0, into ? MOST - has.length : MOST), into ? has : []);
    if (got.length) await d.sql.begin(async (tx) => { await give(d, tx, c, got, into); });
  }
}

type Text = { name: string; text: string };
const sizeOf = (all: Text[]): number => saidOnce(all).reduce((n, t) => n + t.length, 0);
/** The mails a message holds already. */
const textsOf = async (sql: SQL, message: number): Promise<Text[]> =>
  (await sql`select name, path from files where message = ${message} and whole order by id` as { name: string; path: string }[]).map((f) => ({ name: f.name, text: readFileSync(f.path, "utf8") }));

/** Fetches mails whole. One that cannot be had now is tried again, and after a day its line is all there is. */
async function wholes(d: GiveDeps, mails: MailRow[], has: Text[]): Promise<Whole[]> {
  const out: Whole[] = [], open = new Map<number, Imap | null>();
  const texts = [...has];
  let size = sizeOf(texts);
  try {
    for (const m of mails) {
      if (size >= MOST_GIVEN || d.signal?.aborted) break;
      const id = Number(m.id), box = (await mailbox(d.sql, Number(m.mailbox)))!;
      let files: Whole["files"] | null = null;
      try {
        if (open.get(box.id)?.over) open.delete(box.id);
        // Out of reach once is out of reach for all of this round.
        if (!open.has(box.id)) { open.set(box.id, null); open.set(box.id, await enter(d.home, box)); }
        const imap = open.get(box.id);
        files = imap ? await whole(d, imap, m) : null;
      } catch (e) { if (!(e instanceof MailError)) throw e; }
      const now = d.clock.now();
      if (!files && now.getTime() - new Date(m.ended_at ?? now).getTime() < LOST_MS && m.gone_at === null) {
        await d.sql`update mails set give_at = ${new Date(now.getTime() + RETRY_MS)} where id = ${id} and give_at is not null`;
        continue;
      }
      if (files) { texts.push({ name: files[0]!.name, text: files[0]!.bytes.toString() }); size = sizeOf(texts); }
      out.push({ mail: id, skipped: m.ended === "skipped", files: files ?? [{ name: `mail-${id}.txt`, bytes: Buffer.from(`${m.line}\n\n${line("mailGivenLost")}`) }] });
    }
  } finally { for (const i of open.values()) await i?.close().catch(() => {}); }
  return out;
}

async function whole(d: GiveDeps, imap: Imap, m: MailRow): Promise<Whole["files"] | null> {
  const place = await placeOf(d.sql, m.id);
  if (!place) return null;
  const c = await contentOf(imap, place, WHOLE, null, { full: true });
  if (!c) return null;
  const name = `mail-${m.id}`, held = c.attachments.filter((a) => a.size > MOST_FILE_BYTES).map((a) => a.name);
  const files: Whole["files"] = [{ name: `${name}.txt`, bytes: Buffer.from([markedMail(m, c), ...(held.length ? [marked(line("mailGivenHeld", { names: held.join(", ") }))] : [])].join("\n")) }];
  for (const a of c.attachments) if (a.size <= MOST_FILE_BYTES) files.push({ name: `${name}-${a.name}`, bytes: await attachmentBytes(imap, place, a) });
  return files;
}

/** Puts mails in their chat as its person's own message with files. */
async function give(d: GiveDeps, tx: SQL, chat: ChatRow, all: Whole[], joins: number | null): Promise<void> {
  const took = (await tx`update mails set give_at = null where id = any(${tx.array(all.map((g) => g.mail), "bigint")}) and give_at is not null returning id` as { id: number }[]).map((r) => Number(r.id));
  const mails = all.filter((g) => took.includes(g.mail));
  if (!mails.length) return;
  // Its turn may have begun since: then these are a message of their own.
  const into = joins !== null && await stillWaiting(tx, Number(chat.id), GIVEN) === joins ? joins : null;
  const there = into === null ? [] : (await tx`select m.id, m.ended from files f join mails m on f.ref = 'mail-' || m.id where f.message = ${into} and f.whole order by f.id` as { id: number; ended: string | null }[]);
  const skipped = [...there.filter((m) => m.ended === "skipped").map((m) => Number(m.id)), ...mails.filter((g) => g.skipped).map((g) => g.mail)];
  const text = [line("mailGiven", { n: there.length + mails.length }), ...(skipped.length ? [line("mailGivenSkipped", { mails: skipped.join(", ") })] : []), ...[(await instructionsOf(tx, Number(chat.person))).after_got].filter(Boolean)].join("\n\n");
  // The text of each mail is whole in the message itself, so nothing of it is left to skim (ML69).
  const msg = await tellAgent(d, tx, chat, { key: GIVEN, text, into, files: mails.flatMap((g) => g.files.map((f, i) => ({ ref: `mail-${g.mail}`, ...f, whole: i === 0 }))) });
  await tx`update mails set given_in = ${msg} where id = any(${tx.array(took, "bigint")})`;
  // Its agent has them now, so its next turn brings none of them again (ML26).
  await tx`update mail_posts x set went_with = ${msg} from questions q where q.id = x.question and q.chat = ${chat.id} and x.went_with is null and x.mail = any(${tx.array(took, "bigint")})`;
  await holdsOutside(tx, Number(chat.id));
}
/** How the platform id of such a message starts. */
export const GIVEN = "mail-given-";

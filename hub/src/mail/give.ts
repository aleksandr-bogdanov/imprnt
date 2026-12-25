import type { SQL } from "bun";
import { readFileSync } from "node:fs";
import type { ChatRow } from "../chat/posts.ts";
import { line } from "../text/catalog.ts";
import { saveBytes } from "../voice/media.ts";
import { enter, mailbox, type MailDeps, type MailRow } from "./boxes.ts";
import { attachmentBytes, contentOf, marked, markedMail, mayShowKey, masked, MOST_FILE_BYTES, MOST_TEXT, placeOf } from "./content.ts";
import { MailError, type Imap } from "./imap.ts";

// Once its person is done with a mail told in its matter's chat, that chat's agent gets it whole, as if they had dropped
// the saved mail there: its text and each attachment, as files (ML69).

/** How long more presses are waited for, so that a few in a row come as 1 message. */
export const GIVE_MS = 60_000;
/** How long until a mail that could not be fetched is tried again, and until its line has to do. */
const RETRY_MS = 5 * 60_000, LOST_MS = 86_400_000;
/** The most mails of 1 message, and the most characters of theirs: its agent gets every word in the message itself, so nothing is left to skim. */
const MOST = 25;
export const MOST_GIVEN = 60_000;
/** The most characters of a mail's own text. */
const WHOLE = 1_000_000;

type GiveDeps = MailDeps & { sees?: string | null; signal?: AbortSignal };
interface Whole { mail: number; files: { name: string; bytes: Uint8Array }[] }

/** Gives each chat the mails its person is done with there. */
export async function giveMails(d: GiveDeps): Promise<void> {
  const chats = await d.sql`select distinct (m.answer->>'chat')::bigint as chat from mails m where m.give_at <= ${d.clock.now()}` as { chat: number }[];
  for (const { chat } of chats) {
    if (d.signal?.aborted) return;
    const [c] = await d.sql`select * from chats where id = ${chat} and state = 'open' and gone_at is null` as ChatRow[];
    if (!c) { await d.sql`update mails set give_at = null where give_at is not null and (answer->>'chat')::bigint = ${chat}`; continue; }
    // One that waits for its next try holds up no other.
    const mails = await d.sql`select * from mails where give_at <= ${new Date(d.clock.now().getTime() + GIVE_MS)} and (answer->>'chat')::bigint = ${chat} order by arrived_at, id limit ${MOST}` as MailRow[];
    const got = await wholes(d, mails);
    if (got.length) await d.sql.begin(async (tx) => { await give(d, tx, c, got); });
  }
}

/** Fetches mails whole. One that cannot be had now is tried again, and after a day its line is all there is. */
async function wholes(d: GiveDeps, mails: MailRow[]): Promise<Whole[]> {
  const out: Whole[] = [], open = new Map<number, Imap | null>();
  let size = 0;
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
      size += files?.[0]!.bytes.toString().length ?? 0;
      out.push({ mail: id, files: files ?? [{ name: `mail-${id}.txt`, bytes: Buffer.from(`${m.line}\n\n${line("mailGivenLost")}`) }] });
    }
  } finally { for (const i of open.values()) await i?.close().catch(() => {}); }
  return out;
}

async function whole(d: GiveDeps, imap: Imap, m: MailRow): Promise<Whole["files"] | null> {
  const place = await placeOf(d.sql, m.id);
  if (!place) return null;
  // A mask fits the mail as its reader had it, so one with a mask is fetched at that same length.
  const c = await contentOf(imap, place, m.mask ? MOST_TEXT : WHOLE, m.mask ? d.sees ?? null : null);
  if (!c) return null;
  const shown = m.mask ? masked(c, m.mask) : c, name = `mail-${m.id}`;
  const held = c.attachments.filter((a) => a.runs || a.size > MOST_FILE_BYTES || mayShowKey(c, m, a)).map((a) => a.name);
  const files: Whole["files"] = [{ name: `${name}.txt`, bytes: Buffer.from([shown ? markedMail(m, shown) : `${m.line}\n\n${line("mailAskKey")}`, ...(held.length ? [marked(line("mailGivenHeld", { names: held.join(", ") }))] : [])].join("\n")) }];
  // A key may stand in a file itself, where nothing can take it out (ML56). What can only be run is given to nobody.
  // Each that is left out is named in the text, so its agent asks for it.
  for (const a of c.attachments) if (!a.runs && a.size <= MOST_FILE_BYTES && !mayShowKey(c, m, a)) files.push({ name: `${name}-${a.name}`, bytes: await attachmentBytes(imap, place, a) });
  return files;
}

/** Puts mails in their chat as its person's own message with files. */
async function give(d: GiveDeps, tx: SQL, chat: ChatRow, all: Whole[]): Promise<void> {
  const now = d.clock.now();
  const took = (await tx`update mails set give_at = null where id = any(${tx.array(all.map((g) => g.mail), "bigint")}) and give_at is not null returning id` as { id: number }[]).map((r) => Number(r.id));
  const mails = all.filter((g) => took.includes(g.mail));
  if (!mails.length) return;
  const [msg] = await tx`insert into messages (chat, platform_id, person, kind, text, sent_at, received_at) values (${chat.id}, ${GIVEN + crypto.randomUUID()}, ${chat.person}, 'person', ${line("mailGiven", { n: mails.length })}, ${now}, ${now}) returning id` as { id: number }[];
  for (const g of mails) for (const f of g.files) {
    const path = saveBytes(d.home, { kind: "file", name: f.name, chat: Number(chat.id), person: Number(chat.person), received_at: now }, f.bytes);
    await tx`insert into files (message, ref, kind, name, size, path, saved_at, came_at) values (${msg!.id}, ${`mail-${g.mail}`}, 'file', ${f.name}, ${f.bytes.length}, ${path}, ${now}, ${now})`;
  }
  // Its agent has them now, so its next turn brings none of them again (ML26).
  await tx`update mail_posts x set went_with = ${msg!.id} from questions q where q.id = x.question and q.chat = ${chat.id} and x.went_with is null and x.mail = any(${tx.array(took, "bigint")})`;
  await tx`update chats set last_message_at = ${now}, holds_mail = true where id = ${chat.id}`;
}
/** How the platform id of such a message starts. */
export const GIVEN = "mail-given-";

/** The text of a mail given whole, for its message; of one longer than a message holds, how it begins and where the rest is. Nothing for any other file. */
export function givenText(ref: string | null, name: string, path: string): string[] {
  if (!ref || !/^mail-\d+$/.test(ref) || name !== `${ref}.txt`) return [];
  const text = readFileSync(path, "utf8"), end = text.length <= 2 * MOST_GIVEN ? text.length : text.lastIndexOf("\n", 2 * MOST_GIVEN);
  return [text.slice(0, end), ...(end < text.length ? [line("mailGivenMore", { name, from: text.slice(0, end).split("\n").length + 1 })] : [])];
}

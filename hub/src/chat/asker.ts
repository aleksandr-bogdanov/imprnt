import type { SQL } from "bun";
import { basename } from "node:path";

// The person a turn answers (AP04 X43): one rule, which every door of a chat's engine (its Hub server, its tool proxies
// and its Core gate) reads from the store on each call, for the turn of the engine making the call, found by its folder.

/**
 * The person whose own message a turn answers, who alone can answer what it asks and whose own tools it may use; none
 * for background work or its carry-on, including a starting brief, which allows no Hub action (AP04 CH38 X43).
 */
export const askerOf = (m: { kind: string; original_kind?: string | null; person: number | null }): number | null =>
  (m.kind === "person" || (m.kind === "carry-on" && m.original_kind === "person")) && m.person !== null ? Number(m.person) : null;

/** A turn as its engine's own lookup finds it: none (`open` false), or its message, its asker and what it carries on. */
export type Turn = { open: boolean; message: number | null; asker: number | null; agent: boolean; continues: number | null };

const NO_TURN: Turn = { open: false, message: null, asker: null, agent: false, continues: null };

/**
 * The turn whose engine runs in `folder`, from the store: the one open record in `turn_records` (neither ended nor
 * decided) of the chat that answers a message or runs an approved fix and carries that folder, the message it answers
 * and that message's asker. The one lookup every door of a chat's engine makes on each call, never from its launch: the
 * Hub's MCP server and each tool proxy alike, each told its engine's folder, which a kept-running session writes on
 * each turn's record before handing it the prompt (EN33 X43 LG29). So another turn running in the same chat at the same
 * time, a fix beside a person's message or the other way round, lends it nothing. No folder, or none or two such
 * records, is no turn, and every door then fails closed. A turn of no person's message is open with no asker; an
 * approved fix's is its approver's, whose tools and requests it acts for (SR21), and answers no message; a worker's or
 * a harvest's record is its own, never a chat turn. `agent` says the turn handles another chat's agent's message;
 * `continues` names the person whose own request such a turn carries on: an errand whose chain began with that
 * person's own message in this same chat, such as the reply to their errand landing back there (X43 AM11), and a
 * council's news, its asker's (CO28). A chain whose first message is gone continues no one's.
 */
export async function turnIn(sql: SQL, chat: number, folder: string | null | undefined): Promise<Turn> {
  if (!folder) return NO_TURN;
  const rows = await sql`select r.message, m.kind, coalesce(o.person, m.person) as person, o.kind as original_kind, (select coalesce(f.owner, f.approver) from fixes f where f.record = r.id) as fixer,
                           (select s.person from messages s where s.id = coalesce(o.chain, m.chain) and s.kind = 'person' and s.chat = r.chat) as started_by,
                           (select k.asker from councils k where k.id = coalesce(o.council, m.council)) as council_asker
                         from turn_records r left join messages m on m.id = r.message left join messages o on o.id = m.carry_of
                         where r.chat = ${chat} and r.folder = ${basename(folder)} and r.owner in ('message', 'fix') and r.ended is null and r.decided is null` as { message: number | null; kind: string | null; person: number | null; original_kind: string | null; started_by: number | null; council_asker: number | null; fixer: number | null }[];
  if (rows.length !== 1) return NO_TURN;
  const r = rows[0]!;
  // Another chat's agent's message, a carried-on one included, is no person's request in this chat (AM08 X43).
  const kind = r.original_kind ?? r.kind ?? "";
  const agent = ["errand", "agent"].includes(kind);
  const continues = kind === "errand" && r.started_by !== null ? Number(r.started_by) : kind === "council" && r.council_asker !== null ? Number(r.council_asker) : kind === "worker" && r.person !== null ? Number(r.person) : null;
  // An approved fix's turn is its approver's, or the owner's of the notes it fixes (SR21 X36).
  if (r.fixer !== null) return { open: true, message: null, asker: Number(r.fixer), agent: false, continues: null };
  return { open: true, message: r.message === null ? null : Number(r.message), asker: r.kind === null ? null : askerOf({ kind: r.kind, person: r.person, original_kind: r.original_kind }), agent, continues };
}

/**
 * Whether the turn whose engine runs in `folder` carries its chat's own person's yes: it answers a message, and that
 * message is the chat's person's own or a carry-on of it (X43 CH38 AM08). An approved fix answers no message, so even
 * its approver's fix gives no yes to a destructive call; no other turn of the same chat lends its asker. A session that
 * holds words from outside, such as a mail's, gives none either, since what it asks for may be their idea (ML41).
 */
export async function ownYes(sql: SQL, chat: number, folder: string | null): Promise<boolean> {
  const turn = await turnIn(sql, chat, folder);
  if (turn.message === null || turn.asker === null) return false;
  const owner = (await sql`select person, holds_outside from chats where id = ${chat}` as { person: number; holds_outside: boolean }[])[0];
  return !!owner && !owner.holds_outside && turn.asker === Number(owner.person);
}

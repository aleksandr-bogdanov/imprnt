import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { turnIn } from "../chat/asker.ts";
import { inTouch } from "../chat/cards.ts";
import { AGENT_ID, nameKey } from "../chat/names.ts";
import type { ChatRow } from "../chat/posts.ts";
import { systemClock } from "../clock.ts";
import { machineLogin } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import type { HubTool, McpContext } from "../mcp/server.ts";
import { readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { line, type Line } from "../text/catalog.ts";
import { chainStops, linkOf, nextLink, targetsOf } from "./messages.ts";

// The Hub's message tool, `hub_message` (page 211): a chat's agent sends text to another chat of the household, or lists
// the chats that can take one. The sender is the chat whose turn the call belongs to, the turn of the engine making it,
// read from the store by that engine's folder (X43); a worker's or a council seat's server has no such tool (AM04).
// Send writes the message's row in the target chat and answers "queued" at once: the target's machine takes it from
// there (AM05 X14).

export const MESSAGE_TOOL: HubTool = {
  name: "hub_message",
  description: line("mcpMessageAbout"),
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["send", "targets"], description: line("mcpMessageAction") },
      target: { type: "string", description: line("mcpMessageTarget") },
      text: { type: "string", description: line("mcpMessageText") },
      key: { type: "string", description: line("mcpMessageKey") },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

const said = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });
const notSent = (reason: Line) => said(line("mcpMessageNotSent", { reason }), true);

type Target = ChatRow & { person_name: string };

/**
 * A target by its chat name in any case, or by its agent's number written in its own form, #7, which no chat is named:
 * a bare number is a name, so a chat named 7 is never mistaken for agent 7 (AM02). Found whatever its state, so a
 * repeated send finds its first. Every Discord General is called General (CH58): that name is the sender's own
 * person's General first, and another person's is reached by its agent's number.
 */
async function targetNamed(sql: SQL, named: string, person: number): Promise<Target | null> {
  const id = AGENT_ID.exec(named)?.[1];
  return (id ? await sql`select c.*, p.name as person_name from chats c join people p on p.id = c.person where c.id = ${Number(id)}`
    : await sql`select c.*, p.name as person_name from chats c join people p on p.id = c.person where c.name_key = ${nameKey(named)}
                order by c.person = ${person} desc, c.id` as Target[])[0] as Target | undefined ?? null;
}

export async function messageTool(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (ctx?.worker != null) return said(line("mcpWorkerNotHere"), true);
  if (!ctx || ctx.chat === null) return said(line("mcpNoChat"), true);
  const clock = ctx.clock ?? systemClock;
  const here = thisMachine(ctx.home);
  const sql = connect(ctx.home, machineLogin(here), undefined, 1);
  try {
    const me = (await sql`select c.*, p.name as person_name from chats c join people p on p.id = c.person where c.id = ${ctx.chat}` as Target[])[0];
    if (!me) return said(line("mcpNoChat"), true);
    const reachable = await targetsOf(sql, me.id);
    const list = reachable.map((t) => line("messageSpeaker", { chat: t.name, person: t.person })).join(", ");
    if (args.action === "targets") return said(reachable.length ? line("mcpMessageTargets", { chats: list }) : line("mcpMessageNoTargets"));
    if (args.action !== "send") return said(line("mcpMessageBadAction"), true);
    const s = readSettings(ctx.home.settings).settings;
    const text = typeof args.text === "string" ? args.text : "";
    const named = typeof args.target === "string" ? args.target.trim() : "";
    const target = named ? await targetNamed(sql, named, me.person) : null;
    // The turn it is sent from, the engine's own by its folder, as the store holds it: its message, a carry-on's
    // original, and who asked (X43 CT08).
    const turn = await turnIn(sql, me.id, ctx.folder);
    const from = turn.message === null ? null : await linkOf(sql, turn.message);
    if (!from) return notSent(line("messageWhyNoTurn"));
    // The same send repeated is one message: its key, given or made from the turn's message, the target and the words (AM23).
    const given = typeof args.key === "string" && args.key.trim() ? `key:${args.key.trim()}` : null;
    const key = given ?? (target ? `auto:${createHash("sha256").update(`${from.message}\n${target.id}\n${text}`).digest("hex")}` : null);
    // An errand is any message of a chain a person's own message started, the reply included, and what a turn on a
    // worker's report or a council's news sends on for its retained requester, even after the first message is gone;
    // any other is background (AM14 AM15 CO28).
    const fromPerson = (from.kind === "worker" || from.kind === "council") && turn.continues !== null;
    const kind = from.kind === "person" || from.kind === "errand" || fromPerson ? "errand" : "agent";
    const link = nextLink(from);
    // Received as of this machine's own last beat, the time its runtime keeps in the store, which the target's turn
    // stamps after (MS04).
    const beat = (await sql`select at from in_touch where machine = ${here}` as { at: Date }[])[0]?.at;
    const at = beat ? new Date(beat) : clock.now();
    const out = await sql.begin(async (tx): Promise<{ to: number } | Line> => {
      // A send already made with this key is found first, under the key's own lock, so two at once are one message, and
      // a repeat is answered with its first's receipt whatever changed since, its target closed included (AM23 AM05).
      if (key !== null) {
        await tx`select pg_advisory_xact_lock(2111, hashtext(${`${me.id}\n${key}`}))`;
        const same = (await tx`select chat, text, send_text_hash from messages where from_chat = ${me.id} and send_key = ${key}` as { chat: number; text: string; send_text_hash: string | null }[])[0];
        if (same) return (same.send_text_hash === null ? same.text === text : same.send_text_hash === createHash("sha256").update(text).digest("hex")) ? { to: Number(same.chat) } : line("messageWhyKeyUsed");
      }
      if (!text.trim()) return line("messageWhyNoText");
      if (text.length > s.messageLength) return line("messageWhyTooLong", { count: text.length, most: s.messageLength });
      // Workers and council seats are no chats, and an archived chat, one being made or deleted, and the sender are not
      // open targets (AM03). The target's row is held as the message goes in: an archive or a delete that came first is
      // seen, one after it sees the message (AM28).
      const open = target && reachable.some((t) => Number(t.id) === Number(target.id)) && (await tx`select 1 from chats where id = ${target.id} and state = 'open' for share`).length;
      if (!open) return reachable.length ? line("messageWhyNoTarget", { target: named, chats: list }) : line("messageWhyNoTargets", { target: named });
      // The chain's link is taken last, with the message, so a send refused for any other reason takes none (AM12 AM25).
      const stops = await chainStops(tx, link, s, true);
      if (stops) return stops;
      await tx`insert into messages (chat, platform_id, kind, text, received_at, from_chat, from_name, from_person, from_person_name, asked_by, send_key, chain, hop)
               values (${target!.id}, ${`agent-${crypto.randomUUID()}`}, ${kind}, ${text}, ${at}, ${me.id}, ${me.name}, ${me.person}, ${me.person_name},
                       ${turn.asker ?? turn.continues ?? me.person}, ${key}, ${link.chain}, ${link.hop})`;
      return { to: Number(target!.id) };
    });
    if (typeof out === "string") return notSent(out);
    const to = (await sql`select * from chats where id = ${out.to}` as ChatRow[])[0]!;
    const queued = line("mcpMessageQueued", { chat: to.name });
    // A target whose machine is off or asleep reads it only once that machine is back, and the sender is told (AM06).
    const mine = (await sql`select at from in_touch where machine = ${here}` as { at: Date }[])[0]?.at;
    if (await inTouch(sql, to.machine, here, mine ? new Date(mine) : clock.now())) return said(queued);
    const machine = (await sql`select name from machines where machine = ${to.machine}` as { name: string }[])[0]?.name ?? to.machine;
    return said(`${queued}\n${line("mcpMessageMachineAway", { chat: to.name, machine })}`);
  } finally {
    await sql.close().catch(() => {});
  }
}

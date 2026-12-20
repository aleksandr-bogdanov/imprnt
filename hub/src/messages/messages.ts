import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import type { ChatApp, Platform } from "../chat/app.ts";
import { onClosing } from "../chat/jobs.ts";
import { send, storeAnswer, storeLine, toGeneral, type ChatRow, type SendDeps } from "../chat/posts.ts";
import { inTouch, passed, reasonFor, type PersonLimits } from "../chat/cards.ts";
import { waitOf } from "../slots/slots.ts";
import { providerName, quotaHold, when, type Admitted } from "../logins/state.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { line, type Line } from "../text/catalog.ts";
import { said } from "../text/said.ts";

// Messages between chats (page 211): one chat's agent sends text to another chat's agent through the Hub. A message is
// a row of the chat it goes to, which that chat's machine takes like any other (X14); the sender keeps no hold on it.
// Every message is a link of a chain that a message of no agent started, a person's own message above all, and the
// chain is cut by its hops in a row and by its links in all (AM12 AM25).

/** Whether a message is another chat's agent's: an errand, the person's own work at every hop, or a background message (AM14 AM15). */
export const isAgentMessage = (kind: string | null | undefined): boolean => kind === "errand" || kind === "agent";

/** Where a turn's message stands in its chain: the message itself or the original a carry-on stands for (CT08). */
export interface Link { message: number; kind: string; chain: number; hop: number }

/**
 * The chain link of a message: a carry-on's original's; a message no chain carries in starts its own, at hop 0 (AM12).
 */
export async function linkOf(sql: SQL, message: number): Promise<Link | null> {
  const r = (await sql`select coalesce(o.id, m.id) as id, coalesce(o.kind, m.kind) as kind, coalesce(o.chain, m.chain, o.id, m.id) as chain, coalesce(o.hop, m.hop) as hop
                        from messages m left join messages o on o.id = m.carry_of where m.id = ${message}` as { id: number; kind: string; chain: number; hop: number }[])[0];
  return r ? { message: Number(r.id), kind: r.kind, chain: Number(r.chain), hop: Number(r.hop) } : null;
}

/** An agent message or a worker sent from a turn whose message is `from` is one hop more, in the same chain (AM12 WK29). */
export const nextLink = (from: Link | null): { chain: number | null; hop: number } => (from ? { chain: from.chain, hop: from.hop + 1 } : { chain: null, hop: 0 });

/**
 * Why a new link of a chain, a message or a worker, may not be made, or null; asked to `take`, the link is counted in
 * the same statement, so two at once count each other, and in the caller's transaction, so a link that is not made in
 * the end is not counted (AM12 AM25 WK29). The limits are the settings as they are now; a chain's count is what it
 * took in all, never the rows still there.
 */
export async function chainStops(tx: SQL, link: { chain: number | null; hop: number }, s: Pick<Settings, "hopLimit" | "chainLimit">, take: boolean, links = 1): Promise<Line | null> {
  if (link.chain === null) return null;
  if (link.hop > s.hopLimit) return line("messageWhyChainCut", { count: link.hop - 1 });
  // Several links at once, as a council's seats, are taken whole or not at all (AM25).
  const taken = take
    ? await tx`insert into message_chains (chain, links) select ${link.chain}::bigint, ${links}::int where ${links}::int <= ${s.chainLimit}::int
               on conflict (chain) do update set links = message_chains.links + ${links}::int where message_chains.links + ${links}::int <= ${s.chainLimit}::int returning links`
    : await tx`select 1 where coalesce((select links from message_chains where chain = ${link.chain}), 0) + ${links}::int <= ${s.chainLimit}::int`;
  if (taken.length) return null;
  const n = (await tx`select links from message_chains where chain = ${link.chain}` as { links: number }[])[0]?.links ?? 0;
  return line("messageWhyChainFull", { count: Number(n) });
}

/** The chats a chat's agent can message: every open chat of the household but itself (AM01 AM03). */
export async function targetsOf(sql: SQL, chat: number): Promise<{ id: number; name: string; person: string }[]> {
  return await sql`select c.id, c.name, p.name as person from chats c join people p on p.id = c.person
                   where c.state = 'open' and c.id <> ${chat} order by p.id, c.id` as { id: number; name: string; person: string }[];
}

/**
 * A message's text as the agent's own, whatever it holds: each line from `from` on carries the mark that says so, so
 * no line of it, a Hub line pasted as any platform shows it included, ever passes for the Hub's word (AM09). A line that
 * follows the From words on the same line needs none.
 */
export const agentText = (text: string, from = 0): string =>
  text.split("\n").map((l, i) => (i < from ? l : `${line("agentTextMark")} ${l}`)).join("\n");

/** The sender of a message as an agent and the chat log name it: its chat and its person (AM07 AM22). */
export const speakerOf = (m: { from_name: string | null; from_person_name: string | null }): Line => line("messageSpeaker", { chat: m.from_name ?? "", person: m.from_person_name ?? "" });

/**
 * When the target's machine takes a message, the Hub shows it in that chat with who sent it, before the agent's answer,
 * in the transaction that takes it and under its row's lock: its post is its own mark, so it is shown once, also when a
 * turn that never reached the engine takes it again (AM10 AM27 X35). During its person's quiet hours it waits with the
 * answer, as every post that is no answer to their own message does (AM32 X26). The waiting line in the sending chat
 * goes with the take (AM30).
 */
export async function shown(tx: SQL, app: ChatApp | undefined, chat: ChatRow, m: { id: number; text: string; from_name?: string | null; from_person_name?: string | null }, at: Date): Promise<void> {
  await tx`update message_waits set state = 'taken' where message = ${m.id} and state = 'waiting'`;
  if ((await tx`select 1 from posts where message = ${m.id} and kind = 'lineAgentMessage' limit 1`).length) return;
  const text = line("lineAgentMessage", { chat: m.from_name ?? "", person: m.from_person_name ?? "", message: agentText(m.text, 1) });
  await storeAnswer(tx, chat, m.id, text, app?.limit ?? 2000, at, "lineAgentMessage");
}

/**
 * What the receiving agent reads: the header that names the sender, then the message as the agent's text (AM07 AM09).
 * A carry-on's words hold their original's already marked (CT03).
 */
export function agentReads(m: { from_name: string | null; from_person_name: string | null }, owner: string, text: string, own: boolean): string[] {
  return [line("agentMessageFrom", { chat: m.from_name ?? "", person: m.from_person_name ?? "", owner }), own ? agentText(text) : text];
}

/**
 * Who answers a question a chat asks while its turn handles another chat's message: that chat's own person, never the
 * sender's nor whoever wrote there last (AM31 AP04). Null when the turn handles no agent message.
 */
export async function agentTurnOwner(sql: SQL, chat: number, message: number | null | undefined): Promise<number | null> {
  if (message === null || message === undefined) return null;
  const r = (await sql`select coalesce(o.kind, m.kind) as kind, c.person from messages m left join messages o on o.id = m.carry_of join chats c on c.id = m.chat
                        where m.id = ${message} and m.chat = ${chat}` as { kind: string; person: number }[])[0];
  return r && isAgentMessage(r.kind) ? Number(r.person) : null;
}

/**
 * Who answers what the Ask tool and a cut-off turn ask while a turn handles a message no person of the chat sent, from
 * the message's recorded origin: a council's news, a carry-on of it included, the person who asked for the council
 * (CO28 X43); another chat's message as `agentTurnOwner` says.
 */
export async function turnOwner(sql: SQL, chat: number, message: number | null | undefined): Promise<number | null> {
  if (message === null || message === undefined) return null;
  const k = (await sql`select k.asker from messages m left join messages o on o.id = m.carry_of join councils k on k.id = coalesce(o.council, m.council)
                        where m.id = ${message} and m.chat = ${chat}` as { asker: number | null }[])[0];
  return k?.asker != null ? Number(k.asker) : await agentTurnOwner(sql, chat, message);
}

// ---- Held (AM16 AM17) ----

/**
 * A message the plan holds is kept with the reset of the windows that hold it, which the Board shows until it runs
 * (AM17). A background message also gets one line in the sending chat, or in its sender's General once that chat is
 * gone; a second only when the reset moves. Only a hold of the plan's: a wait for any other cause, or a hold with no
 * known reset, says nothing here (AM16 LG15). The mark and the line commit together. An errand, its kind being its
 * original's, is held only at the plan's hold line, never at the threshold, and its sender's one line is page 201's
 * wait line (MS15 X35).
 */
export async function heldLine(d: { sql: SQL; clock: Clock; apps: Partial<Record<Platform, ChatApp>>; settingsFile: string }, chat: ChatRow, message: number, runs: Admitted, kind: string): Promise<void> {
  const now = d.clock.now();
  const hold = await quotaHold(d.sql, runs, kind, now);
  if (!hold) return;
  // A hold whose reset is not known is shown on the Board all the same; only its line waits for a known reset (AM17 AM16).
  const reset = hold.until ?? null;
  const read = readSettings(d.settingsFile);
  const plan = String(providerName(read.agents, runs.preset.engine));
  const time = reset === null ? "" : when(reset, read.settings.timeZone);
  await d.sql.begin(async (tx) => {
    const moved = await tx`insert into message_holds (message, until, plan) values (${message}, ${reset}, ${plan})
                           on conflict (message) do update set until = excluded.until, plan = excluded.plan where message_holds.until is distinct from excluded.until returning message`;
    if (!moved.length || kind === "errand" || reset === null) return;
    const m = (await tx`select coalesce(o.from_chat, m.from_chat) as from_chat, coalesce(o.from_name, m.from_name) as from_name, coalesce(o.from_person, m.from_person) as from_person
                        from messages m left join messages o on o.id = m.carry_of where m.id = ${message}` as { from_chat: number | null; from_name: string | null; from_person: number | null }[])[0];
    if (!m) return;
    const from = m.from_chat === null ? null : (await tx`select * from chats where id = ${m.from_chat} and state <> 'deleting'` as ChatRow[])[0];
    if (from) await storeLine(tx, d.apps[from.platform], from, "lineMessageHeld", { chat: chat.name, plan, time }, now);
    else if (m.from_person !== null) await toGeneral(tx, d.apps, m.from_person, "lineMessageHeldGone", { from: m.from_name ?? "", chat: chat.name, plan, time }, now);
  });
}

/** The held messages the Board shows until they run, a message held after a refused try included: the held line's facts (AM17). */
export async function heldMessages(sql: SQL): Promise<{ from: string; chat: string; chatId: number; until: Date | null; plan: string }[]> {
  const rows = await sql`select coalesce(o.from_name, m.from_name) as from_name, c.name, c.id, h.until, h.plan from message_holds h join messages m on m.id = h.message
                         left join messages o on o.id = m.carry_of join chats c on c.id = m.chat
                         where m.outcome is null and m.answer is null and m.held = 'plan' order by m.id` as { from_name: string | null; name: string; id: number; until: Date | null; plan: string }[];
  return rows.map((r) => ({ from: r.from_name ?? "", chat: r.name, chatId: Number(r.id), until: r.until === null ? null : new Date(r.until), plan: r.plan }));
}

// ---- The target closed after the send (AM28) ----

/**
 * A chat archived or deleted with messages it has not read: each sending chat gets one line, a deleted target's
 * messages will not be read, an archived one's wait for a reopen (CH29), and the waiting line of each loses its button.
 * Run in the transaction that changes the chat's state, once per change; it holds each message's row, so a waiting line
 * made at the same time sees the change (AM30).
 */
onClosing(async (tx, chat, state, at, apps) => {
  const rows = await tx`select m.id, m.from_chat, c.name from messages m join chats c on c.id = m.chat
                        where m.chat = ${chat} and m.kind in ('errand', 'agent') and m.outcome is null and not m.taken and m.from_chat is not null order by m.id for update of m` as { id: number; from_chat: number; name: string }[];
  if (!rows.length) return;
  if (state === "deleting") await tx`update message_waits set state = 'gone' where message in ${tx(rows.map((r) => r.id))} and state = 'waiting'`;
  for (const from of new Set(rows.map((r) => Number(r.from_chat)))) {
    const c = (await tx`select * from chats where id = ${from} and state not in ('deleting') and id <> ${chat}` as ChatRow[])[0];
    if (c) await storeLine(tx, apps?.[c.platform], c, state === "deleting" ? "lineMessageDeleted" : "lineMessageArchived", { chat: rows[0]!.name }, at ?? new Date());
  }
});

// ---- Waiting (AM30 MS15) ----

export interface WaitDeps extends SendDeps { sql: SQL; machine: string; apps: Partial<Record<Platform, ChatApp>> }

/** A message waits for a machine that is off or asleep: its line has Withdraw (AM30 MS32). */
const MACHINE: Said = { key: "waitMachine" };

/**
 * On the main machine: each agent message not taken has its waiting line in the sending chat, once, while its chat's
 * machine is off or asleep, with Withdraw for the person who asked (AM30). An errand is its person's own work, so it
 * also waits as a person's message does: while its open chat holds it past its asker's limit, or a refusal or a slot
 * holds it, a refusal found on its own try included, the line names the reason page 201's list gives first (MS13
 * MS15), the asker's limits being the stored asker's, who gains no say in the target chat by it. A closed target's
 * wait is AM28's line. Judged as the cards judge a machine (MS24). A carry-on waits as its original, with its sender
 * and asker (CT08). Withdraw is only for a message its target's agent never read, which its From post settles, so a
 * message a recovery takes again never gets it back (AM30). Each line is made under its message's lock with the
 * message still waiting and its chat not being deleted, so a take or a delete at the same time is seen; a line that
 * went once its message was taken comes back as a new one when a refusal holds the message again.
 */
export async function newWaits(d: WaitDeps): Promise<void> {
  const now = d.clock.now();
  const read = readSettings(d.settingsFile);
  const rows = await d.sql`select m.id, m.chat, coalesce(o.kind, m.kind) as kind, m.taken,
                           m.received_at, m.acked_at, m.started_at, m.held, coalesce(o.from_chat, m.from_chat) as from_chat, coalesce(o.asked_by, m.asked_by) as asked_by,
                           c.name, c.machine, c.person, c.state, coalesce(x.name, c.machine) as machine_name, p.ack_limit, p.start_limit, p.step_limit, p.delivery_limit,
                           w.reason, w.state as shown_state
                           from messages m left join messages o on o.id = m.carry_of join chats c on c.id = m.chat join people p on p.id = coalesce(o.asked_by, m.asked_by)
                           left join machines x on x.machine = c.machine left join message_waits w on w.message = m.id
                           where coalesce(o.kind, m.kind) in ('errand', 'agent') and m.outcome is null and (not m.taken or m.held is not null)
                           and (w.message is null or w.state in ('waiting', 'taken'))
                           and exists (select 1 from chats f where f.id = coalesce(o.from_chat, m.from_chat)) order by m.id` as
    ({ id: number; chat: number; kind: string; taken: boolean; received_at: Date; acked_at: Date | null; started_at: Date | null; held: string | null; from_chat: number; asked_by: number;
       name: string; machine: string; person: number; state: string; machine_name: string; reason: Said | null; shown_state: string | null } & PersonLimits)[];
  for (const r of rows) {
    const away = !(await inTouch(d.sql, r.machine, d.machine, now));
    const errand = r.kind === "errand" && r.state === "open" && (r.held !== null || passed(r, null, r, now.getTime()) !== null || (await waitOf(d.sql, r.id)) !== null);
    // AM16 already posts the background quota hold once per reset; it needs no second waiting line (X35).
    const reason = away ? MACHINE : (errand || (r.held !== null && r.held !== "plan")) ? await reasonFor(d.sql, r, r, read, false, now) : null;
    if (r.shown_state === "waiting" && JSON.stringify(reason) === JSON.stringify(r.reason)) continue;
    await d.sql.begin(async (tx) => {
      if (!(await tx`select 1 from messages where id = ${r.id} and outcome is null and (not taken or held is not null) for update`).length) return;
      if (!(await tx`select 1 from chats where id = ${r.chat} and state <> 'deleting'`).length) return;
      if (!reason) {
        await tx`update message_waits set state = 'taken' where message = ${r.id} and state = 'waiting'`;
        return;
      }
      await tx`insert into message_waits (message, chat, person, target, machine, reason) select ${r.id}, ${r.from_chat}, ${r.asked_by}, ${r.name}, ${r.machine_name}, ${reason}
               where exists (select 1 from chats where id = ${r.from_chat})
               on conflict (message) do update set reason = excluded.reason, machine = excluded.machine, state = 'waiting',
               platform_id = case when message_waits.shown = 'removed' then null else message_waits.platform_id end
               where message_waits.state in ('waiting', 'taken')`;
    });
  }
}

/** What a waiting line shows now, as the store says it: waiting with its reason, withdrawn, or removed once its message is taken or gone. */
const REACHED = `(select reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id)) from messages m left join messages o on o.id = m.carry_of where m.id = message_waits.message)`;
const WANT = `case when state = 'waiting' then 'waiting:' || coalesce(reason::text, '') || case when ${REACHED} then ':read' else '' end when state = 'withdrawn' then 'withdrawn' else 'removed' end`;

/** The sending chats with a waiting line to post, edit or remove. */
export async function chatsWithWaits(sql: SQL): Promise<number[]> {
  return (await sql.unsafe(`select distinct chat from message_waits where shown is distinct from ${WANT} order by chat`) as { chat: number }[]).map((r) => Number(r.chat));
}

/**
 * Posts, edits or removes one sending chat's waiting lines, through the store, as questions are kept (AP15 MS20). A line
 * the platform refuses for good to delete, such as Telegram's after 48 hours, loses its button by an edit instead, and
 * counts as removed only once that edit landed.
 */
export async function keepWaits(d: WaitDeps, chatId: number): Promise<void> {
  const { sql, clock } = d;
  const chat = (await sql`select * from chats where id = ${chatId}` as ChatRow[])[0];
  const app = chat && d.apps[chat.platform];
  if (!chat || !app || !chat.place || chat.gone_at) return;
  const place = chat.place;
  const rows = await sql.unsafe(`select *, ${WANT} as want,
      ${REACHED} as reached
      from message_waits where chat = $1 and shown is distinct from ${WANT} order by message`, [chatId]) as
    { message: number; target: string; machine: string; reached: boolean; reason: Said | null; want: string; platform_id: string | null; tries: number; next_try_at: Date | null }[];
  for (const w of rows) {
    if (w.next_try_at && new Date(w.next_try_at) > clock.now()) continue;
    const want = w.want;
    const done = async () => { await sql`update message_waits set shown = ${want}, tries = 0, next_try_at = null where message = ${w.message}`; };
    if (want === "removed" && !w.platform_id) { await done(); continue; }
    const machine = !w.reason || w.reason.key === MACHINE.key;
    const words = machine ? line("messageWaits", { chat: w.target, machine: w.machine }) : line("messageWaitsWhy", { chat: w.target, reason: said(w.reason!) });
    const go = async () => {
      if (want === "removed") {
        const gone = await app.remove(place, w.platform_id!);
        if (gone === "done") return { ok: true as const, id: w.platform_id! };
        if (gone === "failed") return { ok: false as const, cause: line("sendRefused"), unsure: false };
        return await app.edit(place, w.platform_id!, words, { buttons: [] });
      }
      const view = want.startsWith("waiting:")
        ? { text: words, buttons: machine && !w.reached ? [{ id: `withdraw:${w.message}`, label: line("buttonWithdrawMessage"), kind: "no" as const }] : [] }
        : { text: line("messageWithdrawn", { chat: w.target }), lead: line("leadMessageWithdrawn"), buttons: [] };
      return w.platform_id ? await app.edit(place, w.platform_id, view.text, view) : await app.post(place, view.text, view);
    };
    await send(d, chat, Number(w.tries), go, async (r) => {
      if (r.ok) await sql`update message_waits set platform_id = ${r.id}, shown = ${want}, tries = 0, next_try_at = null where message = ${w.message}`;
      else await sql`update message_waits set tries = ${r.tries}, next_try_at = ${r.next} where message = ${w.message}`;
    }, !w.platform_id);
  }
}

/** The person whose Withdraw an agent message's waiting line is, with their name, or null (AM30). */
export async function waitOwner(sql: SQL, message: number): Promise<{ person: number; name: string } | null> {
  return (await sql`select w.person, p.name from message_waits w join people p on p.id = w.person where w.message = ${message}` as { person: number; name: string }[])[0] ?? null;
}

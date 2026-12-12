import type { SQL } from "bun";
import { readSettings } from "../settings/settings.ts";
import type { ChatRow } from "../chat/posts.ts";
import { setupOf, type Setup } from "../chat/setup.ts";
import { betweenTurns } from "../chat/jobs.ts";
import { effectiveSetup, fallbackOf, holdOf, withLogin, type Admitted, type GateDeps } from "./state.ts";

// A person's fallback setup (EN32): while the plan a chat runs on is used up, the chat moves to its person's fallback,
// and back by itself once the plan is no longer at its hold line. On the same engine the move keeps the conversation;
// to another engine it is an engine change, with H5's steps of EN22: a harvest first, then a handover the person sees,
// and a failed harvest leaves the engine as it was. Each move that completed is marked on its chat, and the lines that
// name them are said from those marks (lines.ts).

/** H5's request flow, loaded when a move is asked: the turns import this file, and the request flow imports the turns. */
const lifecycle = () => import("../chat/lifecycle.ts");

/**
 * Marks a completed move on its chat: the setup it runs on now, the conversation kept on the same engine (EN32). A
 * failed move said before may be said again once one completed.
 */
export async function moved(sql: SQL, chat: number, to: Setup, way: "on" | "off"): Promise<void> {
  await sql`update chats set fallback = ${way === "on" ? to.id : null}, fallback_said = ${way},
            session_preset = case when session is null then session_preset else ${to.id} end where id = ${chat}`;
  await sql`delete from told where cause like ${`move-failed|${chat}|%`}`;
}

/** A move on the same engine, which keeps the conversation: made only between turns, never under a running one (EN32 EN15). */
const movedBetweenTurns = (sql: SQL, chat: number, to: Setup, way: "on" | "off") => betweenTurns(sql, chat, (tx) => moved(tx, chat, to, way));

/**
 * Whether a chat's failed move in a direction is said now: once, until a move of the chat completes, so a move back
 * tried again every Retry that keeps failing says so one time (EN22 X35).
 */
export async function moveFailSaid(sql: SQL, chat: number, person: number, way: string, at: Date): Promise<boolean> {
  return (await sql`insert into told (cause, person, at) values (${`move-failed|${chat}|${way}`}, ${person}, ${at}) on conflict do nothing returning person`).length > 0;
}

/**
 * Whether a chat's move failed lately, so it is not asked again meanwhile: a move to the fallback not during the hold
 * it failed in, when its plan's reading said until when; else, and a move back, not for one Retry.
 */
export async function moveFailed(sql: SQL, chat: number, way: "on" | "off", now: Date, retryMinutes: number): Promise<boolean> {
  return (await sql`select 1 from requests where chat = ${chat} and kind = 'change' and args->>'fallback' = ${way} and step = 'failed'
                    and coalesce((args->>'until')::timestamptz, done_at + ${`${retryMinutes} minutes`}::interval) > ${now} limit 1`).length > 0;
}

/**
 * The setup a message's turn goes to (EN32), or null while it waits for a move. A chat whose plan is held moves to its
 * person's fallback when that one is not held too: between turns on the same engine, else through an engine change. A
 * chat on
 * its fallback whose own plan is back waits for the move back, which `fallbackReturns` makes; one whose move back
 * failed goes on on its fallback, whose engine stays as it was.
 */
export async function placed(d: GateDeps, chat: ChatRow, own: Setup): Promise<Admitted | null> {
  const read = readSettings(d.home.settings);
  const a = read.agents;
  const now = d.clock.now();
  const person = String(chat.person);
  const mine = effectiveSetup(a, { ...chat, fallback: null }) ?? withLogin(a, own, own, person);
  // On its fallback it stays there while its plan is held, and while a move back that failed waits for its retry.
  if (chat.fallback) {
    const stay = (await holdOf(d.sql, mine, now)).held || (await moveFailed(d.sql, chat.id, "off", now, read.settings.providerRetry));
    return stay ? effectiveSetup(a, chat) : null;
  }
  const hold = await holdOf(d.sql, mine, now);
  const fb = hold.held ? fallbackOf(a, person) : null;
  if (!fb) return mine;
  const there = withLogin(a, fb, own, person);
  if ((await holdOf(d.sql, there, now)).held || (await moveFailed(d.sql, chat.id, "on", now, read.settings.providerRetry))) return mine;
  if (fb.preset.engine === own.preset.engine) return (await movedBetweenTurns(d.sql, chat.id, fb, "on")) ? there : null;
  await (await lifecycle()).request(d.sql, { chat: chat.id, kind: "change", args: { fallback: "on", preset: fb.id }, at: now });
  return null;
}

/**
 * The kind of work a move is: background work, which nobody's message started, until a person's message waits on it,
 * from then that person's, passing the gate as their message would (LG15). A move back the Hub makes by itself while
 * nobody waits stays background.
 */
export async function moveKind(sql: SQL, chat: number): Promise<"person" | "background"> {
  // A carry-on waits as its original's kind, so an errand carried on is still its person's work (AM14 CT08).
  return (await sql`select 1 from messages m left join messages o on o.id = m.carry_of where m.chat = ${chat} and coalesce(o.kind, m.kind) in ('person', 'brief', 'errand')
                    and m.outcome is null and m.answer is null limit 1`).length ? "person" : "background";
}

/**
 * On a chat's machine: each chat on its fallback whose own plan is no longer held goes back by itself, as background
 * work, which nobody's message started (EN32 LG15). A chat whose fallback is gone from the settings goes nowhere by
 * itself: it waits, and its turns say why (EN12).
 */
export async function fallbackReturns(d: GateDeps): Promise<void> {
  const chats = await d.sql`select * from chats where machine = ${d.machine} and fallback is not null and state = 'open' and gone_at is null order by id` as ChatRow[];
  if (!chats.length) return;
  const read = readSettings(d.home.settings);
  const a = read.agents;
  const now = d.clock.now();
  for (const chat of chats) {
    const own = setupOf(a, chat);
    if (!own || (await holdOf(d.sql, withLogin(a, own, own, String(chat.person)), now)).held) continue;
    const on = effectiveSetup(a, chat);
    if (!on) continue;
    if (on.preset.engine === own.preset.engine) await movedBetweenTurns(d.sql, chat.id, own, "off");
    else if (!(await moveFailed(d.sql, chat.id, "off", now, read.settings.providerRetry))) await (await lifecycle()).request(d.sql, { chat: chat.id, kind: "change", args: { fallback: "off" }, at: now });
  }
}

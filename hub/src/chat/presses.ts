import type { SQL } from "bun";
import { line } from "../text/catalog.ts";
import type { ChatApp, Platform, Press } from "./app.ts";
import { personOf } from "./intake.ts";
import { decide, follow, lookAt, type KindDeps } from "./questions.ts";
// The shared zone's Share and Undo questions, whose presses run here (SZ14 SZ17).
import "../zone/share.ts";
import { waitOwner } from "../messages/messages.ts";
import { pluginNamed, pluginOn } from "../plugins/registry.ts";
import { pressShow } from "../secrets/chat.ts";

// A button pressed under one of the Hub's messages, on Discord (over the gateway) or Telegram (a callback query): Stop
// on a card (PC30), Withdraw on a waiting message's card (MS32), and a question's buttons. Discord is acknowledged
// before any database wait; authorization follows, with a private follow-up for someone else's press (AP04 AP17).
// The work comes after: a
// press that fails there throws, so Telegram's read position stays and the press comes again (AP17).

export interface PressDeps extends KindDeps { apps: Partial<Record<Platform, ChatApp>> }

/** Whose the thing pressed on is, with that person's name: a question's asker, a message's sender; null for a card's Stop, or none. */
async function ownerOf(sql: SQL, kind: string, id: number): Promise<{ person: number; name: string; plugin?: string | null } | null> {
  if (kind === "q") return (await sql`select q.person, q.plugin, p.name from questions q join people p on p.id = q.person where q.id = ${id}` as { person: number; name: string; plugin: string | null }[])[0] ?? null;
  // Another chat's message is withdrawn by the person who asked for it, on its waiting line in the sending chat (AM30).
  if (kind === "withdraw") return (await sql`select m.person, p.name from messages m join people p on p.id = m.person where m.id = ${id}` as { person: number; name: string }[])[0] ?? await waitOwner(sql, id);
  return null;
}

export async function handlePress(deps: PressDeps, platform: Platform, press: Press): Promise<void> {
  const app = deps.apps[platform];
  if (!app) return;
  const question = press.data.startsWith("q:");
  if (platform === "discord") await (question && app.takePress ? app.takePress(press) : app.answerPress(press));
  try {
    const decided = await pressed(deps, platform, app, press);
    // A press that decided nothing, such as someone else's or one on an older version, and one its kind left open for now:
    // the question's message is edited back to its buttons.
    if (question && app.takePress) await deps.sql`update questions set shown = null where id = ${Number(press.data.split(":")[1]) || 0} and platform_id = ${press.message} and (${!decided} or state = 'open')`;
  } catch (e) {
    if (question) await app.givePressBack?.(press).catch(() => {});
    throw e;
  }
}

/** Carries a press out; true when it decided its question. */
async function pressed(deps: PressDeps, platform: Platform, app: ChatApp, press: Press): Promise<boolean> {
  const { sql, clock } = deps;
  const [kind, ...rest] = press.data.split(":");
  const ids = rest.map(Number);
  // Only the Hub's own button ids, numbers the store holds after their kind; anything else is answered and changes
  // nothing, so no press can fail every time and hold Telegram's read position for good.
  if (!rest.length || rest.some((x) => !/^\d{1,15}$/.test(x)) || !["stop", "withdraw", "q", "secret"].includes(kind!)) { await app.answerPress(press); return false; }
  const person = await personOf(sql, platform, press.account);
  const owner = await ownerOf(sql, kind!, ids[0]!);
  // Stop and a secret's Show are any household person's (PC30 SE13); Withdraw and a question's buttons only their
  // owner's, and a message with no person has none.
  const theirs = kind === "stop" || kind === "secret" ? person !== null : owner !== null && Number(owner.person) === person;
  // A button of a plugin switched off, or gone, does nothing, and says so (PG03).
  if (theirs && owner?.plugin && !pluginOn(deps.settingsFile, owner.plugin)) {
    await app.answerPress(press, line("pluginIsOff", { plugin: pluginNamed(owner.plugin)?.name ?? owner.plugin }));
    return false;
  }
  if (platform !== "discord" || (!theirs && owner)) await app.answerPress(press, theirs ? undefined : owner ? line("questionNotYours", { person: owner.name }) : undefined);
  if (!theirs) return false;
  if (kind === "secret") await pressShow(sql, ids[0]!, person!, press);
  else if (kind === "stop") {
    // Any of the household's people may stop a turn: the card belongs to the chat (PC30). The turn's machine ends it.
    await sql`update cards set stop_asked = true where message = ${ids[0]!} and started_at is not null`;
  } else if (kind === "withdraw") {
    // Only before a turn took it: taking and withdrawing are one statement each on the same row, and one wins (MS32).
    // Another chat's message its target's agent ever read stays read, whatever a recovery did to its taking since: its
    // From post, looked for under the row's lock, settles it (AM30). A waiting line says so in the same transaction.
    await sql.begin(async (tx) => {
      await tx`select 1 from messages where id = ${ids[0]!} for update`;
      const gone = await tx`update messages set outcome = 'withdrawn' where id = ${ids[0]!} and not taken and acked_at is null and outcome is null
                            and (kind not in ('errand', 'agent') or not reached(kind, id)) returning id`;
      if (gone.length) await tx`update message_waits set state = 'withdrawn' where message = ${ids[0]!} and state = 'waiting'`;
    });
  } else {
    const kinds = { sql, settingsFile: deps.settingsFile, clock, programs: deps.programs, ...(deps.main ? { main: deps.main } : {}) };
    const out = await decide(kinds, ids[0]!, ids[1]!, ids[2]!, person, clock.now());
    if (out.decided && out.approve) await follow(kinds, out.row);
    else if (!out.decided && out.look) await lookAt(kinds, out.look, out.index, press.said);
    return out.decided;
  }
  return false;
}

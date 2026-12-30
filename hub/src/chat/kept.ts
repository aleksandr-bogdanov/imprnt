import { machineShown } from "../sync/copies.ts";
import { engineProgram } from "../engines/installed.ts";
import type { SQL } from "bun";
import { existsSync } from "node:fs";
import type { Clock } from "../clock.ts";
import type { TurnDeps, TurnInput } from "../engines/driver.ts";
import { SESSIONS } from "../engines/engines.ts";
import { ENDS_BEFORE_WARNING, sessionFolder, type Sessions } from "../engines/session.ts";
import { vaultPath } from "../home.ts";
import { admit, effectiveSetup } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import { raiseIn, warningKey } from "../store/store.ts";
import type { ChatRow } from "./posts.ts";
import { keptRunning } from "./turns.ts";
import { madeIn } from "./cutoff.ts";

// Which chats stay running (page 205, SL01 to SL07 SL18, EN33): on every tick of the machine's runtime, each open
// kept-running chat of this machine has its engine's session running, started with no message, on its setup as it is
// now; every other chat has none. Nothing here ends a session to make room: only a pause, an archive, a delete, the
// switch, a setup change between turns, a Stop or the Hub's own stop end one.

export interface KeptDeps { sql: SQL; clock: Clock; machine: string; turn: TurnDeps; sessions: Sessions }

/** What a chat's session starts with, as its next turn would run it: its setup now, its conversation, its person's vault. */
async function launchOf(d: KeptDeps, chat: ChatRow, setup: NonNullable<ReturnType<typeof effectiveSetup>>): Promise<TurnInput> {
  const fresh = !chat.session || chat.session_preset !== setup.id;
  return {
    preset: setup.preset, model: setup.model, prompt: "", person: String(chat.person), vault: vaultPath(d.turn.home, Number(chat.person)),
    session: fresh ? null : chat.session, ...(chat.session_login ? { sessionLogin: chat.session_login } : {}), ...(fresh ? {} : await madeIn(d.sql, chat)), chat: chat.id, ...(setup.login ? { login: setup.login } : {}),
  };
}

/**
 * Keeps each kept-running chat's session running and ends every other (SL04 SL05 SL18 EN15). `busy` names the chats
 * whose turn runs now: a turn opens its own session, so none is touched under it. A session that ended on its own
 * starts again at once, then no faster than its backoff, and the Board warns from its third end in a row (EN33).
 */
export async function keepSessions(d: KeptDeps, busy: (chat: number) => boolean, start: (work: Promise<unknown>) => void): Promise<void> {
  const { sql, sessions } = d;
  const read = readSettings(d.turn.home.settings);
  const chats = await sql`select c.*, exists (select 1 from turn_records r where r.chat = c.id and r.owner = 'message' and r.ended is null) as held
                          from chats c where c.machine = ${d.machine} order by c.id` as (ChatRow & { held: boolean })[];
  const here = new Set(chats.map((c) => Number(c.id)));
  for (const id of sessions.chats()) if (!here.has(id) && !sessions.busy(id)) await sessions.close(id);
  const warned: string[] = [];
  for (const c of chats) {
    const id = Number(c.id);
    // A paused, archived or deleted chat, one whose switch is off, and one whose engine change runs, has none (SL18).
    const wanted = c.state === "open" && !c.gone_at && !c.paused && !c.changing && keptRunning(c, read.settings);
    if (!wanted) {
      // A pause ends it through its stop at once, a turn running on it included (SL18); any other waits for its turn.
      const now = c.paused && sessions.get(id);
      if (now || ((sessions.get(id) || existsSync(sessionFolder(d.turn.work, id))) && !sessions.busy(id) && !busy(id))) await sessions.close(id);
      continue;
    }
    if (await told(d, c)) warned.push(warningKey(d.machine, "session-ends", String(id)));
    // A turn of it running, here or one a restart left whose engine may still run, holds the chat (CT17).
    if (busy(id) || sessions.busy(id) || c.held) continue;
    const setup = effectiveSetup(read.agents, c);
    // A chat whose setup is gone, or names another engine than it runs on, waits for its message to say why (EN12).
    if (!setup || (c.engine && c.engine !== setup.preset.engine)) continue;
    const driver = SESSIONS[setup.preset.engine];
    if (!engineProgram(d.turn.home, d.turn.programs, setup.preset.engine)) continue;
    // Its backoff, which its start keeps to, is not over: nothing is asked of the gate before then (SL05).
    if (sessions.cooling(id)) continue;
    // The engine version this machine runs refused this setup's effort: it waits for a message, which the refusal then
    // holds, or for a check that reads another version (EN25 EN21).
    if (await sessions.effortRefused(id, setup.preset, setup.model)) continue;
    // A login, plan or key that holds its turns holds its session too, until it works again (SL04 MS25).
    if (!(await admit({ sql, clock: d.clock, machine: d.machine, home: d.turn.home }, setup, "person", false))) continue;
    start(sessions.ready(await launchOf(d, c, setup), driver, true));
  }
  // A warning stays only while its chat is kept running and still ending: switched off, paused or gone, it goes.
  await sql`delete from warnings where kind = 'session-ends' and machine = ${d.machine} and not (key = any(${sql.array(warned, "text")}))`;
}

/** The Board's one warning for a session that keeps ending, raised at its third end in a row and taken away when it answers (EN33). */
async function told(d: KeptDeps, c: ChatRow): Promise<boolean> {
  const ends = d.sessions.ends.get(Number(c.id))?.inRow ?? 0;
  if (ends < ENDS_BEFORE_WARNING) return false;
  await raiseIn(d.sql, d.machine, { kind: "session-ends", subject: String(c.id), what: { key: "sessionEndsWhat", slots: { chat: c.name, machine: await machineShown(d.sql, d.machine), count: ends } }, todo: { key: "sessionEndsTodo", slots: { chat: c.name } }, facts: [] }, d.clock.now());
  return true;
}

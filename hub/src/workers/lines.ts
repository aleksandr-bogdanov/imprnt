import { machineShown } from "../sync/copies.ts";
import type { SQL } from "bun";
import { duration, inTouch, reasonFor, type CardDeps } from "../chat/cards.ts";
import { blocked, send, storeLine, type ChatRow } from "../chat/posts.ts";
import { helperSetup } from "../chat/setup.ts";
import { clean, cut } from "../chat/steps.ts";
import { findPreset, presetName } from "../engines/presets.ts";
import { waitCause, withLogin } from "../logins/state.ts";
import { allowed, readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import type { WorkerRow } from "./workers.ts";

// What a chat shows of its workers (WK37 WK38), kept by the main machine, so a worker whose own machine died is told
// too: one line per worker, posted without a sound and edited in place until it says how the worker ended, and one
// alert at that end. The alert is the chat's own answer to the report; the Hub posts one only where none comes.

interface Row extends WorkerRow {
  status_open: boolean; status_id: string | null; status_shown: string | null; status_at: Date | null; status_tries: number; status_next: Date | null; status_gone: boolean; heard: boolean;
}

/** The chats with a worker whose line or alert is still to do; a council's seats show in its status message (CO23). */
export const chatsWithWorkers = async (sql: SQL): Promise<number[]> =>
  (await sql`select distinct chat from workers where status_open and council is null order by chat` as { chat: number }[]).map((r) => Number(r.chat));

const isOver = (w: WorkerRow) => w.state !== "waiting" && w.state !== "working";

/** What holds a report only until the chat gets to it, so its answer comes by itself; any other cause needs the alert now. */
const PASSES: ReadonlySet<string> = new Set<LineKey>(["waitSessionHas", "waitEarlier", "waitMachineFull", "waitUpdating", "waitCompacting", "waitCompactingOnly", "waitUnknown"]);

export async function keepWorkers(deps: CardDeps, chatId: number): Promise<void> {
  const { sql, clock } = deps;
  const chat = (await sql`select * from chats where id = ${chatId}` as ChatRow[])[0];
  const app = chat && deps.apps[chat.platform];
  if (!chat || !app || !chat.place || chat.gone_at || (await blocked(sql, chat.platform, chat.place))) return;
  const read = readSettings(deps.settingsFile);
  const keep = allowed(deps.settingsFile, "ownMessages");
  for (const w of await sql`select * from workers where chat = ${chatId} and status_open and council is null order by id` as Row[]) {
    const now = clock.now();
    const away = !(await inTouch(sql, w.machine, deps.machine, now));
    const over = isOver(w);
    // An archived chat reads the report after a reopen, so its alert waits for that (WK30).
    if (over && !w.heard && chat.state === "open") w.heard = await alerted(deps, chat, w, away, now);
    if (w.state === "working" && away) await tellAway(deps, chat, w, read.settings.quietLine, now);
    const view = await viewOf(sql, read, chat, w, away, now);
    const want = JSON.stringify(view);
    // With its edits off a line could never say how the worker ended, so none is posted (X08).
    const due = !w.status_gone && keep && want !== w.status_shown && !(w.status_next && new Date(w.status_next) > now)
      && (!w.status_shown || (JSON.parse(w.status_shown) as View).state !== view.state || now.getTime() - new Date(w.status_at!).getTime() >= read.settings.editPace * 1000);
    if (due) {
      const shape = { card: true, ...(view.lead ? { lead: view.lead } : {}) };
      await send(deps, chat, Number(w.status_tries), () => (w.status_id ? app.edit(chat.place, w.status_id, view.text, shape) : app.post(chat.place, view.text, { ...shape, silent: true })), async (r) => {
        if (r.ok) {
          await sql`update workers set status_id = ${r.id}, status_shown = ${want}, status_at = ${r.at}, status_tries = 0, status_next = null where id = ${w.id}`;
          w.status_shown = want;
        } else if (r.gone) {
          await sql`update workers set status_gone = true where id = ${w.id}`;
          w.status_gone = true;
          return "settled";
        } else await sql`update workers set status_tries = ${r.tries}, status_next = ${r.next} where id = ${w.id}`;
      }, !w.status_id);
    }
    if (over && w.heard && (w.status_gone || w.status_shown === want || (!keep && !w.status_id))) await sql`update workers set status_open = false where id = ${w.id}`;
  }
}

/** A worker's line; a new `state` shows at once, while its time alone waits for the Edit pace, as on a card (PC05). */
interface View { state: string; text: string; lead?: string }

/** The line as it is now: the worker's name and state, how long it runs or ran, its setup, and its task cut short (WK37). */
async function viewOf(sql: SQL, read: ReturnType<typeof readSettings>, chat: ChatRow, w: Row, away: boolean, now: Date): Promise<View> {
  const preset = findPreset(read.agents, w.ran_on ?? w.preset);
  const time = duration(new Date(w.ended_at ?? now).getTime() - new Date(w.started_at ?? w.asked_at).getTime());
  const facts = { name: w.name, time, setup: preset ? presetName(preset) : line("workerSetupGone"), task: cut(clean(w.task), 80) };
  const then = (first: string, why: string | null) => (why ? line("cardThen", { first, then: why }) : first);
  const reading = isOver(w) && !w.heard && chat.state === "open" ? line("workerLineReading") : null;
  const state = `${w.state}:${reading !== null}:${away}:${w.asking.length > 0}`;
  if (w.state === "failed") return { state, lead: line("workerLeadFailed", { name: w.name }), text: then(line("workerLineFailed", { ...facts, reason: w.reason ?? "" }), reading) };
  if (w.state === "stopped") return { state, text: then(line("workerLineStopped", facts), reading) };
  if (w.state === "done") return { state, text: then(line("workerLineDone", facts), reading) };
  const off = away ? line("workerLineAway", { machine: await machineShown(sql, w.machine) }) : null;
  if (w.state === "working") return { state, text: then(line("workerLineRunning", facts), off ?? (w.asking.length ? line("workerLineAsks") : null)) };
  const own = helperSetup(read.agents, { person: chat.person, preset: w.preset, model: w.model });
  const held = own && await waitCause(sql, read, { ...chat, machine: w.machine }, now, w.asker !== null ? "person" : "background", withLogin(read.agents, own, own, String(chat.person)));
  return { state, text: then(line("workerLineWaiting", facts), off ?? (held ? said(held) : null)) };
}

/**
 * Whether the person was alerted that an ended worker ended (WK38). The chat's answer to its report does it, as does
 * any line or question that stands in the answer's place. Where nothing came of the report, or something the chat cannot
 * get past by itself holds it, the Hub's own line does, stored in one transaction with its mark, so it is never twice.
 */
async function alerted(deps: CardDeps, chat: ChatRow, w: Row, away: boolean, now: Date): Promise<boolean> {
  const { sql } = deps;
  // The report and what carried it on after a cut, the newest last.
  const turns = await sql`select m.*, exists (select 1 from posts p where p.message = m.id) or exists (select 1 from turn_records r where r.message = m.id and r.question_asked) as told
                          from messages m where m.chat = ${chat.id} and (m.platform_id = ${`worker-${w.id}`} or m.carry_of = (select id from messages where chat = ${chat.id} and platform_id = ${`worker-${w.id}`})) order by m.id` as
    { id: number; chat: number; kind: string; acked_at: Date | null; answer: string | null; outcome: string | null; held: string | null; taken: boolean; told: boolean }[];
  const last = turns.at(-1);
  let then: string;
  if (last && (last.answer !== null || last.outcome !== null)) {
    if (last.answer !== null || last.told) return await heard(sql, w);
    then = line("workerThenNothing");
  } else {
    const chatAway = !(await inTouch(sql, chat.machine, deps.machine, now));
    let why: Said | null = null;
    // No report yet: its files are on their way between two machines, one of which may be off (WK32).
    if (!last) why = away || chatAway ? { key: "waitMachine", slots: { machine: await machineShown(sql, chatAway ? chat.machine : w.machine) } } : null;
    // A turn that has the report answers it, whatever its plan says by now.
    else if (chatAway || !last.taken || last.held) why = await reasonFor(sql, last, chat, readSettings(deps.settingsFile), chatAway, now);
    if (!why || PASSES.has(why.key)) return false;
    then = line("workerThenWaits", { why: said(why) });
  }
  const ended = w.state === "done" ? line("workerEndDone", { name: w.name }) : w.state === "stopped" ? line("workerEndStopped", { name: w.name }) : line("workerEndFailed", { name: w.name, reason: w.reason ?? "" });
  await sql.begin(async (tx) => { if (await heard(tx, w)) await storeLine(tx, deps.apps[chat.platform], chat, "workerEnded", { ended, then }, now); });
  return true;
}

const heard = async (sql: SQL, w: Row): Promise<boolean> => (await sql`update workers set heard = true where id = ${w.id} and not heard returning id`).length > 0;

/** A running worker's machine that has not been heard from for as long as a silent worker is given: told once, in place of the silence line, which only that machine writes (WK12). */
async function tellAway(deps: CardDeps, chat: ChatRow, w: Row, minutes: number, now: Date): Promise<void> {
  const beat = (await deps.sql`select at from in_touch where machine = ${w.machine}` as { at: Date }[])[0];
  if (w.quiet_said || !beat || now.getTime() - new Date(beat.at).getTime() < minutes * 60_000) return;
  await deps.sql.begin(async (tx) => {
    if ((await tx`update workers set quiet_said = true where id = ${w.id} and not quiet_said returning id`).length) await storeLine(tx, deps.apps[chat.platform], chat, "workerAway", { name: w.name, machine: await machineShown(tx, w.machine), minutes }, now);
  });
}

import { serviceBun } from "../service-bun.ts";
import type { SQL } from "bun";
import { rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Clock } from "../clock.ts";
import { replayed, type TurnEvent, type TurnResult } from "../engines/driver.ts";
import { engineOwnerAlive, recoverEngines } from "../engines/processes.ts";
import type { Preset } from "../engines/presets.ts";
import { actionsOf, type Action } from "../engines/record.ts";
import { homeAt, linkFree } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { readSettings } from "../settings/settings.ts";
import { settleWrites } from "../zone/turn-line.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { ChatApp, Platform } from "./app.ts";
import { clean } from "./cards.ts";
import type { RequestRow } from "./lifecycle.ts";
import { entryChat, listed, storeLine, type ChatRow } from "./posts.ts";
import { ENGINE_JOBS, adopt, adoptEngineJobs, releaseRecoveredJobs, holding, release, processMayRun } from "./jobs.ts";
import { zoneJob } from "../zone/core.ts";
import { ask, askerOf, QuestionRefused, type Choice } from "./questions.ts";
import { engineName, setupOf } from "./setup.ts";
import { settle } from "./turns.ts";
import { agentText, turnOwner, isAgentMessage } from "../messages/messages.ts";

// A cut-off turn (page 206): a turn that ended with no answer. The Hub alone decides what follows, from the turn's
// record, the same way for every engine: an answer already written down is delivered (CT01); a message the engine never
// received is sent again (CT02); a turn whose engine may still run holds its chat (CT17); a complete record of only
// reads, searches or plans carries on by itself, once in a row (CT04 CT05); anything else asks, with Carry on and Leave
// it (CT09). The original message is never given to the engine again: carrying on is a new message that holds it (CT03).
// Each decision is committed in one transaction with what it decides, so a restart finds what was left undecided and
// decides it then. What follows a record is its owner's: a chat message's here, a worker's or a council seat's later.

export interface CutDeps {
  sql: SQL;
  clock: Clock;
  machine: string;
  apps: Partial<Record<Platform, ChatApp>>;
  settingsFile: string;
  /** This boot of the machine, against which a recorded process group is judged (CT17). */
  boot: () => Promise<string>;
  /** The runtime's own shutdown: a turn it ends was not stopped on request (CT06). */
  ending?: AbortSignal;
  /** The folder each turn's own folder is made in, which a recovery removes a dead turn's folder from. */
  work: string;
  /** This machine's programs and Bun, with which a recovery runs Core to end a dead turn's writes (X32). */
  programs?: Machine;
  bun?: string;
}

export interface RecordRow {
  id: number; owner: string; message: number | null; chat: number; job: number | null; machine: string; started_at: Date;
  preset: Preset; preset_id: string; model: string; handed: boolean; boot: string | null; pid: number | null; session: string | null;
  stored: number; events: TurnEvent[]; complete: boolean; ended: string | null; broke: LineKey | null; stopped: boolean;
  shown: string | null; looked_at: Date | null; decided: string | null; question: number | null; send_after: Date | null;
  folder: string | null;
  /** Its engine's launch was shown gone, whatever runs under its group number now (CT17). */
  engine_gone?: boolean;
  /** The folder a turn ran in, by its name: its own, or the session's it went on in, which has none (SL07). */
  ran_in?: string | null;
  /** The folder whose writes are not ended yet: the record owns it, and the receipts in it, until they are (X32). */
  unsettled?: string | null;
  /** What a fresh turn's start text held, by its fingerprint; null for a turn that went on with a conversation (PL22). */
  start_print?: string | null;
}

interface MessageRow { id: number; chat: number; person: number | null; kind: string; text: string; carry_of: number | null; carried: number; answer: string | null; outcome: string | null }
interface Press { id: number; chat: number; person: number; state: string; answer: string | null; subject: { what: string; record: number; mode: Mode } }

/** What a cut-off question offers: Carry on and Leave it, and Start fresh where the engine cannot pick the conversation up (CT09 CT18). */
export type Mode = "ask" | "stopped" | "may-run" | "resume";

/** What follows a cut-off turn, for each kind of owner a record has (a chat message now; a worker or a council seat later). */
export interface Owner {
  /** What follows a record with nothing decided yet: `mayRun` while its engine may still run (CT17). */
  decide(d: CutDeps, rec: RecordRow, mayRun: boolean): Promise<void>;
  /** A press on a cut-off question about one of its records, taken once, in one transaction with what it does. */
  choose(d: CutDeps, q: Press, rec: RecordRow): Promise<void>;
  /** A record of a machine retired as gone: over, an answer written down before the cut delivered first (CT23 CT01). */
  retire(d: CutDeps, rec: RecordRow): Promise<void>;
  /** The words of a cut-off question about one of its records, and what it is about as a person reads it (CT09 CT17 CT18). */
  question(d: { sql: SQL; settingsFile: string }, rec: RecordRow, mode: Mode): Promise<{ shows: string; what: string }>;
}

const OWNERS = new Map<string, Owner>();

/** An owner kind's handler, registered once, as a question kind is: a record no handler owns is left to its own unit. */
export function registerOwner(kind: string, owner: Owner): void { OWNERS.set(kind, owner); }

/** The handler of an owner kind, as recovery and the presses reach it. */
export const ownerOf = (kind: string): Owner | undefined => OWNERS.get(kind);

/**
 * The chats' requests, read when first used: the lifecycle registers its question kinds as it loads, which must come
 * after the questions module that this one is loaded beside.
 */
const lifecycle = () => import("./lifecycle.ts");

/** The records this process is writing now: their turns run here, so nothing of them is looked at as cut off. */
const WRITING = new Set<number>();

const recordOf = async (sql: SQL, id: number) => (await sql`select * from turn_records where id = ${id}` as RecordRow[])[0] ?? null;
const messageOf = async (sql: SQL, id: number | null) => (id === null ? null : (await sql`select * from messages where id = ${id}` as MessageRow[])[0] ?? null);
const chatOf = async (sql: SQL, id: number) => (await sql`select * from chats where id = ${id}` as ChatRow[])[0] ?? null;
const mark = (tx: SQL, rec: RecordRow, what: string) => tx`update turn_records set decided = ${what} where id = ${rec.id} and decided is null`;
/** A decision's transaction holds its record first, and decides nothing when another decided it meanwhile. */
const undecided = async (tx: SQL, rec: RecordRow) => (await tx`select 1 from turn_records where id = ${rec.id} and decided is null for update`).length > 0;

/** A turn's record, opened as the turn takes its message, before its engine starts: its owner, its job and its setup. */
export async function openRecord(sql: SQL, r: { owner: string; message: number | null; chat: number; job: number; machine: string; at: Date; preset: Preset; presetId: string; model: string; startPrint?: string | null; checked?: string[] | null }): Promise<number> {
  const rows = await sql`insert into turn_records (owner, message, chat, job, machine, started_at, preset, preset_id, model, start_print, checked)
                         values (${r.owner}, ${r.message}, ${r.chat}, ${r.job}, ${r.machine}, ${r.at}, ${r.preset}, ${r.presetId}, ${r.model}, ${r.startPrint ?? null},
                                 ${r.checked ? JSON.stringify(r.checked) : null}::text::jsonb) returning id` as { id: number }[];
  const id = Number(rows[0]!.id);
  WRITING.add(id);
  return id;
}

/**
 * The folder a chat's conversation was made in, by its name in the work folder: the one its first turn ran in, as that
 * turn's record keeps it, wherever the conversation was taken up since, an answer, a cut-off or stopped turn, a
 * recovered one. A kept-running first turn uses the chat's own folder even after recovery clears its cleanup fields (SL07).
 */
export async function madeIn(sql: SQL, chat: { id: number; session: string | null }): Promise<{ folder?: string }> {
  if (!chat.session) return {};
  const rows = await sql`select coalesce(ran_in, folder, chat::text || '-session') as ran_in from turn_records where chat = ${chat.id} and session = ${chat.session} order by id limit 1` as { ran_in: string | null }[];
  return rows[0]?.ran_in ? { folder: rows[0].ran_in } : {};
}

/** A record this process stopped writing, its turn settled or decided, or thrown: what is left undecided is recovery's. */
export const recordLeft = (id: number) => WRITING.delete(id);
/** Whether this process is writing a record now. */
export const writing = (id: number) => WRITING.has(id);

/** The agent of a chat, as a person reads it: its engine. */
async function agentOf(d: Pick<CutDeps, "settingsFile">, chat: ChatRow): Promise<Line> {
  return engineName(chat.engine ?? setupOf(readSettings(d.settingsFile).agents, chat)?.preset.engine ?? "claude-code");
}

/** A message as a cut-off line quotes it: on one line, short, with links and anything shaped like a token removed (PC18). */
export const quoted = (text: string): string => { const c = clean(text); return c.length > 60 ? `${c.slice(0, 57)}...` : c; };

/** The last action in plain words, from what it does and what it was given, never by the engine's tool name (CT09). */
function actionWords(a: Action): Line {
  const target = a.target ? quoted(a.target) : "";
  if (a.kind === "read") return target ? line("actionRead", { target }) : line("actionReadAny");
  if (a.kind === "search") return target ? line("actionSearch", { target }) : line("actionSearchAny");
  if (a.kind === "plan") return line("actionPlan");
  // A file's name says something to a person; a command, which has spaces, does not.
  return target && !/\s/.test(target) ? line("actionChange", { target }) : line("actionChangeAny");
}

/** The last thing the record shows the turn started, or that none was observed (CT09). */
function effectsOf(rec: RecordRow): Line {
  const last = actionsOf(rec.events).at(-1);
  return last ? line("cutAction", { action: actionWords(last) }) : line("cutNoAction");
}

/** Each machine's Send again after, in seconds (CT02). */
async function sendAgainAfter(sql: SQL, machine: string): Promise<number> {
  return (await sql`select send_again_after from in_touch where machine = ${machine}` as { send_again_after: number }[])[0]?.send_again_after ?? 30;
}

/** The answer the record's events hold, as the driver assembles it, or null (CT01). */
export const savedAnswer = (rec: RecordRow): TurnResult | null => {
  const r = replayed(rec.events, { presetId: rec.preset_id, engine: rec.preset.engine, model: rec.model });
  return r.ended === "answered" ? r : null;
};

/** How a turn's end is classified, with its cause: what follows it, live and after a restart alike. */
interface End { ended: "answered" | "failed" | "no-session" | "never" | "stopped" | "cut"; broke: LineKey | null; stopped: boolean }

/**
 * A turn's end, as it ended in this process. An answer, and an end that is no cut, settle as before: a refusal or a
 * failure before any tool action, a start it never got to, an engine silent past its deadline, and any end of a chat
 * being made, whose making has its own Retry (CH34), or deleted. An engine that no longer has its conversation waits
 * for it (CT18). A stop the person asked for is `stopped` (CT06 PC30). The runtime's own shutdown before the input
 * was handed over, or a confirmed failed process launch, leaves a message the engine never received (CT02); after it, and every other end, is a cut with
 * what broke.
 */
function endOf(d: CutDeps, chat: ChatRow, rec: RecordRow, r: TurnResult): End {
  const end = (ended: End["ended"], broke: LineKey | null = null, stopped = false): End => ({ ended, broke, stopped });
  if (r.ended === "answered") return end("answered");
  if (chat.state === "making" || chat.state === "deleting") return end("failed");
  if (r.ended === "no-session") return end("no-session");
  if (r.launchFailed && !rec.handed) return end("never");
  if (r.ended === "not-started" || r.ended === "timeout" || (r.ended === "failed" && !actionsOf(rec.events).length)) return end("failed");
  if (r.ended === "stopped" && !d.ending?.aborted) return end("stopped", "brokeStopped", true);
  if (r.ended === "stopped") return rec.handed ? end("cut", "brokeHubStopped") : end("never");
  return end("cut", "brokeEngine");
}

/**
 * A chat message's turn that ended in this process: its end is written once, classified with its cause, and what
 * follows a cut is decided from the record as written, as a restart would decide it. Null for an end that settles as
 * before; "failed" for a turn counted over already, as one of a machine retired as gone (CT23).
 */
export async function cutOff(d: CutDeps, chat: ChatRow, record: number, r: TurnResult): Promise<"stopped" | "failed" | "waits" | null> {
  const { sql } = d;
  const was = await recordOf(sql, record);
  if (!was) return null;
  if (was.decided !== null) return "failed";
  const e = endOf(d, chat, was, r);
  await sql`update turn_records set ended = ${e.ended}, broke = ${e.broke}, stopped = ${e.stopped} where id = ${record} and ended is null`;
  if (e.ended === "answered" || e.ended === "failed") return null;
  const rec = (await recordOf(sql, record))!;
  if (rec.decided !== null) return "failed";
  if (e.ended === "cut" || e.ended === "stopped") await sql`update chats set size = ${r.context} where id = ${chat.id}`;
  await OWNERS.get(rec.owner)!.decide(d, rec, false);
  return e.ended === "no-session" || e.ended === "never" ? "waits" : rec.stopped ? "stopped" : "failed";
}

/**
 * A message the engine was never handed goes to it again after Send again after, keeping its place (CT02); one whose
 * conversation the engine no longer has waits the same way, and the chat says why once, with Start fresh (CT18).
 */
async function resend(d: CutDeps, rec: RecordRow, lost: boolean): Promise<void> {
  const wait = await sendAgainAfter(d.sql, rec.machine);
  const chat = (await chatOf(d.sql, rec.chat))!;
  await d.sql.begin(async (tx) => {
    if (!(await undecided(tx, rec))) return;
    const m = (await messageOf(tx, rec.message))!;
    await tx`update messages set taken = false where id = ${m.id} and outcome is null`;
    await tx`update turn_records set send_after = ${new Date(d.clock.now().getTime() + wait * 1000)} where id = ${rec.id}`;
    if (lost && !(await tx`select 1 from turn_records where message = ${m.id} and question_asked`).length) await askAbout(tx, d, rec, chat, m, "resume");
    await mark(tx, rec, "resend");
  });
}

/** The question about a cut-off turn, asked of the person whose message it was, kept with its record. */
async function askAbout(tx: SQL, d: CutDeps, rec: RecordRow, chat: ChatRow, m: MessageRow, mode: Mode): Promise<void> {
  // Another chat's message is no person's own: its chat's own person answers, never whoever wrote there last (AM31).
  const person = m.person ?? (await turnOwner(tx, chat.id, m.id)) ?? (await askerOf(tx, chat.id));
  if (person === null) return;
  const id = await ask({ sql: tx, settingsFile: d.settingsFile, clock: d.clock }, { chat: chat.id, person: Number(person), kind: "cut-off", proposal: { record: rec.id, mode } }, d.clock.now());
  await tx`update turn_records set question = ${id}, question_asked = true where id = ${rec.id}`;
}

/**
 * Carry on: a new message of its own kind that holds the original's text inside the Hub's words, in the original's
 * place in the queue (CT03 CT08). It counts how many times in a row the turn carried on by itself (CT05).
 */
async function carryOn(tx: SQL, at: Date, m: MessageRow, carried: number, broke: LineKey): Promise<void> {
  const root = m.carry_of ?? m.id;
  const original = m.carry_of === null ? m : await messageOf(tx, m.carry_of);
  // Another chat's message is carried on as that agent's text, marked as it was first read (AM09).
  const was = original?.text ?? m.text;
  const text = line("agentCarryOn", { broke: line(broke), text: isAgentMessage(original?.kind) ? agentText(was) : was });
  const n = (await tx`select count(*)::int as n from messages where carry_of = ${root}` as { n: number }[])[0]!.n;
  await tx`insert into messages (chat, platform_id, person, kind, text, received_at, carry_of, carried)
           values (${m.chat}, ${`carry-${root}-${n + 1}`}, ${m.person}, 'carry-on', ${text}, ${at}, ${root}, ${carried})`;
}

/**
 * Retry of a chat being made whose starting brief its engine was handed: the brief is never given to it again, a
 * carry-on of it goes, in the conversation the brief ran in (CT03 CT11). False when no attempt of it was ever handed
 * over: the brief itself goes again then, as a message the engine never received does (CT02).
 */
export async function continueBrief(tx: SQL, chat: number, at: Date): Promise<boolean> {
  const rec = (await tx`select r.* from turn_records r join messages m on m.id = r.message left join messages o on o.id = m.carry_of
                        where r.chat = ${chat} and r.handed and coalesce(o.kind, m.kind) = 'brief' order by r.id desc limit 1` as RecordRow[])[0];
  if (!rec) return false;
  if (rec.session) await tx`update chats set session = ${rec.session}, session_preset = ${rec.preset_id}, start_print = coalesce(${rec.start_print ?? null}, start_print) where id = ${chat}`;
  await carryOn(tx, at, (await messageOf(tx, rec.message))!, 0, rec.broke ?? "brokeEngine");
  return true;
}

// ---- A chat message's cut-off turn ----

registerOwner("message", {
  async decide(d, rec, mayRun) {
    const { sql } = d;
    const m = await messageOf(sql, rec.message);
    const chat = await chatOf(sql, rec.chat);
    if (!m || !chat || chat.state === "deleting") return void await mark(sql, rec, "over");
    if (m.answer !== null || (m.outcome !== null && m.outcome !== "cut" && m.outcome !== "stopped")) return void await mark(sql, rec, "settled");
    // An answer written down before the cut is delivered, through the one settlement every answer goes through, before
    // anything is asked: the model is not asked again (CT01 EN28). An engine that may still run holds the chat apart.
    const saved = savedAnswer(rec);
    if (saved) return void await settle({ sql, clock: d.clock, apps: d.apps }, chat, m.id, rec.preset, rec.preset_id, saved, rec.id);
    // What follows is read from the end as written, so a restart decides what the turn's own process would have.
    if (rec.ended === "never" || rec.ended === "no-session") return void await resend(d, rec, rec.ended === "no-session");
    const at = d.clock.now();
    const broke = rec.broke ?? "brokeEngine";
    if (chat.state === "making") {
      // A starting brief cut off with its Hub: its making's agent step failed, which Retry runs again (CH34).
      await sql.begin(async (tx) => {
        if (!(await undecided(tx, rec))) return;
        await tx`update messages set outcome = 'failed' where id = ${m.id} and outcome is null`;
        await tx`update chat_steps set state = 'failed', cause = ${line(broke)}, told = false where chat = ${chat.id} and step = 'agent' and state = 'todo'`;
        await mark(tx, rec, "making");
      });
      return;
    }
    // An end that is no cut, its process gone before it settled: it settles as a message with no answer, as it would have.
    if (rec.ended === "failed") {
      const r = replayed(rec.events, { presetId: rec.preset_id, engine: rec.preset.engine, model: rec.model });
      return void await settle({ sql, clock: d.clock, apps: d.apps }, chat, m.id, rec.preset, rec.preset_id, { ...r, ended: "failed", reason: null }, rec.id);
    }
    const s = readSettings(d.settingsFile).settings;
    // Only a complete record of reads, searches and plans, of a turn nobody stopped, in a chat not being archived, carries
    // on by itself, and only Carry on by itself in a row times (CT04 CT05 CT06).
    const reads = !mayRun && rec.complete && actionsOf(rec.events).every((a) => a.kind !== "change");
    const archived = chat.state === "archiving" || chat.state === "archived";
    const agent = await agentOf(d, chat);
    await sql.begin(async (tx) => {
      if (!(await undecided(tx, rec))) return;
      // The conversation the cut-off turn ran in, as its engine named it, is the one carrying on picks up (CT11).
      if (rec.session) await tx`update chats set session = ${rec.session}, session_preset = ${rec.preset_id}, start_print = coalesce(${rec.start_print ?? null}, start_print) where id = ${chat.id}`;
      await tx`update messages set outcome = ${rec.stopped ? "stopped" : "cut"} where id = ${m.id} and outcome is null`;
      if (reads && !rec.stopped && !archived && m.carried < s.carryOnInARow) {
        await carryOn(tx, at, m, m.carried + 1, broke);
        await storeLine(tx, d.apps[chat.platform], chat, "cutCarriesOn", { agent, broke: line(broke) }, at, m.id);
        return void await mark(tx, rec, "carried");
      }
      // Its card says it stopped and why (CT09 PC16); a stop pressed on it says so already. A carry-on has no card of
      // its own: its original's card says it, a stop too, updated again whatever it said of the original's own cut.
      if (!rec.stopped || m.carry_of !== null) {
        await tx`update cards set stop_cause = ${broke}, settled = false where message = ${m.carry_of ?? m.id} and (stop_cause is null or ${m.carry_of !== null})`;
      }
      // Its person put the chat away, and nobody can answer in a read-only channel (CT06).
      if (archived && !mayRun) return void await mark(tx, rec, "over");
      await askAbout(tx, d, rec, chat, m, mayRun ? "may-run" : rec.stopped ? "stopped" : "ask");
      await mark(tx, rec, "asked");
    });
  },

  async choose(d, q, rec) {
    const at = d.clock.now();
    const chat = await chatOf(d.sql, rec.chat);
    if (!chat) return;
    const what = q.subject.what;
    const app = d.apps[chat.platform];
    const resume = q.subject.mode === "resume";
    await d.sql.begin(async (tx) => {
      // The press is taken with what it does, once (CT11), and in turn with Start fresh on the chat's row: a press
      // whose question went stale meanwhile is taken by nothing (CT13).
      await tx`select id from chats where id = ${chat.id} for update`;
      if (!(await tx`update questions set done_at = ${at} where id = ${q.id} and done_at is null and state = ${q.state} returning id`).length) return;
      const m = await messageOf(tx, rec.message);
      if (!m) return;
      if (q.state === "withdrawn" || q.state === "expired") {
        // Left as it is: a message that waited to be picked up again is left too, and nothing of it runs (CT12).
        if (resume) await tx`update messages set outcome = 'left' where id = ${m.id} and outcome is null and answer is null`;
        await tx`update turn_records set decided = 'left' where id = ${rec.id}`;
        // Said as the answer to a press only: a day that passed is nothing the person did, and wakes no old chat (CT16).
        if (q.state === "withdrawn") await storeLine(tx, app, chat, "cutLeft", { what }, at, m.id);
      } else if (q.answer === line("buttonStartFresh")) {
        // Through the chat's own gate for changing its conversation, which waits for a turn running now (CT13 CH44).
        await (await lifecycle()).request(tx, { chat: chat.id, kind: "fresh", person: Number(q.person), at });
        await tx`update turn_records set decided = 'fresh' where id = ${rec.id}`;
      } else {
        // Carry on, once: a turn that could not be picked up keeps waiting for its engine; any other gets a carry-on (CT11).
        if (!resume) await carryOn(tx, at, m, 0, rec.broke ?? "brokeEngine");
        await tx`update turn_records set decided = 'carried' where id = ${rec.id}`;
        await storeLine(tx, app, chat, "cutCarriedOn", { what }, at, m.id);
      }
    });
  },

  async retire(d, rec) {
    const m = await messageOf(d.sql, rec.message);
    const chat = await chatOf(d.sql, rec.chat);
    const open = m && chat && m.answer === null && (m.outcome === null || m.outcome === "cut" || m.outcome === "stopped");
    const saved = open ? savedAnswer(rec) : null;
    if (saved) return void await settle({ sql: d.sql, clock: d.clock, apps: d.apps }, chat!, m!.id, rec.preset, rec.preset_id, saved, rec.id);
    await d.sql.begin(async (tx) => {
      if (open) await tx`update messages set outcome = 'cut' where id = ${m!.id} and outcome is null and answer is null`;
      await mark(tx, rec, "over");
    });
  },

  // Each mode its line of page 206, about the message the person sent: a carry-on's original.
  async question(d, rec, mode) {
    const chat = (await chatOf(d.sql, rec.chat))!;
    const m = (await messageOf(d.sql, rec.message))!;
    const original = m.carry_of === null ? m : (await messageOf(d.sql, m.carry_of)) ?? m;
    const agent = await agentOf(d, chat);
    const broke = line(rec.broke ?? "brokeEngine");
    const effects = effectsOf(rec);
    const seconds = await sendAgainAfter(d.sql, rec.machine);
    const what = quoted(original.text);
    const shows = mode === "stopped" ? line("cutAsksStopped", { what, effects })
      : mode === "may-run" ? line("cutMayRun", { agent, what, broke, effects })
      : mode === "resume" ? line("cutCannotResume", { agent, why: line("cutWhyUnknown"), seconds })
      : line("cutAsks", { what, broke, effects });
    return { shows, what };
  },
});

/** The question about a record, read once from it (AP12): its words are its owner's, its buttons the same for every owner. */
export async function cutQuestion(deps: { sql: SQL; settingsFile: string }, p: Record<string, unknown>): Promise<{ shows: string; subject: { what: string; record: number; mode: Mode }; snapshot: string; buttons: Choice[] }> {
  const rec = await recordOf(deps.sql, Number(p.record));
  const owner = rec && OWNERS.get(rec.owner);
  if (!owner) throw new QuestionRefused(line("questionUnknownKind", { kind: "cut-off" }));
  const mode = p.mode as Mode;
  const { shows, what } = await owner.question(deps, rec, mode);
  // A button for each choice (X10 AP20): Leave it is this question's Withdraw, so it has no other.
  const buttons: Choice[] = [{ label: line("buttonCarryOn"), role: "choice" }, { label: line("buttonLeaveIt"), role: "withdraw" },
    ...(mode === "resume" ? [{ label: line("buttonStartFresh"), role: "choice" as const }] : [])];
  return { shows, subject: { what, record: rec.id, mode }, snapshot: "asked", buttons };
}

/** The presses on cut-off questions, each taken by its record's owner, once, with what it does (CT11 CT12 CT13). */
export async function cutChoices(d: CutDeps): Promise<void> {
  const rows = await d.sql`select * from questions where kind = 'cut-off' and state in ('chosen', 'withdrawn', 'expired') and done_at is null order by id` as Press[];
  for (const q of rows) {
    const rec = await recordOf(d.sql, Number(q.subject.record));
    const owner = rec && OWNERS.get(rec.owner);
    if (owner) await owner.choose(d, q, rec);
  }
}

/**
 * Start fresh, through the chat's gate for changing its conversation: once no turn of it runs, the chat drops its
 * conversation, the cut-off work waiting is not continued, a message that waited for its engine goes now, and every
 * cut-off question of the old conversation is stale (CT13 CT18). It holds the chat's row, as a press taken does.
 */
export async function freshStep(d: Omit<CutDeps, "machine" | "boot" | "work">, r: RequestRow, betweenTurns: (sql: SQL, chat: number, work: (tx: SQL) => Promise<void>) => Promise<boolean>): Promise<void> {
  const at = d.clock.now();
  const { done } = await lifecycle();
  const chat = await chatOf(d.sql, r.chat);
  if (!chat) return void await done(d.sql, r, at);
  const agent = await agentOf(d, chat);
  await betweenTurns(d.sql, chat.id, async (tx) => {
    await tx`update chats set session = null, session_login = null, session_preset = null where id = ${chat.id}`;
    await tx`update messages set outcome = 'left' where chat = ${chat.id} and kind = 'carry-on' and outcome is null and answer is null and acked_at is null`;
    await tx`update turn_records set send_after = null where chat = ${chat.id} and send_after is not null`;
    // A press made and not yet taken goes stale with them: taken after this, it would continue the old work (CT13).
    await tx`update questions set state = 'stale', decided_at = ${at} where chat = ${chat.id} and kind = 'cut-off'
             and (state = 'open' or (state in ('chosen', 'withdrawn', 'expired') and done_at is null))`;
    await storeLine(tx, d.apps[chat.platform], chat, "cutFresh", { agent }, at);
    await done(tx, r, at);
  });
}

/**
 * Whether a turn's engine, or OpenCode's lookup before it, may still run: its process group, recorded with the boot of
 * the machine it ran under (CT17). Only two boots read, and different, show the machine started again since: a boot
 * that could not be read, on either side, shows nothing, and the group itself is looked at.
 */
function liveness(boot: string, rec: RecordRow): "alive" | "gone" | "unknown" {
  // Never handed over and no process of it recorded: nothing of the turn ever ran (CT02).
  if (!rec.handed && rec.pid === null) return "gone";
  if (rec.engine_gone) return "gone";
  if (boot && rec.boot && rec.boot !== boot) return "gone";
  // Handed over with no process group written: it may have started, and nothing tells.
  if (rec.pid === null || !Number.isInteger(Number(rec.pid)) || Number(rec.pid) <= 1) return "unknown";
  if (!processMayRun(Number(rec.pid))) return "gone";
  // A group runs under its number: the same one, unless a boot not read hides that the machine started again.
  return boot && rec.boot ? "alive" : "unknown";
}

/** The process group of a record's engine when it is shown running under this very boot, else null: only then is it known to be the record's (CT17 WK20). */
export const survivor = (boot: string, rec: RecordRow): number | null => (liveness(boot, rec) === "alive" ? Number(rec.pid) : null);

/**
 * The records of this machine's turns not running in this process with an end not known, nothing decided, or a job or
 * folder left (CT17): a runtime that started again finds them, and any decision a restart cut short. An engine that may
 * still run holds its chat, at the gate every job is admitted through, and its job, and is looked at again every Look
 * again every; once one is shown gone, what follows is decided by the record's owner, and only then is its folder
 * removed and its job ended, so nothing waiting on the job runs before the decision has landed (CH17 CH44).
 */
export async function orphans(d: CutDeps): Promise<void> {
  const { sql } = d;
  const now = d.clock.now();
  const every = readSettings(d.settingsFile).settings.lookAgainEvery * 1000;
  const boot = await d.boot();
  await recoverEngines(sql, d.machine, boot);
  await releaseRecoveredJobs(sql, d.machine);
  const rows = await sql`select r.* from turn_records r left join jobs j on j.id = r.job
                         where r.machine = ${d.machine} and (r.ended is null or r.decided is null or r.folder is not null or r.unsettled is not null or (j.id is not null and j.stopped_at is null))
                         order by r.id` as RecordRow[];
  for (let rec of rows) {
    const owner = OWNERS.get(rec.owner);
    if (WRITING.has(Number(rec.id)) || !owner) continue;
    if (await engineOwnerAlive(sql, d.machine, boot, Number(rec.id), rec.pid)) continue;
    if (rec.ended === null) {
      if (rec.shown === "alive" && rec.looked_at && now.getTime() - new Date(rec.looked_at).getTime() < every) continue;
      // An empty group alone is not enough while its launch still owns a marker sweep.
      const pending = (await sql`select 1 from engine_processes where record = ${rec.id}
        or (machine = ${rec.machine} and boot = ${rec.boot} and pid = ${rec.pid}) limit 1`).length > 0;
      const life = pending ? "unknown" : liveness(boot, rec);
      if (life !== "gone") {
        // Held under the chat's row, which admitting a job holds too: none is admitted once this is written (CT17).
        await sql.begin(async (tx) => {
          await tx`select id from chats where id = ${rec.chat} for update`;
          await tx`update turn_records set shown = 'alive', looked_at = ${now}, broke = coalesce(broke, 'brokeHubRestarted') where id = ${rec.id}`;
        });
        // A lookup that may still run handed nothing over: once it is gone, its message goes again (CT02).
        if (rec.decided === null && rec.handed) await owner.decide(d, { ...rec, broke: rec.broke ?? "brokeHubRestarted" }, true);
        continue;
      }
      // Shown gone: stopped on request when a person asked a stop of it, on its card or the Board, before its Hub
      // died, as its own process would have ended it (CT04 CT06); else by a restart of the Hub under this boot, else
      // the machine's own. A chat being archived asks either way.
      const stopped = (await sql`select 1 from messages m join cards c on c.message = case when m.carried > 0 then m.carry_of else m.id end
                                 where m.id = ${rec.message} and c.stop_asked
                                 union all select 1 from jobs where id = ${rec.job} and stop_asked and stop_by in ('board', 'page')`).length > 0;
      const broke: LineKey = stopped ? "brokeStopped" : rec.broke ?? (rec.boot === boot ? "brokeHubRestarted" : "brokeHubStopped");
      const ended = stopped ? "stopped" : rec.handed ? "cut" : "never";
      if (!(await sql`update turn_records set ended = ${ended}, broke = ${broke}, stopped = ${stopped}, shown = null where id = ${rec.id} and ended is null returning id`).length) continue;
      rec = { ...rec, ended, broke, stopped, shown: null };
    }
    if (rec.decided === null) {
      await owner.decide(d, rec, false);
      rec = (await recordOf(sql, rec.id)) ?? rec;
    }
    if (rec.decided === null || (rec.job !== null && holding(Number(rec.job)))) continue;
    // Its writes end before anything of it goes: Vault Check's before being its record's (X32). Only its own folder
    // goes with it then, by its name in the work folder and never a path read from the store; a worker's stays for
    // its files, and a session's for the session (CH17 WK32 SL07).
    const settled = rec.unsettled == null || await finalise(d, rec);
    const name = rec.folder && basename(rec.folder);
    const own = settled && !!name && name === rec.folder && name === rec.ran_in && rec.owner === "message" && name !== "." && name !== "..";
    // An engine that resumes only where its conversation was made runs the chat's next turn in this very folder: it
    // stays while one runs.
    const inUse = own && (await sql`select 1 from turn_records where chat = ${rec.chat} and id <> ${rec.id} and ended is null limit 1`).length > 0;
    if (own && !inUse && linkFree(dirname(d.work), join(d.work, name)) !== "refused") rmSync(join(d.work, name), { recursive: true, force: true });
    await sql.begin(async (tx) => {
      if (rec.job !== null) await tx`update jobs set stopped_at = ${now} where id = ${rec.job} and stopped_at is null`;
      if (settled && !inUse) await tx`update turn_records set folder = null where id = ${rec.id}`;
    });
  }
  await adoptEngineJobs(sql, d.machine, boot);
  await unrecorded(d);
}

/**
 * Ends the writes of a turn whose own run is over (X32): as work of its job while that job is still open, which a stop,
 * an archive or a delete of its chat ends and waits for, else as a job of its chat of its own (CH17). A chat gone has no
 * line, and its turn's writes are no longer waited for.
 */
export async function finalise(d: Pick<CutDeps, "sql" | "settingsFile" | "clock" | "work" | "machine" | "programs" | "bun" | "ending">, rec: RecordRow): Promise<boolean> {
  const chat = (await d.sql`select person from chats where id = ${rec.chat}` as { person: number }[])[0];
  if (!chat) {
    await d.sql`update turn_records set unsettled = null where id = ${rec.id}`;
    return true;
  }
  const deps = { ...d, home: homeAt(dirname(d.settingsFile)), programs: d.programs ?? { path: "", home: dirname(d.settingsFile) }, bun: d.bun ?? serviceBun(d.programs?.path ?? "") };
  const settle = (signal: AbortSignal) => settleWrites(deps, { person: Number(chat.person), chat: Number(rec.chat), folder: rec.unsettled!, record: rec.id, signal: d.ending ? AbortSignal.any([signal, d.ending]) : signal });
  const open = rec.job !== null && (await d.sql`select 1 from jobs where id = ${rec.job} and stopped_at is null`).length > 0;
  if (!open) return (await zoneJob(d, Number(rec.chat), line("writeJob"), settle))?.done ?? false;
  if (holding(Number(rec.job))) return false;
  const stop = new AbortController();
  let done!: () => void;
  const ended = new Promise<void>((r) => { done = r; });
  adopt(Number(rec.job), d.machine, async () => { stop.abort(); await ended; });
  try { return await settle(stop.signal); } finally { done(); release(Number(rec.job)); }
}

/**
 * What a runtime does on start, before it admits any work (CT17 CH17): each turn its previous process left with no end
 * known holds its chat at once, at the gate every job is admitted through, until it is looked at; then each is looked
 * at as `orphans` does. Jobs without records are checked too: a missing or dead process group frees their slots;
 * a recorded group that may still run keeps them, also for older harvests and sessions (HV16 SL08 SL13).
 */
export async function onStart(d: CutDeps): Promise<void> {
  const { sql } = d;
  const left = (await sql`select id, chat from turn_records where machine = ${d.machine} and ended is null and shown is null order by id` as { id: number; chat: number }[])
    .filter((r) => !WRITING.has(Number(r.id)));
  for (const r of left) {
    await sql.begin(async (tx) => {
      await tx`select id from chats where id = ${r.chat} for update`;
      await tx`update turn_records set shown = 'alive', looked_at = null where id = ${r.id} and ended is null and shown is null`;
    });
  }
  // Only this machine and this boot identify a saved launch; live writers and leaders retain ownership.
  const boot = await d.boot();
  await recoverEngines(sql, d.machine, boot);
  await releaseRecoveredJobs(sql, d.machine);
  // A same-boot record whose group no saved launch names any more: its launch was shown gone, so the engine is over,
  // and whatever runs under that number now is never signalled (CT17).
  if (boot) {
    const gone = await sql`select r.id from turn_records r
      where r.machine = ${d.machine} and r.boot = ${boot} and r.pid > 1 and r.ended is null and not r.engine_gone
        and not exists (select 1 from engine_processes p where p.machine = r.machine and p.boot = r.boot and p.pid = r.pid)` as { id: number }[];
    for (const r of gone) if (!WRITING.has(Number(r.id))) await sql`update turn_records set engine_gone = true where id = ${r.id} and ended is null`;
  }
  await orphans(d);
}

/** Old jobs without a turn record retain their slots until their recorded process group is gone. */
async function unrecorded(d: CutDeps): Promise<void> {
  const { sql } = d;
  const jobs = await sql`select j.id, j.pid from jobs j where j.machine = ${d.machine} and (j.kind in ${sql([...ENGINE_JOBS, 'session', 'engine-install'])} or j.slot is not null) and j.stopped_at is null and j.held_by is null
                         and not exists (select 1 from turn_records r where r.job = j.id)
                         and not exists (select 1 from engine_processes p where p.job = j.id) order by j.id` as { id: number; pid: number | null }[];
  // Older runs may have recorded a process only on their job. No boot identity permits killing it, but a live or
  // uncertain group is still no proof of an ended job. Keep its slot and harvest exclusion until it is gone.
  for (const j of jobs) if (!holding(Number(j.id)) && !processMayRun(j.pid)) await sql`update jobs set stopped_at = ${d.clock.now()} where id = ${j.id} and stopped_at is null`;
}

/**
 * A retired machine (CT23 IH30): its retiring is the install's (IH33), which leaves its mark on the machine. Each of
 * its cut-off turns counts as over, an answer written down before the cut delivered first, so nothing of its chats waits
 * for it (CT17). Each of its chats is archived with its history, without its agent, which is gone with the machine
 * (CH15), and each person is told once, in one line naming every chat of theirs it touches (X35). The line says how it
 * was retired: a plain Retire machine waited until nothing ran and everything synced, so it cut nothing off. The
 * machine is named by its Board name (IH14); a mark with no machine row is a gone machine named by its id.
 */
export async function retiredGone(d: CutDeps): Promise<void> {
  const gone = await d.sql`select t.machine, coalesce(m.name, t.machine) as name, coalesce(m.retired_as, 'gone') as retired_as
    from in_touch t left join machines m on m.machine = t.machine
    where t.retired_gone_at is not null and not t.gone_told order by t.machine` as { machine: string; name: string; retired_as: string }[];
  for (const { machine, name, retired_as } of gone) {
    for (const rec of await d.sql`select * from turn_records where machine = ${machine} and decided is null order by id` as RecordRow[]) await OWNERS.get(rec.owner)?.retire(d, rec);
    const at = d.clock.now();
    await d.sql.begin(async (tx) => {
      if (!(await tx`update in_touch set gone_told = true where machine = ${machine} and not gone_told returning machine`).length) return;
      await tx`update turn_records set ended = 'over', shown = null where machine = ${machine} and ended is null`;
      const chats = await tx`select id, name, person from chats where machine = ${machine} and not general and state in ('open', 'making', 'archiving') order by id` as { id: number; name: string; person: number }[];
      const { request } = await lifecycle();
      for (const c of chats) await request(tx, { chat: Number(c.id), kind: "archive", at });
      const byPerson = new Map<number, string[]>();
      for (const c of chats) byPerson.set(Number(c.person), [...(byPerson.get(Number(c.person)) ?? []), c.name]);
      for (const [person, names] of byPerson) {
        const general = await entryChat(tx, person);
        if (general) await storeLine(tx, d.apps[general.platform], general, retired_as === "retired" ? "cutRetired" : "cutRetiredGone", { machine: name, chats: listed(names) }, at);
      }
    });
  }
}

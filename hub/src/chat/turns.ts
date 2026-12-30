import { broughtTo, holdsOutside, marked, saidOnce, wholeText } from "../plugins/talk.ts";
import { engineProgram } from "../engines/installed.ts";
import type { SQL } from "bun";
import type { RepliedTo } from "../plugins/plugin.ts";
import { QUIET } from "./questions.ts";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import type { Clock } from "../clock.ts";
import type { Add, TurnDeps, TurnEvent, TurnResult } from "../engines/driver.ts";
import { SESSIONS } from "../engines/engines.ts";
import { folderOf as sessionFolderOf, runSessionTurn, runOnce, type Sessions } from "../engines/session.ts";
import { askerOf } from "./asker.ts";
import { refusedEffort } from "../engines/efforts.ts";
import { ENGINE_NAMES, presetName, roomOf, seesImages, type Preset } from "../engines/presets.ts";
import { linkFree, vaultPath } from "../home.ts";
import type { Log } from "../log.ts";
import { readSettings } from "../settings/settings.ts";
import { raiseIn, warningKey } from "../store/store.ts";
import { asJob } from "./jobs.ts";
import { leaveLine } from "../slots/slots.ts";
import { engineName, setupGone, setupOf } from "./setup.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { ChatApp, FileKind, Platform } from "./app.ts";
import { AGENT_KINDS, KIND_NAMES, PLATFORM_NAMES } from "./intake.ts";
import { describePhoto, photoReader, readerSubject } from "../voice/images.ts";
import { storeUploads } from "../voice/send.ts";
import { keepsTurn, lateWords, pendingVoices, voiceLines } from "../voice/words.ts";
import { cardEvent, openCard } from "./cards.ts";
import { cardTexts } from "./steps.ts";
import { storeAnswer, storeLine, type ChatRow } from "./posts.ts";
import { CHARS_PER_TOKEN } from "./harvest.ts";
import { cutOff, madeIn, openRecord, recordLeft } from "./cutoff.ts";
import { bootId } from "../machine.ts";
import { fileHere } from "../machines/files.ts";
import { joinedTo } from "../machines/joined.ts";
import { admit, afterTurn, loginRow, rowOf, fallbackGone, isBackground, type Admitted } from "../logins/state.ts";
import { placed } from "../logins/fallback.ts";
import { afterTurnSync, headsOf, zoneStale } from "../sync/requests.ts";
import { checkBefore, endWrites, settleLeft } from "../zone/turn-line.ts";
import { machineShown, sharedFolder } from "../sync/copies.ts";
import { askLinks, storeAskLinks } from "../tools/logins.ts";
import { startText } from "../instructions/instructions.ts";
import { agentReads, agentText, heldLine, isAgentMessage, shown, speakerOf } from "../messages/messages.ts";

// One turn at a time, a person's message before background work, oldest first; what the person writes meanwhile goes
// into the running turn where its engine takes it; fresh sessions read recent history.
// The Hub writes every stamp once and in order (MS04 MS05 MS08 MS10 MS11 MS12 MS30 MS31 MS34 EN16 EN20 EN28).


export interface TurnLoopDeps {
  sql: SQL;
  clock: Clock;
  machine: string;
  log: Log;
  apps: Partial<Record<Platform, ChatApp>>;
  turn: TurnDeps;
  /** The turns running now on this machine, by message: a Stop pressed for one aborts it (PC30). */
  running?: Map<number, AbortController>;
  /** Ends every turn of this machine through the driver, also one still starting: a test's teardown. */
  ending?: AbortSignal;
  /** The kept-running chats' sessions of this runtime; without them every chat runs per message (EN33). */
  sessions?: Sessions;
}

/** Whether a chat is kept running: its own switch, else the household default (SL01 SL03). */
/** Whether a chat's agent stays between messages: its own switch, else the household's default for its kind, General or other (SL02 SL03). */
export const keptRunning = (chat: Pick<ChatRow, "kept" | "general">, s: Pick<ReturnType<typeof readSettings>["settings"], "keptRunning" | "keptRunningGeneral">): boolean =>
  chat.kept ?? (chat.general ? s.keptRunningGeneral : s.keptRunning) === "kept";

export type Stamp = "acked" | "started" | "answered" | "delivered";

/** Writes one stamp, once, only after the one before it: true when it was written now (MS04 MS05). */
export async function stamp(sql: SQL, message: number, which: Stamp, at: Date): Promise<boolean> {
  const before = { acked: "received_at", started: "acked_at", answered: "started_at", delivered: "answered_at" }[which];
  const rows = await sql.unsafe(`update messages set ${which}_at = $1 where id = $2 and ${which}_at is null and ${before} is not null returning id`, [at, message]);
  return rows.length > 0;
}

interface MessageRow { id: number; chat: number; platform_id: string; person: number | null; sender: string | null; kind: string; text: string; from_name?: string | null; from_person_name?: string | null; taken?: boolean; outcome?: string | null; sent_at: Date | null; reply_to: string | null; received_at: Date; answer: string | null; answered_at: Date | null; files_missing: boolean; album: string | null; original_kind?: string | null; carry_of?: number | null; carried?: number; held?: string | null; went_with?: number | null }
interface FileRow { id: number; message: number; ref: string | null; kind: FileKind; name: string; path: string | null; saved_at: Date | null; told_missing: boolean; missed_by: number | null; went_with: number | null; /** Its text goes in the message itself. */ whole: boolean; too_big: boolean; description: string | null; came_at: Date | null; deleted_at: Date | null; copy_path: string | null; copied_at: Date | null }

/** The time a line to the agent shows, in the household's time zone. */
export function shownTime(at: Date, zone: string): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}

/**
 * How long an album's turn waits after its last photo came, on the Hub's clock: Telegram sends each photo as an update
 * of its own and documents no gap between them, so a few seconds of quiet is taken as the album being whole (VN22).
 */
export const ALBUM_SETTLE_MS = 3000;

/** Whether no photo of an album has come for the settle time. */
const settled = (files: FileRow[], now: Date) => now.getTime() - Math.max(...files.map((f) => (f.came_at ? new Date(f.came_at).getTime() : 0))) >= ALBUM_SETTLE_MS;

/**
 * The next message of a chat, or null while none may go yet. A person's message comes before background work, then
 * the oldest. Within the File wait a message whose files are not saved holds every later one, so a question sent right
 * after a photo is never answered before it; after the wait it goes on without them, marked, with one line (MS08 MS30).
 * `given` are the messages the running turn has already.
 */
export async function nextMessage(deps: TurnLoopDeps, chat: ChatRow, fileWaitMs: number, given: number[] = []): Promise<{ message: MessageRow; files: FileRow[] } | null> {
  const { sql } = deps;
  // A carry-on takes its original's place: by the original's kind and its order (CT08). A turn whose engine may still
  // run holds the whole chat until it is shown over (CT17), and a message the engine never received keeps its place and
  // goes again only after Send again after (CT02): one statement, so a turn starts as soon as it did before.
  const now = deps.clock.now();
  const rows = await sql`select m.*, p.name as sender, o.kind as original_kind,
                           exists (select 1 from turn_records r where r.chat = m.chat and r.owner = 'message' and r.ended is null and r.shown = 'alive') as cut_held,
                           exists (select 1 from turn_records r where r.message = m.id and r.send_after > ${now}) as later
                         from messages m left join people p on p.id = m.person left join messages o on o.id = m.carry_of
                         where m.chat = ${chat.id} and (m.acked_at is null or m.held is not null or m.went_with is not null) and m.outcome is null and m.answer is null
                         and m.id <> all(${sql.array(given, "bigint")})
                         order by (coalesce(o.kind, m.kind) = 'brief') desc, (coalesce(o.kind, m.kind) in ('person', 'errand', 'council')) desc, coalesce(m.carry_of, m.id), m.id limit 1` as (MessageRow & { cut_held: boolean; later: boolean })[];
  const message = rows[0];
  if (!message || message.cut_held || message.later) return null;
  const files = await sql`select * from files where message = ${message.id} order by id` as FileRow[];
  // An album goes once no photo of it has come for a while (VN22).
  if (message.album && !settled(files, deps.clock.now())) return null;
  // The files of the message a reply answers are waited for too: the agent reads them with it (MS31).
  const replied = message.reply_to === null ? [] : await sql`select f.* from files f join messages m on m.id = f.message
                    where m.chat = ${chat.id} and m.platform_id = ${message.reply_to} and m.kind = 'replied'` as FileRow[];
  // A file of the original goes through the same wait, marking and late handoff as the message's own (MS30 MS31).
  // A file too big for the platform to let the bot fetch it never comes, so nothing waits for it (VN17).
  const missing = [...files, ...replied].filter((f) => !f.saved_at && !f.too_big);
  // A voice note's words hold the turn while the recognizer works normally (VN36).
  const voices = await pendingVoices(sql, [...files, ...replied]);
  if (!missing.length && !voices.length) return { message, files };
  if (missing.length && now.getTime() - new Date(message.received_at).getTime() < fileWaitMs) return null;
  if (voices.some((v) => keepsTurn(v, now, fileWaitMs))) return null;
  if (!missing.length) return { message, files };
  await goesWithout(deps, chat, message.id, missing.filter((x) => !x.told_missing), now);
  return { message, files: await sql`select * from files where message = ${message.id} order by id` as FileRow[] };
}

/**
 * A message that goes on without files, marked as missing them, with one line each: the message that went on without
 * a file says whose next message it goes with once it arrives (MS30).
 */
async function goesWithout(deps: TurnLoopDeps, chat: ChatRow, message: number, files: FileRow[], now: Date): Promise<void> {
  await deps.sql.begin(async (tx) => {
    await tx`update messages set files_missing = true where id = ${message}`;
    for (const f of files) {
      if (!(await tx`update files set told_missing = true, missed_by = ${message} where id = ${f.id} and not told_missing returning id`).length) continue;
      await storeLine(tx, deps.apps[chat.platform], chat, "lineFileMissing", { kind: line(KIND_NAMES[f.kind]) }, now, message);
    }
  });
}

/** The chat's setup and conversation a turn runs on: a change of any part goes before the next turn (EN15). */
const sameSetup = (now: Record<string, unknown>, was: ChatRow): boolean =>
  ["preset", "model", "effort", "engine", "session", "session_preset", "fallback"].every((k) => (now[k] ?? null) === ((was as unknown as Record<string, unknown>)[k] ?? null));

type Outcome = "none" | "waits" | "answered" | "refused" | "failed" | "stopped";

/**
 * One admitted turn; archive and delete stop its driver and wait for its answer and cleanup (CH17 CH23 CH44).
 */
export async function takeTurn(deps: TurnLoopDeps, row: ChatRow, fileWaitMs: number): Promise<Outcome> {
  const { sql, clock } = deps;
  // A kept-running chat's message is a turn of its session, in the chat's own slot; any other starts its engine for this
  // message in a shared one (EN33 SL06 SL08): decided once, for its slot and for how it runs.
  const kept = !!deps.sessions && keptRunning(row, readSettings(deps.turn.home.settings).settings);
  // A message whose turn does not ask for a slot this time no longer waits in line for one (SL13 SL23).
  const none = async (outcome: Outcome) => { await leaveLine(sql, { chat: Number(row.id) }); return outcome; };
  // A kept-running chat whose agent keeps ending takes no message before its backoff is over: the message stays queued
  // and nothing starts (SL05 EN33).
  if (kept && deps.sessions?.cooling(Number(row.id))) return await none("none");
  const next = await nextMessage(deps, row, fileWaitMs);
  if (!next) return await none("none");
  const setup = await ready(deps, row, next.message);
  if (typeof setup === "string") return await none(setup);
  // A chat switched to Per message ends its idle kept-running agent before it asks for a shared slot, which that agent
  // may still hold; an agent in the middle of an answer is left to finish it (SL06 SL13 SL14).
  const idle = kept ? undefined : deps.sessions?.get(Number(row.id));
  if (idle && !idle.turn) await deps.sessions!.close(Number(row.id));
  const stop = new AbortController();
  // A message that finds no slot waits in line as itself: a person's before other work, then the oldest (SL13 SL23).
  const waiter = { message: Number(next.message.id), person: !isBackground(next.message.original_kind ?? next.message.kind), since: new Date(next.message.received_at) };
  const job = { chat: row.id, kind: "turn", label: line("jobTurn"), machine: deps.machine, at: clock.now(), engine: setup.preset.engine, login: setup.login ?? null, waiter, own: kept };
  const gate = { sql, clock, machine: deps.machine, home: deps.turn.home };
  const ran = await asJob(sql, job, stop, async (now, id) => {
    // The chat as it was when its turn was admitted: a change applied since the loop read it goes first, so the turn
    // runs on it from the next tick (EN15).
    if (!sameSetup(now, row)) return "none";
    // Inspect admission with the slot held; the engine claims a retry only after its photo preparation.
    // A held run gives its slot back at once (LG28 SL13).
    if (!(await admit(gate, setup, next.message.original_kind ?? next.message.kind, "look"))) return "waits";
    return await turn(deps, row, next, setup, stop, id, kept, fileWaitMs);
  }, () => clock.now());
  return ran?.done ?? "none";
}

/** The setup a message's turn runs on, or why it waits or fails: the chat's approved one, never another by itself (EN09 EN12 EN20). */
async function ready(deps: TurnLoopDeps, chat: ChatRow, message: MessageRow): Promise<Outcome | Admitted> {
  const { sql, clock } = deps;
  const settings = readSettings(deps.turn.home.settings);
  // A setup that is not the one approved for the chat waits and says why, once; nothing switches (EN12): its approved
  // preset or model gone from the settings, which is seen before any default is looked for, or another engine named.
  // The fallback a chat moved to is its approved setup while it is there (EN32).
  const changedKey = warningKey(deps.machine, "setup-changed", String(chat.id));
  const gone = setupGone(settings.agents, chat) || fallbackGone(settings.agents, chat);
  // The chat's own setup, else its person's default (EN09).
  const chosen = gone ? null : setupOf(settings.agents, chat);
  if (!gone && !chosen) {
    await sql.begin(async (tx) => {
      await tx`update messages set outcome = 'failed' where id = ${message.id}`;
      await storeLine(tx, deps.apps[chat.platform], chat, "lineNoAnswer", { reason: line("lineNoPreset") }, clock.now(), message.id);
    });
    return "failed";
  }
  if (gone || (chat.engine && chat.engine !== chosen!.preset.engine)) {
    const [key, slots] = gone ? ["lineSetupGone", { name: chat.name }] as const
      : ["lineSetupChanged", { name: chat.name, engine: engineName(chat.engine!), other: engineName(chosen!.preset.engine) }] as const;
    const fresh = await raiseIn(sql, deps.machine, { kind: "setup-changed", subject: String(chat.id), what: { key, slots }, todo: { key: "waitSetupChanged" }, facts: [] }, clock.now());
    if (fresh) await storeLine(sql, deps.apps[chat.platform], chat, key, slots, clock.now());
    return "waits";
  }
  await sql`delete from warnings where key = ${changedKey}`;
  // The setup it runs on now: its own, or its person's fallback while its plan is used up (EN32).
  const gate = { sql, clock, machine: deps.machine, home: deps.turn.home };
  const runs = await placed(gate, chat, chosen!);
  if (!runs) return "waits";
  // A chat whose engine is missing on its machine waits, and the Board says which engine (EN20). The check, which owns
  // that warning, takes it away when it sees the program back.
  if (!engineProgram(deps.turn.home, deps.turn.programs, runs.preset.engine)) {
    const slots = { program: { key: ENGINE_NAMES[runs.preset.engine] } as const, machine: await machineShown(sql, deps.machine) };
    await raiseIn(sql, deps.machine, { kind: "engine-missing", subject: runs.preset.engine, what: { key: "engineMissingWhat", slots }, todo: { key: "engineMissingTodo", slots }, facts: [] }, clock.now());
    return "waits";
  }
  // The login, plan and key it runs on may let it start, or it waits (MS25 LG15 LG16 LG28 LG40); a retry is taken only
  // once its slot is. A carried-on message passes as its original's kind, so an errand stays its person's work (AM14).
  // Another chat's agent's message the plan holds there shows on the Board, and a background one tells its sender
  // until when (AM16 AM17).
  const kind = message.original_kind ?? message.kind;
  if (await admit(gate, runs, kind, "look")) {
    // A message its image reader's effort holds is not taken again, so its card stays without Stop and no engine
    // starts, until the reader's setup changes (EN25 MS25).
    const readerKey = warningKey(deps.machine, "effort-refused", readerSubject(chat.id));
    if (message.held === "setup" && !seesImages(runs.preset) && (await sql`select 1 from warnings where key = ${readerKey}`).length) {
      const reader = await photoReader(deps.turn, chat, settings.settings, kind);
      if (reader && typeof reader !== "string" && (await refusedEffort(sql, reader, reader.model, deps.machine))) return "waits";
    }
    await sql`delete from warnings where key = ${warningKey(deps.machine, "effort-refused", String(chat.id))} or key = ${readerKey}`;
    return runs;
  }
  const waiting = await loginRow(sql, rowOf(runs.preset, runs.login, deps.machine));
  const effort = await refusedEffort(sql, runs.preset, runs.model, deps.machine);
  if (effort) await raiseIn(sql, deps.machine, { kind: "effort-refused", subject: String(chat.id), what: { key: "effortWarning", slots: { preset: presetName(runs.preset), cause: effort } }, todo: { key: "effortChange" }, facts: [] }, clock.now());
  const held = effort ? "setup" : waiting?.state === "broken" || waiting?.state === "missing" ? "login" : waiting?.state === "credit" ? "credit" : waiting?.state === "failing" ? "provider" : "plan";
  await sql`update messages set held = ${held} where id = ${message.id} and answer is null and outcome is null`;
  await sql`update cards set started_at = null where message = ${message.id}`;
  if (isAgentMessage(kind)) await heldLine({ sql, clock, apps: deps.apps, settingsFile: deps.turn.home.settings }, chat, message.id, runs, kind);
  return "waits";
}

/**
 * Claims a message atomically against Withdraw and arriving album photos, only while the album is settled
 * (MS32 VN22). A restart repeats the same claim. Null while it must wait.
 */
async function take(deps: TurnLoopDeps, chat: ChatRow, next: { message: MessageRow; files: FileRow[] }): Promise<{ message: MessageRow; files: FileRow[] } | null> {
  return await deps.sql.begin(async (tx) => {
    const now = (await tx`select m.text, k.state as council from messages m left join messages o on o.id = m.carry_of left join councils k on k.id = coalesce(o.council, m.council)
                          where m.id = ${next.message.id} and m.outcome is null for update of m` as { text: string; council: string | null }[])[0];
    if (!now) return null;
    // News of a council stopped since, carried on or sent again after a cut, is never read (CO35).
    if (now.council === "stopped") {
      await tx`update messages set outcome = 'left' where id = ${next.message.id}`;
      return null;
    }
    const files = await tx`select * from files where message = ${next.message.id} order by id` as FileRow[];
    const same = files.length === next.files.length && files.every((f, i) => Number(f.id) === Number(next.files[i]!.id));
    if (next.message.album && (!same || !settled(files, deps.clock.now()))) return null;
    await tx`update messages set taken = true where id = ${next.message.id}`;
    // Keep the last announced reset through retries; held, cleared as it runs, controls the Board list (AM16 AM17).
    // Another chat's message shows in this chat as it is taken, once (AM10).
    if (isAgentMessage(next.message.kind)) await shown(tx, deps.apps[chat.platform], chat, { ...next.message, text: now.text }, deps.clock.now());
    // A carry-on of one was shown with its original: only its own waiting line goes as it is taken (AM30 MS15).
    else if (isAgentMessage(next.message.original_kind)) await tx`update message_waits set state = 'taken' where message = ${next.message.id} and state = 'waiting'`;
    return { message: { ...next.message, text: now.text }, files };
  });
}

async function turn(deps: TurnLoopDeps, chat: ChatRow, next: { message: MessageRow; files: FileRow[] }, chosen: Admitted, stop: AbortController, job: number, kept: boolean, fileWaitMs: number): Promise<Outcome> {
  const { sql, clock } = deps;
  const settings = readSettings(deps.turn.home.settings);
  const { message } = next;
  // The original card keeps showing progress and taking Stop during automatic recovery (PC02 PC30).
  const card = message.carried && message.carry_of ? message.carry_of : message.id;
  const { preset, model, id: presetId } = chosen;
  let turnDir: string | null = null;
  // The folder whose Core server tells the turn's writes, read as the turn runs: a session ended before the turn's end
  // is gone from the sessions by then (SZ17).
  let told: string | null = null;
  let record: number | null = null;
  let more: ReturnType<typeof meanwhile> | null = null;
  try {
    const taken = await take(deps, chat, next);
    if (!taken) return "none";
    next = taken;
    // A chat switched to Per message ends the agent it kept running before its first message per message starts (SL06).
    if (!kept && deps.sessions?.get(Number(chat.id))) await deps.sessions.close(Number(chat.id));
    void deps.apps[chat.platform]?.typing(chat.place);
    // A person's message gets its card as the turn starts, before the engine says anything (PC03).
    if (message.kind === "person") await openCard(sql, chat.id, message.id, clock.now());
    deps.running?.set(Number(card), stop);
    const fresh = !chat.session || chat.session_preset !== presetId;
    // Stop, an archive, a delete and shutdown end the turn's own engine and the image reader's alike (CH17 CH23 PC30).
    // A kept-running turn ends with its session, which the runtime's stop ends: that is the Hub's stop of the turn (EN33).
    const ending = kept ? AbortSignal.any([...(deps.ending ? [deps.ending] : []), deps.sessions!.closing]) : deps.ending;
    const signal = ending ? AbortSignal.any([stop.signal, ending]) : stop.signal;
    let built: Awaited<ReturnType<typeof promptFor>>;
    try { built = await promptFor(deps, chat, next, preset, model, fresh, settings.settings, signal, job); } catch (e) {
      if (e instanceof ReaderHeld) {
        await sql.begin(async (tx) => {
          await tx`update messages set taken = false where id = ${message.id} and outcome is null`;
          if (e.effort) {
            // Held on the reader's setup: nothing runs, so the card has no Stop, and the Board names the fix (EN25 MS25).
            await tx`update messages set held = 'setup' where id = ${message.id} and outcome is null`;
            await tx`update cards set started_at = null where message = ${message.id}`;
            await raiseIn(tx, deps.machine, { kind: "effort-refused", subject: readerSubject(chat.id), what: { key: "effortWarning", slots: { preset: e.effort.preset, cause: e.effort.cause } }, todo: { key: "effortChange" }, facts: [] }, clock.now());
          } else if (!(await tx`select 1 from posts where message = ${message.id} and kind = 'readerWaiting'`).length)
            await storeLine(tx, deps.apps[chat.platform], chat, "readerWaiting", {}, clock.now(), message.id);
        });
        return "waits";
      }
      if (!(e instanceof NotRead)) throw e;
      return await noAnswer(deps, chat, message.id, e.reason);
    }
    // Preparing the prompt may run an image reader on this same credential. Only the engine
    // about to start claims a due retry; preparation must not reserve it away from the reader.
    if (!(await admit({ sql, clock, machine: deps.machine, home: deps.turn.home }, chosen, message.original_kind ?? message.kind))) {
      await sql`update messages set taken = false where id = ${message.id} and outcome is null`;
      return "waits";
    }
    // A due retry can be claimed by another chat during preparation. Keep the prior hold until
    // admission succeeds, so an already acknowledged message that loses that race stays eligible (MS25).
    await sql`update messages set held = null where id = ${message.id}`;
    const { prompt, handover } = built;
    // The vault's last commit before the turn, so a turn that committed to it syncs it at once (SY22). Read before the
    // record opens: a read that fails is no failed write of a turn its engine has, so a kept-running session goes on.
    const before = await headsOf(deps.turn.home, deps.turn.programs, Number(chat.person), signal, clock);
    if (signal.aborted) return await noAnswer(deps, chat, message.id, null);
    const writes = { ...deps.turn, bun: deps.turn.hub.bun, machine: deps.machine };
    // Finalise earlier kept turns before this turn's before-check (SZ17 X32).
    if (kept) {
      told = deps.sessions!.folderOf(Number(chat.id)) ?? sessionFolderOf(deps.turn.work, Number(chat.id), { session: fresh ? null : chat.session, ...(fresh ? {} : await madeIn(sql, chat)) });
      await settleLeft(writes, { person: Number(chat.person), chat: Number(chat.id), folder: told, signal });
    }
    // Record the before-check before starting the engine (CT04 CT09 X32).
    record = await openRecord(sql, { owner: "message", message: message.id, chat: chat.id, job, machine: deps.machine, at: clock.now(), preset, presetId, model, startPrint: built.print, checked: await checkBefore(writes, Number(chat.person), signal) });
    const vault = vaultPath(deps.turn.home, Number(chat.person));
    // Ack on the first event; start on text, a tool or a nonempty answer. An empty end proves neither (MS04).
    let stamps: Promise<unknown> = Promise.resolve();
    let acked = false;
    let started = false;
    // The time is read when the event comes; the store writes it in order after the one before.
    const write = (which: Stamp) => { const at = clock.now(); stamps = stamps.then(() => stamp(sql, message.id, which, at)); };
    // A question the agent asks is for the person whose message this is; background work has none (AP04).
    const who = askerOf(message);
    const asker = who === null ? {} : { asker: who };
    // Whether a Core tool call of the turn named the shared zone, so an answer from shared notes that may be old says so (SY20).
    const zone = sharedFolder(deps.turn.home, vault);
    let usedShared = false;
    // Only the person's own message lets their next one in, one carried on after a cut included: a turn on anything
    // else has no asker, so it could not act for them (AP04 X43).
    if (wrote(message) || (message.kind === "carry-on" && message.original_kind === "person")) more = meanwhile(deps, chat, message, fileWaitMs, (next) => promptFor(deps, chat, next, preset, model, false, settings.settings, signal, job, true));
    const input = { preset, model, prompt, ...(more ? { adds: more.open } : {}), person: String(chat.person), vault, session: fresh ? null : chat.session, ...(chat.session_login ? { sessionLogin: chat.session_login } : {}), ...(fresh ? {} : await madeIn(sql, chat)), chat: chat.id, message: Number(message.id), record, job, ...(chosen.login ? { login: chosen.login } : {}), signal, ...asker };
    const forCard = cardTexts();
    const onEvent = (e: TurnEvent) => {
      // Every step the engine takes goes onto the card, in order; only a tool or a text is a step on it (PC04).
      if (message.kind === "person" || (message.carried && message.original_kind === "person")) { const at = clock.now(), step = forCard(e); stamps = stamps.then(() => cardEvent(sql, card, step, at)); }
      if (zone && e.kind === "tool" && /imprnt/.test(e.name) && namesZone(e.input, zone)) usedShared = true;
      const step = e.kind === "text" || e.kind === "tool" || (e.kind === "end" && e.ok && !!e.text?.trim());
      if (e.kind === "end" && !step) return;
      if (e.kind === "took") { const at = clock.now(); stamps = stamps.then(() => more?.took(e.message, at)); return; }
      // Late files and words, and a replied-to file, are the agent's once its engine has taken the prompt (VN34 MS31).
      // From here on it is this turn's, whatever earlier turn had read it and ended without an answer (MS34).
      if (!acked) {
        acked = true;
        write("acked");
        stamps = stamps.then(() => handOver(sql, message.id, handover)).then(() => sql`update messages set went_with = null where id = ${message.id} and went_with is not null`);
      }
      if (!started && step) { started = true; write("started"); }
    };
    const result = kept ? await runSessionTurn(deps.turn, deps.sessions!, input, SESSIONS[preset.engine], onEvent)
      : await runOnce(deps.turn, input, SESSIONS[preset.engine], onEvent, (dir) => { turnDir = dir; });
    await more?.over();
    await stamps;
    await afterTurnSync({ sql, clock, signal, machine: deps.machine, programs: deps.turn.programs, home: deps.turn.home }, chat.person, before);
    // A refused login, a used-up plan, no credit or a failing provider holds the message: it waits, its card says why,
    // and it is answered once the cause is gone (MS25). Only before any tool action: one refused after work is a cut-off
    // turn, whose original is never given to the engine again (CT03 CT09).
    const effort = await refusedEffort(sql, preset, model, deps.machine);
    if (effort) await raiseIn(sql, deps.machine, { kind: "effort-refused", subject: String(chat.id), what: { key: "effortWarning", slots: { preset: presetName(preset), cause: effort } }, todo: { key: "effortChange" }, facts: [] }, clock.now());
    const held = effort ? "setup" : await afterTurn({ sql, clock, machine: deps.machine, home: deps.turn.home }, chosen, result);
    if (held && !result.tools.length) {
      // Held, which is no cut: its record ends with the hold, in its transaction (CT01).
      await sql.begin(async (tx) => {
        await tx`update messages set held = ${held} where id = ${message.id}`;
        await tx`update cards set started_at = null where message = ${message.id}`;
        await tx`update turn_records set ended = 'held', decided = 'held' where id = ${record} and decided is null`;
      });
      return "waits";
    }
    // Its end is written into its record once, with its cause; a turn that ended with no answer is a cut-off turn's,
    // and what follows it is decided from the record as written (CT01 to CT18).
    const cut = await cutOff({ sql, clock, machine: deps.machine, apps: deps.apps, settingsFile: deps.turn.home.settings, boot: deps.turn.boot ?? bootId, ending, work: deps.turn.work }, chat, record, result);
    if (cut) return cut;
    // A tool the turn could not use gets its fresh link now, which its answer carries (LG42).
    await askLinks({ sql, clock, home: deps.turn.home, machine: deps.machine }, message.id);
    // Settled within the job, so a change asked meanwhile applies after this answer and before the next turn (EN15).
    const outcome = await settle(deps, chat, message.id, preset, presetId, result, record);
    if (outcome === "answered") await sql`update chats set tools_known = ${JSON.stringify(built.tools)}::text::jsonb where id = ${chat.id}`;
    if (outcome === "answered" && usedShared) await sharedMayBeOld(deps, chat, message.id);
    return outcome;
  } catch (e) {
    // A kept-running turn whose writes failed once its engine had the message ends its session first: its record then
    // goes to recovery with its process group gone, so the chat is never held for a turn that is over (CT17).
    if (kept && record !== null) await deps.sessions!.end(Number(chat.id), "hub").catch(() => {});
    throw e;
  } finally {
    await more?.over().catch(() => {});
    // Finalise this turn's writes before the next kept turn (SZ17 X32).
    const folder = kept ? told : turnDir;
    // Writes not ended keep their record and folder, ended before the session's next turn or by the record's recovery;
    // a Stop ends the turn, never its writes' end (X32).
    let taken = true;
    if (folder && record !== null) taken = await endWrites({ ...deps.turn, bun: deps.turn.hub.bun, machine: deps.machine }, { person: Number(chat.person), chat: Number(chat.id), folder, record, signal: deps.ending });
    if (record !== null) recordLeft(record);
    deps.running?.delete(Number(card));
    // The turn's own folder goes with the turn, however it ends: what it made that counts is in the answer and the vault.
    if (turnDir && (taken || folder !== turnDir) && linkFree(dirname(deps.turn.work), turnDir) !== "refused") rmSync(turnDir, { recursive: true, force: true });
  }
}

/** Whether a person wrote a message in the chat app: one a plugin put in the chat as theirs has no number of the platform's (PG10). */
const wrote = (m: Pick<MessageRow, "kind" | "platform_id">): boolean => m.kind === "person" && /^\d+$/.test(m.platform_id);

/**
 * What a person writes while the agent works on their message goes into that turn, in the order it came, as soon as its
 * files and words are there (MS34). It is in the turn only once the engine says it read it: until then, and after a
 * turn that ended without an answer, it is the chat's next message as if nothing had been handed over.
 */
function meanwhile(deps: TurnLoopDeps, chat: ChatRow, message: MessageRow, fileWaitMs: number, prompt: (next: { message: MessageRow; files: FileRow[] }) => ReturnType<typeof promptFor>): { open(add: Add): void; took(id: number, at: Date): Promise<void>; over(): Promise<void> } {
  const { sql, clock } = deps;
  const given = new Map<number, Handover | null>([[Number(message.id), null]]);
  let looking: Promise<void> | null = null;
  let stop = () => {};
  const look = async (add: Add) => {
    const next = await nextMessage(deps, chat, fileWaitMs, [...given.keys()]);
    if (!next || !wrote(next.message) || next.message.held || Number(next.message.person) !== Number(message.person)) return;
    // A pause, a compact or another setup asked meanwhile goes before it, as it would between two turns (EN15 CH44 CH49).
    const [now] = await sql`select * from chats where id = ${chat.id} and state = 'open' and gone_at is null and not paused and not changing`;
    if (!now || !sameSetup(now, chat)) return;
    const taken = await take(deps, chat, next);
    if (!taken) return;
    const built = await prompt(taken);
    if (add(Number(next.message.id), built.prompt)) given.set(Number(next.message.id), built.handover);
  };
  return {
    open(add: Add) {
      stop = clock.every(1000, () => {
        // One that cannot be prepared beside the running engine waits for its own turn, which says why if it fails there
        // too, and those after it wait behind it.
        looking ??= look(add).then(() => { looking = null; }, () => stop());
      });
    },
    async took(id: number, at: Date) {
      await sql.begin(async (tx) => {
        await tx`update messages set went_with = ${message.id}, acked_at = coalesce(acked_at, ${at}), started_at = coalesce(started_at, ${at}) where id = ${id}`;
        await tx`insert into cards (message, chat) values (${id}, ${chat.id}) on conflict (message) do nothing`;
      });
      await handOver(sql, id, given.get(id)!);
    },
    /** No further message goes in; resolves once the last look is over. */
    async over() { stop(); await looking; },
  };
}

/**
 * Whether a Core call names the zone: a vault path at a word boundary, or a note ID at the start of a string.
 * A bare folder name elsewhere is an ordinary word.
 */
export function namesZone(input: unknown, zone: string): boolean {
  const strings = (v: unknown): string[] => typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];
  const id = zone.replace(/^wiki\//, "");
  const folder = new RegExp(`(?<![\\p{L}\\p{N}_-])${zone.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, "u");
  return strings(input).some((s) => folder.test(s) || s === id || s.startsWith(`${id}/`));
}

/** The line after an answer that used shared notes while their sync is stopped on this machine, with when they last synced (SY20). */
async function sharedMayBeOld(deps: TurnLoopDeps, chat: ChatRow, message: number): Promise<void> {
  const stale = await zoneStale(deps.sql, deps.machine, chat.person);
  if (!stale) return;
  const zone = readSettings(deps.turn.home.settings).settings.timeZone;
  const machine = (await deps.sql`select name from machines where machine = ${deps.machine}` as { name: string }[])[0]?.name ?? deps.machine;
  const time = stale.last ? shownTime(stale.last, zone) : line("syncNever");
  await storeLine(deps.sql, deps.apps[chat.platform], chat, "lineSharedStale", { machine, time }, deps.clock.now(), message);
}

/**
 * Every answer, recovered ones too, is stored with its parts and its record's decision in one transaction (CT01 EN28).
 */
export async function settle(deps: Pick<TurnLoopDeps, "sql" | "clock" | "apps">, chat: ChatRow, message: number, preset: Preset, presetId: string, r: TurnResult, record: number | null = null): Promise<"answered" | "refused" | "failed" | "stopped"> {
  const { sql, clock } = deps;
  const app = deps.apps[chat.platform];
  const at = clock.now();
  // The conversation's size is the context its engine reported for this turn, however it ended; none clears it, so the
  // stored text counts (CH45 CH49).
  await sql`update chats set size = ${r.context} where id = ${chat.id}`;
  const decided = (tx: SQL, what: string) => tx`update turn_records set decided = ${what} where id = ${record} and decided is null`;
  // A turn stopped on request ends there, with its card; what follows it is the cut-off turn's (PC30). The record is
  // decided in the same transaction as the message's outcome.
  if (r.ended === "stopped") return await noAnswer(deps, chat, message, null, record);
  if (r.ended !== "answered") return await noAnswer(deps, chat, message, r.reason ?? line("turnClosed"), record);
  // An answer from another model than the setup's is never posted (EN28).
  if (!r.reported || !sameModel(r.model, r.reported)) {
    await sql.begin(async (tx) => {
      await decided(tx, "refused");
      await tx`update messages set outcome = 'other-model' where id = ${message}`;
      await storeLine(tx, app, chat, r.reported ? "lineOtherModel" : "lineModelUnverified", { reported: r.reported ?? "", model: r.model }, at, message);
    });
    return "refused";
  }
  const kind = (await sql`select coalesce(o.kind, m.kind) as kind from messages m left join messages o on o.id = m.carry_of where m.id = ${message}` as { kind: string }[])[0]?.kind;
  await sql.begin(async (tx) => {
    if (r.reported) await newVersion(tx, preset, presetId, r.model, r.reported, at);
    const said = r.text.trim();
    // An answer that is only the quiet word posts nothing beside a preview, or beside work on a chat this message asked
    // the Hub for: the preview, or the Hub's own line about how it ended, is the reply (CH03 CH64).
    const quiet = said === QUIET && (await tx`select 1 from questions q join messages m on m.id = ${message} where q.chat = ${chat.id}
                                              and q.kind in ('new-chat', 'delete', 'setup-change') and (q.state = 'open' or q.asked_at >= m.received_at)
                                              union all select 1 from requests r join messages m on m.id = ${message} where r.from_chat = ${chat.id} and r.asked_at >= m.received_at limit 1`).length > 0;
    const text = said === QUIET ? "" : said;
    await tx`update messages set answer = ${text} where id = ${message}`;
    // Answered follows started: a run with no real step stamps nothing, and its answer still goes out (MS04 MS19).
    await tx`update messages set answered_at = ${at} where id = ${message} and answered_at is null and started_at is not null`;
    // What the turn read meanwhile has this answer too (MS34).
    await tx`update messages set answer = '', answered_at = ${at} where went_with = ${message} and answer is null and outcome is null`;
    // An empty answer becomes a line that says so (MS19); a turn on another chat's message that writes nothing in its chat
    // leaves the message itself showing there, and nothing more (AM27).
    if (text) await storeAnswer(tx, chat, message, text, app?.limit ?? 2000, at, "answer", true);
    else if (quiet) await tx`update messages set delivered_at = ${at} where (id = ${message} or went_with = ${message}) and answered_at is not null and delivered_at is null`;
    else if (kind === "worker") await unanswered(tx, app, chat, message, line("cardEmptyAnswer"), at);
    else if (!isAgentMessage(kind)) await tx`insert into posts (chat, message, kind, text, stored_at, next_try_at)
                  values (${chat.id}, ${message}, 'answer', ${app ? app.hubLine(line("lineEmptyAnswer")) : line("lineEmptyAnswer")}, ${at}, ${at})`;
    // The files the agent sent with Send a file go out after the answer's words, as parts of it (VN26).
    await storeUploads(tx, chat, message, app, at);
    // A fresh login link for each tool the turn could not use goes with the answer, as part of it (LG42).
    await storeAskLinks(tx, app, chat, message, at);
    // A new conversation keeps the folder it was made in, by its name, where a kept-running session resumes it (SL07).
    // A fresh turn's start text goes with its conversation (PL22).
    if (r.session) await tx`update chats set session = ${r.session}, session_preset = ${presetId}, start_print = coalesce((select start_print from turn_records where id = ${record}), start_print) where id = ${chat.id}`;
    // What an answer of this kind settles commits with it, as a council's one answer closing it (CO29).
    if (kind && text) await ANSWERED.get(kind)?.(tx, message, text, at);
    await decided(tx, "answered");
  });
  return "answered";
}

/** What an answer to a message of a kind settles, in the answer's own transaction: the councils register theirs (CO29). */
const ANSWERED = new Map<string, (tx: SQL, message: number, text: string, at: Date) => Promise<void>>();
export const onAnswered = (kind: string, fn: (tx: SQL, message: number, text: string, at: Date) => Promise<void>): void => { ANSWERED.set(kind, fn); };

/** The line in a missing answer's place: a worker's report names its worker, since the person sent no message it could be about (WK38). */
async function unanswered(tx: SQL, app: ChatApp | undefined, chat: ChatRow, message: number, reason: string, at: Date): Promise<void> {
  const worker = (await tx`select w.name from messages m left join messages o on o.id = m.carry_of join workers w on 'worker-' || w.id = coalesce(o.platform_id, m.platform_id)
                           where m.id = ${message} and coalesce(o.kind, m.kind) = 'worker'` as { name: string }[])[0];
  if (worker) await storeLine(tx, app, chat, "workerNoAnswer", { name: worker.name, reason }, at, message);
  else await storeLine(tx, app, chat, "lineNoAnswer", { reason }, at, message);
}

/**
 * A message that got no answer: a turn stopped on request (reason null) ends there, with its card, and what follows it
 * is the cut-off turn's (PC30); any other gets one line with why.
 */
async function noAnswer(deps: Pick<TurnLoopDeps, "sql" | "clock" | "apps">, chat: ChatRow, message: number, reason: string | null, record: number | null = null): Promise<"stopped" | "failed"> {
  // A turn's record, when it has one, is decided in the same transaction as what its end leaves (CT01).
  const decided = (tx: SQL, what: string) => tx`update turn_records set decided = ${what} where id = ${record} and decided is null`;
  if (reason === null) {
    await deps.sql.begin(async (tx) => {
      await tx`update messages set outcome = 'stopped' where id = ${message}`;
      await decided(tx, "stopped");
    });
    return "stopped";
  }
  await deps.sql.begin(async (tx) => {
    await tx`update messages set outcome = 'failed' where id = ${message}`;
    await unanswered(tx, deps.apps[chat.platform], chat, message, reason, deps.clock.now());
    await storeAskLinks(tx, deps.apps[chat.platform], chat, message, deps.clock.now());
    await decided(tx, "failed");
  });
  return "failed";
}

/**
 * Whether the model an engine reports is the one asked for. A short name such as "opus" covers every version of that
 * model, so "claude-opus-4-5-20251101" is opus; a dated or provider-named form of the asked name is the same model too.
 */
export function sameModel(asked: string, reported: string): boolean {
  const a = asked.toLowerCase().split("/").at(-1)!;
  const r = reported.toLowerCase().split("/").at(-1)!;
  if (r === a || new RegExp(`^${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[-@](?:\\d{8}|\\d{4}-\\d{2}-\\d{2})$`).test(r)) return true;
  return !/\d/.test(a) && r.split(/[^a-z0-9.]+/).includes(a);
}

/** One Board line when chats on a preset first run on a newer version of its model; the first one seen is no news (EN28). */
async function newVersion(tx: SQL, preset: Preset, presetId: string, model: string, reported: string, at: Date): Promise<void> {
  const known = await tx`select model from models_seen where preset_id = ${presetId}` as { model: string }[];
  if (known.some((k) => k.model === reported)) return;
  await tx`insert into models_seen (preset_id, model) values (${presetId}, ${reported}) on conflict do nothing`;
  if (known.length) await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "modelNewVersion", slots: { preset: presetName(preset), model, version: reported } }})`;
}

/** Who wrote a message, as the agent reads it: background work has no person. */
const senderOf = (sender: string | null): string => sender ?? line("agentYou");

/** What a turn hands the agent only once its engine takes the prompt: late files, a replied-to file, late words, what a plugin brought (VN34 MS30 MS31 PG10). */
interface Handover { files: number[]; words: number[]; brought: ((sql: SQL) => Promise<void>)[] }

/** The Hub's question or post a message replies to, and the plugin it is of. */
async function repliedPost(sql: SQL, chat: number, platformId: string): Promise<(RepliedTo & { plugin: string | null }) | null> {
  const [q] = await sql`select id, plugin from questions where chat = ${chat} and platform_id = ${platformId}` as { id: number; plugin: string | null }[];
  if (q) return { question: Number(q.id), post: null, plugin: q.plugin };
  const [p] = await sql`select id, plugin from posts where chat = ${chat} and platform_id = ${platformId}` as { id: number; plugin: string | null }[];
  return p ? { question: null, post: Number(p.id), plugin: p.plugin } : null;
}

/** Written as the engine takes the prompt; a turn that ends before leaves them for the person's next message. */
async function handOver(sql: SQL, message: number, h: Handover): Promise<void> {
  if (h.files.length) await sql`update files set went_with = ${message} where id in ${sql(h.files)} and went_with is null`;
  for (const taken of h.brought) await taken(sql);
  if (h.words.length) await sql`update voices set went_with = ${message} where file in ${sql(h.words)} and went_with is null`;
}

/**
 * A photo the image reader could not read, or a stored file refused as behind a link (`reason`), or a turn stopped while
 * the reader read (null): the turn ends without its engine (VN20 VN31 VN32).
 */
class ReaderHeld { constructor(readonly effort: { preset: string; cause: Line } | null) {} }
class NotRead { constructor(readonly reason: string | null) {} }

/** What describing a file needs: the turn's chat and message, the image reader its model needs, and its stop. */
interface Reading { deps: TurnLoopDeps; chat: ChatRow; message: number; reader: Preset | Line | null; signal: AbortSignal; job: number; kind: string; /** Its engine runs meanwhile, on the same job. */ during: boolean }

/**
 * What the agent reads for one message: its real setup (EN16), a fresh session's history first (MS11 MS12), the message
 * a reply answers with its files (MS31), files that came late (MS30), then the message and its files. One handed to a
 * running turn (`during`) goes without what that turn has read already.
 */
async function promptFor(deps: TurnLoopDeps, chat: ChatRow, next: { message: MessageRow; files: FileRow[] }, preset: Preset, model: string, fresh: boolean, s: ReturnType<typeof readSettings>["settings"], signal: AbortSignal, job: number, during = false) {
  const { sql } = deps;
  const zone = s.timeZone;
  const { message, files } = next;
  const handover: Handover = { files: [], words: [], brought: [] };
  // A photo for a model that cannot see images is read by the image reader (VN20).
  const r: Reading = { deps, chat, message: message.id, reader: seesImages(preset) ? null : await photoReader(deps.turn, chat, s, message.original_kind ?? message.kind), signal, job, kind: message.original_kind ?? message.kind, during };
  // A fresh session holds nothing yet; the one before it may have held words from outside (ML41).
  if (fresh) await sql`update chats set holds_outside = false where id = ${chat.id}`;
  const out: string[] = during ? [] : [line("agentSetup", { engine: line(ENGINE_NAMES[preset.engine]), model, effort: preset.effort })];
  // The Hub's own files are not the chat's to investigate (CH62).
  // A code block copies in one tap, without the comments around it (MS28).
  if (fresh) out.push(line("agentHubNotYours"), line("agentTextToSend"));
  // Claude Code resumes a conversation with the tools it began with; the other engines ask for them at each start.
  // The tools ask the chats' questions, which are loaded beside this file, so they are read when they are needed.
  const tools = (await import("../mcp/server.ts")).toolNews(deps.turn.home, chat.tools_known ?? null);
  if (!fresh && !during && preset.engine === "claude-code") out.push(...tools.lines);
  // A message the cut-off turn had read stands in the conversation beside that turn's work, which the agent would go on
  // with, whatever Stop or the open question about it says (MS34 CT09).
  const [cut] = message.went_with ? await sql`select broke from turn_records where message = ${message.went_with} and decided = 'asked' order by id desc limit 1` as { broke: LineKey }[] : [];
  if (cut) out.push(line("agentNotCarriedOn", { broke: line(cut.broke) }));
  // The person's instructions on here and skills, after the Vault Brief (PL09 PL25).
  const start = fresh ? startText(deps.turn.home, chat.person, chat.id) : null;
  if (start) out.push(...start.lines);
  if (fresh) out.push(...await freshStart(deps, chat, message.id, zone, s, roomOf(preset)));
  const to = message.reply_to ? await repliedPost(sql, chat.id, message.reply_to) : null;
  const brought = message.kind === "person" ? await broughtTo({ sql, clock: deps.clock, zone, settingsFile: deps.turn.home.settings, log: deps.log }, chat, message, to, signal) : null;
  if (brought) handover.brought.push(...brought.taken);
  if (message.reply_to) {
    const replied = await sql`select m.*, p.name as sender from messages m left join people p on p.id = m.person
                              where m.chat = ${chat.id} and m.platform_id = ${message.reply_to}` as MessageRow[];
    const o = replied[0];
    // A withdrawn original never reaches the agent, neither its words nor its files (MS32).
    if (o && o.outcome !== "withdrawn") {
      if (to?.plugin) { if (!brought?.answers) { out.push(line("agentPluginReply"), marked(o.text)); await holdsOutside(sql, Number(chat.id)); } }
      else out.push(line("agentReply", { sender: senderOf(o.sender), time: shownTime(new Date(o.sent_at ?? o.received_at), zone), text: o.text }));
      for (const f of await sql`select * from files where message = ${o.id} order by id` as FileRow[]) {
        const read = await fileLines(r, f);
        out.push(...read.lines);
        // A file kept only for this reply counts as read from the reply's answer (VN33).
        if (o.kind === "replied" && read.given) handover.files.push(Number(f.id));
      }
    } else if (!o) {
      // What was said with a button under one of its messages came with no copy of that message.
      const posted = await sql`select * from posts where chat = ${chat.id} and platform_id = ${message.reply_to} and kind != 'secretShown'` as { text: string; delivered_at: Date }[];
      if (posted[0] && to?.plugin) { if (!brought?.answers) { out.push(line("agentPluginReply"), marked(posted[0].text)); await holdsOutside(sql, Number(chat.id)); } }
      else if (posted[0]) out.push(line("agentReply", { sender: line("agentYou"), time: shownTime(new Date(posted[0].delivered_at), zone), text: posted[0].text }));
    }
  }
  // A file that came after its message went on goes with the next message of the person whose message went without
  // it, in that chat, never with another person's (MS30); never one of a withdrawn message, its own or the one that
  // went without it (MS32). Once a turn has taken it, it stays that message's, so a retry after a refused attempt
  // brings it again (MS25).
  if (message.kind === "person") {
    // On an added machine a late file goes once its copy is there (IH10).
    const here = joinedTo(deps.turn.home) !== null;
    const late = await sql`select f.* from files f join messages w on w.id = f.missed_by join messages o on o.id = f.message
                           where w.chat = ${chat.id} and w.person = ${message.person} and w.id <> ${message.id}
                             and f.path is not null and (not ${here} or f.copy_path is not null) and (f.went_with is null or f.went_with = ${message.id})
                             and w.outcome is distinct from 'withdrawn' and o.outcome is distinct from 'withdrawn' order by f.id` as FileRow[];
    for (const f of late) {
      const read = await fileLines(r, f, true);
      out.push(...read.lines);
      if (read.given) handover.files.push(Number(f.id));
    }
    // A voice note's words that were ready after its message went on come with this one (VN34).
    const words = await lateWords(sql, chat.id, message.person, message.id, (at) => shownTime(at, zone));
    out.push(...words.lines);
    handover.words.push(...words.files);
  }
  if (brought) out.push(...brought.lines);
  // The starting brief is labelled as such: what the chat is for, and no request of the person's (CH07 CH38).
  const brief = message.kind === "brief" || message.original_kind === "brief";
  // A worker's report is labelled as its worker's, never the person's words (WK09 WK10 WK13).
  const worker = message.kind === "worker" || message.original_kind === "worker"
    ? (await sql`select w.name from workers w join messages m on m.platform_id = 'worker-' || w.id where m.id = ${message.carry_of ?? message.id}` as { name: string }[])[0]?.name ?? ""
    : null;
  // Another chat's agent's message comes under a header naming its sender, never as the person's words (AM07 AM08 AM09).
  const agent = isAgentMessage(message.original_kind ?? message.kind)
    ? (await sql`select m.from_name, m.from_person_name, p.name as owner from messages m join chats c on c.id = m.chat join people p on p.id = c.person
                 where m.id = ${message.carry_of ?? message.id}` as { from_name: string | null; from_person_name: string | null; owner: string }[])[0] ?? null
    : null;
  // A council's news comes under its own header: its seats' answers, never the person's words (CO28 CO30).
  const council = message.kind === "council" || message.original_kind === "council"
    ? (await sql`select k.label from councils k join messages m on m.council = k.id where m.id = ${message.carry_of ?? message.id}` as { label: string }[])[0]?.label ?? ""
    : null;
  // A chat that holds words from outside may have passed some of it on (ML41).
  if (agent) await sql`update chats set holds_outside = true where id = ${chat.id} and exists (select 1 from messages m join chats f on f.id = m.from_chat where m.id = ${message.carry_of ?? message.id} and f.holds_outside)`;
  if (agent) out.push(...agentReads(agent, agent.owner, message.text, isAgentMessage(message.kind)));
  else if (council !== null) out.push(line("agentCouncilNews", { label: council }), message.text);
  else {
    out.push(worker !== null ? line("agentWorkerReport", { name: worker }) : brief ? line("agentBrief", { sender: senderOf(message.sender) }) : line("agentNew", { sender: senderOf(message.sender) }));
    let text = message.text;
    const channel = /<#(\d+)>/g;
    const ids = chat.platform === "discord" && r.kind === "person" ? [...text.matchAll(channel)].map(m => m[1]!) : [];
    if (ids.length) {
      const rooms = await sql`select place, name from chats where platform = 'discord' and person = ${chat.person} and place in ${sql(ids)}` as { place: string; name: string }[];
      const names = new Map(rooms.map(c => [c.place, `#${c.name}`]));
      text = text.replace(channel, (mention, id) => names.get(id) ?? mention);
    }
    if (text) out.push(text);
  }
  const parts: { lines: string[]; name: string; whole: string[] }[] = [];
  for (const f of files) {
    const read = await fileLines(r, f);
    parts.push({ lines: read.lines, name: f.name, whole: f.whole && read.path ? wholeText(f.name, read.path) : [] });
  }
  const once = saidOnce(parts.map((p) => ({ name: p.name, text: p.whole[0] ?? "" })));
  for (const [i, p] of parts.entries()) out.push(...p.lines, ...(p.whole.length ? [once[i]!, ...p.whole.slice(1)] : []));
  return { prompt: out.join("\n"), handover, print: start ? start.print : null, tools: tools.now };
}

/**
 * The one way a message's own, late or replied-to file reaches the agent: its place, transcript or image description,
 * or its download status (VN02 VN20 MS30 VN17). `given` means the agent received it.
 */
async function fileLines(r: Reading, f: FileRow, late = false): Promise<{ lines: string[]; given: boolean; /** Where a file with nothing said about it here is. */ path?: string }> {
  const kind = line(AGENT_KINDS[f.kind]);
  const not = (l: string) => ({ lines: [l], given: false });
  if (f.too_big) return not(line("agentFileTooBig", { kind, name: f.name, platform: line(PLATFORM_NAMES[r.chat.platform]) }));
  if (!f.path) return not(line("agentFileMissing", { kind, name: f.name }));
  // Gone by the delete setting, with a voice note's words, or its copy on this machine gone by it (VN33 IH10).
  if (f.deleted_at || (f.copied_at && !f.copy_path)) return not(line("agentFileDeleted", { kind, name: f.name }));
  // Where the file is on the machine running the turn: an added machine's own copy, made as a job of this turn (IH10).
  const here = await fileHere({ home: r.deps.turn.home, sql: r.deps.sql, clock: r.deps.clock, machine: r.deps.machine }, r.chat.id, f, r.signal);
  if ("stopped" in here) throw new NotRead(null);
  if ("failed" in here) {
    // Not here within the File wait: the message goes on without it, and the copy follows with the next one (MS30).
    await goesWithout(r.deps, r.chat, r.message, [f], r.deps.clock.now());
    return not(line("agentFileMissing", { kind, name: f.name }));
  }
  const path = here.path;
  // Read, by the engine or the image reader, only where the Hub keeps it, with no link on the way (VN31 VN32).
  if (linkFree(r.deps.turn.home.root, path, "file") === "refused") throw new NotRead(line("causeReadBehindLink", { path }));
  const place = line(late ? "agentLateFile" : "agentFile", { kind, name: f.name, path });
  if (f.kind === "voice") return { lines: [place, ...await voiceLines(r.deps.sql, f.id, r.message)], given: true };
  if (f.kind !== "photo" || r.reader === null) return { lines: [place], given: true, path };
  return { lines: [place, line("agentImageSeen", { description: await described(r, r.reader, { ...f, path }) })], given: true };
}

/** A photo's description: the one stored, else what the reader says now, stored; a reader that cannot read fails the turn (VN20). */
async function described(r: Reading, reader: Preset | Line, f: FileRow): Promise<string> {
  if (f.description) return f.description;
  if (typeof reader === "string") throw new NotRead(reader);
  // The turn's job measures one engine, so no reader starts beside it.
  if (r.during) throw new NotRead(null);
  const d = await describePhoto(r.deps.turn, reader, r.chat, f.path!, r.signal, r.job, r.kind, r.message);
  if ("text" in d) await r.deps.sql`update files set description = ${d.text} where id = ${f.id}`;
  if ("held" in d) throw new ReaderHeld("effort" in d && d.effort ? { preset: presetName(reader), cause: d.effort } : null);
  if ("stopped" in d) throw new NotRead(null);
  if ("failed" in d) throw new NotRead(line("turnReaderFailed", { reason: d.failed }));
  return d.text;
}

/** What a fresh conversation of a chat reads first: its handover after a compact, then the talk since (MS11 CH46). */
export async function freshStart(deps: { sql: SQL; clock: Clock }, chat: ChatRow, before: number, zone: string, s: ReturnType<typeof readSettings>["settings"], room: number): Promise<string[]> {
  return [...(chat.handover ? [line("agentHandover"), chat.handover] : []), ...await history(deps, chat, before, zone, s, room)];
}

/**
 * Fresh history includes History hours and at least History messages, bounded by History size with newest winning.
 * Unanswered messages are marked; withdrawn, untaken agent and watcher messages are omitted (MS11 MS12 AM30).
 */
export async function history(deps: { sql: SQL; clock: Clock }, chat: ChatRow, before: number, zone: string, s: ReturnType<typeof readSettings>["settings"], room: number): Promise<Line[]> {
  // A carry-on that was answered stands for its original, at its own place and time, so its answer is there however
  // old the original is, and when it came after a compact that passed it while it waited: with the original's words,
  // never the carry-on's own (CT03 CT23). An original stands for itself only while no carry-on of it was answered.
  // A worker's report keeps its kind and its worker, a carried one's original too, so it is never read as the person's (WK13).
  const rows = await deps.sql`select m.*, p.name as sender, o.text as original_text, coalesce(o.sent_at, o.received_at) as original_at,
                                coalesce(o.kind, m.kind) as own_kind, coalesce(o.from_name, m.from_name) as from_name, coalesce(o.from_person_name, m.from_person_name) as from_person_name,
                                (select w.name from workers w where coalesce(o.kind, m.kind) = 'worker' and 'worker-' || w.id = coalesce(o.platform_id, m.platform_id)) as worker,
                                (select k.label from councils k where coalesce(o.kind, m.kind) = 'council' and k.id = coalesce(o.council, m.council)) as council
                              from messages m left join people p on p.id = m.person left join messages o on o.id = m.carry_of
                              where m.chat = ${chat.id} and m.moved_at is null and (m.id < ${before} or m.kind = 'carry-on') and m.kind not in ('watcher', 'replied')
                              and (m.kind <> 'carry-on' or m.answered_at is not null)
                              and not exists (select 1 from messages c where c.carry_of = m.id and c.answered_at is not null)
                              and (m.id > ${chat.compacted_to ?? 0} or (m.kind = 'carry-on' and m.answered_at > ${chat.compacted_at}))
                              and (m.outcome is null or m.outcome <> 'withdrawn') and reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id)) order by m.id desc` as (MessageRow & { outcome: string | null; original_text: string | null; original_at: Date | null; worker: string | null; council: string | null; own_kind: string })[];
  const since = deps.clock.now().getTime() - s.historyHours * 3_600_000;
  const budget = (room * s.historySize / 100) * CHARS_PER_TOKEN;
  const picked: { id: number; into: number | null; said: Line; answer: Line[] }[] = [];
  let size = 0;
  for (const [i, m] of rows.entries()) {
    const recent = new Date(m.received_at).getTime() >= since;
    const within = i < s.historyMessages;
    if (!recent && !within) break;
    // Another chat's message is named by its chat and its person, and read as that agent's text, a carried one too (AM22 AM09).
    const agent = isAgentMessage(m.own_kind);
    const sender = agent ? speakerOf({ from_name: m.from_name ?? null, from_person_name: m.from_person_name ?? null }) : senderOf(m.sender);
    const carried = m.kind === "carry-on";
    const time = shownTime(new Date(carried ? m.original_at ?? m.received_at : m.sent_at ?? m.received_at), zone);
    const words = carried ? m.original_text ?? "" : m.text;
    const text = agent ? agentText(words) : words;
    // A council's news is named, never quoted: its seats' answers stay out of the history, its reply is in it (CO30).
    const said = m.council !== null ? line("agentHistoryCouncil", { label: m.council, time })
      : m.worker !== null
      ? line(m.answered_at ? "agentHistoryWorker" : "agentHistoryWorkerUnanswered", { name: m.worker, time, text })
      : line(m.answered_at ? "agentHistoryMessage" : "agentHistoryUnanswered", { sender, time, text });
    const into = m.answered_at && m.went_with ? Number(m.went_with) : null;
    const answer = m.answered_at && into === null ? [line("agentHistoryAnswer", { time: shownTime(new Date(m.answered_at), zone), text: m.answer ?? "" })] : [];
    const cost = [said, ...answer].join("\n").length;
    if (!within && size + cost > budget) break;
    size += cost;
    picked.push({ id: Number(m.id), into, said, answer });
  }
  if (!picked.length) return [];
  picked.reverse();
  // A message read in an earlier one's turn stands before the one answer that covers both (MS34).
  const alone = picked.filter((e) => e.into === null || !picked.some((x) => x.id === e.into));
  return [line("agentHistory"), ...alone.flatMap((e) => [e.said, ...picked.filter((x) => x.into === e.id).map((x) => x.said), ...e.answer])];
}

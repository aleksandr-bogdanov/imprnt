import { machineShown } from "../sync/copies.ts";
import type { Machine } from "../prerequisites.ts";
import type { SQL } from "bun";
import { dirname } from "node:path";
import type { ChatApp, Platform } from "../chat/app.ts";
import { duration } from "../chat/cards.ts";
import { quoted } from "../chat/cutoff.ts";
import { onClosing } from "../chat/jobs.ts";
import { eraseSession } from "../chat/lifecycle.ts";
import { blocked, listed, send, storeLine, toGeneral, type ChatRow, type PostDeps } from "../chat/posts.ts";
import { ask, claim, QuestionRefused, registerKind, type Choice, type KindDeps, type QuestionRow } from "../chat/questions.ts";
import { helperSetup } from "../chat/setup.ts";
import { onAnswered } from "../chat/turns.ts";
import type { Clock } from "../clock.ts";
import { ENGINE_NAMES, presetFor, presetName, type Agents, type Engine, type SeatSetting } from "../engines/presets.ts";
import { homeAt, type Home } from "../home.ts";
import { fallbackOf, holdOf, providerName, withLogin } from "../logins/state.ts";
import { thisMachine } from "../machines/joined.ts";
import { chainStops } from "../messages/messages.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { raiseIn, settleWarnings } from "../store/store.ts";

/** How many seats of a person's own default setup sit when they name no council and set no Default seats (CO07). */
export const DEFAULT_SEATS = 3;
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { isEffortRefusal } from "../engines/efforts.ts";
import { chooseSetup, nameFor, SEATS, words, type Chosen, type WorkerRow } from "../workers/workers.ts";

// Councils (page 210): a chat puts one question to several seats and gives the person one answer. A seat is a worker of
// H9 marked as its council's (decision 1): it runs as a job of its chat through the gate, on its own setup and machine,
// and goes on with its own conversation round after round. Every decision about a council is one transaction in the
// store, which any machine can make: a start, a stop on the Board, a button, an archive (CO35 CO37 CO38). Its news
// reaches its chat as a message of its own kind, and the chat's reply to its last news is its one answer (CO28 CO29).

export interface CouncilRow {
  id: number; chat: number; asker: number | null; label: string; question: string; brief: string; revision: number; debate: boolean;
  state: "running" | "reading" | "waiting" | "stuck" | "done" | "stopped"; round: number; started_at: Date; checkpoint_at: Date; checkpoint_said: boolean;
  rounds_ok: number; ok_until: Date | null; agree: string | null; disputed: string | null; news: number | null; answer: string | null; done_at: Date | null;
  seats_gone_at: Date | null; stop_by: string | null; fallback_said: boolean; status_id: string | null;
  status_shown: string | null; status_state: string | null; status_at: Date | null; status_tries: number; status_next: Date | null; chain: number | null; hop: number; from_council: number | null;
}

/** The states a council runs in; done and stopped are over. */
export const LIVE = ["running", "reading", "waiting", "stuck"];

const councilOf = async (sql: SQL, id: number): Promise<CouncilRow | null> => (await sql`select * from councils where id = ${id}` as CouncilRow[])[0] ?? null;
const chatOf = async (sql: SQL, id: number): Promise<ChatRow | null> => (await sql`select * from chats where id = ${id}` as ChatRow[])[0] ?? null;
const seatsOf = async (sql: SQL, council: number): Promise<WorkerRow[]> => await sql`select * from workers where council = ${council} order by seat, id` as WorkerRow[];

// ---- Who sits (CO05 CO06 CO07 CO09 CO11) ----

/** A seat as the chat names it, every part optional. */
export interface SeatAsk { setup?: string; model?: string; machine?: string; angle?: string; brief?: string }

/** What a council starts with: its seats, each on a setup that can run now. */
export interface Plan { label: string; question: string; brief: string; debate: boolean; seats: (Chosen & { angle: string; brief: string })[] }

/** The angles of a default council's seats, one each, in order (CO07). */
const ANGLES: LineKey[] = ["councilAngle1", "councilAngle2", "councilAngle3", "councilAngle4", "councilAngle5", "councilAngle6", "councilAngle7", "councilAngle8",
  "councilAngle9", "councilAngle10", "councilAngle11", "councilAngle12"];

/** The seats the tool's arguments name, as plain words; anything else is no seat. */
export function seatAsks(v: unknown): SeatAsk[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  return v.map((x) => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    return { setup: words(o.setup), model: words(o.model), machine: words(o.machine), angle: words(o.angle), brief: words(o.brief) };
  });
}

/** A saved seat as the chat would name it: its setup by its ID, which `chooseSetup` takes as it takes words. */
const fromSaved = (x: SeatSetting): SeatAsk => ({ setup: x.setup, model: x.model, machine: x.machine, angle: x.angle });

/**
 * The seats of a council: the ones the chat named; else the named council the person asked for; else the person's own
 * default council; else Default seats of the person's own default setup, each with its own angle. The person is the one
 * who asks, in whoever's chat: never another person's setup, never a mix the Hub picks (CO07 CO09). At most Most seats
 * (CO11). A seat that cannot run now refuses the whole start, in words that say what can, and nothing is swapped (CO06).
 */
export async function planCouncil(sql: SQL, a: Agents, s: Settings, chat: ChatRow, asker: number, ask: { question: string; brief?: string; seats?: SeatAsk[] | null; council?: string; debate?: boolean }, here: string, now: Date): Promise<Plan | { refused: Line }> {
  const person = String(asker);
  const name = (await sql`select name from people where id = ${asker}` as { name: string }[])[0]?.name ?? person;
  const own = Object.hasOwn(a.people, person) ? a.people[person] : undefined;
  let wanted: SeatAsk[];
  let label = quoted(ask.question);
  if (ask.seats?.length) wanted = ask.seats;
  else if (ask.council) {
    const saved = Object.entries(own?.councils ?? {});
    const hit = saved.find(([n]) => n.trim().toLowerCase() === ask.council!.trim().toLowerCase());
    if (!hit) return { refused: saved.length ? line("mcpCouncilUnknownNamed", { person: name, name: ask.council, names: saved.map(([n]) => n).join(", ") }) : line("mcpCouncilNoNamed", { person: name, name: ask.council }) };
    label = hit[0];
    wanted = hit[1].map(fromSaved);
  } else if (own?.council?.length) wanted = own.council.map(fromSaved);
  else {
    if (!presetFor(a, person)) return { refused: line("mcpCouncilNoDefault", { person: name }) };
    wanted = Array.from({ length: own?.seats ?? DEFAULT_SEATS }, (_, i) => ({ angle: line(ANGLES[i % ANGLES.length]!) }));
  }
  if (wanted.length > s.mostSeats) return { refused: line("mcpCouncilTooMany", { most: s.mostSeats, count: wanted.length }) };
  const seats: Plan["seats"] = [];
  for (const [i, w] of wanted.entries()) {
    const c = await chooseSetup(sql, a, chat, { setup: w.setup, model: w.model, machine: w.machine }, here, now, asker);
    if ("refused" in c) return { refused: line("mcpCouncilSeatRefused", { seat: i + 1, reason: c.refused }) };
    seats.push({ ...c, angle: w.angle ?? "", brief: w.brief ?? "" });
  }
  return { label, question: ask.question, brief: ask.brief ?? "", debate: !!ask.debate, seats };
}

/**
 * Whether the exact seats a person approved still run now, under Most seats as it is now: an Approve pressed later starts
 * them as they were shown, or nothing, never a substitute (CO06 AP19).
 */
async function stillRuns(sql: SQL, a: Agents, s: Settings, chat: ChatRow, asker: number, plan: Plan, here: string, now: Date): Promise<boolean> {
  if (plan.seats.length > s.mostSeats) return false;
  for (const x of plan.seats) {
    const c = await chooseSetup(sql, a, chat, { setup: x.preset, model: x.model, machine: x.machine }, here, now, asker);
    if ("refused" in c || c.preset !== x.preset || c.model !== x.model || c.machine !== x.machine) return false;
  }
  return true;
}

/** The round-1 task of a seat: the question, the brief and its angle (CO12). */
function firstTask(question: string, brief: string, seat: { angle: string | null; seat_brief: string | null }, corrected = false): string {
  return [
    corrected ? line("agentSeatCorrected") : line("agentSeatQuestion"), question,
    ...(brief || seat.seat_brief ? [line("agentSeatBrief"), [brief, seat.seat_brief ?? ""].filter(Boolean).join("\n")] : []),
    ...(seat.angle ? [line("agentSeatAngle"), seat.angle] : []),
  ].join("\n");
}

/** A live council of the chat, if any: a chat runs one at a time. */
export const liveCouncil = async (sql: SQL, chat: number): Promise<CouncilRow | null> =>
  (await sql`select * from councils where chat = ${chat} and state in ${sql(LIVE)} order by id desc limit 1` as CouncilRow[])[0] ?? null;

/**
 * A council and its seats, in the caller's transaction, only while its chat is open, holding the chat's row, so a closing
 * chat that came first starts none; one at a time per chat; each seat a link of the chain its turn was in, as a worker
 * is, all counted as they are made or none (CO01 AM12 AM25). The asker is the person whose request started it, or who
 * pressed Approve (X43 CO03).
 */
export async function addCouncil(tx: SQL, chat: ChatRow, plan: Plan, asker: number | null, at: Date, link: { chain: number | null; hop: number }, s: Settings, from: number | null = null): Promise<{ id: number } | { refused: Line } | null> {
  if (!(await tx`select 1 from chats where id = ${chat.id} and state = 'open' for update`).length) return null;
  const live = await liveCouncil(tx, chat.id);
  if (live) return { refused: line("mcpCouncilBusy", { label: live.label }) };
  const stops = await chainStops(tx, link, s, true, plan.seats.length);
  if (stops) return { refused: stops };
  const [k] = await tx`insert into councils (chat, asker, label, question, brief, debate, started_at, checkpoint_at, chain, hop, from_council)
                       values (${chat.id}, ${asker}, ${plan.label}, ${plan.question}, ${plan.brief}, ${plan.debate}, ${at}, ${new Date(at.getTime() + s.checkpoint * 60_000)},
                               ${link.chain}, ${link.hop}, ${from}) returning id` as { id: number }[];
  for (const [i, seat] of plan.seats.entries()) {
    const name = await nameFor(tx, chat.name);
    await tx`insert into workers (chat, name, task, preset, model, effort, machine, asker, asked_at, chain, hop, council, seat, angle, seat_brief, seat_round, seat_revision)
             values (${chat.id}, ${name}, ${firstTask(plan.question, plan.brief, { angle: seat.angle, seat_brief: seat.brief })}, ${seat.preset}, ${seat.model}, ${seat.effort},
                     ${seat.machine}, ${asker}, ${at}, ${link.chain}, ${link.hop}, ${k!.id}, ${i + 1}, ${seat.angle || null}, ${seat.brief || null}, 1, 1)`;
  }
  return { id: Number(k!.id) };
}

// ---- A seat's prompt (CO12 CO14 CO44) ----

/** A seat as the chat and the person read it: its worker's name and its setup. */
const seatName = (a: Agents, w: Pick<WorkerRow, "name" | "preset" | "model">) => {
  const p = helperSetup(a, { person: 0, preset: w.preset, model: w.model });
  return line("councilStatusSeatName", { name: w.name, setup: p ? presetName(p.base) : line("workerSetupGone") });
};

/** Every answer of a council so far, word for word, oldest round first: what a fresh conversation reads (CO44 CO40). */
async function answersSoFar(sql: SQL, k: CouncilRow, a: Agents): Promise<string[]> {
  const rows = await sql`select a.text, a.round, w.name, w.preset, w.model from council_answers a join workers w on w.id = a.seat
                         where a.council = ${k.id} order by a.round, a.revision, w.seat, w.id` as { text: string; round: number; name: string; preset: string; model: string }[];
  return rows.flatMap((r) => [line("agentSeatOther", { seat: seatName(a, r) }), r.text]);
}

SEATS.prompt = async (sql, a, w, chat, fresh) => {
  const k = (await councilOf(sql, Number(w.council)))!;
  const head = line("agentSeat", { n: Number(w.seat), label: k.label, chat: chat.name });
  // A fresh conversation on another engine holds what the seat's own one held: the council so far (CO44).
  const earlier = fresh ? [line("agentSeatEarlier"), firstTask(k.question, k.brief, w), ...await answersSoFar(sql, k, a)] : [];
  return [head, ...earlier, w.task].join("\n");
};

// ---- Rounds (CO13 CO14 CO15 CO16 CO31 CO33) ----

/** Whether another round may start now: before the checkpoint, or within what the person allowed past it (CO16). */
const mayGoOn = (k: CouncilRow, now: Date): boolean => now < new Date(k.checkpoint_at) || k.rounds_ok > 0 || (!!k.ok_until && now < new Date(k.ok_until));

/**
 * The next round, in the caller's transaction: each seat gets the other seats' latest answers word for word, in its same
 * conversation (CO14), or a follow-up question (CO31). Past the checkpoint it takes one of the rounds the person allowed.
 */
async function nextRound(tx: SQL, k: CouncilRow, a: Agents, now: Date, followUp: string | null = null): Promise<number> {
  const round = k.round + 1;
  const seats = (await seatsOf(tx, k.id)).filter((w) => !w.left_out);
  const latest = await tx`select distinct on (a.seat) a.seat, a.text from council_answers a where a.council = ${k.id} and a.revision = ${k.revision}
                          order by a.seat, a.round desc` as { seat: number; text: string }[];
  for (const w of seats) {
    const others = seats.filter((x) => Number(x.id) !== Number(w.id)).flatMap((x) => {
      const t = latest.find((l) => Number(l.seat) === Number(x.id));
      return t ? [line("agentSeatOther", { seat: seatName(a, x) }), t.text] : [];
    });
    const task = followUp !== null ? [line("agentSeatFollowUp"), followUp].join("\n") : [line("agentSeatRound", { round }), ...others].join("\n");
    await again(tx, w, task, round, k.revision);
  }
  const past = !(now < new Date(k.checkpoint_at)) && !(k.ok_until && now < new Date(k.ok_until));
  await tx`update councils set round = ${round}, state = 'running', news = null, rounds_ok = rounds_ok - ${past && k.rounds_ok > 0 ? 1 : 0} where id = ${k.id}`;
  return round;
}

/**
 * A seat set to run again, in its same conversation, with a new task: nothing of its earlier run is lost (CO14 CO21).
 * Only while its council is live: after a Stop nothing of it runs again, whoever decided otherwise before (CO35).
 */
async function again(tx: SQL, w: Pick<WorkerRow, "id">, task: string, round: number, revision: number): Promise<void> {
  await tx`update workers w set state = 'waiting', task = ${task}, seat_round = ${round}, seat_revision = ${revision}, result = null, reason = null, report = null,
           reported = false, stop_by = null, job = null, record = null, started_at = null, ended_at = null, keep_until = null, asked = null, quiet_said = false, long_said = false
           where id = ${w.id} and exists (select 1 from councils k where k.id = w.council and k.state in ${tx(LIVE)})`;
}

// ---- Stopping (CO35 CO37 CO38) ----

/**
 * Stops a council, in the caller's transaction, as the person's stop: nothing new starts, a seat not yet started ends at
 * once, a running one is asked to end through its job, and every answer stays (CO35). Its seats go at once (CO32). A
 * stop on the Board tells the chat in one line (CO38). False when it was over already.
 */
async function stopIn(tx: SQL, id: number, by: "person" | "board" | "archive", at: Date, chat: ChatRow | null): Promise<boolean> {
  const k = (await tx`select * from councils where id = ${id} for update` as CouncilRow[])[0];
  if (!k || !LIVE.includes(k.state)) return false;
  await tx`update councils set state = 'stopped', stop_by = ${by}, done_at = ${at}, seats_gone_at = ${at} where id = ${id}`;
  for (const w of await tx`select * from workers where council = ${id} and state in ('waiting', 'working') for update` as WorkerRow[]) {
    if (w.state === "waiting") await tx`update workers set state = 'stopped', stop_by = 'council', ended_at = ${at}, reported = true where id = ${w.id}`;
    else {
      await tx`update workers set stop_by = 'council' where id = ${w.id}`;
      if (w.job !== null) await tx`update jobs set stop_asked = true, stop_by = 'council' where id = ${w.job} and stopped_at is null`;
    }
  }
  // Its news not yet taken, a carry-on of it included, is never read, and what would recover or finish it goes with it:
  // the cut-off questions about it, Finish and the seats' choices. News a turn had taken comes back only through a
  // cut, and a turn takes none of a stopped council (CO35 CO39 CT13).
  await tx`update messages m set outcome = 'left' where (m.council = ${id} or m.carry_of in (select n.id from messages n where n.council = ${id}))
           and m.outcome is null and m.answer is null and not m.taken`;
  await tx`update questions set state = 'stale', decided_at = ${at} where kind = 'cut-off' and (state = 'open' or (state in ('chosen', 'withdrawn', 'expired') and done_at is null))
           and (subject->>'record')::bigint in (select r.id from turn_records r join messages m on m.id = r.message where m.council = ${id}
                                                or m.carry_of in (select n.id from messages n where n.council = ${id}))`;
  await tx`update questions set state = 'stale', decided_at = ${at} where kind in ('council-finish', 'council-seat') and (subject->>'council')::bigint = ${id}
           and (state = 'open' or (state in ('chosen', 'withdrawn') and done_at is null))`;
  if (by === "board" && chat) await storeLine(tx, undefined, chat, "councilStoppedBoard", { label: k.label }, at);
  return true;
}

/** The person's stop, or Stop on the Board, which needs no agent and works while the chat's machine is asleep (CO35 CO38). */
export async function stopCouncil(sql: SQL, id: number, by: "person" | "board", at: Date): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const k = by === "board" ? await councilOf(tx, id) : null;
    const chat = k && await chatOf(tx, Number(k.chat));
    return await stopIn(tx, id, by, at, chat);
  });
}

/** A chat that closes, for an archive or a delete, stops its council as the person's stop, and its seats go at once (CO37 CH17). */
onClosing(async (tx, chat, _state, at) => {
  for (const k of await tx`select id from councils where chat = ${chat} and state in ${tx(LIVE)}` as { id: number }[]) await stopIn(tx, Number(k.id), "archive", at ?? new Date(), null);
});


// ---- What closes it (CO29 CO39) ----

/**
 * The chat's answer to the news its council waits on is the council's one answer, committed with it, a carry-on's
 * answer to that news too, also once the council is stuck closing; an answer to any other news completes nothing (CO29).
 */
onAnswered("council", async (tx, message, text, at) => {
  await tx`update councils set state = 'done', answer = ${text}, done_at = ${at}
           where state in ('reading', 'stuck') and news in (select id from messages where id = ${message} union select carry_of from messages where id = ${message} and carry_of is not null)`;
});

/** A message of news to the council's chat, carrying the council's chain on (CO28 AM13). */
async function news(tx: SQL, k: CouncilRow, text: string, at: Date): Promise<number> {
  const [m] = await tx`insert into messages (chat, platform_id, kind, text, received_at, council, chain, hop)
                       values (${k.chat}, ${`council-${k.id}-${crypto.randomUUID()}`}, 'council', ${text}, ${at}, ${k.id}, ${k.chain}, ${k.hop}) returning id` as { id: number }[];
  return Number(m!.id);
}

/** Answers word for word as the chat reads them, each under its seat's name (CO14 CO30). */
const asRead = (a: Agents, rows: { text: string; name: string; preset: string; model: string }[]): string[] =>
  rows.flatMap((r) => [line("agentSeatOther", { seat: seatName(a, r) }), r.text]);

/** The answers of the round as the chat reads them, word for word (CO14 CO30). */
async function roundAnswers(sql: SQL, k: CouncilRow, a: Agents): Promise<string[]> {
  return asRead(a, await sql`select a.text, w.name, w.preset, w.model from council_answers a join workers w on w.id = a.seat
                             where a.council = ${k.id} and a.round = ${k.round} and a.revision = ${k.revision} and not w.left_out order by w.seat, w.id` as { text: string; name: string; preset: string; model: string }[]);
}

/** Each seat's latest answer, as Finish and a fresh council read them (CO39 CO40). */
async function savedAnswers(sql: SQL, k: CouncilRow, a: Agents): Promise<string[]> {
  return asRead(a, await sql`select distinct on (a.seat) a.text, w.name, w.preset, w.model from council_answers a join workers w on w.id = a.seat
                             where a.council = ${k.id} and not w.left_out order by a.seat, a.round desc, a.revision desc` as { text: string; name: string; preset: string; model: string }[]);
}

/**
 * Finish from saved answers: the chat writes the council's one answer from the answers already in, and no seat runs
 * again (CO39). Only while it is stuck closing, and only once: it holds the chat's row as a press on the cut-off
 * question about its news does, so a Carry on taken first leaves it nothing to do, and one not yet taken is stale after
 * it; the council then has one reply (CO29 CT11 CT13).
 */
export async function finishCouncil(tx: SQL, id: number, a: Agents, at: Date): Promise<boolean> {
  const chat = (await tx`select chat from councils where id = ${id}` as { chat: number }[])[0];
  if (!chat) return false;
  await tx`select id from chats where id = ${chat.chat} for update`;
  const k = (await tx`select * from councils where id = ${id} and state = 'stuck' for update` as CouncilRow[])[0];
  if (!k) return false;
  // A carry-on still to be answered, or one that answered, writes the answer itself; an empty reply is no answer (CO39).
  if ((await tx`select 1 from messages where carry_of = ${k.news} and outcome is null and (answer is null or btrim(answer) <> '')`).length) return false;
  await tx`update questions set state = 'stale', decided_at = ${at} where kind = 'cut-off' and (state = 'open' or (state in ('chosen', 'withdrawn', 'expired') and done_at is null))
           and (subject->>'record')::bigint in (select r.id from turn_records r join messages m on m.id = r.message where m.id = ${k.news} or m.carry_of = ${k.news})`;
  const id2 = await news(tx, k, [line("agentCouncilFinish"), ...await savedAnswers(tx, k, a)].join("\n"), at);
  await tx`update councils set state = 'reading', news = ${id2} where id = ${k.id}`;
  return true;
}

// ---- The status message (CO23 CO42 CO43) ----

const SEAT_STATES: Record<WorkerRow["state"], LineKey> = { waiting: "councilSeatWaiting", working: "councilSeatWorking", done: "councilSeatAnswered", failed: "councilSeatFailed", stopped: "councilSeatStopped" };
/** A seat's state as the status message and the Board show it: left out, answered this round, or where its run is (CO23). */
export const seatState = (w: Pick<WorkerRow, "left_out" | "state">, answered: boolean): LineKey => (w.left_out ? "councilSeatLeftOut" : answered ? "councilSeatAnswered" : SEAT_STATES[w.state]);
export const STAGES: Record<CouncilRow["state"], LineKey> = { running: "councilStageRunning", reading: "councilStageReading", waiting: "councilStageWaiting", stuck: "councilStageStuck", done: "councilStageDone", stopped: "councilStageStopped" };

/** Texts cut, the longest first, to `room` characters together, each cut one marked where it has room: what one post holds (CO23 MS18). */
function fit(texts: string[], room: number): string[] {
  const total = (cap: number) => texts.reduce((n, t) => n + Math.min(t.length, cap), 0);
  if (total(Infinity) <= room) return texts;
  let lo = 0;
  let hi = Math.max(...texts.map((t) => t.length));
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (total(mid) <= room) lo = mid; else hi = mid - 1; }
  return texts.map((t) => (t.length <= lo ? t : lo > 3 ? `${t.slice(0, lo - 3)}...` : t.slice(0, lo)));
}

/**
 * What the status message shows now: the question, the round, the question's version, the stage, how many answered of
 * how many, the time so far, each seat with its state (CO23); where the seats agree and what is still disputed (CO42);
 * and the cost of its seats' turns so far, marked at API prices on a plan, and never 0 when no price is known (CO43).
 * Within `limit` characters, one post of its platform: the progress, every seat's line and the cost always, each
 * seat's name and setup, the question and the agree and dispute lines cut to the room left, so twelve seats and the
 * seats that replaced some fit. A seat left out stays listed, as left out.
 */
export async function statusOf(sql: SQL, k: CouncilRow, a: Agents, now: Date, limit = Infinity): Promise<string> {
  const seats = await seatsOf(sql, k.id);
  const answered = new Set((await sql`select seat from council_answers where council = ${k.id} and round = ${k.round} and revision = ${k.revision}` as { seat: number }[]).map((r) => Number(r.seat)));
  const required = seats.filter((w) => !w.left_out);
  const asking = (await sql`select 1 from questions q join workers w on w.asked = q.id where w.council = ${k.id} and q.state = 'open' limit 1`).length > 0;
  const stage = k.state === "running" && asking ? "councilStageChoice" : STAGES[k.state];
  const end = k.done_at ? new Date(k.done_at) : now;
  const cost = (await sql`select sum(cost)::float8 as sum, bool_or(pays = 'plan') as plan from turns where worker in ${sql([...seats.map((w) => Number(w.id)), 0])}` as { sum: number | null; plan: boolean | null }[])[0];
  const costWords = cost?.sum == null ? line("costNone") : line(cost.plan ? "costAtApi" : "costWeek", { amount: cost.sum.toFixed(2) });
  const points = !!(k.agree || k.disputed);
  const shown = (question: string, names: string[], agree: string, disputed: string) => [
    line("councilStatusHead", { question }),
    line("councilStatusLine", { round: k.round, revision: k.revision, stage: line(stage), answered: required.filter((w) => answered.has(Number(w.id))).length, required: required.length, time: duration(end.getTime() - new Date(k.started_at).getTime()) }),
    ...seats.map((w, i) => line("councilStatusSeat", { seat: names[i]!, state: line(seatState(w, answered.has(Number(w.id)))) })),
    ...(points ? [line("councilStatusPoints", { agree, disputed })] : []),
    line("councilStatusCost", { cost: costWords }),
  ].join("\n");
  const frame = shown("", seats.map(() => ""), "", "").length;
  const texts = fit([k.question, ...(points ? [k.agree ?? line("councilNoPoints"), k.disputed ?? line("councilNoPoints")] : []), ...seats.map((w) => seatName(a, w))], limit - frame);
  const [question, agree, disputed] = points ? texts : [texts[0]!, "", ""];
  const text = shown(question!, texts.slice(points ? 3 : 1), agree!, disputed!);
  if (text.length <= limit) return text;
  // More seats than one post holds with every name cut, as Most seats and the chain allow: the lines that fit, then the cost.
  const lines = text.split("\n");
  const last = lines.pop()!;
  const kept: string[] = [];
  for (let n = last.length + 4; lines.length && n + lines[0]!.length + 1 <= limit; n += kept.at(-1)!.length + 1) kept.push(lines.shift()!);
  return [...kept, "...", last].join("\n");
}

/** The chats with a council whose status message may change: one live, or one whose end it does not show yet. */
export async function chatsWithCouncils(sql: SQL): Promise<number[]> {
  return (await sql`select distinct chat from councils where state in ${sql(LIVE)} or status_state is distinct from state order by chat` as { chat: number }[]).map((r) => Number(r.chat));
}

/**
 * Posts each council's status message once and edits it in place as it changes, at the Edit pace, through the store
 * like every post (CO23 PC05 X14): what it shows is read from the store each time, wherever the change was made, and
 * fits one post of its platform.
 */
export async function keepCouncils(deps: PostDeps, chatId: number): Promise<void> {
  const { sql, clock } = deps;
  const chat = await chatOf(sql, chatId);
  const app = chat && deps.apps[chat.platform];
  if (!chat || !app || !chat.place || chat.gone_at || (await blocked(sql, chat.platform, chat.place))) return;
  const read = readSettings(deps.settingsFile);
  const pace = read.settings.editPace * 1000;
  const now = clock.now();
  for (const k of await sql`select * from councils where chat = ${chatId} and (state in ${sql(LIVE)} or status_state is distinct from state) order by id` as CouncilRow[]) {
    if (k.status_next && new Date(k.status_next) > now) continue;
    // Its end is shown at once; a change while it runs waits for the Edit pace.
    if (k.status_id && k.status_at && LIVE.includes(k.state) && now.getTime() - new Date(k.status_at).getTime() < pace) continue;
    const text = await statusOf(sql, k, read.agents, now, app.limit);
    if (text === k.status_shown) continue;
    await send(deps, chat, Number(k.status_tries), () => (k.status_id ? app.edit(chat.place, k.status_id, text, { formatted: true }) : app.post(chat.place, text, { formatted: true })), async (r) => {
      if (r.ok) await sql`update councils set status_id = ${r.id}, status_shown = ${text}, status_state = ${k.state}, status_at = ${r.at}, status_tries = 0, status_next = null where id = ${k.id}`;
      else await sql`update councils set status_tries = ${r.tries}, status_next = ${r.next} where id = ${k.id}`;
    }, !k.status_id);
  }
}

// ---- The person's choices (CO03 CO19 CO21 CO26 CO39 CO40) ----

/**
 * A seat's choices when it has no answer (CO19 CO21), and while it waits for its plan window (CO26). Wait is the
 * question's Withdraw: for a seat with no answer its choices are asked again as they were; a seat waiting for its window
 * starts by itself.
 */
const NO_ANSWER = (): Choice[] => [{ label: line("buttonWait"), role: "withdraw" }, { label: line("buttonSeatRetry"), role: "choice" }, { label: line("buttonReplace"), role: "choice" },
  { label: line("buttonUseAnswers"), role: "choice" }, { label: line("buttonStopCouncil"), role: "choice" }];
const WINDOW = (): Choice[] => [{ label: line("buttonWait"), role: "withdraw" }, { label: line("buttonUseAnswers"), role: "choice" }, { label: line("buttonStopCouncil"), role: "choice" }];

registerKind("council-seat", {
  ownTool: true, stays: true,
  build(_deps, p) {
    return { shows: String(p.shows), subject: { what: String(p.label), council: Number(p.council), seats: p.seats as number[], window: !!p.window }, snapshot: "open", buttons: p.window ? WINDOW() : NO_ANSWER() };
  },
});

registerKind("council-finish", {
  ownTool: true, stays: true,
  build(_deps, p) {
    return { shows: line("councilStuck"), subject: { what: String(p.label), council: Number(p.council) }, snapshot: "stuck", buttons: [{ label: line("buttonFinish"), role: "approve" }] };
  },
  current: async (deps, s) => (await councilOf(deps.sql, Number(s.council)))?.state ?? "gone",
  async run(deps, row) {
    await deps.sql.begin(async (tx) => {
      const id = Number(row.subject!.council);
      const mine = await claim(tx, row.id, "council-finish", deps.clock.now());
      if (!mine || await finishCouncil(tx, id, readSettings(deps.settingsFile).agents, deps.clock.now())) return;
      // A Carry on still to be answered left nothing to do yet: the button stays, so an empty reply can still be finished (CO39).
      if ((await councilOf(tx, id))?.state === "stuck") {
        await tx`update questions set state = 'open', answer = null, by_person = null, decided_at = null, done_at = null where id = ${row.id}`;
      }
    });
  },
});

/** This machine, as a question's kind sees it from the settings file it is handed. */
const hereOf = (deps: KindDeps) => thisMachine(homeAt(dirname(deps.settingsFile)));

/**
 * Whether an Approve may start this plan now: its chat open with no council running, its chain taking every seat, and
 * the exact seats shown still able to run, under Most seats as it is now; else the yes is stale and nothing starts, nor
 * any substitute (CO06 CO40 AP19 AM25).
 */
async function startable(deps: KindDeps, chatId: number, asker: number, plan: Plan, link: { chain: number | null; hop: number }): Promise<string> {
  const chat = await chatOf(deps.sql, chatId);
  if (chat?.state !== "open" || (await liveCouncil(deps.sql, chatId))) return "closed";
  const read = readSettings(deps.settingsFile);
  if (await chainStops(deps.sql, link, read.settings, false, plan.seats.length)) return "closed";
  return (await stillRuns(deps.sql, read.agents, read.settings, chat, asker, plan, hereOf(deps), deps.clock.now())) ? "open" : "closed";
}

/**
 * The council a yes starts, added in the transaction that decides the yes, the seats checked once more within it: a
 * creation that fails undoes the yes with it, and one the council's admission refuses, such as one a start or an
 * archive overtook, leaves it unspent, its question asking again with its buttons, where a later press finds what
 * changed (CO03 CO40 AP19 AP21).
 */
async function approved(deps: KindDeps, m: { chat: number; asker: number; plan: Plan; link: { chain: number | null; hop: number }; from?: number }): Promise<boolean> {
  const chat = await chatOf(deps.sql, m.chat);
  const read = readSettings(deps.settingsFile);
  if (!chat || !(await stillRuns(deps.sql, read.agents, read.settings, chat, m.asker, m.plan, hereOf(deps), deps.clock.now()))) return false;
  const added = await addCouncil(deps.sql, chat, m.plan, m.asker, deps.clock.now(), m.link, read.settings, m.from ?? null);
  return !!added && !("refused" in added);
}

/**
 * A council the chat proposes by itself is a question that shows its whole setup to the person it is for; only a press
 * of Approve, which the Hub's own code checks, starts it, and Withdraw means it never starts (CO03 AP21).
 */
registerKind("council", {
  ownTool: true,
  async build(deps, p) {
    const chat = await chatOf(deps.sql, Number(p.chat));
    const question = words(p.question);
    if (!chat || !question) throw new QuestionRefused(line("mcpCouncilNoQuestion"));
    const read = readSettings(deps.settingsFile);
    const asker = Number(p.asker ?? chat.person);
    const plan = await planCouncil(deps.sql, read.agents, read.settings, chat, asker, { question, brief: words(p.brief), seats: seatAsks(p.seats), council: words(p.council), debate: p.debate === true },
      hereOf(deps), deps.clock.now());
    if ("refused" in plan) throw new QuestionRefused(line("mcpCouncilRefused", { reason: plan.refused }));
    const seats = (await Promise.all(plan.seats.map(async (x, i) => line("councilProposedSeat", { seat: i + 1, model: x.model, machine: await machineShown(deps.sql, x.machine), brief: [x.angle, x.brief].filter(Boolean).join(" ") || line("councilNoBrief") })))).join("\n");
    const shows = line("councilProposed", { question, brief: plan.brief || line("councilNoBrief"), seats, debate: line(plan.debate ? "councilDebateOn" : "councilDebateOff") });
    return { shows, subject: { what: question, chat: chat.id, asker, plan: plan as unknown as Record<string, unknown>, chain: p.chain ?? null, hop: Number(p.hop ?? 0) }, snapshot: "open" };
  },
  current: async (deps, s) => await startable(deps, Number(s.chat), Number(s.asker), s.plan as unknown as Plan, linkIn(s)),
  async yes(deps, row) {
    const s = row.subject!;
    return await approved(deps, { chat: Number(s.chat), asker: Number(row.by_person ?? s.asker), plan: s.plan as unknown as Plan, link: linkIn(s) });
  },
});

/** The chain a proposal's link is in, as its subject keeps it. */
const linkIn = (s: Record<string, unknown>) => ({ chain: s.chain === null || s.chain === undefined ? null : Number(s.chain), hop: Number(s.hop ?? 0) });

/**
 * A fresh council from a council whose seats were removed: the follow-up question, with the saved question and answers
 * as what every seat reads beside it, on the same setups, machines and angles (CO40).
 */
async function freshPlan(sql: SQL, k: CouncilRow, a: Agents, followUp: string): Promise<Plan> {
  const seats = (await seatsOf(sql, k.id)).filter((w) => !w.left_out);
  return { label: k.label, question: followUp, brief: await savedBrief(sql, k, a), debate: k.debate,
    seats: seats.map((w) => ({ preset: w.preset, model: w.model, effort: w.effort, machine: w.machine, setup: "", angle: w.angle ?? "", brief: w.seat_brief ?? "" })) };
}

/** The brief a fresh council reads beside its question: the earlier council's brief, saved question and answers (CO40). */
async function savedBrief(sql: SQL, k: CouncilRow, a: Agents): Promise<string> {
  const saved = [line("agentCouncilFrom"), line("agentSeatQuestion"), k.question, ...await savedAnswers(sql, k, a)].join("\n");
  return [k.brief, saved].filter(Boolean).join("\n");
}

/**
 * A follow-up from someone other than the council's asker, in the caller's transaction: a fresh council of theirs, on
 * their own default seats and the chain their own message started, reading the saved question and answers; never the
 * old seats, their conversations or the old asker's logins and tools (CO07 CO40 AM12 X43).
 */
export async function freshFor(tx: SQL, k: CouncilRow, chat: ChatRow, asker: number, question: string, link: { chain: number | null; hop: number },
  read: { agents: Agents; settings: Settings }, here: string, at: Date): Promise<{ id: number } | { refused: Line } | null> {
  const plan = await planCouncil(tx, read.agents, read.settings, chat, asker, { question, brief: await savedBrief(tx, k, read.agents) }, here, at);
  if ("refused" in plan) return plan;
  return await addCouncil(tx, chat, plan, asker, at, link, read.settings, k.id);
}

/**
 * A follow-up after its seats were removed: the chat says they expired and offers a fresh council from the saved
 * question and answers, which asks the follow-up, and which the person's yes starts (CO40 X10).
 */
registerKind("council-fresh", {
  ownTool: true,
  build(_deps, p) {
    // The follow-up's own chain, which the person's message started, never the expired council's (AM12).
    return { shows: line("councilExpired", { label: String(p.label), hours: Number(p.hours) }),
      subject: { what: String(p.label), council: Number(p.council), asker: Number(p.asker), question: String(p.question), chain: p.chain ?? null, hop: Number(p.hop ?? 0) }, snapshot: "open" };
  },
  async current(deps, s) {
    const k = await councilOf(deps.sql, Number(s.council));
    if (!k) return "closed";
    const plan = await freshPlan(deps.sql, k, readSettings(deps.settingsFile).agents, String(s.question));
    return await startable(deps, Number(k.chat), Number(s.asker), plan, linkIn(s));
  },
  async yes(deps, row) {
    const k = await councilOf(deps.sql, Number(row.subject!.council));
    if (!k) return false;
    const plan = await freshPlan(deps.sql, k, readSettings(deps.settingsFile).agents, String(row.subject!.question));
    return await approved(deps, { chat: Number(k.chat), asker: Number(row.by_person), plan, link: linkIn(row.subject!), from: k.id });
  },
});

/** A press on a seat's choices, claimed once, with its effect in the same transaction (CO21 CO26 AP21). */
async function choices(d: CouncilDeps, k: CouncilRow): Promise<void> {
  const rows = await d.sql`select q.id from questions q join workers w on w.asked = q.id where w.council = ${k.id} and q.state in ('chosen', 'withdrawn') and q.done_at is null group by q.id` as { id: number }[];
  for (const r of rows) {
    await d.sql.begin(async (tx) => {
      // The council first, then its question, in the order a stop takes them, so the two never wait on each other (CO38).
      const now = (await tx`select * from councils where id = ${k.id} for update` as CouncilRow[])[0]!;
      const q = (await tx`update questions set done_at = ${d.clock.now()} where id = ${r.id} and kind = 'council-seat' and state in ('chosen', 'withdrawn') and done_at is null returning *` as QuestionRow[])[0];
      if (!q) return;
      const subject = q.subject as unknown as { seats: number[]; window: boolean };
      if (!LIVE.includes(now.state)) return;
      const seats = await tx`select * from workers where id in ${tx([...subject.seats, 0])} and council = ${k.id} for update` as WorkerRow[];
      const read = readSettings(d.home.settings);
      const chat = (await chatOf(tx, Number(k.chat)))!;
      if (q.answer === line("buttonStopCouncil")) { await stopIn(tx, k.id, "person", d.clock.now(), null); return; }
      // Wait: the council goes on waiting for the person, the choices still there, asked again as they were (CO21).
      if (q.state === "withdrawn") {
        if (subject.window) return;
        const left = seats.filter((w) => !w.left_out && Number(w.asked) === Number(q.id));
        if (!left.length) return;
        const id = await ask({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat: chat.id, person: Number(q.person), kind: "council-seat", proposal: { shows: q.shows, label: now.label, council: k.id, seats: left.map((w) => Number(w.id)), window: subject.window } }, d.clock.now());
        await tx`update workers set asked = ${id} where id in ${tx(left.map((w) => Number(w.id)))}`;
        return;
      }
      for (const w of seats) {
        if (q.answer === line("buttonSeatRetry") && (w.state === "failed" || w.state === "stopped")) await again(tx, w, w.task, Number(w.seat_round), Number(w.seat_revision));
        if (q.answer === line("buttonUseAnswers")) {
          await tx`update workers set left_out = true, asked = null where id = ${w.id}`;
          if (w.state === "working") {
            await tx`update workers set stop_by = 'council' where id = ${w.id}`;
            if (w.job !== null) await tx`update jobs set stop_asked = true, stop_by = 'council' where id = ${w.job} and stopped_at is null`;
          }
          if (w.state === "waiting") await tx`update workers set state = 'stopped', stop_by = 'council', ended_at = ${d.clock.now()}, reported = true where id = ${w.id}`;
        }
        if (q.answer === line("buttonReplace") && (w.state === "failed" || w.state === "stopped")) {
          // A fresh seat on the same setup, machine and angle, in a fresh conversation that holds the council so far, a
          // link of its chain as every seat is; with no room left in the chain, the chat is told and the choices stay.
          const full = await chainStops(tx, { chain: w.chain, hop: w.hop }, read.settings, true);
          if (full) {
            await storeLine(tx, d.apps[chat.platform], chat, "councilNotReplaced", { label: now.label, name: w.name, reason: full }, d.clock.now());
            const id = await ask({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat: chat.id, person: Number(q.person), kind: "council-seat", proposal: { shows: q.shows, label: now.label, council: k.id, seats: [Number(w.id)], window: false } }, d.clock.now());
            await tx`update workers set asked = ${id} where id = ${w.id}`;
            continue;
          }
          await tx`update workers set left_out = true, asked = null where id = ${w.id}`;
          const name = await nameFor(tx, chat.name);
          const task = now.round > 1 ? [line("agentSeatEarlier"), firstTask(now.question, now.brief, w), ...await answersSoFar(tx, now, read.agents), w.task].join("\n") : w.task;
          await tx`insert into workers (chat, name, task, preset, model, effort, machine, asker, asked_at, chain, hop, council, seat, angle, seat_brief, seat_round, seat_revision)
                   values (${w.chat}, ${name}, ${task}, ${w.preset}, ${w.model}, ${w.effort}, ${w.machine}, ${w.asker}, ${d.clock.now()}, ${w.chain}, ${w.hop}, ${k.id}, ${w.seat},
                           ${w.angle}, ${w.seat_brief}, ${w.seat_round}, ${w.seat_revision})`;
        }
      }
    });
  }
}

// ---- The tick (CO16 CO19 CO20 CO22 CO26 CO32 CO39 CO44) ----

export interface CouncilDeps { programs?: Machine; signal?: AbortSignal; sql: SQL; clock: Clock; machine: string; home: Home; apps: Partial<Record<Platform, ChatApp>> }

/** The reason a seat has no answer, from the fixed list (CO19), or the engine's refusal of its effort as it said it (EN25). */
function whyOf(w: WorkerRow): string {
  return isEffortRefusal(w.reason) ? w.reason! : line(causeOf(w));
}

function causeOf(w: WorkerRow): LineKey {
  if (w.state === "stopped") return "councilWhyStopped";
  if (w.reason === line("workerWhyInterrupted")) return "councilWhyInterrupted";
  if (w.reason === line("workerWhyEngine")) return "councilWhyBeforeTask";
  if (w.reason === line("workerWhyRefused")) return "councilWhyRefused";
  if (w.reason === line("councilWhyEmpty")) return "councilWhyEmpty";
  return "councilWhyUnknown";
}

/** A person's link to the council's chat from their General: the channel on Discord, the chat's name on Telegram (CO22). */
export const linkTo = (chat: ChatRow) => (chat.platform === "discord" ? `<#${chat.place}>` : chat.name);

/** The seats a question about seats is about while its cause holds: waiting for the plan window, or without an answer (CO19 CO26). */
const STILL = (window: boolean) => (window ? ["waiting"] : ["failed", "stopped"]);

/**
 * The question about seats and its General line, once, in one transaction with the seats' mark, while the council runs
 * and each seat's cause still holds (CO19 CO22 CO26 X35). Seats whose question would not fit one post of the platform
 * are asked in groups that do, each its own question with its buttons; General gets one line for them all.
 */
async function needsPerson(d: CouncilDeps, k: CouncilRow, chat: ChatRow, seats: WorkerRow[], shows: (group: WorkerRow[]) => string, need: Line, window: boolean): Promise<void> {
  await d.sql.begin(async (tx) => {
    if (!(await tx`select 1 from councils where id = ${k.id} and state = 'running' and revision = ${k.revision} for update`).length) throw new Error("council moved on [council-asked]");
    const marked = await tx`update workers set asked = -1 where id in ${tx(seats.map((w) => Number(w.id)))} and asked is null and not left_out and state in ${tx(STILL(window))} returning id` as { id: number }[];
    if (marked.length !== seats.length) throw new Error("seats asked already [council-asked]");
    for (const groups = [seats]; groups.length;) {
      const group = groups.shift()!;
      let id: number;
      try {
        id = await ask({ sql: tx, settingsFile: d.home.settings, clock: d.clock },
          { chat: chat.id, person: Number(k.asker ?? chat.person), kind: "council-seat", proposal: { shows: shows(group), label: k.label, council: k.id, seats: group.map((w) => Number(w.id)), window } }, d.clock.now());
      } catch (e) {
        // Too long for one post: half the seats each, until each question fits; one seat that cannot is an error.
        if (!(e instanceof QuestionRefused) || group.length === 1) throw e;
        groups.unshift(group.slice(0, Math.ceil(group.length / 2)), group.slice(Math.ceil(group.length / 2)));
        continue;
      }
      await tx`update workers set asked = ${id} where id in ${tx(group.map((w) => Number(w.id)))}`;
    }
    if (!chat.general) await toGeneral(tx, d.apps, Number(k.asker ?? chat.person), "councilGeneral", { label: k.label, need, link: linkTo(chat) }, d.clock.now());
  }).catch((e) => { if (!String(e?.message ?? e).includes("[council-asked]")) throw e; });
}

/**
 * A question about seats whose cause went, a seat waiting for its window that started or one without an answer that
 * runs again, is retired with every seat it asked about, so a cause that comes later asks again (CO19 CO26).
 */
async function retireAsked(sql: SQL, k: CouncilRow, at: Date): Promise<void> {
  await sql.begin(async (tx) => {
    const gone = await tx`select q.id from questions q join workers w on w.asked = q.id where w.council = ${k.id} and not w.left_out
                          and not (case when coalesce((q.subject->>'window')::boolean, false) then w.state = 'waiting' else w.state in ('failed', 'stopped') end)` as { id: number }[];
    if (!gone.length) return;
    const ids = [...new Set(gone.map((q) => Number(q.id)))];
    await tx`update questions set state = 'stale', decided_at = ${at} where id in ${tx(ids)} and state = 'open'`;
    await tx`update workers set asked = null where asked in ${tx(ids)}`;
  });
}

/** Each council of the chats this machine runs moves on: its answers kept, what needs the person asked, its news written. */
export async function councilsTick(d: CouncilDeps): Promise<void> {
  const read = readSettings(d.home.settings);
  const s = read.settings;
  const a = read.agents;
  const rows = await d.sql`select k.* from councils k join chats c on c.id = k.chat where c.machine = ${d.machine} and k.state in ${d.sql(LIVE)} order by k.id` as CouncilRow[];
  for (const row of rows) {
    const now = d.clock.now();
    // Every answer is kept, per round and revision, as its seat ends with it (CO20).
    await d.sql`insert into council_answers (council, seat, round, revision, text, at)
                select council, id, seat_round, seat_revision, result, ${now} from workers where council = ${row.id} and state = 'done' and result is not null
                on conflict do nothing`;
    await choices(d, row);
    await retireAsked(d.sql, row, now);
    const k = (await councilOf(d.sql, row.id))!;
    const chat = (await chatOf(d.sql, Number(k.chat)))!;
    const seats = (await seatsOf(d.sql, k.id)).filter((w) => !w.left_out);
    if (k.state === "running" || k.state === "reading" || k.state === "waiting") await seatLines(d, k, chat, seats, a);
    if (k.state === "running") {
      // A seat whose work the question's correction made outdated answers the corrected question once its work has
      // ended, in its same conversation, while the council still runs that version: a Stop that came first wins (CO33 CO35).
      for (const w of seats.filter((x) => x.state !== "waiting" && x.state !== "working" && Number(x.seat_revision) < k.revision)) {
        await d.sql.begin(async (tx) => {
          if (!(await tx`select 1 from councils where id = ${k.id} and state = 'running' and revision = ${k.revision} for update`).length) return;
          const now2 = (await tx`select * from workers where id = ${w.id} and state not in ('waiting', 'working') and seat_revision < ${k.revision} and not left_out for update` as WorkerRow[])[0];
          if (now2) await again(tx, now2, now2.task, k.round, k.revision);
        });
      }
      const fresh = (await seatsOf(d.sql, k.id)).filter((w) => !w.left_out);
      // A seat with no answer waits for the person, with a button per choice; the others keep working (CO19 CO20).
      const failed = fresh.filter((w) => (w.state === "failed" || w.state === "stopped") && w.asked === null && w.stop_by !== "council");
      if (failed.length) {
        const shows = (g: WorkerRow[]) => line("councilNoAnswer", { label: quoted(k.label), names: listed(g.map((w) => w.name)), causes: g.map((w) => line("councilCause", { name: w.name, why: whyOf(w) })).join(". ") });
        await needsPerson(d, k, chat, failed, shows, line("councilNeedNoAnswer", { names: listed(failed.map((w) => w.name)) }), false);
      }
      // A seat that waits for its plan window has not failed; the person may still choose (CO26).
      const held: WorkerRow[] = [];
      for (const w of fresh.filter((x) => x.state === "waiting" && x.asked === null)) {
        const own = helperSetup(a, { person: chat.person, preset: w.preset, model: w.model });
        if (!own) continue;
        const person = String(w.asker ?? chat.person);
        const mine = withLogin(a, own, own, person);
        if (!(await holdOf(d.sql, mine, now)).held) continue;
        const fb = fallbackOf(a, person);
        if (fb && !(await holdOf(d.sql, withLogin(a, fb, own, person), now)).held) continue;
        held.push(w);
      }
      if (held.length) {
        const shows = (g: WorkerRow[]) => line("councilWindow", { label: quoted(k.label), names: listed(g.map((w) => w.name)), causes: line("councilWhyWindow") });
        await needsPerson(d, k, chat, held, shows, line("councilNeedWindow", { names: listed(held.map((w) => w.name)) }), true);
      }
      // Every seat answered this round: the chat reads the answers, word for word, in one message of news (CO28).
      const answered = new Set((await d.sql`select seat from council_answers where council = ${k.id} and round = ${k.round} and revision = ${k.revision}` as { seat: number }[]).map((r) => Number(r.seat)));
      if (fresh.every((w) => answered.has(Number(w.id)))) {
        await d.sql.begin(async (tx) => {
          const k2 = (await tx`select * from councils where id = ${k.id} and state = 'running' and round = ${k.round} and revision = ${k.revision} for update` as CouncilRow[])[0];
          if (!k2) return;
          const next = line(k2.debate ? "agentCouncilDebateNext" : "agentCouncilNoDebate");
          const m = await news(tx, k2, [line("agentCouncilRound", { round: k2.round }), ...await roundAnswers(tx, k2, a), line("agentCouncilClose", { next })].join("\n"), now);
          await tx`update councils set state = 'reading', news = ${m} where id = ${k2.id}`;
        });
      }
    }
    // The checkpoint: one line in the chat, and the chat says whether another round is worth it (CO16). Its length is
    // the period running now, a follow-up's own included (CO31).
    if (LIVE.includes(k.state) && !k.checkpoint_said && now >= new Date(k.checkpoint_at)) {
      await d.sql.begin(async (tx) => {
        if (!(await tx`update councils set checkpoint_said = true where id = ${k.id} and not checkpoint_said and state in ${tx(LIVE)} returning id`).length) return;
        const minutes = Math.round((new Date(k.checkpoint_at).getTime() - new Date(k.started_at).getTime()) / 60_000);
        await storeLine(tx, d.apps[chat.platform], chat, "councilCheckpoint", { label: k.label, length: minutes }, now);
        const points = k.agree || k.disputed ? [line("councilStatusPoints", { agree: k.agree ?? line("councilNoPoints"), disputed: k.disputed ?? line("councilNoPoints") })] : [];
        await news(tx, k, [line("agentCouncilCheckpoint", { length: minutes }), ...points].join("\n"), now);
      });
    }
    // The news it waits on got no answer: stuck closing, with Finish from saved answers in the chat and on the Board (CO39).
    if (k.state === "reading" && k.news !== null) {
      const m = (await d.sql`select outcome, answer from messages where id = ${k.news}` as { outcome: string | null; answer: string | null }[])[0];
      const carried = (await d.sql`select 1 from messages where carry_of = ${k.news} and outcome is null and answer is null`).length > 0;
      if (m && !carried && (m.outcome !== null || (m.answer !== null && !m.answer.trim()))) {
        await d.sql.begin(async (tx) => {
          if (!(await tx`update councils set state = 'stuck' where id = ${k.id} and state = 'reading' and news = ${k.news} returning id`).length) return;
          await ask({ sql: tx, settingsFile: d.home.settings, clock: d.clock }, { chat: chat.id, person: Number(k.asker ?? chat.person), kind: "council-finish", proposal: { label: k.label, council: k.id } }, now);
          if (!chat.general) await toGeneral(tx, d.apps, Number(k.asker ?? chat.person), "councilGeneral", { label: k.label, need: line("councilNeedStuck"), link: linkTo(chat) }, now);
        });
      }
    }
  }
  // Seats stay Seat keep hours after their council completes, for a follow-up; then they go, as Finished helpers allows,
  // decided in one statement on each council as it is then: a follow-up that reopened one keeps its seats (CO31 CO32 X08).
  if (s.finishedHelpers === "on") {
    await d.sql`update councils k set seats_gone_at = ${d.clock.now()} from chats c where c.id = k.chat and c.machine = ${d.machine}
                and k.state = 'done' and k.seats_gone_at is null and k.done_at <= ${new Date(d.clock.now().getTime() - s.seatKeep * 3_600_000)}`;
  }
  await stuckWarnings(d);
  await seatsGone(d, s);
}

/**
 * The Board's warning of each council stuck closing in this machine's chats, raised while it is stuck and gone, with
 * its going in the Board's history, once code sees it is not: by Finish, a Stop or a carry-on's answer (CO39 X06).
 */
async function stuckWarnings(d: CouncilDeps): Promise<void> {
  const stuck = await d.sql`select k.id, c.name from councils k join chats c on c.id = k.chat where c.machine = ${d.machine} and k.state = 'stuck' order by k.id` as { id: number; name: string }[];
  await settleWarnings(d.sql, d.machine, ["council-stuck"], stuck.map((k) => ({ kind: "council-stuck", subject: String(k.id), what: { key: "councilStuckBoard", slots: { chat: k.name } }, todo: { key: "councilStuckTodo" }, facts: [] })), d.clock.now());
}

/** The one line that names the seats running on their person's fallback, once every seat of the round has started (CO44). */
async function seatLines(d: CouncilDeps, k: CouncilRow, chat: ChatRow, seats: WorkerRow[], a: Agents): Promise<void> {
  if (k.fallback_said || seats.some((w) => w.state === "waiting")) return;
  const fell = seats.filter((w) => w.fell_back);
  if (!fell.length) return;
  const person = String(k.asker ?? chat.person);
  const fb = fallbackOf(a, person);
  const own = helperSetup(a, { person: Number(person), preset: fell[0]!.preset, model: fell[0]!.model });
  await d.sql.begin(async (tx) => {
    if (!(await tx`update councils set fallback_said = true where id = ${k.id} and not fallback_said returning id`).length) return;
    await storeLine(tx, d.apps[chat.platform], chat, "councilFallback", { label: k.label, names: listed(fell.map((w) => w.name)), fallback: fb ? presetName(fb.base) : "",
      provider: own ? providerName(a, own.preset.engine) : "" }, d.clock.now());
  });
}

/**
 * Every engine conversation a seat of this machine had, once its council let it go, as Finished helpers allows: each of
 * its turns', one on a fallback engine's included, and the one each record of its runs names, a recovered run's too,
 * which no turn may name; what could not be erased is kept on the seat, as a chat's delete keeps it, and shown on the Board, with
 * the seat's mark in one transaction, until the person marks it Seen (CO32 X08 X06 CH25 BD23).
 */
async function seatsGone(d: CouncilDeps, s: Settings): Promise<void> {
  if (s.finishedHelpers !== "on") return;
  const rows = await d.sql`select w.*, c.name as chat_name, k.label from workers w join councils k on k.id = w.council join chats c on c.id = w.chat
                           where w.machine = ${d.machine} and w.erased is null and k.seats_gone_at is not null and w.state not in ('waiting', 'working') order by w.id` as (WorkerRow & { chat_name: string; label: string })[];
  for (const w of rows) {
    const sessions = await d.sql`select engine, session from turns where worker = ${w.id} and session is not null
                                 union select r.preset->>'engine', r.session from turn_records r join workers x on r.id = any(x.records) where x.id = ${w.id} and r.session is not null
                                 union select session_engine, session from workers where id = ${w.id} and session_engine <> '' and session <> ''` as { engine: Engine; session: string }[];
    const failed = (await Promise.all(sessions.map(async (x) => ({ ...x, left: await eraseSession(d.home, x.engine, x.session, d.programs ? { programs: d.programs, clock: d.clock, signal: d.signal } : undefined) })))).filter((x) => x.left.length);
    const left = [...new Set(failed.flatMap((x) => x.left))];
    // The Board names each conversation not erased by its engine and its seat, never where it lies (X03).
    const parts = [...new Set(failed.map((x) => line("councilNotErasedConversation", { engine: line(ENGINE_NAMES[x.engine]), seat: w.name })))];
    await d.sql.begin(async (tx) => {
      await tx`update workers set erased = ${tx.array(left, "text")}, session = null where id = ${w.id}`;
      if (left.length) {
        await raiseIn(tx, d.machine, { kind: "council-not-erased", subject: String(w.id), what: { key: "councilNotErasedBoard", slots: { chat: w.chat_name, label: w.label } },
          todo: { key: "councilNotErasedTodo" }, facts: parts.map((part) => ({ key: "councilNotErasedPart", slots: { part } })) }, d.clock.now());
      }
    });
  }
}

export { nextRound, mayGoOn, again, firstTask, seatsOf, seatName };

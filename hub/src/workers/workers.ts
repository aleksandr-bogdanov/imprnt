import { machineShown } from "../sync/copies.ts";
import { stopRecoveredEngine } from "../engines/processes.ts";
import { cleaned } from "../secrets/redact.ts";
import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ChatApp, Platform } from "../chat/app.ts";
import { adopt, asJob, onClosing, release } from "../chat/jobs.ts";
import { machineNamed, machines, cannotRun, helperSetup, setupOf } from "../chat/setup.ts";
import { storeLine, type ChatRow } from "../chat/posts.ts";
import { inTouch } from "../chat/cards.ts";
import { thisMachine } from "../machines/joined.ts";
import { checkBefore, settleWrites } from "../zone/turn-line.ts";
import { claim, QuestionRefused, registerKind } from "../chat/questions.ts";
import { openRecord, recordLeft, registerOwner, savedAnswer, survivor, type RecordRow } from "../chat/cutoff.ts";
import { nameKey } from "../chat/names.ts";
import type { Clock } from "../clock.ts";
import { runTurn, type TurnDeps, type TurnResult } from "../engines/driver.ts";
import { effortCause, refusedEffort } from "../engines/efforts.ts";
import { DRIVERS } from "../engines/engines.ts";
import { ENGINE_NAMES, findPreset, modelFor, modelsOf, presetFor, presetId, presetName, presetNamedBy, type Agents } from "../engines/presets.ts";
import { homeAt, linkFree, vaultPath, type Home } from "../home.ts";
import { fallbackOf, gated, holdOf, providerName, quotaHold, when, withLogin, type Admitted } from "../logins/state.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { chainStops } from "../messages/messages.ts";
import { line, type Line } from "../text/catalog.ts";
import { deliver, deliverLater, pulls } from "./files.ts";

// Workers (page 209): a chat hands one job to a throwaway helper agent, which runs once on any agent setup and machine
// and reports back to its chat as a message of its own. The chat's tool only writes the worker's row and answers at
// once (WK01); the machine it runs on takes it on its tick, as a job of its chat through the gate every engine run
// passes (CH17 LG15), and runs it as one fresh turn of the driver with a record whose owner ends a cut-off worker as
// failed (WK03 WK20). It ends once, in one transaction with its record, and its report reaches the chat once the files
// it made are in the chat's own folder (WK32 WK35).

export interface WorkerRow {
  id: number; chat: number; name: string; task: string; preset: string; model: string; effort: string | null; machine: string; asker: number | null;
  state: "waiting" | "working" | "done" | "failed" | "stopped"; stop_by: string | null; job: number | null; record: number | null; ran_on: string | null;
  fallback_said: boolean; folder: string | null; keep_until: Date | null; result: string | null; reason: string | null; report: string | null; reported: boolean;
  asked_at: Date; started_at: Date | null; ended_at: Date | null; output_at: Date | null; quiet_said: boolean; long_said: boolean; asking: number[];
  chain: number | null; hop: number;
  /** A council seat's: its council, number, angle and brief; the conversation it goes on with and its engine; the round and revision it works on (decision 1). */
  council: number | null; seat: number | null; angle: string | null; seat_brief: string | null; session: string | null; session_engine: string | null;
  seat_round: number | null; seat_revision: number | null; left_out: boolean; asked: number | null; fell_back: boolean;
}

/**
 * What a council adds to the worker it runs as a seat (decision 1): the prompt of its run, which a fresh conversation on
 * another engine fills with the council so far (CO14 CO44). Set by the councils, so this file needs none of theirs.
 */
export const SEATS: { prompt?: (sql: SQL, a: Agents, w: WorkerRow, chat: ChatRow, fresh: boolean) => Promise<string> } = {};

export const workerOf = async (sql: SQL, id: number): Promise<WorkerRow | null> => (await sql`select * from workers where id = ${id}` as WorkerRow[])[0] ?? null;
const chatRow = async (sql: SQL, id: number): Promise<ChatRow | null> => (await sql`select * from chats where id = ${id}` as ChatRow[])[0] ?? null;

// ---- Names (WK04) ----

/** The short words a worker's name ends in, after its chat's name: "recipes-fern". */
const WORDS = ["fern", "moss", "reed", "pine", "oak", "ash", "elm", "fir", "ivy", "sage", "yew", "lark", "wren", "finch", "heron", "otter", "hare", "fox",
  "lynx", "pike", "newt", "bee", "moth", "owl", "kite", "crow", "dove", "swan", "seal", "deer", "mole", "vole", "plum", "fig", "lime", "pear", "kale", "leek",
  "bean", "corn", "rye", "flax", "hemp", "rose", "iris", "lily", "aster", "clover", "thyme", "mint", "basil", "dill", "cedar", "maple", "birch", "alder", "hazel", "rowan"];

const nameHash = (name: string) => createHash("sha256").update(name).digest("hex");

/**
 * A worker's name: its chat's name, a hyphen and a short word, never given before. Each name given is kept by its hash,
 * also after its chat is deleted, so no worker is ever called what an earlier one was (WK04).
 */
export async function nameFor(tx: SQL, chatName: string): Promise<string> {
  const base = nameKey(chatName) || "chat";
  const words = [...WORDS].sort(() => Math.random() - 0.5);
  for (let n = 1; ; n++) {
    for (const w of words) {
      const name = `${base}-${w}${n > 1 ? `-${n}` : ""}`;
      if ((await tx`insert into worker_names (hash) values (${nameHash(name)}) on conflict do nothing returning hash`).length) return name;
    }
  }
}

// ---- The setup, model and machine (WK05 WK06 WK18) ----

export interface Asked { setup?: string; model?: string; machine?: string }
export interface Chosen { preset: string; effort: string | null; model: string; machine: string; setup: string }

/** The words a tool argument holds, or nothing. */
export const words = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/**
 * The setup, model and machine a worker runs on: the ones named, any the Hub has, else its chat's own (WK06 WK18). One
 * that cannot run now is refused in words that name what can: the setups there are, the models the setup offers, the
 * machines that run now, in touch and not closed, as `here` sees them, and the setups the machine can run (WK05).
 */
export async function chooseSetup(sql: SQL, a: Agents, chat: ChatRow, asked: Asked, here: string, now: Date, seatOf: number | null = null): Promise<Chosen | { refused: Line }> {
  let base;
  let model: string;
  // A council seat with no setup named sits on the own default of the person who asked for the council, in whoever's
  // chat, never another's (CO07).
  const seat = seatOf !== null;
  const person = String(seatOf ?? chat.person);
  const mine = seat ? presetFor(a, person) : null;
  if (asked.setup) {
    // A saved council's seat names its setup by the ID the settings keep (CO07 CO09).
    const saved = findPreset(a, asked.setup);
    const named = saved ? { preset: saved } : presetNamedBy(a, asked.setup);
    if ("refused" in named) return named;
    base = named.preset;
    model = base.model;
  } else if (seat) {
    if (!mine) return { refused: line("lineNoPreset") };
    base = mine.preset;
    model = mine.model;
  } else {
    const own = setupOf(a, chat);
    if (!own) return { refused: chat.preset ? line("lineSetupGone", { name: chat.name }) : line("lineNoPreset") };
    base = own.base;
    model = own.model;
  }
  if (asked.model) {
    if (modelFor(base, asked.model) === null) return { refused: line("reasonModelNotOffered", { model: asked.model, models: modelsOf(base).join(", ") }) };
    model = asked.model;
  }
  const known = await machines(sql);
  const closed = new Set((await sql`select machine from machines where closed` as { machine: string }[]).map((m) => m.machine));
  // Judged as of this machine's own last beat, the time its runtime keeps in the store, which a server the engine
  // started reads too.
  const beat = (await sql`select at from in_touch where machine = ${here}` as { at: Date }[])[0]?.at;
  const runs = [];
  for (const m of known) if (!closed.has(m.machine) && await inTouch(sql, m.machine, here, beat ? new Date(beat) : now)) runs.push(m);
  const wanted = asked.machine ?? mine?.machine ?? chat.machine;
  const one = machineNamed(known, wanted);
  const machine = one?.machine ?? wanted;
  const there = runs.find((m) => m.machine === machine);
  const can = runs.map((m) => m.name).join(", ") || line("presetNoneRuns");
  if (!there) return { refused: line(one ? "mcpWorkerMachineAway" : "mcpWorkerNoMachine", { machine: one?.name ?? wanted, machines: can }) };
  const why = cannotRun(a, base, there.name, there.logins, person);
  if (why) return { refused: why };
  // A chat runs its preset whole, so a worker on it has no effort of its own (EN03 WK18).
  return { preset: presetId(base), effort: null, model, machine, setup: presetName(base) };
}

/**
 * A worker's row, waiting for its machine to start it, with a name never given before (WK01 WK04), in the caller's
 * transaction; only while its chat is open, whose row it holds, so a closing chat that came first starts none (WK30).
 * It is a link of the chain its turn was in: made only while that chain takes one more under the limits as they are
 * now, an Approve pressed later included, and counted in the same transaction (WK29 AM12 AM25).
 */
export async function addWorker(tx: SQL, chat: ChatRow, task: string, c: Chosen, asker: number | null, at: Date, link: { chain: number | null; hop: number }, limits: Pick<Settings, "hopLimit" | "chainLimit">): Promise<string | { refused: Line } | null> {
  if (!(await tx`select 1 from chats where id = ${chat.id} and state = 'open' for share`).length) return null;
  const stops = await chainStops(tx, link, limits, true);
  if (stops) return { refused: stops };
  const name = await nameFor(tx, chat.name);
  await tx`insert into workers (chat, name, task, preset, model, effort, machine, asker, asked_at, chain, hop)
           values (${chat.id}, ${name}, ${task}, ${c.preset}, ${c.model}, ${c.effort}, ${c.machine}, ${asker}, ${at}, ${link.chain}, ${link.hop})`;
  return name;
}

/** A chat that closes, for an archive or a delete, stops each worker of it still waiting to start, with its report (WK30 WK27). */
onClosing(async (tx, chat, state, at) => {
  const why = line(state === "archiving" ? "workerWhyArchived" : "workerWhyDeleted");
  const ended = at ?? new Date();
  // A council's seats end with their council, which stops as the person's stop (CO37).
  for (const w of await tx`select id, name from workers where chat = ${chat} and state = 'waiting' and council is null for update` as { id: number; name: string }[]) {
    await tx`update workers set state = ${state === "archiving" ? "stopped" : "failed"}, reason = ${why}, report = ${state === "archiving" ? stoppedReport(w.name, "chat") : failedReport(w.name, why)}, ended_at = ${ended} where id = ${w.id}`;
    await reportIfReady(tx, Number(w.id), ended);
  }
});

// ---- A worker the chat proposes (WK07) ----

/** Undoes an Approve's claim when its worker was not added. */
const NOT_ADDED = Symbol("not added");

type Proposal = { what: string; chat: number; task: string; asker: number | null; chain: number | null; hop: number } & Chosen;

/**
 * A worker the chat proposes by itself is a question with Approve and Withdraw that shows the task, the setup and the
 * machine; only a press of Approve, which the Hub's own code checks, starts it (WK07 X11 AP21).
 */
registerKind("worker", {
  ownTool: true,
  async build(deps, p) {
    const chat = await chatRow(deps.sql, Number(p.chat));
    const task = words(p.task);
    if (!chat || !task) throw new QuestionRefused(line("mcpWorkerNoTask"));
    const c = await chooseSetup(deps.sql, readSettings(deps.settingsFile).agents, chat, { setup: words(p.setup), model: words(p.model), machine: words(p.machine) },
      thisMachine(homeAt(dirname(deps.settingsFile))), deps.clock.now());
    if ("refused" in c) throw new QuestionRefused(line("mcpWorkerRefused", { reason: c.refused }));
    // The chain the proposing turn was in goes with the proposal, so the worker an Approve starts is its link (WK29 AM25).
    const subject: Proposal = { what: task, chat: chat.id, task, asker: p.asker === null || p.asker === undefined ? null : Number(p.asker),
      chain: p.chain === null || p.chain === undefined ? null : Number(p.chain), hop: Number(p.hop ?? 0), ...c };
    return { shows: line("workerProposed", { task, setup: c.setup, machine: await machineShown(deps.sql, c.machine) }), subject: { ...subject }, snapshot: "open" };
  },
  /**
   * Only while its chat still takes work, and its chain takes one more link under the limits as they are now: else the
   * yes is stale and starts nothing (AP19 AM12 AM25).
   */
  current: async (deps, s) => ((await chatRow(deps.sql, Number(s.chat)))?.state === "open"
    && !(await chainStops(deps.sql, { chain: s.chain === null || s.chain === undefined ? null : Number(s.chain), hop: Number(s.hop ?? 0) }, readSettings(deps.settingsFile).settings, false)) ? "open" : "closed"),
  /**
   * The yes is used and the worker added in one transaction, or neither: a yes is never spent on a worker that was not
   * added, also when its chain filled or its chat closed between the look above and the add (WK07 AM25).
   */
  async run(deps, row) {
    await deps.sql.begin(async (tx) => {
      const mine = await claim(tx, row.id, "worker", deps.clock.now());
      if (!mine) return;
      const p = mine.subject as unknown as Proposal;
      const chat = await chatRow(tx, p.chat);
      const name = chat && await addWorker(tx, chat, p.task, p, p.asker, deps.clock.now(), { chain: p.chain ?? null, hop: Number(p.hop ?? 0) }, readSettings(deps.settingsFile).settings);
      if (typeof name !== "string") throw NOT_ADDED;
    }).catch((e) => { if (e !== NOT_ADDED) throw e; });
  },
});

/**
 * A yes a worker's call to Core needs, asked by its gate as the worker's own question (WK34 X08): never through Ask, and
 * claimed once as every yes is, here where the press is decided; the gate lets the call through only once it is (AP21).
 */
registerKind("vault-yes", {
  ownTool: true,
  async run(deps, row) { await claim(deps.sql, row.id, "vault-yes", deps.clock.now()); },
});

// ---- Stopping (WK22 WK33) ----

/**
 * Stops a worker, as its chat asks (WK22) or as Stop on the Board does (WK33), with no agent: one that has not started
 * ends at once with its report; one that runs is asked to stop through its job, which its machine takes on its tick.
 * False when it has ended already.
 */
export async function stopWorker(sql: SQL, id: number, by: "chat" | "board" | "council", at: Date): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const w = (await tx`select * from workers where id = ${id} for update` as WorkerRow[])[0];
    if (!w || (w.state !== "waiting" && w.state !== "working")) return false;
    // A seat is stopped only by its council, never on its own by the chat or on the Board (CO36).
    if (w.council !== null && by !== "council") return false;
    if (w.state === "waiting") {
      await tx`update workers set state = 'stopped', stop_by = ${by}, report = ${stoppedReport(w.name, by)}, ended_at = ${at} where id = ${id}`;
      await reportIfReady(tx, id, at);
      return true;
    }
    await tx`update workers set stop_by = ${by} where id = ${id}`;
    if (w.job !== null) await tx`update jobs set stop_asked = true, stop_by = ${by} where id = ${w.job} and stopped_at is null`;
    return true;
  });
}

const stoppedReport = (name: string, by: string): Line => line(by === "board" ? "workerStoppedBoard" : "workerStopped", { name });
const failedReport = (name: string, reason: Line): Line => line("workerFailed", { name, reason });

// ---- The report (WK09 WK32 WK35) ----

/**
 * The report reaches the chat once every file of the worker is in the chat's own folder: one message of its own kind,
 * with where each file is now, written once in one transaction with its mark (WK09 WK32 WK35). Its chat answers it as it
 * answers any message, and reads one that came while it was archived after a reopen (WK30).
 */
export async function reportIfReady(tx: SQL, id: number, at: Date, zone = "UTC"): Promise<boolean> {
  const w = (await tx`update workers set reported = true where id = ${id} and not reported and state in ('done', 'failed', 'stopped')
                      and not exists (select 1 from worker_files f where f.worker = ${id} and f.placed is null) returning *` as WorkerRow[])[0];
  if (!w) return false;
  // A seat's answer goes to its council, never to the chat as a report of its own (CO30).
  if (w.council !== null) return true;
  const files = (await tx`select placed from worker_files where worker = ${id} order by id` as { placed: string }[]).map((f) => f.placed);
  const parts = [w.report ?? ""];
  if (files.length) {
    parts.push(w.state === "done"
      ? line("workerFiles", { name: w.name, files: files.join(", ") })
      : line("workerFilesKept", { name: w.name, files: files.join(", "), machine: await machineShown(tx, w.machine), date: w.keep_until ? when(new Date(w.keep_until), zone) : "" }));
  }
  // The report carries its worker's chain on, so the hop count goes on through it (AM13).
  await tx`insert into messages (chat, platform_id, kind, text, received_at, chain, hop, person) values (${w.chat}, ${`worker-${w.id}`}, 'worker', ${parts.join("\n\n")}, ${at}, ${w.chain}, ${w.hop}, ${w.asker})`;
  return true;
}

// ---- Running on its machine ----

export interface WorkerDeps {
  sql: SQL;
  clock: Clock;
  machine: string;
  home: Home;
  apps: Partial<Record<Platform, ChatApp>>;
  turn: TurnDeps;
  /** The runtime's own shutdown: a worker it ends is cut off, never carried on (WK20). */
  ending: AbortSignal;
}

/** What ending a worker needs: its machine, its home and the work folder its own folder is in. */
export type EndDeps = Pick<WorkerDeps, "sql" | "clock" | "machine" | "home" | "apps"> & { work: string; signal?: AbortSignal; fileIO?: import("./transfer.ts").FileIO };

/** How a worker ended: its state, its result or why it has none. */
interface Ending { state: "done" | "failed" | "stopped"; result?: string; report: string; reason?: Line | null }

/** The workers each start on this machine, so one is never started twice while its start runs. */
const STARTING = new Set<number>();

/**
 * One tick on a machine: each worker waiting here starts (WK01), each running here gets its silence lines (WK12), each
 * that ended has its files carried on and its own folder removed when due (WK14 WK32 WK35), and each file a worker
 * elsewhere made for a chat here is fetched into the chat's folder (WK32).
 */
export async function workersTick(d: WorkerDeps, track: (key: string, work: () => Promise<unknown>) => void): Promise<void> {
  const { sql } = d;
  // A seat starts only while its council runs: one a stopped or ended council left waiting never does (CO35 CO38).
  const waiting = await sql`select * from workers w where machine = ${d.machine} and state = 'waiting'
                            and (council is null or exists (select 1 from councils k where k.id = w.council and k.state = 'running')) order by id` as WorkerRow[];
  for (const w of waiting) {
    if (STARTING.has(Number(w.id))) continue;
    STARTING.add(Number(w.id));
    track(`worker:${w.id}`, () => start(d, w).finally(() => STARTING.delete(Number(w.id))));
  }
  await silences(d);
  const ends: EndDeps = { ...d, work: d.turn.work, signal: d.ending };
  // A worker taken by a process that died before its turn had a record never ran: it ends as cut off (WK20).
  for (const w of await sql`select * from workers where machine = ${d.machine} and state = 'working' and record is null order by id` as WorkerRow[]) {
    if (STARTING.has(Number(w.id))) continue;
    await end(ends, w, { state: "failed", report: failedReport(w.name, line("workerWhyInterrupted")), reason: line("workerWhyInterrupted") }, null);
    if (w.job !== null) await sql`update jobs set stopped_at = ${d.clock.now()} where id = ${w.job} and stopped_at is null`;
  }
  // Each hand-over on its own: one whose other machine does not answer holds up nothing else (WK32). A worker still
  // ending in this process hands over its own files first.
  for (const w of await sql`select * from workers where machine = ${d.machine} and state in ('done', 'failed', 'stopped') and (folder is not null or not reported) order by id` as WorkerRow[]) {
    if (STARTING.has(Number(w.id))) continue;
    track(`worker-files:${w.id}`, async () => { await deliverLater(ends, w); await tidy(ends, w); });
  }
  track("worker-pulls", () => pulls(ends));
  await sweep(ends);
}

/**
 * The own folders a deleted chat's workers left on this machine go with the chat, also where its delete never ran: a
 * folder is named for its chat first, and a deleted chat's identity is kept (WK27 CH26).
 */
async function sweep(d: EndDeps): Promise<void> {
  if (linkFree(dirname(d.work), d.work) !== "ok") return;
  const names = readdirSync(d.work).filter((n) => /^\d+-/.test(n));
  if (!names.length) return;
  const gone = new Set((await d.sql`select chat from tombstones` as { chat: number }[]).map((t) => String(t.chat)));
  for (const n of names) if (gone.has(n.slice(0, n.indexOf("-")))) removeFolder(d, n);
}

/** Starts one waiting worker, through the gate and as a job of its chat, and ends it with what its run gave. */
async function start(d: WorkerDeps, w: WorkerRow): Promise<void> {
  const { sql, clock } = d;
  const read = readSettings(d.home.settings);
  const a = read.agents;
  const chat = await chatRow(sql, w.chat);
  if (!chat) return;
  const ends: EndDeps = { ...d, work: d.turn.work, signal: d.ending };
  // The setup it was started on, never another by itself: one gone from the settings fails it (WK26 EN12).
  const own = helperSetup(a, { person: chat.person, preset: w.preset, model: w.model });
  if (!own) return void await end(ends, w, { state: "failed", report: failedReport(w.name, line("workerWhyEngine")), reason: line("workerWhyEngine") }, null);
  // A seat runs on the logins and the fallback of the person who asked for its council, in whoever's chat (CO07 X43).
  const person = String(w.council !== null && w.asker !== null ? w.asker : chat.person);
  const mine = withLogin(a, own, own, person);
  const now = clock.now();
  // On a used-up plan it runs on its person's fallback setup when they set one, and that one can run; else it waits
  // for the plan at the gate (WK36 LG16 EN32).
  let runOn: Admitted = mine;
  let fallback = false;
  if ((await holdOf(sql, mine, now)).held) {
    const fb = fallbackOf(a, person);
    const there = fb ? withLogin(a, fb, own, person) : null;
    if (there && !(await holdOf(sql, there, now)).held) { runOn = there; fallback = true; }
  }
  const gate = { sql, clock, machine: d.machine, home: d.home };
  // A worker a person asked for passes the gate as their message would; one with no asker is background work (LG15).
  const kind = w.asker !== null ? "person" : "background";
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, d.ending]);
  const job = { chat: chat.id, kind: "worker", label: line("jobWorker", { name: w.name }), machine: d.machine, at: now, engine: runOn.preset.engine, login: runOn.login ?? null };
  let ran: Ran | null = null;
  // The worker ends within its job, so an archive or a delete waits until its report and files are where they go. A
  // refusal that holds it is the engine's own, which the gate's accounting reads after it (MS25 LG08).
  // It takes a shared slot as it is admitted, never its chat's own, and passes the gate only once it has one (SL08 SL13).
  let full = false;
  const passed = await gated(gate, runOn, kind, async (pass) => { const got = await asJob(sql, job, stop, async (_c, id) => {
    if (!(await pass())) return undefined;
    let record: number | null = null;
    // However the run ends, a throw included, its record is left to recovery, which ends a cut-off worker (WK20).
    try {
      ran = await run(d, w, chat, runOn, fallback ? mine : null, id, signal, (r) => { record = r; });
      // A seat waits only for its plan window. A refused effort ends either kind of helper with its cause (EN25).
      const refusal = line("turnEffort", { effort: runOn.preset.effort, model: runOn.model });
      const effort = ran && ran.result.ended !== "answered" && String(ran.result.reason) === String(refusal) ? runOn : null;
      if (ran) await finish(d, { ...ends, signal }, w, chat, ran, ran.result.ended !== "answered" && effort === null && ran.result.refused !== null && (w.council === null || ran.result.refused === "plan"), effort);
    } finally { if (record !== null) recordLeft(record); }
    return ran;
  }, () => clock.now());
    full = !!got?.full;
    return got?.done ?? undefined;
  }, (r) => r?.result ?? { ended: "not-started" as const, refused: null, windows: [], reason: null });
  // Held at the gate, or no slot free: it waits, and is tried again on a later tick. Its chat admitted no job: a turn of
  // the chat whose engine may still run holds it, and it waits; an archive or a delete stopped it as it closed the chat.
  if (full || ran) return;
  // A fixed worker setup cannot be repaired by changing the chat. End with a report, including when a previous
  // run established the refusal; a council seat keeps the same cause for its person's choice (WK26 EN25 CO19).
  if (await refusedEffort(sql, runOn.preset, runOn.model, d.machine)) return void await end(ends, w, await effortEnding(sql, d.machine, w, runOn), null);
  // A seat the gate holds for anything but its plan window, a refused login, a key out of credit or a failing provider,
  // has no answer, and the person chooses what follows: it is never let through again by itself (CO19 CO20 CO26).
  const refused = passed === null && w.council !== null && !(await quotaHold(sql, runOn, kind, clock.now()));
  if (!passed && !refused) return;
  const closed = (await sql`select closed from machines where machine = ${d.machine}` as { closed: boolean }[])[0]?.closed;
  if (closed || refused) await end(ends, w, { state: "failed", report: failedReport(w.name, line("workerWhyRefused")), reason: line("workerWhyRefused") }, null);
}

interface Ran { result: TurnResult; record: number; folder: string | null }

/** The worker's one turn: fresh, in its own folder, on the setup it runs on, with its record (WK03 WK11 WK31). */
async function run(d: WorkerDeps, w: WorkerRow, chat: ChatRow, runOn: Admitted, own: Admitted | null, job: number, signal: AbortSignal, opened: (record: number) => void): Promise<Ran | null> {
  const { sql, clock } = d;
  const at = clock.now();
  // Taken once, and only while nobody stopped it, nor its council: a stop that came first ended it already (WK22 CO35).
  // Each attempt starts its silence lines afresh (WK12). It runs the task and revision the claim reads, never the ones
  // its tick saw before: a correction made since runs as corrected, never the old task under the new revision (CO33).
  await sql`update jobs set worker = ${w.id} where id = ${job}`;
  const taken = (await sql`update workers w set state = 'working', job = ${job}, started_at = ${at}, output_at = ${at}, ran_on = ${runOn.id}, quiet_said = false, long_said = false
                  where id = ${w.id} and state = 'waiting' and stop_by is null
                  and (council is null or exists (select 1 from councils k where k.id = w.council and k.state = 'running')) returning *` as WorkerRow[])[0];
  if (!taken) return null;
  w = taken;
  // Vault Check reads the vault before its engine starts, as for a turn (X32).
  const vaultDeps = { ...d.turn, bun: d.turn.hub.bun, machine: d.machine };
  const record = await openRecord(sql, { owner: "worker", message: null, chat: chat.id, job, machine: d.machine, at, preset: runOn.preset, presetId: runOn.id, model: runOn.model, checked: await checkBefore(vaultDeps, Number(chat.person), signal) });
  opened(record);
  await sql`update workers set record = ${record}, records = records || ${record}::bigint where id = ${w.id}`;
  // A seat on its person's fallback is told in its council's one line (CO44).
  if (own && w.council !== null) await sql`update workers set fell_back = true where id = ${w.id}`;
  // The one line that says it runs on its person's fallback, said once (WK36).
  else if (own) {
    const a = readSettings(d.home.settings).agents;
    await sql.begin(async (tx) => {
      if (!(await tx`update workers set fallback_said = true where id = ${w.id} and not fallback_said returning id`).length) return;
      await storeLine(tx, d.apps[chat.platform], chat, "workerFallback", { name: w.name, fallback: presetName(runOn.base), provider: providerName(a, own.preset.engine) }, clock.now());
    });
  }
  // A seat goes on with its own conversation, round after round, unless it now runs on another engine, which cannot
  // keep it: a fresh one then holds the council so far (CO14 CO31 CO44). A worker is always fresh (WK03).
  const goesOn = w.council !== null && w.session !== null && w.session_engine === runOn.preset.engine;
  const setup = line("agentSetup", { engine: line(ENGINE_NAMES[runOn.preset.engine]), model: runOn.model, effort: runOn.preset.effort });
  const prompt = w.council !== null && SEATS.prompt ? [setup, await SEATS.prompt(sql, readSettings(d.home.settings).agents, w, chat, !goesOn && w.session !== null)].join("\n")
    : [setup, line("agentWorker", { name: w.name, chat: chat.name }), line("agentWorkerTask"), w.task].join("\n");
  let writes: Promise<unknown> = Promise.resolve();
  let folder: string | null = null;
  const result = await runTurn(d.turn, {
    preset: runOn.preset, model: runOn.model, prompt, person: String(chat.person), vault: vaultPath(d.home, Number(chat.person)),
    session: goesOn ? w.session : null, chat: chat.id, worker: Number(w.id), record, signal, job, ...(runOn.login ? { login: runOn.login } : {}),
  }, DRIVERS[runOn.preset.engine], undefined, (dir) => {
    folder = basename(dir);
    writes = writes.then(() => sql`update workers set folder = ${basename(dir)} where id = ${w.id}`);
  }, (raw) => {
    // Every event as its engine reported it, the commands' output among them, for its own page (WK17); any of it is
    // output, so the quiet time starts again (WK12).
    const now = clock.now();
    writes = writes.then(() => sql`with kept as (insert into worker_events (worker, event) values (${w.id}, ${JSON.stringify(cleaned(withoutPictures(raw)))}::text::jsonb))
      update workers set output_at = ${now} where id = ${w.id}`);
  });
  await writes.catch(() => {});
  if (w.council !== null && result.session) await sql`update workers set session = ${result.session}, session_engine = ${runOn.preset.engine} where id = ${w.id}`;
  // The worker's writes end as a turn's do, and wait in the home for their line with Undo in the chat; a Stop ends the
  // worker, never its writes' end, and writes not ended keep its record and folder for its recovery (SZ17 X32).
  if (folder) await settleWrites(vaultDeps, { person: Number(chat.person), chat: Number(chat.id), folder, record, signal: d.ending });
  return { result, record, folder };
}

/** An engine's event without the bytes of a picture it holds, which no page shows: they are megabytes a picture. */
function withoutPictures(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutPictures);
  if (!v || typeof v !== "object") return v;
  const { type, data } = v as { type?: unknown; data?: unknown };
  const picture = (type === "base64" || type === "image") && typeof data === "string";
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, picture && k === "data" ? "" : withoutPictures(x)]));
}

/**
 * Keep the engine's exact cause for council readers, and tell the requesting chat what the engine takes and where the
 * refused effort was chosen: the effort of the preset it ran on (WK26).
 */
async function effortEnding(sql: SQL, machine: string, w: Pick<WorkerRow, "name">, runOn: Admitted): Promise<Ending> {
  const cause = line("turnEffort", { effort: runOn.preset.effort, model: runOn.model });
  return { state: "failed", reason: cause, report: failedReport(w.name, line("workerEffortRepair", { cause: await effortCause(sql, runOn.preset, runOn.model, machine) })) };
}

/** What a worker's run comes to: its result, back to waiting on a refusal that held it, or why it has no result (WK12 WK20). */
async function finish(d: WorkerDeps, ends: EndDeps, w: WorkerRow, chat: ChatRow, r: Ran, held: boolean, effort: Admitted | null = null): Promise<void> {
  const { sql } = d;
  const res = r.result;
  // A refused login or a used-up plan before any tool action holds it, as it holds a message: it waits for the cause to
  // go and starts again, never on another setup by itself (MS25 WK26 WK36). A Stop, or its chat closing, came first and
  // is settled first, under the chat's row, which closing the chat holds too (WK22 WK30 WK33).
  if (held && res.ended !== "answered" && !res.tools.length) {
    const back = await sql.begin(async (tx) => {
      const c = (await tx`select state from chats where id = ${chat.id} for update` as { state: string }[])[0];
      const now = (await tx`select stop_by, job from workers where id = ${w.id} for update` as { stop_by: string | null; job: number | null }[])[0];
      // The job's row too, read only once it is held: a Stop of the job that came before is seen, and one after it
      // finds the attempt ended with the move back to waiting, so it never marks a job nothing runs in any more.
      const job = now?.job == null ? null : (await tx`select stop_asked from jobs where id = ${now.job} for update` as { stop_asked: boolean }[])[0];
      // The Board's Stop asks its job, the runtime's stop and the job's own stopper abort its signal: each is a stop.
      if (c?.state !== "open" || now?.stop_by || job?.stop_asked || ends.signal?.aborted) return false;
      await tx`update turn_records set ended = coalesce(ended, 'held'), decided = 'held', folder = null where id = ${r.record} and decided is null`;
      await tx`update workers set state = 'waiting', job = null, record = null, started_at = null, folder = null where id = ${w.id} and state = 'working'`;
      if (now?.job != null) await tx`update jobs set stopped_at = ${d.clock.now()} where id = ${now.job} and stopped_at is null`;
      return true;
    });
    if (back) {
      if (r.folder && !(await owned(sql, r.folder))) removeHelper(ends, r.folder);
      return;
    }
  }
  let e: Ending;
  // A seat that answers with nothing has no answer, and the person chooses what follows (CO19).
  if (res.ended === "answered" && w.council !== null && !res.text.trim()) e = { state: "failed", report: failedReport(w.name, line("councilWhyEmpty")), reason: line("councilWhyEmpty") };
  else if (res.ended === "answered") e = { state: "done", result: res.text.trim(), report: res.text.trim() };
  else if (effort !== null) e = await effortEnding(sql, d.machine, w, effort);
  else if (w.council !== null && res.refused !== null && !res.tools.length) e = { state: "failed", report: failedReport(w.name, line("workerWhyRefused")), reason: line("workerWhyRefused") };
  else if (res.ended === "stopped" || res.ended === "no-session" || (held && !res.tools.length)) e = await cutEnding(sql, w);
  else if (res.ended === "not-started" || res.ended === "timeout") e = { state: "failed", report: failedReport(w.name, line("workerWhyEngine")), reason: line("workerWhyEngine") };
  else e = { state: "failed", report: failedReport(w.name, line("workerWhyInterrupted")), reason: line("workerWhyInterrupted") };
  await end(ends, w, e, { id: r.record, folder: r.folder, ended: res.ended === "answered" ? "answered" : res.ended === "stopped" ? "stopped" : "cut" }, true);
}

/** How a worker its engine left ends: as the one who stopped it asked, else as its chat stands, else cut off (WK20 WK22 WK27 WK30 WK33). */
async function cutEnding(sql: SQL, w: Pick<WorkerRow, "id" | "name" | "chat">): Promise<Ending> {
  const s = (await sql`select w.stop_by, j.stop_by as job_by from workers w left join jobs j on j.id = w.job where w.id = ${w.id}` as { stop_by: string | null; job_by: string | null }[])[0];
  const by = s?.stop_by ?? s?.job_by ?? null;
  const now = await chatRow(sql, w.chat);
  if (by === "board" || by === "chat" || by === "council") return { state: "stopped", report: stoppedReport(w.name, by) };
  if (!now || now.state === "deleting") return { state: "failed", report: failedReport(w.name, line("workerWhyDeleted")), reason: line("workerWhyDeleted") };
  if (now.state === "archiving" || now.state === "archived") return { state: "stopped", report: stoppedReport(w.name, "chat"), reason: line("workerWhyArchived") };
  return { state: "failed", report: failedReport(w.name, line("workerWhyInterrupted")), reason: line("workerWhyInterrupted") };
}

/**
 * The output files a worker left in its own folder: every regular file in its output folder and in the folders inside
 * it, by its path there, none behind a link, which is never followed (WK32).
 */
function outputs(d: EndDeps, folder: string | null): string[] {
  if (!folder || basename(folder) !== folder) return [];
  const out = join(d.work, folder, "output");
  const found: string[] = [];
  const walk = (rel: string) => {
    const at = rel ? join(out, rel) : out;
    if (linkFree(d.work, at) !== "ok") return;
    for (const n of readdirSync(at)) {
      const e = lstatSync(join(at, n), { throwIfNoEntry: false });
      const path = rel ? `${rel}/${n}` : n;
      if (e?.isFile()) found.push(path);
      else if (e?.isDirectory()) walk(path);
    }
  };
  walk("");
  return found.sort();
}

/**
 * Ends a worker once, in one transaction with its record: its state, its report, its output files to hand over, and
 * how long its own folder is kept (WK09 WK12 WK20 WK35). Then its files go to its chat's folder and its report follows.
 */
export async function end(d: EndDeps, w: WorkerRow, e: Ending, rec: { id: number; folder: string | null; ended: string } | null, inJob = false): Promise<void> {
  const at = d.clock.now();
  const s = readSettings(d.home.settings).settings;
  const folder = rec?.folder ?? w.folder;
  // A chat being deleted gets nothing handed over: its worker's own folder goes at once, as its rows go with it (WK27).
  const chat = (await d.sql`select state from chats where id = ${w.chat}` as { state: string }[])[0];
  const deleted = !chat || chat.state === "deleting";
  const files = deleted ? [] : outputs(d, folder);
  const keep = e.state === "done" ? null : new Date(at.getTime() + s.failedHelperDays * 86_400_000);
  const ended = await d.sql.begin(async (tx) => {
    const row = (await tx`update workers set state = ${e.state}, result = ${e.result ?? null}, reason = ${e.reason ?? null}, report = ${e.report}, ended_at = ${at},
                          folder = ${folder}, keep_until = ${keep}, asking = '{}' where id = ${w.id} and state in ('waiting', 'working') returning *` as WorkerRow[])[0];
    if (rec) await tx`update turn_records set ended = coalesce(ended, ${rec.ended}), decided = 'worker', folder = null where id = ${rec.id} and decided is null`;
    if (!row) return null;
    for (const name of files) await tx`insert into worker_files (worker, name) values (${w.id}, ${name})`;
    return row;
  });
  if (!ended) return;
  if (deleted) {
    if (folder) removeFolder(d, folder);
    await d.sql`update workers set folder = null where id = ${w.id}`;
    return;
  }
  // Inside its own job it hands its files over now; else, as after a restart, the tick does, as a file job (WK32 CH17).
  if (!inJob) return;
  await deliver(d, ended);
  await tidy(d, ended);
}

/** Whether a turn whose writes have not ended owns a folder, which then stays until they have (X32). */
const owned = async (sql: SQL, folder: string) => (await sql`select 1 from turn_records where unsettled = ${folder} limit 1`).length > 0;

/** A helper's own folder removed by the Hub by itself: only while the Finished helpers permission allows it (WK14 X08). */
function removeHelper(d: Pick<EndDeps, "work" | "home">, name: string): boolean {
  if (readSettings(d.home.settings).settings.finishedHelpers !== "on") return false;
  removeFolder(d, name);
  return true;
}

/** Removes a worker's own folder from the work folder, by its name there, never through a link (WK14 WK27 WK35). */
function removeFolder(d: Pick<EndDeps, "work">, name: string): void {
  if (basename(name) !== name || name === "." || name === "..") return;
  const way = linkFree(dirname(d.work), d.work);
  if (way === "refused") return;
  const at = join(d.work, name);
  if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) { rmSync(at); return; }
  rmSync(at, { recursive: true, force: true });
}

/**
 * A worker's own folder goes once every file it made has left it: a finished one's when it ends, as Finished helpers
 * says (WK14); a failed or stopped one's after Failed helper files kept (WK35). Its report, commands and cost stay.
 */
export async function tidy(d: EndDeps, w: WorkerRow): Promise<void> {
  if (!w.folder || await owned(d.sql, w.folder)) return;
  if ((await d.sql`select 1 from worker_files where worker = ${w.id} and placed is null`).length) return;
  if (w.state !== "done" && !(w.keep_until && new Date(w.keep_until) <= d.clock.now())) return;
  if (!removeHelper(d, w.folder)) return;
  await d.sql`update workers set folder = null where id = ${w.id}`;
}

/** The two silence lines, once each per attempt, on the clock; nothing stops. A worker waiting for a press is not silent (WK12 WK34). */
async function silences(d: WorkerDeps): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const now = d.clock.now();
  const rows = await d.sql`select * from workers where machine = ${d.machine} and state = 'working' and (not quiet_said or not long_said) order by id` as WorkerRow[];
  for (const w of rows) {
    // Waiting for a press on any question it asked counts like a running tool: the quiet time starts again once the
    // last is answered.
    if (w.asking.length) { await d.sql`update workers set output_at = ${now} where id = ${w.id}`; continue; }
    const quiet = !w.quiet_said && w.output_at && now.getTime() - new Date(w.output_at).getTime() >= s.quietLine * 60_000;
    const long = !w.long_said && w.started_at && now.getTime() - new Date(w.started_at).getTime() >= s.longAttemptLine * 60_000;
    if (!quiet && !long) continue;
    const chat = await chatRow(d.sql, w.chat);
    if (!chat) continue;
    // A seat's lines name its council and say how to end it: the person says stop (CO17).
    const label = w.council === null ? null : (await d.sql`select label from councils where id = ${w.council}` as { label: string }[])[0]?.label ?? "";
    await d.sql.begin(async (tx) => {
      if (quiet && (await tx`update workers set quiet_said = true where id = ${w.id} and not quiet_said returning id`).length) {
        if (label === null) await storeLine(tx, d.apps[chat.platform], chat, "workerQuiet", { name: w.name, minutes: s.quietLine }, now);
        else await storeLine(tx, d.apps[chat.platform], chat, "councilQuiet", { label, name: w.name, minutes: s.quietLine }, now);
      }
      if (long && (await tx`update workers set long_said = true where id = ${w.id} and not long_said returning id`).length) {
        if (label === null) await storeLine(tx, d.apps[chat.platform], chat, "workerLong", { name: w.name, minutes: s.longAttemptLine }, now);
        else await storeLine(tx, d.apps[chat.platform], chat, "councilLong", { label, name: w.name, minutes: s.longAttemptLine }, now);
      }
    });
  }
}

// ---- A cut-off worker (WK20) ----

/**
 * A worker's record that its process left: a worker is cut off, never carried on by itself, unlike a chat (CT). Once
 * its engine is shown gone it ends as failed, or stopped when a Stop or its chat's archive came first, its files handed
 * over and its own folder kept as any failed worker's. An engine that outlived its Hub in a group this boot shows
 * running gets a stopper on its job: a Stop, an archive or a delete ends that group, waits for it to go and ends the
 * worker within its job. A group not shown as this boot's keeps its hold (CT17).
 */
/**
 * How a recovered record ends its worker: a seat keeps the answer its record holds, written before the cut, as its
 * council's, and the conversation its record names, which a retry goes on with (CO20 CO21 CT01); an empty one is no
 * answer (CO19); else as it was cut off.
 */
async function recovered(sql: SQL, w: WorkerRow, rec: RecordRow): Promise<{ e: Ending; ended: string }> {
  if (w.council === null) return { e: await cutEnding(sql, w), ended: "cut" };
  if (rec.session) await sql`update workers set session = ${rec.session}, session_engine = ${rec.preset.engine} where id = ${w.id}`;
  const saved = savedAnswer(rec);
  if (saved?.text.trim()) return { e: { state: "done", result: saved.text.trim(), report: saved.text.trim() }, ended: "answered" };
  // One written down empty is no answer (CO19).
  if (saved) return { e: { state: "failed", report: failedReport(w.name, line("councilWhyEmpty")), reason: line("councilWhyEmpty") }, ended: "answered" };
  return { e: await cutEnding(sql, w), ended: "cut" };
}

registerOwner("worker", {
  async decide(d, rec, mayRun) {
    const w = (await d.sql`select * from workers where record = ${rec.id}` as WorkerRow[])[0];
    const ends: EndDeps = { sql: d.sql, clock: d.clock, machine: d.machine, home: homeAt(dirname(d.settingsFile)), apps: d.apps, work: d.work };
    if (mayRun) {
      const group = survivor(await d.boot(), rec);
      if (w && group !== null && rec.job !== null) {
        adopt(Number(rec.job), d.machine, async () => {
          if (!(await stopRecoveredEngine(d.sql, d.machine, rec.boot!, group, { job: rec.job, record: Number(rec.id) }))) return;
          const now = await workerOf(d.sql, w.id);
          if (now) { const r = await recovered(d.sql, now, rec); await end(ends, now, r.e, { id: rec.id, folder: rec.folder, ended: r.ended === "cut" ? "stopped" : r.ended }, true); }
        });
      }
      return;
    }
    // Gone by itself: its job is the recovery's to end again.
    if (rec.job !== null) release(Number(rec.job));
    if (!w) { await d.sql`update turn_records set decided = 'worker', folder = null where id = ${rec.id} and decided is null`; return; }
    const r = await recovered(d.sql, w, rec);
    await end(ends, w, r.e, { id: rec.id, folder: rec.folder, ended: r.ended });
  },
  async choose() { /* A worker asks no cut-off question. */ },
  async retire(d, rec) {
    const w = (await d.sql`select * from workers where record = ${rec.id}` as WorkerRow[])[0];
    await d.sql.begin(async (tx) => {
      if (w) await tx`update workers set state = 'failed', reason = ${line("workerWhyInterrupted")}, report = ${failedReport(w.name, line("workerWhyInterrupted"))}, ended_at = ${d.clock.now()}, folder = null
                      where id = ${w.id} and state in ('waiting', 'working')`;
      await tx`update turn_records set decided = 'worker', folder = null where id = ${rec.id} and decided is null`;
      if (w) await reportIfReady(tx, w.id, d.clock.now());
    });
  },
  async question() { return { shows: "", what: "" }; },
});


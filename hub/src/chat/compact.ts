import { HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import type { SQL } from "bun";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { runTurn } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { effortCause, refusedEffort } from "../engines/efforts.ts";
import { compactionOfPreset, presetId, roomOf, type Agents, type Preset } from "../engines/presets.ts";
import { vaultPath } from "../home.ts";
import { compactionText, harvestModeOf, readSettings, type Compaction } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { answeredTo, harvestable, REPORTS, sizeOf, talkOf, tokensOf, unharvested, coveredTalk, harvestEnded, harvestModelOf, type Talk } from "./harvest.ts";
import { asJob, betweenTurns, type NewJob } from "./jobs.ts";
import { leaveLine } from "../slots/slots.ts";
import { cannotStart, chatOf, done, kindDeps, request, say, stepTo, type LifeDeps, type Once, type RequestRow } from "./lifecycle.ts";
import { HUB_LINES, LIMITS } from "./app.ts";
import { storeLine, type ChatRow, type HarvestFailure } from "./posts.ts";
import { ask, registerKind, type Choice, type QuestionRow } from "./questions.ts";
import { resolveChange, setupOf, type Asked, type Resolved, type Setup } from "./setup.ts";
import { freshStart } from "./turns.ts";
import { freshStep } from "./cutoff.ts";
import { admit, effectiveSetup, fallbackGone, fallbackOf, gated, holdOf, waitCause, withLogin, type Admitted } from "../logins/state.ts";
import { moved, moveFailSaid, moveKind } from "../logins/fallback.ts";

// Compacting a chat (CH41 to CH51) and changing its setup (EN15 EN22), on the chat's own machine: one conversation-
// changing request at a time per chat, a compact's harvest first where the rules ask for one, then a handover the
// fresh conversation starts from. An engine change's talk is harvested after it, with the chat open. A chat set to never
// harvest is harvested by none of them (HV05).

/** The compactions and setup changes of this machine's chats, the oldest request of each chat first (CH44). */
export async function compactions(d: LifeDeps, once: Once): Promise<void> {
  for (const r of await d.sql`select distinct on (r.chat) r.* from requests r join chats c on c.id = r.chat
                              where r.state = 'open' and r.kind in ('compact', 'change', 'fresh') and c.machine = ${d.machine} order by r.chat, r.id` as RequestRow[]) {
    if (r.kind === "fresh") await freshStep({ ...d, settingsFile: d.home.settings }, r, betweenTurns);
    else await compactStep(d, r, once);
  }
  await bySetting(d);
  await suggest(d);
}

/** The compaction a chat follows: its preset's, else the household's (CH49 EN03); a chat has none of its own. */
export function compactionOf(preset: Pick<Preset, "compaction"> | null | undefined, household: Compaction): Compaction {
  return (preset && compactionOfPreset(preset)) ?? household;
}

/** The size a compaction by setting starts at, in tokens: a share of the room, or the size, or the room less a tenth when the room is not larger (CH49). */
export function compactAt(c: Compaction, room: number): number | null {
  if (c.mode === "share") return Math.floor(room * c.percent / 100);
  if (c.mode === "size") return room <= c.tokens ? Math.floor(room * 0.9) : c.tokens;
  return null;
}

/** The chats of this machine that may compact by their setting now, never during a turn (CH49 CH51). */
async function bySetting(d: LifeDeps): Promise<void> {
  const read = readSettings(d.home.settings);
  const now = d.clock.now();
  const chats = await d.sql`select * from chats c where machine = ${d.machine} and state = 'open' and gone_at is null
                            and not exists (select 1 from requests r where r.chat = c.id and r.state = 'open' and r.kind in ('compact', 'change', 'fresh'))` as ChatRow[];
  for (const chat of chats) {
    const setup = setupOf(read.agents, chat);
    if (!setup) continue;
    const c = compactionOf(setup.preset, read.settings.compaction);
    if (c.mode === "off") continue;
    // One that failed is not tried again until a message comes or the setting changes; a person's ask always runs (CH49).
    if (chat.compact_failed_at && chat.compact_failed_on === compactionText(c)
      && !(await d.sql`select 1 from messages where chat = ${chat.id} and (kind = 'person' or kind = any(${d.sql.array(REPORTS, "text")})) and received_at > ${chat.compact_failed_at} and outcome is distinct from 'withdrawn' and reached(kind, id) limit 1`).length) continue;
    let due = false;
    if (c.mode === "quiet") {
      const quiet = chat.last_message_at !== null && now.getTime() - new Date(chat.last_message_at).getTime() >= c.minutes * 60_000;
      due = quiet && (await d.sql`select 1 from messages where chat = ${chat.id} and (kind = 'person' or kind = any(${d.sql.array(REPORTS, "text")})) and id > ${chat.compacted_to ?? 0} and outcome is distinct from 'withdrawn' and reached(kind, id) limit 1`).length > 0;
    } else due = (await sizeOf(d.sql, chat)) >= compactAt(c, roomOf(setup.preset))!;
    if (due) await request(d.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: now });
  }
}

/** A chat that does not compact by itself suggests one once, when its conversation passes the suggest share of its model's room (CH48). */
async function suggest(d: LifeDeps): Promise<void> {
  const read = readSettings(d.home.settings);
  for (const chat of await d.sql`select * from chats where machine = ${d.machine} and state = 'open' and not suggested and gone_at is null` as ChatRow[]) {
    const setup = setupOf(read.agents, chat);
    if (!setup || compactionOf(setup.preset, read.settings.compaction).mode !== "off") continue;
    if ((await sizeOf(d.sql, chat)) * 100 <= roomOf(setup.preset) * read.settings.suggestShare) continue;
    await d.sql`update chats set suggested = true where id = ${chat.id}`;
    await say(d, chat, "lineSuggestCompact", { share: read.settings.suggestShare });
  }
}

/**
 * A compact, or an engine change, which runs the same steps but harvests afterwards (CH41 to CH46 EN22). Asked by a person with talk the vault
 * lacks, the chat first offers a harvest (CH43); by the setting it always harvests first (CH49). A chat set to never harvest
 * does neither and compacts with no harvest (HV05). It waits for a running turn to end, and a message meanwhile waits for
 * it (CH44). The engines the Hub runs have no documented way to compact
 * a conversation without a screen, so each goes on in a fresh conversation from a handover that names what the harvest
 * saved (CH46).
 */
async function compactStep(d: LifeDeps, r: RequestRow, once: Once): Promise<void> {
  const at = d.clock.now();
  const chat = await chatOf(d.sql, r.chat);
  if (!chat) { await done(d.sql, r, at); return; }
  const read = readSettings(d.home.settings);
  const a = read.agents;
  // Its harvest as the step starts, its own or the household's (HV05 HV42).
  const never = harvestModeOf(chat, read.settings) === "never";
  // A move to or from the person's fallback is an engine change the Hub makes, not one asked of the chat's own setup;
  // one the chat no longer needs is done (EN32).
  const move = r.args.fallback === "on" || r.args.fallback === "off" ? await moveOf(d, a, chat, r.args.fallback, r.args.preset) : null;
  if (move === "done") { await done(d.sql, r, at); return; }
  // A change is worked out against the chat's setup as it is now, after every change asked before it (EN15 EN22).
  const active = effectiveSetup(a, chat);
  const change = r.kind === "change" && !move ? resolveChange(a, chat, r.args as Asked) : null;
  if (change && "refused" in change) {
    await done(d.sql, r, at);
    await say(d, chat, "lineSetupChangeRefused", { chat: chat.name, reason: change.refused });
    return;
  }
  const fresh = !!change?.engine && await untouched(d.sql, chat);
  if (change && (!change.engine || fresh)) {
    // A model or effort change keeps the conversation and applies from the next reply (EN15): no turn is admitted from
    // the ask on, and it applies once a running turn has settled. An archived chat runs none, so it applies at once (BD54).
    // So does another engine on a chat nobody has talked in: there is nothing to save or to hand over (EN22).
    const to = change.to;
    const applied = await betweenTurns(d.sql, chat.id, async (tx) => {
      // The conversation goes on under the approved setup, replacing any fallback; only an engine change starts a fresh one (EN12 EN15).
      await tx`update chats set preset = ${to.preset}, model = null, effort = null, engine = ${to.engine},
               fallback = null, session_login = case when session is null then null else ${chat.session_login ?? active?.login ?? HOUSEHOLD_LOGIN} end,
               session_preset = case when session is null then session_preset else ${to.id} end where id = ${chat.id}`;
      await done(tx, r, at);
    });
    // Nobody has written there yet, so a line about its engine would be the channel's first words; the Board shows it.
    if (applied && !fresh) await say(d, chat, "lineSetupChangeDone", { chat: chat.name, parts: change.parts });
    return;
  }
  if (chat.state !== "open") {
    // An engine change of an archived chat waits for its reopen, which its handover needs (BD54 EN22).
    if (r.kind !== "change" || (chat.state !== "archived" && chat.state !== "archiving")) await done(d.sql, r, at);
    return;
  }
  // A chat whose channel is gone takes no new work: its compact or engine change waits for the reconnect (CH37).
  if (chat.gone_at && r.step === null) return;
  if (r.step === null) {
    if (r.kind === "compact" && r.args.by !== "setting" && !never) {
      if (await unharvested(d.sql, chat)) {
        const q = await ask(kindDeps(d), { chat: chat.id, person: r.person ?? chat.person, kind: "compact-first", shows: line("lineCompactFirst"),
          buttons: [{ label: line("buttonHarvestFirst"), role: "choice" }, { label: line("buttonCompactWithout"), role: "choice" }] }, at);
        await stepTo(d.sql, r, "asking", { question: q });
      } else await closeTurns(d.sql, r, "waiting", { harvest: false });
    } else await closeTurns(d.sql, r, "waiting", { harvest: r.kind === "compact" && r.args.by === "setting" && !never });
    return;
  }
  if (r.step === "asking") {
    const q = (await d.sql`select * from questions where id = ${r.args.question}
                           and (state <> 'open' or harvested = state || ':' || version)` as QuestionRow[])[0];
    if (!q) return;
    if (q.state === "open") {
      // A harvest can cover the question while it waits. Removing it adds no new conversation (CH43).
      if (await unharvested(d.sql, chat)) return;
      await d.sql.begin(async tx => {
        if (!(await tx`update questions set state = 'stale', decided_at = ${at}, done_at = ${at}, subject = '{"away":true}',
                        harvested = 'stale:' || version where id = ${q.id} and state = 'open' returning id`).length) return;
        await tx`update chats set changing = true where id = ${chat.id}`;
        await stepTo(tx, r, "waiting", { harvest: false });
      });
      return;
    }
    if (q.state !== "chosen") { await done(d.sql, r, at); return; }
    await closeTurns(d.sql, r, "waiting", { harvest: q.answer === line("buttonHarvestFirst") });
    return;
  }
  if (r.step === "waiting") {
    // The compact waits for a running turn, and no turn of the chat is admitted until it is done (CH44).
    await betweenTurns(d.sql, chat.id, (tx) => stepTo(tx, r, "harvesting"));
    return;
  }
  once(`compact:${chat.id}`, () => compactRun(d, chat, r, change, move));
}

/**
 * A move of a chat to or from its person's fallback: the setup it goes to, or "done" when it is no longer one to make.
 * A queued move is checked again as it runs: to the fallback only while the chat's own plan is held and that is still
 * its person's fallback, back only once the plan is no longer held and its fallback is still there to leave (EN12 EN32).
 */
interface Move { way: "on" | "off"; to: Setup }
async function moveOf(d: LifeDeps, a: Agents, chat: ChatRow, way: "on" | "off", preset: unknown): Promise<Move | "done"> {
  const own = setupOf(a, chat);
  if (!own) return "done";
  const person = String(chat.person);
  const held = (await holdOf(d.sql, withLogin(a, own, own, person), d.clock.now())).held;
  if (way === "on") {
    const fb = fallbackOf(a, person);
    return !chat.fallback && held && fb && fb.id === preset ? { way, to: fb } : "done";
  }
  return chat.fallback && !fallbackGone(a, chat) && !held ? { way, to: own } : "done";
}

/** Whether a chat has no conversation at all: no message, no session and no handover it goes on from (EN22). */
async function untouched(sql: SQL, chat: ChatRow): Promise<boolean> {
  return !chat.session && !chat.handover && !(await sql`select 1 from messages where chat = ${chat.id} limit 1`).length;
}

/** A step after which the chat admits no new turn until the request is done; a turn running then goes on to its end (CH44 EN15). */
async function closeTurns(sql: SQL, r: RequestRow, step: string, args: Record<string, unknown> = {}): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`update chats set changing = true where id = ${r.chat}`;
    await stepTo(tx, r, step, args);
  });
}

/** The last message a chat holds: with `taken`, the last one its conversation was given (CH43 CH44). */
const lastMessage = async (sql: SQL, chat: number, taken = false): Promise<number> =>
  Number((await sql`select coalesce(max(id), 0) as n from messages where chat = ${chat} and (taken or not ${taken})` as { n: string }[])[0]!.n);

export type Harvest =
  /**
   * No slot for it now, or it gave its slot to a person's message, or the Hub is stopping, or its chat is being
   * archived or deleted: it runs again later (SL13 SL17 HV29).
   */
  | { end: "waits" }
  /** The gate admits no run of its setup now. */
  | { end: "held" }
  | { end: "refused" }
  | { end: "failed"; why?: string; failure?: HarvestFailure; said?: string }
  /** `cover` marks the talk it read as saved. */
  | { end: "saved"; saved: string[]; cover: (tx: SQL) => Promise<void> };

/**
 * Harvests a chat's talk answered so far into the vault, on the setup given (CH43 CH49 EN22), from the point a person
 * named when `since` is given (HV38).
 */
export async function harvested(d: LifeDeps, chat: ChatRow, runOn: Admitted, kind: "person" | "background", job: Pick<NewJob, "chat" | "machine" | "engine" | "login" | "waiter">, yields: boolean, since: Date | null = null, quiet = false): Promise<Harvest> {
  const { sql, clock } = d;
  // Up to the first message still waiting, which with one that comes meanwhile is not in the vault (CH43).
  const upTo = await answeredTo(sql, chat.id);
  let talk: Talk[] = [];
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, d.ending]);
  // A harvest gives its slot to a person's message that needs it, and runs again later; the one before a compact by
  // setting never does, since its chat is full (SL17 HV32).
  let id: number | null = null;
  const ran = await gated({ sql, clock, machine: d.machine, home: d.home }, runOn, kind, async (pass) => {
    const got = await asJob(sql, { ...job, kind: "harvest", label: line("jobHarvest"), at: clock.now(), yields }, stop, async (_c, made) => {
      id = made;
      if (!(await pass())) return undefined;
      talk = await talkOf(sql, chat, upTo, null, since);
      return await d.harvester.run(chat, runOn, signal, talk, made, quiet);
    }, () => clock.now());
    return got?.done;
  }, (h) => ({ ended: h.ok ? "answered" : "failed", refused: h.refused ?? null, windows: h.windows ?? [], reason: h.why ?? null, keyRevision: h.keyRevision }));
  if (!ran) return { end: "held" };
  if (id === null || d.ending.aborted || (await sql`select 1 from jobs where id = ${id} and stop_by = 'slot'`).length) return { end: "waits" };
  if ((await sql`select 1 from chats where id = ${chat.id} and state in ('archiving', 'deleting')`).length) return { end: "waits" };
  if (ran.refused) return { end: "refused" };
  const h = ran.done;
  if (!h?.ok || signal.aborted) return { end: "failed", why: h?.why, ...(h?.failure ? { failure: h.failure, said: h.said } : {}) };
  // Only the snapshot Core saved is covered. A question changed meanwhile remains due for the next harvest. A harvest
  // again from an earlier point never moves the mark back (HV38).
  return { end: "saved", saved: h.saved, cover: async (tx) => {
    await tx`update chats set harvested_to = greatest(coalesce(harvested_to, 0), ${upTo}) where id = ${chat.id}`;
    await coveredTalk(tx, talk);
  } };
}

async function compactRun(d: LifeDeps, chat: ChatRow, r: RequestRow, change: Resolved | null, move: Move | null): Promise<void> {
  const { sql, clock } = d;
  const read = readSettings(d.home.settings);
  const a = read.agents;
  // The setup the chat runs on now, its fallback's while it is on that, with the login its turns run on (EN32 LG02).
  const old = effectiveSetup(a, chat);
  const own = setupOf(a, chat);
  const fail = async (reason: Line) => {
    // A runtime that stops leaves the request as it is, and the next start runs it again.
    if (d.ending.aborted) return;
    // A move that failed says until when its plan is held, so it is not asked again before (EN32).
    if (move) await stepTo(sql, r, "failed", { until: own ? (await holdOf(sql, withLogin(a, own, own, String(chat.person)), clock.now())).until?.toISOString() ?? null : null });
    await done(sql, r, clock.now());
    if (r.args.by === "setting") {
      await sql`update chats set compact_failed_at = ${clock.now()}, compact_failed_on = ${compactionText(compactionOf(own?.preset, read.settings.compaction))} where id = ${chat.id}`;
    }
    // A move that failed says why as any engine change does, once until a move of the chat completes (EN22 EN32).
    if (move && !(await moveFailSaid(sql, chat.id, chat.person, move.way, clock.now()))) return;
    if (r.kind === "change") await say(d, chat, "lineSetupChangeRefused", { chat: chat.name, reason });
    else await say(d, chat, "lineNoCompact", { chat: chat.name, reason });
  };
  // A full chat must harvest even beyond the background threshold (HV25 HV32). Login and plan holds still apply.
  const kind = move ? await moveKind(sql, chat.id) : "person";
  // An engine change whose old setup cannot run now, by the same check a turn makes before its start and by the gate,
  // writes its handover on the new one, so a used-up plan, a refused login, a key with no credit, a failing
  // provider or a missing program never blocks it (EN22 EN32).
  const next = move ? move.to : change ? setupOf(a, { person: chat.person, preset: change.to.preset }) : null;
  const gate = { sql, clock, machine: d.machine, home: d.home };
  const free = !!old && !(await cannotStart(d, a, old, d.machine, chat.person)) && (await admit(gate, old, kind, false));
  const runOn: Admitted | null = next && !free ? withLogin(a, next, own ?? next, String(chat.person)) : old;
  if (!runOn) { await fail(line("lineNoPreset")); return; }
  // A compact's harvest and every handover pass the gate every engine run passes: a change waits there for its setup to run,
  // a compact that cannot run now says why (LG15 LG16 MS25).
  const held = async () => {
    // Held by the gate, it does not wait for a slot meanwhile (SL13).
    await leaveLine(sql, { request: Number(r.id) });
    if (d.ending.aborted) return;
    // A held change makes way for a newer setup choice of its chat, which runs next; else nothing could unblock the
    // chat while the cause lasts, since its changes run oldest first. A move to or from the fallback is no choice of
    // anyone's, so it never ends a change a person chose (EN15 CH44 EN32).
    if (r.kind === "change" && (await sql`select 1 from requests where chat = ${chat.id} and kind = 'change' and state = 'open' and id > ${r.id} and args->>'fallback' is null limit 1`).length) {
      return void await done(sql, r, clock.now(), "replaced");
    }
    // An effort its engine refused ends the work, named with what the engine takes, as no message waits on it: no
    // waiting would change the engine's answer (EN15 EN25).
    if (await refusedEffort(sql, runOn.preset, runOn.model, d.machine)) return void await fail(await effortCause(sql, runOn.preset, runOn.model, d.machine));
    const why = await waitCause(sql, read, chat, clock.now(), kind, runOn);
    const reason = why ? line(why.key, why.slots as never) : line("reasonBackgroundWaits");
    if (r.kind !== "change") { await fail(reason); return; }
    // The request stays pending. Its actual running setup supplies the cause, including while moving to a fallback.
    // A retry countdown is not a new cause; a different refusal or reset is (X04 X35).
    const cause = `held:${runOn.id}:${JSON.stringify(why ? { ...why, slots: { ...why.slots, seconds: undefined } } : null)}`;
    await sql.begin(async (tx) => {
      const claimed = await tx`update requests set told = told || ${tx.array([cause], "text")}
        where id = ${r.id} and state = 'open' and not (${cause} = any(told)) returning id`;
      if (claimed.length) await say({ ...d, sql: tx }, chat, "lineSetupChangeHeld", { chat: chat.name, reason });
    });
  };
  // Work that finds no slot waits in line as its request, after every person's message (SL13 SL23).
  const job = { chat: chat.id, machine: d.machine, engine: runOn.preset.engine, login: runOn.login ?? null,
                waiter: { request: Number(r.id), person: false, since: new Date(r.asked_at) } };
  // Waiting for a slot leaves the request as it is, and the next pass asks again (SL13).
  let full = false;
  let saved: string[] = Array.isArray(r.args.saved) ? r.args.saved : [];
  // An engine change never waits for the vault: the Hub holds the talk, and saves it once the chat is open again (EN22).
  // A chat set to never harvest is checked as the harvest would start, so a switch made after the ask still holds (HV05).
  const never = harvestModeOf(chat, read.settings) === "never";
  const harvest = r.kind === "compact" && !!r.args.harvest && !never && await harvestable(sql, chat);
  if (harvest && !Array.isArray(r.args.saved)) {
    // The harvest runs on the person's harvest model, the handover on the chat's own (HV31).
    const h = await harvested(d, chat, { ...runOn, model: harvestModelOf(a.people, chat.person) || runOn.model }, kind, job, r.args.by !== "setting");
    if (h.end === "waits") return;
    if (h.end === "held") { await held(); return; }
    // A refusal leaves the request, to be run once the cause is gone (MS25 LG08).
    if (h.end === "refused") return;
    // The Board's error for a failed harvest, also before a compact; its line is the compact's own (HV22 HV32).
    if (h.end === "failed" && !d.ending.aborted) await sql.begin((tx) => harvestEnded(tx, d.machine, chat, h.failure ?? { key: "harvestWhyNoFinish", again: true }, clock.now()));
    if (h.end === "failed") { await fail(h.why === "effort" ? await effortCause(sql, runOn.preset, runOn.model, d.machine) : line(h.why === "noHarvest" ? "reasonNoHarvest" : "reasonHarvestFailed")); return; }
    saved = h.saved;
    await sql.begin(async (tx) => {
      await h.cover(tx);
      // Notes saved have their Saved line (HV13); a chat whose last harvest failed hears this one worked (HV41).
      if ((await harvestEnded(tx, d.machine, chat, null, clock.now())) && !saved.length) await say({ ...d, sql: tx }, chat, "lineHarvestAfterAll");
      // A handover the gate holds is written later from these notes, with no second harvest.
      await stepTo(tx, r, "harvesting", { saved });
    });
  }
  // The old conversation holds the messages given to it; one that waits meanwhile goes to the fresh one (CH44).
  const upTo = await lastMessage(sql, chat.id, true);
  const before = await sizeOf(sql, chat);
  const session = runOn === old && chat.session_preset === old.id ? chat.session : null;
  const s = read.settings;
  // A fresh session has no conversation to write from: it starts as any fresh turn does, from the handover before and
  // the talk since (CH46 EN22).
  const recent = session ? [] : await freshStart(d, chat, Number.MAX_SAFE_INTEGER, s.timeZone, s, roomOf(runOn.preset));
  // The handover says the talk is saved only where a harvest saved it or will (CH46 EN22 HV05).
  const notes = r.kind === "change" ? line(never ? "agentHandoverNoHarvest" : "agentHandoverUnsaved")
    : harvest ? line("agentHandoverNotes", { notes: saved.length ? saved.join(", ") : line("agentNoNotes") }) : line("agentHandoverNoHarvest");
  const prompt = [line("agentWriteHandover", { notes, keep: String(r.args.keep ?? "") || line("agentKeepAll") }), ...recent].join("\n");
  const stop = new AbortController();
  const ran = await gated(gate, runOn, kind, async (pass) => { const got = await asJob(sql, { ...job, kind: "handover", label: line("jobTurn"), at: clock.now() }, stop, async (_c, id) => {
    if (!(await pass())) return undefined;
    let dir: string | null = null;
    try {
      return await runTurn(d.turn, {
        preset: runOn.preset, model: runOn.model, prompt, person: String(chat.person), vault: vaultPath(d.home, Number(chat.person)),
        session, chat: chat.id, signal: AbortSignal.any([stop.signal, d.ending]), handover: true, job: id, ...(runOn.login ? { login: runOn.login } : {}),
      }, DRIVERS[runOn.preset.engine], undefined, (made) => { dir = made; });
    } finally {
      // The handover's own folder goes with it, as an ordinary turn's does, however it ends.
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }, () => clock.now());
    full = !!got?.full;
    return got?.done;
  }, (t) => t);
  if (full) return;
  if (!ran) { await held(); return; }
  if (ran.refused) { if (r.kind === "change") await held(); return; }
  const result = ran.done;
  const handover = result?.ended === "answered" ? result.text.trim() : "";
  // An engine change goes on without one too: the fresh conversation then starts from the recent history alone (EN22).
  if (!handover && (!change || d.ending.aborted)) { await fail(line("reasonHandoverFailed", { reason: String(result?.reason ?? line("turnClosed")) })); return; }
  const after = tokensOf(handover);
  const at = clock.now();
  await sql.begin(async (tx) => {
    if (handover) await tx`update chats set handover = ${handover}, compacted_at = ${at}, compacted_to = ${upTo} where id = ${chat.id}`;
    await tx`update chats set session = null, session_login = null, session_preset = null, size = null, compact_failed_at = null, compact_failed_on = null where id = ${chat.id}`;
    if (move) await moved(tx, chat.id, move.to, move.way);
    else if (change) await tx`update chats set preset = ${change.to.preset}, model = null, effort = null, engine = ${change.to.engine}, fallback = null where id = ${chat.id}`;
    await done(tx, r, at);
    if (r.kind === "change" && !never && await unharvested(tx, chat)) await request(tx, { chat: chat.id, kind: "harvest", person: r.person, at });
  });
  const size = (n: number) => n.toLocaleString("en-GB");
  // One message, with the summary behind its button; a move's own line names every chat that moved, once per person (CH46 EN32 X35).
  const words = move ? handover && line("lineFresh", { chat: chat.name }) : change ? line("lineSetupChangeDone", { chat: chat.name, parts: change.parts })
    : line(harvest && !saved.length ? "lineCompactedNothing" : "lineCompacted", { chat: chat.name, before: size(before), after: size(after) });
  if (!handover) { if (change) await say(d, chat, "lineSetupChangeDone", { chat: chat.name, parts: change.parts }); return; }
  await sql.begin(async (tx) => {
    const id = await ask({ ...kindDeps(d), sql: tx }, { chat: chat.id, person: Number(r.person ?? chat.person), kind: "compacted", shows: HUB_LINES[chat.platform](words), buttons: [SUMMARY()] }, clock.now());
    // Only a person's own ask makes a sound when it is done.
    await tx`update questions set subject = ${{ what: chat.name, handover, ...(r.person === null ? { silent: true } : {}) }} where id = ${id}`;
  });
}

const SUMMARY = (): Choice => ({ label: line("buttonShowSummary"), role: "look" });

/** A compact's one message: Show summary opens in it what the fresh conversation starts from, and Hide folds it back (CH46). */
registerKind("compacted", {
  ownTool: true, tells: true,
  async look(deps, row, index) {
    const hide = row.buttons[index]?.label === line("buttonHideChanges"), handover = String(row.subject?.handover ?? "");
    const [chat] = await deps.sql`select * from chats where id = ${row.chat}` as ChatRow[];
    if (!chat) return;
    const { text, box } = LIMITS[chat.platform];
    // One longer than a message's box holds comes under it whole, once.
    const long = !hide && handover.length > (box ?? text - row.shows.length - 10);
    await deps.sql.begin(async (tx) => {
      if (long) await storeLine(tx, undefined, chat, "lineHandover", { chat: chat.name, handover }, deps.clock.now(), null, true);
      await tx`update questions set subject = subject || ${JSON.stringify({ quoted: hide || long ? "" : handover })}::text::jsonb,
                 buttons = ${JSON.stringify(long ? [] : [hide ? SUMMARY() : { label: line("buttonHideChanges"), role: "look" }])}::text::jsonb, version = version + 1 where id = ${row.id} and state = 'open'`;
    });
  },
});

registerKind("compact-first", { ownTool: true });

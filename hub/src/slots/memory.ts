import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import { findPreset, type Engine } from "../engines/presets.ts";
import { effectiveSetup } from "../logins/state.ts";
import { machineSlots, readSettings, type Read } from "../settings/settings.ts";
import { settleWarnings, type Finding } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import type { ChatApp, Platform } from "../chat/app.ts";
import { toGeneral, type ChatRow } from "../chat/posts.ts";
import { engineName } from "../chat/setup.ts";
import { MB, type MemoryProbe } from "./probe.ts";
import { peopleWaiting, slotCount, PRESSURE_EVERY_MS } from "./slots.ts";

// What each machine measures of its memory and what follows from it (SL12 SL15 SL21 SL24 SL26 SL27 SL28): every minute,
// each running agent's size and what is not a chat; every few seconds, whether the system reports memory pressure; and
// once to General when the kept-running chats take every slot. The Board's recommended number is read from what the
// minutes stored.

export { MB };
const DAY = 86_400_000;
/** How long measurements are kept, and what the sizes and the highest point are taken over (SL27 SL28). */
const KEEP_DAYS = 7;
/**
 * The size the release ships for each engine, until it has run on a machine (SL27). A placeholder of 500 MB each until
 * it is measured on a Raspberry Pi.
 */
export const SHIPPED_MB: Record<Engine, number> = { "claude-code": 500, codex: 500, opencode: 500 };

/** A running agent of this machine: its chat, the process whose tree is it, the job it runs as, and its engine. */
/** A running agent as its job recorded it, with the slot it holds: its chat's own, or a shared one. */
interface Agent { chat: number; pid: number; job: number; engine: string; slot: string | null }

export interface SlotsDeps {
  sql: SQL;
  clock: Clock;
  machine: string;
  settingsFile: string;
  probe: MemoryProbe;
  apps: Partial<Record<Platform, ChatApp>>;
  /** The runtime's stop, which ends a reading under way. */
  signal: AbortSignal;
}

/**
 * The machine's slot work on each second of its runtime: the pressure every few seconds, the measurement every minute
 * on the clock, and General's one line (SL15 SL21 SL27).
 */
export function slotsTicker(d: SlotsDeps): () => Promise<void> {
  let pressureAt = -Infinity;
  let measuredAt = -Infinity;
  return async () => {
    const now = d.clock.now();
    // A failed read is unknown; admission uses only a recent successful pressure reading (SL15 X19).
    if (now.getTime() - pressureAt >= PRESSURE_EVERY_MS) {
      pressureAt = now.getTime();
      const under = await d.probe.pressure(d.signal).catch(() => null);
      if (under !== null) await d.sql`insert into slot_state (machine, pressure, at) values (${d.machine}, ${under}, ${now})
                                       on conflict (machine) do update set pressure = excluded.pressure, at = excluded.at`;
      await settleWarnings(d.sql, d.machine, ["pressure-unreadable"], under === null ? [{ kind: "pressure-unreadable", subject: "",
        what: { key: "pressureUnreadable", slots: { machine: await machineName(d.sql, d.machine) } }, todo: { key: "repairNoTodo" }, facts: [] }] : [], now);
    }
    if (now.getTime() - measuredAt >= 60_000) {
      measuredAt = now.getTime();
      await measure(d, now);
    }
    await tellKeptFull(d, now);
  };
}

/**
 * The agents running on this machine now, each once, by the process its job recorded as it started: every turn, handover
 * and merge running its own engine, and every kept-running session, whose turns run in its process.
 */
async function agents(d: SlotsDeps): Promise<Agent[]> {
  return (await d.sql`select id, chat, pid, engine, slot from jobs where machine = ${d.machine} and stopped_at is null and pid is not null and engine is not null order by id` as
    { id: number; chat: number; pid: number; engine: string; slot: string | null }[]).map((r) => ({ job: Number(r.id), chat: Number(r.chat), pid: Number(r.pid), engine: r.engine, slot: r.slot }));
}

/**
 * One minute's measurement (SL27): each running agent's process tree, its engine and tool servers together; what is
 * not a chat, the machine's use less the agents'; and the machine's whole memory. Then what follows from it: a chat over
 * its own memory limit is stopped, or warned of (SL26 X08); kept-running chats that alone overrun what is left (SL24);
 * a number set above the recommended one (SL12).
 */
export async function measure(d: SlotsDeps, now: Date): Promise<void> {
  const { sql, machine } = d;
  const read = readSettings(d.settingsFile);
  const own = machineSlots(read, machine);
  const sized: { agent: Agent; bytes: number }[] = [];
  // A reading that fails is no reading: no sample of it, and nothing of the minute that needs every agent's size.
  let whole = true;
  for (const agent of await agents(d)) {
    // Its recorded process is the launch gate its engine runs under (PC30).
    const bytes = await d.probe.tree(agent.pid, d.signal, true).then((b) => ({ b }), () => null);
    if (bytes === null) whole = false;
    else if (bytes.b !== null) sized.push({ agent, bytes: bytes.b });
  }
  const m = await d.probe.machine(d.signal).catch(() => null);
  if (m === null) return;
  const chats = sized.reduce((sum, s) => sum + s.bytes, 0);
  await sql.begin(async (tx) => {
    for (const s of sized) await tx`insert into memory_samples (machine, at, kind, engine, chat, bytes) values (${machine}, ${now}, 'chat', ${s.agent.engine}, ${s.agent.chat}, ${s.bytes})`;
    if (whole) await tx`insert into memory_samples (machine, at, kind, bytes) values (${machine}, ${now}, 'other', ${Math.max(0, m.used - chats)})`;
    await tx`insert into memory_samples (machine, at, kind, bytes) values (${machine}, ${now}, 'total', ${m.total})`;
    await tx`delete from memory_samples where machine = ${machine} and at < ${new Date(now.getTime() - KEEP_DAYS * DAY)}`;
  });
  const findings: Finding[] = [];
  const named = await machineName(sql, machine);
  if (own.ownLimit !== null) {
    for (const s of sized.filter((x) => x.bytes > own.ownLimit! * MB)) {
      const chat = (await sql`select name from chats where id = ${s.agent.chat}` as { name: string }[])[0];
      if (!chat) continue;
      if (read.settings.overMemoryChats === "on") await overMemory(sql, s.agent, now);
      else findings.push({ kind: "chat-over-memory", subject: String(s.agent.chat), what: { key: "overMemoryWhat", slots: { chat: chat.name, machine: named, used: mb(s.bytes), limit: own.ownLimit } }, todo: { key: "overMemoryTodo" }, facts: [] });
    }
  }
  // The warnings stand as they were until a minute reads every agent.
  if (!whole) return;
  // The kept-running chats alone: their agents in their own slots, never one of theirs on a shared slot.
  const keptBytes = sized.filter((s) => s.agent.slot === "own").reduce((sum, s) => sum + s.bytes, 0);
  const peak = await otherHighest(sql, machine, now);
  const room = peak === null ? null : m.total - peak;
  if (room !== null && keptBytes > room) findings.push({ kind: "slots-kept", subject: "", what: { key: "slotsKeptWhat", slots: { machine: named, used: mb(keptBytes), room: mb(Math.max(0, room)) } }, todo: { key: "slotsKeptTodo" }, facts: [] });
  const rec = await recommend(sql, read, machine, now);
  if (rec && own.maxWorking > rec.fits) findings.push({ kind: "slots-above", subject: "", what: { key: "slotsAboveWhat", slots: { machine: named, set: own.maxWorking, fits: rec.fits } }, todo: { key: "slotsAboveTodo" }, facts: [] });
  await settleWarnings(sql, machine, ["chat-over-memory", "slots-kept", "slots-above"], findings, now);
}

const mb = (bytes: number) => Math.round(bytes / MB);

/** A machine as the Board names it. */
export async function machineName(sql: SQL, machine: string): Promise<string> {
  return (await sql`select name from machines where machine = ${machine}` as { name: string }[])[0]?.name ?? machine;
}

/**
 * Stops the agent sampled over its chat's own memory limit through its job's stopper, as Restart on its page does: a
 * kept-running chat's agent starts again at once, a per-message chat's with its next message, and the cut-off turn does
 * not carry on by itself (SL26 BD59). Only that job, and only while it still runs: work started since is not stopped.
 * The Board says so from when it was stopped.
 */
async function overMemory(sql: SQL, agent: Agent, now: Date): Promise<void> {
  await sql.begin(async (tx) => {
    if (!(await tx`update jobs set stop_asked = true where id = ${agent.job} and pid = ${agent.pid} and stopped_at is null returning id`).length) return;
    await tx`update chats set over_memory_at = ${now} where id = ${agent.chat}`;
  });
}

/** The highest point over the last 7 days of what is not a chat on a machine (SL28), or null when none was measured. */
async function otherHighest(sql: SQL, machine: string, now: Date): Promise<number | null> {
  const n = (await sql`select max(bytes) as n from memory_samples where machine = ${machine} and kind = 'other'
                       and at >= ${new Date(now.getTime() - KEEP_DAYS * DAY)}` as { n: string | null }[])[0]!.n;
  return n === null ? null : Number(n);
}

export interface Recommendation {
  /** The recommended number of working chats. */
  fits: number;
  /** The largest chat size in use there, in MB, and its engine. */
  size: number;
  engine: string;
  /** What is left after everything else at its highest and the margin, in bytes. */
  free: number;
  /** How many days of measurements it is made of, at most 7. */
  days: number;
  /** The measurements cover less than 7 days. */
  first: boolean;
}

/**
 * A machine's recommended number (SL27 SL28): its memory, less everything that is not a chat at its highest over the
 * last 7 days, less the margin, divided by the largest chat size in use there, rounded down, and never below the fewest
 * slots. A chat size is the one 9 in 10 samples of its engine there stayed under; an engine not yet measured there has
 * the release's size. Null before the machine's first measurement.
 */
export async function recommend(sql: SQL, read: Read, machine: string, now: Date): Promise<Recommendation | null> {
  const since = new Date(now.getTime() - KEEP_DAYS * DAY);
  // A recommendation needs what is not a chat measured over the last 7 days: a machine off for longer, or one whose
  // minutes never read whole, has none until it measures again, never one made of nothing.
  const total = (await sql`select bytes from memory_samples where machine = ${machine} and kind = 'total' order by at desc, id desc limit 1` as { bytes: string }[])[0];
  const other = total ? await otherHighest(sql, machine, now) : null;
  if (!total || other === null) return null;
  const first = (await sql`select min(at) as at from memory_samples where machine = ${machine} and at >= ${since}` as { at: Date }[])[0]!.at;
  const measured = new Map((await sql`select engine, percentile_disc(0.9) within group (order by bytes) as size from memory_samples
                                      where machine = ${machine} and kind = 'chat' and at >= ${since} group by engine` as { engine: string; size: string }[])
    .map((r) => [r.engine, Number(r.size)]));
  // The engines in use there: each of its chats' setups, and every engine measured there.
  const engines = new Set(measured.keys());
  for (const c of await sql`select * from chats where machine = ${machine} and state = 'open' and gone_at is null` as ChatRow[]) {
    const e = effectiveSetup(read.agents, c)?.preset.engine;
    if (e) engines.add(e);
  }
  if (!engines.size) engines.add((read.agents.household ? findPreset(read.agents, read.agents.household)?.engine : undefined) ?? "claude-code");
  const sizes = [...engines].map((e) => ({ engine: e, bytes: measured.get(e) ?? (SHIPPED_MB[e as Engine] ?? 500) * MB }));
  const largest = sizes.reduce((a, b) => (b.bytes > a.bytes ? b : a));
  const s = machineSlots(read, machine);
  const free = Number(total.bytes) - other - s.margin * MB;
  // Whole days, so a week of minutes, whose oldest is at most 7 days old, counts as the week.
  const days = Math.round((now.getTime() - new Date(first).getTime()) / DAY);
  return {
    fits: Math.max(s.fewest, Math.floor(free / largest.bytes)), size: mb(largest.bytes), engine: engineName(largest.engine),
    free, days: Math.min(KEEP_DAYS, Math.max(1, days)), first: days < KEEP_DAYS,
  };
}

/** The answers a machine held for memory over the last 7 days (SL15). */
export async function holdsThisWeek(sql: SQL, machine: string, now: Date): Promise<number> {
  return (await sql`select count(*)::int as n from memory_holds where machine = ${machine} and at >= ${new Date(now.getTime() - KEEP_DAYS * DAY)}` as { n: number }[])[0]!.n;
}

/** Gigabytes as the Board writes them, to one decimal. */
export const gigabytes = (bytes: number) => line("slotsGigabytes", { amount: Math.round(Math.max(0, bytes) / (MB * 102.4)) / 10 });

/**
 * When a person's message waits because the kept-running chats take every slot, their General says so once; it may say
 * so again once a slot is shared there again (SL21).
 */
async function tellKeptFull(d: SlotsDeps, now: Date): Promise<void> {
  const { sql, machine } = d;
  const cause = `slots-kept:${machine}`;
  const count = await slotCount(sql, readSettings(d.settingsFile), machine);
  if (count.kept < count.total) { await sql`delete from told where cause = ${cause}`; return; }
  for (const person of await peopleWaiting(sql, machine)) {
    await sql.begin(async (tx) => {
      if (!(await tx`insert into told (cause, person, at) values (${cause}, ${person}, ${now}) on conflict do nothing returning person`).length) return;
      await toGeneral(tx, d.apps, person, "lineSlotsKeptFull", {}, now);
    });
  }
}

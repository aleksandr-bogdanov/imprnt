import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import { machineSlots, readSettings, type Read } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";

// Page 205's slots, counted in one place: room for one running agent on one machine. Each kept-running chat holds one
// of its own all the time, for its session and the work done in that session; every other agent, a per-message turn, a
// harvest, a handover, the sync's merge, shares the rest (SL08 SL09 SL10 SL17). A job takes its slot as it is admitted,
// in the transaction that writes its row, under one lock per machine, so two never take the last one together. Work
// that finds none waits in the store, a person's message first and then the oldest (SL13 SL23); nothing running is
// stopped to make room, but a harvest that may yield (SL17).

/** The settings file each machine's runtime counts its slots by: a job on a machine with none takes no slot. */
const RULES = new Map<string, string>();

/** Pressure is sampled every five seconds; two missed readings are no current report (SL15 X19). */
export const PRESSURE_EVERY_MS = 5000;

/** A machine's runtime counts its slots from now on by this settings file, or no longer with null. */
export function slotsFrom(machine: string, settingsFile: string | null): void {
  if (settingsFile === null) RULES.delete(machine);
  else RULES.set(machine, settingsFile);
}

/** The settings file a machine counts its slots by, or none. */
export const slotRules = (machine: string): string | null => RULES.get(machine) ?? null;

export interface SlotCount {
  /** Max working chats as set. */
  set: number;
  /** One per kept-running chat plus the spare slots, and never fewer than the fewest slots (SL09 SL11). */
  minimum: number;
  /** The slots it runs: as set, and never fewer than the minimum (SL11). */
  total: number;
  /** The chats holding a slot of their own (SL08). */
  kept: number;
  /** What every other agent shares. */
  shared: number;
}

/**
 * The chats holding a slot of their own on a machine (SL08 SL06): each kept-running one, open and not paused, by its own
 * switch or else the household default (SL01 SL03 SL18), whether its agent runs or not; and each whose own agent still
 * runs there after a switch to Per message, a pause or a close, until that agent ends.
 */
export async function reserved(sql: SQL, read: Read, machine: string): Promise<{ id: number; name: string }[]> {
  const byDefault = read.settings.keptRunning === "kept";
  const generalByDefault = read.settings.keptRunningGeneral === "kept";
  return (await sql`select id, name from chats c where (machine = ${machine} and state = 'open' and gone_at is null and not paused and coalesce(kept, case when general then ${generalByDefault} else ${byDefault} end))
                    or exists (select 1 from jobs j where j.chat = c.id and j.machine = ${machine} and j.stopped_at is null and j.slot = 'own')
                    order by id` as { id: number; name: string }[]).map((r) => ({ id: Number(r.id), name: r.name }));
}

async function councilReservations(sql: SQL, machine: string, holding: { id: number }[]) {
  return (await sql`select c.id, exists (select 1 from jobs j where j.chat = c.id and j.machine = ${machine} and j.stopped_at is null and j.slot = 'shared' and j.kind <> 'worker') as busy
                             from chats c where c.machine = ${machine} and not (c.id in ${sql([...holding.map((x) => x.id), 0])})
                             and exists (select 1 from councils k where k.chat = c.id and k.state in ('running', 'reading', 'waiting', 'stuck'))` as { id: number; busy: boolean }[]);
}

const countOf = (read: Read, machine: string, kept: number, councils: number): SlotCount => {
  const s = machineSlots(read, machine);
  const minimum = Math.max(s.fewest, kept + councils + s.spare);
  const total = Math.max(s.maxWorking, minimum);
  return { set: s.maxWorking, minimum, total, kept, shared: total - kept - councils };
};

/** A machine's slots as its settings and the chats holding their own make them (SL08 to SL11). */
export async function slotCount(sql: SQL, read: Read, machine: string): Promise<SlotCount> {
  const holding = await reserved(sql, read, machine);
  return countOf(read, machine, holding.length, (await councilReservations(sql, machine, holding)).length);
}

/** The agents sharing a machine's slots now. */
const sharedUsed = async (sql: SQL, machine: string): Promise<number> =>
  (await sql`select count(*)::int as n from jobs where machine = ${machine} and stopped_at is null and slot = 'shared'` as { n: number }[])[0]!.n;

/** What a job's work is in line as, when it waits: a message's turn, by its message, or other work, by its request. */
export interface Waiter { message?: number; request?: number; person: boolean; since: Date }

/** A job asking for a slot: `own` when it runs in its chat's kept-running session, the session itself included. */
export interface SlotAsk { chat: number; kind: string; machine: string; at: Date; own?: boolean; waiter?: Waiter }

interface WaitRow { key: string; chat: number; owner: number; person: boolean; since: Date; why: "slots" | "memory" | "own" | "update" }

/**
 * The work that waits for a slot now, a person's message first and then the oldest (SL13 SL23): each stored waiter
 * whose message or request still waits, read from their own rows, its chat still open and taking work.
 */
async function waiting(sql: SQL, where: { machine?: string; message?: number; chat?: number }): Promise<WaitRow[]> {
  const machine = where.machine ?? null, message = where.message ?? null, chat = where.chat ?? null;
  return await sql`select w.key, w.chat, c.person as owner, w.person, w.since, w.why from slot_waits w join chats c on c.id = w.chat
                   left join messages m on m.id = w.message left join requests r on r.id = w.request
                   where (${machine}::text is null or w.machine = ${machine}) and (${message}::bigint is null or w.message = ${message})
                   and (${chat}::bigint is null or w.chat = ${chat})
                   and c.state in ('open', 'making') and c.gone_at is null and not c.paused
                   and (w.message is null or (m.outcome is null and m.answer is null and not c.changing))
                   and (w.request is null or r.state = 'open')
                   order by not w.person, w.since, w.key` as WaitRow[];
}

/**
 * Takes a slot for a job being admitted, inside its admission's transaction (SL08 SL13 SL15 SL17 SL23). Work in a
 * kept-running chat's session takes the chat's own slot, which a chat already holding one always finds, and a chat
 * newly kept running finds once the agents running there leave room for it. Any other agent takes a shared slot when one
 * is free and nothing waits ahead of it; while the system reports memory pressure no per-message answer starts. Work
 * that gets none waits in line from the first time it waited, and a person's message first in line asks a harvest that
 * may yield to stop. "full" when it gets none.
 */
export async function takeSlot(tx: SQL, asked: SlotAsk, file: string): Promise<"own" | "shared" | "full"> {
  // A chat's id comes from the store as text or as a number: one type here, so a chat never counts against itself.
  const ask = { ...asked, chat: Number(asked.chat) };
  await tx`select pg_advisory_xact_lock(hashtext(${`imprnt-hub-slots:${ask.machine}`}))`;
  const read = readSettings(file);
  const w = ask.waiter;
  // Only work with a message or a request to read has a place in line: other work goes when nothing waits ahead.
  const key = w?.message !== undefined ? `message:${w.message}` : w?.request !== undefined ? `request:${w.request}` : null;
  const person = w?.person ?? false;
  const wait = async (why: WaitRow["why"]): Promise<Date> => {
    if (key === null) return ask.at;
    const row = await tx`insert into slot_waits (machine, key, chat, message, request, person, since, why)
                         values (${ask.machine}, ${key}, ${ask.chat}, ${w?.message ?? null}, ${w?.request ?? null}, ${person}, ${w?.since ?? ask.at}, ${why})
                         on conflict (machine, key) do update set why = excluded.why returning since` as { since: Date }[];
    return new Date(row[0]!.since);
  };
  const leave = async () => { if (key !== null) await tx`delete from slot_waits where machine = ${ask.machine} and key = ${key}`; };
  // A machine about to restart starts no agent (IH29). A photo's reader is part of a turn that runs already, and a
  // kept-running chat's idle session holds up no restart.
  if (ask.kind !== "image" && ask.kind !== "session"
    && (await tx`select 1 from slot_state where machine = ${ask.machine} and quiet_until > ${ask.at}`).length) {
    await wait("update");
    return "full";
  }
  const holding = await reserved(tx, read, ask.machine);
  // While a council runs, its chat's machine keeps one slot for that chat, so it still answers (CO27): counted as a
  // kept-running chat's own slot is, so the machine still has its spare slots beyond them for the seats, other chats,
  // workers and harvests. A chat kept running has a slot of its own already.
  const councils = await councilReservations(tx, ask.machine, holding);
  const count = countOf(read, ask.machine, holding.length, councils.length);
  const used = await sharedUsed(tx, ask.machine);
  // The slot kept for a council's chat is no other work's, its own seats included; one whose own work holds a shared
  // slot now is using it, which `used` counts already (CO27).
  const reserving = councils.filter((c) => !c.busy).map((c) => Number(c.id));
  if (ask.own) {
    const has = (await tx`select 1 from jobs where chat = ${ask.chat} and machine = ${ask.machine} and stopped_at is null and slot = 'own' limit 1`).length > 0;
    if (has || holding.filter((c) => c.id !== ask.chat).length + reserving.length + used < count.total) { await leave(); return "own"; }
    await wait("own");
    return "full";
  }
  if (ask.kind === "turn" && (await tx`select 1 from slot_state where machine = ${ask.machine} and pressure and at >= ${new Date(ask.at.getTime() - 2 * PRESSURE_EVERY_MS)}`).length) {
    // Each answer held for memory counts once, however often it tries (SL15).
    if (w?.message !== undefined) await tx`insert into memory_holds (message, machine, at) values (${w.message}, ${ask.machine}, ${ask.at}) on conflict do nothing`;
    await wait("memory");
    return "full";
  }
  const since = await wait("slots");
  const before = (r: WaitRow) => key === null || r.person > person || (r.person === person && (new Date(r.since).getTime() < since.getTime() || (new Date(r.since).getTime() === since.getTime() && r.key < key)));
  // A chat newly kept running waits for its own slot outside this line: the shared slots are not what it waits for.
  const queue = (await waiting(tx, { machine: ask.machine })).filter((r) => r.key !== key && r.why !== "own" && before(r));
  const ahead = queue.length;
  const owns = ask.kind !== "worker" && reserving.includes(ask.chat);
  const free = count.shared + councils.length - used - reserving.length + (owns ? 1 : 0);
  // The chat's own work takes the slot kept for it ahead of older work of other chats, which cannot take that slot,
  // and only of the slots left does it yield them their order (CO27 SL23).
  const mine = queue.filter((r) => Number(r.chat) === ask.chat).length;
  if (owns ? mine + Math.min(ahead - mine, Math.max(0, free - 1)) < free : ahead < free) { await leave(); return "shared"; }
  // A person's message first in line takes the slot of a harvest that may yield; one yields at a time (SL17 HV32).
  if (person && ahead === 0 && !(await tx`select 1 from jobs where machine = ${ask.machine} and stopped_at is null and stop_by = 'slot' limit 1`).length) {
    await tx`update jobs set stop_asked = true, stop_by = 'slot' where id = (select id from jobs where machine = ${ask.machine} and stopped_at is null
             and slot = 'shared' and yields and not stop_asked order by id desc limit 1)`;
  }
  return "full";
}

/** Work that went another way before it asked for a slot again: it no longer waits in line (SL13 SL23). */
export async function leaveLine(sql: SQL, what: { chat: number } | { request: number }): Promise<void> {
  if ("chat" in what) await sql`delete from slot_waits where chat = ${what.chat} and message is not null`;
  else await sql`delete from slot_waits where request = ${what.request}`;
}

/**
 * The chats that hold a machine's slots now, by name (SL19): by the count admission uses, each chat holding its own
 * slot, its agent running or not, and each chat whose agent has a shared one. With `running`, for a wait on memory,
 * only the chats whose agents run, which are what uses it.
 */
export async function holders(sql: SQL, read: Read, machine: string, running = false): Promise<string[]> {
  const live = (await sql`select distinct c.name from jobs j join chats c on c.id = j.chat where j.machine = ${machine} and j.stopped_at is null
                          and (j.slot = 'shared' or (${running} and j.slot is not null))` as { name: string }[]).map((r) => r.name);
  const own = running ? [] : (await reserved(sql, read, machine)).map((c) => c.name);
  return [...new Set([...own, ...live])].sort();
}

/** Whether a message waits for a slot now, and why: no slot free, memory pressure, or the Hub's restart (SL19 SL15 IH29). */
export async function waitOf(sql: SQL, message: number): Promise<"slots" | "memory" | "update" | null> {
  const why = (await waiting(sql, { message }))[0]?.why;
  return why === undefined ? null : why === "own" ? "slots" : why;
}

/** What any work of a chat waits for now: the Hub's restart, or a slot (SL20 IH29). */
export async function chatWaits(sql: SQL, chat: number): Promise<"update" | "slots" | null> {
  const first = (await waiting(sql, { chat }))[0];
  return first ? (first.why === "update" ? "update" : "slots") : null;
}

/**
 * How long a restart waits for running agents. A turn has no time limit of its own (MS13), so this is the length
 * after which one attempt counts as long unless a person changes it (WK12): past it the restart goes on and cuts off what still runs (CT04).
 */
export const QUIET_MOST_MS = 30 * 60_000;

/** How long the pause outlives a waiter that died: it is renewed each second while someone waits. */
const QUIET_RENEWED_MS = 60_000;

/** Holds a machine's agent starts for this long, or lets them go with 0 (IH29). */
export async function holdStarts(sql: SQL, machine: string, at: Date, ms: number): Promise<void> {
  const until = ms ? new Date(at.getTime() + ms) : null;
  await sql.begin(async (tx) => {
    // Admission's own lock: an agent let in before the hold is in the store once this returns.
    await tx`select pg_advisory_xact_lock(hashtext(${`imprnt-hub-slots:${machine}`}))`;
    await tx`insert into slot_state (machine, at, quiet_until) values (${machine}, ${at}, ${until})
             on conflict (machine) do update set quiet_until = excluded.quiet_until`;
  });
}

/**
 * Holds a machine's agent starts and waits until no agent works there: none is left, or the names of the work that
 * still runs once the wait is over (IH29). An idle kept-running session works on nothing. The caller holds the starts
 * on for its restart or lets them go.
 */
export async function quiet(sql: SQL, machine: string, clock: Clock, waiting?: (names: string[]) => void): Promise<string[]> {
  const most = clock.now().getTime() + QUIET_MOST_MS;
  for (let first = true; ; first = false) {
    const now = clock.now();
    await holdStarts(sql, machine, now, QUIET_RENEWED_MS);
    const left = (await sql`select j.label, c.name from jobs j left join chats c on c.id = j.chat
      where j.machine = ${machine} and j.stopped_at is null and j.engine is not null and j.kind <> 'session' order by j.id` as { label: string; name: string | null }[])
      .map((j) => j.name === null ? j.label : line("quietJob", { job: j.label, chat: j.name }));
    if (!left.length || now.getTime() >= most) return left;
    if (first) waiting?.(left);
    await new Promise<void>((resolve) => { const stop = clock.every(1000, () => { stop(); resolve(); }); });
  }
}

/** The people whose message waits for a shared slot on a machine now (SL21). */
export async function peopleWaiting(sql: SQL, machine: string): Promise<number[]> {
  return [...new Set((await waiting(sql, { machine })).filter((r) => r.person && r.why === "slots").map((r) => Number(r.owner)))];
}

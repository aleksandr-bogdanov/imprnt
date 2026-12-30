import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import { shownTime } from "../chat/turns.ts";
import type { Log } from "../log.ts";
import { allowed, readSettings, type Permission, type Settings } from "../settings/settings.ts";
import { raiseIn, settleWarnings, warningKey, type Finding, type Said, type WarningSaid } from "../store/store.ts";
import { said, sentence } from "../text/said.ts";

// Self-repair's one engine (page 215): every repair that code can do for certain goes through it, whoever found the
// problem. A problem whose permission is off is left as it is, with a warning instead (X08). Otherwise it is tried at
// once, then after each Repair wait, then once per check run (SR30 SR12). A try that works is one line in the Board's
// history and no warning (SR14); the last failed try is one warning, its tries in its fold (SR11), quoting the part's
// last error when it stops after each start (SR13). The same repair on the same part working more than Repairs a day
// times in one day is one warning, which goes the first day it works fewer times (SR14 X06).

export { allowed, type Permission };

/**
 * How one try went: the cause of a failure is a stored line, and a part that stopped after its start gives its last
 * error. Pending: the try is done and counts, and only a later look proves it worked, when the problem is gone (SR34).
 */
export type Tried = { ok: true } | { ok: false; cause: Said; lastError?: string | null } | { ok: "pending"; cause: Said };

/** One problem code can repair for certain, as an observer found it now. */
export interface Repair {
  /** What kind of problem, with `part` the thing it is about on this machine: the two make its key. */
  kind: string;
  part: string;
  permission: Permission;
  /** The problem in words, a sentence's start: "The chats on attic is stopped". */
  problem: Said;
  /** The repair in words, after "to": "start the chats". */
  repair: Said;
  /** The part, as {Part} names it. */
  partName: Said;
  /** The history line of a repair that worked, for a repair with its own (SR34); else SR14's. */
  worked?: (time: string) => Said;
  run(): Promise<Tried>;
}

export interface RepairDeps {
  sql: SQL;
  clock: Clock;
  machine: string;
  settingsFile: string;
  log: Log;
}

/** The warnings the engine raises, each kept to its own repair: the last try failed, the permission is off, or too often. */
export const REPAIR_KINDS = ["repair-failed", "repair-off", "repair-often"] as const;

const subjectOf = (r: Pick<Repair, "kind" | "part">) => `${r.kind}:${r.part}`;

/** The day `at` falls on in the household's time zone, as a date the store takes. */
export const dayOf = (at: Date, zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/** The wait before try `n + 1`, in milliseconds: the setting's own for the second and third, its last one for any more. */
const waitBefore = (s: Settings, done: number) => (s.repairWaits[Math.min(done - 1, s.repairWaits.length - 1)] ?? 5) * 60_000;

interface Row { tries: Date[]; next_at: Date | null }

/** What a pending try says once the problem is gone: its history line and the words SR14 counts it by. */
/** A try waiting to be seen working: its line, its part's name within a sentence and at its start, and its repair. */
export interface Pending { line: Said; partName: string; Part?: string; repair: string }

/**
 * One pass over the problems the observers found now. `kinds` are the kinds they looked at, so a problem of a kind
 * looked at and not found is gone: its tries are forgotten and its warning goes (X06); one gone after a pending try
 * of ours is that try's work, one history line (SR34). A pass that is a check run also tries the problems whose last
 * try failed (SR12); a pass between check runs tries only what is due. `findings` are the warnings the observers
 * found of the kinds `warns` names, settled here so observing writes nothing.
 */
export async function repairAll(d: RepairDeps, found: Repair[], kinds: string[], checkRun: boolean, findings: Finding[] = [], warns: string[] = []): Promise<void> {
  const s = readSettings(d.settingsFile).settings;
  const now = d.clock.now();
  const seen = new Set(found.map(subjectOf));
  if (warns.length) await settleWarnings(d.sql, d.machine, warns, findings, now);
  // What is gone: its tries and its warnings, each written to history as gone (X06).
  const rows = await d.sql`select kind, part, pending from repairs where machine = ${d.machine} and kind in ${d.sql([...kinds, ""])}` as { kind: string; part: string; pending: Pending | null }[];
  for (const r of rows) {
    if (seen.has(subjectOf(r))) continue;
    if (r.pending) await worked(d, s, r, r.pending);
    else await d.sql`delete from repairs where machine = ${d.machine} and kind = ${r.kind} and part = ${r.part}`;
  }
  const open = await d.sql`select key from warnings where machine = ${d.machine} and kind in ('repair-failed', 'repair-off')` as { key: string }[];
  for (const w of open) {
    const subject = w.key.slice(w.key.indexOf(":") + 1);
    const kind = subject.slice(0, subject.indexOf(":"));
    if (kinds.includes(kind) && !seen.has(subject)) await settleWarnings(d.sql, d.machine, ["repair-failed", "repair-off"], [], now, subject);
  }
  for (const r of found) await one(d, s, r, checkRun);
  await yesterday(d, s);
}

async function one(d: RepairDeps, s: Settings, r: Repair, checkRun: boolean): Promise<void> {
  const subject = subjectOf(r);
  const now = d.clock.now();
  const problem = sentence(r.problem);
  const repair = said(r.repair);
  // A permission that is off: the problem stays as it is, and the Board says so (X08). Read as this repair acts, so
  // a switch turned off while an earlier repair of the same pass ran holds for this one.
  if (!allowed(d.settingsFile, r.permission)) {
    await d.sql`delete from repairs where machine = ${d.machine} and kind = ${r.kind} and part = ${r.part}`;
    await settleWarnings(d.sql, d.machine, ["repair-failed", "repair-off"], [{ kind: "repair-off", subject, what: { key: "repairPermissionOff", slots: { Problem: problem, repair } }, todo: NO_TODO, facts: [] }], now, subject);
    return;
  }
  const row = (await d.sql`select tries, next_at from repairs where machine = ${d.machine} and kind = ${r.kind} and part = ${r.part}` as Row[])[0];
  const tries = (row?.tries ?? []).map((t) => new Date(t));
  // Due: a new problem at once; then at its next try's time; after the last try failed, at each check run (SR30 SR12).
  const due = !row ? true : row.next_at !== null ? now >= new Date(row.next_at) : checkRun;
  if (!due) return;
  let tried: Tried;
  try { tried = await r.run(); } catch (e) {
    d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) });
    tried = { ok: false, cause: { key: "repairCauseCreate" } };
  }
  d.log.write(tried.ok === true ? "info" : "warning", "logRepairTried", { kind: r.kind, part: r.part, result: tried.ok === true ? "worked" : said(tried.cause) });
  const pending: Pending = { line: r.worked ? r.worked(shownTime(now, s.timeZone)) : { key: "repairWorked", slots: { time: shownTime(now, s.timeZone), problem, repair } }, partName: said(r.partName), Part: sentence(r.partName), repair };
  if (tried.ok === true) { await worked(d, s, r, pending); return; }
  tries.push(now);
  await keepFailed(d, s, r, tries, tried.cause, tried.ok === false ? tried.lastError ?? null : null, tried.ok === "pending" ? pending : null);
}

/**
 * A repair's failed tries kept in the store, the last at the end: its row with each try's time, the next try's and the
 * last cause, and once they reach Repair tries one warning, the tries and the next one in its fold (SR11), quoting the
 * part's last error when it stopped right after its start (SR13).
 */
export async function keepFailed(d: RepairDeps, s: Settings, r: Pick<Repair, "kind" | "part" | "problem" | "repair" | "partName">, tries: Date[], cause: Said, lastError: string | null, pending: Pending | null = null): Promise<void> {
  const subject = subjectOf(r);
  const now = tries.at(-1)!;
  const problem = sentence(r.problem);
  const repair = said(r.repair);
  const last = tries.length >= s.repairTries;
  const next = last ? null : new Date(now.getTime() + waitBefore(s, tries.length));
  await d.sql.begin(async (tx) => {
    await tx`insert into repairs (machine, kind, part, tries, next_at, cause, last_error, pending) values (${d.machine}, ${r.kind}, ${r.part}, ${tx.array(tries, "timestamptz")}, ${next}, ${cause}, ${lastError}, ${pending})
             on conflict (machine, kind, part) do update set tries = excluded.tries, next_at = excluded.next_at, cause = excluded.cause, last_error = excluded.last_error, pending = excluded.pending`;
    if (!last) return;
    const zone = s.timeZone;
    const record: Said = { key: "repairRecord", slots: { repair, times: tries.map((t) => shownTime(t, zone)).join(", "), time: said({ key: "repairNextCheck" }) } };
    const what: WarningSaid = lastError
      ? { key: "repairStopsEachStart", slots: { Part: sentence(r.partName), line: lastError } }
      : { key: "repairLastFailed", slots: { Problem: problem, repair, n: tries.length, cause: said(cause) } };
    const f: Finding = { kind: "repair-failed", subject, what, todo: TODO_OF[cause.key] ?? NO_TODO, facts: [record] };
    if (lastError) f.facts.unshift({ key: "repairLastFailed", slots: { Problem: problem, repair, n: tries.length, cause: said(cause) } });
    await settleWarnings(tx, d.machine, ["repair-failed", "repair-off"], [f], now, subject);
  });
}

/** The todo of a warning whose own line says it all. */
const NO_TODO: Said = { key: "repairNoTodo" };

/**
 * What a person does about a cause only they can end (SR16). The macOS service helper's password prompt, failed or never
 * shown, as self-repair never has a terminal: only an install run at that machine's terminal can set the helper up.
 */
const HELPER_TODO: Said = { key: "repairHelperTodo" };
const TODO_OF: Partial<Record<Said["key"], Said>> = {
  repairCausePassword: HELPER_TODO, repairCausePasswordUnanswered: HELPER_TODO, repairCauseHelperSetup: HELPER_TODO,
};

/** A try that worked: one line in the history, the day's count, and SR14's warning past Repairs a day. */
async function worked(d: RepairDeps, s: Settings, r: Pick<Repair, "kind" | "part">, p: Pending): Promise<void> {
  const now = d.clock.now();
  const day = dayOf(now, s.timeZone);
  const subject = subjectOf(r);
  // A try stored without its part's name for a sentence's start starts with the name as stored.
  const { partName, Part = partName, repair } = p;
  await d.sql.begin(async (tx) => {
    await tx`delete from repairs where machine = ${d.machine} and kind = ${r.kind} and part = ${r.part}`;
    await settleWarnings(tx, d.machine, ["repair-failed", "repair-off"], [], now, subject);
    await tx`insert into history (at, level, what) values (${now}, 'info', ${p.line})`;
    const [count] = await tx`insert into repair_days (machine, kind, part, day, n, part_name, repair) values (${d.machine}, ${r.kind}, ${r.part}, ${day}, 1, ${partName}, ${repair})
                             on conflict (machine, kind, part, day) do update set n = repair_days.n + 1 returning n` as { n: number }[];
    if (count!.n <= s.repairsADay) return;
    const name = await machineName(tx, d.machine);
    const what: WarningSaid = { key: "repairTooOften", slots: { Part, machine: name, n: count!.n, repair } };
    const key = warningKey(d.machine, "repair-often", subject);
    // Raised once; its count kept to the day's.
    if (!(await raiseIn(tx, d.machine, { kind: "repair-often", subject, what, todo: NO_TODO, facts: [] }, now))) {
      await tx`update warnings set what = ${what}, checked_at = ${now} where key = ${key}`;
    }
  });
}

/** The machine as the Board names it. */
async function machineName(sql: SQL, machine: string): Promise<string> {
  return (await sql`select name from machines where machine = ${machine}` as { name: string }[])[0]?.name ?? machine;
}

/**
 * SR14's warning goes the first day the same repair worked fewer times than Repairs a day: looked at once the day it
 * was raised on is over, with one history line that says so (X06).
 */
async function yesterday(d: RepairDeps, s: Settings): Promise<void> {
  const now = d.clock.now();
  const today = dayOf(now, s.timeZone);
  const open = await d.sql`select key, raised_at from warnings where machine = ${d.machine} and kind = 'repair-often'` as { key: string; raised_at: Date }[];
  for (const w of open) {
    if (dayOf(new Date(w.raised_at), s.timeZone) === today) continue;
    const subject = w.key.slice(w.key.indexOf(":") + 1);
    const kind = subject.slice(0, subject.indexOf(":"));
    const part = subject.slice(subject.indexOf(":") + 1);
    // Yesterday decides whether the warning stays. Its number always describes today, even before the first repair.
    const [counts] = await d.sql`select coalesce(max(n) filter (where day < ${today}), 0) as previous,
                                       coalesce(max(n) filter (where day = ${today}), 0) as current_n
      from repair_days where machine = ${d.machine} and kind = ${kind} and part = ${part}
      and day between ${today}::date - 1 and ${today}` as { previous: number; current_n: number }[];
    if (counts!.previous >= s.repairsADay) {
      await d.sql`update warnings set what = jsonb_set(what, '{slots,n}', to_jsonb(${counts!.current_n}::int)), checked_at = ${now}
                  where key = ${w.key} and what #> '{slots,n}' is distinct from to_jsonb(${counts!.current_n}::int)`;
      continue;
    }
    const named = (await d.sql`select part_name, repair from repair_days where machine = ${d.machine} and kind = ${kind} and part = ${part} order by day desc limit 1` as { part_name: string; repair: string }[])[0];
    await d.sql.begin(async (tx) => {
      await tx`delete from warnings where key = ${w.key}`;
      await tx`insert into history (at, level, what) values (${now}, 'info', ${{ key: "repairTooOftenGone", slots: { time: shownTime(now, s.timeZone), part: named?.part_name ?? part, machine: await machineName(tx, d.machine), repair: named?.repair ?? kind, limit: s.repairsADay } }})`;
    });
  }
}

import { secretLock, secretRevision } from "../secrets/store.ts";
import { cachedEfforts, effortFix, refusedEffort } from "../engines/efforts.ts";
import { keychainLocked } from "../engines/driver.ts";
import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import { HOUSEHOLD_LOGIN, type Refusal, type TurnResult, type Window } from "../engines/driver.ts";
import { findPreset, linesOf, presetId, presetName, type Agents, type Preset } from "../engines/presets.ts";
import type { Home } from "../home.ts";
import { readSettings, type Read } from "../settings/settings.ts";
import { raiseIn, warningKey, type Said } from "../store/store.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { loginOf, setupOf, type Setup } from "../chat/setup.ts";

export { loginOf };
import type { ChatRow } from "../chat/posts.ts";
import { providerOf } from "./cost.ts";

// How a plan login, a plan's windows and a key fare, as the Hub knows them from real replies only (LG08 LG09 LG14 LG25
// LG28 LG40), the setup a chat runs on now (EN32), and the gate every engine run passes before it starts (MS25 LG15
// LG16): a run whose login is refused, whose plan is at its hold line, whose key has no credit or whose provider fails
// waits, and is let through again once the cause is gone or its retry is due. Nothing runs only to test a login.

/** The row a setup's login or key is kept in: a plan's per machine (LG01), a key's once, as its account is one. */
export function rowOf(p: Preset, login: string | undefined, machine: string): { provider: string; login: string; machine: string } {
  return p.pays === "key" ? { provider: providerOf(p), login: "key", machine: "" } : { provider: p.engine, login: login ?? HOUSEHOLD_LOGIN, machine };
}

/** The states a run waits in, until its retry is due or its cause is gone. */
const WAITING = new Set(["broken", "missing", "credit", "failing"]);

export interface LoginRow { provider: string; login: string; machine: string; state: string; why: string | null; since: Date | null; checked_at: Date | null; retry_at: Date | null; failures: number; worked: boolean; account: string | null }

export async function loginRow(sql: SQL, key: { provider: string; login: string; machine: string }): Promise<LoginRow | null> {
  return (await sql`select * from logins where provider = ${key.provider} and login = ${key.login} and machine = ${key.machine}` as LoginRow[])[0] ?? null;
}

/** Whether a window holds a model: a model's own weekly limit holds only that model, every other window every model (LG14). */
export const appliesTo = (window: string, model: string): boolean =>
  window === "seven_day_opus" ? /opus/i.test(model) : window === "seven_day_sonnet" ? /sonnet/i.test(model) : true;

export interface Reading { name: string; used: number; resets: Date | null }

/** A plan's readings now that hold a model: the windows that have not reset yet, highest first (LG14 LG17). */
export async function readings(sql: SQL, engine: string, login: string, model: string, now: Date): Promise<Reading[]> {
  const rows = await sql`select name, used, resets_at from windows where engine = ${engine} and login = ${login} and used is not null
                         and (resets_at is null or resets_at > ${now}) order by used desc` as { name: string; used: number; resets_at: Date | null }[];
  return rows.filter((r) => appliesTo(r.name, model)).map((r) => ({ name: r.name, used: Number(r.used), resets: r.resets_at ? new Date(r.resets_at) : null }));
}

/** A setup with the login it runs on (LG02 EN32). */
export type Admitted = Setup & { login?: string };

/** A preset by its ID, as a setup on its own model. */
function presetSetup(a: Agents, id: string): Setup | null {
  const p = findPreset(a, id);
  return p ? { id, base: p, preset: p, model: p.model } : null;
}

/** A person's fallback setup (EN32), or null when they set none. */
export function fallbackOf(a: Agents, person: string): Setup | null {
  const id = Object.hasOwn(a.people, person) ? a.people[person]?.fallback : undefined;
  return id ? presetSetup(a, id) : null;
}

/**
 * The login a setup runs on for a chat's person: a plan's login; and a key that goes on with the conversation of the
 * chat's own plan on the same engine runs in the engine home that holds that conversation, the plan login's (EN32).
 */
export function withLogin(a: Agents, s: Setup, own: Setup, person: string): Admitted {
  if (s.preset.pays === "plan") return { ...s, login: loginOf(a, s.preset.engine, person) };
  if (s !== own && own.preset.pays === "plan" && own.preset.engine === s.preset.engine) return { ...s, login: loginOf(a, own.preset.engine, person) };
  return s;
}

/**
 * The one setup a chat runs on now, with its login: its own, or, once it moved to its person's fallback while its plan
 * is used up, that fallback (EN32). Admission, the waiting card, the people a provider's lines reach, the windows read
 * and the program check all take it from here.
 */
export function effectiveSetup(a: Agents, chat: { person: number; preset: string | null; model: string | null; effort?: string | null; fallback?: string | null; session?: string | null; session_login?: string | null }): Admitted | null {
  const own = setupOf(a, chat);
  if (!own || fallbackGone(a, chat)) return null;
  const fb = chat.fallback ? presetSetup(a, chat.fallback) : null;
  const chosen = withLogin(a, fb ?? own, own, String(chat.person));
  return chosen.preset.pays === "key" && chat.session && chat.session_login ? { ...chosen, login: chat.session_login } : chosen;
}

/**
 * Whether the fallback a chat moved to is gone from the settings: its approved setup is then no setup at all, and the
 * chat waits and says why rather than run on another one by itself (EN12 EN32).
 */
export const fallbackGone = (a: Agents, chat: { fallback?: string | null }): boolean => !!chat.fallback && !findPreset(a, chat.fallback);

/**
 * Whether a setup's plan is at its preset's hold line now, and until when: the latest reset of every window over that
 * line, null while one of them names none (LG16 EN32 MS15).
 */
export async function holdOf(sql: SQL, s: Admitted, now: Date): Promise<{ held: boolean; until: Date | null; use: Reading | null }> {
  if (s.preset.pays !== "plan") return { held: false, until: null, use: null };
  const all = await readings(sql, s.preset.engine, s.login ?? HOUSEHOLD_LOGIN, s.model, now);
  const over = all.filter((r) => r.used >= linesOf(s.preset).hold);
  const until = over.length && over.every((r) => r.resets) ? new Date(Math.max(...over.map((r) => r.resets!.getTime()))) : null;
  return { held: over.length > 0, until, use: all[0] ?? null };
}

/**
 * Whether the plan holds a run of this kind now, and until when (AM16 LG15 LG16): at its hold line, or for background
 * work at the background work threshold too, the latest reset of every window over that line, null while one of them
 * names none. Null when no window holds it, so a wait for any other cause is never told as the plan's.
 */
export async function quotaHold(sql: SQL, s: Admitted, kind: string, now: Date): Promise<{ until: Date | null } | null> {
  if (s.preset.pays !== "plan") return null;
  const lines = linesOf(s.preset);
  const at = isBackground(kind) ? Math.min(lines.background, lines.hold) : lines.hold;
  const over = (await readings(sql, s.preset.engine, s.login ?? HOUSEHOLD_LOGIN, s.model, now)).filter((r) => r.used >= at);
  if (!over.length) return null;
  return { until: over.every((r) => r.resets) ? new Date(Math.max(...over.map((r) => r.resets!.getTime()))) : null };
}

/**
 * A message no person started, which waits at the background work threshold: a turn's kind says (LG15). An errand,
 * another chat's message in a chain a person's own message started, counts as that person's own (AM14); so does a
 * council's news, which a person's request or their Approve started and which goes in order with their messages (CO28).
 */
export const isBackground = (kind: string): boolean => kind !== "person" && kind !== "brief" && kind !== "errand" && kind !== "council";

export interface GateDeps { sql: SQL; clock: Clock; machine: string; home: Home }

/**
 * The gate every engine run passes before it starts, on the setup it runs on (MS25 LG15 LG16 LG28 LG40): a message's
 * turn, a harvest and a handover alike. At the hold line nothing runs on the plan until the reset; at the background
 * work threshold a run no person started waits. A refused key waits until it is set again. A refused plan login, a key with no credit or a failing provider lets one
 * run through each time its retry is due, which is a real reply, never a test. True when it may start. Asked only to
 * look (`take` false), a waiting login, key or provider is not free, and no retry is taken; asked whether it could start
 * ("look"), one whose retry is due is, and the retry is left for the run that takes it once it has its slot (SL13).
 */
export async function admit(d: GateDeps, s: Admitted, kind: string, take: boolean | "look" = true): Promise<boolean> {
  const read = readSettings(d.home.settings);
  const now = d.clock.now();
  if (await refusedEffort(d.sql, s.preset, s.model, d.machine)) return false;
  // Nearly always nothing holds: one look, so a run starts as soon as it would without the gate.
  const look = await d.sql`select exists (select 1 from windows where used is not null and (resets_at is null or resets_at > ${now}))
                           or exists (select 1 from logins where state in ('broken', 'missing', 'credit', 'failing')) as any` as { any: boolean }[];
  if (!look[0]?.any) return true;
  const hold = await holdOf(d.sql, s, now);
  if (hold.held) return false;
  if (hold.use && hold.use.used >= linesOf(s.preset).background && isBackground(kind)) return false;
  const key = rowOf(s.preset, s.login, d.machine);
  const row = await loginRow(d.sql, key);
  if (row && WAITING.has(row.state)) {
    if (take === false) return false;
    if (s.preset.pays === "key" && ["broken", "missing"].includes(row.state)) return false;
    if (row.retry_at && new Date(row.retry_at) > now) return false;
    if (take === "look") return true;
    // One run takes the retry: the next is due one interval later.
    const next = new Date(now.getTime() + retryMinutes(read, row.state) * 60_000);
    const claimed = await d.sql`update logins set retry_at = ${next} where provider = ${key.provider} and login = ${key.login} and machine = ${key.machine}
                                and (retry_at is null or retry_at <= ${now}) returning provider`;
    if (!claimed.length) return false;
  }
  return true;
}

const retryMinutes = (read: Read, state: string) => (state === "credit" ? read.settings.creditRetry : read.settings.providerRetry);

/** What an engine run's end tells of its login, plan or key: a turn's result, or a harvest's. */
export type Ran = Pick<TurnResult, "ended" | "refused" | "windows" | "reason" | "keyRevision">;

/**
 * One engine job through the gate on the setup it runs on, and its end accounted as every run's (MS25 LG08 LG09 LG15
 * LG16): each job passes on its own, so a hold a harvest reaches stops the handover after it. The gate is looked at
 * first, and passed by `pass` only once the job has its slot, so a retry is taken by a run that can start; a job whose
 * `pass` is refused ends at once and gives its slot back (SL13). Null when the gate holds it; else what the job gave,
 * undefined when its chat admitted no job, and the refusal that holds it, if any.
 */
export async function gated<T>(d: GateDeps, s: Admitted, kind: string, run: (pass: () => Promise<boolean>) => Promise<T | undefined>, ran: (t: T) => Ran, marks = true): Promise<{ done: T | undefined; refused: Refusal | null } | null> {
  if (!(await admit(d, s, kind, "look"))) { if (marks) await effortMark(d, s); return null; }
  let held = false;
  const done = await run(async () => !(held = !(await admit(d, s, kind))));
  if (marks) await effortMark(d, s);
  if (held) return null;
  return { done, refused: done === undefined ? null : await afterTurn(d, s, ran(done)) };
}

/**
 * A run no chat turn makes, a worker's, a merge's, a fix's or a compact's, refused an effort its model does not take:
 * from the first refusal its setup is marked on the Board with the fix, as a chat's is, one line per setup however many
 * runs it holds (X35), and none while a chat's line names it. Each run it holds keeps it; `effortMarksSwept` takes it
 * away (EN25 MS25). Its setup warning never claims a message is kept.
 */
async function effortMark(d: GateDeps, s: Admitted): Promise<void> {
  const key = warningKey(d.machine, "effort-refused", runSubject(readSettings(d.home.settings).version, s));
  const cause = await refusedEffort(d.sql, s.preset, s.model, d.machine);
  const preset = presetName(s.preset);
  const shown = cause && (await d.sql`select 1 from warnings where machine = ${d.machine} and kind = 'effort-refused'
                                      and not starts_with(key, ${warningKey(d.machine, "effort-refused", RUN)})
                                      and what->'slots'->>'preset' = ${preset} and what->'slots'->>'cause' = ${String(cause)}`).length > 0;
  if (!cause || shown) { await d.sql`delete from warnings where key = ${key}`; return; }
  const at = d.clock.now();
  const repair = effortFix(s.preset, s.model, await cachedEfforts(d.sql, s.preset, s.model, d.machine), false);
  if (!(await raiseIn(d.sql, d.machine, { kind: "effort-refused", subject: key.slice(key.indexOf(":") + 1), what: { key: "effortWarning", slots: { preset, cause: repair } }, todo: { key: "effortChange" }, facts: [] }, at)))
    await d.sql`update warnings set checked_at = ${at} where key = ${key}`;
}

const RUN = "run-";
/** A run's mark is its setup's under the settings it was raised with: the fix the mark asks for is a settings change. */
const runSubject = (version: string, s: Admitted) => `${RUN}${version}-${presetId(s.preset)}-${s.model}`;

/**
 * Takes away the marks of setups no run is held on any more: at once when the settings changed since, as changing the
 * effort on the Board does, else once no held run has kept it for longer than a vault sync's interval, the longest a
 * held merge waits before it is tried again.
 */
export async function effortMarksSwept(d: GateDeps): Promise<void> {
  const read = readSettings(d.home.settings);
  const runs = warningKey(d.machine, "effort-refused", RUN);
  const stale = new Date(d.clock.now().getTime() - (read.settings.syncInterval + 1) * 60_000);
  await d.sql`delete from warnings where machine = ${d.machine} and starts_with(key, ${runs})
              and (not starts_with(key, ${runs + read.version + "-"}) or checked_at < ${stale})`;
}

/** Words of a reason, as a stored line or a Line. */
const words = (r: TurnResult["reason"]): string => (r === null ? "" : String(r));

/**
 * What a run's end says of its login, plan or key (LG08 LG09 LG14 LG28 LG40): an answer proves the login works; a
 * refusal records its cause and when it is tried again. A provider failing meanwhile leaves a refused login or a key
 * out of credit as it is: only a real reply says it works. The windows the engine reported are kept. The refusal that
 * holds the run, or null.
 */
export async function afterTurn(d: GateDeps, s: Admitted, r: Ran): Promise<Refusal | null> {
  if (s.preset.pays === "key" && r.keyRevision !== undefined) {
    return await d.sql.begin(async (tx) => {
      const name = `keys/${s.preset.key!}`;
      await secretLock(tx, name);
      // A late refusal or success describes only the credential the process actually held.
      if (r.keyRevision !== await secretRevision(tx, d.home, name)) return r.refused;
      return await recordLogin({ ...d, sql: tx }, s, r);
    });
  }
  return await recordLogin(d, s, r);
}

async function recordLogin(d: GateDeps, s: Admitted, r: Ran): Promise<Refusal | null> {
  const read = readSettings(d.home.settings);
  const now = d.clock.now();
  const p = s.preset;
  if (p.pays === "plan") for (const w of r.windows) await saveWindow(d.sql, p.engine, s.login ?? HOUSEHOLD_LOGIN, w, now);
  const key = rowOf(p, s.login, d.machine);
  if (r.ended === "answered") {
    await d.sql`insert into logins (provider, login, machine, state, checked_at, worked) values (${key.provider}, ${key.login}, ${key.machine}, 'works', ${now}, true)
                on conflict (provider, login, machine) do update set state = 'works', why = null, since = null, checked_at = ${now}, retry_at = null, failures = 0, worked = true, locked = false`;
    return null;
  }
  const cause = r.refused;
  if (cause === null) return null;
  if (cause === "plan") {
    // A plan refused with no window that says when it resets is tried again after Retry (LG16).
    if (!r.windows.some((w) => w.rejected && w.resets)) {
      await saveWindow(d.sql, p.engine, s.login ?? HOUSEHOLD_LOGIN, { name: "five_hour", used: 100, resets: new Date(now.getTime() + read.settings.providerRetry * 60_000), rejected: true }, now);
    }
    return cause;
  }
  const state = cause === "login" ? "login" : cause === "credit" ? "credit" : "failing";
  // A login refused because the Mac's keychain is locked is no login gone: only unlocking that Mac helps (SR16).
  const locked = cause === "login" && keychainLocked(words(r.reason));
  const retry = cause === "login" && p.pays === "key" ? null : new Date(now.getTime() + retryMinutes(read, state === "credit" ? "credit" : "failing") * 60_000);
  // A refused login that never worked is a missing one: "has no login" rather than "needs a new login" (LG11).
  await d.sql`insert into logins (provider, login, machine, state, why, since, retry_at, failures, locked)
              values (${key.provider}, ${key.login}, ${key.machine}, ${state === "login" ? "missing" : state}, ${words(r.reason)}, ${now}, ${retry}, 1, ${locked})
              on conflict (provider, login, machine) do update set
                locked = excluded.locked,
                state = case when ${state} = 'failing' and logins.state in ('broken', 'missing', 'credit') then logins.state
                             when ${state} = 'login' then (case when logins.worked then 'broken' else 'missing' end) else ${state} end,
                why = excluded.why,
                retry_at = case when ${state} = 'failing' and logins.state = 'credit' then ${new Date(now.getTime() + read.settings.creditRetry * 60_000)} else excluded.retry_at end,
                since = case when logins.state in ('broken', 'missing', 'credit', 'failing') then logins.since else excluded.since end,
                failures = case when logins.state = 'failing' then logins.failures + 1 else 1 end`;
  return cause;
}


/**
 * One plan window as an engine reported it, as of when it reported it: a reading older than the one kept never
 * replaces it (LG16). A reading with no percent keeps the last one of the same window; a window with a new reset is a
 * new window, whose percent is only what this reading says, unknown when it says none. One that says the plan has no
 * such window clears it.
 */
export async function saveWindow(sql: SQL, engine: string, login: string, w: Window, at: Date): Promise<void> {
  const when = w.at ?? at;
  const absent = w.absent ?? false;
  await sql`insert into windows (engine, login, name, used, resets_at, read_at, absent) values (${engine}, ${login}, ${w.name}, ${w.used}, ${w.resets}, ${when}, ${absent})
            on conflict (engine, login, name) do update set
              used = case when excluded.absent then null
                          when excluded.resets_at is not null and excluded.resets_at is distinct from windows.resets_at then excluded.used
                          else coalesce(excluded.used, windows.used) end,
              resets_at = case when excluded.absent then null else coalesce(excluded.resets_at, windows.resets_at) end,
              read_at = excluded.read_at, absent = excluded.absent
            where windows.read_at <= excluded.read_at`;
}

/** A time as the household reads it, in its zone. */
export function when(at: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(at);
}

/**
 * Why a chat's message waits on its login, plan or key, in page 201's order (MS15 MS25): login refused, plan used up,
 * out of credit, then a provider's last try failed, from the first failure (MS15); the separate notification threshold is LG28. It is the setup the
 * chat runs on now that says, its fallback's while it runs on that. Null when none holds.
 */
export async function waitCause(sql: SQL, read: Read, chat: ChatRow, now: Date, kind = "person", setup?: Admitted): Promise<Said | null> {
  const s = setup ?? effectiveSetup(read.agents, chat);
  if (!s) return null;
  const effort = await refusedEffort(sql, s.preset, s.model, chat.machine);
  if (effort) return { key: "waitEffort", slots: { cause: effort } };
  const row = await loginRow(sql, rowOf(s.preset, s.login, chat.machine));
  if (row && (row.state === "broken" || row.state === "missing")) return { key: s.preset.pays === "key" ? "waitKey" : "waitLogin" };
  const hold = await quotaHold(sql, s, kind, now);
  if (hold) return { key: "waitPlan", slots: { date: hold.until ? when(hold.until, read.settings.timeZone) : line("quotaNoReading") } };
  if (row?.state === "credit") return { key: "waitCredit" };
  if (row?.state === "failing") {
    const seconds = row.retry_at ? Math.max(0, Math.round((new Date(row.retry_at).getTime() - now.getTime()) / 1000)) : 0;
    return { key: "waitLastTry", slots: { cause: row.why ?? "", seconds } };
  }
  return null;
}

/**
 * A provider as a person reads it: a plan by its engine's plan, a key by the provider its presets name, never by the
 * key's own name, which only the Hub's accounting keeps (LG17 LG40).
 */
/** A key's provider as its own name is written, where the catalog has it; else its word with a capital. */
const KEY_PROVIDERS: Partial<Record<string, LineKey>> = { openai: "statusProviderOpenai", openrouter: "statusProviderOpenrouter" };
export const keyProvider = (provider: string): string => { const k = KEY_PROVIDERS[provider]; return k ? line(k) : provider.charAt(0).toUpperCase() + provider.slice(1); };

/** A key by the name Status gives the provider it pays (LG17 SE12): "OpenRouter key". */
export const keyName = (a: Agents, key: string): Line => line("providerKey", { provider: keyProvider(a.presets.find((p) => p.pays === "key" && p.key === key)?.provider ?? key) });

/** A plan by the name Status gives it (LG17 SE12): "Claude plan". */
export const planName = (a: Agents, engine: string): Line => line("providerPlan", { provider: String(providerName(a, engine)) });

export function providerName(a: Agents, provider: string): Line | string {
  if (provider === "claude-code") return line("providerClaude");
  if (provider === "codex") return line("providerChatGpt");
  const key = provider.replace(/^key:/, "");
  return a.presets.find((p) => p.pays === "key" && p.key === key)?.provider ?? key;
}

/** One open chat on a plan, with the setup it runs on now and that plan's highest reading that holds its model. */
export interface PlanChat { chat: ChatRow; setup: Admitted; engine: string; login: string; use: Reading | null; notice: boolean; held: boolean }

/**
 * Every open chat that runs on a plan now, each measured against its own preset's notice line and hold line, never
 * another preset's (LG14 LG23): who is told what is grouped from these.
 */
export async function chatsOnPlans(sql: SQL, a: Agents, now: Date): Promise<PlanChat[]> {
  const chats = await sql`select * from chats where state = 'open' and gone_at is null order by id` as ChatRow[];
  const out: PlanChat[] = [];
  for (const chat of chats) {
    const s = effectiveSetup(a, chat);
    if (!s || s.preset.pays !== "plan") continue;
    const hold = await holdOf(sql, s, now);
    const l = linesOf(s.preset);
    out.push({ chat, setup: s, engine: s.preset.engine, login: s.login!, use: hold.use, held: hold.held, notice: !!hold.use && hold.use.used >= l.notice });
  }
  return out;
}

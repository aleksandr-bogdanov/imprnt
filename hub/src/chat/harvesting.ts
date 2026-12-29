import { nextDailyTime, onceADay } from "../daily.ts";
import { harvestModeOf, readSettings } from "../settings/settings.ts";
import { settleWarnings, type Finding } from "../store/store.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { admit, effectiveSetup, when, type Admitted } from "../logins/state.ts";
import { leaveLine } from "../slots/slots.ts";
import { harvested } from "./compact.ts";
import { harvestable, harvestEnded, harvestModelOf, talkOf } from "./harvest.ts";
import { chatOf, done, request, say, stepTo, type LifeDeps, type Once, type RequestRow } from "./lifecycle.ts";
import { boardAddress } from "../logins/lines.ts";
import { joinedTo } from "../machines/joined.ts";
import type { ChatRow, HarvestFailure } from "./posts.ts";

// The harvest with the Hub (page 104): the daily harvest at the Board's time, a harvest a person asks for in a chat or
// on the Board, and the one an engine change leaves behind (EN22), each as the chat's harvest choice allows (HV05), each a `harvest` request that its chat's machine
// runs through Core's own Harvest tool, one chat at a time (HV33); its lines in the chat, its error on the Board, and
// the Board's warning for a chat whose talk waits too long.

/** Who asked a harvest: the daily time, a person in a chat or on the Board, or, with none, an engine change (EN22). */
type By = "daily" | "person" | "board" | undefined;

/**
 * The daily harvest, on the main machine: once the Board's harvest time has passed in the household's zone, every chat
 * with new talk is asked for a harvest, once for that day, also when the Hub starts after a time it was down for (HV01
 * HV04). Only a chat set to harvest every night is in it, and not one whose last harvest failed for a reason that needs
 * a person (HV05 HV36). An archived chat is still harvested (HV29).
 */
export async function dailyHarvest(d: Pick<LifeDeps, "sql" | "clock" | "home">): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const at = d.clock.now();
  await onceADay(d.sql, "harvest", at, s.harvestTime, s.timeZone, async (tx) => {
    for (const chat of await tx`select * from chats where state in ('open', 'archived') and gone_at is null and coalesce(harvest_mode, ${s.harvestMode}) = 'nightly'
                                and coalesce((harvest_failed->>'again')::boolean, true) order by id` as ChatRow[]) {
      if (await harvestable(tx, chat)) await request(tx, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at });
    }
  });
}

/**
 * This machine's harvest requests, the oldest first, once nothing else is changing a chat's conversation. A chat being
 * archived or deleted waits (HV29).
 */
export async function harvests(d: LifeDeps, once: Once): Promise<void> {
  for (const r of await d.sql`select r.* from requests r join chats c on c.id = r.chat
                              where r.state = 'open' and r.kind = 'harvest' and c.machine = ${d.machine} and c.state in ('open', 'archived')
                              and c.gone_at is null and not c.changing order by r.id` as RequestRow[]) {
    once(`harvest:${r.chat}`, async () => { const chat = await chatOf(d.sql, r.chat); if (chat) await harvestRun(d, chat, r); });
  }
}

/**
 * One harvest request. A person's runs also at the background work threshold; the daily one is skipped there until the
 * next harvest time, with a line (HV25). It gives its slot to a person's message and runs again later (HV39). Its saves
 * show in the chat's write line (HV13); a person's that saved nothing says so (HV14); a failure says why in the chat and
 * on the Board (HV22 HV36).
 */
async function harvestRun(d: LifeDeps, chat: ChatRow, r: RequestRow): Promise<void> {
  const by = r.args.by as By;
  const asked = by === "person" || by === "board";
  const read = readSettings(d.home.settings);
  // The choice as the harvest starts holds, also when it changed after the ask (HV05).
  const mode = harvestModeOf(chat, read.settings);
  if (mode === "never" || (by === "daily" && mode !== "nightly")) {
    // Asked in the chat: it says where harvesting is set, its Board page, and harvests nothing (HV06).
    await d.sql.begin(async (tx) => {
      await done(tx, r, d.clock.now());
      if (by === "person") await say({ ...d, sql: tx }, chat, "lineNeverHarvest", { link: `${boardAddress(read.settings, joinedTo(d.home)?.main ?? d.machine)}/chats/${chat.id}` });
    });
    return;
  }
  // A harvest a person asked for in the same chat does the daily one's work, with their point and model.
  if (by === "daily" && (await d.sql`select 1 from requests where chat = ${chat.id} and kind = 'harvest' and state = 'open' and args->>'by' in ('person', 'board')`).length)
    return void await done(d.sql, r, d.clock.now());
  const own = effectiveSetup(read.agents, chat);
  // A person's ask is answered at once, whatever the harvest then waits for (HV26 HV38).
  if (by === "person" && r.step === null) await d.sql.begin(async (tx) => {
    await stepTo(tx, r, "told");
    const model = (typeof r.args.model === "string" && r.args.model) || "";
    if (!r.args.from && !model) await say({ ...d, sql: tx }, chat, "lineHarvesting");
    else await say({ ...d, sql: tx }, chat, "lineHarvestingAgain", { point: r.args.from ? when(new Date(r.args.from), read.settings.timeZone) : line("harvestPointLast"),
      model: model || harvestModelOf(read.agents.people, chat.person) || own?.model || "" });
  });
  if (!own) {
    // An engine change's talk waits for a setup to save it on, as before; a harvest asked by time or by a person fails.
    if (by) await failed(d, chat, r, { key: "harvestWhyNotOffered", again: false });
    return;
  }
  const model = (typeof r.args.model === "string" && r.args.model) || harvestModelOf(read.agents.people, chat.person) || own.model;
  const runOn: Admitted = { ...own, model };
  const since = typeof r.args.from === "string" ? new Date(r.args.from) : null;
  if (!since && !(await harvestable(d.sql, chat))) {
    await done(d.sql, r, d.clock.now());
    if (asked) await say(d, chat, "lineHarvestNothing");
    return;
  }
  const h = await harvested(d, chat, runOn, asked ? "person" : "background", { chat: chat.id, machine: d.machine, engine: runOn.preset.engine,
    login: runOn.login ?? null, waiter: { request: Number(r.id), person: false, since: new Date(r.asked_at) } }, true, since,
    // The report alert off silences the daily harvest's line; the line itself always comes (X32).
    by === "daily" && read.agents.people[String(chat.person)]?.harvestAlert === "off");
  if (h.end === "held") {
    await leaveLine(d.sql, { request: Number(r.id) });
    // Held only for being background work, which a person's harvest would pass: the threshold (HV25 LG15).
    if (by === "daily" && await admit({ sql: d.sql, clock: d.clock, machine: d.machine, home: d.home }, runOn, "person", "look")) {
      await d.sql.begin(async (tx) => {
        await done(tx, r, d.clock.now(), "skipped");
        await say({ ...d, sql: tx }, chat, "lineHarvestSkipped", { time: when(nextDailyTime(d.clock.now(), read.settings.harvestTime, read.settings.timeZone), read.settings.timeZone) });
      });
    }
    return;
  }
  // Waiting for a slot, a chat's closing or the Hub's start, or for a plan to come back, leaves the request to run again.
  if (h.end === "waits" || h.end === "refused") return;
  if (h.end === "failed") return void await failed(d, chat, r, h.failure ?? { key: "harvestWhyNoFinish", again: true }, h.said);
  await d.sql.begin(async (tx) => {
    await h.cover(tx);
    const failedBefore = await harvestEnded(tx, d.machine, chat, null, d.clock.now());
    await done(tx, r, d.clock.now());
    // Notes saved have their Saved line (HV13). Else a person who asked hears there was nothing (HV14), and a chat whose
    // last word was a failure hears this one worked (HV41).
    if (!h.saved.length && asked) await say({ ...d, sql: tx }, chat, "lineHarvestNothing");
    else if (!h.saved.length && failedBefore) await say({ ...d, sql: tx }, chat, "lineHarvestAfterAll");
    else if (!h.saved.length) await say({ ...d, sql: tx }, chat, "lineHarvestedNothing", {}, true);
  });
}

/**
 * A harvest that failed: nothing was merged, and the next harvest reads the same messages (HV36). The chat says why,
 * and whether it tries again at the next harvest time or waits for Try again on the Board; past what the reason names,
 * the engine's or Core's own words go to the log (HV22 HV15 X29).
 */
async function failed(d: LifeDeps, chat: ChatRow, r: RequestRow, failure: HarvestFailure, said?: string): Promise<void> {
  d.log.write("error", "logHarvestFailed", { chat: chat.name, said: said || line(failure.key, failure.slots as never) });
  const s = readSettings(d.home.settings).settings;
  const reason = line(failure.key, failure.slots as never);
  // A chat harvested only before a compact is not tried again at the next harvest time, but before its next compact.
  const [key, slots]: [LineKey, Record<string, string>] = failure.key === "harvestWhyPastLimit" ? ["lineHarvestFailedLong", { time: failure.slots?.time ?? "" }]
    : failure.again && harvestModeOf(chat, s) === "compact" ? ["lineHarvestFailedCompact", { reason }]
    : failure.again ? ["lineHarvestFailedAgain", { reason, time: when(nextDailyTime(d.clock.now(), s.harvestTime, s.timeZone), s.timeZone) }]
    : ["lineHarvestFailedPerson", { reason }];
  await d.sql.begin(async (tx) => {
    await harvestEnded(tx, d.machine, chat, failure, d.clock.now());
    await done(tx, r, d.clock.now());
    await say({ ...d, sql: tx }, chat, key, slots);
  });
}

/** How often the Board's warning for chats behind is looked at, in milliseconds. */
const BEHIND_EVERY = 60_000;

/**
 * The Board's warning for each chat whose oldest unharvested message is older than the behind warning, with why: its
 * last harvest's failure, a night skipped at the plan's threshold, or no harvest since (HV28). Only a chat set to
 * harvest every night can be behind: another one's talk waits by its own choice.
 */
export async function behind(d: Pick<LifeDeps, "sql" | "clock" | "home" | "machine">, state: { behindAt?: number }): Promise<void> {
  const now = d.clock.now();
  if (state.behindAt !== undefined && now.getTime() - state.behindAt < BEHIND_EVERY) return;
  state.behindAt = now.getTime();
  const s = readSettings(d.home.settings).settings;
  const findings: Finding[] = [];
  for (const chat of await d.sql`select * from chats where state in ('open', 'archived') and gone_at is null and coalesce(harvest_mode, ${s.harvestMode}) = 'nightly' order by id` as ChatRow[]) {
    const oldest = (await talkOf(d.sql, chat, Number.MAX_SAFE_INTEGER, 1))[0]?.at;
    if (!oldest) continue;
    const age = now.getTime() - new Date(oldest).getTime();
    if (age < s.harvestBehind * 86_400_000) continue;
    const skipped = (await d.sql`select step from requests where chat = ${chat.id} and kind = 'harvest' and state = 'done' order by id desc limit 1` as { step: string | null }[])[0]?.step === "skipped";
    const f = chat.harvest_failed;
    // The title alone says a harvest simply has not run; a reason is added only when there is one to tell.
    const reason = f ? { key: f.key, ...(f.slots ? { slots: f.slots } : {}) } : skipped ? { key: "harvestBehindSkipped" as const } : null;
    const days = Math.floor(age / 86_400_000);
    const age_ = line("backupAgeDays", { days });
    findings.push({ kind: "harvest-behind", subject: String(chat.id), what: reason ? { key: "harvestBehindWhy", slots: { chat: chat.name, age: age_, reason } } : { key: "harvestBehindWarning", slots: { chat: chat.name, age: age_ } },
      todo: { key: "harvestBehindTodo", slots: { chat: chat.name } }, facts: [] });
  }
  await settleWarnings(d.sql, d.machine, ["harvest-behind"], findings, now);
  // A failed harvest's error lasts only while its chat is still harvested: not once it is gone or never harvested.
  await d.sql`delete from warnings w where kind = 'harvest-failed' and not exists (select 1 from chats c
              where w.key like '%/harvest-failed:' || c.id and c.harvest_failed is not null and c.gone_at is null and coalesce(c.harvest_mode, ${s.harvestMode}) <> 'never')`;
}

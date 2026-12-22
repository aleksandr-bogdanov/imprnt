import { afterEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineHome } from "../engines/driver.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { testBoard } from "../board/test-board.ts";
import { linesOf, presetId, type Preset } from "../engines/presets.ts";
import { storeBackground } from "../chat/intake.ts";
import { DEFAULTS, readSettings } from "../settings/settings.ts";
import { said } from "../text/said.ts";
import { doneAll } from "../test-home.ts";
import { cardUntil, chatHome, OPUS, runUntil, setting, type ChatHome } from "../chat/test-chats.ts";
import { FakeHarvester } from "../chat/test-lifecycle.ts";
import type { TaskKind } from "../chat/runtime.ts";
import { endJob, startJob } from "../chat/jobs.ts";
import { request } from "../chat/lifecycle.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

// A plan filling up (LG14 LG15 LG16 LG23 LG27 EN32 MS25), read only from what each engine reports, and the Status
// page's view of it (LG17 LG18 LG20).

afterEach(doneAll, 60_000);

const SLOW = 180_000;
const KEYED: Preset = { engine: "opencode", model: "qwen/qwen3-coder", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
/** The clock's start, 09:00 UTC on 30 November, and three hours later, as Unix seconds. */
const NOON = Date.parse("2026-11-30T12:00:00Z") / 1000;

/** Moves the clock far at once, then a few seconds one by one, so the chats see the time it is then. */
async function jump(h: ChatHome, seconds: number, but: TaskKind[] = []): Promise<void> {
  h.t.clock.advance((seconds - 3) * 1000);
  await h.run(3, but);
}

/** Runs the chats until something holds, and whether it does. */
async function runs(h: ChatHome, ok: () => boolean): Promise<boolean> {
  for (let i = 0; i < 40 && !ok(); i++) { await h.run(1); await Bun.sleep(25); }
  return ok();
}

const lines = async (h: ChatHome, place: string) => (await h.said("discord", place)).map((l) => l.replace(/^-# /, ""));

/** Claude Code's `rate_limit_event` for its 5-hour window. */
const fiveHours = (status: string, utilization?: number) => ({ status, rateLimitType: "five_hour", resetsAt: NOON, ...(utilization === undefined ? {} : { utilization }) });

test("[LG14][LG16][MS25] a used-up plan window is handled like a broken login: at the hold line every message on the plan waits for the reset, its card says when it resumes, each person gets one line, never one per chat; after the reset the waiting messages are answered and each person told hears it works again", async () => {
  expect(DEFAULTS().providerRetry).toBe(5);
  const h = await chatHome({ preset: OPUS });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const { discord: sd } = await h.person("Sam Okafor", { discord: "222" });
  const recipes = await h.chat(id, "discord", "recipes");
  h.script({ rateLimits: [fiveHours("rejected")], steps: [{ refuse: { claude: "rate_limit" } }] });
  await h.start();
  const m = h.discord.say(recipes.place, "111", "plan dinner");
  const n = h.discord.say(md!.place, "111", "and lunch");
  await h.run(6);
  for (const x of [m, n]) expect((await h.message(x.id)).outcome).toBeNull();
  expect((await h.message(m.id)).held).toBe("plan");
  expect((await h.card(m.id))!.text).toContain(line("waitPlan", { date: "30 Nov 2026 at 12:00" }));
  const hold = line("linePlanHold", { provider: "Claude", n: "300" });
  expect((await lines(h, md!.place)).filter((l) => l.startsWith("Claude plan is used up"))).toEqual([hold]);
  expect((await lines(h, sd!.place)).filter((l) => l.startsWith("Claude plan is used up"))).toEqual([hold]);
  // Nothing tries before the reset.
  const starts = h.t.engines.calls().length;
  h.script({});
  await jump(h, 170 * 60);
  expect(h.t.engines.calls().length).toBe(starts);
  await jump(h, 11 * 60);
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await runUntil(h, n.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  expect((await lines(h, md!.place)).filter((l) => l.includes("works again"))).toEqual([line("lineLoginWorks", { provider: "Claude", machine: h.t.machine })]);
  expect((await lines(h, sd!.place)).filter((l) => l.includes("works again"))).toEqual([line("lineLoginWorks", { provider: "Claude", machine: h.t.machine })]);
}, SLOW);

test("[LG14][LG23] the three lines are each chat's own preset's: two presets in use with different lines and an unused lower one, and exactly the people and chats each line holds are told and held", async () => {
  const LOW: Preset = { ...OPUS, notice: 80, hold: 95 };
  const SONNET: Preset = { ...OPUS, model: "sonnet", notice: 92 };
  const UNUSED: Preset = { ...OPUS, model: "haiku", background: 40, notice: 50, hold: 60 };
  const h = await chatHome({ preset: LOW });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const { id: sam, discord: sd } = await h.person("Sam Okafor", { discord: "222" });
  setting(h, { presets: [LOW, SONNET, UNUSED], household: presetId(LOW), people: { [String(sam)]: { preset: presetId(SONNET) } } });
  void mara;
  const reading = async (used: number) => { await h.sql`delete from windows`; await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', ${used}, ${new Date(NOON * 1000)}, ${h.t.clock.now()})`; };
  await reading(85);
  await h.start();
  const answered = async (place: string, who: string) => { const x = h.discord.say(place, who, "hello"); expect((await runUntil(h, x.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull(); };
  await answered(md!.place, "111");
  await answered(sd!.place, "222");
  await h.run(2);
  // 85%: past Mara's notice line of 80, under Sam's 92; under every hold line in use.
  expect((await lines(h, md!.place)).filter((l) => l.startsWith("Claude plan:"))).toEqual([line("linePlanNotice", { provider: "Claude", percent: "85" })]);
  expect((await lines(h, sd!.place)).filter((l) => l.startsWith("Claude plan:"))).toEqual([]);
  // 96%: Mara's chats are at their hold line of 95 and wait; Sam's are past his notice line and still answer.
  await reading(96);
  const held = h.discord.say(md!.place, "111", "still there?");
  await answered(sd!.place, "222");
  await h.run(3);
  expect((await h.message(held.id)).acked_at).toBeNull();
  expect((await lines(h, md!.place)).filter((l) => l.startsWith("Claude plan is used up"))).toHaveLength(1);
  expect((await lines(h, sd!.place)).filter((l) => l.startsWith("Claude plan:"))).toEqual([line("linePlanNotice", { provider: "Claude", percent: "96" })]);
}, SLOW);

test("[LG14][LG16][MS15] each Claude window keeps its own name: a model's own weekly limit holds only that model; a chat waits until every window over its preset's hold line has reset, and its card names that time", async () => {
  const SONNET: Preset = { ...OPUS, model: "sonnet" };
  const h = await chatHome({ preset: { ...OPUS, hold: 95 } });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const sonnet = await h.chat(mara, "discord", "sonnet");
  setting(h, { presets: [{ ...OPUS, hold: 95 }, SONNET] });
  await h.sql`update chats set preset = ${presetId(SONNET)}, model = 'sonnet', engine = 'claude-code' where id = ${sonnet.id}`;
  // Claude Code reports each limit as its own `rateLimitType` (claude-agent-sdk-python v0.2.189, RateLimitType).
  h.script({ rateLimits: [{ status: "allowed_warning", rateLimitType: "five_hour", utilization: 1, resetsAt: NOON },
    { status: "allowed", rateLimitType: "seven_day", utilization: 0.2, resetsAt: NOON + 3 * 86_400 },
    { status: "allowed_warning", rateLimitType: "seven_day_opus", utilization: 1, resetsAt: NOON + 86_400 }] });
  await h.start();
  const first = h.discord.say(md!.place, "111", "one");
  expect((await runUntil(h, first.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await h.sql`select name, used from windows order by name`).map((r: any) => [r.name, Math.round(Number(r.used))])).toEqual([["five_hour", 100], ["seven_day", 20], ["seven_day_opus", 100]]);
  h.script({});
  const opus = h.discord.say(md!.place, "111", "two");
  const other = h.discord.say(sonnet.place, "111", "on sonnet");
  await h.run(4);
  expect((await h.message(opus.id)).held === "plan" && (await h.message(opus.id)).acked_at === null).toBe(true);
  // Opus's own week is over the hold line of 95 too: the chat resumes when it resets, a day after the 5 hours.
  expect((await cardUntil(h, opus.id, (t) => t.includes("It resumes")))).toContain(line("waitPlan", { date: "1 Dec 2026 at 12:00" }));
  // The opus week, used up, does not hold sonnet; the 5 hours, at sonnet's hold line of 100, does. The sonnet chat's
  // message is read from Discord on its own tick, so the test waits until the Hub has stored and held it.
  expect(await runUntil(h, other.id, (r) => r.held === "plan")).toMatchObject({ held: "plan", acked_at: null });
  await h.sql`update windows set used = 50 where name = 'five_hour'`;
  expect((await runUntil(h, other.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await h.message(opus.id)).acked_at).toBeNull();
}, SLOW);

test("[LG15] at the background work threshold, work no person started waits while people's messages go first; below it, it runs", async () => {
  // Page 208's defaults: background work threshold 85%, notice line 95%, hold line 100%.
  expect(linesOf(OPUS)).toEqual({ background: 85, notice: 95, hold: 100 });
  const h = await chatHome({ preset: OPUS });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  h.script({ rateLimits: [fiveHours("allowed_warning", 0.86)] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  const bg = await storeBackground(h.sql, md!.id, "Write the weekly report", h.t.clock.now());
  await h.run(10);
  expect((await h.sql`select acked_at from messages where id = ${bg}`)[0].acked_at).toBeNull();
  // A person's message still goes.
  const n = h.discord.say(md!.place, "111", "and now?");
  expect((await runUntil(h, n.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect((await h.sql`select acked_at from messages where id = ${bg}`)[0].acked_at).toBeNull();
  // A preset whose threshold is higher lets it run.
  setting(h, { presets: [{ ...OPUS, background: 90 }], household: presetId(OPUS) });
  await h.run(5);
  expect((await h.sql`select answer from messages where id = ${bg}`)[0].answer).not.toBeNull();
}, SLOW);

test("[LG23] at the notice line each person who uses the plan gets one line and the Status page warns; a higher reading does not repeat it; the line is each preset's own", async () => {
  const h = await chatHome({ preset: { ...OPUS, notice: 90 } });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  h.script({ rateLimits: [fiveHours("allowed_warning", 0.91)] });
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  const notice = line("linePlanNotice", { provider: "Claude", percent: "91" });
  expect((await lines(h, md!.place)).filter((l) => l.includes("Claude plan:"))).toEqual([notice]);
  h.script({ rateLimits: [fiveHours("allowed_warning", 0.94)] });
  const n = h.discord.say(md!.place, "111", "again");
  expect((await runUntil(h, n.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  expect((await lines(h, md!.place)).filter((l) => l.includes("Claude plan:"))).toEqual([notice]);
  const [w] = await h.sql`select * from warnings where kind = 'plan-notice'`;
  expect<string>(said(w.what)).toBe(line("planNoticeWhat", { provider: "Claude", percent: "94" }));
  expect((await b.get("/")).text).toContain(line("planNoticeWhat", { provider: "Claude", percent: "94" }));
}, SLOW);

test("[LG27][LG17][LG18][LG20] the ChatGPT plan windows are read every hour, between replies, from what Codex wrote in the login's own home, and never by a call; the Status page shows each provider's windows, used, or its spend, its chats and tokens, and its page the usage by day", async () => {
  expect(DEFAULTS().chatgptReading).toBe(60);
  expect(DEFAULTS().spendPeriod).toBe(7);
  const h = await chatHome({ preset: CODEX });
  setting(h, { presets: [CODEX, KEYED], prices: [{ model: "qwen/qwen3-coder", input: 1, output: 4, from: "2026-11-01" }] });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const keyed = await h.chat(id, "discord", "keyed");
  await h.sql`update chats set preset = ${presetId(KEYED)}, model = ${KEYED.model}, engine = 'opencode' where id = ${keyed.id}`;
  const b = await testBoard(h.t);
  h.script({ tokens: { input: 1000, output: 500, cached: 0 }, codexLimits: { primary: { used_percent: 40, window_minutes: 300, resets_at: NOON }, secondary: { used_percent: 12.4, window_minutes: 10080, resets_at: NOON + 86_400 } } });
  await h.start();
  // The first reading, before any turn: Codex has written nothing yet.
  await h.run(2);
  const m = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  const k = h.discord.say(keyed.place, "111", "and the key");
  expect((await runUntil(h, k.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  // Not read yet: the reading comes every ChatGPT reading, and no call is made for it.
  expect(await h.sql`select * from windows`).toEqual([]);
  expect(h.t.engines.calls().length).toBe(2);
  expect((await b.get("/")).text).toContain(`ChatGPT plan ${line("quotaNoReading")}`);
  await jump(h, 60 * 60);
  expect((await h.sql`select name, used from windows order by name`).map((r: any) => [r.name, Number(r.used)])).toEqual([["five_hour", 40], ["seven_day", 12.4]]);
  expect(h.t.engines.calls().length).toBe(2);
  const status = (await b.get("/")).text;
  expect(status).toContain(`ChatGPT plan ${line("quotaFiveHours", { percent: "40", when: "30 Nov 2026 at 12:00" })} · ${line("quotaWeek", { percent: "12" })}`);
  expect(status).toContain(`OpenRouter key ${line("quotaSpent", { days: "7", cost: "0.00 dollars" })}`);
  expect(status).toContain("General · Mara Lind: 1,500 tokens");
  expect(status).toContain("keyed: 1,500 tokens");
  const page = (await b.get("/providers/key-openrouter")).text;
  expect(page).toContain("2026-11-30: 1 turns, 1,500 tokens, 0.00 dollars");
  // Between replies only: while a Codex turn runs, the hour's reading waits for it to end.
  const go = join(h.t.root, "go.json");
  h.script({ codexAt: "2026-11-30T10:00:00.000Z", codexLimits: { primary: { used_percent: 55, window_minutes: 300, resets_at: NOON }, secondary: { used_percent: 20, window_minutes: 10080, resets_at: NOON + 86_400 } }, steps: [{ text: "working" }, { wait: go }] });
  const w = h.discord.say(md!.place, "111", "a long one");
  expect((await runUntil(h, w.id, (r) => r.started_at !== null)).started_at).not.toBeNull();
  await jump(h, 60 * 60, ["turn"]);
  expect((await h.sql`select used from windows where name = 'five_hour'`).map((r: any) => Number(r.used))).toEqual([40]);
  writeFileSync(go, JSON.stringify([{ text: "done" }]));
  expect((await runUntil(h, w.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.run(2);
  const five = async () => (await h.sql`select used from windows where name = 'five_hour'`).map((r: any) => (r.used === null ? null : Number(r.used)));
  expect(await five()).toEqual([55]);
  const answered = async (text: string) => { const x = h.discord.say(md!.place, "111", text); expect((await runUntil(h, x.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull(); };
  // A snapshot older than the reading kept, as an idle chat's on another machine may be, never replaces it.
  h.script({ codexAt: "2026-11-30T08:00:00.000Z", codexLimits: { primary: { used_percent: 10, window_minutes: 300, resets_at: NOON }, secondary: { used_percent: 5, window_minutes: 10080, resets_at: NOON + 86_400 } } });
  await answered("old");
  await jump(h, 60 * 60);
  expect(await five()).toEqual([55]);
  // A newer snapshot with a week and no 5 hours: the plan has no 5-hour limit. While a handover runs Codex on this login,
  // the hour's reading waits for it as for a turn, though the chat it moves is the key's, as a move to a fallback is.
  h.script({ codexAt: "2026-11-30T12:30:00.000Z", codexLimits: { secondary: { used_percent: 20, window_minutes: 10080, resets_at: NOON + 86_400 } } });
  await answered("newer");
  const other = await startJob(h.sql, { chat: keyed.id, kind: "handover", label: "handover", machine: h.t.machine, at: h.t.clock.now(), engine: "opencode", login: null }, () => {});
  const job = await startJob(h.sql, { chat: keyed.id, kind: "handover", label: "handover", machine: h.t.machine, at: h.t.clock.now(), engine: "codex", login: "household" }, () => {});
  await jump(h, 60 * 60);
  expect(await five()).toEqual([55]);
  await endJob(h.sql, job!, h.t.clock.now());
  await jump(h, 60 * 60);
  expect(await five()).toEqual([null]);
  await endJob(h.sql, other!, h.t.clock.now());
  expect((await b.get("/")).text).toContain(`ChatGPT plan ${line("quotaNoFiveHours")} · Weekly: 20% used`);
  // A reading whose window has reset is no reading, never "no limit".
  await h.sql`update windows set used = 30, absent = false, resets_at = ${new Date(h.t.clock.now().getTime() - 1000)} where name = 'five_hour'`;
  expect((await b.get("/")).text).toContain(`ChatGPT plan ${line("quotaNoReading")} · Weekly: 20% used`);
}, SLOW);

test("[EN32] a person's fallback setup on another engine: while their plan is used up each of their chats moves to it by an engine change with a handover they see, its talk harvested after, with one line naming the chats; after the reset they move back the same way, with one line; a person with none waits", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const { discord: sd } = await h.person("Sam Okafor", { discord: "222" });
  const recipes = await h.chat(mara, "discord", "recipes");
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(KEYED) } } });
  const harvester = new FakeHarvester();
  harvester.saves = ["notes/dinner"];
  h.script({ steps: [{ conversation: true }] });
  await h.start({ harvester });
  const answer = async (place: string, who: string, text: string) => { const x = h.discord.say(place, who, text); expect((await runUntil(h, x.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull(); return (await h.message(x.id)).answer as string; };
  // Both chats have a conversation on Claude.
  await answer(md!.place, "111", "one");
  await answer(recipes.place, "111", "one");
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(NOON * 1000)}, ${h.t.clock.now()})`;
  const m = h.discord.say(recipes.place, "111", "plan dinner");
  const g = h.discord.say(md!.place, "111", "and lunch");
  const s = h.discord.say(sd!.place, "222", "hello");
  for (const x of [m, g]) expect((await runUntil(h, x.id, (r) => r.delivered_at !== null, 90)).delivered_at).not.toBeNull();
  // Each chat had a handover the person sees, then the message, and its harvest on the fallback, as its plan cannot run.
  expect(await runs(h, () => harvester.runs.length === 2)).toBe(true);
  expect(harvester.runs.map((r) => [r.chat, r.engine] as (string | number)[]).sort((x, y) => Number(x[0]) - Number(y[0]))).toEqual([[Number(recipes.id), "opencode"], [Number(md!.id), "opencode"]].sort((x, y) => x[0] as number - (y[0] as number)));
  for (const c of [md!, recipes]) expect((await lines(h, c.place)).some((l) => l.startsWith(`${c.name} starts fresh from this summary:`))).toBe(true);
  expect(h.t.engines.calls().slice(2).map((c) => c.engine)).toEqual(["opencode", "opencode", "opencode", "opencode"]);
  await h.run(3);
  expect((await lines(h, md!.place)).filter((l) => lineLike("lineFallbackOn").test(l))).toEqual([line("lineFallbackOn", { provider: "Claude", reset: "30 Nov 2026 at 12:00", fallback: "OpenCode qwen/qwen3-coder", chats: "General and recipes" })]);
  expect((await lines(h, md!.place)).filter((l) => l.startsWith("Claude plan is used up, so"))).toEqual([]);
  expect((await h.message(s.id)).acked_at).toBeNull();
  expect((await lines(h, sd!.place)).filter((l) => l.startsWith("Claude plan is used up"))).toHaveLength(1);
  // After the reset each chat moves back: a handover on the fallback, which can run, then its own again, which harvests.
  const before = harvester.runs.length;
  await jump(h, 3 * 60 * 60);
  await h.run(10);
  expect(await runs(h, () => harvester.runs.length === before + 2)).toBe(true);
  expect(harvester.runs.slice(before).map((r) => r.engine)).toEqual(["claude-code", "claude-code"]);
  // Each move showed its own handover: one in, one back.
  for (const c of [md!, recipes]) expect((await lines(h, c.place)).filter((l) => l.startsWith(`${c.name} starts fresh from this summary:`))).toHaveLength(2);
  expect((await h.sql`select fallback from chats where id in (${md!.id}, ${recipes.id})`).map((r: any) => r.fallback)).toEqual([null, null]);
  expect((await lines(h, md!.place)).filter((l) => lineLike("lineFallbackOn").test(l) || lineLike("lineFallbackOff").test(l))).toEqual([
    line("lineFallbackOn", { provider: "Claude", reset: "30 Nov 2026 at 12:00", fallback: "OpenCode qwen/qwen3-coder", chats: "General and recipes" }),
    line("lineFallbackOff", { provider: "Claude", chats: "General and recipes" }),
  ]);
  expect((await runUntil(h, s.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await answer(recipes.place, "111", "and now?");
  expect(h.t.engines.calls().at(-1)!.engine).toBe("claude-code");
}, SLOW);

test("[EN32][EN22] a move to the fallback stands when the harvest after it fails: the waiting message is answered there, and the chat says once that its earlier talk is not saved yet", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(KEYED) } } });
  const harvester = new FakeHarvester();
  harvester.fail = true;
  await h.start({ harvester });
  const first = h.discord.say(md!.place, "111", "one");
  expect((await runUntil(h, first.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(NOON * 1000)}, ${h.t.clock.now()})`;
  const m = h.discord.say(md!.place, "111", "plan dinner");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null, 90)).delivered_at).not.toBeNull();
  expect(h.t.engines.calls().at(-1)!.engine).toBe("opencode");
  expect(await runs(h, () => harvester.runs.length === 1)).toBe(true);
  await h.run(5);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBe(presetId(KEYED));
  expect((await lines(h, md!.place)).filter((l) => l.includes("is not in your vault yet"))).toEqual(["General's earlier talk is not in your vault yet: saving it failed."]);
}, SLOW);

test("[LG16] at the hold line a person changes the chat's agent setup to a key on its Board page: the change runs on the key, never on the used-up plan, and the waiting message is answered on the key before the reset", async () => {
  const h = await chatHome({ preset: OPUS });
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS) });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  await h.sql`update chats set preset = ${presetId(OPUS)}, model = 'opus', engine = 'claude-code' where id = ${md!.id}`;
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(NOON * 1000)}, ${h.t.clock.now()})`;
  const b = await testBoard(h.t);
  const harvester = new FakeHarvester();
  await h.start({ harvester });
  const m = h.discord.say(md!.place, "111", "plan dinner");
  await h.run(3);
  expect((await h.message(m.id)).acked_at).toBeNull();
  await b.post(`/chats/${md!.id}/setup`, { preset: presetId(KEYED) });
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect(h.t.clock.now().getTime()).toBeLessThan(NOON * 1000);
  // The harvest ran on the key, and every engine start was OpenCode's: nothing ran on the used-up plan.
  expect(harvester.runs.map((r) => r.engine)).toEqual(["opencode"]);
  expect([...new Set(h.t.engines.calls().map((c) => c.engine))]).toEqual(["opencode"]);
}, SLOW);

test("[EN32] on a fallback with the same engine the chat keeps its conversation, also with a login of its own, and keeps it when it goes back", async () => {
  const CODEX_KEY: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "key", key: "openai" };
  const h = await chatHome({ preset: CODEX });
  writeFileSync(join(h.t.home.keys, "openai"), "sk-test-0123456789abcdef\n");
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [CODEX, CODEX_KEY], household: presetId(CODEX), logins: [{ engine: "codex", person: String(mara) }], people: { [String(mara)]: { fallback: presetId(CODEX_KEY) } } });
  fakeLogin(engineHome(h.t.home, "codex", `person-${mara}`), "codex");
  h.script({ steps: [{ conversation: true }] });
  await h.start();
  const said = async (text: string) => { const m = h.discord.say(md!.place, "111", text); expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull(); return (await h.message(m.id)).answer as string; };
  const first = await said("one");
  const session = first.match(/conversation (\S+): turn 1/)![1];
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('codex', ${`person-${mara}`}, 'five_hour', 100, ${new Date(NOON * 1000)}, ${h.t.clock.now()})`;
  expect(await said("two")).toBe(`conversation ${session}: turn 2`);
  const onKey = h.t.engines.calls().at(-1)!;
  expect(onKey.credentials).toEqual({ HUB_CODEX_KEY: "keys/openai" });
  expect(onKey.env.CODEX_HOME).toBe(engineHome(h.t.home, "codex", `person-${mara}`));
  await jump(h, 3 * 60 * 60);
  expect(await said("three")).toBe(`conversation ${session}: turn 3`);
  expect(h.t.engines.calls().at(-1)!.env.HUB_CODEX_KEY).toBeUndefined();
}, SLOW);

test("[EN32] each person sets one fallback setup on the Board's Settings page, off by default", async () => {
  const h = await chatHome({ preset: OPUS });
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS) });
  const { id } = await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  const page = await b.get(`/settings/people/${id}`);
  expect(page.text).toContain(`${line("personFallbackFor", { person: "Mara Lind" })} ${line("fallbackWait")}`);
  const version = page.html.match(/name="version" value="([^"]+)"/)![1]!;
  await b.post("/presets/person", { version, person: String(id), preset: "", model: "", machine: "", fallback: presetId(KEYED) });
  expect(readSettings(h.t.home.settings).agents.people[String(id)]).toEqual({ fallback: presetId(KEYED) });
}, SLOW);

test("[EN32][EN20] a chat runs on its fallback though its own engine's program is missing there: the program looked for is the one of the setup it runs on now", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(KEYED) } } });
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(NOON * 1000)}, ${h.t.clock.now()})`;
  await h.sql`update chats set fallback = ${presetId(KEYED)} where id = ${md!.id}`;
  rmSync(join(h.t.bin, "claude"));
  await h.start();
  const m = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect(h.t.engines.calls().map((c) => c.engine)).toEqual(["opencode"]);
}, SLOW);

test("[EN32][EN22] a move back whose handover fails leaves the engine as it was and says why, once: the chat stays on its fallback and goes on answering there", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(KEYED) } } });
  // On its fallback, and its own plan back: the move back runs, and its handover comes out empty.
  await h.sql`update chats set fallback = ${presetId(KEYED)} where id = ${md!.id}`;
  const harvester = new FakeHarvester();
  h.script({ cases: [{ when: "Write a handover", steps: [{ text: " " }] }], steps: [{ text: "Yes." }] });
  await h.start({ harvester });
  await h.run(5);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBe(presetId(KEYED));
  const m = h.discord.say(md!.place, "111", "still here?");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect([...new Set(h.t.engines.calls().map((c) => c.engine))]).toEqual(["opencode"]);
  // The failed move says why, as any engine change does, once: tried again every Retry, it says nothing more (EN22).
  const refused = `Could not update General: ${line("reasonHandoverFailed", { reason: "" })}`;
  expect((await lines(h, md!.place)).filter((l) => l.startsWith(refused))).toHaveLength(1);
  await jump(h, 6 * 60);
  await h.run(3);
  expect(harvester.runs).toEqual([]);
  expect((await lines(h, md!.place)).filter((l) => l.startsWith(refused))).toHaveLength(1);
}, SLOW);

/** A Claude plan's 5-hour window used up until noon, or at a share of it, as its engine reported it. */
async function claudeAt(h: ChatHome, used: number, login = "household"): Promise<void> {
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', ${login}, 'five_hour', ${used}, ${new Date(NOON * 1000)}, ${h.t.clock.now()})
              on conflict (engine, login, name) do update set used = excluded.used, resets_at = excluded.resets_at, read_at = excluded.read_at`;
}

const openMoves = async (h: ChatHome, chat: number) => (await h.sql`select args->>'fallback' as way from requests where chat = ${chat} and state = 'open' and kind = 'change'`) as { way: string }[];

test("[EN32][LG15] a move is background work until a person's message waits on it: one only background work asked for waits at its fallback's background line, and so does the move back the Hub makes by itself", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [OPUS, CODEX], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(CODEX) } } });
  fakeLogin(engineHome(h.t.home, "codex", "household"), "codex");
  const harvester = new FakeHarvester();
  await h.start({ harvester });
  // Claude used up, ChatGPT over its background line: background work asks for the move, and the move waits.
  await claudeAt(h, 100);
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('codex', 'household', 'five_hour', 90, ${new Date(NOON * 1000)}, ${h.t.clock.now()})`;
  await storeBackground(h.sql, md!.id, "Write the weekly report", h.t.clock.now());
  await h.run(8);
  expect(harvester.runs).toEqual([]);
  expect((await openMoves(h, md!.id)).map((x) => x.way)).toEqual(["on"]);
  // A person's message waits on it: the move is theirs, and runs.
  const m = h.discord.say(md!.place, "111", "plan dinner");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null, 90)).delivered_at).not.toBeNull();
  // Saving the talk before the move is background work too, so it waits for its plan (EN22).
  expect(harvester.runs).toEqual([]);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBe(presetId(CODEX));
  // Claude is back but over its background line too: the move back, which nobody asked for, waits.
  await claudeAt(h, 90);
  await h.run(8);
  expect((await openMoves(h, md!.id)).map((x) => x.way)).toEqual(["off"]);
  // A person's message waits on that one too: it runs, and the message is answered on Claude.
  const n = h.discord.say(md!.place, "111", "and lunch");
  expect((await runUntil(h, n.id, (r) => r.delivered_at !== null, 90)).delivered_at).not.toBeNull();
  expect(harvester.runs).toEqual([]);
  expect((await h.sql`select 1 from requests where chat = ${md!.id} and kind = 'harvest' and state = 'open'`).length).toBe(1);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBeNull();
  expect(h.t.engines.calls().at(-1)!.engine).toBe("claude-code");
}, SLOW);

test("[EN32][EN22] a move back runs on the setup that can run: with the fallback's key out of credit, its handover runs on the plan that is back, and the chat goes home", async () => {
  const h = await chatHome({ preset: OPUS });
  writeFileSync(join(h.t.home.keys, "openrouter"), "sk-or-v1-test-0123456789abcdef\n");
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(KEYED) } } });
  await h.sql`update chats set fallback = ${presetId(KEYED)} where id = ${md!.id}`;
  await h.sql`insert into logins (provider, login, machine, state, why, since, retry_at) values ('key:openrouter', 'key', '', 'credit', 'Insufficient credits', ${h.t.clock.now()}, ${new Date("2026-12-31T00:00:00Z")})`;
  const harvester = new FakeHarvester();
  await h.start({ harvester });
  await h.run(8);
  expect(h.t.engines.calls().map((c) => c.engine)).toEqual(["claude-code"]);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBeNull();
}, SLOW);

test("[EN32] a move on the same engine is made only between turns: with a turn of the chat running, the move back waits for it to end", async () => {
  const CODEX_KEY: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "key", key: "openai" };
  const h = await chatHome({ preset: CODEX });
  writeFileSync(join(h.t.home.keys, "openai"), "sk-test-0123456789abcdef\n");
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [CODEX, CODEX_KEY], household: presetId(CODEX), people: { [String(mara)]: { fallback: presetId(CODEX_KEY) } } });
  await h.sql`update chats set fallback = ${presetId(CODEX_KEY)} where id = ${md!.id}`;
  const job = await startJob(h.sql, { chat: md!.id, kind: "turn", label: "turn", machine: h.t.machine, at: h.t.clock.now(), engine: "codex", login: "household" }, () => {});
  await h.start();
  await h.run(5);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBe(presetId(CODEX_KEY));
  await endJob(h.sql, job!, h.t.clock.now());
  await h.run(3);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBeNull();
}, SLOW);

test("[EN32][EN12] a chat whose fallback is gone from the settings waits and says why: it never goes back by itself as if on its own engine", async () => {
  const h = await chatHome({ preset: OPUS });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  await h.sql`update chats set fallback = 'claude-code/sonnet/plan/gone' where id = ${md!.id}`;
  const harvester = new FakeHarvester();
  await h.start({ harvester });
  const m = h.discord.say(md!.place, "111", "hello");
  await h.run(8);
  expect((await h.message(m.id)).acked_at).toBeNull();
  expect((await lines(h, md!.place)).filter((l) => l.includes("is stopped because"))).toEqual([
    line("lineSetupGone", { name: "General" }),
  ]);
  expect((await h.sql`select fallback from chats where id = ${md!.id}`)[0].fallback).toBe("claude-code/sonnet/plan/gone");
  expect(harvester.runs).toEqual([]);
  expect(h.t.engines.calls()).toEqual([]);
}, SLOW);

test("[EN32] a queued move is checked again as it runs: one to the fallback once the plan is no longer held ends, and nothing of it runs", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(KEYED) } } });
  const harvester = new FakeHarvester();
  await h.start({ harvester });
  await request(h.sql, { chat: md!.id, kind: "change", args: { fallback: "on", preset: presetId(KEYED) }, at: h.t.clock.now() });
  await h.run(5);
  expect(harvester.runs).toEqual([]);
  expect(await openMoves(h, md!.id)).toEqual([]);
  expect((await h.sql`select fallback, changing from chats where id = ${md!.id}`)[0]).toEqual({ fallback: null, changing: false });
  const m = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  expect(h.t.engines.calls().map((c) => c.engine)).toEqual(["claude-code"]);
}, SLOW);

test("[EN32][X35] the move back is told once per person per hold: one chat back while another's handover failed, then that one back later, is one line", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const recipes = await h.chat(mara, "discord", "recipes");
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara)]: { fallback: presetId(KEYED) } } });
  await h.sql`update chats set fallback = ${presetId(KEYED)} where id in (${md!.id}, ${recipes.id})`;
  const harvester = new FakeHarvester();
  await h.sql`update chats set handover = 'The dinner list.' where id = ${recipes.id}`;
  h.script({ cases: [{ when: "The dinner list.", steps: [{ text: " " }] }] });
  await h.start({ harvester });
  await h.run(8);
  expect((await h.sql`select fallback from chats where id = ${recipes.id}`)[0].fallback).toBe(presetId(KEYED));
  const back = async () => (await lines(h, md!.place)).filter((l) => l.startsWith("Claude plan is back"));
  expect(await back()).toEqual([line("lineFallbackOff", { provider: "Claude", chats: "General" })]);
  h.script({});
  await jump(h, 6 * 60);
  await h.run(5);
  expect((await h.sql`select fallback from chats where id = ${recipes.id}`)[0].fallback).toBeNull();
  expect(await back()).toEqual([line("lineFallbackOff", { provider: "Claude", chats: "General" })]);
}, SLOW);

test("[LG16] a window with a new reset never carries the old percentage: a reading that names no percent leaves it unknown, and nothing holds on it", async () => {
  const h = await chatHome({ preset: OPUS });
  const { discord: md } = await h.person("Mara Lind", { discord: "111" });
  // The last window was used up and has reset; Claude's next reading names its new reset and no percent.
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() - 60_000)}, ${new Date(h.t.clock.now().getTime() - 3_600_000)})`;
  h.script({ rateLimits: [{ status: "allowed", rateLimitType: "five_hour", resetsAt: NOON }] });
  await h.start();
  for (const text of ["one", "two"]) {
    const m = h.discord.say(md!.place, "111", text);
    expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  }
  expect((await h.sql`select used, resets_at from windows`).map((r: any) => [r.used, new Date(r.resets_at).getTime()])).toEqual([[null, NOON * 1000]]);
}, SLOW);

test("[LG16] a Claude reading is as of when it came: a long turn's early reading never replaces one another chat's turn reported after it", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id, discord: md } = await h.person("Mara Lind", { discord: "111" });
  const recipes = await h.chat(id, "discord", "recipes");
  const go = join(h.t.root, "go.json");
  h.script({ rateLimits: [fiveHours("allowed", 0.4)], steps: [{ text: "working" }, { wait: go }] });
  await h.start();
  const long = h.discord.say(md!.place, "111", "a long one");
  expect((await runUntil(h, long.id, (r) => r.started_at !== null)).started_at).not.toBeNull();
  // Later, another chat's turn says the plan is used up.
  h.script({ rateLimits: [fiveHours("rejected", 1)], steps: [{ refuse: { claude: "rate_limit" } }] });
  await jump(h, 60, ["turn"]);
  const r = h.discord.say(recipes.place, "111", "plan dinner");
  for (let i = 0; i < 20 && (await h.message(r.id))?.held !== "plan"; i++) await h.run(1, ["turn"]);
  expect((await h.message(r.id))?.held).toBe("plan");
  // The long turn ends after it: its reading of 40% is older, and the hold stays.
  await jump(h, 60, ["turn"]);
  writeFileSync(go, JSON.stringify([{ text: "done" }]));
  expect((await runUntil(h, long.id, (x) => x.answered_at !== null)).answered_at).not.toBeNull();
  expect((await h.sql`select used from windows where name = 'five_hour'`).map((x: any) => Number(x.used))).toEqual([100]);
}, SLOW);

test("[LG16][LG08] a harvest is accounted as every engine run, on the login it runs on: a hold it reaches stops the handover after it, and a login it is refused on is held", async () => {
  const h = await chatHome({ preset: OPUS });
  const { id: mara, discord: md } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { logins: [{ engine: "claude-code", person: String(mara) }] });
  fakeLogin(engineHome(h.t.home, "claude-code", `person-${mara}`), "claude-code");
  const harvester = new FakeHarvester();
  harvester.windows = [{ name: "five_hour", used: 100, resets: new Date(NOON * 1000), rejected: true }];
  await h.start({ harvester });
  const m = h.discord.say(md!.place, "111", "hello");
  expect((await runUntil(h, m.id, (r) => r.delivered_at !== null)).delivered_at).not.toBeNull();
  const starts = h.t.engines.calls().length;
  await request(h.sql, { chat: md!.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  await h.run(6);
  expect(harvester.runs.map((r) => r.login)).toEqual([`person-${mara}`]);
  expect(h.t.engines.calls().length).toBe(starts);
  expect((await h.sql`select login, used from windows`).map((r: any) => [r.login, Number(r.used)])).toEqual([[`person-${mara}`, 100]]);
  // The plan back, the harvest's login refused: the login is held as a turn's refusal holds it, and no handover runs.
  await h.sql`delete from windows`;
  harvester.windows = [];
  harvester.refused = "login";
  await request(h.sql, { chat: md!.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  await h.run(6);
  expect(harvester.runs).toHaveLength(2);
  expect((await h.sql`select state from logins where login = ${`person-${mara}`}`)[0].state).toBe("broken");
  expect(h.t.engines.calls().length).toBe(starts);
}, SLOW);

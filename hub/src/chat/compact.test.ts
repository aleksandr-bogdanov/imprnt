import { sessionTurns, type Call } from "../engines/test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copyOf, DEFAULT_PRESET, presetId, type Preset } from "../engines/presets.ts";

const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
import { DEFAULTS } from "../settings/settings.ts";
import { doneAll, onDone } from "../test-home.ts";
import { compactAt } from "./compact.ts";
import { unharvested } from "./harvest.ts";
import { request } from "./lifecycle.ts";
import { cardUntil, driven, setting, type ChatHome } from "./test-chats.ts";
import { chatNamed, FakeHarvester, household, ownTurn, press, questionPost, read, startLife, tool, until } from "./test-lifecycle.ts";
import { chatPress } from "../board/chats.ts";
import { ADMIN_LOGIN, DATABASE_NAME } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { schema } from "../store/store.ts";
import { nextDailyTime } from "../daily.ts";
import { when } from "../logins/state.ts";
import { line, line as catalogLine } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
/** The person presses Approve on the chat's open setup question (EN15 AP13). */
const approve = (h: ChatHome) => press(h, "setup-change", "✅ Approve");
const promptOf = (h: ChatHome, call: Call) => call.session ? sessionTurns(h.t.engines.dir, call.pid!).join("\n") : call.engine === "opencode" ? call.args.at(-1)! : call.stdin;

/**
 * Gives a chat a compaction the one way there is: a preset like its own with that compaction, which it moves to in
 * place, its conversation kept (CH49 EN03).
 */
async function compactsAt(h: ChatHome, chat: number | string, compaction: string): Promise<void> {
  const file = JSON.parse(readFileSync(h.t.home.settings, "utf8")) as { presets: Preset[]; household: string };
  const was = (await h.sql`select preset from chats where id = ${chat}`)[0].preset ?? file.household;
  const to = copyOf(file.presets.find((p) => presetId(p) === was)!, { compaction });
  if (!file.presets.some((p) => presetId(p) === presetId(to))) setting(h, { presets: [...file.presets, to] });
  await h.sql`update chats set preset = ${presetId(to)}, session_preset = case when session_preset = ${was} then ${presetId(to)} else session_preset end where id = ${chat}`;
}

/** A chat with some talk, answered, whose engine reported `size` tokens read for its last turn. */
async function talked(h: ChatHome, person: number, name: string, size = 1200, account = "111") {
  const chat = await h.chat(person, "discord", name);
  h.script({ steps: [{ text: "The budget is 400 a month." }], tokens: { input: size - 200, output: 50, cached: 200 } });
  const m = h.discord.say(chat.place, account, "Our grocery budget is 400 a month.");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  return chat;
}

test("[CH41][CH43][CH46][CH45][CH42] asked in words, a chat with talk the vault lacks offers a harvest first; the harvest saves it, the handover names those notes, the fresh conversation starts from it, and one line says the size before and after, on each engine", async () => {
  for (const preset of [undefined, CODEX, DEFAULT_PRESET]) {
  const harvester = new FakeHarvester();
  harvester.saves = ["finances/grocery-budget"];
  const { h, mara } = await household({ harvester, ...(preset ? { preset } : {}) });
  const chat = await talked(h, mara.id, "Budget");
  const before = (await chatNamed(h, "Budget"))!;
  expect(before.session).not.toBeNull();
  h.script({ steps: [{ text: "Handover: the grocery budget is 400 a month, saved in finances/grocery-budget. Open: the holiday budget." }] });
  const ctx = await ownTurn(h, chat.id, mara.id, "compact this chat, keep the open deadlines");
  expect((await tool(ctx, "chat_compact", { keep: "the open deadlines" })).refused).toBe(false);
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'compact-first' and platform_id is not null`).length > 0)).toBe(true);
  expect((await h.sql`select shows, buttons from questions where kind = 'compact-first'`)[0].shows).toBe(catalogLine("lineCompactFirst"));
  await press(h, "compact-first", catalogLine("buttonHarvestFirst"));
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  expect(harvester.runs.length).toBe(1);
  // Read the prompt on the transport the engine actually received.
  const handing = h.t.engines.calls().at(-1)!;
  expect(promptOf(h, handing)).toContain("name them for the fresh conversation to find: finances/grocery-budget. Keep: the open deadlines.");
  const after = (await chatNamed(h, "Budget"))!;
  // Name, channel, setup and instructions stay; only the conversation is new.
  expect({ name: after.name, place: after.place, preset: after.preset, engine: after.engine }).toEqual({ name: before.name, place: before.place, preset: before.preset, engine: before.engine });
  expect(after.session).toBeNull();
  await until(h, () => read(h, chat.place).some((l) => l.startsWith("Budget is compacted")));
  expect(read(h, chat.place).filter((l) => /^Budget is compacted: [\d,]+ tokens down to 26\.$/.test(l)).length).toBe(1);
  if (!preset) expect(read(h, chat.place)).toContain(catalogLine("lineCompacted", { chat: "Budget", before: "1,200", after: 26 }));
  // The summary opens in that same message, and folds back.
  const summary = "Handover: the grocery budget is 400 a month, saved in finances/grocery-budget. Open: the holiday budget.";
  const box = () => h.discord.messages.find((m) => m.content.startsWith("-# Budget is compacted"))!.embeds?.map((e) => e.description) ?? [];
  expect(box()).toEqual([]);
  await press(h, "compacted", catalogLine("buttonShowSummary"));
  await h.run(2);
  expect(box()).toEqual([summary]);
  await press(h, "compacted", catalogLine("buttonHideChanges"));
  await h.run(2);
  expect(box()).toEqual([]);
  expect(read(h, chat.place).filter((l) => l.includes(summary))).toEqual([]);
  // The next answer comes from a fresh conversation that starts from the handover.
  h.script({ steps: [{ text: "400." }] });
  const next = h.discord.say(chat.place, "111", "what is the budget?");
  expect(await until(h, async () => !!(await h.message(next.id))?.delivered_at)).toBe(true);
  const fresh = h.t.engines.calls().at(-1)!;
  expect(fresh.engine).toBe(preset?.engine ?? "claude-code");
  expect(fresh.args).not.toContain(before.session!);
  expect(promptOf(h, fresh)).toContain(`${catalogLine("agentHandover")}\nHandover: the grocery budget is 400 a month`);
  expect(promptOf(h, fresh)).not.toContain("Our grocery budget is 400 a month.");
  // No turn's own folder is left, the handover's included.
  expect(readdirSync(h.t.work).filter((n) => n.startsWith(`${chat.id}-`))).toEqual([]);
  await h.stop({ endTurns: true });
  }
}, SLOW);

test("[CH46] a handover that fails leaves its folder behind no more than one that is written", async () => {
  const { h, mara } = await household({ harvester: new FakeHarvester() });
  const chat = await talked(h, mara.id, "Budget");
  await h.sql`update chats set harvested_to = 1000000000 where id = ${chat.id}`;
  h.script({ steps: [{ fail: "the model refused the request" }] });
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, () => read(h, chat.place).some((l) => l.startsWith("Budget is not compacted")))).toBe(true);
  expect(readdirSync(h.t.work).filter((n) => n.startsWith(`${chat.id}-`))).toEqual([]);
}, SLOW);

test("[CH45][CH49] a conversation's size is the context its engine reports for its last turn; a turn that reports none clears it, a failed one too, and the stored text counts, which a compact by setting goes by", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  // Claude Code reports each request's input, the cached part included.
  const budget = await talked(h, mara.id, "Budget", 1500);
  expect(Number((await chatNamed(h, "Budget"))!.size)).toBe(1500);
  // A turn that fails reports no size: the old one is cleared, not kept.
  h.script({ steps: [{ fail: "the model refused the request" }] });
  const failed = h.discord.say(budget.place, "111", "and the rent?");
  expect(await until(h, async () => (await h.message(failed.id))?.outcome === "failed")).toBe(true);
  expect((await chatNamed(h, "Budget"))!.size).toBeNull();
  // Codex's usage is the thread's running total, no conversation size: an old size is cleared, not kept.
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [opus, CODEX], household: presetId(CODEX) });
  const rent = await h.chat(mara.id, "discord", "Rent");
  await h.sql`update chats set size = 99999 where id = ${rent.id}`;
  h.script({ steps: [{ text: "Rent is 900." }], tokens: { input: 5000, output: 50, cached: 4000 } });
  const asked = `what is the rent? ${"the flat ".repeat(500)}`;
  const m = h.discord.say(rent.place, "111", asked);
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect((await chatNamed(h, "Rent"))!.size).toBeNull();
  // The stored text then counts, at 4 characters a token: the message's 4518 and the answer's 12, 4530 characters.
  expect(asked.length + "Rent is 900.".length).toBe(4530);
  const { sizeOf } = await import("./harvest.ts");
  expect(await sizeOf(h.sql, (await chatNamed(h, "Rent"))!)).toBe(1133);
  await compactsAt(h, rent.id, "size 1134");
  await h.run(5, ["turn"]);
  expect(harvester.runs.filter((r) => r.chat === Number(rent.id))).toEqual([]);
  await compactsAt(h, rent.id, "size 1133");
  expect(await until(h, () => harvester.runs.some((r) => r.chat === Number(rent.id)))).toBe(true);
}, SLOW);

test("[CH46] a handover written in a fresh conversation starts from the handover before it, as a fresh turn does", async () => {
  const { h, mara } = await household({ harvester: new FakeHarvester() });
  const chat = await talked(h, mara.id, "Budget");
  // Just compacted: no conversation yet, the handover it starts from.
  await h.sql`update chats set handover = 'Handover: open thread, the holiday budget.', session = null, session_preset = null,
              compacted_to = (select max(id) from messages where chat = ${chat.id}), harvested_to = 1000000000 where id = ${chat.id}`;
  const calls = h.t.engines.calls().length;
  h.script({ steps: [{ text: "Handover: the holiday budget is still open." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Budget"))!.handover === "Handover: the holiday budget is still open.")).toBe(true);
  const handing = h.t.engines.calls().slice(calls);
  expect(handing.length).toBe(1);
  expect(handing[0]!.args).not.toContain("--resume");
  expect(handing[0]!.stdin).toContain(`${catalogLine("agentHandover")}\nHandover: open thread, the holiday budget.`);
}, SLOW);

test("[CH43] the harvested mark stops before a message still waiting for its answer: once answered, it is not in the vault, and the next compact offers the harvest", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  const chat = await talked(h, mara.id, "Budget");
  // A message waits, unanswered, as the harvest starts: the chat is paused.
  await h.sql`update chats set paused = true where id = ${chat.id}`;
  const waiting = h.discord.say(chat.place, "111", "and the rent?");
  expect(await until(h, async () => !!(await h.message(waiting.id)))).toBe(true);
  h.script({ steps: [{ text: "Handover: budget 400." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  expect(harvester.runs.length).toBe(1);
  expect(Number((await chatNamed(h, "Budget"))!.harvested_to)).toBeLessThan(Number((await h.message(waiting.id)).id));
  await h.sql`update chats set paused = false where id = ${chat.id}`;
  h.script({ steps: [{ text: "Rent is 900." }] });
  expect(await until(h, async () => !!(await h.message(waiting.id))?.delivered_at)).toBe(true);
  // Asked on the Board, so no new message of the ask itself is talk the vault lacks.
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'compact-first' and platform_id is not null`).length > 0)).toBe(true);
}, SLOW);

test("[CH44] one conversation change at a time per chat: a second request waits for the first, and asking the same again is the same request", async () => {
  const harvester = new FakeHarvester();
  let letGo!: () => void;
  harvester.hold = new Promise<void>((r) => { letGo = r; });
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const sonnet = { ...opus, model: "sonnet", description: "Sonnet on the plan" };
  setting(h, { presets: [opus, sonnet], household: presetId({ ...opus }), compaction: "off" });
  const chat = await talked(h, mara.id, "Budget");
  const compact = await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  // The same ask again, once the first has moved on, is that first request.
  expect(await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() })).toBe(compact);
  const change = await request(h.sql, { chat: chat.id, kind: "change", person: mara.id, args: { preset: presetId(sonnet) }, at: h.t.clock.now() });
  await h.run(5, ["turn"]);
  expect((await h.sql`select state, step from requests where id = ${change}`)[0]).toEqual({ state: "open", step: null });
  expect((await chatNamed(h, "Budget"))!.preset).not.toBe(presetId(sonnet));
  h.script({ steps: [{ text: "Handover: budget 400." }] });
  letGo();
  expect(await until(h, async () => (await h.sql`select state from requests where id = ${change}`)[0].state === "done")).toBe(true);
  expect((await h.sql`select state from requests where id = ${compact}`)[0].state).toBe("done");
  expect((await chatNamed(h, "Budget"))!.preset).toBe(presetId(sonnet));
  expect(harvester.runs.length).toBe(1);
}, SLOW);

test("[EN15][CH44] a change asked while a turn runs applies after that turn and before the next: the next message runs on the new model and effort in the same conversation", async () => {
  const { h, mara } = await household();
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [{ ...opus, models: ["sonnet"] }], household: presetId({ ...opus }) });
  const chat = await talked(h, mara.id, "Budget");
  const session = (await chatNamed(h, "Budget"))!.session;
  const { driven } = await import("./test-chats.ts");
  const go = driven(h, [{ tool: "Read", input: { file_path: "notes" } }]);
  const first = h.discord.say(chat.place, "111", "add up the receipts");
  expect(await until(h, async () => (await h.sql`select 1 from jobs where kind = 'turn' and stopped_at is null`).length > 0)).toBe(true);
  const ctx = await ownTurn(h, chat.id, mara.id, "use sonnet at max effort from now on");
  expect((await tool(ctx, "chat_change", { model: "sonnet", effort: "max" })).refused).toBe(false);
  await approve(h);
  // A second message queued behind the running turn.
  const second = h.discord.say(chat.place, "111", "and the bills?");
  for (let i = 0; i < 3; i++) { await h.run(1, ["turn"]); await Bun.sleep(100); }
  go([{ text: "Receipts: 120." }]);
  expect(await until(h, async () => !!(await h.message(first.id))?.answered_at)).toBe(true);
  h.script({ steps: [{ text: "Bills: 80." }] });
  expect(await until(h, async () => !!(await h.message(second.id))?.delivered_at)).toBe(true);
  const call = h.t.engines.calls().at(-1)!;
  expect(call.args[call.args.indexOf("--model") + 1]).toBe("sonnet");
  expect(call.args[call.args.indexOf("--effort") + 1]).toBe("max");
  expect(call.args[call.args.indexOf("--resume") + 1]).toBe(session!);
  expect((await chatNamed(h, "Budget"))!.session).toBe(session);
}, SLOW);

test("[EN15][CH44] a setup change closes the chat to new turns as it is asked, and the chat stays closed while another change of it is still asked", async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, "discord", "Budget");
  const first = await request(h.sql, { chat: chat.id, kind: "change", person: mara.id, args: { effort: "max" }, at: h.t.clock.now() });
  // Closed by the ask itself, before the chats have read the request at all.
  expect((await chatNamed(h, "Budget"))!.changing).toBe(true);
  await request(h.sql, { chat: chat.id, kind: "change", person: mara.id, args: { effort: "low" }, at: h.t.clock.now() });
  const { done } = await import("./lifecycle.ts");
  const row = (await h.sql`select * from requests where id = ${first}`)[0];
  await done(h.sql, row, h.t.clock.now());
  expect((await chatNamed(h, "Budget"))!.changing).toBe(true);
  const second = (await h.sql`select * from requests where state = 'open' and kind = 'change'`)[0];
  await done(h.sql, second, h.t.clock.now());
  expect((await chatNamed(h, "Budget"))!.changing).toBe(false);
}, SLOW);

test("[EN22][EN15] a change asked after an engine change is worked out on the new engine when it runs: an effort change keeps Codex, and no second harvest runs", async () => {
  const harvester = new FakeHarvester();
  let letGo!: () => void;
  harvester.hold = new Promise<void>((r) => { letGo = r; });
  harvester.saves = ["finances/budget"];
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [opus, CODEX], compaction: "off" });
  const chat = await talked(h, mara.id, "Budget");
  const ctx = await ownTurn(h, chat.id, mara.id, "switch to codex, and use xhigh effort");
  expect((await tool(ctx, "chat_change", { setup: "gpt-5.5" })).refused).toBe(false);
  await approve(h);
  // Asked while the chat still runs on Claude Code: the effort is weighed against Codex, where the chat is going.
  expect((await tool(ctx, "chat_change", { effort: "xhigh" })).refused).toBe(false);
  expect((await h.sql`select subject from questions where kind = 'setup-change' and state = 'open'`)[0].subject.asked.copy).toMatchObject({ engine: "codex", effort: "xhigh" });
  await approve(h);
  h.script({ steps: [{ text: "Handover: the budget is 400." }] });
  expect(await until(h, async () => (await h.sql`select 1 from requests where kind = 'change' and state = 'open'`).length === 0)).toBe(true);
  const after = (await chatNamed(h, "Budget"))!;
  expect({ engine: after.engine, preset: after.preset }).toEqual({ engine: "codex", preset: presetId({ ...CODEX, effort: "xhigh" }) });
  // The talk before the change is harvested once, on the setup the chat ends on.
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  letGo();
  expect(await until(h, async () => (await h.sql`select 1 from requests where state = 'open'`).length === 0)).toBe(true);
  expect(harvester.runs).toMatchObject([{ engine: "codex" }]);
}, SLOW);

test("[EN22] an engine change whose old engine's program is missing writes its handover and harvests on the new one, as a turn would refuse to start there", async () => {
  const harvester = new FakeHarvester();
  harvester.saves = ["finances/budget"];
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [opus, CODEX] });
  const chat = await talked(h, mara.id, "Budget");
  // Claude Code's login is still there; its program is not.
  const { rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  rmSync(join(h.t.bin, "claude"));
  const calls = h.t.engines.calls().length;
  h.script({ steps: [{ text: "Handover: the budget is in finances/budget." }] });
  const ctx = await ownTurn(h, chat.id, mara.id, "switch to codex");
  expect((await tool(ctx, "chat_change", { setup: "gpt-5.5" })).refused).toBe(false);
  await approve(h);
  expect(await until(h, async () => (await chatNamed(h, "Budget"))!.engine === "codex")).toBe(true);
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  expect(harvester.runs).toMatchObject([{ chat: Number(chat.id), engine: "codex", model: "gpt-5.5" }]);
  expect(h.t.engines.calls().slice(calls).map((c) => c.engine)).toEqual(["codex"]);
}, SLOW);

test("[BD54][EN15] an archived chat's setup change is applied, never marked done unapplied", async () => {
  const { h, mara } = await household();
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [{ ...opus, models: ["sonnet"] }], household: presetId({ ...opus }) });
  const chat = await talked(h, mara.id, "Budget");
  await h.sql`update chats set state = 'archived' where id = ${chat.id}`;
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "budget on sonnet please");
  expect((await tool(ctx, "chat_change", { chat: "Budget", model: "sonnet" })).refused).toBe(false);
  await approve(h);
  expect(await until(h, async () => (await h.sql`select state from requests where kind = 'change'`)[0].state === "done")).toBe(true);
  expect((await chatNamed(h, "Budget"))!.preset).toBe(presetId({ ...opus, model: "sonnet" }));
}, SLOW);

test("[CH49] a compact by setting that failed is not tried again until something changes: a new message, a changed setting or a person's ask", async () => {
  const harvester = new FakeHarvester();
  harvester.fail = true;
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  const chat = await talked(h, mara.id, "Rent", 5000);
  await compactsAt(h, chat.id, "size 2000");
  const failed = line("lineNoCompact", { chat: "Rent", reason: line("reasonHarvestFailed") });
  expect(await until(h, () => read(h, chat.place).includes(failed))).toBe(true);
  await h.run(10, ["turn"]);
  expect(harvester.runs.length).toBe(1);
  expect(read(h, chat.place).filter((l) => l === failed).length).toBe(1);
  // A new message is something new to compact.
  h.script({ steps: [{ text: "ok" }], tokens: { input: 4800, output: 5, cached: 200 } });
  const m = h.discord.say(chat.place, "111", "one more");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect(await until(h, () => harvester.runs.length === 2)).toBe(true);
  // So is a changed setting.
  await h.run(10, ["turn"]);
  expect(harvester.runs.length).toBe(2);
  await compactsAt(h, chat.id, "size 1000");
  expect(await until(h, () => harvester.runs.length === 3)).toBe(true);
}, SLOW);

test("[CH43][CH44] the harvested mark is the last message the harvest covered: a message that came during the harvest is not in the vault, and the next compact offers the harvest again", async () => {
  const harvester = new FakeHarvester();
  let letGo!: () => void;
  harvester.hold = new Promise<void>((r) => { letGo = r; });
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  const chat = await talked(h, mara.id, "Budget", 5000);
  await compactsAt(h, chat.id, "size 2000");
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  const meanwhile = h.discord.say(chat.place, "111", "and the rent?");
  await h.run(3, ["turn"]);
  h.script({ steps: [{ text: "Handover: budget 400." }] });
  await compactsAt(h, chat.id, "off");
  letGo();
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  h.script({ steps: [{ text: "Rent is 900." }] });
  expect(await until(h, async () => !!(await h.message(meanwhile.id))?.delivered_at)).toBe(true);
  const after = (await chatNamed(h, "Budget"))!;
  expect(Number(after.harvested_to)).toBeLessThan(Number((await h.message(meanwhile.id)).id));
  const ctx = await ownTurn(h, chat.id, mara.id, "compact this chat");
  await tool(ctx, "chat_compact");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'compact-first' and platform_id is not null`).length > 0)).toBe(true);
}, SLOW);

test("[CH46][CH49] stopping the chats ends a running harvest and a handover: the runtime's shutdown reaches them, and it waits for them to end", async () => {
  const harvester = new FakeHarvester();
  harvester.hold = new Promise<void>(() => {});
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  const chat = await talked(h, mara.id, "Budget", 5000);
  await compactsAt(h, chat.id, "size 2000");
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  const stopped = await Promise.race([h.stop({ endTurns: true }).then(() => true), Bun.sleep(20_000).then(() => false)]);
  expect(stopped).toBe(true);
  expect(harvester.runs[0]).toMatchObject({ stopped: true, ended: true });
  expect((await h.sql`select stopped_at from jobs where kind = 'harvest'`)[0].stopped_at).not.toBeNull();
}, SLOW);

test("[CH46][CH49] stopping the chats ends a running handover: its engine and the command it runs end, its folder goes, and the stop waits for that", async () => {
  const { h, mara } = await household({ harvester: new FakeHarvester() });
  const chat = await talked(h, mara.id, "Budget");
  await h.sql`update chats set harvested_to = 1000000000 where id = ${chat.id}`;
  // The handover's engine runs a command that lasts until it is killed.
  const pidFile = join(h.t.root, "handover-command.pid");
  const engines = () => readdirSync(join(h.t.engines.dir, "calls")).map((n) => Number(n.replace(/\.json$/, "").split("-")[1]));
  const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
  // Ended at the end whatever the test did, so nothing it started outlives it.
  onDone(async () => { for (const p of [...engines(), pid()]) { try { if (p) process.kill(p, "SIGKILL"); } catch { /* gone already */ } } });
  h.script({ steps: [{ sleep: pidFile }] });
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, () => pid() > 0)).toBe(true);
  const command = pid();
  const stopped = await Promise.race([h.stop({ endTurns: true }).then(() => true), Bun.sleep(20_000).then(() => false)]);
  expect(stopped).toBe(true);
  const alive = (p: number) => { try { process.kill(p, 0); return true; } catch { return false; } };
  for (let i = 0; i < 100 && alive(command); i++) await Bun.sleep(20);
  expect(alive(command)).toBe(false);
  expect(readdirSync(h.t.work).filter((n) => n.startsWith(`${chat.id}-`))).toEqual([]);
  expect((await h.sql`select stopped_at from jobs where kind = 'handover'`)[0].stopped_at).not.toBeNull();
  expect((await chatNamed(h, "Budget"))!.compacted_at).toBeNull();
}, SLOW);

test("[CH43] Compact without skips the harvest", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  const chat = await talked(h, mara.id, "Budget");
  h.script({ steps: [{ text: "Handover: nothing open." }] });
  const ctx = await ownTurn(h, chat.id, mara.id);
  await tool(ctx, "chat_compact");
  await press(h, "compact-first", catalogLine("buttonCompactWithout"));
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  expect(harvester.runs).toEqual([]);
}, SLOW);

test("[CH44] a compact waits for a running turn to end, and a message that arrives meanwhile is answered after it", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  const chat = await h.chat(mara.id, "discord", "Budget");
  const { driven } = await import("./test-chats.ts");
  const go = driven(h, [{ tool: "Read", input: { file_path: "notes" } }]);
  const first = h.discord.say(chat.place, "111", "add up the receipts");
  expect(await until(h, async () => (await h.sql`select 1 from jobs where kind = 'turn' and stopped_at is null`).length > 0)).toBe(true);
  // The turn's engine has started, and recorded its start.
  for (let i = 0; i < 200 && !h.t.engines.calls().length; i++) await Bun.sleep(20);
  const started = h.t.engines.calls().length;
  expect(started).toBe(1);
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "person" }, at: h.t.clock.now() });
  await h.sql`update chats set harvested_to = 1000000000 where id = ${chat.id}`;
  for (let i = 0; i < 5; i++) { await h.run(1, ["turn"]); await Bun.sleep(200); }
  // No handover starts while the turn runs.
  expect(h.t.engines.calls().length).toBe(started);
  expect((await chatNamed(h, "Budget"))!.compacted_at).toBeNull();
  const second = h.discord.say(chat.place, "111", "and the bills?");
  h.script({ steps: [{ text: "Handover: receipts added." }] });
  go([{ text: "Receipts: 120." }]);
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  h.script({ steps: [{ text: "Bills: 80." }] });
  expect(await until(h, async () => !!(await h.message(second.id))?.answered_at)).toBe(true);
  const compacted = new Date((await chatNamed(h, "Budget"))!.compacted_at!).getTime();
  expect(new Date((await h.message(first.id)).answered_at).getTime()).toBeLessThanOrEqual(compacted);
  expect(new Date((await h.message(second.id)).acked_at).getTime()).toBeGreaterThanOrEqual(compacted);
}, SLOW);

test("[CH49][CH51][HV31] by the chat's compaction setting the Hub compacts by itself, harvesting first; a message meanwhile waits with its card saying so; off means it never does; a failed harvest compacts nothing and says why", async () => {
  expect(DEFAULTS().compaction).toEqual({ mode: "size", tokens: 200_000 });
  // A room not larger than the size compacts at the room less a tenth.
  expect(compactAt({ mode: "size", tokens: 200_000 }, 200_000)).toBe(180_000);
  expect(compactAt({ mode: "size", tokens: 200_000 }, 1_000_000)).toBe(200_000);
  expect(compactAt({ mode: "share", percent: 80 }, 100_000)).toBe(80_000);
  const harvester = new FakeHarvester();
  let letGo!: () => void;
  harvester.hold = new Promise<void>((r) => { letGo = r; });
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", suggestShare: 100, ...person(h, mara.id, { harvestModel: "claude-haiku-4-5" }) });
  const chat = await talked(h, mara.id, "Budget", 5000);
  await h.run(5, ["turn"]);
  expect(await h.sql`select * from requests`).toEqual([]);
  // The chat's own setting: a small fixed size, which it is past.
  await compactsAt(h, chat.id, "size 2000");
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  // The harvest runs on the person's harvest model (HV31).
  expect(harvester.runs[0]!.model).toBe("claude-haiku-4-5");
  h.script({ steps: [{ text: "Handover: budget 400." }] });
  const waiting = h.discord.say(chat.place, "111", "and the rent?");
  await h.run(35, ["turn"]);
  expect((await h.card(waiting.id))?.text).toContain(catalogLine("waitCompacting"));
  expect((await h.message(waiting.id)).acked_at).toBeNull();
  letGo();
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  h.script({ steps: [{ text: "Rent is 900." }] });
  expect(await until(h, async () => !!(await h.message(waiting.id))?.delivered_at)).toBe(true);
  // A harvest that fails: nothing is compacted, and the chat says why.
  harvester.hold = null;
  harvester.fail = true;
  const other = await talked(h, mara.id, "Rent", 5000);
  await compactsAt(h, other.id, "size 2000");
  expect(await until(h, () => read(h, other.place).includes(line("lineNoCompact", { chat: "Rent", reason: line("reasonHarvestFailed") })))).toBe(true);
  expect((await chatNamed(h, "Rent"))!.compacted_at).toBeNull();
}, SLOW);

test("[CH48] a chat that does not compact by itself suggests a compact once, when its conversation passes the suggest share of its model's room", async () => {
  const { h, mara } = await household();
  const itself = await talked(h, mara.id, "Rent", 120_000);
  await h.run(5, ["turn"]);
  expect(read(h, itself.place).join("\n")).not.toContain(catalogLine("lineSuggestCompact", { share: "50" }));
  setting(h, { compaction: "off" });
  const chat = await talked(h, mara.id, "Budget", 120_000);
  const line = catalogLine("lineSuggestCompact", { share: "50" });
  expect(await until(h, () => read(h, chat.place).includes(line))).toBe(true);
  h.script({ steps: [{ text: "ok" }], tokens: { input: 130_000, output: 5, cached: 0 } });
  const m = h.discord.say(chat.place, "111", "more");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  await h.run(3, ["turn"]);
  expect(read(h, chat.place).filter((l) => l === line).length).toBe(1);
}, SLOW);

test("[EN15][EN25][EN34] a person asks the chat for another effort or model: the chat offers only what its engine listed, the engine decides an effort, and the copy it switches to applies from the next reply with the conversation kept", async () => {
  const { h, mara } = await household();
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [{ ...opus, models: ["sonnet"] }], household: presetId({ ...opus }) });
  const chat = await talked(h, mara.id, "Budget");
  const session = (await chatNamed(h, "Budget"))!.session;
  const ctx = await ownTurn(h, chat.id, mara.id, "what can you run on?");
  // Claude Code has listed no efforts yet: the chat names none of its own.
  expect((await tool(ctx, "chat_change")).text).toBe(line("mcpSetupOffersWhole", { chat: "Budget", setup: "Claude Code opus", model: "opus", effort: "high", efforts: line("mcpEffortsUnlisted"), presets: "Claude Code opus" }));
  // An effort Claude Code does not know is asked; Claude Code itself refuses it on the next reply, by its warning.
  expect((await tool(ctx, "chat_change", { effort: "turbo" })).refused).toBe(false);
  await approve(h);
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineSetupChangeDone", { chat: "Budget", parts: "effort turbo" })))).toBe(true);
  h.script({ steps: [{ text: "ok" }] });
  const m = h.discord.say(chat.place, "111", "go on");
  expect(await until(h, async () => (await h.message(m.id))?.held === "setup")).toBe(true);
  expect(await until(h, async () => !!(await h.card(m.id))?.text.includes(`${catalogLine("turnEffort", { effort: "turbo", model: "opus" })}. Choose one of low, medium, high, xhigh, max on the Board. Your message was saved.`))).toBe(true);
  // Now the chat offers the efforts Claude Code named, and refuses another name in its terms.
  expect((await tool(ctx, "chat_change")).text).toContain("The efforts its engine takes for that model: low, medium, high, xhigh, max.");
  expect((await tool(ctx, "chat_change", { effort: "warp" })).text).toBe(line("lineSetupChangeRefused", { chat: "Budget", reason: line("effortNotListed", { effort: "warp", model: "opus", efforts: "low, medium, high, xhigh, max" }) }));
  expect((await tool(ctx, "chat_change", { effort: "max", model: "sonnet" })).refused).toBe(false);
  await approve(h);
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineSetupChangeDone", { chat: "Budget", parts: "model sonnet · effort max" })))).toBe(true);
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  const call = h.t.engines.calls().at(-1)!;
  expect(call.args.join(" ")).toContain("--model sonnet --effort max");
  expect(call.args).toContain("--resume");
  expect((await chatNamed(h, "Budget"))!.session).toBe(session);
}, SLOW);

test("[EN15][EN34][AP13][AP14][AP16] a change asked in the chat is a question that holds nothing: the chat answers on its setup, a newer choice edits the same question, Withdraw changes nothing, and only Approve changes it", async () => {
  const { h, mara } = await household();
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [{ ...opus, models: ["sonnet"] }], household: presetId({ ...opus }) });
  const chat = await talked(h, mara.id, "Budget");
  const before = (await chatNamed(h, "Budget"))!;
  const ctx = await ownTurn(h, chat.id, mara.id, "use sonnet");
  expect(await tool(ctx, "chat_change", { model: "sonnet" })).toEqual({ refused: false,
    text: catalogLine("mcpChangeAsked", { chat: "Budget", quiet: "NO_REPLY" }) });
  let q: any;
  expect(await until(h, async () => !!(q = (await h.sql`select * from questions where kind = 'setup-change' and platform_id is not null`)[0]))).toBe(true);
  // No preset runs sonnet: one Approve makes the copy and switches to it (EN34).
  expect(questionPost(h, q.platform_id)).toMatchObject({ text: "Create preset Claude Code opus (sonnet) and switch Budget to it?", buttons: [{ label: "✅ Approve" }, { label: "❌ Withdraw" }] });
  // Unanswered, it holds nothing: no change is asked, and the next message is answered on opus.
  expect(await h.sql`select 1 from requests where kind = 'change'`).toEqual([]);
  expect((await chatNamed(h, "Budget"))!.changing).toBe(false);
  h.script({ steps: [{ text: "ok" }] });
  const m = h.discord.say(chat.place, "111", "go on");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect(h.t.engines.calls().at(-1)!.args.join(" ")).toContain("--model opus");
  // A newer choice in the chat replaces the open question: the same message, edited.
  expect((await tool(ctx, "chat_change", { effort: "max" })).refused).toBe(false);
  expect(await until(h, () => questionPost(h, q.platform_id).text === "Create preset Claude Code opus (max effort) and switch Budget to it?")).toBe(true);
  expect((await h.sql`select id, version from questions where kind = 'setup-change'`).map((r: any) => [Number(r.id), r.version])).toEqual([[Number(q.id), 2]]);
  // Withdraw: nothing changes.
  await press(h, "setup-change", "❌ Withdraw");
  expect(await until(h, () => questionPost(h, q.platform_id).buttons.length === 0)).toBe(true);
  await h.run(2, ["turn"]);
  expect(await h.sql`select 1 from requests where kind = 'change'`).toEqual([]);
  expect((await chatNamed(h, "Budget"))!).toMatchObject({ preset: before.preset, changing: false });
  expect(JSON.parse(await Bun.file(h.t.home.settings).text()).presets).toHaveLength(1);
  // Asked again and approved, it changes from the next reply.
  expect((await tool(ctx, "chat_change", { effort: "max" })).refused).toBe(false);
  await approve(h);
  expect(await until(h, () => read(h, chat.place).includes(line("lineSetupChangeDone", { chat: "Budget", parts: "effort max" })))).toBe(true);
  // The copy records who asked for it and when (EN34).
  const made = JSON.parse(await Bun.file(h.t.home.settings).text()).presets.find((p: Preset) => p.effort === "max");
  expect(made).toMatchObject({ description: "Claude Code opus (max effort)", madeBy: String(mara.id) });
  expect(Date.parse(made.madeAt)).toBeLessThanOrEqual(h.t.clock.now().getTime());
  expect((await chatNamed(h, "Budget"))!.preset).toBe(presetId(made));
  // Asked back, a preset that fits is there already: it is offered by its name, and no copy is asked; named, it is asked for.
  expect(await tool(ctx, "chat_change", { effort: "high" })).toEqual({ refused: false, text: line("mcpChangeFits", { presets: "Claude Code opus" }) });
  expect((await tool(ctx, "chat_change", { setup: "Claude Code opus" })).refused).toBe(false);
  expect(await until(h, async () => (await h.sql`select subject from questions where kind = 'setup-change' and state = 'open'`)[0]?.subject.asked.preset === presetId({ ...opus }))).toBe(true);
}, SLOW);

test("[EN22] an engine change writes its handover and opens the chat on the new engine at once: a message is answered there while the talk before it is still being saved", async () => {
  const harvester = new FakeHarvester();
  let letGo!: () => void;
  harvester.hold = new Promise<void>((r) => { letGo = r; });
  harvester.saves = ["finances/budget"];
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const codex = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
  setting(h, { presets: [opus, codex] });
  const chat = await talked(h, mara.id, "Budget");
  const ctx = await ownTurn(h, chat.id, mara.id, "switch to codex");
  h.script({ steps: [{ text: "Handover: the budget is 400." }] });
  await tool(ctx, "chat_change", { setup: "gpt-5.5" });
  await approve(h);
  expect(await until(h, async () => (await chatNamed(h, "Budget"))!.engine === "codex")).toBe(true);
  expect(h.t.engines.calls().at(-1)!.stdin).toContain(line("agentHandoverUnsaved"));
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineSetupChangeDone", { chat: "Budget", parts: catalogLine("partEngine", { engine: "Codex", model: "gpt-5.5", effort: "medium" }) })))).toBe(true);
  h.script({ steps: [{ text: "400." }] });
  const m = h.discord.say(chat.place, "111", "what is the budget?");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  const call = h.t.engines.calls().at(-1)!;
  expect(call.engine).toBe("codex");
  expect(promptOf(h, call)).toContain("Handover: the budget is 400.");
  // The harvest is still running, and the chat was open all along.
  expect(harvester.runs).toMatchObject([{ chat: Number(chat.id), engine: "codex" }]);
  expect(await unharvested(h.sql, (await chatNamed(h, "Budget"))!)).toBe(true);
  letGo();
  expect(await until(h, async () => (await h.sql`select 1 from requests where kind = 'harvest' and state = 'open'`).length === 0)).toBe(true);
  expect(Number((await chatNamed(h, "Budget"))!.harvested_to)).toBeGreaterThan(0);
}, SLOW);

test("[EN22] an engine change stands when the harvest after it fails: the chat says so once, the talk stays due, and an untouched chat changes at once with nothing to save and no line", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const codex = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
  setting(h, { presets: [opus, codex] });
  const chat = await talked(h, mara.id, "Budget");
  const empty = await h.chat(mara.id, "discord", "Garden");
  const change = { kind: "change" as const, person: mara.id, args: { preset: presetId(codex as Preset) }, at: h.t.clock.now() };
  await request(h.sql, { chat: empty.id, ...change });
  expect(await until(h, async () => (await chatNamed(h, "Garden"))!.engine === "codex")).toBe(true);
  expect(harvester.runs).toEqual([]);
  expect(read(h, empty.place)).not.toContain("Garden now runs");
  harvester.fail = true;
  h.script({ steps: [{ text: "Handover: the budget is 400." }] });
  await request(h.sql, { chat: chat.id, ...change });
  expect(await until(h, async () => (await chatNamed(h, "Budget"))!.engine === "codex")).toBe(true);
  const failedLine = (l: string) => l.startsWith(`The harvest has failed because ${catalogLine("harvestWhyNoFinish")}. Nothing was saved. The next harvest tries again at `);
  expect(await until(h, () => read(h, chat.place).some(failedLine))).toBe(true);
  expect(read(h, chat.place).filter(failedLine).length).toBe(1);
  expect(harvester.runs.length).toBe(1);
  expect((await chatNamed(h, "Budget"))!.changing).toBe(false);
  expect(await unharvested(h.sql, (await chatNamed(h, "Budget"))!)).toBe(true);
}, SLOW);

test("[EN22] an engine change whose old setup cannot run has the new one write the handover from the recent history, then harvests on it", async () => {
  const harvester = new FakeHarvester();
  harvester.saves = ["finances/budget"];
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const codex = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
  setting(h, { presets: [opus, codex] });
  const chat = await talked(h, mara.id, "Budget");
  // Claude Code's program is gone from this machine: the old setup cannot run.
  const { rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  rmSync(join(h.t.bin, "claude"));
  const calls = h.t.engines.calls().length;
  h.script({ steps: [{ text: "Handover: the budget is in finances/budget." }] });
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "switch budget to codex");
  expect((await tool(ctx, "chat_change", { chat: "Budget", setup: "gpt-5.5" })).refused).toBe(false);
  await approve(h);
  expect(await until(h, async () => (await chatNamed(h, "Budget"))!.engine === "codex")).toBe(true);
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  expect(harvester.runs).toMatchObject([{ chat: Number(chat.id), engine: "codex", model: "gpt-5.5" }]);
  const handover = h.t.engines.calls().slice(calls);
  expect(handover.map((c) => c.engine)).toEqual(["codex"]);
  expect(handover[0]!.args).not.toContain("resume");
  expect(handover[0]!.stdin).toContain("Our grocery budget is 400 a month.");
  expect(handover[0]!.stdin).toContain("The budget is 400 a month.");
}, SLOW);

test("[EN12] the Hub never switches a chat's setup by itself: when the setup now names another engine than the one approved, or the approved preset is gone, the chat waits and says why, once", async () => {
  const { h, mara } = await household();
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  // A chat approved on Claude Code that follows its person's default, which now names Codex.
  const chat = await talked(h, mara.id, "Budget");
  await h.sql`update chats set engine = 'claude-code', preset = null where id = ${chat.id}`;
  // A chat approved on a preset the settings no longer hold, while its person's default is another model on the same engine.
  const sam = await h.person("Sam Okafor", { discord: "222" });
  // A Discord chat takes only its own person's messages (CH02).
  const plans = await talked(h, sam.id, "Plans", 1200, "222");
  await h.sql`update chats set engine = 'claude-code', preset = ${presetId(opus)} where id = ${plans.id}`;
  const codex = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
  const sonnet = { ...opus, model: "sonnet" };
  setting(h, { presets: [codex, sonnet], household: presetId(codex as never), people: { [String(sam.id)]: { preset: presetId(sonnet) } } });
  const calls = h.t.engines.calls().length;
  const m = h.discord.say(chat.place, "111", "hello?");
  const said = catalogLine("lineSetupChanged", { name: "Budget", engine: "Claude Code", other: "Codex" });
  expect(await until(h, () => read(h, chat.place).includes(said))).toBe(true);
  const p = h.discord.say(plans.place, "222", "and the plans?");
  const gone = catalogLine("lineSetupGone", { name: "Plans" });
  expect(await until(h, () => read(h, plans.place).includes(gone))).toBe(true);
  for (let i = 0; i < 5; i++) { await h.run(1, ["turn"]); await Bun.sleep(100); }
  expect(read(h, chat.place).filter((l) => l === said).length).toBe(1);
  expect(read(h, plans.place).filter((l) => l === gone).length).toBe(1);
  expect(h.t.engines.calls().length).toBe(calls);
  expect((await h.message(m.id)).acked_at).toBeNull();
  expect((await h.message(p.id)).acked_at).toBeNull();
}, SLOW);

test("[CH49][EN25] a compact whose harvest the engine refuses for its effort names the effort and what the engine takes, the first time and when held, and never says a message is kept", async () => {
  const { h, mara } = await household();
  const chat = await talked(h, mara.id, "Budget");
  // Its preset's effort, which Claude Code does not know: its harvest's engine refuses it.
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  const turbo = { ...opus, effort: "turbo", description: "Opus on turbo" };
  setting(h, { presets: [opus, turbo] });
  await h.sql`update chats set preset = ${presetId(turbo)}, session_preset = ${presetId(turbo)} where id = ${chat.id}`;
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'compact-first' and platform_id is not null`).length > 0)).toBe(true);
  await press(h, "compact-first", catalogLine("buttonHarvestFirst"));
  const said = catalogLine("lineNoCompact", { chat: "Budget", reason: catalogLine("effortNotListed", { effort: "turbo", model: "opus", efforts: "low, medium, high, xhigh, max" }) });
  expect(await until(h, () => read(h, chat.place).includes(said))).toBe(true);
  expect(await h.sql`select 1 from turns where reason = ${catalogLine("turnEffort", { effort: "turbo", model: "opus" })}`).toHaveLength(1);
  // Asked again, the gate holds it on that refusal with no engine started, and it says the same.
  const calls = h.t.engines.calls().length;
  const lines = read(h, chat.place).length;
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'compact-first' and platform_id is not null and state = 'open'`).length > 0)).toBe(true);
  await press(h, "compact-first", catalogLine("buttonHarvestFirst"));
  expect(await until(h, () => read(h, chat.place).slice(lines).some((l) => l.startsWith("Budget is not compacted")))).toBe(true);
  expect(read(h, chat.place).slice(lines).find((l) => l.startsWith("Budget is not compacted"))).toBe(said);
  expect(h.t.engines.calls()).toHaveLength(calls);
  expect(read(h, chat.place).join("\n")).not.toMatch(lineLike("effortRepair"));
}, SLOW);

test("[MS15][CH49] a compact the gate holds after a provider's first failure says its last try failed, the reason the card gives, never another (review r2 low 4)", async () => {
  const { h, mara } = await household({ harvester: new FakeHarvester() });
  const chat = await talked(h, mara.id, "Budget");
  await h.sql`update chats set harvested_to = 1000000000 where id = ${chat.id}`;
  const due = new Date(h.t.clock.now().getTime() + 5 * 60_000);
  // The provider failed once since the chat's answer: one failure, its retry not due yet.
  await h.sql`update logins set state = 'failing', why = 'overloaded', since = ${h.t.clock.now()}, retry_at = ${due}, failures = 1 where provider = 'claude-code' and login = 'household'`;
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  expect(await until(h, async () => read(h, chat.place).some((l) => l.startsWith("Budget is not compacted")))).toBe(true);
  const said = read(h, chat.place).find((l) => l.startsWith("Budget is not compacted"))!;
  expect(said).toContain("overloaded");
  expect(said).not.toContain("background work threshold");
}, SLOW);

// ---- The harvest with the Hub (page 104) ----

/** The settings file's people, with one person's own changed. */
const person = (h: ChatHome, id: number, own: Record<string, unknown>) => {
  const people = JSON.parse(readFileSync(h.t.home.settings, "utf8")).people ?? {};
  return { people: { ...people, [String(id)]: { ...people[String(id)], ...own } } };
};

/** Moves the clock to `before` milliseconds ahead of the next harvest time, at 3:00 in UTC. */
const toHarvestTime = (h: ChatHome, before = 5000) => {
  const now = h.t.clock.now();
  h.t.clock.advance(nextDailyTime(now, "03:00", "UTC").getTime() - now.getTime() - before);
};

/** A person's message in a chat, answered. */
async function says(h: ChatHome, place: string, text: string) {
  h.script({ steps: [{ text: "Noted." }] });
  const m = h.discord.say(place, "111", text);
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
}

test("[HV01][HV04][HV31][HV33] once the harvest time passes, every chat with new talk is harvested, one after another, on its person's harvest model and with their report alert; a Hub that was down then harvests as it starts", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC", ...person(h, mara.id, { harvestModel: "claude-haiku-4-5", harvestAlert: "off" }) });
  // The Hub's first harvest time only marks the day: a Hub that never harvested missed nothing.
  await h.run(1);
  const budget = await talked(h, mara.id, "Budget");
  const rent = await talked(h, mara.id, "Rent");
  await h.chat(mara.id, "discord", "Quiet");
  toHarvestTime(h);
  await h.run(3);
  expect(harvester.runs).toEqual([]);
  let release!: () => void;
  harvester.hold = new Promise((r) => { release = r; });
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  // The second chat waits for the first one's harvest to end.
  await h.run(3, ["turn"]);
  expect(harvester.runs.length).toBe(1);
  release();
  harvester.hold = null;
  expect(await until(h, () => harvester.runs.length === 2 && harvester.runs.every((r) => r.ended))).toBe(true);
  expect(harvester.runs.map((r) => r.chat).sort()).toEqual([Number(budget.id), Number(rent.id)].sort());
  expect(harvester.runs.every((r) => r.model === "claude-haiku-4-5" && r.quiet)).toBe(true);
  // Nothing new in Rent: the next day harvests only Budget, and the Hub is down when the time passes.
  await says(h, budget.place, "The budget goes up to 450 in January.");
  await h.stop();
  toHarvestTime(h, -60_000);
  await startLife(h, harvester);
  expect(await until(h, () => harvester.runs.length === 3 && harvester.runs[2]!.ended)).toBe(true);
  expect(harvester.runs[2]!.chat).toBe(Number(budget.id));
  await h.run(5);
  expect(harvester.runs.length).toBe(3);
}, SLOW);

test("[HV01] a chat whose only new message is still being answered at the harvest time starts no harvest, which would have nothing to read; the next night's reads it", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC" });
  await h.run(1);
  const chat = await h.chat(mara.id, "discord", "Budget");
  const go = driven(h, [{ tool: "Read", input: { file_path: "budget.md" } }]);
  const m = h.discord.say(chat.place, "111", "Our grocery budget is 400 a month.");
  expect(await until(h, async () => (await h.message(m.id))?.started_at != null)).toBe(true);
  toHarvestTime(h, -60_000);
  await h.run(5, ["turn"]);
  expect(harvester.runs).toEqual([]);
  go([{ text: "Noted." }]);
  expect(await until(h, async () => (await h.message(m.id)).delivered_at != null)).toBe(true);
  toHarvestTime(h, -60_000);
  expect(await until(h, () => harvester.runs.length === 1 && harvester.runs[0]!.ended)).toBe(true);
  expect(harvester.runs[0]!.talk.map((t) => t.text)).toContain("Our grocery budget is 400 a month.");
}, SLOW);

test("[HV02][HV03][HV26][HV38][HV14] asked in a chat, the chat's model starts the Hub's harvest, which says so at once; one that saves nothing says so, and one asked again from a point with a model reads what was harvested before", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC" });
  const chat = await talked(h, mara.id, "Budget");
  const ctx = await ownTurn(h, chat.id, mara.id, "put what we said in my notes");
  let release!: () => void;
  harvester.hold = new Promise((r) => { release = r; });
  expect(await tool(ctx, "chat_harvest")).toEqual({ refused: false, text: catalogLine("mcpHarvestAsked") });
  // The chat hears at once, while the harvest still runs.
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineHarvesting")))).toBe(true);
  expect(harvester.runs.every((r) => !r.ended)).toBe(true);
  release();
  harvester.hold = null;
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineHarvestNothing")))).toBe(true);
  expect(read(h, chat.place)).toContain(catalogLine("lineHarvesting"));
  expect(harvester.runs.length).toBe(1);
  expect(harvester.runs[0]!.talk.some((t) => t.text === "Our grocery budget is 400 a month.")).toBe(true);
  // Again from Monday the 30th, with another model: what the last harvest read is read again, on that model, this time only.
  expect((await tool(ctx, "chat_harvest", { from: "2026-11-30", model: "claude-haiku-4-5" })).refused).toBe(false);
  const point = when(new Date("2026-11-30T00:00:00Z"), "UTC");
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineHarvestingAgain", { point: point, model: "claude-haiku-4-5" })))).toBe(true);
  expect(await until(h, () => harvester.runs.length === 2 && harvester.runs[1]!.ended)).toBe(true);
  expect(harvester.runs[1]!.model).toBe("claude-haiku-4-5");
  expect(harvester.runs[1]!.talk.some((t) => t.text === "Our grocery budget is 400 a month.")).toBe(true);
  expect((await tool(ctx, "chat_harvest", { from: "Monday" })).refused).toBe(true);
  // The harvest's own lines are no talk for a harvest.
  expect(harvester.runs[1]!.talk.some((t) => t.text.includes("Harvesting this chat") || t.text.includes(line("lineHarvestNothing")))).toBe(false);
}, SLOW);

test("[HV26][HV38] a person who asks while the daily harvest of the chat still waits gets their own harvest, at once, on their model; the daily one is done by it", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC" });
  const chat = await talked(h, mara.id, "Budget");
  // Another chat's harvest holds the Hub's one harvest, so the daily one of Budget waits its turn.
  const other = await talked(h, mara.id, "Rent");
  let release!: () => void;
  harvester.hold = new Promise((r) => { release = r; });
  await request(h.sql, { chat: other.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
  const ctx = await ownTurn(h, chat.id, mara.id, "save this with haiku");
  await tool(ctx, "chat_harvest", { model: "claude-haiku-4-5" });
  expect(await until(h, () => read(h, chat.place).some((l) => l.startsWith(catalogLine("lineHarvestingAgain", { point: catalogLine("harvestPointLast"), model: "claude-haiku-4-5" }))))).toBe(true);
  release();
  harvester.hold = null;
  expect(await until(h, () => harvester.runs.length === 2 && harvester.runs[1]!.ended)).toBe(true);
  await h.run(5);
  expect(harvester.runs.length).toBe(2);
  expect(harvester.runs[1]).toMatchObject({ chat: Number(chat.id), model: "claude-haiku-4-5" });
}, SLOW);

test("[HV05][HV06] a chat set to never harvest on its Board page is never harvested; asked in the chat, it says so with its Board page, and nothing is harvested", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC" });
  await h.run(1);
  const chat = await talked(h, mara.id, "Diary");
  const form = (v: Record<string, string>) => ({ get: (k: string) => v[k] });
  expect(String(await chatPress(h.sql, h.t.home, chat.id, "harvest", form({ mode: "never" }), h.t.clock.now()))).toBe(catalogLine("chatHarvestNeverSaved", { chat: "Diary" }));
  const ctx = await ownTurn(h, chat.id, mara.id, "harvest this");
  expect(await tool(ctx, "chat_harvest")).toEqual({ refused: true, text: catalogLine("mcpHarvestNever") });
  expect(await until(h, () => read(h, chat.place).some((l) => /^This chat is set to never harvest\. Change it on its Board page: http:\/\/\S+\/chats\/\d+$/.test(l)))).toBe(true);
  toHarvestTime(h, -60_000);
  await h.run(5);
  expect(harvester.runs).toEqual([]);
  expect((await h.sql`select 1 from requests where kind = 'harvest' and args->>'by' = 'daily'`).length).toBe(0);
  // Back on, the next harvest time harvests it.
  await chatPress(h.sql, h.t.home, chat.id, "harvest", form({ mode: "nightly" }), h.t.clock.now());
  toHarvestTime(h, -60_000);
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
}, SLOW);

test("[HV42] a chat with no harvest of its own follows the household's: never harvested at the harvest time, nor when asked, while one set to every night is", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC", harvestMode: "never" });
  await h.run(1);
  const follows = await talked(h, mara.id, "Diary");
  const own = await talked(h, mara.id, "Budget");
  const form = (v: Record<string, string>) => ({ get: (k: string) => v[k] });
  await chatPress(h.sql, h.t.home, own.id, "harvest", form({ mode: "nightly" }), h.t.clock.now());
  expect(await tool(await ownTurn(h, follows.id, mara.id, "harvest this"), "chat_harvest")).toEqual({ refused: true, text: catalogLine("mcpHarvestNever") });
  toHarvestTime(h, -60_000);
  expect(await until(h, () => harvester.runs.length === 1)).toBe(true);
  await h.run(5);
  expect(harvester.runs.length).toBe(1);
  expect((await h.sql`select chat from requests where kind = 'harvest' and args->>'by' = 'daily'`).map((r: { chat: unknown }) => Number(r.chat))).toEqual([Number(own.id)]);
}, SLOW);

test("[HV05][HV01][HV28][HV32][HV02] a chat set to harvest only before a compact is left out of the 3:00 harvest and never behind; a compact by its setting harvests it first; asked in the chat, it harvests, and a failure there says it tries again before the next compact", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", suggestShare: 100, timeZone: "UTC" });
  await h.run(1);
  const chat = await talked(h, mara.id, "Diary", 5000);
  const form = (v: Record<string, string>) => ({ get: (k: string) => v[k] });
  expect(String(await chatPress(h.sql, h.t.home, chat.id, "harvest", form({ mode: "compact" }), h.t.clock.now()))).toBe(catalogLine("chatHarvestCompactSaved", { chat: "Diary" }));
  // Three harvest times pass, so its talk is older than the behind warning: no harvest, and no warning.
  for (let day = 0; day < 3; day++) { toHarvestTime(h, -60_000); await h.run(5); }
  expect(harvester.runs).toEqual([]);
  expect(await h.sql`select 1 from requests where kind = 'harvest'`).toEqual([]);
  expect(await h.sql`select 1 from warnings where kind = 'harvest-behind'`).toEqual([]);
  // Past its compaction setting, it is harvested first, then compacted.
  h.script({ steps: [{ text: "Handover: the diary so far." }] });
  await compactsAt(h, chat.id, "size 2000");
  expect(await until(h, async () => !!(await chatNamed(h, "Diary"))!.compacted_at)).toBe(true);
  expect(harvester.runs.length).toBe(1);
  expect(await unharvested(h.sql, (await chatNamed(h, "Diary"))!)).toBe(false);
  await compactsAt(h, chat.id, "off");
  // A person who asks is served.
  await says(h, chat.place, "The diary moves to Sunday evenings.");
  expect((await tool(await ownTurn(h, chat.id, mara.id, "harvest this"), "chat_harvest")).refused).toBe(false);
  expect(await until(h, () => harvester.runs.length === 2 && harvester.runs[1]!.ended)).toBe(true);
  // The turn that asked ends, as an agent's own does, before the chat goes on.
  await h.sql`update messages set answer = 'Done.', started_at = received_at, answered_at = ${h.t.clock.now()}, delivered_at = ${h.t.clock.now()} where platform_id like 'own-%'`;
  // A failure it may try again is tried before the next compact, not at the next harvest time.
  await says(h, chat.place, "And the gym on Mondays.");
  harvester.fail = true;
  harvester.failure = { key: "harvestWhySameLines", slots: { notes: "Diary" }, again: true };
  await tool(await ownTurn(h, chat.id, mara.id, "harvest this"), "chat_harvest");
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineHarvestFailedCompact", { reason: catalogLine("harvestWhySameLines", { notes: "Diary" }) })))).toBe(true);
}, SLOW);

test("[HV05][HV42] a store whose chats were harvested or never harvested keeps each chat's choice, however often its tables are made again: one harvested every night follows the household's", async () => {
  const { h, mara } = await household();
  const kept = await h.chat(mara.id, "discord", "Diary");
  const harvested = await h.chat(mara.id, "discord", "Budget");
  const admin = connect(h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    await admin.unsafe("alter table chats drop column harvest_mode, add column never_harvest boolean not null default false");
    await admin.unsafe(`update chats set never_harvest = true where id = ${Number(kept.id)}`);
    for (let pass = 0; pass < 2; pass++) for (const statement of schema()) await admin.unsafe(statement);
    expect(await admin`select name, harvest_mode from chats where id in (${kept.id}, ${harvested.id}) order by name`).toEqual([{ name: "Budget", harvest_mode: null }, { name: "Diary", harvest_mode: "never" }]);
    expect(await admin`select 1 from information_schema.columns where table_name = 'chats' and column_name = 'never_harvest'`).toEqual([]);
  } finally { await admin.close(); }
}, SLOW);

test("[HV05][CH49] a chat set to never harvest compacts by its setting with no harvest: a message meanwhile says only that it is compacting, and the handover is not told the talk was saved", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", suggestShare: 100 });
  const chat = await talked(h, mara.id, "Diary", 5000);
  await h.sql`update chats set harvest_mode = 'never' where id = ${chat.id}`;
  const go = driven(h, []);
  await compactsAt(h, chat.id, "size 2000");
  expect(await until(h, async () => (await h.sql`select 1 from jobs where kind = 'handover' and stopped_at is null`).length > 0)).toBe(true);
  const waiting = h.discord.say(chat.place, "111", "and the rent?");
  expect(await cardUntil(h, waiting.id, (t) => t.includes(catalogLine("waitCompactingOnly")))).not.toContain(catalogLine("waitCompacting"));
  go([{ text: "Handover: the diary so far." }]);
  expect(await until(h, async () => !!(await chatNamed(h, "Diary"))!.compacted_at)).toBe(true);
  const handing = h.t.engines.calls().find((c) => lineLike("agentWriteHandover").test(promptOf(h, c)))!;
  expect(promptOf(h, handing)).toContain(catalogLine("agentHandoverNoHarvest"));
  expect(promptOf(h, handing)).not.toMatch(lineLike("agentHandoverNotes"));
  expect(harvester.runs).toEqual([]);
  expect(await unharvested(h.sql, (await chatNamed(h, "Diary"))!)).toBe(true);
}, SLOW);

test("[HV05][CH43] a person's compact of a chat set to never harvest asks nothing and compacts with no harvest, and the handover is not told the talk was saved", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  const chat = await talked(h, mara.id, "Diary");
  await h.sql`update chats set harvest_mode = 'never' where id = ${chat.id}`;
  h.script({ steps: [{ text: "Handover: nothing open." }] });
  const ctx = await ownTurn(h, chat.id, mara.id, "compact this chat");
  expect((await tool(ctx, "chat_compact")).refused).toBe(false);
  expect(await until(h, async () => !!(await chatNamed(h, "Diary"))!.compacted_at)).toBe(true);
  expect(await h.sql`select 1 from questions where kind = 'compact-first'`).toEqual([]);
  const prompt = promptOf(h, h.t.engines.calls().at(-1)!);
  expect(prompt).toContain(catalogLine("agentHandoverNoHarvest"));
  expect(prompt).not.toMatch(lineLike("agentHandoverNotes"));
  expect(harvester.runs).toEqual([]);
  expect(await unharvested(h.sql, (await chatNamed(h, "Diary"))!)).toBe(true);
}, SLOW);

test("[HV05][EN22] an engine change of a chat set to never harvest asks no harvest after it, and the handover is not told the Hub saves the talk", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { presets: [opus, CODEX] });
  const chat = await talked(h, mara.id, "Diary");
  await h.sql`update chats set harvest_mode = 'never' where id = ${chat.id}`;
  const ctx = await ownTurn(h, chat.id, mara.id, "switch to codex");
  h.script({ steps: [{ text: "Handover: the diary so far." }] });
  await tool(ctx, "chat_change", { setup: "gpt-5.5" });
  await approve(h);
  expect(await until(h, async () => (await chatNamed(h, "Diary"))!.engine === "codex")).toBe(true);
  const prompt = promptOf(h, h.t.engines.calls().at(-1)!);
  expect(prompt).toContain(catalogLine("agentHandoverNoHarvest"));
  expect(prompt).not.toContain(catalogLine("agentHandoverUnsaved"));
  await h.run(5);
  expect(await h.sql`select 1 from requests where kind = 'harvest'`).toEqual([]);
  expect(harvester.runs).toEqual([]);
  expect(await unharvested(h.sql, (await chatNamed(h, "Diary"))!)).toBe(true);
}, SLOW);

test("[HV25] at the background work threshold the 3:00 harvest is skipped until the next one, and the chat says so; a harvest a person asks for runs anyway", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  const opus = JSON.parse(await Bun.file(h.t.home.settings).text()).presets[0];
  setting(h, { compaction: "off", timeZone: "UTC", presets: [{ ...opus, background: 50, notice: 80, hold: 95 }] });
  await h.run(1);
  const chat = await talked(h, mara.id, "Budget");
  toHarvestTime(h, -60_000);
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 85, ${new Date(h.t.clock.now().getTime() + 3_600_000)}, ${h.t.clock.now()})`;
  expect(await until(h, () => read(h, chat.place).some((l) => l.startsWith("Not harvested tonight: the plan is almost used up. Next try at ")))).toBe(true);
  expect(read(h, chat.place)).toContain(catalogLine("lineHarvestSkipped", { time: when(nextDailyTime(h.t.clock.now(), "03:00", "UTC"), "UTC") }));
  expect(harvester.runs).toEqual([]);
  const ctx = await ownTurn(h, chat.id, mara.id, "harvest now");
  await tool(ctx, "chat_harvest");
  expect(await until(h, () => harvester.runs.length === 1 && harvester.runs[0]!.ended)).toBe(true);
}, SLOW);

test("[HV29] an archived chat is still harvested; while a chat archives, its harvest waits", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC" });
  const chat = await talked(h, mara.id, "Trip");
  await h.sql`update chats set state = 'archiving' where id = ${chat.id}`;
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
  await h.run(5);
  expect(harvester.runs).toEqual([]);
  await h.sql`update chats set state = 'archived' where id = ${chat.id}`;
  expect(await until(h, () => harvester.runs.length === 1 && harvester.runs[0]!.ended)).toBe(true);
  expect(await unharvested(h.sql, (await chatNamed(h, "Trip"))!)).toBe(false);
}, SLOW);

test("[HV22][HV36][HV15][HV28] a failed harvest says why in the chat and on the Board; one that tries again is in the next harvest, one that needs a person waits for Try again; the Board warns of talk older than the behind warning", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC" });
  await h.run(1);
  const chat = await talked(h, mara.id, "Budget");
  const failedWith = (key: string) => (h.sql`select what, todo from warnings where kind = 'harvest-failed'` as Promise<any[]>).then((w) => w.length === 1 && w[0].what.slots.reason.key === key);
  // Tries again: said with the next harvest time, and the next harvest time harvests it.
  harvester.fail = true;
  harvester.failure = { key: "harvestWhySameLines", slots: { notes: "Grocery budget" }, again: true };
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
  const next = when(nextDailyTime(h.t.clock.now(), "03:00", "UTC"), "UTC");
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineHarvestFailedAgain", { reason: catalogLine("harvestWhySameLines", { notes: "Grocery budget" }), time: next })))).toBe(true);
  expect(await failedWith("harvestWhySameLines")).toBe(true);
  expect(await unharvested(h.sql, (await chatNamed(h, "Budget"))!)).toBe(true);
  // Needs a person: the next harvest time leaves it out.
  harvester.failure = { key: "harvestWhyCheck", again: false };
  toHarvestTime(h, -60_000);
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineHarvestFailedPerson", { reason: catalogLine("harvestWhyCheck") })))).toBe(true);
  expect(harvester.runs.length).toBe(2);
  expect(await failedWith("harvestWhyCheck")).toBe(true);
  toHarvestTime(h, -60_000);
  await h.run(5);
  toHarvestTime(h, -60_000);
  await h.run(5);
  expect(harvester.runs.length).toBe(2);
  // Its talk is more than two days old now: the Board says why it is behind.
  const behind = await h.sql`select what from warnings where kind = 'harvest-behind'` as any[];
  expect(behind.length).toBe(1);
  expect(behind[0].what).toMatchObject({ key: "harvestBehindWhy", slots: { chat: "Budget", reason: { key: "harvestWhyCheck" } } });
  // Past its time limit: the line says to give the chat a longer one.
  const form = (v: Record<string, string>) => ({ get: (k: string) => v[k] });
  harvester.failure = { key: "harvestWhyPastLimit", slots: { time: "60 minutes" }, again: false };
  expect(String(await chatPress(h.sql, h.t.home, chat.id, "harvest-again", form({}), h.t.clock.now()))).toBe(catalogLine("harvestTryAgainDone", { chat: "Budget" }));
  expect(await until(h, () => read(h, chat.place).includes(catalogLine("lineHarvestFailedLong", { time: "60 minutes" })))).toBe(true);
  expect(String(await chatPress(h.sql, h.t.home, chat.id, "harvest-limit", form({ limit: "120" }), h.t.clock.now()))).toBe(catalogLine("chatHarvestLimitSaved", { chat: "Budget" }));
  expect((await chatNamed(h, "Budget"))!.harvest_limit).toBe(120);
  // Try again after the fix: it works, and the error, the failure and the behind warning go.
  harvester.fail = false;
  await chatPress(h.sql, h.t.home, chat.id, "harvest-again", form({}), h.t.clock.now());
  expect(await until(h, async () => !(await chatNamed(h, "Budget"))!.harvest_failed)).toBe(true);
  expect((await h.sql`select 1 from warnings where kind = 'harvest-failed'`).length).toBe(0);
  h.t.clock.advance(61_000);
  expect(await until(h, async () => (await h.sql`select 1 from warnings where kind = 'harvest-behind'`).length === 0)).toBe(true);
  expect(String(await chatPress(h.sql, h.t.home, chat.id, "harvest-again", form({}), h.t.clock.now()))).toBe(catalogLine("harvestTryAgainNone", { chat: "Budget" }));
}, SLOW);

test("[HV41] a harvest that works after a failed one and saves nothing says so in one line, the one before a compact too; one with no failure before, or one that saves notes, adds no such line", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off", timeZone: "UTC" });
  await h.run(1);
  const chat = await talked(h, mara.id, "Budget");
  const afterAll = () => read(h, chat.place).filter((l) => l === catalogLine("lineHarvestAfterAll")).length;
  const daily = async () => {
    const id = await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
    expect(await until(h, async () => (await h.sql`select 1 from requests where id = ${id} and state = 'done'`).length > 0)).toBe(true);
    await h.run(2);
  };
  // The night's harvest fails, the next one works with nothing to keep: the chat hears it worked.
  harvester.fail = true;
  harvester.failure = { key: "harvestWhySameLines", slots: { notes: "Grocery budget" }, again: true };
  await daily();
  expect(read(h, chat.place).at(-1)).toStartWith("The harvest has failed because");
  harvester.fail = false;
  await daily();
  expect(read(h, chat.place).at(-1)).toBe(catalogLine("lineHarvestAfterAll"));
  expect((await chatNamed(h, "Budget"))!.harvest_failed).toBeNull();
  // No failure before: nothing to say.
  await says(h, chat.place, "The rent is 900.");
  await daily();
  expect(afterAll()).toBe(1);
  // A retry that saves notes has its Saved line, never this one.
  await says(h, chat.place, "The phone bill is 30.");
  harvester.fail = true;
  await daily();
  harvester.fail = false;
  harvester.saves = ["finances/phone"];
  await daily();
  expect(afterAll()).toBe(1);
  expect((await chatNamed(h, "Budget"))!.harvest_failed).toBeNull();
  // The harvest before a compact: failed, then worked with nothing to keep, the line comes before the compact's own.
  harvester.saves = [];
  await says(h, chat.place, "The water bill is 20.");
  harvester.fail = true;
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.harvest_failed)).toBe(true);
  harvester.fail = false;
  h.script({ steps: [{ text: "Handover: budget 400, rent 900." }] });
  await request(h.sql, { chat: chat.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  await h.run(2);
  expect(afterAll()).toBe(2);
  const lines = read(h, chat.place);
  expect(lines.indexOf(catalogLine("lineHarvestAfterAll"), lines.findIndex((l) => l.startsWith("Budget is not compacted")))).toBeLessThan(lines.findIndex((l) => l.startsWith("Budget is compacted")));
}, SLOW);

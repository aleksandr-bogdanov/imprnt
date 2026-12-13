import { sessionTurns, type Call } from "../engines/test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { FakeHarvester, household, otherMachine, ownTurn, press, questionPost, read, startLife, tool, until } from "../chat/test-lifecycle.ts";
import { history } from "../chat/turns.ts";
import { turnIn } from "../chat/asker.ts";
import { ownTurn as ownsTurn } from "../tools/logins.ts";
import { again, statusOf, stopCouncil } from "./councils.ts";
import { request } from "../chat/lifecycle.ts";
import { talkOf } from "../chat/harvest.ts";
import { readSettings } from "../settings/settings.ts";
import { OPUS, setting, type ChatHome } from "../chat/test-chats.ts";
import { presetId, type Preset } from "../engines/presets.ts";
import type { Script } from "../engines/test-engine.ts";
import { testBoard } from "../board/test-board.ts";
import { doneAll } from "../test-home.ts";
import { readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { ADMIN_LOGIN, DATABASE_NAME, machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { join } from "node:path";

afterEach(doneAll, 60_000);
const SLOW = 240_000;

/** A seat's prompt holds this; the chat's never does. */
const SEAT = "You are seat";
/** The chat's prompt for its council's news holds this. */
const NEWS = "news. The seats' answers below come from its seats";

const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const OPUS_SONNET: Preset = { ...OPUS, models: ["sonnet"] };

/** A statement the store's owner runs, such as a trigger a test puts in the way of a write. */
async function asOwner(h: ChatHome, statement: string): Promise<void> {
  const admin = connect(h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try { await admin.unsafe(statement); } finally { await admin.close(); }
}

const councils = async (h: ChatHome) => await h.sql`select * from councils order by id` as any[];
const seats = async (h: ChatHome) => await h.sql`select * from workers where council is not null order by id` as any[];
const start = (more: Record<string, unknown> = {}) => ({ call: { server: "hub", tool: "hub_council", arguments: { action: "start", question: "Which soup for Friday?", ...more } } });
/** The prompt an engine start was given, on each engine's own way in. */
const promptOf = (h: ChatHome, c: Call) => c.session ? sessionTurns(h.t.engines.dir, c.pid).join("\n") : c.engine === "opencode" ? c.args.at(-1)! : c.stdin;
const seatCalls = (h: ChatHome) => h.t.engines.calls().filter((c) => promptOf(h, c).includes(SEAT));
const status = (h: ChatHome, place: string) => h.discord.messages.filter((m) => m.channel_id === place && m.content.includes("**Council:**"));

test("[CO01][CO02][CO23][CO29] a person asks for a council in plain words: it starts at once, one status message is edited in place, and the chat's reply is the one answer", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({
    cases: [{ when: SEAT, steps: [{ text: "Leek soup." }] }, { when: NEWS, steps: [{ text: "The council says: leek soup." }] }],
    steps: [start()],
  });
  h.discord.say(recipes.place, "111", "Ask a council of three which soup to make on Friday");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 150)).toBe(true);
  const [k] = await councils(h);
  // Started by the person's request, with no question first (CO02).
  expect((await h.sql`select * from questions where kind = 'council'`).length).toBe(0);
  expect(Number(k.asker)).toBe(mara.id);
  expect(k.answer).toBe("The council says: leek soup.");
  expect((await seats(h)).length).toBe(3);
  expect(seatCalls(h).length).toBe(3);
  // The answer is the chat's one reply in its own chat (CO29).
  expect(await until(h, () => read(h, recipes.place).includes("The council says: leek soup."), 30)).toBe(true);
  expect(read(h, recipes.place).filter((x) => x === "The council says: leek soup.").length).toBe(1);
  // One status message, posted at the start and edited in place, now showing it done (CO23).
  expect(await until(h, () => status(h, recipes.place)[0]?.content.includes("done") ?? false, 30)).toBe(true);
  expect(status(h, recipes.place).length).toBe(1);
  const shown = status(h, recipes.place)[0]!.content;
  expect(shown).toContain("**Council:** Which soup for Friday?");
  expect(shown).toContain("round 1 · question v1 · done · 3 of 3 answered");
  for (const w of await seats(h)) expect(shown).toContain(`• ${w.name}, Claude Code opus: answered`);
  // Edited in place: the same message went from the seats answering to done.
  const edits = h.discord.edits.filter((e) => e.id === status(h, recipes.place)[0]!.id).map((e) => e.content);
  expect(edits.length).toBeGreaterThan(0);
  expect(edits.at(-1)).toContain("· done ·");
}, SLOW);

test("[CO12] the chat writes the question and each seat's brief; each seat answers alone and never sees another's answer in round 1", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({
    cases: [{ when: "Argue for it.", steps: [{ text: "For: leek soup wins." }] }, { when: "Argue against it.", steps: [{ text: "Against: leek soup is dull." }] },
      { when: NEWS, steps: [{ text: "Leek, with doubts." }] }],
    steps: [start({ brief: "Mara cooks for six on Friday.", seats: [{ angle: "Argue for it.", brief: "Think of the children." }, { angle: "Argue against it." }] })],
  });
  h.discord.say(recipes.place, "111", "Ask a council, one for and one against");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 150)).toBe(true);
  const calls = seatCalls(h);
  expect(calls.length).toBe(2);
  const pro = promptOf(h, calls.find((c) => promptOf(h, c).includes("Argue for it."))!);
  const con = promptOf(h, calls.find((c) => promptOf(h, c).includes("Argue against it."))!);
  for (const p of [pro, con]) {
    expect(p).toContain("Which soup for Friday?");
    expect(p).toContain("Mara cooks for six on Friday.");
  }
  expect(pro).toContain("Think of the children.");
  expect(con).not.toContain("Think of the children.");
  expect(pro).not.toContain("Argue against it.");
  // Alone: no seat's round-1 prompt holds another seat's answer.
  expect(pro).not.toContain("Against: leek soup is dull.");
  expect(con).not.toContain("For: leek soup wins.");
  // The chat read both, word for word.
  const news = (await h.sql`select text from messages where kind = 'council'`)[0].text;
  expect(news).toContain("For: leek soup wins.");
  expect(news).toContain("Against: leek soup is dull.");
}, SLOW);

test("[CO35] when the person says stop, nothing new starts and running seats are asked to end; the answers already in stay", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({
    cases: [{ when: "Argue for it.", steps: [{ text: "For: leek." }] }, { when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }],
    steps: [start()],
  });
  h.discord.say(recipes.place, "111", "Ask a council of three");
  expect(await until(h, async () => (await h.sql`select 1 from council_answers`).length === 1 && (await seats(h)).filter((w) => w.state === "working").length === 2, 120)).toBe(true);
  const ctx = await ownTurn(h, recipes.id, mara.id, "stop the council");
  const inspected = await tool(ctx, "hub_council", { action: "inspect" });
  expect(inspected.text).toContain("1 of 3 answered");
  const stopped = await tool(ctx, "hub_council", { action: "stop" });
  expect(stopped).toEqual({ text: "Council \"Which soup for Friday?\" is stopped: nothing new starts, running seats are asked to end, and the answers already in are kept.", refused: false });
  expect(await until(h, async () => (await seats(h)).every((w) => w.state !== "working"), 60)).toBe(true);
  const [k] = await councils(h);
  expect(k.state).toBe("stopped");
  expect(k.stop_by).toBe("person");
  expect((await seats(h)).map((w) => w.state).sort()).toEqual(["done", "stopped", "stopped"]);
  expect((await h.sql`select text from council_answers`).map((r: any) => r.text)).toEqual(["For: leek."]);
  // Nothing new starts: no news, no other seat run.
  await h.run(3);
  expect((await h.sql`select 1 from messages where kind = 'council'`).length).toBe(0);
  expect(seatCalls(h).length).toBe(3);
  expect(await tool(ctx, "hub_council", { action: "stop" })).toEqual({ text: "Council \"Which soup for Friday?\" has ended already.", refused: true });
  // A late decision to run a seat again, made before the stop and acted on after it, runs nothing (CO33).
  const late = (await seats(h)).find((w) => w.state === "stopped")!;
  await again(h.sql, late, late.task, 1, 2);
  expect((await h.sql`select state from workers where id = ${late.id}`)[0].state).toBe("stopped");
  // And a seat left waiting after the stop never starts: a seat runs only while its council does.
  await h.sql`update workers set state = 'waiting', stop_by = null, ended_at = null where id = ${late.id}`;
  await until(h, () => false, 5);
  expect(seatCalls(h).length).toBe(3);
  expect((await h.sql`select state from workers where id = ${late.id}`)[0].state).toBe("waiting");
}, SLOW);

test("[CO04] any chat runs a council, General included", async () => {
  const { h, mara } = await household();
  const general = mara.discord!;
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Pea soup." }] }, { when: NEWS, steps: [{ text: "Pea soup, says the council." }] }], steps: [start()] });
  h.discord.say(general.place, "111", "Council of three: which soup?");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done" && read(h, general.place).includes("Pea soup, says the council."), 150)).toBe(true);
  expect(Number((await councils(h))[0].chat)).toBe(Number(general.id));
  expect(status(h, general.place).length).toBe(1);
}, SLOW);

test("[CO41] a council works the same in a Telegram chat: a status message appears, and one answer comes at the end", async () => {
  const { h, mara } = await household({ telegram: true });
  const chat = mara.telegram!;
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Onion soup." }] }, { when: NEWS, steps: [{ text: "Onion soup it is." }] }], steps: [start()] });
  h.telegram.say(501, 501, "Ask a council which soup");
  const sent = () => h.telegram.sent.filter((m) => m.chat === "501");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done" && sent().some((m) => m.text === "Onion soup it is."), 150)).toBe(true);
  const shown = sent().filter((m) => m.text.includes("Council:"));
  expect(shown.length).toBe(1);
  expect(await until(h, () => [shown[0]!.text, ...h.telegram.edits.filter((e) => e.message_id === shown[0]!.message_id).map((e) => e.text)].at(-1)!.includes("· done ·"), 30)).toBe(true);
  expect(Number((await councils(h))[0].chat)).toBe(Number(chat.id));
}, SLOW);

const versionOf = (html: string) => html.match(/name="version" value="([^"]+)"/)![1]!;

test("[CO03] a council the chat proposes by itself shows its whole setup; Approve starts it, Withdraw means it never starts", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek it is." }] }], steps: [start({ proposed: true, brief: "Six people.", debate: true })] });
  h.discord.say(recipes.place, "111", "What soup should I make?");
  const q = await press(h, "council", "✅ Approve");
  expect(q.shows).toContain("A council is proposed.\nQuestion: Which soup for Friday?\nContext: Six people.\nParticipants:\nSeat 1 · opus · ");
  expect(q.shows).toContain("Seat 3 · opus · ");
  expect(q.shows).toContain("Debate: on\nPress Approve to start this council. Otherwise it does not start.");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 150)).toBe(true);
  // Whoever pressed Approve asked for it.
  expect(Number((await councils(h))[0].asker)).toBe(mara.id);
  // Another one, withdrawn: it never starts.
  h.script({ steps: [{ call: { server: "hub", tool: "hub_council", arguments: { action: "start", question: "Which bread?", proposed: true } } }] });
  h.discord.say(recipes.place, "111", "And bread?");
  await press(h, "council", "❌ Withdraw");
  await h.run(3);
  expect((await councils(h)).length).toBe(1);
  expect((await h.sql`select state from questions where kind = 'council' order by id`).map((r: any) => r.state)).toEqual(["approved", "withdrawn"]);
  // Approved once its setup changed, here Most seats lowered below its seats: nothing starts, nor any substitute (CO06 AP19).
  h.script({ steps: [{ call: { server: "hub", tool: "hub_council", arguments: { action: "start", question: "Which salad?", proposed: true } } }] });
  h.discord.say(recipes.place, "111", "And salad?");
  expect(await until(h, async () => !!(await h.sql`select 1 from questions where kind = 'council' and state = 'open' and platform_id is not null`).length, 60)).toBe(true);
  setting(h, { mostSeats: 2 });
  await press(h, "council", "✅ Approve");
  await h.run(3);
  expect((await councils(h)).length).toBe(1);
  expect((await h.sql`select state from questions where kind = 'council' order by id`).map((r: any) => r.state)).toEqual(["approved", "withdrawn", "stale"]);
}, SLOW);

test("[CO05] the chat names seats in plain words: any mix of setups, models and machines, each with an angle", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS_SONNET, CODEX] });
  const attic = await otherMachine(h, "attic");
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await attic.run(2);
  h.script({ cases: [{ when: SEAT, steps: [{ text: "ran" }] }, { when: NEWS, steps: [{ text: "done" }] }],
    steps: [start({ seats: [{ setup: "codex", machine: "attic", angle: "Argue for it." }, { model: "sonnet", angle: "Argue against it." }] })] });
  h.discord.say(recipes.place, "111", "A council: one on Codex on the attic, one on Sonnet");
  for (let i = 0; i < 150 && (await councils(h))[0]?.state !== "done"; i++) { await attic.run(1); await Bun.sleep(10); }
  const [one, two] = await seats(h);
  expect({ preset: one.preset, model: one.model, machine: one.machine, angle: one.angle }).toEqual({ preset: presetId(CODEX), model: "gpt-5.5", machine: "attic", angle: "Argue for it." });
  expect({ preset: two.preset, model: two.model, machine: two.machine, angle: two.angle }).toEqual({ preset: presetId(OPUS_SONNET), model: "sonnet", machine: h.t.machine, angle: "Argue against it." });
  expect(seatCalls(h).map((c) => c.engine).sort()).toEqual(["claude-code", "codex"]);
  expect((await councils(h))[0].state).toBe("done");
}, SLOW);

test("[CO06][CO11] a seat that cannot run refuses the start in plain words with what would work, nothing swapped; a council has at most Most seats", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS, CODEX] });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  const ctx = await ownTurn(h, recipes.id, mara.id);
  const setup = await tool(ctx, "hub_council", { action: "start", question: "Q", seats: [{}, { setup: "gemini" }] });
  expect(setup.refused).toBe(true);
  expect(setup.text).toContain("No council started: seat 2: ");
  expect(setup.text).toContain("Claude Code opus");
  expect(setup.text).toContain("Codex gpt-5.5");
  const machine = await tool(ctx, "hub_council", { action: "start", question: "Q", seats: [{ machine: "garage" }] });
  expect(machine).toEqual({ text: `No council started: seat 1: there is no machine called garage in the household. These machines can run a worker: ${h.t.machine}`, refused: true });
  const model = await tool(ctx, "hub_council", { action: "start", question: "Q", seats: [{ model: "haiku" }] });
  expect(model.refused).toBe(true);
  expect(model.text).toContain("haiku");
  // Most seats: 12 by default, a setting.
  const thirteen = await tool(ctx, "hub_council", { action: "start", question: "Q", seats: Array.from({ length: 13 }, () => ({})) });
  expect(thirteen).toEqual({ text: "No council started: a council has at most 12 seats, and 13 were asked for", refused: true });
  setting(h, { mostSeats: 2 });
  expect((await tool(ctx, "hub_council", { action: "start", question: "Q", seats: [{}, {}, {}] })).text).toBe("No council started: a council has at most 2 seats, and 3 were asked for");
  expect(await councils(h)).toEqual([]);
  expect(await seats(h)).toEqual([]);
  expect((await tool(ctx, "hub_council", { action: "start", question: "Q", seats: [{}, {}] })).refused).toBe(false);
}, SLOW);

test("[CO01] each seat is a link of the chain its council's turn is in, counted as a worker is: a council the chain has no room for does not start", async () => {
  const { h, mara } = await household();
  setting(h, { chainLimit: 3 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  const ctx = await ownTurn(h, recipes.id, mara.id);
  const [m] = await h.sql`select id from messages where chat = ${recipes.id} order by id desc limit 1`;
  expect(await tool(ctx, "hub_council", { action: "start", question: "Q", seats: [{}, {}, {}, {}] }))
    .toEqual({ text: "No council started: this chain of agent messages and workers holds 0 already, and a chain is cut there however wide it spreads", refused: true });
  expect(await councils(h)).toEqual([]);
  expect((await tool(ctx, "hub_council", { action: "start", question: "Q", seats: [{}, {}, {}] })).refused).toBe(false);
  expect((await h.sql`select links from message_chains where chain = ${m.id}`)[0].links).toBe(3);
}, SLOW);

test("[CO23] the status message fits one post of its platform: the progress, every seat's line and the cost are shown, the seats' names and setups and the question cut to the room left", async () => {
  const { h, mara } = await household({ preset: { ...OPUS, description: `Claude Code opus, ${"tuned for long and careful kitchen planning, ".repeat(6)}` } });
  const recipes = await h.chat(mara.id, "discord", "Recipes for the whole family on Fridays");
  h.script({ cases: [{ when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await h.run(1);
  const long = `Which soup for Friday, ${"with leeks and peas and a long list of what the family likes, ".repeat(60)}?`;
  await asked(h, recipes.id, mara.id, { question: long, seats: Array.from({ length: 12 }, () => ({})) });
  expect(await until(h, () => status(h, recipes.place).length === 1, 30)).toBe(true);
  const shown = status(h, recipes.place)[0]!.content;
  expect(shown.length).toBeLessThanOrEqual(2000);
  expect(shown).toContain("round 1 · question v1 · ");
  expect(shown).toContain("of 12 answered");
  expect(shown.split("\n").filter((x) => x.startsWith("• ")).length).toBe(12);
  for (const w of await seats(h)) expect(shown).toContain(`• ${w.name}, Claude Code opus, tuned`);
  expect(shown).toContain("Cost so far: ");
  expect(shown.split("\n")[0]!.endsWith("...")).toBe(true);
  // On a post that cannot hold every seat's line even with its name cut, the lines that fit and the cost.
  const small = await statusOf(h.sql, (await councils(h))[0], readSettings(h.t.home.settings).agents, h.t.clock.now(), 300);
  expect(small.length).toBeLessThanOrEqual(300);
  expect(small.split("\n")[1]).toContain("of 12 answered");
  expect(small.split("\n").at(-1)).toStartWith("Cost so far: ");
}, SLOW);

test("[CO07] with no seats named the person's default council sits; without one, Default seats of their own default setup, each with its own angle; never another person's; with no default anywhere nothing starts", async () => {
  const { h, mara } = await household();
  const rui = await h.person("Rui Costa", { discord: "222" });
  setting(h, { presets: [OPUS, CODEX], household: null, people: { [String(mara.id)]: { preset: presetId(OPUS) }, [String(rui.id)]: { preset: presetId(CODEX) } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  const ctx = await ownTurn(h, recipes.id, mara.id);
  expect((await tool(ctx, "hub_council", { action: "start", question: "Q" })).refused).toBe(false);
  const three = await seats(h);
  expect(three.map((w) => w.preset)).toEqual([presetId(OPUS), presetId(OPUS), presetId(OPUS)]);
  expect(three.map((w) => w.angle)).toEqual(["Argue for it.", "Argue against it.", "Look for what the others would miss."]);
  await tool(ctx, "hub_council", { action: "stop" });
  // Their Default seats, set on the Board, and then their default council.
  const b = await testBoard(h.t);
  let page = await b.get("/settings");
  expect((await b.post("/presets/councils", { version: versionOf(page.html), person: String(mara.id), council: "", councils: "", seats: "2" })).text).toContain("Councils saved.");
  await tool(ctx, "hub_council", { action: "start", question: "Q2" });
  expect((await seats(h)).slice(3).map((w) => w.preset)).toEqual([presetId(OPUS), presetId(OPUS)]);
  await tool(ctx, "hub_council", { action: "stop" });
  page = await b.get("/settings");
  await b.post("/presets/councils", { version: versionOf(page.html), person: String(mara.id), council: "Codex gpt-5.5 | | Argue for it.\nClaude Code opus | | Argue against it.", councils: "", seats: "" });
  expect((await b.get("/settings")).html).toContain("Codex gpt-5.5 | | Argue for it.");
  await tool(ctx, "hub_council", { action: "start", question: "Q3" });
  expect((await seats(h)).slice(5).map((w) => [w.preset, w.angle])).toEqual([[presetId(CODEX), "Argue for it."], [presetId(OPUS), "Argue against it."]]);
  await tool(ctx, "hub_council", { action: "stop" });
  // Rui has no council of his own: his own default sits, never Mara's.
  const ruiChat = await h.chat(rui.id, "discord", "Garden");
  const theirs = await ownTurn(h, ruiChat.id, rui.id);
  await tool(theirs, "hub_council", { action: "start", question: "Q4" });
  expect((await seats(h)).slice(7).map((w) => w.preset)).toEqual([presetId(CODEX), presetId(CODEX), presetId(CODEX)]);
  // Rui asks in Mara's chat: the council is his, on his own default, never Mara's council or setup.
  const inMaras = await tool(await ownTurn(h, recipes.id, rui.id, "a council please"), "hub_council", { action: "start", question: "Q4b" });
  expect(inMaras.refused).toBe(false);
  expect((await seats(h)).slice(10).map((w) => w.preset)).toEqual([presetId(CODEX), presetId(CODEX), presetId(CODEX)]);
  const [ruis] = await h.sql`select * from councils where chat = ${recipes.id} order by id desc limit 1`;
  expect(Number(ruis.asker)).toBe(rui.id);
  // Its news runs with none of Mara's own tool logins: the turn continues Rui's request (X43).
  const [news] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at, council) values (${recipes.id}, 'council-news-q4b', 'council', 'Seat answers', ${h.t.clock.now()}, ${ruis.id}) returning id`;
  await h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${news.id}, ${recipes.id}, 'elsewhere', ${h.t.clock.now()}, ${{ engine: "claude-code" }}, 'test', 'test', 'news-turn')`;
  const turn = await turnIn(h.sql, recipes.id, "news-turn");
  expect({ message: turn.message, asker: turn.asker }).toEqual({ message: Number(news.id), asker: null });
  expect([ownsTurn(mara.id, turn), ownsTurn(rui.id, turn)]).toEqual([false, true]);
  // No default anywhere: nothing starts, and the chat is told.
  const sam = await h.person("Sam Berg", { discord: "333" });
  const samChat = await h.chat(sam.id, "discord", "Sheds");
  const none = await tool(await ownTurn(h, samChat.id, sam.id), "hub_council", { action: "start", question: "Q5" });
  expect(none).toEqual({ text: "No council started: no default agent setup and no default council are set for Sam Berg", refused: true });
}, SLOW);

test("[CO09] a person asks for a named council by its name", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS, CODEX] });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  const b = await testBoard(h.t);
  const page = await b.get("/settings");
  await b.post("/presets/councils", { version: versionOf(page.html), person: String(mara.id), council: "", councils: "money: Codex gpt-5.5 | | Count the cost.; Claude Code opus", seats: "" });
  const ctx = await ownTurn(h, recipes.id, mara.id, "ask the money council");
  const asked = await tool(ctx, "hub_council", { action: "start", question: "Buy a new oven?", council: "Money" });
  expect(asked.text).toContain("Council \"money\" starts with 2 seats");
  expect((await seats(h)).map((w) => [w.preset, w.angle])).toEqual([[presetId(CODEX), "Count the cost."], [presetId(OPUS), null]]);
  expect((await councils(h))[0].label).toBe("money");
  await tool(ctx, "hub_council", { action: "stop" });
  expect(await tool(ctx, "hub_council", { action: "start", question: "Q", council: "garden" })).toEqual({ text: "No council started: Mara Lind has no council called garden. Their councils: money", refused: true });
}, SLOW);

const cont = (args: Record<string, unknown>) => ({ call: { server: "hub", tool: "hub_council", arguments: { action: "continue", ...args } } });

test("[CO14][CO15][CO42] in a debate each seat reads the other answers word for word in its same conversation; the chat decides how many rounds; after each round the status message shows where the seats agree and what is disputed", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const secondRound = join(h.t.root, "debate-second-round.json");
  h.script({
    cases: [{ when: "[Round 2.", steps: [{ wait: secondRound }] }, { when: SEAT, steps: [{ conversation: true }] },
      { when: "Round 1 is complete", steps: [cont({ agree: "soup on Friday", disputed: "leek or pea", round: true })] },
      { when: "Round 2 is complete", steps: [cont({ agree: "leek soup", disputed: "how much salt", round: true })] },
      { when: "Round 3 is complete", steps: [{ text: "After three rounds: leek soup." }] }],
    steps: [start({ debate: true, seats: [{ angle: "Argue for it." }, { angle: "Argue against it." }] })],
  });
  h.discord.say(recipes.place, "111", "Have a council debate which soup");
  // Status edits are paced: observe this round before the fast fake can replace it with the next one.
  expect(await until(h, () => h.discord.edits.some(e => e.content.includes("Agree: soup on Friday · Still disputed: leek or pea")), 200)).toBe(true);
  writeFileSync(secondRound, JSON.stringify([{ conversation: true }]));
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 200)).toBe(true);
  const [k] = await councils(h);
  expect(k.round).toBe(3);
  expect(k.answer).toBe("After three rounds: leek soup.");
  // Each seat went on in its one conversation: three turns of the same one.
  const answers = await h.sql`select a.text, a.round, w.seat from council_answers a join workers w on w.id = a.seat order by w.seat, a.round` as any[];
  for (const seat of [1, 2]) {
    const mine = answers.filter((a) => a.seat === seat).map((a) => a.text as string);
    expect(mine.map((t) => t.replace(/^conversation \S+: /, ""))).toEqual(["turn 1", "turn 2", "turn 3"]);
    expect(new Set(mine.map((t) => t.split(":")[0])).size).toBe(1);
  }
  // Round 2: each seat read the other's round-1 answer, word for word, and not its own.
  const round2 = seatCalls(h).filter((c) => promptOf(h, c).includes("[Round 2."));
  expect(round2.length).toBe(2);
  const one = answers.find((a) => a.seat === 1 && a.round === 1).text;
  const two = answers.find((a) => a.seat === 2 && a.round === 1).text;
  expect(promptOf(h, round2.find((c) => promptOf(h, c).includes(two))!)).not.toContain(one);
  expect(promptOf(h, round2.find((c) => promptOf(h, c).includes(one))!)).not.toContain(two);
  // The latest agree and dispute lines on the status message (CO42).
  expect(await until(h, () => status(h, recipes.place)[0]?.content.includes("· done ·") ?? false, 30)).toBe(true);
  expect(status(h, recipes.place)[0]!.content).toContain("Agree: leek soup · Still disputed: how much salt");
  expect(h.discord.edits.some((e) => e.content.includes("Agree: soup on Friday · Still disputed: leek or pea"))).toBe(true);
}, SLOW);

test("[CO13] debate is opt-in: with it off the chat cannot run another round; the person's word turns it on later, which the chat's own word cannot", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await h.run(1);
  const ctx = await ownTurn(h, recipes.id, mara.id);
  await tool(ctx, "hub_council", { action: "start", question: "Which soup?" });
  await h.sql`update turn_records set ended = 'answered', decided = 'answered' where owner = 'message' and machine = 'elsewhere'`;
  expect(await until(h, async () => (await councils(h))[0]?.state === "reading" && (await h.sql`select 1 from turn_records r join messages m on m.id = r.message where m.kind = 'council' and r.ended is null`).length > 0, 120)).toBe(true);
  // The chat's own turn on its news is no person's word: it cannot turn debate on, and with debate off no round runs.
  const news = { home: h.t.home, chat: recipes.id, clock: h.t.clock };
  expect(await tool(news, "hub_council", { action: "continue", round: true })).toEqual({ text: "Debate is off: another round needs the person to ask for a debate.", refused: true });
  const personOnly = { text: "Only the person's own request does that: turning debate on, allowing more past the checkpoint, correcting the question, asking a follow-up or stopping the council.", refused: true };
  expect(await tool(news, "hub_council", { action: "continue", debate: true })).toEqual(personOnly);
  expect((await councils(h))[0].debate).toBe(false);
  // Nor can it stop the council: only the person stops it (CO17).
  expect(await tool(news, "hub_council", { action: "stop" })).toEqual(personOnly);
  expect((await councils(h))[0].state).toBe("reading");
  // The person asks for a debate now: it is on, and the chat may run another round.
  const own = await ownTurn(h, recipes.id, mara.id, "let them debate it");
  await tool(own, "hub_council", { action: "continue", debate: true });
  expect((await councils(h))[0].debate).toBe(true);
  expect(await tool(news, "hub_council", { action: "continue", round: true })).toEqual({ text: "Round 2 starts. Its answers come back to this chat as news of its own, and your reply now is not the council's answer.", refused: false });
  expect((await councils(h))[0].round).toBe(2);
}, SLOW);

test("[CO16] at the checkpoint the chat gets one line and says whether another round is worth it; the round in progress finishes, and another waits for the person's OK in words", async () => {
  const { h, mara } = await household();
  setting(h, { checkpoint: 1 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const later = join(h.t.root, "round-2.json");
  h.script({
    cases: [{ when: "[Round 2.", steps: [{ wait: later }] }, { when: "[Round 3.", steps: [{ text: "Round three view." }] }, { when: SEAT, steps: [{ text: "First view." }] },
      { when: "checkpoint has passed", steps: [{ text: "Another round is worth it: they still split on salt." }] },
      { when: "Round 1 is complete", steps: [cont({ agree: "leek", disputed: "salt", round: true })] },
      { when: "Round 2 is complete", steps: [cont({ round: true })] },
      { when: "two more rounds", steps: [cont({ rounds: 2 })] },
      { when: "Round 3 is complete", steps: [{ text: "Leek, lightly salted." }] }],
    steps: [start({ debate: true, seats: [{}, {}] })],
  });
  h.discord.say(recipes.place, "111", "Debate which soup in a council");
  expect(await until(h, async () => (await councils(h))[0]?.round === 2 && (await seats(h)).every((w) => w.state === "working"), 120)).toBe(true);
  // The checkpoint passes while round 2 runs: one line, the chat's view, and nothing is stopped by time.
  expect(await until(h, () => read(h, recipes.place).some((x) => x.includes("the 1-minute checkpoint has passed")), 90)).toBe(true);
  expect(read(h, recipes.place).filter((x) => x.includes("checkpoint has passed")).length).toBe(1);
  expect(read(h, recipes.place)).toContain("Council \"Which soup for Friday?\": the 1-minute checkpoint has passed. The round in progress may finish, but another round waits for your OK. Say how far to go: another interval, or a number of further rounds.");
  expect(await until(h, () => read(h, recipes.place).includes("Another round is worth it: they still split on salt."), 30)).toBe(true);
  expect((await h.sql`select text from messages where kind = 'council' and text like '%checkpoint has passed%'`)[0].text).toContain("Agree: leek · Still disputed: salt");
  expect((await seats(h)).every((w) => w.state === "working")).toBe(true);
  // The round in progress finishes; the chat asks for another, which waits for the person's OK.
  writeFileSync(later, JSON.stringify([{ text: "Second view." }]));
  expect(await until(h, async () => (await councils(h))[0]?.state === "waiting", 90)).toBe(true);
  // It needs the person now: General gets one line, with a link (CO22).
  expect(await until(h, () => read(h, mara.discord!.place).includes(`Council "Which soup for Friday?" needs you: another round waits for your OK. <#${recipes.place}>`), 20)).toBe(true);
  await h.run(5);
  expect((await councils(h))[0].round).toBe(2);
  expect(seatCalls(h).filter((c) => promptOf(h, c).includes("[Round 3.")).length).toBe(0);
  // The person says how far to go, in words: the round that waited starts.
  h.discord.say(recipes.place, "111", "Go on for two more rounds");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const [k] = await councils(h);
  expect(k.round).toBe(3);
  expect(k.rounds_ok).toBe(1);
  expect(k.answer).toBe("Leek, lightly salted.");
}, SLOW);

test("[CO33] a correction lands at the chat's next turn, after the turn it is in: the outdated seat work stops and answers the corrected question in its same conversation; the answers it does not touch are kept", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const busy = join(h.t.root, "busy.json");
  h.script({
    cases: [{ when: "The person corrected the question", steps: [{ text: "Against: Saturday is pea day." }] },
      { when: "Argue against it.", steps: [{ start: "Bash", input: { command: "sleep 600" } }] },
      { when: "Argue for it.", steps: [{ text: "For: leek." }] },
      { when: "What time", steps: [{ wait: busy }] },
      { when: "Actually", steps: [cont({ question: "Which soup for Saturday?", redo: [2] })] },
      { when: NEWS, steps: [{ text: "Leek, or pea on Saturday." }] }],
    steps: [start({ seats: [{ angle: "Argue for it." }, { angle: "Argue against it." }] })],
  });
  h.discord.say(recipes.place, "111", "A council please");
  expect(await until(h, async () => (await h.sql`select 1 from council_answers`).length === 1 && (await seats(h))[1]?.state === "working", 120)).toBe(true);
  // The chat is in a turn of its own when the correction comes: nothing of it lands until that turn has ended.
  h.discord.say(recipes.place, "111", "What time is it?");
  expect(await until(h, () => h.t.engines.calls().some((c) => promptOf(h, c).includes("What time")), 60)).toBe(true);
  h.discord.say(recipes.place, "111", "Actually it is for Saturday");
  await until(h, () => false, 5);
  expect((await councils(h))[0].revision).toBe(1);
  expect((await seats(h))[1].state).toBe("working");
  expect(h.t.engines.calls().some((c) => promptOf(h, c).includes("Actually"))).toBe(false);
  writeFileSync(busy, JSON.stringify([{ text: "Half past five." }]));
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 150)).toBe(true);
  const [k] = await councils(h);
  expect(k.revision).toBe(2);
  expect(k.question).toBe("Which soup for Saturday?");
  const [pro, con] = await seats(h);
  // The untouched seat ran once; its answer stands for the new version.
  expect(seatCalls(h).filter((c) => promptOf(h, c).includes("Argue for it.")).length).toBe(1);
  expect((await h.sql`select text from council_answers where seat = ${pro.id} and revision = 2`)[0].text).toBe("For: leek.");
  // The touched seat's outdated work stopped, and it answered the corrected question in its same conversation.
  const runs = seatCalls(h).filter((c) => promptOf(h, c).includes("Argue against it."));
  expect(runs.length).toBe(2);
  expect(promptOf(h, runs[1]!)).toContain("Which soup for Saturday?");
  expect(runs[1]!.args).toContain("--resume");
  expect(con.result).toBe("Against: Saturday is pea day.");
  const news = (await h.sql`select text from messages where kind = 'council'`)[0].text;
  expect(news).toContain("For: leek.");
  expect(news).toContain("Against: Saturday is pea day.");
  expect(await until(h, () => status(h, recipes.place)[0]!.content.includes("· done ·"), 30)).toBe(true);
  expect(status(h, recipes.place)[0]!.content).toContain("question v2");
}, SLOW);

test("[CO28] council news reaches the chat one turn at a time, in order with the person's messages: a later message cannot jump ahead", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const at = (s: number) => new Date(h.t.clock.now().getTime() + s * 1000);
  const [k] = await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state) values (${recipes.id}, ${mara.id}, 'Soups', 'Which soup?', ${at(0)}, ${at(600)}, 'reading') returning id`;
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${recipes.id}, 'p1', ${mara.id}, 'person', 'First the bread', ${at(0)})`;
  await h.sql`insert into messages (chat, platform_id, kind, text, received_at, council) values (${recipes.id}, 'council-1-a', 'council', 'Round 1 is complete. Seat answers.', ${at(1)}, ${k.id})`;
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${recipes.id}, 'p2', ${mara.id}, 'person', 'Then the salad', ${at(2)})`;
  h.script({ steps: [{ text: "ok" }] });
  await startLife(h);
  expect(await until(h, async () => (await h.sql`select 1 from messages where chat = ${recipes.id} and answer is not null`).length === 3, 60)).toBe(true);
  const order = h.t.engines.calls().map((c) => promptOf(h, c)).map((p) => (p.includes("First the bread") && !p.includes("Then the salad") ? "bread" : p.includes("Round 1 is complete") ? "news" : p.includes("Then the salad") ? "salad" : "?"));
  expect(order).toEqual(["bread", "news", "salad"]);
}, SLOW);

test("[CO25] the person keeps talking with the chat while its council runs: the chat answers, and the council goes on unchanged", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }, { when: "What time", steps: [{ text: "Half past five." }] }], steps: [start({ debate: true })] });
  h.discord.say(recipes.place, "111", "A council with a debate");
  expect(await until(h, async () => (await seats(h)).filter((w) => w.state === "working").length === 3, 120)).toBe(true);
  const before = status(h, recipes.place)[0]!.content;
  h.discord.say(recipes.place, "111", "What time is it?");
  expect(await until(h, () => read(h, recipes.place).includes("Half past five."), 60)).toBe(true);
  expect(await until(h, () => status(h, recipes.place)[0]!.content !== before, 30)).toBe(true);
  const [k] = await councils(h);
  expect({ state: k.state, round: k.round, revision: k.revision }).toEqual({ state: "running", round: 1, revision: 1 });
  expect((await seats(h)).map((w) => w.state)).toEqual(["working", "working", "working"]);
  expect(seatCalls(h).length).toBe(3);
}, SLOW);

test("[CO30] seat answers stay out of the chat's history and its harvest; the council's answer goes in both", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Secret seat view: chilli." }] }, { when: NEWS, steps: [{ text: "The council's answer: tomato soup." }] }], steps: [start()] });
  h.discord.say(recipes.place, "111", "Council please");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 150)).toBe(true);
  const chat = (await h.sql`select * from chats where id = ${recipes.id}`)[0];
  const s = readSettings(h.t.home.settings).settings;
  const said = (await history({ sql: h.sql, clock: h.t.clock }, chat, Number.MAX_SAFE_INTEGER, "UTC", s, 200_000)).join("\n");
  expect(said).toContain("The council's answer: tomato soup.");
  expect(said).not.toContain("Secret seat view");
  const talk = await talkOf(h.sql, chat);
  expect(talk.some((m) => m.answer === "The council's answer: tomato soup.")).toBe(true);
  expect(JSON.stringify(talk)).not.toContain("Secret seat view");
  // Nor on the Board: its chat log names the news by its council and shows the answer, its slowest answers too.
  const page = await (await testBoard(h.t)).get(`/chats/${recipes.id}`);
  expect(page.text).toContain("Council \"Which soup for Friday?\": Which soup for Friday?");
  expect(page.text).toContain("The council's answer: tomato soup.");
  expect(page.text).not.toContain("Secret seat view");
}, SLOW);

test("[CO30] a harvest covers the talk only up to council news still waiting for its answer, so the council's answer is harvested later", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Noted." }] });
  const m = h.discord.say(recipes.place, "111", "Soup on Friday.");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  // The chat is paused, so the council's news still waits for its answer as the harvest starts.
  await h.sql`update chats set paused = true where id = ${recipes.id}`;
  const at = h.t.clock.now();
  const [k] = await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state) values (${recipes.id}, ${mara.id}, 'Soups', 'Which soup?', ${at}, ${new Date(at.getTime() + 600_000)}, 'reading') returning id`;
  const [news] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at, council) values (${recipes.id}, 'council-news-1', 'council', 'Round 1 is complete.', ${at}, ${k.id}) returning id`;
  await h.sql`update councils set news = ${news.id} where id = ${k.id}`;
  h.script({ steps: [{ text: "Handover: soup on Friday." }] });
  await request(h.sql, { chat: recipes.id, kind: "compact", args: { by: "setting" }, at });
  expect(await until(h, async () => !!(await h.sql`select compacted_at from chats where id = ${recipes.id}`)[0].compacted_at)).toBe(true);
  expect(harvester.runs.length).toBe(1);
  expect(Number((await h.sql`select harvested_to from chats where id = ${recipes.id}`)[0].harvested_to)).toBeLessThan(Number(news.id));
}, SLOW);

test("[AM14] what the chat sends on while it handles news of a council a person asked for is that person's errand, as their own message", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const garden = await h.chat(mara.id, "discord", "Garden");
  const at = h.t.clock.now();
  const [p] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, answer) values (${recipes.id}, 'p1', ${mara.id}, 'person', 'A council please', ${at}, 'Started.') returning id`;
  const [k] = await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state, chain, hop) values (${recipes.id}, ${mara.id}, 'Soups', 'Which soup?', ${at}, ${new Date(at.getTime() + 600_000)}, 'reading', ${p.id}, 1) returning id`;
  const [news] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at, council, chain, hop) values (${recipes.id}, 'council-news-1', 'council', 'Round 1 is complete.', ${at}, ${k.id}, ${p.id}, 1) returning id`;
  await h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${news.id}, ${recipes.id}, 'elsewhere', ${at}, ${{ engine: "claude-code" }}, 'test', 'test', 'news')`;
  expect((await tool({ home: h.t.home, chat: recipes.id, clock: h.t.clock, folder: join(h.t.work, "news") }, "hub_message", { action: "send", target: "Garden", text: "Is the leek ready?" })).refused).toBe(false);
  expect((await h.sql`select kind from messages where chat = ${garden.id}`).map((r: any) => r.kind)).toEqual(["errand"]);
}, SLOW);

const KEYED: Preset = { engine: "opencode", model: "qwen/qwen3-coder", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };
const NOON = new Date("2026-11-30T12:00:00Z");
/** A turn the test's tool call stood for is over, so the chat's own turns run again. */
const over = async (h: ChatHome) => { await h.sql`update turn_records set ended = 'answered', decided = 'answered' where machine = 'elsewhere' and ended is null`; };
/** Starts a council as the person's own request would, through the tool, and lets the chat go on. */
async function asked(h: ChatHome, chat: number, person: number, args: Record<string, unknown> = {}): Promise<{ text: string; refused: boolean }> {
  const r = await tool(await ownTurn(h, chat, person), "hub_council", { action: "start", question: "Which soup for Friday?", ...args });
  await over(h);
  return r;
}
const openQuestion = async (h: ChatHome, kind: string) => (await h.sql`select * from questions where kind = ${kind} and state = 'open' and platform_id is not null order by id desc limit 1`)[0];

test("[CO19][EN25] a seat whose effort its engine refused is named with the engine's refusal, never as interrupted", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: "Argue against it.", steps: [{ fail: "unsupported effort high" }] }, { when: SEAT, steps: [{ text: "For: leek." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{ angle: "Argue for it." }, { angle: "Argue against it." }] });
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
  const [, con] = await seats(h);
  const q = await openQuestion(h, "council-seat");
  expect(q.shows).toContain(`${con.name}: its engine does not take the effort high for model opus.`);
  expect(q.shows).not.toContain("interrupted");
}, SLOW);

test("[CO19][EN25] later council seats report the recorded engine effort refusal", async () => {
  const { h, mara } = await household();
  h.script({ steps: [{ fail: "unsupported effort high" }] });
  const first = await h.chat(mara.id, "discord", "Recipes");
  await asked(h, first.id, mara.id, { seats: [{}, {}] });
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
  const second = await h.chat(mara.id, "discord", "Shopping");
  const before = h.t.engines.calls().length;
  expect((await asked(h, second.id, mara.id, { seats: [{}, {}] })).refused).toBe(false);
  expect(await until(h, async () => Number((await openQuestion(h, "council-seat"))?.chat) === Number(second.id), 120)).toBe(true);
  const q = await openQuestion(h, "council-seat");
  for (const w of (await seats(h)).filter(w => Number(w.chat) === Number(second.id))) {
    expect(q.shows).toContain(`${w.name}: its engine does not take the effort high for model opus.`);
  }
  expect(h.t.engines.calls()).toHaveLength(before);
}, SLOW);

test("[CO19][EN25] a resumed council seat reports an effort refused while reopening its conversation", async () => {
  const { h, mara } = await household();
  const high = { ...KEYED, effort: "high" };
  setting(h, { presets: [OPUS, high] });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ efforts: ["default", "high"], cases: [{ when: SEAT, steps: [{ text: "Leek soup." }] }, { when: NEWS, steps: [{ text: "Leek it is." }] }] });
  await asked(h, recipes.id, mara.id, { seats: [{ setup: presetId(high) }, { setup: presetId(high) }] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 150)).toBe(true);
  const original = (await seats(h)).map(w => w.session);
  expect(original.every(Boolean)).toBe(true);
  h.script({ efforts: ["default"], steps: [{ text: "Never asked." }] });
  expect((await tool(await ownTurn(h, recipes.id, mara.id), "hub_council", { action: "continue", question: "And with bread?" })).refused).toBe(false);
  await over(h);
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
  const q = await openQuestion(h, "council-seat");
  for (const w of await seats(h)) expect(q.shows).toContain(`${w.name}: its engine does not take the effort high for model ${high.model}.`);
  expect((await seats(h)).map(w => w.session)).toEqual(original);
  expect(await h.sql`select 1 from turns where ended = 'not-started' and reason = ${`its engine does not take the effort high for model ${high.model}`}`).not.toHaveLength(0);
}, SLOW);

test("[CO19][CO20][CO22] a seat that fails stops nothing else: the council waits for the person with one line naming who and why and a button per choice, every answer is kept, nothing reruns, and General gets one line with a link", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: "Argue against it.", steps: [{ fail: "boom" }] }, { when: SEAT, steps: [{ text: "For: leek." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{ angle: "Argue for it." }, { angle: "Argue against it." }, { angle: "Argue for it." }] });
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
  const [one, con, three] = await seats(h);
  const q = await openQuestion(h, "council-seat");
  expect(q.shows).toBe(`Council "Which soup for Friday?": no answer from ${con.name}. ${con.name}: its attempt was interrupted after it started. The other participants keep working. Nothing is rerun, replaced or left out without your word.`);
  expect(questionPost(h, q.platform_id).buttons.map((b) => b.label)).toEqual(["Wait", "Retry", "Replace", "Use the answers in", "Stop the council"]);
  // The others answered and their answers are kept; the failed one is not rerun, and nothing moves on without the person.
  await h.run(5);
  expect([one.state, three.state]).toEqual(["done", "done"]);
  expect((await h.sql`select count(*)::int as n from council_answers`)[0].n).toBe(2);
  expect(seatCalls(h).filter((c) => promptOf(h, c).includes("Argue against it.")).length).toBe(1);
  expect((await councils(h))[0].state).toBe("running");
  expect((await h.sql`select 1 from messages where kind = 'council'`).length).toBe(0);
  expect(await until(h, () => status(h, recipes.place)[0]?.content.includes("waiting for your choice") ?? false, 20)).toBe(true);
  // General: one line, with a link to the chat.
  expect(await until(h, () => read(h, mara.discord!.place).some((x) => x.startsWith("Council \"Which soup for Friday?\" needs you")), 20)).toBe(true);
  expect(read(h, mara.discord!.place).filter((x) => x.includes("needs you"))).toEqual([`Council "Which soup for Friday?" needs you: no answer from ${con.name}. <#${recipes.place}>`]);
  expect((await h.sql`select count(*)::int as n from questions where kind = 'council-seat'`)[0].n).toBe(1);
  // Wait: the council goes on waiting for the person and the choices stay, asked again as they were; nothing reruns,
  // and General is not told again (CO21 X35).
  await press(h, "council-seat", "Wait");
  expect(await until(h, async () => (await h.sql`select count(*)::int as n from questions where kind = 'council-seat'`)[0].n === 2 && !!(await openQuestion(h, "council-seat")), 20)).toBe(true);
  const kept = await openQuestion(h, "council-seat");
  expect(kept.shows).toBe(q.shows);
  expect(questionPost(h, kept.platform_id).buttons.map((b) => b.label)).toEqual(["Wait", "Retry", "Replace", "Use the answers in", "Stop the council"]);
  await h.run(3);
  expect(read(h, mara.discord!.place).filter((x) => x.includes("needs you")).length).toBe(1);
  expect(seatCalls(h).filter((c) => promptOf(h, c).includes("Argue against it.")).length).toBe(1);
}, SLOW);

test("[CO20] a seat whose login is refused is not let through again by itself: it has no answer, and the person chooses what follows", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ refuse: { claude: "authentication_failed" } }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 60)).toBe(true);
  const [w] = await seats(h);
  expect(w.state).toBe("failed");
  expect((await openQuestion(h, "council-seat")).shows).toBe(`Council "Which soup for Friday?": no answer from ${w.name}. ${w.name}: its job was refused before it ran. The other participants keep working. Nothing is rerun, replaced or left out without your word.`);
  // Retried while its login waits for its own retry: the gate holds it, and it has no answer again at once, with its
  // choices, rather than waiting to be let through by itself.
  await press(h, "council-seat", "Retry");
  expect(await until(h, async () => (await h.sql`select count(*)::int as n from questions where kind = 'council-seat'`)[0].n === 2 && !!(await openQuestion(h, "council-seat")), 30)).toBe(true);
  expect((await seats(h))[0].state).toBe("failed");
  expect(seatCalls(h).length).toBe(1);
  // The login's retry comes and goes: the seat is not tried again without the person's word.
  h.t.clock.advance(3 * 3_600_000);
  await h.run(5);
  expect(seatCalls(h).length).toBe(1);
  expect((await seats(h))[0].state).toBe("failed");
}, SLOW);

test("[CO21] the person chooses with a button: retry runs the same seat in its same conversation, replace sits a fresh one, use the answers in goes on without it, stop ends the council", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const failing: Script = { cases: [{ when: "Argue against it.", steps: [{ fail: "boom" }] }, { when: SEAT, steps: [{ text: "For: leek." }] }, { when: NEWS, steps: [{ text: "Answered." }] }] };
  const working: Script = { cases: [{ when: SEAT, steps: [{ conversation: true }] }, { when: NEWS, steps: [{ text: "Answered." }] }] };
  const two = { seats: [{ angle: "Argue for it." }, { angle: "Argue against it." }] };
  await h.run(1);
  const chosen = async (label: string) => {
    expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
    h.script(working);
    await press(h, "council-seat", label);
  };
  // Retry: the same seat, in its same conversation.
  h.script(failing);
  await asked(h, recipes.id, mara.id, two);
  await chosen("Retry");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const retried = seatCalls(h).filter((c) => promptOf(h, c).includes("Argue against it."));
  expect(retried.length).toBe(2);
  expect(retried[1]!.args).toContain("--resume");
  expect((await seats(h))[1].result).toMatch(/: turn 2$/);
  // Replace: a fresh seat on the same setup and angle, in a fresh conversation; the old one is left out.
  h.script(failing);
  await asked(h, recipes.id, mara.id, two);
  await chosen("Replace");
  expect(await until(h, async () => (await councils(h))[1]?.state === "done", 120)).toBe(true);
  const second = (await seats(h)).slice(2);
  expect(second.length).toBe(3);
  expect([second[1].left_out, second[2].left_out]).toEqual([true, false]);
  expect([second[2].preset, second[2].angle, second[2].seat]).toEqual([second[1].preset, "Argue against it.", 2]);
  expect(second[2].result).toMatch(/: turn 1$/);
  // Use the answers in: the council goes on with the answers already in.
  h.script(failing);
  await asked(h, recipes.id, mara.id, two);
  await chosen("Use the answers in");
  expect(await until(h, async () => (await councils(h))[2]?.state === "done", 120)).toBe(true);
  const news = (await h.sql`select text from messages where kind = 'council' and council = ${(await councils(h))[2].id}`)[0].text;
  expect(news).toContain("For: leek.");
  expect(news.match(/\[recipes-/g)!.length).toBe(1);
  // Stop: the council ends as the person's stop.
  h.script(failing);
  await asked(h, recipes.id, mara.id, two);
  await chosen("Stop the council");
  expect(await until(h, async () => (await councils(h))[3]?.state === "stopped", 30)).toBe(true);
  expect((await councils(h))[3].stop_by).toBe("person");
}, SLOW);

test("[CO20][CO21] a seat whose answer was written down before its run was cut off keeps it, and its conversation, through recovery: nothing reruns", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The store refuses to record a seat's turn, so its run throws once its engine has answered: its record is recovery's.
  await asOwner(h, `create function no_seat_turn() returns trigger language plpgsql as $$ begin raise exception 'no seat turn'; end $$`);
  await asOwner(h, `create trigger no_seat_turn before insert on turns for each row when (new.worker is not null) execute function no_seat_turn()`);
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Saved view: leek." }] }, { when: NEWS, steps: [{ text: "Leek." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const [w] = await seats(h);
  expect({ state: w.state, result: w.result }).toEqual({ state: "done", result: "Saved view: leek." });
  expect((await h.sql`select text from council_answers`).map((r: any) => r.text)).toEqual(["Saved view: leek."]);
  expect(seatCalls(h).length).toBe(1);
  // The conversation its record names is the one it goes on with.
  const [rec] = await h.sql`select session from turn_records where owner = 'worker' order by id desc limit 1`;
  expect(rec.session).not.toBeNull();
  expect(w.session).toBe(rec.session);
}, SLOW);

test("[CO26] with no fallback set a seat waiting for its plan window has not failed: the person may choose wait, use the answers in or stop, and it starts by itself once the window allows it", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${NOON}, ${h.t.clock.now()})`;
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek it is." }] }] });
  await asked(h, recipes.id, mara.id, { seats: [{}, {}] });
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 60)).toBe(true);
  const q = await openQuestion(h, "council-seat");
  const [a, b] = await seats(h);
  expect(q.shows).toBe(`Council "Which soup for Friday?": ${a.name} and ${b.name} waits for its plan window, which is paused for seat work or used up until it resets; nothing has failed. Waiting for your choice. The seat starts by itself once its plan window allows it, and nothing is rerun.`);
  expect(questionPost(h, q.platform_id).buttons.map((x) => x.label)).toEqual(["Wait", "Use the answers in", "Stop the council"]);
  expect((await seats(h)).map((w) => w.state)).toEqual(["waiting", "waiting"]);
  await press(h, "council-seat", "Wait");
  // The window resets: the seats start by themselves, and the council finishes.
  h.t.clock.advance(NOON.getTime() - h.t.clock.now().getTime() + 1000);
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  expect(seatCalls(h).length).toBe(2);
  expect((await h.sql`select count(*)::int as n from questions where kind = 'council-seat'`)[0].n).toBe(1);
}, SLOW);

test("[CO44][CO20] on a used-up plan the seats run on the person's fallback, which counts as their word, with one line in the chat; on another engine a seat starts a fresh conversation holding the answers so far", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara.id)]: { fallback: presetId(KEYED) } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  h.script({ cases: [{ when: SEAT, steps: [{ conversation: true }] }, { when: NEWS, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await asked(h, recipes.id, mara.id, { seats: [{}, {}], debate: true });
  expect(await until(h, async () => (await councils(h))[0]?.state === "reading", 120)).toBe(true);
  const first = await h.sql`select text from council_answers order by id` as any[];
  // The plan is used up now: the next round runs on the fallback, another engine, in fresh conversations.
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${NOON}, ${h.t.clock.now()})`;
  const own = await ownTurn(h, recipes.id, mara.id, "one more round");
  expect((await tool(own, "hub_council", { action: "continue", round: true })).text).toContain("Round 2 starts.");
  expect(await until(h, async () => (await seats(h)).every((w) => w.state === "done" && w.seat_round === 2), 120)).toBe(true);
  const [a, b] = await seats(h);
  expect([a.ran_on, b.ran_on]).toEqual([presetId(KEYED), presetId(KEYED)]);
  const line = `Council "Which soup for Friday?": ${a.name} and ${b.name} run on OpenCode qwen/qwen3-coder, because the plan for Claude is used up.`;
  expect(await until(h, () => read(h, recipes.place).includes(line), 20)).toBe(true);
  expect(read(h, recipes.place).filter((x) => x.includes("run on OpenCode"))).toEqual([line]);
  const round2 = seatCalls(h).filter((c) => c.engine === "opencode");
  expect(round2.length).toBe(2);
  for (const c of round2) {
    expect(c.args).not.toContain("--session");
    expect(promptOf(h, c)).toContain("This is a fresh conversation on another engine");
    for (const r of first) expect(promptOf(h, c)).toContain(r.text);
  }
}, SLOW);

test("[CO17] a seat with no output for the Quiet line, or on one attempt for the Long attempt line, gets one line each in the chat; time alone stops nothing", async () => {
  const { h, mara } = await household();
  setting(h, { quietLine: 1, longAttemptLine: 2 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await seats(h))[0]?.state === "working", 60)).toBe(true);
  const [w] = await seats(h);
  const quiet = `Council "Which soup for Friday?": no output observed from ${w.name} for 1 min. It is still running and nothing was stopped. Say stop if you want the council ended.`;
  const long = `Council "Which soup for Friday?": ${w.name} has been on its current attempt for 2 min. It is still running and nothing was stopped or rerun. Say stop if you want the council ended.`;
  expect(await until(h, () => read(h, recipes.place).includes(long), 200)).toBe(true);
  await until(h, () => false, 60);
  expect(read(h, recipes.place).filter((x) => x === quiet || x === long)).toEqual([quiet, long]);
  expect((await seats(h))[0].state).toBe("working");
  expect((await councils(h))[0].state).toBe("running");
}, SLOW);

test("[CO43] the status message shows the cost so far: at API prices on a plan, in dollars on a key, and no price recorded when none is known, never 0", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS, KEYED] });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  h.script({ cost: 0.25, cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek." }] }] });
  const costOf = async (n: number) => {
    expect(await until(h, async () => (await councils(h))[n]?.state === "done", 120)).toBe(true);
    await until(h, () => status(h, recipes.place)[n]?.content.includes("· done ·") ?? false, 30);
    return status(h, recipes.place)[n]!.content.split("\n").at(-1);
  };
  await asked(h, recipes.id, mara.id, { seats: [{}, {}] });
  expect(await costOf(0)).toBe("Cost so far: 0.50 dollars at API prices");
  await asked(h, recipes.id, mara.id, { seats: [{ setup: "qwen" }] });
  expect(await costOf(1)).toBe("Cost so far: no price recorded");
  setting(h, { prices: [{ model: "qwen/qwen3-coder", input: 1000, output: 1000, from: "2026-01-01" }] });
  await asked(h, recipes.id, mara.id, { seats: [{ setup: "qwen" }] });
  // Cached tokens have a separate real price (LG22); missing that price is still unknown cost.
  expect(await costOf(2)).toBe("Cost so far: no price recorded");
  setting(h, { prices: [{ model: "qwen/qwen3-coder", input: 1000, cached: 500, output: 1000, from: "2026-01-01" }] });
  await asked(h, recipes.id, mara.id, { seats: [{ setup: "qwen" }] });
  expect(await costOf(3)).toBe("Cost so far: 0.02 dollars");
  const [priced] = await h.sql`select cost::float8 as cost from turns where worker is not null order by id desc limit 1`;
  expect(priced.cost).toBe(0.016);
}, SLOW);

test("[CO27] while a council runs its chat's machine keeps one shared slot free for the chat, so the chat still answers", async () => {
  const { h, mara } = await household();
  setting(h, { machines: { [h.t.machine]: { maxWorking: 3 } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }, { when: "Still there?", steps: [{ text: "Yes, I am here." }] },
    { when: "Hello garden", steps: [{ text: "Garden here." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}, {}, {}] });
  expect(await until(h, async () => (await seats(h)).filter((w) => w.state === "working").length === 2, 60)).toBe(true);
  await until(h, () => false, 5);
  expect((await seats(h)).map((w) => w.state).sort()).toEqual(["waiting", "working", "working"]);
  // No other work takes the slot kept for the chat: another chat's worker waits too.
  const garden = await h.chat(mara.id, "discord", "Garden");
  expect((await tool(await ownTurn(h, garden.id, mara.id), "hub_worker", { action: "start", task: "Water the beans" })).refused).toBe(false);
  await over(h);
  await until(h, () => false, 5);
  expect((await h.sql`select state from workers where council is null`).map((w: any) => w.state)).toEqual(["waiting"]);
  // A person's message of another chat, older than the council chat's, waits too: it cannot take the slot kept for
  // that chat, so it does not keep that chat's own message from it, and no other slot is free for it after.
  h.discord.say(garden.place, "111", "Hello garden");
  await until(h, () => false, 5);
  h.discord.say(recipes.place, "111", "Still there?");
  expect(await until(h, () => read(h, recipes.place).includes("Yes, I am here."), 60)).toBe(true);
  await until(h, () => false, 3);
  expect(read(h, garden.place)).not.toContain("Garden here.");
}, SLOW);

test("[CO31] a follow-up while the seats are kept goes to the same seats, in their same conversations, and a new checkpoint period starts; the seats stay while it runs", async () => {
  const { h, mara } = await household();
  setting(h, { checkpoint: 1 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: "Which dessert after it?", steps: [{ start: "Bash", input: { command: "sleep 600" } }] }, { when: SEAT, steps: [{ conversation: true }] },
    { when: "And for dessert", steps: [cont({ question: "Which dessert after it?" })] }, { when: "checkpoint has passed", steps: [{ text: "Let them finish." }] },
    { when: NEWS, steps: [{ text: "Answered." }] }],
    steps: [start({ seats: [{}, {}] })] });
  h.discord.say(recipes.place, "111", "Council on soup");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const first = (await councils(h))[0];
  // The follow-up comes near the end of the seats' keep.
  h.t.clock.advance(23 * 3_600_000 + 59 * 60_000);
  h.discord.say(recipes.place, "111", "And for dessert?");
  expect(await until(h, async () => (await councils(h))[0]?.state === "running" && (await seats(h)).every((w) => w.state === "working"), 120)).toBe(true);
  const [k] = await councils(h);
  expect((await councils(h)).length).toBe(1);
  expect(new Date(k.checkpoint_at).getTime()).toBeGreaterThan(new Date(first.checkpoint_at).getTime() + 30_000);
  // Its checkpoint period is its own: the line names the period, counted from the follow-up.
  h.t.clock.advance(90_000);
  expect(await until(h, () => read(h, recipes.place).some((x) => x.includes("checkpoint has passed")), 30)).toBe(true);
  expect(read(h, recipes.place).filter((x) => x.includes("checkpoint has passed"))).toEqual([`Council "Which soup for Friday?": the 1-minute checkpoint has passed. The round in progress may finish, but another round waits for your OK. Say how far to go: another interval, or a number of further rounds.`]);
  // Past 24 hours from the first answer now, the seats stay while the follow-up runs.
  await until(h, () => false, 3);
  expect((await councils(h))[0].seats_gone_at).toBeNull();
  for (const w of await seats(h)) expect([w.state, w.erased]).toEqual(["working", null]);
  expect((await councils(h))[0].round).toBe(2);
  expect((await seats(h)).length).toBe(2);
  const follow = seatCalls(h).filter((c) => promptOf(h, c).includes("Which dessert after it?"));
  expect(follow.length).toBe(2);
  for (const c of follow) expect(c.args).toContain("--resume");
}, SLOW);

/** Whether this machine's engine homes still hold a conversation: a file named for it, at any depth, as each engine keeps one. */
function kept(h: ChatHome, session: string): boolean {
  const walk = (dir: string): boolean => {
    let names;
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    return names.some((n) => (n.isDirectory() ? walk(join(dir, n.name)) : n.name === `${session}.jsonl` || n.name.endsWith(`-${session}.jsonl`)));
  };
  return walk(h.t.home.engines);
}

test("[CO32] seats stay Seat keep hours after a council completes, for a follow-up; a stopped council's seats go at once, every conversation of theirs; removing them is the Finished helpers permission", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS, CODEX], household: presetId(OPUS), people: { [String(mara.id)]: { fallback: presetId(CODEX) } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek." }] }] });
  await h.run(2);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const session = (await seats(h))[0].session;
  expect(session).not.toBeNull();
  expect(kept(h, session)).toBe(true);
  h.t.clock.advance(23 * 3_600_000);
  await h.run(2);
  expect((await councils(h))[0].seats_gone_at).toBeNull();
  expect((await seats(h))[0].session).toBe(session);
  expect(kept(h, session)).toBe(true);
  h.t.clock.advance(3_600_000);
  expect(await until(h, async () => (await councils(h))[0].seats_gone_at !== null && (await seats(h))[0].erased !== null, 10)).toBe(true);
  expect(kept(h, session)).toBe(false);
  expect((await seats(h))[0].erased).toEqual([]);
  // With Finished helpers off, the Hub keeps them.
  setting(h, { finishedHelpers: "off" });
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[1]?.state === "done", 120)).toBe(true);
  h.t.clock.advance(25 * 3_600_000);
  await h.run(3);
  expect((await councils(h))[1].seats_gone_at).toBeNull();
  expect(kept(h, (await seats(h))[1].session)).toBe(true);
  // A stopped council's seats go at once: each conversation a seat had, the one on its person's fallback engine too.
  setting(h, { finishedHelpers: "on" });
  h.script({ cases: [{ when: SEAT, steps: [{ conversation: true }] }, { when: NEWS, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await asked(h, recipes.id, mara.id, { seats: [{}], debate: true });
  expect(await until(h, async () => (await councils(h))[2]?.state === "reading", 120)).toBe(true);
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 5 * 3_600_000)}, ${h.t.clock.now()})`;
  expect((await tool(await ownTurn(h, recipes.id, mara.id, "one more round"), "hub_council", { action: "continue", round: true })).text).toContain("Round 2 starts.");
  await over(h);
  expect(await until(h, async () => (await seats(h))[2]?.state === "done" && (await seats(h))[2].seat_round === 2, 120)).toBe(true);
  const w = (await seats(h))[2];
  const had = await h.sql`select distinct engine, session from turns where worker = ${w.id} order by engine` as any[];
  expect(had.map((x) => x.engine)).toEqual(["claude-code", "codex"]);
  for (const x of had) expect(kept(h, x.session)).toBe(true);
  await tool(await ownTurn(h, recipes.id, mara.id, "stop it"), "hub_council", { action: "stop" });
  await over(h);
  expect((await councils(h))[2].seats_gone_at).not.toBeNull();
  expect(await until(h, async () => (await seats(h))[2].erased !== null, 60)).toBe(true);
  for (const x of had) expect(kept(h, x.session)).toBe(false);
}, SLOW);

test("[CO40] a follow-up after the seats were removed: the chat says they expired and offers a fresh council; the person's yes starts it from the saved question and answers", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Saved view: leek." }] }, { when: NEWS, steps: [{ text: "Leek." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}, {}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  h.t.clock.advance(25 * 3_600_000);
  expect(await until(h, async () => (await councils(h))[0].seats_gone_at !== null, 10)).toBe(true);
  const ctx = await ownTurn(h, recipes.id, mara.id, "and with bread?");
  const [m] = await h.sql`select id from messages where chat = ${recipes.id} order by id desc limit 1`;
  expect(await tool(ctx, "hub_council", { action: "continue", question: "And with bread?" })).toEqual({ text: "Its seats have been removed, so a follow-up cannot reach them. The person is offered a fresh council from the saved question and answers.", refused: true });
  await over(h);
  const q = await press(h, "council-fresh", "✅ Approve");
  expect(q.shows).toBe("Council \"Which soup for Friday?\": its seats were removed 24 hours after it completed, so they cannot be asked more. A fresh council can start from its saved question and answers.");
  expect(await until(h, async () => (await councils(h))[1]?.state === "done", 120)).toBe(true);
  const fresh = (await councils(h))[1];
  // It asks the follow-up, beside the saved question and answers.
  expect(fresh.question).toBe("And with bread?");
  expect(Number(fresh.from_council)).toBe(Number((await councils(h))[0].id));
  // On the chain the follow-up's own message started, never the expired council's (AM12).
  expect(Number(fresh.chain)).toBe(Number(m.id));
  expect(Number(fresh.chain)).not.toBe(Number((await councils(h))[0].chain));
  const prompts = seatCalls(h).slice(2).map((c) => promptOf(h, c));
  expect(prompts.length).toBe(2);
  for (const p of prompts) {
    expect(p).toContain("And with bread?");
    expect(p).toContain("This council starts from the saved question and answers of an earlier one");
    expect(p).toContain("Which soup for Friday?");
    expect(p).toContain("Saved view: leek.");
  }
}, SLOW);

test("[CO37] when its chat is archived the council stops as the person's stop and its seats go at once; the Workers page shows them stopped", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}, {}] });
  expect(await until(h, async () => (await seats(h)).every((w) => w.state === "working"), 60)).toBe(true);
  await request(h.sql, { chat: recipes.id, kind: "archive", person: mara.id, from: recipes.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await seats(h)).every((w) => w.state === "stopped"), 90)).toBe(true);
  const [k] = await councils(h);
  expect({ state: k.state, stop_by: k.stop_by }).toEqual({ state: "stopped", stop_by: "archive" });
  expect(k.seats_gone_at).not.toBeNull();
  const page = await (await testBoard(h.t)).get("/workers");
  for (const w of await seats(h)) expect(page.text).toContain(`Seat ${w.seat}, Claude Code opus: stopped`);
}, SLOW);

test("[CO38] Stop on the Board stops a council with no agent, also while its chat's machine is asleep: its running seats end, and the chat gets one line that says so", async () => {
  const { h, mara } = await household();
  const loft = await h.chat(mara.id, "discord", "Loft");
  const attic = await otherMachine(h, "attic");
  await attic.run(2);
  h.script({ cases: [{ when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await asked(h, loft.id, mara.id, { seats: [{ machine: "attic" }, { machine: "attic" }] });
  for (let i = 0; i < 90 && !(await seats(h)).every((w) => w.state === "working"); i++) { await attic.run(1, ["turn"]); await Bun.sleep(10); }
  expect((await seats(h)).map((w) => w.state)).toEqual(["working", "working"]);
  for (let i = 0; i < 90 && seatCalls(h).length < 2; i++) { await attic.run(1, ["turn"]); await Bun.sleep(10); }
  const pids = seatCalls(h).map((c) => c.pid);
  expect(pids.length).toBe(2);
  // The chat's machine is asleep: its runtime is stopped, and only the attic runs.
  await h.stop();
  const b = await testBoard(h.t);
  const [k0] = await councils(h);
  expect((await b.get("/workers")).html).toContain(`/councils/${k0.id}/stop`);
  expect((await b.post(`/councils/${k0.id}/stop`, {})).text).toContain("The council is stopped.");
  const [k] = await councils(h);
  expect({ state: k.state, stop_by: k.stop_by }).toEqual({ state: "stopped", stop_by: "board" });
  // Its running seats are asked to end, and do: their processes are gone and their jobs ended.
  for (let i = 0; i < 90 && !(await seats(h)).every((w) => w.state === "stopped"); i++) { await attic.run(1, ["turn"]); await Bun.sleep(10); }
  expect((await seats(h)).map((w) => w.state)).toEqual(["stopped", "stopped"]);
  for (const w of await seats(h)) expect((await h.sql`select stopped_at from jobs where id = ${w.job}`)[0].stopped_at).not.toBeNull();
  for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  // One line in the chat, a Hub line as its platform shows one, waiting for the chat's machine to post it.
  expect((await h.sql`select text from posts where chat = ${loft.id} and kind = 'councilStoppedBoard'`).map((r: any) => r.text))
    .toEqual(["-# Council \"Which soup for Friday?\" was stopped on the Board. Nothing new starts, and the answers already in are kept."]);
}, SLOW);

test("[CO39] every seat answered and the chat wrote no answer: stuck closing, with Finish from saved answers in the chat and on the Board, which writes the one answer from the saved answers and runs no seat again; the chat's own Carry on cannot write a second", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The chat's turn on the news is cut off after it started changing something: it asks Carry on too.
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Saved: pea." }] }, { when: NEWS, steps: [{ tool: "Bash", input: { command: "make soup" } }, { die: true }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}, {}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "stuck", 120)).toBe(true);
  expect(await until(h, async () => !!(await openQuestion(h, "council-finish")) && !!(await openQuestion(h, "cut-off")), 20)).toBe(true);
  const q = await openQuestion(h, "council-finish");
  expect(q.shows).toBe("The master's turn has ended and the council's result was not recorded. Nothing will be sent again.");
  expect(questionPost(h, q.platform_id).buttons.map((x) => x.label)).toContain("Finish from saved answers");
  const b = await testBoard(h.t);
  const board = await b.get("/");
  expect(board.text).toContain("Recipes: council stuck closing.");
  const id = (await councils(h))[0].id;
  expect(board.html).toContain(`/councils/${id}/finish`);
  expect(await until(h, () => status(h, recipes.place)[0]?.content.includes("without the council's answer") ?? false, 20)).toBe(true);
  // Finish on the Board: the chat writes the one answer from the saved answers it is handed.
  h.script({ cases: [{ when: "Saved: pea.", steps: [{ text: "From the saved answers: pea soup." }] }] });
  expect((await b.post(`/councils/${id}/finish`, {})).text).toContain("The council's answer is being written from its saved answers.");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done" && read(h, recipes.place).includes("From the saved answers: pea soup."), 60)).toBe(true);
  expect((await councils(h))[0].answer).toBe("From the saved answers: pea soup.");
  expect(seatCalls(h).length).toBe(2);
  // The Carry on question about the cut-off turn is stale: it can write no second answer.
  expect((await h.sql`select state from questions where kind = 'cut-off'`).map((r: any) => r.state)).toEqual(["stale"]);
  // The warning goes once code sees it is no longer stuck, and its going is in the Board's history (X06).
  expect(await until(h, async () => !(await h.sql`select 1 from warnings where kind = 'council-stuck'`).length, 20)).toBe(true);
  expect((await h.sql`select 1 from history where what->>'key' = 'historyGone' and what->'slots'->'what'->>'key' = 'councilStuckBoard'`).length).toBe(1);
  expect((await b.get("/")).html).not.toContain(`/councils/${id}/finish`);
}, SLOW);

test("[CO36] the person never starts, stops or removes a seat: seats never show among chats or warnings, and on the Workers page only inside their council", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await seats(h))[0]?.state === "working", 60)).toBe(true);
  const [w] = await seats(h);
  const b = await testBoard(h.t);
  const page = await b.get("/workers");
  expect(page.text).toContain("No worker runs now.");
  expect(page.text).toContain(`Councils Council "Which soup for Friday?", of Recipes: the seats are answering Seat ${w.seat}, Claude Code opus: working Stop`);
  expect(page.html).not.toContain(`/workers/${w.id}`);
  expect((await b.get(`/workers/${w.id}`)).status).toBe(404);
  await b.post(`/workers/${w.id}/stop`, {});
  expect((await seats(h))[0].stop_by).toBeNull();
  await until(h, () => false, 3);
  expect((await seats(h))[0].state).toBe("working");
  expect((await b.get("/chats")).text).not.toContain(w.name);
  expect((await b.get("/")).text).not.toContain(w.name);
  const ctx = await ownTurn(h, recipes.id, mara.id);
  expect(await tool(ctx, "hub_worker", { action: "list" })).toEqual({ text: "This chat has no workers.", refused: false });
  expect((await tool(ctx, "hub_worker", { action: "stop", worker: w.name })).refused).toBe(true);
  expect((await seats(h))[0].state).toBe("working");
}, SLOW);

test("[CO37][CO35] a follow-up that comes after its chat was archived reopens nothing: the archive is the person's stop, and nothing of the council starts again", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  // The follow-up's turn is in flight when the archive commits.
  const ctx = await ownTurn(h, recipes.id, mara.id, "and for dessert?");
  await request(h.sql, { chat: recipes.id, kind: "archive", person: mara.id, from: recipes.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${recipes.id}`)[0].state === "archived", 90)).toBe(true);
  expect((await tool(ctx, "hub_council", { action: "continue", question: "Which dessert?" })).refused).toBe(true);
  await over(h);
  await h.run(3);
  const [k] = await councils(h);
  expect([k.state, k.round, k.question]).toEqual(["done", 1, "Which soup for Friday?"]);
  expect((await seats(h)).map((w) => [w.state, w.seat_round])).toEqual([["done", 1]]);
}, SLOW);

test("[CO31][CO40][CO07] only the person who asked steers a council: another person's follow-up is a fresh council of theirs on the chain their message started, on their own setup, never the old seats; their correction changes nothing", async () => {
  const { h, mara } = await household();
  const rui = await h.person("Rui Costa", { discord: "222" });
  setting(h, { presets: [OPUS, CODEX], household: null, people: { [String(mara.id)]: { preset: presetId(OPUS) }, [String(rui.id)]: { preset: presetId(CODEX) } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: "Which dessert?", steps: [{ start: "Bash", input: { command: "sleep 600" } }] }, { when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const [old] = await seats(h);
  expect(old.preset).toBe(presetId(OPUS));
  // Rui asks a follow-up while Mara's seats are kept: it is his own fresh council, on his own setup, never Mara's.
  const ctx = await ownTurn(h, recipes.id, rui.id, "and which dessert?");
  const [m] = await h.sql`select id from messages where chat = ${recipes.id} order by id desc limit 1`;
  const r = await tool(ctx, "hub_council", { action: "continue", question: "Which dessert?" });
  await over(h);
  expect(r.refused).toBe(false);
  const [first, fresh] = await councils(h);
  expect([first.state, first.round, first.question]).toEqual(["done", 1, "Which soup for Friday?"]);
  expect([Number(fresh.asker), Number(fresh.chain), Number(fresh.from_council), fresh.question]).toEqual([rui.id, Number(m.id), Number(first.id), "Which dessert?"]);
  const mine = (await seats(h)).filter((w) => Number(w.council) === Number(fresh.id));
  expect(mine.length).toBe(3);
  for (const w of mine) expect([Number(w.asker), w.preset]).toEqual([rui.id, presetId(CODEX)]);
  const kept = (await seats(h)).find((w) => Number(w.id) === Number(old.id));
  expect([kept.state, kept.seat_round, kept.session]).toEqual(["done", 1, old.session]);
  expect(await until(h, async () => (await seats(h)).filter((w) => w.state === "working").length === 3, 60)).toBe(true);
  for (const c of seatCalls(h).filter((x) => promptOf(h, x).includes("Which dessert?"))) expect(c.args).not.toContain("--resume");
  // Mara's correction of Rui's council changes nothing.
  const said = await tool(await ownTurn(h, recipes.id, mara.id, "actually cake"), "hub_council", { action: "continue", question: "Which cake?" });
  await over(h);
  expect(said).toEqual({ text: "Council \"Which dessert?\" is steered only by the person who asked for it: someone else's word does not correct its question, turn debate on or allow more past the checkpoint. A follow-up of theirs starts a fresh council of their own.", refused: true });
  expect([(await councils(h))[1].revision, (await councils(h))[1].question]).toEqual([1, "Which dessert?"]);
}, SLOW);

test("[CO22] a council that already waits for the person's OK past the checkpoint tells General once: another wish for a round adds no line", async () => {
  const { h, mara } = await household();
  setting(h, { checkpoint: 1 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "View." }] }, { when: NEWS, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}], debate: true });
  expect(await until(h, async () => (await councils(h))[0]?.state === "reading", 120)).toBe(true);
  h.t.clock.advance(120_000);
  await until(h, () => false, 2);
  const chatTurn = { home: h.t.home, chat: recipes.id, clock: h.t.clock };
  for (let i = 0; i < 3; i++) expect((await tool(chatTurn, "hub_council", { action: "continue", round: true })).text).toContain("waits for the person's OK");
  expect((await councils(h))[0].state).toBe("waiting");
  await until(h, () => false, 5);
  expect(read(h, mara.discord!.place).filter((x) => x.includes("needs you: another round waits for your OK"))).toEqual([`Council "Which soup for Friday?" needs you: another round waits for your OK. <#${recipes.place}>`]);
}, SLOW);

test("[CO35][CO38] a stop settles the council's news not yet read and what would recover or finish it: no synthesis runs after the stop", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const busy = join(h.t.root, "busy.json");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: "What time", steps: [{ wait: busy }] }, { when: NEWS, steps: [{ text: "Synthesis: leek." }] }] });
  await h.run(1);
  h.discord.say(recipes.place, "111", "What time is it?");
  expect(await until(h, () => h.t.engines.calls().some((c) => promptOf(h, c).includes("What time")), 60)).toBe(true);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  // Its news waits behind the chat's busy turn when Stop is pressed on the Board.
  expect(await until(h, async () => (await councils(h))[0]?.state === "reading", 120)).toBe(true);
  const b = await testBoard(h.t);
  await b.post(`/councils/${(await councils(h))[0].id}/stop`, {});
  expect((await councils(h))[0].state).toBe("stopped");
  // Settled with the stop, while the chat's turn still runs: it waits for no slot and no gate.
  expect((await h.sql`select outcome from messages where kind = 'council'`).map((r: any) => r.outcome)).toEqual(["left"]);
  writeFileSync(busy, JSON.stringify([{ text: "Half past five." }]));
  expect(await until(h, () => read(h, recipes.place).includes("Half past five."), 60)).toBe(true);
  await h.run(5);
  expect(h.t.engines.calls().some((c) => promptOf(h, c).includes(NEWS))).toBe(false);
  expect(read(h, recipes.place)).not.toContain("Synthesis: leek.");
  expect((await h.sql`select outcome from messages where kind = 'council'`).map((r: any) => r.outcome)).toEqual(["left"]);
  // One stuck closing: the Carry on of its cut-off turn and its Finish go stale with the stop.
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Saved: pea." }] }, { when: NEWS, steps: [{ tool: "Bash", input: { command: "make soup" } }, { die: true }] }] });
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[1]?.state === "stuck", 120)).toBe(true);
  expect(await until(h, async () => !!(await openQuestion(h, "council-finish")) && !!(await openQuestion(h, "cut-off")), 20)).toBe(true);
  await b.post(`/councils/${(await councils(h))[1].id}/stop`, {});
  expect((await h.sql`select kind, state from questions where kind in ('cut-off', 'council-finish') order by kind`).map((r: any) => [r.kind, r.state])).toEqual([["council-finish", "stale"], ["cut-off", "stale"]]);
}, SLOW);

test("[CO03] an Approve the council's admission refuses is not spent: its question asks again with its buttons, and a later press starts the council", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek it is." }] }] });
  await h.run(1);
  expect((await tool(await ownTurn(h, recipes.id, mara.id), "hub_council", { action: "start", question: "Which soup for Friday?", proposed: true, seats: [{}] })).refused).toBe(false);
  await over(h);
  expect(await until(h, async () => !!(await openQuestion(h, "council")), 30)).toBe(true);
  // Another council starts in the chat as the yes is given, before the yes is acted on.
  await asOwner(h, `create function overtake() returns trigger language plpgsql as $$ begin insert into councils (chat, label, question, started_at, checkpoint_at, checkpoint_said, state)
                    values (new.chat, 'Other', 'Other?', now(), now() + interval '1 day', true, 'waiting'); return new; end $$`);
  await asOwner(h, `create trigger overtake after update on questions for each row when (new.kind = 'council' and new.state = 'approved' and old.state = 'open') execute function overtake()`);
  const q = await press(h, "council", "✅ Approve");
  const now = (await h.sql`select state, done_at, by_person from questions where id = ${q.id}`)[0];
  expect([now.state, now.done_at, now.by_person]).toEqual(["open", null, null]);
  expect((await councils(h)).map((k) => k.label)).toEqual(["Other"]);
  await h.run(3);
  expect(questionPost(h, q.platform_id).buttons.map((x) => x.label)).toContain("✅ Approve");
  // Once the chat is free again, a later press starts it.
  await asOwner(h, `drop trigger overtake on questions`);
  await h.sql`update councils set state = 'stopped' where label = 'Other'`;
  await press(h, "council", "✅ Approve");
  expect(await until(h, async () => (await councils(h))[1]?.state === "done", 120)).toBe(true);
  expect(Number((await councils(h))[1].asker)).toBe(mara.id);
}, SLOW);

test("[CO33] a seat runs the task and revision its start reads: a correction made between its tick and its start runs as corrected, never the old task under the new revision", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The correction lands as the seat's job is made: after the tick read the seat, before its start took it.
  await asOwner(h, `create function correct_seat() returns trigger language plpgsql as $$ begin
                      update councils set question = 'Which soup for Saturday?', revision = 2 where revision = 1;
                      update workers set task = 'Corrected: which soup for Saturday?', seat_revision = 2 where council is not null and state = 'waiting' and seat_revision = 1;
                      return new; end $$`);
  await asOwner(h, `create trigger correct_seat after insert on jobs for each row when (new.kind = 'worker') execute function correct_seat()`);
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Pea, for Saturday." }] }, { when: NEWS, steps: [{ text: "Pea." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => seatCalls(h).length === 1, 60)).toBe(true);
  const p = promptOf(h, seatCalls(h)[0]!);
  expect(p).toContain("Corrected: which soup for Saturday?");
  expect(p).not.toContain("[The question:]\nWhich soup for Friday?");
  expect(await until(h, async () => (await h.sql`select revision from council_answers`).length === 1, 30)).toBe(true);
  expect((await h.sql`select revision, text from council_answers`).map((r: any) => [r.revision, r.text])).toEqual([[2, "Pea, for Saturday."]]);
}, SLOW);

test("[CO19] a seat that answers with nothing has no answer: the council waits for the person with its reason, also when the empty answer comes back through recovery", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "  " }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
  const [w] = await seats(h);
  expect([w.state, w.result]).toEqual(["failed", null]);
  expect((await openQuestion(h, "council-seat")).shows).toBe(`Council "Which soup for Friday?": no answer from ${w.name}. ${w.name}: its answer was empty. The other participants keep working. Nothing is rerun, replaced or left out without your word.`);
  expect((await h.sql`select 1 from council_answers`).length).toBe(0);
  await press(h, "council-seat", "Stop the council");
  expect(await until(h, async () => (await councils(h))[0]?.state === "stopped", 30)).toBe(true);
  // Written down empty before its run was cut off: recovery finds no answer either.
  await asOwner(h, `create function no_seat_turn() returns trigger language plpgsql as $$ begin raise exception 'no seat turn'; end $$`);
  await asOwner(h, `create trigger no_seat_turn before insert on turns for each row when (new.worker is not null) execute function no_seat_turn()`);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await seats(h))[1]?.state === "failed", 120)).toBe(true);
  expect(await until(h, async () => (await openQuestion(h, "council-seat"))?.shows.includes("its answer was empty") ?? false, 30)).toBe(true);
  expect((await h.sql`select 1 from council_answers`).length).toBe(0);
}, SLOW);

test("[CO32] removal erases every conversation a seat ever had, one only a recovered run's record names included, and shows on the Board what it could not erase", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS, CODEX], household: presetId(OPUS), people: { [String(mara.id)]: { fallback: presetId(CODEX) } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // Round 1's turn is never written: its conversation is named by its run's record alone, which recovery keeps.
  await asOwner(h, `create function no_seat_turn() returns trigger language plpgsql as $$ begin raise exception 'no seat turn'; end $$`);
  await asOwner(h, `create trigger no_seat_turn before insert on turns for each row when (new.worker is not null) execute function no_seat_turn()`);
  h.script({ cases: [{ when: SEAT, steps: [{ conversation: true }] }, { when: NEWS, steps: [{ start: "Bash", input: { command: "sleep 600" } }] }] });
  await h.run(2);
  await asked(h, recipes.id, mara.id, { seats: [{}], debate: true });
  expect(await until(h, async () => (await councils(h))[0]?.state === "reading", 120)).toBe(true);
  const first = (await seats(h))[0].session;
  expect(first).not.toBeNull();
  expect(kept(h, first)).toBe(true);
  expect((await h.sql`select 1 from turns where worker is not null`).length).toBe(0);
  await asOwner(h, `drop trigger no_seat_turn on turns`);
  // Round 2 runs on the person's fallback engine, in a fresh conversation that replaces the seat's own.
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 5 * 3_600_000)}, ${h.t.clock.now()})`;
  expect((await tool(await ownTurn(h, recipes.id, mara.id, "one more round"), "hub_council", { action: "continue", round: true })).text).toContain("Round 2 starts.");
  await over(h);
  expect(await until(h, async () => (await seats(h))[0]?.state === "done" && (await seats(h))[0].seat_round === 2, 120)).toBe(true);
  const [w] = await seats(h);
  expect([w.session_engine, w.session === first]).toEqual(["codex", false]);
  const second = w.session;
  // The fallback engine's home lies behind a link, so its conversation cannot be erased.
  const codex = join(h.t.home.engines, "codex");
  for (const login of readdirSync(codex)) {
    renameSync(join(codex, login), join(h.t.root, `codex-${login}`));
    symlinkSync(join(h.t.root, `codex-${login}`), join(codex, login));
  }
  await tool(await ownTurn(h, recipes.id, mara.id, "stop it"), "hub_council", { action: "stop" });
  await over(h);
  expect(await until(h, async () => (await seats(h))[0].erased !== null, 60)).toBe(true);
  expect(kept(h, first)).toBe(false);
  expect((await seats(h))[0].erased.length).toBeGreaterThan(0);
  const board = (await (await testBoard(h.t)).get("/")).text;
  expect(board).toContain(`Recipes: the Hub could not erase every conversation of council "Which soup for Friday?"'s seats.`);
  // Which conversation, plainly: its engine and its seat, never where it lies or its id (X03).
  expect(board).toContain(`Not erased: the Codex conversation of seat ${w.name}`);
  expect(board).not.toContain(h.t.root);
  expect(board).not.toContain(second);
}, SLOW);

test("[AP04] what the chat asks while it handles a council's news is for the person who asked for the council, never whoever wrote there last", async () => {
  const { h, mara } = await household({ start: false });
  const rui = await h.person("Rui Costa", { discord: "222" });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const at = h.t.clock.now();
  const [p] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, answer) values (${recipes.id}, 'p1', ${rui.id}, 'person', 'A council please', ${at}, 'Started.') returning id`;
  const [k] = await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at, state, chain, hop) values (${recipes.id}, ${rui.id}, 'Soups', 'Which soup?', ${at}, ${new Date(at.getTime() + 600_000)}, 'reading', ${p.id}, 1) returning id`;
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, answer) values (${recipes.id}, 'p2', ${mara.id}, 'person', 'Mara here', ${at}, 'Hello.')`;
  const [news] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at, council, chain, hop) values (${recipes.id}, 'council-news-1', 'council', 'Round 1 is complete.', ${at}, ${k.id}, ${p.id}, 1) returning id`;
  await h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${news.id}, ${recipes.id}, 'elsewhere', ${at}, ${{ engine: "claude-code" }}, 'test', 'test', 'news')`;
  const asking = tool({ home: h.t.home, chat: recipes.id, clock: h.t.clock, folder: join(h.t.work, "news") }, "ask", { question: "Salt or no salt?" });
  let q: any;
  for (let i = 0; i < 200 && !(q = (await h.sql`select * from questions where kind = 'ask'`)[0]); i++) await Bun.sleep(10);
  expect(Number(q.person)).toBe(rui.id);
  await h.sql`update questions set state = 'withdrawn', decided_at = ${at} where id = ${q.id}`;
  h.t.clock.advance(1000);
  await asking;
}, SLOW);

test("[CO35] news of a stopped council carried on after its turn was cut off is never read again: no second synthesis", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const later = join(h.t.root, "news.json");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ wait: later }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  // The chat's turn on the news has taken it when Stop is pressed, and is cut off after.
  expect(await until(h, () => h.t.engines.calls().some((c) => promptOf(h, c).includes(NEWS)), 120)).toBe(true);
  await (await testBoard(h.t)).post(`/councils/${(await councils(h))[0].id}/stop`, {});
  const calls = h.t.engines.calls().length;
  writeFileSync(later, JSON.stringify([{ die: true }]));
  // The person presses Carry on: the carry-on of the stopped council's news is never read.
  await press(h, "cut-off", "Carry on");
  await until(h, () => false, 10);
  expect(h.t.engines.calls().length).toBe(calls);
  expect((await h.sql`select outcome from messages where kind = 'carry-on'`).map((r: any) => r.outcome)).toEqual(["left"]);
  expect((await councils(h))[0].state).toBe("stopped");
}, SLOW);

test("[CO31] a follow-up to an earlier council whose seats are kept goes to that council's seats, in their same conversations; with none named, to the newest", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ conversation: true }] }, { when: NEWS, steps: [{ text: "Answered." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  await asked(h, recipes.id, mara.id, { question: "Which bread for Friday?", seats: [{}] });
  expect(await until(h, async () => (await councils(h))[1]?.state === "done", 120)).toBe(true);
  // A follow-up to the first, named by the name the chat was told.
  const ctx = await ownTurn(h, recipes.id, mara.id, "and after the soup, which dessert?");
  expect(await tool(ctx, "hub_council", { action: "continue", council: "which soup for friday?", question: "Which dessert after the soup?" }))
    .toEqual({ text: "The follow-up goes to the same seats, in their same conversations, and a new checkpoint period starts.", refused: false });
  await over(h);
  const [soup, bread] = await councils(h);
  expect([soup.state, soup.round, bread.state, bread.round]).toEqual(["running", 2, "done", 1]);
  // With none named, the one running is the council meant: the reopened one, though another is newer.
  expect((await tool(await ownTurn(h, recipes.id, mara.id, "how is it going?"), "hub_council", { action: "inspect" })).text).toContain("round 2 · question v1");
  await over(h);
  // A chat runs one council at a time: the other cannot be reopened while it runs.
  expect(await tool(await ownTurn(h, recipes.id, mara.id, "and the bread?"), "hub_council", { action: "continue", council: "Which bread for Friday?", question: "Which butter?" }))
    .toEqual({ text: "This chat runs the council \"Which soup for Friday?\" already: stop it, or let it finish first.", refused: true });
  await over(h);
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const [soupSeat, breadSeat] = await seats(h);
  expect([Number(soupSeat.seat_round), Number(breadSeat.seat_round)]).toEqual([2, 1]);
  const followed = seatCalls(h).filter((c) => promptOf(h, c).includes("Which dessert after the soup?"));
  expect(followed.length).toBe(1);
  expect(followed[0]!.args).toContain("--resume");
  expect(promptOf(h, followed[0]!)).toContain('council "Which soup for Friday?"');
  // A name that is no council of this chat goes nowhere.
  expect(await tool(await ownTurn(h, recipes.id, mara.id, "and the garden?"), "hub_council", { action: "continue", council: "Garden", question: "Which beans?" }))
    .toEqual({ text: "This chat has no council called Garden.", refused: true });
}, SLOW);

test("[CO31] a follow-up to a kept council starts its own chain: the first request's chain, used up, blocks neither the follow-up's news nor a replacement (AM12)", async () => {
  const { h, mara } = await household();
  setting(h, { chainLimit: 3 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek it is." }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}, {}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  const [first] = await councils(h);
  expect((await h.sql`select links from message_chains where chain = ${first.chain}`)[0].links).toBe(2);
  await h.sql`update message_chains set links = 3 where chain = ${first.chain}`;
  // The follow-up, on the person's own message; seat 2 fails in it.
  h.script({ cases: [{ when: "You are seat 2", steps: [{ fail: "boom" }] }, { when: SEAT, steps: [{ text: "Cake." }] }] });
  const ctx = await ownTurn(h, recipes.id, mara.id, "and which dessert?");
  const [m] = await h.sql`select id from messages where chat = ${recipes.id} order by id desc limit 1`;
  await h.sql`insert into message_chains (chain, links) values (${m.id}, 2)`;
  expect((await tool(ctx, "hub_council", { action: "continue", question: "Which dessert?" })).refused).toBe(true);
  expect((await councils(h))[0].state).toBe("done");
  await h.sql`delete from message_chains where chain = ${m.id}`;
  expect((await tool(ctx, "hub_council", { action: "continue", question: "Which dessert?" })).refused).toBe(false);
  expect((await h.sql`select links from message_chains where chain = ${m.id}`)[0].links).toBe(2);
  await over(h);
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Cake." }] }, { when: NEWS, steps: [{ text: "Cake it is." }] }] });
  await press(h, "council-seat", "Replace");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done" && (await councils(h))[0].answer === "Cake it is.", 120)).toBe(true);
  expect((await h.sql`select 1 from posts where kind = 'councilNotReplaced'`).length).toBe(0);
  const all = await seats(h);
  expect(all.map((w) => [w.left_out, Number(w.chain)])).toEqual([[false, Number(m.id)], [true, Number(m.id)], [false, Number(m.id)]]);
  expect(Number((await councils(h))[0].chain)).toBe(Number(m.id));
  expect(Number((await h.sql`select chain from messages where kind = 'council' order by id desc limit 1`)[0].chain)).toBe(Number(m.id));
}, SLOW);

test("[CO39] an empty reply to a stuck council's Carry on is no answer: Finish from saved answers still writes the council's one answer", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Saved: pea." }] }, { when: NEWS, steps: [{ tool: "Bash", input: { command: "make soup" } }, { die: true }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "stuck", 120)).toBe(true);
  expect(await until(h, async () => !!(await openQuestion(h, "council-finish")) && !!(await openQuestion(h, "cut-off")), 20)).toBe(true);
  // Carry on: the chat's turn replies with nothing.
  h.script({ steps: [{ text: "  " }] });
  await press(h, "cut-off", "Carry on");
  expect(await until(h, async () => (await h.sql`select answer from messages where kind = 'carry-on'`)[0]?.answer === "", 60)).toBe(true);
  expect((await councils(h))[0].state).toBe("stuck");
  h.script({ cases: [{ when: "Saved: pea.", steps: [{ text: "From the saved answers: pea soup." }] }] });
  await press(h, "council-finish", "Finish from saved answers");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 60)).toBe(true);
  expect((await councils(h))[0].answer).toBe("From the saved answers: pea soup.");
}, SLOW);

test("[CO39] Finish pressed while the chat's Carry on is still running does nothing yet and keeps its button: once that reply comes back empty, Finish writes the council's one answer", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Saved: pea." }] }, { when: NEWS, steps: [{ tool: "Bash", input: { command: "make soup" } }, { die: true }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => (await councils(h))[0]?.state === "stuck", 120)).toBe(true);
  expect(await until(h, async () => !!(await openQuestion(h, "council-finish")) && !!(await openQuestion(h, "cut-off")), 20)).toBe(true);
  const go = join(h.t.root, "carry.json");
  h.script({ steps: [{ wait: go }] });
  await press(h, "cut-off", "Carry on");
  expect(await until(h, async () => (await h.sql`select taken from messages where kind = 'carry-on'`)[0]?.taken === true, 60)).toBe(true);
  const q = await press(h, "council-finish", "Finish from saved answers");
  expect(await until(h, async () => (await h.sql`select state, shown from questions where id = ${q.id}`)[0]?.shown === "open:" + q.version, 20)).toBe(true);
  expect(questionPost(h, q.platform_id).buttons.map((x) => x.label)).toContain("Finish from saved answers");
  expect((await councils(h))[0].state).toBe("stuck");
  writeFileSync(go, JSON.stringify([{ text: "  " }]));
  expect(await until(h, async () => (await h.sql`select answer from messages where kind = 'carry-on'`)[0]?.answer === "", 60)).toBe(true);
  h.script({ cases: [{ when: "Saved: pea.", steps: [{ text: "From the saved answers: pea soup." }] }] });
  await press(h, "council-finish", "Finish from saved answers");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 60)).toBe(true);
  expect((await councils(h))[0].answer).toBe("From the saved answers: pea soup.");
}, SLOW);

test("[CO19][CO22] twelve seats with long names fail at once: they are asked about in questions that each fit one post with every button, and General gets one line", async () => {
  const { h, mara } = await household();
  setting(h, { machines: { [h.t.machine]: { maxWorking: 14 } } });
  const lake = await h.chat(mara.id, "discord", "Recipes for the whole family on Fridays and the long summer weekends at the lake");
  const go = join(h.t.root, "fail.json");
  h.script({ cases: [{ when: SEAT, steps: [{ wait: go }] }] });
  await h.run(1);
  await asked(h, lake.id, mara.id, { seats: Array.from({ length: 12 }, () => ({})) });
  expect(await until(h, async () => (await seats(h)).filter((w) => w.state === "working").length === 12, 120)).toBe(true);
  // The council waits while they fail, so one tick finds all twelve without an answer.
  await h.sql`update councils set state = 'waiting'`;
  writeFileSync(go, JSON.stringify([{ fail: "boom" }]));
  expect(await until(h, async () => (await seats(h)).every((w) => w.state === "failed"), 120)).toBe(true);
  await h.sql`update councils set state = 'running'`;
  expect(await until(h, async () => (await seats(h)).every((w) => Number(w.asked) > 0)
    && !(await h.sql`select 1 from questions where kind = 'council-seat' and platform_id is null`).length, 60)).toBe(true);
  const all = await seats(h);
  const qs = await h.sql`select * from questions where kind = 'council-seat' and state = 'open' order by id`;
  expect(qs.length).toBeGreaterThan(1);
  expect(qs.flatMap((q: any) => q.subject.seats.map(Number)).sort()).toEqual(all.map((w) => Number(w.id)).sort());
  for (const q of qs) {
    const post = questionPost(h, q.platform_id);
    expect(post.text.length).toBeLessThanOrEqual(2000);
    expect(post.buttons.map((b) => b.label)).toEqual(["Wait", "Retry", "Replace", "Use the answers in", "Stop the council"]);
    for (const id of q.subject.seats) expect(q.shows).toContain(`${all.find((w) => Number(w.id) === Number(id)).name}: its attempt was interrupted after it started`);
  }
  expect(await until(h, () => read(h, mara.discord!.place).some((x) => x.includes("needs you")), 20)).toBe(true);
  await h.run(3);
  expect(read(h, mara.discord!.place).filter((x) => x.includes("needs you")).length).toBe(1);
}, SLOW);

test("[CO07] the Board's council settings keep each seat's model: saving them unchanged changes nothing, and the seat sits on that model (X09)", async () => {
  const { h, mara } = await household();
  const council = [{ setup: presetId(OPUS_SONNET), model: "sonnet", angle: "Argue | both ways." }, { setup: presetId(OPUS_SONNET) }];
  const named = { quick: [{ setup: presetId(OPUS_SONNET), model: "sonnet", machine: h.t.machine }] };
  setting(h, { presets: [OPUS_SONNET], household: presetId(OPUS_SONNET), people: { [String(mara.id)]: { council, councils: named } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  const b = await testBoard(h.t);
  const page = await b.get("/settings");
  const form = page.html.slice(page.html.indexOf(`name="person" value="${mara.id}"`));
  const area = (name: string) => form.match(new RegExp(`<textarea name="${name}"[^>]*>([^<]*)</textarea>`))![1]!.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  expect(area("council")).toBe("Claude Code opus (sonnet) | | Argue | both ways.\nClaude Code opus");
  expect((await b.post("/presets/councils", { version: versionOf(page.html), person: String(mara.id), council: area("council"), councils: area("councils"), seats: "" })).text).toContain("Councils saved.");
  const own = readSettings(h.t.home.settings).agents.people[String(mara.id)]!;
  expect([own.council, own.councils]).toEqual([council, named]);
  await tool(await ownTurn(h, recipes.id, mara.id), "hub_council", { action: "start", question: "Q" });
  expect((await seats(h)).map((w) => [w.model, w.angle])).toEqual([["sonnet", "Argue | both ways."], ["opus", null]]);
}, SLOW);

test("[CO27] the slots kept for councils' chats are counted as kept-running chats' own slots are: with two shared slots and three councils, the seats still run and an ordinary chat still answers", async () => {
  const { h, mara } = await household();
  setting(h, { machines: { [h.t.machine]: { maxWorking: 2 } } });
  const soups = await h.chat(mara.id, "discord", "Soups");
  const breads = await h.chat(mara.id, "discord", "Breads");
  const salads = await h.chat(mara.id, "discord", "Salads");
  const garden = await h.chat(mara.id, "discord", "Garden");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "A view." }] }, { when: NEWS, steps: [{ text: "The council's answer." }] }, { when: "Hello garden", steps: [{ text: "Garden here." }] }] });
  await h.run(1);
  // Two councils run, and a third is approved.
  await asked(h, soups.id, mara.id, { seats: [{}] });
  await asked(h, breads.id, mara.id, { seats: [{}] });
  expect((await tool(await ownTurn(h, salads.id, mara.id), "hub_council", { action: "start", question: "Which salad?", proposed: true, seats: [{}] })).refused).toBe(false);
  await over(h);
  await press(h, "council", "✅ Approve");
  h.discord.say(garden.place, "111", "Hello garden");
  expect(await until(h, async () => (await councils(h)).length === 3 && (await councils(h)).every((k) => k.state === "done"), 150)).toBe(true);
  expect((await h.sql`select count(*)::int as n from council_answers`)[0].n).toBe(3);
  expect(await until(h, () => read(h, garden.place).includes("Garden here."), 60)).toBe(true);
}, SLOW);

test("[CO03] the yes and the council it starts commit together: a creation that fails leaves the question open with its buttons, and a second press starts it", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ text: "Leek." }] }, { when: NEWS, steps: [{ text: "Leek it is." }] }] });
  await h.run(1);
  expect((await tool(await ownTurn(h, recipes.id, mara.id), "hub_council", { action: "start", question: "Which soup for Friday?", proposed: true, seats: [{}] })).refused).toBe(false);
  await over(h);
  expect(await until(h, async () => !!(await openQuestion(h, "council")), 30)).toBe(true);
  await asOwner(h, `create function no_council() returns trigger language plpgsql as $$ begin raise exception 'no council'; end $$`);
  await asOwner(h, `create trigger no_council before insert on councils for each row execute function no_council()`);
  const q = await press(h, "council", "✅ Approve");
  await h.run(2);
  const now = (await h.sql`select state, done_at, by_person from questions where id = ${q.id}`)[0];
  expect([now.state, now.done_at, now.by_person]).toEqual(["open", null, null]);
  expect(await councils(h)).toEqual([]);
  expect(questionPost(h, q.platform_id).buttons.map((x) => x.label)).toContain("✅ Approve");
  await asOwner(h, `drop trigger no_council on councils`);
  await press(h, "council", "✅ Approve");
  expect(await until(h, async () => (await councils(h))[0]?.state === "done", 120)).toBe(true);
  expect((await h.sql`select state from questions where id = ${q.id}`)[0].state).toBe("approved");
}, SLOW);

test("[CO38] a seat's choice and Stop on the Board at once: neither waits on the other for good, and the council stops", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: SEAT, steps: [{ fail: "boom" }] }] });
  await h.run(1);
  await asked(h, recipes.id, mara.id, { seats: [{}] });
  expect(await until(h, async () => !!(await openQuestion(h, "council-seat")), 120)).toBe(true);
  const q = await openQuestion(h, "council-seat");
  const [k] = await councils(h);
  // The person's Retry, as a press records it; the tick that acts on it holds what it took until the Stop waits on it.
  await asOwner(h, `create function slow_claim() returns trigger language plpgsql security definer as $$ begin
                      for i in 1..500 loop
                        exit when exists (select 1 from pg_locks where not granted);
                        perform pg_sleep(0.01);
                      end loop;
                      return new; end $$`);
  await asOwner(h, `create trigger slow_claim after update on questions for each row when (old.done_at is null and new.done_at is not null and new.kind = 'council-seat') execute function slow_claim()`);
  await h.sql`update questions set state = 'chosen', answer = 'Retry', by_person = ${mara.id}, decided_at = ${h.t.clock.now()} where id = ${q.id}`;
  const ticking = h.run(1);
  // Stop on the Board, from a connection of its own as the Board's server has, once the tick holds what it took.
  const board = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  let held = false;
  try {
    for (let i = 0; i < 1000 && !(held = (await board`select 1 from pg_stat_activity where wait_event = 'PgSleep'`).length > 0); i++) await Bun.sleep(2);
    expect(held).toBe(true);
    expect(await stopCouncil(board, Number(k.id), "board", h.t.clock.now())).toBe(true);
  } finally { await board.close(); }
  await ticking;
  expect(((await councils(h))[0]).state).toBe("stopped");
  expect((await seats(h)).map((w) => w.state)).toEqual(["stopped"]);
}, SLOW);

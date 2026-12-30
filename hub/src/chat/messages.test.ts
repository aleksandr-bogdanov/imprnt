import { sessionTurns } from "../engines/test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answer } from "../mcp/server.ts";
import { renderServices } from "../services.ts";
import { CLI, doneAll } from "../test-home.ts";
import { storeBackground } from "./intake.ts";
import { storeLine, toGeneral } from "./posts.ts";
import { raiseWarning } from "../store/store.ts";
import { testBoard } from "../board/test-board.ts";
import { chatHome, OPUS, type ChatHome } from "./test-chats.ts";
import { stamp } from "./turns.ts";
import { DEFAULT_PRESET, presetId } from "../engines/presets.ts";
import { plugins } from "../plugins/registry.ts";
import { line as catalogLine } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 120_000;

/** What the engine read on each of its starts in this home, oldest first. */
const prompts = (h: ChatHome) => h.t.engines.calls().map((c) => c.stdin);
const setting = (h: ChatHome, changes: Record<string, unknown>) => {
  const now = JSON.parse(readFileSync(h.t.home.settings, "utf8"));
  writeFileSync(h.t.home.settings, JSON.stringify({ ...now, ...changes }));
};
/** What the store said when it refused a statement; empty when it took it. */
async function refused(q: PromiseLike<unknown>): Promise<string> {
  try { await q; return ""; } catch (e) { return String((e as Error).message); }
}
const warningsOf = async (h: ChatHome, kind: string) => (await h.sql`select * from warnings where kind = ${kind}`) as any[];

/** Polls the store, in real time, until a message's row meets `ok`: an engine runs as a program of its own. */
async function until(h: ChatHome, platformId: string, ok: (row: any) => boolean): Promise<any> {
  for (let i = 0; i < 1000; i++) {
    const row = await h.message(platformId);
    if (row && ok(row)) return row;
    await Bun.sleep(10);
  }
  return await h.message(platformId);
}
const stampsOf = (row: any) => ["received_at", "acked_at", "started_at", "answered_at", "delivered_at"].map((s) => (row[s] ? new Date(row[s]).getTime() : null));

test("[MS04] a message is stored with its received stamp and the time the person sent it; acked when the engine took it, started at its first real step, then answered and delivered, each once, in order, and none for a step that never came", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  const step = join(h.t.root, "step.json");
  const end = join(h.t.root, "end.json");
  // The engine says it started, then waits before its first step; then writes, then waits before it ends.
  h.script({ steps: [{ wait: step }] });
  await h.start();
  const sent = new Date("2026-11-30T08:59:50Z");
  const m = h.discord.say(general!.place, "111", "What is the budget?", { at: sent });
  await h.run(2, ["turn"]);
  let row = await until(h, m.id, (r) => r.acked_at !== null);
  expect(row.text).toBe("What is the budget?");
  expect(new Date(row.sent_at).toISOString()).toBe(sent.toISOString());
  expect(stampsOf(row).map((x) => x !== null)).toEqual([true, true, false, false, false]);
  h.t.clock.advance(5000);
  writeFileSync(step, JSON.stringify([{ text: "The budget is 400 euro." }, { wait: end }]));
  row = await until(h, m.id, (r) => r.started_at !== null);
  expect(stampsOf(row).map((x) => x !== null)).toEqual([true, true, true, false, false]);
  // Started when the step came, not when the engine took the message.
  expect(stampsOf(row)[2]! - stampsOf(row)[1]!).toBe(5000);
  writeFileSync(end, "[]");
  // Discord takes 3 s to take the post: delivered is when it has, not when the Hub asked.
  h.discord.onPost = () => { h.t.clock.advance(3000); };
  await h.run(2);
  h.discord.onPost = null;
  row = await h.message(m.id);
  const all = stampsOf(row);
  expect(all.every((x) => x !== null)).toBe(true);
  expect([...all].sort((a, b) => a! - b!)).toEqual(all);
  expect(all[4]! - all[3]!).toBeGreaterThanOrEqual(3000);
  expect((await h.said("discord", general!.place))).toEqual(["The budget is 400 euro."]);
  // An engine that never sends anything leaves the message with no acked and no started.
  h.script({ steps: [{ hang: true }] });
  const silent = h.discord.say(general!.place, "111", "Anyone?");
  await h.run(125, ["turn"]);
  const left = await until(h, silent.id, (r) => r.outcome !== null);
  expect(left.outcome).toBe("failed");
  expect(stampsOf(left).map((x) => x !== null)).toEqual([true, false, false, false, false]);
}, SLOW);

test("[MS05] only the Hub writes a stamp: each is written once and only after the one before it, and a model has no tool that writes one", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  const m = h.discord.say(general!.place, "111", "Hello");
  await h.run(2);
  const row = await h.message(m.id);
  // Written once: a second write is refused by the Hub's own code and by the table itself.
  expect(await stamp(h.sql, row.id, "acked", h.t.clock.now())).toBe(false);
  expect(await refused(h.sql`update messages set acked_at = ${new Date()} where id = ${row.id}`)).toContain("a stamp is written once");
  // In order: a stamp before the one it follows is refused.
  const [late] = await h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${general!.id}, 'x1', ${general!.person}, 'later', ${h.t.clock.now()}) returning id`;
  await h.stop();
  expect(await stamp(h.sql, late.id, "answered", h.t.clock.now())).toBe(false);
  expect(await refused(h.sql`update messages set delivered_at = ${h.t.clock.now()} where id = ${late.id}`)).toContain("check constraint");
  // The Hub's MCP server, the one an engine is handed, has no tool that writes a stamp, and refuses one by name.
  expect((answer({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any).result.tools.map((t: any) => t.name).filter((n: string) => !plugins().some((p) => p.tools?.().some((t) => t.name === n)))).toEqual(["ask", "sync", "send_file", "chat_new", "chat_archive", "chat_reopen", "chat_rename", "chat_compact", "chat_harvest", "chat_reconnect", "chat_delete", "chat_retry", "chat_change", "hub_worker", "hub_message", "hub_council", "hub_secret"]);
  expect((answer({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "stamp", arguments: { message: late.id, stamp: "delivered" } } }) as any).error.message).toBe(catalogLine("mcpUnknownTool", { tool: "stamp" }));
  expect((await h.message("x1")).delivered_at).toBeNull();
}, SLOW);

test("[MS06] the Hub records only the stamps and the time the person sent it: no column of any table holds a time worked out from them", async () => {
  const h = await chatHome();
  const cols = await h.sql`select table_name, column_name, data_type from information_schema.columns where table_schema = 'public'` as { table_name: string; column_name: string; data_type: string }[];
  const times = cols.filter((c) => c.table_name === "messages" && c.data_type.startsWith("timestamp")).map((c) => c.column_name).sort();
  // The day a message's text moved to the backups is a stamp of its own, kept for the charts (GF18 GF19).
  expect(times).toEqual(["acked_at", "answered_at", "delivered_at", "moved_at", "received_at", "sent_at", "started_at"]);
  expect(cols.filter((c) => /duration|latency|elapsed|took|_ms$|_seconds$|interval|time_to/.test(c.column_name) || c.data_type === "interval")).toEqual([]);
}, SLOW);

test("[MS01] a message the platform sends twice is stored once and answered once, and the Board warns that it came twice", async () => {
  const h = await chatHome();
  const { telegram: general } = await h.person("Mara Lind", { telegram: 501 });
  h.script({ steps: [{ text: "Noted." }] });
  await h.start();
  const m = h.telegram.say(501, 501, "Remember the dentist on Friday");
  await h.run(2);
  h.telegram.again(m);
  await h.run(2);
  expect((await h.sql`select count(*)::int as n from messages where chat = ${general!.id}`)[0].n).toBe(1);
  expect(h.t.engines.calls().length).toBe(1);
  expect((await h.said("telegram", 501))).toEqual(["Noted."]);
  const twice = await warningsOf(h, "message-twice");
  expect(twice.length).toBe(1);
  expect(twice[0].what).toEqual({ key: "twiceWhat", slots: { platform: { key: "platformTelegram" }, chat: "General Mara Lind" } });
}, SLOW);

test("[MS02][X15] a stranger writing to the bot gets no answer and reaches no chat: the attempt is logged, the Board raises the alarm, and every person's General gets a line", async () => {
  const h = await chatHome();
  const { discord: mara } = await h.person("Mara Lind", { discord: "111" });
  await h.person("Sam Okafor", { telegram: 502 });
  h.discord.person("999", "Night Visitor");
  await h.start();
  // Discord is read at the clock's next second.
  const at = new Date(h.t.clock.now().getTime() + 1000);
  h.discord.say(mara!.place, "999", "hello bot, what can you do?");
  await h.run(2);
  expect((await h.sql`select count(*)::int as n from messages`)[0].n).toBe(0);
  expect(h.t.engines.calls()).toEqual([]);
  const [logged] = await h.sql`select platform, account, place, at, text from strangers`;
  expect({ ...logged, at: new Date(logged.at).toISOString() }).toEqual({ platform: "discord", account: "999", place: mara!.place, at: at.toISOString(), text: "hello bot, what can you do?" });
  expect((await warningsOf(h, "stranger")).map((w) => w.what)).toEqual([{ key: "strangerWhat", slots: { platform: { key: "platformDiscord" }, name: "Night Visitor" } }]);
  // The Board's top warning, above one raised long before it.
  await raiseWarning(h.sql, h.t.machine, { kind: "message-twice", subject: "old", what: { key: "twiceWhat", slots: { platform: { key: "platformTelegram" }, chat: "General" } }, todo: { key: "twiceTodo" }, facts: [] }, new Date("2026-11-01T00:00:00Z"));
  const board = (await (await testBoard(h.t)).get("/")).text;
  const alarm = board.indexOf("Night Visitor");
  expect(alarm).toBeGreaterThan(-1);
  expect(alarm).toBeLessThan(board.indexOf("received twice"));
  // Every person is told, whoever added whom: no admin among them (X15).
  expect((await h.said("discord", mara!.place))).toEqual([`-# **Alarm:** ${catalogLine("lineStranger", { platform: "Discord", name: "Night Visitor" })}`]);
  expect((await h.said("telegram", 502))).toEqual([`Alarm: ${catalogLine("lineStranger", { platform: "Discord", name: "Night Visitor" })}`]);
  // A second attempt is logged too, and the alarm already raised adds no line.
  h.discord.say(mara!.place, "999", "hello again");
  // The channel had no message of a person's lately, so it is read at the slow pace.
  await h.run(6);
  expect((await h.sql`select count(*)::int as n from strangers`)[0].n).toBe(2);
  expect((await h.said("discord", mara!.place)).length).toBe(1);
}, SLOW);

test("[MS03] a person's edit or delete is never followed: the chat keeps the first version and answers it", async () => {
  const h = await chatHome();
  const { telegram: tg, discord: dc } = await h.person("Mara Lind", { telegram: 501, discord: "111" });
  h.script({ steps: [{ text: "ok" }] });
  // The main machine reads while no turn runs, so the edits come between the read and the answer.
  await h.start({ parts: { read: true, post: true, turns: false } });
  const m = h.telegram.say(501, 501, "Buy milk");
  const d = h.discord.say(dc!.place, "111", "Call the plumber");
  await h.run(2);
  h.telegram.edit(m, "Buy beer");
  h.discord.edit(d.id, "Call nobody");
  await h.run(2);
  h.discord.remove(d.id);
  await h.stop();
  await h.start();
  await h.run(3);
  expect((await h.message(String(m.message_id))).text).toBe("Buy milk");
  expect((await h.message(d.id)).text).toBe("Call the plumber");
  const read = prompts(h).join("\n");
  expect(read).toContain("Buy milk");
  expect(read).toContain("Call the plumber");
  expect(read).not.toContain("beer");
  expect(read).not.toContain("nobody");
  expect((await h.message(d.id)).delivered_at).not.toBeNull();
  expect((await h.sql`select count(*)::int as n from messages where chat = ${tg!.id}`)[0].n).toBe(1);
}, SLOW);

test("[MS08] send 3 messages fast to a chat whose agent takes no further step: each gets its own answer, in order, and a person's message goes before background work", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  const gate = join(h.t.root, "gate.json");
  h.script({ steps: [{ wait: gate }, { conversation: true }] });
  await h.start();
  const first = h.discord.say(general!.place, "111", "Plan the week");
  await h.run(1, ["turn"]);
  const more = [h.discord.say(general!.place, "111", "Also the groceries"), h.discord.say(general!.place, "111", "And call mum")];
  await h.run(2, ["turn"]);
  // The chat is busy with the first: the others are stored and wait.
  for (const m of more) expect((await h.message(m.id)).acked_at).toBeNull();
  writeFileSync(gate, "[]");
  await h.run(4);
  const posts = (await h.said("discord", general!.place));
  expect(posts.length).toBe(3);
  const session = posts[0]!.match(/^conversation (\S+): turn 1$/)![1];
  // One conversation per chat, resumed by the engine's own session ID, each answer a later turn of it. The numbers may
  // skip: the engine may have begun on a message it was handed and had not read, before the Hub ended it (MS34).
  const turns = posts.map((t) => Number(t.match(new RegExp(`^conversation ${session}: turn (\\d+)$`))![1]));
  expect(turns).toEqual([...new Set(turns)].sort((a, b) => a - b));
  const rows = await Promise.all([first, ...more].map((m) => h.message(m.id)));
  expect(rows.map((r) => r.answer)).toEqual(posts);
  // Background work waits behind a person's message stored after it.
  await storeBackground(h.sql, general!.id, "A watcher's report", h.t.clock.now());
  h.discord.say(general!.place, "111", "What time is it?");
  await h.run(3);
  const order = await h.sql`select kind, text from messages where chat = ${general!.id} and answered_at is not null order by answered_at, id`;
  expect(order.slice(-2).map((r: any) => r.text)).toEqual(["What time is it?", "A watcher's report"]);
}, SLOW);

test("[MS10] messages stored while the chat's machine is down are answered when it returns, none dropped", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ conversation: true }] });
  await h.start({ parts: { read: true, post: true, turns: false } });
  const sent = [h.discord.say(general!.place, "111", "one"), h.discord.say(general!.place, "111", "two")];
  await h.run(3);
  expect(h.t.engines.calls()).toEqual([]);
  for (const m of sent) expect((await h.message(m.id)).received_at).not.toBeNull();
  await h.stop();
  await h.start();
  await h.run(4);
  for (const m of sent) expect((await h.message(m.id)).delivered_at).not.toBeNull();
  expect((await h.said("discord", general!.place)).length).toBe(2);
  // A chat that runs on another machine is answered there: this machine stores its message and leaves it waiting.
  const [away] = await h.sql`insert into chats (person, platform, place, name, name_key, machine, added_at) values (${general!.person}, 'discord', ${h.discord.channel("pantry").id}, 'pantry', 'pantry', 'pantry-pi', ${h.t.clock.now()}) returning *`;
  const kept = h.discord.say(away.place, "111", "for the pantry machine");
  await h.run(6);
  expect((await h.message(kept.id)).received_at).not.toBeNull();
  expect((await h.message(kept.id)).acked_at).toBeNull();
  expect(h.t.engines.calls().length).toBe(2);
}, SLOW);

/** Old messages of a chat, as the store holds them: answered unless told otherwise. */
async function seed(h: ChatHome, chat: number, items: { text: string; at: Date; answer?: string | null }[]): Promise<void> {
  for (const [i, m] of items.entries()) {
    const answered = m.answer === null ? null : m.at;
    await h.sql`insert into messages (chat, platform_id, person, text, sent_at, received_at, acked_at, started_at, answered_at, answer, outcome)
                values (${chat}, ${`seed-${i}`}, (select person from chats where id = ${chat}), ${m.text}, ${m.at}, ${m.at}, ${m.at}, ${m.at}, ${answered}, ${m.answer === null ? null : m.answer ?? `answer to ${m.text}`}, ${m.answer === null ? "failed" : null})`;
  }
}

test("[MS11][MS12] a fresh session first reads the last 24 hours and at least the last messages however old, unanswered ones marked; the next turn goes on with the same conversation and reads none again", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  const now = h.t.clock.now().getTime();
  const old = Array.from({ length: 40 }, (_, i) => ({ text: `old note ${i}`, at: new Date(now - 3 * 86_400_000 + i * 60_000) }));
  const recent = [{ text: "recent question", at: new Date(now - 7_200_000) }, { text: "missed question", at: new Date(now - 3_600_000), answer: null }];
  await seed(h, general!.id, [...old, ...recent]);
  await h.start();
  h.discord.say(general!.place, "111", "What did I ask?");
  await h.run(2);
  const [first] = prompts(h);
  expect(first).toContain(catalogLine("agentHistory"));
  // The last 30 messages, though most are 3 days old: the 2 recent ones and the newest 28 old ones.
  for (let i = 12; i < 40; i++) expect(first).toContain(`] old note ${i}\n`);
  expect(first).not.toContain("old note 11\n");
  expect(first).toContain("[you, 2026-11-27 ");
  expect(first).toContain("] recent question\n[you, 2026-11-30 07:00] answer to recent question");
  expect(first).toContain("[Mara Lind, 2026-11-30 08:00, got no answer] missed question");
  expect(first!.indexOf("old note 12")).toBeLessThan(first!.indexOf("recent question"));
  expect(first!.trimEnd().endsWith(`${catalogLine("agentNew", { sender: "Mara Lind" })}\nWhat did I ask?`)).toBe(true);
  h.discord.say(general!.place, "111", "And then?");
  await h.run(2);
  const calls = h.t.engines.calls();
  const session = (await h.sql`select session from chats where id = ${general!.id}`)[0].session;
  expect(calls[1]!.args.join(" ")).toContain(`--resume ${session}`);
  expect(calls[1]!.stdin).not.toContain(catalogLine("agentHistory"));
}, SLOW);

test("[MS11] on Codex and on OpenCode too, a chat's next turn goes on with the conversation its engine named, and only a fresh one reads the history", async () => {
  const presets = [
    { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" },
    { engine: "opencode", model: "qwen/qwen3-coder:free", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" },
  ] as const;
  for (const preset of presets) {
    const h = await chatHome({ preset: { ...preset } });
    const { discord: general } = await h.person("Mara Lind", { discord: "111" });
    await seed(h, general!.id, [{ text: "an earlier question", at: new Date(h.t.clock.now().getTime() - 60_000) }]);
    h.script({ steps: [{ conversation: true }] });
    await h.start();
    h.discord.say(general!.place, "111", "first");
    await h.run(3);
    h.discord.say(general!.place, "111", "second");
    await h.run(3);
    const posts = (await h.said("discord", general!.place));
    const session = posts[0]!.match(/^conversation (\S+): turn 1$/)![1]!;
    expect(posts).toEqual([`conversation ${session}: turn 1`, `conversation ${session}: turn 2`]);
    const [one, two] = h.t.engines.calls();
    const read = (c: typeof one) => sessionTurns(h.t.engines.dir, c!.pid).join("\n");
    expect(read(one)).toContain("an earlier question");
    // The second turn's own prompt is there, so its missing history is no empty read.
    expect(read(two)).toContain("second");
    expect(read(two)).not.toContain("an earlier question");
    await h.stop();
  }
}, SLOW);

test("[MS11] a fresh session reads at most History size of its preset's room, newest first, and the last messages win over the size; two rooms read two sizes", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  const now = h.t.clock.now().getTime();
  // 1 percent of the default room, 200,000 tokens, is 8000 characters; each message is 3000, so only 2 fit.
  setting(h, { historySize: 1, historyMessages: 1 });
  await seed(h, general!.id, Array.from({ length: 6 }, (_, i) => ({ text: `m${i} ${"x".repeat(3000)}`, at: new Date(now - (6 - i) * 60_000), answer: "" })));
  await h.start();
  h.discord.say(general!.place, "111", "first");
  await h.run(2);
  const read = (p: string) => [0, 1, 2, 3, 4, 5].filter((i) => p.includes(`] m${i} `));
  expect(read(prompts(h)[0]!)).toEqual([4, 5]);
  // With 4 messages to read however big, a small model reads more than its share to get them.
  setting(h, { historySize: 1, historyMessages: 4 });
  await h.sql`update chats set session = null where id = ${general!.id}`;
  h.discord.say(general!.place, "111", "second");
  await h.run(2);
  expect(read(prompts(h)[1]!)).toEqual([3, 4, 5]);
  // The same preset with twice the room, its ID unchanged: 1 percent is now 16000 characters, so 5 of them fit.
  setting(h, { historySize: 1, historyMessages: 1, presets: [{ ...OPUS, room: 400_000 }], household: presetId(OPUS) });
  await h.sql`update chats set session = null where id = ${general!.id}`;
  h.discord.say(general!.place, "111", "third");
  await h.run(2);
  expect(read(prompts(h)[2]!)).toEqual([1, 2, 3, 4, 5]);
}, SLOW);

test("[MS31] reply to a photo older than the history and ask about it: the agent gets the message replied to, with its photo", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  setting(h, { historyHours: 0, historyMessages: 0 });
  await h.start();
  const photo = h.telegram.say(501, 501, "Grandma's pie recipe", { photo: true, at: new Date("2026-11-23T18:00:00Z") });
  await h.run(3);
  await h.sql`update chats set session = null`;
  h.telegram.say(501, 501, "How long does it bake?", { replyTo: photo.message_id });
  await h.run(3);
  const last = prompts(h).at(-1)!;
  expect(last).not.toContain(catalogLine("agentHistory"));
  const [file] = await h.sql`select path from files`;
  expect(last).toContain(`[a reply to Mara Lind, 2026-11-23 18:00: Grandma's pie recipe]\n[photo photo-${photo.message_id}.jpg: ${file.path}]`);
  // A reply to the agent's own answer names the agent.
  const answerId = h.telegram.sent.find((x) => x.text === "answered on opus")!.message_id;
  h.telegram.say(501, 501, "Why?", { replyTo: answerId });
  await h.run(3);
  expect(prompts(h).at(-1)).toContain(`[a reply to you, 2026-11-30 09:00: answered on opus]`);
}, SLOW);

test("[MS31] a reply to a message the Hub never read brings it with its files: as Telegram hands it with the reply, and as Discord sends it or, when Discord leaves it out, as the Hub fetches it", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { telegram: 501, discord: "111" });
  // Written before the chats were set up: never read by the Hub.
  const recipe = h.telegram.old(501, 501, "The lasagne recipe", { photo: true, at: new Date("2026-10-01T12:00:00Z") });
  const before = h.discord.say(dc!.place, "111", "The tent's packing list", { at: new Date("2026-10-02T12:00:00Z"), files: [{ name: "list.pdf", type: "application/pdf" }] });
  await h.sql`update chats set cursor = ${before.id} where id = ${dc!.id}`;
  await h.start();
  h.telegram.say(501, 501, "How many layers?", { replyTo: recipe.message_id });
  h.discord.say(dc!.place, "111", "Is the stove on it?", { replyTo: before.id, unfetched: true });
  await h.run(4);
  const read = prompts(h).join("\n");
  const files = await h.sql`select f.name, f.path from files f join messages m on m.id = f.message where m.kind = 'replied' order by f.id` as { name: string; path: string }[];
  expect(files.map((f) => f.name)).toEqual([`photo-${recipe.message_id}.jpg`, "list.pdf"]);
  expect(read).toContain(`[a reply to Mara Lind, 2026-10-01 12:00: The lasagne recipe]\n[photo photo-${recipe.message_id}.jpg: ${files[0]!.path}]`);
  expect(read).toContain(`[a reply to Mara Lind, 2026-10-02 12:00: The tent's packing list]\n[file list.pdf: ${files[1]!.path}]`);
  // Discord left the original out of the reply, so the Hub asked for it.
  expect(h.discord.requests.some((r) => r.method === "GET" && r.path.endsWith(`/messages/${before.id}`))).toBe(true);
  // Kept for the reply alone: neither original is answered or read as history.
  expect(h.t.engines.calls().length).toBe(2);
}, SLOW);

test("[MS31] a reply's original Discord fails to hand keeps the read where it was until it comes; one Discord says is deleted is left out", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const before = h.discord.say(dc!.place, "111", "The tent's packing list", { at: new Date("2026-10-02T12:00:00Z") });
  const gone = h.discord.say(dc!.place, "111", "An old note", { at: new Date("2026-10-03T12:00:00Z") });
  await h.sql`update chats set cursor = ${gone.id} where id = ${dc!.id}`;
  h.discord.remove(gone.id);
  await h.start();
  // Discord answers the fetch of the original with a 503: the reply is not taken, and the read position stays.
  h.discord.messageFetchFails = 1;
  const ask = h.discord.say(dc!.place, "111", "Is the stove on it?", { replyTo: before.id, unfetched: true });
  await h.run(1, ["turn"]);
  expect(await h.message(ask.id)).toBeUndefined();
  expect((await h.sql`select cursor from chats where id = ${dc!.id}`)[0].cursor).toBe(gone.id);
  // The next read takes the reply with its original.
  await h.run(3);
  expect(prompts(h).at(-1)).toContain("[a reply to Mara Lind, 2026-10-02 12:00: The tent's packing list]");
  // A reply to a message Discord no longer has (404, Unknown Message) is taken and answered without it.
  const lost = h.discord.say(dc!.place, "111", "What did that say?", { replyTo: gone.id, unfetched: true });
  await h.run(3);
  expect((await h.message(lost.id)).delivered_at).not.toBeNull();
  expect(prompts(h).at(-1)).not.toContain("a reply to");
}, SLOW);

test("[MS31][MS30] a file of a reply's original that has not come within the file wait is marked missing with 1 line, said when it arrives, and goes with the next message", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const before = h.discord.say(dc!.place, "111", "The tent's packing list", { at: new Date("2026-10-02T12:00:00Z"), files: [{ name: "list.pdf", type: "application/pdf", fail: 1000 }] });
  await h.sql`update chats set cursor = ${before.id} where id = ${dc!.id}`;
  await h.start();
  h.discord.say(dc!.place, "111", "Is the stove on it?", { replyTo: before.id, unfetched: true });
  await h.run(59);
  expect(h.t.engines.calls()).toEqual([]);
  await h.run(3);
  expect(prompts(h)[0]).toContain(catalogLine("agentFileMissing", { kind: "a reply to Mara Lind, 2026-10-02 12:00: The tent's packing list]\n[file", name: "list.pdf" }));
  expect((await h.said("discord", dc!.place)).filter((p) => lineLike("lineFileMissing").test(p)).length).toBe(1);
  h.discord.fileFails(before.attachments[0]!.id, 0);
  await h.run(61);
  expect((await h.said("discord", dc!.place)).at(-1)).toBe(catalogLine("lineFileArrived", { kind: "-# the file" }));
  h.discord.say(dc!.place, "111", "and now?");
  await h.run(3);
  const [file] = await h.sql`select path from files`;
  expect(prompts(h)[1]).toContain(catalogLine("agentLateFile", { kind: "file", name: "list.pdf", path: file.path }));
}, SLOW);

test("[MS26] every attached file reaches the chat, whatever it is: a voice note, a photo, a file sent as a file, a sticker, a live photo's still and video, on Telegram and on Discord, and a Discord forward's and sticker's files", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { telegram: 501, discord: "111" });
  await h.start();
  const voice = h.telegram.say(501, 501, "", { voice: true });
  const photo = h.telegram.say(501, 501, "the receipt", { photo: true });
  const doc = h.telegram.say(501, 501, "the lease", { document: "lease.pdf" });
  const sticker = h.telegram.say(501, 501, "", { sticker: true });
  const live = h.telegram.say(501, 501, "the waves", { live: true });
  h.discord.say(dc!.place, "111", "two files", { files: [{ name: "plan.pdf", type: "application/pdf" }, { name: "garden.png", type: "image/png" }] });
  h.discord.say(dc!.place, "111", "", { voice: true, files: [{ name: "voice-message.ogg", type: "audio/ogg" }] });
  h.discord.say(dc!.place, "111", "", { stickers: [{ id: "300000000000000001", name: "Wave", format_type: 1 }] });
  h.discord.say(dc!.place, "111", "", { forward: { content: "grandma's cake", files: [{ name: "recipe.jpg", type: "image/jpeg" }], stickers: [{ id: "300000000000000002", name: "Yum", format_type: 4 }] } });
  await h.run(8);
  const files = await h.sql`select kind, name, path from files order by id` as { kind: string; name: string; path: string }[];
  expect(files.map((f) => `${f.kind} ${f.name}`).sort()).toEqual([
    `voice voice-${voice.message_id}.ogg`, `photo photo-${photo.message_id}.jpg`, "file lease.pdf", `file sticker-${sticker.message_id}.webp`,
    `photo photo-${live.message_id}.jpg`, `file live_photo-${live.message_id}.mp4`,
    "file plan.pdf", "photo garden.png", "voice voice-message.ogg",
    "photo Wave.png", "photo recipe.jpg", "photo Yum.gif",
  ].sort());
  for (const f of files) expect(readFileSync(f.path, "utf8")).toStartWith("bytes of ");
  const read = prompts(h).join("\n");
  for (const f of files) expect(read).toContain(`[${f.kind === "voice" ? catalogLine("agentKindVoice") : f.kind} ${f.name}: ${f.path}]`);
  expect(read).toContain("grandma's cake");
}, SLOW);

test("[MS30] send a photo that takes 5 s to download, then \"what is this?\": the question waits behind it, and the answer is about the photo", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ conversation: true }] });
  await h.start();
  const photo = h.discord.say(general!.place, "111", "", { files: [{ name: "plant.jpg", type: "image/jpeg" }] });
  const question = h.discord.say(general!.place, "111", "what is this?");
  let release = () => {};
  h.discord.holdFile(photo.attachments[0]!.id, new Promise<void>((r) => { release = r; }));
  await h.run(5, ["file"]);
  expect((await h.message(photo.id)).acked_at).toBeNull();
  expect((await h.message(question.id)).acked_at).toBeNull();
  release();
  await h.run(4);
  const [p, q] = [await h.message(photo.id), await h.message(question.id)];
  expect(new Date(p.answered_at).getTime()).toBeLessThanOrEqual(new Date(q.acked_at).getTime());
  expect(prompts(h)[0]).toContain("[photo plant.jpg: ");
  expect(prompts(h)[1]).toContain("what is this?");
  expect(p.files_missing).toBe(false);
}, SLOW);

test("[MS30] send a photo whose download fails, then a text: nothing is answered for the file wait, then the photo goes on marked missing with 1 line, the text next; when the photo arrives 1 line says so and it goes with the next message", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  h.script({ steps: [{ conversation: true }] });
  await h.start();
  const photo = h.telegram.say(501, 501, "", { photo: true, failFile: 1000 });
  const text = h.telegram.say(501, 501, "is it ripe?");
  await h.run(59);
  expect((await h.message(String(photo.message_id))).acked_at).toBeNull();
  expect((await h.message(String(text.message_id))).acked_at).toBeNull();
  expect(h.t.engines.calls()).toEqual([]);
  await h.run(3);
  expect((await h.message(String(photo.message_id))).files_missing).toBe(true);
  expect(prompts(h)[0]).toContain(catalogLine("agentFileMissing", { kind: "photo", name: `photo-${photo.message_id}.jpg` }));
  expect(prompts(h)[1]).toContain("is it ripe?");
  expect((await h.said("telegram", 501))[0]).toBe(catalogLine("lineFileMissing", { kind: catalogLine("kindPhoto") }));
  expect((await h.said("telegram", 501)).filter((p) => lineLike("lineFileMissing").test(p)).length).toBe(1);
  // The download works at the next try.
  h.telegram.files.get(`photo-${photo.message_id}`)!.fail = 0;
  await h.run(61);
  expect((await h.said("telegram", 501)).at(-1)).toBe(catalogLine("lineFileArrived", { kind: catalogLine("kindPhoto") }));
  expect(h.t.engines.calls().length).toBe(2);
  h.telegram.say(501, 501, "and now?");
  await h.run(3);
  const [file] = await h.sql`select path from files`;
  expect(prompts(h)[2]).toContain(catalogLine("agentLateFile", { kind: "photo", name: `photo-${photo.message_id}.jpg`, path: file.path }));
}, SLOW);

test("[MS30][MS25] a late photo taken by a turn its login refused stays that message's: its retry once the login works brings it again", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  h.script({ steps: [{ conversation: true }] });
  await h.start();
  const photo = h.telegram.say(501, 501, "", { photo: true, failFile: 1000 });
  await h.run(62);
  expect((await h.message(String(photo.message_id))).files_missing).toBe(true);
  h.telegram.files.get(`photo-${photo.message_id}`)!.fail = 0;
  await h.run(61);
  expect((await h.said("telegram", 501)).at(-1)).toBe(catalogLine("lineFileArrived", { kind: catalogLine("kindPhoto") }));
  const late = `[photo photo-${photo.message_id}.jpg from an earlier message, downloaded late: `;
  // The engine takes the prompt, then its login is refused: the message waits for the login (MS25).
  h.script({ steps: [{ refuse: { claude: "authentication_failed" } }] });
  const held = h.telegram.say(501, 501, "and now?");
  await h.run(4);
  expect((await h.message(String(held.message_id))).held).toBe("login");
  expect(prompts(h).at(-1)).toContain(late);
  // Logged in again: the retry of the same message still carries the photo.
  h.script({});
  await h.run(5 * 60);
  expect((await h.message(String(held.message_id))).delivered_at).not.toBeNull();
  expect(prompts(h).at(-1)).toContain(late);
}, SLOW);

test("[MS02][MS30] a late photo waits for its owner's next message; another person's rejected message cannot consume it", async () => {
  const h = await chatHome();
  const { id: mara } = await h.person("Mara Lind", { telegram: 501 });
  const { id: jon } = await h.person("Jon Lind", { telegram: 502 });
  const kitchen = await h.chat(mara, "discord", "kitchen");
  await h.sql`insert into accounts (platform, account, person) values ('discord', '111', ${mara}), ('discord', '222', ${jon})`;
  h.script({ steps: [{ conversation: true }] });
  await h.start();
  const photo = h.discord.say(kitchen.place, "111", "", { files: [{ name: "plant.jpg", type: "image/jpeg", fail: 1000 }] });
  h.discord.say(kitchen.place, "111", "is it ripe?");
  await h.run(63);
  expect((await h.message(photo.id)).files_missing).toBe(true);
  h.discord.fileFails(photo.attachments[0]!.id, 0);
  await h.run(61);
  const [file] = await h.sql`select path from files where path is not null`;
  const late = catalogLine("agentLateFile", { kind: "photo", name: "plant.jpg", path: file.path });
  const foreign = h.discord.say(kitchen.place, "222", "what's for dinner?");
  await h.run(3);
  expect(await h.message(foreign.id)).toBeUndefined();
  expect(prompts(h).at(-1)).not.toContain("what's for dinner?");
  expect(prompts(h).at(-1)).not.toContain(late);
  h.discord.say(kitchen.place, "111", "and now?");
  await h.run(3);
  expect(prompts(h).at(-1)).toContain("and now?");
  expect(prompts(h).at(-1)).toContain(late);
}, SLOW);

test("[MS30] a download that does not come holds up no other chat: another chat's photo is fetched and answered meanwhile", async () => {
  const h = await chatHome({ pool: 2 });
  const { id: mara } = await h.person("Mara Lind", { telegram: 501 });
  const chats = [await h.chat(mara, "discord", "garden"), await h.chat(mara, "discord", "kitchen"), await h.chat(mara, "discord", "attic")];
  await h.sql`insert into accounts (platform, account, person) values ('discord', '111', ${mara})`;
  await h.start();
  const stuck = h.discord.say(chats[0]!.place, "111", "", { files: [{ name: "slow.jpg", type: "image/jpeg" }] });
  h.discord.holdFile(stuck.attachments[0]!.id, new Promise<void>(() => {}));
  const others = chats.slice(1).map((c) => h.discord.say(c.place, "111", "look", { files: [{ name: "a.jpg", type: "image/jpeg" }, { name: "b.pdf", type: "application/pdf" }] }));
  h.telegram.say(501, 501, "", { photo: true });
  await h.run(4, ["file"]);
  for (const m of others) expect((await h.message(m.id)).delivered_at).not.toBeNull();
  expect((await h.message(stuck.id)).acked_at).toBeNull();
  expect((await h.sql`select count(*)::int as n from messages where delivered_at is not null`)[0].n).toBe(3);
}, SLOW);

test("the store (seam 1) takes overlapping work one statement or transaction at a time, however a query is started, and keeps Bun's own SQL contract: helpers stay synchronous, a query keeps .values()", async () => {
  const h = await chatHome({ pool: 4 });
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  const helper = h.sql([general!.id]) as unknown as { then?: unknown };
  expect(helper.then).toBeUndefined();
  expect(await h.sql`select id from chats where id in ${h.sql([general!.id])}`.values()).toEqual([[general!.id]]);
  // A transaction renames the chat and holds it a moment before it commits. Every query started after it, by any of
  // Bun's ways of starting one, waits its turn and reads the new name; one that ran beside it would read the old.
  const name = () => h.sql`select name from chats where id = ${general!.id}`;
  const seen = (rows: any) => (rows as { name: string }[])[0]!.name;
  const tx = h.sql.begin(async (t) => { await t`update chats set name = 'Moved' where id = ${general!.id}`; await t`select pg_sleep(0.2)`; });
  const executed = name().execute();
  const file = join(h.t.root, "name.sql");
  writeFileSync(file, "select name from chats where id = $1");
  const got = await Promise.all([
    name().then(seen),
    name().catch(() => []).then(seen),
    name().finally(() => {}).then(seen),
    (name() as any).run().then(seen),
    Promise.resolve(executed).then(seen),
    h.sql.unsafe("select name from chats where id = $1", [general!.id]).then(seen),
    h.sql.transaction(async (t) => seen(await t`select name from chats where id = ${general!.id}`)),
    h.sql.file(file, [general!.id]).then(seen),
  ]);
  await tx;
  expect([...got]).toEqual(Array(8).fill("Moved"));
  // A reserved connection would run outside the line: the store refuses one.
  expect(await h.sql.reserve().then(() => "reserved", (e: Error) => e.message)).toBe("The Hub's store takes no reserved connection: its statements go one at a time.");
  expect(await h.sql`select nothing_here`.catch((e: Error) => e.message)).toContain("nothing_here");
  expect(await (h.sql`select nothing_here`.finally(() => {}) as Promise<unknown>).catch((e: Error) => e.message)).toContain("nothing_here");
}, SLOW);

test("[MS30] the file wait decides only when the message goes on: a download slower than it runs to its end, and a Discord file whose address expired is fetched again from its message", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  await h.start();
  // A download that takes 90 s, past the 60 s file wait: the message goes on without it, and the file still comes.
  const slow = h.discord.say(general!.place, "111", "", { files: [{ name: "big.mov", type: "video/quicktime" }] });
  let done = () => {};
  h.discord.holdFile(slow.attachments[0]!.id, new Promise<void>((r) => { done = r; }));
  await h.run(62, ["file"]);
  expect((await h.message(slow.id)).files_missing).toBe(true);
  await h.run(28, ["file"]);
  done();
  await h.run(2);
  expect((await h.sql`select tries, saved_at from files where name = 'big.mov'`)[0]).toMatchObject({ tries: 1 });
  expect((await h.said("discord", general!.place)).at(-1)).toBe(catalogLine("lineFileArrived", { kind: "-# the file" }));
  // A download that fails, then its address expires: the next try reads the message for a new one, and it comes.
  const late = h.discord.say(general!.place, "111", "the plan", { files: [{ name: "plan.pdf", type: "application/pdf", fail: 1 }] });
  await h.run(2);
  h.discord.expire(late.attachments[0]!.id);
  await h.run(61);
  const [saved] = await h.sql`select path from files where name = 'plan.pdf'`;
  expect(saved.path).not.toBeNull();
  expect(h.discord.requests.some((r) => r.method === "GET" && r.path.endsWith(`/messages/${late.id}`))).toBe(true);
}, SLOW);

test("[MS29] Discord chats are read side by side, a chat with a recent message every second and every other chat every 5 seconds; Telegram waits on the platform, so a message arrives as it is sent", async () => {
  const h = await chatHome();
  const { id: mara, discord: busy } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  const quiet = await h.chat(mara, "discord", "quiet");
  await h.start();
  h.discord.say(busy!.place, "111", "hi");
  await h.run(1);
  const reads = (place: string) => h.discord.requests.filter((r) => r.method === "GET" && r.path.endsWith(`/channels/${place}/messages`)).length;
  const before = [reads(busy!.place), reads(quiet.place)];
  await h.run(10);
  expect([reads(busy!.place) - before[0]!, reads(quiet.place) - before[1]!]).toEqual([10, 2]);
  // No read of Discord stays open; each is one request.
  const tg = h.telegram.requests.filter((r) => r.method === "getUpdates");
  expect(tg.length).toBeGreaterThan(0);
  expect(tg.every((r) => r.body.timeout === 25)).toBe(true);
  // A Telegram message is stored without the clock moving: the read waiting on the platform brings it.
  const m = h.telegram.say(501, 501, "now");
  for (let i = 0; i < 200 && !(await h.message(String(m.message_id))); i++) await Bun.sleep(10);
  expect(await h.message(String(m.message_id))).toBeDefined();
}, SLOW);

test("[MS29] typing shows within 1 to 2 s of a message, while another chat's read hangs, and while the message waits for its file or for an earlier turn", async () => {
  const h = await chatHome();
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  const stuck = await h.chat(mara, "discord", "stuck");
  const photos = await h.chat(mara, "discord", "photos");
  const gate = join(h.t.root, "gate.json");
  h.script({ steps: [{ wait: gate }, { text: "done" }] });
  // Every chat read each second, as a chat with a recent message is.
  setting(h, { slowRead: 1 });
  await h.start();
  await h.run(1);
  // The read of one chat hangs; a long turn runs in General; a photo in another chat does not download.
  let release = () => {};
  h.discord.holdRead(stuck.place, new Promise<void>((r) => { release = r; }));
  h.discord.say(general!.place, "111", "a long task");
  await h.run(2, ["read", "turn"]);
  const typing = (place: string) => h.discord.requests.filter((r) => r.method === "POST" && r.path.endsWith(`/channels/${place}/typing`)).map((r) => r.at);
  const sentAt = h.t.clock.now().getTime();
  const next = h.discord.say(general!.place, "111", "and meanwhile?");
  const photo = h.discord.say(photos.place, "111", "", { files: [{ name: "slow.jpg", type: "image/jpeg" }] });
  h.discord.holdFile(photo.attachments[0]!.id, new Promise<void>(() => {}));
  await h.run(2, ["read", "turn", "file"]);
  // Both were taken in and show typing within 2 s, though neither has reached its engine.
  for (const [m, place] of [[next, general!.place], [photo, photos.place]] as const) {
    // The other reads are not held, so their messages are in as soon as the fake answers.
    expect((await until(h, m.id, () => true))?.acked_at).toBeNull();
    for (let i = 0; i < 100 && !typing(place).length; i++) await Bun.sleep(10);
    expect(typing(place).some((at) => at > sentAt && at - sentAt <= 2000)).toBe(true);
  }
  writeFileSync(gate, "[]");
  release();
}, SLOW);

test("the chats run as one of the Hub's services (seam 4): rendered with the others, started, checked and stopped through the services seam, and a message sent meanwhile is answered", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  const hub = { bun: process.execPath, cli: CLI };
  expect(renderServices("linux", h.t.home, hub).map((r) => r.part)).toEqual(["database", "board", "chats", "repair"]);
  expect(renderServices("linux", h.t.home, hub).find((r) => r.part === "chats")!.text).toContain(`ExecStart=${process.execPath} ${CLI} chats --home ${h.t.home.root}`);
  expect(await h.t.services.running("chats")).toBe(false);
  expect(await h.t.services.start("chats")).toBe("started");
  expect(await h.t.services.running("chats")).toBe(true);
  expect(await h.t.services.start("chats")).toBe("running");
  h.telegram.say(501, 501, "are you a service?");
  // The answer, once its status card is in the store too: the card is the Hub's own line beside it.
  for (let i = 0; i < 1500 && JSON.stringify(await h.said("telegram", 501)) !== JSON.stringify(["answered on opus"]); i++) await Bun.sleep(10);
  expect((await h.said("telegram", 501))).toEqual(["answered on opus"]);
  await h.t.services.stop("chats");
  expect(await h.t.services.running("chats")).toBe(false);
  // The turn it ran left no folder of its own behind.
  expect(readdirSync(join(h.t.root, "imprnt-hub-turns"))).toEqual([]);
}, SLOW);

test("[MS27] when the main machine comes back, each chat's messages sent meanwhile are fetched; after more than 24 hours, General names the hours that may be missing on Telegram", async () => {
  const h = await chatHome();
  const { discord: general } = await h.person("Mara Lind", { discord: "111" });
  await h.person("Sam Okafor", { telegram: 502 });
  await h.start();
  await h.run(1);
  await h.stop();
  const sent = [1, 2, 3].map((i) => h.discord.say(general!.place, "111", `while down ${i}`));
  // Down for 30 hours.
  h.t.clock.advance(30 * 3_600_000);
  await h.sql`update bots set read_at = ${new Date(h.t.clock.now().getTime() - 30 * 3_600_000)} where platform = 'telegram'`;
  await h.start();
  await h.run(8);
  for (const m of sent) expect((await h.message(m.id)).delivered_at).not.toBeNull();
  // A chat registered while the Hub was down and never read yet: everything since it was registered is read, however
  // many pages it takes, and none is lost.
  const { id: kit } = await h.person("Kit Moss", {});
  const fresh = await h.chat(kit, "discord", "kit-general");
  await h.sql`insert into accounts (platform, account, person) values ('discord', '333', ${kit})`;
  await h.stop();
  const many = Array.from({ length: 150 }, (_, i) => h.discord.say(fresh.place, "333", `note ${i}`));
  await h.start({ parts: { read: true, turns: false, post: false } });
  await h.run(2);
  const stored = await h.sql`select platform_id from messages where chat = ${fresh.id} order by id` as { platform_id: string }[];
  expect(stored.map((r) => r.platform_id)).toEqual(many.map((m) => m.id));
  // The night's harvest may have its own line there by now.
  expect((await h.said("telegram", 502)).filter((t) => !t.includes("harvest"))).toEqual([catalogLine("lineOutage", { start: "2026-11-30 09:00", end: "2026-12-01 15:00", lost: "2026-11-30 15:00" })]);
  // Only people on Telegram are told.
  expect((await h.said("discord", general!.place)).every((p) => !p.includes("was down"))).toBe(true);
}, SLOW);

test("[MS18] a long answer is posted in parts, at most 2000 characters on Discord and 4096 on Telegram, in order", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  const long = Array.from({ length: 100 }, (_, i) => `Step ${i}: stir the pot slowly and taste it again.`).join("\n");
  h.script({ steps: [{ text: long }] });
  await h.start();
  h.discord.say(dc!.place, "111", "the recipe?");
  h.telegram.say(501, 501, "the recipe?");
  await h.run(3);
  const d = (await h.said("discord", dc!.place));
  const t = (await h.said("telegram", 501));
  expect(d.length).toBe(3);
  expect(t.length).toBe(2);
  for (const p of d) expect(p.length).toBeLessThanOrEqual(2000);
  for (const p of t) expect(p.length).toBeLessThanOrEqual(4096);
  expect(d.join("\n")).toBe(long);
  expect(t.join("\n")).toBe(long);
  // One paragraph of 3,000 characters on Discord: two messages, each ending between words, and no file.
  const paragraph = Array.from({ length: 400 }, (_, i) => `word${String(i).padStart(4, "0")}`).join(" ").slice(0, 2999) + ".";
  expect(paragraph.length).toBe(3000);
  h.script({ steps: [{ text: paragraph }] });
  h.discord.say(dc!.place, "111", "all of it in one go?");
  await h.run(3);
  const two = (await h.said("discord", dc!.place)).slice(3);
  expect(two.length).toBe(2);
  for (const p of two) expect(p.length).toBeLessThanOrEqual(2000);
  expect(two.join(" ")).toBe(paragraph);
  expect(h.discord.postedFiles(dc!.place)).toEqual([]);
}, SLOW);

test("[MS28] ask for an answer with a quote longer than 2000 characters on Discord: every message holds a complete quote", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const quote = Array.from({ length: 60 }, (_, i) => `> clause ${i}: the tenant keeps the garden tidy and the gate shut`).join("\n");
  h.script({ steps: [{ text: `Here is the clause:\n${quote}\nThat is all.` }] });
  await h.start();
  h.discord.say(dc!.place, "111", "quote the lease");
  await h.run(3);
  const posts = (await h.said("discord", dc!.place));
  const quoted = posts.filter((p) => p.startsWith(">"));
  expect(quoted.length).toBeGreaterThan(1);
  for (const q of quoted) for (const l of q.split("\n")) expect(l).toStartWith("> clause ");
  expect(quoted.join("\n")).toBe(quote);
}, SLOW);

test("[MS18][MS28] what cannot fit a post unchanged goes as a file with one line saying so; on Telegram a quote and a code block come as Telegram's own, a four-backtick block holding a three-backtick one whole on both platforms, and the Hub's lines stay plain", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  const link = `https://example.org/${"x".repeat(2100)}`;
  h.script({ steps: [{ text: `The link:\n${link}\nThat is it.` }] });
  await h.start();
  h.discord.say(dc!.place, "111", "the link?");
  await h.run(3);
  expect((await h.said("discord", dc!.place))).toEqual(["The link:", `-# ${catalogLine("lineAsFile")}`, "That is it."]);
  expect(h.discord.postedFiles(dc!.place)).toEqual([{ name: "answer.txt", text: link, caption: `-# ${catalogLine("lineAsFile")}` }]);
  // The answer's own post, whether the turn's status card was first posted before it or after it.
  const lastPost = async () => {
    const cards = new Set((await h.sql`select platform_id from cards` as { platform_id: string | null }[]).map((r) => r.platform_id));
    return h.telegram.sent.filter((m) => m.chat === "501" && !cards.has(String(m.message_id))).at(-1)!;
  };
  h.script({ steps: [{ text: "Here:\n> keep the gate shut\n> and the dog in\n```sh\nls -la\n```\nDone." }] });
  h.telegram.say(501, 501, "the rules?");
  await h.run(3);
  const sent = (await lastPost());
  expect(sent.text).toBe("Here:\nkeep the gate shut\nand the dog in\nls -la\nDone.");
  expect(sent.entities).toEqual([
    { type: "blockquote", offset: 6, length: 33 },
    { type: "pre", offset: 40, length: 6, language: "sh" },
  ]);
  // Bold, links and code within a line come as Telegram's own too; a mark that is not closed stays as typed.
  h.script({ steps: [{ text: "**Yes, [here](https://example.org/a_(b)).** Run `ls **`, 2 ** 3\n> **so** it is" }] });
  h.telegram.say(501, 501, "bold?");
  await h.run(3);
  const rich = (await lastPost());
  expect(rich.text).toBe("Yes, here. Run ls **, 2 ** 3\nso it is");
  expect(rich.entities).toEqual([
    { type: "bold", offset: 0, length: 10 }, { type: "text_link", offset: 5, length: 4, url: "https://example.org/a_(b)" }, { type: "code", offset: 15, length: 5 },
    { type: "bold", offset: 29, length: 2 }, { type: "blockquote", offset: 29, length: 8 },
  ]);
  // A four-backtick block that holds a three-backtick example is one block: posted unchanged on Discord, and on
  // Telegram one pre block with the example's lines whole inside it.
  const example = ["````md", "Write it so:", "```js", "let a = 1;", "```", "````"].join("\n");
  h.script({ steps: [{ text: `Example:\n${example}\nDone.` }] });
  h.discord.say(dc!.place, "111", "an example?");
  h.telegram.say(501, 501, "an example?");
  await h.run(3);
  expect((await h.said("discord", dc!.place)).at(-1)).toBe(`Example:\n${example}\nDone.`);
  const pre = (await lastPost());
  expect(pre.text).toBe("Example:\nWrite it so:\n```js\nlet a = 1;\n```\nDone.");
  expect(pre.entities).toEqual([{ type: "pre", offset: 9, length: "Write it so:\n```js\nlet a = 1;\n```".length, language: "md" }]);
  // A part that is only marks would be empty as Telegram shows it, which it refuses: it goes as written.
  h.script({ steps: [{ text: "```\n```" }] });
  h.telegram.say(501, 501, "an empty block?");
  await h.run(3);
  expect((await lastPost())).toMatchObject({ text: "```\n```" });
  // A Hub line goes as written, with no formatting.
  h.script({ steps: [{ text: "" }] });
  h.telegram.say(501, 501, "and?");
  await h.run(3);
  const line = (await lastPost());
  expect(line).toMatchObject({ text: catalogLine("lineEmptyAnswer") });
  expect(line.entities).toBeUndefined();
}, SLOW);

test("[MS19] an empty answer becomes a line that says so", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ text: "  " }] });
  await h.start();
  const m = h.discord.say(dc!.place, "111", "anything?");
  await h.run(3);
  expect((await h.said("discord", dc!.place))).toEqual([`-# ${catalogLine("lineEmptyAnswer")}`]);
  expect((await h.message(m.id)).delivered_at).not.toBeNull();
}, SLOW);

test("[MS04][CT09] an engine that exits without a completion stamps neither acked nor started and asks before carrying on", async () => {
  // Claude's per-message process exits without any stream event, so neither step was observed.
  const h = await chatHome({ preset: OPUS });
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ silent: true }] });
  await h.start();
  const m = h.discord.say(dc!.place, "111", "anything?");
  await h.run(4);
  expect((await h.said("discord", dc!.place))).toEqual([catalogLine("cutAsks", { agent: "Claude Code", broke: catalogLine("brokeEngine"), effects: catalogLine("cutNoAction") })]);
  const row = await h.message(m.id);
  expect(stampsOf(row).map((x) => x !== null)).toEqual([true, false, false, false, false]);
  expect(h.t.engines.calls().length).toBe(1);
}, SLOW);

for (const preset of [
  { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" },
  DEFAULT_PRESET,
] as const) test(`[MS04][MS19] ${preset.engine}'s empty session reply acknowledges the prompt but stamps no work or answer`, async () => {
  const h = await chatHome({ preset });
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  // The protocol completes the request with usage but no text or tool step.
  h.script({ steps: [] });
  await h.start();
  const m = h.discord.say(dc!.place, "111", "anything?");
  await h.run(4);
  expect(await h.said("discord", dc!.place)).toEqual([`-# ${catalogLine("lineEmptyAnswer")}`]);
  expect(stampsOf(await h.message(m.id)).map((x) => x !== null)).toEqual([true, true, false, false, false]);
  expect(h.t.engines.calls()).toHaveLength(1);
}, SLOW);

releaseTest("[MS20] a failed post is tried again with no end: the first wait is 30 s, and each wait doubles, to at most Retry most", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  setting(h, { retryMost: 2 });
  await h.start();
  const tries: number[] = [];
  // The answer's post fails six times; the status card beside it is no post of the answer.
  h.discord.onPost = (_c, content) => {
    if (content !== "answered on opus") return;
    tries.push(h.t.clock.now().getTime());
    if (tries.length <= 6) h.discord.failing = { status: 503, times: 1 };
  };
  h.discord.say(dc!.place, "111", "hello");
  await h.run(500);
  const start = tries[0]!;
  // 30, 60, 120, then 120 again: Retry most is 2 minutes here. The seventh try lands.
  expect(tries.map((x) => (x - start) / 1000)).toEqual([0, 30, 90, 210, 330, 450, 570].slice(0, tries.length));
  expect(tries.length).toBe(6);
  await h.run(130);
  // The answer lands first; the line that said it was not through yet follows it.
  expect((await h.said("discord", dc!.place))[0]).toBe("answered on opus");
}, SLOW);

releaseTest("[MS21] after 5 failed tries one line tells the person in their entry chat, and the tries go on; a post that may have landed says so", async () => {
  const h = await chatHome();
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  const recipes = await h.chat(mara, "discord", "recipes");
  await h.start();
  h.discord.failing = { status: 403, times: 1000, message: "Missing Permissions", channel: recipes.place };
  h.discord.say(recipes.place, "111", "soup?");
  await h.run(30 + 60 + 120 + 240 + 6);
  expect((await h.said("discord", general!.place))).toEqual([`-# ${catalogLine("lineNotDelivered", { chat: "recipes", cause: "403 Missing Permissions" })}`]);
  const [post] = await h.sql`select tries from posts where chat = ${recipes.id} and kind = 'answer'`;
  expect(post.tries).toBe(5);
  await h.run(480);
  expect((await h.sql`select tries from posts where chat = ${recipes.id} and kind = 'answer'`)[0].tries).toBe(6);
  expect((await h.said("discord", general!.place)).length).toBe(1);
  // A failure after which the platform may hold the post says it is unconfirmed.
  const garden = await h.chat(mara, "discord", "garden");
  h.discord.failing = { status: 502, times: 1000, message: "Bad Gateway", channel: garden.place };
  h.discord.say(garden.place, "111", "frost tonight?");
  await h.run(30 + 60 + 120 + 240 + 6);
  expect((await h.said("discord", general!.place)).at(-1)).toBe(`-# ${catalogLine("lineMaybeLanded", { chat: "garden", cause: "502 Bad Gateway" })}`);
}, SLOW);

test("[MS22] parts arrive in order, and nothing overtakes a part not delivered yet", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const long = Array.from({ length: 100 }, (_, i) => `Step ${i}: stir the pot slowly and taste it again.`).join("\n");
  h.script({ steps: [{ text: long }] });
  await h.start();
  h.discord.failing = { status: 503, times: 2 };
  h.discord.say(dc!.place, "111", "the recipe?");
  await h.run(3);
  h.script({ steps: [{ text: "Short answer." }] });
  h.discord.say(dc!.place, "111", "and the next?");
  await h.run(100);
  const posts = (await h.said("discord", dc!.place));
  expect(posts.length).toBe(4);
  expect(posts.slice(0, 3).join("\n")).toBe(long);
  expect(posts[3]).toBe("Short answer.");
}, SLOW);

test("[MS18][MS23] a Hub line longer than one post is stored in parts that each fit one, every line of each still grey, the lead on the first", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const [chat] = await h.sql`select * from chats where id = ${dc!.id}`;
  const handover = Array.from({ length: 60 }, (_, i) => `Point ${i}: the plan for the garden beds and the frost cover.`).join("\n");
  const oneLine = Array.from({ length: 400 }, () => "seedling").join(" ");
  await storeLine(h.sql, undefined, chat, "lineHandover", { chat: "recipes", handover }, h.t.clock.now());
  await storeLine(h.sql, undefined, chat, "lineHandover", { chat: "recipes", handover: oneLine }, h.t.clock.now());
  await h.start();
  await h.run(5);
  const posts = await h.said("discord", dc!.place);
  expect(posts.length).toBeGreaterThan(3);
  for (const p of posts) {
    expect(p.length).toBeLessThanOrEqual(2000);
    for (const l of p.split("\n")) expect(l).toStartWith("-# ");
  }
  const words = posts.map((p) => p.split("\n").map((l) => l.slice(3)).join("\n"));
  const first = words.findIndex((p) => p.startsWith("recipes starts fresh from this summary:") && p.includes("Point 0:"));
  expect(first).toBe(0);
  const second = words.findIndex((p, i) => i > 0 && p.startsWith("recipes starts fresh from this summary:"));
  expect(words.slice(0, second).join("\n")).toBe(catalogLine("lineHandover", { chat: "recipes", handover: handover }));
  // A line longer than a post ends between its words.
  expect(words[second]).toBe("recipes starts fresh from this summary:");
  expect(words.slice(second + 1).join(" ")).toBe(oneLine);
  expect(await h.sql`select 1 from posts where delivered_at is null`).toHaveLength(0);
}, SLOW);

test("[MS20][MS22][MS33] a post the platform refuses for its own form is tried no more, stays undelivered, holds up nothing behind it, and one short line takes its place; that line refused too is only logged", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const at = h.t.clock.now();
  await h.sql`insert into posts (chat, kind, text, stored_at, next_try_at) values (${dc!.id}, 'lineHandover', ${"x ".repeat(1300)}, ${at}, ${at}), (${dc!.id}, 'lineCompacted', 'compacted', ${at}, ${at})`;
  await h.start();
  await h.run(3);
  expect(await h.said("discord", dc!.place)).toEqual(["compacted", `-# ${catalogLine("linePostRefused")}`]);
  const [refused] = await h.sql`select tries, cause, refused_at, delivered_at from posts where kind = 'lineHandover'`;
  expect([refused.tries, refused.cause, refused.refused_at !== null, refused.delivered_at]).toEqual([1, "400 Invalid Form Body", true, null]);
  await h.run(1000);
  expect((await h.sql`select tries from posts where kind = 'lineHandover'`)[0].tries).toBe(1);
  expect(await h.said("discord", dc!.place)).toEqual(["compacted", `-# ${catalogLine("linePostRefused")}`]);
  // The line refused in its turn is logged and tried no more, and no line follows it.
  await h.sql`insert into posts (chat, kind, text, stored_at, next_try_at) values (${dc!.id}, 'linePostRefused', ${"y ".repeat(1300)}, ${h.t.clock.now()}, ${h.t.clock.now()})`;
  await h.run(1000);
  expect(await h.said("discord", dc!.place)).toEqual(["compacted", `-# ${catalogLine("linePostRefused")}`]);
  expect((await h.sql`select tries, refused_at from posts where kind = 'linePostRefused' order by id` as any[]).map((p) => [p.tries, p.refused_at !== null])).toEqual([[0, false], [1, true]]);
  expect(await h.sql`select 1 from posts where delivered_at is null and refused_at is null`).toHaveLength(0);
  expect(readFileSync(join(h.t.home.logs, "hub.log"), "utf8").match(/was rejected as invalid and will not be retried/g)).toHaveLength(2);
}, SLOW);

test("[MS23] the Hub's own lines are small grey lines on Discord, with a bold lead when they matter; on Telegram plain short lines", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111", telegram: 501 });
  h.script({ steps: [{ text: "" }] });
  await h.start();
  h.discord.say(dc!.place, "111", "hi");
  h.telegram.say(501, 501, "hi");
  await h.run(3);
  expect((await h.said("discord", dc!.place))).toEqual([`-# ${catalogLine("lineEmptyAnswer")}`]);
  expect((await h.said("telegram", 501))).toEqual([catalogLine("lineEmptyAnswer")]);
  h.discord.say(dc!.place, "777", "who are you");
  await h.run(2);
  expect((await h.said("discord", dc!.place)).at(-1)).toStartWith("-# **Alarm:** Someone outside the household wrote to the bot");
}, SLOW);

releaseTest("[X14] a message is on disk before the Hub takes it in, and only Hub code posts, from the store, what an agent handed it", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ text: "Stored first." }] });
  const seen: { stored: boolean; message: boolean }[] = [];
  h.discord.onPost = async (channel, content) => {
    // The status card is the Hub's own, never an agent's text: only the answer is looked at.
    if (content !== "Stored first.") return;
    const stored = (await h.sql`select 1 from posts where text = ${content} and chat = (select id from chats where place = ${channel})`).length > 0;
    const message = (await h.sql`select 1 from messages where text = 'remember this'`).length > 0;
    seen.push({ stored, message });
  };
  // The answer is stored while nothing posts: the platform has none of it.
  await h.start({ parts: { read: true, turns: true, post: false } });
  const m = h.discord.say(dc!.place, "111", "remember this");
  await h.run(3);
  expect((await h.message(m.id)).answered_at).not.toBeNull();
  expect((await h.sql`select text from posts`).map((p: any) => p.text)).toEqual(["Stored first."]);
  expect((await h.said("discord", dc!.place))).toEqual([]);
  await h.stop();
  await h.start({ parts: { read: false, turns: false, post: true } });
  await h.run(1);
  expect((await h.said("discord", dc!.place))).toEqual(["Stored first."]);
  expect(seen).toEqual([{ stored: true, message: true }]);
  // The engine has no way to post by itself: no bot token reaches it.
  expect(h.t.engines.calls().some((c) => JSON.stringify(c.env).includes(h.discord.token))).toBe(false);
}, SLOW);

test("[X26] quiet hours and important line types are set per person on the Board; meanwhile only answers to that person's own messages and their important lines reach them; the rest is held and sent unchanged when the quiet hours end", async () => {
  const h = await chatHome();
  const { id: maraId, discord: mara } = await h.person("Mara Lind", { discord: "111" });
  const { id: samId } = await h.person("Sam Okafor", { telegram: 502 });
  // Set on the Board's Settings page, where each of the household's people has their own form. The clock is at 09:00
  // in the household's zone.
  const b = await testBoard(h.t);
  const page = (await b.settings()).text;
  expect(page).toContain("Mara Lind");
  expect(page).toContain("Sam Okafor");
  expect((await b.post("/people/quiet", { person: String(maraId), quiet: "08:00-09:05" })).text).toContain(catalogLine("settingsSaved"));
  expect((await b.post("/people/quiet", { person: String(samId), quiet: "08:00-09:05", important: "lineStranger" })).text).toContain(catalogLine("settingsSaved"));
  expect((await b.post("/people/quiet", { person: String(samId), quiet: "late" })).text).toContain(catalogLine("badQuiet"));
  h.script({ steps: [{ text: "Yes, at ten." }] });
  await h.start();
  // Each person asks in their own chat; Mara also has a stranger alarm and background work.
  h.discord.say(mara!.place, "666", "anyone home?");
  h.discord.say(mara!.place, "111", "Is the plumber coming?");
  await h.run(3);
  h.script({ steps: [{ text: "For Sam: the bins go out tonight." }] });
  h.telegram.say(502, 502, "When are the bins?");
  await h.run(3);
  h.script({ steps: [{ text: "The weekly report." }] });
  await storeBackground(h.sql, mara!.id, "Write the weekly report", h.t.clock.now());
  await h.run(3);
  expect((await h.said("discord", mara!.place))).toEqual(["Yes, at ten."]);
  expect((await h.said("telegram", 502))).toEqual([`Alarm: ${catalogLine("lineStranger", { platform: "Discord", name: "user666" })}`, "For Sam: the bins go out tonight."]);
  h.t.clock.advance(5 * 60_000);
  await h.run(2);
  expect((await h.said("discord", mara!.place))).toEqual([
    "Yes, at ten.",
    `-# **Alarm:** ${catalogLine("lineStranger", { platform: "Discord", name: "user666" })}`,
    "The weekly report.",
  ]);
}, SLOW);

releaseTest("[X35] one cause, one line: when Discord fails for several of a person's chats, they are told once, in a line that names every chat, and a chat the same cause reaches later adds no second line", async () => {
  const h = await chatHome();
  const { id: mara } = await h.person("Mara Lind", { telegram: 501 });
  const chats = [await h.chat(mara, "discord", "recipes"), await h.chat(mara, "discord", "garden"), await h.chat(mara, "discord", "taxes")];
  await h.sql`insert into accounts (platform, account, person) values ('discord', '111', ${mara})`;
  await h.start();
  h.discord.failing = { status: 503, times: 10_000 };
  for (const c of chats) h.discord.say(c.place, "111", `a question for ${c.name}`);
  await h.run(30 + 60 + 120 + 240 + 6);
  expect((await h.said("telegram", 501))).toEqual(["An answer in recipes, garden and taxes may show twice: 503 Service Unavailable."]);
  // The outage goes on: another chat reaches its fifth failed try well after the line, and nobody is told again.
  const later = await h.chat(mara, "discord", "holidays");
  h.discord.say(later.place, "111", "where to in May?");
  await h.run(30 + 60 + 120 + 240 + 6);
  expect((await h.sql`select tries from posts where chat = ${later.id}`)[0].tries).toBeGreaterThanOrEqual(5);
  expect((await h.said("telegram", 501)).length).toBe(1);
}, SLOW);

test("[X40] General gets only what needs the person and cannot wait: a warning that can wait stays on the Board, the alarm of an unknown account goes to General", async () => {
  const h = await chatHome();
  const { id: mara, telegram: general } = await h.person("Mara Lind", { telegram: 501 });
  await h.start();
  // Two warnings that can wait: a message sent twice, and an engine missing on its machine.
  const m = h.telegram.say(501, 501, "hello");
  await h.run(3);
  h.telegram.again(m);
  rmSync(join(h.t.bin, "claude"));
  h.telegram.say(501, 501, "are you there?");
  await h.run(3);
  expect((await warningsOf(h, "message-twice")).length).toBe(1);
  expect((await warningsOf(h, "engine-missing")).length).toBe(1);
  expect((await h.said("telegram", 501))).toEqual(["answered on opus"]);
  // A line that can wait is refused at the door to General.
  await expect(toGeneral(h.sql, {}, mara, "lineFileMissing", { kind: catalogLine("kindPhoto") }, h.t.clock.now())).rejects.toThrow("stays on the Board");
  h.telegram.say(-100777, 999, "let me in");
  await h.run(3);
  expect((await h.said("telegram", 501)).at(-1)).toStartWith("Alarm: Someone outside the household wrote to the bot on Telegram");
  expect(general).toBeDefined();
}, SLOW);

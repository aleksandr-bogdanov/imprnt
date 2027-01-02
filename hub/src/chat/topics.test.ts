import { afterEach, expect, test } from "bun:test";
import { line } from "../text/catalog.ts";
import { doneAll } from "../test-home.ts";
import { isTopic } from "./telegram.ts";
import { appFor } from "./runtime.ts";
import { chatHome, type ChatHome } from "./test-chats.ts";
import { chatNamed, ownTurn, tool, until } from "./test-lifecycle.ts";

// Topics in a person's private chat with the bot (CH02 CH09 CH25 CH37 CH52 CH53 CH61 CH63), on the fake Telegram.

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const SAM = 502;

async function sam(topics = true): Promise<{ h: ChatHome; id: number; general: { id: number } }> {
  const h = await chatHome();
  h.telegram.bot.has_topics_enabled = topics;
  const p = await h.person("Sam Okafor", { telegram: SAM });
  await h.start();
  await h.run(1);
  return { h, id: p.id, general: p.telegram! };
}

/** Presses a button, by its label, of the newest open question of a kind, where it was posted. */
async function press(h: ChatHome, kind: string, label: string): Promise<string> {
  let q: any;
  expect(await until(h, async () => !!(q = (await h.sql`select * from questions where kind = ${kind} and state = 'open' and platform_id is not null order by id desc limit 1`)[0]))).toBe(true);
  const m = h.telegram.sent.find((x) => String(x.message_id) === q.platform_id)!;
  h.telegram.press(m.chat, m.message_id, SAM, h.telegram.buttons(m.message_id).find((b) => b.label === label)!.id);
  await h.run(1, ["turn"]);
  return m.chat;
}

/** Recipes, asked in the General and approved there, until its agent answered its brief. */
async function recipes(h: ChatHome, id: number, general: number): Promise<{ id: number; place: string }> {
  await tool(await ownTurn(h, general, id, "make a topic for recipes"), "chat_new", { name: "Recipes", brief: "Plan the dinners" });
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  return (await chatNamed(h, "Recipes"))!;
}

test("[CH02][CH03][CH07] a new chat asked on Telegram is a topic in the same private chat: refused while the bot has topics off, then made on Approve, with everything of it posted there", async () => {
  const { h, id, general } = await sam(false);
  const ctx = await ownTurn(h, general.id, id, "make a topic for recipes");
  expect(await tool(ctx, "chat_new", { name: "Recipes" })).toEqual({ refused: true, text: line("topicsOff") });
  expect(await h.sql`select 1 from questions`).toEqual([]);
  // Switched on in BotFather: the next ask works, with no restart.
  h.telegram.bot.has_topics_enabled = true;
  const chat = await recipes(h, id, general.id);
  expect([...h.telegram.topics]).toEqual([[chat.place, "Recipes"]]);
  expect(h.telegram.posts(chat.place)[0]).toBe(line("lineBrief", { brief: "Plan the dinners" }));
  expect(await until(h, () => h.telegram.posts(SAM).includes(line("lineChatMade", { chat: "Recipes", machine: h.t.machine })))).toBe(true);

  // What is written there reaches that agent, and its card, typing and answer come back there; the General hears none of it.
  const before = h.telegram.posts(SAM);
  h.script({ steps: [{ text: "Soup on Monday." }] });
  const asked = h.telegram.say(chat.place, SAM, "what is for Monday?");
  expect(await until(h, () => h.telegram.posts(chat.place).includes("Soup on Monday."))).toBe(true);
  expect((await h.message(String(asked.message_id))).chat).toBe(chat.id);
  expect(h.telegram.typingSeen.some((t) => t.chat === chat.place && t.kind === "typing")).toBe(true);
  expect(h.telegram.posts(SAM)).toEqual(before);
  const app = appFor(h.t.home, "telegram", h.telegram.token);
  await app.postFile(chat.place, "list.txt", "eggs", "The list");
  expect(h.telegram.sent.at(-1)).toMatchObject({ chat: chat.place, text: "The list", document: { name: "list.txt" } });

  // A question asked there is pressed there. Delete takes the topic with its messages, and the General says so (CH25 CH50).
  const gone = await tool(await ownTurn(h, chat.id, id, "delete this chat"), "chat_delete");
  expect(gone.refused).toBe(false);
  expect(await press(h, "delete", "✅ Approve")).toBe(chat.place);
  expect(await until(h, () => h.telegram.posts(SAM).includes(line("lineDeleted", { name: "Recipes" })))).toBe(true);
  expect(h.telegram.topics.size).toBe(0);
}, SLOW);

test("[CH02] a message and a press outside a topic stay with their chat, a thread of replies in a group too", async () => {
  const h = await chatHome();
  const app = appFor(h.t.home, "telegram", h.telegram.token);
  h.telegram.say(SAM, SAM, "hello");
  h.telegram.say(-77, SAM, "a reply", { thread: 9 });
  const posted = await app.post(String(SAM), "Pick", { buttons: [{ id: "q:1:1:0", label: "Yes" }] });
  h.telegram.press(SAM, Number((posted as { id: string }).id), SAM, "q:1:1:0");
  const read = await app.read(null, null);
  expect(read.messages.map((m) => m.place)).toEqual([String(SAM), "-77"]);
  expect(read.presses!.map((p) => p.place)).toEqual([String(SAM)]);
  expect(h.telegram.requests.find((r) => r.method === "sendMessage")!.body).not.toHaveProperty("message_thread_id");
}, SLOW);

test("[CH02] a topic Telegram opened by itself for a message outside every topic is no chat: the General reads the message and answers in the General", async () => {
  const { h, general } = await sam();
  const own = h.telegram.topic(SAM, SAM, "what is for...", undefined, true);
  h.script({ steps: [{ text: "Soup." }] });
  h.telegram.say(own, SAM, "what is for dinner?");
  expect(await until(h, () => h.telegram.posts(SAM).includes("Soup."))).toBe(true);
  expect(Number((await h.sql`select chat from messages where kind = 'person'`)[0].chat)).toBe(Number(general.id));
  expect(await h.sql`select 1 from chats`).toHaveLength(1);
}, SLOW);

test("[CH09][CH52][CH56][CH63] a topic made by hand is a chat of its maker, with a free name; a rename by hand renames the chat, and one in words the topic", async () => {
  const { h, id } = await sam();
  const garden = h.telegram.topic(SAM, SAM, "Garden");
  h.script({ steps: [{ text: "In March." }] });
  h.telegram.say(garden, SAM, "when do I sow peas?");
  expect(await until(h, () => h.telegram.posts(garden).includes("In March."))).toBe(true);
  // The service message itself is no message to the agent.
  expect((await h.sql`select text from messages where kind = 'person'`)).toEqual([{ text: "when do I sow peas?" }]);

  const second = h.telegram.topic(SAM, SAM, "garden");
  expect(await until(h, async () => !!(await chatNamed(h, "garden 2")))).toBe(true);
  expect(h.telegram.topics.get(second)).toBe("garden 2");
  expect(await until(h, () => h.telegram.posts(SAM).includes(line("lineTopicByHandRenamed", { old: "garden", other: "Garden", new: "garden 2" })))).toBe(true);

  h.telegram.topic(SAM, SAM, "Allotment", garden);
  expect(await until(h, async () => (await chatNamed(h, "Allotment"))?.place === garden)).toBe(true);
  const chat = (await chatNamed(h, "Allotment"))!;
  await tool(await ownTurn(h, chat.id, id, "call this chat Peas"), "chat_rename", { name: "Peas" });
  expect(await until(h, () => h.telegram.topics.get(garden) === "Peas")).toBe(true);
  expect(await until(h, () => h.telegram.posts(garden).includes(line("chatRenamed", { old: "Allotment", new: "Peas" })))).toBe(true);
}, SLOW);

test("[CH37][CH30][CH53] a topic deleted by hand is found gone by the next post, which is not tried on; the General asks once, and Reconnect makes a new topic that gets what waited", async () => {
  const { h, id, general } = await sam();
  const chat = await recipes(h, id, general.id);
  h.telegram.topics.delete(chat.place);
  const sends = () => h.telegram.requests.filter((r) => r.method === "sendMessage" && r.body.message_thread_id === Number(chat.place.split(":")[1])).length;
  const before = sends();
  await h.sql`insert into posts (chat, kind, text, stored_at, next_try_at) values (${chat.id}, 'answer', 'Dinner is at 7.', ${h.t.clock.now()}, ${h.t.clock.now()})`;
  const asked = line("lineTopicGone", { name: "Recipes" });
  expect(await until(h, () => h.telegram.posts(SAM).includes(asked))).toBe(true);
  await h.run(30);
  expect(sends()).toBe(before + 1);
  expect(h.telegram.posts(SAM).filter((t) => t === asked)).toHaveLength(1);
  // Its messages went with it, so an edit of one has nothing left to change and is not tried on.
  const old = h.telegram.sent.find((m) => m.chat === chat.place)!.message_id;
  h.telegram.sent = h.telegram.sent.filter((m) => m.chat !== chat.place);
  expect(await appFor(h.t.home, "telegram", h.telegram.token).edit(chat.place, String(old), "late")).toMatchObject({ ok: false, gone: true });
  await press(h, "channel-gone", line("buttonReconnect"));
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))!.gone_at === null)).toBe(true);
  const now = (await chatNamed(h, "Recipes"))!;
  expect([now.id, now.place === chat.place, h.telegram.topics.get(now.place)]).toEqual([chat.id, false, "Recipes"]);
  expect(await until(h, () => h.telegram.posts(now.place).includes("Dinner is at 7.") && h.telegram.posts(now.place).includes(line("lineTopicReconnected", { chat: "Recipes" })))).toBe(true);
}, SLOW);

test("[CH34][CH61] a topic whose making got no answer is said as not known, and only Retry makes another; what is written in the lost one goes to the General", async () => {
  const { h, id, general } = await sam();
  h.telegram.loseTopicAnswer = true;
  await tool(await ownTurn(h, general.id, id, "make a topic for recipes"), "chat_new", { name: "Recipes" });
  await press(h, "new-chat", "✅ Approve");
  const failed = line("lineStepFailed", { chat: "Recipes", step: line("stepTopic"), cause: line("causeTopicNoAnswer") });
  expect(await until(h, () => h.telegram.posts(SAM).includes(failed))).toBe(true);
  await h.run(10);
  const [lost] = [...h.telegram.topics.keys()];
  expect(h.telegram.topics.size).toBe(1);
  h.telegram.say(lost!, SAM, "anyone here?");
  expect(await until(h, async () => Number((await h.sql`select chat from messages where text = 'anyone here?'`)[0]?.chat) === Number(general.id))).toBe(true);
  await press(h, "retry", line("buttonRetry"));
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  const chat = (await chatNamed(h, "Recipes"))!;
  expect([isTopic(chat.place), chat.place === lost, h.telegram.topics.size]).toEqual([true, false, 2]);
}, SLOW);

import { afterEach, expect, test } from "bun:test";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import type { Clock } from "../clock.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import { openApps, startChats } from "./runtime.ts";
import { chatHome, runUntil, type ChatHome } from "./test-chats.ts";

// Page 201's waits as the status card names them, and the Board's two warnings about waits.

// Room for the chats to stop when a failing test left a turn running: no cluster is left behind.
afterEach(doneAll, 60_000);

const SLOW = 180_000;

const warningsOf = async (h: ChatHome, kind: string) => (await h.sql`select * from warnings where kind = ${kind}`) as any[];

/**
 * The machine "attic" running its chats' turns, beside the main machine's reading and posting. `sleep(true)` puts it
 * to sleep: its own steps, its beat among them, stop, and the turn it runs goes on.
 */
async function attic(h: ChatHome): Promise<(asleep: boolean) => void> {
  let asleep = false;
  const clock: Clock = { now: () => h.t.clock.now(), every: (ms, fn) => h.t.clock.every(ms, () => { if (!asleep) fn(); }) };
  const chats = startChats({
    home: h.t.home, sql: h.sql, clock, machine: "attic", log: h.t.log, apps: await openApps(h.t.home, h.sql), parts: { read: false, turns: true, post: false },
    turn: { home: h.t.home, programs: h.t.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: h.t.work },
  });
  onDone(() => chats.stop({ endTurns: true }));
  return (on) => { asleep = on; };
}

test("[MS13][MS14][MS07] each sender's own late limits, also in another person's chat: the card appears once a limit passes, for acked and for started from when the message came, and after the first step only for a stretch with no step; it names the reason and no other line is posted", async () => {
  const h = await chatHome();
  // Discord chats are private to their person (CH02), so Sam writes in Mara's shared Telegram group.
  const { id: maraId } = await h.person("Mara Lind", { telegram: 501 });
  const { id: samId } = await h.person("Sam Okafor", { telegram: 502 });
  const group = await h.chat(maraId, "telegram", "family group");
  await h.sql`update people set ack_limit = 5, start_limit = 20, step_limit = 15 where id = ${samId}`;
  // Nothing takes the message: the main machine reads and posts, and runs no turn yet.
  await h.start({ parts: { read: true, turns: false, post: true } });
  // Sam writes in Mara's chat: his own limits hold for his message, not hers, which are 30, 60 and 600 s.
  const s = { id: String(h.telegram.say(Number(group.place), 502, "Hello?").message_id) };
  const came = new Date((await runUntil(h, s.id, () => true)).received_at).getTime();
  await h.run(Math.round((came + 4000 - h.t.clock.now().getTime()) / 1000));
  expect(await h.card(s.id)).toBeNull();
  await h.run(1);
  expect((await h.card(s.id))!.text).toMatch(/^waiting · 5s · nothing recorded says why yet\. It stays queued and is answered in order, and this line updates when it moves\.$/);
  // Only the card: no other line in the chat.
  expect(await h.said("telegram", group.place)).toEqual([]);
  await h.stop();
  // Started: the engine takes the message and takes no step; Sam's 20 s count from when it came.
  const step = join(h.t.root, "step.json");
  h.script({ steps: [{ wait: step }] });
  await h.start();
  await runUntil(h, s.id, (r) => r.acked_at !== null);
  await h.run(Math.round((came + 19_000 - h.t.clock.now().getTime()) / 1000), ["turn"]);
  expect((await h.card(s.id))!.text).toMatch(/^working · \d+s$/);
  await h.run(1, ["turn"]);
  expect((await h.card(s.id))!.text).toMatch(/^working · \d+s · the Hub took it in and no answer is recorded yet\.$/);
  // After the first step, only a stretch of Sam's 15 s with no step.
  writeFileSync(step, JSON.stringify([{ tool: "Bash", input: { command: "make" } }, { wait: join(h.t.root, "end.json") }]));
  // Waited for on the wall clock: the step is stamped at the Hub's time it came, which must not move meanwhile.
  for (let i = 0; i < 500 && !(await h.sql`select 1 from cards where last_step_at is not null`).length; i++) await Bun.sleep(10);
  expect((await h.message(s.id)).started_at).not.toBeNull();
  await h.run(14, ["turn"]);
  expect((await h.card(s.id))!.text).not.toContain("the Hub took it in");
  expect(await warningsOf(h, "late-message")).toEqual([]);
  await h.run(2, ["turn"]);
  expect((await h.card(s.id))!.text).toMatch(/^running shell command · \d+s · the Hub took it in and no answer is recorded yet\.$/);
  // The Board counts as the card does: no step for Sam's step limit is a late message too.
  expect((await warningsOf(h, "late-message")).map((w) => w.what)).toEqual([{ key: "lateWhat", slots: { chat: "family group", stamp: { key: "stampStep" } } }]);
  writeFileSync(join(h.t.root, "end.json"), JSON.stringify([{ text: "Hi." }]));
  await runUntil(h, s.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[MS15][MS24][MS32] the reason is the first of the fixed list that holds, also when two hold at once: a machine out of touch before the session has it and before an earlier message first, each time it is out of touch, with Withdraw each time for a message nobody took", async () => {
  const h = await chatHome();
  const { id } = await h.person("Mara Lind", { discord: "111" });
  const away = await h.chat(id, "discord", "attic-chat");
  await h.sql`update chats set machine = 'attic' where id = ${away.id}`;
  h.discord.person("111", "Mara Lind");
  const first = join(h.t.root, "first.json");
  h.script({ steps: [{ wait: first }] });
  await h.start();
  const sleep = await attic(h);
  const one = h.discord.say(away.place, "111", "First job");
  await runUntil(h, one.id, (r) => r.acked_at !== null);
  const two = h.discord.say(away.place, "111", "Second job");
  await h.run(1, ["turn"]);
  // attic falls asleep while its turn runs, before any limit passes: the card says so at once, for the message the
  // session has and for the one behind it, the machine coming first of what holds.
  sleep(true);
  await h.run(11, ["turn"]);
  const machine = "attic, which runs this chat, is not in touch with the Hub";
  expect((await h.card(one.id))!.text).toMatch(new RegExp(`^-# working · \\d+s · ${machine}`));
  expect((await h.card(two.id))!.text).toMatch(new RegExp(`^-# waiting · \\d+s · ${machine}`));
  // Withdraw is only for a message nobody took: the one the session has gets none.
  expect((await h.card(one.id))!.buttons.map((b) => b.label)).toEqual(["Stop"]);
  expect((await h.card(two.id))!.buttons.map((b) => b.label)).toEqual(["Withdraw"]);
  // attic back: what holds next shows, the earlier message for the second, the session for the first.
  sleep(false);
  await h.run(20, ["turn"]);
  expect((await h.card(two.id))!.text).toMatch(/^-# waiting · 3\ds · still answering your previous message in this chat\.$/);
  await h.run(30, ["turn"]);
  expect((await h.card(one.id))!.text).toMatch(/^-# working · [^·]+ · the Hub took it in and no answer is recorded yet\.$/);
  // attic falls asleep a second time: the machine is said again at once, with Withdraw again for the one nobody took.
  sleep(true);
  await h.run(11, ["turn"]);
  expect((await h.card(one.id))!.text).toMatch(new RegExp(`^-# working · [^·]+ · ${machine}`));
  expect((await h.card(two.id))!.text).toMatch(new RegExp(`^-# waiting · [^·]+ · ${machine}`));
  expect((await h.card(two.id))!.buttons.map((b) => b.label)).toEqual(["Withdraw"]);
  sleep(false);
  writeFileSync(first, JSON.stringify([{ text: "Done." }]));
  await runUntil(h, two.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[MS16] each limit speaks once per message, also after a restart: no second card, and a limit that passed once does not speak again", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.start({ parts: { read: true, turns: false, post: true } });
  const m = h.discord.say(dc!.place, "111", "Hello?");
  await h.run(31);
  const card = (await h.card(m.id))!;
  expect(card.text).toContain("nothing recorded says why yet");
  // The posting side restarts: the card stays the one it was, and nothing is posted again.
  await h.stop();
  await h.start({ parts: { read: true, turns: false, post: true } });
  await h.run(5);
  expect((await h.sql`select platform_id, spoke from cards`)).toEqual([{ platform_id: card.id, spoke: ["acked"] }]);
  expect(h.discord.messages.filter((x) => x.author.id === h.discord.bot.id).length).toBe(1);
  // The step limit speaks once: after a step comes and a second quiet stretch passes, no reason shows again.
  await h.stop();
  await h.sql`update people set step_limit = 10`;
  const go = join(h.t.root, "go.json");
  h.script({ steps: [{ tool: "Bash", input: { command: "a" } }, { wait: go }] });
  await h.start();
  await runUntil(h, m.id, (r) => r.started_at !== null);
  await h.run(11, ["turn"]);
  expect((await h.card(m.id))!.text).toContain("the Hub took it in and no answer is recorded yet.");
  writeFileSync(go, JSON.stringify([{ tool: "Bash", input: { command: "b" } }, { wait: join(h.t.root, "go2.json") }]));
  for (let i = 0; i < 300 && !(await h.sql`select 1 from cards where events @> '[{"name": "Bash", "input": {"command": "b"}}]'::jsonb`).length; i++) await Bun.sleep(10);
  await h.run(15, ["turn"]);
  expect((await h.card(m.id))!.text).not.toContain("the Hub took it in");
  expect((await h.sql`select spoke from cards`)[0].spoke).toEqual(["acked", "step"]);
  writeFileSync(join(h.t.root, "go2.json"), JSON.stringify([{ text: "Done." }]));
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
}, SLOW);

test("[MS17][MS07] a wait no fact explains says so on the card, and the Board warns of it and of the late message, in words that follow the stamp, until the message moves on; a cause the Hub recorded is said instead", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  await h.start({ parts: { read: true, turns: false, post: true } });
  const m = h.discord.say(dc!.place, "111", "Hello?");
  await h.run(62);
  expect((await h.card(m.id))!.text).toContain("nothing recorded says why yet. It stays queued and is answered in order, and this line updates when it moves.");
  expect((await warningsOf(h, "unknown-wait")).map((w) => w.what)).toEqual([{ key: "unknownWaitWhat", slots: { chat: "General Mara Lind" } }]);
  expect((await warningsOf(h, "late-message")).map((w) => w.what)).toEqual([{ key: "lateWhat", slots: { chat: "General Mara Lind", stamp: { key: "stampAcked" } } }]);
  const status = (await b.get("/")).text;
  expect(status).toContain("A wait with no known reason: a message in General Mara Lind is waiting and the Hub found no known reason for it.");
  expect(status).toContain("A late message: a message in General Mara Lind has waited longer than its person's limit for the session to take it.");
  // The session takes it, past its limit for started too: the same warning now names that stamp.
  await h.stop();
  const go = join(h.t.root, "go.json");
  h.script({ steps: [{ wait: go }] });
  await h.start();
  await runUntil(h, m.id, (r) => r.acked_at !== null);
  await h.run(1, ["turn"]);
  expect((await warningsOf(h, "late-message")).map((w) => w.what)).toEqual([{ key: "lateWhat", slots: { chat: "General Mara Lind", stamp: { key: "stampStarted" } } }]);
  // The message moves on: both warnings go, and the history says so.
  writeFileSync(go, JSON.stringify([{ text: "Here." }]));
  await runUntil(h, m.id, (r) => r.delivered_at !== null);
  await h.run(1);
  expect(await warningsOf(h, "unknown-wait")).toEqual([]);
  expect(await warningsOf(h, "late-message")).toEqual([]);
  const gone = (await h.sql`select what from history where what->>'key' = 'historyGone'`).map((r: any) => r.what.slots.what.key);
  expect(gone.sort()).toEqual(["lateWhat", "unknownWaitWhat"]);
  // A delivery later than the person's delivery limit is a late message too.
  h.script({ steps: [{ text: "Late one." }] });
  h.discord.onPost = (_c, content) => { if (content === "Late one.") h.discord.failing = { status: 503, times: 1 }; };
  const n = h.discord.say(dc!.place, "111", "Again?");
  await runUntil(h, n.id, (r) => r.answered_at !== null);
  await h.run(61);
  expect((await warningsOf(h, "late-message")).map((w) => w.what.slots.stamp.key)).toEqual(["stampDelivered"]);
  h.discord.onPost = null;
  await h.run(70);
  expect(await warningsOf(h, "late-message")).toEqual([]);
  // The chat's engine is missing on its machine: the card says the cause the turn recorded, and no wait is unexplained.
  rmSync(join(h.t.bin, "claude"));
  const o = h.discord.say(dc!.place, "111", "Still there?");
  await h.run(31);
  expect((await h.card(o.id))!.text).toMatch(/^-# waiting · 3\ds · Claude Code is missing on .+, so chats on it cannot start\.$/);
  expect(await warningsOf(h, "unknown-wait")).toEqual([]);
}, SLOW);

test("[MS24][MS32] a chat whose machine is out of touch says so on the card at once, with Withdraw for the person who sent it: a withdrawn message never reaches the agent, nor through a reply to it, a message deleted in Discord still does, and one a turn took is not withdrawn", async () => {
  const h = await chatHome();
  const { discord: dc } = await h.person("Mara Lind", { discord: "111" });
  await h.person("Sam Okafor", { discord: "222" });
  const away = await h.chat(1, "discord", "attic-chat");
  await h.sql`update chats set machine = 'attic' where id = ${away.id}`;
  await h.start();
  for (let i = 0; i < 500 && !h.discord.gateway.some((g) => g.identified); i++) await Bun.sleep(10);
  const m = h.discord.say(away.place, "111", "Water the plants at 6", { files: [{ name: "plants.jpg", type: "image/jpeg" }] });
  await h.run(2);
  const card = (await h.card(m.id))!;
  expect(card.text).toMatch(/^-# waiting · [0-2]s · attic, which runs this chat, is not in touch with the Hub: it is off, asleep or cannot reach it over the network\. Your message is kept and answered once attic is back\.$/);
  const row = await h.message(m.id);
  expect(card.buttons).toEqual([{ label: "Withdraw", id: `withdraw:${row.id}` }]);
  // Someone else's press does nothing; only they see a note.
  expect(await h.discord.press(card.id, "222", card.buttons[0]!.id)).toEqual({ answered: true, response: { type: 6 } });
  for (let i = 0; i < 100 && !h.discord.followups.length; i++) await Bun.sleep(10);
  expect(h.discord.followups).toEqual([{ content: "Only Mara Lind, who asked, can answer this, so your press does nothing.", flags: 64, allowed_mentions: { parse: [] } }]);
  expect((await h.message(m.id)).outcome).toBeNull();
  expect(await h.discord.press(card.id, "111", card.buttons[0]!.id)).toEqual({ answered: true, response: { type: 6 } });
  await h.run(2);
  expect((await h.message(m.id)).outcome).toBe("withdrawn");
  expect((await h.card(m.id))!).toEqual({ id: card.id, text: "-# **Withdrawn.** This message will not reach the agent.", buttons: [] });
  // A second message, deleted in Discord instead: the Hub never follows a delete, so it is answered once attic is back.
  const n = h.discord.say(away.place, "111", "Feed the cat");
  await h.run(2);
  h.discord.remove(n.id);
  // A reply to the withdrawn message brings neither its words nor its file.
  const reply = h.discord.say(away.place, "111", "And again at 7", { replyTo: m.id });
  await h.run(2);
  h.script({ steps: [{ text: "Done." }] });
  await attic(h);
  await runUntil(h, reply.id, (r) => r.answered_at !== null);
  await h.run(3);
  const prompts = h.t.engines.calls().map((c) => c.stdin).join("\n");
  expect(prompts).toContain("Feed the cat");
  expect(prompts).toContain("And again at 7");
  expect(prompts).not.toContain("Water the plants");
  expect(prompts).not.toContain("plants.jpg");
  expect((await h.message(m.id)).acked_at).toBeNull();
  // Once the agent has the message, Withdraw is gone.
  expect((await h.card(n.id))!.buttons).toEqual([]);
  // A message a turn has taken stays with the agent, though its engine has said nothing yet: a Withdraw then does nothing.
  h.script({ steps: [{ hang: true }] });
  const p = h.discord.say(away.place, "111", "Check the post");
  for (let i = 0; i < 300 && !(await h.message(p.id))?.taken; i++) { await h.run(1, ["turn"]); await Bun.sleep(10); }
  const took = await h.message(p.id);
  expect(await h.discord.press(card.id, "111", `withdraw:${took.id}`)).toEqual({ answered: true, response: { type: 6 } });
  await h.run(1, ["turn"]);
  expect((await h.message(p.id)).outcome).toBeNull();
  for (let i = 0; i < 300 && !h.t.engines.calls().some((c) => c.stdin.includes("Check the post")); i++) await Bun.sleep(10);
  expect(h.t.engines.calls().some((c) => c.stdin.includes("Check the post"))).toBe(true);
}, SLOW);

test("[MS32] a file that comes late for a withdrawn message never reaches the agent, not even with its sender's next message", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  // No engine on the machine yet: past the file wait the message goes on without its photo, and then waits, not taken.
  const claude = join(h.t.bin, "claude");
  const saved = await Bun.file(claude).text();
  rmSync(claude);
  await h.start();
  const photo = h.telegram.say(501, 501, "Is this mould?", { photo: true, failFile: 1000 });
  await h.run(62);
  const row = await h.message(String(photo.message_id));
  expect(row).toMatchObject({ files_missing: true, taken: false, acked_at: null });
  expect((await h.sql`select missed_by from files`)[0].missed_by).toBe(row.id);
  // Mara withdraws it; then the photo arrives, the engine is back, and she writes again.
  const line = h.telegram.sent.find((x) => x.text.includes("has not downloaded yet"))!;
  h.telegram.press(501, line.message_id, 501, `withdraw:${row.id}`);
  await h.run(2);
  expect((await h.message(String(photo.message_id))).outcome).toBe("withdrawn");
  h.telegram.files.get(`photo-${photo.message_id}`)!.fail = 0;
  writeFileSync(claude, saved);
  chmodSync(claude, 0o755);
  await h.run(61);
  expect((await h.sql`select path from files`)[0].path).not.toBeNull();
  const next = h.telegram.say(501, 501, "Never mind. What about the bread?");
  await runUntil(h, String(next.message_id), (r) => r.delivered_at !== null);
  const prompts = h.t.engines.calls().map((c) => c.stdin).join("\n");
  expect(prompts).toContain("What about the bread?");
  expect(prompts).not.toContain(`photo-${photo.message_id}`);
  expect(prompts).not.toContain("Is this mould?");
  expect((await h.sql`select went_with from files`)[0].went_with).toBeNull();
}, SLOW);

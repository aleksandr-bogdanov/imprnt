import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { Discord } from "./discord.ts";
import { postChat } from "./posts.ts";
import { cardUntil, chatHome, driven, runUntil, setting, type ChatHome } from "./test-chats.ts";
import { household, until } from "./test-lifecycle.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

// The log says what happened (X29): a wait for Discord's rate limit is a wait and a deleted card is settled, never a
// failure; a request that failed still is one.
afterEach(doneAll, 60_000);
const SLOW = 180_000;
const bounded = (work: Promise<unknown>) => Promise.race([work, Bun.sleep(1000)]);
const logged = (h: ChatHome) => readFileSync(join(h.t.home.logs, "hub.log"), "utf8");

for (const upkeep of ["General moved into Archive", "a duplicate channel name"] as const) test(`[X29] channel upkeep waits for ${upkeep} without logging failures`, async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5, logLevel: "debug" });
  const chat = upkeep === "General moved into Archive" ? mara.discord! : await h.chat(mara.id, "discord", "Recipes");
  if (!chat.general) await h.chat(mara.id, "discord", "Garden");
  const ch = h.discord.channels.get(chat.place)!;
  const change = () => { if (chat.general) ch.parent_id = h.folders!.archive; else ch.name = "Garden"; };
  const repaired = () => chat.general ? ch.parent_id === h.folders!.chats : ch.name !== "Garden";
  const path = `/channels/${chat.place}`;
  const patches = () => h.discord.requests.filter((r) => r.method === "PATCH" && r.path === `/api/v10${path}`);
  const before = patches().length;
  change();
  const reset = h.t.clock.now().getTime() + 35_000;
  h.discord.limits.push({ method: "PATCH", path, until: reset, remaining: 0, bucket: "channel-upkeep" });
  await h.run(15);
  expect(h.t.clock.now().getTime()).toBeLessThan(reset);
  expect(patches().length).toBe(before + 1); // One answered 429; subsequent attempts stay local.
  expect(repaired()).toBe(false);
  const during = logged(h);
  expect(during).toMatch(/ info A step of the chats waits \d+ s for Discord's rate limit to reset\./);
  expect(during).toMatch(/ debug A step of the chats waits \d+ s for Discord's rate limit to reset\./);
  expect(during).not.toMatch(lineLike("logStepFailed"));
  h.t.clock.advance(reset - h.t.clock.now().getTime());
  h.discord.failingChannelEdits = 1;
  expect(await until(h, () => h.discord.failingChannelEdits === 0)).toBe(true);
  expect(logged(h)).toContain(`warning ${line("logStepFailed", { reason: "Service Unavailable" })}`);
  expect(repaired()).toBe(false);
  expect(await until(h, repaired)).toBe(true);
  if (!chat.general) expect((await h.sql`select name from chats where id = ${chat.id}`)[0].name).toBe(ch.name);
}, SLOW);

test("[X29][MS29] reads held for Discord's rate limit are logged as waits, and a read that fails as a failure", async () => {
  const { h } = await household();
  setting(h, { channelRead: 5, slowRead: 2, logLevel: "debug" });
  await h.chat((await h.sql`select id from people`)[0].id, "discord", "Recipes");
  await h.run(1);
  const reset = h.t.clock.now().getTime() + 35_000;
  h.discord.limits.push({ method: "GET", path: `/guilds/${h.discord.guild.id}/channels`, until: reset, remaining: 0, bucket: "channels", global: true });
  for (let i = 0; i < 12; i++) { h.t.clock.advance(1000); await bounded(h.chats!.idle()); }
  expect(h.t.clock.now().getTime()).toBeLessThan(reset);
  const during = logged(h);
  // Discord answered the first read with its 429; the reads after it were held back by the Hub, with no request sent.
  expect(during).toMatch(/ info Reading discord waits \d+ s for its rate limit to reset\./);
  expect(during).toMatch(/ debug Reading discord waits \d+ s for its rate limit to reset\./);
  expect(during).not.toContain("Reading discord failed");
  h.t.clock.advance(reset - h.t.clock.now().getTime());
  h.discord.failingLists = 1;
  for (let i = 0; i < 6; i++) { h.t.clock.advance(1000); await bounded(h.chats!.idle()); }
  expect(logged(h)).toContain(`warning ${line("logReadFailed", { platform: "discord", reason: "Service Unavailable" })}`);
}, SLOW);

test("[X29][MS20] a post Discord answers with a 429 is logged as a wait, and a post that fails as a failure", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await h.start({ parts: { post: false } });
  const message = h.discord.say(chat.place, "111", "Plan dinner");
  await runUntil(h, message.id, (r) => r.answered_at !== null);
  await h.stop();
  const app = new Discord(h.discord.url, h.discord.token, h.t.clock);
  onDone(async () => { app.close(); });
  const deps = { sql: h.sql, clock: h.t.clock, log: h.t.log, settingsFile: h.t.home.settings, machine: h.t.machine, apps: { discord: app } };
  const path = `/channels/${chat.place}/messages`;
  h.discord.limits.push({ method: "POST", path, until: h.t.clock.now().getTime() + 5000, remaining: 0, bucket: "posts" });
  await bounded(postChat(deps, chat.id));
  expect(logged(h)).toContain(`info ${line("logPostWaits", { chat: "Recipes", seconds: "5" })}`);
  expect(logged(h)).not.toContain("Failed to send message in Recipes");
  h.t.clock.advance(5000);
  h.discord.failing = { status: 503, times: 1, channel: chat.place };
  await postChat(deps, chat.id);
  expect(logged(h)).toContain(`warning ${line("logPostFailed", { chat: "Recipes", count: "2", reason: "503 Service Unavailable" })}`);
}, SLOW);

test("[X29][PC02] a status card deleted in Discord is logged as settled, never as a failed post", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const finish = driven(h, [{ tool: "Read", input: { file_path: "notes.txt" } }]);
  await h.start();
  const message = h.discord.say(mara.discord!.place, "111", "hello");
  await cardUntil(h, message.id, (text) => text.includes("working") || text.includes("reading"));
  const card = await h.card(message.id);
  h.discord.remove(card!.id);
  finish([{ text: "Here is the answer." }]);
  await runUntil(h, message.id, (r) => !!r.delivered_at);
  await h.run(11, ["turn"]);
  expect((await h.sql`select k.settled from cards k join messages m on m.id = k.message where m.platform_id = ${message.id}`)[0].settled).toBe(true);
  expect(logged(h)).toMatch(/ info Stopped updating a Hub message in .+ because it was deleted\./);
  expect(logged(h)).not.toMatch(/Failed to send message in .+ after/);
}, SLOW);

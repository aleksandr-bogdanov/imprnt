import { afterEach, expect, test } from "bun:test";
import { runCheck } from "../check.ts";
import { doneAll, onDone } from "../test-home.ts";
import { chatNamed, household, ownTurn, press, tool, until } from "./test-lifecycle.ts";
import { chatHome, runUntil, setting } from "./test-chats.ts";

import { request } from "./lifecycle.ts";
import { Discord } from "./discord.ts";
import { keepCards } from "./cards.ts";
import { postChat } from "./posts.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

test("[IH15][PC10][PC11][CH09] optional Discord rights hold only their features", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const general = mara.discord!;
  const other = await h.chat(mara.id, "discord", "Recipes");
  const overwrites = h.discord.channels.get(general.place)!.permission_overwrites;
  // All feature rights in one channel: each needs its own warning, none can block another channel.
  // Manage Roles is required (archived chats need it), so it is not among them (IH15).
  overwrites.push({ id: h.discord.bot.id, type: 1, allow: "0", deny: String((1n << 6n) | (1n << 15n) | (1n << 4n)) });
  const check = () => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  await check();
  expect(await h.sql`select key from warnings where kind = 'bot-rights'`).toEqual([]);
  expect(await h.sql`select key from warnings where kind = 'bot-feature-rights'`).toHaveLength(3);
  const plain = h.discord.channel("garden", 0, h.folders!.chats, "111");
  const messages = [general, other].map((c) => h.discord.say(c.place, "111", "Plan dinner"));
  for (const m of messages) expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  expect(await h.card(messages[0]!.id)).not.toBeNull();
  expect(await until(h, async () => (await chatNamed(h, "garden"))?.place === plain.id)).toBe(true);
  setting(h, { whileWorking: "reaction" });
  const reaction = h.discord.say(general.place, "111", "Plan lunch");
  expect(await until(h, async () => !!(await h.message(reaction.id))?.delivered_at)).toBe(true);
  expect(h.discord.requests.filter((r) => r.path.includes(`/messages/${reaction.id}/reactions/`))).toHaveLength(0);
  overwrites.length = 0;
  await check();
  expect(await h.sql`select key from warnings where kind = 'bot-feature-rights'`).toEqual([]);
  const restored = h.discord.say(general.place, "111", "Plan breakfast");
  expect(await until(h, async () => !!(await h.message(restored.id))?.delivered_at)).toBe(true);
  expect(h.discord.requests.some((r) => r.method === "PUT" && r.path.includes(`/messages/${restored.id}/reactions/`))).toBe(true);
}, SLOW);

test("[MS27][MS29] missed messages finish across Discord pagination resets without repeating pages", async () => {
  const { h, mara } = await household({ start: false });
  const chat = mara.discord!;
  const messages = Array.from({ length: 250 }, (_, i) => h.discord.say(chat.place, "111", `Message ${i}`));
  await h.start({ parts: { read: true, turns: false, post: false } });
  const path = `/channels/${chat.place}/messages`;
  for (let window = 0; window < 3; window++) h.discord.limits.push({
    method: "GET", path, until: h.t.clock.now().getTime() + 6000 + window * 5000, remaining: 1, bucket: "read",
  });
  await h.run(15);
  expect(h.discord.requests.filter((r) => r.path.endsWith(path))).toHaveLength(3);
  expect((await h.sql`select count(*)::int as n from messages where chat = ${chat.id}`)[0].n).toBe(250);
  expect((await h.sql`select cursor from chats where id = ${chat.id}`)[0].cursor).toBe(messages.at(-1)!.id);
  const after = h.discord.requests.filter((r) => r.path.endsWith(path)).map((r) => r.query.after);
  expect(new Set(after).size).toBe(after.length);
}, SLOW);

test("[CH09] manual channel discovery finishes across Discord audit pagination resets", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const plain = h.discord.channel("garden", 0, h.folders!.chats, "111");
  for (let i = 0; i < 250; i++) h.discord.audit.unshift({ id: h.discord.id(), action_type: 10, target_id: h.discord.id(), user_id: h.discord.guild.owner_id });
  const path = `/guilds/${h.discord.guild.id}/audit-logs`;
  for (let window = 0; window < 3; window++) h.discord.limits.push({
    method: "GET", path, until: h.t.clock.now().getTime() + 6000 + window * 5000, remaining: 1, bucket: "audit",
  });
  await h.run(15);
  expect((await chatNamed(h, "garden"))?.place).toBe(plain.id);
  expect(Number((await chatNamed(h, "garden"))?.person)).toBe(Number(mara.id));
  const reads = h.discord.requests.filter((r) => r.path.endsWith(path));
  expect(reads).toHaveLength(3);
  expect(new Set(reads.map((r) => r.query.before ?? "")).size).toBe(3);
}, SLOW);

for (const mode of ["card", "reaction"] as const) for (const global of mode === "card" ? [false] : [false, true]) test(`[PC11][PC12][MS20] ${mode} cleanup preserves ${global ? "global" : "route"} Discord retry timing and counts only HTTP failures`, async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const chat = mara.discord!;
  setting(h, { whileWorking: mode, afterAnswer: mode === "card" ? "remove" : "line" });
  await h.start({ parts: { post: false } });
  const message = h.discord.say(chat.place, "111", "Plan dinner");
  expect((await runUntil(h, message.id, (r) => r.answered_at !== null)).answer).toBe("answered on opus");
  await h.stop();
  const app = new Discord(h.discord.url, h.discord.token, h.t.clock);
  app.useScheduler(h.t.clock);
  onDone(async () => app.close());
  const deps = { sql: h.sql, clock: h.t.clock, log: h.t.log, machine: h.t.machine, settingsFile: h.t.home.settings, apps: { discord: app } };
  const card = async () => (await h.sql`select k.* from cards k join messages m on m.id = k.message where m.platform_id = ${message.id}`)[0];
  await keepCards(deps, chat.id);
  await postChat(deps, chat.id);
  const id = mode === "card" ? (await card()).platform_id : message.id;
  const path = `/channels/${chat.place}/messages/${id}${mode === "reaction" ? `/reactions/${encodeURIComponent("⏳")}/@me` : ""}`;
  const reset = h.t.clock.now().getTime() + 1250;
  h.discord.limits.push({ method: "DELETE", path, until: reset, remaining: 0, bucket: "cleanup", global, bodyOnly: true });
  await keepCards(deps, chat.id);
  expect(await card()).toMatchObject({ tries: 1, settled: false });
  expect(new Date((await card()).next_try_at).getTime()).toBe(reset);
  const attempts = () => h.discord.requests.filter((r) => r.method === "DELETE" && r.path.endsWith(path));
  expect(attempts()).toHaveLength(1);
  // Even another caller of the cleanup gets a deferral, without an HTTP request or a fabricated failure.
  const deferred = mode === "card" ? await app.remove(chat.place, id) : await app.react(chat.place, id, "⏳", false);
  expect(deferred).toMatchObject({ ok: false, deferred: true, retryAt: new Date(reset) });
  h.t.clock.advance(1249);
  await keepCards(deps, chat.id);
  expect((await card()).tries).toBe(1);
  expect(attempts()).toHaveLength(1);
  h.t.clock.advance(1);
  await keepCards(deps, chat.id);
  expect(await card()).toMatchObject({ tries: 0, next_try_at: null, settled: true, hourglass: null });
  expect(attempts()).toHaveLength(2);
  if (mode === "card") expect(h.discord.messages.some((m) => m.id === id)).toBe(false);
  else expect(message.reactions).toEqual([]);
}, SLOW);

for (const global of [true, false]) test(`[X05][CH34][CH61] approved creation ${global ? "deferred by a known global limit" : "rejected with a route 429"} stays pending and finishes once`, async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "make a chat called Garden");
  expect((await tool(ctx, "chat_new", { name: "Garden" })).refused).toBe(false);
  await h.run(2);
  const path = `/guilds/${h.discord.guild.id}/channels`;
  const reset = h.t.clock.now().getTime() + 20000;
  h.discord.limits.push({ method: global ? "GET" : "POST", path, until: reset, remaining: 0, bucket: "creation", global });
  // Learn the global limit before approval; callbacks remain exempt, as on Discord.
  if (global) await h.run(5);
  const before = h.discord.requests.length;
  await press(h, "new-chat", "✅ Approve");
  await h.run(2);
  const chat = (await chatNamed(h, "Garden"))!;
  const step = async () => (await h.sql`select * from chat_steps where chat = ${chat.id} and step = 'channel'`)[0];
  expect(chat.place).toBeNull();
  expect(await step()).toMatchObject({ state: "todo", cause: line("causeDiscordRateLimited"), told: false });
  expect((await step()).result.unsure).not.toBe(true);
  expect(new Date((await step()).result.retryAt).getTime()).toBe(reset);
  const attempts = () => h.discord.requests.slice(before).filter((r) => r.method === "POST" && r.path.endsWith(path));
  expect(attempts()).toHaveLength(global ? 0 : 1);
  await h.run(5);
  expect(await h.sql`select id from questions where kind = 'retry'`).toEqual([]);
  expect(attempts()).toHaveLength(global ? 0 : 1);
  expect(await until(h, async () => (await chatNamed(h, "Garden"))?.state === "open", 30)).toBe(true);
  expect(attempts()).toHaveLength(global ? 1 : 2);
  expect([...h.discord.channels.values()].filter((c) => c.name === "Garden")).toHaveLength(1);
  expect((await h.sql`select count(*)::int as n from questions where kind = 'new-chat'`)[0].n).toBe(1);
  expect(await step()).toMatchObject({ state: "done", cause: null, result: { unsure: false } });
}, SLOW);

test("[CH53][X05] reconnect deferral never records an unattempted channel as uncertain", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.discord.removeChannel(chat.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  const path = `/guilds/${h.discord.guild.id}/channels`;
  h.discord.limits.push({ method: "GET", path, until: h.t.clock.now().getTime() + 15000, remaining: 0, bucket: "reconnect", global: true });
  await h.run(5);
  const before = h.discord.requests.length;
  const id = await request(h.sql, { chat: chat.id, kind: "reconnect", person: mara.id, at: h.t.clock.now() });
  await h.run(2);
  expect((await h.sql`select args from requests where id = ${id}`)[0].args.unsure).not.toBe(true);
  expect(h.discord.requests.slice(before).filter((r) => r.method === "POST" && r.path.endsWith(path))).toHaveLength(0);
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.gone_at === null)).toBe(true);
  expect(h.discord.requests.slice(before).filter((r) => r.method === "POST" && r.path.endsWith(path))).toHaveLength(1);
}, SLOW);

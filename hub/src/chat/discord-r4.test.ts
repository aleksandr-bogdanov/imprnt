import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { checkAddedPerson } from "./rights.ts";
import { blocked } from "./posts.ts";
import { chatNamed, household, read, startLife, until } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import { setting, type ChatHome } from "./test-chats.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const VIEW = 1n << 10n;
const MANAGE_ROLES = 1n << 28n;
const MANAGE_CHANNELS = 1n << 4n;

/** The server owner takes bits from the bot in one channel's own overwrite for it, keeping what it allows. */
function denyBot(h: ChatHome, channel: string, bits: bigint): void {
  const c = h.discord.channels.get(channel)!;
  const own = c.permission_overwrites.find(o => o.id === h.discord.bot.id);
  const allow = BigInt(own?.allow ?? 0) & ~bits, deny = BigInt(own?.deny ?? 0) | bits;
  c.permission_overwrites = [...c.permission_overwrites.filter(o => o.id !== h.discord.bot.id), { id: h.discord.bot.id, type: 1, allow: String(allow), deny: String(deny) }];
}
function allowBot(h: ChatHome, channel: string, bits: bigint): void {
  const c = h.discord.channels.get(channel)!;
  for (const o of c.permission_overwrites) if (o.id === h.discord.bot.id) o.deny = String(BigInt(o.deny) & ~bits);
}
const writes = (h: ChatHome, channel: string) => h.discord.requests.filter(r => r.method !== "GET" && r.path.includes(`/channels/${channel}`) && !r.path.includes("/messages")).length;
const reads = (h: ChatHome, channel: string) => h.discord.requests.filter(r => r.method === "GET" && r.path.endsWith(`/channels/${channel}`)).length;
const stored = async (h: ChatHome, kind: string) => Number((await h.sql`select count(*)::int as n from posts where kind = ${kind}`)[0].n);

test("[IH15][CH11] a Manage Roles denial or a hidden channel on one chat or on Archive touches only those chats", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const garden = await h.chat(mara.id, "discord", "Garden");
  const deny = (channel: string, bits: bigint) => {
    const c = h.discord.channels.get(channel)!;
    c.permission_overwrites = [...c.permission_overwrites.filter(o => o.id !== h.discord.bot.id), { id: h.discord.bot.id, type: 1, allow: "0", deny: String(bits) }];
  };
  deny(recipes.place, MANAGE_ROLES);
  deny(garden.place, VIEW);
  deny(h.folders!.archive, VIEW);
  await checkAddedPerson(h.t.home, h.sql, h.t.machine, h.t.clock.now());
  const warnings = await h.sql`select kind, what from warnings where kind in ('bot-rights', 'bot-feature-rights')` as { kind: string; what: unknown }[];
  const stopping = warnings.filter(w => w.kind === "bot-rights").map(w => JSON.stringify(w.what));
  // Only the hidden chat's own channel is a place the Hub cannot work in; nothing names the server as a whole.
  expect(stopping.length).toBe(1);
  expect(stopping[0]).toContain("Lind household · Garden");
  const named = (place: string) => warnings.filter(w => w.kind === "bot-feature-rights" && JSON.stringify(w.what).includes(place)).map(w => JSON.stringify(w.what));
  expect(named("Lind household · Recipes").some(w => w.includes("rightsRolesWhat") && w.includes("Manage Roles"))).toBe(true);
  expect(named("Lind household · Archive").length).toBeGreaterThan(0);
  expect(await blocked(h.sql, "discord", garden.place)).toBe(true);
  expect(await blocked(h.sql, "discord", recipes.place)).toBe(false);
  expect(await blocked(h.sql, "discord", mara.discord!.place)).toBe(false);
  // A right missing on the server itself still stops every chat there.
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~MANAGE_ROLES);
  await checkAddedPerson(h.t.home, h.sql, h.t.machine, h.t.clock.now());
  expect(await blocked(h.sql, "discord", mara.discord!.place)).toBe(true);
}, SLOW);

for (const moved of [false, true]) test(`[CH20][X35] a reopen Discord refuses for good ends once and the chat stays archived${moved ? ", its channel moved out of Archive by hand" : ""}`, async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  denyBot(h, chat.place, MANAGE_ROLES);
  if (moved) h.discord.channels.get(chat.place)!.parent_id = h.folders!.chats;
  else await request(h.sql, { chat: chat.id, kind: "reopen", from: mara.discord!.id, at: h.t.clock.now() });
  const where = moved ? chat.place : mara.discord!.place;
  const text = "Recipes stays archived, because Discord refused to unlock or move its channel (Missing Permissions)";
  expect(await until(h, () => read(h, where).some(s => s.includes(text)))).toBe(true);
  const before = writes(h, chat.place);
  await h.run(35);
  expect(writes(h, chat.place)).toBe(before);
  expect(await stored(h, "lineReopenRefused")).toBe(1);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  // Seeing the channel where the refusal left it is no new reopen.
  expect((await h.sql`select count(*)::int as n from requests where kind = 'reopen'`)[0].n).toBe(1);
  // Once the bot has the right again, a reopen opens it.
  allowBot(h, chat.place, MANAGE_ROLES);
  await request(h.sql, { chat: chat.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  expect(h.discord.write(chat.place, "111", "Back again")).not.toBeNull();
}, SLOW);

test("[CH25][X35] a delete Discord refuses for good finishes, and its one line says the channel stays in Discord", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  denyBot(h, chat.place, MANAGE_CHANNELS);
  await request(h.sql, { chat: chat.id, kind: "delete", at: h.t.clock.now() });
  const text = "its Discord channel, which stays there because Discord refused to delete it (Missing Permissions)";
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)))).toBe(true);
  expect(await chatNamed(h, "Recipes")).toBeUndefined();
  expect(h.discord.channels.has(chat.place)).toBe(true);
  const deletes = () => h.discord.requests.filter(r => r.method === "DELETE" && r.path.endsWith(`/channels/${chat.place}`)).length;
  expect(deletes()).toBe(1);
  await h.run(10);
  expect(deletes()).toBe(1);
  expect(read(h, mara.discord!.place).filter(s => s.includes("Recipes"))).toHaveLength(1);
}, SLOW);

for (const kind of ["archive", "reopen"] as const) test(`[CH15][CH20][CH37] ${kind} of a chat whose channel the bot cannot view ends once, says so in General, and does not read the channel each second`, async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  if (kind === "reopen") {
    await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
    expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  }
  const parent = h.discord.channels.get(chat.place)!.parent_id;
  denyBot(h, chat.place, VIEW);
  await request(h.sql, { chat: chat.id, kind, at: h.t.clock.now() });
  const text = kind === "archive" ? "Its channel was not moved into Archive, because the Hub's bot cannot view it in Discord." : "Recipes stays archived, because the Hub's bot cannot view its channel in Discord.";
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)))).toBe(true);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  const before = reads(h, chat.place);
  await h.run(30);
  // The channel list's own lookup of a missing channel, once each Channel read, is all that reads it.
  expect(reads(h, chat.place) - before).toBeLessThanOrEqual(7);
  expect(read(h, mara.discord!.place).filter(s => s.includes(text))).toHaveLength(1);
  // Shown again where the archive could not move it, the channel is no reopen.
  allowBot(h, chat.place, VIEW);
  await h.run(10);
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(parent);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  expect((await h.sql`select count(*)::int as n from requests where kind = 'reopen'`)[0].n).toBe(kind === "reopen" ? 1 : 0);
}, SLOW);

test("[CH53][CH11] a channel Reconnect made on an earlier pass is made private again before it is bound", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  h.discord.removeChannel(chat.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  // The archive protection's first write gets no answer, so the made channel waits for the next pass.
  h.discord.failingOverwrites = 1;
  const id = await request(h.sql, { chat: chat.id, kind: "reconnect", at: h.t.clock.now() });
  const made = async () => (await h.sql`select args->>'made' as made from requests where id = ${id}`)[0].made as string | null;
  expect(await until(h, async () => !!(await made()))).toBe(true);
  const channel = h.discord.channels.get((await made())!)!;
  // Someone who may change its overwrites clears them before that pass.
  channel.permission_overwrites = [];
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.gone_at === null)).toBe(true);
  expect((await chatNamed(h, "Recipes"))?.place).toBe(channel.id);
  expect(h.discord.effective(channel.id, "222") & VIEW).toBe(0n);
  expect(h.discord.effective(channel.id, "111") & VIEW).toBe(VIEW);
  expect(h.discord.write(channel.id, "111", "Read only")).toBeNull();
}, SLOW);

test("[CH09][X35] a refused hand-made channel's maker hears it once, across another role edit and a restart", async () => {
  const { h } = await household();
  setting(h, { channelRead: 5 });
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~MANAGE_ROLES);
  const channel = h.discord.channel("Garden", 0, h.folders!.chats, "111");
  const puts = () => h.discord.requests.filter(r => r.method === "PUT" && r.path.includes(`/channels/${channel.id}/`)).length;
  expect(await until(h, async () => await stored(h, "lineManualUnprotected") === 1)).toBe(true);
  const first = puts();
  // A role edit that gives the bot nothing: it may try again, and its maker hears nothing more.
  h.discord.role("Painters", 0n);
  await h.run(10);
  expect(puts()).toBeGreaterThan(first);
  expect(await stored(h, "lineManualUnprotected")).toBe(1);
  await h.stop();
  await startLife(h);
  await h.run(10);
  expect(await stored(h, "lineManualUnprotected")).toBe(1);
  expect(await chatNamed(h, "Garden")).toBeUndefined();
}, SLOW);

test("[IH15][CH25] a stopped chat's channel warning left after its delete stops no other chat on the server", async () => {
  const { h, mara } = await household();
  const garden = await h.chat(mara.id, "discord", "Garden");
  denyBot(h, garden.place, VIEW);
  await checkAddedPerson(h.t.home, h.sql, h.t.machine, h.t.clock.now());
  expect(await blocked(h.sql, "discord", garden.place)).toBe(true);
  expect(await blocked(h.sql, "discord", mara.discord!.place)).toBe(false);
  await request(h.sql, { chat: garden.id, kind: "delete", at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Garden")))).toBe(true);
  // The warning goes at the next check; until then it names a channel no chat holds, and General works on.
  expect((await h.sql`select 1 from warnings where kind = 'bot-rights' and key like ${`%:${garden.place}`}`).length).toBe(1);
  expect(await blocked(h.sql, "discord", mara.discord!.place)).toBe(false);
}, SLOW);

test("[CH20] a reopen whose folder was deleted since the archive brings the channel back to Chats", async () => {
  const { h, mara } = await household();
  const projects = h.discord.channel("Projects", 4);
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.discord.channels.get(chat.place)!.parent_id = projects.id;
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  h.discord.removeChannel(projects.id);
  await request(h.sql, { chat: chat.id, kind: "reopen", from: mara.discord!.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(h.folders!.chats);
  expect(await stored(h, "lineReopenRefused")).toBe(0);
}, SLOW);

test("[CH20][CH15][X35] a reopen whose move Discord refuses for Manage Channels ends once; the chat stays archived and a message there is acknowledged", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  denyBot(h, chat.place, MANAGE_CHANNELS);
  await request(h.sql, { chat: chat.id, kind: "reopen", from: mara.discord!.id, at: h.t.clock.now() });
  const text = "Recipes stays archived, because Discord refused to unlock or move its channel (Missing Permissions)";
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)))).toBe(true);
  const before = writes(h, chat.place);
  await h.run(30);
  expect(writes(h, chat.place)).toBe(before);
  expect(await stored(h, "lineReopenRefused")).toBe(1);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  // Its overwrites came back before the move was refused, so the channel takes a message, which waits for a reopen.
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(h.folders!.archive);
  const m = h.discord.write(chat.place, "111", "Can we make soup?")!;
  expect(m).not.toBeNull();
  expect(await until(h, () => read(h, chat.place).includes("This chat is archived. Reopen it on the Board to talk here."))).toBe(true);
  expect((await h.message(m.id))?.taken).toBe(false);
}, SLOW);

test("[CH15][CH11] an archive Discord refuses with another permanent answer than 403 ends once and names where the channel stayed", async () => {
  const { h, mara } = await household();
  for (let i = 0; i < 50; i++) h.discord.channel(`Kept ${i}`, 0, h.folders!.archive);
  const chat = await h.chat(mara.id, "discord", "Recipes");
  // The full Archive's successor cannot be made: Discord answers 400.
  h.discord.failingChannels = { status: 400, times: 1 };
  await request(h.sql, { chat: chat.id, kind: "archive", from: mara.discord!.id, at: h.t.clock.now() });
  const text = "Discord refused to move its channel into Archive";
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)))).toBe(true);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  const posts = () => h.discord.requests.filter(r => r.method === "POST" && r.path.endsWith("/channels")).length;
  const before = posts();
  await h.run(20);
  expect(posts()).toBe(before);
  expect(read(h, mara.discord!.place).filter(s => s.includes(text))).toHaveLength(1);
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(h.folders!.chats);
}, SLOW);

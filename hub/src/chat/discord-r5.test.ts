import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { chatNamed, household, ownTurn, press, read, startLife, tool, until } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import { setting, type ChatHome } from "./test-chats.ts";
import { checkAddedPerson } from "./rights.ts";
import { said } from "../text/said.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const VIEW = 1n << 10n;
const MANAGE_CHANNELS = 1n << 4n;
const MANAGE_ROLES = 1n << 28n;

/** The bot's rights warnings after a check, as the Board shows them. */
async function warnings(h: ChatHome): Promise<string[]> {
  await checkAddedPerson(h.t.home, h.sql, h.t.machine, h.t.clock.now());
  return (await h.sql`select what from warnings where kind in ('bot-rights', 'bot-feature-rights')` as { what: any }[]).map(w => said(w.what)).sort();
}

/** The server owner takes bits from the bot in one channel's own overwrite for it, keeping what it allows. */
function denyBot(h: ChatHome, channel: string, bits: bigint): void {
  const c = h.discord.channels.get(channel)!;
  const own = c.permission_overwrites.find(o => o.id === h.discord.bot.id);
  const allow = BigInt(own?.allow ?? 0) & ~bits, deny = BigInt(own?.deny ?? 0) | bits;
  c.permission_overwrites = [...c.permission_overwrites.filter(o => o.id !== h.discord.bot.id), { id: h.discord.bot.id, type: 1, allow: String(allow), deny: String(deny) }];
}
/** The owner gives the bits back in the bot's own overwrite. */
function allowBot(h: ChatHome, channel: string, bits: bigint): void {
  const c = h.discord.channels.get(channel)!;
  for (const o of c.permission_overwrites) if (o.id === h.discord.bot.id) { o.deny = String(BigInt(o.deny) & ~bits); o.allow = String(BigInt(o.allow) | bits); }
}

for (const hidden of [false, true]) test(`[CH25][CH09][CH23] a hand-made chat's channel Discord refused to delete${hidden ? ", hidden from the bot and shown again," : ""} is never bound again, and its old messages are not answered again`, async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const garden = h.discord.channel("Garden", 0, h.folders!.chats, "111");
  expect(await until(h, async () => (await chatNamed(h, "Garden"))?.place === garden.id, 40)).toBe(true);
  h.script({ steps: [{ text: "Friday it is." }] });
  const m = h.discord.say(garden.id, "111", "Plant tomatoes on Friday");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  const runs = h.t.engines.calls().length;
  denyBot(h, garden.id, hidden ? VIEW : MANAGE_CHANNELS);
  const chat = (await chatNamed(h, "Garden"))!;
  await request(h.sql, { chat: chat.id, kind: "delete", at: h.t.clock.now() });
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes("delete it in Discord by hand")))).toBe(true);
  expect(await chatNamed(h, "Garden")).toBeUndefined();
  if (hidden) {
    allowBot(h, garden.id, VIEW);
    expect(h.discord.visible(h.discord.channels.get(garden.id)!)).toBe(true);
  }
  h.script({ steps: [{ text: "Replayed answer." }] });
  await h.run(20);
  await h.stop();
  await startLife(h);
  await h.run(15);
  expect(h.discord.channels.has(garden.id)).toBe(true);
  expect(await chatNamed(h, "Garden")).toBeUndefined();
  expect((await h.sql`select count(*)::int as n from chats where place = ${garden.id}`)[0].n).toBe(0);
  expect(h.t.engines.calls().length).toBe(runs);
  expect(read(h, garden.id)).not.toContain("Replayed answer.");
}, SLOW);

test("[IH15][X35][X19] a right the server lacks is one warning for the server, never one per chat or folder, and no warning there says chats still work", async () => {
  const { h, mara } = await household();
  await h.chat(mara.id, "discord", "Recipes");
  const roles = [...h.discord.roles.values()].map(r => [r, r.permissions] as const);
  const take = (bits: bigint) => { for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~bits); };
  take(MANAGE_ROLES);
  expect(await warnings(h)).toEqual(["The bot lacks Manage Roles in Lind household, so the Hub does not work there."]);
  take(MANAGE_CHANNELS);
  expect(await warnings(h)).toEqual(["The bot lacks Manage Channels and Manage Roles in Lind household, so the Hub does not work there."]);
  // Manage Channels alone stops nothing: one warning for the server, which is true there.
  for (const [role, permissions] of roles) role.permissions = String(BigInt(permissions) & ~MANAGE_CHANNELS);
  expect(await warnings(h)).toEqual(["The bot lacks Manage Channels in Lind household, so it cannot create, move or delete channels there. Existing chats still work."]);
}, SLOW);

test("[IH15][CH15] an Archive hidden from the bot is warned of as hidden, by View Channel alone", async () => {
  const { h } = await household();
  denyBot(h, h.folders!.archive, VIEW);
  expect(await warnings(h)).toEqual(["The bot lacks View Channels in Lind household · Archive, so it cannot see that category or make or move channels in it. Existing chats still work."]);
}, SLOW);

test("[IH15][CH11][CH20][CH53] Manage Roles taken from the bot on Archive alone warns only of that category's own settings; archive, reopen and Reconnect work", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  denyBot(h, h.folders!.archive, MANAGE_ROLES);
  expect(await warnings(h)).toEqual(["The bot lacks Manage Roles in Lind household · Archive, so it cannot change who sees or writes in that category itself. Each chat's channel keeps its own settings, so chats there still work."]);
  const state = async () => (await chatNamed(h, "Recipes"))?.state;
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => await state() === "archived")).toBe(true);
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(h.folders!.archive);
  expect(h.discord.write(chat.place, "111", "Read only")).toBeNull();
  await request(h.sql, { chat: chat.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => await state() === "open")).toBe(true);
  expect(h.discord.write(chat.place, "111", "Open again")).not.toBeNull();
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => await state() === "archived")).toBe(true);
  h.discord.removeChannel(chat.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  const id = await request(h.sql, { chat: chat.id, kind: "reconnect", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from requests where id = ${id}`)[0].state === "done")).toBe(true);
  const row = (await chatNamed(h, "Recipes"))!;
  expect(row.gone_at).toBeNull();
  expect(h.discord.channels.get(row.place)!.parent_id).toBe(h.folders!.archive);
  expect(h.discord.write(row.place, "111", "Read only")).toBeNull();
  expect(h.discord.effective(row.place, "222") & VIEW).toBe(0n);
  expect(read(h, mara.discord!.place).join("\n")).not.toContain("Discord refused");
}, SLOW);

for (const to of ["Garden", "#12"]) test(`[CH52][X35] a rename back Discord refuses for good ends with one line and is not asked again${to === "#12" ? ", for an agent's number" : ""}`, async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await h.chat(mara.id, "discord", "Garden");
  await h.run(6);
  denyBot(h, chat.place, MANAGE_CHANNELS);
  h.discord.channels.get(chat.place)!.name = to;
  const why = to === "#12" ? "which is how a message names an agent by its number" : "which another chat already uses";
  const text = `Recipes was renamed ${to} in Discord, ${why}, but Discord refused to change the channel's name (Missing Permissions). The chat keeps the name Recipes until its channel gets a name it can have.`;
  expect(await until(h, () => read(h, mara.discord!.place).includes(text))).toBe(true);
  const patches = () => h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${chat.place}`)).length;
  expect(patches()).toBe(1);
  await h.run(20);
  await h.stop();
  await startLife(h);
  await h.run(10);
  expect(patches()).toBe(1);
  expect(read(h, mara.discord!.place).filter(s => s === text)).toHaveLength(1);
  expect((await chatNamed(h, "Recipes"))?.place).toBe(chat.place);
  // A name it can have, given later, renames the chat as ever.
  h.discord.channels.get(chat.place)!.name = "Soups";
  expect(await until(h, async () => (await chatNamed(h, "Soups"))?.place === chat.place)).toBe(true);
}, SLOW);

test("[CH32][X35] a General Discord refuses to move out of Archive says so once, and is not moved again until it leaves Archive", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const general = mara.discord!.place;
  denyBot(h, general, MANAGE_CHANNELS);
  h.discord.channels.get(general)!.parent_id = h.folders!.archive;
  const text = "General Mara Lind is a General, which is never archived, but Discord refused to move its channel out of Archive (Missing Permissions). Move it out of Archive in Discord.";
  expect(await until(h, () => read(h, general).includes(text))).toBe(true);
  const patches = () => h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${general}`)).length;
  expect(patches()).toBe(1);
  await h.run(20);
  await h.stop();
  await startLife(h);
  await h.run(10);
  expect(patches()).toBe(1);
  expect(read(h, general).filter(s => s === text)).toHaveLength(1);
  // Moved out and back in by hand, with the bot's right given back: it is moved again, as any General is.
  h.discord.channels.get(general)!.parent_id = h.folders!.chats;
  await h.run(6);
  allowBot(h, general, MANAGE_CHANNELS);
  h.discord.channels.get(general)!.parent_id = h.folders!.archive;
  expect(await until(h, () => h.discord.channels.get(general)!.parent_id === h.folders!.chats)).toBe(true);
  expect(await until(h, () => read(h, general).includes("General Mara Lind is a General, which is never archived or deleted."))).toBe(true);
}, SLOW);

test("[CH02][CH11][CH20][CH09][IH15] a full Chats category gets Chats 2: a new chat is made there, a reopen goes there, and a channel made by hand there becomes a chat", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: recipes.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  // General and 49 channels of someone outside the household fill Chats.
  for (let i = 0; i < 49; i++) h.discord.channel(`Kept ${i}`, 0, h.folders!.chats);
  await h.run(6);
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "make a chat about the garden");
  expect(await tool(ctx, "chat_new", { name: "Garden", brief: "Plan the beds" })).toMatchObject({ refused: false });
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await chatNamed(h, "Garden"))?.state === "open")).toBe(true);
  const second = [...h.discord.channels.values()].find(c => c.name === "Chats 2" && c.type === 4)!;
  expect(second).toBeDefined();
  expect(h.discord.channels.get((await chatNamed(h, "Garden"))!.place)!.parent_id).toBe(second.id);
  await request(h.sql, { chat: recipes.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  expect(h.discord.channels.get(recipes.place)!.parent_id).toBe(second.id);
  expect(h.discord.write(recipes.place, "111", "Open again")).not.toBeNull();
  const byHand = h.discord.channel("Herbs", 0, second.id, "111");
  expect(await until(h, async () => (await chatNamed(h, "Herbs"))?.place === byHand.id, 40)).toBe(true);
  // Chats 2 is a Chats category to the rights check, never an Archive to protect.
  expect(await warnings(h)).toEqual([]);
  expect([...h.discord.channels.values()].filter(c => c.type === 4 && c.name.startsWith("Chats")).length).toBe(2);
}, SLOW);

test("[CH11][CH14][X35] channels left by a hand-deleted Archive move into the Archive made again and stay archived; one moved out by hand later reopens", async () => {
  const { h } = await household();
  setting(h, { channelRead: 5 });
  const mara = (await h.sql`select id from people`)[0].id as number;
  const recipes = await h.chat(mara, "discord", "Recipes");
  const garden = await h.chat(mara, "discord", "Garden");
  for (const c of [recipes, garden]) await request(h.sql, { chat: c.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived" && (await chatNamed(h, "Garden"))?.state === "archived")).toBe(true);
  h.discord.removeChannel(h.folders!.archive);
  // The first move gets no answer, and the chats stop before the next try.
  h.discord.failingChannelEdits = 1;
  await h.run(6);
  await h.stop();
  await startLife(h);
  const archive = async () => (await h.sql`select archive_folder from discord_servers`)[0].archive_folder as string;
  expect(await until(h, async () => h.discord.channels.get(recipes.place)!.parent_id === await archive() && h.discord.channels.get(garden.place)!.parent_id === await archive())).toBe(true);
  expect(await archive()).not.toBe(h.folders!.archive);
  expect(h.discord.channels.get(await archive())!.name).toBe("Archive");
  await h.run(10);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  expect((await chatNamed(h, "Garden"))?.state).toBe("archived");
  expect((await h.sql`select count(*)::int as n from requests where kind = 'reopen'`)[0].n).toBe(0);
  expect(h.discord.write(recipes.place, "111", "Read only")).toBeNull();
  // Moved to no folder by hand while Archive is there, a channel reopens its chat (CH14).
  h.discord.channels.get(garden.place)!.parent_id = null;
  expect(await until(h, async () => (await chatNamed(h, "Garden"))?.state === "open")).toBe(true);
  expect(h.discord.channels.get(garden.place)!.parent_id).toBeNull();
}, SLOW);

test("[CH11][X35] a channel a deleted Archive left, whose move Discord refuses for good, says so once and is no reopen", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  const patches = () => h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${chat.place}`)).length;
  const before = patches();
  denyBot(h, chat.place, MANAGE_CHANNELS);
  h.discord.removeChannel(h.folders!.archive);
  const text = "Discord refused to move its channel into Archive";
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)))).toBe(true);
  expect(patches() - before).toBe(1);
  await h.run(20);
  await h.stop();
  await startLife(h);
  await h.run(10);
  expect(patches() - before).toBe(1);
  expect(read(h, mara.discord!.place).filter(s => s.includes(text))).toHaveLength(1);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  expect((await h.sql`select count(*)::int as n from requests where kind = 'reopen'`)[0].n).toBe(0);
}, SLOW);

test("[CH09][IH15] a server stopped by missing Manage Roles and View Audit Log reads no audit log for a channel made by hand", async () => {
  const { h } = await household();
  setting(h, { channelRead: 5 });
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~(MANAGE_ROLES | (1n << 7n)));
  expect(await warnings(h)).toEqual(["The bot lacks Manage Roles and View Audit Log in Lind household, so the Hub does not work there."]);
  h.discord.channel("Garden", 0, h.folders!.chats, "111");
  await h.run(15);
  expect(h.discord.requests.filter(r => r.path.endsWith("/audit-logs"))).toHaveLength(0);
}, SLOW);

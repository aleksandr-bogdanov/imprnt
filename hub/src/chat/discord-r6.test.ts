import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { doneAll } from "../test-home.ts";
import { personPress } from "../board/machines.ts";
import { chatNamed, household, ownTurn, press, read, startLife, tool, until } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import { setting, type ChatHome } from "./test-chats.ts";
import { said } from "../text/said.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const MANAGE_CHANNELS = 1n << 4n;
const THREADS = (1n << 35n) | (1n << 36n) | (1n << 38n);

/** The person folders under the Hub's people folder, its programs' folder left out. */
const personFolders = (h: ChatHome) => existsSync(h.t.home.people) ? readdirSync(h.t.home.people).filter(n => n !== ".bin") : [];

/** Add a person pressed on the Board, with Core's CLI there to make the vault. */
function board(h: ChatHome) {
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(h.t.bin, "imprnt"));
  return async (accounts: string): Promise<string> => String(await personPress({ ...h.t, sql: h.sql }, { get: (name: string) => name === "accounts" ? accounts : null }));
}

/** The categories named Chats on the server, as Discord has them. */
const chatsCategories = (h: ChatHome) => [...h.discord.channels.values()].filter(c => c.type === 4 && c.name === "Chats");
const chatsFolder = async (h: ChatHome) => (await h.sql`select chats_folder from discord_servers`)[0].chats_folder as string;

test("[CH02][IH26][BD49] a person added after Chats 2 was deleted by hand gets their General in Chats, and nothing is left behind", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  // Chats was full once, so Chats 2 was made; channels left Chats since, and Chats 2 was deleted by hand.
  const second = h.discord.channel("Chats 2", 4);
  await h.sql`update discord_servers set chats_overflow = array[${second.id}]`;
  h.discord.removeChannel(second.id);
  const before = personFolders(h).length;
  const said = await add(`discord 222 ${h.discord.guild.id}`);
  expect(said).toContain("Sam Okafor is added");
  const [general] = await h.sql`select c.place from chats c join accounts a on a.person = c.person where c.general and a.account = '222'`;
  expect(h.discord.channels.get(general.place)!.parent_id).toBe(h.folders!.chats);
  expect(personFolders(h)).toHaveLength(before + 1);
}, SLOW);

test("[IH26][BD49][X19] a General Discord refuses to make is said as Discord's refusal; no person or folder is left, and Add works once the right is back", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const roles = [...h.discord.roles.values()].map(r => [r.id, r.permissions] as const);
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~MANAGE_CHANNELS);
  const people = (await h.sql`select count(*)::int as n from people`)[0].n;
  const before = personFolders(h);
  const refused = await add(`discord 222 ${h.discord.guild.id}`);
  expect(refused).toBe("Not added: Discord did not make the General for Sam Okafor (Missing Permissions), so nothing was added. Check the bot's rights in that Discord server, then press Add again.");
  expect(refused).not.toContain("database");
  expect((await h.sql`select count(*)::int as n from people`)[0].n).toBe(people);
  expect(personFolders(h)).toEqual(before);
  for (const [id, permissions] of roles) h.discord.roles.get(id)!.permissions = permissions;
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("Sam Okafor is added");
  expect(personFolders(h)).toHaveLength(before.length + 1);
}, SLOW);

test("[IH26][BD49][X19] a Discord refusal while the server's categories are made ready is said as Discord's, with nothing added", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  h.discord.removeChannel(h.folders!.chats);
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~MANAGE_CHANNELS);
  const people = (await h.sql`select count(*)::int as n from people`)[0].n;
  const before = personFolders(h);
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toBe("Not added: Discord did not get the Chats and Archive categories ready in that server (Missing Permissions), so nothing was added. Check the bot's rights in that Discord server, then press Add again.");
  expect((await h.sql`select count(*)::int as n from people`)[0].n).toBe(people);
  expect(personFolders(h)).toEqual(before);
}, SLOW);

test("[CH02][CH20][CH53][X35] a Chats category deleted by hand is made again: a reopen, a new chat and Reconnect go into it, never into two", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: recipes.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  // A reopen into a deleted Chats.
  h.discord.removeChannel(h.folders!.chats);
  await request(h.sql, { chat: recipes.id, kind: "reopen", from: mara.discord!.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  const remade = await chatsFolder(h);
  expect(remade).not.toBe(h.folders!.chats);
  expect(chatsCategories(h).map(c => c.id)).toEqual([remade]);
  expect(h.discord.channels.get(recipes.place)!.parent_id).toBe(remade);
  expect(h.discord.write(recipes.place, "111", "Open again")).not.toBeNull();
  // A new chat into a Chats deleted again.
  h.discord.removeChannel(remade);
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "make a chat about the garden");
  expect(await tool(ctx, "chat_new", { name: "Garden", brief: "Plan the beds" })).toMatchObject({ refused: false });
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await chatNamed(h, "Garden"))?.state === "open")).toBe(true);
  const again = await chatsFolder(h);
  expect(again).not.toBe(remade);
  expect(chatsCategories(h).map(c => c.id)).toEqual([again]);
  expect(h.discord.channels.get((await chatNamed(h, "Garden"))!.place)!.parent_id).toBe(again);
  // Reconnect of an open chat into a Chats deleted again.
  h.discord.removeChannel(again);
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  await request(h.sql, { chat: recipes.id, kind: "reconnect", from: mara.discord!.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.gone_at === null)).toBe(true);
  const third = await chatsFolder(h);
  expect(third).not.toBe(again);
  expect(chatsCategories(h).map(c => c.id)).toEqual([third]);
  const row = (await chatNamed(h, "Recipes"))!;
  expect(h.discord.channels.get(row.place)!.parent_id).toBe(third);
  // Made once, into the new Chats, with no second move.
  expect(h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${row.place}`))).toHaveLength(0);
  expect(read(h, mara.discord!.place).join("\n")).not.toContain("Chats category");
}, SLOW);

test("[CH32][CH09][CH02] a General moved into Archive after Chats was deleted goes back into Chats made again, where a channel made by hand becomes a chat", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const general = mara.discord!.place;
  h.discord.removeChannel(h.folders!.chats);
  h.discord.channels.get(general)!.parent_id = h.folders!.archive;
  expect(await until(h, () => read(h, general).includes("General Mara Lind is a General, which is never archived or deleted."))).toBe(true);
  const remade = await chatsFolder(h);
  expect(remade).not.toBe(h.folders!.chats);
  expect(chatsCategories(h).map(c => c.id)).toEqual([remade]);
  expect(h.discord.channels.get(general)!.parent_id).toBe(remade);
  const byHand = h.discord.channel("Herbs", 0, remade, "111");
  expect(await until(h, async () => (await chatNamed(h, "Herbs"))?.place === byHand.id, 40)).toBe(true);
}, SLOW);

test("[CH11][IH15][X19] a remade Archive Discord refuses to protect still takes every channel a deleted Archive left, with no line of a refused move", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const garden = await h.chat(mara.id, "discord", "Garden");
  for (const c of [recipes, garden]) await request(h.sql, { chat: c.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived" && (await chatNamed(h, "Garden"))?.state === "archived")).toBe(true);
  // The thread rights taken from every role: Discord refuses an overwrite that grants them, as the new Archive's would.
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~THREADS);
  h.discord.removeChannel(h.folders!.archive);
  const archive = async () => (await h.sql`select archive_folder from discord_servers`)[0].archive_folder as string;
  expect(await until(h, async () => await archive() !== h.folders!.archive
    && h.discord.channels.get(recipes.place)!.parent_id === await archive() && h.discord.channels.get(garden.place)!.parent_id === await archive())).toBe(true);
  await h.run(15);
  expect(read(h, mara.discord!.place).join("\n")).not.toContain("refused to move");
  for (const c of [recipes, garden]) {
    expect((await chatNamed(h, c.name))?.state).toBe("archived");
    expect(h.discord.write(c.place, "111", "Read only")).toBeNull();
  }
  expect((await h.sql`select count(*)::int as n from requests where kind = 'reopen'`)[0].n).toBe(0);
  // The rights check the refusal ran names what Discord refused.
  const warned = (await h.sql`select what from warnings where kind in ('bot-rights', 'bot-feature-rights')` as { what: any }[]).map(w => said(w.what)).join("\n");
  expect(warned).toContain("Create Public Threads");
}, SLOW);

test("[CH11][IH15][X19] the first archive into a deleted Archive Discord refuses to protect moves the channel, and its line says only what was refused", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~THREADS);
  h.discord.removeChannel(h.folders!.archive);
  await request(h.sql, { chat: recipes.id, kind: "archive", from: mara.discord!.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  const archive = (await h.sql`select archive_folder from discord_servers`)[0].archive_folder as string;
  expect(archive).not.toBe(h.folders!.archive);
  expect(h.discord.channels.get(recipes.place)!.parent_id).toBe(archive);
  // Discord refused the channel's own write denial too, for the same thread rights: that, and only that, is said.
  const text = "Recipes's agent and jobs are stopped and its history is kept. Its channel is in Archive, but Discord refused to make it read only. Check the bot's rights and the Archive category in Discord. You can reopen it any time.";
  expect(await until(h, () => read(h, mara.discord!.place).includes(text))).toBe(true);
  const said = read(h, mara.discord!.place).join("\n");
  expect(said).not.toContain("refused to move");
  await h.run(10);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  expect((await h.sql`select count(*)::int as n from requests where kind = 'reopen'`)[0].n).toBe(0);
}, SLOW);

test("[CH56][X35] a channel made by hand with a used name whose rename Discord refuses says so once, and is asked again only once it is renamed", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  await h.chat(mara.id, "discord", "Recipes");
  const byHand = h.discord.channel("Recipes", 0, h.folders!.chats, "111");
  // The bot may not rename this one channel.
  byHand.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: "0", deny: String(MANAGE_CHANNELS) }];
  const text = "The channel Recipes has the same name as the chat Recipes, and Discord refused to rename it (Missing Permissions), so it was not connected to the Hub. Rename the channel in Discord to a name no other chat uses.";
  expect(await until(h, () => read(h, mara.discord!.place).includes(text), 40)).toBe(true);
  const patches = () => h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${byHand.id}`)).length;
  const audits = () => h.discord.requests.filter(r => r.path.endsWith("/audit-logs")).length;
  expect(patches()).toBe(1);
  const read0 = audits();
  await h.run(20);
  await h.stop();
  await startLife(h);
  await h.run(15);
  expect(patches()).toBe(1);
  expect(audits()).toBe(read0);
  expect(read(h, mara.discord!.place).filter(s => s === text)).toHaveLength(1);
  expect((await h.sql`select count(*)::int as n from chats where place = ${byHand.id}`)[0].n).toBe(0);
  // Renamed by hand to a free name, it is looked at again and becomes a chat.
  byHand.name = "Herbs";
  expect(await until(h, async () => (await chatNamed(h, "Herbs"))?.place === byHand.id, 40)).toBe(true);
}, SLOW);

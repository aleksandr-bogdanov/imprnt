import { afterEach, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { doneAll } from "../test-home.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { personPress } from "../board/machines.ts";
import { chatNamed, household, ownTurn, press, startLife, until, tool } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import { setting, type ChatHome } from "./test-chats.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

/** Add a person pressed on the Board, on a connection of its own as the Board presses it, with Core's CLI there to make the vault. */
function board(h: ChatHome) {
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(h.t.bin, "imprnt"));
  return async (accounts: string): Promise<string> => {
    const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    try { return (await personPress({ ...h.t, sql }, { get: (name: string) => name === "accounts" ? accounts : null })).said; } finally { await sql.close(); }
  };
}
const channelPosts = (h: ChatHome, server: string) => h.discord.requests.filter(r => r.method === "POST" && r.path.endsWith(`/guilds/${server}/channels`)).length;
const generalOf = async (h: ChatHome, account: string) => (await h.sql`select c.* from chats c join accounts a on a.person = c.person where c.general and a.account = ${account}`)[0] as { place: string; name: string; channel_name: string; chats_in: string | null } | undefined;
/** Every request that changed the channel or who sees it. */
const changes = (h: ChatHome, channel: string) => h.discord.requests.filter(r => r.method !== "GET" && r.path.startsWith(`/channels/${channel}`) && !r.path.includes("/messages"));
/** Sam Okafor, a member of a server of his own. */
function samServer(h: ChatHome): string {
  const server = h.discord.addServer("Okafor home");
  h.discord.person("222", "Sam Okafor", [], server);
  return server;
}

test("[IH26][BD49] a Discord server another person has is refused with one line, before anything is made", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const posts = channelPosts(h, h.discord.guild.id);
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toBe("Not added: That Discord server is Mara Lind's already. Each person has their own server, so this account was not added.");
  expect(await generalOf(h, "222")).toBeUndefined();
  expect((await h.sql`select 1 from people where name = 'Sam Okafor'`).length).toBe(0);
  expect(channelPosts(h, h.discord.guild.id)).toBe(posts);
}, SLOW);

test("[IH26][CH58][BD49] a General is #general in the person's own server, called General, with no permissions of its own", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  const server = samServer(h);
  expect(await add(`discord 222 ${server}`)).toStartWith("Sam Okafor is added: Discord 222, General (Discord), vault ");
  const general = (await generalOf(h, "222"))!;
  expect(general.name).toBe("General");
  const channel = h.discord.channels.get(general.place)!;
  expect(channel.name).toBe("general");
  expect(channel.guild_id).toBe(server);
  expect(channel.permission_overwrites).toEqual([]);
  // Mara's General keeps its name: two Generals may share it.
  expect((await h.sql`select count(*)::int as n from chats where general`)[0].n).toBe(2);
}, SLOW);

test("[IH26][CH58][BD49] a channel named general already in the server stops Add with a question; use binds it as the General, unchanged", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  const server = samServer(h);
  const topics = h.discord.channel("Text Channels", 4, null, undefined, server);
  const old = h.discord.channel("general", 0, topics.id, undefined, server);
  const earlier = [h.discord.say(old.id, "222", "Earlier talk"), h.discord.say(old.id, "999", "Earlier visitor")];
  const posts = channelPosts(h, server);
  expect(await add(`discord 222 ${server}`)).toBe("Not added: That Discord server has a channel named general already, so nothing was added. Write use after the server number to make it the General, or rename to rename it general-old and make a new General, then press Add again.");
  expect((await h.sql`select 1 from people where name = 'Sam Okafor'`).length).toBe(0);
  expect(await add(`discord 222 ${server} use`)).toStartWith("Sam Okafor is added: Discord 222, General (Discord), vault ");
  const general = (await generalOf(h, "222"))!;
  expect(general.place).toBe(old.id);
  expect(general.chats_in).toBeNull();
  // Only the Chats and Archive categories were made: no channel, and the old one is untouched.
  expect(channelPosts(h, server) - posts).toBe(2);
  expect(changes(h, old.id)).toEqual([]);
  // Read from its newest message on: what was written there before is no task and no stranger, and a new message is
  // the General's, outside Chats as it is.
  await startLife(h);
  const fresh = h.discord.write(old.id, "222", "Hello")!;
  expect(await until(h, async () => !!(await h.message(fresh.id))?.delivered_at)).toBe(true);
  for (const m of earlier) expect(await h.message(m.id)).toBeUndefined();
  expect(await h.sql`select 1 from strangers`).toHaveLength(0);
  expect(h.discord.channels.get(old.id)!.parent_id).toBe(topics.id);
}, SLOW);

test("[BD49][IH26] Add a person takes the name typed, else the app's own; a stop comes back with the app's name, and a name that is not one is refused before anything is made", async () => {
  const { h } = await household({ start: false });
  board(h); // Core's CLI, which makes the vault
  const server = samServer(h);
  h.discord.channel("general", 0, null, undefined, server);
  const press = async (accounts: string, name: string) => {
    const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    try { return await personPress({ ...h.t, sql }, { get: (k: string) => (k === "accounts" ? accounts : k === "name" ? name : null) }); } finally { await sql.close(); }
  };
  // Stopped by the channel named general: the form comes back with the name the app shows.
  const stopped = await press(`discord 222 ${server}`, "");
  expect(stopped.said).toStartWith("Not added: That Discord server has a channel named general already");
  expect(stopped.name).toBe("Sam Okafor");
  const long = "S".repeat(101);
  const refused = await press(`discord 222 ${server} use`, long);
  expect([String(refused.said), refused.name]).toEqual(["Not added: a name is one line of at most 100 characters, and does not start with a dash.", long]);
  expect(await h.sql`select 1 from people where id <> (select min(id) from people)`).toHaveLength(0);
  expect((await press(`discord 222 ${server} use`, " Sam O. ")).said).toStartWith("Sam O. is added: Discord 222, General (Discord), vault ");
  expect((await h.sql`select p.name from people p join accounts a on a.person = p.id where a.account = '222'`)[0].name).toBe("Sam O.");
}, SLOW);

test("[IH26][CH58][BD49] rename moves a channel named general out of the way to general-old and makes a new #general", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  const server = samServer(h);
  const old = h.discord.channel("general", 0, null, undefined, server);
  expect(await add(`discord 222 ${server} rename`)).toStartWith("Sam Okafor is added: Discord 222, General (Discord), vault ");
  expect(h.discord.channels.get(old.id)!.name).toBe("general-old");
  const general = (await generalOf(h, "222"))!;
  expect(general.place).not.toBe(old.id);
  expect(h.discord.channels.get(general.place)!.name).toBe("general");
  expect(general.chats_in).toBe((await h.sql`select chats_folder from discord_servers where id = ${server}`)[0].chats_folder);
}, SLOW);

test("[IH26][CH61][BD49][CH25] a channel named general a deleted chat left behind is no question and never bound", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  const server = samServer(h);
  const left = h.discord.channel("general", 0, null, undefined, server);
  // A deleted chat whose channel Discord refused to delete.
  await h.sql`insert into tombstones (chat, at, erased) values (9001, ${h.t.clock.now()}, ${{ channel: left.id }})`;
  expect(await add(`discord 222 ${server}`)).toContain("Sam Okafor is added");
  expect((await generalOf(h, "222"))!.place).not.toBe(left.id);
  expect(changes(h, left.id)).toEqual([]);
}, SLOW);

test("[IH26][CH61][CH02][BD49] a General made in a Chats 2 its own put made, with its answer lost, is found there and bound, never made twice", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  const server = samServer(h);
  // Sam's server's Chats is ready and full of 50 channels of someone outside the household, so the put makes Chats 2.
  const chats = h.discord.channel("Chats", 4, null, undefined, server);
  for (let i = 0; i < 50; i++) h.discord.channel(`Kept ${i}`, 0, chats.id, undefined, server);
  // Discord makes the General in Chats 2, and its answer is lost on the way back.
  const real = globalThis.fetch;
  let lost = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = init?.method === "POST" && url.pathname.endsWith(`/guilds/${server}/channels`) ? JSON.parse(String(init.body)) : null;
    const answer = await real(input, init);
    if (body?.type === 0 && answer.ok) { lost++; throw Object.assign(new Error("Unable to connect."), { code: "ConnectionRefused" }); }
    return answer;
  }) as typeof fetch;
  let said: string;
  try { said = await add(`discord 222 ${server}`); } finally { globalThis.fetch = real; }
  expect(lost).toBe(1);
  expect(said).toContain("Sam Okafor is added");
  const second = (await h.sql`select chats_overflow from discord_servers where id = ${server}`)[0].chats_overflow as string[];
  expect(second).toHaveLength(1);
  const generals = [...h.discord.channels.values()].filter(c => c.type === 0 && c.name === "general" && c.guild_id === server);
  expect(generals.map(c => c.id)).toEqual([(await generalOf(h, "222"))!.place]);
  expect(generals[0]!.parent_id).toBe(second[0]!);
}, SLOW);

test("[CH02][CH20][IH26] a chat the Hub makes, a chat it reopens and a General it adds keep their Chats from the put, so a Chats deleted before the next channel read brings them back", async () => {
  const { h, mara } = await household();
  // No channel read between the puts below and the deletion of Chats.
  setting(h, { channelRead: 3600 });
  await h.run(1);
  const add = board(h);
  const server = samServer(h);
  const kept = async (id: number | string) => (await h.sql`select chats_in from chats where id = ${Number(id)}`)[0].chats_in as string | null;
  const chats = h.folders!.chats;
  // Made by the Hub.
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "make a chat about the garden");
  expect(await tool(ctx, "chat_new", { name: "Garden", brief: "Plan the beds" })).toMatchObject({ refused: false });
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await chatNamed(h, "Garden"))?.state === "open")).toBe(true);
  const garden = (await chatNamed(h, "Garden"))!;
  expect(await kept(garden.id)).toBe(chats);
  // Reopened by the Hub.
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: recipes.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  await request(h.sql, { chat: recipes.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  expect(await kept(recipes.id)).toBe(chats);
  // Added by the Hub.
  expect(await add(`discord 222 ${server}`)).toContain("Sam Okafor is added");
  const sam = (await generalOf(h, "222"))!.place;
  const samChats = (await h.sql`select chats_folder from discord_servers where id = ${server}`)[0].chats_folder as string;
  expect((await h.sql`select chats_in from chats where place = ${sam}`)[0].chats_in).toBe(samChats);
  h.discord.removeChannel(chats);
  h.discord.removeChannel(samChats);
  setting(h, { channelRead: 5 });
  const remade = async (id: string) => (await h.sql`select chats_folder from discord_servers where id = ${id}`)[0].chats_folder as string;
  expect(await until(h, async () => {
    const now = await remade(h.discord.guild.id);
    const his = await remade(server);
    return now !== chats && his !== samChats && [garden.place, recipes.place].every(p => h.discord.channels.get(p)!.parent_id === now) && h.discord.channels.get(sam)!.parent_id === his;
  })).toBe(true);
}, SLOW);

const keptOf = async (h: ChatHome, id: number) => (await h.sql`select chats_in from chats where id = ${id}`)[0].chats_in as string | null;
const chatsNow = async (h: ChatHome) => (await h.sql`select chats_folder from discord_servers`)[0].chats_folder as string;

test("[CH53][CH02] Reconnect keeps the Chats its new channel is put in from the put, so a Chats deleted before the next channel read brings it back", async () => {
  const { h, mara } = await household();
  // No channel read between the Reconnect and the deletion of Chats.
  setting(h, { channelRead: 3600 });
  await h.run(1);
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const chats = h.folders!.chats;
  h.discord.removeChannel(recipes.place);
  await h.sql`update chats set gone_at = ${h.t.clock.now()}, chats_in = null where id = ${recipes.id}`;
  await request(h.sql, { chat: recipes.id, kind: "reconnect", at: h.t.clock.now() });
  expect(await until(h, async () => { const c = (await chatNamed(h, "Recipes"))!; return !c.gone_at && c.place !== recipes.place; })).toBe(true);
  const now = (await chatNamed(h, "Recipes"))!;
  expect(h.discord.channels.get(now.place)!.parent_id).toBe(chats);
  expect(await keptOf(h, recipes.id)).toBe(chats);
  h.discord.removeChannel(chats);
  setting(h, { channelRead: 5 });
  expect(await until(h, async () => { const r = await chatsNow(h); return r !== chats && h.discord.channels.get(now.place)!.parent_id === r; })).toBe(true);
}, SLOW);

test("[CH53][CH02] Reconnect keeps the Chats a channel an earlier pass made is moved into, so a Chats deleted before the next channel read brings it back", async () => {
  const { h, mara } = await household();
  // No channel read between the Reconnect and the deletion of Chats.
  setting(h, { channelRead: 3600 });
  await h.run(1);
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const chats = h.folders!.chats;
  h.discord.removeChannel(recipes.place);
  await h.sql`update chats set gone_at = ${h.t.clock.now()}, chats_in = null where id = ${recipes.id}`;
  // An earlier pass of this Reconnect made the channel and recorded it, outside every category, then stopped.
  const made = h.discord.channel("recipes", 0, null, h.discord.bot.id);
  await request(h.sql, { chat: recipes.id, kind: "reconnect", args: { made: made.id }, at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))!.place === made.id && !(await chatNamed(h, "Recipes"))!.gone_at)).toBe(true);
  expect(h.discord.channels.get(made.id)!.parent_id).toBe(chats);
  expect(await keptOf(h, recipes.id)).toBe(chats);
  h.discord.removeChannel(chats);
  setting(h, { channelRead: 5 });
  expect(await until(h, async () => { const r = await chatsNow(h); return r !== chats && h.discord.channels.get(made.id)!.parent_id === r; })).toBe(true);
}, SLOW);

test("[CH32][CH02] a General moved back out of Archive keeps the Chats from that move, so a Chats deleted before the next channel read brings it back", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const general = mara.discord!;
  const chats = h.folders!.chats;
  expect(await until(h, async () => await keptOf(h, general.id) === chats)).toBe(true);
  // Dragged to a category of the person's own first, so the read clears the Chats it was kept in.
  const projects = h.discord.channel("Projects", 4, null, "111");
  h.discord.channels.get(general.place)!.parent_id = projects.id;
  expect(await until(h, async () => await keptOf(h, general.id) === null)).toBe(true);
  h.discord.channels.get(general.place)!.parent_id = h.folders!.archive;
  expect(await until(h, () => h.discord.channels.get(general.place)!.parent_id === chats)).toBe(true);
  expect(await keptOf(h, general.id)).toBe(chats);
  h.discord.removeChannel(chats);
  expect(await until(h, async () => { const r = await chatsNow(h); return r !== chats && h.discord.channels.get(general.place)!.parent_id === r; }, 40)).toBe(true);
}, SLOW);

test("[CH52][CH58] a General renamed back to general takes that name again with no number, though another General is called General", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const add = board(h);
  const server = samServer(h);
  expect(await add(`discord 222 ${server}`)).toContain("Sam Okafor is added");
  // Mara's General, as every Discord General is: #general, called General.
  h.discord.channels.get(mara.discord!.place)!.name = "general";
  await h.sql`update chats set name = 'General', name_key = 'general', channel_name = 'general' where id = ${mara.discord!.id}`;
  const sam = (await generalOf(h, "222"))!;
  const name = async () => (await h.sql`select name from chats where place = ${sam.place}`)[0].name as string;
  h.discord.channels.get(sam.place)!.name = "family";
  expect(await until(h, async () => await name() === "family")).toBe(true);
  h.discord.channels.get(sam.place)!.name = "general";
  expect(await until(h, async () => await name() === "general")).toBe(true);
  await h.run(10);
  expect(h.discord.channels.get(sam.place)!.name).toBe("general");
  expect((await h.sql`select name from chats where id = ${mara.discord!.id}`)[0].name).toBe("General");
}, SLOW);

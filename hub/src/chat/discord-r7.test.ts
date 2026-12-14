import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, readdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { doneAll } from "../test-home.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { personPress } from "../board/machines.ts";
import { said } from "../text/said.ts";
import { chatNamed, household, read, until } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import { checkAddedPerson } from "./rights.ts";
import { setting, type ChatHome } from "./test-chats.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const MANAGE_CHANNELS = 1n << 4n;
const MANAGE_ROLES = 1n << 28n;

/**
 * Add a person pressed on the Board, with Core's CLI there to make the vault, on a connection of its own as the Board
 * presses it: Add holds its lock on its connection from the first check to the end.
 */
function board(h: ChatHome) {
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(h.t.bin, "imprnt"));
  return async (accounts: string): Promise<string> => {
    const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    try { return String(await personPress({ ...h.t, sql }, { get: (name: string) => name === "accounts" ? accounts : null })); } finally { await sql.close(); }
  };
}
/** The person folders under the Hub's people folder, its programs' folder left out. */
const personFolders = (h: ChatHome) => existsSync(h.t.home.people) ? readdirSync(h.t.home.people).filter(n => n !== ".bin") : [];
const channelPosts = (h: ChatHome) => h.discord.requests.filter(r => r.method === "POST" && r.path.endsWith(`/guilds/${h.discord.guild.id}/channels`)).length;

test("[CH56][X35] a channel made by hand whose rename was refused becomes a chat once its name is free, with no rename", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const byHand = h.discord.channel("Recipes", 0, h.folders!.chats, "111");
  // The bot may not rename this one channel.
  byHand.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: "0", deny: String(MANAGE_CHANNELS) }];
  const text = "The channel Recipes has the same name as the chat Recipes, and Discord refused to rename it (Missing Permissions), so it was not connected to the Hub. Rename the channel in Discord to a name no other chat uses.";
  expect(await until(h, () => read(h, mara.discord!.place).includes(text), 40)).toBe(true);
  // The other chat gives the name up: its channel is renamed by hand, and the chat with it.
  h.discord.channels.get(recipes.place)!.name = "Cooking";
  expect(await until(h, async () => (await chatNamed(h, "Cooking"))?.id === recipes.id, 40)).toBe(true);
  // The hand-made channel, still named Recipes, becomes the chat Recipes with nothing renamed.
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.place === byHand.id, 40)).toBe(true);
  expect(byHand.name).toBe("Recipes");
  expect(h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${byHand.id}`))).toHaveLength(1);
  expect(read(h, mara.discord!.place).filter(s => s === text)).toHaveLength(1);
}, SLOW);

releaseTest("[CH02][IH28][BD49] a Chats 2 deleted by hand is dropped from the Hub's list once found, so the next Add makes its General in one request", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  h.discord.person("333", "Ida Berg");
  // Chats was full once, so Chats 2 was made; channels left Chats since, and Chats 2 was deleted by hand.
  const second = h.discord.channel("Chats 2", 4);
  await h.sql`update discord_servers set chats_overflow = array[${second.id}]`;
  h.discord.removeChannel(second.id);
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("Sam Okafor is added");
  expect((await h.sql`select chats_overflow from discord_servers`)[0].chats_overflow).toEqual([]);
  const before = channelPosts(h);
  expect(await add(`discord 333 ${h.discord.guild.id}`)).toContain("Ida Berg is added");
  expect(channelPosts(h) - before).toBe(1);
  const [general] = await h.sql`select c.place from chats c join accounts a on a.person = c.person where c.general and a.account = '333'`;
  expect(h.discord.channels.get(general.place)!.parent_id).toBe(h.folders!.chats);
}, SLOW);

test("[CH11][IH15] an Archive 2 deleted by hand is dropped from the Hub's list, and the rights check names Archive 3 by its own name", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const second = h.discord.channel("Archive 2", 4);
  const third = h.discord.channel("Archive 3", 4);
  // The bot may not change who writes in Archive 3.
  third.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: "0", deny: String(MANAGE_ROLES) }];
  await h.sql`update discord_servers set archive_overflow = array[${second.id}, ${third.id}]`;
  h.discord.removeChannel(second.id);
  await request(h.sql, { chat: recipes.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  expect(h.discord.channels.get(recipes.place)!.parent_id).toBe(h.folders!.archive);
  expect((await h.sql`select archive_overflow from discord_servers`)[0].archive_overflow).toEqual([third.id]);
  await checkAddedPerson(h.t.home, h.sql, h.t.machine, h.t.clock.now());
  const warned = (await h.sql`select what from warnings where kind in ('bot-rights', 'bot-feature-rights')` as { what: any }[]).map(w => said(w.what)).join("\n");
  expect(warned).toContain("Archive 3");
  expect(warned).not.toContain("Archive 2");
}, SLOW);

/**
 * The Hub's requests to Discord with some lost on the way, as a dropped connection loses them: `lose` says which, and
 * may watch the rest go by. Undone after the test.
 */
function losing(lose: (method: string, path: string) => boolean | Promise<boolean>): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (await lose(init?.method ?? "GET", url.pathname)) throw Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), { code: "ConnectionRefused" });
    return real(input, init);
  }) as typeof fetch;
  return () => { globalThis.fetch = real; };
}
const generalsOf = (h: ChatHome, name: string) => [...h.discord.channels.values()].filter(c => c.type === 0 && c.name === `General ${name}`);
const generalPlace = async (h: ChatHome, account: string) => (await h.sql`select c.place from chats c join accounts a on a.person = c.person where c.general and a.account = ${account}`)[0]?.place as string | undefined;
const peopleCount = async (h: ChatHome) => (await h.sql`select count(*)::int as n from people`)[0].n as number;

test("[IH26][BD49][X19] a General whose making Discord never answered says so truly, leaves no folder, and the next Add makes one", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const people = await peopleCount(h);
  const before = personFolders(h);
  let lost = 0;
  const undo = losing((method, path) => method === "POST" && path.endsWith(`/guilds/${h.discord.guild.id}/channels`) && lost++ === 0);
  let said: string;
  try { said = await add(`discord 222 ${h.discord.guild.id}`); } finally { undo(); }
  expect(said).toBe("Not added: Discord did not answer when asked to make the General for Sam Okafor, so nothing was added. Press Add again.");
  expect(await peopleCount(h)).toBe(people);
  expect(personFolders(h)).toEqual(before);
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("Sam Okafor is added");
  expect(generalsOf(h, "Sam Okafor").map(c => c.id)).toEqual([(await generalPlace(h, "222"))!]);
}, SLOW);

test("[IH26][CH61][BD49] a General Discord made with its answer lost is found and bound, never made twice", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  // Discord makes the channel, then answers with a server error.
  h.discord.failingChannels = { status: 0, times: 1 };
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("Sam Okafor is added");
  const generals = generalsOf(h, "Sam Okafor");
  expect(generals).toHaveLength(1);
  expect(await generalPlace(h, "222")).toBe(generals[0]!.id);
  expect(h.discord.write(generals[0]!.id, "222", "Hello")).not.toBeNull();
}, SLOW);

test("[IH26][CH61][BD49][X19] a General made with its answer lost, when Discord does not answer the look for it either, is found by the next Add", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const people = await peopleCount(h);
  const before = personFolders(h);
  h.discord.failingChannels = { status: 0, times: 1 };
  // The channel list read after the lost answer is lost too.
  let made = false;
  const list = `/guilds/${h.discord.guild.id}/channels`;
  const undo = losing((method, path) => {
    if (!path.endsWith(list)) return false;
    if (method === "POST") { made = true; return false; }
    if (!made) return false;
    made = false;
    return true;
  });
  let said: string;
  try { said = await add(`discord 222 ${h.discord.guild.id}`); } finally { undo(); }
  expect(said).toBe("Not added: Discord did not answer when asked to make the General for Sam Okafor, so nothing was added. Press Add again.");
  expect(await peopleCount(h)).toBe(people);
  expect(personFolders(h)).toEqual(before);
  expect(generalsOf(h, "Sam Okafor")).toHaveLength(1);
  const posts = channelPosts(h);
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("Sam Okafor is added");
  expect(channelPosts(h)).toBe(posts);
  const generals = generalsOf(h, "Sam Okafor");
  expect(generals).toHaveLength(1);
  expect(await generalPlace(h, "222")).toBe(generals[0]!.id);
}, SLOW);

test("[IH26][BD49][X19] a server error while the server's categories are made ready says Discord did not answer, with nothing added", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const people = await peopleCount(h);
  const before = personFolders(h);
  h.discord.failingLists = 1;
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toBe("Not added: Discord did not answer while the Chats and Archive categories were made ready in that server, so nothing was added. Press Add again.");
  expect(await peopleCount(h)).toBe(people);
  expect(personFolders(h)).toEqual(before);
}, SLOW);

const chatsFolder = async (h: ChatHome) => (await h.sql`select chats_folder from discord_servers`)[0].chats_folder as string;
const chatsCategories = (h: ChatHome) => [...h.discord.channels.values()].filter(c => c.type === 4 && c.name === "Chats");

test("[CH02][CH32] a General and an open chat left with no category by a deleted Chats move into the Chats made again; one moved out by hand stays", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const general = mara.discord!.place;
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const garden = await h.chat(mara.id, "discord", "Garden");
  const kept = async (place: string) => (await h.sql`select chats_in from chats where place = ${place}`)[0].chats_in as string | null;
  expect(await until(h, async () => await kept(general) === h.folders!.chats && await kept(recipes.place) === h.folders!.chats && await kept(garden.place) === h.folders!.chats)).toBe(true);
  // Garden is moved out of Chats by hand, on purpose, while Chats stands.
  h.discord.channels.get(garden.place)!.parent_id = null;
  expect(await until(h, async () => await kept(garden.place) === null)).toBe(true);
  h.discord.removeChannel(h.folders!.chats);
  expect(await until(h, async () => {
    const remade = await chatsFolder(h);
    return remade !== h.folders!.chats && h.discord.channels.get(general)!.parent_id === remade && h.discord.channels.get(recipes.place)!.parent_id === remade;
  })).toBe(true);
  expect(chatsCategories(h).map(c => c.id)).toEqual([await chatsFolder(h)]);
  await h.run(15);
  expect(h.discord.channels.get(garden.place)!.parent_id).toBeNull();
  expect(await kept(recipes.place)).toBe(await chatsFolder(h));
  expect(read(h, general).join("\n")).not.toContain("no category");
  expect((await chatNamed(h, "Recipes"))?.state).toBe("open");
}, SLOW);

test("[CH02][X35] a channel a deleted Chats left that Discord refuses to move says so once, and stays where it is", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const general = mara.discord!.place;
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const kept = async (place: string) => (await h.sql`select chats_in from chats where place = ${place}`)[0].chats_in as string | null;
  expect(await until(h, async () => await kept(recipes.place) === h.folders!.chats)).toBe(true);
  // The bot may not move this one channel.
  const channel = h.discord.channels.get(recipes.place)!;
  channel.permission_overwrites = [...(channel.permission_overwrites ?? []), { id: h.discord.bot.id, type: 1, allow: "0", deny: String(MANAGE_CHANNELS) }];
  h.discord.removeChannel(h.folders!.chats);
  const text = "Recipes's channel was left with no category when its Chats category was deleted, and Discord refused to move it into Chats (Missing Permissions). It still works where it is; move it into Chats in Discord to tidy it.";
  expect(await until(h, () => read(h, general).includes(text), 40)).toBe(true);
  const patches = () => h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${recipes.place}`)).length;
  const tries = patches();
  await h.run(20);
  expect(patches()).toBe(tries);
  expect(read(h, general).filter(s => s === text)).toHaveLength(1);
  expect(channel.parent_id).toBeNull();
  expect(h.discord.channels.get(general)!.parent_id).toBe(await chatsFolder(h));
  expect((await chatNamed(h, "Recipes"))?.state).toBe("open");
}, SLOW);

test("[IH26][X19][BD49] a store error while a General with no answer is looked for stays the store's, never said as Discord's", async () => {
  const { h } = await household({ start: false });
  board(h);
  h.discord.person("222", "Sam Okafor");
  // The press on a connection of its own, as the Board presses it, that waits for a table lock only briefly.
  const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  await sql`set lock_timeout = '300ms'`;
  const list = `/guilds/${h.discord.guild.id}/channels`;
  let release!: () => void;
  const held = new Promise<void>(r => { release = r; });
  let holding: Promise<unknown> | null = null;
  // The General's request is lost, and the store keeps the look for it that follows waiting past its limit.
  const undo = losing(async (method, path) => {
    if (method !== "POST" || !path.endsWith(list) || holding) return false;
    await new Promise<void>(locked => {
      holding = h.sql.begin(async tx => { await tx`lock table tombstones in access exclusive mode`; locked(); await held; });
    });
    return true;
  });
  let outcome: string;
  try {
    outcome = await personPress({ ...h.t, sql }, { get: (name: string) => name === "accounts" ? `discord 222 ${h.discord.guild.id}` : null })
      .then(s => String(s), (e: Error) => `rejected: ${e.constructor.name}`);
  } finally {
    undo();
    release();
    await holding;
    await sql.close();
  }
  expect(holding).not.toBeNull();
  expect(outcome).toBe("rejected: PostgresError");
}, SLOW);

test("[CH02][CH20] a reopened chat moved out of Archive by hand stays where it was put when the Chats it was in before is deleted", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const general = mara.discord!.place;
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const kept = async (place: string) => (await h.sql`select chats_in from chats where place = ${place}`)[0].chats_in as string | null;
  expect(await until(h, async () => await kept(recipes.place) === h.folders!.chats)).toBe(true);
  await request(h.sql, { chat: recipes.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  h.discord.removeChannel(h.folders!.chats);
  expect(await until(h, async () => h.discord.channels.get(general)!.parent_id === await chatsFolder(h) && await chatsFolder(h) !== h.folders!.chats)).toBe(true);
  // Moved out of Archive by hand, to no category: it reopens where it was put.
  h.discord.channels.get(recipes.place)!.parent_id = null;
  const patches = () => h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${recipes.place}`)).length;
  const before = patches();
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  await h.run(15);
  expect(h.discord.channels.get(recipes.place)!.parent_id).toBeNull();
  expect(patches()).toBe(before);
}, SLOW);

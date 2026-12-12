import { afterEach, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { doneAll } from "../test-home.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { personPress } from "../board/machines.ts";
import { chatNamed, household, ownTurn, press, until, tool } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import { setting, type ChatHome } from "./test-chats.ts";
import type { FakeChannel } from "./test-discord.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const VIEW = 1n << 10n;
const SEND = 1n << 11n;
const HISTORY = 1n << 16n;
// The overwrites the Hub makes a General with: its person and the bot see, write and read back; everyone else does not.
const OWN = String(VIEW | SEND | HISTORY);

/** Add a person pressed on the Board, on a connection of its own as the Board presses it, with Core's CLI there to make the vault. */
function board(h: ChatHome) {
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(h.t.bin, "imprnt"));
  return async (accounts: string): Promise<string> => {
    const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    try { return String(await personPress({ ...h.t, sql }, { get: (name: string) => name === "accounts" ? accounts : null })); } finally { await sql.close(); }
  };
}
const channelPosts = (h: ChatHome) => h.discord.requests.filter(r => r.method === "POST" && r.path.endsWith(`/guilds/${h.discord.guild.id}/channels`)).length;
const generalPlace = async (h: ChatHome, account: string) => (await h.sql`select c.place from chats c join accounts a on a.person = c.person where c.general and a.account = ${account}`)[0]?.place as string | undefined;
/** Every request that changed the channel or who sees it. */
const changes = (h: ChatHome, channel: string) => h.discord.requests.filter(r => r.method !== "GET" && r.path.startsWith(`/channels/${channel}`) && !r.path.includes("/messages"));
/** A channel with the overwrites the Hub makes a General with, for `account`, plus any `more`. */
function shaped(h: ChatHome, name: string, parent: string | null, account: string, more: FakeChannel["permission_overwrites"] = []): FakeChannel {
  const c = h.discord.channel(name, 0, parent);
  c.permission_overwrites = [
    { id: h.discord.bot.id, type: 1, allow: OWN, deny: "0" },
    { id: h.discord.guild.id, type: 0, allow: "0", deny: String(VIEW | SEND) },
    { id: account, type: 1, allow: OWN, deny: "0" },
    ...more,
  ];
  return c;
}

test("[IH26][CH61][CH58][BD49] a channel a person made with the General's name, shared with the new person, is never bound nor changed: the General takes the next free name, and Add says so", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const g = h.discord.guild.id;
  // Mara's own channel for Sam, at no category, which Sam and the bot can view.
  const look = h.discord.channel("general-sam-okafor", 0, null, "111");
  look.permission_overwrites = [
    { id: g, type: 0, allow: "0", deny: String(VIEW) },
    { id: "222", type: 1, allow: String(VIEW | SEND), deny: "0" },
    { id: "111", type: 1, allow: String(VIEW | SEND), deny: "0" },
    { id: h.discord.bot.id, type: 1, allow: String(VIEW), deny: "0" },
  ];
  const before = structuredClone(look.permission_overwrites);
  h.discord.say(look.id, "111", "Mara's note to Sam");
  const posts = channelPosts(h);
  const said = await add(`discord 222 ${g}`);
  expect(said).toStartWith("Sam Okafor is added: Discord 222, General Sam Okafor 2 (Discord), vault ");
  expect(said).toEndWith(" Another channel in that Discord server is named General Sam Okafor already, so Sam Okafor's General is called General Sam Okafor 2.");
  const general = (await generalPlace(h, "222"))!;
  expect(general).not.toBe(look.id);
  expect(h.discord.channels.get(general)!.name).toBe("General Sam Okafor 2");
  expect(channelPosts(h) - posts).toBe(1);
  expect(look.permission_overwrites).toEqual(before);
  expect(changes(h, look.id)).toEqual([]);
  expect(h.discord.write(look.id, "111", "Still mine")).not.toBeNull();
}, SLOW);

test("[IH26][CH61][BD49] a channel in Chats with the General's name and its person's view, but one more person's or a role's view, is no General an earlier Add made", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  h.discord.person("444", "Ida Berg");
  // As the Hub makes a General, and Mara can see one too; a role of the server, the other.
  const shared = shaped(h, "General Sam Okafor", h.folders!.chats, "222", [{ id: "111", type: 1, allow: String(VIEW | SEND), deny: "0" }]);
  const role = shaped(h, "General Ida Berg", h.folders!.chats, "444", [{ id: "7070", type: 0, allow: String(VIEW), deny: "0" }]);
  const before = [structuredClone(shared.permission_overwrites), structuredClone(role.permission_overwrites)];
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("so Sam Okafor's General is called General Sam Okafor 2.");
  expect(await add(`discord 444 ${h.discord.guild.id}`)).toContain("so Ida Berg's General is called General Ida Berg 2.");
  expect(await generalPlace(h, "222")).not.toBe(shared.id);
  expect(await generalPlace(h, "444")).not.toBe(role.id);
  expect([shared.permission_overwrites, role.permission_overwrites]).toEqual(before);
  expect([...changes(h, shared.id), ...changes(h, role.id)]).toEqual([]);
}, SLOW);

test("[IH26][CH61][BD49] a channel made as the Hub makes a General but in a category of a person's own is no General an earlier Add made", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const projects = h.discord.channel("Projects", 4);
  const look = shaped(h, "General Sam Okafor", projects.id, "222");
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("so Sam Okafor's General is called General Sam Okafor 2.");
  expect(await generalPlace(h, "222")).not.toBe(look.id);
  expect(changes(h, look.id)).toEqual([]);
}, SLOW);

test("[IH26][CH61][CH58][BD49] a General an earlier Add made for one account is never bound for another person of the same name, and its own person's next Add binds it", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  h.discord.person("444", "Sam Okafor");
  // 222's General, made by an Add whose answer was lost.
  const orphan = shaped(h, "General Sam Okafor", h.folders!.chats, "222");
  expect(await add(`discord 444 ${h.discord.guild.id}`)).toContain("so Sam Okafor's General is called General Sam Okafor 2.");
  const other = (await generalPlace(h, "444"))!;
  expect(other).not.toBe(orphan.id);
  expect(h.discord.channels.get(other)!.name).toBe("General Sam Okafor 2");
  expect(h.discord.write(orphan.id, "444", "Hello")).toBeNull();
  const posts = channelPosts(h);
  const said = await add(`discord 222 ${h.discord.guild.id}`);
  expect(said).toContain("General Sam Okafor (Discord)");
  expect(said).not.toContain("already, so");
  expect(await generalPlace(h, "222")).toBe(orphan.id);
  expect(channelPosts(h)).toBe(posts);
}, SLOW);

test("[IH26][CH61][BD49][CH25] a channel a deleted chat left behind is never bound as a General, even one shaped as the Hub makes them", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  const left = shaped(h, "General Sam Okafor", h.folders!.chats, "222");
  // A deleted chat whose channel Discord refused to delete.
  await h.sql`insert into tombstones (chat, at, erased) values (9001, ${h.t.clock.now()}, ${{ channel: left.id }})`;
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("so Sam Okafor's General is called General Sam Okafor 2.");
  expect(await generalPlace(h, "222")).not.toBe(left.id);
  expect(changes(h, left.id)).toEqual([]);
}, SLOW);

test("[IH26][CH61][CH02][BD49] a General made in a Chats 2 its own put made, with its answer lost, is found there and bound, never made twice", async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  // Mara's General and 49 channels of someone outside the household fill Chats, so the put makes Chats 2.
  for (let i = 0; i < 49; i++) h.discord.channel(`Kept ${i}`, 0, h.folders!.chats);
  // Discord makes the General in Chats 2, and its answer is lost on the way back.
  const real = globalThis.fetch;
  let lost = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = init?.method === "POST" && url.pathname.endsWith(`/guilds/${h.discord.guild.id}/channels`) ? JSON.parse(String(init.body)) : null;
    const answer = await real(input, init);
    if (body?.type === 0 && answer.ok) { lost++; throw Object.assign(new Error("Unable to connect."), { code: "ConnectionRefused" }); }
    return answer;
  }) as typeof fetch;
  let said: string;
  try { said = await add(`discord 222 ${h.discord.guild.id}`); } finally { globalThis.fetch = real; }
  expect(lost).toBe(1);
  expect(said).toContain("Sam Okafor is added");
  const second = (await h.sql`select chats_overflow from discord_servers`)[0].chats_overflow as string[];
  expect(second).toHaveLength(1);
  const generals = [...h.discord.channels.values()].filter(c => c.type === 0 && c.name === "General Sam Okafor");
  expect(generals.map(c => c.id)).toEqual([(await generalPlace(h, "222"))!]);
  expect(generals[0]!.parent_id).toBe(second[0]!);
}, SLOW);

test("[CH02][CH20][IH26] a chat the Hub makes, a chat it reopens and a General it adds keep their Chats from the put, so a Chats deleted before the next channel read brings them back", async () => {
  const { h, mara } = await household();
  // No channel read between the puts below and the deletion of Chats.
  setting(h, { channelRead: 3600 });
  await h.run(1);
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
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
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("Sam Okafor is added");
  const sam = (await generalPlace(h, "222"))!;
  expect((await h.sql`select chats_in from chats where place = ${sam}`)[0].chats_in).toBe(chats);
  h.discord.removeChannel(chats);
  setting(h, { channelRead: 5 });
  const remade = async () => (await h.sql`select chats_folder from discord_servers`)[0].chats_folder as string;
  expect(await until(h, async () => {
    const now = await remade();
    return now !== chats && [garden.place, recipes.place, sam].every(p => h.discord.channels.get(p)!.parent_id === now);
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

for (const [what, wrong] of [
  ["everyone is not denied", (c: FakeChannel) => { c.permission_overwrites[1]!.deny = "0"; }],
  ["the person may not write", (c: FakeChannel) => { c.permission_overwrites[2]!.allow = String(VIEW | HISTORY); }],
] as const) test(`[IH26][CH61][CH58][BD49] a channel in Chats with the General's name and the right ids, where ${what}, is no General an earlier Add made`, async () => {
  const { h } = await household({ start: false });
  const add = board(h);
  h.discord.person("222", "Sam Okafor");
  // Every other condition of a lost-answer General holds: the three overwrites by id and type, in Chats, the name, no chat.
  const look = shaped(h, "General Sam Okafor", h.folders!.chats, "222");
  wrong(look);
  const before = structuredClone(look.permission_overwrites);
  expect(await add(`discord 222 ${h.discord.guild.id}`)).toContain("so Sam Okafor's General is called General Sam Okafor 2.");
  expect(await generalPlace(h, "222")).not.toBe(look.id);
  expect(look.permission_overwrites).toEqual(before);
  expect(changes(h, look.id)).toEqual([]);
}, SLOW);

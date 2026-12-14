import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { startJob } from "./jobs.ts";
import { botRights, checkAddedPerson } from "./rights.ts";
import { openApps } from "./runtime.ts";
import { Discord } from "./discord.ts";
import { setting } from "./test-chats.ts";
import { request } from "./lifecycle.ts";
import { chatNamed, household, read, until } from "./test-lifecycle.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

for (const refusal of ["protection", "creation"] as const) test(`[CH53][CH15][IH15] archived reconnect ends a permanent ${refusal} refusal with one true General line`, async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  h.discord.removeChannel(chat.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  const everyone = h.discord.roles.get(h.discord.guild.id)!;
  const roles = [...h.discord.roles.values()].map(r => [r.id, r.permissions] as const);
  if (refusal === "protection") {
    h.discord.channels.get(h.folders!.archive)!.permission_overwrites = [];
    everyone.permissions = String(BigInt(everyone.permissions) & ~(1n << 36n));
  } else {
    // A channel is made with no permissions of its own, so what refuses its making is Manage Channels.
    for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~(1n << 4n));
  }
  const id = await request(h.sql, { chat: chat.id, kind: "reconnect", from: mara.discord!.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from requests where id = ${id}`)[0].state === "done")).toBe(true);
  const text = refusal === "protection" ? "Discord refused to finish its archive protection" : "Discord refused to reconnect Recipes";
  // The line is said once, and the rights check names the right that refused the making (IH15).
  const stored = async () => (await h.sql`select text from posts where kind = ${refusal === "protection" ? "lineReconnectUnprotected" : "lineReconnectRefused"}`).length;
  expect(await until(h, async () => await stored() === 1)).toBe(true);
  if (refusal === "protection") expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)))).toBe(true);
  const writes = () => h.discord.requests.filter(r => ["POST", "PUT", "PATCH"].includes(r.method) && (r.path.endsWith("/channels") || r.path.includes("/permissions/"))).length;
  const before = writes();
  await h.run(35);
  expect(writes()).toBe(before);
  expect(await stored()).toBe(1);
  const row = (await chatNamed(h, "Recipes"))!;
  expect(row.state).toBe("archived");
  if (refusal === "protection") {
    expect(row.gone_at).toBeNull();
  } else {
    expect(row.gone_at).not.toBeNull();
    const rights = await botRights(h.t.home, h.sql);
    expect(rights.findings.some(f => JSON.stringify(f.what).includes("Manage Channels"))).toBe(true);
    const app = (await openApps(h.t.home, h.sql)).discord as Discord;
    expect(BigInt(new URL(await app.invite(h.discord.guild.id)).searchParams.get("permissions")!) & (1n << 4n)).toBe(1n << 4n);
    for (const [id, permissions] of roles) h.discord.roles.get(id)!.permissions = permissions;
    await checkAddedPerson(h.t.home, h.sql, h.t.machine, h.t.clock.now());
  }
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)))).toBe(true);
  await h.run(10);
  expect(read(h, mara.discord!.place).filter(s => s.includes(text))).toHaveLength(1);
}, SLOW);

test("[CH15][CH17][CH18][IH15] an Archive hidden from the bot is named so, ends once, names stopped jobs and acknowledges a waiting Discord message", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await startJob(h.sql, { chat: chat.id, kind: "worker", label: "the worker Plan meals", machine: h.t.machine, at: h.t.clock.now() }, async () => {});
  const archive = h.discord.channels.get(h.folders!.archive)!;
  archive.permission_overwrites = [...archive.permission_overwrites.filter(o => o.id !== h.discord.bot.id), { id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 10n) }];
  const id = await request(h.sql, { chat: chat.id, kind: "archive", from: mara.discord!.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from requests where id = ${id}`)[0].state === "done")).toBe(true);
  const gone = "because the Hub's bot cannot view the Archive category in Discord";
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(gone) && s.includes("Stopped with it: the worker Plan meals.")))).toBe(true);
  expect(read(h, mara.discord!.place).join("\n")).not.toContain("deleted");
  // A hidden category may have room: no other is made beside it, and it stops no chat on the server (IH15).
  expect([...h.discord.channels.values()].some(c => c.name.startsWith("Archive ") || (c.name === "Archive" && c.id !== archive.id))).toBe(false);
  await checkAddedPerson(h.t.home, h.sql, h.t.machine, h.t.clock.now());
  expect(await h.sql`select key from warnings where kind = 'bot-rights'`).toEqual([]);
  const before = h.discord.requests.filter(r => r.method === "PATCH").length;
  await h.run(35);
  expect(h.discord.requests.filter(r => r.method === "PATCH").length).toBe(before);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  expect(read(h, mara.discord!.place).filter(s => s.includes(gone))).toHaveLength(1);
  const message = h.discord.write(chat.place, "111", "Can we make soup?")!;
  expect(message).not.toBeNull();
  expect(await until(h, () => read(h, chat.place).includes("This chat is archived. Reopen it on the Board to talk here."))).toBe(true);
  await h.run(10);
  expect(read(h, chat.place).filter(s => s.includes("This chat is archived."))).toHaveLength(1);
  expect((await h.message(message.id))?.taken).toBe(false);
}, SLOW);

test("[CH11][CH14][CH20][CH53] full Archive categories get numbered successors, followed and reopened normally", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  for (let i = 0; i < 50; i++) h.discord.channel(`Kept ${i}`, 0, h.folders!.archive);
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  const second = [...h.discord.channels.values()].find(c => c.name === "Archive 2")!;
  expect(second).toBeDefined();
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(second.id);
  await h.run(10);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  await request(h.sql, { chat: chat.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "open")).toBe(true);
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(h.folders!.chats);
  h.discord.channels.get(chat.place)!.parent_id = second.id;
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  h.discord.removeChannel(chat.place);
  for (let i = 0; i < 50; i++) h.discord.channel(`Kept more ${i}`, 0, second.id);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  await request(h.sql, { chat: chat.id, kind: "reconnect", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.gone_at === null)).toBe(true);
  const third = [...h.discord.channels.values()].find(c => c.name === "Archive 3")!;
  expect(third).toBeDefined();
  const row = (await chatNamed(h, "Recipes"))!;
  expect(h.discord.channels.get(row.place)!.parent_id).toBe(third.id);
  expect(h.discord.write(row.place, "111", "Read only")).toBeNull();
  await h.run(10);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
}, SLOW);

test("[CH09][X35] a refused hand-made channel tells its maker once and waits for changed rights", async () => {
  const { h, mara } = await household();
  setting(h, { channelRead: 5 });
  const roles = [...h.discord.roles.values()].map(r => [r.id, r.permissions] as const);
  for (const role of h.discord.roles.values()) role.permissions = String(BigInt(role.permissions) & ~(1n << 28n));
  const channel = h.discord.channel("Garden", 0, h.folders!.chats, "111");
  const puts = () => h.discord.requests.filter(r => r.method === "PUT" && r.path.includes(`/channels/${channel.id}/`)).length;
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes("Discord refused to make Garden private")))).toBe(true);
  const before = puts();
  await h.run(35);
  expect(puts()).toBe(before);
  expect(read(h, mara.discord!.place).filter(s => s.includes("Discord refused to make Garden private"))).toHaveLength(1);
  expect(await chatNamed(h, "Garden")).toBeUndefined();
  for (const [id, permissions] of roles) h.discord.roles.get(id)!.permissions = permissions;
  expect(await until(h, async () => !!await chatNamed(h, "Garden"))).toBe(true);
  expect(h.discord.effective(channel.id, "222") & (1n << 10n)).toBe(0n);
}, SLOW);

test("[IH15][CH02][CH11][CH20][CH53][AM11][X43] the specs state required rights consistently, and that a chat's channel gets no permissions of its own", async () => {
  const spec = async (file: string) => Bun.file(new URL(`../../../specs/${file}.md`, import.meta.url)).text();
  const chats = await spec("204-chats");
  expect(chats).toContain("A new chat's channel and a General get no permissions of their own");
  for (const id of ["CH11", "CH20", "CH53"]) {
    const rule = chats.split("\n").find(s => s.startsWith("- ") && s.endsWith(`✅ \`${id}\``))!;
    expect(rule).not.toContain("private to its person");
  }
  expect(chats).toContain("Manage Roles is a required bot right");
  const install = await spec("200-install-hub");
  expect(install).toContain("Manage Roles is required");
  expect(install).not.toContain("the Chats and Archive category settings");
  expect(await spec("211-agent-messages")).toContain("An injected press from another person");
  expect(await spec("000-everywhere")).toContain("on a platform that permits shared chats");
});

test("[CH11][CH15][CH53][IH28] a deleted Archive category is made again, for an archive and for an archived chat's Reconnect", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const archived = async () => {
    const row = (await chatNamed(h, "Recipes"))!;
    const archive = (await h.sql`select archive_folder from discord_servers`)[0].archive_folder as string;
    const category = h.discord.channels.get(archive)!;
    expect(category.name).toBe("Archive");
    expect(h.discord.channels.get(row.place)!.parent_id).toBe(archive);
    expect(h.discord.write(row.place, "111", "Read only")).toBeNull();
    return archive;
  };
  h.discord.removeChannel(h.folders!.archive);
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  const first = await archived();
  expect(first).not.toBe(h.folders!.archive);
  expect(await until(h, () => read(h, chat.place).some(s => s.includes("Recipes is archived.")))).toBe(true);
  h.discord.removeChannel(chat.place);
  h.discord.removeChannel(first);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  const id = await request(h.sql, { chat: chat.id, kind: "reconnect", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from requests where id = ${id}`)[0].state === "done")).toBe(true);
  expect((await chatNamed(h, "Recipes"))?.gone_at).toBeNull();
  expect(await archived()).not.toBe(first);
  expect(read(h, mara.discord!.place).join("\n")).not.toContain("Discord refused");
  await h.run(10);
  expect((await chatNamed(h, "Recipes"))?.state).toBe("archived");
  expect(await h.sql`select key from warnings where kind = 'bot-rights'`).toEqual([]);
}, SLOW);

test("[CH11][CH15] a full Archive whose channels the bot cannot view still gets Archive 2", async () => {
  const { h, mara } = await household();
  for (let i = 0; i < 50; i++) {
    const c = h.discord.channel(`Private ${i}`, 0, h.folders!.archive);
    c.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 10n) }];
  }
  const chat = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: chat.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.state === "archived")).toBe(true);
  const second = [...h.discord.channels.values()].find(c => c.name === "Archive 2")!;
  expect(second).toBeDefined();
  expect(h.discord.channels.get(chat.place)!.parent_id).toBe(second.id);
  expect(await until(h, () => read(h, chat.place).some(s => s.includes("Recipes is archived.")))).toBe(true);
  expect(h.discord.write(chat.place, "111", "Read only")).toBeNull();
}, SLOW);

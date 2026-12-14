import { PinnedClock } from "../clock.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { join, resolve } from "node:path";
import { symlinkSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { presetId } from "../engines/presets.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { CLI, doneAll, onDone, testHome } from "../test-home.ts";
import { runCheck } from "../check.ts";
import { testBoard } from "../board/test-board.ts";
import { FakeDiscord } from "./test-discord.ts";
import { FakeTelegram } from "./test-telegram.ts";
import { fakePlatforms, OPUS, chatHome, setting } from "./test-chats.ts";
import { Discord } from "./discord.ts";
import { openApps, startChats } from "./runtime.ts";
import { household, tool } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import { blocked } from "./posts.ts";
import { addOnePerson, folders } from "./people.ts";
import { install } from "../install.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

function setup() {
  const t = testHome();
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(t.bin, "imprnt"));
  const discord = new FakeDiscord(t.clock);
  discord.now = () => t.clock.now();
  onDone(async () => discord.stop());
  const telegram = new FakeTelegram();
  onDone(async () => telegram.stop());
  fakePlatforms(t, discord, telegram);
  writeFileSync(t.home.settings, JSON.stringify({ timeZone: "UTC", presets: [OPUS], household: presetId(OPUS), channelRead: 5, fastRead: 1, slowRead: 1 }));
  fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  return { t, discord };
}

releaseTest("[IH26][IH27][IH28][CH02][CH09][CH11][CH20][CH52][CH53][CH25][IH15][MS02][MS29][BD49] two installed people use separate servers through one bot", async () => {
  const { t, discord } = setup();
  const first = discord.guild.id;
  const second = discord.addServer("Cedar room");
  discord.person("111", "Mara Lind");
  discord.person("222", "Sam Okafor", [], second);
  const existing = discord.channel("Chats", 4, null, "222", second);
  const install = await t.install(["main", "", "discord", discord.token, `discord 111 ${first}`, "y", `discord 222 ${second}`, "n"]);
  expect(install.code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 4);
  onDone(() => sql.close());
  const people = await sql`select * from accounts order by person` as { person: number; account: string; server: string }[];
  expect(people.map(p => p.server)).toEqual([first, second]);
  const folders = await sql`select * from discord_servers order by id` as { id: string; chats_folder: string; archive_folder: string }[];
  expect(folders).toHaveLength(2);
  expect(folders.find(f => f.id === second)!.chats_folder).toBe(existing.id);
  for (const f of folders) {
    expect([...discord.channels.values()].filter(c => c.guild_id === f.id && c.type === 4)).toHaveLength(2);
    const archive = discord.channels.get(f.archive_folder)!;
    expect(archive.permission_overwrites.find(o => o.id === f.id)?.deny).not.toBe("0");
    expect(archive.permission_overwrites.some(o => o.id === (f.id === first ? second : first))).toBe(false);
  }
  const generals = await sql`select * from chats where general order by person`;
  for (const [i, c] of generals.entries()) {
    expect(discord.channels.get(c.place)?.guild_id).toBe(c.server);
    expect(discord.effective(c.place, people[i]!.account) & (1n << 10n)).toBe(1n << 10n);
    expect(discord.effective(c.place, people[1 - i]!.account) & (1n << 10n)).toBe(0n);
  }
  // The server lives with the account only, never in the settings file as a second copy.
  expect(readFileSync(t.home.settings, "utf8")).not.toContain("server");
  const board = await testBoard(t);
  const settings = await board.get("/settings");
  expect(settings.text).toContain("Discord · Cedar room");
  expect(settings.text).toContain("Discord · Lind household");
  expect((await board.get("/secrets")).text).toContain("Cedar room");
  const runtime = startChats({ home: t.home, sql, clock: t.clock, machine: t.machine, log: t.log, apps: await openApps(t.home, sql),
    turn: { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work } });
  onDone(() => runtime.stop({ endTurns: true }));
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { t.clock.advance(1000); await runtime.idle(["turn"]); await Bun.sleep(10); } };
  const until = async (ok: () => Promise<boolean> | boolean) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await tick(); } expect(await ok()).toBe(true); };
  await until(() => discord.gateway.some(g => g.identified));
  const chat = async (name: string) => (await sql`select * from chats where name = ${name}`)[0];
  const approve = async (account: string) => {
    await until(async () => !!(await sql`select 1 from questions where kind = 'new-chat' and state = 'open' and platform_id is not null`).length);
    const [q] = await sql`select * from questions where kind = 'new-chat' and state = 'open' and platform_id is not null order by id desc limit 1`;
    const button = discord.buttons(q.platform_id).find(b => b.label === "✅ Approve")!;
    expect((await discord.press(q.platform_id, account, button.id)).answered).toBe(true);
  };
  for (const [i, name] of ["Garden", "Recipes"].entries()) {
    const g = generals[i]!;
    const [asked] = await sql`insert into messages (chat, platform_id, person, text, received_at, acked_at, taken) values (${g.id}, ${`ask-${i}`}, ${g.person}, 'Make a chat', ${t.clock.now()}, ${t.clock.now()}, true) returning id`;
    // The turn answering it, by its engine's folder, as the chat tools find it (CH16 X43); another machine's, so left alone.
    const folder = `${g.id}-ask-${i}`;
    await sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder) values ('message', ${asked.id}, ${g.id}, 'elsewhere', ${t.clock.now()}, ${{ engine: "claude-code" }}, 'test', 'test', ${folder})`;
    expect((await tool({ home: t.home, chat: g.id, person: g.person, clock: t.clock, folder: join(t.work, folder) }, "chat_new", { name })).refused).toBe(false);
    await approve(people[i]!.account);
    await until(async () => (await chat(name))?.state === "open");
    const made = await chat(name);
    expect(made.server).toBe(g.server);
    expect(discord.channels.get(made.place)).toMatchObject({ guild_id: g.server, parent_id: folders.find(f => f.id === g.server)!.chats_folder });
  }
  expect(discord.identifies).toBe(1);
  const recipes = await chat("Recipes");
  await request(sql, { chat: recipes.id, kind: "archive", at: t.clock.now() });
  await until(async () => (await chat("Recipes"))?.state === "archived");
  expect(discord.channels.get(recipes.place)?.parent_id).toBe(folders.find(f => f.id === second)!.archive_folder);
  expect(discord.write(recipes.place, "222", "Cannot write in Archive")).toBeNull();
  await request(sql, { chat: recipes.id, kind: "reopen", at: t.clock.now() });
  await until(async () => (await chat("Recipes"))?.state === "open");
  expect(discord.channels.get(recipes.place)?.parent_id).toBe(existing.id);
  discord.channels.get(recipes.place)!.name = "Meals";
  await until(async () => !!await chat("Meals"));
  discord.removeChannel(recipes.place);
  await until(async () => !!(await chat("Meals"))?.gone_at);
  await request(sql, { chat: recipes.id, kind: "reconnect", at: t.clock.now() });
  await until(async () => !(await chat("Meals"))?.gone_at);
  expect(discord.channels.get((await chat("Meals")).place)?.guild_id).toBe(second);
  const check = () => runCheck({ home: t.home, tailscale: t.tailscale, clock: t.clock, machine: t.machine, log: t.log, programs: t.programs });
  const role = discord.servers.get(second)!.roles.get(discord.servers.get(second)!.members.get(discord.bot.id)![0]!)!;
  role.permissions = String(BigInt(role.permissions) & ~(1n << 7n));
  await check();
  const manualA = discord.channel("Seedlings", 0, folders.find(f => f.id === first)!.chats_folder, "111", first);
  const manualB = discord.channel("Bread", 0, existing.id, "222", second);
  await until(async () => !!await chat("Seedlings"));
  expect((await chat("Seedlings")).place).toBe(manualA.id);
  expect(await chat("Bread")).toBeUndefined();
  expect((await sql`select what from warnings where kind = 'bot-feature-rights'`).some((w: { what: unknown }) => JSON.stringify(w.what).includes("Cedar room"))).toBe(true);
  role.permissions = String(BigInt(role.permissions) | (1n << 7n));
  await check();
  await until(async () => !!await chat("Bread"));
  expect((await chat("Bread")).place).toBe(manualB.id);
  expect(discord.requests.some(r => r.path.endsWith(`/guilds/${second}/audit-logs`))).toBe(true);
  // One required right lost stops only that server. A new message elsewhere still reaches its engine and answer.
  const botOverwrite = discord.channels.get(generals[1]!.place)!.permission_overwrites.find(o => o.id === discord.bot.id)!;
  const before = { ...botOverwrite };
  botOverwrite.allow = String(BigInt(botOverwrite.allow) & ~(1n << 11n));
  botOverwrite.deny = String(BigInt(botOverwrite.deny) | (1n << 11n));
  await check();
  expect(await blocked(sql, "discord", generals[0]!.place)).toBe(false);
  expect(await blocked(sql, "discord", generals[1]!.place)).toBe(true);
  const stopped = discord.say(generals[1]!.place, "222", "Wait for rights");
  const working = discord.say(generals[0]!.place, "111", "Still working");
  await until(async () => !!(await sql`select delivered_at from messages where platform_id = ${working.id}`)[0]?.delivered_at);
  expect(await sql`select 1 from messages where platform_id = ${stopped.id}`).toHaveLength(0);
  expect((await sql`select what from warnings where kind = 'bot-rights'`).some((w: { what: unknown }) => JSON.stringify(w.what).includes("Cedar room"))).toBe(true);
  Object.assign(botOverwrite, before);
  await check();
  await until(async () => !!(await sql`select delivered_at from messages where platform_id = ${stopped.id}`)[0]?.delivered_at);
  discord.person("111", "Mara Lind", [], second);
  const cross = discord.say(generals[1]!.place, "111", "A household visitor");
  await until(async () => (await sql`select cursor from chats where id = ${generals[1]!.id}`)[0]?.cursor === cross.id);
  expect(await sql`select 1 from messages where platform_id = ${cross.id}`).toHaveLength(0);
  expect(await sql`select 1 from strangers`).toHaveLength(0);
  discord.say(generals[1]!.place, "999", "A stranger");
  await until(async () => !!(await sql`select 1 from strangers`).length);
  expect(await sql`select 1 from warnings where kind = 'stranger'`).toHaveLength(1);
  expect((await board.get("/chats")).text).toContain("Cedar room");
  const bread = await chat("Bread");
  await request(sql, { chat: bread.id, kind: "delete", person: bread.person, at: t.clock.now() });
  await until(async () => !await chat("Bread"));
  expect(discord.channels.has(manualB.id)).toBe(false);
  expect(discord.channels.has(manualA.id)).toBe(true);
}, SLOW);

releaseTest("[IH26][IH28][BD49] invitation uses application id and checked permission bits; unjoined servers refuse until invited", async () => {
  const { t, discord } = setup();
  discord.application.id = "900000000000000099";
  discord.joined.clear();
  discord.person("111", "Mara Lind");
  const first = discord.guild.id;
  const install = await t.install(["main", "", "discord", discord.token, `discord 111 ${first}`]);
  expect(install.said.join("\n")).toContain("install: the bot is not in that Discord server yet. Invite it with this link: ");
  expect(install.said.join("\n")).toContain(". Then finish with Add a person on the Board, with the same account and server.");
  const invitation = install.said.join("\n").match(/https:\/\/discord.com\/oauth2\/authorize\?\S+/)?.[0].replace(/\.$/, "");
  expect(invitation).toBeDefined();
  const url = new URL(invitation!);
  expect(url.searchParams.get("client_id")).toBe(discord.application.id);
  expect(invitation).toContain("scope=bot%20applications.commands");
  // Independent expected API permissions: channel, server, audit, and thread bits; no Administrator.
  const required = [4, 6, 7, 10, 11, 15, 16, 28, 35, 36, 38].reduce((n, bit) => n | (1n << BigInt(bit)), 0n);
  expect(url.searchParams.get("permissions")).toBe(String(required));
  const app = new Discord(discord.url, discord.token);
  await expect(app.server(first)).rejects.toMatchObject({ status: 404 });
  await expect(app.channels(first)).rejects.toMatchObject({ status: 404 });
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  expect(await sql`select * from people`).toHaveLength(0);
  const board = await testBoard(t);
  const invited = await board.post("/people/add", { accounts: `discord 111 ${first}` });
  expect(invited.html).toContain(`href="${invitation!.replaceAll("&", "&amp;")}"`);
  expect(invited.text).toContain("The bot is not in that Discord server yet. Invite it with this link:");
  expect(invited.text).toContain(". Then press Add again.");
  expect(invited.text).not.toContain("finish with Add a person");
  discord.joined.add(first);
  expect((await board.post("/people/add", { accounts: `discord 111 ${first}` })).text).toContain("Mara Lind");
  expect(await sql`select * from people`).toHaveLength(1);
  discord.person("222", "Sam Okafor");
  await board.post("/people/add", { accounts: `discord 222 ${first}` });
  expect(await sql`select distinct place from chats where general`).toHaveLength(2);
  expect([...discord.channels.values()].filter(c => c.type === 4)).toHaveLength(2);
}, SLOW);

releaseTest("[IH28][IH26] the install prepares a server's folders once, however many people it adds there", async () => {
  const { t, discord } = setup();
  const first = discord.guild.id;
  discord.person("111", "Mara Lind");
  discord.person("222", "Sam Okafor");
  const install = await t.install(["main", "", "discord", discord.token, `discord 111 ${first}`, "y", `discord 222 ${first}`, "n"]);
  expect(install.code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  expect(await sql`select distinct place from chats where general`).toHaveLength(2);
  expect(install.said.filter(l => l.includes("Discord folders Chats and Archive are ready"))).toHaveLength(1);
  // Folder setup reads twice; each of the two additions checks rights immediately, then install checks once.
  expect(discord.requests.filter(r => r.method === "GET" && r.path.endsWith(`/guilds/${first}/channels`))).toHaveLength(5);
}, SLOW);

test("[CH02][CH11][IH28] a General made into a full Chats category goes into Chats 2", async () => {
  const { t, discord } = setup();
  const first = discord.guild.id;
  discord.person("111", "Mara Lind");
  const chats = discord.channel("Chats", 4);
  for (let i = 0; i < 50; i++) discord.channel(`Kept ${i}`, 0, chats.id);
  const install = await t.install(["main", "", "discord", discord.token, `discord 111 ${first}`, "n"]);
  expect(install.code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  const [general] = await sql`select place from chats where general`;
  const second = [...discord.channels.values()].find(c => c.type === 4 && c.name === "Chats 2")!;
  expect(second).toBeDefined();
  expect(discord.channels.get(general.place)!.parent_id).toBe(second.id);
  expect((await sql`select chats_overflow from discord_servers`)[0].chats_overflow).toEqual([second.id]);
}, SLOW);

test("[IH28][IH15] Discord refusing the Archive's permissions leaves the install going, and the rights check names the thread rights", async () => {
  const { t, discord } = setup();
  const first = discord.guild.id;
  discord.person("111", "Mara Lind");
  const everyone = discord.roles.get(first)!;
  everyone.permissions = String(BigInt(everyone.permissions) & ~(1n << 36n));
  const install = await t.install(["main", "", "discord", discord.token, `discord 111 ${first}`, "n"]);
  expect(install.code).toBe(0);
  const said = install.said.join("\n");
  // The Archive is not write-only for the bot, so the install does not say it is.
  expect(said).not.toContain("Only the bot can write in archived chats");
  expect(said).toContain("Mara Lind added");
  expect(said).toContain("check: The bot lacks Create Private Threads needed to protect Archive in Lind household.");
  expect(discord.requests.some(r => r.method === "PUT" && r.path.includes("/permissions/"))).toBe(true);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  const [folders] = await sql`select * from discord_servers where id = ${first}`;
  expect(discord.channels.get(folders.archive_folder)!.permission_overwrites).toEqual([]);
  const warnings = await sql`select what from warnings where kind = 'bot-feature-rights'` as { what: unknown }[];
  expect(warnings.map(w => JSON.stringify(w.what)).filter(w => w.includes("rightsThreadsWhat") && w.includes("Create Private Threads"))).toHaveLength(1);
}, SLOW);

test("[MS29] Discord server routes keep independent rate-limit buckets on the one adapter", async () => {
  const clock = new PinnedClock("2026-11-30T09:00:00Z");
  const fake = new FakeDiscord(clock);
  fake.now = () => clock.now();
  const second = fake.addServer("Cedar room");
  const app = new Discord(fake.url, fake.token, clock);
  app.useScheduler(clock);
  onDone(async () => { app.close(); fake.stop(); });
  fake.channel("Garden");
  const recipes = fake.channel("Recipes", 0, null, "222", second);
  // Both major routes first learn the same Discord bucket hash.
  for (const server of [fake.guild.id, second]) {
    fake.limits.push({ method: "GET", path: `/guilds/${server}/channels`, until: clock.now().getTime() + 5000, remaining: 3, bucket: "guild-channels" });
    await app.channels(server);
  }
  fake.limits.length = 0;
  fake.limits.push({ method: "GET", path: `/guilds/${fake.guild.id}/channels`, until: clock.now().getTime() + 5000, remaining: 0, bucket: "guild-channels" });
  await expect(app.channels(fake.guild.id)).rejects.toMatchObject({ retryAt: new Date(clock.now().getTime() + 5000) });
  expect((await app.channels(second)).map(c => c.id)).toEqual([recipes.id]);
  clock.advance(5000);
  expect(await app.channels(fake.guild.id)).toHaveLength(1);
});

test("[IH26][IH28][BD49] setup touches only the person's explicitly named server", async () => {
  const { t, discord } = setup();
  discord.person("111", "Mara Lind");
  const archive = discord.channel("Archive", 4);
  const old = discord.channel("Old plans", 0, archive.id);
  const untouched = JSON.stringify([...discord.channels.values()]);
  const second = discord.addServer("Cedar room");
  discord.joined.delete(second);
  const install = await t.install(["main", "", "discord", discord.token, "discord 111"]);
  expect(install.said.join("\n")).toContain("server");
  expect(JSON.stringify([...discord.channels.values()])).toBe(untouched);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  expect(await sql`select * from people`).toHaveLength(0);
  const board = await testBoard(t);
  const invite = await board.post("/people/add", { accounts: `discord 111 ${second}` });
  expect(invite.html).toContain("https://discord.com/oauth2/authorize");
  expect(JSON.stringify([...discord.channels.values()])).toBe(untouched);
  discord.joined.add(second);
  await board.post("/people/add", { accounts: `discord 111 ${second}` });
  expect(await sql`select server from accounts`).toEqual([{ server: second }]);
  expect([...discord.channels.values()].filter(c => c.guild_id === discord.guild.id)).toEqual([archive, old]);
  expect(discord.requests.filter(r => r.method !== "GET" && (r.path.includes(`/guilds/${discord.guild.id}/`) || r.path.includes(`/channels/${archive.id}/`) || r.path.includes(`/channels/${old.id}/`)))).toEqual([]);
}, SLOW);

test("[IH15][X06] failed checks and missing tokens keep current server rights warnings until recovery", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const c = h.discord.channels.get(mara.discord!.place)!;
  c.permission_overwrites.push({ id: h.discord.bot.id, type: 1, allow: "0", deny: String((1n << 11n) | (1n << 4n)) });
  const check = () => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  await check();
  const warnings = () => h.sql`select key from warnings where kind in ('bot-rights', 'bot-feature-rights') order by key`;
  const before = await warnings();
  expect(before.length).toBe(2);
  h.discord.failingLists = 1;
  expect((await check()).rightsPassed).toBe(false);
  expect(await warnings()).toEqual(before);
  expect(await blocked(h.sql, "discord", c.id)).toBe(true);
  const token = join(h.t.home.bots, "discord");
  const bytes = readFileSync(token);
  unlinkSync(token);
  expect((await check()).rightsPassed).toBe(false);
  expect(await warnings()).toEqual(before);
  writeFileSync(token, bytes);
  c.permission_overwrites.length = 0;
  expect((await check()).rightsPassed).toBe(true);
  expect(await warnings()).toEqual([]);
}, SLOW);

test("[IH15][IH28] the thread rights an archive grants the bot are checked on the server, as one feature warning", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const everyone = h.discord.roles.get(h.discord.guild.id)!;
  const all = BigInt(everyone.permissions);
  everyone.permissions = String(all & ~((1n << 36n) | (1n << 38n)));
  const check = () => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  const warnings = () => h.sql`select kind, key, what from warnings where kind in ('bot-rights', 'bot-feature-rights') order by key` as Promise<{ kind: string; key: string; what: unknown }[]>;
  // Only archiving needs them: the onboarding check passes and the person's chat keeps working.
  expect((await check()).rightsPassed).toBe(true);
  const first = await warnings();
  expect(first.map(w => w.kind)).toEqual(["bot-feature-rights"]);
  expect(JSON.stringify(first[0]!.what)).toContain("rightsThreadsWhat");
  expect(JSON.stringify(first[0]!.what)).toContain("Create Private Threads and Send Messages in Threads");
  expect(JSON.stringify(first[0]!.what)).toContain("Lind household");
  expect(await blocked(h.sql, "discord", mara.discord!.place)).toBe(false);
  // A third missing thread right, first in Discord's order, is the same cause: still one warning, under the same key.
  everyone.permissions = String(all & ~((1n << 35n) | (1n << 36n) | (1n << 38n)));
  await check();
  const second = await warnings();
  expect(second.map(w => w.key)).toEqual(first.map(w => w.key));
  expect(JSON.stringify(second[0]!.what)).toContain("Create Public Threads, Create Private Threads and Send Messages in Threads");
  everyone.permissions = String(all);
  await check();
  expect(await warnings()).toEqual([]);
}, SLOW);

test("[CH09][CH56] a failed creation reserves its name only in its own server", async () => {
  const { h, mara } = await household({ start: false });
  const second = h.discord.addServer("Cedar room");
  const sam = await h.person("Sam Okafor", { discord: "222" });
  await h.sql`update accounts set server = ${second} where person = ${sam.id}`;
  await folders({ say: () => {} }, h.sql, (await openApps(h.t.home, h.sql)).discord!, second);
  const [f] = await h.sql`select chats_folder from discord_servers where id = ${second}`;
  const failed = await h.chat(mara.id, "discord", "Garden");
  await h.sql`update chats set state = 'making', place = null where id = ${failed.id}`;
  await h.sql`insert into chat_steps (chat, step, ordinal, state, cause, told) values (${failed.id}, 'channel', 0, 'failed', 'refused', true)`;
  const manual = h.discord.channel("Garden", 0, f.chats_folder, "111", second);
  await h.start({ parts: { turns: false } });
  await h.run(1);
  expect((await h.sql`select name, server from chats where place = ${manual.id}`)[0]).toEqual({ name: "Garden 2", server: second });
  expect((await h.sql`select state from chat_steps where chat = ${failed.id}`)[0].state).toBe("failed");
}, SLOW);

test("[IH26][BD49][X04] Add a person is one save in the database: a settings file that cannot be written does not half-add them", async () => {
  const { t, discord } = setup();
  discord.person("111", "Mara Lind");
  await t.install(["main", "", "discord", discord.token]);
  // Settings this machine may not write, as on a machine that holds only their copy: saving them is refused.
  const held = readFileSync(t.home.settings, "utf8").replace(/\}\s*$/, ', "copy": true }\n');
  writeFileSync(t.home.settings, held);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const added = await addOnePerson({ home: t.home, programs: t.programs, clock: t.clock, machine: t.machine, hub: { bun: process.execPath } }, sql, `discord 111 ${discord.guild.id}`);
  expect("added" in added).toBe(true);
  expect(readFileSync(t.home.settings, "utf8")).toBe(held);
  expect(await sql`select server from accounts`).toEqual([{ server: discord.guild.id }]);
  // The rest of the step ran: the vault joined the shared notes, with no join left to do.
  expect((await sql`select zone_join from people`)[0].zone_join).toBeNull();
}, SLOW);

for (const recent of [true, false]) test(`[MS29] ${recent ? "an active" : "an idle"} chat is read every ${recent ? 1 : 5} s, measured from when its read started`, async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const c = mara.discord!;
  if (recent) await h.sql`update chats set last_message_at = ${h.t.clock.now()} where id = ${c.id}`;
  const path = `/channels/${c.place}/messages`;
  const reads = () => h.discord.requests.filter(r => r.method === "GET" && r.path.endsWith(path)).map(r => r.at);
  let release!: () => void;
  h.discord.holdRead(c.place, new Promise<void>(resolve => { release = resolve; }));
  onDone(async () => release());
  await h.start({ parts: { turns: false } });
  const tick = h.t.clock.now().getTime() + 1000;
  // The tick reaches this chat 30 ms late, as the work before it takes on a real machine, and Discord answers 600 ms later.
  h.t.clock.advance(1000);
  h.t.clock.advance(30);
  for (let i = 0; i < 200 && !reads().length; i++) await Bun.sleep(5);
  expect(reads()).toEqual([tick + 30]);
  h.t.clock.advance(600);
  release();
  await h.chats!.idle();
  // The next ticks come on time, so each is a little under a whole interval after the late one: still due.
  h.t.clock.advance(370);
  await h.chats!.idle();
  if (!recent) await h.run(4);
  expect(reads()).toEqual([tick + 30, tick + (recent ? 1000 : 5000)]);
}, SLOW);

test("[CH09] non-person and missing makers are looked up once until their channel changes", async () => {
  const { h } = await household({ start: false });
  setting(h, { channelRead: 5 });
  const guest = h.discord.channel("Guest garden", 0, h.folders!.chats, h.discord.bot.id);
  const missing = h.discord.channel("Old garden", 0, h.folders!.chats);
  h.discord.audit.splice(h.discord.audit.findIndex(e => e.target_id === missing.id), 1);
  const audits = () => h.discord.requests.filter(r => r.path.endsWith("/audit-logs"));
  await h.start({ parts: { turns: false } });
  await h.run(1);
  expect(audits()).toHaveLength(2);
  await h.run(15);
  expect(audits()).toHaveLength(2);
  // A message in the channel changes Discord's record of it, but not what it is or where: no new lookup.
  h.discord.say(guest.id, h.discord.bot.id, "Hello from the guest bot");
  await h.run(10);
  expect(audits()).toHaveLength(2);
  guest.name = "Guest seedlings";
  await h.run(5);
  expect(audits()).toHaveLength(3);
  await h.run(5);
  expect(audits()).toHaveLength(3);
  expect(await h.sql`select id from chats where place in (${guest.id}, ${missing.id})`).toEqual([]);
}, SLOW);

test("[MS02] a stranger log names the known chat", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  h.discord.say(mara.discord!.place, "999", "Unknown visitor");
  await h.start({ parts: { turns: false } });
  await h.run(1);
  const log = readFileSync(join(h.t.home.logs, "hub.log"), "utf8");
  expect(log).toContain(`in ${mara.discord!.name}, and got no answer`);
  expect(log).not.toContain(`in ${mara.discord!.place}, and got no answer`);
  expect(await h.sql`select id from strangers`).toHaveLength(1);
  expect(await h.sql`select id from messages`).toEqual([]);
}, SLOW);

test("[X27][IH07] the install asks for the bot token with the terminal's echo off and never shows it", async () => {
  const { t, discord } = setup();
  discord.person("111", "Mara Lind");
  const answers = ["main", "", "discord", discord.token, `discord 111 ${discord.guild.id}`, "n"];
  const said: string[] = [];
  let hidden = null as boolean | null;
  const code = await install({
    ...t, platform: process.platform, hub: { bun: process.execPath, cli: join(import.meta.dir, "../cli.ts") }, terminal: () => true,
    say: (...lines) => said.push(...lines),
    ask: async (q, options) => {
      said.push(q);
      const value = answers.shift() ?? null;
      if (value === discord.token) hidden = options?.secret === true;
      else if (options?.secret) hidden = false;
      return value;
    },
  });
  expect(code).toBe(0);
  expect(hidden).toBe(true);
  expect(said).toContain("install: the bot token of Discord:");
  expect(said.join("\n")).not.toContain(discord.token);
}, SLOW);

test("[IH15][IH16][BD49] content is checked without a person, and adding a person checks Discord immediately", async () => {
  const { t, discord } = setup();
  discord.person("111", "Mara Lind");
  discord.application.flags = 0;
  discord.joined.clear();
  const first = await t.install(["main", "", "discord", discord.token, `discord 111 ${discord.guild.id}`]);
  expect(first.said.join("\n")).toContain("check: The bot lacks the Message Content intent");
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  expect(await sql`select 1 from people`).toHaveLength(0);
  expect((await runCheck({ ...t })).rightsPassed).toBe(false);
  discord.application.flags = 1 << 19;
  await runCheck({ ...t });
  discord.joined.add(discord.guild.id);
  discord.application.flags = 0;
  const board = await testBoard(t);
  await board.post("/people/add", { accounts: `discord 111 ${discord.guild.id}` });
  expect(await sql`select 1 from people`).toHaveLength(1);
  expect(await sql`select key from warnings where key like '%bot-rights:discord:content'`).toHaveLength(1);
  const [chat] = await sql`select place from chats where general`;
  expect(await blocked(sql, "discord", chat.place)).toBe(true);
}, SLOW);

test("[IH26][IH15] an existing server gets a restore invitation and one membership warning", async () => {
  const { t, discord } = setup();
  discord.person("111", "Mara Lind");
  await t.install(["main", "", "discord", discord.token, `discord 111 ${discord.guild.id}`, "n"]);
  discord.joined.clear();
  const again = await t.install(["main", ""]);
  expect(again.said.join("\n")).toContain("the bot is no longer in Lind household. Restore it");
  expect(again.said.join("\n")).not.toContain("Then finish with Add a person");
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const warnings = await sql`select what from warnings where kind in ('bot-rights', 'bot-feature-rights')`;
  expect(warnings).toHaveLength(1);
  expect(warnings[0].what.key).toBe("rightsNotJoined");
}, SLOW);

for (const exception of ["channel", "parent"] as const) test(`[IH15][IH28] thread rights supplied by the ${exception} do not warn falsely`, async () => {
  const { h, mara } = await household({ start: false });
  const app = (await openApps(h.t.home, h.sql)).discord!;
  const archive = h.discord.channels.get(h.folders!.archive)!;
  const everyone = h.discord.roles.get(h.discord.guild.id)!;
  everyone.permissions = String(BigInt(everyone.permissions) & ~(1n << 36n));
  if (exception === "channel") {
    archive.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: String(1n << 28n), deny: "0" }];
    expect(await app.overwriteRights(archive, 1n << 36n)).toEqual([]);
    await folders({ say: () => {} }, h.sql, app, h.discord.guild.id);
  }
  await runCheck({ ...h.t });
  expect(await h.sql`select key from warnings where kind in ('bot-rights', 'bot-feature-rights')`).toHaveLength(0);
  expect(h.discord.write(archive.id, "111", "blocked")).toBeNull();
}, SLOW);

test("[IH28][IH15] Send Messages granted only in General cannot hide an unprotected Archive", async () => {
  const { t, discord } = setup();
  discord.person("111", "Mara Lind");
  await t.install(["main", "", "discord", discord.token, `discord 111 ${discord.guild.id}`, "n"]);
  const everyone = discord.roles.get(discord.guild.id)!;
  everyone.permissions = String(BigInt(everyone.permissions) & ~(1n << 11n));
  const general = [...discord.channels.values()].find(c => c.name.startsWith("General"))!;
  general.permission_overwrites = [{ id: discord.bot.id, type: 1, allow: String(1n << 11n), deny: "0" }];
  const archive = [...discord.channels.values()].find(c => c.name === "Archive")!;
  archive.permission_overwrites = [];
  const again = await t.install(["main", ""]);
  expect(again.said.join("\n")).toContain("The bot lacks Send Messages");
  expect(again.said.join("\n")).not.toContain("Only the bot can write in archived chats");
}, SLOW);

for (const strict of [false, true]) test(`[IH28] Archive repair preserves unrelated bits with ${strict ? "strict" : "changed"} overwrite checks`, async () => {
  const { h } = await household({ start: false });
  h.discord.strictOverwriteBits = strict;
  const archive = h.discord.channels.get(h.folders!.archive)!;
  const mention = 1n << 17n, send = 1n << 11n;
  archive.permission_overwrites.push({ id: "111", type: 1, allow: String(send | mention), deny: "0" });
  const app = (await openApps(h.t.home, h.sql)).discord!;
  // The fake proves both interpretations directly before exercising the Hub's preservation path.
  const raw = await fetch(`${h.discord.url}/channels/${archive.id}/permissions/111`, { method: "PUT", headers: { Authorization: `Bot ${h.discord.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: 1, allow: String(mention), deny: String(send) }) });
  expect(raw.status).toBe(strict ? 403 : 204);
  await folders({ say: () => {} }, h.sql, app, h.discord.guild.id);
  expect(h.discord.write(archive.id, "111", "cannot write")).toBeNull();
  expect(BigInt(archive.permission_overwrites.find(o => o.id === "111")!.allow) & mention).toBe(mention);
  expect(BigInt(archive.permission_overwrites.find(o => o.id === h.discord.bot.id)!.allow) & (1n << 28n)).toBe(0n);
}, SLOW);

test("[IH26][IH28] fixed server categories have no advertised settings or changed-server setup path", () => {
  const spec = readFileSync(resolve(import.meta.dir, "../../../specs/204-chats.md"), "utf8");
  expect(spec).not.toMatch(/^\| (Chats|Archive) category \|/m);
  const install = readFileSync(resolve(import.meta.dir, "../../../specs/200-install-hub.md"), "utf8");
  expect(install).toContain("The category names are fixed per server; they are not settings.");
  // The account's immutable server is prepared before it is stored. Lifecycle must not retain an upgrade branch.
  const lifecycle = readFileSync(resolve(import.meta.dir, "lifecycle.ts"), "utf8");
  expect(lifecycle).not.toContain("makeServerFolders");
});

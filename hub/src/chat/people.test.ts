import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { DEFAULT_PRESET, presetId } from "../engines/presets.ts";
import { fakeLogin, sessionTurns } from "../engines/test-engine.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { CLI, doneAll, onDone, testHome, type TestHome } from "../test-home.ts";
import { openApps, startChats } from "./runtime.ts";
import { fakePlatforms, OPUS } from "./test-chats.ts";
import { FakeDiscord } from "./test-discord.ts";
import { FakeTelegram } from "./test-telegram.ts";
import { line } from "../text/catalog.ts";
import { readSettings } from "../settings/settings.ts";

afterEach(doneAll);

const SLOW = 180_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");

/** Core from this repo, on the machine's PATH as `imprnt`, a link to its entry file as a package manager makes one. */
function realCore(t: TestHome): void {
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(t.bin, "imprnt"));
}

// Discord's permission bits, as its permissions topic lists them, written out here rather than taken from the Hub's code.
const SEND_MESSAGES = 0x800n;
const SEND_MESSAGES_IN_THREADS = 0x4000000000n;
const CREATE_PUBLIC_THREADS = 0x800000000n;
const CREATE_PRIVATE_THREADS = 0x1000000000n;
const VIEW_CHANNEL = 0x400n;
const USE_EXTERNAL_EMOJIS = 0x40000n;
const WRITING = SEND_MESSAGES | SEND_MESSAGES_IN_THREADS | CREATE_PUBLIC_THREADS | CREATE_PRIVATE_THREADS;

/** A machine with real Core and both fake chat apps, whose addresses the settings name before the install runs. */
function household(): { t: TestHome; discord: FakeDiscord; telegram: FakeTelegram } {
  const t = testHome();
  realCore(t);
  const discord = new FakeDiscord();
  const telegram = new FakeTelegram();
  onDone(async () => { discord.stop(); telegram.stop(); });
  discord.person("111", "Mara Lind");
  telegram.person(502, "Sam", "Okafor");
  fakePlatforms(t, discord, telegram);
  writeFileSync(t.home.settings, JSON.stringify({ timeZone: "UTC" }));
  return { t, discord, telegram };
}

test("[IH38] the install asks what a chat shows while the AI works and after the reply once the chat apps are there and before the first person; Enter keeps what is set, a word sets it, any other answer is asked again", async () => {
  const { t, telegram } = household();
  const choices = () => { const s = readSettings(t.home.settings).settings; return [s.detail, s.afterAnswer]; };
  // Stopped before the first person, so the next run asks again.
  const kept = await t.install(["main", "", "telegram", telegram.token, "", ""]);
  const asks = [line("installWorkingAsk", { now: "step" }), line("installAfterAsk", { now: "line" }), line("installFirstPerson")];
  expect(kept.said.filter((l) => (asks as string[]).includes(l))).toEqual(asks);
  expect(kept.said).toContain(line("installWorkingDetails"));
  expect(kept.said).toContain(line("installAfterSteps"));
  expect(choices()).toEqual(["actions", "line"]);
  const set = await t.install(["main", "", "details", "all", "Steps", "telegram 502", "", "n"]);
  expect(set.said.filter((l) => l === line("installAfterAsk", { now: "line" }))).toHaveLength(2);
  expect(choices()).toEqual(["full", "trail"]);
  // With people there, it asks nothing.
  expect((await t.install(["main", ""])).said).not.toContain(line("installWorkingHeader"));
}, 300_000);

releaseTest("[IH26][IH27][IH28] install with 2 people: the one running it first, then another until the answer is no; each gets their account, General and own vault, and Discord gets its Chats and Archive folders", async () => {
  const { t, discord, telegram } = household();
  // An Archive the server had already, where a role of the household's may write.
  const helpers = discord.role("helpers", 0n);
  const oldArchive = discord.channel("Archive", 4);
  oldArchive.permission_overwrites.push({ id: helpers, type: 0, allow: String(SEND_MESSAGES | VIEW_CHANNEL), deny: "0" });
  discord.person("777", "Kit Moss", [helpers]);
  // A chat archived before, whose permissions are not synced with the folder: Kit may write there, and use outside emoji.
  const archived = discord.channel("old-plans", 0, oldArchive.id);
  archived.permission_overwrites.push({ id: "777", type: 1, allow: String(SEND_MESSAGES | VIEW_CHANNEL | USE_EXTERNAL_EMOJIS), deny: "0" });
  const r = await t.install(["main", "", "both", discord.token, telegram.token, "", "", `discord 111 ${discord.guild.id}`, "", "y", "telegram 502", "", "n"]);
  expect(r.code).toBe(0);
  // The Discord folders: one category each, and in Archive only the bot may write (IH28): nobody else may send, start
  // or write in a thread there, the helpers' old grant included, and everyone still reads.
  const categories = [...discord.channels.values()].filter((c) => c.type === 4);
  expect(categories.map((c) => c.name).sort()).toEqual(["Archive", "Chats"]);
  const archive = categories.find((c) => c.name === "Archive")!;
  for (const member of ["111", "777"]) {
    expect(discord.effective(archive.id, member) & WRITING).toBe(0n);
    expect(discord.effective(archive.id, member) & VIEW_CHANNEL).toBe(VIEW_CHANNEL);
  }
  expect(discord.effective(archive.id, discord.bot.id) & WRITING).toBe(WRITING);
  // The chat archived before is set the same way, and keeps every other permission it gave.
  for (const member of ["111", "777"]) expect(discord.effective(archived.id, member) & WRITING).toBe(0n);
  expect(discord.effective(archived.id, "777") & (VIEW_CHANNEL | USE_EXTERNAL_EMOJIS)).toBe(VIEW_CHANNEL | USE_EXTERNAL_EMOJIS);
  expect(discord.effective(archived.id, discord.bot.id) & WRITING).toBe(WRITING);
  expect(r.said).toContain(line("installFolders", { chats: "Chats", archive: "Archive" }));
  // The first person is the one running the install, then the next, each told with their General and vault (IH26 IH27).
  const asked = r.said.filter((l) => l.includes("Discord account and server numbers"));
  expect(asked).toEqual([line("installFirstPerson"), line("installNextPerson")]);
  // Each person's folder and General are named by the id the store gave them, never by their name.
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  const ids = Object.fromEntries((await sql`select id, name from people`).map((p: any) => [p.name, p.id]));
  const mara = join(t.home.people, String(ids["Mara Lind"]), "vault");
  const sam = join(t.home.people, String(ids["Sam Okafor"]), "vault");
  expect(r.said).toContain(line("installPersonAdded", { person: "Mara Lind", accounts: "Discord 111", chat: "General (Discord)", path: mara }));
  expect(r.said).toContain(line("installPersonAdded", { person: "Sam Okafor", accounts: "Telegram 502", chat: "General Sam Okafor (Telegram)", path: sam }));
  const general = [...discord.channels.values()].find((c) => c.name === "general")!;
  expect(general.parent_id).toBe(categories.find((c) => c.name === "Chats")!.id);
  // Each vault is Core's own, set to its person, and holds only what Core's setup writes.
  for (const [vault, person] of [[mara, "Mara Lind"], [sam, "Sam Okafor"]] as const) {
    expect(existsSync(join(vault, ".git"))).toBe(true);
    expect(JSON.parse(readFileSync(join(vault, ".imprnt", "settings.json"), "utf8")).person).toBe(person);
    // Setup writes one person note and setting the person makes it this person's; joining the household's shared
    // notes moves it there under the person's name, their one card (SZ27).
    expect(existsSync(join(vault, "wiki", "people"))).toBe(false);
    expect(readFileSync(join(vault, "wiki", "household", "people", `${person.toLowerCase().replace(" ", "-")}.md`), "utf8")).toContain(`# ${person}\n`);
  }
  // Core's setup wrote nothing of the account's own: no vault, account file or engine setting in its home.
  // Its home holds only the Core program the machine had before the install.
  expect(readdirSync(t.fakeHome, { recursive: true }).map(String).sort()).toEqual([".local", ".local/share", ".local/share/imprnt", ".local/share/imprnt/imprnt.mjs"]);
  // Running the install again adds nobody and makes no folder twice.
  const again = await t.install(["main", ""]);
  expect(again.said).toContain(line("installPeopleThere", { people: "Mara Lind and Sam Okafor" }));
  expect(again.said).toContain(line("installNothingChanged"));
  expect([...discord.channels.values()].filter((c) => c.type === 4).length).toBe(2);
  // The second person's first message in their General gets an answer, not an alarm.
  mkdirSync(t.home.keys, { recursive: true });
  writeFileSync(join(t.home.keys, DEFAULT_PRESET.key!), "sk-or-v1-test-0123456789abcdef\n");
  fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  const chats = startChats({
    home: t.home, sql, clock: t.clock, machine: t.machine, log: t.log, apps: await openApps(t.home, sql),
    turn: { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work },
  });
  onDone(() => chats.stop({ endTurns: true }));
  telegram.say(502, 502, "Hello, is this working?");
  for (let i = 0; i < 400 && !telegram.caughtUp(); i++) await Bun.sleep(5);
  for (let i = 0; i < 3; i++) { t.clock.advance(1000); await chats.idle(); }
  // The answer, beside its status card.
  expect(telegram.posts(502)).toContain(`answered on ${DEFAULT_PRESET.model}`);
  expect(telegram.posts(502).filter((x) => !x.startsWith("done · "))).toEqual([`answered on ${DEFAULT_PRESET.model}`]);
  expect((await sql`select count(*)::int as n from strangers`)[0].n).toBe(0);
  // The engine that took the message runs on the person's own vault: their General is kept running (SL02), so it is
  // the session that took it, beside the other General's own.
  const took = t.engines.calls().find((c) => (c.session ? sessionTurns(t.engines.dir, c.pid) : c.args).some((a) => a.includes("Hello, is this working?")))!;
  expect(JSON.stringify(took.env.OPENCODE_CONFIG_CONTENT)).toContain(sam);
}, SLOW);

test("[IH26][IH27] the install asks what name to use, the app's own as the default: a typed name is used, and too long a one is asked again", async () => {
  const { t, telegram } = household();
  // Picked before the people are added, so their General is made on it.
  const r = await t.install(["main", "", "telegram", telegram.token, "", "", "telegram 502", "S".repeat(101), "  Sam O.  ", "n"], undefined, "claude");
  expect(r.code).toBe(0);
  const asked = line("installPersonName", { name: "Sam Okafor" });
  expect(r.said.filter((l) => l === asked)).toHaveLength(2);
  expect(r.said).toContain(line("installPersonNameBad"));
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const [person] = await sql`select id, name from people` as { id: number; name: string }[];
  expect(person!.name).toBe("Sam O.");
  expect((await sql`select name from chats where general`)[0].name).toBe("General Sam O.");
  expect((await sql`select engine, preset_follows from chats where general`)[0]).toEqual({ engine: "claude-code", preset_follows: true });
  expect(JSON.parse(readFileSync(join(t.home.people, String(person!.id), "vault", ".imprnt", "settings.json"), "utf8")).person).toBe("Sam O.");
}, SLOW);

test("[IH28] a Chats or Archive category that already exists is used, never made twice", async () => {
  const { t, discord } = household();
  const chats = discord.channel("chats", 4);
  const r = await t.install(["main", "", "discord", discord.token, "", "", `discord 111 ${discord.guild.id}`, "", "n"]);
  expect(r.code).toBe(0);
  const categories = [...discord.channels.values()].filter((c) => c.type === 4);
  expect(categories.map((c) => c.name).sort()).toEqual(["Archive", "chats"]);
  expect([...discord.channels.values()].find((c) => c.name === "general")!.parent_id).toBe(chats.id);
}, SLOW);

test("[IH26][CH58] a channel named general already in the server: the install asks until y or n, and y makes it the General as it is", async () => {
  const { t, discord } = household();
  const old = discord.channel("general", 0, null);
  const r = await t.install(["main", "", "discord", discord.token, "", "", `discord 111 ${discord.guild.id}`, "", "maybe", "y", "n"]);
  expect(r.code).toBe(0);
  const asked = line("installGeneralThere", { person: "Mara Lind" });
  expect(r.said.filter((q) => q === asked)).toHaveLength(2);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  expect((await sql`select place, name from chats where general`)[0]).toEqual({ place: old.id, name: "General" });
  expect([...discord.channels.values()].filter((c) => c.type === 0).map((c) => c.id)).toEqual([old.id]);
}, SLOW);

releaseTest("[IH26] two people with the same name each get their own vault and their own General, never one the other's", async () => {
  const { t, discord, telegram } = household();
  telegram.person(503, "Mara", "Lind");
  const r = await t.install(["main", "", "both", discord.token, telegram.token, "", "", `discord 111 ${discord.guild.id}`, "", "y", "telegram 503", "", "n"]);
  expect(r.code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const people = await sql`select id, name from people order by id` as { id: number; name: string }[];
  expect(people.map((p) => p.name)).toEqual(["Mara Lind", "Mara Lind"]);
  const vaults = people.map((p) => join(t.home.people, String(p.id), "vault"));
  expect(new Set(vaults).size).toBe(2);
  for (const v of vaults) expect(existsSync(join(v, ".git"))).toBe(true);
  // Each General is the chat of its own person.
  const chats = await sql`select person, platform from chats order by person` as { person: number; platform: string }[];
  expect(chats).toEqual([{ person: people[0]!.id, platform: "discord" }, { person: people[1]!.id, platform: "telegram" }]);
}, SLOW);

releaseTest("[IH26][CH58][CH59] the install refuses a second app; one General per person: a Discord one is General, and a repeated Telegram name takes the next free number", async () => {
  const { t, discord, telegram } = household();
  telegram.person(501, "Mara", "Lind");
  telegram.person(503, "Mara", "Lind");
  const r = await t.install(["main", "", "both", discord.token, telegram.token, "", "", `discord 111 ${discord.guild.id}, telegram 501`, `discord 111 ${discord.guild.id}`, "", "y", "telegram 501", "", "y", "telegram 502", "", "y", "telegram 503", "", "n"]);
  expect(r.code).toBe(0);
  expect(r.said).toContain(line("personSecondApp", { person: "Mara Lind", app: "Discord" }));
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  expect((await sql`select count(*)::int as n from people`)[0].n).toBe(4);
  const chats = await sql`select c.name, c.platform, p.name as person from chats c join people p on p.id = c.person order by c.id` as { name: string; platform: string; person: string }[];
  expect(chats).toEqual([
    { name: "General", platform: "discord", person: "Mara Lind" },
    { name: "General Mara Lind", platform: "telegram", person: "Mara Lind" },
    { name: "General Sam Okafor", platform: "telegram", person: "Sam Okafor" },
    // Another Telegram person of the same name keeps a distinct General; the Hub names it with the next free number (CH59).
    { name: "General Mara Lind 2", platform: "telegram", person: "Mara Lind" },
  ]);
  expect([...discord.channels.values()].filter((c) => c.type === 0).map((c) => c.name)).toEqual(["general"]);
}, SLOW);

test("[EN12][CH58] each General's setup is approved as it is made, like any chat's: a later change of the household's default does not move it", async () => {
  const { t, discord } = household();
  const { setupOf } = await import("./setup.ts");
  const sonnet = { ...OPUS, model: "sonnet" };
  writeFileSync(t.home.settings, JSON.stringify({ timeZone: "UTC", presets: [OPUS, sonnet], household: presetId(OPUS) }));
  const r = await t.install(["main", "", "discord", discord.token, "", "", `discord 111 ${discord.guild.id}`, "", "n"]);
  expect(r.code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const general = (await sql`select * from chats where general`)[0];
  expect({ preset: general.preset, engine: general.engine }).toEqual({ preset: presetId(OPUS), engine: "claude-code" });
  const agents = { presets: [OPUS, sonnet], household: presetId(sonnet), people: {} } as never;
  expect(setupOf(agents, general)!.model).toBe("opus");
}, SLOW);

test("[CH52] a General keeps the channel name Discord gave it as it is made, so a rename before the first channel read renames it, an emoji added included", async () => {
  const { t, discord } = household();
  const r = await t.install(["main", "", "discord", discord.token, "", "", `discord 111 ${discord.guild.id}`, "", "n"]);
  expect(r.code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const general = (await sql`select * from chats where general`)[0];
  expect(general.channel_name).toBe(discord.channels.get(general.place)!.name);
  discord.channels.get(general.place)!.name = `🏠-${general.channel_name}`;
  const chats = startChats({
    home: t.home, sql, clock: t.clock, machine: t.machine, log: t.log, apps: await openApps(t.home, sql),
    turn: { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work },
  });
  onDone(() => chats.stop({ endTurns: true }));
  let name = "";
  for (let i = 0; i < 40 && name !== `🏠-${general.channel_name}`; i++) { t.clock.advance(1000); await chats.idle(["turn"]); name = (await sql`select name from chats where id = ${general.id}`)[0].name; }
  expect(name).toBe(`🏠-${general.channel_name}`);
}, SLOW);

releaseTest("[IH26] an account named twice, one another person has, or a server another person has, is refused before anything is made for the person, and the install asks again", async () => {
  const { t, discord } = household();
  const moss = discord.addServer("Moss home");
  discord.person("222", "Kit Moss", [], moss);
  const g = discord.guild.id;
  const r = await t.install(["main", "", "discord", discord.token, "", "", `discord 111 ${g}, discord 111 ${g}`, `discord 111 ${g}`, "", "y", `discord 111 ${moss}`, `discord 222 ${g}`, `discord 222 ${moss}`, "", "n"]);
  expect(r.code).toBe(0);
  expect(r.said).toContain(line("installRepeatedAccount", { answer: `discord 111 ${g}` }));
  // The next person naming the first one's account, or her server, is refused the same way, before anything is made.
  expect(r.said).toContain(line("installTakenAccount", { answer: `discord 111 ${moss}`, person: "Mara Lind" }));
  expect(r.said).toContain(line("installServerTaken", { person: "Mara Lind" }));
  // One General each and one vault each: the refused answers made neither.
  expect([...discord.channels.values()].filter((c) => c.name === "general").map((c) => c.guild_id).sort()).toEqual([g, moss].sort());
  expect(readdirSync(t.home.people).filter((n) => !n.startsWith("."))).toHaveLength(2);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  expect((await sql`select count(*)::int as n from people`)[0].n).toBe(2);
}, SLOW);

test("[IH15] after the install the Hub tests the bot's rights: with one missing the install says so loudly, and no chat there is read until it is given", async () => {
  const { t, discord } = household();
  // The Message Content intent is off in the bot's settings.
  discord.application.flags = 0;
  const r = await t.install(["main", "", "discord", discord.token, "", "", `discord 111 ${discord.guild.id}`, "", "n"]);
  expect(r.code).toBe(0);
  expect(r.said).toContain(`check: ${line("rightsWhat", { rights: line("rightContent"), place: "Discord" })} ${line("rightsTodo", { platform: "Discord", place: "Discord" })}`);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close());
  expect((await sql`select count(*)::int as n from warnings where kind = 'bot-rights'`)[0].n).toBe(1);
  // Mara writes in her General: nothing is read there while the right is missing.
  const general = [...discord.channels.values()].find((c) => c.name === "general")!;
  const chats = startChats({
    home: t.home, sql, clock: t.clock, machine: t.machine, log: t.log, apps: await openApps(t.home, sql),
    turn: { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work },
  });
  onDone(() => chats.stop({ endTurns: true }));
  const m = discord.say(general.id, "111", "hello?");
  for (let i = 0; i < 3; i++) { t.clock.advance(1000); await chats.idle(); }
  expect((await sql`select count(*)::int as n from messages where platform_id = ${m.id}`)[0].n).toBe(0);
  expect(discord.requests.filter((q) => q.method === "GET" && q.path.endsWith(`/channels/${general.id}/messages`))).toEqual([]);
}, SLOW);

releaseTest("[IH05][IH28] rerunning install waits out a Discord channel-list 429 without duplicating anything", async () => {
  const { t, discord } = household();
  expect((await t.install(["main", "", "discord", discord.token, "", "", `discord 111 ${discord.guild.id}`, "", "n"])).code).toBe(0);
  const before = [...discord.channels.values()];
  const from = discord.requests.length;
  const path = `/guilds/${discord.guild.id}/channels`;
  const until = Date.now() + 3000;
  discord.limits.push({ method: "GET", path, until, remaining: 0, bucket: "channels" });
  const rerun = await t.install();
  expect(rerun.code).toBe(0);
  expect(rerun.said).toContain(line("installNothingChanged"));
  expect([...discord.channels.values()]).toEqual(before);
  const reads = discord.requests.slice(from).filter((r) => r.path.endsWith(path) && r.method === "GET");
  expect(reads.length).toBeGreaterThanOrEqual(2);
  expect(reads[0]!.at).toBeLessThan(until);
  expect(reads[1]!.at).toBeGreaterThanOrEqual(until);
}, SLOW);

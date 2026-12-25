import { afterEach, expect, test } from "bun:test";
import { redact, secretText } from "./redact.ts";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { ADMIN_LOGIN, DATABASE_NAME, machineLogin } from "../home.ts";
import { grantLogin } from "../install.ts";
import { mainMachine } from "../machines/machines.ts";
import { schema } from "../store/store.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { SECRET_SCHEMA } from "./schema.ts";
import { connect } from "../store/postgres.ts";
import { doneAll, freePort, onDone, testHome } from "../test-home.ts";
import { testBoard, textOf, type TestBoard } from "../board/test-board.ts";
import { chatHome, fakePlatforms, OPUS, runUntil, setting, type ChatHome } from "../chat/test-chats.ts";
import type { ChatRow } from "../chat/posts.ts";
import { FakeDiscord } from "../chat/test-discord.ts";
import { FakeTelegram } from "../chat/test-telegram.ts";
import { openApps, tokenOf } from "../chat/runtime.ts";
import { eraseChat } from "../chat/lifecycle.ts";
import { DEFAULT_PRESET, presetId } from "../engines/presets.ts";
import { runCheck } from "../check.ts";
import { readTokens } from "../tools/logins.ts";
import { said as said_ } from "../text/said.ts";
import { moveOldValues, writeValue } from "./store.ts";
import { copiesOf, databaseText, holds, madeUp } from "./test-secrets.ts";
import { line as catalogLine } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

// Page 219 on one machine. No assertion hands a value to `expect`: each says yes or no about the test's own made-up
// value, so a failing test never prints one (SE04).

afterEach(doneAll);

const SLOW = 180_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");

/** The Board's time words, as a person reads them in UTC. */
const shown = (at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }).format(at);

/** A main machine with real Core and a fake Telegram whose bot token is the test's own made-up value. */
function household(token: string) {
  const t = testHome();
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(t.bin, "imprnt"));
  const discord = new FakeDiscord();
  const telegram = new FakeTelegram();
  (telegram as { token: string }).token = token;
  onDone(async () => { discord.stop(); telegram.stop(); });
  telegram.person(502, "Sam", "Okafor");
  fakePlatforms(t, discord, telegram);
  writeFileSync(t.home.settings, JSON.stringify({ timeZone: "UTC" }));
  return { t, telegram };
}

test("[SE12][SE02][SE04][SE06] a bot token typed at install: the Board lists it as set, by the install, with its time, and nothing of the test's folder or the database holds a copy", async () => {
  const token = madeUp("424242:");
  const { t } = household(token);
  const r = await t.install(["main", "", "telegram", token, "", "", "telegram 502", "", "n"]);
  expect(r.code).toBe(0);
  // Held in the store, in its one file there, readable by the Hub's account only (SE02).
  const file = join(t.home.secrets, "bots", "telegram");
  expect(holds(file, token)).toBe(true);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(tokenOf(t.home, "telegram") === token).toBe(true);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  // Listed with when and by whom, and never its value (SE02 SE04).
  const row = (await sql`select holder, set_at, set_by from secrets where name = 'bots/telegram'`)[0];
  expect([row.holder, row.set_by]).toEqual([t.machine, "install"]);
  const b = await testBoard(t);
  const page = await b.get("/secrets");
  expect(page.text).toContain(`Telegram bot token · Household · on ${t.machine} · Set ${shown(new Date(row.set_at))} by setup · Used by the Telegram chats`);
  expect(page.html.includes(token)).toBe(false);
  // No copy anywhere else: the settings, every log, the vaults, the fake HOME, the engines' records, the database (SE04).
  expect(await copiesOf(t.root, [t.home], sql, token, [file])).toEqual([]);
}, SLOW);

// ---- A household on one machine, with a per-token key typed on the Board ----

/** A household whose default setup is OpenCode on OpenRouter, paid with a key no file holds yet, and its Board. */
async function keyHome(opts: { telegram?: boolean } = {}): Promise<{ h: ChatHome; b: TestBoard; mara: number; sam: number; general: ChatRow; samTelegram: ChatRow }> {
  const h = await chatHome({ preset: DEFAULT_PRESET });
  // The fixture's own key goes: each test types its own made-up key on the Board.
  rmSync(join(h.t.home.keys, "openrouter"));
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  const { id: sam, telegram: samTelegram } = await h.person("Sam Okafor", { discord: "222", ...(opts.telegram ? { telegram: 502 } : {}) });
  const b = await testBoard(h.t);
  return { h, b, mara: Number(mara), sam: Number(sam), general: general!, samTelegram: samTelegram! };
}

/** A message to a chat, run until its answer is delivered; the row. */
async function ask(h: ChatHome, chat: ChatRow, account: string, words: string, replyTo?: string): Promise<any> {
  const m = h.discord.say(chat.place, account, words, replyTo ? { replyTo } : {});
  return await runUntil(h, m.id, (r) => r.delivered_at !== null || r.outcome !== null);
}

/** Every start of an engine as the fake recorded it, as text: what it read and was handed. */
const startsText = (h: ChatHome, from = 0) => h.t.engines.calls().slice(from).map((c) => JSON.stringify([c.args, c.env, c.stdin, c.config])).join("\n");

test("[SE04] the no-copy search finds a value planted in each place it searches: the settings, a log, a vault, the fake HOME, the engines' records and homes, a turn's folder, the store outside the value's own holder file, and the database", async () => {
  const { h } = await keyHome();
  const t = h.t;
  const places = [t.home.settings, join(t.home.logs, "planted.log"), join(t.home.people, "planted.md"), join(t.fakeHome, "planted"),
    join(t.engines.dir, "calls", "planted.json"), join(t.home.engines, "planted"), join(t.work, "planted"), join(t.home.data, "log", "planted.log"),
    join(t.home.keys, "stray"), join(t.home.secrets, "outbox", "attic", "keys~openrouter"), join(t.home.passwords, "stray"), join(t.home.root, "key")];
  for (const place of places) {
    const value = madeUp("sk-or-v1-");
    mkdirSync(resolve(place, ".."), { recursive: true });
    const was = existsSync(place) ? readFileSync(place, "utf8") : null;
    writeFileSync(place, (was ?? "") + value);
    // Another holder file of the store may hold its own value, never this one.
    expect(await copiesOf(t.root, [t.home], h.sql, value, [join(t.home.keys, "openrouter")])).toEqual([place.slice(t.root.length + 1)]);
    // Taken out again, so the settings stay readable and the store as it was for the next.
    if (was === null) rmSync(place);
    else writeFileSync(place, was);
  }
  const inDatabase = madeUp("sk-or-v1-");
  await h.sql`insert into history (at, level, what) values (${t.clock.now()}, 'info', ${{ key: "retired", slots: { machine: inDatabase } }})`;
  expect(await copiesOf(t.root, [t.home], h.sql, inDatabase)).toEqual(["database"]);
  // What the value's own holder file holds is no copy; named as no holder of it, it is one.
  const held = madeUp("sk-or-v1-");
  writeFileSync(join(t.home.keys, "openrouter"), held);
  expect(await copiesOf(t.root, [t.home], h.sql, held, [join(t.home.keys, "openrouter")])).toEqual([]);
  expect(await copiesOf(t.root, [t.home], h.sql, held, [join(t.home.keys, "deepgram")])).toEqual([relative(t.root, join(t.home.keys, "openrouter"))]);
}, SLOW);

test("[SE09][SE06] a key typed on the Board: an OpenCode chat on it answers with it handed at its start, and a Claude Code chat on the same machine gets no key at its start", async () => {
  const { h, b, mara, general } = await keyHome();
  const key = madeUp("sk-or-v1-");
  const set = await b.post("/secrets/set", { name: "keys/openrouter", value: key });
  expect(set.text).toContain("Saved the openrouter key");
  expect(set.html.includes(key)).toBe(false);
  await h.start();
  const opencode = await ask(h, general, "111", "hello");
  expect(opencode.answer).toBe(`answered on ${DEFAULT_PRESET.model}`);
  const started = h.t.engines.calls().filter((c) => c.engine === "opencode");
  expect(started.length).toBeGreaterThan(0);
  // The one key its setup names, from the store's file of it, as the one setting it travels in (SE09 EN18).
  expect(started.at(-1)!.credentials).toEqual({ HUB_OPENCODE_API_KEY: "keys/openrouter" });
  // A Claude Code chat on the same machine: no key at its start, nor in its instructions or tools.
  setting(h, { presets: [DEFAULT_PRESET, OPUS], household: presetId(DEFAULT_PRESET) });
  const desk = await h.chat(mara, "discord", "desk");
  await h.sql`update chats set preset = ${presetId(OPUS)}, model = 'opus' where id = ${desk.id}`;
  const before = h.t.engines.calls().length;
  const claude = await ask(h, desk, "111", "hello");
  expect(claude.answer).toBe("answered on opus");
  const claudes = h.t.engines.calls().slice(before).filter((c) => c.engine === "claude-code");
  expect(claudes.length).toBeGreaterThan(0);
  for (const c of claudes) expect(c.credentials).toEqual({});
  expect(startsText(h, before).includes(key)).toBe(false);
  // Nothing in the test's folder holds it but the store's own file: not the engines' records or homes, not a turn's folder.
  expect(await copiesOf(h.t.root, [h.t.home], h.sql, key, [join(h.t.home.keys, "openrouter")])).toEqual([]);
}, SLOW);

test("[SE10] bot tokens and database passwords stay with the Hub's own programs: no chat's engine is handed one", async () => {
  const { h, b, general } = await keyHome();
  await b.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  await h.start();
  expect((await ask(h, general, "111", "hello")).answer).toBe(`answered on ${DEFAULT_PRESET.model}`);
  const passwords = [ADMIN_LOGIN, machineLogin(h.t.machine)].map((l) => readFileSync(join(h.t.home.passwords, l), "utf8").trim());
  const text = startsText(h);
  expect([...passwords, h.discord.token, h.telegram.token].filter((s) => text.includes(s)).length).toBe(0);
  // The only credential any start was handed is the one its setup names.
  expect([...new Set(h.t.engines.calls().flatMap((c) => Object.keys(c.credentials)))]).toEqual(["HUB_OPENCODE_API_KEY"]);
}, SLOW);

test("[SE13] Show on the Board reveals the value on the page that press returns, and nowhere else; a plan login has no Show", async () => {
  const { h, b } = await keyHome();
  const key = madeUp("sk-or-v1-");
  await b.post("/secrets/set", { name: "keys/openrouter", value: key });
  await h.sql`insert into logins (provider, login, machine, state, worked, account, since) values ('claude-code', 'household', ${h.t.machine}, 'works', true, 'mara@example.test', ${h.t.clock.now()})`;
  const list = await b.get("/secrets");
  expect(list.html.includes(key)).toBe(false);
  const shownPage = await b.post("/secrets/show", { name: "keys/openrouter" });
  expect(shownPage.text.includes(`OpenRouter key: ${key}`)).toBe(true);
  expect((await b.get("/secrets")).html.includes(key)).toBe(false);
  // A plan login is listed, by the account its sign-in used, with no Show: the Hub never reads it (SE03).
  const plan = list.html.split("<li>").find((r) => r.includes("Claude plan account"))!;
  expect(textOf(plan)).toContain(`Claude plan account · Everyone · on ${h.t.machine} · Set`);
  expect(textOf(plan)).toContain("by mara@example.test");
  expect(plan).not.toContain("/secrets/show");
  expect((await b.post("/secrets/show", { name: "plan/claude-code/household" })).text).toContain(catalogLine("secretCannotShow", { secret: catalogLine("secretPlanLogin", { engine: "Claude Code" }) }));
}, SLOW);

test("[SE13][SE08][SE09] asked in a chat, a value gets a Show button and no refusal or warning; a press shows it there; a reply to that line on Discord and on Telegram brings its value to no agent", async () => {
  const { h, b, general, samTelegram } = await keyHome({ telegram: true });
  const key = madeUp("sk-or-v1-");
  await b.post("/secrets/set", { name: "keys/openrouter", value: key });
  h.script({ steps: [{ call: { server: "hub", tool: "hub_secret", arguments: { show: "the openrouter key" } } }] });
  await h.start();
  const row = await ask(h, general, "111", "what is our openrouter key?");
  // The agent's answer is the tool's words, which hold no value.
  expect(row.answer).toBe(catalogLine("mcpSecretPosted", { secret: "the openrouter key" }));
  await h.run(2);
  const asked = h.discord.messages.find((m) => m.channel_id === general.place && m.content === "the openrouter key:")!;
  expect(asked).toBeDefined();
  expect(h.discord.buttons(asked.id).map((x) => x.label)).toEqual(["Show"]);
  // Sam presses it, in Mara's General: the line shows the value.
  await h.discord.press(asked.id, "222", h.discord.buttons(asked.id)[0]!.id);
  await h.run(2);
  expect(h.discord.messages.find((m) => m.id === asked.id)!.content === `the openrouter key: ${key}`).toBe(true);
  expect(h.discord.buttons(asked.id)).toEqual([]);
  // Mara replies to the shown line, and her chat's agent answers: the reply's original is neither kept nor read.
  h.script({ steps: [{ text: "noted" }] });
  const before = h.t.engines.calls().length;
  expect((await ask(h, general, "111", "thanks", asked.id)).answer).toBe("noted");
  expect(startsText(h, before).includes(key)).toBe(false);
  // The same on Telegram: a Show line in Sam's General, pressed, then replied to.
  h.script({ steps: [{ call: { server: "hub", tool: "hub_secret", arguments: { show: "the openrouter key" } } }] });
  const m = h.telegram.say(Number(samTelegram.place), 502, "and the key?");
  await runUntil(h, String(m.message_id), (r) => r.delivered_at !== null);
  await h.run(2);
  const line = h.telegram.sent.find((s) => s.chat === samTelegram.place && s.text === "the openrouter key:")!;
  expect(line).toBeDefined();
  h.telegram.press(samTelegram.place, line.message_id, 502, h.telegram.buttons(line.message_id)[0]!.id);
  await h.run(2);
  expect(h.telegram.sent.find((s) => s.message_id === line.message_id)!.text === `the openrouter key: ${key}`).toBe(true);
  h.script({ steps: [{ text: "noted" }] });
  const atTelegram = h.t.engines.calls().length;
  const reply = h.telegram.say(Number(samTelegram.place), 502, "thanks", { replyTo: line.message_id });
  expect((await runUntil(h, String(reply.message_id), (r) => r.delivered_at !== null)).answer).toBe("noted");
  expect(startsText(h, atTelegram).includes(key)).toBe(false);
  // Revealed text stays only in its chat history, the explicit SE13/SE17 exception to SE04.
  expect(await copiesOf(h.t.root, [h.t.home], h.sql, key, [join(h.t.home.keys, "openrouter")])).toEqual(["database"]);
  expect((await h.sql`select count(*)::int as n from posts where kind = 'secretShown' and text = ${`the openrouter key: ${key}`}`)[0].n).toBe(2);
}, SLOW);

test("[SE13][SE04] a Show line whose post's answer was lost shows its value only by an edit of the line pressed, never in a new post, and its value is kept once in chat history", async () => {
  const { h, b, general } = await keyHome();
  const key = madeUp("sk-or-v1-");
  await b.post("/secrets/set", { name: "keys/openrouter", value: key });
  h.script({ steps: [{ call: { server: "hub", tool: "hub_secret", arguments: { show: "the openrouter key" } } }] });
  await h.start();
  await ask(h, general, "111", "what is our openrouter key?");
  await h.run(2);
  const asked = h.discord.messages.find((m) => m.channel_id === general.place && m.content === "the openrouter key:")!;
  expect(asked).toBeDefined();
  // The platform took the line, and its answer never reached the Hub: the store knows no id for it.
  await h.sql`update secret_shows set platform_id = null`;
  await h.discord.press(asked.id, "222", h.discord.buttons(asked.id)[0]!.id);
  await h.run(3);
  // The value is in the pressed line alone, by its edit; no other message holds it.
  expect(h.discord.messages.filter((m) => m.content.includes(key)).map((m) => m.id === asked.id)).toEqual([true]);
  h.script({ steps: [{ text: "noted" }] });
  expect((await ask(h, general, "111", "thanks", asked.id)).answer).toBe("noted");
  expect((await databaseText(h.sql)).includes(key)).toBe(true);
  expect((await h.sql`select count(*)::int as n from posts where kind = 'secretShown'`)[0].n).toBe(1);
}, SLOW);

test("[SE14] a value that cannot be put in place leaves no copy of it beside: a folder where its file or its handover goes fails the Set, and the new file it wrote goes", async () => {
  const { h, b } = await keyHome();
  await h.sql`insert into machines (machine, name, kind, state, asked_at, joined_at) values ('attic', 'Attic', 'added', 'joined', ${h.t.clock.now()}, ${h.t.clock.now()})`;
  // A folder stands where the attic's handover of the key goes.
  const outbox = join(h.t.home.secrets, "outbox", "attic");
  mkdirSync(join(outbox, "keys~openrouter"), { recursive: true });
  const value = madeUp("sk-or-v1-");
  const set = await b.post("/secrets/set", { name: "keys/openrouter", value });
  expect([set.text.includes("Saved the"), lineLike("causeBehindLink").test(set.text)]).toEqual([false, true]);
  expect(readdirSync(outbox)).toEqual(["keys~openrouter"]);
  // A folder stands where the value itself goes.
  rmSync(outbox, { recursive: true });
  await h.sql`delete from machines where machine = 'attic'`;
  rmSync(join(h.t.home.keys, "openrouter"), { force: true });
  mkdirSync(join(h.t.home.keys, "openrouter"));
  const again = madeUp("sk-or-v1-");
  const second = (await b.post("/secrets/set", { name: "keys/openrouter", value: again })).text;
  expect([second.includes("Saved the"), lineLike("causeBehindLink").test(second)]).toEqual([false, true]);
  expect(readdirSync(h.t.home.keys)).toEqual(["openrouter"]);
  // A file it cannot replace, such as one the system locked (macOS), fails after the new file is written: that goes too.
  rmSync(join(h.t.home.keys, "openrouter"), { recursive: true });
  writeFileSync(join(h.t.home.keys, "openrouter"), "\n", { mode: 0o600 });
  const locked = madeUp("sk-or-v1-");
  if (process.platform === "darwin") {
    Bun.spawnSync(["chflags", "uchg", join(h.t.home.keys, "openrouter")]);
    onDone(async () => { Bun.spawnSync(["chflags", "nouchg", join(h.t.home.keys, "openrouter")]); });
    let threw = false;
    try { writeValue(h.t.home, "keys/openrouter", locked); } catch { threw = true; }
    Bun.spawnSync(["chflags", "nouchg", join(h.t.home.keys, "openrouter")]);
    expect([threw, readdirSync(h.t.home.keys)]).toEqual([true, ["openrouter"]]);
  }
  for (const v of [value, again, locked]) expect(await copiesOf(h.t.root, [h.t.home], h.sql, v, [join(h.t.home.keys, "openrouter")])).toEqual([]);
}, SLOW);

test("[SE13] a deleted chat's Show lines go with it, and who pressed them", async () => {
  const { h, mara } = await keyHome();
  const desk = await h.chat(mara, "discord", "desk");
  await h.sql`insert into secret_shows (chat, name, asked_at, state, by_person) values (${desk.id}, 'keys/openrouter', ${h.t.clock.now()}, 'shown', ${mara})`;
  await h.sql.begin((tx) => eraseChat(tx, Number(desk.id)));
  expect((await h.sql`select count(*)::int as n from secret_shows`)[0].n).toBe(0);
}, SLOW);

test("[SE14] Change while a chat runs replaces the one value in its one place, keeping no old one, and the chat's next answer uses the new one", async () => {
  const { h, b, general } = await keyHome();
  const first = madeUp("sk-or-v1-");
  const second = madeUp("sk-or-v1-");
  const file = join(h.t.home.keys, "openrouter");
  await b.post("/secrets/set", { name: "keys/openrouter", value: first });
  await h.start();
  expect((await ask(h, general, "111", "hello")).answer).toBe(`answered on ${DEFAULT_PRESET.model}`);
  expect(h.t.engines.calls().filter((c) => c.engine === "opencode").at(-1)!.credentials).toEqual({ HUB_OPENCODE_API_KEY: "keys/openrouter" });
  // Changed on the Board while the chats run, and listed as set then.
  h.t.clock.advance(60_000);
  const when = h.t.clock.now().getTime();
  const changed = await b.post("/secrets/set", { name: "keys/openrouter", value: second });
  expect(changed.text).toContain("Saved the openrouter key");
  expect(new Date((await h.sql`select set_at from secrets where name = 'keys/openrouter'`)[0].set_at).getTime()).toBe(when);
  // One file, the new value, and nothing of the old anywhere in the test's folder or the database.
  expect(readdirSync(h.t.home.keys)).toEqual(["openrouter"]);
  expect([holds(file, second), holds(file, first)]).toEqual([true, false]);
  expect(await copiesOf(h.t.root, [h.t.home], h.sql, first)).toEqual([]);
  expect(await copiesOf(h.t.root, [h.t.home], h.sql, second, [file])).toEqual([]);
  expect((await databaseText(h.sql)).includes(first)).toBe(false);
  // The chat's next answer runs on the store's value now: the new one.
  const before = h.t.engines.calls().length;
  expect((await ask(h, general, "111", "again")).answer).toBe(`answered on ${DEFAULT_PRESET.model}`);
  const next = h.t.engines.calls().slice(before).filter((c) => c.engine === "opencode");
  expect(next.length).toBeGreaterThan(0);
  expect(next.at(-1)!.credentials).toEqual({ HUB_OPENCODE_API_KEY: "keys/openrouter" });
}, SLOW);

test("[SE15] Remove first names every chat that uses the key; after it, their next message fails with the reason, and no other model answers", async () => {
  const { h, b, mara, general } = await keyHome();
  const key = madeUp("sk-or-v1-");
  await b.post("/secrets/set", { name: "keys/openrouter", value: key });
  const desk = await h.chat(mara, "discord", "desk");
  const asked = await b.post("/secrets/remove", { name: "keys/openrouter" });
  expect(asked.text).toContain(`${catalogLine("secretBeforeRemove", { secret: "the openrouter key", users: `General · Mara Lind, General · Sam Okafor and ${desk.name}` })} Keep Remove`);
  // Nothing is removed until Remove is pressed on that line.
  expect(holds(join(h.t.home.keys, "openrouter"), key)).toBe(true);
  const done = await b.post("/secrets/remove", { name: "keys/openrouter", yes: "yes" });
  expect(done.text).toContain("Removed the openrouter key");
  expect(existsSync(join(h.t.home.keys, "openrouter"))).toBe(false);
  expect((await h.sql`select set_at, set_by from secrets where name = 'keys/openrouter'`)[0]).toEqual({ set_at: null, set_by: null });
  expect((await b.get("/secrets")).text).toContain(`OpenRouter key · Household · on ${h.t.machine} · Not set`);
  await h.start();
  const before = h.t.engines.calls().length;
  const row = await ask(h, general, "111", "hello");
  expect(row.outcome).toBe("failed");
  await h.run(3);
  expect(await h.said("discord", general.place)).toContainEqual(expect.stringContaining(catalogLine("turnKeyMissing", { key: "openrouter" })));
  // No engine started for it: nothing fell back to another model (X09).
  expect(h.t.engines.calls().length).toBe(before);
}, SLOW);

test("[SE14][SE15] the chat apps follow the store while the chats run: a bot token removed on the Board stops its app, which asks its platform nothing more, and one set again starts it, which then reads and answers", async () => {
  const { h, b, samTelegram } = await keyHome({ telegram: true });
  await b.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  const token = h.telegram.token;
  await h.start();
  // Running, its reader reads and the chat answers.
  const first = h.telegram.say(Number(samTelegram.place), 502, "hello?");
  expect((await runUntil(h, String(first.message_id), (r) => r?.delivered_at != null)).answer).toBe(`answered on ${DEFAULT_PRESET.model}`);
  // Removed while it runs: its reader stops, and the platform hears nothing more from it, however long the chats run.
  await b.post("/secrets/remove", { name: "bots/telegram", yes: "yes" });
  await h.run(3);
  // No read of it is held open at the platform, and none comes after.
  expect(h.telegram.parked).toBe(0);
  const asked = h.telegram.requests.length;
  const lost = h.telegram.say(Number(samTelegram.place), 502, "anyone there?");
  await h.run(5);
  expect(h.telegram.requests.length).toBe(asked);
  expect(await h.message(String(lost.message_id))).toBeUndefined();
  // Set again: the app starts, reads what waited and answers.
  await b.post("/secrets/set", { name: "bots/telegram", value: token });
  const back = await runUntil(h, String(lost.message_id), (r) => r?.delivered_at !== null && r?.delivered_at !== undefined);
  expect(back.answer).toBe(`answered on ${DEFAULT_PRESET.model}`);
}, SLOW);

test("[SE19] the check warns of a part that needs a secret not set and of a listed secret its holder cannot read, each with what to do; an unreadable one breaks neither the apps nor the Secrets page", async () => {
  const { h, b, mara } = await keyHome();
  await b.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  setting(h, { recognizer: "deepgram", otherNames: ["hub.tail.test"], people: { [String(mara)]: { mcp: { tasks: { url: "https://tasks.example.test/mcp", login: "key" } } } } });
  rmSync(join(h.t.home.bots, "telegram"));
  rmSync(join(h.t.home.keys, "openrouter"));
  chmodSync(join(h.t.home.bots, "discord"), 0o000);
  onDone(async () => { chmodSync(join(h.t.home.bots, "discord"), 0o600); });
  const check = () => runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  const r = await check();
  expect(r.finished).toBe(true);
  const said = r.findings.filter((f) => f.kind.startsWith("secret-")).map((f) => `${said_(f.what)} ${said_(f.todo)}`).sort();
  expect(said).toEqual([
    `Cannot read the Discord bot token on ${h.t.machine}: ${catalogLine("whySecretUnreadable")}. ${catalogLine("secretUnreadableTodo")}`,
    `Cannot read the openrouter key on ${h.t.machine}: ${catalogLine("whySecretMissing")}. ${catalogLine("secretUnreadableTodo")}`,
    `General · Mara Lind needs the tasks key, which is not set. ${catalogLine("secretNotSetTodo")}`,
    `Telegram needs the Telegram bot token, which is not set. ${catalogLine("secretNotSetTodo")}`,
    `voice messages needs the deepgram key, which is not set. ${catalogLine("secretNotSetTodo")}`,
  ]);
  const page = (await b.get("/")).text;
  expect(page).toContain(`Telegram: the Telegram bot token not set ${catalogLine("secretNotSetTodo")}`);
  expect(page).toContain("Telegram needs the Telegram bot token, which is not set.");
  // The apps open without the unreadable one, and the Secrets page still lists every secret.
  expect(Object.keys(await openApps(h.t.home, h.sql))).toEqual([]);
  expect((await b.get("/secrets")).text).toContain(`Discord bot token · Household · on ${h.t.machine}`);
  chmodSync(join(h.t.home.bots, "discord"), 0o600);
  await b.post("/secrets/set", { name: "bots/telegram", value: h.telegram.token });
  await b.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  await b.post("/secrets/set", { name: "keys/deepgram", value: madeUp("dg-") });
  await b.post("/secrets/set", { name: `tool-keys/${mara}/tasks`, value: madeUp("tk-") });
  expect((await check()).findings.filter((f) => f.kind.startsWith("secret-"))).toEqual([]);
}, SLOW);

test("[SE12][SE15][SE19] what uses a key counts every consumer by its own setup: a chat on a plan uses no key, but its worker and a council's seat on the key do, and the Board, Remove and the check all name them", async () => {
  const { h, b, mara, general } = await keyHome();
  // The household's chats run on a plan; a worker and a seat each run on OpenRouter's key, their own setups.
  setting(h, { presets: [OPUS, DEFAULT_PRESET], household: presetId(OPUS) });
  const keyed = { preset: presetId(DEFAULT_PRESET), model: DEFAULT_PRESET.model };
  const at = h.t.clock.now();
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at) values (${general.id}, 'Menu fetcher', 'fetch the menu', ${keyed.preset}, ${keyed.model}, ${h.t.machine}, ${mara}, 'waiting', ${at})`;
  const [council] = await h.sql`insert into councils (chat, asker, label, question, started_at, checkpoint_at) values (${general.id}, ${mara}, 'Dinner', 'what for dinner?', ${at}, ${at}) returning id`;
  // A seat between its rounds is done, and still the council's while it runs.
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at, council, seat) values (${general.id}, 'Seat one', 'answer', ${keyed.preset}, ${keyed.model}, ${h.t.machine}, ${mara}, 'done', ${at}, ${council.id}, 1)`;
  // One that ended uses nothing.
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at) values (${general.id}, 'Old helper', 'done long ago', ${keyed.preset}, ${keyed.model}, ${h.t.machine}, ${mara}, 'done', ${at})`;
  const users = `worker Menu fetcher and ${catalogLine("partSeat", { seat: "1", label: "Dinner" })}`;
  // Not set: the check names them as needing it.
  const check = async () => (await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs }))
    .findings.filter((f) => f.kind === "secret-not-set").map((f) => String(said_(f.what)));
  expect(await check()).toContain(catalogLine("secretNotSetWhat", { part: users, secret: "the openrouter key" }));
  // Set: the Board says what uses it, and Remove names them first.
  await b.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  expect((await b.get("/secrets")).text).toContain(`Used by ${users}`);
  expect((await b.post("/secrets/remove", { name: "keys/openrouter" })).text).toContain(catalogLine("secretBeforeRemove", { secret: "the openrouter key", users: users }));
}, SLOW);

test("[SE12][SE15][SE19] what uses a key is what runs on it now: a chat and a worker on their fallback count for the fallback's key, and a worker uses its chat's person's tools only when that person asked for it", async () => {
  const { h, b, mara, sam, general } = await keyHome();
  const tasks = { tasks: { url: "https://tasks.example.test/mcp", login: "key" as const } };
  setting(h, { presets: [OPUS, DEFAULT_PRESET], household: presetId(OPUS), people: { [String(mara)]: { mcp: tasks }, [String(sam)]: { mcp: tasks } } });
  const plan = { preset: presetId(OPUS), model: "opus" };
  const at = h.t.clock.now();
  // Mara's General runs on its fallback, the key, while its plan is used up.
  await h.sql`update chats set fallback = ${presetId(DEFAULT_PRESET)} where id = ${general.id}`;
  // A worker of Sam's General, started on the plan, runs on that same fallback.
  const samGeneral = (await h.sql`select id from chats where person = ${sam} and general`)[0].id;
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at, ran_on) values (${samGeneral}, 'Fallback runner', 'fetch', ${plan.preset}, ${plan.model}, ${h.t.machine}, ${sam}, 'working', ${at}, ${presetId(DEFAULT_PRESET)})`;
  // Two workers of Mara's General on the plan: one Sam asked for, one Mara did.
  for (const [name, asker] of [["Asked by Sam", sam], ["Asked by Mara", mara]] as const) {
    await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at) values (${general.id}, ${name}, 'list', ${plan.preset}, ${plan.model}, ${h.t.machine}, ${asker}, 'waiting', ${at})`;
  }
  await b.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  for (const p of [mara, sam]) await b.post("/secrets/set", { name: `tool-keys/${p}/tasks`, value: madeUp("tk-") });
  const row = async (starts: string) => textOf((await b.get("/secrets")).html.split("<li>").find((r) => textOf(r).startsWith(starts))!);
  expect(await row("OpenRouter key")).toContain(`Used by General · Mara Lind and worker Fallback runner`);
  // A worker's proxy acts for its chat's person: Sam's worker in Mara's chat uses neither's key, Sam's own in his chat his.
  expect(await row("tasks key · Mara Lind")).toContain(`Used by General · Mara Lind and worker Asked by Mara`);
  expect(await row("tasks key · Sam Okafor")).toContain("Used by General · Sam Okafor and worker Fallback runner");
}, SLOW);

test("[SE12][SE19] a tool's fixed key counts as set only while the tool's own reader takes it: once the tool's address changes, the Board shows it not set and the check warns", async () => {
  const { h, b, mara, general } = await keyHome();
  setting(h, { people: { [String(mara)]: { mcp: { tasks: { url: "https://tasks.example.test/mcp", login: "key" } } } } });
  await b.post("/secrets/set", { name: `tool-keys/${mara}/tasks`, value: madeUp("tk-") });
  const row = async () => (await b.get("/secrets")).text.split(/(?=\b\w+ (?:key|login|bot token|password) · )/).find((r) => r.startsWith("tasks key"))!;
  expect(await row()).toContain("· Set");
  const check = async () => (await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs }))
    .findings.filter((f) => f.kind === "secret-not-set").map((f) => String(said_(f.what)));
  expect((await check()).filter((w) => w.includes("tasks key"))).toEqual([]);
  // The tool moves: the key, typed for the old address, is still in its file, and no longer the tool's.
  setting(h, { people: { [String(mara)]: { mcp: { tasks: { url: "https://tasks.example.test/v2", login: "key" } } } } });
  expect(await row()).toContain("· Not set");
  expect((await check()).filter((w) => w.includes("tasks key"))).toEqual(["General · Mara Lind needs the tasks key, which is not set."]);
}, SLOW);

test("[SE01][SE02][SE03] the list names every secret the Hub uses, each with what it is for, its owner, its holder, when and by whom it was set, and what uses it; a plan login is listed and never held", async () => {
  const { h, b, mara, general } = await keyHome();
  await b.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  setting(h, { otherNames: ["hub.tail.test"], people: { [String(mara)]: { mcp: { tasks: { url: "https://tasks.example.test/mcp", login: "key" } } } } });
  await b.post("/tools/key", { person: String(mara), tool: "tasks", key: madeUp("tk-") });
  await h.sql`insert into logins (provider, login, machine, state, worked, account, since) values ('codex', 'household', ${h.t.machine}, 'works', true, 'sam@example.test', ${h.t.clock.now()})`;
  const text = (await b.get("/secrets")).text;
  const m = h.t.machine;
  for (const row of [
    `Discord bot token · Household · on ${m} · Set`,
    `OpenRouter key · Household · on ${m} · Set`,
    `tasks key · Mara Lind · on ${m} · Set`,
    `ChatGPT plan account · Everyone · on ${m} · Set`,
    `Database password · Household · on ${m} · Set`,
  ]) expect(text).toContain(row);
  expect(text).toContain("Used by General · Mara Lind");
  // A plan login is listed but held by its engine, never by the store: no file of it, no row of a value (SE03).
  expect(readdirSync(h.t.home.secrets)).not.toContain("plan");
  expect((await h.sql`select count(*)::int as n from secrets where name like 'plan/%'`)[0].n).toBe(0);
}, SLOW);

test("[SE02] an existing home's values move into the store once: bot tokens, keys and tool keys leave where they were, and the install lists them", async () => {
  const t = testHome();
  const token = madeUp("424242:");
  const key = madeUp("sk-or-v1-");
  for (const [dir, name, value] of [["bots", "telegram", token], ["keys", "openrouter", key], [join("tool-keys", "7"), "tasks", `https://tasks.example.test/mcp\n${key}`]] as const) {
    mkdirSync(join(t.home.root, dir), { recursive: true });
    writeFileSync(join(t.home.root, dir, name), value + "\n", { mode: 0o600 });
  }
  const r = await t.install();
  expect(r.code).toBe(0);
  for (const old of ["bots", "keys", "tool-keys"]) expect(existsSync(join(t.home.root, old))).toBe(false);
  expect([holds(join(t.home.bots, "telegram"), token), holds(join(t.home.keys, "openrouter"), key)]).toEqual([true, true]);
  expect(lstatSync(join(t.home.secrets, "tool-keys", "7", "tasks")).isFile()).toBe(true);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  expect((await sql`select name, set_by from secrets order by name`).map((x: any) => `${x.name} ${x.set_by}`)).toEqual([
    "bots/telegram install", "keys/openrouter install", `passwords/${ADMIN_LOGIN} install`, `passwords/${machineLogin(t.machine)} install`, "tool-keys/7/tasks install",
  ]);
  expect(await copiesOf(t.root, [t.home], sql, token, [join(t.home.bots, "telegram")])).toEqual([]);
}, SLOW);

test("[SE02] the move refuses a place in the store that is a link, a dangling one included, a folder or an empty file, and keeps the old value where it was", () => {
  const t = testHome();
  const values: Record<string, string> = {};
  mkdirSync(join(t.home.root, "keys"), { recursive: true });
  mkdirSync(t.home.keys, { recursive: true });
  for (const name of ["dangling", "linked", "folder", "empty", "fresh"]) {
    values[name] = madeUp("sk-or-v1-");
    writeFileSync(join(t.home.root, "keys", name), values[name] + "\n", { mode: 0o600 });
  }
  writeFileSync(join(t.root, "elsewhere"), "");
  symlinkSync(join(t.root, "nowhere"), join(t.home.keys, "dangling"));
  symlinkSync(join(t.root, "elsewhere"), join(t.home.keys, "linked"));
  mkdirSync(join(t.home.keys, "folder"));
  writeFileSync(join(t.home.keys, "empty"), "");
  moveOldValues(t.home);
  // Each refused one stays where it was, whole; the one with a free place moved.
  for (const name of ["dangling", "linked", "folder", "empty"]) expect([name, holds(join(t.home.root, "keys", name), values[name]!)]).toEqual([name, true]);
  expect([existsSync(join(t.home.root, "keys", "fresh")), holds(join(t.home.keys, "fresh"), values.fresh!)]).toEqual([false, true]);
  // Nothing was written through a link.
  expect(readFileSync(join(t.root, "elsewhere"), "utf8")).toBe("");
  expect(existsSync(join(t.root, "nowhere"))).toBe(false);
});

/**
 * The store as the Hub before page 219 left it: every table of the schema but page 219's own, made fresh, with a tool
 * login's tokens and a sign-in's verifier and client secret in the database, and a code pasted for a plan login in its
 * own column there. Its made-up values, by what they stand for.
 */
async function earlierStore(h: ChatHome): Promise<Record<string, string>> {
  const v = { access: madeUp("at-"), refresh: madeUp("rt-"), verifier: madeUp("pkce-"), secret: madeUp("cs-"), pasted: madeUp("code-") };
  const admin = connect(h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    await admin.unsafe("set client_min_messages = warning");
    await admin.unsafe("drop schema public cascade");
    await admin.unsafe("create schema public");
    await admin.unsafe("grant usage on schema public to public");
    for (const statement of schema().filter((x) => !SECRET_SCHEMA.includes(x))) await admin.unsafe(statement);
    await admin.unsafe("alter table plan_logins add column pasted text");
    await grantLogin(admin, machineLogin(h.t.machine));
    await mainMachine(admin, h.t.machine, h.t.clock.now());
    await admin`insert into people (id, name, added_at) values (1, 'Mara Lind', ${h.t.clock.now()})`;
    await admin`insert into tool_logins (person, tool, state, access, refresh, account, resource) values (1, 'tasks', 'works', ${v.access}, ${v.refresh}, 'mara@example.test', 'https://tasks.example.test/mcp')`;
    await admin`insert into tool_signins (person, tool, state, nonce, verifier, client_secret, asked_at) values (1, 'tasks', 'waiting', 'n-1', ${v.verifier}, ${v.secret}, ${h.t.clock.now()})`;
    await admin`insert into plan_logins (engine, login, machine, state, pasted, asked_at) values ('claude-code', 'household', ${h.t.machine}, 'waiting', ${v.pasted}, ${h.t.clock.now()})`;
    // What page 219 adds is not there: no list, no versions, and the pasted code in its column.
    const has = async (table: string, column?: string) => (await admin`select 1 from information_schema.columns where table_schema = 'public' and table_name = ${table} and (${column ?? null}::text is null or column_name = ${column ?? null})`).length > 0;
    expect([await has("secrets"), await has("secret_shows"), await has("tool_logins", "version"), await has("plan_logins", "pasted")]).toEqual([false, false, false, true]);
  } finally { await admin.close(); }
  // The values the store held before go back where an earlier Hub kept them.
  rmSync(h.t.home.secrets, { recursive: true, force: true });
  return v;
}

/** The store once a start brought it up to this Hub: page 219's tables, no value in the database, each in its holder file. */
async function upgraded(h: ChatHome, v: Record<string, string>): Promise<void> {
  expect((await h.sql`select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in ('secrets', 'secret_shows')`)[0].n).toBe(2);
  expect((await h.sql`select count(*)::int as n from information_schema.columns where table_name = 'plan_logins' and column_name = 'pasted'`)[0].n).toBe(0);
  const text = await databaseText(h.sql);
  expect(Object.entries(v).filter(([, x]) => text.includes(x)).map(([k]) => k)).toEqual([]);
  const held = readTokens(h.t.home, 1, "tasks");
  expect([held?.access === v.access, held?.refresh === v.refresh]).toEqual([true, true]);
  const dir = join(h.t.home.secrets, "signins", "1", "tasks");
  const file = join(dir, readdirSync(dir)[0]!);
  expect([holds(file, v.verifier!), holds(file, v.secret!)]).toEqual([true, true]);
  expect((await h.sql`select name from secrets where name not like 'passwords/%' order by name`).map((r: any) => r.name.replace(/\/\d+$/, "/<id>"))).toEqual(["signins/1/tasks/<id>", "tool-logins/1/tasks"]);
  // A pasted code that was only ever in the database is gone with its column, never moved anywhere.
  expect(await copiesOf(h.t.root, [h.t.home], h.sql, v.pasted!)).toEqual([]);
}

test("[SE02][SE04] a main home with the store of a Hub before page 219 is brought up whole when its chats start, and again when its Board starts: the list and its tables are made, and every value the database kept goes into the store or goes", async () => {
  const { h } = await keyHome();
  // The chats, as their service starts them: the Hub's own program, on this home, with no install run again.
  let v = await earlierStore(h);
  expect(await h.t.services.start("chats")).toBe("started");
  for (let i = 0; i < 300 && (await databaseText(h.sql).catch(() => v.access!)).includes(v.access!); i++) await Bun.sleep(100);
  await h.t.services.stop("chats");
  await upgraded(h, v);
  // The Board, as its service starts it, on the same earlier store made again.
  v = await earlierStore(h);
  saveSettings(h.t.home.settings, { port: String(freePort()) }, readSettings(h.t.home.settings).version);
  const board = h.t.cliRunning(["board"]);
  for (let i = 0; i < 300 && (await databaseText(h.sql).catch(() => v.access!)).includes(v.access!); i++) await Bun.sleep(100);
  board.kill("SIGTERM");
  await board.exited;
  await upgraded(h, v);
}, SLOW);

test("[PC18] a word that begins like a token stays, and a token goes", () => {
  expect(redact("My sketchbooks, a ghostwriter and skateboarding")).toBe("My sketchbooks, a ghostwriter and skateboarding");
  for (const words of ["Each co-author wants a contract", "Author: Kim Vale", "The authority: Harbour Office"]) expect([redact(words), secretText(words)]).toEqual([words, words]);
  for (const [said, left] of [["run --password hunter2 now", 'run --password "" now'], ["authorization: abc", 'authorization: ""'], ["-auth abc", '-auth ""']]) expect(secretText(said!)).toBe(left!);
  for (const token of ["sk-abcdefghij", "sk_live_abcdefgh", "ghp_abcdefghijkl", "AKIAABCDEFGHIJKL", "skabcdefgh12"]) expect(redact(`x ${token} y`)).toBe("x  y");
});

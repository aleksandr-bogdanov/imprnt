import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { sessionFolder } from "../engines/session.ts";
import { sessionServers, sessionTurns, type Call } from "../engines/test-engine.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";
import { doneAll, onDone } from "../test-home.ts";
import { ADMIN_LOGIN } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { storeBackground } from "./intake.ts";
import { household, startLife, until } from "./test-lifecycle.ts";
import { OPUS, setting, type ChatHome } from "./test-chats.ts";
import type { Preset } from "../engines/presets.ts";

const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const OPENCODE: Preset = { engine: "opencode", model: "qwen/qwen3-coder:free", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };
import { presetId } from "../engines/presets.ts";

// Page 205's kept-running chats and EN33, through the chats' runtime: the fake platforms, the fake engine's session
// mode, the Hub's own cluster and the Board. Per-message chats run as before beside them.

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");

const starts = (h: ChatHome): Call[] => h.t.engines.calls();
/** The kept-running starts of one chat's session: those that work in its folder. */
const sessionsOf = (h: ChatHome, chat: number): Call[] => starts(h).filter((c) => c.session && c.cwd === sessionFolder(h.t.work, chat));
const perMessage = (h: ChatHome): Call[] => starts(h).filter((c) => !c.session);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** A process group this test may signal: the fake engine's own, never this process. */
const kill = (pid: number) => { if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } };

/** A message in a Discord channel, waited for until its answer is stored. */
async function ask(h: ChatHome, place: string, text: string): Promise<any> {
  const m = h.discord.say(place, "111", text);
  expect(await until(h, async () => (await h.message(m.id))?.answered_at != null)).toBe(true);
  return await h.message(m.id);
}

async function keptChat(h: ChatHome, person: number, name: string, kept: boolean | null): Promise<any> {
  const c = await h.chat(person, "discord", name);
  await h.sql`update chats set kept = ${kept} where id = ${c.id}`;
  return { ...c, kept };
}

test("[SL01][SL06][SL07] a kept-running chat's one engine process takes every message, while a per-message chat's engine starts for each message, ends after its answer, and still knows the conversation", async () => {
  const { h, mara } = await household();
  h.script({ steps: [{ conversation: true }] });
  const kept = await keptChat(h, mara.id, "Budget", true);
  const each = await keptChat(h, mara.id, "Trips", false);
  for (const text of ["one", "two", "three"]) await ask(h, kept.place, text);
  const s = sessionsOf(h, kept.id);
  expect(s.length).toBe(1);
  expect(sessionTurns(h.t.engines.dir, s[0]!.pid)).toHaveLength(3);
  expect((await ask(h, kept.place, "four")).answer).toMatch(/: turn 4$/);
  // Each turn of the session is a turn like any other: its record holds its events and the session's process group
  // and boot, handed over and complete. Its recorded receipt folder belongs to the session; ran_in gives it no
  // fresh-turn folder to remove (CT04 CT17 X32).
  const recs = await h.sql`select r.* from turn_records r where r.chat = ${kept.id} order by r.id` as any[];
  expect(recs.length).toBe(4);
  for (const r of recs) expect({ handed: r.handed, pid: r.pid, boot: !!r.boot, complete: r.complete, ran_in: r.ran_in, ended: r.ended }).toEqual({ handed: true, pid: s[0]!.group, boot: true, complete: true, ran_in: null, ended: "answered" });
  const before = perMessage(h).length;
  const a = await ask(h, each.place, "first");
  // An hour of quiet: its agent is not running, and its next answer still knows the conversation (SL07).
  h.t.clock.advance(60 * 60 * 1000);
  await h.run(2);
  const b = await ask(h, each.place, "second");
  const runs = perMessage(h).slice(before);
  expect(runs.length).toBe(2);
  // Each ended after its answer, holding nothing; the second went on with the conversation (SL07).
  for (const r of runs) expect(alive(r.pid)).toBe(false);
  expect(a.answer).toMatch(/: turn 1$/);
  expect(b.answer).toMatch(/: turn 2$/);
  // The kept-running engine is still there between messages.
  expect(alive(s[0]!.pid)).toBe(true);
  expect(await h.sql`select id from jobs where chat = ${kept.id} and kind = 'turn' and stopped_at is null`).toEqual([]);
}, SLOW);

test("[EN33][SL07] OpenCode keeps its conversation across both mode changes and runtime restart (review B1)", async () => {
  const { h, mara } = await household({ preset: OPENCODE });
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", true);
  expect((await ask(h, c.place, "one")).answer).toMatch(/: turn 1$/);
  const session = (await h.sql`select session from chats where id = ${c.id}`)[0].session;
  await h.sql`update chats set kept = false where id = ${c.id}`;
  expect((await ask(h, c.place, "two")).answer).toBe(`conversation ${session}: turn 2`);
  expect((await ask(h, c.place, "three")).answer).toBe(`conversation ${session}: turn 3`);
  await h.stop();
  await h.start();
  expect((await ask(h, c.place, "four")).answer).toBe(`conversation ${session}: turn 4`);
  await h.sql`update chats set kept = true where id = ${c.id}`;
  expect((await ask(h, c.place, "five")).answer).toBe(`conversation ${session}: turn 5`);
}, SLOW);

test("[SL04][SL18] a kept-running chat's agent starts with no message, ends while paused or archived, and starts again with no message when it comes back", async () => {
  const { h, mara } = await household();
  const c = await keptChat(h, mara.id, "Budget", true);
  expect(await until(h, () => sessionsOf(h, c.id).length === 1)).toBe(true);
  const first = sessionsOf(h, c.id)[0]!;
  expect(sessionTurns(h.t.engines.dir, first.pid)).toEqual([]);
  const board = await testBoard(h.t);
  await board.post(`/chats/${c.id}/pause`, {});
  expect(await until(h, () => !alive(first.pid))).toBe(true);
  await h.run(3);
  expect(sessionsOf(h, c.id).length).toBe(1);
  expect((await board.get(`/chats/${c.id}`)).text).toContain(line("stateNotRunningPaused"));
  await board.post(`/chats/${c.id}/resume`, {});
  expect(await until(h, () => sessionsOf(h, c.id).length === 2)).toBe(true);
  const second = sessionsOf(h, c.id)[1]!;
  expect(sessionTurns(h.t.engines.dir, second.pid)).toEqual([]);
  expect((await board.get(`/chats/${c.id}`)).text).toContain(line("stateRunning"));
  // Archived, it holds nothing and its folder is gone.
  await h.sql`update chats set state = 'archived' where id = ${c.id}`;
  expect(await until(h, () => !alive(second.pid))).toBe(true);
  expect(existsSync(sessionFolder(h.t.work, c.id))).toBe(false);
  await h.sql`update chats set state = 'open' where id = ${c.id}`;
  expect(await until(h, () => sessionsOf(h, c.id).length === 3)).toBe(true);
}, SLOW);

test("[SL05][EN33] a kept-running chat's agent that is killed starts again at once with no message, and its next answer still knows the conversation; one that keeps ending waits longer each time and the Board warns from its third end", async () => {
  const { h, mara } = await household();
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", true);
  expect((await ask(h, c.place, "remember 400")).answer).toMatch(/: turn 1$/);
  kill(sessionsOf(h, c.id)[0]!.group);
  // At once: within the next second, with no message.
  expect(await until(h, () => sessionsOf(h, c.id).length === 2, 2)).toBe(true);
  expect((await ask(h, c.place, "what was it?")).answer).toMatch(/: turn 2$/);
  // Three ends in a row before it answers again: each start waits longer, and the Board warns at the third.
  for (const n of [3, 4, 5]) {
    await until(h, () => sessionsOf(h, c.id).length === n - 1);
    kill(sessionsOf(h, c.id).at(-1)!.group);
    await Bun.sleep(300);
    await h.run(1);
  }
  const warned = async () => (await h.sql`select what from warnings where kind = 'session-ends'`)[0]?.what;
  expect(await until(h, async () => !!(await warned()), 3)).toBe(true);
  expect((await warned()).slots.count).toBe(3);
  const board = await testBoard(h.t);
  expect((await board.get("/")).text).toMatch(lineLike("sessionEndsWhat", { count: "3" }));
  // The third end in a row waits 10 seconds before it starts again.
  const now = sessionsOf(h, c.id).length;
  await h.run(5);
  expect(sessionsOf(h, c.id).length).toBe(now);
  expect(await until(h, () => sessionsOf(h, c.id).length === now + 1, 8)).toBe(true);
  // An answer starts the count over and takes the warning away.
  await ask(h, c.place, "still there?");
  expect(await until(h, async () => !(await warned()), 3)).toBe(true);
}, SLOW);

test("[SL05] a Stop in the middle of a kept-running chat's answer ends the turn as stopped and its agent starts again at once with the same conversation", async () => {
  const { h, mara } = await household();
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", true);
  const first = await ask(h, c.place, "one");
  const sleepFile = join(h.t.root, "sleep");
  h.script({ steps: [{ text: "working" }, { sleep: sleepFile }] });
  const m = h.discord.say(c.place, "111", "long one");
  expect(await until(h, () => existsSync(sleepFile))).toBe(true);
  const child = Number(await Bun.file(sleepFile).text());
  const pid = sessionsOf(h, c.id)[0]!.pid;
  await h.sql`update cards set stop_asked = true where not settled`;
  expect(await until(h, async () => (await h.message(m.id))?.outcome === "stopped")).toBe(true);
  for (const p of [pid, child]) expect(alive(p)).toBe(false);
  expect(await until(h, () => sessionsOf(h, c.id).length === 2, 2)).toBe(true);
  // The new process resumes the conversation the stopped one ran.
  const resumed = sessionsOf(h, c.id)[1]!;
  expect(resumed.args).toContain("--resume");
  expect(resumed.args[resumed.args.indexOf("--resume") + 1]).toBe((await h.sql`select session from chats where id = ${c.id}`)[0].session);
  h.script({ steps: [{ conversation: true }] });
  expect((await ask(h, c.place, "two")).answer).toMatch(/: turn 3$/);
  expect(first.answer).toMatch(/: turn 1$/);
}, SLOW);

test("[SL03] every chat with no switch of its own follows the household default, Per message unless Settings changes it; a chat's own switch overrides it", async () => {
  const { h, mara } = await household();
  const board = await testBoard(h.t);
  expect((await board.get("/settings/chats")).text).toContain(line("settingKeptRunning"));
  const plain = await keptChat(h, mara.id, "Budget", null);
  const own = await keptChat(h, mara.id, "Trips", false);
  await h.run(3);
  expect(sessionsOf(h, plain.id).length).toBe(0);
  setting(h, { keptRunning: "kept" });
  expect(await until(h, () => sessionsOf(h, plain.id).length === 1)).toBe(true);
  await h.run(2);
  expect(sessionsOf(h, own.id).length).toBe(0);
  // It follows the household's switch: the value it comes to pressed in grey (BD75).
  const page = await board.get(`/chats/${plain.id}`);
  expect(page.text).toContain(line("chatKeptRunning"));
  expect(page.html).toContain(`value="kept" aria-pressed="true" class="inherited">`);
  // Back to Per message: the chat's agent ends.
  setting(h, { keptRunning: "per-message" });
  const pid = sessionsOf(h, plain.id)[0]!.pid;
  expect(await until(h, () => !alive(pid))).toBe(true);
}, SLOW);

test("[SL02] each person's General follows the household's default for Generals, Stay active as shipped; on the Board its switch reads Kept running, and turned off its next answer starts its agent for that message", async () => {
  const { h } = await household();
  setting(h, { keptRunningGeneral: "kept" });
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  const board = await testBoard(h.t);
  const server = h.discord.addServer("Okafor home");
  h.discord.person("222", "Sam Okafor", [], server);
  await board.post("/people/add", { accounts: `discord 222 ${server}` });
  const general = (await h.sql`select c.* from chats c join people p on p.id = c.person where p.name = 'Sam Okafor'`)[0];
  expect(general.kept).toBe(null);
  expect(await until(h, () => sessionsOf(h, general.id).length === 1)).toBe(true);
  const page = (await board.get(`/chats/${general.id}`)).text;
  expect(page).toContain(line("chatKeptRunning"));
  expect(page).toContain(line("buttonPerMessage"));
  const said = await board.post(`/chats/${general.id}/kept`, { kept: "per-message" });
  expect(said.text).toContain(line("chatKeptSaved", { chat: general.name, how: line("chatPerMessageHow") }));
  const pid = sessionsOf(h, general.id)[0]!.pid;
  expect(await until(h, () => !alive(pid))).toBe(true);
  h.script({ steps: [{ text: "Hello Sam." }] });
  const before = perMessage(h).length;
  const m = h.discord.say(general.place, "222", "Hi there");
  expect(await until(h, async () => (await h.message(m.id))?.answered_at != null)).toBe(true);
  expect(perMessage(h).length).toBe(before + 1);
  expect(sessionsOf(h, general.id).length).toBe(1);
}, SLOW);

test("[EN15] a change to a preset of another model or effort starts a kept-running chat's agent again on the new setup between turns, keeping its conversation", async () => {
  const { h, mara } = await household();
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", true);
  await ask(h, c.place, "one");
  const first = sessionsOf(h, c.id)[0]!;
  expect(first.args[first.args.indexOf("--effort") + 1]).toBe("high");
  // Another effort is another preset, picked on the chat's Board page, through the Hub's change (EN03 BD54).
  const low = { ...OPUS, effort: "low", description: "Opus thinking lightly" };
  setting(h, { presets: [...JSON.parse(readFileSync(h.t.home.settings, "utf8")).presets, low] });
  const board = await testBoard(h.t);
  expect((await board.post(`/chats/${c.id}/setup`, { preset: presetId(low) })).text).toContain("Updated.");
  expect(await until(h, () => sessionsOf(h, c.id).length === 2)).toBe(true);
  expect(alive(first.pid)).toBe(false);
  const second = sessionsOf(h, c.id)[1]!;
  expect(second.args[second.args.indexOf("--effort") + 1]).toBe("low");
  expect((await ask(h, c.place, "two")).answer).toMatch(/: turn 2$/);
}, SLOW);

test("[EN33] a kept-running chat's Hub server, started once, acts for each turn's own asker read from the store: a person's message has their Hub actions, background work in the same process has none", async () => {
  const { h, mara } = await household();
  const c = await keptChat(h, mara.id, "Budget", true);
  h.script({ steps: [{ call: { server: "hub", tool: "chat_reopen", arguments: {} } }] });
  const own = await ask(h, c.place, "reopen it");
  // Mara's own message: the tool acts for her, and says the chat is not archived.
  expect(own.answer).toContain(line("chatNotArchived", { chat: c.name }));
  const id = await storeBackground(h.sql, c.id, "a watcher saw something", h.t.clock.now());
  expect(await until(h, async () => (await h.sql`select answer from messages where id = ${id}`)[0].answer !== null)).toBe(true);
  expect((await h.sql`select answer from messages where id = ${id}`)[0].answer).toContain(line("mcpOwnMessage"));
  // Both turns ran in the one process, and both calls went to the one Hub server it started.
  expect(sessionsOf(h, c.id).length).toBe(1);
  const engine = sessionsOf(h, c.id)[0]!.pid;
  expect(sessionTurns(h.t.engines.dir, engine)).toHaveLength(2);
  const servers = sessionServers(h.t.engines.dir, engine);
  expect(servers.length).toBe(2);
  expect(servers[1]!.pid).toBe(servers[0]!.pid);
}, SLOW);

test("[EN33] on Codex and on OpenCode a kept-running chat's one engine process answers each message; killed, it starts again at once and the next answer still knows the conversation", async () => {
  for (const preset of [CODEX, OPENCODE]) {
    const { h, mara } = await household({ preset });
    h.script({ steps: [{ conversation: true }] });
    const c = await keptChat(h, mara.id, "Budget", true);
    for (const n of [1, 2, 3]) expect((await ask(h, c.place, `message ${n}`)).answer).toMatch(new RegExp(`: turn ${n}$`));
    expect(sessionsOf(h, c.id).length).toBe(1);
    kill(sessionsOf(h, c.id)[0]!.group);
    expect(await until(h, () => sessionsOf(h, c.id).length === 2, 2)).toBe(true);
    expect((await ask(h, c.place, "and now?")).answer).toMatch(/: turn 4$/);
    await h.stop({ endTurns: true });
  }
}, SLOW);

test("[EN33] the chats started again resume each kept-running chat's conversation in a new process, before its next message", async () => {
  const { h, mara } = await household();
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", true);
  await ask(h, c.place, "one");
  const first = sessionsOf(h, c.id)[0]!;
  await h.stop();
  // No session outlives its runtime.
  expect(alive(first.pid)).toBe(false);
  await startLife(h);
  expect(await until(h, () => sessionsOf(h, c.id).length === 2)).toBe(true);
  const again = sessionsOf(h, c.id)[1]!;
  expect(again.args[again.args.indexOf("--resume") + 1]).toBe((await h.sql`select session from chats where id = ${c.id}`)[0].session);
  expect((await ask(h, c.place, "two")).answer).toMatch(/: turn 2$/);
}, SLOW);

test("[EN33] a kept-running chat whose engine cannot open its conversation is started again no faster than its backoff, and the Board warns at its third failure in a row and stops warning once it is switched off", async () => {
  const { h, mara } = await household({ preset: CODEX });
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", true);
  await ask(h, c.place, "one");
  h.script({ openFails: "the thread could not start" });
  kill(sessionsOf(h, c.id)[0]!.group);
  const warned = async () => (await h.sql`select 1 from warnings where kind = 'session-ends'`).length > 0;
  expect(await until(h, warned, 30)).toBe(true);
  // After the kill, three starts that fail: at once, after 5 seconds and after 10 more; never one a second.
  expect(sessionsOf(h, c.id).length).toBe(3);
  const board = await testBoard(h.t);
  await board.post(`/chats/${c.id}/kept`, { kept: "per-message" });
  expect(await until(h, async () => !(await warned()), 3)).toBe(true);
}, SLOW);

test("[SL05] a message that comes while a kept-running chat's agent waits out its backoff stays queued, and nothing starts before the backoff is over", async () => {
  const { h, mara } = await household();
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", true);
  expect((await ask(h, c.place, "one")).answer).toMatch(/: turn 1$/);
  // Two ends in a row: the first starts again at once, the second waits 5 seconds.
  kill(sessionsOf(h, c.id)[0]!.group);
  expect(await until(h, () => sessionsOf(h, c.id).length === 2, 2)).toBe(true);
  kill(sessionsOf(h, c.id)[1]!.group);
  await Bun.sleep(500);
  const m = h.discord.say(c.place, "111", "two");
  await h.run(4);
  expect(sessionsOf(h, c.id).length).toBe(2);
  const row = await h.message(m.id);
  expect({ taken: row.taken, outcome: row.outcome, answered: row.answered_at }).toEqual({ taken: false, outcome: null, answered: null });
  expect(await until(h, async () => (await h.message(m.id))?.answered_at != null, 8)).toBe(true);
  expect(sessionsOf(h, c.id).length).toBe(3);
  expect((await h.message(m.id)).answer).toMatch(/: turn 2$/);
}, SLOW);

test("[SL18] pausing a kept-running chat ends its agent at once, the turn it was answering included", async () => {
  const { h, mara } = await household();
  const c = await keptChat(h, mara.id, "Budget", true);
  const sleepFile = join(h.t.root, "sleep");
  h.script({ steps: [{ text: "working" }, { sleep: sleepFile }] });
  const m = h.discord.say(c.place, "111", "long one");
  expect(await until(h, () => existsSync(sleepFile))).toBe(true);
  const child = Number(await Bun.file(sleepFile).text());
  const pid = sessionsOf(h, c.id)[0]!.pid;
  const board = await testBoard(h.t);
  await board.post(`/chats/${c.id}/pause`, {});
  expect(await until(h, () => !alive(pid) && !alive(child), 3)).toBe(true);
  expect(await until(h, async () => (await h.message(m.id))?.outcome === "stopped")).toBe(true);
  await h.run(3);
  expect(sessionsOf(h, c.id).length).toBe(1);
}, SLOW);

test("[CT17] a kept-running turn whose answer cannot be stored ends its agent, so the turn is shown over and the chat answers its next message", async () => {
  const { h, mara } = await household();
  const c = await keptChat(h, mara.id, "Budget", true);
  // Made by the database's owner, on the test's own cluster: the store refuses to keep this one answer.
  const admin = connect(h.t.home, ADMIN_LOGIN);
  onDone(() => admin.close());
  await admin.unsafe(`create or replace function test_no_boom() returns trigger language plpgsql as $$ begin if new.answer = 'boom' then raise exception 'refused by the test'; end if; return new; end $$`);
  await admin.unsafe(`create trigger test_no_boom before update on messages for each row execute function test_no_boom()`);
  h.script({ steps: [{ text: "boom" }] });
  const m = h.discord.say(c.place, "111", "one");
  expect(await until(h, async () => (await h.sql`select 1 from turn_records r join messages m on m.id = r.message where m.platform_id = ${m.id} and r.handed`).length > 0)).toBe(true);
  expect(await until(h, () => sessionsOf(h, c.id).length === 1)).toBe(true);
  const pid = sessionsOf(h, c.id)[0]!.pid;
  expect(await until(h, () => !alive(pid), 5)).toBe(true);
  // The store keeps answers again: recovery decides the turn that is over, and the chat goes on.
  await admin.unsafe(`drop trigger test_no_boom on messages`);
  h.script({ steps: [{ text: "fine" }] });
  expect((await ask(h, c.place, "two")).answer).toBe("fine");
}, SLOW);

test("[SL07] an OpenCode conversation made per message goes on, once its chat is kept running, in the folder it was made in", async () => {
  const { h, mara } = await household({ preset: OPENCODE });
  h.script({ steps: [{ conversation: true }] });
  const c = await keptChat(h, mara.id, "Budget", false);
  expect((await ask(h, c.place, "one")).answer).toMatch(/: turn 1$/);
  const first = starts(h).filter((x) => x.cwd.startsWith(join(h.t.work, `${c.id}-`))).at(-1)!;
  const made = first.cwd;
  // The turn's own folder went with it: the session makes it again, under the same name.
  expect(existsSync(made)).toBe(false);
  await h.sql`update chats set kept = true where id = ${c.id}`;
  expect((await ask(h, c.place, "two")).answer).toMatch(/: turn 2$/);
  const kept = starts(h).filter((x) => x.cwd === made && x.pid !== first.pid);
  expect(kept.length).toBe(1);
  expect(kept[0]!.cwd).toBe(made);
}, SLOW);

test("[SL07] an OpenCode conversation whose per-message turn was stopped goes on, once its chat is kept running, in the folder it was made in", async () => {
  const { h, mara } = await household({ preset: OPENCODE });
  const c = await keptChat(h, mara.id, "Budget", false);
  const sleepFile = join(h.t.root, "sleep");
  h.script({ steps: [{ text: "working" }, { sleep: sleepFile }] });
  const m = h.discord.say(c.place, "111", "one");
  expect(await until(h, () => existsSync(sleepFile))).toBe(true);
  await h.sql`update cards set stop_asked = true where not settled`;
  expect(await until(h, async () => (await h.message(m.id))?.outcome === "stopped")).toBe(true);
  // The stopped turn's conversation is the chat's: the cut-off turn's decision took it up.
  expect((await h.sql`select session from chats where id = ${c.id}`)[0].session).toBeTruthy();
  const first = starts(h).filter((x) => x.cwd.startsWith(join(h.t.work, `${c.id}-`))).at(-1)!;
  const made = first.cwd;
  await h.sql`update chats set kept = true where id = ${c.id}`;
  h.script({ steps: [{ conversation: true }] });
  expect((await ask(h, c.place, "two")).answer).toMatch(/: turn 2$/);
  const kept = starts(h).filter((x) => x.cwd === made && x.pid !== first.pid);
  expect(kept.length).toBe(1);
  expect(kept[0]!.cwd).toBe(made);
}, SLOW);

test("[SL06] a chat switched to Per message ends its idle kept-running agent before its first message per message starts", async () => {
  const { h, mara } = await household();
  const c = await keptChat(h, mara.id, "Budget", true);
  // A message answered on its session, which is held until the chat is switched and the next message waits.
  const release = join(h.t.root, "release");
  h.script({ steps: [{ wait: release }] });
  const first = h.discord.say(c.place, "111", "one");
  expect(await until(h, async () => (await h.sql`select 1 from turn_records r join messages m on m.id = r.message where m.platform_id = ${first.id} and r.handed`).length > 0)).toBe(true);
  expect(await until(h, () => sessionsOf(h, c.id).length === 1)).toBe(true);
  const pid = sessionsOf(h, c.id)[0]!.pid;
  await h.sql`update chats set kept = false where id = ${c.id}`;
  const second = h.discord.say(c.place, "111", "two");
  expect(await until(h, async () => !!(await h.message(second.id)))).toBe(true);
  const sleepFile = join(h.t.root, "sleep");
  h.script({ steps: [{ sleep: sleepFile }] });
  writeFileSync(release, JSON.stringify([{ text: "done" }]));
  // The second message runs per message, and while it runs the agent kept running is gone already.
  expect(await until(h, () => existsSync(sleepFile))).toBe(true);
  expect(perMessage(h).length).toBe(1);
  expect(alive(pid)).toBe(false);
  expect((await h.message(first.id)).answer).toBe("done");
}, SLOW);

test("[EN33] the Hub's ordinary stop ends every kept-running agent before it waits for any turn: one in its handshake and one whose command never returns", async () => {
  const { h, mara } = await household({ preset: CODEX });
  const sleepFile = join(h.t.root, "sleep");
  h.script({ steps: [{ text: "working" }, { sleep: sleepFile }] });
  const busy = await keptChat(h, mara.id, "Budget", true);
  h.discord.say(busy.place, "111", "long one");
  expect(await until(h, () => existsSync(sleepFile))).toBe(true);
  const child = Number(await Bun.file(sleepFile).text());
  const answering = sessionsOf(h, busy.id)[0]!.pid;
  h.script({ openHangs: true });
  const opening = await keptChat(h, mara.id, "Trips", true);
  // Its start never ends by itself: the clock moves on without waiting for it.
  expect(await until(h, () => sessionsOf(h, opening.id).length === 1, 60, ["turn", "step"])).toBe(true);
  const hung = sessionsOf(h, opening.id)[0]!.pid;
  onDone(async () => { for (const call of starts(h).filter((c) => c.pid === answering || c.pid === hung)) kill(call.group); });
  const stopped = await Promise.race([h.stop().then(() => "stopped"), Bun.sleep(20_000).then(() => "still waiting")]);
  expect(stopped).toBe("stopped");
  for (const p of [answering, child, hung]) expect(alive(p)).toBe(false);
  // The turn it was answering ended as the Hub's stop ends a turn, never as a person's Stop (CT06).
  expect((await h.sql`select ended, broke, stopped from turn_records where chat = ${busy.id}`)[0]).toEqual({ ended: "cut", broke: "brokeHubStopped", stopped: false });
}, SLOW);

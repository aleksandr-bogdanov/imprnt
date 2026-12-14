import { sessionTurns } from "../engines/test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { actionOf, actionsOf as actionsIn, recorder } from "../engines/record.ts";
import type { Preset } from "../engines/presets.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import { ADMIN_LOGIN } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { testBoard } from "../board/test-board.ts";
import { stopTurns } from "../board/chats.ts";
import { readSettings } from "../settings/settings.ts";
import { betweenTurns } from "./jobs.ts";
import { cutChoices, freshStep, orphans, ownerOf, registerOwner, type CutDeps, type RecordRow } from "./cutoff.ts";
import { closeChat, endJob, startJob, stopAsked } from "./jobs.ts";
import { request, type RequestRow } from "./lifecycle.ts";
import { ask, decide as pressed } from "./questions.ts";
import { openApps, startChats } from "./runtime.ts";
import { snowflakeAt } from "./discord.ts";
import { intake } from "./intake.ts";
import { driven, setting, type ChatHome } from "./test-chats.ts";
import { openCard } from "./cards.ts";
import { bootId } from "../machine.ts";
import { markerGone, TURN_MARKER } from "../engines/process-tree.ts";
import { deleteRead } from "../voice/media.ts";
import { history, nextMessage } from "./turns.ts";
import { chatNamed, FakeHarvester, household, ownTurn, press, questionPost, startLife, tool, until } from "./test-lifecycle.ts";

// Page 206: a cut-off turn, driven through the fake platforms and the fake engine, with the chats stopped and started
// again on the same store, and as the Hub's own program killed while its engine runs on. A process a test signals is
// one it started itself: the fake engine's own process ID, or a sleep it spawned, each checked before it is used.

afterEach(doneAll, 60_000);
const SLOW = 180_000;

const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const OPENCODE: Preset = { engine: "opencode", model: "qwen/qwen3-coder:free", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };

const records = async (h: ChatHome) => await h.sql`select * from turn_records order by id` as any[];
const actionsOf = async (h: ChatHome, message: string) => actionsIn(((await h.sql`select r.events from turn_records r join messages m on m.id = r.message where m.platform_id = ${message} order by r.id desc limit 1`)[0]?.events ?? []));
const cutQuestions = async (h: ChatHome) => await h.sql`select * from questions where kind = 'cut-off' order by id` as any[];
const carryOns = async (h: ChatHome) => (await h.sql`select count(*)::int as n from messages where kind = 'carry-on'`)[0].n as number;
/** The bot's lines and answers in a channel, without its status cards and questions, as a person reads them. */
async function said(h: ChatHome, place: string): Promise<string[]> {
  const asked = new Set((await h.sql`select platform_id from questions where platform_id is not null`).map((r: any) => r.platform_id));
  const posts = (await h.said("discord", place)).filter((t) => !h.discord.messages.some((m) => asked.has(m.id) && m.content === t));
  return posts.map((t) => t.replace(/^-# /gm, ""));
}
/** Everything the engine read on its input at each start, oldest first. */
const prompts = (h: ChatHome) => h.t.engines.calls().flatMap((c) => c.session ? sessionTurns(h.t.engines.dir, c.pid!) : [c.stdin]);

/** A process group this test may signal: a whole number above 1 that is not this process. */
const owned = (pid: unknown): number => { const n = Number(pid); return Number.isInteger(n) && n > 1 && n !== process.pid ? n : 0; };
const endGroup = (pid: number) => { if (owned(pid)) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } };
const running = (pid: number) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

/** A launch gate as the Hub starts one: Bun in a group of its own, carrying its launch's marker, which ps shows. */
async function gateSleeper(): Promise<{ pid: number; marker: string }> {
  const marker = crypto.randomUUID();
  const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 60000)"], { env: { [TURN_MARKER]: marker }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
  const pid = owned(child.pid);
  onDone(async () => endGroup(pid));
  for (let i = 0; i < 500 && markerGone(marker); i++) await Bun.sleep(10);
  expect(markerGone(marker)).toBe(false);
  return { pid, marker };
}

/** A sleep in a group of its own, started by this test, ended at teardown whatever happens. */
function sleeper(): number {
  const child = Bun.spawn(["/bin/sleep", "600"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
  const pid = owned(child.pid);
  onDone(async () => endGroup(pid));
  expect(pid).toBeGreaterThan(1);
  return pid;
}

/** The chats stop, ending each turn through its driver, as a machine that restarts, and start again on the same store. */
async function restart(h: ChatHome): Promise<void> {
  await h.stop({ endTurns: true });
  await startLife(h);
}

/** A restart as `restart`, whose first second does not wait for the turn it starts: that turn runs until a test cuts it. */
async function restartBeside(h: ChatHome): Promise<void> {
  await h.stop({ endTurns: true });
  await h.start();
  for (let i = 0; i < 500 && !h.discord.gateway.some((g) => g.identified); i++) await Bun.sleep(10);
  await h.run(1, ["turn"]);
}

/**
 * The Hub's own chats program, as its service runs it, and the first fake engine it starts: both process IDs checked,
 * the engine's group ended at teardown, registered before any wait for it.
 */
async function hubProgram(h: ChatHome): Promise<{ engine(): Promise<number>; kill(): Promise<void> }> {
  let engine = 0;
  onDone(async () => endGroup(engine));
  expect(await h.t.services.start("chats")).toBe("started");
  const hub = owned(readFileSync(join(h.t.home.services, "chats.pid"), "utf8").trim());
  expect(hub).toBeGreaterThan(1);
  return {
    async engine() {
      for (let i = 0; i < 1500 && !engine; i++) { engine = owned(h.t.engines.calls()[0]?.group); if (!engine) await Bun.sleep(20); }
      expect(engine).toBeGreaterThan(1);
      return engine;
    },
    async kill() {
      process.kill(hub, "SIGKILL");
      for (let i = 0; i < 200; i++) { try { process.kill(hub, 0); await Bun.sleep(10); } catch { break; } }
      rmSync(join(h.t.home.services, "chats.pid"), { force: true });
      // The Hub starts again later, its clock past every time its program wrote.
      h.t.clock.advance(Date.now() - h.t.clock.now().getTime() + 60_000);
    },
  };
}

/** The store refuses a row of one kind into a table until the returned function lets it again: a store that fails part way. */
async function refuse(h: ChatHome, table: "posts" | "questions", kind: string): Promise<() => Promise<void>> {
  // Made by the database's owner, on the test's own cluster.
  const admin = connect(h.t.home, ADMIN_LOGIN);
  onDone(() => admin.close());
  await admin.unsafe(`create or replace function test_refuse_${table}() returns trigger language plpgsql as $$ begin if new.kind = '${kind}' then raise exception 'refused by the test'; end if; return new; end $$`);
  await admin.unsafe(`create trigger test_refuse before insert on ${table} for each row execute function test_refuse_${table}()`);
  return async () => { await admin.unsafe(`drop trigger test_refuse on ${table}`); };
}

/** Deps for the recovery run directly, as a runtime runs it, on a boot the test names. */
const cutDeps = (h: ChatHome, boot: string): CutDeps => ({ sql: h.sql, clock: h.t.clock, machine: h.t.machine, apps: {}, settingsFile: h.t.home.settings, boot: async () => boot, work: h.t.work });

/** A message a turn took, its job running, and the turn's record as the given fields leave it. */
async function turnOf(h: ChatHome, chat: number, person: number, text: string, record: { boot: string; pid: number | null; events: object[] }): Promise<{ message: number; job: number; record: number }> {
  const at = h.t.clock.now();
  const [m] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, taken) values (${chat}, ${`m-${crypto.randomUUID()}`}, ${person}, 'person', ${text}, ${at}, ${at}, true) returning id`;
  const [j] = await h.sql`insert into jobs (chat, kind, label, machine, started_at) values (${chat}, 'turn', 'its reply', ${h.t.machine}, ${at}) returning id`;
  const preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" };
  const [rec] = await h.sql`insert into turn_records (owner, message, chat, job, machine, started_at, preset, preset_id, model, handed, boot, pid, events)
                            values ('message', ${m.id}, ${chat}, ${j.id}, ${h.t.machine}, ${at}, ${JSON.stringify(preset)}::text::jsonb, 'claude-code/opus', 'opus', true,
                                    ${record.boot}, ${record.pid}, ${JSON.stringify(record.events)}::text::jsonb) returning id`;
  return { message: Number(m.id), job: Number(j.id), record: Number(rec.id) };
}


test("[CT01][SE04] recovery delivers recorded answer links unchanged while removing credentials", async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const t = await turnOf(h, chat.id, mara.id, "Read this", { boot: "boot-A", pid: null, events: [] });
  const answer = 'Read https://example.com/guide for details. Reference 123e4567-e89b-12d3-a456-426614174000. password="invented private phrase" Link: https://example.com/?access_token=invented-private-url End.';
  await recorder(h.sql, t.record, async () => "boot-A")!.events([{ kind: "model", model: "opus" }, { kind: "text", text: answer }, { kind: "end", ok: true }]);
  await orphans(cutDeps(h, "boot-B"));
  expect((await h.sql`select answer from messages where id = ${t.message}`)[0].answer).toBe('Read https://example.com/guide for details. Reference 123e4567-e89b-12d3-a456-426614174000. password="" Link:  End.');
  expect(JSON.stringify(await h.sql`select events from turn_records`)).not.toContain("invented private phrase");
  expect(JSON.stringify(await h.sql`select events from turn_records`)).not.toContain("invented-private-url");
  expect(h.t.engines.calls()).toHaveLength(0);
}, SLOW);

test("[CT04][CT03][CT08][MS11] a chat asked to read a few files, its machine restarted half way: after the restart the chat says it was cut off and carries on by itself, a new message in the original's place, the original never goes to the engine again, and its history counts the carry-on's answer as the original's", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ tool: "Read", input: { file_path: "notes/budget.md" } }, { tool: "Grep", input: { pattern: "rent" } }]);
  const m = h.discord.say(recipes.place, "111", "Read my budget notes");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 2)).toBe(true);
  // A later message, taken in while the turn runs: it waits behind the turn.
  const later = h.discord.say(recipes.place, "111", "And then the rent?");
  expect(await until(h, async () => !!(await h.message(later.id)))).toBe(true);
  h.script({ steps: [{ text: "Read them." }] });
  await restart(h);
  expect(await until(h, async () => (await h.message(later.id))?.delivered_at != null)).toBe(true);
  expect((await said(h, recipes.place))).toEqual([
    "Claude Code was cut off (the Hub or the machine stopped while it worked) after only reading and talking, so it carries on by itself.",
    "Read them.", "Read them.",
  ]);
  const p = prompts(h);
  expect(p.length).toBe(3);
  // The carry-on holds the original inside the Hub's words, and comes before the later message (CT08).
  expect(p[1]).toContain("This message was cut off before it was answered (the Hub or the machine stopped while it worked). Check the current state before you repeat anything you may already have done. The message was:\nRead my budget notes");
  expect(p[1]).not.toContain("And then the rent?");
  expect(p[2]).toContain("And then the rent?");
  // The original was given to the engine once, and is cut off for good (CT03).
  const original = await h.message(m.id);
  expect(original.outcome).toBe("cut");
  expect((await records(h)).filter((r) => Number(r.message) === Number(original.id)).length).toBe(1);
  expect((await h.sql`select kind, carried from messages where carry_of = ${original.id}`).map((r: any) => [r.kind, r.carried])).toEqual([["carry-on", 1]]);
  // A fresh conversation reads the original with the carry-on's answer, and not the carry-on's own words (MS11).
  await h.sql`update chats set session = null, session_preset = null where id = ${recipes.id}`;
  h.script({ steps: [{ text: "Fresh." }] });
  const fresh = h.discord.say(recipes.place, "111", "Where were we?");
  expect(await until(h, async () => (await h.message(fresh.id))?.delivered_at != null)).toBe(true);
  const read = prompts(h).at(-1)!;
  expect(read).toMatch(/Read my budget notes\n.*Read them\./);
  expect(read).not.toContain("was cut off");
}, SLOW);

test("[CT09][CT11] a chat asked to write a file, its Hub restarted half way, asks with Carry on and Leave it, naming what broke and the last action in plain words, its card says the turn stopped even with Reaction only; Carry on carries it on once", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set while_working = 'reaction' where id = ${recipes.id}`;
  driven(h, [{ tool: "Read", input: { file_path: "menu.md" } }, { tool: "Write", input: { file_path: "plan.md", content: "Soup" } }]);
  const m = h.discord.say(recipes.place, "111", "Write the plan");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 2)).toBe(true);
  h.script({ steps: [{ text: "Plan written." }] });
  await restart(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  const q = (await cutQuestions(h))[0];
  const shown = questionPost(h, q.platform_id);
  expect(shown.text).toBe("Claude Code stopped part way: the Hub or the machine stopped while it worked. 2 tool actions were started before it stopped, the last of them a step that may change something: plan.md. Whether each finished is unknown, and none of it was undone. It may have changed files or sent something, so it asks before it carries on.");
  expect(shown.buttons.map((b) => b.label)).toEqual(["Carry on", "Leave it"]);
  // The message's card: PC's "Turn stopped" line with what broke, though the chat shows no card while it works.
  expect(await until(h, async () => !!(await h.card(m.id)))).toBe(true);
  expect((await h.card(m.id))!.text).toContain("Interrupted, your message is held.");
  expect((await h.card(m.id))!.text).toContain("It was cut off: the Hub or the machine stopped while it worked. Nothing runs again until you decide: see the recovery notice.");
  // Nothing runs until a press.
  await h.run(10);
  expect(prompts(h).length).toBe(1);
  await press(h, "cut-off", "Carry on");
  expect(await until(h, async () => (await h.sql`select 1 from messages where kind = 'carry-on' and delivered_at is not null`).length > 0)).toBe(true);
  expect((await said(h, recipes.place))).toEqual(["recorded: Claude Code carries on with \"Write the plan\".", "Plan written."]);
  // Once: the question is decided and its buttons are gone, and one carry-on ran.
  await h.run(5);
  expect(questionPost(h, q.platform_id).buttons).toEqual([]);
  expect(prompts(h).length).toBe(2);
  expect(prompts(h)[1]).toContain("The message was:\nWrite the plan");
  expect(await carryOns(h)).toBe(1);
}, SLOW);

test("[CT12][CT16] the question waits with no time limit while new messages run beside it; Leave it runs nothing again and the chat takes new messages", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ tool: "Bash", input: { command: "rm -rf old" } }]);
  const m = h.discord.say(recipes.place, "111", "Clean up the old folder");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  h.script({ steps: [{ text: "Hello again." }] });
  await restart(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  // A new message runs beside the open question.
  const beside = h.discord.say(recipes.place, "111", "Hello?");
  expect(await until(h, async () => (await h.message(beside.id))?.delivered_at != null)).toBe(true);
  // Two days on, the question still waits with its buttons.
  h.t.clock.advance(48 * 3_600_000);
  await h.run(2);
  const q = (await cutQuestions(h))[0];
  expect(q.state).toBe("open");
  expect(questionPost(h, q.platform_id).buttons.map((b) => b.label)).toEqual(["Carry on", "Leave it"]);
  await press(h, "cut-off", "Leave it");
  expect(await until(h, async () => (await said(h, recipes.place)).includes("recorded: \"Clean up the old folder\" is left as it is, and Claude Code takes new messages."))).toBe(true);
  const after = h.discord.say(recipes.place, "111", "Anything new?");
  expect(await until(h, async () => (await h.message(after.id))?.delivered_at != null)).toBe(true);
  await h.run(5);
  // Nothing of the cut-off turn ran again: two starts for the two new messages, and no carry-on.
  expect(prompts(h).length).toBe(3);
  expect(prompts(h).some((p) => p.includes("was cut off"))).toBe(false);
  expect(await carryOns(h)).toBe(0);
}, SLOW);

test("[CT04][CT06] a turn that only read, stopped on request, does not carry on by itself: the chat asks and nothing runs until a press or a new message; one cut off by its chat's archive asks too", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ tool: "Read", input: { file_path: "a.md" } }, { tool: "Glob", input: { pattern: "*.md" } }]);
  const m = h.discord.say(recipes.place, "111", "Read a few files");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 2)).toBe(true);
  expect(await until(h, async () => !!(await h.card(m.id))?.buttons.length)).toBe(true);
  const card = (await h.card(m.id))!;
  await h.discord.press(card.id, "111", card.buttons[0]!.id);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  expect(questionPost(h, (await cutQuestions(h))[0].platform_id).text).toBe("Claude Code was stopped part way, on request. 2 tool actions were started before it stopped, the last of them a search for *.md. Whether each finished is unknown, and none of it was undone.");
  await h.run(10);
  expect(prompts(h).length).toBe(1);
  expect(await carryOns(h)).toBe(0);
  // A new message runs; the cut-off turn still does not.
  h.script({ steps: [{ text: "Here." }] });
  const n = h.discord.say(recipes.place, "111", "Still there?");
  expect(await until(h, async () => (await h.message(n.id))?.delivered_at != null)).toBe(true);
  expect(prompts(h).length).toBe(2);
  // A turn that only read, cut off as its chat is archived, asks as well (CT06).
  const plans = await h.chat(mara.id, "discord", "Plans");
  driven(h, [{ tool: "Read", input: { file_path: "b.md" } }]);
  const p = h.discord.say(plans.place, "111", "Read the plans");
  expect(await until(h, async () => (await actionsOf(h, p.id)).length === 1)).toBe(true);
  await request(h.sql, { chat: plans.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await cutQuestions(h)).some((q) => Number(q.chat) === Number(plans.id) && q.platform_id))).toBe(true);
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${plans.id}`)[0].state === "archived")).toBe(true);
  expect(await carryOns(h)).toBe(0);
}, SLOW);

test("[CT05][CT09] a turn carries on by itself at most once in a row: cut off again while carrying on, the chat asks, and the original message's card, updated again, says the turn stopped, with Reaction only too", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set while_working = 'reaction' where id = ${recipes.id}`;
  driven(h, [{ tool: "Read", input: { file_path: "a.md" } }]);
  const m = h.discord.say(recipes.place, "111", "Read it");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  // The carry-on reads too, and is cut off as well, by a restart: its record is complete.
  driven(h, [{ tool: "Read", input: { file_path: "b.md" } }]);
  await restartBeside(h);
  let carry: any;
  expect(await until(h, async () => !!(carry = (await h.sql`select * from messages where kind = 'carry-on'`)[0]) && (await actionsOf(h, carry.platform_id)).length === 1)).toBe(true);
  h.script({ steps: [{ text: "Done." }] });
  await restart(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  expect((await records(h)).find((r) => Number(r.message) === Number(carry.id)).complete).toBe(true);
  await h.run(5);
  expect(await carryOns(h)).toBe(1);
  expect((await said(h, recipes.place)).filter((l) => l.includes("carries on by itself")).length).toBe(1);
  expect(prompts(h).length).toBe(2);
  // The carry-on has no card of its own: the person's message's card says the turn stopped, and why (CT09).
  expect(await until(h, async () => !!(await h.card(m.id)))).toBe(true);
  expect((await h.card(m.id))!.text).toContain("Interrupted, your message is held.");
  expect((await h.card(m.id))!.text).toContain("It was cut off: the Hub or the machine stopped while it worked.");
}, SLOW);

test("[CT01] an answer the engine gave before the cut is delivered, and the model is not asked again", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The engine writes its answer, then is cut off before it exits.
  h.script({ steps: [{ tool: "Bash", input: { command: "make" } }, { text: "The answer is 42." }], lingers: true });
  const m = h.discord.say(recipes.place, "111", "What is the answer?");
  expect(await until(h, async () => ((await records(h))[0]?.events ?? []).some((e: any) => e.kind === "end"))).toBe(true);
  await restart(h);
  expect(await until(h, async () => (await h.message(m.id))?.delivered_at != null)).toBe(true);
  await h.run(5);
  expect((await said(h, recipes.place))).toEqual(["The answer is 42."]);
  expect(prompts(h).length).toBe(1);
  expect(await cutQuestions(h)).toEqual([]);
}, SLOW);

test("[CT01][CT17][EN28] an answer written down before a restart is delivered through the one settlement before anything is asked, while the engine that may still run holds the chat apart; an answer of another model is refused", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const engine = sleeper();
  const d = cutDeps(h, "boot-B");
  // OpenCode's way: two parts of one message, a second message, then the rest of the first one's part.
  const events = [{ kind: "model", model: "opus" }, { kind: "session", id: "ses_1" }, { kind: "text", text: "Looking.", message: "msg_a" }, { kind: "tool", name: "read", input: { filePath: "budget.md" } },
    { kind: "text", text: "The budget is 40.", message: "msg_b" }, { kind: "text", text: " Done looking.", message: "msg_a", ordinal: 0 }, { kind: "end", ok: true }];
  const one = await turnOf(h, recipes.id, mara.id, "What is the budget?", { boot: "boot-B", pid: engine, events });
  const other = await turnOf(h, plans.id, mara.id, "Plan it", { boot: "boot-B", pid: engine, events: [{ kind: "model", model: "claude-sonnet-4-5" }, { kind: "text", text: "Planned." }, { kind: "end", ok: true, text: "Planned." }] });
  await orphans(d);
  // Delivered as the driver assembles it, the newest message whole, and nothing asked.
  expect((await h.sql`select answer, outcome from messages where id = ${one.message}`)[0]).toEqual({ answer: "The budget is 40.", outcome: null });
  expect((await h.sql`select text from posts where message = ${one.message} and kind = 'answer'`).map((r: any) => r.text)).toEqual(["The budget is 40."]);
  expect(await cutQuestions(h)).toEqual([]);
  expect((await h.sql`select session from chats where id = ${recipes.id}`)[0].session).toBe("ses_1");
  // Another model's answer goes through the same check as any answer: refused, never posted (EN28).
  expect((await h.sql`select answer, outcome from messages where id = ${other.message}`)[0]).toEqual({ answer: null, outcome: "other-model" });
  // Its engine may still run: the record keeps its end unknown, so the chat takes no next message.
  const rec = (await h.sql`select decided, ended, shown from turn_records where id = ${one.record}`)[0];
  expect(rec).toEqual({ decided: "answered", ended: null, shown: "alive" });
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${recipes.id}, 'next-1', ${mara.id}, 'person', 'And next?', ${h.t.clock.now()})`;
  const loop = { sql: h.sql, clock: h.t.clock, machine: h.t.machine, log: h.t.log, apps: {}, turn: null as any };
  expect(await nextMessage(loop, (await h.sql`select * from chats where id = ${recipes.id}`)[0], 0)).toBeNull();
  endGroup(engine);
  for (let i = 0; i < 100 && running(engine); i++) await Bun.sleep(10);
  h.t.clock.advance(5000);
  await orphans(d);
  expect((await h.sql`select ended from turn_records where id = ${one.record}`)[0].ended).toBe("cut");
  expect((await nextMessage(loop, (await h.sql`select * from chats where id = ${recipes.id}`)[0], 0))?.message.text).toBe("And next?");
  expect(await cutQuestions(h)).toEqual([]);
}, SLOW);

for (const engine of ["claude", "opencode"] as const) test(`[CT02] a ${engine} message whose engine never started, so never got it, is sent again after Send again after, 30 s, keeping its place; nothing is cut off`, async () => {
  const { h, mara } = await household(engine === "opencode" ? { preset: OPENCODE } : {});
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The engine's program cannot start: the system finds no interpreter for it.
  const program = Bun.which(engine, { PATH: h.t.programs.path })!;
  const fake = readFileSync(program, "utf8");
  writeFileSync(program, "#!/nonexistent/interpreter\n");
  const m = h.discord.say(recipes.place, "111", "Hello?");
  expect(await until(h, async () => (await records(h))[0]?.ended === "never")).toBe(true);
  expect((await records(h))[0].handed).toBe(false);
  const first = h.t.clock.now().getTime();
  writeFileSync(program, fake);
  h.script({ steps: [{ text: "Hi." }] });
  const later = h.discord.say(recipes.place, "111", "Anyone?");
  for (let i = 0; i < 25; i++) await h.run(1);
  // Not before the 30 s, and the later message waits behind it.
  expect(prompts(h).length).toBe(0);
  expect((await h.message(m.id)).outcome).toBeNull();
  expect((await h.message(later.id)).acked_at).toBeNull();
  expect(await until(h, async () => (await h.message(later.id))?.delivered_at != null)).toBe(true);
  expect(h.t.clock.now().getTime() - first).toBeGreaterThanOrEqual(30_000);
  expect(prompts(h).length).toBe(2);
  expect(prompts(h)[0]).toContain("Hello?");
  expect(prompts(h)[0]).not.toContain("was cut off");
  expect((await said(h, recipes.place))).toEqual(["Hi.", "Hi."]);
  expect(await cutQuestions(h)).toEqual([]);
}, SLOW);

test("[CT02][CT03] a start whose handing over could not be written is never started: the engine gets nothing, and the message goes again after Send again after", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The store refuses to write that the input is handed over.
  const admin = connect(h.t.home, ADMIN_LOGIN);
  onDone(() => admin.close());
  await admin.unsafe(`create or replace function test_refuse_handed() returns trigger language plpgsql as $$ begin if new.handed and not old.handed then raise exception 'refused by the test'; end if; return new; end $$`);
  await admin.unsafe(`create trigger test_refuse_handed before update on turn_records for each row execute function test_refuse_handed()`);
  h.script({ steps: [{ text: "Hi." }] });
  const m = h.discord.say(recipes.place, "111", "Hello?");
  expect(await until(h, async () => (await records(h))[0]?.ended === "never")).toBe(true);
  expect(h.t.engines.calls().length).toBe(0);
  await admin.unsafe(`drop trigger test_refuse_handed on turn_records`);
  expect(await until(h, async () => (await h.message(m.id))?.delivered_at != null)).toBe(true);
  expect(prompts(h).length).toBe(1);
  expect(prompts(h)[0]).toContain("Hello?");
  expect(await cutQuestions(h)).toEqual([]);
}, SLOW);

test("[CT03][CT17] a turn handed to its engine with no process ID written is never sent again: under this boot it may still run and holds its chat; under another boot it was cut off, and the chat asks", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const here = await turnOf(h, recipes.id, mara.id, "Write it", { boot: "boot-B", pid: null, events: [] });
  const before = await turnOf(h, plans.id, mara.id, "Write that", { boot: "boot-A", pid: null, events: [] });
  await orphans(cutDeps(h, "boot-B"));
  const asked = async (rec: number) => (await h.sql`select q.subject->>'mode' as mode from questions q join turn_records r on r.question = q.id where r.id = ${rec}`)[0]?.mode;
  expect((await h.sql`select ended, shown from turn_records where id = ${here.record}`)[0]).toEqual({ ended: null, shown: "alive" });
  expect(await asked(here.record)).toBe("may-run");
  expect((await h.sql`select ended from turn_records where id = ${before.record}`)[0].ended).toBe("cut");
  expect(await asked(before.record)).toBe("ask");
  // Neither message goes to the engine again.
  expect((await h.sql`select taken from messages where id in ${h.sql([here.message, before.message])}`).map((r: any) => r.taken)).toEqual([true, true]);
  expect((await h.sql`select count(*)::int as n from turn_records where send_after is not null`)[0].n).toBe(0);
}, SLOW);

test("[CT02][CT03] an engine that read the message and ended saying nothing may have got it: the message is never sent again, the chat asks", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // The fake reads its input, keeps it in its conversation, and exits having written nothing.
  h.script({ steps: [{ silent: true }] });
  const m = h.discord.say(recipes.place, "111", "Hello?");
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  expect(questionPost(h, (await cutQuestions(h))[0].platform_id).text).toBe("Claude Code stopped part way: the engine stopped unexpectedly. No tool action was observed before it stopped. That does not prove it changed nothing. It may have changed files or sent something, so it asks before it carries on.");
  h.script({ steps: [{ text: "Hi." }] });
  for (let i = 0; i < 40; i++) await h.run(1);
  expect(prompts(h).length).toBe(1);
  expect((await h.message(m.id)).outcome).toBe("cut");
  expect(await carryOns(h)).toBe(0);
}, SLOW);

test("[CT18][CT13] an engine that no longer has its conversation is never handed the message: the chat says why once and new messages wait; Start fresh waits for a running retry, drops the conversation, makes the old questions stale, and new messages run fresh", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ tool: "Write", input: { file_path: "plan.md" } }]);
  const m = h.discord.say(recipes.place, "111", "Write the plan");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  await restart(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  const old = (await cutQuestions(h))[0];
  // The engine loses the conversation the turn ran in: its transcript leaves its home.
  const session = (await h.sql`select session from chats where id = ${recipes.id}`)[0].session;
  expect(session).toBeTruthy();
  const projects = join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "projects");
  const transcript = readdirSync(projects).map((p) => join(projects, p, `${session}.jsonl`)).find(existsSync)!;
  rmSync(transcript);
  const starts = prompts(h).length;
  const n = h.discord.say(recipes.place, "111", "What now?");
  expect(await until(h, async () => (await cutQuestions(h)).length === 2 && (await cutQuestions(h))[1].platform_id != null)).toBe(true);
  const q = (await cutQuestions(h))[1];
  const shown = questionPost(h, q.platform_id);
  expect(shown.text).toBe("Claude Code cannot pick this conversation up yet: its engine does not find the conversation it had. Until it can, neither a new message nor the cut-off work starts. It is tried again every 30 s. Or press Start fresh: Claude Code drops its memory of this conversation, and the cut-off work is not continued.");
  expect(shown.buttons.map((b) => b.label)).toEqual(["Carry on", "Leave it", "Start fresh"]);
  // Nothing was handed to the engine, and the message waits; it is looked up again after 30 s, and said once.
  for (let i = 0; i < 35; i++) await h.run(1);
  expect((await h.message(n.id)).acked_at).toBeNull();
  expect(prompts(h).length).toBe(starts);
  expect((await cutQuestions(h)).length).toBe(2);
  // The conversation is back; the message is tried again and runs, and Start fresh is pressed while it does.
  writeFileSync(transcript, "");
  const release = driven(h, [{ text: "Working on it." }]);
  expect(await until(h, () => prompts(h).length === starts + 1, 40)).toBe(true);
  await press(h, "cut-off", "Start fresh");
  await h.run(5, ["turn"]);
  expect((await h.sql`select session from chats where id = ${recipes.id}`)[0].session).toBe(session);
  const later = h.discord.say(recipes.place, "111", "And later?");
  await h.run(3, ["turn"]);
  expect((await h.message(later.id))?.acked_at ?? null).toBeNull();
  h.script({ steps: [{ text: "Fresh start." }] });
  release([]);
  expect(await until(h, async () => (await h.message(later.id))?.delivered_at != null)).toBe(true);
  expect((await said(h, recipes.place))).toContain("recorded: Claude Code starts fresh. New messages run; \"What now?\" is not continued and nothing was undone.");
  const last = h.t.engines.calls().at(-1)!;
  expect(last.args).not.toContain("--resume");
  expect(last.stdin).toContain("And later?");
  expect(last.stdin).not.toContain("was cut off");
  // Every question of the old conversation is stale: none keeps a button.
  expect((await cutQuestions(h)).find((x) => x.id === old.id).state).toBe("stale");
  expect(await until(h, () => questionPost(h, old.platform_id).buttons.length === 0)).toBe(true);
  expect(await carryOns(h)).toBe(0);
}, SLOW);

test("[CT18] OpenCode, which makes a missing session anew, is asked first whether it has the conversation: one it lost is never gone on with in an empty one", async () => {
  const { h, mara } = await household({ preset: OPENCODE });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ conversation: true }] });
  const first = h.discord.say(recipes.place, "111", "Hello");
  expect(await until(h, async () => (await h.message(first.id))?.delivered_at != null)).toBe(true);
  const session = (await h.sql`select session from chats where id = ${recipes.id}`)[0].session;
  expect(session).toMatch(/^ses_/);
  // Its database loses the conversation.
  rmSync(join(h.t.engines.dir, "sessions", "opencode", `${session}.json`));
  const n = h.discord.say(recipes.place, "111", "Still with me?");
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  expect(questionPost(h, (await cutQuestions(h))[0].platform_id).text).toStartWith("OpenCode cannot pick this conversation up yet");
  expect(prompts(h).length).toBe(1);
  expect((await h.message(n.id)).acked_at).toBeNull();
}, SLOW);

test("[CT17][CT11] the Hub killed while its engine runs on: on start the chat asks, nothing else of it starts until the engine is shown over, looked at again every 5 s, and Carry on waits for that, then resumes the conversation the cut turn ran in", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const pidFile = join(h.t.root, "sleep.pid");
  h.script({ steps: [{ tool: "Write", input: { file_path: "plan.md" } }, { sleep: pidFile }] });
  const hub = await hubProgram(h);
  h.discord.say(recipes.place, "111", "Write the plan");
  const engine = await hub.engine();
  for (let i = 0; i < 1500 && !existsSync(pidFile); i++) await Bun.sleep(20);
  // The session the engine named is in the record before the turn has any answer.
  let rec: any;
  for (let i = 0; i < 500 && !((rec = (await records(h))[0])?.session && actionsIn(rec.events).length); i++) await Bun.sleep(20);
  const session = rec.session;
  expect(session).toBeTruthy();
  await hub.kill();
  h.script({ steps: [{ text: "Plan written." }] });
  await startLife(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  const q = (await cutQuestions(h))[0];
  expect(questionPost(h, q.platform_id).text).toBe("Claude Code stopped part way: the Hub restarted, and it is not known whether it is still running, so nothing else of it starts. 1 tool action was started before it stopped: a step that may change something: plan.md. Whether it finished is unknown, and none of it was undone. Carry on waits until it is shown over.");
  // Nothing else of the chat starts, Carry on waits too, and the turn's job is still running.
  const n = h.discord.say(recipes.place, "111", "Anything else?");
  await press(h, "cut-off", "Carry on");
  await h.run(10);
  expect((await h.message(n.id)).acked_at).toBeNull();
  expect(prompts(h).length).toBe(1);
  expect((await h.sql`select stopped_at from jobs where id = ${rec.job}`)[0].stopped_at).toBeNull();
  // The engine ends: the next look, within 5 s, shows it over, its job ends, and the chat goes on.
  endGroup(engine);
  for (let i = 0; i < 5; i++) await h.run(1);
  expect(await until(h, async () => (await h.message(n.id))?.delivered_at != null, 30)).toBe(true);
  const over = (await records(h))[0];
  expect([over.ended, over.complete]).toEqual(["cut", false]);
  expect((await h.sql`select stopped_at from jobs where id = ${rec.job}`)[0].stopped_at).not.toBeNull();
  const calls = h.t.engines.calls();
  expect(calls.length).toBe(3);
  expect(calls[1]!.stdin).toContain("The message was:\nWrite the plan");
  // The carry-on goes on in the conversation the cut turn ran in, though the Hub died before it settled (CT11).
  expect(calls[1]!.args.slice(calls[1]!.args.indexOf("--resume"), calls[1]!.args.indexOf("--resume") + 2)).toEqual(["--resume", session]);
  expect((await said(h, recipes.place)).some((l) => l.includes("carries on by itself"))).toBe(false);
}, SLOW);

test("[CT09] a turn of only reads whose Hub and engine were both killed has no complete record: after a restart the chat asks", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const pidFile = join(h.t.root, "sleep.pid");
  h.script({ steps: [{ tool: "Read", input: { file_path: "a.md" } }, { sleep: pidFile }] });
  const hub = await hubProgram(h);
  h.discord.say(recipes.place, "111", "Read a.md");
  const engine = await hub.engine();
  for (let i = 0; i < 1500 && !existsSync(pidFile); i++) await Bun.sleep(20);
  for (let i = 0; i < 500 && !actionsIn((await records(h))[0]?.events ?? []).length; i++) await Bun.sleep(20);
  // The record names the turn's own folder, in the program's work folder, so a recovery can remove it.
  const folder = (await records(h))[0].folder;
  expect(folder).toBeTruthy();
  expect(existsSync(join(h.t.root, "imprnt-hub-turns", folder))).toBe(true);
  await hub.kill();
  endGroup(engine);
  for (let i = 0; i < 100 && running(engine); i++) await Bun.sleep(10);
  h.script({ steps: [{ text: "Read again." }] });
  await startLife(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  expect(questionPost(h, (await cutQuestions(h))[0].platform_id).text).toBe("Claude Code stopped part way: the Hub restarted. 1 tool action was started before it stopped: a read of a.md. Whether it finished is unknown, and none of it was undone. It may have changed files or sent something, so it asks before it carries on.");
  await h.run(5);
  expect(await carryOns(h)).toBe(0);
  expect(prompts(h).length).toBe(1);
}, SLOW);

test("[CT17] whether an engine may still run is judged by the machine's boot: a group recorded under another boot is gone, one under this boot that runs holds its turn's job, so an archive waits, until it is shown gone", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const engine = sleeper();
  const d = cutDeps(h, "boot-B");
  const before = await turnOf(h, recipes.id, mara.id, "Write it", { boot: "boot-A", pid: engine, events: [{ kind: "tool", name: "Write", input: { file_path: "a.md" } }] });
  const now = await turnOf(h, plans.id, mara.id, "Write that", { boot: "boot-B", pid: engine, events: [{ kind: "tool", name: "Write", input: { file_path: "b.md" } }] });
  await orphans(d);
  // Under another boot its process group is gone, whatever runs under that number now: the machine stopped it.
  expect((await h.sql`select ended, broke from turn_records where id = ${before.record}`)[0]).toEqual({ ended: "cut", broke: "brokeHubStopped" });
  expect((await h.sql`select stopped_at from jobs where id = ${before.job}`)[0].stopped_at).not.toBeNull();
  // Under this boot and running, its end is not known: its job holds, a stop asked of it waits, and so does the archive.
  expect((await h.sql`select ended, shown from turn_records where id = ${now.record}`)[0]).toEqual({ ended: null, shown: "alive" });
  // The hold is at the one gate every job of a chat is admitted through: no job of any kind starts for the held chat,
  // and the chat whose engine is shown gone admits one.
  const job = (chat: number) => ({ chat, kind: "file", label: "a file", machine: h.t.machine, at: h.t.clock.now() });
  expect(await startJob(h.sql, job(plans.id), () => {})).toBeNull();
  const admitted = await startJob(h.sql, job(recipes.id), () => {});
  expect(admitted).not.toBeNull();
  await endJob(h.sql, admitted!, h.t.clock.now());
  await closeChat(h.sql, plans.id, "archiving");
  await stopAsked(h.sql, h.t.machine, () => h.t.clock.now(), async () => {}, (w) => void w);
  await Bun.sleep(50);
  expect((await h.sql`select stopped_at from jobs where id = ${now.job}`)[0].stopped_at).toBeNull();
  endGroup(engine);
  for (let i = 0; i < 100 && running(engine); i++) await Bun.sleep(10);
  // Looked at again only after Look again every.
  await orphans(d);
  expect((await h.sql`select ended from turn_records where id = ${now.record}`)[0].ended).toBeNull();
  h.t.clock.advance(5000);
  await orphans(d);
  expect((await h.sql`select ended from turn_records where id = ${now.record}`)[0].ended).toBe("cut");
  expect((await h.sql`select stopped_at from jobs where id = ${now.job}`)[0].stopped_at).not.toBeNull();
}, SLOW);

/** A machine running its chats' turns that can be switched off for good: its steps stop, and the turn it runs never ends. */
async function sleepyMachine(h: ChatHome, machine: string): Promise<{ off(): void }> {
  let off = false;
  const clock: Clock = { now: () => h.t.clock.now(), every: (ms, fn) => h.t.clock.every(ms, () => { if (!off) fn(); }) };
  const chats = startChats({
    home: h.t.home, sql: h.sql, clock, machine, log: h.t.log, apps: await openApps(h.t.home, h.sql), parts: { read: false, turns: true, post: false },
    turn: { home: h.t.home, programs: h.t.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: h.t.work },
  });
  onDone(() => chats.stop({ endTurns: true }));
  return { off: () => { off = true; } };
}

test("[CT23] a machine switched off for good mid-turn and retired as gone: an answer written there is delivered, its other turns count as over, each person gets one line naming their chats, once, the chats are archived with their history without their agent, one still being made too, and a reopen answers on the main machine from its history", async () => {
  const { h, mara } = await household();
  const attic = await sleepyMachine(h, "attic");
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const notes = await h.chat(mara.id, "discord", "Notes");
  await h.sql`update chats set machine = 'attic' where id in ${h.sql([recipes.id, plans.id, notes.id])}`;
  h.script({ steps: [{ text: "Soup tonight." }] });
  const first = h.discord.say(recipes.place, "111", "What is for dinner?");
  expect(await until(h, async () => (await h.message(first.id))?.delivered_at != null)).toBe(true);
  driven(h, [{ tool: "Write", input: { file_path: "menu.md" } }]);
  const m = h.discord.say(recipes.place, "111", "Write the menu");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  // A turn there wrote its answer and its engine has not exited.
  h.script({ steps: [{ text: "Plans made." }], lingers: true });
  const p = h.discord.say(plans.place, "111", "Make the plans");
  expect(await until(h, async () => ((await h.sql`select r.events from turn_records r join messages m on m.id = r.message where m.platform_id = ${p.id}`)[0]?.events ?? []).some((e: any) => e.kind === "end"))).toBe(true);
  // A chat still being made there, its agent step still to do.
  await h.sql`update chats set state = 'making' where id = ${notes.id}`;
  await h.sql`insert into chat_steps (chat, step, ordinal) values (${notes.id}, 'agent', 1)`;
  attic.off();
  // The person's line fails to be stored the first time: nothing of the telling is kept, and it is told once later.
  const allow = await refuse(h, "posts", "cutRetiredGone");
  // Retired as gone (IH33's mark on the machine).
  await h.sql`update in_touch set retired_gone_at = ${h.t.clock.now()} where machine = 'attic'`;
  await h.run(3);
  expect((await h.sql`select gone_told from in_touch where machine = 'attic'`)[0].gone_told).toBe(false);
  await allow();
  expect(await until(h, async () => (await h.sql`select count(*)::int as n from chats where machine = 'attic' and state = 'archived'`)[0].n === 3)).toBe(true);
  expect(h.discord.channels.get(recipes.place)!.parent_id).toBe(h.folders!.archive);
  // Its making ended where it stood: no step is left to run.
  expect((await h.sql`select state from chat_steps where chat = ${notes.id}`).map((r: any) => r.state)).toEqual(["done"]);
  const line = "attic was retired as lost, so the cut-off answers there count as over. Archived with history: Recipes, Plans and Notes. You can open a new chat.";
  expect((await said(h, mara.discord!.place)).filter((l) => l === line).length).toBe(1);
  expect((await h.message(m.id)).outcome).toBe("cut");
  expect((await h.message(p.id)).answer).toBe("Plans made.");
  expect((await records(h)).find((r) => r.machine === "attic" && r.decided === "over")).toBeTruthy();
  // The attic's turn job never stopped there: the Hub archived without it.
  expect((await h.sql`select stopped_at from jobs where machine = 'attic' and kind = 'turn' order by id desc limit 1`)[0].stopped_at).not.toBeNull();
  await h.run(5);
  expect((await said(h, mara.discord!.place)).filter((l) => l === line).length).toBe(1);
  // Reopened, it answers on the main machine, from its history.
  await request(h.sql, { chat: recipes.id, kind: "reopen", at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select state from chats where id = ${recipes.id}`)[0].state === "open")).toBe(true);
  expect((await h.sql`select machine from chats where id = ${recipes.id}`)[0].machine).toBe(h.t.machine);
  h.script({ steps: [{ text: "Back on the main machine." }] });
  const back = h.discord.say(recipes.place, "111", "Are you there?");
  expect(await until(h, async () => (await h.message(back.id))?.delivered_at != null)).toBe(true);
  const call = h.t.engines.calls().at(-1)!;
  expect(call.args).not.toContain("--resume");
  expect(call.stdin).toContain("What is for dinner?");
  expect(call.stdin).toContain("Soup tonight.");
}, SLOW);

test("[CT20][CT02] the Board's Status page lists each chat with a cut-off question waiting, with Open, until it is answered; each machine's Send again after is set on Settings, Machines, in seconds", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const b = await testBoard(h.t);
  expect((await b.get("/")).text).toContain("Replies that stopped halfway No reply that stopped halfway waits for its person.");
  driven(h, [{ tool: "Edit", input: { file_path: "plan.md" } }]);
  const m = h.discord.say(recipes.place, "111", "Edit the plan");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  await restart(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  const page = await b.get("/");
  expect(page.text).toContain("Replies that stopped halfway Recipes: a reply stopped halfway. Its person decides in the chat whether it carries on. Open");
  expect(page.html).toContain(`<a href="/chats/${recipes.id}">Open</a>`);
  expect((await b.get(`/chats/${recipes.id}`)).status).toBe(200);
  await press(h, "cut-off", "Leave it");
  expect((await b.get("/")).text).toContain("No reply that stopped halfway waits for its person.");
  // Send again after, per machine (CT02): 30 s until changed, whole seconds only.
  await h.sql`insert into machine_reports (machine, at, health) values (${h.t.machine}, ${h.t.clock.now()}, ${{ runner: null, memoryUsedGb: 1, memoryFreeGb: 1, memoryTotalGb: 2, chatsLoaded: null, load: 0, diskUsedGb: 1, diskFreeGb: 1, diskTotalGb: 2, temperature: null }}) on conflict do nothing`;
  const machines = await b.get("/settings/machines");
  expect(machines.html).toMatch(/name="sendAgain"[^>]*value="30"/);
  const version = machines.html.match(/action="\/machines\/slots"[\s\S]*?name="version" value="([^"]+)"/)![1]!;
  const slots = { machine: h.t.machine, version, maxWorking: "5", spare: "1", fewest: "2", margin: "1024", ownLimit: "" };
  expect((await b.post("/machines/slots", { ...slots, sendAgain: "soon" })).text).toContain("Send again after");
  expect((await h.sql`select send_again_after from in_touch where machine = ${h.t.machine}`)[0].send_again_after).toBe(30);
  const saved = await b.post("/machines/slots", { ...slots, sendAgain: "12" });
  expect(saved.html).toMatch(/name="sendAgain"[^>]*value="12"/);
  expect((await h.sql`select send_again_after from in_touch where machine = ${h.t.machine}`)[0].send_again_after).toBe(12);
}, SLOW);

/** A turn of one engine cut part way through a tool that may change something, its Hub restarted: the question it asks. */
async function cutPartWay(preset: Preset, steps: object[]): Promise<{ text: string; carryOns: number }> {
  const { h, mara } = await household({ preset });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: steps as never });
  h.discord.say(recipes.place, "111", "Write the plan");
  expect(await until(h, () => h.t.engines.calls().length === 1)).toBe(true);
  const count = steps.filter((s) => "tool" in s || "start" in s).length;
  expect(await until(h, async () => {
    const [r] = await h.sql`select events from turn_records where chat = ${recipes.id} order by id desc limit 1`;
    return (r?.events ?? []).filter((e: { kind: string }) => e.kind === "tool").length >= count;
  })).toBe(true);
  h.script({ steps: [{ text: "Done." }] });
  await restart(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  return { text: questionPost(h, (await cutQuestions(h))[0].platform_id).text, carryOns: await carryOns(h) };
}

test("[CT09] one table judges every engine's tool calls the same: each engine's own stream, cut part way through a tool that may change something, is recorded and asks; the last action is named in plain words, never by the engine's tool name", async () => {
  for (const [name, input] of [["Bash", { command: "cat notes.md" }], ["shell", { command: "cat notes.md" }], ["bash", { command: "cat notes.md" }]] as const) {
    expect(actionOf(name, input)).toEqual({ kind: "change", target: "cat notes.md" });
  }
  expect([actionOf("Read", { file_path: "a.md" }), actionOf("read", { filePath: "a.md" })].map((a) => a.kind)).toEqual(["read", "read"]);
  expect([actionOf("TodoWrite"), actionOf("update_plan"), actionOf("todowrite")].map((a) => a.kind)).toEqual(["plan", "plan", "plan"]);
  expect([actionOf("mcp__imprnt__search"), actionOf("imprnt_search"), actionOf("mcp__hub__ask"), actionOf("apply_patch"), actionOf("Write")].map((a) => a.kind)).toEqual(["search", "search", "change", "change", "change"]);
  const asks = (n: number, last: string) => `stopped part way: the Hub or the machine stopped while it worked. ${n === 1 ? "1 tool action was started before it stopped:" : `${n} tool actions were started before it stopped, the last of them`} ${last}. Whether ${n === 1 ? "it" : "each"} finished is unknown, and none of it was undone. It may have changed files or sent something, so it asks before it carries on.`;
  // Claude Code names a tool as it asks for it, before it runs.
  expect(await cutPartWay({ engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" }, [{ start: "Write", input: { file_path: "plan.md" } }]))
    .toEqual({ text: `Claude Code ${asks(1, "a step that may change something: plan.md")}`, carryOns: 0 });
  // Codex starts a file change before it applies it; a read through its shell asks too.
  expect(await cutPartWay(CODEX, [{ tool: "shell", input: { command: "cat notes.md" } }, { start: "edit", input: { path: "plan.md" } }]))
    .toEqual({ text: `Codex ${asks(2, "a step that may change something: plan.md")}`, carryOns: 0 });
  // Codex's plan: its first version starts a to-do list, a plan step.
  expect(await cutPartWay(CODEX, [{ tool: "shell", input: { command: "cat notes.md" } }, { tool: "update_plan", input: { step: "Write it" } }, { hang: true }]))
    .toEqual({ text: `Codex ${asks(2, "an update of its plan")}`, carryOns: 0 });
  // OpenCode ACP reports the tool before it runs, so a stopped edit is recorded too.
  expect(await cutPartWay(OPENCODE, [{ tool: "read", input: { filePath: "a.md" } }, { start: "edit", input: { filePath: "plan.md" } }]))
    .toEqual({ text: `OpenCode ${asks(2, "a step that may change something: plan.md")}`, carryOns: 0 });
}, 600_000);

test("[CT09] an engine that ends with its own error after a tool action is a cut-off turn and asks; one that fails before any is a message with no answer; one that dies with no end after only reads asks too", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ fail: "the model refused the request" }] });
  const refused = h.discord.say(recipes.place, "111", "Hello");
  expect(await until(h, async () => (await h.message(refused.id))?.outcome === "failed")).toBe(true);
  expect(await until(h, async () => (await said(h, recipes.place)).includes("this message got no answer: its model provider could not complete the request: “the model refused the request”"))).toBe(true);
  h.script({ steps: [{ tool: "Write", input: { file_path: "plan.md" } }, { fail: "overloaded" }] });
  const worked = h.discord.say(recipes.place, "111", "Write the plan");
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  expect(questionPost(h, (await cutQuestions(h))[0].platform_id).text).toBe("Claude Code stopped part way: the engine stopped unexpectedly. 1 tool action was started before it stopped: a step that may change something: plan.md. Whether it finished is unknown, and none of it was undone. It may have changed files or sent something, so it asks before it carries on.");
  expect((await h.message(worked.id)).outcome).toBe("cut");
  // An engine that dies on its own, its output drained, after only reads: no end, so no complete record.
  h.script({ steps: [{ tool: "Read", input: { file_path: "a.md" } }, { die: true }] });
  const died = h.discord.say(recipes.place, "111", "Read a.md");
  expect(await until(h, async () => (await cutQuestions(h)).length === 2)).toBe(true);
  expect((await h.message(died.id)).outcome).toBe("cut");
  expect(await carryOns(h)).toBe(0);
}, SLOW);

test("[CT11][CT09] each decision lands with what it decides: a question the store failed to keep is asked once after a restart, and a press whose carry-on failed is taken again and carries on once", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ tool: "Write", input: { file_path: "plan.md" } }]);
  const m = h.discord.say(recipes.place, "111", "Write the plan");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  const allowQuestion = await refuse(h, "questions", "cut-off");
  await h.stop({ endTurns: true });
  // Nothing of the decision was kept: no question, the message without an outcome, the record undecided.
  expect(await cutQuestions(h)).toEqual([]);
  expect((await h.message(m.id)).outcome).toBeNull();
  expect((await records(h))[0].decided).toBeNull();
  await allowQuestion();
  h.script({ steps: [{ text: "Plan written." }] });
  await startLife(h);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  await h.run(3);
  expect((await cutQuestions(h)).length).toBe(1);
  // The carry-on's line cannot be stored: the press stays untaken, and nothing of it runs.
  const allowLine = await refuse(h, "posts", "cutCarriedOn");
  await press(h, "cut-off", "Carry on");
  await h.run(3);
  expect((await cutQuestions(h))[0].done_at).toBeNull();
  expect(await carryOns(h)).toBe(0);
  await allowLine();
  expect(await until(h, async () => (await h.sql`select 1 from messages where kind = 'carry-on' and delivered_at is not null`).length > 0)).toBe(true);
  await h.run(3);
  expect(await carryOns(h)).toBe(1);
  expect((await said(h, recipes.place)).filter((l) => l.startsWith("recorded: Claude Code carries on")).length).toBe(1);
}, SLOW);

test("[CT11] a record of another owner, a worker's or a council seat's, has its question built and its press taken by that owner's handler alone: asked through the questions, pressed on the platform, its one effect runs once", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const taken: string[] = [];
  registerOwner("test-seat", {
    async decide() {},
    async retire() {},
    async question(_d, rec, mode) { return { shows: `A council seat stopped part way (${mode}).`, what: `seat ${rec.id}` }; },
    async choose(d, q) {
      await d.sql.begin(async (tx) => {
        if ((await tx`update questions set done_at = ${d.clock.now()} where id = ${q.id} and done_at is null returning id`).length) taken.push(String(q.answer));
      });
    },
  });
  const at = h.t.clock.now();
  const [rec] = await h.sql`insert into turn_records (owner, chat, machine, started_at, preset, preset_id, model, handed, boot, ended, decided)
                            values ('test-seat', ${recipes.id}, ${h.t.machine}, ${at}, ${JSON.stringify({ engine: "claude-code" })}::jsonb, 'claude-code/opus', 'opus', true, 'boot-B', 'cut', 'asked') returning id`;
  await ask({ sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock }, { chat: recipes.id, person: mara.id, kind: "cut-off", proposal: { record: Number(rec.id), mode: "ask" } }, at);
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  const shown = questionPost(h, (await cutQuestions(h))[0].platform_id);
  expect(shown.text).toBe("A council seat stopped part way (ask).");
  expect(shown.buttons.map((b) => b.label)).toEqual(["Carry on", "Leave it"]);
  await press(h, "cut-off", "Carry on");
  expect(await until(h, () => taken.length > 0)).toBe(true);
  await h.run(5);
  expect(taken).toEqual(["Carry on"]);
  expect((await cutQuestions(h))[0].done_at).not.toBeNull();
  // Nothing of a chat message's was done for it.
  expect(await carryOns(h)).toBe(0);
  expect((await h.sql`select decided from turn_records where id = ${rec.id}`)[0].decided).toBe("asked");
}, SLOW);

test("[CT06][CT18] a turn's end is written once with its cause, and a restart follows it as the turn's own process would have: a stop pressed asks and never carries on, a lost conversation asks with Start fresh", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  // Plans has a conversation, which its engine then loses.
  h.script({ steps: [{ text: "Hello." }] });
  const first = h.discord.say(plans.place, "111", "Hello");
  expect(await until(h, async () => (await h.message(first.id))?.delivered_at != null)).toBe(true);
  const session = (await h.sql`select session from chats where id = ${plans.id}`)[0].session;
  const projects = join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "projects");
  rmSync(readdirSync(projects).map((p) => join(projects, p, `${session}.jsonl`)).find(existsSync)!);
  driven(h, [{ tool: "Read", input: { file_path: "a.md" } }]);
  const m = h.discord.say(recipes.place, "111", "Read a.md");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  expect(await until(h, async () => !!(await h.card(m.id))?.buttons.length)).toBe(true);
  // What follows either end cannot be kept: each end is written, and nothing follows it yet.
  const allow = await refuse(h, "questions", "cut-off");
  const ended = async (chat: number, end: string) => (await records(h)).some((r) => Number(r.chat) === Number(chat) && r.ended === end);
  const n = h.discord.say(plans.place, "111", "Still there?");
  expect(await until(h, () => ended(plans.id, "no-session"))).toBe(true);
  const card = (await h.card(m.id))!;
  await h.discord.press(card.id, "111", card.buttons[0]!.id);
  expect(await until(h, () => ended(recipes.id, "stopped"))).toBe(true);
  await h.stop({ endTurns: true });
  expect((await records(h)).find((r) => Number(r.chat) === Number(recipes.id))).toMatchObject({ ended: "stopped", stopped: true, broke: "brokeStopped", decided: null });
  expect((await records(h)).filter((r) => Number(r.chat) === Number(plans.id) && r.ended === "no-session").every((r) => r.decided === null)).toBe(true);
  expect(await cutQuestions(h)).toEqual([]);
  await allow();
  await startLife(h);
  expect(await until(h, async () => (await cutQuestions(h)).filter((q) => q.platform_id).length === 2)).toBe(true);
  const asked = async (chat: number) => questionPost(h, (await cutQuestions(h)).find((q) => Number(q.chat) === Number(chat)).platform_id);
  expect((await asked(recipes.id)).text).toStartWith("Claude Code was stopped part way, on request.");
  expect((await asked(recipes.id)).buttons.map((b) => b.label)).toEqual(["Carry on", "Leave it"]);
  expect((await asked(plans.id)).text).toStartWith("Claude Code cannot pick this conversation up yet");
  expect((await asked(plans.id)).buttons.map((b) => b.label)).toEqual(["Carry on", "Leave it", "Start fresh"]);
  await h.run(5);
  expect(await carryOns(h)).toBe(0);
  expect((await cutQuestions(h)).length).toBe(2);
  expect((await h.message(n.id)).acked_at).toBeNull();
}, SLOW);

test("[CT17] a record no longer written has its job ended and its turn's folder removed once what follows it has landed, one already ended or decided too: nothing waits on a job a dead Hub left", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const d = cutDeps(h, "boot-B");
  const write = (file: string) => [{ kind: "tool", name: "Write", input: { file_path: file } }];
  // Ended and asked about before the Hub died, its job and folder left behind.
  const decided = await turnOf(h, recipes.id, mara.id, "Write it", { boot: "boot-B", pid: null, events: write("a.md") });
  await h.sql`update turn_records set ended = 'cut', broke = 'brokeEngine', decided = 'asked' where id = ${decided.record}`;
  await recorder(h.sql, decided.record, async () => "boot-B")!.folder("turn-decided");
  // Under another boot, so gone: decided now, then its job and folder.
  const gone = await turnOf(h, plans.id, mara.id, "Write that", { boot: "boot-A", pid: null, events: write("b.md") });
  await recorder(h.sql, gone.record, async () => "boot-A")!.folder("turn-gone");
  for (const f of ["turn-decided", "turn-gone"]) mkdirSync(join(h.t.work, f, "tmp"), { recursive: true });
  await orphans(d);
  for (const t of [decided, gone]) {
    expect((await h.sql`select stopped_at from jobs where id = ${t.job}`)[0].stopped_at).not.toBeNull();
    expect((await h.sql`select decided, folder from turn_records where id = ${t.record}`)[0]).toEqual({ decided: "asked", folder: null });
  }
  expect(readdirSync(h.t.work)).toEqual([]);
}, SLOW);

test("[CT13] Start fresh and a press on an old question go one after the other on the chat's row: a Carry on chosen and not yet taken goes stale with Start fresh, and a press read before it is checked again and continues nothing", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const d = cutDeps(h, "boot-B");
  const t = await turnOf(h, recipes.id, mara.id, "Write the plan", { boot: "boot-B", pid: null, events: [{ kind: "tool", name: "Write", input: { file_path: "plan.md" } }] });
  await h.sql`update turn_records set ended = 'cut', broke = 'brokeEngine', decided = 'asked' where id = ${t.record}`;
  await h.sql`update messages set outcome = 'cut' where id = ${t.message}`;
  await h.sql`update jobs set stopped_at = ${h.t.clock.now()} where id = ${t.job}`;
  const kinds = { sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock };
  const id = await ask(kinds, { chat: recipes.id, person: mara.id, kind: "cut-off", proposal: { record: t.record, mode: "ask" } }, h.t.clock.now());
  expect((await pressed(kinds, id, 1, 0, mara.id, h.t.clock.now())).decided).toBe(true);
  // The press as the presses read it, before Start fresh runs.
  const before = (await h.sql`select * from questions where id = ${id}`)[0];
  expect(before).toMatchObject({ state: "chosen", answer: "Carry on", done_at: null });
  await request(h.sql, { chat: recipes.id, kind: "fresh", person: mara.id, args: { what: "Write the plan" }, at: h.t.clock.now() });
  const fresh = (await h.sql`select * from requests where chat = ${recipes.id} and kind = 'fresh'`)[0] as RequestRow;
  await freshStep(d, fresh, betweenTurns);
  expect((await h.sql`select state, done_at from questions where id = ${id}`)[0]).toEqual({ state: "stale", done_at: null });
  await cutChoices(d);
  const rec = (await h.sql`select * from turn_records where id = ${t.record}`)[0] as RecordRow;
  await ownerOf("message")!.choose(d, before, rec);
  expect(await carryOns(h)).toBe(0);
  expect((await h.sql`select state, done_at from questions where id = ${id}`)[0]).toEqual({ state: "stale", done_at: null });
  expect((await h.sql`select decided from turn_records where id = ${t.record}`)[0].decided).toBe("asked");
}, SLOW);

test("[MS11][CT23] a carry-on's answer is in a fresh conversation's history at its own place and time, past the history window and past a compact, with its original's words and never the carry-on's own", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const s = readSettings(h.t.home.settings).settings;
  const now = h.t.clock.now();
  const old = new Date(now.getTime() - (s.historyHours + 48) * 3_600_000);
  const say = async (text: string, extra: { at?: Date; kind?: string; outcome?: string; answer?: string; carry?: number } = {}) => {
    const at = extra.at ?? old;
    const [m] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, started_at, answer, answered_at, outcome, carry_of)
                            values (${recipes.id}, ${`m-${crypto.randomUUID()}`}, ${mara.id}, ${extra.kind ?? "person"}, ${text}, ${at}, ${at}, ${at},
                                    ${extra.answer ?? null}, ${extra.answer ? at : null}, ${extra.outcome ?? null}, ${extra.carry ?? null}) returning id`;
    return Number(m.id);
  };
  const original = await say("Read my budget notes", { outcome: "cut" });
  let last = 0;
  for (let i = 0; i < s.historyMessages + 2; i++) last = await say(`Question ${i}`, { answer: `Answer ${i}` });
  await say("This message was cut off before it was answered. The message was:\nRead my budget notes", { at: now, kind: "carry-on", answer: "Read them.", carry: original });
  const current = await say("Where were we?", { at: now });
  const read = async () => (await history({ sql: h.sql, clock: h.t.clock }, (await h.sql`select * from chats where id = ${recipes.id}`)[0], current, s.timeZone, s, 1_000_000)).join("\n");
  // Past the window: the original is older than History hours and behind History messages newer ones.
  expect(await read()).toMatch(/Read my budget notes\n.*Read them\./);
  // Past a compact that covered the original and everything up to the carry-on.
  await h.sql`update chats set compacted_to = ${last}, compacted_at = ${old} where id = ${recipes.id}`;
  const after = await read();
  expect(after).toMatch(/Read my budget notes\n.*Read them\./);
  expect(after).not.toContain("was cut off");
  expect(after).not.toContain("Question 0");
  // Past a compact that passed the carry-on while it waited, answered after that compact.
  await h.sql`update chats set compacted_to = ${current - 1}, compacted_at = ${new Date(now.getTime() - 60_000)} where id = ${recipes.id}`;
  expect(await read()).toMatch(/Read my budget notes\n.*Read them\./);
}, SLOW);

test("[CT23][MS11] a compact that passes a carry-on while it waits keeps its answer: answered after the compact, it is in the next fresh conversation's history with its original's words", async () => {
  const { h, mara } = await household({ harvester: new FakeHarvester() });
  const budget = await h.chat(mara.id, "discord", "Budget");
  h.script({ steps: [{ text: "The budget is 400 a month." }] });
  const first = h.discord.say(budget.place, "111", "Our grocery budget is 400 a month.");
  expect(await until(h, async () => !!(await h.message(first.id))?.delivered_at)).toBe(true);
  // A message cut off, its carry-on waiting to go after Send again after.
  const at = h.t.clock.now();
  const [o] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, taken, outcome)
                          values (${budget.id}, 'cut-1', ${mara.id}, 'person', 'Read my notes', ${at}, ${at}, true, 'cut') returning id`;
  const [c] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, carry_of, carried)
                          values (${budget.id}, 'carry-1', ${mara.id}, 'carry-on', 'This message was cut off. The message was:\nRead my notes', ${at}, ${o.id}, 1) returning id`;
  const preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" };
  const [r] = await h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, ended, decided, send_after)
                          values ('message', ${c.id}, ${budget.id}, ${h.t.machine}, ${at}, ${JSON.stringify(preset)}::text::jsonb, 'claude-code/opus', 'opus', 'never', 'resend', ${new Date(at.getTime() + 3_600_000)}) returning id`;
  h.script({ steps: [{ text: "Handover: nothing open." }] });
  await tool(await ownTurn(h, budget.id, mara.id), "chat_compact");
  await press(h, "compact-first", "Compact without");
  expect(await until(h, async () => !!(await chatNamed(h, "Budget"))!.compacted_at)).toBe(true);
  // The compact went past the waiting carry-on: the old conversation was given a later message.
  expect(Number((await chatNamed(h, "Budget"))!.compacted_to)).toBeGreaterThan(Number(c.id));
  await h.sql`update turn_records set send_after = ${h.t.clock.now()} where id = ${r.id}`;
  h.script({ steps: [{ text: "Read them." }] });
  expect(await until(h, async () => !!(await h.message("carry-1"))?.delivered_at)).toBe(true);
  await h.sql`update chats set session = null, session_preset = null where id = ${budget.id}`;
  h.script({ steps: [{ text: "Fresh." }] });
  const next = h.discord.say(budget.place, "111", "Where were we?");
  expect(await until(h, async () => !!(await h.message(next.id))?.delivered_at)).toBe(true);
  const read = prompts(h).at(-1)!;
  expect(read).toMatch(/Read my notes\n.*Read them\./);
  expect(read).not.toContain("was cut off");
}, SLOW);

test("[CT01][CT04] an end that is no cut, written before its Hub died, settles after a restart as it would have: a message with no answer, nothing asked, nothing carried on", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const t = await turnOf(h, recipes.id, mara.id, "Hello", { boot: "boot-B", pid: null, events: [{ kind: "end", ok: false, error: "the model refused the request" }] });
  await h.sql`update turn_records set ended = 'failed', complete = true where id = ${t.record}`;
  await orphans(cutDeps(h, "boot-B"));
  expect((await h.message((await h.sql`select platform_id from messages where id = ${t.message}`)[0].platform_id)).outcome).toBe("failed");
  expect((await h.sql`select kind from posts where message = ${t.message}`).map((r: any) => r.kind)).toEqual(["lineNoAnswer"]);
  expect(await cutQuestions(h)).toEqual([]);
  expect(await carryOns(h)).toBe(0);
  expect((await h.sql`select decided from turn_records where id = ${t.record}`)[0].decided).toBe("failed");
}, SLOW);

test("[CT17] the hold is seen by an admission inside a caller's own transaction too: the held chat admits no job, a free one does", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const engine = sleeper();
  await turnOf(h, plans.id, mara.id, "Write that", { boot: "boot-B", pid: engine, events: [{ kind: "tool", name: "Write", input: { file_path: "b.md" } }] });
  await orphans(cutDeps(h, "boot-B"));
  const job = (chat: number) => ({ chat, kind: "file", label: "a file", machine: h.t.machine, at: h.t.clock.now() });
  const [held, free] = await h.sql.begin(async (tx) => [await startJob(tx, job(plans.id), () => {}), await startJob(tx, job(recipes.id), () => {})]);
  expect(held).toBeNull();
  expect(free).not.toBeNull();
  await endJob(h.sql, free!, h.t.clock.now());
}, SLOW);

test("[CT02] a Hub that stops while OpenCode is still asked for the conversation never handed the message over: it goes again after Send again after, and nothing is asked", async () => {
  const { h, mara } = await household({ preset: OPENCODE });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ conversation: true }] });
  const first = h.discord.say(recipes.place, "111", "Hello");
  expect(await until(h, async () => (await h.message(first.id))?.delivered_at != null)).toBe(true);
  // The lookup hangs; its process is ended at teardown whatever happens, registered before any wait for it.
  const pidFile = join(h.t.root, "lookup.pid");
  let lookup = 0;
  onDone(async () => endGroup(lookup));
  h.script({ steps: [{ text: "Here." }], lookupHangs: pidFile });
  const m = h.discord.say(recipes.place, "111", "Still with me?");
  expect(await until(h, () => !!(lookup = existsSync(pidFile) ? owned(readFileSync(pidFile, "utf8")) : 0))).toBe(true);
  lookup = Number(Bun.spawnSync(["/bin/ps", "-o", "pgid=", "-p", String(lookup)], { env: {}, stdout: "pipe" }).stdout.toString().trim());
  expect(lookup).toBeGreaterThan(1);
  // The lookup is the turn's own process, recorded as the engine's is, though nothing was handed over yet.
  const looking = (await records(h)).at(-1);
  expect([Number(looking.pid), looking.handed, !!looking.boot]).toEqual([lookup, false, true]);
  await h.stop({ endTurns: true });
  expect(running(lookup)).toBe(false);
  expect((await records(h)).at(-1)).toMatchObject({ handed: false, ended: "never", decided: "resend" });
  h.script({ steps: [{ text: "Here." }] });
  await startLife(h);
  expect(await until(h, async () => (await h.message(m.id))?.delivered_at != null, 40)).toBe(true);
  expect(await cutQuestions(h)).toEqual([]);
}, SLOW);

test("[CT03][CT11] Retry of a chat whose starting brief its engine was handed carries the brief on in the conversation it ran in: the brief itself never goes to the engine again", async () => {
  const { h, mara } = await household();
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_new", { name: "Menus", brief: "Plan the week's dinners" });
  // The asking turn ends, as its answer ends it: the only turn left is the new chat's.
  await h.sql`delete from turn_records where chat = ${mara.discord!.id}`;
  driven(h, [{ tool: "Write", input: { file_path: "menu.md" } }]);
  await press(h, "new-chat", "✅ Approve");
  let rec: any;
  expect(await until(h, async () => !!((rec = (await records(h))[0])?.session && actionsIn(rec.events).length))).toBe(true);
  // The Hub stops part way: the agent step fails, and Retry is offered.
  await restart(h);
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'retry' and platform_id is not null`).length > 0)).toBe(true);
  h.script({ steps: [{ text: "Dinners planned." }] });
  await press(h, "retry", "🔁 Retry");
  expect(await until(h, async () => (await chatNamed(h, "Menus"))!.state === "open")).toBe(true);
  const calls = h.t.engines.calls();
  expect(calls.length).toBe(2);
  // Still the starting brief to the agent, now as a carry-on of it, in the conversation the brief ran in.
  expect(calls[1]!.stdin).toContain("[The starting brief of this chat");
  expect(calls[1]!.stdin).toContain("This message was cut off before it was answered");
  expect(calls[1]!.stdin).toContain("The message was:\nPlan the week's dinners");
  expect(calls[1]!.args.slice(calls[1]!.args.indexOf("--resume"), calls[1]!.args.indexOf("--resume") + 2)).toEqual(["--resume", rec.session]);
  const menus = (await chatNamed(h, "Menus"))!;
  expect((await h.sql`select count(*)::int as n from messages where chat = ${menus.id} and kind = 'brief'`)[0].n).toBe(1);
  expect((await h.sql`select answer from messages where chat = ${menus.id} and kind = 'carry-on'`).map((r: any) => r.answer)).toEqual(["Dinners planned."]);
}, SLOW);

test("[CT17] on start, a turn job its previous process left with no record, which died while its prompt was being built, is ended, so a compact waits for nothing; another machine's is left to it", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const at = h.t.clock.now();
  const [left] = await h.sql`insert into jobs (chat, kind, label, machine, started_at) values (${recipes.id}, 'turn', 'its reply', ${h.t.machine}, ${at}) returning id`;
  const [attic] = await h.sql`insert into jobs (chat, kind, label, machine, started_at) values (${recipes.id}, 'turn', 'its reply', 'attic', ${at}) returning id`;
  expect(await betweenTurns(h.sql, recipes.id, async () => {})).toBe(false);
  await startLife(h);
  expect((await h.sql`select stopped_at from jobs where id = ${left.id}`)[0].stopped_at).not.toBeNull();
  expect((await h.sql`select stopped_at from jobs where id = ${attic.id}`)[0].stopped_at).toBeNull();
  await h.sql`update jobs set stopped_at = ${at} where id = ${attic.id}`;
  expect(await betweenTurns(h.sql, recipes.id, async () => {})).toBe(true);
}, SLOW);

test("[CT04][CT06] a turn stopped on request whose Hub died before its end was written never carries on by itself after a restart: the stored stop is its end; one nobody stopped carries on", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const reads = [{ kind: "tool", name: "Read", input: { file_path: "a.md" } }];
  // Both records complete, of reads only, their ends never written; the machine started again since.
  const stopped = await turnOf(h, recipes.id, mara.id, "Read it", { boot: "boot-A", pid: null, events: reads });
  const free = await turnOf(h, plans.id, mara.id, "Read that", { boot: "boot-A", pid: null, events: reads });
  await h.sql`update turn_records set complete = true`;
  await openCard(h.sql, recipes.id, stopped.message, h.t.clock.now());
  await h.sql`update cards set stop_asked = true where message = ${stopped.message}`;
  await orphans(cutDeps(h, "boot-B"));
  expect((await h.sql`select ended, stopped, broke, decided from turn_records where id = ${stopped.record}`)[0]).toEqual({ ended: "stopped", stopped: true, broke: "brokeStopped", decided: "asked" });
  expect((await h.sql`select ended, decided from turn_records where id = ${free.record}`)[0]).toEqual({ ended: "cut", decided: "carried" });
  expect((await h.sql`select count(*)::int as n from messages where kind = 'carry-on' and carry_of = ${stopped.message}`)[0].n).toBe(0);
  expect((await cutQuestions(h)).map((q) => q.subject.mode)).toEqual(["stopped"]);
}, SLOW);

for (const press of ["Stop", "Restart"] as const) test(`[CT06][BD59][PC30] a turn stopped by its chat page's ${press} whose Hub died before its end was written never carries on by itself after a restart`, async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const reads = [{ kind: "tool", name: "Read", input: { file_path: "a.md" } }];
  const stopped = await turnOf(h, recipes.id, mara.id, "Read it", { boot: "boot-A", pid: null, events: reads });
  await h.sql`update turn_records set complete = true`;
  expect(await stopTurns(h.sql, recipes.id, press === "Restart")).toBe(true);
  await orphans(cutDeps(h, "boot-B"));
  expect((await h.sql`select ended, stopped, broke, decided from turn_records where id = ${stopped.record}`)[0]).toEqual({ ended: "stopped", stopped: true, broke: "brokeStopped", decided: "asked" });
  expect((await h.sql`select count(*)::int as n from messages where kind = 'carry-on' and carry_of = ${stopped.message}`)[0].n).toBe(0);
}, SLOW);

test("[CT17] a runtime that starts holds each chat its previous process left a turn in before it admits any work: a chat whose engine still runs downloads nothing until the engine is shown over", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const engine = await gateSleeper();
  const t = await turnOf(h, recipes.id, mara.id, "Write it", { boot: await bootId(), pid: engine.pid, events: [{ kind: "tool", name: "Write", input: { file_path: "a.md" } }] });
  // The launch every engine has saved, its Hub gone: only a saved launch vouches for the group after a restart.
  const owner = Bun.spawn(["/usr/bin/true"]);
  await owner.exited;
  await h.sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${engine.marker}, ${h.t.machine}, ${await bootId()}, ${owner.pid}, ${engine.pid}, ${t.job}, ${t.record})`;
  // A later message's photo, stored by the previous process and due to download as this one starts.
  h.discord.say(recipes.place, "111", "and this", { files: [{ name: "plant.jpg", type: "image/jpeg" }] });
  const apps = await openApps(h.t.home, h.sql);
  const read = await apps.discord!.read(recipes.place, snowflakeAt(new Date(recipes.added_at)));
  await intake({ sql: h.sql, clock: h.t.clock, home: h.t.home, machine: h.t.machine, log: h.t.log, apps }, "discord", read, recipes.id);
  expect((await h.sql`select count(*)::int as n from files where saved_at is null and next_try_at <= ${h.t.clock.now()}`)[0].n).toBe(1);
  await startLife(h);
  await h.run(3);
  expect((await h.sql`select shown, ended from turn_records where id = ${t.record}`)[0]).toEqual({ shown: "alive", ended: null });
  expect((await h.sql`select count(*)::int as n from files`)[0].n).toBe(1);
  expect((await h.sql`select count(*)::int as n from jobs where chat = ${recipes.id} and kind <> 'turn'`)[0].n).toBe(0);
  endGroup(engine.pid);
  for (let i = 0; i < 100 && running(engine.pid); i++) await Bun.sleep(10);
  expect(await until(h, async () => (await h.sql`select saved_at from files`)[0].saved_at != null)).toBe(true);
}, SLOW);

test("[CT17] a boot not read is no proof the machine started again: a group still running under it holds its chat until it is shown gone", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  const engine = sleeper();
  const write = [{ kind: "tool", name: "Write", input: { file_path: "a.md" } }];
  // Its own boot was not read when it started; this one's is.
  const unread = await turnOf(h, recipes.id, mara.id, "Write it", { boot: "", pid: engine, events: write });
  await orphans(cutDeps(h, "boot-B"));
  expect((await h.sql`select ended, shown from turn_records where id = ${unread.record}`)[0]).toEqual({ ended: null, shown: "alive" });
  // This one's boot cannot be read; its own was.
  const now = await turnOf(h, plans.id, mara.id, "Write that", { boot: "boot-A", pid: engine, events: write });
  await orphans(cutDeps(h, ""));
  expect((await h.sql`select ended, shown from turn_records where id = ${now.record}`)[0]).toEqual({ ended: null, shown: "alive" });
  endGroup(engine);
  for (let i = 0; i < 100 && running(engine); i++) await Bun.sleep(10);
  h.t.clock.advance(5000);
  await orphans(cutDeps(h, "boot-B"));
  expect((await h.sql`select ended from turn_records where id = ${unread.record}`)[0].ended).toBe("cut");
}, SLOW);

test("[CT02][CT17] OpenCode's lookup that outlived its Hub keeps its turn's job and folder, and its chat waits, until the lookup is shown gone; then the message, never handed over, goes again", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const lookup = sleeper();
  const t = await turnOf(h, recipes.id, mara.id, "Still with me?", { boot: "boot-B", pid: lookup, events: [] });
  await h.sql`update turn_records set handed = false where id = ${t.record}`;
  await recorder(h.sql, t.record, async () => "boot-B")!.folder("turn-lookup");
  mkdirSync(join(h.t.work, "turn-lookup", "tmp"), { recursive: true });
  const d = cutDeps(h, "boot-B");
  await orphans(d);
  expect((await h.sql`select ended, shown, decided from turn_records where id = ${t.record}`)[0]).toEqual({ ended: null, shown: "alive", decided: null });
  expect((await h.sql`select stopped_at from jobs where id = ${t.job}`)[0].stopped_at).toBeNull();
  expect(readdirSync(h.t.work)).toEqual(["turn-lookup"]);
  expect(await cutQuestions(h)).toEqual([]);
  endGroup(lookup);
  for (let i = 0; i < 100 && running(lookup); i++) await Bun.sleep(10);
  h.t.clock.advance(5000);
  await orphans(d);
  expect((await h.sql`select ended, decided from turn_records where id = ${t.record}`)[0]).toEqual({ ended: "never", decided: "resend" });
  expect((await h.sql`select stopped_at from jobs where id = ${t.job}`)[0].stopped_at).not.toBeNull();
  expect(readdirSync(h.t.work)).toEqual([]);
  expect(await cutQuestions(h)).toEqual([]);
}, SLOW);

test("[VN26][CT03] a file the agent sent before its turn was cut off goes out with the carry-on's answer, once", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  driven(h, [{ write: "report.pdf" }, { call: { server: "hub", tool: "send_file", arguments: { path: "report.pdf" } } }, { tool: "Write", input: { file_path: "report.pdf" } }]);
  const m = h.discord.say(recipes.place, "111", "Make the report");
  expect(await until(h, async () => (await actionsOf(h, m.id)).length === 1)).toBe(true);
  expect((await h.sql`select name from uploads`).map((r: any) => r.name)).toEqual(["report.pdf"]);
  await restart(h);
  h.script({ steps: [{ text: "Report done." }] });
  await press(h, "cut-off", "Carry on");
  expect(await until(h, async () => !!(await h.sql`select 1 from messages where kind = 'carry-on' and delivered_at is not null`).length)).toBe(true);
  await h.run(5);
  expect(h.discord.postedFiles(recipes.place).map((f) => f.name)).toEqual(["report.pdf"]);
}, SLOW);

test("[VN33][CT03] a file read in a turn that was cut off is deleted by the setting counted from its carry-on's answer", async () => {
  const { h, mara } = await household({ start: false });
  setting(h, { deleteAfter: 1 });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const dir = join(h.t.home.root, "test-files");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "plant.jpg");
  writeFileSync(path, "a plant");
  const at = h.t.clock.now();
  const [o] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, started_at, taken, outcome)
                          values (${recipes.id}, 'cut-1', ${mara.id}, 'person', 'What is this plant?', ${at}, ${at}, ${at}, true, 'cut') returning id`;
  await h.sql`insert into files (message, ref, kind, name, path, saved_at) values (${o.id}, 'ref-1', 'photo', 'plant.jpg', ${path}, ${at})`;
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, started_at, answer, answered_at, carry_of, carried)
              values (${recipes.id}, 'carry-1', ${mara.id}, 'carry-on', 'This message was cut off. The message was:\nWhat is this plant?', ${at}, ${at}, ${at}, 'A fern.', ${at}, ${o.id}, 1)`;
  const s = readSettings(h.t.home.settings).settings;
  await deleteRead(h.sql, h.t.home, s, new Date(at.getTime() + 86_400_000 - 1000));
  expect(existsSync(path)).toBe(true);
  await deleteRead(h.sql, h.t.home, s, new Date(at.getTime() + 86_400_000 + 1000));
  expect(existsSync(path)).toBe(false);
  expect((await h.sql`select deleted_at from files`)[0].deleted_at).not.toBeNull();
}, SLOW);

test("[CT03][CT09] a plan refused after the turn's first tool action is a cut-off turn, never a held message sent again unchanged: the chat asks; refused before any action, it is held as before", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const rejected = { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(h.t.clock.now().getTime() / 1000) + 3600 };
  h.script({ rateLimits: [rejected], steps: [{ tool: "Write", input: { file_path: "plan.md" } }, { refuse: { claude: "rate_limit" } }] });
  const m = h.discord.say(recipes.place, "111", "Write the plan");
  expect(await until(h, async () => (await cutQuestions(h))[0]?.platform_id != null)).toBe(true);
  expect((await h.message(m.id))).toMatchObject({ held: null, outcome: "cut" });
  expect((await records(h))[0]).toMatchObject({ ended: "cut", decided: "asked" });
  expect(prompts(h).length).toBe(1);
}, SLOW);

for (const field of ["command", "cmd"]) test(`[CT09][PC30] OpenCode pending shell cwd does not consume its later ${field} (M5 N5)`, async () => {
  const notice = await cutPartWay(OPENCODE, [{ start: "shell", input: { [field]: "perl -e 'sleep 45'; echo finished", cwd: "/work" } }]);
  expect(notice.text).toContain("1 tool action was started before it stopped: a step that may change something: perl -e 'sleep 45'; echo finished.");
  expect(notice.text).not.toContain("1 tool actions");
}, 180_000);

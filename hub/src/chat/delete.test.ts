import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { personFolder } from "../home.ts";
import { raiseIn } from "../store/store.ts";
import { doneAll, onDone } from "../test-home.ts";
import { storeBackground } from "./intake.ts";
import { request } from "./lifecycle.ts";
import { chatNamed, FakeHarvester, household, otherMachine, ownTurn, press, questionPost, read, startLife, tool, until } from "./test-lifecycle.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

/** Every row the store holds that names a chat. */
async function rowsOf(h: Awaited<ReturnType<typeof household>>["h"], chat: number | string): Promise<number> {
  const n = await h.sql`select (select count(*) from chats where id = ${chat}) + (select count(*) from messages where chat = ${chat}) + (select count(*) from posts where chat = ${chat})
                        + (select count(*) from questions where chat = ${chat}) + (select count(*) from cards where chat = ${chat}) + (select count(*) from jobs where chat = ${chat})
                        + (select count(*) from turns where chat = ${chat}) + (select count(*) from requests where chat = ${chat}) as n`;
  return Number(n[0].n);
}

test("[CH21][CH25][CH24][CH50][CH23] a chat asked to delete itself shows a preview of what goes and stays; Approve erases the chat, its channel, its agent and its history, its result goes to General, and the vault's notes stay", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Soup it is." }] });
  h.discord.say(recipes.place, "111", "what is for dinner?");
  expect(await until(h, async () => (await h.sql`select 1 from messages where chat = ${recipes.id} and delivered_at is not null`).length > 0)).toBe(true);
  // The agent's saved conversation in its engine's home, beside another chat's, which stays.
  const session = (await chatNamed(h, "Recipes"))!.session!;
  const projects = join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "projects", "-turn");
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, `${session}.jsonl`), "{}\n");
  writeFileSync(join(projects, "another-session.jsonl"), "{}\n");
  // A file the chat got, and a note in the vault.
  mkdirSync(join(h.t.home.files, String(recipes.id)), { recursive: true });
  writeFileSync(join(h.t.home.files, String(recipes.id), "menu.txt"), "soup");
  const note = join(personFolder(h.t.home, mara.id), "vault", "soup.md");
  mkdirSync(join(note, ".."), { recursive: true });
  writeFileSync(note, "# Soup\n");
  const ctx = await ownTurn(h, recipes.id, mara.id, "delete this chat");
  expect(await tool(ctx, "chat_delete")).toEqual({ refused: false, text: "The delete preview is posted. Nothing is erased unless the person presses Approve within the hour." });
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'delete' and platform_id is not null`).length > 0)).toBe(true);
  const q = (await h.sql`select * from questions where kind = 'delete'`)[0];
  expect(questionPost(h, q.platform_id).text).toBe(`Delete Recipes?\nGoes: the chat, its agent and its history, 2 messages.\nStays: notes saved in the vault.\nCopies on: ${h.t.machine}.\nPress Approve within one hour to delete this chat, its agent and its history, or tell me what to change.`);
  expect(questionPost(h, q.platform_id).buttons.map((b) => b.label)).toEqual(["✅ Approve", "❌ Withdraw"]);
  await press(h, "delete", "✅ Approve");
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(h.discord.channels.get(recipes.place)).toBeUndefined();
  expect(h.discord.messages.filter((m) => m.channel_id === recipes.place)).toEqual([]);
  expect(await rowsOf(h, recipes.id)).toBe(0);
  expect(existsSync(join(h.t.home.files, String(recipes.id)))).toBe(false);
  expect(existsSync(join(projects, `${session}.jsonl`))).toBe(false);
  expect(existsSync(join(projects, "another-session.jsonl"))).toBe(true);
  expect(existsSync(note) && readFileSync(note, "utf8")).toBe("# Soup\n");
  expect(await until(h, () => read(h, mara.discord!.place).includes("The chat Recipes, its agent and its history are deleted. Notes saved in the vault remain."))).toBe(true);
}, SLOW);

test("[CH60] a delete preview works for the Delete preview time: within it the whole chat goes, what was written after the preview too; after it the buttons go and the preview says it expired", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const soups = await h.chat(mara.id, "discord", "Soups");
  // The Delete preview time is a setting, one hour by default; two minutes here, so the test moves the clock less.
  const { setting } = await import("./test-chats.ts");
  const { DEFAULTS } = await import("../settings/settings.ts");
  expect(DEFAULTS().deletePreviewTime).toBe(60);
  setting(h, { deletePreviewTime: 2 });
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_delete", { chat: "Soups" });
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'delete' and platform_id is not null`).length > 0)).toBe(true);
  const old = (await h.sql`select * from questions where kind = 'delete'`)[0];
  expect(old.shows).toContain("Press Approve within 2 minutes to delete this chat");
  await h.run(100, ["turn"]);
  expect(questionPost(h, old.platform_id).buttons.length).toBe(2);
  await h.run(21, ["turn"]);
  expect(await until(h, () => questionPost(h, old.platform_id).text.startsWith("This delete preview has expired, and nothing was erased. Ask again to delete Soups."))).toBe(true);
  expect(questionPost(h, old.platform_id).buttons).toEqual([]);
  expect(await chatNamed(h, "Soups")).toBeDefined();
  // Within the hour, a message written after the preview goes with the chat.
  await tool(ctx, "chat_delete", { chat: "Recipes" });
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'delete' and state = 'open' and platform_id is not null`).length > 0)).toBe(true);
  h.script({ steps: [{ text: "ok" }] });
  h.discord.say(recipes.place, "111", "one more message");
  await h.run(3, ["turn"]);
  await press(h, "delete", "✅ Approve");
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(await rowsOf(h, recipes.id)).toBe(0);
  expect(soups).toBeDefined();
}, SLOW);

test("[CH23] a harvest of the chat running when the delete is approved stops first: the delete waits until it has really ended, and it saves nothing", async () => {
  const harvester = new FakeHarvester();
  harvester.hold = new Promise<void>(() => {});
  // The harvest, once asked to stop, takes its time to clean up until the test lets it end.
  let ended!: () => void;
  harvester.stopping = new Promise<void>((r) => { ended = r; });
  harvester.saves = ["Soup notes"];
  const { h, mara } = await household({ harvester });
  onDone(async () => ended());
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await request(h.sql, { chat: recipes.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await until(h, () => harvester.runs.length > 0)).toBe(true);
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_delete", { chat: "Recipes" });
  await press(h, "delete", "✅ Approve");
  expect(await until(h, () => harvester.runs[0]!.stopped)).toBe(true);
  await h.run(5, ["turn"]);
  // Asked to stop, not stopped yet: the delete waits, and the job is not recorded as stopped.
  expect((await chatNamed(h, "Recipes"))?.state).toBe("deleting");
  expect((await h.sql`select stopped_at from jobs where kind = 'harvest'`)[0].stopped_at).toBeNull();
  ended();
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(harvester.runs).toMatchObject([{ chat: Number(recipes.id), stopped: true, ended: true }]);
  expect(await until(h, () => read(h, mara.discord!.place).includes("The chat Recipes, its agent and its history are deleted. Notes saved in the vault remain."))).toBe(true);
}, SLOW);

test("[CH23] a delete erases every session the chat ever had, a replaced one's and a failed turn's too, and each session's own files, as its engine keeps them", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Soup it is." }] });
  h.discord.say(recipes.place, "111", "what is for dinner?");
  expect(await until(h, async () => (await h.sql`select 1 from messages where chat = ${recipes.id} and answer is not null`).length > 0)).toBe(true);
  const first = (await chatNamed(h, "Recipes"))!.session!;
  // A compact left the chat with no session; its next turn starts a fresh one and fails.
  await h.sql`update chats set session = null, session_preset = null where id = ${recipes.id}`;
  h.script({ steps: [{ fail: "the model refused the request" }] });
  h.discord.say(recipes.place, "111", "and tomorrow?");
  expect(await until(h, async () => (await h.sql`select 1 from turns where chat = ${recipes.id} and ended = 'failed'`).length > 0)).toBe(true);
  const second = (await h.sql`select session from turns where chat = ${recipes.id} and ended = 'failed'`)[0].session as string;
  expect(second).not.toBe(first);
  expect((await chatNamed(h, "Recipes"))!.session).toBeNull();
  const home = engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN);
  const mine = [join(home, "projects", "-turn", `${first}.jsonl`), join(home, "projects", "-turn", first, "subagents", "a.jsonl"), join(home, "file-history", first, "v1"),
    join(home, "projects", "-other", `${second}.jsonl`), join(home, "session-env", second, "env")];
  const theirs = [join(home, "projects", "-turn", "another-session.jsonl"), join(home, "file-history", "another-session", "v1")];
  for (const f of [...mine, ...theirs]) { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, "{}\n"); }
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  for (const f of mine) expect(existsSync(f)).toBe(false);
  expect(existsSync(join(home, "projects", "-turn", first))).toBe(false);
  for (const f of theirs) expect(existsSync(f)).toBe(true);
  expect(await until(h, () => read(h, mara.discord!.place).includes("The chat Recipes, its agent and its history are deleted. Notes saved in the vault remain."))).toBe(true);
}, SLOW);

test("[CH23][CH25] a delete erases a Codex chat's rollout files, a reverted and a compressed one and an archived one too, and its lines of the session index, and no other session's; Codex's own database is named as not erased", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const session = "0199a213-81c0-7800-8aa1-bbab2a035a53";
  await h.sql`update chats set engine = 'codex', session = ${session} where id = ${recipes.id}`;
  const home = engineHome(h.t.home, "codex", HOUSEHOLD_LOGIN);
  const day = join(home, "sessions", "2026", "12", "01");
  const mine = [join(day, `rollout-2026-12-01T10-00-00-${session}.jsonl`), join(day, `rollout-2026-12-01T11-00-00-${session}_0199a214-0000-7000-8000-000000000000.jsonl`),
    join(home, "sessions", "2026", "11", "30", `rollout-2026-11-30T09-00-00-${session}.jsonl.zst`), join(home, "archived_sessions", `rollout-2026-11-29T09-00-00-${session}.jsonl`)];
  const theirs = [join(day, "rollout-2026-12-01T12-00-00-0199a215-0000-7000-8000-000000000000.jsonl")];
  for (const f of [...mine, ...theirs]) { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, "{}\n"); }
  // Its session index names this thread and another; its state database is there.
  const other = { id: "0199a215-0000-7000-8000-000000000000", thread_name: "Plans", updated_at: "2026-12-01T12:00:00Z" };
  writeFileSync(join(home, "session_index.jsonl"), [{ id: session, thread_name: "Recipes", updated_at: "2026-12-01T10:00:00Z" }, other, { id: session, thread_name: "Dinners", updated_at: "2026-12-01T11:00:00Z" }].map((e) => JSON.stringify(e) + "\n").join(""));
  writeFileSync(join(home, "state_5.sqlite"), "");
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  for (const f of mine) expect(existsSync(f)).toBe(false);
  for (const f of theirs) expect(existsSync(f)).toBe(true);
  expect(readFileSync(join(home, "session_index.jsonl"), "utf8")).toBe(JSON.stringify(other) + "\n");
  expect(await until(h, () => read(h, mara.discord!.place).includes(`The history of the chat Recipes is deleted from what the Hub can erase, but not all of it: what Codex keeps of its conversation in its own database at ${join(home, "state_5.sqlite")}, which the Hub does not open. The deletion is not complete.`))).toBe(true);
}, SLOW);

test("[CH23][CH25] a Codex delete writes no new session index through a link at its name: the file it leads to and the index stay, and the delete says it is not complete", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const session = "0199a213-81c0-7800-8aa1-bbab2a035a53";
  await h.sql`update chats set engine = 'codex', session = ${session} where id = ${recipes.id}`;
  const home = engineHome(h.t.home, "codex", HOUSEHOLD_LOGIN);
  mkdirSync(home, { recursive: true });
  const index = join(home, "session_index.jsonl");
  const lines = JSON.stringify({ id: session, thread_name: "Recipes", updated_at: "2026-12-01T10:00:00Z" }) + "\n";
  writeFileSync(index, lines);
  const outside = join(h.t.root, "elsewhere.txt");
  writeFileSync(outside, "keep\n");
  symlinkSync(outside, `${index}.tmp`);
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(readFileSync(outside, "utf8")).toBe("keep\n");
  expect(readFileSync(index, "utf8")).toBe(lines);
  expect(await until(h, () => read(h, mara.discord!.place).some((l) => l.includes(`what its agent saved at ${realpathSync(index)}, which is behind a link`)))).toBe(true);
}, SLOW);

test("[CH23][CH25] a delete never erases through a link: a session file that is a link and a linked folder are left, and the delete says it is not complete", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set session = 'soup-session' where id = ${recipes.id}`;
  const home = engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN);
  // Outside the engine's home: a file a link of the session's name leads to, and a folder holding the session's name.
  const outside = join(h.t.root, "elsewhere");
  mkdirSync(join(outside, "linked"), { recursive: true });
  writeFileSync(join(outside, "target.jsonl"), "keep\n");
  writeFileSync(join(outside, "linked", "soup-session.jsonl"), "keep\n");
  mkdirSync(join(home, "projects", "-turn"), { recursive: true });
  symlinkSync(join(outside, "target.jsonl"), join(home, "projects", "-turn", "soup-session.jsonl"));
  symlinkSync(join(outside, "linked"), join(home, "projects", "-linked"));
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(readFileSync(join(outside, "target.jsonl"), "utf8")).toBe("keep\n");
  expect(readFileSync(join(outside, "linked", "soup-session.jsonl"), "utf8")).toBe("keep\n");
  expect(await until(h, () => read(h, mara.discord!.place).some((l) => l.startsWith("The history of the chat Recipes is deleted from what the Hub can erase, but not all of it: ")
    && l.includes(`what its agent saved at ${join(home, "projects", "-turn", "soup-session.jsonl")}, which is behind a link`) && l.includes(join(home, "projects", "-linked"))
    && l.endsWith("The deletion is not complete.")))).toBe(true);
}, SLOW);

test("[CH23][CH25] a delete erases only inside the Hub's home: an engine's folder or a chat's files folder that is a link is not entered, nor a work folder that is one, and the delete says it is not complete", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set session = 'soup-session' where id = ${recipes.id}`;
  // Claude Code's folder of logins lies outside the Hub's home, reached through a link; so does the chat's files folder.
  const outside = join(h.t.root, "elsewhere");
  mkdirSync(join(outside, "files"), { recursive: true });
  const engines = join(h.t.home.engines, "claude-code");
  renameSync(engines, join(outside, "claude-code"));
  symlinkSync(join(outside, "claude-code"), engines);
  const session = join(outside, "claude-code", HOUSEHOLD_LOGIN, "projects", "-turn", "soup-session.jsonl");
  mkdirSync(join(session, ".."), { recursive: true });
  writeFileSync(session, "keep\n");
  writeFileSync(join(outside, "files", "menu.txt"), "keep\n");
  mkdirSync(h.t.home.files, { recursive: true });
  const files = join(h.t.home.files, String(recipes.id));
  symlinkSync(join(outside, "files"), files);
  // The work folder, outside the home, is a link too, to a folder holding one of the chat's turn folders.
  const turn = join(outside, "work", `${recipes.id}-turn`, "notes.txt");
  mkdirSync(join(turn, ".."), { recursive: true });
  writeFileSync(turn, "keep\n");
  if (existsSync(h.t.work)) renameSync(h.t.work, join(outside, "work-before"));
  symlinkSync(join(outside, "work"), h.t.work);
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(readFileSync(session, "utf8")).toBe("keep\n");
  expect(readFileSync(join(outside, "files", "menu.txt"), "utf8")).toBe("keep\n");
  expect(readFileSync(turn, "utf8")).toBe("keep\n");
  expect(await until(h, () => read(h, mara.discord!.place).some((l) => l.startsWith("The history of the chat Recipes is deleted from what the Hub can erase, but not all of it: ")
    && l.includes(`what its agent saved at ${engines}, which is behind a link`) && l.includes(`what it holds at ${files}, which is behind a link`)
    && l.includes(`what it holds at ${h.t.work}, which is behind a link`)
    && l.endsWith("The deletion is not complete.")))).toBe(true);
}, SLOW);

test("[CH23][CH25][VN18] a delete erases the chat's voice notes and their words in its person's own folder, and their lost-message warnings; one whose folder is a link is left and named, and the delete says it is not complete", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const voice = join(personFolder(h.t.home, mara.id), "voice");
  mkdirSync(voice, { recursive: true });
  const note = join(voice, "2026-11-30T09-00-00.000Z-chat-9.ogg");
  const words = join(voice, "2026-11-30T09-00-00.000Z-chat-9.txt");
  writeFileSync(note, "audio");
  writeFileSync(words, "soup for four\n");
  const outside = join(h.t.root, "elsewhere");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "other.ogg"), "keep");
  symlinkSync(outside, join(personFolder(h.t.home, mara.id), "linked"));
  const linked = join(personFolder(h.t.home, mara.id), "linked", "other.ogg");
  const [m] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${recipes.id}, 'v-1', ${mara.id}, 'person', '', ${h.t.clock.now()}) returning id`;
  const [a] = await h.sql`insert into files (message, ref, kind, name, path, saved_at) values (${m.id}, 'r1', 'voice', 'voice.ogg', ${note}, ${h.t.clock.now()}) returning id`;
  await h.sql`insert into voices (file, state, words, words_path, next_try_at) values (${a.id}, 'done', 'soup for four', ${words}, ${h.t.clock.now()})`;
  await h.sql`insert into files (message, ref, kind, name, path, saved_at) values (${m.id}, 'r2', 'voice', 'other.ogg', ${linked}, ${h.t.clock.now()})`;
  await h.sql`update messages set outcome = 'failed' where id = ${m.id}`;
  // A lost message of the chat's: its warning goes with it, another chat's stays.
  const lost = (subject: string) => ({ kind: "lost-message", subject, what: { key: "lostWhat", slots: {} }, todo: { key: "lostTodo" }, facts: [] }) as never;
  await raiseIn(h.sql, h.t.machine, lost(`file-${a.id}`), h.t.clock.now());
  await raiseIn(h.sql, h.t.machine, lost("file-999999"), h.t.clock.now());
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(existsSync(note)).toBe(false);
  expect(existsSync(words)).toBe(false);
  expect(readFileSync(join(outside, "other.ogg"), "utf8")).toBe("keep");
  expect((await h.sql`select key from warnings where kind = 'lost-message'`).map((w: any) => w.key)).toEqual([`${h.t.machine}/lost-message:file-999999`]);
  expect(await until(h, () => read(h, mara.discord!.place).some((l) => l.startsWith("The history of the chat Recipes is deleted from what the Hub can erase, but not all of it: ")
    && l.includes(`what it holds at ${linked}, which is behind a link`) && l.endsWith("The deletion is not complete.")))).toBe(true);
}, SLOW);

test("[CH23] a file still downloading when the delete is approved is stopped and waited for, and saves nothing: the deleted chat's files never come back", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Nice photo." }] });
  const m = h.discord.say(recipes.place, "111", "look", { files: [{ name: "soup.jpg", type: "image/jpeg" }] });
  let letGo!: () => void;
  h.discord.files.get(m.attachments[0]!.id)!.hold = new Promise<void>((r) => { letGo = r; });
  onDone(async () => letGo());
  // The download is held, so the clock moves on without waiting for it.
  const held = ["turn", "file"] as const;
  expect(await until(h, async () => (await h.sql`select 1 from jobs where kind = 'file' and stopped_at is null`).length > 0, 60, [...held])).toBe(true);
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")), 60, [...held])).toBe(true);
  // The download's answer comes only now, after the chat is gone.
  letGo();
  await h.run(5, ["turn"]);
  expect(existsSync(join(h.t.home.files, String(recipes.id)))).toBe(false);
  expect(await until(h, () => read(h, mara.discord!.place).includes("The chat Recipes, its agent and its history are deleted. Notes saved in the vault remain."))).toBe(true);
}, SLOW);

test("[CH25][CH37] a delete of a chat whose channel the bot cannot view finishes, and its one line says the channel stays in Discord", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const channel = h.discord.channels.get(recipes.place)!;
  channel.permission_overwrites.push({ id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 10n) });
  expect(await until(h, async () => (await h.sql`select 1 from warnings where kind = 'channel-hidden'`).length > 0, 40)).toBe(true);
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  const text = "The history of the chat Recipes is deleted from what the Hub can erase, but not all of it: its Discord channel, which stays there because the Hub's bot cannot view it; delete it in Discord by hand.";
  expect(await until(h, () => read(h, mara.discord!.place).some((l) => l.startsWith(text)))).toBe(true);
  expect(await chatNamed(h, "Recipes")).toBeUndefined();
  expect(h.discord.channels.get(recipes.place)).toBeDefined();
  await h.run(10, ["turn"]);
  expect(read(h, mara.discord!.place).filter((l) => l.includes("Recipes"))).toHaveLength(1);
}, SLOW);

test("[CH25][CH61] deleting a chat whose channel's making got no answer looks the channel up as Retry would, and deletes the one Discord made", async () => {
  const { h, mara } = await household();
  h.discord.failingChannels = { status: 0, times: 1 };
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_new", { name: "Recipes", brief: "Dinners" });
  await press(h, "new-chat", "✅ Approve");
  expect(await until(h, async () => (await h.sql`select 1 from chat_steps where step = 'channel' and state = 'unknown'`).length > 0)).toBe(true);
  const made = [...h.discord.channels.values()].find((c) => c.name === "Recipes")!;
  expect(made).toBeDefined();
  const chat = (await chatNamed(h, "Recipes"))!;
  expect(chat.place).toBeNull();
  await request(h.sql, { chat: chat.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(h.discord.channels.get(made.id)).toBeUndefined();
}, SLOW);

test("[CH26] a deleted chat stays deleted: its identity is never used again, and rows a backup restore brings back are dropped as the store is loaded", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_delete", { chat: "Recipes" });
  await press(h, "delete", "✅ Approve");
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  // A restore brings the chat's rows back, as they were.
  await h.stop();
  await h.sql`insert into chats (id, person, platform, place, name, name_key, machine, added_at) values (${recipes.id}, ${mara.id}, 'discord', ${recipes.place}, 'Recipes', 'recipes', ${h.t.machine}, ${h.t.clock.now()})`;
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${recipes.id}, 'restored', ${mara.id}, 'person', 'from the backup', ${h.t.clock.now()})`;
  await h.sql`select setval(pg_get_serial_sequence('chats', 'id'), 1)`;
  await startLife(h);
  expect(await rowsOf(h, recipes.id)).toBe(0);
  const next = await h.chat(mara.id, "discord", "Soups");
  expect(Number(next.id)).toBeGreaterThan(Number(recipes.id));
}, SLOW);

test("[CH31] each person's General cannot be deleted: the request is refused before any preview", async () => {
  const { h, mara } = await household();
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "delete this chat");
  expect(await tool(ctx, "chat_delete")).toEqual({ refused: true, text: "General Mara Lind is a General, which is never archived or deleted." });
  expect(await h.sql`select * from questions`).toEqual([]);
}, SLOW);

test("[CH25] a Telegram chat cannot be erased by the Hub: the preview says the Telegram chat itself stays, and the delete is complete once everything else is erased", async () => {
  const { h, mara } = await household({ telegram: true });
  const family = await h.chat(mara.id, "telegram", "Family");
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_delete", { chat: "Family" });
  const q = (await h.sql`select * from questions where kind = 'delete'`)[0];
  expect(q.shows).toContain("Stays: notes saved in the vault. The Telegram chat itself stays: the Hub cannot erase it there.");
  await press(h, "delete", "✅ Approve");
  expect(await until(h, async () => !(await chatNamed(h, "Family")))).toBe(true);
  expect(await rowsOf(h, family.id)).toBe(0);
  expect(await until(h, () => read(h, mara.discord!.place).includes("The chat Family, its agent and its history are deleted. Notes saved in the vault remain."))).toBe(true);
}, SLOW);

test("[CH28] a delete waits for an offline machine that holds the chat's copies and says so; it completes once that machine is back", async () => {
  const { h, mara } = await household();
  await h.sql`insert into in_touch (machine, at, logins) values ('studio', ${new Date(h.t.clock.now().getTime() - 3_600_000)}, '{}')`;
  const photos = await h.chat(mara.id, "discord", "Photos");
  await h.sql`update chats set machine = 'studio', session = 'photos-session' where id = ${photos.id}`;
  const projects = join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "projects", "-turn");
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, "photos-session.jsonl"), "{}\n");
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_delete", { chat: "Photos" });
  await press(h, "delete", "✅ Approve");
  const waits = "Deleting the chat Photos is not finished: still waiting to hear that its agent's saved conversation on studio was erased. It is not complete until then.";
  expect(await until(h, () => read(h, mara.discord!.place).includes(waits))).toBe(true);
  expect(await chatNamed(h, "Photos")).toBeDefined();
  expect(existsSync(join(projects, "photos-session.jsonl"))).toBe(true);
  const studio = await otherMachine(h, "studio");
  let gone = false;
  for (let i = 0; i < 30 && !gone; i++) { await studio.run(1); gone = !(await chatNamed(h, "Photos")); }
  expect(gone).toBe(true);
  expect(existsSync(join(projects, "photos-session.jsonl"))).toBe(false);
  await studio.stop();
}, SLOW);

test("[CH25][CH23] an OpenCode conversation whose deletion command is unavailable is named: the delete says it is not complete", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  mkdirSync(engineHome(h.t.home, "opencode", HOUSEHOLD_LOGIN), { recursive: true });
  renameSync(join(h.t.bin, "opencode"), join(h.t.root, "opencode-unavailable"));
  await h.sql`update chats set engine = 'opencode', session = 'ses_1', preset = null where id = ${recipes.id}`;
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(await until(h, () => read(h, mara.discord!.place).includes("The history of the chat Recipes is deleted from what the Hub can erase, but not all of it: its OpenCode conversation, which OpenCode keeps in its own database. The deletion is not complete."))).toBe(true);
}, SLOW);

test("[CH35][CH36] a delete rewrites no earlier backup copy, and messages the deleted chat sent to other chats stay with the chat that got them", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const backups = join(h.t.root, "backups");
  mkdirSync(backups);
  writeFileSync(join(backups, "copy-1"), `chat ${recipes.id} Recipes`);
  await storeBackground(h.sql, mara.discord!.id, "From Recipes: the soup list is ready", h.t.clock.now());
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  expect(readFileSync(join(backups, "copy-1"), "utf8")).toBe(`chat ${recipes.id} Recipes`);
  expect((await h.sql`select text from messages where chat = ${mara.discord!.id} and kind = 'background'`).map((r: any) => r.text)).toEqual(["From Recipes: the soup list is ready"]);
}, SLOW);

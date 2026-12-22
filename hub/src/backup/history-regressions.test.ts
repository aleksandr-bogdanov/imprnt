import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { FakeHarvester, until } from "../chat/test-lifecycle.ts";
import { ask, decide, follow, keepQuestions } from "../chat/questions.ts";
import { cutChoices, ownerOf, type RecordRow } from "../chat/cutoff.ts";
import { request } from "../chat/lifecycle.ts";
import { openApps } from "../chat/runtime.ts";
import { askUndo } from "../sync/clash.ts";
import { storeAskLinks } from "../tools/logins.ts";
import { readSettings } from "../settings/settings.ts";
import { copyNow } from "./copy.ts";
import { oldMessages, moveHistory, historyTranscript } from "./history.ts";
import { storeAnswer } from "../chat/posts.ts";
import { storeUploads } from "../voice/send.ts";
import { backupRig } from "./test-backup.ts";
import { line } from "../text/catalog.ts";

const DAY = 86_400_000;
afterEach(doneAll, 60_000);
async function setup() {
  const r = await backupRig();
  const { id: person, discord: chat } = await r.h.person("Mara Lind", { discord: "4242" });
  setting(r.h, { backupFull: "off", historyMessages: 0, historyHours: 0, oldHistory: "on", compaction: "off" });
  const at = new Date(r.h.t.clock.now().getTime() - 92 * DAY);
  const deps = { ...r.main, settingsFile: r.h.t.home.settings, log: r.h.t.log, apps: await openApps(r.h.t.home, r.h.sql), work: r.h.t.work, boot: async () => "test" };
  const old = async (text: string, cut = false) => Number((await r.h.sql`insert into messages
    (chat, person, platform_id, text, answer, taken, received_at, acked_at, started_at, answered_at, delivered_at, outcome)
    values (${chat!.id}, ${person}, ${crypto.randomUUID()}, ${text}, ${cut ? null : 'Recipe saved'}, true, ${at}, ${at}, ${at}, ${cut ? null : at}, ${cut ? null : at}, ${cut ? 'cut' : null}) returning id`)[0].id);
  const cover = async () => {
    await r.h.sql`update chats set harvested_to = (select max(id) from messages where chat = chats.id)`;
    await r.h.sql`update posts set harvested = true`;
    await r.h.sql`update questions set harvested = state || ':' || version, shown = state || ':' || version`;
  };
  const move = async () => {
    const rows = await oldMessages(r.h.sql, readSettings(deps.settingsFile).settings, r.h.t.clock.now());
    await moveHistory(r.h.sql, deps.settingsFile, rows, r.h.t.clock.now());
  };
  const moved = async (id: number) => (await r.h.sql`select moved_at from messages where id = ${id}`)[0].moved_at !== null;
  return { r, person, chat: chat!, at, deps, old, cover, move, moved };
}

test("[X25][MS19][CH43] empty completion moves and later compaction still harvests new talk", async () => {
  const s = await setup();
  const h = s.r.h;
  h.script({ steps: [] });
  await h.start();
  const sent = h.discord.say(s.chat.place!, "4242", "No answer needed");
  expect(await until(h, async () => (await h.message(sent.id))?.answer === "")).toBe(true);
  const empty = await h.message(sent.id);
  expect(empty.answered_at).toBeNull();
  expect(await until(h, async () => !(await h.sql`select 1 from turn_records where message = ${empty.id} and (unsettled is not null or held is not null)`).length)).toBe(true);
  // The empty-answer notice is delivered and the card settled before the Hub stops; undelivered, they keep the message live.
  expect(await until(h, async () => !(await h.sql`select 1 from posts where message = ${empty.id} and delivered_at is null
    union all select 1 from cards where message = ${empty.id} and not settled`).length)).toBe(true);
  await h.stop({ endTurns: true });
  const later = await s.old("Later finished recipe");
  await s.cover();
  h.t.clock.advance(93 * DAY);
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.moved(empty.id)).toBe(true);
  expect(await s.moved(later)).toBe(true);
  expect((await h.message(sent.id)).answer).toBe("");
  const harvester = new FakeHarvester();
  h.script({ steps: [{ text: "A fresh answer." }] });
  await h.start({ harvester });
  const fresh = h.discord.say(s.chat.place!, "4242", "A new recipe to harvest");
  expect(await until(h, async () => !!(await h.message(fresh.id))?.delivered_at)).toBe(true);
  await request(h.sql, { chat: s.chat.id, person: s.person, kind: "compact", args: { by: "setting", harvest: true }, at: h.t.clock.now() });
  expect(await until(h, () => harvester.runs.length > 0)).toBe(true);
  expect(harvester.runs[0]!.talk.map(t => t.text).join("\n")).toContain("A new recipe to harvest");
}, 240_000);

test("[X25][CT12] cut-off choices stay until acted on then release messages and ledger references", async () => {
  const s = await setup();
  const id = await s.old("Interrupted recipe", true);
  const [rec] = await s.r.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, ended, decided)
    values ('message', ${id}, ${s.chat.id}, ${s.r.h.t.machine}, ${s.at}, '{}', 'test', 'test', 'cut', 'asked') returning id`;
  const q = await ask(s.deps, { chat: s.chat.id, person: s.person, kind: "cut-off", proposal: { record: rec.id, mode: "ask" } }, s.at);
  await s.r.h.sql`update turn_records set question = ${q} where id = ${rec.id}`;
  expect((await decide(s.deps, q, 1, 1, s.person, s.at)).decided).toBe(true);
  await s.cover();
  await s.move();
  expect(await s.moved(id)).toBe(false);
  expect(await s.r.h.sql`select 1 from questions where id = ${q}`).toHaveLength(1);
  await cutChoices(s.deps);
  expect((await s.r.h.sql`select decided from turn_records where id = ${rec.id}`)[0].decided).toBe("left");
  await s.r.h.sql`update posts set delivered_at = ${s.r.h.t.clock.now()} where delivered_at is null`;
  await s.cover();
  s.r.h.t.clock.advance(93 * DAY);
  await s.move();
  expect(await s.moved(id)).toBe(true);
  expect(await s.r.h.sql`select 1 from questions where id = ${q}`).toHaveLength(0);
  expect((await s.r.h.sql`select question from turn_records where id = ${rec.id}`)[0].question).toBeNull();
}, 240_000);

test("[X25][CH30][CH53] a chosen channel recovery survives until the lifecycle creates its reconnect", async () => {
  const s = await setup();
  const gone = await s.r.h.chat(s.person, "discord", "Recipes");
  await s.r.h.sql`update chats set gone_at = ${s.at}, gone_asked = true where id = ${gone.id}`;
  const q = await ask(s.deps, { chat: s.chat.id, person: s.person, kind: "channel-gone", proposal: { chat: gone.id } }, s.at);
  expect((await decide(s.deps, q, 1, 0, s.person, s.at)).decided).toBe(true);
  await s.cover();
  await s.move();
  expect(await s.r.h.sql`select 1 from questions where id = ${q}`).toHaveLength(1);
  await s.r.h.start();
  expect(await until(s.r.h, async () => (await s.r.h.sql`select 1 from requests where chat = ${gone.id} and kind = 'reconnect'`).length > 0)).toBe(true);
  await s.r.h.stop({ endTurns: true });
  await s.cover();
  s.r.h.t.clock.advance(93 * DAY);
  await s.move();
  expect(await s.r.h.sql`select 1 from questions where id = ${q}`).toHaveLength(0);
}, 240_000);

test("[X25][SY24][AP15] shared Undo keeps its receipt without pinning unrelated General history", async () => {
  const s = await setup();
  const other = await s.r.h.person("Ivo Reed", { discord: "5252" });
  await askUndo(s.r.main, { id: "zone", kind: "zone", person: s.person, path: s.r.h.t.root, remote: s.r.h.t.root }, ["recipe"], "merge-receipt");
  const qs = await s.r.h.sql`select * from questions where kind = 'sync-merge' order by id`;
  expect(qs).toHaveLength(2);
  const first = qs[0]!;
  const second = qs[1]!;
  await s.r.h.sql`update questions set state = 'approved', done_at = ${s.at}, decided_at = ${s.at}, snapshot = 'undone' where id = ${first.id}`;
  const original = await s.old("Unrelated recipe");
  const pendingChatHistory = await s.old("History beside the open Undo");
  await s.r.h.sql`update messages set chat = ${second.chat}, person = ${other.id} where id = ${pendingChatHistory}`;
  await s.cover();
  s.r.h.t.clock.advance(93 * DAY);
  await s.move();
  expect(await s.moved(original)).toBe(true);
  expect(await s.moved(pendingChatHistory)).toBe(true);
  expect(await s.r.h.sql`select 1 from questions where id = ${first.id}`).toHaveLength(1);
  const pressed = await decide(s.deps, second.id, 1, 0, other.id, s.r.h.t.clock.now());
  if (!pressed.decided) throw new Error("Undo was not decided");
  // Deliver the pending state before completion, as a slow revert would allow.
  await s.r.h.sql`update questions set shown = null where id = ${second.id}`;
  await keepQuestions(s.deps, second.chat);
  const platform = (await s.r.h.sql`select platform_id from questions where id = ${second.id}`)[0].platform_id;
  expect(s.r.h.discord.messages.find(m => m.id === platform)!.content).toContain("Undoing");
  await follow(s.deps, pressed.row);
  await keepQuestions(s.deps, second.chat);
  expect(s.r.h.discord.messages.find(m => m.id === platform)!.content).toContain(line("leadUndone"));
  expect((await s.r.h.sql`select snapshot from questions where id = ${second.id}`)[0].snapshot).toBe("undone");
  await s.cover();
  s.r.h.t.clock.advance(93 * DAY);
  await s.move();
  expect(await s.r.h.sql`select 1 from questions where kind = 'sync-merge'`).toHaveLength(0);
}, 240_000);

test("[X25][AP15] readable copies preserve question outcomes, attribution, time and details", async () => {
  const s = await setup();
  const { settingQuestion, registerKind } = await import("../chat/questions.ts");
  const { archivedHistory } = await import("./restore.ts");
  registerKind("recipe-choice", {});
  for (const role of ["withdraw", "choice", "approve"] as const) {
    const id = await ask(s.deps, role === "withdraw" ? settingQuestion(s.chat.id, s.person, "retryStart", "60") : {
      chat: s.chat.id, person: s.person, kind: "recipe-choice", shows: `Recipe ${role}`, details: "Use five apples",
      buttons: [{ label: "Use apples", role }],
    }, s.at);
    expect((await decide(s.deps, id, 1, role === "withdraw" ? 1 : 0, s.person, s.at)).decided).toBe(true);
  }
  await keepQuestions(s.deps, s.chat.id);
  await s.cover();
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.r.h.sql`select 1 from questions`).toHaveLength(0);
  const [copy] = await s.r.h.sql`select id from backup_copies where archive = 'chats' order by id desc limit 1`;
  const text = (await archivedHistory(s.r.deps, Number(copy.id)))!.map(r => r.text).join("\n");
  expect(text).toContain(line("leadQuestionWithdrawn"));
  expect(text).toContain(line("leadApproved"));
  expect(text).toContain("Use apples");
  expect(text).toContain("Mara Lind");
  expect(text).toContain("Use five apples");
  // The formatter's date includes the year of the actual decision, not the copy's date.
  expect(text).toContain(String(s.at.getUTCFullYear()));
  const page = await s.r.board.get(`/backup?copy=${copy.id}&history=1`);
  expect(page.text).toContain(line("leadQuestionWithdrawn"));
}, 240_000);

test("[X25][MS31] a regenerated photo description moves only after its reply and remains readable", async () => {
  const s = await setup();
  const id = await s.old("");
  const [f] = await s.r.h.sql`insert into files (message, ref, kind, name, path, description, saved_at, next_try_at, came_at)
    values (${id}, 'photo', 'photo', 'recipe.jpg', 'saved-photo', 'An apple recipe', ${s.at}, ${s.at}, ${s.at}) returning id`;
  await s.cover();
  await s.move();
  expect(await s.moved(id)).toBe(true);
  const [original] = await s.r.h.sql`select platform_id from messages where id = ${id}`;
  const reply = await s.old("Read the recipe again");
  await s.r.h.sql`update messages set reply_to = ${original.platform_id} where id = ${reply}`;
  // The image reader has filled the retained file's cache again for this reply.
  await s.r.h.sql`update files set description = 'Five apples and a cup of flour' where id = ${f.id}`;
  await s.cover();
  await s.move();
  expect(await s.moved(reply)).toBe(true);
  expect((await s.r.h.sql`select description from files where id = ${f.id}`)[0].description).toContain("Five apples");
  const { historyTranscript } = await import("./history.ts");
  expect((await historyTranscript(s.r.h.sql)).map(r => r.text).join("\n")).toContain("Five apples");
  await s.move();
  expect((await s.r.h.sql`select description from files where id = ${f.id}`)[0].description).toBeNull();
}, 240_000);


test("[X25][BK03][MS19] readable backups keep supplemental answer posts after an empty tool turn moves", async () => {
  const s = await setup();
  const h = s.r.h;
  h.script({ steps: [{ tool: "Read", input: { file_path: "recipe.txt" } }] });
  await h.start();
  const sent = h.discord.say(s.chat.place!, "4242", "Read the recipe");
  expect(await until(h, async () => (await h.message(sent.id))?.delivered_at != null)).toBe(true);
  const m = await h.message(sent.id);
  expect(m.answer).toBe("");
  expect(m.answered_at).not.toBeNull();
  const [notice] = await h.sql`select text from posts where message = ${m.id} and kind = 'answer'`;
  expect(notice.text).toContain(line("cardEmptyAnswer"));
  expect(h.discord.messages.some(p => p.content === notice.text)).toBe(true);
  await h.stop({ endTurns: true });
  await s.cover();
  h.t.clock.advance(93 * DAY);
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.moved(m.id)).toBe(true);
  expect(await h.sql`select 1 from posts where message = ${m.id}`).toHaveLength(0);
  const [copy] = await h.sql`select id from backup_copies where archive = 'chats' order by id desc limit 1`;
  const { archivedHistory } = await import("./restore.ts");
  expect((await archivedHistory(s.r.deps, Number(copy.id)))!.map(r => r.text).join("\n")).toContain(notice.text);
  expect((await s.r.board.get(`/backup?copy=${copy.id}&history=1`)).text).toContain(line("cardEmptyAnswer"));
}, 240_000);

test("[X25][BK03][MS18] a long answer split across posts reads once beside its message's own notices", async () => {
  const s = await setup();
  const h = s.r.h;
  const long = Array.from({ length: 120 }, (_, i) => `Step ${i + 1} of the long recipe: fold the dough gently, then rest it.`).join("\n");
  h.script({ steps: [{ write: "card.pdf" }, { call: { server: "hub", tool: "send_file", arguments: { path: "card.pdf" } } }, { text: long }] });
  await h.start();
  const sent = h.discord.say(s.chat.place!, "4242", "Write the whole recipe");
  expect(await until(h, async () => (await h.message(sent.id))?.delivered_at != null)).toBe(true);
  const m = await h.message(sent.id);
  expect(await until(h, async () => (await h.sql`select 1 from cards where message = ${m.id} and settled`).length > 0)).toBe(true);
  await h.stop({ endTurns: true });
  expect(m.answer).toBe(long);
  expect((await h.sql`select 1 from posts where message = ${m.id} and kind = 'answer' and upload is null`).length).toBeGreaterThan(2);
  expect(await h.sql`select 1 from posts where message = ${m.id} and upload is not null and text = ''`).toHaveLength(1);
  // A login link goes with the answer as a part of it, in words of its own (LG42).
  await h.sql.begin(async tx => {
    await tx`insert into tool_asks (message, tool, link) values (${m.id}, 'Calendar', 'https://login.example/calendar')`;
    await storeAskLinks(tx as unknown as typeof h.sql, undefined, s.chat, m.id, h.t.clock.now());
  });
  await h.sql`update posts set delivered_at = ${h.t.clock.now()} where delivered_at is null`;
  await s.cover();
  h.t.clock.advance(93 * DAY);
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.moved(m.id)).toBe(true);
  const [copy] = await h.sql`select id from backup_copies where archive = 'chats' order by id desc limit 1`;
  const { archivedHistory } = await import("./restore.ts");
  const history = (await archivedHistory(s.r.deps, Number(copy.id)))!;
  const read = history.map(r => [r.text, r.answer ?? ""].join("\n")).join("\n");
  expect(read.split("Step 77 of the long recipe")).toHaveLength(2);
  expect(read).toContain("https://login.example/calendar");
  expect(history.filter(r => r.text === "" && !r.answer)).toHaveLength(0);
}, 240_000);

test("[X25][EN28] every terminal outcome releases finished history including a refused model", async () => {
  const s = await setup();
  const h = s.r.h;
  h.script({ model: "claude-sonnet-4-5", steps: [{ text: "From the wrong model." }] });
  await h.start();
  const sent = h.discord.say(s.chat.place!, "4242", "Save the recipe");
  expect(await until(h, async () => (await h.message(sent.id))?.outcome === "other-model")).toBe(true);
  expect(await until(h, async () => (await h.sql`select 1 from posts where kind = 'lineOtherModel' and delivered_at is not null`).length > 0)).toBe(true);
  await h.stop({ endTurns: true });
  const refused = await h.message(sent.id);
  expect(refused.answer).toBeNull();
  // An outcome is a terminal stamp, not an enumerated set of reasons. A new reason must release too.
  const another = await s.old("Another finished exchange", true);
  await h.sql`update messages set outcome = 'finished-for-another-reason' where id = ${another}`;
  await s.cover();
  h.t.clock.advance(93 * DAY);
  expect(await copyNow(s.r.deps)).toMatchObject({ daily: "ok" });
  expect(await s.moved(refused.id)).toBe(true);
  expect(await s.moved(another)).toBe(true);
}, 240_000);


test("[X25][CT18][X35] a completed resume question moves without asking its cause again", async () => {
  const s = await setup();
  const id = await s.old("Waiting for the recipe conversation", true);
  await s.r.h.sql`update messages set outcome = null where id = ${id}`;
  const retry = async () => {
    const [rec] = await s.r.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, ended)
      values ('message', ${id}, ${s.chat.id}, ${s.r.h.t.machine}, ${s.r.h.t.clock.now()}, '{}', 'test', 'test', 'no-session') returning *` as RecordRow[];
    await ownerOf("message")!.decide(s.deps, rec!, false);
    return rec!.id;
  };
  const record = await retry();
  const [q] = await s.r.h.sql`select * from questions where kind = 'cut-off'`;
  expect(q.subject.mode).toBe("resume");
  expect((await decide(s.deps, q.id, 1, 0, s.person, s.r.h.t.clock.now())).decided).toBe(true);
  await cutChoices(s.deps);
  await s.cover();
  s.r.h.t.clock.advance(93 * DAY);
  await s.move();
  expect(await s.r.h.sql`select 1 from questions where id = ${q.id}`).toHaveLength(0);
  expect((await s.r.h.sql`select question from turn_records where id = ${record}`)[0].question).toBeNull();
  expect(await s.moved(id)).toBe(false);
  await retry();
  expect(await s.r.h.sql`select 1 from questions where kind = 'cut-off'`).toHaveLength(0);
}, 240_000);

test("[X25][BK03] a post of the message in words of its own stays in the readable history, even when its words equal the answer", async () => {
  const s = await setup();
  const h = s.r.h;
  const words = "Here is the recipe card.";
  const id = await s.old("Send me the recipe card");
  await h.sql`update messages set answer = ${words} where id = ${id}`;
  await h.sql`insert into uploads (chat, message, name, photo, bytes, caption, stored_at) values (${s.chat.id}, ${id}, 'card.pdf', false, ${new Uint8Array([1])}, ${words}, ${s.at})`;
  // As a turn settles: the answer's own parts, then the files the agent sent with their captions.
  await h.sql.begin(async tx => {
    await storeAnswer(tx as unknown as typeof h.sql, s.chat, id, words, 2000, s.at, "answer", true);
    await storeUploads(tx as unknown as typeof h.sql, s.chat, id, undefined, s.at);
  });
  const history = await historyTranscript(h.sql);
  expect(history.filter(r => r.answer === words)).toHaveLength(1);
  expect(history.filter(r => r.text === words && r.answer === null)).toHaveLength(1);
}, 120_000);

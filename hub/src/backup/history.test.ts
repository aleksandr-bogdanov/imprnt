import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { until } from "../chat/test-lifecycle.ts";
import { setting } from "../chat/test-chats.ts";
import { chatOf } from "../chat/lifecycle.ts";
import { talkOf } from "../chat/harvest.ts";
import { history } from "../chat/turns.ts";
import { chatsWithCards, chatsTyping } from "../chat/cards.ts";
import { readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { copyNow } from "./copy.ts";
import { readRecovery } from "./keys.ts";
import { archivedHistory, restoreWhole } from "./restore.ts";
import { backupRig, failingOn, type BackupRig } from "./test-backup.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);
const SLOW = 240_000;
const DAY = 86_400_000;

async function setup(vault = true) {
  const r = await backupRig();
  const person = vault ? await r.person("Mara Lind", "4242") : (await r.h.person("Mara Lind", { discord: "4242" })).id;
  const chat = Number((await r.h.sql`select id from chats where person = ${person}`)[0].id);
  expect(readSettings(r.h.t.home.settings).settings.oldHistory).toBe("off");
  setting(r.h, { backupFull: "off", historyMessages: 1, oldHistory: "on" });
  return { r, chat, person };
}
async function message(r: BackupRig, chat: number, person: number, text: string, days = 91) {
  const at = new Date(r.h.t.clock.now().getTime() - days * DAY);
  const row = (await r.h.sql`insert into messages (chat, person, platform_id, text, answer, taken, received_at, acked_at, started_at, answered_at, delivered_at)
    values (${chat}, ${person}, ${text}, ${text}, ${`answer ${text}`}, true, ${at}, ${at}, ${at}, ${at}, ${at}) returning id`)[0];
  await r.h.sql`update chats set harvested_to = ${row.id} where id = ${chat}`;
  return Number(row.id);
}
const textOf = async (r: BackupRig, id: number) => (await r.h.sql`select text from messages where id = ${id}`)[0]?.text;
const copyOf = async (r: BackupRig, kind = "daily") => Number((await r.h.sql`select id from backup_copies where archive = 'chats' and kind = ${kind} order by id desc limit 1`)[0].id);

releaseTest("[X25][BK03][BK16][BD57][GF18] old history leaves the live database after its next chats copy, remains readable on the Board and restores with its records", async () => {
  const { r, chat, person } = await setup();
  expect(readSettings(r.h.t.home.settings).settings).toMatchObject({ chatHistoryDays: 90 });
  const old = await message(r, chat, person, "old <recipe>");
  const recent = await message(r, chat, person, "recent recipe", 89);
  const at = new Date(r.h.t.clock.now().getTime() - 91 * DAY);
  await r.h.sql`insert into cards (message, chat, settled, events, shown) values (${old}, ${chat}, true, '[{"text":"old card"}]', ${JSON.stringify({ text: 'old card' })})`;
  await r.h.sql`insert into posts (message, chat, kind, text, stored_at, next_try_at, delivered_at, own_answer) values (${old}, ${chat}, 'answer', 'answer old <recipe>', ${at}, ${at}, ${at}, true)`;
  const upload = (await r.h.sql`insert into uploads (message, chat, name, photo, bytes, caption, stored_at) values (${old}, ${chat}, 'recipe.txt', false, ${new TextEncoder().encode("old file")}, 'old caption', ${at}) returning id`)[0].id;
  const standalone = (await r.h.sql`insert into posts (chat, kind, text, stored_at, next_try_at, delivered_at) values (${chat}, 'secretShown', 'asked to reveal this', ${at}, ${at}, ${at}) returning id`)[0].id;
  const undo = (await r.h.sql`insert into questions (chat, person, kind, shows, buttons, state, asked_at) values (${chat}, ${person}, 'zone-undo', 'Undo stays usable', '[]', 'open', ${at}) returning id`)[0].id;
  const record = (await r.h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, events, ended, decided)
    values ('message', ${old}, ${chat}, ${r.h.t.machine}, ${at}, '{}', 'test', 'test', '[{"text":"old event"}]', 'answered', 'answered') returning id`)[0].id;
  const question = (await r.h.sql`insert into questions (chat, person, kind, shows, buttons, state, asked_at, done_at) values (${chat}, ${person}, 'delete', 'old question', '[]', 'withdrawn', ${at}, ${at}) returning id`)[0].id;
  await r.h.sql`update posts set harvested = true`;
  await r.h.sql`update questions set harvested = state || ':' || version, shown = state || ':' || version`;
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" });
  expect((await r.h.sql`select 1 from posts where id = ${standalone}`).length).toBe(0);
  expect((await r.h.sql`select 1 from questions where id = ${question}`).length).toBe(0);
  expect((await r.h.sql`select shows from questions where id = ${undo}`)[0].shows).toBe("Undo stays usable");
  expect((await r.h.sql`select events from turn_records where id = ${record}`)[0].events).toEqual([]);
  expect(await textOf(r, old)).toBe("");
  expect(await textOf(r, recent)).toBe("recent recipe");
  expect((await r.h.sql`select * from cards where message = ${old}`).length).toBe(0);
  expect((await r.h.sql`select * from posts where message = ${old}`).length).toBe(0);
  expect((await r.h.sql`select octet_length(bytes)::int as n, caption from uploads where id = ${upload}`)[0]).toEqual({ n: 0, caption: null });
  expect((await r.h.sql`select moved_at, to_delivered_s from hub_v1_answers where board_path = ${`/messages/${old}`}`)[0]).toMatchObject({ to_delivered_s: 0 });
  expect(await chatsWithCards(r.h.sql)).toEqual([]);
  expect(await chatsTyping(r.h.sql)).toEqual([]);
  expect((await r.h.sql`select 1 from messages where chat = ${chat} and taken and answer is null and outcome is null`).length).toBe(0);
  const context = await history(r.deps, (await chatOf(r.h.sql, chat))!, Number.MAX_SAFE_INTEGER, "UTC", { ...readSettings(r.h.t.home.settings).settings, historyMessages: 50 }, 200_000);
  expect(context.length).toBe(3); // Heading, the one live message, its answer.
  expect((await talkOf(r.h.sql, { id: chat, harvested_to: null })).filter((t) => t.kind === undefined).map((t) => t.text)).toEqual(["recent recipe"]);
  const page = await r.board.get(`/chats/${chat}`);
  expect(page.text).not.toContain("old <recipe>");
  expect(page.text).toContain("Older history moved to the backups");
  expect(page.html).toContain('href="/backup"');
  const copy = await copyOf(r);
  expect((await r.board.get(`/backup?copy=${copy}`)).text).toContain(line("backupReadHistory"));
  const read = await r.board.get(`/backup?copy=${copy}&history=1`);
  expect(read.text).toContain("old <recipe>");
  expect(read.text).toContain("asked to reveal this");
  expect(read.text).toContain("old question");
  expect(read.text).toContain("old card");
  expect(read.html).toContain("old &lt;recipe&gt;");
  expect(read.html).not.toContain("old <recipe>");
  expect((await r.board.get(`/messages/${old}`)).text).toContain("This message moved to the backups");
  const recovery = readRecovery(r.h.t.home)!;
  expect(await restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" })).toMatchObject({ ok: true });
  const sql = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  try {
    expect((await sql`select text, answer, moved_at from messages where id = ${old}`)[0]).toEqual({ text: "old <recipe>", answer: "answer old <recipe>", moved_at: null });
    expect((await sql`select events from turn_records where id = ${record}`)[0].events).toEqual([{ text: "old event" }]);
    expect((await sql`select text from posts where id = ${standalone}`)[0].text).toBe("asked to reveal this");
    expect((await sql`select shows from questions where id = ${question}`)[0].shows).toBe("old question");
    expect((await sql`select shown from cards where message = ${old}`)[0].shown).toBe(JSON.stringify({ text: "old card" }));
    expect((await sql`select convert_from(bytes, 'UTF8') as bytes, caption from uploads where id = ${upload}`)[0]).toEqual({ bytes: "old file", caption: "old caption" });
  } finally { await sql.close(); }
}, SLOW);

releaseTest("[X25][X08] permission, failed backup, open cards, fresh context and edits after the snapshot protect live history", async () => {
  const { r, chat, person } = await setup();
  const old = await message(r, chat, person, "old history");
  const open = await message(r, chat, person, "open card");
  const changed = await message(r, chat, person, "changed during copy");
  const context = await message(r, chat, person, "last old context");
  await r.h.sql`insert into cards (message, chat, settled) values (${open}, ${chat}, false)`;
  setting(r.h, { oldHistory: "off" });
  await copyNow(r.deps);
  expect(await textOf(r, old)).toBe("old history");
  setting(r.h, { oldHistory: "on" });
  const fail = failingOn(r.h.t, "restic", "backup"); fail.fail();
  expect(await copyNow(r.deps)).toMatchObject({ daily: "failed" });
  expect(await textOf(r, old)).toBe("old history");
  expect((await chatOf(r.h.sql, chat))!.history_moved_at).toBeNull();
  fail.work();
  await copyNow({ ...r.deps, between: async () => { await r.h.sql`update messages set text = 'edited after snapshot' where id = ${changed}`; } });
  expect(await textOf(r, old)).toBe("");
  expect(await textOf(r, open)).toBe("open card");
  expect(await textOf(r, changed)).toBe("edited after snapshot");
  expect(await textOf(r, context)).toBe("last old context");
  const input = (await history(r.deps, (await chatOf(r.h.sql, chat))!, Number.MAX_SAFE_INTEGER, "UTC", readSettings(r.h.t.home.settings).settings, 200_000)).join("\n");
  expect(input).toContain("last old context");
  expect(input).not.toContain("old history");
  setting(r.h, { backupDaily: "off", backupFull: "on" });
  expect(await copyNow(r.deps, { manual: true })).toMatchObject({ full: "ok" });
  expect(await textOf(r, changed)).toBe("");
  const fullCopy = await copyOf(r, "full");
  const archived = (await archivedHistory(r.deps, fullCopy))!;
  expect(archived.some((x) => x.text === "edited after snapshot")).toBe(true);
  expect(archived.some((x) => x.text === "old history")).toBe(false);
  await r.h.sql`insert into tombstones (chat, at) values (${chat}, ${r.h.t.clock.now()})`;
  expect(await archivedHistory(r.deps, fullCopy)).toEqual([]);
  await r.h.sql`update backup_copies set removed_at = ${r.h.t.clock.now()} where id = ${fullCopy}`;
  expect(await archivedHistory(r.deps, fullCopy)).toBeNull();
}, SLOW);

test("[X25] a running turn and its open card survive a history backup and the same chat answers again", async () => {
  const { r, chat, person } = await setup();
  const old = await message(r, chat, person, "needed by running chat");
  await message(r, chat, person, "recent context", 1);
  const other = await r.h.chat(person, "discord", "Recipes");
  const moved = await message(r, Number(other.id), person, "finished elsewhere");
  await message(r, Number(other.id), person, "newer elsewhere", 1);
  const resume = join(r.h.t.root, "continue.json");
  r.h.script({ steps: [{ text: "Working." }, { wait: resume }] });
  await r.h.start();
  const c = (await chatOf(r.h.sql, chat))!;
  const sent = r.h.discord.say(c.place!, "4242", "Keep working");
  await r.h.run(2, ["turn"]);
  for (let n = 0; n < 1000 && !(await r.h.message(sent.id))?.started_at; n++) await Bun.sleep(10);
  expect((await r.h.message(sent.id)).started_at).not.toBeNull();
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" });
  expect(await textOf(r, moved)).toBe("");
  expect(await textOf(r, old)).toBe("needed by running chat");
  writeFileSync(resume, JSON.stringify([{ text: "Finished safely." }]));
  await r.h.run(3);
  expect((await r.h.message(sent.id)).answer).toContain("Finished safely.");
  r.h.script({ steps: [{ text: "Still answering." }] });
  const next = r.h.discord.say(c.place!, "4242", "Continue");
  await r.h.run(3);
  expect((await r.h.message(next.id)).answer).toContain("Still answering.");
}, SLOW);

test("[X25] a kept session keeps its engine conversation while older history in that same chat moves", async () => {
  const { r, chat, person } = await setup(false);
  const old = await message(r, chat, person, "old kept history");
  await message(r, chat, person, "kept context", 1);
  await r.h.sql`update chats set kept = true where id = ${chat}`;
  r.h.script({ steps: [{ conversation: true }] });
  await r.h.start();
  const c = (await chatOf(r.h.sql, chat))!;
  const first = r.h.discord.say(c.place!, "4242", "one");
  await r.h.run(3);
  expect((await r.h.message(first.id)).answer).toMatch(/: turn 1$/);
  const session = (await r.h.sql`select pid from jobs where chat = ${chat} and kind = 'session' and stopped_at is null`)[0].pid;
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" });
  expect(await textOf(r, old)).toBe("");
  const second = r.h.discord.say(c.place!, "4242", "two");
  await r.h.run(3);
  const answered = await until(r.h, async () => (await r.h.message(second.id))?.answer != null);
  expect(answered).toBe(true);
  expect((await r.h.message(second.id)).answer).toMatch(/: turn 2$/);
  expect((await r.h.sql`select pid from jobs where chat = ${chat} and kind = 'session' and stopped_at is null`)[0].pid).toBe(session);
}, SLOW);

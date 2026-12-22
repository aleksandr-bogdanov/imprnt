import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { doneAll } from "../test-home.ts";
import { chatHome, setting } from "../chat/test-chats.ts";
import { readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { ADMIN_LOGIN, machineLogin } from "../home.ts";
import { HISTORY_BATCH, HISTORY_FLOOR, HISTORY_FLOOR_WAIT, oldMessages, moveHistory, historyTranscript } from "./history.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);
async function setup(n: number) {
  const h = await chatHome();
  const { id: person, discord: chat } = await h.person("Mara Lind", { discord: "4242" });
  setting(h, { oldHistory: "on", historyMessages: 30 });
  const at = new Date(h.t.clock.now().getTime() - 400 * 86_400_000);
  await h.sql`insert into messages (chat, person, platform_id, text, answer, received_at, acked_at, started_at, answered_at, delivered_at)
    select ${chat!.id}, ${person}, 'recipe-' || n, 'Recipe ' || n, 'Saved', ${at}, ${at}, ${at}, ${at}, ${at} from generate_series(1, ${n}) n`;
  await h.sql`insert into posts (message, chat, platform_id, kind, text, stored_at, next_try_at, delivered_at, own_answer)
    select id, chat, 'answer-' || id, 'answer', answer, ${at}, ${at}, ${at}, true from messages`;
  await h.sql`insert into files (message, ref, kind, name, path, description)
    select id, 'photo-' || id, 'photo', 'recipe.jpg', 'saved-photo', 'Apples ' || id from messages`;
  await h.sql`insert into voices (file, state, words, next_try_at) select id, 'done', 'Spoken recipe ' || id, ${at} from files`;
  await h.sql`update chats set harvested_to = (select max(id) from messages)`;
  for (const table of ["messages", "posts", "files", "voices"]) await h.sql.unsafe(`analyze ${table}`);
  return { h, chat: chat!, settings: readSettings(h.t.home.settings).settings };
}

test("[X25][MS04] large history moves in bounded transactions and intake never waits behind a busy mover", async () => {
  const { h, chat, settings } = await setup(10_000);
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(rows).toHaveLength(9_970);
  const writer = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(r => { release = r; });
  const ready = new Promise<void>(r => { entered = r; });
  const writing = writer.begin(async tx => {
    await tx`update chats set name = name where id = ${chat.id}`;
    entered();
    await held;
  });
  await ready;
  const moving = moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now());
  try {
    // A blocked batch waits once with no lock held and tries again; the mover never waits on the writer itself.
    const outcome = await Promise.race([moving.then(() => "done"), Bun.sleep(HISTORY_FLOOR_WAIT + 700).then(() => "blocked")]);
    expect(outcome).toBe("done");
  } finally { release(); await writing; await moving; await writer.close(); }
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(0);
  // An audit trigger records how many messages each transaction changed, without mocking the mover.
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
  await admin`create table move_sizes (tx bigint, n int)`;
  await admin`grant select, insert on move_sizes to public`;
  await admin.unsafe(`create function count_moves() returns trigger language plpgsql as $$ begin
    insert into move_sizes select txid_current(), count(*) from changed where moved_at is not null; return null; end $$`);
  await admin.unsafe(`create trigger count_moves after update on messages referencing new table as changed for each statement execute function count_moves()`);
  } finally { await admin.close(); }
  await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now());
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(9_970);
  expect(Number((await h.sql`select max(n) as n from (select sum(n) as n from move_sizes group by tx) sizes`)[0].n)).toBeLessThanOrEqual(HISTORY_BATCH);
}, 180_000);

test("[X25][BK03] a nightly transcript reads ten thousand messages and media without per-message scans", async () => {
  const { h } = await setup(10_000);
  const start = performance.now();
  const transcript = await h.sql.begin(async tx => {
    await tx`set local statement_timeout = '2500ms'`;
    return historyTranscript(tx as unknown as typeof h.sql);
  });
  expect(transcript).toHaveLength(10_000);
  expect(transcript[0]!.text).toContain("Spoken recipe 1");
  expect(transcript.at(-1)!.text).toContain("Apples 10000");
  expect(performance.now() - start).toBeLessThan(4000);
}, 180_000);

test("[X25][MS04] expensive child work rolls back promptly without losing any readable content", async () => {
  const { h, settings } = await setup(40);
  const captured = await oldMessages(h.sql, settings, h.t.clock.now());
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    await admin.unsafe(`create function slow_history_file() returns trigger language plpgsql as $$ begin perform pg_sleep(1); return new; end $$`);
    await admin.unsafe(`create trigger slow_history_file before update on files for each row execute function slow_history_file()`);
    const start = performance.now();
    await moveHistory(h.sql, h.t.home.settings, captured, h.t.clock.now());
    // Three attempts, ten rows, the floor of five and that floor once more after its wait, each stopped by its own deadline.
    expect(performance.now() - start).toBeLessThan(1000 + HISTORY_FLOOR_WAIT);
    expect((await h.sql`select count(*)::int as n from messages where text <> '' and moved_at is null`)[0].n).toBe(40);
    expect((await h.sql`select count(*)::int as n from voices where words is not null`)[0].n).toBe(40);
    expect((await h.sql`select count(*)::int as n from posts`)[0].n).toBe(40);
    await admin.unsafe(`drop trigger slow_history_file on files`);
    await moveHistory(h.sql, h.t.home.settings, captured, h.t.clock.now());
    expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(10);
  } finally { await admin.close(); }
}, 180_000);

test("[X25] a batch too slow for its deadline shrinks and still moves history that night", async () => {
  const { h, settings } = await setup(80);
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(rows).toHaveLength(50);
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    // A machine slow enough that a full batch, or even a dozen rows, misses the deadline, while a few rows fit.
    await admin.unsafe(`create function slow_history_row() returns trigger language plpgsql as $$ begin perform pg_sleep(0.015); return new; end $$`);
    await admin.unsafe(`create trigger slow_history_row before update on messages for each row execute function slow_history_row()`);
    await admin`create table move_sizes (tx bigint, n int)`;
    await admin`grant select, insert on move_sizes to public`;
    await admin.unsafe(`create function count_moves() returns trigger language plpgsql as $$ begin
      insert into move_sizes select txid_current(), count(*) from changed where moved_at is not null; return null; end $$`);
    await admin.unsafe(`create trigger count_moves after update on messages referencing new table as changed for each statement execute function count_moves()`);
    await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  } finally { await admin.close(); }
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBeGreaterThan(0);
  const largest = Number((await h.sql`select max(n) as n from (select sum(n) as n from move_sizes group by tx) sizes`)[0].n);
  expect(largest).toBeGreaterThanOrEqual(HISTORY_FLOOR);
  expect(largest).toBeLessThan(HISTORY_BATCH);
}, 180_000);

test("[X25][MS31] captured rows are rechecked for new replies and changed child content", async () => {
  const { h, chat, settings } = await setup(50);
  const captured = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(captured).toHaveLength(20);
  await h.sql`insert into messages (chat, person, platform_id, text, reply_to, received_at)
    values (${chat.id}, ${chat.person}, 'late-reply', 'Read that answer again', 'answer-1', ${h.t.clock.now()})`;
  await h.sql`update files set description = 'A changed recipe description' where message = 2`;
  await moveHistory(h.sql, h.t.home.settings, captured, h.t.clock.now());
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(18);
  expect((await h.sql`select text from messages where id = 1`)[0].text).toBe("Recipe 1");
  expect((await h.sql`select text from posts where message = 1`)[0].text).toBe(line("settingsSaved"));
  expect((await h.sql`select description from files where message = 2`)[0].description).toBe("A changed recipe description");
}, 180_000);


test("[X25][MS04] one night moves twenty thousand messages beside eight thousand open questions", async () => {
  const { h, chat, settings } = await setup(20_000);
  const at = new Date(h.t.clock.now().getTime() - 400 * 86_400_000);
  await h.sql`insert into questions (chat, person, kind, shows, buttons, state, asked_at, subject)
    select ${chat.id}, ${chat.person}, case when n % 2 = 0 then 'zone-undo' else 'sync-merge' end,
      'Undo recipe ' || n, '[]', 'open', ${at}, jsonb_build_object('commit', 'recipe-' || n) from generate_series(1, 8000) n`;
  await h.sql`analyze questions`;
  const started = performance.now();
  const rows = await h.sql.begin(async tx => {
    await tx`set local statement_timeout = '5s'`;
    return oldMessages(tx as unknown as typeof h.sql, settings, h.t.clock.now());
  });
  expect(rows).toHaveLength(19_970);
  await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(19_970);
  expect((await h.sql`select count(*)::int as n from questions where state = 'open'`)[0].n).toBe(8000);
  expect(performance.now() - started).toBeLessThan(60_000);
}, 180_000);

test("[X25] a slow chat is logged once and skipped while the next chat moves that night", async () => {
  const { h, chat, settings } = await setup(250);
  const other = await h.chat(chat.person!, "discord", "Recipes");
  const at = new Date(h.t.clock.now().getTime() - 400 * 86_400_000);
  await h.sql`insert into messages (chat, person, platform_id, text, answer, received_at, acked_at, started_at, answered_at, delivered_at)
    select ${other.id}, ${chat.person}, 'other-' || n, 'Other recipe', 'Saved', ${at}, ${at}, ${at}, ${at}, ${at} from generate_series(1, 50) n`;
  await h.sql`update chats set harvested_to = (select max(id) from messages where chat = chats.id)`;
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    await admin.unsafe(`create function slow_history_chat() returns trigger language plpgsql as $$ begin
      if old.chat = ${Number(chat.id)} then perform pg_sleep(1); end if; return new; end $$`);
    await admin.unsafe(`create trigger slow_history_chat before update on messages for each row execute function slow_history_chat()`);
    await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  } finally { await admin.close(); }
  expect((await h.sql`select count(*)::int as n from messages where chat = ${chat.id} and moved_at is not null`)[0].n).toBe(0);
  expect((await h.sql`select count(*)::int as n from messages where chat = ${other.id} and moved_at is not null`)[0].n).toBe(20);
  const log = readFileSync(join(h.t.home.logs, "hub.log"), "utf8");
  expect(log.split("will move in a later backup")).toHaveLength(2);
  expect(log).toContain(chat.name);
  expect(log).toContain("220 entries are still waiting");
}, 180_000);

releaseTest("[X25][MS04] one night moves forty thousand messages whose agents sent files", async () => {
  const h = await chatHome();
  const { id: person, discord: chat } = await h.person("Mara Lind", { discord: "4242" });
  setting(h, { oldHistory: "on", historyMessages: 30 });
  const settings = readSettings(h.t.home.settings).settings;
  const at = new Date(h.t.clock.now().getTime() - 400 * 86_400_000);
  // Every message as a finished turn writes it: its answer post, its turn record with events and its settled card.
  // One in ten carries a photo with voice words, and its agent sent a file with Send a file, which posts as an answer.
  await h.sql`insert into messages (chat, person, platform_id, text, answer, received_at, acked_at, started_at, answered_at, delivered_at)
    select ${chat!.id}, ${person}, 'recipe-' || n, 'Recipe ' || n, 'Saved', ${at}, ${at}, ${at}, ${at}, ${at} from generate_series(1, 40_000) n`;
  await h.sql`insert into posts (message, chat, platform_id, kind, text, stored_at, next_try_at, delivered_at, harvested, own_answer)
    select id, chat, 'answer-' || id, 'answer', answer, ${at}, ${at}, ${at}, true, true from messages`;
  await h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, events, ended, decided)
    select 'hub', id, chat, 'main', ${at}, '{}', 'claude', 'test', '[{"kind":"tool","name":"Read"}]', 'answered', 'answered' from messages`;
  await h.sql`insert into cards (message, chat, started_at, settled, shown) select id, chat, ${at}, true, '{"text":"Done"}' from messages`;
  await h.sql`insert into files (message, ref, kind, name, path, description)
    select id, 'photo-' || id, 'photo', 'recipe.jpg', 'saved-photo', 'Apples ' || id from messages where id % 10 = 0`;
  await h.sql`insert into voices (file, state, words, next_try_at) select id, 'done', 'Spoken recipe ' || id, ${at} from files`;
  await h.sql`insert into uploads (chat, message, name, photo, bytes, caption, stored_at)
    select chat, id, 'recipe.pdf', false, '\\x00ff'::bytea, 'The recipe card', ${at} from messages where id % 10 = 0`;
  await h.sql`insert into posts (message, chat, platform_id, kind, text, upload, stored_at, next_try_at, delivered_at, harvested)
    select message, chat, 'upload-' || id, 'answer', 'The recipe card', id, ${at}, ${at}, ${at}, true from uploads`;
  await h.sql`update chats set harvested_to = (select max(id) from messages)`;
  for (const table of ["messages", "posts", "turn_records", "cards", "files", "voices", "uploads"]) await h.sql.unsafe(`analyze ${table}`);
  const started = performance.now();
  const rows = await h.sql.begin(async tx => {
    // The dump holds this snapshot while it selects, so selection has a deadline of its own.
    await tx`set local statement_timeout = '8s'`;
    return oldMessages(tx as unknown as typeof h.sql, settings, h.t.clock.now());
  });
  expect(rows).toHaveLength(39_970);
  await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(39_970);
  expect((await h.sql`select count(*)::int as n from uploads where caption is null`)[0].n).toBe(3_997);
  expect(performance.now() - started).toBeLessThan(60_000);
}, 300_000);

test("[X25][MS04] questions move in full batches beside twenty thousand finished workers and council seats", async () => {
  const { h, chat, settings } = await setup(20_000);
  const at = new Date(h.t.clock.now().getTime() - 400 * 86_400_000);
  await h.sql`insert into questions (chat, person, kind, shows, buttons, state, asked_at, done_at)
    select ${chat.id}, ${chat.person}, 'delete', 'Delete recipe ' || n, '[]', 'withdrawn', ${at}, ${at} from generate_series(1, 10_000) n`;
  await h.sql`update questions set harvested = state || ':' || version, shown = state || ':' || version`;
  const [first, second] = (await h.sql`select id from questions order by id limit 2`).map((q: { id: number }) => Number(q.id));
  // As finished workers and seats are left: nothing asked, nothing waited on. Workers stay until their chat is deleted.
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asked_at, state, council, seat)
    select ${chat.id}, 'helper-' || n, 'Plan meals', 'claude', 'test', 'main', ${at}, 'done',
      case when n % 2 = 0 then n / 2 end, case when n % 2 = 0 then 1 end from generate_series(1, 20_000) n`;
  // One worker still waits on a question it asked, and one seat's question is still about it.
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asked_at, state, asking)
    values (${chat.id}, 'helper-waiting', 'Plan meals', 'claude', 'test', 'main', ${at}, 'working', array[${first!}]::bigint[])`;
  await h.sql`insert into workers (chat, name, task, preset, model, machine, asked_at, state, council, seat, asked)
    values (${chat.id}, 'seat-asking', 'Which soup?', 'claude', 'test', 'main', ${at}, 'working', 1, 2, ${second!})`;
  for (const table of ["questions", "workers"]) await h.sql.unsafe(`analyze ${table}`);
  const rows = await h.sql.begin(async tx => {
    await tx`set local statement_timeout = '5s'`;
    return oldMessages(tx as unknown as typeof h.sql, settings, h.t.clock.now());
  });
  expect(rows.filter(r => r.kind === "question")).toHaveLength(9_998);
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    // Every batch that moves stamps its chat once; a batch shrunk for its deadline shows as more transactions.
    await admin`create table move_batches (tx bigint)`;
    await admin`grant select, insert on move_batches to public`;
    await admin.unsafe(`create function count_batches() returns trigger language plpgsql as $$ begin
      insert into move_batches values (txid_current()); return null; end $$`);
    await admin.unsafe(`create trigger count_batches after update on chats for each statement execute function count_batches()`);
  } finally { await admin.close(); }
  await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(19_970);
  expect((await h.sql`select id from questions order by id`).map((q: { id: number }) => Number(q.id))).toEqual([first, second]);
  expect((await h.sql`select count(distinct tx)::int as n from move_batches`)[0].n).toBe(Math.ceil(rows.length / HISTORY_BATCH));
}, 300_000);

test("[X25] the smallest batch, still too slow once, waits and is tried once more before its chat waits a night", async () => {
  const { h, settings } = await setup(80);
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(rows).toHaveLength(50);
  // Every attempt, from the first batch down to the smallest, holds the chat's first row; each stalls on it once.
  let attempts = 1;
  for (let n = Math.min(rows.length, HISTORY_BATCH); n > HISTORY_FLOOR; attempts++) n = Math.max(HISTORY_FLOOR, Math.floor(n / 2));
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    // A sequence counts the stalls, as it is not undone with the batch it slows.
    await admin`create sequence stalls`;
    await admin`grant usage on sequence stalls to public`;
    await admin.unsafe(`create function stall_history_row() returns trigger language plpgsql as $$ begin
      if new.id = ${Number(rows[0]!.id)} then if nextval('stalls') <= ${attempts} then perform pg_sleep(1); end if; end if; return new; end $$`);
    await admin.unsafe(`create trigger stall_history_row before update on messages for each row execute function stall_history_row()`);
    await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  } finally { await admin.close(); }
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(50);
  expect(readFileSync(join(h.t.home.logs, "hub.log"), "utf8")).not.toMatch(lineLike("backupHistoryDeferred"));
}, 180_000);

releaseTest("[X25] a slowed machine with passing stalls moves a twenty-thousand-message General in about full batches", async () => {
  const { h, settings } = await setup(20_000);
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(rows).toHaveLength(19_970);
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    // Each row costs a little, and every thousandth row stalls past any batch's deadline, as a busy disk or a
    // neighbour's burst would. The sequence keeps counting across the batches the stalls roll back.
    await admin`create sequence ticks`;
    await admin`grant usage on sequence ticks to public`;
    await admin.unsafe(`create function slow_machine() returns trigger language plpgsql as $$
      declare t bigint := nextval('ticks'); begin
      if t % 1000 = 0 then perform pg_sleep(1); elsif t % 10 = 0 then perform pg_sleep(0.001); end if; return new; end $$`);
    await admin.unsafe(`create trigger slow_machine before update on messages for each row execute function slow_machine()`);
    await admin`create table move_batches (tx bigint)`;
    await admin`grant select, insert on move_batches to public`;
    await admin.unsafe(`create function count_batches() returns trigger language plpgsql as $$ begin
      insert into move_batches values (txid_current()); return null; end $$`);
    await admin.unsafe(`create trigger count_batches after update on chats for each statement execute function count_batches()`);
  } finally { await admin.close(); }
  // The night's budget: one run of the mover, finished in a minute.
  const started = performance.now();
  await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  expect(performance.now() - started).toBeLessThan(60_000);
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBeGreaterThan(rows.length * 0.9);
  // Every stall costs a half batch before the size grows back: never the hundreds of small batches of a size that stays down.
  expect((await h.sql`select count(distinct tx)::int as n from move_batches`)[0].n).toBeLessThan(Math.ceil(rows.length / HISTORY_BATCH) * 1.5);
}, 300_000);

releaseTest("[X25] on a machine slow for every row the batch settles at a size that fits and does not keep failing its double", async () => {
  // Machines of several speeds, each slow for every row: somewhere in this range a dozen rows fit the deadline easily
  // while two dozen do not.
  for (const perRow of [0.0045, 0.005, 0.0055, 0.006, 0.0065, 0.007]) {
    const { h, settings } = await setup(230);
    const rows = await oldMessages(h.sql, settings, h.t.clock.now());
    expect(rows).toHaveLength(200);
    const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
    try {
      await admin.unsafe(`create function slow_history_row() returns trigger language plpgsql as $$ begin perform pg_sleep(${perRow}); return new; end $$`);
      await admin.unsafe(`create trigger slow_history_row before update on messages for each row execute function slow_history_row()`);
      // Every attempt that reaches its messages ticks a sequence, which its rollback does not undo.
      await admin`create sequence tries`;
      await admin`grant usage, select on sequence tries to public`;
      await admin.unsafe(`create function count_try() returns trigger language plpgsql as $$ begin perform nextval('tries'); return null; end $$`);
      await admin.unsafe(`create trigger count_try before update on messages for each statement execute function count_try()`);
      await admin`create table move_batches (tx bigint)`;
      await admin`grant select, insert on move_batches to public`;
      await admin.unsafe(`create function count_batches() returns trigger language plpgsql as $$ begin
        insert into move_batches values (txid_current()); return null; end $$`);
      await admin.unsafe(`create trigger count_batches after update on chats for each statement execute function count_batches()`);
    } finally { await admin.close(); }
    await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
    expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(200);
    const failed = Number((await h.sql`select last_value from tries`)[0].last_value) - (await h.sql`select count(distinct tx)::int as n from move_batches`)[0].n;
    // The way down fails (a hundred, fifty, twenty-five, a dozen rows), and at most a rare double after it, never one per batch.
    expect([perRow, failed <= 6]).toEqual([perRow, true]);
  }
}, 300_000);

/** A writer's transaction on a chat row, which keeps the mover from its tables until `release`. */
async function writerOn(h: Awaited<ReturnType<typeof setup>>["h"], chat: number) {
  const writer = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(r => { release = r; });
  const ready = new Promise<void>(r => { entered = r; });
  const writing = writer.begin(async tx => {
    await tx`update chats set name = name where id = ${chat}`;
    entered();
    await held;
  });
  await ready;
  return { release, done: async () => { release(); await writing; await writer.close(); } };
}
const deferrals = (h: Awaited<ReturnType<typeof setup>>["h"]) => {
  try { return readFileSync(join(h.t.home.logs, "hub.log"), "utf8").split("will move in a later backup").length - 1; }
  catch { return 0; }
};

test("[X25] a batch a busy writer blocks waits with no lock held and is tried once more before its chat waits a night", async () => {
  const { h, chat, settings } = await setup(80);
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(rows).toHaveLength(50);
  // A turn's transaction longer than the mover's lock wait, which ends well inside the mover's one wait.
  const writer = await writerOn(h, Number(chat.id));
  const passing = Bun.sleep(HISTORY_FLOOR_WAIT / 2).then(() => writer.release());
  try { await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log); }
  finally { await passing; await writer.done(); }
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(50);
  expect(deferrals(h)).toBe(0);
}, 180_000);

test("[X25] each chat a busy writer blocks gets its own wait, so the writer outlasting one chat's tries leaves the next chat its own", async () => {
  const { h, chat, settings } = await setup(80);
  const other = await h.chat(chat.person!, "discord", "Recipes");
  const at = new Date(h.t.clock.now().getTime() - 400 * 86_400_000);
  await h.sql`insert into messages (chat, person, platform_id, text, answer, received_at, acked_at, started_at, answered_at, delivered_at)
    select ${other.id}, ${chat.person}, 'other-' || n, 'Other recipe', 'Saved', ${at}, ${at}, ${at}, ${at}, ${at} from generate_series(1, 50) n`;
  await h.sql`update chats set harvested_to = (select max(id) from messages where chat = chats.id)`;
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(rows).toHaveLength(70);
  // The writer holds through the first chat's two tries and lets go soon after, inside the next chat's wait.
  const writer = await writerOn(h, Number(chat.id));
  const moving = moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  try {
    while (deferrals(h) === 0) await Bun.sleep(10);
    await Bun.sleep(150);
  } finally { await writer.done(); await moving; }
  expect(deferrals(h)).toBe(1);
  // The mover takes the chats in the order their rows came; the first waited a night, the second moved in full.
  const first = Number(rows[0]!.chat), second = Number(rows.find(r => Number(r.chat) !== first)!.chat);
  const moved = await h.sql`select chat, count(*)::int as n from messages where moved_at is not null group by chat`;
  expect(moved.map((r: { chat: number; n: number }) => [Number(r.chat), r.n])).toEqual([[second, rows.filter(r => Number(r.chat) === second).length]]);
}, 180_000);

/** Each batch's update of messages takes a while, so a move of many batches is still running when it is stopped. */
async function slowBatches(h: Awaited<ReturnType<typeof setup>>["h"]) {
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    await admin.unsafe(`create function slow_history_batch() returns trigger language plpgsql as $$ begin perform pg_sleep(0.05); return null; end $$`);
    await admin.unsafe(`create trigger slow_history_batch before update on messages for each statement execute function slow_history_batch()`);
  } finally { await admin.close(); }
}
/** Stops the move once its first batch has committed, as seen from a connection of its own. */
async function stopAfterFirstBatch(h: Awaited<ReturnType<typeof setup>>["h"], stop: AbortController) {
  const watcher = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  try {
    while ((await watcher`select count(*)::int as n from messages where moved_at is not null`)[0].n === 0) await Bun.sleep(5);
    stop.abort();
    return performance.now();
  } finally { await watcher.close(); }
}

test("[X25] a stop is taken between batches: what moved stays moved and the rest waits for the next night", async () => {
  const { h, settings } = await setup(3_030);
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  expect(rows).toHaveLength(3_000);
  await slowBatches(h);
  const stop = new AbortController();
  const moving = moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log, stop.signal);
  const stopped = await stopAfterFirstBatch(h, stop);
  await moving;
  // At most the batch already running finishes after the stop, inside its own deadline.
  expect(performance.now() - stopped).toBeLessThan(400);
  const moved = (await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n;
  expect(moved).toBeGreaterThan(0);
  expect(moved).toBeLessThan(3_000);
  expect(deferrals(h)).toBe(0);
  await moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log);
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(3_000);
}, 180_000);

test("[X25] a stop during a blocked batch's wait ends the wait and the move at once", async () => {
  const { h, chat, settings } = await setup(80);
  const rows = await oldMessages(h.sql, settings, h.t.clock.now());
  const writer = await writerOn(h, Number(chat.id));
  const stop = new AbortController();
  const started = performance.now();
  try {
    const moving = moveHistory(h.sql, h.t.home.settings, rows, h.t.clock.now(), h.t.log, stop.signal);
    await Bun.sleep(100);
    stop.abort();
    await moving;
  } finally { await writer.done(); }
  // The first try fails within its 25 ms lock wait; the stop comes inside the wait that follows and ends it.
  expect(performance.now() - started).toBeLessThan(HISTORY_FLOOR_WAIT - 100);
  expect((await h.sql`select count(*)::int as n from messages where moved_at is not null`)[0].n).toBe(0);
  // A stop is not a deferral: nothing is logged, and the next night tries again.
  expect(deferrals(h)).toBe(0);
}, 180_000);

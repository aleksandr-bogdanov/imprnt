import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { chatHome, setting } from "../chat/test-chats.ts";
import { readSettings } from "../settings/settings.ts";
import { expireChartFacts } from "../grafana/grafana.ts";
import { oldMessages, moveHistory } from "./history.ts";
import { until } from "../chat/test-lifecycle.ts";
import { connect } from "../store/postgres.ts";
import { ADMIN_LOGIN } from "../home.ts";

afterEach(doneAll, 60_000);

test("[X25][GF18][MS04] later archival never renews expired chart facts or deletes their stamps", async () => {
  const h = await chatHome();
  const { id: person, discord: chat } = await h.person("Mara Lind", { discord: "4242" });
  setting(h, { oldHistory: "on", historyMessages: 0, historyHours: 0 });
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const add = async (label: string, at: Date) => {
    const [m] = await h.sql`insert into messages (chat, person, platform_id, text, answer, received_at, acked_at, started_at, answered_at, delivered_at)
      values (${chat!.id}, ${person}, ${label}, ${label}, 'Saved', ${at}, ${at}, ${at}, ${at}, ${at}) returning id`;
    await h.sql`insert into turns (at, preset_id, engine, model, input_tokens, output_tokens, cost, chat, ended)
      values (${at}, ${label}, 'claude-code', 'test', 10, 20, 0.25, ${chat!.id}, 'answered')`;
    await h.sql`update chats set harvested_to = ${m.id} where id = ${chat!.id}`;
    return Number(m.id);
  };
  const move = async (at: Date) => {
    const rows = await oldMessages(h.sql, readSettings(h.t.home.settings).settings, at);
    expect(rows).toHaveLength(1);
    await moveHistory(h.sql, h.t.home.settings, rows, at, h.t.log);
  };
  const firstMove = ago(3 * 365);
  const old = await add("Old recipe", ago(4 * 365));
  await move(firstMove);
  expect(await h.sql`select 1 from hub_v1_turns`).toHaveLength(0);
  expect(await h.sql`select 1 from hub_v1_answers`).toHaveLength(0);
  const [stamp] = await h.sql`select * from turns where preset_id = 'Old recipe'`;
  await expireChartFacts(h.sql);
  expect(await h.sql`select * from turns where preset_id = 'Old recipe'`).toEqual([stamp]);
  const fresh = await add("Recent recipe", ago(100));
  await move(now);
  expect((await h.sql`select moved_at from messages where id = ${fresh}`)[0].moved_at).toEqual(now);
  expect(await h.sql`select * from turns where preset_id = 'Old recipe'`).toEqual([stamp]);
  expect(await h.sql`select input_tokens::int as input_tokens from hub_v1_turns`).toEqual([{ input_tokens: 10 }]);
  expect(await h.sql`select 1 from hub_v1_answers`).toHaveLength(1);
  // A platform quotation can reload old content. Clearing it again keeps its first move stamp.
  await h.sql`update messages set text = 'Quoted recipe' where id = ${old}`;
  await move(now);
  expect((await h.sql`select moved_at from messages where id = ${old}`)[0].moved_at).toEqual(firstMove);
  await expireChartFacts(h.sql);
  expect(await h.sql`select * from turns where preset_id = 'Old recipe'`).toEqual([stamp]);
  expect(await h.sql`select 1 from turns`).toHaveLength(2);
  expect(await h.sql`select 1 from hub_v1_turns`).toHaveLength(1);
}, 180_000);

test("[GF18][X25] a turn's chart numbers stay while its own message is live, after older history of its chat moved", async () => {
  const h = await chatHome();
  const { discord: chat } = await h.person("Mara Lind", { discord: "4242" });
  setting(h, { oldHistory: "on", historyMessages: 1, historyHours: 0, compaction: "off" });
  h.script({ steps: [{ text: "Saved" }] });
  await h.start();
  for (const text of ["First recipe", "Second recipe"]) {
    const sent = h.discord.say(chat!.place, "4242", text);
    expect(await until(h, async () => (await h.message(sent.id))?.delivered_at != null)).toBe(true);
  }
  expect(await until(h, async () => (await h.sql`select 1 from cards where not settled`).length === 0)).toBe(true);
  await h.stop({ endTurns: true });
  // Each turn names the message it answered.
  const turns = await h.sql`select t.message from turns t join messages m on m.id = t.message order by m.id`;
  expect(turns).toHaveLength(2);
  // Both exchanges are four years old; a move three years ago took the first and kept the second for a fresh session.
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const old = ago(4 * 365);
  // Stamps are written once, so only the database's owner can age them, with its triggers off for this session.
  const admin = connect(h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    await admin`set session_replication_role = replica`;
    await admin`update messages set sent_at = ${old}, received_at = ${old}, acked_at = ${old}, started_at = ${old}, answered_at = ${old}, delivered_at = ${old}`;
  } finally { await admin.close(); }
  await h.sql`update turns set at = ${old}`;
  await h.sql`update posts set stored_at = ${old}, delivered_at = ${old}, harvested = true`;
  await h.sql`update chats set harvested_to = (select max(id) from messages where chat = chats.id)`;
  const moved = ago(3 * 365);
  const rows = await oldMessages(h.sql, readSettings(h.t.home.settings).settings, moved);
  expect(rows.filter(r => r.kind === "message")).toHaveLength(1);
  await moveHistory(h.sql, h.t.home.settings, rows, moved, h.t.log);
  const [first, second] = (await h.sql`select id, moved_at from messages order by id`) as { id: number; moved_at: Date | null }[];
  expect(first!.moved_at).toEqual(moved);
  expect(second!.moved_at).toBeNull();
  // Past Keep chart history for the moved message's turn is left out; the live message's turn still counts.
  expect(await h.sql`select 1 from hub_v1_turns where at < ${ago(365)}`).toHaveLength(1);
  expect(await h.sql`select 1 from turns where at < ${ago(365)}`).toHaveLength(2);
}, 180_000);

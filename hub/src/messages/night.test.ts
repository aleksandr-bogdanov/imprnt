import { basename } from "node:path";
import { afterEach, expect, test } from 'bun:test';
import { household, ownTurn, tool, startLife, until } from '../chat/test-lifecycle.ts';
import { doneAll } from '../test-home.ts';
import { eraseChat } from '../chat/lifecycle.ts';
import { reportIfReady } from '../workers/workers.ts';
import { newWaits, keepWaits, heldMessages, shown } from './messages.ts';
import { openApps } from '../chat/runtime.ts';

afterEach(doneAll, 60_000);
const SLOW = 120_000;

async function pair() {
  const { h, mara } = await household({ start: false });
  const from = await h.chat(mara.id, 'discord', 'Recipes');
  const to = await h.chat(mara.id, 'discord', 'Garden');
  return { h, mara, from, to };
}

test("[AM14][AM15] a worker report retains its asker's errand priority after the chain's first chat is deleted", async () => {
  const { h, mara, from, to } = await pair();
  const sam = await h.person('Sam Reed', { discord: '222' });
  const first = await h.chat(mara.id, 'discord', 'Planning');
  await ownTurn(h, first.id, sam.id);
  const [origin] = await h.sql`select id from messages where chat = ${first.id}`;
  const ctx = await ownTurn(h, from.id, sam.id);
  await h.sql`insert into in_touch (machine, at, logins) values (${h.t.machine}, ${h.t.clock.now()}, ${h.sql.array(['claude-code'], 'text')})`;
  expect((await tool(ctx, 'hub_worker', { action: 'start', task: 'Count pots' })).refused).toBe(false);
  const [w] = await h.sql`select id from workers`;
  await h.sql`update workers set chain = ${origin.id}, state = 'done', report = 'Twelve pots', ended_at = ${h.t.clock.now()} where id = ${w.id}`;
  await h.sql.begin(tx => reportIfReady(tx, Number(w.id), h.t.clock.now()));
  await h.sql.begin(tx => eraseChat(tx, first.id));
  await h.sql`update turn_records set ended = 'answered', decided = 'answered' where chat = ${from.id}`;
  const [report] = await h.sql`select id from messages where kind = 'worker'`;
  // The chat's engine, kept running, takes the report as its next turn.
  await h.sql`insert into turn_records (owner, message, chat, machine, started_at, preset, preset_id, model, folder)
    values ('message', ${report.id}, ${from.id}, 'elsewhere', ${h.t.clock.now()}, ${{engine: 'claude-code'}}, 'test', 'test', ${basename(ctx.folder!)})`;
  expect((await tool(ctx, 'hub_message', { action: 'send', target: to.name, text: 'Twelve pots' })).refused).toBe(false);
  const [sent] = await h.sql`select kind, asked_by from messages where chat = ${to.id}`;
  expect(sent.kind).toBe('errand');
  expect(Number(sent.asked_by)).toBe(sam.id);
}, SLOW);

for (const kind of ['errand', 'agent']) test(`[AM30][MS15][X19] ${kind} waiting lines follow the machine and never restore Withdraw after it was read`, async () => {
  const { h, mara, from, to } = await pair();
  await h.sql`update chats set machine = 'attic' where id = ${to.id}`;
  const [m] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at, from_chat, from_name, from_person, from_person_name, asked_by)
    values (${to.id}, 'agent', ${kind}, 'Count pots', ${h.t.clock.now()}, ${from.id}, ${from.name}, ${mara.id}, 'Mara Lind', ${mara.id}) returning id`;
  const d = { ...h.t, sql: h.sql, settingsFile: h.t.home.settings, apps: await openApps(h.t.home, h.sql) };
  await newWaits(d); await keepWaits(d, from.id);
  expect((await h.sql`select reason from message_waits where message = ${m.id}`)[0].reason.key).toBe('waitMachine');
  // Its From post is the durable fact that it reached the target; a recovered carry-on can still wait on that machine.
  await h.sql.begin(tx => shown(tx, d.apps.discord, to, { id: m.id, text: 'Count pots' }, h.t.clock.now()));
  await h.sql`update messages set outcome = 'cut' where id = ${m.id}`;
  const [carry] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at, carry_of)
    values (${to.id}, 'carry', 'carry-on', 'Continue', ${h.t.clock.now()}, ${m.id}) returning id`;
  await newWaits(d); await keepWaits(d, from.id);
  expect((await h.sql`select reason from message_waits where message = ${carry.id}`)[0]?.reason.key).toBe('waitMachine');
  const lines = h.discord.messages.filter(x => x.channel_id === from.place);
  expect(h.discord.buttons(lines.at(-1)!.id)).toEqual([]);
  await h.sql`insert into in_touch (machine, at) values ('attic', ${h.t.clock.now()})`;
  await h.sql`update messages set held = 'plan' where id = ${carry.id}`;
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', ${kind === 'agent' ? 90 : 100}, ${new Date(h.t.clock.now().getTime() + 3600000)}, ${h.t.clock.now()})`;
  await newWaits(d); await keepWaits(d, from.id);
  const [heldWait] = await h.sql`select reason, state from message_waits where message = ${carry.id}`;
  if (kind === 'errand') expect(heldWait.reason.key).toBe('waitPlan');
  else expect(heldWait.state).toBe('taken');
  await h.sql`delete from in_touch where machine = 'attic'`;
  await newWaits(d); await keepWaits(d, from.id);
  expect((await h.sql`select reason from message_waits where message = ${carry.id}`)[0].reason.key).toBe('waitMachine');
  expect(h.discord.buttons(h.discord.messages.filter(x => x.channel_id === from.place).at(-1)!.id)).toEqual([]);
  await h.sql`insert into in_touch (machine, at) values ('attic', ${h.t.clock.now()})`;
  await h.sql`update messages set held = null where id = ${carry.id}`;
  await h.sql`delete from windows`;
  await newWaits(d); await keepWaits(d, from.id);
  expect((await h.sql`select state from message_waits where message = ${carry.id}`)[0].state).toBe('taken');
}, SLOW);

test('[AM16][AM17][X35] a refused retry at the same reset never announces that reset twice', async () => {
  const { h, mara, from, to } = await pair();
  const reset = new Date(h.t.clock.now().getTime() + 3600000);
  const [m] = await h.sql`insert into messages (chat, platform_id, kind, text, received_at, from_chat, from_name, from_person, from_person_name, asked_by)
    values (${to.id}, 'background', 'agent', 'Count pots', ${h.t.clock.now()}, ${from.id}, ${from.name}, ${mara.id}, 'Mara Lind', ${mara.id}) returning id`;
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 90, ${reset}, ${h.t.clock.now()})`;
  await startLife(h);
  expect(await until(h, async () => (await heldMessages(h.sql)).length === 1)).toBe(true);
  await h.run(3);
  expect(h.discord.messages.filter(x => x.channel_id === from.place)).toHaveLength(1);
  h.script({ rateLimits: [{ status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset.getTime() / 1000 }], steps: [{ refuse: { claude: 'rate_limit' } }] });
  await h.sql`update windows set used = 10`;
  expect(await until(h, async () => (await h.sql`select 1 from turn_records where message = ${m.id} and ended = 'held'`).length > 0, 120)).toBe(true);
  await h.run(3);
  expect((await h.sql`select 1 from posts where chat = ${from.id} and kind = 'lineMessageHeld'`).length).toBe(1);
  expect(h.discord.messages.filter(x => x.channel_id === from.place)).toHaveLength(1);
  expect(await heldMessages(h.sql)).toHaveLength(1);
  h.script({ steps: [{ text: 'Done' }] });
  await h.sql`update windows set used = 10, resets_at = null`;
  expect(await until(h, async () => (await h.sql`select answer from messages where id = ${m.id}`)[0].answer === 'Done', 120)).toBe(true);
  expect(await heldMessages(h.sql)).toHaveLength(0);
}, SLOW);

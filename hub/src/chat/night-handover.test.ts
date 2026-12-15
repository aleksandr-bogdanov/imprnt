import { afterEach, expect, test } from 'bun:test';
import { household, FakeHarvester } from './test-lifecycle.ts';
import { setting } from './test-chats.ts';
import { request, type LifeDeps } from './lifecycle.ts';
import { compactions } from './compact.ts';
import { openApps } from './runtime.ts';
import { presetId } from '../engines/presets.ts';
import { CLI, doneAll } from '../test-home.ts';

afterEach(doneAll, 60_000);

for (const stage of ['harvest', 'handover', 'admission']) test(`[X04][EN22][EN32][X35] a fallback ${stage} refusal explains its own setup's hold once in the waiting chat`, async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, 'discord', 'Recipes');
  const fallback = { engine: 'codex', provider: 'openai', model: 'gpt-5.5', effort: 'medium', pays: 'plan' } as const;
  const { readSettings } = await import('../settings/settings.ts');
  const own = readSettings(h.t.home.settings).agents.presets[0]!;
  setting(h, { presets: [own, fallback], household: presetId(own), people: { [mara.id]: { fallback: presetId(fallback) } } });
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 3600000)}, ${h.t.clock.now()})`;
  const id = await request(h.sql, { chat: chat.id, kind: 'change', args: { fallback: 'on', preset: presetId(fallback), harvest: true }, at: h.t.clock.now() });
  await h.sql`update requests set step = 'harvesting' where id = ${id}`;
  const harvester = new FakeHarvester();
  if (stage === 'harvest') harvester.refused = 'login';
  if (stage === 'handover') h.script({ steps: [{ refuse: { codex: 'unexpected status 401 Unauthorized: no login' } }] });
  if (stage === 'admission') await h.sql`insert into logins (provider, login, machine, state, retry_at) values ('codex', 'household', ${h.t.machine}, 'broken', ${new Date(h.t.clock.now().getTime() + 600000)})`;
  const d: LifeDeps = { ...h.t, sql: h.sql, apps: await openApps(h.t.home, h.sql), harvester, ending: new AbortController().signal,
    turn: { ...h.t, sql: h.sql, hub: { bun: process.execPath, cli: CLI } } };
  const pass = async () => { const runs: Promise<unknown>[] = []; await compactions(d, (_key, fn) => { runs.push(fn()); }); await Promise.all(runs); };
  await pass();
  const lines = async () => await h.sql`select text from posts where chat = ${chat.id} and kind = 'lineSetupChangeHeld'`;
  expect((await lines()).map((x: { text: string }) => x.text).join('\n')).toContain('signed out. Sign in again');
  expect((await h.sql`select state from requests where id = ${id}`)[0].state).toBe('open');
  await pass(); await pass();
  expect(await lines()).toHaveLength(1);
  expect((await h.sql`select changing from chats where id = ${chat.id}`)[0].changing).toBe(true);
}, 120_000);

test('[LG08][CH49] a refused compact harvest keeps its existing pending retry', async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, 'discord', 'Recipes');
  const id = await request(h.sql, { chat: chat.id, kind: 'compact', args: { harvest: true }, at: h.t.clock.now() });
  await h.sql`update requests set step = 'harvesting' where id = ${id}`;
  const harvester = new FakeHarvester();
  harvester.refused = 'login';
  const runs: Promise<unknown>[] = [];
  await compactions({ ...h.t, sql: h.sql, apps: await openApps(h.t.home, h.sql), harvester, ending: new AbortController().signal,
    turn: { ...h.t, sql: h.sql, hub: { bun: process.execPath, cli: CLI } } }, (_key, fn) => { runs.push(fn()); });
  await Promise.all(runs);
  expect(harvester.runs).toHaveLength(1);
  expect((await h.sql`select state from requests where id = ${id}`)[0].state).toBe('open');
}, 120_000);

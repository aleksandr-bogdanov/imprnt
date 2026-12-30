import { afterEach, expect, test } from 'bun:test';
import { household, FakeHarvester, until } from './test-lifecycle.ts';
import { setting } from './test-chats.ts';
import { chooseSetup, request, type LifeDeps } from './lifecycle.ts';
import { compactions } from './compact.ts';
import { openApps } from './runtime.ts';
import { presetId } from '../engines/presets.ts';
import { CLI, doneAll } from '../test-home.ts';
import { line } from "../text/catalog.ts";

afterEach(doneAll, 60_000);

test("[CH43][CH44] a harvest that saves the remaining talk clears the question and lets the compact finish", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  const chat = mara.discord!;
  const m = h.discord.say(chat.place, "111", "Keep the garden plan");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  await request(h.sql, { chat: chat.id, kind: "compact", person: mara.id, at: h.t.clock.now() });
  const question = async () => (await h.sql`select platform_id from questions where kind = 'compact-first' and state = 'open'`)[0]?.platform_id;
  expect(await until(h, async () => !!await question())).toBe(true);
  const posted = await question();
  await request(h.sql, { chat: chat.id, kind: "harvest", args: { by: "daily" }, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await h.sql`select compacted_at from chats where id = ${chat.id}`)[0].compacted_at, 15)).toBe(true);
  expect(h.discord.messages.some(x => x.id === posted)).toBe(false);
  expect(harvester.runs).toHaveLength(1);
}, 120_000);

for (const stage of ['handover', 'admission']) test(`[X04][EN22][EN32][X35] a fallback ${stage} refusal explains its own setup's hold once in the waiting workers chat`, async () => {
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
  if (stage === 'handover') h.script({ steps: [{ refuse: { codex: 'unexpected status 401 Unauthorized: no account' } }] });
  if (stage === 'admission') await h.sql`insert into logins (provider, login, machine, state, retry_at) values ('codex', 'household', ${h.t.machine}, 'broken', ${new Date(h.t.clock.now().getTime() + 600000)})`;
  const d: LifeDeps = { ...h.t, sql: h.sql, apps: await openApps(h.t.home, h.sql), harvester, ending: new AbortController().signal,
    turn: { ...h.t, sql: h.sql, hub: { bun: process.execPath, cli: CLI } } };
  const pass = async () => { const runs: Promise<unknown>[] = []; await compactions(d, (_key, fn) => { runs.push(fn()); }); await Promise.all(runs); };
  await pass();
  const lines = async () => await h.sql`select text from posts where chat = ${chat.id} and kind = 'lineSetupChangeHeld'`;
  expect((await lines()).map((x: { text: string }) => x.text).join('\n')).toContain(line("waitLogin"));
  expect((await h.sql`select state from requests where id = ${id}`)[0].state).toBe('open');
  await pass(); await pass();
  expect(await lines()).toHaveLength(1);
  expect((await h.sql`select changing from chats where id = ${chat.id}`)[0].changing).toBe(true);
}, 120_000);

test('[LG08][CH49][HV07][VN34][VN13] a refused compact harvest reads late words at their recording time and a photo-only album, and stays pending', async () => {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, 'discord', 'Recipes');
  const at = h.t.clock.now(), sent = new Date(at.getTime() - 3_600_000);
  const [voice, follow, album] = await h.sql`insert into messages (chat, person, platform_id, text, received_at, sent_at, answer)
    values (${chat.id}, ${mara.id}, 'voice', '', ${at}, ${sent}, 'ok'), (${chat.id}, ${mara.id}, 'follow', 'Later', ${at}, ${at}, 'ok'),
           (${chat.id}, ${mara.id}, 'album', '', ${at}, ${at}, 'ok') returning id`;
  const [audio] = await h.sql`insert into files (message, ref, kind, name, path)
    values (${voice.id}, 'a', 'voice', 'note.ogg', '/audio/note.ogg'), (${album.id}, 'b', 'photo', 'side.jpg', '/photos/side.jpg'),
           (${album.id}, 'c', 'photo', 'front.jpg', '/photos/front.jpg') returning id`;
  await h.sql`insert into voices (file, state, words, went_on, went_with, next_try_at)
              values (${audio.id}, 'done', 'Plant beans', ${voice.id}, ${follow.id}, ${at})`;
  await h.sql`update chats set harvested_to = ${voice.id} where id = ${chat.id}`;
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
  const talk = harvester.runs[0]!.talk;
  expect(talk[0]!.text).toContain(sent.toISOString());
  expect(talk[0]!.text).toContain("Plant beans");
  expect(talk[1]!.text).toEqual(["side.jpg", "front.jpg"].map(name => line("agentFile", { kind: line("agentKindPhoto"), name, path: `/photos/${name}` })).join("\n"));
}, 120_000);

/** A talked-in chat on Claude Code whose plan is used up, with a Codex setup to change to, and one pass of the chats' conversation work. */
async function heldSetup(codexEffort = 'medium', move = false) {
  const { h, mara } = await household({ start: false });
  const chat = await h.chat(mara.id, 'discord', 'Recipes');
  await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, answer) values (${chat.id}, 'm1', ${mara.id}, 'person', 'Soup tonight.', ${h.t.clock.now()}, ${h.t.clock.now()}, 'Noted.')`;
  const codex = { engine: 'codex', provider: 'openai', model: 'gpt-5.5', effort: codexEffort, pays: 'plan' } as const;
  const { readSettings } = await import('../settings/settings.ts');
  const own = readSettings(h.t.home.settings).agents.presets[0]!;
  const low = { ...own, effort: 'low' };
  setting(h, { presets: [own, codex, low], household: presetId(own), ...(move ? { people: { [mara.id]: { fallback: presetId(codex) } } } : {}) });
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${new Date(h.t.clock.now().getTime() + 3600000)}, ${h.t.clock.now()})`;
  const d: LifeDeps = { ...h.t, sql: h.sql, apps: await openApps(h.t.home, h.sql), harvester: new FakeHarvester(), ending: new AbortController().signal,
    turn: { ...h.t, sql: h.sql, hub: { bun: process.execPath, cli: CLI } } };
  const pass = async () => { const runs: Promise<unknown>[] = []; await compactions(d, (_key, fn) => { runs.push(fn()); }); await Promise.all(runs); };
  const id = await request(h.sql, { chat: chat.id, kind: 'change', person: mara.id, args: move ? { fallback: 'on', preset: presetId(codex) } : { preset: presetId(codex) }, at: h.t.clock.now() });
  await h.sql`update requests set step = 'harvesting' where id = ${id}`;
  const lines = async (kind: string) => (await h.sql`select text from posts where chat = ${chat.id} and kind = ${kind}`).map((x: { text: string }) => x.text.replace(/^-# /, ''));
  return { h, mara, chat, codex, low, id, pass, lines };
}

for (const held of ['change', 'move']) test(`[EN15][BD54][EN32] a held ${held === 'move' ? 'move to the fallback' : 'change'} makes way for a newer setup choice, which applies: the chat is not locked behind it`, async () => {
  const { h, mara, chat, low, id, pass, lines } = await heldSetup('medium', held === 'move');
  // Codex's login is signed out: the handover cannot run on either setup, so the change is held.
  await h.sql`insert into logins (provider, login, machine, state, retry_at) values ('codex', 'household', ${h.t.machine}, 'broken', ${new Date(h.t.clock.now().getTime() + 600000)})`;
  await pass();
  expect(await lines('lineSetupChangeHeld')).toHaveLength(1);
  expect((await h.sql`select state from requests where id = ${id}`)[0].state).toBe('open');
  // A move the Hub asks by itself is no choice of the person's: it waits behind the held one and ends nothing.
  const back = await request(h.sql, { chat: chat.id, kind: 'change', args: { fallback: 'off' }, at: h.t.clock.now() });
  await pass();
  expect((await h.sql`select state from requests where id = ${id}`)[0].state).toBe('open');
  await h.sql`update requests set state = 'done' where id = ${back}`;
  // The person picks a preset with another effort on the chat's Board page instead.
  const newer = await chooseSetup(h.sql, { chat: chat.id, person: mara.id, args: { preset: presetId(low) }, at: h.t.clock.now() });
  await pass();
  expect((await h.sql`select state, step from requests where id = ${id}`)[0]).toEqual({ state: 'done', step: 'replaced' });
  await pass();
  expect((await h.sql`select state from requests where id = ${newer}`)[0].state).toBe('done');
  expect((await h.sql`select engine, preset, changing from chats where id = ${chat.id}`)[0]).toEqual({ engine: 'claude-code', preset: presetId(low), changing: false });
  expect(await lines('lineSetupChangeDone')).toEqual([line("lineSetupChangeDone", { chat: "Recipes", parts: "effort low" })]);
  // A replaced change says nothing of itself.
  expect(await lines('lineSetupChangeRefused')).toEqual([]);
}, 120_000);

test('[EN15][EN25] a change whose effort the engine refused ends with that cause, and its line never says a message is kept', async () => {
  const { h, chat, codex, id, pass, lines } = await heldSetup('xhigh');
  await h.sql`insert into turns (at, preset_id, engine, model, ended, reason) values (${h.t.clock.now()}, ${presetId(codex)}, 'codex', 'gpt-5.5', 'failed', ${line("turnEffort", { effort: "xhigh", model: "gpt-5.5" })})`;
  await pass();
  expect((await h.sql`select state from requests where id = ${id}`)[0].state).toBe('done');
  expect(await lines('lineSetupChangeRefused')).toEqual([line("lineSetupChangeRefused", { chat: "Recipes", reason: line("turnEffort", { effort: "xhigh", model: "gpt-5.5" }) })]);
  expect(await lines('lineSetupChangeHeld')).toEqual([]);
  // It never moved to Codex, and its chat takes turns again.
  expect((await h.sql`select engine, changing from chats where id = ${chat.id}`)[0]).toEqual({ engine: null, changing: false });
}, 120_000);

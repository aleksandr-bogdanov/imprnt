import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { presetId } from "../engines/presets.ts";
import { afterEach, expect, test } from "bun:test";
import { household, until } from "../chat/test-lifecycle.ts";
import { setting } from "../chat/test-chats.ts";
import { doneAll, onDone } from "../test-home.ts";
import { readSettings } from "../settings/settings.ts";
import { testBoard, textOf } from "./test-board.ts";
import { startJob, endJob, asJob } from "../chat/jobs.ts";
import { slotsFrom } from "../slots/slots.ts";
import { rigOf } from "../repair/test-repair.ts";
import { runCheck } from "../check.ts";
import { beat } from "../chat/cards.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);
const SLOW = 120_000;

test("[SL08][SL10][SR35] a supervisor with no chats runtime admits merge agents under the machine slot limit", async () => {
  const { h, mara } = await household({ start: false });
  const c = await h.chat(mara.id, "discord", "Planning");
  slotsFrom(h.t.machine, null);
  onDone(async () => slotsFrom(h.t.machine, null));
  setting(h, { machines: { [h.t.machine]: { maxWorking: 1, fewest: 1, spare: 0 } } });
  const first = await startJob(h.sql, { chat: c.id, kind: "turn", label: "answer", machine: h.t.machine, at: h.t.clock.now() }, () => {});
  await h.sql`update jobs set slot = 'shared' where id = ${first}`;
  const repair = rigOf(h.t, h.sql);
  await repair.pass();
  let ran = false;
  const merge = () => asJob(h.sql, { chat: c.id, kind: "merge", label: "merge", machine: h.t.machine, at: h.t.clock.now(), holder: "repair" }, new AbortController(), async () => { ran = true; }, () => h.t.clock.now());
  expect(await merge()).toEqual({ full: true });
  expect(ran).toBe(false);
  await endJob(h.sql, first!, h.t.clock.now());
  expect(await merge()).toEqual({ done: undefined });
  expect(ran).toBe(true);
}, SLOW);

/** Submit the retained fields the actual Show current values button carries. */
const currentFields = (html: string, action = "/settings/current") => {
  const form = [...html.matchAll(/<form method="post" action="([^"]*)">([\s\S]*?)<\/form>/g)].find(m => m[1] === action)![2]!;
  return Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)]
    .map(m => [textOf(m[1]!), textOf(m[2]!)]));
};

test("[X03][X19][BD46][BD56] retained login selections show people and option labels", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  const version = readSettings(h.t.home.settings).version;
  await b.post("/settings", { version, checkEvery: "15" });
  for (const [person, label] of [[String(mara.id), "Mara Lind"], ["", "everyone"]]) {
    const refused = await b.post("/presets/login", { version, engine: "claude-code", person: person!, machines: "" });
    expect(refused.text).toContain(line("settingsStale"));
    const current = await b.post("/settings/current", currentFields(refused.html));
    expect(current.text).toContain(line("settingsTyped", { value: label! }));
    expect(current.text).toContain(line("settingsTyped", { value: "Claude Code" }));
    expect(current.text).not.toContain(line("settingsTyped", { value: mara.id }));
    expect(current.text).not.toContain(line("settingsTyped", { value: "claude-code" }));
  }
  // Option labels are text, even when a person's name contains markup or entity-like text.
  const name = 'Mara <Lind> & "friends" &lt; $&';
  await h.sql`update people set name = ${name} where id = ${mara.id}`;
  const refused = await b.post("/presets/login", { version, engine: "codex", person: String(mara.id), machines: "" });
  const current = await b.post("/settings/current", currentFields(refused.html));
  expect(current.text).toContain(line("settingsTyped", { value: name }));
  expect(current.html).toContain('You entered: Mara &lt;Lind&gt; &amp; &quot;friends&quot; &amp;lt; $&amp;');
}, SLOW);

test("[X03][BD46][BD56] a retained person option stays named after it disappears", async () => {
  const { h } = await household({ start: false });
  const [person] = await h.sql`insert into people (name, added_at) values ('Nora Vale', ${h.t.clock.now()}) returning id`;
  const b = await testBoard(h.t);
  const opened = currentFields((await b.get("/settings/keys")).html, "/presets/login");
  await b.post("/settings", { version: opened.version!, checkEvery: "15" });
  await h.sql`delete from people where id = ${person.id}`;
  const refused = await b.post("/presets/login", { ...opened, engine: "codex", person: String(person.id), machines: "" });
  expect(refused.text).toContain(line("settingsStale"));
  expect(refused.html).toContain(`<option value="${person.id}" selected>Nora Vale</option>`);
  const current = await b.post("/settings/current", currentFields(refused.html));
  expect(current.text).toContain(line("settingsTyped", { value: "Nora Vale" }));
  expect(current.text).not.toContain(line("settingsTyped", { value: person.id }));
  // An old page without a saved label must still never expose an internal person ID.
  delete opened[`person-label-${person.id}`];
  const unlabeled = await b.post("/presets/login", { ...opened, engine: "codex", person: String(person.id), machines: "" });
  const shown = await b.post("/settings/current", currentFields(unlabeled.html));
  expect(shown.text).toContain("You entered: Removed person");
  expect(shown.text).not.toContain(line("settingsTyped", { value: person.id }));
}, SLOW);

test("[X03][X19][BD46][BD56] retained empty setup selections keep their valid option labels", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  const version = readSettings(h.t.home.settings).version;
  await b.post("/settings", { version, checkEvery: "15" });
  const refused = await b.post("/presets/person", { version, person: String(mara.id), preset: "", fallback: "" });
  expect(refused.text).toContain(line("settingsStale"));
  const current = await b.post("/settings/current", currentFields(refused.html));
  expect(current.text).toContain("You entered: Household default (");
  expect(current.text).toContain(line("settingsTyped", { value: line("fallbackWait") }));
  expect(current.text).not.toContain(line("settingsPreviousSetup"));
  const householdRefused = await b.post("/presets/household", { version, preset: "" });
  const shown = await b.post("/settings/current", currentFields(householdRefused.html));
  expect(shown.text).toContain(line("settingsTyped", { value: "None" }));
  expect(shown.text).not.toContain(line("settingsPreviousSetup"));
  // The comparison remains readable if that person's form has disappeared too.
  const [departed] = await h.sql`insert into people (name, added_at) values ('Nora Vale', ${h.t.clock.now()}) returning id`;
  const draft = await b.post("/presets/person", { version, person: String(departed.id), preset: "", fallback: "" });
  await h.sql`delete from people where id = ${departed.id}`;
  const missing = await b.post("/settings/current", currentFields(draft.html));
  expect(missing.text).toContain("You entered: Household default");
  expect(missing.text).toContain(line("settingsTyped", { value: "None" }));
  expect(missing.text).not.toContain(line("settingsPreviousSetup"));
}, SLOW);

test("[BD59] Restart ends an idle kept-running engine and its replacement answers", async () => {
  const { h, mara } = await household();
  const c = await h.chat(mara.id, "discord", "Planning");
  await h.sql`update chats set kept = true where id = ${c.id}`;
  const session = async () => (await h.sql`select id, pid from jobs where chat = ${c.id} and kind = 'session' and stopped_at is null and pid is not null`)[0];
  expect(await until(h, async () => !!await session())).toBe(true);
  const first = await session();
  const b = await testBoard(h.t);
  const page = await b.post(`/chats/${c.id}/restart`, {});
  expect(page.text).toContain(line("chatRestarted"));
  expect(await until(h, async () => { const next = await session(); return next && next.id !== first.id && next.pid !== first.pid; })).toBe(true);
  expect((await h.sql`select stopped_at from jobs where id = ${first.id}`)[0].stopped_at).not.toBeNull();
  h.script({ steps: [{ text: "Ready again." }] });
  const message = h.discord.say(c.place, "111", "Are you ready?");
  expect(await until(h, async () => !!(await h.message(message.id))?.delivered_at)).toBe(true);
}, SLOW);

test("[X19][BD24][BD35][SL01] engine health follows the runtime heartbeat and actual session job", async () => {
  const { h, mara } = await household({ start: false });
  const c = await h.chat(mara.id, "discord", "Planning");
  await h.sql`update chats set kept = true where id = ${c.id}`;
  const b = await testBoard(h.t);
  expect((await b.get(`/chats/${c.id}`)).text).toContain(line("stateOutOfTouch"));
  await h.start();
  const session = async () => (await h.sql`select id, pid from jobs where chat = ${c.id} and kind = 'session' and stopped_at is null and pid is not null`)[0];
  expect(await until(h, async () => !!await session())).toBe(true);
  expect((await b.get(`/chats/${c.id}`)).text).toContain("Agent activity Active");
  await runCheck(h.t);
  const health = (await h.sql`select health from machine_reports where machine = ${h.t.machine}`)[0].health;
  expect(health.runner).toBe("Active");
  expect(health.chatsLoaded).toBeGreaterThan(0);
  await h.stop({ endTurns: true });
  await beat(h.sql, h.t.machine, h.t.clock.now());
  expect((await b.get(`/chats/${c.id}`)).text).toContain("Agent activity Stopped");
  const starting = await startJob(h.sql, { chat: c.id, kind: "session", label: "start", machine: h.t.machine, at: h.t.clock.now() }, () => {});
  expect((await b.get(`/chats/${c.id}`)).text).toContain("Agent activity Starting");
  await endJob(h.sql, starting!, h.t.clock.now());
  h.t.clock.advance(11_000);
  expect((await b.get(`/chats/${c.id}`)).text).toContain(line("stateOutOfTouch"));
  await runCheck(h.t);
  const stale = (await h.sql`select health from machine_reports where machine = ${h.t.machine}`)[0].health;
  expect(stale.runner).toBe(line("stateOutOfTouch"));
  expect(stale.chatsLoaded).toBeNull();
}, SLOW);

test("[BD46][BD56] stale preset fields survive refusal and Show current values", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const version = readSettings(h.t.home.settings).version;
  await b.post("/settings", { version, checkEvery: "15" });
  const typed = { engine: "codex", model: "gpt-5.2", provider: "openai", effort: "high", pays: "plan", description: 'Draft <text> $& "kept"', room: "250000" };
  const refused = await b.post("/presets/add", { version, ...typed });
  expect(refused.text).toContain(line("settingsStale"));
  // The combination chosen on the first page rides along hidden; the second page shows it by name.
  expect(refused.html).toMatch(/name="model"[^>]*value="gpt-5.2"|value="gpt-5.2" selected/);
  expect(refused.html).toContain('name="engine" value="codex"');
  expect(refused.text).toContain(line("tileCodexPlan"));
  expect(refused.html).toContain('value="Draft &lt;text&gt; $&amp; &quot;kept&quot;"');
  expect(refused.html).toContain('name="draft-model" value="gpt-5.2"');
  const fields = Object.fromEntries(Object.entries(typed).map(([k, v]) => [`draft-${k}`, v]));
  const current = await b.post("/settings/current", { "draft-action": "/presets/add", ...fields });
  expect(current.text).toContain(line("settingsTyped", { value: "gpt-5.2" }));
  expect(current.text).toContain(line("tileCodexPlan"));
  expect(current.text).toContain('You entered: Draft <text> $& "kept"');
  expect(current.html).toContain('name="description" value=""');
}, SLOW);

test("[BD41] a slow answer includes the status card waits that the person saw", async () => {
  const { h, mara } = await household();
  const c = await h.chat(mara.id, "discord", "Planning");
  const b = await testBoard(h.t);
  await b.post(`/chats/${c.id}/pause`, {});
  const message = h.discord.say(c.place, "111", "Please plan dinner");
  expect(await until(h, async () => lineLike("waitPaused").test((await h.card(message.id))?.text ?? ""))).toBe(true);
  h.script({ steps: [{ text: "Soup." }] });
  await b.post(`/chats/${c.id}/resume`, {});
  expect(await until(h, async () => !!(await h.message(message.id))?.delivered_at)).toBe(true);
  const page = await b.get(`/chats/${c.id}`);
  const slow = page.text.slice(page.text.indexOf(line("chatSlowHeading")));
  expect(slow).toContain(line("waitPaused"));
}, SLOW);


test("[X19][BD35][SL01] a missing executable with a fresh runner never says Starting", async () => {
  const { h, mara } = await household({ start: false });
  const c = await h.chat(mara.id, "discord", "Planning");
  await h.sql`update chats set kept = true where id = ${c.id}`;
  for (const program of ["claude", "codex", "opencode"]) unlinkSync(join(h.t.bin, program));
  const b = await testBoard(h.t);
  await h.start();
  await h.run(2);
  expect((await h.sql`select 1 from jobs where chat = ${c.id} and kind = 'session'`).length).toBe(0);
  const page = await b.get(`/chats/${c.id}`);
  expect(page.text).toContain("Agent activity Stopped");
  expect(page.text).not.toContain("Agent activity Starting");
}, SLOW);

test("[BD46][BD56] rejected thresholds and model stay visible after their form or option disappears", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  let version = readSettings(h.t.home.settings).version;
  await b.post("/presets/add", { version, engine: "codex", model: "draft-model", provider: "openai", effort: "high", pays: "plan", description: "Spare setup" });
  const read = readSettings(h.t.home.settings);
  const preset = presetId(read.agents.presets.find(p => p.model === "draft-model")!);
  await b.post("/presets/remove", { version: read.version, preset });
  const typed = { preset, background: "61", notice: "73", hold: "89" };
  const refused = await b.post("/presets/lines", { version: read.version, ...typed });
  expect(refused.text).toContain(line("settingsStale"));
  for (const value of ["61", "73", "89"]) expect(refused.text).toContain(line("settingsTyped", { value: value }));
  const current = await b.post("/settings/current", { "draft-action": "/presets/lines", ...Object.fromEntries(Object.entries(typed).map(([k, v]) => [`draft-${k}`, v])) });
  for (const value of ["61", "73", "89"]) expect(current.text).toContain(line("settingsTyped", { value: value }));
  const missing = await b.post("/presets/person", { version: read.version, person: String(mara.id), model: 'lost-model <draft> $&', preset: "" });
  // With no setup of the person's own there is no model list, so the typed model shows as typed.
  expect(missing.text).toContain("lost-model <draft> $&");
  const removedChoice = await b.post("/presets/household", { version: read.version, preset, [`setup-label-${preset}`]: "Spare setup" });
  expect(removedChoice.text).toContain("Spare setup");
  expect(removedChoice.text).not.toContain(preset);
  const shown = await b.post("/settings/current", { "draft-action": "/presets/household", "draft-preset": preset, [`draft-setup-label-${preset}`]: "Spare setup" });
  expect(shown.text).toContain(line("settingsTyped", { value: "Spare setup" }));
}, SLOW);

test("[X16][MS11][CH49] the Board edits an existing preset's Room without changing its identity", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const before = readSettings(h.t.home.settings);
  const preset = before.agents.household!;
  expect((await b.get('/settings/agents')).html).toMatch(/action="\/presets\/edit"[\s\S]*name="room"/);
  const changed = await b.post('/presets/room', { version: before.version, preset, room: '64,000' });
  expect(changed.text).toContain(line("settingsSaved"));
  const after = readSettings(h.t.home.settings);
  expect(after.agents.household).toBe(preset);
  expect(after.agents.presets).toHaveLength(before.agents.presets.length);
  expect(after.agents.presets.find(p => presetId(p) === preset)?.room).toBe(64000);
  const invalid = await b.post('/presets/room', { version: after.version, preset, room: '-1' });
  expect(invalid.text).not.toContain(line("settingsSaved"));
  expect(readSettings(h.t.home.settings).version).toBe(after.version);
  await b.post('/presets/room', { version: before.version, preset, room: '80000' });
  expect(readSettings(h.t.home.settings).version).toBe(after.version);
  await b.post('/presets/room', { version: after.version, preset, room: '' });
  const { roomOf } = await import('../engines/presets.ts');
  expect(roomOf(readSettings(h.t.home.settings).agents.presets.find(p => presetId(p) === preset)!)).toBe(200000);
}, SLOW);

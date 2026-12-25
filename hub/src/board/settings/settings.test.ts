import { afterEach, expect, test } from "bun:test";
import { household } from "../../chat/test-lifecycle.ts";
import { doneAll } from "../../test-home.ts";
import { presetId, presetName } from "../../engines/presets.ts";
import { followDefaults, upgradePresets } from "../../chat/switch-chats.ts";
import { readSettings, SETTING_KEYS, SETTINGS } from "../../settings/settings.ts";
import { ADVANCED_SETTINGS, formGroups } from "./fields.ts";
import { testBoard } from "../test-board.ts";
import { line } from "../../text/catalog.ts";

afterEach(doneAll, 60_000);
const SLOW = 120_000;
const TABS = ["agents", "people", "machines", "keys", "household"];
const NAMES = [line("tabAgents"), line("settingsGroupPeople"), line("settingsSectionMachines"), line("tabKeys"), line("tabHousehold")];

test("[BD06][BD08] Settings is five tabs, each at its own address with the index beside it, and the pages it took in send on to their tabs", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  for (const tab of TABS) {
    const page = await b.get(`/settings/${tab}`);
    expect(page.status).toBe(200);
    // The index names every tab, with the open one marked, so a phone's Back and a wide screen's rail both reach the rest.
    for (const name of NAMES) expect(page.html).toContain(`<span class="ri-n">${name}</span>`);
    expect(page.html).toContain(`href="/settings/${tab}" aria-current="page"`);
  }
  expect((await b.get("/settings/nowhere")).status).toBe(404);
  for (const [from, to] of [["/secrets", "/settings/keys"], ["/plugins", "/settings/plugins"], ["/zone", "/settings/household/shared-notes"], ["/tools", "/settings/people"], ["/settings/advanced", "/settings/household"]]) {
    const r = await fetch(`http://127.0.0.1:${b.port}${from}`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
    expect([from, r.status, r.headers.get("location")]).toEqual([from, 303, to]);
  }
}, SLOW);

test("[BD74] Household settings holds every setting by subject on one page, the chats' sections first, each section its basic settings then its advanced ones, which show only with Show advanced settings; a refused advanced value ticks it", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const drawn: string[] = [];
  const page = await b.get("/settings/household");
  // The box is plain and unticked, outside the form, so a save never posts it.
  expect(page.html).toContain(`<label class="show-adv"><input type="checkbox" id="show-advanced" data-advanced>${line("macShowAdvanced")}</label>`);
  for (const g of [...formGroups("chats"), ...formGroups("household")]) {
    const rows = g.keys.map((k) => ({ k, adv: ADVANCED_SETTINGS.has(k) }));
    // Basic first, so the advanced ones close each section.
    expect(rows.map((r) => r.adv)).toEqual([...rows.map((r) => r.adv)].sort((a, c) => Number(a) - Number(c)));
    for (const r of rows) {
      const row = `<div class="srow${r.adv ? " adv" : ""}" id="set-${r.k}"`;
      // Every preset here sees images, so nothing asks which one describes a photo.
      if (r.k === "imageReader") expect(page.html).not.toContain(row);
      else expect(page.html).toContain(row);
    }
    expect(page.html).toContain(`<section class="sgrp${rows.every((r) => r.adv) ? " adv-only" : ""}" id="${g.id}">`);
    drawn.push(...g.keys);
  }
  // Every setting a person changes on the Board is on the page, once, and the page's first address opens the same one.
  expect((await b.get("/settings/chats")).html).toContain(`href="/settings/household" aria-current="page"`);
  expect(drawn.sort()).toEqual(SETTING_KEYS.filter((k) => SETTINGS[k].where === "board").sort());
  const refused = await b.post("/settings", { version: readSettings(h.t.home.settings).version, tab: "household", checkEvery: "soon" });
  expect(refused.html).toContain(`<input type="checkbox" id="show-advanced" data-advanced checked>`);
}, SLOW);

test("[EN06][EN25][EN23] Add a setup offers a combination's models and efforts with one chosen, implies the plan's provider and names the setup when Name is left empty", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const choose = await b.get("/settings/agents/new");
  for (const combo of ["claude-code-plan", "codex-plan", "codex-key", "opencode-key"]) expect(choose.html).toContain(`href="/settings/agents/new/${combo}"`);
  const form = await b.get("/settings/agents/new/claude-code-plan");
  expect(form.html).toMatch(/<option value="opus"[^>]* selected>Opus \(recommended\)<\/option>/);
  for (const model of ["fable", "sonnet", "haiku"]) expect(form.html).toContain(`<option value="${model}"`);
  // Before an engine lists its efforts, Claude Code starts on medium, never on an engine default it has none of.
  expect(form.html).toContain(`<option value="medium" selected>medium</option>`);
  expect(form.html).not.toContain(`value="default"`);
  // A plan pays itself: no key field, the provider rides along.
  expect(form.html).toContain(`<input type="hidden" name="provider" value="anthropic">`);
  expect(form.html).not.toContain(`name="key"`);
  const version = readSettings(h.t.home.settings).version;
  const added = await b.post("/presets/add", { version, "from-add": "yes", engine: "claude-code", pays: "plan", provider: "anthropic", model: "sonnet", "model-other": "", effort: "medium", description: "", room: "" });
  expect(added.text).toContain(`Added ${line("nameClaudePlan", { model: "Sonnet" })}`);
  const preset = readSettings(h.t.home.settings).agents.presets.find((p) => p.model === "sonnet")!;
  expect(preset).toMatchObject({ engine: "claude-code", provider: "anthropic", effort: "medium", pays: "plan", description: line("nameClaudePlan", { model: "Sonnet" }) });
  // A model typed beside the list wins over the list.
  const other = await b.post("/presets/add", { version: readSettings(h.t.home.settings).version, "from-add": "yes", engine: "claude-code", pays: "plan", provider: "anthropic", model: "", "model-other": "claude-opus-4-1", effort: "high", description: "Pinned" });
  expect(other.text).toContain("Added Pinned");
  expect(readSettings(h.t.home.settings).agents.presets.some((p) => p.model === "claude-opus-4-1")).toBe(true);
}, SLOW);

test("[EN04][EN27] a setup's Edit changes its name and context size and keeps its ID, and the household default says to choose another before it goes", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const before = readSettings(h.t.home.settings);
  const id = before.agents.household!;
  const page = await b.get("/settings/agents");
  expect(page.html).toContain(`id="setup-${id}"`);
  const row = page.html.slice(page.html.indexOf(`id="setup-${id}"`));
  // Remove is on its card too; pressed, it says what comes first (EN27).
  expect(row.slice(0, row.indexOf("</li>"))).toContain(`action="/presets/remove"`);
  expect((await b.post("/presets/remove", { version: before.version, preset: id })).text).toContain(line("removeDefault"));
  const edited = await b.post("/presets/edit", { version: before.version, preset: id, description: "Everyday", room: "64,000" });
  expect(edited.text).toContain(line("settingsSaved"));
  const after = readSettings(h.t.home.settings);
  expect(after.agents.household).toBe(id);
  const p = after.agents.presets.find((x) => presetId(x) === id)!;
  expect(p).toMatchObject({ description: "Everyday", room: 64000 });
}, SLOW);

test("[EN04][EN25] a preset's model and effort change on its card: what named it and the chats on it follow", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t, { models: async () => [{ id: "vendor/seeing", images: true }] });
  const typed = { engine: "opencode", pays: "key", provider: "openrouter", key: "openrouter", model: "vendor/blind", effort: "default", description: "Desk" };
  await b.post("/presets/add", { version: readSettings(h.t.home.settings).version, ...typed });
  const old = presetId(readSettings(h.t.home.settings).agents.presets.find((p) => p.description === "Desk")!);
  await b.post("/presets/household", { version: readSettings(h.t.home.settings).version, preset: old });
  const [chat] = await h.sql`update chats set preset = ${old}, model = 'vendor/blind', engine = 'opencode' where id = (select min(id) from chats where person = ${mara.id} and state = 'open') returning id`;
  const edited = await b.post("/presets/edit", { version: readSettings(h.t.home.settings).version, preset: old, model: "vendor/seeing", effort: "high", description: "Desk", room: "" });
  expect(edited.text).toContain(line("settingsSaved"));
  const a = readSettings(h.t.home.settings).agents;
  const now = a.presets.find((p) => p.description === "Desk")!;
  // Whether the model sees images comes from its provider's list, never from a person.
  expect(now).toMatchObject({ model: "vendor/seeing", effort: "high", images: true });
  expect(a.household).toBe(presetId(now));
  expect(a.presets.some((p) => presetId(p) === old)).toBe(false);
  expect((await h.sql`select args from requests where chat = ${chat.id} and kind = 'change'`).map((r: { args: unknown }) => r.args)).toEqual([{ preset: presetId(now) }]);
  // With Name left empty, the name is made from the model and the provider, and made again as they change (EN23).
  for (const model of ["vendor/blind", "vendor/seeing"]) {
    const { version, agents } = readSettings(h.t.home.settings), was = presetId(agents.presets.find((p) => p.effort === "high" && p.engine === "opencode")!);
    await b.post("/presets/edit", { version, preset: was, model, effort: "high", description: "", room: "" });
    expect(readSettings(h.t.home.settings).agents.presets.find((p) => p.model === model && p.effort === "high")!.description).toBe(line("nameKey", { model, provider: "OpenRouter" }));
  }
}, SLOW);

test("[EN08][EN22] making a preset the household's default can move every open chat to it, and so can the default's own card later", async () => {
  const { h } = await household({ start: false });
  const b = await testBoard(h.t);
  const first = readSettings(h.t.home.settings).agents.presets[0]!;
  await b.post("/presets/add", { version: readSettings(h.t.home.settings).version, ...first as unknown as Record<string, string>, description: "Second", model: `${first.model}-b` });
  const second = presetId(readSettings(h.t.home.settings).agents.presets.find((p) => p.description === "Second")!);
  await h.sql`update chats set preset = ${presetId(first)}, model = ${first.model}, engine = ${first.engine}`;
  await h.sql`insert into in_touch (machine, at, logins) select distinct machine, ${h.t.clock.now()}::timestamptz, ${h.sql.array([first.engine], "text")} from chats on conflict (machine) do update set logins = excluded.logins`;
  const open = Number((await h.sql`select count(*)::int as n from chats where state = 'open' and gone_at is null`)[0].n);
  expect(open).toBeGreaterThan(0);
  const asked = async () => Number((await h.sql`select count(*)::int as n from requests where kind = 'change' and args->>'preset' = ${second}`)[0].n);
  await b.post("/presets/household", { version: readSettings(h.t.home.settings).version, preset: second, chats: "new" });
  expect(await asked()).toBe(0);
  expect((await b.get("/settings/agents")).text).toContain(line("chatsSwitchAll"));
  const moved = await b.post("/presets/household", { version: readSettings(h.t.home.settings).version, preset: second, chats: "all" });
  expect(moved.text).toContain("open chats to Second");
  expect(await asked()).toBe(open);
}, SLOW);

test("[EN37][BD75] a chat follows its default preset until a person picks one, changes with it, and its page shows the default it follows in grey", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  const version = () => readSettings(h.t.home.settings).version;
  const first = readSettings(h.t.home.settings).agents.presets[0]!;
  await b.post("/presets/add", { version: version(), ...first as unknown as Record<string, string>, description: "Second", model: `${first.model}-b` });
  const second = presetId(readSettings(h.t.home.settings).agents.presets.find((p) => p.description === "Second")!);
  const diary = await h.chat(mara.id, "discord", "Diary");
  const notes = await h.chat(mara.id, "discord", "Notes");
  await h.sql`update chats set preset = ${presetId(first)}, engine = ${first.engine}, preset_follows = (name = 'Diary') where id in (${diary.id}, ${notes.id})`;
  await h.sql`insert into in_touch (machine, at, logins) select distinct machine, ${h.t.clock.now()}::timestamptz, ${h.sql.array([first.engine], "text")} from chats on conflict (machine) do update set logins = excluded.logins`;
  const asked = async (chat: number, preset: string) => Number((await h.sql`select count(*)::int as n from requests where chat = ${chat} and kind = 'change' and state = 'open' and args->>'preset' = ${preset}`)[0].n);
  // A line's words up to the part the Hub fills in.
  const lead = (key: "boardSetupAsked", slots: Record<string, string>) => line(key, { ...slots, parts: "\u0001" }).split("\u0001")[0]!;
  const follows = async (chat: number) => (await h.sql`select preset_follows from chats where id = ${chat}`)[0].preset_follows as boolean;
  const api = async (chat: number) => JSON.parse((await b.get(`/api/v1/chats/${chat}`)).html).page.change.inputs[0] as { value: string[]; resolved: string; choices: { value: string }[] };

  // The chat that follows shows its default, the other its own preset; Use household default is the last choice.
  expect(await api(diary.id)).toMatchObject({ value: ["default"], resolved: presetId(first) });
  expect((await api(notes.id)).value).toEqual([presetId(first)]);
  expect((await api(notes.id)).choices.at(-1)!.value).toBe("default");
  const page = await b.get(`/chats/${diary.id}`);
  expect(page.html).toContain(`<optgroup label="${line("chatGroupHousehold")}"><option value="default" class="inherit" selected>`);

  // A new household default moves the chat that follows it, also with other chats keeping theirs; only it is asked.
  await b.post("/presets/household", { version: version(), preset: second, chats: "new" });
  expect(await asked(diary.id, second)).toBe(1);
  expect(await asked(notes.id, second)).toBe(0);
  expect((await api(diary.id)).resolved).toBe(second);
  // Following again, as each save of the presets does, asks it nothing again.
  await followDefaults(h.sql, readSettings(h.t.home.settings).agents, h.t.clock.now());
  expect(await asked(diary.id, second)).toBe(1);

  // Use household default makes the other chat follow, changing it to the default it now follows.
  expect((await b.post(`/chats/${notes.id}/setup`, { preset: "default" })).text).toContain(lead("boardSetupAsked", { chat: "Notes" }));
  expect(await follows(notes.id)).toBe(true);
  expect(await asked(notes.id, second)).toBe(1);
  // Picking the preset it runs makes it its own, and asks no change; Use household default then follows again.
  expect((await b.post(`/chats/${diary.id}/setup`, { preset: presetId(first) })).text).toContain(line("chatPresetOwn", { chat: "Diary", preset: presetName(first) }));
  expect(await follows(diary.id)).toBe(false);
  expect((await api(diary.id)).value).toEqual([presetId(first)]);

  // A chat an older Hub made follows when it runs its default, and keeps any other as its own.
  await h.sql`update chats set preset_follows = null, preset = ${second} where id = ${diary.id}`;
  await h.sql`update chats set preset_follows = null, preset = ${presetId(first)} where id = ${notes.id}`;
  await upgradePresets(h.sql, h.t.home.settings, h.t.clock.now());
  expect(await follows(diary.id)).toBe(true);
  expect(await follows(notes.id)).toBe(false);
}, SLOW);

test("[EN25][EN26][LG22][EN27] a preset on OpenRouter picks its model from the whole list under its maker, each with its efforts and price; removing it moves its chats", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t, { models: async () => [
    { id: "vendor/flash", images: false, group: "Vendor", name: "Flash 1", efforts: ["max", "low"], price: { input: 0.05, output: 0.48 } },
    { id: "acme/big", images: false, group: "Acme", name: "Big", price: { input: 2, output: 8 } }] });
  await b.post("/presets/add", { version: readSettings(h.t.home.settings).version, engine: "opencode", pays: "key", provider: "openrouter", key: "openrouter", model: "vendor/flash", effort: "low", description: "Desk" });
  const id = presetId(readSettings(h.t.home.settings).agents.presets.find((p) => p.description === "Desk")!);
  const home = readSettings(h.t.home.settings).agents;
  await h.sql`update chats set preset = ${id}, model = 'vendor/flash', engine = 'opencode' where person = ${mara.id}`;
  const count = Number((await h.sql`select count(*)::int as n from chats where person = ${mara.id} and state = 'open'`)[0].n);
  const page = await b.get("/settings/agents");
  const card = page.html.slice(page.html.indexOf(`id="setup-${id}"`)).split("</li>")[0]!;
  // The model is picked from the list, never typed: the card's one typed list is its compaction's.
  expect(card.match(/<datalist/g)).toHaveLength(1);
  expect(card).toMatch(/<datalist id="[^"]*compactions/);
  expect(card.indexOf(`<optgroup label="Acme">`)).toBeLessThan(card.indexOf(`<optgroup label="Vendor">`));
  expect(card).toContain(`<option value="vendor/flash" data-words="Flash 1" data-efforts="default low max" data-price="${line("setupPrice", { input: "0.05", output: "0.48" })}" selected>Flash 1</option>`);
  expect(card).toMatch(/<select id="effort-\d" name="effort"[^>]*><option value="default">Engine default<\/option><option value="low" selected>low<\/option><option value="max">max<\/option><\/select>/);
  expect(card).toContain(`Active chats</span><div class="at-v">${count}</div>`);
  const remove = async () => b.post("/presets/remove", { version: readSettings(h.t.home.settings).version, preset: id });
  expect((await remove()).text).toContain(`${count} chats are on machines not signed in to ${line("usesHousehold")}`);
  const to = home.presets.find((p) => presetId(p) === home.household)!;
  await h.sql`insert into in_touch (machine, at, logins) select distinct machine, ${h.t.clock.now()}::timestamptz, ${h.sql.array([to.pays === "key" ? `key:${to.key}` : to.engine], "text")} from chats on conflict (machine) do update set logins = excluded.logins`;
  expect((await remove()).text).toContain("Removed Desk");
  expect(Number((await h.sql`select count(*)::int as n from requests where kind = 'change' and args->>'preset' = ${home.household}`)[0].n)).toBe(count);
}, SLOW);

test("[EN07][LG38][PL06][BD60] People says what each person's new chats run on, and a person's page holds Runs on, their tools, their instructions and Rename", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  const list = await b.get("/settings/people");
  expect(list.text).toContain("Mara Lind");
  expect(list.text).toContain("New chats:");
  expect(list.text).toContain(line("personFollows"));
  expect(list.html).toContain(`href="/settings/people/${mara.id}"`);
  const page = await b.get(`/settings/people/${mara.id}`);
  for (const part of ["Machine", line("personQuietName"), "Tools", "Instructions", "Rename"]) expect(page.text).toContain(part);
  expect((await b.get("/settings/people/99999")).status).toBe(404);
  // A setup set for the person shows as set for them, and Use household default takes it back from the list.
  const r = readSettings(h.t.home.settings);
  await b.post("/presets/person", { version: r.version, person: String(mara.id), preset: r.agents.household!, from: "list" });
  expect((await b.get("/settings/people")).text).toContain("Set for Mara Lind");
  await b.post("/presets/person", { version: readSettings(h.t.home.settings).version, person: String(mara.id), preset: "", from: "list" });
  expect((await b.get("/settings/people")).text).toContain(line("personFollows"));
}, SLOW);

test("[HV31] a person's page sets the model their chats are harvested with and their report alert", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  const page = await b.get(`/settings/people/${mara.id}`);
  for (const part of [line("personHarvestModel"), line("personHarvestAlert")]) expect(page.text).toContain(part);
  await b.post("/presets/harvest", { version: readSettings(h.t.home.settings).version, person: String(mara.id), "harvest-model": "claude-haiku-4-5", "harvest-alert": "off" });
  expect(readSettings(h.t.home.settings).agents.people[String(mara.id)]).toMatchObject({ harvestModel: "claude-haiku-4-5", harvestAlert: "off" });
  // Empty goes back to each chat's own model, and the alert back on.
  await b.post("/presets/harvest", { version: readSettings(h.t.home.settings).version, person: String(mara.id), "harvest-model": "", "harvest-alert": "on" });
  const own = readSettings(h.t.home.settings).agents.people[String(mara.id)] ?? {};
  expect(own.harvestModel).toBeUndefined();
  expect(own.harvestAlert).toBeUndefined();
}, SLOW);

test("[CH06] the Agents tab picks the household's default machine by name, and a person's Machine names it as what they get with none of their own", async () => {
  const { h, mara } = await household({ start: false });
  const b = await testBoard(h.t);
  const at = h.t.clock.now();
  await h.sql`insert into machines (machine, name, kind, state, asked_at, joined_at, version) values ('studio', 'Studio Mac', 'added', 'joined', ${at}, ${at}, '0.2.0')`;
  // A Hub with no value yet runs new chats on the main machine, and the picker says so.
  const before = await b.get("/settings/agents");
  expect(before.html).toContain(`<select id="household-machine" name="machine"><option value="${h.t.machine}" selected>${h.t.machine} (main machine)</option><option value="studio">Studio Mac</option></select>`);
  const saved = await b.post("/presets/machine", { version: readSettings(h.t.home.settings).version, machine: "studio" });
  expect(saved.text).toContain(line("settingsSaved"));
  expect(readSettings(h.t.home.settings).agents.householdMachine).toBe("studio");
  expect((await b.get("/settings/agents")).html).toContain(`<option value="studio" selected>Studio Mac</option>`);
  // A person with no machine of their own follows it, and their picker's empty choice names it.
  expect((await b.get("/settings/people")).text).toContain("on Studio Mac");
  const person = await b.get(`/settings/people/${mara.id}`);
  expect(person.html).toContain(`<option value="">Household default (Studio Mac)</option><option value="${h.t.machine}">${h.t.machine} (main machine)</option><option value="studio">Studio Mac</option>`);
}, SLOW);

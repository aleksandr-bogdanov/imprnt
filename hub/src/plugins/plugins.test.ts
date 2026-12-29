import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginsView } from "../board/api/types-accounts.ts";
import { testBoard } from "../board/test-board.ts";
import { chatHome, setting, type ChatHome } from "../chat/test-chats.ts";
import { ownTurn, press, questionPost, tool } from "../chat/test-lifecycle.ts";
import { upgradeStore } from "../install.ts";
import { warnings } from "../store/store.ts";
import { doneAll, onDone } from "../test-home.ts";
import { readSettings } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { saveKey, toolOf } from "../tools/logins.ts";
import { toolAccess } from "./access.ts";
import { saidOnce } from "./talk.ts";
import { brokenPlugins, dropPlugin, loadPlugins, ownFolder, pluginNamed } from "./registry.ts";

afterEach(doneAll);

// A plugin of a household's own, whose folder lies outside the Hub's code. Everything it does goes through the one door.
const PLANTS = `
import { buttons, dataFolder, rewrite, say, sendFile, settingsOf, takeAway, type ChatRow, type HubPlugin } from "imprnt-hub/plugin";

const round = buttons("plants", "round", []);
const asks = buttons("plants", "water", [
  { label: "Watered", pressed: async (d, q) => { await d.sql\`insert into plants_watered (at) values (\${d.clock.now()})\`; return q.shows + " Done."; } },
  { label: "Note", box: true, pressed: async (_d, q, said) => q.shows + " Note: " + said },
]);

export default {
  name: "Plants",
  about: "Says when a plant wants water",
  store: { schema: ["create table if not exists plants_watered (at timestamptz not null)"], tables: ["plants_watered"] },
  settings: {
    fields: [{ name: "plant", label: "Plant", kind: "text" }, { name: "loud", label: "With a sound", kind: "switch" }, { name: "key", label: "Key", kind: "secret" }],
    buttons: [{ name: "now", label: "Ask now", press: async (d, person) => { if (!(await settingsOf(d, person)).plant) throw new Error("name a plant first"); return "Asked"; } }],
  },
  jobs: [{ name: "the watering round", every: 60, async run(d) {
    for (const c of await d.sql\`select * from chats where general\` as ChatRow[]) {
      const { plant } = await settingsOf(d, Number(c.person));
      if (plant === "cactus") throw new Error("a cactus wants none");
      if (plant) await asks(d, c, "Water the " + plant + ".");
    }
  } }],
  tools: () => [{ name: "plants", description: "Plants", inputSchema: { type: "object", properties: {} }, call: async () => ({ content: [{ type: "text", text: "2 plants" }] }) }],
  needs: ["sh", "no-such-program"],
  start: (d) => { let done = false; return { async tick(once) { if (!done) once("photos", async () => {
    done = true;
    const [c] = await d.sql\`select * from chats where general\` as ChatRow[];
    const m = await round(d, c!, "0 of 2 plants looked at");
    await Bun.write(dataFolder(d) + "/fern.png", "made-up picture");
    await sendFile(d, c!, dataFolder(d) + "/fern.png", "The fern today");
    await rewrite(d, m, "2 of 2 plants looked at");
    await takeAway(d, await round(d, c!, "Looking for a pot"));
  }); } }; },
  bring: async (_d, _chat, _message, replied) => ({ lines: replied?.question ? ["[About the plants.]"] : [], answers: replied !== null }),
} satisfies HubPlugin;
`;

/** A Hub with Kim's General and that plugin in a folder of its own, linked from the Hub's home. */
async function plants(): Promise<{ h: ChatHome; person: number }> {
  const h = await chatHome();
  const at = join(h.t.root, "code", "plants");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "index.ts"), PLANTS);
  mkdirSync(join(at, "skills", "potting"), { recursive: true });
  writeFileSync(join(at, "skills", "potting", "SKILL.md"), "---\nname: potting\ndescription: How to repot a plant\n---\n");
  mkdirSync(ownFolder(h.t.home), { recursive: true });
  symlinkSync(at, join(ownFolder(h.t.home), "plants"));
  await loadPlugins(h.t.home);
  onDone(async () => dropPlugin("plants"));
  await upgradeStore(h.t.home, h.t.machine);
  const { id } = await h.person("Kim", { discord: "111" });
  return { h, person: id };
}
const pageOf = async (b: { port: number }): Promise<PluginsView> => ((await (await fetch(`http://127.0.0.1:${b.port}/api/v1/settings/plugins`)).json()) as { page: PluginsView }).page;

test("[PG01][PG02][PG03][PG06] a plugin in a folder of the household's own gets a switch and its settings on the Board with no change to the Hub, and nothing of it runs while it is off", async () => {
  const { h, person } = await plants();
  const b = await testBoard(h.t), row = async () => (await pageOf(b)).plugins.find((p) => p.id === "plants")!;
  expect(await row()).toMatchObject({ name: "Plants", on: false, own: true, source: line("pluginOwn"), state: "bad", line: line("pluginNeeds", { programs: "no-such-program", machine: h.t.machine }), people: [] });
  await h.start();
  await h.run(3);
  expect(await h.sql`select 1 from plugin_runs`).toHaveLength(0);
  // Its settings take no press while it is off.
  expect((await b.post("/plugins/plants/save", { person: String(person), plant: "fern" })).status).toBe(404);
  expect((await b.post("/plugins/plants/switch", { on: "on" })).text).toContain(line("pluginSwitchedOn", { plugin: "Plants" }));
  const form = (await row()).people[0]!.settings.forms[0]!;
  expect(form.inputs.map((i) => [i.label, i.kind, i.value])).toEqual([["Plant", "text", [""]], ["With a sound", "switch", []], ["Key", "secret", [""]]]);
  expect((await b.post("/plugins/plants/do-now", { person: String(person) })).text).toContain(line("pluginNotDone", { reason: "name a plant first" }));
  await b.post(form.submit.path, { person: String(person), plant: "fern", loud: "on", key: "made-up-key" });
  expect((await row()).people[0]!.settings.forms[0]!.inputs.map((i) => i.value)).toEqual([["fern"], ["on"], [""]]);
  expect(readFileSync(join(h.t.home.secrets, "plugins", "plants", String(person), "key"), "utf8")).toBe("made-up-key\n");
  expect(JSON.stringify([await h.sql`select * from plugin_settings`, (await b.get("/settings/plugins")).html])).not.toContain("made-up-key");
  expect((await b.post("/plugins/plants/do-now", { person: String(person) })).text).toContain("Asked");
});

test("[PG05][PG08][PG10] its scheduled work asks in a chat with its own buttons, each done once, a reply reaches the agent with what the plugin adds, and an old button says when the plugin is off", async () => {
  const { h, person } = await plants();
  setting(h, { plugins: ["plants"] });
  await h.sql`insert into plugin_settings (plugin, person, name, value) values ('plants', ${person}, 'plant', 'fern')`;
  await h.start();
  await h.run(4);
  const general = h.discord.messages.filter((m) => m.author.bot && JSON.stringify(m).includes("Water the fern."));
  expect(general).toHaveLength(1);
  expect(questionPost(h, general[0]!.id).buttons.map((x) => x.label)).toEqual(["Watered", "Note"]);
  h.discord.say(general[0]!.channel_id, "111", "which one?", { replyTo: general[0]!.id });
  await h.run(6);
  expect(h.t.engines.calls().map((c) => c.stdin || c.args.join(" ")).join("\n")).toContain("[About the plants.]");
  // A press cut off by a stop is free again once the chats start: here its mark is what such a stop leaves.
  await h.sql`update questions set subject = subject || '{"busy": true}'`;
  await h.stop();
  await h.start();
  await h.run(3);
  await press(h, "plants-water", "Watered");
  await h.run(3);
  expect(await h.sql`select 1 from plants_watered`).toHaveLength(1);
  expect(questionPost(h, general[0]!.id)).toMatchObject({ buttons: [] });
  // An hour on it asks again, and that button does nothing once the plugin is off.
  h.t.clock.advance(3_600_000);
  await h.run(4);
  setting(h, { plugins: [] });
  await press(h, "plants-water", "Watered");
  await h.run(3);
  expect(await h.sql`select 1 from plants_watered`).toHaveLength(1);
  expect(JSON.stringify(h.discord.followups)).toContain(line("pluginIsOff", { plugin: "Plants" }));
});

test("[PG05][PG07][PG10] it sends a file, changes a message in place, keeps files of its own in the backup, and its skill is told to every chat", async () => {
  const { h } = await plants();
  setting(h, { plugins: ["plants"] });
  await h.start();
  await h.run(4);
  const sent = h.discord.messages.filter((m) => m.author.bot);
  expect(sent.filter((m) => JSON.stringify(m.content).includes("looked at")).map((m) => m.content)).toEqual(["2 of 2 plants looked at"]);
  // One it took away is no longer in the chat.
  expect(sent.filter((m) => m.content.includes("Looking for a pot"))).toEqual([]);
  expect((sent.find((m) => m.content.includes("The fern today"))!)).toMatchObject({ posted: [{ name: "fern.png" }] });
  const [general] = await h.sql`select * from chats where general` as { id: number; place: string }[];
  h.discord.say(general!.place, "111", "hello");
  await h.run(5);
  expect(h.t.engines.calls().map((c) => c.stdin || c.args.join(" ")).join("\n")).toContain("potting: How to repot a plant");
  const { contentsOf } = await import("../backup/contents.ts");
  expect((await contentsOf(h.t.home, h.sql, "notes", { notes: true, chats: false, settings: false }, {}, [], false))!.paths).toContain(join(h.t.home.root, "plugin-data"));
});

test("[PG04][PG08] work that fails is on Status with why until it runs well again, and holds up nothing", async () => {
  const { h, person } = await plants();
  setting(h, { plugins: ["plants"] });
  await h.sql`insert into plugin_settings (plugin, person, name, value) values ('plants', ${person}, 'plant', 'cactus')`;
  await h.start();
  await h.run(3);
  const of = async () => (await warnings(h.sql)).filter((w) => w.kind === "plugin-failed").map((w) => w.what.slots);
  expect(await of()).toEqual([{ plugin: "Plants", work: "the watering round", reason: "a cactus wants none" }]);
  await h.sql`update plugin_settings set value = 'fern'`;
  h.t.clock.advance(3_600_000);
  await h.run(4);
  expect(await of()).toEqual([]);
});

test("[PG05] its tool is offered while it is on, and refused as unknown while it is off", async () => {
  const { h, person } = await plants();
  const { discord } = { discord: (await h.sql`select id from chats where general` as { id: number }[])[0]! };
  setting(h, { plugins: ["plants"] });
  const ctx = await ownTurn(h, Number(discord.id), person);
  expect(await tool(ctx, "plants")).toMatchObject({ text: "2 plants", refused: false });
  setting(h, { plugins: [] });
  await expect(tool(ctx, "plants")).rejects.toThrow();
});

test("[PG02] a plugin whose code breaks is listed with why and stops nothing", async () => {
  const h = await chatHome();
  mkdirSync(join(ownFolder(h.t.home), "rocks"), { recursive: true });
  writeFileSync(join(ownFolder(h.t.home), "rocks", "index.ts"), "throw new Error('no rocks here');");
  await loadPlugins(h.t.home);
  onDone(async () => dropPlugin("rocks"));
  expect(pluginNamed("rocks")).toBeUndefined();
  const b = await testBoard(h.t);
  expect((await pageOf(b)).plugins.find((p) => p.id === "rocks")).toMatchObject({ state: "bad", line: line("pluginBroken", { reason: "no rocks here" }) });
});

test("[PG02][PG07] a plugin whose tables cannot be made is left out with nothing half made, and the tables of one that is gone keep their place in the backup", async () => {
  const { h } = await plants();
  mkdirSync(join(ownFolder(h.t.home), "moss"), { recursive: true });
  writeFileSync(join(ownFolder(h.t.home), "moss", "index.ts"), 'export default { name: "Moss", about: "Grows", store: { schema: ["create table moss_spots (n int)", "create tabel moss_more (n int)"], tables: ["moss_spots"] } };');
  await loadPlugins(h.t.home);
  onDone(async () => dropPlugin("moss"));
  await upgradeStore(h.t.home, h.t.machine);
  expect(brokenPlugins().map((p) => p.id)).toEqual(["moss"]);
  dropPlugin("plants");
  expect((await h.sql`select name, part from plugin_tables where plugin in ('plants', 'moss')`).map((r: { name: string; part: string }) => [r.name, r.part])).toEqual([["plants_watered", "tables"]]);
  expect((await h.sql`select to_regclass('moss_spots') as t`)[0].t).toBeNull();
});

test("[PG10] of texts in one message only a long passage that stands whole above is left out, and never one that differs in a word", () => {
  const long = Array.from({ length: 10 }, (_, i) => `Sentence ${i} of a letter that goes on for a while.`);
  const [a, b, c, d] = saidOnce([{ name: "a.txt", text: long.join("\n") }, { name: "b.txt", text: ["New words.", ...long.map((l) => `>  ${l}`), "The end."].join("\n") },
    { name: "c.txt", text: ["Short:", long[3]!].join("\n") }, { name: "d.txt", text: long.map((l, i) => i % 2 ? l : l.replace("letter", "bill")).join("\n") }]);
  expect(a).toBe(long.join("\n"));
  expect(b).toBe(["New words.", line("agentSaidAbove", { n: 10, name: "a.txt" }), "The end."].join("\n"));
  expect(c).toContain(long[3]!);
  expect(d!.split("\n")).toHaveLength(10);
});

test("[PG09] a plugin uses the sign-in of the person it works for, and never another's", async () => {
  const { h, person } = await plants();
  const { id: other } = await h.person("Sam", { discord: "222" });
  const url = "https://garden.example.test/mcp";
  setting(h, { people: { [String(person)]: { mcp: { garden: { url, login: "key" } } } } });
  expect(await toolAccess({ home: h.t.home }, person, "https://garden.example.test")).toBeNull();
  saveKey(h.t.home, toolOf(readSettings(h.t.home.settings).agents, person, "garden")!, "made-up-key");
  expect(await toolAccess({ home: h.t.home }, person, "https://garden.example.test")).toEqual({ url, bearer: "made-up-key" });
  expect(await toolAccess({ home: h.t.home }, other, "https://garden.example.test")).toBeNull();
});

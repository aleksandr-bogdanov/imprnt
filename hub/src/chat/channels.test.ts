import { afterEach, expect, test } from "bun:test";
import { runCheck } from "../check.ts";
import { said } from "../text/said.ts";
import { doneAll } from "../test-home.ts";
import { request } from "./lifecycle.ts";
import { chatNamed, household, ownTurn, press, read, tool, until } from "./test-lifecycle.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

test("[CH37][CH30][CH53] a channel deleted in Discord erases nothing and the agent takes no new work; General asks once with Reconnect and Delete; Reconnect makes a new channel with the same name, agent and conversation", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ steps: [{ text: "Soup." }] });
  const m = h.discord.say(recipes.place, "111", "dinner?");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  const session = (await chatNamed(h, "Recipes"))!.session;
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))!.gone_at, 40)).toBe(true);
  // Nothing is erased, and a channel gone holds up no other chat: the check finds no right missing.
  expect((await h.sql`select count(*)::int as n from messages where chat = ${recipes.id}`)[0].n).toBe(1);
  await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  expect(await h.sql`select key from warnings where kind = 'bot-rights'`).toEqual([]);
  // The agent takes no new work: background work that arrives waits for a channel.
  const { storeBackground } = await import("./intake.ts");
  const calls = h.t.engines.calls().length;
  const waiting = await storeBackground(h.sql, recipes.id, "The worker found a soup", h.t.clock.now());
  for (let i = 0; i < 5; i++) { await h.run(1, ["turn"]); await Bun.sleep(200); }
  expect(h.t.engines.calls().length).toBe(calls);
  expect((await h.sql`select acked_at from messages where id = ${waiting}`)[0].acked_at).toBeNull();
  // Nor any job, and a compact asked for it waits for the reconnect, starting no handover.
  const { startJob } = await import("./jobs.ts");
  expect(await startJob(h.sql, { chat: recipes.id, kind: "worker", label: "a stand-in", machine: h.t.machine, at: h.t.clock.now() }, () => {})).toBeNull();
  await request(h.sql, { chat: recipes.id, kind: "compact", person: mara.id, at: h.t.clock.now() });
  for (let i = 0; i < 5; i++) { await h.run(1, ["turn"]); await Bun.sleep(200); }
  expect(h.t.engines.calls().length).toBe(calls);
  expect((await h.sql`select count(*)::int as n from jobs where chat = ${recipes.id} and kind in ('harvest', 'handover')`)[0].n).toBe(0);
  expect((await h.sql`select count(*)::int as n from requests where chat = ${recipes.id} and kind = 'compact' and done_at is null`)[0].n).toBe(1);
  expect((await h.sql`select count(*)::int as n from questions where chat = ${recipes.id}`)[0].n).toBe(0);
  const asked = "The channel of Recipes was deleted in Discord. Its agent and history are still here.";
  expect(await until(h, () => read(h, mara.discord!.place).some((l) => l.startsWith(asked)))).toBe(true);
  const q = (await h.sql`select * from questions where kind = 'channel-gone'`)[0];
  expect(h.discord.buttons(q.platform_id).map((b) => b.label)).toEqual(["Reconnect", "Delete", "❌ Withdraw"]);
  await h.run(40, ["turn"]);
  expect((await h.sql`select count(*)::int as n from questions where kind = 'channel-gone'`)[0].n).toBe(1);
  // Reconnect runs at once: a new channel named Recipes in the chats' folder, bound to the same chat and conversation.
  await press(h, "channel-gone", "Reconnect");
  expect(await until(h, async () => !(await chatNamed(h, "Recipes"))!.gone_at)).toBe(true);
  const back = (await chatNamed(h, "Recipes"))!;
  expect(back.place).not.toBe(recipes.place);
  expect(h.discord.channels.get(back.place)).toMatchObject({ name: "Recipes", parent_id: h.folders!.chats });
  expect(back.session).toBe(session);
  expect(await until(h, () => read(h, back.place).includes("Recipes is back in a new channel. The old channel's messages are gone."))).toBe(true);
  h.script({ steps: [{ text: "Still soup." }] });
  const next = h.discord.say(back.place, "111", "and tomorrow?");
  expect(await until(h, async () => !!(await h.message(next.id))?.delivered_at)).toBe(true);
  expect(h.t.engines.calls().at(-1)!.args).toContain(session!);
  expect(await until(h, async () => (await h.sql`select answer from messages where id = ${waiting}`)[0].answer !== null)).toBe(true);
}, SLOW);

test("[CH30] Delete on General's question posts the same delete preview, which still needs Approve", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.discord.removeChannel(recipes.place);
  await press(h, "channel-gone", "Delete");
  expect(await until(h, async () => (await h.sql`select 1 from questions where kind = 'delete'`).length > 0)).toBe(true);
  const preview = (await h.sql`select * from questions where kind = 'delete'`)[0];
  expect(preview.shows).toStartWith("Delete Recipes?");
  expect(Number(preview.chat)).toBe(Number(mara.discord!.id));
  await h.run(3, ["turn"]);
  expect(await chatNamed(h, "Recipes")).toBeDefined();
}, SLOW);

test("[CH53] a chat whose channel is gone can be reconnected in words too, and an archived one gets its new channel in Archive", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set state = 'archived', archived_overwrites = '[]'::jsonb where id = ${recipes.id}`;
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))!.gone_at, 40)).toBe(true);
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "reconnect recipes");
  expect(await tool(ctx, "chat_reconnect", { chat: "Recipes" })).toEqual({ refused: false, text: "Done: Recipes" });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes"))!.gone_at)).toBe(true);
  const back = (await chatNamed(h, "Recipes"))!;
  expect(h.discord.channels.get(back.place)!.parent_id).toBe(h.folders!.archive);
  expect(h.discord.write(back.place, "111", "hi")).toBeNull();
}, SLOW);

test("[CH09][CH56][CH06] a channel made by hand in the chats' folder becomes a chat of the person who made it, with their defaults and no preview; one with a used name gets the next free number, and General says so", async () => {
  const { h, mara } = await household();
  // Mara's own default is not the household's: another preset, another model it offers, another effort.
  const { setting } = await import("./test-chats.ts");
  const { OPUS } = await import("./test-chats.ts");
  const { presetId } = await import("../engines/presets.ts");
  const hers = { engine: "claude-code", model: "sonnet", models: ["haiku"], provider: "anthropic", effort: "low", pays: "plan" } as const;
  setting(h, { presets: [OPUS, hers], people: { [String(mara.id)]: { preset: presetId(hers as never), model: "haiku" } } });
  await h.chat(mara.id, "discord", "Recipes");
  const plain = h.discord.channel("garden", 0, h.folders!.chats, "111");
  const used = h.discord.channel("🍲-recipes", 0, h.folders!.chats, "111");
  expect(await until(h, async () => !!(await chatNamed(h, "garden")) && !!(await chatNamed(h, "🍲-recipes 2")), 40)).toBe(true);
  const garden = (await chatNamed(h, "garden"))!;
  expect({ person: Number(garden.person), place: garden.place, state: garden.state, engine: garden.engine, preset: garden.preset, model: garden.model })
    .toEqual({ person: Number(mara.id), place: plain.id, state: "open", engine: "claude-code", preset: presetId(hers as never), model: "haiku" });
  expect(h.discord.channels.get(used.id)!.name).toBe("🍲-recipes 2");
  expect(await h.sql`select * from questions`).toEqual([]);
  expect(await until(h, () => read(h, mara.discord!.place).includes("There is already a chat called Recipes, so the channel 🍲-recipes is now 🍲-recipes 2."))).toBe(true);
  h.script({ steps: [{ text: "Tomatoes." }] });
  const m = h.discord.say(plain.id, "111", "what to plant?");
  expect(await until(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  // Its engine starts on her setup.
  const args = h.t.engines.calls().at(-1)!.args;
  expect(args[args.indexOf("--model") + 1]).toBe("haiku");
  expect(args[args.indexOf("--effort") + 1]).toBe("low");
  // With no machine of her own, a channel she makes by hand runs on the household's default machine (CH06).
  setting(h, { householdMachine: "attic" });
  h.discord.channel("herbs", 0, h.folders!.chats, "111");
  expect(await until(h, async () => !!(await chatNamed(h, "herbs")), 40)).toBe(true);
  expect((await chatNamed(h, "herbs"))!.machine).toBe("attic");
}, SLOW);

test("[CH09][IH15] missing View Audit Log holds only discovery: existing chats still answer and discovery resumes when granted", async () => {
  const { h, mara } = await household();
  const role = h.discord.members.get(h.discord.bot.id)![0]!;
  const full = h.discord.roles.get(role)!.permissions;
  h.discord.roles.get(role)!.permissions = String(BigInt(full) & ~(1n << 7n));
  const check = async () => (await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs }))
    .findings.filter((f) => f.kind.startsWith("bot-")).map((f): string => said(f.what));
  expect(await check()).toEqual(["The bot lacks View Audit Log in Lind household, so channels made by hand cannot become chats until that right is given. Existing chats still work."]);
  const plain = h.discord.channel("garden", 0, h.folders!.chats, "111");
  h.script({ steps: [{ text: "Still here." }] });
  const message = h.discord.say(mara.discord!.place, "111", "hello");
  expect(await until(h, async () => !!(await h.message(message.id))?.delivered_at)).toBe(true);
  expect(read(h, mara.discord!.place)).toContain("Still here.");
  await h.run(31, ["turn"]);
  expect(h.discord.requests.filter((r) => r.path.endsWith("/audit-logs"))).toHaveLength(0);
  expect(await chatNamed(h, "garden")).toBeUndefined();
  h.discord.roles.get(role)!.permissions = full;
  expect(await check()).toEqual([]);
  expect(await until(h, async () => (await chatNamed(h, "garden"))?.place === plain.id, 40)).toBe(true);
  expect(Number((await chatNamed(h, "garden"))!.person)).toBe(Number(mara.id));
}, SLOW);

test("[CH53] a reconnect keeps the channel it made: when a later step fails, the next try goes on with that channel and makes no second one", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set state = 'archived', archived_overwrites = '[]'::jsonb where id = ${recipes.id}`;
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))!.gone_at, 40)).toBe(true);
  // The channel is made; setting who writes there in Archive then fails once.
  h.discord.failingOverwrites = 1;
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "reconnect recipes");
  await tool(ctx, "chat_reconnect", { chat: "Recipes" });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes"))!.gone_at)).toBe(true);
  const made = [...h.discord.channels.values()].filter((c) => c.name === "Recipes");
  expect(made.length).toBe(1);
  expect((await chatNamed(h, "Recipes"))!.place).toBe(made[0]!.id);
  expect(h.discord.write(made[0]!.id, "111", "hi")).toBeNull();
}, SLOW);

test("[CH53] a reconnect whose channel's making got no answer looks for it first, and keeps it: one channel is made, not two", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))!.gone_at, 40)).toBe(true);
  h.discord.failingChannels = { status: 0, times: 1 };
  const ctx = await ownTurn(h, mara.discord!.id, mara.id, "reconnect recipes");
  await tool(ctx, "chat_reconnect", { chat: "Recipes" });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes"))!.gone_at)).toBe(true);
  const made = [...h.discord.channels.values()].filter((c) => c.name === "Recipes");
  expect(made.length).toBe(1);
  expect((await chatNamed(h, "Recipes"))!.place).toBe(made[0]!.id);
}, SLOW);

test("[CH52] a channel renamed in Discord renames the chat with no question; renamed to a name another chat uses, it gets the next free number and General says so", async () => {
  const { h, mara } = await household();
  await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  h.discord.channels.get(plans.place)!.name = "weekly-plans";
  expect(await until(h, async () => !!(await chatNamed(h, "weekly-plans")), 40)).toBe(true);
  h.discord.channels.get(plans.place)!.name = "recipes";
  expect(await until(h, async () => !!(await chatNamed(h, "recipes 2")), 40)).toBe(true);
  expect(h.discord.channels.get(plans.place)!.name).toBe("recipes 2");
  expect(await until(h, () => read(h, mara.discord!.place).includes("You renamed weekly-plans to recipes, which is taken, so it is now recipes 2."))).toBe(true);
  expect(await h.sql`select * from questions`).toEqual([]);
  // An emoji added is a rename too, though the name compares as before.
  h.discord.channels.get(plans.place)!.name = "🍲-recipes 2";
  expect(await until(h, async () => !!(await chatNamed(h, "🍲-recipes 2")), 40)).toBe(true);
}, SLOW);

test("[CH63][AM02] a chat asked in words to rename itself, or another by name, does so at once with no question; a used name gets the next free number and the reply says so", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.chat(mara.id, "discord", "Garden");
  const channel = h.discord.channels.get(recipes.place)!;
  const ctx = await ownTurn(h, recipes.id, mara.id, "rename this chat to car");
  expect(await tool(ctx, "chat_rename", { name: "car" })).toEqual({ refused: false, text: "Done: Recipes" });
  expect(await until(h, async () => (await chatNamed(h, "car"))?.id === recipes.id)).toBe(true);
  expect(channel.name).toBe("car");
  expect(await until(h, () => read(h, recipes.place).includes("Recipes is now called car."))).toBe(true);
  expect(await h.sql`select * from questions`).toEqual([]);
  // From General, by its name, to the name another chat uses: the next free number, said in the reply.
  const again = await ownTurn(h, mara.discord!.id, mara.id, "rename the car chat to garden");
  expect((await tool(again, "chat_rename", { chat: "car", name: "garden" })).refused).toBe(false);
  expect(await until(h, async () => (await chatNamed(h, "garden 2"))?.id === recipes.id)).toBe(true);
  expect(channel.name).toBe("garden 2");
  expect(await until(h, () => read(h, mara.discord!.place).includes("There is already a chat called garden, so car is now called garden 2."))).toBe(true);
  // The channel read sees the Hub's own rename as no rename by hand: nothing more is changed or said.
  const patches = () => h.discord.requests.filter(r => r.method === "PATCH" && r.path.endsWith(`/channels/${recipes.place}`)).length;
  const before = patches();
  await h.run(35);
  expect(patches()).toBe(before);
  expect(read(h, mara.discord!.place).join("\n")).not.toContain("You renamed");
  // An agent's number and a General are refused, and nothing is asked of the chats.
  const third = await ownTurn(h, recipes.id, mara.id, "rename this chat to #7");
  expect(await tool(third, "chat_rename", { name: "#7" })).toEqual({ refused: true, text: "#7 is how a message names an agent by its number, so no chat can be called that; pick another name" });
  const fourth = await ownTurn(h, mara.discord!.id, mara.id, "rename this chat to home");
  expect(await tool(fourth, "chat_rename", { name: "home" })).toEqual({ refused: true, text: "General is a General, whose name never changes." });
  expect(await tool(fourth, "chat_rename", { chat: "garden 2", name: "🍲" })).toEqual({ refused: true, text: "A chat needs a name with a letter or a number, so garden 2 is not renamed." });
  expect(await h.sql`select kind from requests where state = 'open'`).toEqual([]);
  expect(h.discord.channels.get(mara.discord!.place)!.name).toBe("general");
  // An archived chat is renamed too and stays archived.
  await request(h.sql, { chat: recipes.id, kind: "archive", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "garden 2"))!.state === "archived")).toBe(true);
  await tool(await ownTurn(h, mara.discord!.id, mara.id, "rename garden 2 to soups"), "chat_rename", { chat: "garden 2", name: "soups" });
  expect(await until(h, async () => (await chatNamed(h, "soups"))?.id === recipes.id)).toBe(true);
  expect(channel.name).toBe("soups");
  expect(channel.parent_id).toBe(h.folders!.archive);
  expect((await chatNamed(h, "soups"))!.state).toBe("archived");
  // A chat whose channel was deleted is reconnected first.
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "soups"))!.gone_at, 40)).toBe(true);
  expect(await tool(await ownTurn(h, mara.discord!.id, mara.id, "rename soups to stews"), "chat_rename", { chat: "soups", name: "stews" })).toEqual({ refused: true, text: "The channel of soups was deleted in Discord. Reconnect it first." });
}, SLOW);

test("[CH63] a rename in words Discord refuses for good is said once in the reply, and the chat keeps its name; a Telegram chat is not renamed", async () => {
  const { h, mara } = await household({ telegram: true });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const family = await h.chat(mara.id, "telegram", "Family");
  expect(await tool(await ownTurn(h, family.id, mara.id, "rename this chat to home"), "chat_rename", { name: "home" })).toEqual({ refused: true, text: "Family is on Telegram, where the Hub renames no chat." });
  const c = h.discord.channels.get(recipes.place)!;
  c.permission_overwrites = [...c.permission_overwrites.filter(o => o.id !== h.discord.bot.id), { id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 4n) }];
  const ctx = await ownTurn(h, recipes.id, mara.id, "rename this chat to car");
  await tool(ctx, "chat_rename", { name: "car" });
  const text = "Recipes is not renamed: Discord refused (Missing Permissions).";
  expect(await until(h, () => read(h, recipes.place).includes(text))).toBe(true);
  await h.run(35);
  expect(read(h, recipes.place).filter(s => s === text)).toHaveLength(1);
  expect((await chatNamed(h, "Recipes"))?.id).toBe(recipes.id);
  expect(c.name).toBe("Recipes");
}, SLOW);

test("[CH37] a channel the bot cannot view is hidden, never deleted: Discord's list leaves it out, its id says so, the Board warns, and it is followed again once it shows; only Unknown Channel makes it gone", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const channel = h.discord.channels.get(recipes.place)!;
  const hide = { id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 10n) };
  channel.permission_overwrites.push(hide);
  expect(await until(h, async () => (await h.sql`select 1 from warnings where kind = 'channel-hidden'`).length > 0, 40)).toBe(true);
  await h.run(31, ["turn"]);
  expect((await chatNamed(h, "Recipes"))!.gone_at).toBeNull();
  // Renamed while hidden, then shown again: followed as before.
  channel.name = "soups";
  channel.permission_overwrites = channel.permission_overwrites.filter((o) => o !== hide);
  expect(await until(h, async () => !!(await chatNamed(h, "soups")), 40)).toBe(true);
  expect(await h.sql`select key from warnings where kind = 'channel-hidden'`).toEqual([]);
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "soups"))!.gone_at, 40)).toBe(true);
}, SLOW);

test("[CH53] a reconnect keeps the folder it made its channel in: a chat reopened after the making got no answer finds that channel in Archive, moves it to Chats, and makes no second one", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`update chats set state = 'archived', archived_overwrites = '[]'::jsonb where id = ${recipes.id}`;
  h.discord.removeChannel(recipes.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))!.gone_at, 40)).toBe(true);
  // Made in Archive; the answer never comes.
  h.discord.failingChannels = { status: 0, times: 1 };
  const asked = await request(h.sql, { chat: recipes.id, kind: "reconnect", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !!(await h.sql`select args from requests where id = ${asked}`)[0].args.unsure)).toBe(true);
  // The person reopens the chat before the next try: a chat with no channel opens with nothing to move.
  await h.sql`update chats set state = 'open', archived_overwrites = null, archived_from = null where id = ${recipes.id}`;
  expect(await until(h, async () => !(await chatNamed(h, "Recipes"))!.gone_at)).toBe(true);
  const made = [...h.discord.channels.values()].filter((c) => c.name === "Recipes");
  expect(made.length).toBe(1);
  expect(made[0]!.parent_id).toBe(h.folders!.chats);
  expect((await chatNamed(h, "Recipes"))!.place).toBe(made[0]!.id);
  await h.run(31, ["turn"]);
  expect((await chatNamed(h, "Recipes"))!.state).toBe("open");
}, SLOW);

test("[CH09] the maker of a channel made by hand is found however far back the audit log holds its making: the log is read page by page", async () => {
  const { h, mara } = await household();
  // The channel's making, then 150 later makings of other channels, all in one moment before the next channel read.
  const plain = h.discord.channel("garden", 0, h.folders!.chats, "111");
  for (let i = 0; i < 150; i++) h.discord.audit.unshift({ id: h.discord.id(), action_type: 10, target_id: h.discord.id(), user_id: h.discord.guild.owner_id });
  expect(await until(h, async () => (await chatNamed(h, "garden"))?.place === plain.id, 40)).toBe(true);
  expect(Number((await chatNamed(h, "garden"))!.person)).toBe(Number(mara.id));
  expect(h.discord.requests.filter((r) => r.path.endsWith("/audit-logs")).some((r) => !!r.query.before)).toBe(true);
}, SLOW);

test("[CH37] Unknown Channel on a message read settles it immediately, without a channel-list read; Missing Access does not", async () => {
  const { h, mara } = await household({ start: false });
  const gone = await h.chat(mara.id, "discord", "Recipes");
  const hidden = await h.chat(mara.id, "discord", "Garden");
  h.discord.channels.get(hidden.place)!.permission_overwrites.push({ id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 10n) });
  h.discord.removeChannel(gone.place);
  await h.start({ parts: { read: true, turns: false, post: false } });
  await h.run(1);
  expect((await chatNamed(h, "Recipes"))!.gone_at).not.toBeNull();
  expect((await chatNamed(h, "Garden"))!.gone_at).toBeNull();
  await h.run(10);
  const reads = h.discord.requests.filter((r) => r.method === "GET" && r.path.endsWith(`/channels/${gone.place}/messages`));
  expect(reads).toHaveLength(1);
  expect(h.discord.requests.filter((r) => r.path.endsWith(`/guilds/${h.discord.guild.id}/channels`))).toHaveLength(0);
  expect(Number((await chatNamed(h, "Recipes"))!.person)).toBe(Number(mara.id));
}, SLOW);


test("[AM02][CH52][CH09] reserved agent numbers are refused on rename and hand-made channels", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.discord.channels.get(recipes.place)!.name = "🍲-#7";
  const manual = h.discord.channel("#8", 0, h.folders!.chats, "111");
  await h.run(35);
  expect((await chatNamed(h, "Recipes"))?.id).toBe(recipes.id);
  expect(h.discord.channels.get(recipes.place)!.name).toBe("Recipes");
  expect(await h.sql`select 1 from chats where place = ${manual.id}`).toHaveLength(0);
  expect(read(h, mara.discord!.place).join("\n")).toContain("no chat can be called that");
  manual.name = "Garden";
  expect(await until(h, async () => !!await chatNamed(h, "Garden"), 40)).toBe(true);
}, SLOW);

for (const kind of ["retry", "reconnect"] as const) test(`[CH53][CH61] ${kind} finds a hidden uncertain creation by its audit identity`, async () => {
  const { h, mara } = await household();
  let recipes;
  if (kind === "retry") {
    h.discord.failingChannels = { status: 0, times: 1 };
    await tool(await ownTurn(h, mara.discord!.id, mara.id), "chat_new", { name: "Recipes" });
    await press(h, "new-chat", "✅ Approve");
    expect(await until(h, async () => !!(await h.sql`select 1 from chat_steps where state = 'unknown'`).length)).toBe(true);
    recipes = (await chatNamed(h, "Recipes"))!;
  } else {
    recipes = await h.chat(mara.id, "discord", "Recipes");
    h.discord.removeChannel(recipes.place);
    expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))!.gone_at, 40)).toBe(true);
    h.discord.failingChannels = { status: 0, times: 1 };
    await request(h.sql, { chat: recipes.id, kind, at: h.t.clock.now() });
    expect(await until(h, async () => !!(await h.sql`select 1 from requests where args->>'unsure' = 'true'`).length)).toBe(true);
  }
  const made = [...h.discord.channels.values()].find(c => c.name === "Recipes")!;
  made.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 10n) }];
  made.name = "Dinner";
  made.parent_id = null;
  const posts = () => h.discord.requests.filter(r => r.method === "POST" && r.path.endsWith(`/guilds/${h.discord.guild.id}/channels`)).length;
  const before = posts();
  if (kind === "retry") await request(h.sql, { chat: recipes.id, kind, at: h.t.clock.now() });
  await h.run(6);
  expect(posts()).toBe(before);
  expect((await h.sql`select place from chats where id = ${recipes.id}`)[0].place).not.toBe(made.id);
  made.permission_overwrites = [];
  if (kind === "retry") await request(h.sql, { chat: recipes.id, kind, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select place from chats where id = ${recipes.id}`)[0].place === made.id)).toBe(true);
  expect(posts()).toBe(before);
}, SLOW);

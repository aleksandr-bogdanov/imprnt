import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { upgradeStore } from "../install.ts";
import { request } from "./lifecycle.ts";
import { freeName, nameKey, sameName, taken } from "./names.ts";
import { chatNamed, household, ownTurn, tool, until } from "./test-lifecycle.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

test("[CH54] names are unique in the household: two names that differ only in case, dashes for spaces and emoji are one name, and the store refuses a second chat of it, of one person or of two", async () => {
  expect(sameName("Recipes", "recipes")).toBe(true);
  expect(sameName("Recipes", "🍲-recipes")).toBe(true);
  expect(sameName("Weekly plans", "weekly-plans")).toBe(true);
  expect(sameName("Recipes", "Recipes 2")).toBe(false);
  expect(nameKey("🍲 Weekly  Plans")).toBe("weekly-plans");
  // Underscores are no dashes: only case, dashes for spaces and emoji make two names one.
  expect(sameName("meal_plan", "meal-plan")).toBe(false);
  const { h, mara } = await household();
  const sam = await h.person("Sam Okafor", { discord: "222" });
  await h.chat(mara.id, "discord", "Recipes");
  expect(await freeName(h.sql, "🍲-recipes")).toBe("🍲-recipes 2");
  await expect(h.chat(sam.id, "discord", "recipes")).rejects.toThrow(/chats_name_key/);
  await expect(h.chat(mara.id, "discord", "🍲-Recipes")).rejects.toThrow(/chats_name_key/);
  for (const emoji of ["1️⃣", "#️⃣", "*⃣", "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"]) {
    await expect(h.chat(sam.id, "discord", `Recipes ${emoji}`)).rejects.toThrow(/chats_name_key/);
  }
  expect(await freeName(h.sql, "Recipes 1")).toBe("Recipes 1");
}, SLOW);

test("[CH59] one function finds the next free number, also for names the same step has given out and not stored yet", async () => {
  const { h, mara } = await household({ start: false });
  await h.chat(mara.id, "discord", "General Kit Moss");
  await h.chat(mara.id, "discord", "General Kit Moss 2");
  const first = await freeName(h.sql, "General Kit Moss");
  expect(first).toBe("General Kit Moss 3");
  expect(await freeName(h.sql, "General Kit Moss", null, [first])).toBe("General Kit Moss 4");
}, SLOW);

test("[CH57] an archived chat keeps its name, and so does one whose channel was deleted; a chat the Hub deleted frees it", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const plans = await h.chat(mara.id, "discord", "Plans");
  await request(h.sql, { chat: recipes.id, kind: "archive", person: mara.id, at: h.t.clock.now() });
  h.discord.removeChannel(plans.place);
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))!.state === "archived" && !!(await chatNamed(h, "Plans"))!.gone_at, 40)).toBe(true);
  const ctx = await ownTurn(h, mara.discord!.id, mara.id);
  await tool(ctx, "chat_new", { name: "Recipes" });
  await tool(ctx, "chat_new", { name: "Plans" });
  expect((await h.sql`select subject->>'name' as name from questions where kind = 'new-chat' order by id`).map((r: any) => r.name)).toEqual(["Recipes 2", "Plans 2"]);
  // Deleted by the Hub, its name is free again.
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => !(await chatNamed(h, "Recipes")))).toBe(true);
  await tool(ctx, "chat_new", { name: "Recipes" });
  expect((await h.sql`select subject->>'name' as name from questions where kind = 'new-chat' order by id desc limit 1`)[0].name).toBe("Recipes");
}, SLOW);


test("[CH54][CH57][AM02] upgrading existing emoji keys preserves names and resolves collisions before lookup", async () => {
  const { h, mara } = await household({ start: false });
  const original = await h.chat(mara.id, "discord", "Recipes 1️⃣");
  await h.sql`update chats set name_key = 'recipes-1', state = 'archived' where id = ${original.id}`;
  const collision = await h.chat(mara.id, "discord", "Recipes");
  const numbered = await h.chat(mara.id, "discord", "Recipes 2");
  // Old numeric key also conflicts with a legitimate literal number's new key.
  const literal = await h.chat(mara.id, "discord", "Temporary");
  await h.sql`update chats set name = 'Recipes 1', name_key = 'old-literal' where id = ${literal.id}`;
  await upgradeStore(h.t.home, h.t.machine);
  expect((await h.sql`select name, name_key from chats where id = ${original.id}`)[0]).toEqual({ name: "Recipes 1️⃣", name_key: "recipes" });
  expect((await h.sql`select name, name_key from chats where id = ${collision.id}`)[0]).toEqual({ name: "Recipes 3", name_key: "recipes-3" });
  expect((await h.sql`select name_key from chats where id = ${numbered.id}`)[0].name_key).toBe("recipes-2");
  expect((await h.sql`select name_key from chats where id = ${literal.id}`)[0].name_key).toBe("recipes-1");
  expect(await freeName(h.sql, "Recipes")).toBe("Recipes 4");
  await expect(h.chat(mara.id, "discord", "Recipes")).rejects.toThrow(/chats_name_key/);
  const before = await h.sql`select id, name, name_key from chats order by id`;
  await upgradeStore(h.t.home, h.t.machine);
  expect(await h.sql`select id, name, name_key from chats order by id`).toEqual(before);
  await h.start();
  expect(await until(h, () => h.discord.channels.get(collision.place)?.name === "Recipes 3", 100)).toBe(true);
}, SLOW);

test("[CH54][AM02] migration renames a collision even when its new key equals its old key", async () => {
  const { h, mara } = await household({ start: false });
  const older = await h.chat(mara.id, "discord", "Recipes");
  const newer = await h.chat(mara.id, "discord", "Temporary");
  h.discord.channels.get(newer.place)!.name = "Recipes 2️⃣";
  await h.sql`update chats set name = 'Recipes 2️⃣', name_key = 'recipes-2', channel_name = 'Recipes 2️⃣' where id = ${newer.id}`;
  await upgradeStore(h.t.home, h.t.machine);
  expect((await h.sql`select name, name_key, channel_name from chats where id = ${newer.id}`)[0])
    .toEqual({ name: "Recipes 2️⃣ 2", name_key: "recipes-2", channel_name: null });
  expect((await h.sql`select name from chats where id = ${older.id}`)[0].name).toBe("Recipes");
  expect(sameName("Recipes", (await h.sql`select name from chats where id = ${newer.id}`)[0].name)).toBe(false);
  const before = await h.sql`select id, name, name_key from chats order by id`;
  await upgradeStore(h.t.home, h.t.machine);
  expect(await h.sql`select id, name, name_key from chats order by id`).toEqual(before);
  await h.start();
  expect(await until(h, () => h.discord.channels.get(newer.place)?.name === "Recipes 2️⃣ 2", 100)).toBe(true);
}, SLOW);

test("[CH54][CH58] the Discord Generals, all called General, stand side by side in the store and through an upgrade; to any other chat General is a name in use", async () => {
  const { h, mara } = await household({ start: false });
  const sam = await h.person("Sam Okafor", { discord: "222" });
  await h.sql`update chats set name = 'General', name_key = 'general' where general`;
  expect((await h.sql`select count(*)::int as n from chats where general and name_key = 'general'`)[0].n).toBe(2);
  expect(await freeName(h.sql, "general")).toBe("general 2");
  expect(await taken(h.sql, "General", mara.discord!.id, true)).toBe(false);
  expect(await taken(h.sql, "General", mara.discord!.id)).toBe(true);
  // An upgrade that re-keys the store gives no General a number.
  const stale = await h.chat(sam.id, "discord", "Recipes 1️⃣");
  await h.sql`update chats set name_key = 'recipes-1' where id = ${stale.id}`;
  await upgradeStore(h.t.home, h.t.machine);
  expect((await h.sql`select name from chats where general order by id`).map((r: { name: string }) => r.name)).toEqual(["General", "General"]);
}, SLOW);

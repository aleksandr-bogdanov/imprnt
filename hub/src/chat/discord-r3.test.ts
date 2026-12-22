import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { request } from "./lifecycle.ts";
import { chatNamed, household, ownTurn, press, read, tool, until } from "./test-lifecycle.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;

for (const kind of ["retry", "reconnect", "delete"] as const) for (const audit of [true, false]) {
  test(`[CH61][CH53][CH25] ${kind} resolves an absent creation once after its evidence window (audit ${audit})`, async () => {
    const { h, mara } = await household();
    let chat;
    if (kind === "reconnect") {
      chat = await h.chat(mara.id, "discord", "Recipes");
      h.discord.removeChannel(chat.place);
      expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
      h.discord.failingChannels = { status: 503, times: 1 };
      await request(h.sql, { chat: chat.id, kind, at: h.t.clock.now() });
      expect(await until(h, async () => !!(await h.sql`select 1 from requests where args->>'unsure' = 'true'`).length)).toBe(true);
    } else {
      h.discord.failingChannels = { status: 503, times: 1 };
      await tool(await ownTurn(h, mara.discord!.id, mara.id), "chat_new", { name: "Recipes" });
      await press(h, "new-chat", "✅ Approve");
      expect(await until(h, async () => !!(await h.sql`select 1 from chat_steps where state = 'unknown'`).length)).toBe(true);
      chat = (await chatNamed(h, "Recipes"))!;
      await request(h.sql, { chat: chat.id, kind, at: h.t.clock.now() });
    }
    if (!audit) {
      const everyone = h.discord.roles.get(h.discord.guild.id)!;
      everyone.permissions = String(BigInt(everyone.permissions) & ~(1n << 7n));
    }
    const auditReads = () => h.discord.requests.filter(r => r.path.includes("audit-logs")).length;
    const before = auditReads();
    await h.run(10);
    expect(auditReads()).toBe(before);
    expect(await until(h, async () => {
      const row = await chatNamed(h, "Recipes");
      return kind === "delete" ? !row : kind === "retry" ? row?.state === "open" : row?.gone_at === null;
    }, 100)).toBe(true);
    const lines = () => read(h, mara.discord!.place).filter(s => lineLike("lineCreationAbsent").test(s));
    expect(await until(h, () => lines().length === 1)).toBe(true);
    expect(auditReads() - before).toBe(1);
    await h.run(10);
    expect(lines()).toHaveLength(1);
    expect(auditReads() - before).toBe(1);
    expect([...h.discord.channels.values()].filter(c => c.name === "Recipes")).toHaveLength(kind === "delete" ? 0 : 1);
  }, SLOW);
}

test("[CH53][X35] a reconnect whose creations keep getting no answer says once that the channel was treated as not made", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.discord.removeChannel(chat.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  h.discord.failingChannels = { status: 503, times: 3 };
  await request(h.sql, { chat: chat.id, kind: "reconnect", at: h.t.clock.now() });
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.gone_at === null, 150)).toBe(true);
  expect(h.discord.requests.filter(r => r.method === "POST" && r.path.endsWith("/channels")).length).toBeGreaterThanOrEqual(4);
  expect(read(h, mara.discord!.place).filter(s => lineLike("lineCreationAbsent").test(s))).toHaveLength(1);
  expect([...h.discord.channels.values()].filter(c => c.name === "Recipes")).toHaveLength(1);
}, SLOW);

test("[IH28][CH11][CH20] strict fallback preserves the bot's channel-only access even when Discord refuses it", async () => {
  const { h, mara } = await household();
  const { openApps } = await import("./runtime.ts");
  const { Discord, WRITE_BITS } = await import("./discord.ts");
  const { onlyBotWrites } = await import("./people.ts");
  const chat = await h.chat(mara.id, "discord", "Recipes");
  const channel = h.discord.channels.get(chat.place)!;
  channel.parent_id = null;
  const everyone = h.discord.roles.get(h.discord.guild.id)!;
  everyone.permissions = String(BigInt(everyone.permissions) & ~(1n << 10n));
  channel.permission_overwrites = [
    { id: h.discord.bot.id, type: 1, allow: String(1n << 10n), deny: "0" },
    { id: "111", type: 1, allow: String((1n << 11n) | (1n << 17n)), deny: "0" },
  ];
  h.discord.strictOverwriteBits = true;
  const discord = (await openApps(h.t.home, h.sql)).discord as InstanceType<typeof Discord>;
  await expect(onlyBotWrites(discord, h.discord.guild.id, channel, h.discord.bot.id)).rejects.toThrow();
  expect(h.discord.effective(channel.id, h.discord.bot.id) & (1n << 10n)).toBe(1n << 10n);
  expect(channel.permission_overwrites.find(o => o.id === h.discord.bot.id)).toEqual({ id: h.discord.bot.id, type: 1, allow: String(1n << 10n), deny: "0" });
  expect(h.discord.effective(channel.id, "111") & WRITE_BITS).not.toBe(0n);
}, SLOW);

test("[CH53] an open chat's recovered channel whose move Discord refuses is bound with the ordinary line, not the archive one", async () => {
  const { h, mara } = await household();
  const chat = await h.chat(mara.id, "discord", "Recipes");
  h.discord.removeChannel(chat.place);
  expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
  h.discord.failingChannels = { status: 0, times: 1 };
  await request(h.sql, { chat: chat.id, kind: "reconnect", at: h.t.clock.now() });
  expect(await until(h, async () => !!(await h.sql`select 1 from requests where args->>'unsure' = 'true'`).length)).toBe(true);
  const made = [...h.discord.channels.values()].find(c => c.name === "Recipes")!;
  made.parent_id = null;
  made.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 4n) }];
  expect(await until(h, async () => (await chatNamed(h, "Recipes"))?.place === made.id, 60)).toBe(true);
  expect(await until(h, () => read(h, made.id).some(s => s.includes("Recipes is back in a new channel")))).toBe(true);
  expect([...read(h, made.id), ...read(h, mara.discord!.place)].join("\n")).not.toContain("archive protection");
  expect((await chatNamed(h, "Recipes"))?.state).toBe("open");
}, SLOW);

for (const kind of ["reconnect", "delete"] as const) test(`[CH61][CH53][CH25] ${kind} ends once when the recovered channel stays hidden from the bot, without reading the audit log each second`, async () => {
  const { h, mara } = await household();
  let chat;
  if (kind === "reconnect") {
    chat = await h.chat(mara.id, "discord", "Recipes");
    h.discord.removeChannel(chat.place);
    expect(await until(h, async () => !!(await chatNamed(h, "Recipes"))?.gone_at)).toBe(true);
    h.discord.failingChannels = { status: 0, times: 1 };
    await request(h.sql, { chat: chat.id, kind, at: h.t.clock.now() });
    expect(await until(h, async () => !!(await h.sql`select 1 from requests where args->>'unsure' = 'true'`).length)).toBe(true);
  } else {
    h.discord.failingChannels = { status: 0, times: 1 };
    await tool(await ownTurn(h, mara.discord!.id, mara.id), "chat_new", { name: "Recipes" });
    await press(h, "new-chat", "✅ Approve");
    expect(await until(h, async () => !!(await h.sql`select 1 from chat_steps where state = 'unknown'`).length)).toBe(true);
    chat = (await chatNamed(h, "Recipes"))!;
  }
  const made = [...h.discord.channels.values()].find(c => c.name === "Recipes")!;
  made.permission_overwrites = [{ id: h.discord.bot.id, type: 1, allow: "0", deny: String(1n << 10n) }];
  if (kind === "delete") await request(h.sql, { chat: chat.id, kind, at: h.t.clock.now() });
  const auditReads = () => h.discord.requests.filter(r => r.path.includes("audit-logs")).length;
  const text = kind === "reconnect" ? "the bot cannot see the channel it made for it" : `its Discord channel, which stays there because ${line("reasonDeleteHidden")};`;
  expect(await until(h, () => read(h, mara.discord!.place).some(s => s.includes(text)), 100)).toBe(true);
  const before = auditReads();
  await h.run(20);
  expect(auditReads()).toBe(before);
  expect(read(h, mara.discord!.place).filter(s => s.includes(text))).toHaveLength(1);
  const row = await chatNamed(h, "Recipes");
  // One line for the delete: the channel kept is part of it, not a line of its own (X35).
  if (kind === "delete") { expect(row).toBeUndefined(); expect(read(h, mara.discord!.place).filter(s => s.includes("Recipes is deleted, except"))).toHaveLength(1); }
  else expect(row?.place).not.toBe(made.id);
}, SLOW);

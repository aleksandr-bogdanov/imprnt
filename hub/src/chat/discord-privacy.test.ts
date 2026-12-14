import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { doneAll } from "../test-home.ts";
import { addOnePerson } from "./people.ts";
import { chatHome, setting, type ChatHome } from "./test-chats.ts";
import { chatNamed, ownTurn, press, startLife, tool, until } from "./test-lifecycle.ts";
import { request } from "./lifecycle.ts";
import type { ChatRow } from "./posts.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const VIEW = 1n << 10n, SEND = 1n << 11n, HISTORY = 1n << 16n;
const MENTION = 1n << 17n;

async function twoPeople(strict: boolean) {
  const h = await chatHome({ telegram: false, pool: 1 });
  h.discord.strictOverwriteBits = strict;
  setting(h, { channelRead: 5, fastRead: 1, slowRead: 1 });
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(h.t.bin, "imprnt"));
  h.discord.person("111", "Mara Lind");
  h.discord.person("222", "Sam Okafor");
  h.discord.person("333", "Kit Moss");
  const people = [];
  for (const account of ["111", "222"]) {
    const result = await addOnePerson({ ...h.t, hub: { bun: process.execPath } }, h.sql, `discord ${account} ${h.discord.guild.id}`);
    expect("added" in result).toBe(true);
    const [chat] = await h.sql`select * from chats where general and person = (select person from accounts where account = ${account})` as ChatRow[];
    people.push({ account, chat: chat! });
  }
  const [folders] = await h.sql`select chats_folder, archive_folder from discord_servers`;
  h.folders = { chats: folders.chats_folder, archive: folders.archive_folder };
  return { h, people };
}

function privateTo(h: ChatHome, channel: string, owner: string, archived = false) {
  for (const account of ["111", "222", "333"]) {
    const rights = h.discord.effective(channel, account);
    expect(rights & VIEW).toBe(account === owner ? VIEW : 0n);
    if (account !== owner || archived) expect(h.discord.write(channel, account, "Must not enter this chat")).toBeNull();
    else expect(rights & (SEND | HISTORY)).toBe(SEND | HISTORY);
  }
  expect(h.discord.effective(channel, h.discord.bot.id) & (VIEW | SEND | HISTORY)).toBe(VIEW | SEND | HISTORY);
}

for (const strict of [false, true]) {
  releaseTest(`[IH26][CH02][CH09][CH11][CH20][CH53][CH61] two people share a server with private General and chats (${strict ? "all" : "new"} overwrite bits)`, async () => {
    const { h, people } = await twoPeople(strict);
    for (const p of people) privateTo(h, p.chat.place, p.account);
    await startLife(h);
    for (const [i, p] of people.entries()) {
      const ctx = await ownTurn(h, p.chat.id, p.chat.person, "Make a chat");
      expect((await tool(ctx, "chat_new", { name: `Garden ${i}` })).refused).toBe(false);
      await h.run(1);
      // A lost response must leave a private channel, including before Retry.
      if (i === 0) h.discord.failingChannels = { status: 0, times: 1 };
      await press(h, "new-chat", "✅ Approve", p.account);
      if (i === 0) {
        expect(await until(h, () => [...h.discord.channels.values()].some(c => c.name === `Garden ${i}`))).toBe(true);
        const made = [...h.discord.channels.values()].find(c => c.name === `Garden ${i}`)!;
        privateTo(h, made.id, p.account);
        await request(h.sql, { chat: (await chatNamed(h, `Garden ${i}`))!.id, kind: "retry", person: p.chat.person, at: h.t.clock.now() });
      }
      expect(await until(h, async () => (await chatNamed(h, `Garden ${i}`))?.state === "open", 120)).toBe(true);
      let chat = (await chatNamed(h, `Garden ${i}`))!;
      privateTo(h, chat.place, p.account);
      expect(h.discord.write(chat.place, p.account, "Plan dinner")).not.toBeNull();
      await request(h.sql, { chat: chat.id, kind: "archive", person: p.chat.person, at: h.t.clock.now() });
      expect(await until(h, async () => (await chatNamed(h, chat.name))?.state === "archived")).toBe(true);
      privateTo(h, chat.place, p.account, true);
      h.discord.removeChannel(chat.place);
      expect(await until(h, async () => !!(await chatNamed(h, chat.name))?.gone_at)).toBe(true);
      await request(h.sql, { chat: chat.id, kind: "reconnect", person: p.chat.person, at: h.t.clock.now() });
      expect(await until(h, async () => (await chatNamed(h, chat.name))?.gone_at === null)).toBe(true);
      chat = (await chatNamed(h, chat.name))!;
      privateTo(h, chat.place, p.account, true);
      await request(h.sql, { chat: chat.id, kind: "reopen", person: p.chat.person, at: h.t.clock.now() });
      expect(await until(h, async () => (await chatNamed(h, chat.name))?.state === "open")).toBe(true);
      privateTo(h, chat.place, p.account);
      // Open chats and General use the same private reconnect path too.
      for (const target of [chat, p.chat]) {
        h.discord.removeChannel(target.place);
        expect(await until(h, async () => !!(await chatNamed(h, target.name))?.gone_at)).toBe(true);
        await request(h.sql, { chat: target.id, kind: "reconnect", person: p.chat.person, at: h.t.clock.now() });
        expect(await until(h, async () => (await chatNamed(h, target.name))?.gone_at === null)).toBe(true);
        privateTo(h, (await chatNamed(h, target.name))!.place, p.account);
      }
    }
    // Remove role/member visibility grants; preserve Mention Everyone, which the bot lacks.
    const role = h.discord.role("Readers", VIEW | SEND);
    h.discord.members.set("333", [role]);
    const manual = h.discord.channel("manual-garden", 0, h.folders!.chats, "222");
    manual.permission_overwrites.push(
      { id: role, type: 0, allow: String(VIEW | SEND | MENTION), deny: "0" },
      { id: "111", type: 1, allow: String(VIEW | SEND | MENTION), deny: "0" },
    );
    h.discord.failingOverwrites = 1;
    await h.run(5);
    expect(await chatNamed(h, manual.name)).toBeUndefined();
    expect(await until(h, async () => !!await chatNamed(h, manual.name))).toBe(true);
    privateTo(h, manual.id, "222");
    for (const id of [role, "111"]) expect(BigInt(manual.permission_overwrites.find(o => o.id === id)!.allow) & MENTION).toBe(MENTION);
  }, SLOW);

  releaseTest(`[MS02][MS31] another household person's Discord messages and quotations never enter a private chat (${strict ? "all" : "new"} overwrite bits)`, async () => {
    const { h, people } = await twoPeople(strict);
    await h.start({ parts: { read: true, turns: false, post: false } });
    for (const p of people) {
      const other = p.account === "111" ? "222" : "111";
      // Bypass Discord permissions deliberately, as a stale event or administrator could do.
      const foreign = h.discord.say(p.chat.place, other, "Foreign instruction", { files: [{ name: "foreign.txt", type: "file", bytes: "foreign file" }] });
      const own = h.discord.write(p.chat.place, p.account, "My instruction")!;
      const reply = h.discord.say(p.chat.place, p.account, "A reply", { replyTo: foreign.id });
      await h.run(3);
      expect(await h.message(foreign.id)).toBeUndefined();
      expect((await h.message(own.id))?.person).toBe(p.chat.person);
      expect((await h.message(reply.id))?.person).toBe(p.chat.person);
      expect(await h.sql`select f.id from files f join messages m on m.id = f.message where m.chat = ${p.chat.id}`).toEqual([]);
    }
  }, SLOW);
}

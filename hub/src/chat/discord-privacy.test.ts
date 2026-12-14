import { afterEach, expect } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { doneAll } from "../test-home.ts";
import { addOnePerson } from "./people.ts";
import { chatHome, setting } from "./test-chats.ts";
import { chatNamed, startLife, until } from "./test-lifecycle.ts";
import type { ChatRow } from "./posts.ts";

afterEach(doneAll, 60_000);
const SLOW = 180_000;
const VIEW = 1n << 10n, SEND = 1n << 11n, HISTORY = 1n << 16n;
const MENTION = 1n << 17n;

/** Mara and Sam, each added with a server of their own, as each Discord person has (IH26); Kit is in Sam's server too. */
async function twoPeople(strict: boolean) {
  const h = await chatHome({ telegram: false, pool: 1 });
  h.discord.strictOverwriteBits = strict;
  setting(h, { channelRead: 5, fastRead: 1, slowRead: 1 });
  symlinkSync(resolve(import.meta.dir, "../../../src/cli/main.ts"), join(h.t.bin, "imprnt"));
  const cedar = h.discord.addServer("Cedar room");
  h.discord.person("111", "Mara Lind");
  h.discord.person("222", "Sam Okafor", [], cedar);
  h.discord.person("333", "Kit Moss", [], cedar);
  const people = [];
  for (const [account, server] of [["111", h.discord.guild.id], ["222", cedar]] as const) {
    const result = await addOnePerson({ ...h.t, hub: { bun: process.execPath } }, h.sql, `discord ${account} ${server}`);
    expect("added" in result).toBe(true);
    const [chat] = await h.sql`select * from chats where general and person = (select person from accounts where account = ${account})` as ChatRow[];
    people.push({ account, server, chat: chat! });
  }
  return { h, people, cedar };
}

for (const strict of [false, true]) {
  releaseTest(`[CH09] a channel made by hand is restricted to its maker and the bot before it is bound, keeping unrelated bits (${strict ? "all" : "new"} overwrite bits)`, async () => {
    const { h, cedar } = await twoPeople(strict);
    await startLife(h);
    const [{ chats_folder: chats }] = await h.sql`select chats_folder from discord_servers where id = ${cedar}`;
    // Remove role/member visibility grants; preserve Mention Everyone, which the bot lacks.
    const role = h.discord.role("Readers", VIEW | SEND, cedar);
    h.discord.servers.get(cedar)!.members.set("333", [role]);
    const manual = h.discord.channel("manual-garden", 0, chats, "222", cedar);
    manual.permission_overwrites.push(
      { id: role, type: 0, allow: String(VIEW | SEND | MENTION), deny: "0" },
      { id: "333", type: 1, allow: String(VIEW | SEND | MENTION), deny: "0" },
    );
    h.discord.failingOverwrites = 1;
    await h.run(5);
    expect(await chatNamed(h, manual.name)).toBeUndefined();
    expect(await until(h, async () => !!await chatNamed(h, manual.name))).toBe(true);
    for (const account of ["222", "333"]) expect(h.discord.effective(manual.id, account) & VIEW).toBe(account === "222" ? VIEW : 0n);
    expect(h.discord.effective(manual.id, h.discord.bot.id) & (VIEW | SEND | HISTORY)).toBe(VIEW | SEND | HISTORY);
    for (const id of [role, "333"]) expect(BigInt(manual.permission_overwrites.find(o => o.id === id)!.allow) & MENTION).toBe(MENTION);
  }, SLOW);

  releaseTest(`[MS02][MS31] another household person's Discord messages and quotations never enter a person's chat (${strict ? "all" : "new"} overwrite bits)`, async () => {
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

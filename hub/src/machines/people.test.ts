import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, readdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { household, until } from "../chat/test-lifecycle.ts";
import { machineLogin, personFolder } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { doneAll, onDone } from "../test-home.ts";

afterEach(doneAll);

const SLOW = 180_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");

releaseTest("[BD49] Add a person on Settings: their account, their General and their own vault, by the install's own step; their first message in General gets an answer", async () => {
  const { h } = await household();
  // Core from this repo makes the person's vault, as at the install.
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  const board = await testBoard(h.t);
  expect((await board.get("/settings/people/new")).text).toContain("Add a person Their chat app account: Discord with their account number and the server number, or Telegram with their account number.");
  // Sam has a server of his own, as each Discord person does (IH26).
  const server = h.discord.addServer("Okafor home");
  h.discord.person("222", "Sam Okafor", [], server);
  // Another Add holds the step: this press checks and makes nothing until it is done.
  const holder = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => holder.close());
  await holder`select pg_advisory_lock(hashtext('add-person'))`;
  const folders = () => (existsSync(h.t.home.people) ? readdirSync(h.t.home.people) : []);
  const before = { folders: folders(), channels: h.discord.channels.size };
  const pressing = board.post("/people/add", { accounts: `discord 222 ${server}` });
  await Bun.sleep(500);
  expect((await h.sql`select count(*)::int as n from people where name = 'Sam Okafor'`)[0].n).toBe(0);
  expect({ folders: folders(), channels: h.discord.channels.size }).toEqual(before);
  await holder`select pg_advisory_unlock(hashtext('add-person'))`;
  const added = await pressing;
  const sam = (await h.sql`select id, name from people where name = 'Sam Okafor'`)[0];
  const vault = join(personFolder(h.t.home, sam.id), "vault");
  expect(added.text).toContain(`Sam Okafor is added: Discord 222, General (Discord), vault ${vault}`);
  expect(existsSync(join(vault, ".git"))).toBe(true);
  const general = (await h.sql`select place, general, machine from chats where person = ${sam.id}`)[0];
  expect(general).toMatchObject({ general: true, machine: h.t.machine });
  // A second press for the same account adds nobody twice.
  const again = await board.post("/people/add", { accounts: `discord 222 ${server}` });
  expect(again.text).toContain(`Not added: discord 222 ${server} is Sam Okafor's already.`);
  expect((await h.sql`select count(*)::int as n from people where name = 'Sam Okafor'`)[0].n).toBe(1);
  // Sam writes to the bot as soon as the step ended, and is answered, not taken for a stranger.
  h.script({ steps: [{ text: "Hello Sam." }] });
  const m = h.discord.say(general.place, "222", "Hi there");
  expect(await until(h, async () => (await h.message(m.id))?.delivered_at != null)).toBe(true);
  expect((await h.sql`select count(*)::int as n from strangers`)[0].n).toBe(0);
}, SLOW);


test("[IH26][BD49] a second chat app is refused before making any person, General or vault", async () => {
  const { h } = await household({ start: false });
  const board = await testBoard(h.t);
  const server = h.discord.addServer("Okafor home");
  h.discord.person("222", "Sam Okafor", [], server);
  const before = await h.sql`select * from accounts order by person`;
  for (const accounts of [`discord 222 ${server}, telegram 502`, `discord 111 ${h.discord.guild.id}, telegram 502`]) {
    const person = accounts.includes("111") ? "Mara Lind" : "Sam Okafor";
    const result = await board.post("/people/add", { accounts });
    expect(result.text).not.toContain("Not added:");
    expect(result.text).toContain(`${person} already uses Discord. Each person uses one chat app, so this account was not added.`);
    expect(await h.sql`select * from accounts order by person`).toEqual(before);
    expect((await h.sql`select count(*)::int as n from people`)[0].n).toBe(1);
    await h.sql`delete from bots where platform = 'telegram'`;
  }
});

import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { accountCore } from "../prerequisites.ts";
import { join, resolve } from "node:path";
import { renamePress } from "../board/machines.ts";
import { testBoard } from "../board/test-board.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { vaultPath } from "../home.ts";
import { doneAll } from "../test-home.ts";
import { addOnePerson } from "./people.ts";
import { chatHome, type ChatHome } from "./test-chats.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 240_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");
const ZONE = "wiki/household";

/** Add a person pressed on the Board, on a connection of its own as the Board presses it. */
async function add(h: ChatHome, accounts: string): Promise<number> {
  const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const r = await addOnePerson({ home: h.t.home, programs: h.t.programs, clock: h.t.clock, machine: h.t.machine, hub: { bun: process.execPath } }, one, accounts).finally(() => one.close());
  if (!("added" in r)) throw new Error(`not added: ${r.refused.join(" ")}`);
  return Number((await h.sql`select max(id)::int as id from people`)[0].id);
}

/** Rename pressed on a person's card, on a connection of its own as the Board presses it. */
async function rename(h: ChatHome, person: number, name: string): Promise<string | null> {
  const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  try { return await renamePress({ ...h.t, sql: one }, { get: (k: string) => (k === "person" ? String(person) : k === "name" ? name : null) }); } finally { await one.close(); }
}

releaseTest("[BD60][CH58][SZ04][SZ20][SU15] Rename writes the new name everywhere the Hub wrote it, in one press, and says what it changed", async () => {
  const h = await chatHome();
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  const server = h.discord.addServer("Lind home");
  h.discord.person("111", "Mara Lind", [], server);
  const mara = await add(h, `discord 111 ${server}`);
  h.telegram.person(502, "Sam", "Okafor");
  const sam = await add(h, "telegram 502");
  const zone = (id: number) => join(vaultPath(h.t.home, id), ZONE);
  // A chat of Mara's has the name Sam's General would take, so it takes the next free number (CH59).
  await h.sql`insert into chats (person, platform, place, server, name, name_key, general, machine, added_at)
              values (${mara}, 'discord', '9001', ${server}, 'General Sam Vale', 'general-sam-vale', false, ${h.t.machine}, ${h.t.clock.now()})`;
  await h.sql`delete from sync_requests`;

  expect(await rename(h, sam, "  Sam Vale  ")).toBe(`Sam Okafor is now called Sam Vale. Changed: ${line("renamedPeople")}, ${line("renamedGeneral", { chat: "General Sam Vale 2" })}, ${line("renamedVault")}, ${line("renamedCard")} and ${line("renamedRules")}.`);
  expect((await h.sql`select name from people where id = ${sam}`)[0].name).toBe("Sam Vale");
  expect((await h.sql`select name, name_key from chats where person = ${sam} and general`)[0]).toEqual({ name: "General Sam Vale 2", name_key: "general-sam-vale-2" });
  // The vault's person, and the card in the zone under its old file name, the old name among its other names (SU15 SZ27).
  const vault = vaultPath(h.t.home, sam);
  expect(JSON.parse(readFileSync(join(vault, ".imprnt/settings.json"), "utf8")).person).toBe("Sam Vale");
  expect(readdirSync(join(zone(sam), "people")).filter((f) => f.startsWith("sam"))).toEqual(["sam-okafor.md"]);
  const card = readFileSync(join(zone(sam), "people", "sam-okafor.md"), "utf8");
  expect(card).toContain("\n# Sam Vale\n");
  expect(card).toMatch(/^aliases: \[.*"Sam Okafor"\]$/m);
  // Every copy's rules name the household as it is now (SZ04), and the sync is asked to carry both changes.
  for (const id of [mara, sam]) expect(readFileSync(join(zone(id), "_rules.md"), "utf8")).toContain("The household: Mara Lind, Sam Vale.");
  expect((await h.sql`select copy from sync_requests order by id` as { copy: string }[]).map((r) => r.copy)).toEqual([`vault:${sam}`, "zone"]);
  // The person's id, accounts and General stay the same.
  expect((await h.sql`select person from accounts where account = '502'`)[0].person).toBe(sam);

  // Pressed again with the same name: nothing is left to change.
  expect(await rename(h, sam, "Sam Vale")).toBe(line("personRenameSame", { person: "Sam Vale" }));
  // A General with a name of its own, as a hand rename gives it, keeps that name.
  await h.sql`update chats set name = 'Kitchen', name_key = 'kitchen' where person = ${sam} and general`;
  expect(await rename(h, sam, "Sam Okafor")).toBe(line("personRenamed", { old: "Sam Vale", new: "Sam Okafor", changed: `${line("renamedPeople")}, ${line("renamedVault")}, ${line("renamedCard")} and ${line("renamedRules")}` }));
  expect((await h.sql`select name from chats where person = ${sam} and general`)[0].name).toBe("Kitchen");
  // A Discord General stays General: the lists that show it with its person read the name live (CH58).
  expect(await rename(h, mara, "Mara Vale")).toStartWith(`Mara Lind is now called Mara Vale. Changed: ${line("renamedPeople")}, ${line("renamedVault")}, ${line("renamedCard")} and `);
  expect((await h.sql`select name from chats where person = ${mara} and general`)[0].name).toBe("General");
  // Core refuses once: the rest is renamed and the line names what is left; pressing again finishes it.
  const link = join(h.t.bin, "imprnt");
  rmSync(link);
  writeFileSync(accountCore(h.t.programs), "process.exit(1);\n");
  expect(await rename(h, sam, "Sam Moss")).toBe(line("personRenamedPart", { old: "Sam Okafor", new: "Sam Moss", changed: `${line("renamedPeople")} and ${line("renamedRules")}`, left: line("renameVaultLeft") }));
  symlinkSync(join(REPO, "src", "cli", "main.ts"), link);
  expect(await rename(h, sam, "Sam Moss")).toBe(line("personRenamed", { old: "Sam Okafor", new: "Sam Moss", changed: `${line("renamedVault")} and ${line("renamedCard")}` }));
  expect(JSON.parse(readFileSync(join(vault, ".imprnt/settings.json"), "utf8")).person).toBe("Sam Moss");
  expect(readFileSync(join(zone(sam), "people", "sam-okafor.md"), "utf8")).toContain("\n# Sam Moss\n");
}, SLOW);

test("[BD60] a person's card on Settings renames them; a name that is not one is refused, kept as typed, and nothing changes", async () => {
  const h = await chatHome();
  const { id: mara } = await h.person("Mara Lind", { discord: "111" });
  const { id: sam } = await h.person("Sam Okafor", { telegram: 502 });
  const b = await testBoard(h.t);
  const page = await b.get(`/settings/people/${sam}`);
  expect(page.html).toContain(`<form method="post" action="/people/name"><input type="hidden" name="person" value="${sam}">`);
  expect(page.html).toContain(`name="name" value="Sam Okafor"><button type="submit" formaction="/people/name#name">Rename</button>`);
  // No vault here: the store and the General take the name, and the line names them.
  const renamed = await b.post("/people/name", { person: String(sam), name: "Sam Vale" });
  expect(renamed.text).toContain(line("personRenamed", { old: "Sam Okafor", new: "Sam Vale", changed: `${line("renamedPeople")} and ${line("renamedGeneral", { chat: "General Sam Vale" })}` }));
  expect(renamed.html).toContain(`>Sam Vale</h1>`);
  // Too long a name: refused in the person's card, what was typed still in the field, and nothing changed.
  const long = "S".repeat(101);
  const refused = await b.post("/people/name", { person: String(sam), name: long });
  expect((await b.post("/people/name", { person: String(sam), name: "-h" })).text).toContain(line("personNotRenamed", { reason: line("personNameBad") }));
  expect(refused.text).toContain(line("personNotRenamed", { reason: line("personNameBad") }));
  expect(refused.html).toContain(`value="${long}"`);
  expect((await h.sql`select id, name from people order by id`)).toEqual([{ id: mara, name: "Mara Lind" }, { id: sam, name: "Sam Vale" }]);
  expect((await b.post("/people/name", { person: "9999", name: "Kit Moss" })).status).toBe(404);
  // A vault Core refuses to change: the rest is renamed, the line names what is left and stays in the card until read.
  mkdirSync(join(vaultPath(h.t.home, mara), ".git"), { recursive: true });
  writeFileSync(accountCore(h.t.programs), "process.exit(1);\n");
  const part = await b.post("/people/name", { person: String(mara), name: "Mara Vale" });
  expect(part.text).toContain(line("personRenamedPart", { old: "Mara Lind", new: "Mara Vale", changed: line("renamedPeople"), left: line("renameVaultLeft") }));
  // The line stays beside Rename on the person's page.
  expect(part.html).toMatch(/data-land="name"[^>]*><div class="note set-note" role="status">/);
});

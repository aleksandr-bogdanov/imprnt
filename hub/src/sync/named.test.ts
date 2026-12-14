import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SQL } from "bun";
import { renamePress } from "../board/machines.ts";
import { addOnePerson, makeVault } from "../chat/people.ts";
import { fakePlatforms } from "../chat/test-chats.ts";
import { FakeDiscord } from "../chat/test-discord.ts";
import { FakeTelegram } from "../chat/test-telegram.ts";
import { coreServerEnv, startOf } from "../engines/driver.ts";
import { inHome, machineLogin, namedVaults, nameVault, personFolder, vaultPath } from "../home.ts";
import { twoMachines } from "../machines/test-machines.ts";
import { connect } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";
import { doneAll, onDone, testHome, type TestHome } from "../test-home.ts";
import { cloneCopy, copiesOf, keyPairs, referenceOf, sharedFolder, syncedCopies, zoneReference } from "./copies.ts";
import { namedVault } from "./named.ts";
import { syncRun } from "./run.ts";
import { commit, put, read, sh, syncRig, ZONE } from "./test-sync.ts";

afterEach(doneAll);

const SLOW = 240_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");

/** A vault as Core's setup leaves it, made by hand: its settings, a note in `wiki/`, one commit on main. */
function handVault(dir: string, settings: Record<string, unknown> = {}): string {
  mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  put(dir, ".imprnt/settings.json", JSON.stringify(settings) + "\n");
  put(dir, "wiki/people/mara-lind.md", "# Mara Lind\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "Set up the vault");
  return realpathSync(dir);
}

/** Core from this repo making a vault for the machine's account, as `imprnt setup` does: its machine file names it. */
function coreSetup(t: TestHome, dir: string): string {
  const r = Bun.spawnSync([process.execPath, join(REPO, "src", "cli", "main.ts"), "setup", "--vault", dir], { env: { HOME: t.fakeHome, PATH: t.programs.path, LANG: "C.UTF-8" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (!existsSync(join(dir, ".git"))) throw new Error(`Core's setup failed: ${r.stderr.toString()}`);
  return realpathSync(dir);
}

/** A main machine's check of a folder for a person: no store is asked there, as nothing is compared with a reference. */
const onMain = (t: TestHome, folder: string, person = { id: 1, name: "Mara Lind" }) => namedVault({ home: t.home, programs: t.programs, sql: null as unknown as SQL }, person, folder);

test("[IH06][IH26][SR08] a person's vault is where this machine keeps it: a named one at its own place, every other in the person's folder; a path in a named vault passes the home's link check from that vault, a link in it does not, and nothing else outside the home does; a named vault is never made again", async () => {
  const t = testHome();
  mkdirSync(t.home.people, { recursive: true });
  const notes = handVault(join(t.fakeHome, "notes"));
  expect(vaultPath(t.home, 1)).toBe(join(personFolder(t.home, 1), "vault"));
  nameVault(t.home, 1, notes);
  expect(vaultPath(t.home, 1)).toBe(notes);
  expect(vaultPath(t.home, 2)).toBe(join(personFolder(t.home, 2), "vault"));
  expect([...namedVaults(t.home)]).toEqual([[1, notes]]);
  // The person's own folder is there all the same: Core's home and their other files.
  expect(existsSync(personFolder(t.home, 1))).toBe(true);
  expect(inHome(t.home, join(notes, "wiki", "people", "mara-lind.md"), "file")).toBe("ok");
  expect(inHome(t.home, join(notes, "wiki", "life"))).toBe("absent");
  symlinkSync(t.root, join(notes, "wiki", "away"));
  expect(inHome(t.home, join(notes, "wiki", "away", "hub"))).toBe("refused");
  expect(inHome(t.home, join(t.fakeHome, "elsewhere"))).toBe("refused");
  // Self-repair's step for a missing vault never makes one where a person named theirs (SR08).
  const made = await makeVault({ home: t.home, programs: t.programs, hub: { bun: process.execPath }, clock: t.clock }, 1, "Mara Lind", true);
  expect(made).toEqual({ path: notes, reason: line("installNamedNotMade") });
});

test("[IH26] a named folder is used only when it is a full path to a Core vault outside the Hub's home, no other person's, that the Hub's account can read and write, with only git settings the sync works with: its own remotes stay, a program one runs is refused by its name", async () => {
  const t = testHome();
  mkdirSync(t.home.people, { recursive: true });
  const notes = handVault(join(t.fakeHome, "notes"));
  expect(await onMain(t, "notes")).toEqual({ reason: line("vaultNotFull") });
  expect(await onMain(t, join(t.fakeHome, "nowhere"))).toEqual({ reason: line("vaultNotThere") });
  // Its real path, by the account's home as the person writes it.
  expect(await onMain(t, "~/notes")).toEqual({ path: notes });
  // Core's setup makes no raw folder; one that is there is checked like the rest.
  mkdirSync(join(notes, "raw"));
  expect(await onMain(t, notes)).toEqual({ path: notes });
  const plain = join(t.fakeHome, "plain");
  mkdirSync(join(plain, "wiki"), { recursive: true });
  expect(await onMain(t, plain)).toEqual({ reason: line("vaultNotCore") });
  const linked = handVault(join(t.fakeHome, "linked"));
  symlinkSync(join(notes, "wiki"), join(linked, "raw"));
  expect(await onMain(t, linked)).toEqual({ reason: line("vaultNotCore") });
  expect(await onMain(t, handVault(join(t.home.people, "9", "vault")))).toEqual({ reason: line("vaultInHome") });
  nameVault(t.home, 2, notes);
  expect(await onMain(t, notes)).toEqual({ reason: line("vaultOthers") });
  expect(await onMain(t, notes, { id: 2, name: "Ivo Reed" })).toEqual({ path: notes });
  const shut = handVault(join(t.fakeHome, "shut"));
  chmodSync(join(shut, "wiki"), 0o500);
  onDone(async () => chmodSync(join(shut, "wiki"), 0o700));
  expect(await onMain(t, shut)).toEqual({ reason: line("vaultNoAccess") });
  // A vault the person pushes elsewhere keeps that remote, and the line it follows there.
  const pushed = handVault(join(t.fakeHome, "pushed"));
  sh(pushed, "remote", "add", "origin", "https://example.invalid/notes.git");
  sh(pushed, "config", "branch.main.remote", "origin");
  sh(pushed, "config", "branch.main.merge", "refs/heads/main");
  expect(await onMain(t, pushed)).toEqual({ path: pushed });
  sh(pushed, "config", "remote.origin.uploadpack", "/bin/sh");
  expect(await onMain(t, pushed)).toEqual({ reason: line("vaultSetting", { setting: "remote.origin.uploadpack" }) });
});

test("[X33][IH26] an engine may write neither the Hub's home nor a vault a person named: only Core writes a vault", () => {
  const t = testHome();
  mkdirSync(t.home.people, { recursive: true });
  const notes = handVault(join(t.fakeHome, "notes"));
  nameVault(t.home, 1, notes);
  let names: string[] = [];
  const input = { preset: { engine: "claude-code" }, prompt: "", person: "1", vault: notes, bare: true } as unknown as Parameters<typeof startOf>[1];
  startOf({ home: t.home, programs: t.programs, hub: { bun: process.execPath, cli: "" } }, input, { start: (l) => { names = l.homeNames; return {} as ReturnType<Parameters<typeof startOf>[2]["start"]>; } }, "model", null);
  expect(names).toContain(t.home.root);
  expect(names).toContain(notes);
});

test("[BD49][IH26][SY07][SY01][BD60] Add a person with a vault they have: it is used where it is and joined to the shared notes there, nothing is made in the Hub's home, and its own first commit is the one the sync records; a folder refused adds nobody; Rename reaches it where it is", async () => {
  const r = await syncRig();
  const h = r.h;
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  writeFileSync(h.t.home.settings, JSON.stringify({ timeZone: "UTC" }));
  const notes = coreSetup(h.t, join(h.t.fakeHome, "notes"));
  const add = async (name: string, discord: string, vault: string) => {
    const server = h.discord.addServer(`${name} home`);
    h.discord.person(discord, name, [], server);
    const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    return await addOnePerson({ home: h.t.home, programs: h.t.programs, clock: h.t.clock, machine: h.t.machine, hub: { bun: process.execPath } }, one, `discord ${discord} ${server}`, "", vault).finally(() => one.close());
  };
  const plain = join(h.t.fakeHome, "plain");
  mkdirSync(plain);
  const refused = await add("Ivo Reed", "222", plain);
  expect("refused" in refused && refused.refused).toEqual([line("personVaultRefused", { path: plain, reason: line("vaultNotCore") })]);
  expect((await h.sql`select 1 from people where name = 'Ivo Reed'`).length).toBe(0);

  const added = await add("Mara Lind", "111", notes);
  expect("added" in added && added.added.path).toBe(notes);
  const id = Number((await h.sql`select id from people where name = 'Mara Lind'`)[0].id);
  expect(vaultPath(h.t.home, id)).toBe(notes);
  expect(existsSync(join(personFolder(h.t.home, id), "vault"))).toBe(false);
  // Joined to the household's shared notes in its own place (SZ20), with the zone's reference made from it.
  expect(sharedFolder(h.t.home, notes)).toBe(ZONE);
  expect(existsSync(join(notes, ZONE, ".git"))).toBe(true);
  expect(existsSync(zoneReference(h.t.home))).toBe(true);
  // The main machine's first run records the named vault's own first commit as the household's (SY07).
  const run = await syncRun(r.main);
  expect(run.copies.filter((c) => c.state !== "ok")).toEqual([]);
  const root = sh(notes, "rev-list", "--max-parents=0", "HEAD").trim();
  expect((await h.sql`select root from sync_copies where machine = ${h.t.machine} and copy = ${`vault:${id}`}`)[0].root).toBe(root);
  // A turn on it gets Core's environment, as on any person's own vault.
  const env = await coreServerEnv({ home: h.t.home, programs: h.t.programs, clock: h.t.clock }, { person: String(id), vault: notes });
  expect(env && "PATH" in env).toBe(true);
  // An added machine's copy syncs with it through the Board, both ways.
  const attic = await r.added("attic");
  const fetched = await syncedCopies(attic.t.home, attic.t.programs, h.t.clock, h.sql).fetchAll("attic");
  expect(fetched.failed).toEqual([]);
  const copy = vaultPath(attic.t.home, id);
  expect(copy).toBe(join(personFolder(attic.t.home, id), "vault"));
  commit(copy, "wiki/life/shed.md", "# Shed\n");
  expect((await syncRun(attic.deps)).copies.filter((c) => c.state !== "ok")).toEqual([]);
  await syncRun(r.main);
  expect(read(notes, "wiki/life/shed.md")).toBe("# Shed\n");
  // Rename reaches the named vault where it is: Core sets its person and renames its card, here the one its own setup
  // made in the vault, as the vault kept its person when it was named (BD60).
  const press = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const renamed = await renamePress({ ...h.t, sql: press }, { get: (k: string) => (k === "person" ? String(id) : k === "name" ? "Mara Vale" : null) }).finally(() => press.close());
  expect(String(renamed)).toBe("Mara Lind is now called Mara Vale. Changed: the people list, their vault's person, their card in their vault and the shared notes' list of people.");
  expect(JSON.parse(read(notes, ".imprnt/settings.json")!).person).toBe("Mara Vale");
  expect(sh(notes, "grep", "-l", "^# Mara Vale$", "--", "wiki/people").trim()).not.toBe("");
}, SLOW);

test("[IH22][SY07][SY01][SR08] a vault already on an added machine becomes its copy where it is: holding the household vault's first commit, on its line, the household's copy its remote; the sync takes and sends from there. One with other notes is refused", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true);
  // The main machine's first run makes the zone's reference, which the attic's copy of the zone is cloned from.
  await syncRun(r.main);
  const attic = await r.added("attic");
  const d = { home: attic.t.home, programs: attic.t.programs, sql: r.h.sql };
  const person = { id: mara, name: "Mara Lind" };
  // A vault of its own on the attic, never part of the household's: refused, and nothing is named.
  const other = handVault(join(attic.t.fakeHome, "other"), { sharedFolders: [ZONE] });
  expect(await namedVault(d, person, other)).toEqual({ reason: line("vaultOtherNotes", { person: "Mara Lind" }) });
  // Mara's copy she keeps on the attic, with a note of its own the household has not seen yet.
  const notes = join(attic.t.fakeHome, "notes");
  // A clone, as a person makes one: its own remote, which stays, as does the line it follows.
  sh(attic.t.fakeHome, "clone", "-q", r.vault(mara), notes);
  commit(notes, "wiki/life/shed.md", "# Shed\n");
  const named = await namedVault(d, person, notes);
  expect(named).toEqual({ path: realpathSync(notes) });
  expect(sh(notes, "remote", "get-url", "hub").trim()).toBe(referenceOf(attic.t.home, "vault", mara)!);
  nameVault(attic.t.home, mara, realpathSync(notes));
  // The join's fetch takes it as there already, and puts the shared notes in it.
  const fetched = await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  expect(fetched.failed).toEqual([]);
  expect(existsSync(join(personFolder(attic.t.home, mara), "vault"))).toBe(false);
  expect(read(join(notes, ZONE), "house/boiler.md")).toBe("# Boiler\n\nServiced in 2025.\n");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n");
  const ran = await syncRun(attic.deps);
  expect(ran.copies.filter((c) => c.state !== "ok")).toEqual([]);
  await syncRun(r.main);
  expect(read(notes, "wiki/life/car.md")).toBe("# Car\n");
  expect(read(r.vault(mara), "wiki/life/shed.md")).toBe("# Shed\n");
  expect(sh(notes, "config", "--get", "branch.main.remote").trim()).toBe("origin");
  // Gone from its place, as on a disk taken away, it is not cloned again there by the repair's step (SR08).
  renameSync(notes, `${notes}-away`);
  const copy = (await copiesOf(attic.t.home, r.h.sql)).find((c) => c.id === `vault:${mara}`)!;
  expect(await cloneCopy(attic.t.home, attic.t.programs, copy, keyPairs(attic.t.home), AbortSignal.timeout(60_000))).not.toBeNull();
  expect(existsSync(notes)).toBe(false);
}, SLOW);

releaseTest("[IH26] the install offers the vault Core keeps on the machine: a folder refused is said and asked again, and Enter uses Core's vault where it is, joined to the shared notes, with no vault made in the Hub's home", async () => {
  const t = testHome();
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(t.bin, "imprnt"));
  const discord = new FakeDiscord();
  const telegram = new FakeTelegram();
  onDone(async () => { discord.stop(); telegram.stop(); });
  discord.person("111", "Mara Lind");
  fakePlatforms(t, discord, telegram);
  writeFileSync(t.home.settings, JSON.stringify({ timeZone: "UTC" }));
  const notes = coreSetup(t, join(t.fakeHome, "notes"));
  const nowhere = join(t.fakeHome, "nowhere");
  const r = await t.install(["main", "", "discord", discord.token, `discord 111 ${discord.guild.id}`, "", nowhere, "", "n"]);
  expect(r.code).toBe(0);
  const asked = line("installVaultHad", { person: "Mara Lind", path: notes });
  expect(r.said.filter((l) => l === asked).length).toBe(2);
  expect(r.said).toContain(line("installVaultRefused", { path: nowhere, person: "Mara Lind", reason: line("vaultNotThere") }));
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const id = Number((await sql`select id from people where name = 'Mara Lind'`)[0].id);
  expect(r.said).toContain(`install: Mara Lind added: Discord 111, General (Discord), vault ${notes}. Add another person? (y/n)`);
  expect(vaultPath(t.home, id)).toBe(notes);
  expect(existsSync(join(personFolder(t.home, id), "vault"))).toBe(false);
  expect(JSON.parse(readFileSync(join(notes, ".imprnt", "settings.json"), "utf8")).sharedFolders).toEqual([ZONE]);
}, SLOW);

releaseTest("[IH22][IH26] a joining machine asks whose the vault Core keeps on it is, the person its settings name by default: that person's copy is it, where it is, and the first sync carries the notes both ways", async () => {
  const x = await twoMachines({ realCopies: true });
  const main = vaultPath(x.h.t.home, x.mara.id);
  handVault(main, { sharedFolders: [ZONE], person: "Mara Lind" });
  mkdirSync(join(main, ZONE), { recursive: true });
  sh(join(main, ZONE), "init", "-q", "-b", "main");
  commit(join(main, ZONE), "house/boiler.md", "# Boiler\n");
  await x.run(2);
  // Mara's own copy on the attic, which Core's machine file there names.
  const notes = join(x.a.fakeHome, "notes");
  sh(x.a.fakeHome, "clone", "-q", main, notes);
  commit(notes, "wiki/life/shed.md", "# Shed\n");
  mkdirSync(join(x.a.fakeHome, ".config", "imprnt"), { recursive: true });
  writeFileSync(join(x.a.fakeHome, ".config", "imprnt", "vault"), notes + "\n");
  const real = realpathSync(notes);
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }, ""]);
  expect(r.code).toBe(0);
  // The person its settings name is the default answer.
  expect(r.said).toContain(line("installJoinVaultWhoseNamed", { path: real, person: "Mara Lind", people: "Mara Lind" }));
  expect(r.said).toContain(line("installJoinVaultUsed", { person: "Mara Lind", path: real }));
  expect(vaultPath(x.a.home, x.mara.id)).toBe(real);
  expect(existsSync(join(personFolder(x.a.home, x.mara.id), "vault"))).toBe(false);
  expect(await x.until(() => read(main, "wiki/life/shed.md") !== null, 60)).toBe(true);
  expect(read(join(notes, ZONE), "house/boiler.md")).toBe("# Boiler\n");
}, SLOW);

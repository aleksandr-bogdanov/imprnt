import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { addOnePerson } from "../chat/people.ts";
import { decide, follow, ask } from "../chat/questions.ts";
import { chatHome, runUntil, type ChatHome } from "../chat/test-chats.ts";
import { request } from "../chat/lifecycle.ts";
import { until } from "../chat/test-lifecycle.ts";
import { testBoard } from "../board/test-board.ts";
import { answer, HUB_TOOLS } from "../mcp/server.ts";
import { coreServerEnv } from "../engines/driver.ts";
import { zoneReference } from "../sync/copies.ts";
import { sh } from "../sync/test-sync.ts";
import { openRepo } from "../sync/git.ts";
import { doneAll } from "../test-home.ts";
import { CORE_MS, runCore } from "./core.ts";
import { joinsLeft, joinZone } from "./join.ts";
import { readRulesFile, RULE_TEXT, rulesFile } from "./rules.ts";
import { resumeZoneWork, tellReceipts } from "./share.ts";
import { takeReceipts } from "./receipts.ts";
import { rulesLeft, settleRules } from "./board.ts";
import { connect } from "../store/postgres.ts";
import { ADMIN_LOGIN, machineLogin, vaultPath } from "../home.ts";

afterEach(doneAll);

const SLOW = 240_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");
const ZONE = "wiki/household";

/** Page 221's rule text a household starts with, written out here on its own, never read from the code under test (SZ04). */
const PAGE_221 = `You decide where one note from a person's private vault belongs: "household" (the shared zone of the household named above) or "personal" (the writer's own notes). Judge the note by its subject. A lesson, mistake, how-to, purchase or article counts as its subject.

Go through these in order and stop at the first that fits:
1. A gift idea or surprise for a member: personal.
2. Any member's person card, the writer's included: household. Anything about a child of the household: household.
3. A fact about another member, not the writer, such as their health, plans or job: household.
4. The writer's job, employer, colleagues and clients; the writer's own earnings, such as royalties; the writer's hobbies, music, writing, gadgets, body and health; their beliefs, opinions and friends; software the writer builds for other people, even about households: personal.
5. Money, savings, pension, taxes, insurance, benefits, bank, official papers or residence of any member; the home, bills, appliances and chores; the cars; family photos; the household's bookkeeping and its tools; the landlord, insurers, advisers, doctors, lawyers and authorities the family uses: household.
6. Anything else: personal.

Answer "mixed" only for a note that clearly holds both kinds and should be split.`;

interface House { h: ChatHome; ids: Record<string, number>; vault(name: string): string; zone(name: string): string; core(name: string, args: string[]): ReturnType<typeof runCore> }

/** A household on a machine with real Core: each person added as the Board's Add a person adds them, with their vault. */
async function house(names: string[]): Promise<House> {
  const h = await chatHome();
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  writeFileSync(h.t.home.settings, JSON.stringify({ timeZone: "UTC" }));
  const ids: Record<string, number> = {};
  for (const [i, name] of names.entries()) ids[name] = await add(h, name, String(111 * (i + 1)));
  const vault = (n: string) => vaultPath(h.t.home, ids[n]!);
  return {
    h, ids, vault, zone: (n) => join(vault(n), ZONE),
    core: (n, args) => runCore({ home: h.t.home, programs: h.t.programs, bun: process.execPath, clock: h.t.clock }, ids[n]!, [...args, "--vault", vault(n)]),
  };
}

async function addAs(h: ChatHome, name: string, discord: string) {
  // Each Discord person has a server of their own (IH26).
  const server = h.discord.addServer(`${name} home`);
  h.discord.person(discord, name, [], server);
  // One connection of its own, as the Board's press holds one: Add a person's lock is the connection's (BD49).
  const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  return await addOnePerson({ home: h.t.home, programs: h.t.programs, clock: h.t.clock, machine: h.t.machine, hub: { bun: process.execPath } }, one, `discord ${discord} ${server}`).finally(() => one.close());
}

async function add(h: ChatHome, name: string, discord: string): Promise<number> {
  const r = await addAs(h, name, discord);
  if (!("added" in r)) throw new Error(`not added: ${r.refused.join(" ")}`);
  return Number((await h.sql`select id from people where name = ${name}`)[0].id);
}

const note = (title: string, body: string) => `---\ntype: note\nsummary: ${title}, a note.\ntags: [home]\n---\n\n# ${title}\n\n${body}\n`;

/** Saves notes through Core's Save tool, as the CLI does for scripts: each a title, a body and where it goes. */
async function save(x: House, who: string, ...notes: [string, string, "shared" | "own"][]) {
  const args: string[] = ["save"];
  for (const [title, body, where] of notes) {
    const file = join(x.h.t.root, `${title.replace(/\W/g, "-")}-${Math.random().toString(36).slice(2, 7)}.md`);
    writeFileSync(file, note(title, body));
    args.push("--note", file, "--area", "life", "--where", where);
  }
  const r = await x.core(who, args);
  if (r.code !== 0) console.error(r.out, r.err);
  return r;
}

/** The zone's heating and boiler, shared by Mara, which other notes link. */
const heating = async (x: House) => expect((await save(x, "Mara Lind", ["Boiler", "Serviced in 2027, see [[household/life/heating]].", "shared"], ["Heating", "The [[household/life/boiler]] heats the flat.", "shared"])).code).toBe(0);

/** A person's own card as it is now: in the zone (SZ27). */
const card = (x: House, who: string) => `household/people/${readdirSync(join(x.zone(who), "people")).find((f) => readFileSync(join(x.zone(who), "people", f), "utf8").includes(`# ${who}`))!.replace(/\.md$/, "")}`;
const deps = (x: House) => ({ sql: x.h.sql, settingsFile: x.h.t.home.settings, clock: x.h.t.clock, programs: x.h.t.programs });
/** A press uses the injected machine even when the Hub process cannot find Core itself. */
async function press(x: House, id: number, who: string) {
  const [q] = await x.h.sql`select version from questions where id = ${id}`;
  await withMachine(x, async () => {
    const o = await decide(deps(x), id, Number(q.version), 0, x.ids[who]!, x.h.t.clock.now());
    if (o.decided) await follow(deps(x), o.row);
  });
}
async function withMachine<T>(x: House, work: () => Promise<T>): Promise<T> {
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  Object.assign(process.env, { PATH: "/usr/bin:/bin", HOME: x.h.t.fakeHome });
  try { return await work(); } finally { Object.assign(process.env, saved); }
}
const general = async (x: House, who: string) => (await x.h.sql`select id from chats where person = ${x.ids[who]} and general`)[0].id as number;
/** A person's posts as they read them: a Hub line without the -# its platform shows it small with. */
const posts = async (x: House, who: string) => (await x.h.sql`select p.text from posts p join chats c on c.id = p.chat where c.person = ${x.ids[who]} order by p.id`).map((r: { text: string }) => r.text.replace(/^-# /gm, ""));
const questions = async (x: House, kind: string) => await x.h.sql`select id, person, shows, buttons, state, done_at from questions where kind = ${kind} order by id` as { id: number; person: number; shows: string; buttons: { label: string }[]; state: string; done_at: Date | null }[];
const share = async (x: House, who: string, proposal: Record<string, unknown>) => ask(deps(x), { chat: await general(x, who), person: x.ids[who]!, kind: "zone-share", proposal }, x.h.t.clock.now());

releaseTest("[SZ20][SZ02][SZ03][SZ25][SZ27][SU14] Add a person joins their vault to the household's one zone with their own card in it, and they see every shared note there is", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  // Every vault holds the zone at the Zone folder, declared as its one shared folder, its own person named.
  for (const n of ["Mara Lind", "Sam Okafor"]) {
    const s = JSON.parse(readFileSync(join(x.vault(n), ".imprnt/settings.json"), "utf8"));
    expect([s.sharedFolders, s.person]).toEqual([[ZONE], n]);
    expect(existsSync(join(x.zone(n), ".git"))).toBe(true);
    // Their one card is in the zone, and no card of theirs is left in their own notes (SZ27).
    expect(readFileSync(join(x.vault(n), "wiki", `${card(x, n)}.md`), "utf8")).toContain(`# ${n}`);
    const own = join(x.vault(n), "wiki/people");
    expect(existsSync(own) ? readdirSync(own).filter((f) => f.endsWith(".md")) : []).toEqual([]);
  }
  // One zone with every person in it: both copies come from the one reference and share its history.
  const root = (d: string) => sh(d, "rev-list", "--max-parents=0", "HEAD").trim();
  expect(root(x.zone("Sam Okafor"))).toBe(root(x.zone("Mara Lind")));
  expect(root(zoneReference(x.h.t.home))).toBe(root(x.zone("Mara Lind")));
  const rules = readFileSync(join(x.zone("Sam Okafor"), "_rules.md"), "utf8");
  expect(rules).toContain("The household: Mara Lind, Sam Okafor.");
  // A note shared and sent to the reference; a new person sees it from their first day, and every card there is.
  await heating(x);
  sh(x.zone("Mara Lind"), "push", "-q", "hub", "HEAD:main");
  const kit = await add(x.h, "Kit Moss", "333");
  const kitZone = join(vaultPath(x.h.t.home, kit), ZONE);
  expect(readFileSync(join(kitZone, "life/boiler.md"), "utf8")).toContain("Serviced in 2027");
  expect(readFileSync(join(kitZone, "_rules.md"), "utf8")).toContain("The household: Mara Lind, Sam Okafor, Kit Moss.");
  expect(readdirSync(join(kitZone, "people")).sort()).toEqual(["kit-moss.md", "mara-lind.md"]);
  // Core's own setup asks nothing about a zone: a vault it makes has none.
  const fresh = join(x.h.t.root, "solo");
  mkdirSync(fresh);
  const made = Bun.spawnSync([process.execPath, join(REPO, "src/cli/main.ts"), "setup", "--vault", join(fresh, "v")], { env: { PATH: x.h.t.bin, HOME: fresh }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(made.stdout.toString() + made.stderr.toString()).not.toMatch(/zone|shared/i);
  expect(JSON.parse(readFileSync(join(fresh, "v", ".imprnt/settings.json"), "utf8")).sharedFolders).toBeUndefined();
}, SLOW);

releaseTest("[SZ20] a join that fails stays as work with its warning: the person is added, the Board says so, and a later try joins them", async () => {
  const x = await house(["Mara Lind"]);
  const ref = zoneReference(x.h.t.home);
  chmodSync(ref, 0o000);
  let r;
  try { r = await addAs(x.h, "Sam Okafor", "222"); } finally { chmodSync(ref, 0o755); }
  expect("added" in r && r.warning.join(" ")).toContain("could not get the shared notes");
  const board = await testBoard(x.h.t);
  expect((await board.get("/settings/people")).text).toContain("Sam Okafor's vault could not get the shared notes");
  await withMachine(x, () => joinsLeft({ home: x.h.t.home, programs: x.h.t.programs, bun: process.execPath, sql: x.h.sql, machine: x.h.t.machine, clock: x.h.t.clock }));
  const sam = Number((await x.h.sql`select id, zone_join from people where name = 'Sam Okafor'`)[0].id);
  expect((await x.h.sql`select zone_join from people where id = ${sam}`)[0].zone_join).toBeNull();
  expect(existsSync(join(vaultPath(x.h.t.home, sam), ZONE, "people/sam-okafor.md"))).toBe(true);
}, SLOW);

releaseTest("[SZ04][SZ07][SZ15] the zone starts with page 221's rule text; it changes only on the Board, after a preview and a yes, whole, one change at a time; every copy holds it and every person gets a line", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  expect(readRulesFile(readFileSync(join(x.zone("Sam Okafor"), "_rules.md"), "utf8")).text).toBe(PAGE_221);
  const rules = readFileSync(join(x.zone("Sam Okafor"), "_rules.md"), "utf8");
  expect(rules.indexOf("Mara Lind")).toBeLessThan(rules.indexOf(PAGE_221));
  const board = await testBoard(x.h.t);
  expect((await board.get("/settings/household")).html).toContain(`href="/settings/household/shared-notes"`);
  const before = readFileSync(join(x.zone("Sam Okafor"), "_rules.md"), "utf8");
  // A heading the household writes is part of the rule text, never where it ends.
  const text = `${PAGE_221}\n\n## Pets\n\n7. Pets: household.`;
  const preview = await board.post("/zone", { text, language: "German" });
  expect(preview.text).toContain("Change the rules for shared notes to this?");
  expect(readFileSync(join(x.zone("Sam Okafor"), "_rules.md"), "utf8")).toBe(before);
  const version = preview.html.match(/name="version" value="([0-9a-f]+)"/)![1]!;
  // A yes on a preview of rules that changed since runs nothing.
  const other = await board.post("/zone", { text: `${PAGE_221}\n8. Plants: household.`, language: "English" });
  await board.post("/zone", { text: `${PAGE_221}\n8. Plants: household.`, language: "English", yes: "yes", version: other.html.match(/name="version" value="([0-9a-f]+)"/)![1]! });
  expect((await board.post("/zone", { text, language: "German", yes: "yes", version })).text).toContain("changed since this preview");
  const again = await board.post("/zone", { text, language: "German" });
  const yes = await board.post("/zone", { text, language: "German", yes: "yes", version: again.html.match(/name="version" value="([0-9a-f]+)"/)![1]! });
  expect(yes.text).toContain("The rules for shared notes are changed.");
  for (const n of ["Mara Lind", "Sam Okafor"]) {
    const now = readFileSync(join(x.zone(n), "_rules.md"), "utf8");
    expect(readRulesFile(now)).toEqual({ text, language: "German" });
    expect(now).toContain("Write every shared note in German.");
    expect(await posts(x, n)).toContain("The rules for what is shared changed on the Board: the rule text, the language is now German. Every chat uses them from its next save.");
  }
  expect((await board.get("/zone")).text).toContain("7. Pets: household.");
  // Add a person keeps the whole text.
  await add(x.h, "Kit Moss", "333");
  expect(readRulesFile(readFileSync(join(x.zone("Mara Lind"), "_rules.md"), "utf8")).text).toBe(text);
  // Sam's next save that must decide is answered with the new rules.
  writeFileSync(join(x.h.t.root, "cat.md"), note("Cat", `Our cat, [[${card(x, "Sam Okafor")}]].`));
  expect((await x.core("Sam Okafor", ["save", "--note", join(x.h.t.root, "cat.md"), "--area", "life"])).out).toContain("7. Pets: household.");
  expect(rulesFile({ people: ["A"], text, language: "German" })).toContain(text);
}, SLOW);

releaseTest("[SZ14][SZ12][SZ17] the Share button runs Core's move as a job of the chat after the press, through the protected way into both repositories; the line says who sees it, with Undo", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  await heating(x);
  // The car's note keeps the letter it was made from, which moves with it.
  writeFileSync(join(x.h.t.root, "car.md"), note("Car", "Parked by [[household/life/heating]]."));
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "car.md"), "--area", "life", "--where", "own", "--text", "The car is parked by the heating.", "--what", "letter"])).code).toBe(0);
  const q = await share(x, "Mara Lind", { note: "life/car", to: "shared", name: "Car" });
  expect((await questions(x, "zone-share")).at(-1)!.buttons.map((b) => b.label)).toContain("Share");
  // Nothing moves before the press.
  expect(existsSync(join(x.zone("Mara Lind"), "life/car.md"))).toBe(false);
  await press(x, q, "Mara Lind");
  expect([existsSync(join(x.vault("Mara Lind"), "wiki/life/car.md")), existsSync(join(x.zone("Mara Lind"), "life/car.md"))]).toEqual([false, true]);
  // It ran as a job of the chat, which ended with it.
  expect(await x.h.sql`select kind, stopped_at is not null as ended from jobs where kind = 'zone'`).toEqual([{ kind: "zone", ended: true }]);
  const line = (await questions(x, "zone-undo")).at(-1)!;
  expect(line.shows).toBe("Car is now shared, with 1 raw records and files. Mara Lind and Sam Okafor see it.");
  expect((await questions(x, "zone-share")).at(-1)!.done_at).not.toBeNull();
  expect(line.buttons.map((b) => b.label)).toContain("Undo");
  await press(x, line.id, "Mara Lind");
  expect([existsSync(join(x.vault("Mara Lind"), "wiki/life/car.md")), existsSync(join(x.zone("Mara Lind"), "life/car.md"))]).toEqual([true, false]);
  // A zone whose repository holds a setting the Hub does not go in with is never written by Core.
  sh(x.zone("Mara Lind"), "config", "core.hooksPath", join(x.h.t.root, "hooks"));
  await press(x, await share(x, "Mara Lind", { note: "life/car", to: "shared", name: "Car" }), "Mara Lind");
  expect([existsSync(join(x.vault("Mara Lind"), "wiki/life/car.md")), existsSync(join(x.zone("Mara Lind"), "life/car.md"))]).toEqual([true, false]);
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Car was not moved: the move did not run.");
}, SLOW);

releaseTest("[SZ34][SZ30][AP19] a Share question carries the model's excerpt and halves to Core, and a note or input changed since the question runs nothing", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  writeFileSync(join(x.h.t.root, "garage.md"), note("Garage", "Door replaced by the [[household/life/heating]] man."));
  writeFileSync(join(x.h.t.root, "diary.md"), note("Diary", `Notes of [[${card(x, "Mara Lind")}]].`));
  const dump = "Diary.\nThe garage door was replaced.\nMy own worries.\n";
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "garage.md"), "--area", "life", "--where", "own", "--note", join(x.h.t.root, "diary.md"), "--area", "life", "--where", "own", "--text", dump, "--what", "diary dump"])).code).toBe(0);
  const record = `raw/texts/${readdirSync(join(x.vault("Mara Lind"), "raw/texts"))[0]!}`;
  // Changed after the question: the yes is stale and nothing moves.
  const stale = await share(x, "Mara Lind", { note: "life/garage", to: "shared", name: "Garage", excerpts: { [record]: "The garage door was replaced." } });
  const file = join(x.vault("Mara Lind"), "wiki/life/garage.md");
  writeFileSync(file, readFileSync(file, "utf8") + "\nA new line.\n");
  await press(x, stale, "Mara Lind");
  expect([(await questions(x, "zone-share"))[0]!.state, existsSync(join(x.zone("Mara Lind"), "life/garage.md"))]).toEqual(["stale", false]);
  const q = await share(x, "Mara Lind", { note: "life/garage", to: "shared", name: "Garage", excerpts: { [record]: "The garage door was replaced." } });
  await press(x, q, "Mara Lind");
  expect(existsSync(join(x.zone("Mara Lind"), "life/garage.md"))).toBe(true);
  expect(readdirSync(join(x.zone("Mara Lind"), "_raw/excerpts")).map((f) => readFileSync(join(x.zone("Mara Lind"), "_raw/excerpts", f), "utf8"))).toEqual(["The garage door was replaced."]);
  // A mixed note split once, its halves from the question.
  writeFileSync(join(x.h.t.root, "policy.md"), note("Car policy", `Policy 4471-A, with [[household/life/heating]].\n\nMy own claim 88, for [[${card(x, "Mara Lind")}]].`));
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "policy.md"), "--area", "life", "--where", "own"])).code).toBe(0);
  const halves = { shared: note("Car policy", "Policy 4471-A, with [[household/life/heating]]."), own: note("Car policy", `My own claim 88, for [[${card(x, "Mara Lind")}]], see [[household/life/car-policy]].`) };
  await press(x, await share(x, "Mara Lind", { note: "life/car-policy", to: "shared", name: "Car policy", split: halves }), "Mara Lind");
  expect([readFileSync(join(x.zone("Mara Lind"), "life/car-policy.md"), "utf8"), readFileSync(join(x.vault("Mara Lind"), "wiki/life/car-policy.md"), "utf8")]).toEqual([halves.shared, halves.own]);
}, SLOW);

test("[SZ30][X35] a refused split says what its halves lose and add, never that the note links notes in your own notes; a share refused for its links says that", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  writeFileSync(join(x.h.t.root, "diary.md"), note("Diary", `Notes of [[${card(x, "Mara Lind")}]].`));
  const paid = "Paid 101 102 103 104 105 106 107 108 109 110 111 112.";
  const table = "| Month | Paid |\n|---|---|\n| Jan | 320 |";
  writeFileSync(join(x.h.t.root, "policy.md"), note("Car policy", `Policy 4471-A, with [[household/life/heating]].\n\n${paid}\n\n${table}\n\nMy own claim 88, in my [[life/diary]].`));
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "diary.md"), "--area", "life", "--where", "own", "--note", join(x.h.t.root, "policy.md"), "--area", "life", "--where", "own"])).code).toBe(0);
  const halves = { shared: note("Car policy", `Policy 4471-A, with [[household/life/heating]].\n\n${paid}\n\n${table}`), own: note("Car policy", "My own claim 89, in my [[life/diary]], see [[household/life/car-policy]].") };
  await press(x, await share(x, "Mara Lind", { note: "life/car-policy", to: "shared", name: "Car policy", split: halves }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Car policy was not moved: its halves leave out 88, which the note holds; its halves add 89, which the note does not hold.");
  // Twelve numbers dropped, the table cut in two and no link to the shared half: the first ten named, every cause said.
  const cut = { shared: note("Car policy", "Policy 4471-A, with [[household/life/heating]].\n\n| Month | Paid |\n|---|---|\n\nPaid in Jan: 320."), own: note("Car policy", "My own claim 88, in my [[life/diary]].") };
  await press(x, await share(x, "Mara Lind", { note: "life/car-policy", to: "shared", name: "Car policy", split: cut }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Car policy was not moved: its halves leave out 101, 102, 103, 104, 105, 106, 107, 108, 109, 110 and 2 more, which the note holds; each table and each block mark must land whole in one of its halves; its own half does not link its shared half.");
  // Shared whole, it links the diary in Mara's own notes: that is the reason the line gives.
  await press(x, await share(x, "Mara Lind", { note: "life/car-policy", to: "shared", name: "Car policy" }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Car policy was not moved: it links notes in your own notes, or what it was made from also feeds them. Share those too, or name them in plain words.");
  expect(existsSync(join(x.zone("Mara Lind"), "life/car-policy.md"))).toBe(false);
}, SLOW);

test("[SZ30][SZ37][X35] a split kept fewer times names the counts, a line with a stamp the model typed, told or not, is refused by its own line, and its told lines reach the zone marked with who said them and when", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  writeFileSync(join(x.h.t.root, "policy.md"), note("Car policy", `Premium 320 EUR, with [[household/life/heating]].\n\nPaid 320 EUR in May. Sam Okafor drives it to work.\n\nMy own claim 88, for [[${card(x, "Mara Lind")}]].`));
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "policy.md"), "--area", "life", "--where", "own"])).code).toBe(0);
  const own = note("Car policy", `My own claim 88, for [[${card(x, "Mara Lind")}]], see [[household/life/car-policy]].`);
  const fewer = { shared: note("Car policy", "Premium 320 EUR, paid in May, with [[household/life/heating]]. Sam Okafor drives it to work."), own };
  await press(x, await share(x, "Mara Lind", { note: "life/car-policy", to: "shared", name: "Car policy", split: fewer }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Car policy was not moved: its halves hold 320 1 of the 2 and EUR 1 of the 2 times the note's body does.");
  const told = "Sam Okafor drives it to work.";
  // A told line with a stamp the model typed, every digit of it in the note: Core writes that mark, never the model.
  const typed = note("Car policy", `Premium 320 EUR, with [[household/life/heating]].\n\nPaid 320 EUR in May.\n\n${told} (said 320 by Mara Lind)`);
  for (const named of [[told], []]) {
    await press(x, await share(x, "Mara Lind", { note: "life/car-policy", to: "shared", name: "Car policy", split: { shared: typed, own, told: named } }), "Mara Lind");
    expect((await posts(x, "Mara Lind")).at(-1)).toBe("Car policy was not moved: a line of its shared half says who said it and when, which no note held on that line.");
  }
  const shared = note("Car policy", `Premium 320 EUR, with [[household/life/heating]].\n\nPaid 320 EUR in May.\n\n${told}`);
  await press(x, await share(x, "Mara Lind", { note: "life/car-policy", to: "shared", name: "Car policy", split: { shared, own, told: [told] } }), "Mara Lind");
  const zoned = readFileSync(join(x.zone("Mara Lind"), "life/car-policy.md"), "utf8");
  expect(zoned).toMatch(/\nSam Okafor drives it to work\. \(said \d{4}-\d{2}-\d{2} \d{2}:\d{2} by Mara Lind\)\n/);
  expect(zoned.replace(/ \(said [^)]*\)/, "")).toBe(shared);
}, SLOW);

test("[SZ30][SZ14][X35] a move Core refuses for its own reason says that reason, never the links line: a split asked as a move back is refused before anyone is asked", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  writeFileSync(join(x.h.t.root, "garage.md"), note("Garage", "Door replaced by the [[household/life/heating]] man."));
  writeFileSync(join(x.h.t.root, "diary.md"), note("Diary", `Notes of [[${card(x, "Mara Lind")}]].`));
  const dump = "Diary.\nThe garage door was replaced.\nMy own worries.\n";
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "garage.md"), "--area", "life", "--where", "own", "--note", join(x.h.t.root, "diary.md"), "--area", "life", "--where", "own", "--text", dump, "--what", "diary dump"])).code).toBe(0);
  const record = `raw/texts/${readdirSync(join(x.vault("Mara Lind"), "raw/texts"))[0]!}`;
  await press(x, await share(x, "Mara Lind", { note: "life/garage", to: "shared", name: "Garage", excerpts: { [record]: "The garage door was painted." } }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Garage was not moved: the part it gives of what it was made from is not word for word in it.");
  await press(x, await share(x, "Mara Lind", { note: "life/garage", to: "shared", name: "Garage" }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Garage was not moved: what it was made from also feeds your own notes, and the part the shared note needs was not given.");
  await press(x, await share(x, "Mara Lind", { note: "household/life/heating", to: "shared", name: "Heating" }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Heating was not moved: it is there already.");
  // A note of Mara's own whose ID a shared note already has: that place is taken.
  writeFileSync(join(x.vault("Mara Lind"), "wiki/life/heating.md"), note("Heating at home", `The radiators of [[${card(x, "Mara Lind")}]].`));
  sh(x.vault("Mara Lind"), "add", "-A");
  sh(x.vault("Mara Lind"), "commit", "-q", "-m", "by hand");
  await press(x, await share(x, "Mara Lind", { note: "life/heating", to: "shared", name: "Heating at home" }), "Mara Lind");
  expect((await posts(x, "Mara Lind")).at(-1)).toBe("Heating at home was not moved: another note already has that name there.");
  const asked = (await questions(x, "zone-share")).length;
  await expect(share(x, "Mara Lind", { note: "household/life/heating", to: "own", name: "Heating", split: { shared: note("Heating", "a"), own: note("Heating", "b") } })).rejects.toThrow("Heating was not moved: a note is split only as it is shared.");
  expect((await questions(x, "zone-share")).length).toBe(asked);
  expect(existsSync(join(x.zone("Mara Lind"), "life/garage.md"))).toBe(false);
}, SLOW);

releaseTest("[SZ17] an approved Share is durable work: a run a restart cut off is settled from its mark with its line and Undo, and one never run is run", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  for (const t of ["Car", "Bike"]) {
    writeFileSync(join(x.h.t.root, `${t}.md`), note(t, "Parked by [[household/life/heating]]."));
    expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, `${t}.md`), "--area", "life", "--where", "own"])).code).toBe(0);
  }
  // Both approved; the car's move ran in Core and the Hub stopped before its line; the bike's never ran.
  const car = await share(x, "Mara Lind", { note: "life/car", to: "shared", name: "Car" });
  const bike = await share(x, "Mara Lind", { note: "life/bike", to: "shared", name: "Bike" });
  for (const id of [car, bike]) expect((await decide(deps(x), id, 1, 0, x.ids["Mara Lind"]!, x.h.t.clock.now())).decided).toBe(true);
  const mark = new Bun.CryptoHasher("sha256").update(`zone-share:${car}`).digest("hex").slice(0, 16);
  expect((await x.core("Mara Lind", ["move", "life/car", "shared", "--yes", "--json", "--mark", mark])).code).toBe(0);
  await withMachine(x, () => resumeZoneWork(deps(x)));
  expect([existsSync(join(x.zone("Mara Lind"), "life/car.md")), existsSync(join(x.zone("Mara Lind"), "life/bike.md"))]).toEqual([true, true]);
  expect((await questions(x, "zone-undo")).map((q) => q.shows)).toEqual(["Car is now shared, with no raw records. Mara Lind see it.", "Bike is now shared, with no raw records. Mara Lind see it."]);
  expect((await questions(x, "zone-share")).map((q) => q.done_at !== null)).toEqual([true, true]);
  // Once settled, nothing runs again.
  await withMachine(x, () => resumeZoneWork(deps(x)));
  expect((await questions(x, "zone-undo")).length).toBe(2);
}, SLOW);

releaseTest("[SZ16][X36] a shared note moves back into a person's own notes after the press; every other person is told, and nothing in their own notes changes", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  await heating(x);
  expect((await save(x, "Mara Lind", ["Car", "Warmed by [[household/life/heating]].", "shared"])).code).toBe(0);
  // Sam's copy holds the shared note too, as the sync brings it.
  mkdirSync(join(x.zone("Sam Okafor"), "life"), { recursive: true });
  writeFileSync(join(x.zone("Sam Okafor"), "life/car.md"), readFileSync(join(x.zone("Mara Lind"), "life/car.md"), "utf8"));
  sh(x.zone("Sam Okafor"), "add", "-A");
  sh(x.zone("Sam Okafor"), "commit", "-q", "-m", "From the sync");
  expect((await save(x, "Sam Okafor", ["Sam's car", "Uses [[household/life/car]].", "own"])).code).toBe(0);
  const samHead = sh(x.vault("Sam Okafor"), "rev-parse", "HEAD");
  const samNote = readFileSync(join(x.vault("Sam Okafor"), "wiki/life/sam-s-car.md"), "utf8");
  const q = await share(x, "Mara Lind", { note: "household/life/car", to: "own", name: "Car" });
  expect((await questions(x, "zone-share"))[0]!.buttons.map((b) => b.label)).toContain("Move back");
  await press(x, q, "Mara Lind");
  expect([existsSync(join(x.vault("Mara Lind"), "wiki/life/car.md")), existsSync(join(x.zone("Mara Lind"), "life/car.md"))]).toEqual([true, false]);
  expect((await questions(x, "zone-undo")).at(-1)!.shows).toBe("Car is in Mara Lind's notes again.");
  expect(await posts(x, "Sam Okafor")).toContain("Car is in Mara Lind's notes again.");
  expect([sh(x.vault("Sam Okafor"), "rev-parse", "HEAD"), readFileSync(join(x.vault("Sam Okafor"), "wiki/life/sam-s-car.md"), "utf8")]).toEqual([samHead, samNote]);
}, SLOW);

releaseTest("[SZ09][HV11][CH49] production harvesting offers Share too without moving a private note before approval", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  expect((await save(x, "Mara Lind", ["Plumber", "Fixed the [[household/life/heating]].", "own"])).code).toBe(0);
  await x.h.start();
  const [g] = await x.h.sql`select id, place from chats where person = ${x.ids["Mara Lind"]} and general`;
  const m = x.h.discord.say(g.place, "111", "The plumber fixed the boiler room.");
  expect((await runUntil(x.h, m.id, (r) => r.delivered_at != null)).delivered_at).not.toBeNull();
  // The harvest as its session runs it: its start, a save the edge rule refuses, the Ask for the move it needs, its finish.
  x.h.t.engines.script({ cases: [{ when: "Harvest conversation", steps: [
    { call: { server: "hub", tool: "ask", arguments: { question: "Change unrelated settings?" } } },
    { call: { server: "imprnt", tool: "rules", arguments: {} } },
    { call: { server: "imprnt", tool: "harvest", arguments: { action: "start" } } },
    { call: { server: "imprnt", tool: "save", arguments: { harvest: "{{harvest}}", notes: [{ text: note("Boiler room", "The [[household/life/heating]] and the [[life/plumber]] who fixed it."), area: "life", where: "shared" }] } } },
    { call: { server: "hub", tool: "ask", arguments: { action: { kind: "zone-share", note: "life/plumber", to: "shared", name: "Plumber", links: "Boiler room" } } } },
    { call: { server: "imprnt", tool: "harvest", arguments: { action: "finish", harvest: "{{harvest}}" } } },
    { text: "Harvested." },
  ] }], steps: [{ text: "Booking preserved." }] });
  await request(x.h.sql, { chat: g.id, kind: "compact", args: { by: "setting" }, at: x.h.t.clock.now() });
  let asked: Awaited<ReturnType<typeof questions>>[number] | undefined;
  expect(await until(x.h, async () => { asked = (await questions(x, "zone-share"))[0]; return !!asked; }, 250)).toBe(true);
  expect(asked!.shows).toBe("Boiler room links Plumber, which is in your notes.");
  expect(asked!.buttons.map((b) => b.label)).toContain("Share Plumber too");
  expect(await questions(x, "ask")).toHaveLength(0);
  expect(existsSync(join(x.vault("Mara Lind"), "wiki/life/plumber.md"))).toBe(true);
  expect(existsSync(join(x.zone("Mara Lind"), "life/plumber.md"))).toBe(false);
  expect(existsSync(join(x.zone("Mara Lind"), "life/boiler-room.md"))).toBe(false);
  await press(x, asked!.id, "Mara Lind");
  expect(await until(x.h, async () => (await x.h.sql`select 1 from requests where chat = ${g.id} and state = 'done'`).length > 0, 250)).toBe(true);
  expect(existsSync(join(x.zone("Mara Lind"), "life/plumber.md"))).toBe(true);
  // The refused save was not redone: Core fails the harvest, so the Hub retains the conversation.
  expect((await x.h.sql`select harvested_to, compacted_at from chats where id = ${g.id}`)[0]).toEqual({ harvested_to: null, compacted_at: null });
  expect(existsSync(join(x.zone("Mara Lind"), "life/boiler-room.md"))).toBe(false);
  const ctx = { home: x.h.t.home, chat: g.id, harvest: true };
  const tools = await answer({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ctx) as any;
  expect(tools.result.tools.map((t: { name: string }) => t.name)).toEqual(["ask"]);
  for (const [name, args] of [["chat_archive", {}], ["ask", { action: { kind: "machine-setting", key: "maxWorking", value: 8 } }], ["ask", { action: { kind: "zone-share", note: "life/plumber", to: "own", links: "Boiler room" } }]] as const) {
    const r = await answer({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, ctx) as any;
    expect(r.result.isError).toBe(true);
  }
  await x.h.stop({ endTurns: true });
}, SLOW);

test("[SZ14][SZ30] Ask's own description offers sharing a note and the fields it takes, and tells the model what a split keeps", () => {
  const about = String(((HUB_TOOLS[0]!.inputSchema as any).properties.action).description);
  for (const word of ["zone-share", "note", "to (shared or own)", "excerpts", "split", "keep every identifier, number and field value of the note", "told, the shared half's lines that tell a fact about another member", "never write that mark yourself", "links (the title of the note that links it)"]) expect(about).toContain(word);
});

/** One real turn of Mara's General: the fake engine calls Core's own MCP server with these calls, as a model does. */
async function turnWith(x: House, calls: { tool: string; arguments: Record<string, unknown> }[]) {
  x.h.t.engines.script({ steps: [{ call: { server: "imprnt", tool: "rules", arguments: {} } }, ...calls.map((c) => ({ call: { server: "imprnt", ...c } })), { text: "Saved." }] });
  if (!x.h.chats) await x.h.start();
  const [g] = await x.h.sql`select place from chats where person = ${x.ids["Mara Lind"]} and general`;
  const m = x.h.discord.say(g.place, "111", "save it");
  expect((await runUntil(x.h, m.id, (r) => r.delivered_at != null, 300))?.answer).toBe("Saved.");
  // The turn's line is stored as its job ends, once Core has read what its commits changed (X32).
  for (let i = 0; i < 400 && (await x.h.sql`select 1 from jobs where kind = 'turn'`).length; i++) await Bun.sleep(25);
}

releaseTest("[SZ17][SZ08][SZ13][SZ37][SZ05] a real turn's saves through Core's MCP server carry where, names and told; its line names that turn's own changes once, shared and in your notes, with Undo of both", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  await heating(x);
  expect((await save(x, "Mara Lind", ["Teeth", `Of [[${card(x, "Mara Lind")}]].`, "own"])).code).toBe(0);
  const told = "- Sam's dentist visit: 2026-12-04";
  await turnWith(x, [{ tool: "save", arguments: { notes: [
    { text: note("Dentist plan", `Covered by [[household/life/heating]]; see the teeth note.\n\n${told}`), area: "health", where: "shared", names: ["life/teeth"], told: [told] },
    { text: note("Diary", `Wrote about [[household/life/heating]] for [[${card(x, "Mara Lind")}]].`), area: "life", where: "own" },
  ] } }]);
  const shared = readFileSync(join(x.zone("Mara Lind"), "health/dentist-plan.md"), "utf8");
  expect(shared).toContain(`${told} (said `);
  expect(shared).toContain("by Mara Lind)");
  expect(readFileSync(join(x.vault("Mara Lind"), "wiki/life/teeth.md"), "utf8")).toContain("[[household/health/dentist-plan]]");
  const lines = await questions(x, "zone-undo");
  expect(lines.map((q) => q.shows)).toEqual(["Saved: Diary (new, in your notes) · Teeth (changed, in your notes) · Dentist plan (new, shared)"]);
  await press(x, lines[0]!.id, "Mara Lind");
  expect([existsSync(join(x.zone("Mara Lind"), "health/dentist-plan.md")), existsSync(join(x.vault("Mara Lind"), "wiki/life/diary.md"))]).toEqual([false, false]);
  await x.h.stop({ endTurns: true });
}, SLOW);

releaseTest("[SZ38][SZ17][X32] a turn that only removed a shared note: the mover's one line names the removal and the note the save mended, with Undo; every other person gets the removal plain", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  await heating(x);
  expect((await save(x, "Mara Lind", ["Rent", "Paid with the [[household/life/heating]].", "shared"])).code).toBe(0);
  // A shared note that links it: the save turns that link into words, which is no change the turn asked for.
  expect((await save(x, "Mara Lind", ["Bills", "The [[household/life/rent]] and the [[household/life/heating]].", "shared"])).code).toBe(0);
  await turnWith(x, [{ tool: "save", arguments: { notes: [{ id: "household/life/rent", remove: true, yes: true }] } }]);
  expect(readFileSync(join(x.zone("Mara Lind"), "life/bills.md"), "utf8")).toContain("The Rent and");
  const words = "Rent is no longer shared. Links to it in other people's notes become plain words at their next Vault Maintenance run.";
  const lines = await questions(x, "zone-undo");
  expect(lines.map((q) => [q.shows, q.buttons.map((b) => b.label).includes("Undo")])).toEqual([["Saved: Bills (changed, shared) · Rent (removed, shared)", true]]);
  expect(await posts(x, "Sam Okafor")).toContain(words);
  expect((await posts(x, "Mara Lind")).filter((p: string) => p === words)).toEqual([]);
  await press(x, lines[0]!.id, "Mara Lind");
  expect(existsSync(join(x.zone("Mara Lind"), "life/rent.md"))).toBe(true);
  await x.h.stop({ endTurns: true });
}, SLOW);

releaseTest("[SZ17] Undo is refused naming who changed the note since, and nothing is undone", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  await heating(x);
  await turnWith(x, [{ tool: "save", arguments: { notes: [{ text: note("Rent", "Paid for the flat with the [[household/life/heating]]."), area: "life", where: "shared" }] } }]);
  writeFileSync(join(x.zone("Mara Lind"), "life/rent.md"), readFileSync(join(x.zone("Mara Lind"), "life/rent.md"), "utf8") + "\nSam paid December.\n");
  sh(x.zone("Mara Lind"), "commit", "-q", "--author=Sam Okafor <sam@example.invalid>", "-am", "Sam's change");
  await press(x, (await questions(x, "zone-undo")).at(-1)!.id, "Mara Lind");
  expect(existsSync(join(x.zone("Mara Lind"), "life/rent.md"))).toBe(true);
  // The Undo's own line says it failed and why, and no line says something changed since it was asked (AP15).
  const { questionView } = await import("../chat/questions.ts");
  const [undo] = await x.h.sql`select q.*, p.name as by_name from questions q left join people p on p.id = q.by_person where q.kind = 'zone-undo' order by q.id desc limit 1`;
  expect(undo.state).toBe("failed");
  const view = questionView(undo, "UTC");
  expect(`${view.lead} ${view.text}`).toStartWith("Undo failed: Sam Okafor changed Rent since. Nothing was changed.\n");
  await x.h.stop({ endTurns: true });
}, SLOW);

releaseTest("[SZ17] a turn's receipts its end could not take into the home stay in its folder, through the cleanup of its record too, and their line comes once the home takes them", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  // A file where the home keeps waiting receipts: no receipt can be written there.
  const waiting = join(x.h.t.home.root, "zone-receipts");
  writeFileSync(waiting, "");
  // A turn of its own, whose folder goes with it: not one of a session kept running.
  await x.h.sql`update chats set kept = false`;
  await turnWith(x, [{ tool: "save", arguments: { notes: [{ text: note("Rent", "Paid for the flat with the [[household/life/heating]]."), area: "life", where: "shared" }] } }]);
  // The cleanup of the turn's record runs at every tick, and keeps the folder while its receipts cannot go.
  for (let i = 0; i < 20; i++) { await x.h.run(1, ["turn"]); await Bun.sleep(30); }
  expect(await questions(x, "zone-undo")).toEqual([]);
  rmSync(waiting);
  let lines = await questions(x, "zone-undo");
  for (let i = 0; i < 400 && !lines.length; i++) { await x.h.run(1, ["turn"]); await Bun.sleep(30); lines = await questions(x, "zone-undo"); }
  expect(lines.map((q) => q.shows)).toEqual(["Saved: Rent (new, shared)"]);
  await x.h.stop({ endTurns: true });
}, SLOW);

releaseTest("[SZ17] a kept-running session closed while its receipts cannot go into the home keeps its folder, and their line comes once the home takes them", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  const waiting = join(x.h.t.home.root, "zone-receipts");
  writeFileSync(waiting, "");
  await turnWith(x, [{ tool: "save", arguments: { notes: [{ text: note("Rent", "Paid for the flat with the [[household/life/heating]]."), area: "life", where: "shared" }] } }]);
  // Its switch turned off: the session is closed at the next ticks, while its receipts still cannot go.
  await x.h.sql`update chats set kept = false`;
  for (let i = 0; i < 20; i++) { await x.h.run(1, ["turn"]); await Bun.sleep(30); }
  expect(await questions(x, "zone-undo")).toEqual([]);
  rmSync(waiting);
  let lines = await questions(x, "zone-undo");
  for (let i = 0; i < 400 && !lines.length; i++) { await x.h.run(1, ["turn"]); await Bun.sleep(30); lines = await questions(x, "zone-undo"); }
  expect(lines.map((q) => q.shows)).toEqual(["Saved: Rent (new, shared)"]);
  await x.h.stop({ endTurns: true });
}, SLOW);

releaseTest("[SZ17] a worker's save into the shared notes gets its line with Undo in its chat, as a turn's does", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  x.h.t.engines.script({
    cases: [
      { when: "You are worker", steps: [{ call: { server: "imprnt", tool: "rules", arguments: {} } }, { call: { server: "imprnt", tool: "save", arguments: { notes: [{ text: note("Rent", "Paid for the flat with the [[household/life/heating]]."), area: "life", where: "shared" }] } } }, { text: "Saved Rent." }] },
      { when: "The report of your worker", steps: [{ text: "Your worker saved Rent." }] },
    ],
    steps: [{ call: { server: "hub", tool: "hub_worker", arguments: { action: "start", task: "Save the rent" } } }, { text: "Started." }],
  });
  if (!x.h.chats) await x.h.start();
  const [g] = await x.h.sql`select place from chats where person = ${x.ids["Mara Lind"]} and general`;
  x.h.discord.say(g.place, "111", "Hand saving the rent to a worker");
  let lines = await questions(x, "zone-undo");
  for (let i = 0; i < 600 && !lines.length; i++) { await x.h.run(1, ["turn"]); await Bun.sleep(50); lines = await questions(x, "zone-undo"); }
  expect(existsSync(join(x.zone("Mara Lind"), "life/rent.md"))).toBe(true);
  expect(lines.map((q) => q.shows)).toEqual(["Saved: Rent (new, shared)"]);
  await x.h.stop({ endTurns: true });
}, SLOW);

const told = (x: House) => ({ sql: x.h.sql, clock: x.h.t.clock, home: x.h.t.home, settingsFile: x.h.t.home.settings, programs: x.h.t.programs });
/** A turn's folder where its Core server told these receipts, taken into the home as a turn's end takes them. */
async function receipts(x: House, tag: string, lines: object[]) {
  const folder = join(x.h.t.root, `turn-${tag}`);
  mkdirSync(folder);
  writeFileSync(join(folder, "core-receipts.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  takeReceipts(x.h.t.home, folder, await general(x, "Mara Lind"), tag);
  expect(existsSync(join(folder, "core-receipts.jsonl"))).toBe(false);
}

test("[SZ17] a turn's receipts wait in the home until their line is stored: a store that fails keeps them, and their line is stored once however often they are told", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  expect((await save(x, "Mara Lind", ["Rent", "Paid for the flat with the [[household/life/heating]].", "shared"])).code).toBe(0);
  const lines = [{ commits: [sh(x.zone("Mara Lind"), "rev-parse", "HEAD").trim()] }];
  await receipts(x, "1-a", lines);
  // The store cannot take the line: the questions are away for a moment, which only the store's owner can do.
  const admin = connect(x.h.t.home, ADMIN_LOGIN, undefined, 1);
  await admin`alter table questions rename to questions_away`;
  try { await tellReceipts(told(x)); } finally { await admin`alter table questions_away rename to questions`; await admin.close(); }
  expect(readdirSync(join(x.h.t.home.root, "zone-receipts"))).toEqual([`${await general(x, "Mara Lind")}-1-a.jsonl`]);
  await tellReceipts(told(x));
  // The same receipts told again, as when a restart came between the stored line and the file's removal.
  await receipts(x, "1-b", lines);
  await tellReceipts(told(x));
  expect((await questions(x, "zone-undo")).map((q) => q.shows)).toEqual(["Saved: Rent (new, shared)"]);
  expect(readdirSync(join(x.h.t.home.root, "zone-receipts"))).toEqual([]);
}, SLOW);

releaseTest("[SZ17] a kept-running turn whose engine died after a shared save still gets its line with Undo: its folder is read as the turn runs", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  x.h.t.engines.script({ steps: [
    { call: { server: "imprnt", tool: "rules", arguments: {} } },
    { call: { server: "imprnt", tool: "save", arguments: { notes: [{ text: note("Rent", "Paid for the flat with the [[household/life/heating]]."), area: "life", where: "shared" }] } } },
    { die: "gone" },
  ] });
  if (!x.h.chats) await x.h.start();
  const [g] = await x.h.sql`select place from chats where person = ${x.ids["Mara Lind"]} and general`;
  x.h.discord.say(g.place, "111", "save it");
  let lines: Awaited<ReturnType<typeof questions>> = [];
  for (let i = 0; i < 400 && !lines.length; i++) { await x.h.run(1, ["turn"]); await Bun.sleep(30); lines = await questions(x, "zone-undo"); }
  expect(lines.map((q) => q.shows)).toEqual(["Saved: Rent (new, shared)"]);
  await x.h.stop({ endTurns: true });
}, SLOW);

releaseTest("[SZ07] a change of the rules a busy copy did not take is carried on as a job: nobody is told until every copy has it, then everyone once", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  const board = await testBoard(x.h.t);
  const text = `${PAGE_221}\n\n7. Pets: household.`;
  const version = (await board.post("/zone", { text, language: "English" })).html.match(/name="version" value="([0-9a-f]+)"/)![1]!;
  const lock = join(x.zone("Sam Okafor"), ".git", "imprnt.lock");
  writeFileSync(lock, "1");
  expect((await board.post("/zone", { text, language: "English", yes: "yes", version })).text).toContain("not every copy took them yet");
  const said = "The rules for what is shared changed on the Board: the rule text. Every chat uses them from its next save.";
  expect(await posts(x, "Mara Lind")).not.toContain(said);
  // Not "as they were" while a copy still lacks them.
  expect((await board.post("/zone", { text, language: "English" })).text).toContain("not every copy took them yet");
  rmSync(lock);
  const d = { home: x.h.t.home, sql: x.h.sql, programs: x.h.t.programs, machine: x.h.t.machine, clock: x.h.t.clock };
  // Carried on in the background as a job of the first member's General; once done, nothing more runs.
  const jobs = async () => (await x.h.sql`select label from jobs where chat = ${await general(x, "Mara Lind")} and kind = 'zone'`).map((r: { label: string }) => r.label);
  await rulesLeft(d);
  await rulesLeft(d);
  expect(await jobs()).toEqual(["Changing the rules for shared notes"]);
  expect(await settleRules(d)).toBe(true);
  for (const n of ["Mara Lind", "Sam Okafor"]) {
    expect(readRulesFile(readFileSync(join(x.zone(n), "_rules.md"), "utf8")).text).toBe(text);
    expect((await posts(x, n)).filter((p: string) => p === said)).toEqual([said]);
  }
}, SLOW);

test("[SZ20] a join cut short anywhere is finished by a later try, as a job of the person's General: a zone folder with no repository is made one, and every member is named in the rules", async () => {
  const x = await house(["Mara Lind"]);
  expect((await x.h.sql`select zone_join from people`)[0].zone_join).toBeNull();
  // As the first join left it when it stopped right after making the folder.
  rmSync(zoneReference(x.h.t.home), { recursive: true, force: true });
  rmSync(x.zone("Mara Lind"), { recursive: true, force: true });
  mkdirSync(x.zone("Mara Lind"));
  // A join running now, as Add a person's own, is left alone by the retries.
  await x.h.sql`update people set zone_join = 'to do', zone_joining = ${x.h.t.clock.now()}`;
  const retry = () => withMachine(x, () => joinsLeft({ home: x.h.t.home, programs: x.h.t.programs, bun: process.execPath, sql: x.h.sql, machine: x.h.t.machine, clock: x.h.t.clock }));
  await retry();
  expect([(await x.h.sql`select zone_join from people`)[0].zone_join, existsSync(join(x.zone("Mara Lind"), ".git"))]).toEqual(["to do", false]);
  await x.h.sql`update people set zone_joining = null`;
  await retry();
  expect((await x.h.sql`select zone_join from people`)[0].zone_join).toBeNull();
  expect([existsSync(join(x.zone("Mara Lind"), ".git")), existsSync(zoneReference(x.h.t.home))]).toEqual([true, true]);
  expect(readFileSync(join(x.zone("Mara Lind"), "_rules.md"), "utf8")).toContain("The household: Mara Lind.");
  expect((await x.h.sql`select kind from jobs where chat = ${await general(x, "Mara Lind")} and kind = 'zone'`).length).toBe(1);
}, SLOW);

releaseTest("[SZ20] a reference a restart left before its clone's remote was removed is finished by the next join, so the zone syncs; a clone that fails says why in the catalog's words, never git's", async () => {
  const x = await house(["Mara Lind"]);
  const ref = zoneReference(x.h.t.home);
  // As the first join left it when it stopped right after cloning the reference.
  sh(ref, "config", "remote.hub.url", x.zone("Mara Lind"));
  expect("refused" in await openRepo({ home: x.h.t.home, programs: x.h.t.programs, dir: ref, remote: null, bare: true })).toBe(true);
  const sam = await add(x.h, "Sam Okafor", "222");
  expect((await x.h.sql`select zone_join from people where id = ${sam}`)[0].zone_join).toBeNull();
  expect("refused" in await openRepo({ home: x.h.t.home, programs: x.h.t.programs, dir: ref, remote: null, bare: true })).toBe(false);
  // A reference that cannot be cloned: the join's reason is a line of the catalog, with no path in it (X03).
  sh(ref, "config", "core.repositoryformatversion", "99");
  const r = await addAs(x.h, "Ines Berg", "333");
  if (!("added" in r)) throw new Error(r.refused.join(" "));
  const why = (await x.h.sql`select zone_join from people where name = 'Ines Berg'`)[0].zone_join as string;
  expect(why).toBe("install: Ines Berg's vault could not get the shared notes: the sync failed.");
}, SLOW);

test("[SZ20] Add a person cut off in the middle of its join leaves the join to do from the person's row alone: a later try finds it and joins them", async () => {
  const x = await house(["Mara Lind"]);
  // The machine's git hangs on its next clone, as a join does that a restart is about to cut off; later clones are git's own.
  const git = join(x.h.t.bin, "git");
  // The test bin's git is itself a wrapper of the installed Git (test-home.ts), so the installed path is taken as it does.
  const real = realpathSync(Bun.which("git")!);
  const [once, pid] = [join(x.h.t.root, "hung-once"), join(x.h.t.root, "hung-pid")];
  rmSync(git);
  writeFileSync(git, `#!/bin/sh\nif [ "$1" = clone ] && [ ! -e ${once} ]; then : > ${once}; echo $$ > ${pid}; exec /bin/sleep 600; fi\nexec ${real} "$@"\n`);
  chmodSync(git, 0o755);
  const server = x.h.discord.addServer("Okafor home");
  x.h.discord.person("222", "Sam Okafor", [], server);
  const one = connect(x.h.t.home, machineLogin(x.h.t.machine), undefined, 1);
  const adding = addOnePerson({ home: x.h.t.home, programs: x.h.t.programs, clock: x.h.t.clock, machine: x.h.t.machine, hub: { bun: process.execPath } }, one, `discord 222 ${server}`);
  try {
    for (let i = 0; i < 600 && !existsSync(pid); i++) await Bun.sleep(50);
    expect(existsSync(pid)).toBe(true);
    // The restart: the cut-off join is past its time, and the retries look at what the store holds.
    x.h.t.clock.advance(CORE_MS + 1000);
    await withMachine(x, () => joinsLeft({ home: x.h.t.home, programs: x.h.t.programs, bun: process.execPath, sql: x.h.sql, machine: x.h.t.machine, clock: x.h.t.clock }));
    const [sam] = await x.h.sql`select id, zone_join from people where name = 'Sam Okafor'`;
    expect([sam.zone_join, existsSync(join(vaultPath(x.h.t.home, Number(sam.id)), ZONE, ".git"))]).toEqual([null, true]);
  } finally {
    if (existsSync(pid)) process.kill(Number(readFileSync(pid, "utf8")), "SIGKILL");
    await adding.catch(() => null).finally(() => one.close());
  }
}, SLOW);

test("[SZ07][SZ20] a stopped rules change and a stopped join run nothing more: their stop reaches every copy's write and every step of the join", async () => {
  const x = await house(["Mara Lind"]);
  const d = { home: x.h.t.home, sql: x.h.sql, programs: x.h.t.programs, machine: x.h.t.machine, clock: x.h.t.clock, bun: process.execPath };
  const rules = readFileSync(join(x.zone("Mara Lind"), "_rules.md"), "utf8");
  await x.h.sql`insert into zone_rules_pending (text, language, change) values (${`${PAGE_221}\n\n7. Pets: household.`}, 'English', 'the rule text')`;
  expect(await settleRules(d, AbortSignal.abort())).toBe(false);
  expect([readFileSync(join(x.zone("Mara Lind"), "_rules.md"), "utf8"), (await x.h.sql`select 1 from zone_rules_pending`).length]).toEqual([rules, 1]);
  expect(String(await joinZone(d, { id: x.ids["Mara Lind"]!, name: "Mara Lind" }, AbortSignal.abort()))).toBe("install: Mara Lind's vault could not get the shared notes: the sync ran out of time on this copy and was stopped. The next sync carries on.");
}, SLOW);

test("[SZ14][AP19] an approved Share whose note changed before it ran moves nothing: Core holds the note to the one asked about, also when the run is taken up after a restart, whose files left behind are made again", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  for (const t of ["Car", "Bike"]) {
    writeFileSync(join(x.h.t.root, `${t}.md`), note(t, "Parked by [[household/life/heating]]."));
    expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, `${t}.md`), "--area", "life", "--where", "own", "--text", `The ${t} papers.`, "--what", `${t} papers`])).code).toBe(0);
  }
  const car = await share(x, "Mara Lind", { note: "life/car", to: "shared", name: "Car" });
  const bike = await share(x, "Mara Lind", { note: "life/bike", to: "shared", name: "Bike", excerpts: { "raw/x.md": "The Bike papers." } });
  for (const id of [car, bike]) expect((await decide(deps(x), id, 1, 0, x.ids["Mara Lind"]!, x.h.t.clock.now())).decided).toBe(true);
  // After the yes and before the move ran, the car note changed.
  const file = join(x.vault("Mara Lind"), "wiki/life/car.md");
  writeFileSync(file, readFileSync(file, "utf8") + "\nA new line.\n");
  // The bike's run before a restart left its excerpt file.
  mkdirSync(join(x.h.t.home.root, "zone-moves", String(bike)), { recursive: true });
  writeFileSync(join(x.h.t.home.root, "zone-moves", String(bike), "0-excerpt.md"), "left over");
  await withMachine(x, () => resumeZoneWork(deps(x)));
  expect([existsSync(join(x.zone("Mara Lind"), "life/car.md")), existsSync(join(x.zone("Mara Lind"), "life/bike.md"))]).toEqual([false, true]);
  expect((await questions(x, "zone-share")).map((q) => q.state)).toEqual(["stale", "approved"]);
  expect(await posts(x, "Mara Lind")).toContain("Car was not moved: it changed since you were asked.");
}, SLOW);

test("[SZ17] a Share whose Core was killed between its two commits is not taken as made: the next run has Core take it back and move the note into both repositories", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  writeFileSync(join(x.h.t.root, "Car.md"), note("Car", "Parked by [[household/life/heating]]."));
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "Car.md"), "--area", "life", "--where", "own"])).code).toBe(0);
  const id = await share(x, "Mara Lind", { note: "life/car", to: "shared", name: "Car" });
  expect((await decide(deps(x), id, 1, 0, x.ids["Mara Lind"]!, x.h.t.clock.now())).decided).toBe(true);
  // This press's move, its Core killed right after the vault's commit, as a stop of the Hub would.
  const vault = x.vault("Mara Lind");
  const hook = join(vault, ".git", "hooks", "post-commit");
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\nkill -9 "$(cat ${JSON.stringify(join(vault, ".git", "imprnt.lock"))})"\n`);
  chmodSync(hook, 0o755);
  const mark = createHash("sha256").update(`zone-share:${id}`).digest("hex").slice(0, 16);
  const killed = Bun.spawnSync([process.execPath, join(REPO, "src", "cli", "main.ts"), "move", "life/car", "shared", "--yes", "--json", "--mark", mark, "--vault", vault], { env: { ...process.env, HOME: x.h.t.fakeHome }, stdout: "pipe", stderr: "pipe" });
  rmSync(hook);
  expect([killed.signalCode, sh(vault, "log", "-1", "--format=%B").includes(`Imprnt-Pair: ${mark}/2`), existsSync(join(x.zone("Mara Lind"), "life/car.md"))]).toEqual(["SIGKILL", true, false]);
  await withMachine(x, () => resumeZoneWork(deps(x)));
  expect([existsSync(join(vault, "wiki/life/car.md")), existsSync(join(x.zone("Mara Lind"), "life/car.md"))]).toEqual([false, true]);
  expect((await questions(x, "zone-undo")).at(-1)!.shows).toContain("Car");
}, SLOW);

releaseTest("[SZ08] Core's server in a turn saves shared notes as Core's CLI does for the zone: with the Hub's protected git settings, so no hook the repository holds runs", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  const ran = join(x.h.t.root, "hook-ran");
  const hook = join(x.zone("Mara Lind"), ".git", "hooks", "post-commit");
  mkdirSync(join(x.zone("Mara Lind"), ".git", "hooks"), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\n/usr/bin/touch ${JSON.stringify(ran)}\n`);
  chmodSync(hook, 0o755);
  await turnWith(x, [{ tool: "save", arguments: { notes: [{ text: note("Rent", "Paid for the flat with the [[household/life/heating]]."), area: "life", where: "shared" }] } }]);
  expect(existsSync(join(x.zone("Mara Lind"), "life/rent.md"))).toBe(true);
  expect(existsSync(ran)).toBe(false);
  await x.h.stop({ endTurns: true });
}, SLOW);

test("[SZ08] a turn's check of the person's repositories ends at its own deadline on the Hub's clock: a lookup that hangs is stopped", async () => {
  const x = await house(["Mara Lind"]);
  // The machine's git hangs when it reads a repository's settings, from now on, as a stuck disk would make it.
  const git = join(x.h.t.bin, "git");
  const real = realpathSync(Bun.which("git")!);
  const pid = join(x.h.t.root, "hung-pid");
  rmSync(git);
  writeFileSync(git, `#!/bin/sh\nif [ "$1" = config ] && [ "$2" = --list ]; then echo $$ >> ${pid}; exec /bin/sleep 600; fi\nexec ${real} "$@"\n`);
  chmodSync(git, 0o755);
  try {
    const checking = coreServerEnv({ home: x.h.t.home, programs: x.h.t.programs, clock: x.h.t.clock }, { person: String(x.ids["Mara Lind"]), vault: x.vault("Mara Lind") })!;
    for (let i = 0; i < 200 && !existsSync(pid); i++) await Bun.sleep(30);
    expect(existsSync(pid)).toBe(true);
    x.h.t.clock.advance(CORE_MS + 1000);
    const r = await Promise.race([checking, Bun.sleep(20_000).then(() => "still waiting")]);
    expect(r).toEqual({ refused: "the sync ran out of time on this copy and was stopped. The next sync carries on." });
  } finally {
    if (existsSync(pid)) for (const p of readFileSync(pid, "utf8").split("\n").filter(Boolean)) try { process.kill(Number(p), "SIGKILL"); } catch { /* ended with its group */ }
  }
}, SLOW);

test("[SZ14][SZ17] an approved Share whose lookups hang ends at its job's deadline on the Hub's clock: the job ends, and the person is told it did not run", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  writeFileSync(join(x.h.t.root, "Car.md"), note("Car", "Parked by [[household/life/heating]]."));
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "Car.md"), "--area", "life", "--where", "own"])).code).toBe(0);
  const id = await share(x, "Mara Lind", { note: "life/car", to: "shared", name: "Car" });
  expect((await decide(deps(x), id, 1, 0, x.ids["Mara Lind"]!, x.h.t.clock.now())).decided).toBe(true);
  const git = join(x.h.t.bin, "git");
  const real = realpathSync(Bun.which("git")!);
  const pid = join(x.h.t.root, "hung-pid");
  rmSync(git);
  writeFileSync(git, `#!/bin/sh\nif [ "$1" = config ] && [ "$2" = --list ]; then echo $$ >> ${pid}; exec /bin/sleep 600; fi\nexec ${real} "$@"\n`);
  chmodSync(git, 0o755);
  try {
    const run = withMachine(x, () => resumeZoneWork(deps(x)));
    for (let i = 0; i < 200 && !existsSync(pid); i++) await Bun.sleep(30);
    expect(existsSync(pid)).toBe(true);
    x.h.t.clock.advance(CORE_MS + 1000);
    expect(await Promise.race([run.then(() => "ended"), Bun.sleep(20_000).then(() => "still waiting")])).toBe("ended");
    expect((await x.h.sql`select stopped_at from jobs where kind = 'zone'`).map((j: { stopped_at: Date | null }) => j.stopped_at !== null)).toEqual([true]);
    expect(await posts(x, "Mara Lind")).toContain("Car was not moved: the move did not run.");
    expect(existsSync(join(x.zone("Mara Lind"), "life/car.md"))).toBe(false);
  } finally {
    if (existsSync(pid)) for (const p of readFileSync(pid, "utf8").split("\n").filter(Boolean)) try { process.kill(Number(p), "SIGKILL"); } catch { /* ended with its group */ }
  }
}, SLOW);

test("[SZ07] a rules change is refused whole when a later copy is one the Hub does not go into: no earlier copy is written and no change waits", async () => {
  const x = await house(["Mara Lind", "Sam Okafor"]);
  const before = readFileSync(join(x.zone("Mara Lind"), "_rules.md"), "utf8");
  // Sam's copy, the later one, names a program a git setting would run: the Hub goes into no such copy.
  sh(x.zone("Sam Okafor"), "config", "filter.x.clean", "cat");
  const board = await testBoard(x.h.t);
  const text = `${PAGE_221}\n\n7. Pets: household.`;
  const version = (await board.post("/zone", { text, language: "English" })).html.match(/name="version" value="([0-9a-f]+)"/)![1]!;
  expect((await board.post("/zone", { text, language: "English", yes: "yes", version })).text).toContain("the sync failed.");
  expect([readFileSync(join(x.zone("Mara Lind"), "_rules.md"), "utf8"), (await x.h.sql`select 1 from zone_rules_pending`).length]).toEqual([before, 0]);
}, SLOW);

test("[SZ07][SZ20] a person who joins while a rules change waits for a busy copy gets the changed rules in their copy", async () => {
  const x = await house(["Mara Lind"]);
  const board = await testBoard(x.h.t);
  const text = `${PAGE_221}\n\n7. Pets: household.`;
  const version = (await board.post("/zone", { text, language: "English" })).html.match(/name="version" value="([0-9a-f]+)"/)![1]!;
  const lock = join(x.zone("Mara Lind"), ".git", "imprnt.lock");
  writeFileSync(lock, "1");
  try {
    expect((await board.post("/zone", { text, language: "English", yes: "yes", version })).text).toContain("not every copy took them yet");
    const sam = await add(x.h, "Sam Okafor", "222");
    expect(readRulesFile(readFileSync(join(vaultPath(x.h.t.home, sam), ZONE, "_rules.md"), "utf8")).text).toBe(text);
  } finally { rmSync(lock, { force: true }); }
}, SLOW);

test("[SZ17] a receipts file whose line cannot be stored waits, and the files after it are told meanwhile", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  // A note whose title the store cannot hold, written by hand, so its line fails; the file after it is a good one.
  writeFileSync(join(x.zone("Mara Lind"), "life", "bad.md"), note("Bad\u0000title", "Of the [[household/life/heating]]."));
  sh(x.zone("Mara Lind"), "add", "-A");
  sh(x.zone("Mara Lind"), "commit", "-qm", "by hand");
  await receipts(x, "1-a", [{ commits: [sh(x.zone("Mara Lind"), "rev-parse", "HEAD").trim()] }]);
  expect((await save(x, "Mara Lind", ["Rent", "Paid for the flat with the [[household/life/heating]].", "shared"])).code).toBe(0);
  await receipts(x, "2-a", [{ commits: [sh(x.zone("Mara Lind"), "rev-parse", "HEAD").trim()] }]);
  await tellReceipts(told(x));
  expect((await questions(x, "zone-undo")).map((q) => q.shows)).toEqual(["Saved: Rent (new, shared)"]);
  expect(readdirSync(join(x.h.t.home.root, "zone-receipts"))).toEqual([`${await general(x, "Mara Lind")}-1-a.jsonl`]);
}, SLOW);

test("[SZ14][AP21] a Share carried out already runs nothing when the row read before it was done is handed in again: no job and no Core run", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  writeFileSync(join(x.h.t.root, "Car.md"), note("Car", "Parked by [[household/life/heating]]."));
  expect((await x.core("Mara Lind", ["save", "--note", join(x.h.t.root, "Car.md"), "--area", "life", "--where", "own"])).code).toBe(0);
  const id = await share(x, "Mara Lind", { note: "life/car", to: "shared", name: "Car" });
  const o = await decide(deps(x), id, 1, 0, x.ids["Mara Lind"]!, x.h.t.clock.now());
  if (!o.decided) throw new Error("not decided");
  await withMachine(x, () => follow(deps(x), o.row));
  const jobs = async () => (await x.h.sql`select id from jobs where kind = 'zone'`).length;
  const [heads, done] = [[sh(x.vault("Mara Lind"), "rev-parse", "HEAD"), sh(x.zone("Mara Lind"), "rev-parse", "HEAD")], await jobs()];
  expect(done).toBe(1);
  await withMachine(x, () => follow(deps(x), o.row));
  expect([await jobs(), sh(x.vault("Mara Lind"), "rev-parse", "HEAD"), sh(x.zone("Mara Lind"), "rev-parse", "HEAD")]).toEqual([1, ...heads]);
}, SLOW);

releaseTest("[SZ08][SZ21] a copy of the zone the Hub does not go into is closed to Core's server in a turn: the turn is answered, and no shared note is written there", async () => {
  const x = await house(["Mara Lind"]);
  await heating(x);
  // A setting that runs a program the repository names: the Hub goes into no such copy.
  sh(x.zone("Mara Lind"), "config", "filter.x.clean", "cat");
  await turnWith(x, [{ tool: "save", arguments: { notes: [{ text: note("Rent", "Paid for the flat with the [[household/life/heating]]."), area: "life", where: "shared" }] } }]);
  expect(existsSync(join(x.zone("Mara Lind"), "life/rent.md"))).toBe(false);
  await x.h.stop({ endTurns: true });
}, SLOW);

releaseTest("[SZ14][SZ17][X32] an added copy's unsynced Share, Show changes and Undo run only on that copy", async () => {
  const { testHome } = await import("../test-home.ts");
  const { keyOf, writeJoined } = await import("../machines/joined.ts");
  const { keyHash } = await import("../machines/machines.ts");
  const { syncedCopies } = await import("../sync/copies.ts");
  const { cpSync } = await import("node:fs");
  const { lookAt } = await import("../chat/questions.ts");
  const x = await house(["Mara Lind"]);
  const b = await testBoard(x.h.t);
  const a = testHome({ machine: "attic", inside: x.h.t.root });
  a.clock = x.h.t.clock;
  writeJoined(a.home, { machine: "attic", main: "127.0.0.1", board: b.port });
  const at = x.h.t.clock.now();
  await x.h.sql`insert into machines (machine, name, kind, state, key_hash, asked_at, joined_at) values ('attic', 'Attic', 'added', 'joined', ${keyHash(keyOf(a.home))}, ${at}, ${at})`;
  cpSync(x.h.t.home.settings, a.home.settings);
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(a.bin, "imprnt"));
  sh(zoneReference(x.h.t.home), "fetch", "-q", x.zone("Mara Lind"), "HEAD:refs/heads/main");
  const fetched = await syncedCopies(a.home, a.programs, a.clock, x.h.sql).fetchAll("attic");
  expect(fetched.failed).toEqual([]);
  cpSync(join(x.h.t.home.people, ".bin"), join(a.home.people, ".bin"), { recursive: true, verbatimSymlinks: true });
  const id = x.ids["Mara Lind"]!;
  const vault = vaultPath(a.home, id);
  const far: House = { ...x, h: { ...x.h, t: a }, vault: () => vault, zone: () => join(vault, ZONE), core: (_who, args) => runCore({ home: a.home, programs: a.programs, bun: process.execPath, clock: a.clock }, id, [...args, "--vault", vault]) };
  await x.h.sql`update chats set machine = 'attic' where person = ${id}`;
  expect((await save(far, "Mara Lind", ["Bicycle", "Frame number BIKE-42, owned by [[household/people/mara-lind]].", "own"])).code).toBe(0);
  const own = join(vault, "wiki/life/bicycle.md");
  const shared = join(vault, ZONE, "life/bicycle.md");
  const mainHead = sh(x.vault("Mara Lind"), "rev-parse", "HEAD");
  const q = await share(far, "Mara Lind", { note: "life/bicycle", name: "Bicycle" });
  await press(x, q, "Mara Lind");
  expect(existsSync(own)).toBe(true);
  expect((await x.h.sql`select done_at from questions where id = ${q}`)[0].done_at).toBeNull();
  await withMachine(far, () => resumeZoneWork(deps(far)));
  expect(existsSync(shared)).toBe(true);
  expect(existsSync(own)).toBe(false);
  const undo = (await x.h.sql`select * from questions where kind = 'zone-undo' order by id desc limit 1`)[0];
  expect(undo.subject.machine).toBe("attic");
  await withMachine(x, () => lookAt(deps(x), undo));
  expect((await x.h.sql`select subject from questions where id = ${undo.id}`)[0].subject.lookRequested).toBe(true);
  await withMachine(far, () => resumeZoneWork(deps(far)));
  expect((await x.h.sql`select subject from questions where id = ${undo.id}`)[0].subject.lookRequested).toBeUndefined();
  expect((await posts(x, "Mara Lind")).join("\n")).not.toContain("could not read");
  await press(x, Number(undo.id), "Mara Lind");
  expect(existsSync(shared)).toBe(true);
  // Pressed, and not yet done on its copy: the line says Undoing, never Undone (AP15).
  const { questionView } = await import("../chat/questions.ts");
  const row = async () => (await x.h.sql`select q.*, p.name as by_name from questions q left join people p on p.id = q.by_person where q.id = ${undo.id}`)[0];
  const pressed = await row();
  expect(questionView(pressed, "UTC").lead).toBe("Undoing...");
  await withMachine(far, () => resumeZoneWork(deps(far)));
  expect(existsSync(shared)).toBe(false);
  expect(existsSync(own)).toBe(true);
  // Done: its line is edited again, now saying Undone (AP15).
  const done = await row();
  expect(Number(done.version)).toBeGreaterThan(Number(pressed.version));
  expect(questionView(done, "UTC").lead).toBe("Undone");
  expect(sh(x.vault("Mara Lind"), "rev-parse", "HEAD")).toBe(mainHead);
}, SLOW);

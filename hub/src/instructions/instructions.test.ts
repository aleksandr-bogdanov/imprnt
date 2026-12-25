import { sessionTurns } from "../engines/test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { readSettings } from "../settings/settings.ts";
import { doneAll } from "../test-home.ts";
import { skillsFolder } from "./instructions.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 120_000;

const HEADING = "Core's rules and the Vault Brief come first: where an instruction clashes with them, Core's rules win.";

/** What each engine read, including the app-server and ACP session prompts. */
const prompts = (h: ChatHome) => h.t.engines.calls().flatMap((c) => c.session ? sessionTurns(h.t.engines.dir, c.pid) : [c.engine === "opencode" ? c.args.at(-1)! : c.stdin]);

/** Every person's instructions, as their pages in Settings show them, read as one page. */
async function instructionPages(b: TestBoard, h: ChatHome) {
  const people = await h.sql`select id from people order by id` as { id: number }[];
  const pages = await Promise.all(people.map((p) => b.get(`/settings/people/${p.id}`)));
  return { html: pages.map((p) => p.html).join("\n"), text: pages.map((p) => p.text).join("\n") };
}

/** A press on the Board's instruction list, from the page as it is now. */
async function press(b: TestBoard, h: ChatHome, path: string, form: Record<string, string>) {
  return await b.post(path, { ...form, version: readSettings(h.t.home.settings).version });
}

/** A message in a chat and its answer, the turn awaited. */
async function say(h: ChatHome, place: string, text: string) {
  const before = prompts(h).length;
  h.discord.say(place, "111", text);
  for (let i = 0; i < 300 && prompts(h).length === before; i++) await h.run(1);
  await h.run(2);
  return prompts(h).at(-1)!;
}

test("[PL08][PL01] a new household's instruction list has nothing on; a person makes a persona, standing instructions and voice delivery on the Board, and each starts off", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { discord: "111" });
  const b = await testBoard(h.t);
  const page = await instructionPages(b, h);
  expect(page.text).toContain(line("instructionsNone"));
  const [mara] = await h.sql`select id from people where name = 'Mara Lind'`;
  // People leads to the person's page, where their instructions are.
  expect((await b.get("/settings/people")).html).toContain(`href="/settings/people/${mara.id}"`);
  for (const [name, kind] of [["Wren", "persona"], ["Writing rules", "instructions"], ["Slow voice", "voice"]]) {
    const r = await press(b, h, "/instructions/save", { person: String(mara.id), name: name!, kind: kind!, text: `Text of ${name}.` });
    expect(r.text).toContain(`Saved ${name}`);
  }
  const shown = (await instructionPages(b, h)).text;
  for (const name of ["Wren", "Writing rules", "Slow voice"]) expect(shown).toContain(`${name}: off`);
  expect(shown).toContain("Wren: off (persona)");
  expect(shown).toContain("Writing rules: off (standing instructions)");
  expect(shown).toContain("Slow voice: off (voice delivery)");
  // Kept in the settings file, the person's own, by their id; another kind is no instruction.
  const kept = JSON.parse(readFileSync(h.t.home.settings, "utf8")).people[String(mara.id)].instructions;
  expect(kept.map((p: { name: string; kind: string; on?: boolean }) => [p.name, p.kind, p.on ?? false])).toEqual([["Wren", "persona", false], ["Writing rules", "instructions", false], ["Slow voice", "voice", false]]);
  const mail = await press(b, h, "/instructions/save", { person: String(mara.id), name: "Mail", kind: "mail", text: "Send mail." });
  expect(mail.text).toContain("Not saved:");
  expect(JSON.parse(readFileSync(h.t.home.settings, "utf8")).people[String(mara.id)].instructions).toHaveLength(3);
  // Another setting saved later keeps the instructions: the settings file's one writer writes them back.
  expect((await b.post("/settings", { checkEvery: "30", version: readSettings(h.t.home.settings).version })).text).toContain(line("settingsSaved"));
  expect(JSON.parse(readFileSync(h.t.home.settings, "utf8")).people[String(mara.id)].instructions).toHaveLength(3);
}, SLOW);

test("[PL06][PL09][PL24] a persona on for all of a person's chats reaches each one's fresh session under the heading that Core's rules win; another person's chat never; one chat's own switch wins", async () => {
  const h = await chatHome();
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  const { discord: sams } = await h.person("Sam Okafor", { discord: "222" });
  const garden = await h.chat(mara, "discord", "garden");
  h.script({ steps: [{ text: "Fine." }] });
  await h.start();
  const b = await testBoard(h.t);
  await press(b, h, "/instructions/save", { person: String(mara), name: "Wren", kind: "persona", text: "You are Wren, sharp and short." });
  expect((await press(b, h, "/instructions/switch", { person: String(mara), name: "Wren", chat: "", to: "on" })).text).toContain("Wren is on.");
  expect((await instructionPages(b, h)).text).toContain(line("instructionOnAll", { name: "Wren", person: "Mara Lind" }));
  const first = await say(h, general!.place, "hello");
  expect(first).toContain(HEADING);
  expect(first).toContain("[persona: Wren]\nYou are Wren, sharp and short.");
  // After the Hub's own line of the setup, before the chat's history and the message.
  expect(first.indexOf(HEADING)).toBeLessThan(first.indexOf(line("agentNew", { sender: "Mara Lind" })));
  // A turn that goes on with the conversation is not handed it again: the engine has it.
  expect(await say(h, general!.place, "and again")).not.toContain("You are Wren");
  // Sam's chat never reads Mara's instruction.
  h.discord.say(sams!.place, "222", "hi");
  for (let i = 0; i < 300 && !prompts(h).some((p) => p.includes("from Sam Okafor")); i++) await h.run(1);
  expect(prompts(h).find((p) => p.includes("from Sam Okafor"))).not.toContain("Wren");
  // Off in the garden chat alone: its switch wins over the person's.
  const off = await press(b, h, "/instructions/switch", { person: String(mara), name: "Wren", chat: String(garden.id), to: "off" });
  expect(off.text).toContain("Wren is off.");
  expect((await instructionPages(b, h)).text).toContain(`Wren: on in ${general!.name}`);
  const inGarden = await say(h, garden.place, "hello garden");
  expect(inGarden).not.toContain("You are Wren");
  expect(inGarden).not.toContain(HEADING);
  // On in Sam's one chat, by that chat's own switch, is not on for all of Sam's chats: a chat Sam makes later has it off.
  const sam = (await h.sql`select id from people where name = 'Sam Okafor'`)[0].id;
  await press(b, h, "/instructions/save", { person: String(sam), name: "Pip", kind: "persona", text: "You are Pip." });
  await press(b, h, "/instructions/switch", { person: String(sam), name: "Pip", chat: String(sams!.id), to: "on" });
  expect((await instructionPages(b, h)).text).toContain(`Pip: on in ${sams!.name}`);
  await press(b, h, "/instructions/switch", { person: String(sam), name: "Pip", chat: "", to: "on" });
  expect((await instructionPages(b, h)).text).toContain(line("instructionOnAll", { name: "Pip", person: "Sam Okafor" }));
  await h.stop();
}, SLOW);

test("[PL06][PL09] an instruction switched on for one chat only reaches that chat's fresh session, on Codex and on OpenCode too, and none of the person's other chats", async () => {
  const presets = [
    { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" },
    { engine: "opencode", model: "qwen/qwen3-coder:free", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" },
  ] as const;
  for (const preset of presets) {
    const h = await chatHome({ preset: { ...preset } });
    const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
    const garden = await h.chat(mara, "discord", "garden");
    h.script({ steps: [{ text: "Fine." }] });
    await h.start();
    const b = await testBoard(h.t);
    await press(b, h, "/instructions/save", { person: String(mara), name: "Rules", kind: "instructions", text: "Answer in one sentence." });
    await press(b, h, "/instructions/switch", { person: String(mara), name: "Rules", chat: String(garden.id), to: "on" });
    expect((await instructionPages(b, h)).text).toContain("Rules: on in garden");
    expect(await say(h, garden.place, "hello")).toContain("[standing instructions: Rules]\nAnswer in one sentence.");
    expect(await say(h, general!.place, "hello")).not.toContain("Answer in one sentence.");
    await h.stop();
  }
}, SLOW);

test("[PL22][X18] switching an instruction off while a chat runs names that chat as still on the old instructions, one chat with a singular verb and several with a plural one; once it starts a fresh session it is no longer named and no longer follows it", async () => {
  const h = await chatHome();
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ text: "Fine." }] });
  await h.start();
  const b = await testBoard(h.t);
  await press(b, h, "/instructions/save", { person: String(mara), name: "Wren", kind: "persona", text: "You are Wren." });
  await press(b, h, "/instructions/switch", { person: String(mara), name: "Wren", chat: "", to: "on" });
  expect(await say(h, general!.place, "hello")).toContain("You are Wren.");
  expect((await instructionPages(b, h)).text).not.toContain("with the old instructions");
  const off = await press(b, h, "/instructions/switch", { person: String(mara), name: "Wren", chat: "", to: "off" });
  expect(off.text).toContain(line("instructionChangedOne", { name: "Wren", state: "off", chats: general!.name }));
  expect((await instructionPages(b, h)).text).toContain(line("instructionsOldOne", { chats: general!.name }));
  // The chat goes on in its conversation: still named.
  await say(h, general!.place, "more");
  expect((await instructionPages(b, h)).text).toContain(line("instructionsOldOne", { chats: general!.name }));
  // A compact leaves the chat to start a fresh session at its next message: it reads no instruction, and is no longer named.
  await h.sql`update chats set session = null, session_preset = null where id = ${general!.id}`;
  const fresh = await say(h, general!.place, "after the compact");
  expect(fresh).not.toContain("You are Wren.");
  expect((await instructionPages(b, h)).text).not.toContain("with the old instructions");
  // A chat that never started a conversation is never named.
  const garden = await h.chat(mara, "discord", "garden");
  await press(b, h, "/instructions/switch", { person: String(mara), name: "Wren", chat: "", to: "on" });
  const listed = (await instructionPages(b, h)).text;
  expect(listed).toContain(line("instructionsOldOne", { chats: general!.name }));
  expect(listed).not.toContain("garden still run");
  // Two chats on old instructions are named together, with a plural verb.
  await say(h, garden.place, "hello garden");
  await press(b, h, "/instructions/save", { person: String(mara), name: "Wren", kind: "persona", text: "You are Wren, briefly." });
  expect((await instructionPages(b, h)).text).toContain(line("instructionsOld", { chats: `${general!.name} and garden` }));
  const both = await press(b, h, "/instructions/switch", { person: String(mara), name: "Wren", chat: String(garden.id), to: "off" });
  expect(both.text).toContain(line("instructionChanged", { name: "Wren", state: "off", chats: `${general!.name} and garden` }));
  await h.stop();
}, SLOW);

test("[PL25] a person's skills, each a folder with a SKILL.md, are one line each in a fresh session's start text, with its name, what it is for and where its SKILL.md is", async () => {
  const h = await chatHome({ preset: { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" } });
  const { id: mara, discord: general } = await h.person("Mara Lind", { discord: "111" });
  const { discord: sams } = await h.person("Sam Okafor", { discord: "222" });
  const dir = join(skillsFolder(h.t.home, mara), "bookkeeping");
  mkdirSync(dir, { recursive: true });
  // What it is for, as a YAML block with a blank line in it, read whole.
  writeFileSync(join(dir, "SKILL.md"), "---\nname: bookkeeping\ndescription: |\n\n  Books the household's receipts\n\n  into the ledger.\nlicense: none\n---\n\n# Bookkeeping\n\nSteps.\n");
  // A folder with no SKILL.md is no skill.
  mkdirSync(join(skillsFolder(h.t.home, mara), "notes"), { recursive: true });
  h.script({ steps: [{ text: "Fine." }] });
  await h.start();
  const got = await say(h, general!.place, "book this receipt");
  const lines = got.split("\n").filter((l) => l.startsWith("- bookkeeping"));
  expect(lines).toEqual([`- bookkeeping: Books the household's receipts into the ledger. (${join(dir, "SKILL.md")})`]);
  expect(got).not.toContain("- notes");
  h.discord.say(sams!.place, "222", "hi");
  for (let i = 0; i < 300 && !prompts(h).some((p) => p.includes("from Sam Okafor")); i++) await h.run(1);
  expect(prompts(h).find((p) => p.includes("from Sam Okafor"))).not.toContain("bookkeeping");
  await h.stop();
}, SLOW);

test("[PL07][PL25] an instruction switched on and a skill added on the main machine reach the added machine by themselves: a chat of the person's there starts with both", async () => {
  const { twoMachines } = await import("../machines/test-machines.ts");
  const x = await twoMachines();
  await x.joined();
  // A skill only the added machine has goes: the main machine's folder, empty from the start, is the one every machine holds.
  const stray = join(skillsFolder(x.a.home, x.mara.id), "stray", "SKILL.md");
  mkdirSync(dirname(stray), { recursive: true });
  writeFileSync(stray, "---\nname: stray\n---\n");
  expect(await x.until(() => !existsSync(stray), 60)).toBe(true);
  const mara = x.mara.id;
  const dir = join(skillsFolder(x.h.t.home, mara), "beer");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: beer\ndescription: Rates beers.\n---\n");
  writeFileSync(join(dir, "scripts", "rate.sh"), "echo rated\n");
  // A script the skill runs keeps running there.
  chmodSync(join(dir, "scripts", "rate.sh"), 0o755);
  await x.board.post("/instructions/save", { person: String(mara), name: "Wren", kind: "persona", text: "You are Wren.", version: readSettings(x.h.t.home.settings).version });
  await x.board.post("/instructions/switch", { person: String(mara), name: "Wren", chat: "", to: "on", version: readSettings(x.h.t.home.settings).version });
  // Nobody copies anything: the attic's settings and its skills folder catch up on their own.
  const atticSkill = join(skillsFolder(x.a.home, mara), "beer", "SKILL.md");
  expect(await x.until(() => (readSettings(x.a.home.settings).agents.people[String(mara)]?.instructions ?? []).some((p) => p.on) && existsSync(join(skillsFolder(x.a.home, mara), "beer", "scripts", "rate.sh")), 60)).toBe(true);
  expect(readFileSync(join(skillsFolder(x.a.home, mara), "beer", "scripts", "rate.sh"), "utf8")).toBe("echo rated\n");
  expect(statSync(join(skillsFolder(x.a.home, mara), "beer", "scripts", "rate.sh")).mode & 0o100).toBe(0o100);
  // Only whether it runs changes: that reaches the attic too. The store keeps one folder per person, never a history.
  chmodSync(join(dir, "scripts", "rate.sh"), 0o644);
  expect(await x.until(() => (statSync(join(skillsFolder(x.a.home, mara), "beer", "scripts", "rate.sh")).mode & 0o100) === 0, 60)).toBe(true);
  expect((await x.h.sql`select person from skill_folders`).map((r: { person: number }) => Number(r.person)).filter((p: number) => p === mara)).toEqual([mara]);
  const c = await x.h.chat(mara, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${c.id}`;
  x.a.engines.script({ steps: [{ text: "Fine." }] });
  const m = x.h.discord.say(c.place, "111", "hello from the loft");
  expect(await x.until(async () => (await x.h.message(m.id))?.answered_at != null)).toBe(true);
  const got = x.a.engines.calls().map((k) => k.stdin).find((p) => p.includes("hello from the loft"))!;
  expect(got).toContain("[persona: Wren]\nYou are Wren.");
  // The skill's line names its file on the machine the chat runs on.
  expect(got).toContain(`- beer: Rates beers. (${atticSkill})`);
  // A skill removed on the main machine goes from the attic too.
  rmSync(join(skillsFolder(x.h.t.home, mara), "beer"), { recursive: true });
  expect(await x.until(() => !existsSync(atticSkill), 60)).toBe(true);
}, 240_000);

test("[X25][PL09] instruction saves enforce an aggregate 80000 character budget and hand edits disable only that person's instructions", async () => {
  const h = await chatHome();
  const mara = await h.person("Mara Lind", { discord: "111" });
  const sam = await h.person("Sam Reed", { discord: "222" });
  const b = await testBoard(h.t);
  for (const [name, text] of [["First", "a".repeat(40000)], ["Second", "b".repeat(40000)]]) {
    expect((await press(b, h, "/instructions/save", { person: String(mara.id), name: name!, kind: "instructions", text: text! })).text).toContain(`Saved ${name}`);
  }
  const before = readFileSync(h.t.home.settings, "utf8");
  const refused = await press(b, h, "/instructions/save", { person: String(mara.id), name: "Third", kind: "persona", text: "seven!!" });
  expect(refused.text).toContain("are 7 characters over the 80000 character limit");
  expect(readFileSync(h.t.home.settings, "utf8")).toBe(before);
  const raw = JSON.parse(before);
  raw.people[String(mara.id)].instructions.push({ name: "Third", kind: "voice", text: "seven!!", on: true });
  raw.people[String(mara.id)].instructions[0].on = true;
  raw.people[String(sam.id)] = { instructions: [{ name: "Short", kind: "instructions", text: "Sam's short rule.", on: true }] };
  writeFileSync(h.t.home.settings, JSON.stringify(raw));
  const page = (await instructionPages(b, h)).text;
  expect(page.includes("Mara Lind's instructions are off because they are 7 characters over the 80000 character limit")).toBe(true);
  h.script({ steps: [{ text: "Ready." }] });
  await h.start();
  const own = await say(h, mara.discord!.place, "Hello");
  expect(own.includes("seven!!")).toBe(false);
  expect(own.includes("a".repeat(100))).toBe(false);
  h.discord.say(sam.discord!.place, "222", "Hello");
  await h.run(4);
  expect(prompts(h).at(-1)).toContain("Sam's short rule.");
}, SLOW);

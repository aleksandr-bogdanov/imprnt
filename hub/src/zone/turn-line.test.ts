import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { addOnePerson } from "../chat/people.ts";
import { chatHome, runUntil, type ChatHome } from "../chat/test-chats.ts";
import { connect } from "../store/postgres.ts";
import { ADMIN_LOGIN, machineLogin, vaultPath } from "../home.ts";
import { sh } from "../sync/test-sync.ts";
import { doneAll } from "../test-home.ts";
import { runCore } from "./core.ts";
import { WAITING } from "./receipts.ts";
import { changesBox } from "./changes.ts";
import { checkAndHold, checkBefore, settleWrites, settleLeft, problemWords } from "./turn-line.ts";
import { openRecord, recordLeft, orphans } from "../chat/cutoff.ts";
import { startJob, endJob } from "../chat/jobs.ts";
import { recorder } from "../engines/record.ts";
import { OPUS } from "../chat/test-chats.ts";
import { presetId } from "../engines/presets.ts";

import { keepQuestions } from "../chat/questions.ts";
import { postChat } from "../chat/posts.ts";
import { tellReceipts } from "./share.ts";
import { talkOf } from "../chat/harvest.ts";
import { historyTranscript } from "../backup/history.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 240_000;
const REPO = resolve(import.meta.dir, "..", "..", "..");

/** A person added as the Board's Add a person adds them, with their vault and their copy of the zone, and Core on the machine. */
async function mara(): Promise<{ h: ChatHome; id: number; vault: string; core: (args: string[]) => ReturnType<typeof runCore> }> {
  const h = await chatHome();
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  writeFileSync(h.t.home.settings, JSON.stringify({ ...JSON.parse(readFileSync(h.t.home.settings, "utf8")), timeZone: "UTC" }));
  h.discord.person("111", "Mara Lind");
  const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const r = await addOnePerson({ home: h.t.home, programs: h.t.programs, clock: h.t.clock, machine: h.t.machine, hub: { bun: process.execPath } }, one, `discord 111 ${h.discord.guild.id}`).finally(() => one.close());
  if (!("added" in r)) throw new Error(r.refused.join(" "));
  const id = Number((await h.sql`select id from people where name = 'Mara Lind'`)[0].id);
  const vault = vaultPath(h.t.home, id);
  return { h, id, vault, core: (args) => runCore({ home: h.t.home, programs: h.t.programs, bun: process.execPath, clock: h.t.clock }, id, [...args, "--vault", vault]) };
}

const note = (title: string, body: string, extra = "") => `---\ntype: note\nsummary: ${title}, a note.\ntags: [home]\n${extra}---\n\n# ${title}\n\n${body}\n`;
const lines = async (h: ChatHome) => await h.sql`select id, shows, buttons, state, subject, platform_id from questions where kind = 'zone-undo' order by id` as { id: number; shows: string; buttons: { label: string; role: string }[]; state: string; subject: { commits: string[]; quoted?: string }; platform_id: string | null }[];
const posts = async (h: ChatHome) => (await h.sql`select text from posts order by id`).map((r: { text: string }) => r.text);
const saveFile = async (m: Awaited<ReturnType<typeof mara>>, name: string, text: string, ...args: string[]) => {
  writeFileSync(join(m.h.t.root, name), text);
  const r = await m.core(["save", "--note", join(m.h.t.root, name), ...args]);
  if (r.code !== 0) throw new Error(r.out + r.err);
};
/**
 * A note whose lines carry who said them and when, as earlier changed facts leave them: Core saves it without those
 * marks, which the model never writes (SZ37), and the vault's next commit puts them back at the note's path.
 */
const saveHeldFile = async (m: Awaited<ReturnType<typeof mara>>, name: string, path: string, text: string, ...args: string[]) => {
  await saveFile(m, name, text.replace(/ \(said [^()]* by [^()]*\)/g, ""), ...args);
  writeFileSync(join(m.vault, path), text);
  sh(m.vault, "commit", "-q", "-am", "Earlier changed facts");
};

for (const finding of ["M2", "L4"]) releaseTest(`[IG39][IG43] Undo uses the machine's Core and includes the final vault check (night ${finding})`, async () => {
  const { h, vault } = await mara();
  await turn(h, [{ call: { server: "imprnt", tool: "save", arguments: { notes: [{ text: note("Bike lock", "For [[household/people/mara-lind]].\n\nCode: 4711"), area: "life", where: "own" }] } } }]);
  const [q] = await lines(h);
  expect(readFileSync(join(vault, ".imprnt/index.md"), "utf8")).toContain("Bike lock");
  if (finding === "L4") {
    await pressShown(h, q!.id, "Undo", async () => !existsSync(join(vault, "wiki/life/bike-lock.md")));
    expect(readFileSync(join(vault, ".imprnt/index.md"), "utf8")).not.toContain("Bike lock");
  } else {
    await open(h, q!.id);
    // The test process has no Core, while the machine does. No ambient PATH/HOME workaround.
    for (let i = 0; i < 200 && !(await lines(h))[0]!.platform_id; i++) await h.run(1);
    const shown = (await lines(h))[0]!;
    const button = h.discord.buttons(shown.platform_id!).find((b) => b.label === "Undo")!;
    const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
    Object.assign(process.env, { PATH: "/usr/bin:/bin", HOME: h.t.fakeHome });
    try { await h.discord.press(shown.platform_id!, "111", button.id); await h.run(4); }
    finally { Object.assign(process.env, saved); }
    expect(existsSync(join(vault, "wiki/life/bike-lock.md"))).toBe(false);
  }
  await h.stop({ endTurns: true });
}, SLOW);

/**
 * A person presses a button of the line as Discord shows it, under the chats' own handling of a press, with the
 * machine's own PATH and HOME, which find its Core; runs until `done`.
 */
async function pressShown(h: ChatHome, question: number, label: string, done: () => Promise<boolean>) {
  // A save's Undo stands under its shown changes.
  if (label === "Undo" && !(await lines(h)).find((q) => q.id === question)!.buttons.some((b) => b.label === label)) await open(h, question);
  let row = (await lines(h)).find((q) => q.id === question)!;
  for (let i = 0; i < 200 && !row.platform_id; i++) { await h.run(1); row = (await lines(h)).find((q) => q.id === question)!; }
  const button = h.discord.buttons(row.platform_id!).find((b) => b.label === label)!;
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  Object.assign(process.env, { PATH: h.t.bin, HOME: h.t.fakeHome });
  try {
    expect((await h.discord.press(row.platform_id!, "111", button.id)).answered).toBe(true);
    for (let i = 0; i < 400 && !(await done()); i++) { await h.run(1); await Bun.sleep(25); }
  } finally { Object.assign(process.env, saved); }
}

/** Show changes, pressed on a save's line: the box its message then has. */
async function open(h: ChatHome, id: number): Promise<string> {
  const now = async () => (await lines(h)).find((l) => l.id === id)!;
  await pressShown(h, id, line("buttonShowChanges"), async () => h.discord.buttons((await now()).platform_id!).some((b) => b.label === line("buttonHideChanges")));
  return (await now()).subject.quoted ?? "";
}

/** One turn of Mara's General whose engine runs these steps, awaited until its line, if any, is stored. */
async function turn(h: ChatHome, steps: unknown[]) {
  h.t.engines.script({ steps: [{ call: { server: "imprnt", tool: "rules", arguments: {} } }, ...steps, { text: "Done." }] } as never);
  if (!h.chats) await h.start();
  const [g] = await h.sql`select place from chats where general`;
  const m = h.discord.say(g.place, "111", "do it");
  expect((await runUntil(h, m.id, (r) => r.delivered_at != null, 300))?.answer).toBe("Done.");
  for (let i = 0; i < 400 && (await h.sql`select 1 from jobs where kind = 'turn' and stopped_at is null`).length; i++) await Bun.sleep(25);
}

releaseTest("[AP15][SZ17][X32][HV07][BK03] a pressed Undo's line says Undoing, then Undone, by whom and when, never Approved; an Undo that could not run says Undo failed with why, and never that something changed", async () => {
  const m = await mara();
  const { h, vault } = m;
  const [g] = await h.sql`select place from chats where general`;
  const shown = (start: string) => h.discord.posts(g.place).find((p) => p.includes(start)) ?? "";
  await turn(h, [{ call: { server: "imprnt", tool: "save", arguments: { notes: [{ text: note("Bike lock", "For [[household/people/mara-lind]].\n\nCode: 4711"), area: "life", where: "own" }] } } }]);
  const [bike] = await lines(h);
  await pressShown(h, bike!.id, "Undo", async () => !existsSync(join(vault, "wiki/life/bike-lock.md")));
  for (let i = 0; i < 200 && !shown("New note: **Bike lock**").includes("Undone"); i++) await h.run(1);
  expect(shown("New note: **Bike lock**")).toMatch(/^\*\*Undone\*\* by Mara Lind, 2026-\d\d-\d\d \d\d:\d\d\.\nNew note: \*\*Bike lock\*\*$/);
  // Core cannot run when the next Undo is pressed: nothing is undone, and the line says so with why.
  await turn(h, [{ call: { server: "imprnt", tool: "save", arguments: { notes: [{ text: note("Rent", "For [[household/people/mara-lind]].\n\n- Amount: 900 euro"), area: "life", where: "own" }] } } }]);
  const rent = (await lines(h)).at(-1)!;
  await open(h, rent.id);
  rmSync(join(h.t.bin, "imprnt"));
  writeFileSync(join(h.t.bin, "imprnt"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await pressShown(h, rent.id, "Undo", async () => (await lines(h)).at(-1)!.state === "failed");
  const rentLine = line("writeNew", { note: "**Rent**" });
  for (let i = 0; i < 200 && !shown(rentLine).includes("Undo failed"); i++) await h.run(1);
  expect(existsSync(join(vault, "wiki/life/rent.md"))).toBe(true);
  expect(shown(rentLine)).toBe(`${line("questionFailed", { reason: `**Undo failed:** ${line("undoWhyFailed")}` })}\n${rentLine}`);
  expect(h.discord.posts(g.place).join("\n")).not.toMatch(lineLike("questionChanged"));
  const [chat] = await h.sql`select id, harvested_to from chats where place = ${g.place}`;
  const failure = line("questionFailed", { reason: line("undoWhyFailed") });
  const harvested = (await talkOf(h.sql, chat)).find(t => t.source && "question" in t.source && t.source.question === Number(rent.id));
  expect(harvested?.text).toContain(failure);
  expect(harvested?.decision?.state).toBe("failed");
  const archived = (await historyTranscript(h.sql)).find(t => t.text.includes(rentLine));
  expect(archived?.text).toContain(failure);
  await h.stop({ endTurns: true });
}, SLOW);

releaseTest("[X32] a turn that saved gets one line from code naming each note new or changed; Show changes opens each fact in the same message, the old value struck beside the new, with Hide, which folds it back, and Undo, which takes the turn back", async () => {
  const m = await mara();
  const { h, id, vault } = m;
  await saveHeldFile(m, "med.md", "wiki/things/ramipril.md", `---\ntype: thing\nkind: med\nsummary: A daily medicine.\ntags: [medicine]\nowner: "[[household/people/mara-lind]]"\nstatus: 50 mg daily\n---\n\n# Ramipril\n\nFor [[household/people/mara-lind]].\n\n- Dose: 50 mg daily (said 2026-10-01 by Dr Rossi)\n`, "--where", "own");
  await turn(h, [{ call: { server: "imprnt", tool: "save", arguments: { notes: [
    { id: "things/ramipril", facts: [{ replaces: "Dose: 50 mg daily", line: "Dose: 75 mg daily", field: "status", value: "75 mg daily" }] },
    { text: note("Rent", "For [[household/people/mara-lind]].\n\n- Amount: 900 euro"), area: "life", where: "own" },
  ] } } }]);
  const [l] = await lines(h);
  // The model wrote none of it: the line is the Hub's, from what Core says the turn's commits changed.
  expect(l!.shows).toBe("New note: **Rent**\nSaved to **Ramipril**");
  expect(l!.buttons.map((b) => b.label)).toEqual([line("buttonShowChanges")]);
  const before = (await posts(h)).length;
  const shown = await open(h, l!.id);
  expect(shown).toContain("__**Rent**__");
  expect(shown).toContain("**Added:** Amount: 900 euro");
  expect(shown).toContain("**Changed:** Dose: ~~50 mg daily~~ **75 mg daily**");
  const posted = (await lines(h))[0]!.platform_id!;
  const message = () => h.discord.messages.find((x) => x.id === posted)!;
  expect((message() as unknown as { embeds: { description: string }[] }).embeds).toEqual([{ description: shown }]);
  expect(h.discord.buttons(posted).map((b) => b.label)).toEqual([line("buttonHideChanges"), line("buttonUndo")]);
  await pressShown(h, l!.id, line("buttonHideChanges"), async () => h.discord.buttons(posted).length === 1);
  expect((message() as unknown as { embeds: unknown[] }).embeds).toEqual([]);
  await open(h, l!.id);
  // Nothing was posted for it, and it decided nothing: Undo takes back every commit of the turn.
  expect((await posts(h)).length).toBe(before);
  expect((await lines(h))[0]!.state).toBe("open");
  await pressShown(h, l!.id, "Undo", async () => !existsSync(join(vault, "wiki", "life", "rent.md")));
  expect(existsSync(join(vault, "wiki", "life", "rent.md"))).toBe(false);
  expect(readFileSync(join(vault, "wiki", "things", "ramipril.md"), "utf8")).not.toContain("75 mg");
  void id;
  await h.stop({ endTurns: true });
}, SLOW);

releaseTest("[X32][VC08] what a turn wrote around Core's tools, in the vault and in its copy of the zone, is committed when the turn ends and named in its one line with every problem Vault Check found after the turn and not before; Undo takes it too", async () => {
  const m = await mara();
  const { h, vault } = m;
  await saveFile(m, "boiler.md", note("Boiler", "For [[household/people/mara-lind]].\n\nServiced every spring by the plumber from the corner shop, who brings the spare valve."), "--area", "life", "--where", "own");
  // A problem the vault had before the turn is not told again.
  writeFileSync(join(vault, "wiki", "life", "old.md"), note("Old", "Links [[people/nobody-old]]."));
  const gate = join(h.t.root, "gate.json");
  const before = sh(vault, "rev-parse", "HEAD").trim();
  // While the turn runs, something writes around Core's tools: a note cut down with a broken link, a new
  // note, one with git's marks of competing versions, and a shared note in the zone's copy.
  const wrote = (async () => {
    for (let i = 0; i < 600 && !(await h.sql`select 1 from messages where kind = 'person' and acked_at is not null`).length; i++) await Bun.sleep(20);
    writeFileSync(join(vault, "wiki", "life", "boiler.md"), note("Boiler", "For [[household/people/mara-lind]].\n\nServiced every spring. See [[people/nobody-new]]."));
    writeFileSync(join(vault, "wiki", "life", "passport.md"), note("Passport", "Of [[household/people/mara-lind]]."));
    writeFileSync(join(vault, "wiki", "life", "plan.md"), note("Plan", "Of [[household/people/mara-lind]].\n\n<<<<<<< ours\nGo by train.\n=======\nGo by car.\n>>>>>>> theirs"));
    mkdirSync(join(vault, "wiki", "household", "life"), { recursive: true });
    writeFileSync(join(vault, "wiki", "household", "life", "shed.md"), note("Shed", "Of [[household/people/mara-lind]]."));
    writeFileSync(gate, "[]");
  })();
  await turn(h, [{ wait: gate }]);
  await wrote;
  expect(sh(vault, "rev-parse", "HEAD").trim()).not.toBe(before);
  expect(sh(vault, "status", "--porcelain", "--", "wiki").split("\n").filter((l) => l && !l.endsWith("/"))).toEqual([]);
  expect(sh(join(vault, "wiki", "household"), "status", "--porcelain")).toBe("");
  const [l] = await lines(h);
  expect(l!.shows).toBe("Saved to **Boiler**\nNew note: **Passport**\nNew note: **Plan**\nNew note: **Shed** · 👥 shared\n"
    + `New problems: Boiler ${line("problemClash", { a: "links to nobody-new, which does not exist; Plan" })}`);
  // What was cut from a note is struck through, not left out.
  expect(await open(h, l!.id)).toMatch(/~~[^~]*who brings the spare valve\.~~/);
  await pressShown(h, l!.id, "Undo", async () => !existsSync(join(vault, "wiki", "household", "life", "shed.md")));
  expect(readFileSync(join(vault, "wiki", "life", "boiler.md"), "utf8")).toContain("who brings the spare valve");
  expect(existsSync(join(vault, "wiki", "household", "life", "shed.md"))).toBe(false);
  await h.stop({ endTurns: true });
}, SLOW);

releaseTest("[X32] what was written around Core's tools before a turn is no write of that turn: a turn that wrote nothing gets no line, and the edit is in a commit of its own that no Undo holds", async () => {
  const m = await mara();
  const { h, vault } = m;
  await saveFile(m, "car.md", note("Car", "For [[household/people/mara-lind]].\n\n- Tyres: summer"), "--area", "life", "--where", "own");
  writeFileSync(join(vault, "wiki", "life", "car.md"), note("Car", "For [[household/people/mara-lind]].\n\n- Tyres: winter"));
  await turn(h, []);
  expect(await lines(h)).toEqual([]);
  expect(sh(vault, "status", "--porcelain", "--", "wiki").split("\n").filter((l) => l && !l.endsWith("/"))).toEqual([]);
  expect(sh(vault, "log", "-1", "--format=%s", "--", "wiki/life/car.md").trim()).toBe("Written outside the Save tool");
  // A later turn's line does not take it either.
  await turn(h, [{ call: { server: "imprnt", tool: "save", arguments: { notes: [{ text: note("Bike", "For [[household/people/mara-lind]]."), area: "life", where: "own" }] } } }]);
  const [l] = await lines(h);
  expect(l!.shows).toBe(line("writeNew", { note: "**Bike**" }));
  await pressShown(h, l!.id, "Undo", async () => !existsSync(join(vault, "wiki", "life", "bike.md")));
  expect(readFileSync(join(vault, "wiki", "life", "car.md"), "utf8")).toContain("Tyres: winter");
  await h.stop({ endTurns: true });
}, SLOW);

releaseTest("[X32] a fact changed to a wrong value is no problem Vault Check finds: the line names no problem, and only Show changes shows the old value next to the new", async () => {
  const m = await mara();
  const { h } = m;
  await saveHeldFile(m, "car.md", "wiki/life/car.md", note("Car", "For [[household/people/mara-lind]].\n\n- Tyre pressure: 2.2 bar (said 2026-10-01 by Mara Lind)"), "--area", "life", "--where", "own");
  await turn(h, [{ call: { server: "imprnt", tool: "save", arguments: { notes: [{ id: "life/car", facts: [{ replaces: "Tyre pressure: 2.2 bar", line: "Tyre pressure: 22 bar" }] }] } } }]);
  const [l] = await lines(h);
  expect(l!.shows).toBe("Saved to **Car**");
  expect(await open(h, l!.id)).toBe("**Changed:** Tyre pressure: ~~2.2 bar~~ **22 bar**");
  await h.stop({ endTurns: true });
}, SLOW);

releaseTest("[X32] a turn that changed only raw records gets its line and Undo; a line too long for one message goes whole in posts of its own above a short line with the buttons, and Show changes counts what its box has no room for", async () => {
  const m = await mara();
  const { h, vault } = m;
  const gate = join(h.t.root, "gate.json");
  const wrote = (async () => {
    for (let i = 0; i < 600 && !(await h.sql`select 1 from messages where kind = 'person' and acked_at is not null`).length; i++) await Bun.sleep(20);
    mkdirSync(join(vault, "raw", "texts"), { recursive: true });
    writeFileSync(join(vault, "raw", "texts", "letter.md"), "A letter.\n");
    writeFileSync(gate, "[]");
  })();
  await turn(h, [{ wait: gate }]);
  await wrote;
  const [records] = await lines(h);
  expect(records!.shows).toBe(line("writeSavedProblems", { saved: line("writeNoNote"), problems: line("problemUnusedRecord", { a: "letter" }) }));
  expect(records!.buttons.map((b) => b.label)).toEqual([line("buttonShowChanges")]);
  expect(await open(h, records!.id)).toBe(line("changesNone"));
  // Sixty notes, each with a fact: more than one message holds.
  const many = Array.from({ length: 60 }, (_, i) => ({ text: note(`A rather long title of a household note, number ${i}`, `For [[household/people/mara-lind]].\n\n- Reading: ${1000 + i} units`), area: "life", where: "own" }));
  await turn(h, [{ call: { server: "imprnt", tool: "save", arguments: { notes: many } } }]);
  const long = (await lines(h)).at(-1)!;
  expect(long.shows).toBe(line("writeSavedAbove", { notes: "60", problems: "0" }));
  const all = (await posts(h)).join("\n");
  for (let i = 0; i < 60; i++) expect(all).toContain(`A rather long title of a household note, number ${i}**`);
  for (const p of await posts(h)) expect(p.length).toBeLessThanOrEqual(2000);
  const box = await open(h, long.id);
  expect(box.length).toBeLessThanOrEqual(4096);
  expect(box).toContain("number 0**__\n**Added:** For Mara Lind.\n\n**Added:** Reading: 1000 units");
  // Each note brought two changes: those shown and those counted are all of them.
  expect(box).toEndWith(line("changesLeft", { n: 120 - (box.split("**Added:**").length - 1) }));
  await h.stop({ endTurns: true });
}, SLOW);

test("[X32] receipts whose changes Core cannot read now wait for a later try, and then get their whole line, never a shorter one", async () => {
  const m = await mara();
  const { h, vault } = m;
  await saveFile(m, "rent.md", note("Rent", "For [[household/people/mara-lind]]."), "--area", "life", "--where", "own");
  const commit = sh(vault, "rev-parse", "HEAD").trim();
  const [g] = await h.sql`select id from chats where general`;
  mkdirSync(join(h.t.home.root, WAITING), { recursive: true });
  writeFileSync(join(h.t.home.root, WAITING, `${g.id}-1-a.jsonl`), `${JSON.stringify({ commits: [commit] })}\n`);
  const tell = () => tellReceipts({ sql: h.sql, clock: h.t.clock, home: h.t.home, settingsFile: h.t.home.settings, programs: h.t.programs });
  rmSync(join(h.t.bin, "imprnt"));
  await tell();
  expect(await lines(h)).toEqual([]);
  expect(existsSync(join(h.t.home.root, WAITING, `${g.id}-1-a.jsonl`))).toBe(true);
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  await tell();
  expect((await lines(h)).map((q) => q.shows)).toEqual([line("writeNew", { note: "**Rent**" })]);
}, SLOW);

/** An ended turn with the same record and folder the engine driver writes, left for finalisation. */
async function pending(m: Awaited<ReturnType<typeof mara>>, owner = "message") {
  const { h, id } = m;
  const [chat] = await h.sql`select id from chats where general`;
  const d = { ...h.t, sql: h.sql, bun: process.execPath };
  const before = await checkBefore(d, id);
  const job = await startJob(h.sql, { chat: Number(chat.id), kind: "turn", label: "test", machine: h.t.machine, at: h.t.clock.now() }, () => {});
  const record = await openRecord(h.sql, { owner, message: null, chat: Number(chat.id), job: job!, machine: h.t.machine, at: h.t.clock.now(), preset: OPUS, presetId: presetId(OPUS), model: OPUS.model, checked: before });
  const folder = join(h.t.work, `${chat.id}-test-${record}`);
  mkdirSync(folder, { recursive: true });
  await recorder(h.sql, record, async () => "test")!.folder(folder.split("/").at(-1)!);
  await h.sql`update turn_records set ended = 'answered', decided = 'test' where id = ${record}`;
  recordLeft(record);
  return { d, folder, record, chat: Number(chat.id), person: id, job: job! };
}

releaseTest("[IG43][X32] Undo includes the intermediate Vault Check that indexed a turn's writes (review L4)", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  const file = join(vault, "wiki", "life", "bike-lock.md");
  writeFileSync(file, note("Bike lock", "For [[household/people/mara-lind]].\n\nCode: 4711"));
  expect(await checkAndHold(p.d, p.person)).not.toBeNull();
  const checked = sh(vault, "rev-parse", "HEAD").trim();
  expect(readFileSync(join(vault, ".imprnt/index.md"), "utf8")).toContain("Bike lock");
  expect(await settleWrites(p.d, p)).toBe(true);
  expect(sh(vault, "rev-parse", "HEAD").trim()).toBe(checked);
  await tellReceipts({ ...p.d, settingsFile: h.t.home.settings });
  const [q] = await lines(h);
  await endJob(h.sql, p.job, h.t.clock.now());
  await h.start();
  await pressShown(h, q!.id, "Undo", async () => !existsSync(file));
  expect(existsSync(file)).toBe(false);
  expect(readFileSync(join(vault, ".imprnt/index.md"), "utf8")).not.toContain("Bike lock");
  expect(q!.subject.commits).toContain(checked);
}, SLOW);

releaseTest("[IG43][X32] an intermediate check keeps a later overlapping turn's Core save in Undo (review r2 L4)", async () => {
  const m = await mara();
  const { h, vault } = m;
  const chat = await h.chat(m.id, "discord", "Bikes");
  const gate = join(h.t.root, "save-ended.json");
  h.script({ steps: [
    { call: { server: "imprnt", tool: "rules", arguments: {} } },
    { call: { server: "imprnt", tool: "save", arguments: { notes: [{ text: note("Bike lock", "For [[household/people/mara-lind]].\n\nCode: 4711"), area: "life", where: "own" }] } } },
    { wait: gate }, { text: "Saved." },
  ] });
  await h.start();
  // The oldest turn has no writes. The save belongs to the second chat's running turn.
  const a = await pending(m);
  await h.sql`update turn_records set ended = null where id = ${a.record}`;
  const message = h.discord.say(chat.place, "111", "save the bike lock");
  let b: any;
  for (let i = 0; i < 600; i++) {
    await h.run(1, ["turn"]);
    b = (await h.sql`select * from turn_records where chat = ${chat.id} order by id desc limit 1`)[0];
    const receipt = b?.unsettled && join(h.t.work, b.unsettled, "core-receipts.jsonl");
    if (receipt && existsSync(receipt) && readFileSync(receipt, "utf8").includes('"commits":["')) break;
    await Bun.sleep(25);
  }
  const file = join(vault, "wiki/life/bike-lock.md");
  expect(existsSync(file)).toBe(true);
  expect(readFileSync(join(h.t.work, b.unsettled, "core-receipts.jsonl"), "utf8")).toContain('"commits":["');
  expect(sh(vault, "status", "--porcelain", "--", "wiki/life/bike-lock.md")).toBe("");
  expect(readFileSync(join(vault, ".imprnt/index.md"), "utf8")).not.toContain("Bike lock");
  expect(await checkAndHold(a.d, m.id)).not.toBeNull();
  const checked = sh(vault, "rev-parse", "HEAD").trim();
  expect(readFileSync(join(vault, ".imprnt/index.md"), "utf8")).toContain("Bike lock");
  writeFileSync(gate, "[]");
  expect((await runUntil(h, message.id, (r) => r.delivered_at != null, 300))?.answer).toBe("Saved.");
  for (let i = 0; i < 400 && (await h.sql`select unsettled from turn_records where id = ${b.id}`)[0].unsettled; i++) { await h.run(1, ["turn"]); await Bun.sleep(25); }
  expect((await h.sql`select unsettled from turn_records where id = ${b.id}`)[0].unsettled).toBeNull();
  // The final check has nothing left to commit; settling the empty older turn must not claim it twice.
  expect(sh(vault, "rev-parse", "HEAD").trim()).toBe(checked);
  expect(await settleWrites(a.d, a)).toBe(true);
  await endJob(h.sql, a.job, h.t.clock.now());
  await tellReceipts({ ...a.d, settingsFile: h.t.home.settings });
  const qs = await lines(h);
  expect(qs).toHaveLength(1);
  await pressShown(h, qs[0]!.id, "Undo", async () => !existsSync(file));
  expect(existsSync(file)).toBe(false);
  expect(readFileSync(join(vault, ".imprnt/index.md"), "utf8")).not.toContain("Bike lock");
  expect(qs[0]!.subject.commits).toContain(checked);
}, SLOW);

test("[X32] an after-check is captured once with its receipt: failed transfer and later reporting never audit later edits into the ended turn", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "first.md"), note("First", "For [[household/people/mara-lind]]."));
  // The home cannot take receipts, but the after-check can finish and capture its result.
  const dest = join(h.t.home.root, WAITING);
  writeFileSync(dest, "blocked");
  expect(await settleWrites(p.d, p)).toBe(false);
  expect((await h.sql`select after_check from turn_records where id = ${p.record}`)[0].after_check).not.toBeNull();
  const head = sh(vault, "rev-parse", "HEAD");
  writeFileSync(join(vault, "wiki", "life", "later.md"), note("Later", "For [[household/people/mara-lind]]."));
  rmSync(dest);
  expect(await settleWrites(p.d, p)).toBe(true);
  await tellReceipts({ ...p.d, settingsFile: h.t.home.settings });
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **First**"]);
  expect(await settleWrites(p.d, p)).toBe(true);
  expect(sh(vault, "rev-parse", "HEAD")).toBe(head);
  expect(sh(vault, "status", "--porcelain")).toContain("later.md");
  await endJob(h.sql, p.job, h.t.clock.now());
}, SLOW);

test("[X32] a failed after-check leaves ownership and receipts pending; a work-directory link is refused before any audit or receipt write", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  const receipt = join(p.folder, "core-receipts.jsonl");
  writeFileSync(receipt, '{"commits":[]}\n');
  rmSync(join(h.t.bin, "imprnt"));
  expect(await settleWrites(p.d, p)).toBe(false);
  await expect(settleLeft(p.d, p)).rejects.toThrow();
  expect(existsSync(receipt)).toBe(true);
  expect((await h.sql`select unsettled from turn_records where id = ${p.record}`)[0].unsettled).not.toBeNull();
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  const outside = join(h.t.root, "work-moved");
  renameSync(h.t.work, outside);
  symlinkSync(outside, h.t.work);
  const before = sh(vault, "rev-parse", "HEAD");
  expect(await settleWrites(p.d, p)).toBe(false);
  expect(readFileSync(receipt, "utf8")).toBe('{"commits":[]}\n');
  expect(sh(vault, "rev-parse", "HEAD")).toBe(before);
  rmSync(h.t.work);
  renameSync(outside, h.t.work);
  expect(await settleWrites(p.d, p)).toBe(true);
  await endJob(h.sql, p.job, h.t.clock.now());
}, SLOW);

test("[X32] findings without commits still get their complete report once, including structured frontmatter, shape and engine memory details", async () => {
  const m = await mara();
  const { h, vault } = m;
  const file = `scan-${createHash("sha256").update("original").digest("hex").slice(0, 12)}.pdf`;
  mkdirSync(join(vault, "files"), { recursive: true });
  mkdirSync(join(vault, "raw", "texts"), { recursive: true });
  writeFileSync(join(vault, "files", file), "original");
  writeFileSync(join(vault, "raw", "texts", "scan.md"), `[[files/${file}]]`);
  const p = await pending(m);
  writeFileSync(join(vault, "files", file), "changed original");
  expect(await settleWrites(p.d, p)).toBe(true);
  expect((await h.sql`select after_check from turn_records where id = ${p.record}`)[0].after_check.commits).toEqual([]);
  const receipt = readFileSync(join(h.t.home.root, WAITING, `${p.chat}-r${p.record}.jsonl`));
  await tellReceipts({ ...p.d, settingsFile: h.t.home.settings });
  expect((await posts(h)).join("\n")).toContain(line("problemFileChanged", { a: file }));
  const before = await posts(h);
  writeFileSync(join(h.t.home.root, WAITING, `${p.chat}-retry-copy.jsonl`), receipt);
  await tellReceipts({ ...p.d, settingsFile: h.t.home.settings });
  expect(await posts(h)).toEqual(before);
  expect(await lines(h)).toEqual([]);
  expect(problemWords([
    { kind: "unparsed", key: "a", names: ["Broken"], details: { reason: "invalid key/value" } },
    { kind: "shape", key: "b", names: ["Bill", "Every bill/receipt needs an amount."], details: { missing: ["amount", "currency"] } },
    { kind: "model-memory", key: "c", names: ["memory"], details: { engine: "Codex", count: 3 } },
    { kind: "setting-below", key: "d", names: ["settings.json", "vaultBriefChars"], details: { name: "vaultBriefChars", was: 500, least: 600 } },
  ])).toEqual([line("problemUnparsed", { a: "Broken", reason: "invalid key/value" }), line("problemShape", { a: "Bill", b: "Every bill/receipt needs an amount.", missing: "amount, currency" }), line("problemModelMemory", { engine: "Codex", count: "3" }), line("problemSettingBelow")]);
  await endJob(h.sql, p.job, h.t.clock.now());
}, SLOW);

test("[X32][CH17] recovery retains a worker's ownership after a failed check and finalises its direct writes before clearing the folder, as admitted work", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m, "worker");
  await endJob(h.sql, p.job, h.t.clock.now());
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "worker.md"), note("Worker note", "For [[household/people/mara-lind]]."));
  const d = { ...p.d, settingsFile: h.t.home.settings, apps: {}, boot: async () => "test" };
  rmSync(join(h.t.bin, "imprnt"));
  await orphans(d);
  expect((await h.sql`select unsettled from turn_records where id = ${p.record}`)[0].unsettled).not.toBeNull();
  expect(existsSync(p.folder)).toBe(true);
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  await orphans(d);
  expect((await h.sql`select unsettled from turn_records where id = ${p.record}`)[0].unsettled).toBeNull();
  expect((await h.sql`select stopped_at from jobs where kind = 'zone'`).every((j: { stopped_at: Date | null }) => j.stopped_at !== null)).toBe(true);
  expect((await h.sql`select 1 from jobs where kind = 'zone'`).length).toBeGreaterThan(0);
  await tellReceipts(d);
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **Worker note**"]);
}, SLOW);

test("[X32][MS22] the short report with buttons waits for failed report parts to arrive", async () => {
  const m = await mara();
  const { h, vault } = m;
  await saveFile(m, "rent.md", note("Rent", "For [[household/people/mara-lind]]."), "--area", "life", "--where", "own");
  const [g] = await h.sql`select id from chats where general`;
  mkdirSync(join(h.t.home.root, WAITING), { recursive: true });
  const problems = Array.from({ length: 60 }, (_, i) => ({ kind: "broken-link", key: String(i), names: [`Note number ${i}`, `missing note number ${i}`] }));
  writeFileSync(join(h.t.home.root, WAITING, `${g.id}-long.jsonl`), `${JSON.stringify({ commits: [sh(vault, "rev-parse", "HEAD").trim()], problems })}\n`);
  const d = { sql: h.sql, clock: h.t.clock, home: h.t.home, settingsFile: h.t.home.settings, programs: h.t.programs };
  await tellReceipts(d);
  const apps = await (await import("../chat/runtime.ts")).openApps(h.t.home, h.sql);
  const sends = { ...d, apps, log: h.t.log };
  await keepQuestions(sends, Number(g.id));
  expect((await lines(h))[0]!.platform_id).toBeNull();
  h.discord.failing = { times: 1, status: 503 };
  await postChat(sends, Number(g.id));
  await keepQuestions(sends, Number(g.id));
  expect((await lines(h))[0]!.platform_id).toBeNull();
  h.t.clock.advance(60_000);
  await postChat(sends, Number(g.id));
  await keepQuestions(sends, Number(g.id));
  expect((await lines(h))[0]!.platform_id).not.toBeNull();
  const delivered = h.discord.messages.map((r) => r.content);
  expect(delivered.findIndex((s) => s.includes("missing note number 59"))).toBeLessThan(delivered.findIndex((s) => s.includes("listed above")));
}, SLOW);

test("[X32][CH17] a kept turn records its folder without a Core receipt and keeps direct writes owned across session closure and recovery", async () => {
  const m = await mara();
  const { h, vault } = m;
  const gate = join(h.t.root, "kept-end.json");
  h.script({ steps: [{ text: "Working." }, { wait: gate }, { text: "Done." }] });
  await h.sql`update chats set kept = true where general`;
  await h.start();
  const [g] = await h.sql`select id, place from chats where general`;
  const message = h.discord.say(g.place, "111", "write a note");
  for (let i = 0; i < 400 && !(await h.message(message.id))?.acked_at; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  const [rec] = await h.sql`select * from turn_records where chat = ${g.id} order by id desc limit 1`;
  expect(rec.unsettled).toBeString();
  expect(rec.folder).toBe(rec.unsettled);
  expect(rec.ran_in).toBeNull();
  const folder = join(h.t.work, rec.unsettled);
  expect(existsSync(join(folder, "core-receipts.jsonl"))).toBe(false);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "kept.md"), note("Kept note", "For [[household/people/mara-lind]]."));
  rmSync(join(h.t.bin, "imprnt"));
  writeFileSync(gate, "[]");
  for (let i = 0; i < 400 && !(await h.message(message.id))?.answered_at; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  await h.stop({ endTurns: true });
  expect((await h.sql`select unsettled from turn_records where id = ${rec.id}`)[0].unsettled).toBe(rec.unsettled);
  expect(existsSync(folder)).toBe(true);
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  const d = { ...h.t, sql: h.sql, settingsFile: h.t.home.settings, apps: {}, bun: process.execPath, boot: async () => "test" };
  await orphans(d);
  await tellReceipts(d);
  expect((await h.sql`select unsettled from turn_records where id = ${rec.id}`)[0].unsettled).toBeNull();
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **Kept note**"]);
}, SLOW);

releaseTest.each([false, true])("[X32] a stopped worker finalises with a live signal and retains failed finalisation through cleanup: failed check %s", async (failCheck) => {
  const m = await mara();
  const { h, vault } = m;
  h.script({ cases: [
    { when: "You are worker", steps: [{ text: "Working." }, { hang: true }] },
    { when: "The report of your worker", steps: [{ text: "Noted." }] },
  ], steps: [{ call: { server: "hub", tool: "hub_worker", arguments: { action: "start", task: "Write a note" } } }, { text: "Started." }] });
  await h.start();
  const [g] = await h.sql`select id, place from chats where general`;
  h.discord.say(g.place, "111", "have a worker write a note");
  let worker: any;
  for (let i = 0; i < 600; i++) {
    worker = (await h.sql`select w.*, (r.stored > 0) as started from workers w left join turn_records r on r.id = w.record limit 1`)[0];
    if (worker?.started) break;
    await h.run(1, ["turn"]); await Bun.sleep(20);
  }
  expect(worker?.started).toBe(true);
  await h.sql`update chats set paused = true where id = ${g.id}`;
  // The launching turn must finish its check before this worker writes: overlapping direct writes belong to the first turn to check.
  for (let i = 0; i < 400 && (await h.sql`select 1 from turn_records where chat = ${g.id} and owner = 'message' and unsettled is not null`).length; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  expect((await h.sql`select 1 from turn_records where chat = ${g.id} and owner = 'message' and unsettled is not null`).length).toBe(0);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "stopped.md"), note("Stopped worker", "For [[household/people/mara-lind]]."));
  if (failCheck) rmSync(join(h.t.bin, "imprnt"));
  await (await import("../chat/jobs.ts")).stopFromBoard(h.sql, Number(worker.job));
  for (let i = 0; i < 400 && (await h.sql`select state from workers where id = ${worker.id}`)[0].state === "working"; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  if (failCheck) {
    expect((await h.sql`select unsettled from turn_records where id = ${worker.record}`)[0].unsettled).not.toBeNull();
    await h.sql`update workers set keep_until = ${h.t.clock.now()} where id = ${worker.id}`;
    await h.run(2, ["turn"]);
    expect(existsSync(join(h.t.work, worker.folder))).toBe(true);
    symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
    for (let i = 0; i < 400 && (await h.sql`select unsettled from turn_records where id = ${worker.record}`)[0].unsettled !== null; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  }
  expect((await h.sql`select unsettled from turn_records where id = ${worker.record}`)[0].unsettled).toBeNull();
  await tellReceipts({ ...h.t, sql: h.sql, settingsFile: h.t.home.settings });
  expect((await lines(h)).map((r) => r.shows)).toContain("New note: **Stopped worker**");
  await h.stop({ endTurns: true });
}, SLOW);

releaseTest("[X32][CO07] a council seat's writes use the worker finalisation and get one complete line in the council's chat", async () => {
  const m = await mara();
  const { h } = m;
  h.script({ cases: [
    { when: "You are seat 1", steps: [{ calls: { server: "imprnt", calls: [
      { tool: "rules" },
      { tool: "save", arguments: { notes: [{ text: note("Council note", "For [[household/people/mara-lind]]."), area: "life", where: "own" }] } },
    ] } }, { text: "Saved my view." }] },
    { when: "You are seat", steps: [{ text: "Another view." }] },
    { when: "news. The seats' answers below come from its seats", steps: [{ text: "The council is done." }] },
  ], steps: [{ call: { server: "hub", tool: "hub_council", arguments: { action: "start", question: "Which view?", seats: [{}, {}] } } }, { text: "Started." }] });
  await h.start();
  const [g] = await h.sql`select place from chats where general`;
  h.discord.say(g.place, "111", "ask a council for its view");
  for (let i = 0; i < 600 && !(await lines(h)).length; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **Council note**"]);
  expect((await h.sql`select r.unsettled from turn_records r join workers w on w.record = r.id where w.council is not null and w.state = 'done'`).every((r: { unsettled: string | null }) => r.unsettled === null)).toBe(true);
  await h.stop({ endTurns: true });
}, SLOW);

test("[X32] a turn's writes are ended only on the machine its record names: another machine's pending turn is left to that machine", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  // Its job over, as a turn that ended there, so nothing but the machine keeps this one from ending it.
  await endJob(h.sql, p.job, h.t.clock.now());
  await h.sql`update turn_records set machine = 'elsewhere' where id = ${p.record}`;
  const receipt = join(p.folder, "core-receipts.jsonl");
  writeFileSync(receipt, '{"commits":[]}\n');
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "here.md"), note("Here", "For [[household/people/mara-lind]]."));
  await checkBefore(p.d, p.person);
  const [r] = await h.sql`select unsettled, after_check from turn_records where id = ${p.record}`;
  expect([r.unsettled === null, r.after_check]).toEqual([false, null]);
  expect(readFileSync(receipt, "utf8")).toBe('{"commits":[]}\n');
}, SLOW);

test("[X32] the after-check's result is in the turn's receipts before the store is updated: a store that fails then loses nothing, and the next try takes it and never audits again", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "first.md"), note("First", "For [[household/people/mara-lind]]."));
  // The store refuses to keep the after-check, after Core committed what it found.
  const admin = connect(h.t.home, ADMIN_LOGIN);
  await admin.unsafe(`alter table turn_records add constraint refuse_after check (after_check is null) not valid`);
  expect(await settleWrites(p.d, p)).toBe(false);
  const head = sh(vault, "rev-parse", "HEAD");
  expect((await h.sql`select after_check from turn_records where id = ${p.record}`)[0].after_check).toBeNull();
  expect(readFileSync(join(p.folder, "core-receipts.jsonl"), "utf8")).toContain(`"checked":${p.record}`);
  await admin.unsafe(`alter table turn_records drop constraint refuse_after`);
  await admin.close();
  writeFileSync(join(vault, "wiki", "life", "later.md"), note("Later", "For [[household/people/mara-lind]]."));
  expect(await settleWrites(p.d, p)).toBe(true);
  expect(sh(vault, "rev-parse", "HEAD")).toBe(head);
  expect(sh(vault, "status", "--porcelain")).toContain("later.md");
  await tellReceipts({ ...p.d, settingsFile: h.t.home.settings });
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **First**"]);
  await endJob(h.sql, p.job, h.t.clock.now());
}, SLOW);

releaseTest.each(["the running turn", "the turn that checked"])("[X32] what a before-check commits while another turn of the vault still runs goes to the turn that ends first, here %s, once, and never to a later turn", async (first) => {
  const m = await mara();
  const { h, vault } = m;
  const a = await pending(m);
  await h.sql`update turn_records set ended = null where id = ${a.record}`;
  // The running turn writes around Core; the next turn's before-check commits it.
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "between.md"), note("Between", "For [[household/people/mara-lind]]."));
  const b = await pending(m);
  expect(sh(vault, "status", "--porcelain", "--", "wiki/life")).toBe("");
  for (const x of first === "the running turn" ? [a, b] : [b, a]) expect(await settleWrites(x.d, x)).toBe(true);
  await tellReceipts({ ...a.d, settingsFile: h.t.home.settings });
  const c = await pending(m);
  expect(await settleWrites(c.d, c)).toBe(true);
  await tellReceipts({ ...a.d, settingsFile: h.t.home.settings });
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **Between**"]);
  for (const x of [a, b, c]) await endJob(h.sql, x.job, h.t.clock.now());
}, SLOW);

releaseTest("[X32] an added machine tells the receipts its own turns left in its home, as admitted work of the chat on that machine", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "added.md"), note("Added", "For [[household/people/mara-lind]]."));
  expect(await settleWrites(p.d, p)).toBe(true);
  await endJob(h.sql, p.job, h.t.clock.now());
  await h.start({ parts: { read: false, turns: true, post: false } });
  for (const until = Date.now() + 60_000; !(await lines(h)).length && Date.now() < until;) await h.run(1);
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **Added**"]);
  expect((await h.sql`select chat, machine, stopped_at from jobs where kind = 'zone'`).map((j: { chat: number; machine: string; stopped_at: Date | null }) => [Number(j.chat), j.machine, j.stopped_at !== null])).toEqual([[p.chat, h.t.machine, true]]);
}, SLOW);

test("[X32][CH17] another chat's receipts are read as that chat's own admitted work, never under the caller's job", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "other.md"), note("Other", "For [[household/people/mara-lind]]."));
  expect(await settleWrites(p.d, p)).toBe(true);
  await endJob(h.sql, p.job, h.t.clock.now());
  // The caller's job is of another chat: Mara's General's receipts are read in a job of General's own.
  await tellReceipts({ ...p.d, settingsFile: h.t.home.settings, chat: p.chat + 1000, signal: new AbortController().signal });
  expect((await lines(h)).map((r) => r.shows)).toEqual(["New note: **Other**"]);
  expect((await h.sql`select chat from jobs where kind = 'zone'`).map((j: { chat: number }) => Number(j.chat))).toEqual([p.chat]);
}, SLOW);

test("[X32] the box of Show changes holds what differs, in the note's own words: a sentence a bullet, kept ones left out, a past value named as one, and no marks on Telegram", () => {
  const facts = [
    { note: "Boat", fact: "Repair", was: "Waiting for the next visit. The yard keeps the keys until spring (as of March).", now: "Joiner Kim Vale wrote on 27.02. The hull needs two new planks. Waiting for the next visit. The yard keeps the keys until spring." },
    { note: "Boat", fact: null, was: "Painted by hand.", now: null },
    { note: "Boat", fact: "Length", was: null, now: "8 metres", older: true },
  ];
  expect(changesBox(facts, "discord", 4096)).toBe("**Repair**\n**Added:**\n• Joiner Kim Vale wrote on 27.02. The hull needs two new planks.\n**Changed:**\n• The yard keeps the keys until spring. ~~(as of March).~~\n\n"
    + `**Removed:** ~~Painted by hand.~~\n\n**${line("changesOlder")}** Length: 8 metres`);
  expect(changesBox(facts, "telegram", 4096)).not.toMatch(/[*~]/);
  expect(changesBox([], "discord", 4096)).toBeNull();
});

test("[X32] a turn's line names the problems of what the turn itself wrote, never those another chat brought into the vault meanwhile, and none when there was no check before it", async () => {
  const m = await mara();
  const { h, vault } = m;
  const p = await pending(m);
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "theirs.md"), note("Theirs", "For [[household/people/mara-lind]]. See [[people/nobody-theirs]]."));
  sh(vault, "add", "-A"); sh(vault, "commit", "-q", "-m", "Another chat's save");
  writeFileSync(join(vault, "wiki", "life", "mine.md"), note("Mine", "For [[household/people/mara-lind]]. See [[people/nobody-mine]]."));
  expect(await settleWrites(p.d, p)).toBe(true);
  await tellReceipts({ ...p.d, settingsFile: h.t.home.settings });
  await endJob(h.sql, p.job, h.t.clock.now());
  const q = await pending(m);
  await h.sql`update turn_records set checked = null where id = ${q.record}`;
  writeFileSync(join(vault, "wiki", "life", "later.md"), note("Later", "For [[household/people/mara-lind]]. See [[people/nobody-later]]."));
  expect(await settleWrites(q.d, q)).toBe(true);
  await tellReceipts({ ...q.d, settingsFile: h.t.home.settings });
  await endJob(h.sql, q.job, h.t.clock.now());
  const [one, two] = (await lines(h)).map((r) => r.shows);
  expect(one).toContain("nobody-mine");
  expect(one).not.toContain("nobody-theirs");
  expect(two).toBe("New note: **Later**");
}, SLOW);

import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { request } from "../chat/lifecycle.ts";
import { cardUntil, setting, type ChatHome } from "../chat/test-chats.ts";
import { chatHome } from "../chat/test-chats.ts";
import { FakeHarvester, household, press, read, startLife, until } from "../chat/test-lifecycle.ts";
import { line } from "../text/catalog.ts";
import { doneAll } from "../test-home.ts";
import { MB } from "./probe.ts";
import { holdStarts, quiet, QUIET_MOST_MS } from "./slots.ts";
import { raiseIn } from "../store/store.ts";

// Page 205's slots through the chats' runtime: the fake platforms, the fake engine, the fake memory probe, the Hub's own
// cluster and the Board.

afterEach(doneAll, 60_000);
const SLOW = 180_000;

/** The machine's own slot settings, as a save on the Board leaves them. */
const slots = (h: ChatHome, set: Record<string, number | null>) => setting(h, { machines: { [h.t.machine]: set } });

/** A per-message chat, or a kept-running one. */
async function chatOf(h: ChatHome, person: number, name: string, kept: boolean | null = null): Promise<any> {
  const c = await h.chat(person, "discord", name);
  await h.sql`update chats set kept = ${kept} where id = ${c.id}`;
  return { ...c, kept };
}

/** Every engine started from now on waits for this gate to open; `open` lets each one waiting on it answer. */
function gate(h: ChatHome, name: string): { open(text?: string): void } {
  const file = join(h.t.root, `gate-${name}-${crypto.randomUUID()}.json`);
  h.script({ steps: [{ wait: file }] });
  return { open: (text = `answered ${name}`) => writeFileSync(file, JSON.stringify([{ text }])) };
}

/** Moves the clock a second at a time, giving the engines real time to answer, until `ok` holds. */
async function soon(h: ChatHome, ok: () => Promise<boolean> | boolean, most = 200): Promise<boolean> {
  for (let i = 0; i < most; i++) {
    if (await ok()) return true;
    await h.run(1, ["turn"]);
    await Bun.sleep(25);
  }
  return await ok();
}

/** The per-message engines started so far, each once it has read its script. */
const running = (h: ChatHome) => h.t.engines.calls().length;
const answered = async (h: ChatHome, id: string) => (await h.message(id))?.answered_at != null;

test("[SL13][SL14][SL19][SL20] three per-message chats on a machine set to 2: the third waits for the first answer to end, names the chats that hold the slots, the Board says it waits, and nothing running is stopped", async () => {
  const { h, mara } = await household();
  slots(h, { maxWorking: 2 });
  const taxes = await chatOf(h, mara.id, "Taxes");
  const recipes = await chatOf(h, mara.id, "Recipes");
  const garden = await chatOf(h, mara.id, "Garden");
  const first = gate(h, "first");
  const a = h.discord.say(taxes.place, "111", "what is due in March?");
  expect(await until(h, async () => running(h) === 1)).toBe(true);
  const second = gate(h, "second");
  const b = h.discord.say(recipes.place, "111", "a soup for tonight?");
  expect(await until(h, async () => running(h) === 2)).toBe(true);
  const c = h.discord.say(garden.place, "111", "when do I plant tomatoes?");
  // The third waits, and its card says why at once: the machine's slots, and the chats that hold them, by name (SL19).
  const said = await cardUntil(h, c.id, (t) => t.includes(line("waitMachineFull", { slots: 2, holders: "Recipes and Taxes" })), 20);
  expect(said).toContain(line("waitMachineFull", { slots: 2, holders: "Recipes and Taxes" }));
  expect((await h.message(c.id)).acked_at).toBeNull();
  const board = await testBoard(h.t);
  expect((await board.get(`/chats/${garden.id}`)).text).toContain(line("stateWaitingMemory"));
  expect((await board.get(`/chats/${taxes.id}`)).text).not.toContain(line("stateWaitingMemory"));
  // A long while later the two answers still run: neither is stopped to make room (SL14), and the third still waits.
  await h.run(30, ["turn"]);
  expect(running(h)).toBe(2);
  expect((await h.sql`select count(*)::int as n from jobs where kind = 'turn' and stopped_at is null and not stop_asked`)[0].n).toBe(2);
  expect(await answered(h, c.id)).toBe(false);
  // The first answer ends, and the third takes its slot (SL13).
  first.open();
  expect(await soon(h, () => answered(h, a.id))).toBe(true);
  expect(await soon(h, async () => (await h.sql`select 1 from jobs j join chats c on c.id = j.chat where c.name = 'Garden' and j.kind = 'turn'`).length > 0)).toBe(true);
  second.open();
  expect(await soon(h, async () => (await answered(h, b.id)) && (await answered(h, c.id)))).toBe(true);
  const at = async (id: string) => new Date((await h.message(id)).answered_at).getTime();
  expect(await at(c.id)).toBeGreaterThan(await at(a.id));
  // Neither running answer was cut: each was answered as its engine wrote it.
  expect((await h.message(a.id)).answer).toBe("answered first");
  expect((await h.message(b.id)).answer).toBe("answered second");
  expect((await board.get(`/chats/${garden.id}`)).text).not.toContain(line("stateWaitingMemory"));
}, SLOW);

/** A chat with one answered message: talk the vault does not have yet. */
async function talked(h: ChatHome, person: number, name: string): Promise<any> {
  const chat = await chatOf(h, person, name);
  h.script({ steps: [{ text: "The budget is 400 a month." }] });
  const m = h.discord.say(chat.place, "111", "Our grocery budget is 400 a month.");
  expect(await soon(h, async () => !!(await h.message(m.id))?.delivered_at)).toBe(true);
  return chat;
}

test("[SL17][HV39] on a machine with one shared slot, a running harvest a person asked for gives its slot to a person's message: it stops, the message is answered, and the harvest runs again later and saves the same talk", async () => {
  const harvester = new FakeHarvester();
  harvester.saves = ["finances/grocery-budget"];
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  slots(h, { maxWorking: 1, fewest: 1 });
  const budget = await talked(h, mara.id, "Budget");
  const talk = Number((await h.sql`select max(id) as n from messages where chat = ${budget.id}`)[0].n);
  const trips = await chatOf(h, mara.id, "Trips");
  let release!: () => void;
  harvester.hold = new Promise<void>((r) => { release = r; });
  await request(h.sql, { chat: budget.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  await press(h, "compact-first", line("buttonHarvestFirst"));
  expect(await soon(h, () => harvester.runs.length === 1)).toBe(true);
  expect((await h.sql`select slot, yields from jobs where kind = 'harvest' and stopped_at is null`)[0]).toEqual({ slot: "shared", yields: true });
  // A person's message needs the only slot: the harvest stops through its job, and the message is answered.
  h.script({ steps: [{ text: "Lisbon in May." }] });
  const m = h.discord.say(trips.place, "111", "where do we go in May?");
  expect(await soon(h, () => harvester.runs[0]!.ended)).toBe(true);
  expect(harvester.runs[0]!.stopped).toBe(true);
  expect(await soon(h, () => answered(h, m.id))).toBe(true);
  expect((await h.message(m.id)).answer).toBe("Lisbon in May.");
  // The compact is not given up: the harvest runs again once the slot is free, and saves the same talk.
  expect((await h.sql`select state from requests where kind = 'compact'`)[0].state).toBe("open");
  release();
  h.script({ steps: [{ text: "Handover: the grocery budget is 400 a month." }] });
  expect(await soon(h, async () => !!(await h.sql`select compacted_at from chats where id = ${budget.id}`)[0].compacted_at)).toBe(true);
  expect(harvester.runs.length).toBe(2);
  expect(harvester.runs[1]!.stopped).toBe(false);
  expect(Number((await h.sql`select harvested_to from chats where id = ${budget.id}`)[0].harvested_to)).toBe(talk);
  // Stopping it to make room said nothing in either chat.
  expect(read(h, budget.place).filter((t) => t.includes(line("lineJobStopped", { job: line("jobHarvest") })))).toEqual([]);
}, SLOW);

test("[SL17] the harvest before a compact by setting never gives its slot: its chat is full, so a person's message waits for it", async () => {
  const harvester = new FakeHarvester();
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  slots(h, { maxWorking: 1, fewest: 1 });
  const budget = await talked(h, mara.id, "Budget");
  const trips = await chatOf(h, mara.id, "Trips");
  let release!: () => void;
  harvester.hold = new Promise<void>((r) => { release = r; });
  await request(h.sql, { chat: budget.id, kind: "compact", args: { by: "setting" }, at: h.t.clock.now() });
  expect(await soon(h, () => harvester.runs.length === 1)).toBe(true);
  expect((await h.sql`select yields from jobs where kind = 'harvest' and stopped_at is null`)[0].yields).toBe(false);
  h.script({ steps: [{ text: "Handover: the grocery budget." }] });
  const m = h.discord.say(trips.place, "111", "where do we go in May?");
  const said = await cardUntil(h, m.id, (t) => t.includes(line("waitMachineFull", { slots: 1, holders: "Budget" })), 20);
  expect(said).toContain(line("waitMachineFull", { slots: 1, holders: "Budget" }));
  await h.run(10, ["turn"]);
  expect(harvester.runs[0]!.ended).toBe(false);
  expect(await answered(h, m.id)).toBe(false);
  release();
  expect(await soon(h, () => answered(h, m.id))).toBe(true);
  expect(harvester.runs.length).toBe(1);
  expect(harvester.runs[0]!.stopped).toBe(false);
}, SLOW);

/** A kept-running chat's engine processes, each once it has read its script. */
const sessionsOf = (h: ChatHome, chat: number) => h.t.engines.calls().filter((c) => c.session && c.cwd.endsWith(`/${chat}-session`));

test("[SL15] while the system reports memory pressure no new per-message answer starts, a kept-running chat still answers, and the Board counts the hold for the week once", async () => {
  const { h, mara } = await household();
  const budget = await chatOf(h, mara.id, "Budget", true);
  const trips = await chatOf(h, mara.id, "Trips");
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  h.probe.under = true;
  await h.run(6, ["turn"]);
  expect((await h.sql`select pressure from slot_state where machine = ${h.t.machine}`)[0].pressure).toBe(true);
  h.script({ steps: [{ text: "answered" }] });
  const before = h.t.engines.calls().length;
  const waiting = h.discord.say(trips.place, "111", "where do we go in May?");
  const kept = h.discord.say(budget.place, "111", "and the rent?");
  expect(await soon(h, () => answered(h, kept.id))).toBe(true);
  await h.run(10, ["turn"]);
  expect(await answered(h, waiting.id)).toBe(false);
  // No per-message engine started for it.
  expect(h.t.engines.calls().slice(before).filter((c) => !c.session)).toEqual([]);
  const board = await testBoard(h.t);
  expect((await board.get(`/chats/${trips.id}`)).text).toContain(line("stateWaitingMemory"));
  expect((await board.settings()).text).toContain(line("slotsHolds", { held: 1 }));
  // It eases, and the held answer starts.
  h.probe.under = false;
  expect(await soon(h, () => answered(h, waiting.id))).toBe(true);
  expect((await board.settings()).text).toContain(line("slotsHolds", { held: 1 }));
}, SLOW);

test("[SL21] when chats wait because the kept-running chats take every slot, the person's General says so once", async () => {
  const { h, mara } = await household();
  slots(h, { maxWorking: 1, fewest: 1, spare: 0 });
  const budget = await chatOf(h, mara.id, "Budget", true);
  const trips = await chatOf(h, mara.id, "Trips");
  const rent = await chatOf(h, mara.id, "Rent");
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  h.discord.say(trips.place, "111", "where do we go in May?");
  h.discord.say(rent.place, "111", "is the rent paid?");
  const general = mara.discord!.place;
  expect(await soon(h, () => read(h, general).includes(line("lineSlotsKeptFull")))).toBe(true);
  await h.run(20, ["turn"]);
  expect(read(h, general).filter((t) => t === line("lineSlotsKeptFull")).length).toBe(1);
  // With a slot to share they no longer wait for the kept-running chats, and nothing more is said.
  slots(h, { maxWorking: 3, fewest: 1, spare: 0 });
  await h.run(5, ["turn"]);
  expect(read(h, general).filter((t) => t === line("lineSlotsKeptFull")).length).toBe(1);
}, SLOW);

test("[SL25] an agent starting or ending puts no line in any chat", async () => {
  const { h, mara } = await household();
  const budget = await chatOf(h, mara.id, "Budget", true);
  const trips = await chatOf(h, mara.id, "Trips");
  h.script({ steps: [{ text: "noted" }] });
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  const a = h.discord.say(budget.place, "111", "one");
  const b = h.discord.say(trips.place, "111", "two");
  expect(await soon(h, async () => (await answered(h, a.id)) && (await answered(h, b.id)))).toBe(true);
  // The kept-running agent is ended and starts again; the per-message one ended after its answer.
  await h.sql`update chats set kept = false where id = ${budget.id}`;
  await h.run(3, ["turn"]);
  await h.sql`update chats set kept = true where id = ${budget.id}`;
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 2)).toBe(true);
  await h.run(3, ["turn"]);
  const lines = await h.sql`select c.name, p.kind from posts p join chats c on c.id = p.chat where p.kind <> 'answer'` as { name: string; kind: string }[];
  expect(lines).toEqual([]);
  // What each chat shows besides the status cards: only the answers.
  expect(await h.said("discord", budget.place)).toEqual(["noted"]);
  expect(await h.said("discord", trips.place)).toEqual(["noted"]);
  expect(await h.said("discord", mara.discord!.place)).toEqual([]);
}, SLOW);

const samples = (h: ChatHome, kind: string) => h.sql`select chat, engine, bytes from memory_samples where machine = ${h.t.machine} and kind = ${kind} order by id` as Promise<{ chat: number | null; engine: string | null; bytes: string }[]>;
const minutes = async (h: ChatHome) => (await samples(h, "total")).length;

test("[SL26] a per-message chat over its own memory limit is stopped through its job: the Board says so, its turn does not carry on by itself, and it starts with its next message", async () => {
  const { h, mara } = await household();
  h.probe.each = 50 * MB;
  slots(h, { ownLimit: 100 });
  const trips = await chatOf(h, mara.id, "Trips");
  gate(h, "big");
  const before = h.t.engines.calls().length;
  h.discord.say(trips.place, "111", "plan the whole summer");
  expect(await soon(h, () => h.t.engines.calls().length === before + 1)).toBe(true);
  h.probe.sizes.set(h.t.engines.calls().at(-1)!.group!, 400 * MB);
  expect(await soon(h, async () => (await h.sql`select 1 from jobs where chat = ${trips.id} and kind = 'turn' and stopped_at is not null`).length > 0, 90)).toBe(true);
  const board = await testBoard(h.t);
  expect((await board.get(`/chats/${trips.id}`)).text).toContain(line("stateOverMemoryPerMessage"));
  // Nothing carries on by itself.
  const after = h.t.engines.calls().length;
  await h.run(15, ["turn"]);
  expect(h.t.engines.calls().length).toBe(after);
  // A file of the chat downloaded since starts no agent: the Board still says it was stopped.
  await h.sql`insert into jobs (chat, kind, label, machine, started_at, stopped_at) values (${trips.id}, 'file', 'work', ${h.t.machine}, ${h.t.clock.now()}, ${h.t.clock.now()})`;
  expect((await board.get(`/chats/${trips.id}`)).text).toContain(line("stateOverMemoryPerMessage"));
  // Its next message starts it again.
  h.script({ steps: [{ text: "Lisbon in May." }] });
  const next = h.discord.say(trips.place, "111", "just May then");
  expect(await soon(h, () => answered(h, next.id))).toBe(true);
  expect((await board.get(`/chats/${trips.id}`)).text).not.toContain(line("stateOverMemoryPerMessage"));
}, SLOW);

test("[SL26] a kept-running chat over its own memory limit is stopped and starts again at once, and the Board says so until it has; with Over-memory chats off it keeps running and Status warns instead", async () => {
  const { h, mara } = await household();
  h.probe.each = 50 * MB;
  slots(h, { ownLimit: 100 });
  const budget = await chatOf(h, mara.id, "Budget", true);
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  h.probe.sizes.set(sessionsOf(h, budget.id)[0]!.group!, 400 * MB);
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 2, 90)).toBe(true);
  const stopped = (await h.sql`select over_memory_at from chats where id = ${budget.id}`)[0].over_memory_at;
  expect(stopped).not.toBeNull();
  // The Board's line while it starts again: from the stop until its agent's start.
  const board = await testBoard(h.t);
  await h.sql`update jobs set started_at = ${new Date(new Date(stopped).getTime() - 1000)} where chat = ${budget.id}`;
  expect((await board.get(`/chats/${budget.id}`)).text).toContain(line("stateOverMemoryKept"));
  await h.sql`update jobs set started_at = ${new Date(new Date(stopped).getTime() + 1000)} where chat = ${budget.id} and stopped_at is null`;
  expect((await board.get(`/chats/${budget.id}`)).text).not.toContain(line("stateOverMemoryKept"));
  // The permission off: the agent keeps running and Status warns.
  setting(h, { overMemoryChats: "off" });
  const pid = sessionsOf(h, budget.id)[1]!.group!;
  h.probe.sizes.set(pid, 400 * MB);
  const warned = line("overMemoryWhat", { chat: "Budget", machine: h.t.machine, used: 400, limit: 100 });
  expect(await soon(h, async () => (await board.get("/")).text.includes(warned), 90)).toBe(true);
  await h.run(70, ["turn"]);
  expect(sessionsOf(h, budget.id).length).toBe(2);
  expect((await board.get("/")).text).toContain(line("overMemoryTodo"));
}, SLOW);

test("[SL27] every minute each running agent is measured, its engine and its tool servers together, beside what is not a chat; samples are kept 7 days, one size per engine is the one 9 in 10 stayed under, and an engine not yet run there has the release's size", async () => {
  const { h, mara } = await household();
  const budget = await chatOf(h, mara.id, "Budget", true);
  const trips = await chatOf(h, mara.id, "Trips");
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  const kept = sessionsOf(h, budget.id)[0]!.group!;
  gate(h, "long");
  const before = h.t.engines.calls().length;
  h.discord.say(trips.place, "111", "plan the whole summer");
  expect(await soon(h, () => h.t.engines.calls().length === before + 1)).toBe(true);
  const turn = h.t.engines.calls().at(-1)!.group!;
  h.probe.sizes.set(kept, 600 * MB).set(turn, 450 * MB);
  h.probe.used = 3000 * MB;
  h.probe.asked = [];
  const had = await minutes(h);
  expect(await soon(h, async () => (await minutes(h)) === had + 1, 70)).toBe(true);
  // The process trees of both running agents, each with the engine it runs; what is left of the machine's use is not a chat.
  expect(h.probe.asked.sort()).toEqual([kept, turn].sort());
  const chats = (await samples(h, "chat")).slice(-2).map((r) => [Number(r.chat), r.engine, Number(r.bytes)]).sort();
  expect(chats).toEqual([[Number(budget.id), "claude-code", 600 * MB], [Number(trips.id), "claude-code", 450 * MB]].sort());
  expect(Number((await samples(h, "other")).at(-1)!.bytes)).toBe(1950 * MB);
  expect(Number((await samples(h, "total")).at(-1)!.bytes)).toBe(8192 * MB);
  // Each minute on the clock, one measurement.
  await h.run(120, ["turn"]);
  expect(await minutes(h)).toBe(had + 3);
  // Older than 7 days, a sample goes.
  const old = new Date(h.t.clock.now().getTime() - 8 * 86_400_000);
  await h.sql`insert into memory_samples (machine, at, kind, bytes) values (${h.t.machine}, ${old}, 'other', ${9000 * MB})`;
  expect(await soon(h, async () => !(await h.sql`select 1 from memory_samples where at = ${old}`).length, 70)).toBe(true);
  // One size per engine: the one 9 in 10 of its samples over the last 7 days stayed under.
  const { recommend } = await import("./memory.ts");
  const { readSettings } = await import("../settings/settings.ts");
  const now = h.t.clock.now();
  await h.sql`insert into memory_samples (machine, at, kind, bytes) values ('attic', ${now}, 'total', ${8192 * MB}), ('attic', ${now}, 'other', ${2048 * MB})`;
  for (let i = 1; i <= 10; i++) await h.sql`insert into memory_samples (machine, at, kind, engine, bytes) values ('attic', ${now}, 'chat', 'codex', ${i * 100 * MB})`;
  expect((await recommend(h.sql, readSettings(h.t.home.settings), "attic", now))).toMatchObject({ size: 900, engine: line("engineCodex") });
  // A machine where no engine has run yet: the release's size.
  await h.sql`insert into memory_samples (machine, at, kind, bytes) values ('shed', ${now}, 'total', ${8192 * MB}), ('shed', ${now}, 'other', ${2048 * MB})`;
  expect((await recommend(h.sql, readSettings(h.t.home.settings), "shed", now))).toMatchObject({ size: 500, engine: line("engineClaude") });
  // No recommendation made of nothing: a machine measured only longer than 7 days ago, or with no whole minute that
  // read what is not a chat, has none until it measures again.
  const gone = new Date(now.getTime() - 8 * 86_400_000);
  await h.sql`insert into memory_samples (machine, at, kind, bytes) values ('barn', ${gone}, 'total', ${8192 * MB}), ('barn', ${gone}, 'other', ${2048 * MB})`;
  expect(await recommend(h.sql, readSettings(h.t.home.settings), "barn", now)).toBeNull();
  await h.sql`insert into memory_samples (machine, at, kind, bytes) values ('loft', ${now}, 'total', ${8192 * MB})`;
  expect(await recommend(h.sql, readSettings(h.t.home.settings), "loft", now)).toBeNull();
}, SLOW);

test("[SL10][SL28][SL12] on a fresh machine Max working chats reads 5; within minutes the Board recommends a number with what it is made of; Use sets it; a number above it is saved after a warning that names it, and Status warns with Use while it stays", async () => {
  const { h } = await household();
  const board = await testBoard(h.t);
  const machine = h.t.machine;
  const file = () => JSON.parse(require("node:fs").readFileSync(h.t.home.settings, "utf8"));
  const version = () => require("../settings/settings.ts").readSettings(h.t.home.settings).version as string;
  expect((await board.settings()).html).toContain(`name="maxWorking" value="5"`);
  // Within its first minutes: 8 GB, 2 GB used by everything else, a margin of 1 GB, the release's 500 MB a chat.
  expect(await soon(h, async () => (await minutes(h)) > 0, 70)).toBe(true);
  let page = (await board.settings()).text;
  expect(page).toContain(line("slotsRecommendedFirst", { fits: 10, days: 1 }));
  // What it is made of, from the first estimate on: 8192 MB less 2048 MB and the margin leaves 5 GB, at 500 MB a chat.
  expect(page).toContain(line("slotsRecommended", { fits: 10, size: 500, engine: line("engineClaude"), free: line("slotsGigabytes", { amount: 5 }), days: 1 }));
  expect(page).toContain(line("buttonUseSlots", { fits: 10 }));
  // A week of measurements, with a nightly job that once used 3 GB: what it is made of.
  await h.sql`insert into memory_samples (machine, at, kind, bytes) values (${machine}, ${new Date(h.t.clock.now().getTime() - 6.6 * 86_400_000)}, 'other', ${3000 * MB})`;
  page = (await board.settings()).text;
  expect(page).toContain(line("slotsRecommended", { fits: 8, size: 500, engine: line("engineClaude"), free: line("slotsGigabytes", { amount: 4.1 }), days: 7 }));
  // The machine never changes the number by itself.
  await h.run(70, ["turn"]);
  expect(file().machines).toBeUndefined();
  // Use: only a press changes it.
  await board.post("/machines/slots-use", { machine, fits: "8", version: version() });
  expect(file().machines[machine].maxWorking).toBe(8);
  // A save of any other setting keeps it.
  await board.post("/settings", { version: version(), editPace: "11" });
  expect(file().machines[machine].maxWorking).toBe(8);
  expect(file().editPace).toBe(11);
  // Above the recommendation: the save warns and names it, and only Save anyway saves.
  const typed = { machine, maxWorking: "12", spare: "1", fewest: "2", margin: "1024", ownLimit: "" };
  page = (await board.post("/machines/slots", { ...typed, version: version() })).text;
  expect(page).toContain(line("slotsAbove", { fits: 8 }));
  expect(page).toContain(line("buttonSaveAnyway"));
  expect(file().machines[machine].maxWorking).toBe(8);
  await board.post("/machines/slots", { ...typed, version: version(), anyway: "1" });
  expect(file().machines[machine].maxWorking).toBe(12);
  // While it stays above, Status warns with Use.
  const warned = line("slotsAboveWhat", { machine, set: 12, fits: 8 });
  expect(await soon(h, async () => (await board.get("/")).text.includes(warned), 70)).toBe(true);
  expect((await board.get("/")).text).toContain(line("buttonUseSlots", { fits: 8 }));
  const status = (await board.get("/")).html;
  await board.post("/machines/slots-use", { machine, fits: "8", version: status.match(/action="\/machines\/slots-use">.*?name="version" value="([^"]+)"/)![1]! });
  expect(file().machines[machine].maxWorking).toBe(8);
  expect(await soon(h, async () => !(await h.sql`select 1 from warnings where kind = 'slots-above'`).length, 70)).toBe(true);
}, SLOW);

test("[SL24] when the kept-running chats alone use more memory than the machine has left after everything else at its highest, the Board warns", async () => {
  const { h, mara } = await household();
  const budget = await chatOf(h, mara.id, "Budget", true);
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  h.probe.sizes.set(sessionsOf(h, budget.id)[0]!.group!, 6000 * MB);
  h.probe.used = 7000 * MB;
  // Last night everything else used 4 GB: 8 GB less that leaves 4192 MB, under the 6000 MB the kept-running chats use.
  await h.sql`insert into memory_samples (machine, at, kind, bytes) values (${h.t.machine}, ${new Date(h.t.clock.now().getTime() - 86_400_000)}, 'other', ${4000 * MB})`;
  const board = await testBoard(h.t);
  const warned = line("slotsKeptWhat", { machine: h.t.machine, used: 6000, room: 4192 });
  expect(await soon(h, async () => (await board.get("/")).text.includes(warned), 70)).toBe(true);
  h.probe.sizes.set(sessionsOf(h, budget.id)[0]!.group!, 3000 * MB);
  // Gone from the warnings once the next minute sees it fit; the history keeps that it was raised.
  expect(await soon(h, async () => !(await h.sql`select 1 from warnings where kind = 'slots-kept'`).length, 70)).toBe(true);
}, SLOW);

test("[SL15][SL19] under memory pressure with no agent of the Hub's running, the waiting message's card names other programs; a reading the system refuses holds up no chat", async () => {
  const { h, mara } = await household();
  const trips = await chatOf(h, mara.id, "Trips");
  h.probe.under = true;
  await h.run(6, ["turn"]);
  h.script({ steps: [{ text: "Lisbon in May." }] });
  const m = h.discord.say(trips.place, "111", "where do we go in May?");
  const want = line("waitMachineFull", { slots: 5, holders: line("slotsOtherPrograms") });
  expect(await cardUntil(h, m.id, (t) => t.includes(want), 20)).toContain(want);
  // Every reading now fails: the old pressure expires, and its failure is a warning.
  h.probe.fails = true;
  expect(await soon(h, () => answered(h, m.id), 20)).toBe(true);
  expect((await h.sql`select 1 from warnings where kind = 'pressure-unreadable'`).length).toBe(1);
  h.probe.fails = false;
  h.probe.under = false;
  expect(await soon(h, () => answered(h, m.id))).toBe(true);
  h.probe.fails = true;
  const budget = await chatOf(h, mara.id, "Budget", true);
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  const next = h.discord.say(trips.place, "111", "and in June?");
  expect(await soon(h, () => answered(h, next.id))).toBe(true);
}, SLOW);

test("[SL12][SL28] the machine forms keep the settings' rules: the warning is worked out from the settings being saved, Save anyway and Use save only from the page they were on, and a refused save keeps what was typed", async () => {
  const { h } = await household();
  const board = await testBoard(h.t);
  const machine = h.t.machine;
  const file = () => JSON.parse(require("node:fs").readFileSync(h.t.home.settings, "utf8"));
  const version = () => require("../settings/settings.ts").readSettings(h.t.home.settings).version as string;
  expect(await soon(h, async () => (await minutes(h)) > 0, 70)).toBe(true);
  // 8 GB, 2 GB used by everything else, a margin of 1 GB and 500 MB a chat: 10 fit. With the margin raised to 4 GB in the
  // same save, 4 do, and 6 is above that.
  const typed = { machine, maxWorking: "6", spare: "1", fewest: "2", margin: "4096", ownLimit: "" };
  const opened = version();
  // Another change lands after the page was opened.
  await board.post("/settings", { version: opened, editPace: "11" });
  let page = await board.post("/machines/slots", { ...typed, version: opened });
  expect(page.text).toContain(line("slotsAbove", { fits: 4 }));
  expect(file().machines).toBeUndefined();
  // Save anyway saves from the page it was typed on: refused, and what was typed stays in the fields.
  const anyway = page.html.match(/<form[^>]*>(?:(?!<\/form>)[\s\S])*name="anyway"(?:(?!<\/form>)[\s\S])*<\/form>/)![0];
  expect(anyway).toContain(`name="version" value="${opened}"`);
  page = await board.post("/machines/slots", { ...typed, version: opened, anyway: "1" });
  expect(page.text).toContain(line("settingsStale"));
  expect(file().machines).toBeUndefined();
  expect(page.html).toContain(`name="margin" value="4096"`);
  expect(page.html).toContain(`name="maxWorking" value="6"`);
  // Use from a page opened before that change is refused the same way, its number kept in the field.
  page = await board.post("/machines/slots-use", { machine, fits: "4", version: opened });
  expect(page.text).toContain(line("settingsStale"));
  expect(file().machines).toBeUndefined();
  expect(page.html).toContain(`name="maxWorking" value="4"`);
  // From the page as it is now, each saves.
  await board.post("/machines/slots", { ...typed, version: version(), anyway: "1" });
  expect(file().machines[machine]).toEqual({ maxWorking: 6, margin: 4096 });
  await board.post("/machines/slots-use", { machine, fits: "4", version: version() });
  expect(file().machines[machine].maxWorking).toBe(4);
}, SLOW);

test("[SL13] after a restart, every job that held a slot with no process left is ended and its slot is free: a handover and a session as much as a turn", async () => {
  const { h, mara } = await household({ start: false });
  slots(h, { maxWorking: 1, fewest: 1, spare: 0 });
  const budget = await chatOf(h, mara.id, "Budget");
  const trips = await chatOf(h, mara.id, "Trips");
  // What a Hub that died left: a handover holding the one shared slot, and Budget's session holding a slot of its own.
  const at = h.t.clock.now();
  await h.sql`insert into jobs (chat, kind, label, machine, started_at, slot, engine) values
              (${budget.id}, 'handover', 'work', ${h.t.machine}, ${at}, 'shared', 'claude-code'), (${budget.id}, 'session', 'work', ${h.t.machine}, ${at}, 'own', 'claude-code')`;
  await startLife(h);
  h.script({ steps: [{ text: "Lisbon in May." }] });
  const m = h.discord.say(trips.place, "111", "where do we go in May?");
  expect(await soon(h, () => answered(h, m.id))).toBe(true);
  expect((await h.sql`select count(*)::int as n from jobs where kind in ('handover', 'session') and stopped_at is null`)[0].n).toBe(0);
}, SLOW);

test("[SL13][LG28] a message waiting for a slot leaves a failing provider's retry for when it has one: the retry goes to a run that starts", async () => {
  const { h, mara } = await household();
  slots(h, { maxWorking: 1, fewest: 1, spare: 0 });
  const taxes = await chatOf(h, mara.id, "Taxes");
  const trips = await chatOf(h, mara.id, "Trips");
  const first = gate(h, "first");
  h.discord.say(taxes.place, "111", "what is due in March?");
  expect(await until(h, async () => running(h) === 1)).toBe(true);
  // The provider failed meanwhile, and its retry is due now.
  const due = h.t.clock.now();
  await h.sql`insert into logins (provider, login, machine, state, since, retry_at, failures) values ('claude-code', 'household', ${h.t.machine}, 'failing', ${due}, ${due}, 1)`;
  const b = h.discord.say(trips.place, "111", "where do we go in May?");
  expect(await soon(h, async () => (await h.sql`select 1 from slot_waits where message = (select id from messages where platform_id = ${b.id})`).length > 0, 20)).toBe(true);
  await h.run(10, ["turn"]);
  expect(new Date((await h.sql`select retry_at from logins where provider = 'claude-code'`)[0].retry_at).getTime()).toBe(due.getTime());
  expect(h.t.engines.calls().length).toBe(1);
  // The slot frees: the waiting message takes the retry, and is answered.
  h.script({ steps: [{ text: "Lisbon in May." }] });
  first.open();
  expect(await soon(h, () => answered(h, b.id))).toBe(true);
}, SLOW);

test("[SL26][SL27] a handover is a running agent like any other: measured each minute through its job's process, and stopped over its chat's own memory limit", async () => {
  const harvester = new FakeHarvester();
  harvester.saves = ["finances/grocery-budget"];
  const { h, mara } = await household({ harvester });
  setting(h, { compaction: "off" });
  h.probe.each = 50 * MB;
  slots(h, { ownLimit: 100 });
  const budget = await talked(h, mara.id, "Budget");
  gate(h, "handover");
  const before = h.t.engines.calls().length;
  await request(h.sql, { chat: budget.id, kind: "compact", person: mara.id, args: { by: "board" }, at: h.t.clock.now() });
  await press(h, "compact-first", line("buttonHarvestFirst"));
  expect(await soon(h, () => h.t.engines.calls().length === before + 1)).toBe(true);
  const pid = h.t.engines.calls().at(-1)!.group!;
  expect((await h.sql`select kind, pid from jobs where stopped_at is null and pid is not null` as { kind: string; pid: number }[]).map((j) => [j.kind, Number(j.pid)])).toEqual([["handover", pid]]);
  h.probe.sizes.set(pid, 400 * MB);
  expect(await soon(h, async () => (await h.sql`select 1 from memory_samples where kind = 'chat' and chat = ${budget.id} and bytes = ${400 * MB}`).length > 0, 70)).toBe(true);
  expect(await soon(h, async () => (await h.sql`select 1 from jobs where kind = 'handover' and stopped_at is not null`).length > 0, 30)).toBe(true);
  expect((await h.sql`select over_memory_at from chats where id = ${budget.id}`)[0].over_memory_at).not.toBeNull();
}, SLOW);

test("[SL27] a reading that fails is no reading: the minute keeps no sample of it and nothing that needs every agent's size, and the warnings stand", async () => {
  const { h, mara } = await household();
  h.probe.each = 50 * MB;
  slots(h, { ownLimit: 100 });
  setting(h, { overMemoryChats: "off" });
  const budget = await chatOf(h, mara.id, "Budget", true);
  const trips = await chatOf(h, mara.id, "Trips");
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  const kept = sessionsOf(h, budget.id)[0]!.group!;
  gate(h, "long");
  const before = h.t.engines.calls().length;
  h.discord.say(trips.place, "111", "plan the whole summer");
  expect(await soon(h, () => h.t.engines.calls().length === before + 1)).toBe(true);
  h.probe.sizes.set(kept, 400 * MB);
  const warned = async () => (await h.sql`select 1 from warnings where kind = 'chat-over-memory'`).length > 0;
  expect(await soon(h, warned, 70)).toBe(true);
  const others = (await samples(h, "other")).length;
  const had = await minutes(h);
  h.probe.failing.add(kept);
  expect(await soon(h, async () => (await minutes(h)) === had + 1, 70)).toBe(true);
  expect((await samples(h, "other")).length).toBe(others);
  const last = await h.sql`select chat, bytes from memory_samples where kind = 'chat' and at = (select max(at) from memory_samples where kind = 'total')` as { chat: number; bytes: string }[];
  expect(last.map((r) => [Number(r.chat), Number(r.bytes)])).toEqual([[Number(trips.id), 50 * MB]]);
  expect(await warned()).toBe(true);
  // Read whole again, the minute is whole again.
  h.probe.failing.clear();
  expect(await soon(h, async () => (await samples(h, "other")).length === others + 1, 70)).toBe(true);
}, SLOW);

test("[SL06][SL13] a chat switched to Per message ends its idle agent before it asks for a slot: with that agent holding the only one, its message still answers", async () => {
  const { h, mara } = await household();
  slots(h, { maxWorking: 1, fewest: 1, spare: 0 });
  const budget = await chatOf(h, mara.id, "Budget", true);
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1, 60)).toBe(true);
  await h.sql`update chats set kept = false where id = ${budget.id}`;
  h.script({ steps: [{ text: "400 a month." }] });
  const m = h.discord.say(budget.place, "111", "what is the grocery budget?");
  expect(await soon(h, () => answered(h, m.id), 60)).toBe(true);
  expect((await h.message(m.id)).answer).toBe("400 a month.");
}, SLOW);

test("[SL27] the chats a test or IMPRNT_HUB_FAKES=1 starts measure with the fake probe, never the machine's own", async () => {
  const h = await chatHome();
  await h.person("Mara Lind", { telegram: 501 });
  expect(await h.t.services.start("chats")).toBe("started");
  let total: { bytes: string }[] = [];
  for (let i = 0; i < 1500 && !total.length; i++) { total = await h.sql`select bytes from memory_samples where kind = 'total'` as { bytes: string }[]; if (!total.length) await Bun.sleep(10); }
  await h.t.services.stop("chats");
  expect(total.map((r) => Number(r.bytes))).toEqual([8192 * MB]);
  expect(Number((await h.sql`select sum(bytes) as used from memory_samples where kind in ('other', 'chat')`)[0].used)).toBe(2048 * MB);
  expect((await h.sql`select pressure from slot_state`).map((r: { pressure: boolean }) => r.pressure)).toEqual([false]);
}, SLOW);

test("[SL08] a kept-running chat whose message comes before its agent has started takes its own slot for it: with every other slot gone it never waits for itself, and answers", async () => {
  const { h, mara } = await household();
  slots(h, { maxWorking: 1, fewest: 1, spare: 0 });
  // Held while its message comes in, so the message is there before any agent of it has started.
  const budget = await h.chat(mara.id, "discord", "Budget");
  await h.sql`update chats set kept = true, paused = true where id = ${budget.id}`;
  const m = h.discord.say(budget.place, "111", "what is the grocery budget?");
  expect(await soon(h, async () => !!(await h.message(m.id)), 30)).toBe(true);
  expect(sessionsOf(h, budget.id)).toEqual([]);
  h.script({ steps: [{ text: "400 a month." }] });
  await h.sql`update chats set paused = false where id = ${budget.id}`;
  expect(await soon(h, () => answered(h, m.id), 60)).toBe(true);
  expect((await h.message(m.id)).answer).toBe("400 a month.");
}, SLOW);

test("[SL13][SL23] a message the runtime skips while the bot lacks a right in its chat leaves the line: an older one there holds no slot from another chat's", async () => {
  const { h, mara } = await household({ telegram: true });
  slots(h, { maxWorking: 1, fewest: 1, spare: 0 });
  const taxes = await chatOf(h, mara.id, "Taxes");
  const garden = await h.chat(mara.id, "telegram", "Garden");
  const recipes = await chatOf(h, mara.id, "Recipes");
  const first = gate(h, "first");
  h.discord.say(taxes.place, "111", "what is due in March?");
  expect(await until(h, async () => running(h) === 1)).toBe(true);
  // Garden's message waits for the one slot, first in line.
  h.telegram.say(Number(garden.place), 501, "when do I plant tomatoes?");
  expect(await soon(h, async () => (await h.sql`select 1 from slot_waits where chat = ${garden.id}`).length > 0, 30)).toBe(true);
  // Then the bot loses a right in Garden's group, and a newer message waits in a Discord chat.
  await raiseIn(h.sql, h.t.machine, { kind: "bot-rights", subject: `telegram:${garden.place}`, what: { key: "rightsWhat", slots: { rights: "send", place: "Garden" } }, todo: { key: "rightsTodo", slots: { platform: "Telegram", place: "Garden" } }, facts: [] }, h.t.clock.now());
  h.script({ steps: [{ text: "Lentil soup." }] });
  const b = h.discord.say(recipes.place, "111", "a soup for tonight?");
  expect(await soon(h, async () => (await h.sql`select 1 from slot_waits where chat = ${recipes.id}`).length > 0, 30)).toBe(true);
  // The slot frees: the Discord chat takes it, and Garden's message waits for its rights, out of the line.
  first.open();
  expect(await soon(h, () => answered(h, b.id))).toBe(true);
  expect((await h.sql`select answer from messages where chat = ${garden.id}`)[0].answer).toBeNull();
}, SLOW);

test("[SL24] only what the kept-running chats run in their own slots counts toward the warning: an agent of theirs on a shared slot does not", async () => {
  const { h, mara } = await household();
  const budget = await chatOf(h, mara.id, "Budget", true);
  expect(await soon(h, () => sessionsOf(h, budget.id).length === 1)).toBe(true);
  h.probe.sizes.set(sessionsOf(h, budget.id)[0]!.group!, 3000 * MB);
  // Budget's merge of a note, on a shared slot, as big as its session. A live process group of its own: a job whose
  // recorded group is gone is freed by the cut-off sweep before any minute measures it.
  const proc = Bun.spawn([process.execPath, "-e", "await Bun.sleep(600_000)"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
  try {
    const merge = proc.pid;
    await h.sql`insert into jobs (chat, kind, label, machine, started_at, slot, engine, pid) values (${budget.id}, 'merge', 'work', ${h.t.machine}, ${h.t.clock.now()}, 'shared', 'claude-code', ${merge})`;
    h.probe.sizes.set(merge, 3000 * MB);
    h.probe.used = 7000 * MB;
    // Everything else at its highest leaves 4192 MB: the session's 3000 fit; with the merge it would be 6000.
    await h.sql`insert into memory_samples (machine, at, kind, bytes) values (${h.t.machine}, ${new Date(h.t.clock.now().getTime() - 86_400_000)}, 'other', ${4000 * MB})`;
    const had = await minutes(h);
    expect(await soon(h, async () => (await minutes(h)) >= had + 2, 150)).toBe(true);
    expect(h.probe.asked).toContain(merge);
    expect((await h.sql`select 1 from warnings where kind = 'slots-kept'`).length).toBe(0);
  } finally {
    try { process.kill(-proc.pid, "SIGKILL"); } catch {}
    await proc.exited;
  }
}, SLOW);

test("[IH29] the pause for a restart by hand gives up naming what still runs, and one whose restart never comes ends by itself", async () => {
  const { h, mara } = await household();
  const taxes = await chatOf(h, mara.id, "Taxes");
  // A kept-running agent that works on nothing holds up no restart.
  await chatOf(h, mara.id, "Garden", true);
  const recipes = await chatOf(h, mara.id, "Recipes");
  expect(await soon(h, async () => (await h.sql`select 1 from jobs where kind = 'session' and stopped_at is null`).length === 1)).toBe(true);
  expect(await quiet(h.sql, h.t.machine, h.t.clock)).toEqual([]);
  await holdStarts(h.sql, h.t.machine, h.t.clock.now(), 0);
  const first = gate(h, "first");
  const a = h.discord.say(taxes.place, "111", "what is due in March?");
  expect(await soon(h, async () => (await h.message(a.id))?.acked_at != null)).toBe(true);
  const told: string[][] = [];
  let left: string[] | null = null;
  void quiet(h.sql, h.t.machine, h.t.clock, (names) => told.push(names)).then((names) => { left = names; });
  const names = [line("quietJob", { job: line("jobTurn"), chat: "Taxes" })];
  for (let i = 0; i < 200 && !told.length; i++) await Bun.sleep(10);
  expect(told).toEqual([names]);
  h.t.clock.advance(QUIET_MOST_MS);
  expect(await soon(h, () => left !== null)).toBe(true);
  expect(left!).toEqual(names);
  // The one who waited is gone, with nothing let go: within the minute a new message is answered.
  h.script({ steps: [{ text: "A soup." }] });
  const b = h.discord.say(recipes.place, "111", "a soup for tonight?");
  expect(await soon(h, async () => (await h.sql`select 1 from slot_waits where why = 'update'`).length === 1)).toBe(true);
  expect(await answered(h, b.id)).toBe(false);
  await h.run(61, ["turn"]);
  expect(await soon(h, () => answered(h, b.id))).toBe(true);
  first.open();
  expect(await soon(h, () => answered(h, a.id))).toBe(true);
}, SLOW);

test("[IH29][IH24] imprnt hub quiet returns at once when nothing runs and holds new answers for the restart", async () => {
  const { h } = await household();
  const minutes = 10;
  expect(h.t.cli(["quiet"])).toEqual({ code: 0, out: `${line("quietDone", { minutes })}\n`, err: "" });
  const [{ held }] = await h.sql`select quiet_until > now() + interval '9 minutes' as held from slot_state where machine = ${h.t.machine}`;
  expect(held).toBe(true);
}, SLOW);

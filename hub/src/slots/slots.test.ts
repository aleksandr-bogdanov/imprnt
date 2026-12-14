import { afterEach, expect, test } from "bun:test";
import { endJob, ranAs, startJob } from "../chat/jobs.ts";
import { measure } from "./memory.ts";
import { effectiveSetup, gated, rowOf } from "../logins/state.ts";
import { FakeProbe, MB } from "./probe.ts";
import { household } from "../chat/test-lifecycle.ts";
import { setting, type ChatHome } from "../chat/test-chats.ts";
import { machineSlots, readSettings, saveAgents, saveMachineSlots } from "../settings/settings.ts";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { runCheck } from "../check.ts";
import { testBoard } from "../board/test-board.ts";
import { line } from "../text/catalog.ts";
import { holders, leaveLine, slotCount, slotsFrom, type Waiter } from "./slots.ts";
import { eraseChat, request } from "../chat/lifecycle.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";

// Page 205's slots as the one gate counts them: jobs admitted straight through H5's job seam on the Hub's own cluster,
// the machine's settings in its settings file. The runtime's tests are in slots-runtime.test.ts.

afterEach(doneAll, 60_000);

/** The machine's own slot settings, as a save on the Board leaves them. */
const slots = (h: ChatHome, set: Record<string, number | null>) => setting(h, { machines: { [h.t.machine]: set } });

/** A household whose machine counts its slots, with no runtime: each test admits its jobs itself. */
async function counted(): Promise<Awaited<ReturnType<typeof household>>> {
  const life = await household({ start: false });
  slotsFrom(life.h.t.machine, life.h.t.home.settings);
  onDone(async () => slotsFrom(life.h.t.machine, null));
  return life;
}

/** A job of a chat on the machine, admitted now; its id, or null when it was not. `own`: work in its kept-running session. */
const admitted = (h: ChatHome, chat: number, kind = "turn", waiter?: Waiter, own = false) =>
  startJob(h.sql, { chat, kind, label: "work", machine: h.t.machine, at: h.t.clock.now(), own, engine: "claude-code", ...(waiter ? { waiter } : {}) }, () => {});

/** A person's message in a chat, waiting for its answer, as a waiter of the line. */
async function message(h: ChatHome, chat: number, person: number, since: Date, who = true): Promise<Waiter> {
  const m = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${chat}, ${crypto.randomUUID()}, ${person}, ${who ? "person" : "background"}, 'hi', ${since}) returning id`;
  return { message: Number(m[0].id), person: who, since };
}

/** Work a chat was asked for, such as a compact, as a waiter of the line. */
async function asked(h: ChatHome, chat: number, since: Date): Promise<Waiter> {
  return { request: await request(h.sql, { chat, kind: "compact", args: { by: "board" }, at: since }), person: false, since };
}

async function chats(h: ChatHome, person: number, names: string[], kept: boolean | null = null): Promise<number[]> {
  const out: number[] = [];
  for (const n of names) {
    const c = await h.chat(person, "discord", n);
    await h.sql`update chats set kept = ${kept} where id = ${c.id}`;
    out.push(Number(c.id));
  }
  return out;
}

test("[SL08] each kept-running chat has a slot of its own: no other work takes it, also while its agent is not running, and its own work always finds it", async () => {
  const { h, mara } = await counted();
  slots(h, { maxWorking: 2 });
  const [budget] = await chats(h, mara.id, ["Budget"], true);
  const [trips, garden] = await chats(h, mara.id, ["Trips", "Garden"]);
  // Two slots: Budget's own, and one shared. Budget's agent is not running, and its slot stays its own.
  expect(await admitted(h, trips!)).not.toBeNull();
  expect(await admitted(h, garden!)).toBeNull();
  expect(await admitted(h, garden!, "harvest")).toBeNull();
  // Its session and a turn on it take its own slot, with the shared one taken.
  expect(await admitted(h, budget!, "session", undefined, true)).not.toBeNull();
  expect(await admitted(h, budget!, "turn", undefined, true)).not.toBeNull();
  // An agent of its own process is other work, whatever its chat: a harvest, a handover or the sync's merge in Budget
  // shares the slots the kept-running chats do not hold (SL17).
  for (const kind of ["harvest", "handover", "merge"]) expect(await admitted(h, budget!, kind)).toBeNull();
  const held = await h.sql`select chat, kind, slot from jobs where stopped_at is null order by id` as { chat: number; kind: string; slot: string }[];
  expect(held.map((j) => [Number(j.chat), j.kind, j.slot])).toEqual([[trips!, "turn", "shared"], [budget!, "session", "own"], [budget!, "turn", "own"]]);
  // Work that runs no engine takes no slot.
  expect(await admitted(h, garden!, "file")).not.toBeNull();
}, 120_000);

test("[SL08][SL13] a mode change never runs more agents than the slots: a chat switched to Kept running starts its agent once its slot is free, and one switched to Per message keeps its slot until its agents end", async () => {
  const { h, mara } = await counted();
  slots(h, { maxWorking: 3, fewest: 1, spare: 0 });
  const [a, b, c, d] = await chats(h, mara.id, ["A", "B", "C", "D"]);
  // Three per-message answers fill the machine.
  const running = [await admitted(h, a!), await admitted(h, b!), await admitted(h, c!)];
  expect(running.every((j) => j !== null)).toBe(true);
  // D switched to Kept running: its slot is its own from now on, but its agent starts only once an answer has ended.
  await h.sql`update chats set kept = true where id = ${d!}`;
  expect(await admitted(h, d!, "session", undefined, true)).toBeNull();
  await endJob(h.sql, running[0]!, h.t.clock.now());
  // The slot that freed is D's, not the next per-message answer's.
  expect(await admitted(h, a!)).toBeNull();
  const session = await admitted(h, d!, "session", undefined, true);
  expect(session).not.toBeNull();
  expect(await admitted(h, d!, "turn", undefined, true)).not.toBeNull();
  // D switched back to Per message while its agent answers: it keeps its slot until that agent ends.
  await h.sql`update chats set kept = false where id = ${d!}`;
  expect(await slotCount(h.sql, readSettings(h.t.home.settings), h.t.machine)).toMatchObject({ kept: 1, shared: 2 });
  await endJob(h.sql, running[1]!, h.t.clock.now());
  expect(await admitted(h, a!)).not.toBeNull();
  expect(await admitted(h, b!)).toBeNull();
  await h.sql`update jobs set stopped_at = ${h.t.clock.now()} where chat = ${d!}`;
  expect(await slotCount(h.sql, readSettings(h.t.home.settings), h.t.machine)).toMatchObject({ kept: 0, shared: 3 });
  expect(await admitted(h, b!)).not.toBeNull();
}, 120_000);

test("[SL19] the chats that hold the slots, as a waiting message names them, are the ones admission counts: a kept-running chat whose agent is not running holds its own", async () => {
  const { h, mara } = await counted();
  slots(h, { maxWorking: 2 });
  await chats(h, mara.id, ["Budget"], true);
  const [trips, garden] = await chats(h, mara.id, ["Trips", "Garden"]);
  expect(await admitted(h, trips!)).not.toBeNull();
  expect(await admitted(h, garden!)).toBeNull();
  expect(await holders(h.sql, readSettings(h.t.home.settings), h.t.machine)).toEqual(["Budget", "Trips"]);
  // Memory is used by what runs: Budget's agent does not.
  expect(await holders(h.sql, readSettings(h.t.home.settings), h.t.machine, true)).toEqual(["Trips"]);
}, 120_000);

test("[SL09] a machine keeps spare slots beyond its kept-running chats, 1 by default, and never fewer than the fewest slots, 2 by default", async () => {
  const { h, mara } = await counted();
  const read = () => readSettings(h.t.home.settings);
  // Nothing changed: 5 slots, as Max working chats is by default.
  expect(await slotCount(h.sql, read(), h.t.machine)).toMatchObject({ set: 5, minimum: 2, total: 5, kept: 0, shared: 5 });
  // Three kept-running chats on a machine set to 2: their own three and one spare.
  await chats(h, mara.id, ["Budget", "Trips", "Garden"], true);
  slots(h, { maxWorking: 2 });
  expect(await slotCount(h.sql, read(), h.t.machine)).toMatchObject({ set: 2, minimum: 4, total: 4, kept: 3, shared: 1 });
  const [a, b] = await chats(h, mara.id, ["Taxes", "Recipes"]);
  expect(await admitted(h, a!)).not.toBeNull();
  expect(await admitted(h, b!)).toBeNull();
  slots(h, { maxWorking: 2, spare: 2 });
  expect(await admitted(h, b!)).not.toBeNull();
  // A paused kept-running chat holds no slot (SL18): one fewer of its own.
  await h.sql`update chats set paused = true where name = 'Garden'`;
  expect(await slotCount(h.sql, read(), h.t.machine)).toMatchObject({ minimum: 4, total: 4, kept: 2, shared: 2 });
  // The fewest slots, with no kept-running chat at all.
  await h.sql`update chats set kept = null`;
  slots(h, { maxWorking: 1 });
  expect(await slotCount(h.sql, read(), h.t.machine)).toMatchObject({ set: 1, minimum: 2, total: 2, kept: 0, shared: 2 });
  slots(h, { maxWorking: 1, fewest: 3 });
  expect(await slotCount(h.sql, read(), h.t.machine)).toMatchObject({ minimum: 3, total: 3 });
}, 120_000);

test("[SL13] two pieces of work that come at once never take the last slot together", async () => {
  const { h, mara } = await counted();
  slots(h, { maxWorking: 2 });
  const [a, b, c] = await chats(h, mara.id, ["A", "B", "C"]);
  expect(await admitted(h, a!)).not.toBeNull();
  // One admission takes the last slot and has not committed yet, while another comes on a second connection.
  const other = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => other.close());
  let second: Promise<number | null> | null = null;
  await h.sql.begin(async (tx) => {
    expect(await startJob(tx, { chat: b!, kind: "turn", label: "work", machine: h.t.machine, at: h.t.clock.now() }, () => {})).not.toBeNull();
    second = startJob(other, { chat: c!, kind: "turn", label: "work", machine: h.t.machine, at: h.t.clock.now() }, () => {});
    await Bun.sleep(300);
  });
  expect(await second!).toBeNull();
  expect((await h.sql`select count(*)::int as n from jobs where stopped_at is null and slot = 'shared'`)[0].n).toBe(2);
}, 120_000);

test("[SL23] when a slot frees, a person's message goes first, then other work, the oldest first, each in the place it first waited in", async () => {
  const { h, mara } = await counted();
  slots(h, { maxWorking: 2 });
  const [a, b, c, d, e, f] = await chats(h, mara.id, ["A", "B", "C", "D", "E", "F"]);
  const t0 = h.t.clock.now();
  const at = (s: number) => new Date(t0.getTime() - s * 1000);
  const first = await admitted(h, a!);
  const second = await admitted(h, b!);
  // Each finds the slots taken and waits in line: two pieces of background work, then two people's messages.
  const oldest = await asked(h, c!, at(900));
  const later = await asked(h, f!, at(600));
  const older = await message(h, d!, mara.id, at(60));
  const newer = await message(h, e!, mara.id, at(30));
  expect(await admitted(h, c!, "harvest", oldest)).toBeNull();
  expect(await admitted(h, f!, "harvest", later)).toBeNull();
  expect(await admitted(h, e!, "turn", newer)).toBeNull();
  expect(await admitted(h, d!, "turn", older)).toBeNull();
  // One slot frees: the background work and the newer message try first, and only the oldest person's message gets it.
  await endJob(h.sql, first!, h.t.clock.now());
  expect(await admitted(h, c!, "harvest", oldest)).toBeNull();
  expect(await admitted(h, e!, "turn", newer)).toBeNull();
  expect(await admitted(h, d!, "turn", older)).not.toBeNull();
  await endJob(h.sql, second!, h.t.clock.now());
  expect(await admitted(h, c!, "harvest", oldest)).toBeNull();
  expect(await admitted(h, e!, "turn", newer)).not.toBeNull();
  // With no person's message left, the other work goes oldest first: the newer tries first, and the older gets the slot.
  // A retry that names a later time keeps the place it first waited in.
  await endJob(h.sql, (await h.sql`select id from jobs where chat = ${e!} and stopped_at is null`)[0].id, h.t.clock.now());
  expect(await admitted(h, f!, "harvest", later)).toBeNull();
  expect(await admitted(h, c!, "harvest", { ...oldest, since: h.t.clock.now() })).not.toBeNull();
}, 120_000);

test("[SL13] work with no message or request to wait as takes a free slot when nothing waits ahead of it, so two of it never hold each other up", async () => {
  const { h, mara } = await counted();
  slots(h, { maxWorking: 2 });
  const [a, b, c] = await chats(h, mara.id, ["A", "B", "C"]);
  const busy = await admitted(h, a!);
  expect(await admitted(h, b!, "merge")).not.toBeNull();
  expect(await admitted(h, c!, "merge")).toBeNull();
  // It has no place in line to hold, so nothing of it is stored as waiting.
  expect((await h.sql`select count(*)::int as n from slot_waits`)[0].n).toBe(0);
  // Seconds apart, each tries again: the first to try once a slot frees takes it, and neither has a place to lose.
  h.t.clock.advance(3000);
  expect(await admitted(h, c!, "merge")).toBeNull();
  await endJob(h.sql, busy!, h.t.clock.now());
  h.t.clock.advance(3000);
  expect(await admitted(h, c!, "merge")).not.toBeNull();
  expect((await h.sql`select count(*)::int as n from slot_waits`)[0].n).toBe(0);
}, 120_000);

test("[SL11] a number set below the minimum runs as the minimum, and the Hub's check and the Board say so", async () => {
  const { h, mara } = await counted();
  await chats(h, mara.id, ["Budget", "Trips"], true);
  slots(h, { maxWorking: 1 });
  // Two kept-running chats and one spare: it runs 3, its own two and one shared.
  expect(await slotCount(h.sql, readSettings(h.t.home.settings), h.t.machine)).toMatchObject({ set: 1, minimum: 3, total: 3, shared: 1 });
  const [rent, taxes] = await chats(h, mara.id, ["Rent", "Taxes"]);
  expect(await admitted(h, rent!)).not.toBeNull();
  expect(await admitted(h, taxes!)).toBeNull();
  const said = `${line("slotsBelowWhat", { machine: h.t.machine, set: 1, least: 3 })} ${line("slotsBelowTodo")}`;
  expect(said).toBe(`${h.t.machine} is set to 1 working chat, below the minimum of 3, so it runs at least 3; set Chats at once on the machine, under Settings, Machines`);
  const checked = await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  expect(checked.findings.filter((f) => f.kind === "slots-below-minimum").map((f) => [f.what, f.todo])).toEqual([[{ key: "slotsBelowWhat", slots: { machine: h.t.machine, set: 1, least: 3 } }, { key: "slotsBelowTodo" }]]);
  const board = await testBoard(h.t);
  expect((await board.get("/settings")).text).toContain(said);
  // Set back at the minimum, the check sees the cause gone.
  slots(h, { maxWorking: 3 });
  const again = await runCheck({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: h.t.machine, log: h.t.log, programs: h.t.programs });
  expect(again.findings.some((f) => f.kind === "slots-below-minimum")).toBe(false);
  expect((await board.get("/settings")).text).not.toContain(said);
}, 120_000);

test("[SL10] the machine settings are read and saved only as the Hub home's own file: a link in its place, a dangling one included, is neither read nor saved through, and a file not there yet is made new", () => {
  const root = mkdtempSync("/tmp/imprnt-hub-h5c-settings-");
  try {
    const home = join(root, "home"), outside = join(root, "outside");
    mkdirSync(home);
    mkdirSync(outside);
    const file = join(home, "settings.json");
    const elsewhere = join(outside, "real.json");
    writeFileSync(elsewhere, JSON.stringify({ machines: { pi: { maxWorking: 3 } } }));
    // A link to a file outside the home: not read, and a save is refused with the outside file as it was.
    symlinkSync(elsewhere, file);
    const linked = readSettings(file);
    expect(linked.problem).toBeDefined();
    expect(machineSlots(linked, "pi").maxWorking).toBe(5);
    expect(saveMachineSlots(file, linked.version, "pi", { maxWorking: "4" }).ok).toBe(false);
    expect(readFileSync(elsewhere, "utf8")).toBe(JSON.stringify({ machines: { pi: { maxWorking: 3 } } }));
    // A dangling link: nothing is made where it points.
    rmSync(file);
    const nowhere = join(outside, "none.json");
    symlinkSync(nowhere, file);
    expect(saveMachineSlots(file, readSettings(file).version, "pi", { maxWorking: "4" }).ok).toBe(false);
    expect(existsSync(nowhere)).toBe(false);
    // No file: the save makes one, a file of its own.
    rmSync(file);
    expect(saveMachineSlots(file, readSettings(file).version, "pi", { maxWorking: "4" }).ok).toBe(true);
    expect(lstatSync(file).isFile()).toBe(true);
    expect(machineSlots(readSettings(file), "pi").maxWorking).toBe(4);
    // A link put in its place after it was read, as the save works: the save fails, and nothing is written through it.
    const agents = (link: () => void) => saveAgents(file, readSettings(file).version, (now) => { link(); return { agents: now, said: line("settingsStale") }; });
    expect(() => agents(() => { rmSync(file); symlinkSync(elsewhere, file); })).toThrow();
    expect(readFileSync(elsewhere, "utf8")).toBe(JSON.stringify({ machines: { pi: { maxWorking: 3 } } }));
    // A file put there after none was read is not written over.
    rmSync(file);
    expect(() => agents(() => writeFileSync(file, "{}\n"))).toThrow();
    expect(readFileSync(file, "utf8")).toBe("{}\n");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("[SL23] a waiter counts while its message or request still waits and its chat takes work, read from them: none holds a place it cannot use, and a deleted chat leaves nothing of its waits", async () => {
  const { h, mara } = await counted();
  slots(h, { maxWorking: 2 });
  const [a, b, c, d] = await chats(h, mara.id, ["A", "B", "C", "D"]);
  const busy = await admitted(h, a!);
  await admitted(h, b!);
  const person = await message(h, c!, mara.id, h.t.clock.now());
  const other = await asked(h, d!, h.t.clock.now());
  expect(await admitted(h, c!, "turn", person)).toBeNull();
  await endJob(h.sql, busy!, h.t.clock.now());
  // The person's message waits, however long since it last tried: the other work waits behind it.
  h.t.clock.advance(60_000);
  expect(await admitted(h, d!, "harvest", other)).toBeNull();
  // Its chat paused, it no longer counts.
  await h.sql`update chats set paused = true where id = ${c!}`;
  const free = async () => { const j = await admitted(h, d!, "harvest", other); if (j) await endJob(h.sql, j, h.t.clock.now()); return j !== null; };
  expect(await free()).toBe(true);
  await h.sql`update chats set paused = false where id = ${c!}`;
  expect(await free()).toBe(false);
  // Its chat's engine being changed, its messages wait for that and not for a slot: the change's own harvest takes it.
  await h.sql`update chats set changing = true where id = ${c!}`;
  expect(await free()).toBe(true);
  await h.sql`update chats set changing = false where id = ${c!}`;
  // Answered, or gone another way before asking again, it no longer counts either.
  await h.sql`update messages set answer = 'done' where id = ${person.message!}`;
  expect(await free()).toBe(true);
  await h.sql`update messages set answer = null where id = ${person.message!}`;
  expect(await free()).toBe(false);
  await leaveLine(h.sql, { chat: c! });
  expect(await free()).toBe(true);
  // A request that is done holds no place.
  const late = await asked(h, c!, new Date(h.t.clock.now().getTime() - 3_600_000));
  const fill = await admitted(h, d!);
  expect(await admitted(h, c!, "harvest", late)).toBeNull();
  await endJob(h.sql, fill!, h.t.clock.now());
  expect(await free()).toBe(false);
  await h.sql`update requests set state = 'done' where id = ${late.request!}`;
  expect(await free()).toBe(true);
  // A deleted chat's waits, held answers and measurements go with it.
  await admitted(h, d!);
  expect(await admitted(h, c!, "turn", person)).toBeNull();
  expect((await h.sql`select 1 from slot_waits where message = ${person.message!}`).length).toBe(1);
  await h.sql`insert into memory_holds (message, machine, at) values (${person.message!}, ${h.t.machine}, ${h.t.clock.now()})`;
  await h.sql`insert into memory_samples (machine, at, kind, engine, chat, bytes) values (${h.t.machine}, ${h.t.clock.now()}, 'chat', 'codex', ${c!}, 1)`;
  await h.sql.begin((tx) => eraseChat(tx, c!));
  for (const table of ["slot_waits", "memory_samples"]) expect((await h.sql.unsafe(`select 1 from ${table} where chat = $1`, [c!])).length).toBe(0);
  expect((await h.sql`select 1 from memory_holds where message = ${person.message!}`).length).toBe(0);
}, 120_000);

test("[SL26] a stop for memory names the job that was measured, and only while it still runs: work its chat started since goes on", async () => {
  const { h, mara } = await counted();
  slots(h, { ownLimit: 100 });
  const [trips] = await chats(h, mara.id, ["Trips"]);
  const sized = await admitted(h, trips!);
  await ranAs(h.sql, sized!, 4001);
  // While the reading is under way, the measured turn ends and the chat's next one starts.
  const probe = new FakeProbe();
  let next: number | null = null;
  probe.tree = async () => {
    await endJob(h.sql, sized!, h.t.clock.now());
    next = await admitted(h, trips!);
    await ranAs(h.sql, next!, 4002);
    return 400 * MB;
  };
  await measure({ sql: h.sql, clock: h.t.clock, machine: h.t.machine, settingsFile: h.t.home.settings, probe, apps: {}, signal: new AbortController().signal }, h.t.clock.now());
  expect(next).not.toBeNull();
  expect((await h.sql`select stop_asked from jobs where id = ${next!}`)[0].stop_asked).toBe(false);
  expect((await h.sql`select over_memory_at from chats where id = ${trips!}`)[0].over_memory_at).toBeNull();
  // Measured while it runs, it is the one stopped.
  probe.tree = async () => 400 * MB;
  await measure({ sql: h.sql, clock: h.t.clock, machine: h.t.machine, settingsFile: h.t.home.settings, probe, apps: {}, signal: new AbortController().signal }, h.t.clock.now());
  expect((await h.sql`select stop_asked from jobs where id = ${next!}`)[0].stop_asked).toBe(true);
  expect((await h.sql`select over_memory_at from chats where id = ${trips!}`)[0].over_memory_at).not.toBeNull();
}, 120_000);

test("[SL13] the gate every engine job passes takes a failing provider's retry only once the job has its slot; a job that found none leaves it", async () => {
  const { h, mara } = await counted();
  const [trips] = await chats(h, mara.id, ["Trips"]);
  const row = (await h.sql`select * from chats where id = ${trips!}`)[0];
  const setup = effectiveSetup(readSettings(h.t.home.settings).agents, row)!;
  const key = rowOf(setup.preset, setup.login, h.t.machine);
  const due = h.t.clock.now();
  await h.sql`insert into logins (provider, login, machine, state, since, retry_at, failures) values (${key.provider}, ${key.login}, ${key.machine}, 'failing', ${due}, ${due}, 1)`;
  const gate = { sql: h.sql, clock: h.t.clock, machine: h.t.machine, home: h.t.home };
  const retry = async () => new Date((await h.sql`select retry_at from logins where provider = ${key.provider} and login = ${key.login}`)[0].retry_at).getTime();
  const ran = (t: string) => ({ ended: t === "answered" ? "answered" as const : "failed" as const, refused: null, windows: [], reason: null });
  // The job found no slot, so it never asked to pass: the retry is still due.
  expect(await gated(gate, setup, "person", async () => undefined, ran)).toEqual({ done: undefined, refused: null });
  expect(await retry()).toBe(due.getTime());
  // With its slot, it passes and takes the retry; the next is due one interval later.
  expect(await gated(gate, setup, "person", async (pass) => ((await pass()) ? "failed" : undefined), ran)).toEqual({ done: "failed", refused: null });
  expect(await retry()).toBeGreaterThan(due.getTime());
}, 120_000);

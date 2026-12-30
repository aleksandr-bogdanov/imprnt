import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { askUpdate, restoreCommand, runUpdate, updateCommand, installCommand, withUpdateLock } from "./update.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import type { Part, Services } from "../services.ts";
import { chatHome } from "../chat/test-chats.ts";
import { twoMachines, type Household } from "./test-machines.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);
const UPDATE_COMMAND = updateCommand("1.1.0");
async function offer(h: Awaited<ReturnType<typeof chatHome>>) {
  await h.sql`insert into hub_release (singleton, checked_at, version) values (true, ${h.t.clock.now()}, '1.1.0') on conflict (singleton) do update set version = '1.1.0'`;
}


const SLOW = 180_000;

/** A chat of Mara's on a machine, with the fake engine's answer for it. */
async function chatOn(x: Household, machine: string, name: string): Promise<{ place: string }> {
  const c = await x.h.chat(x.mara.id, "discord", name);
  await x.h.sql`update chats set machine = ${machine} where id = ${c.id}`;
  return { place: c.place };
}

/** Sends a message in a chat and waits until its answer is delivered. */
async function answered(x: Household, place: string, text: string): Promise<boolean> {
  const m = x.h.discord.say(place, "111", text);
  return await x.until(async () => (await x.h.message(m.id))?.delivered_at != null);
}

test("[IH29][BD50] press Update with 2 machines: each card shows its progress, then the new version or why it failed with Retry; a failed machine keeps its older version until Retry updates it, and a chat on each machine answers afterwards", async () => {
  const x = await twoMachines();
  await x.joined();
  const main = x.h.t.machine;
  await x.run(1);
  // The main machine's update waits until the test lets it go, so its progress shows; the attic's command fails.
  let letGo!: () => void;
  const held = new Promise<void>((r) => { letGo = r; });
  // Let go at the end whatever the test did, so the runtime's stop never waits on it.
  onDone(async () => letGo());
  const play = x.runners[main]!;
  x.runners[main] = { run: async (c) => { await held; return await play.run(c); } };
  // The attic's install fails; putting its older version back works.
  const playAttic = x.runners.attic!;
  const installFails = (c: string[]) => c.join(" ") === UPDATE_COMMAND.join(" ");
  x.runners.attic = { run: async (c) => installFails(c) ? 1 : await playAttic.run(c) };
  const pressed = await x.board.post("/machines/update", { version: "1.1.0" });
  expect(pressed.text).toContain(line("updateAsked"));
  expect(pressed.text).toContain(`${main}: updating, ${line("updateStepAsked")}`);
  expect(pressed.text).toContain(`Attic: updating, ${line("updateStepAsked")}`);
  // Pressed again while they wait, it asks nothing more: the store holds one waiting or running update per machine.
  await x.board.post("/machines/update", { version: "1.1.0" });
  expect((await x.h.sql`select count(*)::int as n from updates`)[0].n).toBe(2);
  const twice = await x.h.sql`insert into updates (machine, asked_at) values (${main}, ${x.h.t.clock.now()})`.then(() => null, (e: Error) => e.message);
  expect(twice).toContain("updates_open");
  // One tick: the main machine's runtime is running its command.
  x.h.t.clock.advance(1000);
  let page = "";
  for (let i = 0; i < 200 && !page.includes(`${main}: updating, installing update`); i++) { await Bun.sleep(10); page = (await x.board.settings()).text; }
  expect(page).toContain(`${main}: updating, installing update`);
  letGo();
  await x.run(3);
  page = (await x.board.settings()).text;
  expect(page).toContain(line("updateLanded", { machine: main, version: "1.1.0" }));
  expect(page).toContain(line("updateFailed", { machine: "Attic", cause: line("updateCauseInstall"), version: "1.0.0 Try again" }));
  expect((await x.h.sql`select version from machines where machine = 'attic'`)[0].version).toBe("1.0.0");
  // Each machine ran the release channel's command through its runner, as its plan and its log show it.
  expect(x.ran[main]).toEqual([UPDATE_COMMAND, installCommand(x.h.t.home)]);
  expect(x.ran.attic).toEqual([UPDATE_COMMAND, restoreCommand("1.0.0")]);
  expect((await x.h.sql`select machine, plan from updates order by machine` as { machine: string; plan: string[] }[]).map((u) => u.plan)).toEqual([[UPDATE_COMMAND.join(" "), installCommand(x.h.t.home).join(" ")], [UPDATE_COMMAND.join(" "), installCommand(x.a.home).join(" ")]]);
  expect(readFileSync(join(x.h.t.home.logs, "hub.log"), "utf8")).toContain(line("logUpdateCommand", { machine: main, command: UPDATE_COMMAND.join(" ") }));
  // A command that cannot start at all fails the update as one that ended badly does, and Retry is offered.
  x.runners.attic = { run: async (c) => { if (installFails(c)) throw new Error("no such program"); return await playAttic.run(c); } };
  await x.board.post("/machines/update", { machine: "attic" });
  await x.run(3);
  expect((await x.board.settings()).text).toContain(line("updateFailed", { machine: "Attic", cause: line("updateCauseInstall"), version: "1.0.0 Try again" }));
  // Retry asks it of the attic alone, and this time it lands.
  x.runners.attic = { run: async () => { x.installed.attic = { version: "1.1.0", runs: true }; return 0; } };
  const retried = await x.board.post("/machines/update", { machine: "attic" });
  expect(retried.text).toContain(line("updateRetryAsked", { machine: "Attic" }));
  await x.run(3);
  page = (await x.board.settings()).text;
  expect(page).toContain(line("updateLanded", { machine: "Attic", version: "1.1.0" }));
  expect(x.ran[main]).toEqual([UPDATE_COMMAND, installCommand(x.h.t.home)]);
  // A chat on each machine answers afterwards.
  const home = await chatOn(x, main, "Kitchen");
  const loft = await chatOn(x, "attic", "Loft");
  x.h.t.engines.script({ steps: [{ text: "From the main machine." }] });
  x.a.engines.script({ steps: [{ text: "From the attic." }] });
  expect(await answered(x, home.place, "Still there?")).toBe(true);
  expect(await answered(x, loft.place, "Still there?")).toBe(true);
}, SLOW);

/** What an update must keep of the store: each chat with its identity and session, each message with its answer, each post. */
async function stored(x: Household) {
  return {
    chats: await x.h.sql`select id, person, platform, place, name, machine, state, general, session, session_preset, engine, preset from chats order by id`,
    messages: await x.h.sql`select id, chat, platform_id, person, kind, text, answer, outcome, delivered_at from messages order by id`,
    posts: await x.h.sql`select id, chat, platform_id, text from posts order by id`,
  };
}

/** Which of each machine's programs run now: the main machine's database, Board and chats, and the attic's chats. */
async function programs(x: Household) {
  return {
    main: { database: await x.services.running("database"), board: await x.services.running("board"), chats: await x.services.running("chats") },
    attic: { chats: await x.atticServices.running("chats") },
  };
}

test("[IH17] an update keeps every chat, message and setting, and every service that ran before runs after", async () => {
  const x = await twoMachines();
  await x.joined();
  const main = x.h.t.machine;
  const kitchen = await chatOn(x, main, "Kitchen");
  const loft = await chatOn(x, "attic", "Loft");
  x.h.t.engines.script({ steps: [{ text: "Soup." }] });
  x.a.engines.script({ steps: [{ text: "Stew." }] });
  expect(await answered(x, kitchen.place, "Dinner?")).toBe(true);
  expect(await answered(x, loft.place, "Lunch?")).toBe(true);
  const before = { store: await stored(x), settings: readFileSync(x.h.t.home.settings, "utf8"), copy: readFileSync(x.a.home.settings, "utf8") };
  // Both chats hold a session of their engine, which the update must not lose.
  expect(before.store.chats.filter((c: { session: string | null }) => c.session !== null).length).toBe(2);
  const ranBefore = await programs(x);
  expect(ranBefore).toEqual({ main: { database: true, board: true, chats: true }, attic: { chats: true } });
  // The update command stops the programs on both machines, as replacing the program under a running service does.
  for (const [machine, services] of [[main, x.services], ["attic", x.atticServices]] as const) {
    const play = x.runners[machine]!;
    x.runners[machine] = { run: async (c) => { await services.stop("chats"); await services.stop("board"); return await play.run(c); } };
  }
  await x.board.post("/machines/update", { version: "1.1.0" });
  await x.run(4);
  expect(await programs(x)).toEqual(ranBefore);
  const page = (await x.board.settings()).text;
  expect(page).toContain(line("updateLanded", { machine: main, version: "1.1.0" }));
  expect(page).toContain(line("updateLanded", { machine: "Attic", version: "1.1.0" }));
  expect(await stored(x)).toEqual(before.store);
  expect(readFileSync(x.h.t.home.settings, "utf8")).toBe(before.settings);
  expect(readFileSync(x.a.home.settings, "utf8")).toBe(before.copy);
  // And the chats work on both machines: the next message is answered.
  x.h.t.engines.script({ steps: [{ text: "Bread." }] });
  x.a.engines.script({ steps: [{ text: "Toast." }] });
  expect(await answered(x, kitchen.place, "Breakfast?")).toBe(true);
  expect(await answered(x, loft.place, "Breakfast?")).toBe(true);
}, SLOW);

test("[IH29] the new version installs but its programs do not run, or one does not stop: the older version is put back, its programs run, and the card says why with Retry", async () => {
  const x = await twoMachines();
  await x.joined();
  const main = x.h.t.machine;
  // The attic's new version installs, but its chats do not start on it; the main machine's Board does not stop.
  x.next.attic = { version: "1.1.0", runs: false };
  x.stuck[main]!.add("board");
  await x.board.post("/machines/update", { version: "1.1.0" });
  await x.run(4);
  const page = (await x.board.settings()).text;
  expect(page).toContain("Attic failed to update: The chats did not restart after the update. Still on 1.0.0 Try again");
  expect(page).toContain(`${line("updateCauseNotStopped", { part: `${main} failed to update: Board` })}. Still on 1.0.0 Try again`);
  // The version from before is installed again, and what ran before runs on it.
  expect(x.ran.attic).toEqual([UPDATE_COMMAND, installCommand(x.a.home), restoreCommand("1.0.0")]);
  expect(x.ran[main]).toEqual([UPDATE_COMMAND, installCommand(x.h.t.home), restoreCommand("1.0.0")]);
  expect(x.installed).toEqual({ [main]: { version: "1.0.0", runs: true }, attic: { version: "1.0.0", runs: true } });
  expect(await programs(x)).toEqual({ main: { database: true, board: true, chats: true }, attic: { chats: true } });
  expect((await x.h.sql`select machine, version from machines order by machine`).map((m: { version: string }) => m.version)).toEqual(["1.0.0", "1.0.0"]);
  const loft = await chatOn(x, "attic", "Loft");
  x.a.engines.script({ steps: [{ text: "Still here." }] });
  expect(await answered(x, loft.place, "Still there?")).toBe(true);
}, SLOW);

test("[IH17][IH36] installed as services, the updater outlives the chats it restarts and refuses success when the fake install leaves their version unchanged", async () => {
  const h = await chatHome();
  await offer(h);
  expect(await h.t.services.start("chats")).toBe("started");
  const pidFile = join(h.t.home.services, "chats.pid");
  const before = readFileSync(pidFile, "utf8");
  expect(await askUpdate(h.sql, h.t.clock.now())).toEqual([h.t.machine]);
  // The chats run on the real clock: within half a minute the update has run in a program of its own.
  let row: { state: string; cause: { key: string } | null } | undefined;
  for (let i = 0; i < 300 && !["done", "failed"].includes(row?.state ?? ""); i++) {
    await Bun.sleep(100);
    row = (await h.sql`select state, cause from updates` as { state: string; cause: { key: string } | null }[])[0];
  }
  // The CLI fake records installs but changes no package: the running version must not be reported as updated.
  expect(row).toEqual({ state: "failed", cause: { key: "updateCauseInstall" } });
  expect(readFileSync(pidFile, "utf8")).not.toBe(before);
  expect(await h.t.services.running("chats")).toBe(true);
  expect(readFileSync(join(h.t.home.logs, "update.log"), "utf8")).toBe("");
  await h.t.services.stop("chats");
}, SLOW);

test("[IH29] an install that fails goes through the same recovery: the older version is put back and checked; a recovery that fails too is recorded as such, and a start that throws is a failed start", async () => {
  const x = await twoMachines();
  await x.joined();
  const playAttic = x.runners.attic!;
  const update = (c: string[]) => c.join(" ") === UPDATE_COMMAND.join(" ");
  // The install fails halfway, leaving a version that does not run: the older one is installed again.
  x.runners.attic = { run: async (c) => { if (!update(c)) return await playAttic.run(c); x.installed.attic = { version: "1.1.0", runs: false }; return 1; } };
  await x.board.post("/machines/update", { machine: "attic" });
  await x.run(4);
  expect((await x.board.settings()).text).toContain(line("updateFailed", { machine: "Attic", cause: line("updateCauseInstall"), version: "1.0.0 Try again" }));
  expect(x.ran.attic).toEqual([UPDATE_COMMAND, restoreCommand("1.0.0")]);
  expect(x.installed.attic).toEqual({ version: "1.0.0", runs: true });
  expect(await x.atticServices.running("chats")).toBe(true);
  // The new version does not run, and the older one does not install again: the card says the recovery failed too.
  x.ran.attic = [];
  x.next.attic = { version: "1.1.0", runs: false };
  x.runners.attic = { run: async (c) => (update(c) || c[0] === "imprnt-hub") ? await playAttic.run(c) : 1 };
  await x.board.post("/machines/update", { machine: "attic" });
  await x.run(4);
  const page = (await x.board.settings()).text;
  expect(page).toContain(line("updateCauseNotRecovered", { cause: "Attic failed to update: The chats did not restart after the update", what: "1.0.0 could not be restored Try again" }));
  expect(page).not.toContain("It keeps 1.0.0");
  expect(x.ran.attic).toEqual([UPDATE_COMMAND, installCommand(x.a.home), restoreCommand("1.0.0")]);
  // A start that throws is a failed start, though the program then runs.
  x.ran.attic = [];
  x.installed.attic = { version: "1.0.0", runs: true };
  x.next.attic = { version: "1.1.0", runs: true };
  x.runners.attic = playAttic;
  await x.atticServices.start("chats");
  const start = x.atticServices.start;
  let thrown = false;
  x.atticServices.start = async (p) => {
    const r = await start(p);
    if (p === "chats" && !thrown) { thrown = true; throw new Error("the chats said they did not start"); }
    return r;
  };
  await x.board.post("/machines/update", { machine: "attic" });
  await x.run(4);
  expect((await x.board.settings()).text).toContain("Attic failed to update: The chats did not restart after the update. Still on 1.0.0 Try again");
  expect(x.ran.attic).toEqual([UPDATE_COMMAND, installCommand(x.a.home), restoreCommand("1.0.0")]);
}, SLOW);

test("[BD50] two update programs started for one request: only one claims it and runs it", async () => {
  const h = await chatHome();
  await offer(h);
  expect(await askUpdate(h.sql, h.t.clock.now())).toEqual([h.t.machine]);
  const ran: string[][] = [];
  let version = "1.0.0";
  const services: Services = { starts: true, running: async (p) => p === "repair", start: async () => "started", stop: async () => {}, startUpdate: async () => {}, programs: async () => [], stopProgram: async () => {}, removeProgram: async () => {} };
  const program = () => {
    const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    onDone(() => sql.close({ timeout: 0 }));
    return runUpdate({ home: h.t.home, sql, machine: h.t.machine, clock: h.t.clock, log: h.t.log, runner: { run: async (c) => { ran.push(c); if (c[0] === "npm") version = c.at(-1)!.split("@")[1]!; return 0; } }, services, version: () => version });
  };
  // The request's row is held: the updater with the machine lock waits; its duplicate exits.
  let letGo!: () => void;
  const gate = new Promise<void>((r) => { letGo = r; });
  onDone(async () => letGo());
  let holding!: () => void;
  const held = new Promise<void>((r) => { holding = r; });
  const hold = h.sql.begin(async (tx) => { await tx`select id from updates for update`; holding(); await gate; });
  await held;
  const both = [program(), program()];
  // Looked at on a connection of its own: a query on the test's pool waits behind the transaction holding the row.
  const look = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => look.close({ timeout: 0 }));
  let waiting = 0;
  for (let i = 0; i < 300 && waiting < 1; i++) {
    await Bun.sleep(10);
    waiting = (await look`select count(*)::int as n from pg_locks where not granted`)[0].n;
  }
  expect(waiting).toBe(1);
  letGo();
  await hold;
  await Promise.all(both);
  expect(ran).toEqual([UPDATE_COMMAND, installCommand(h.t.home)]);
  expect((await h.sql`select state from updates`).map((u: { state: string }) => u.state)).toEqual(["done"]);
}, SLOW);

for (const long of [false, true]) test(`[IH29][MS15][CT04] an update waits for a running answer before it installs, and a message sent meanwhile is answered once, after the restart${long ? "; an answer that runs too long is cut off" : ""}`, async () => {
  const h = await chatHome();
  const { makeFolders, startLife } = await import("../chat/test-lifecycle.ts");
  await makeFolders(h);
  const mara = await h.person("Mara Lind", { discord: "111" });
  const taxes = await h.chat(mara.id, "discord", "Taxes"), garden = await h.chat(mara.id, "discord", "Garden");
  await startLife(h);
  const gate = join(h.t.root, "answer.json");
  h.script({ steps: [{ wait: gate }] });
  const a = h.discord.say(taxes.place, "111", "what is due in March?");
  const soon = async (ok: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 200 && !(await ok()); i++) { await h.run(1, ["turn"]); await Bun.sleep(25); }
    return await ok();
  };
  expect(await soon(async () => (await h.message(a.id))?.acked_at != null)).toBe(true);
  await offer(h);
  await askUpdate(h.sql, h.t.clock.now());
  const calls: string[] = [];
  let version = "1.0.0", up = true;
  const services: Services = { starts: false, running: async (p) => p === "chats" && up,
    start: async (p) => { calls.push(`start ${p}`); if (p === "chats") { await startLife(h); up = true; } return "started"; },
    stop: async (p) => { calls.push(`stop ${p}`); if (p === "chats") { up = false; await h.stop(); } },
    startUpdate: async () => {}, programs: async () => [], stopProgram: async () => {}, removeProgram: async () => {} };
  const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => sql.close({ timeout: 0 }));
  let over = false;
  const update = runUpdate({ home: h.t.home, sql, machine: h.t.machine, clock: h.t.clock, log: h.t.log, services, version: () => version,
    runner: { run: async (c) => { calls.push(c[0]!); version = "1.1.0"; return 0; } } }).finally(() => { over = true; });
  const step = async () => (await h.sql`select step from updates`)[0].step;
  for (let i = 0; i < 200 && (await step()) !== "updateStepWaiting"; i++) await Bun.sleep(10);
  expect(await step()).toBe("updateStepWaiting");
  for (let i = 0; i < 200 && !(await h.sql`select 1 from slot_state where quiet_until is not null`).length; i++) await Bun.sleep(10);
  // Another chat's message waits though a slot is free, and its card says why.
  h.script({ steps: [{ text: "In May." }] });
  const b = h.discord.say(garden.place, "111", "when do I plant tomatoes?");
  expect(await soon(async () => (await h.card(b.id))?.text.includes(line("waitUpdating")) ?? false)).toBe(true);
  const { testBoard } = await import("../board/test-board.ts");
  expect((await (await testBoard(h.t)).get(`/chats/${garden.id}`)).text).toContain(line("stateWaitingUpdate"));
  expect(calls).toEqual([]);
  expect(h.t.engines.calls().length).toBe(1);
  if (long) h.t.clock.advance(30 * 60_000);
  else writeFileSync(gate, JSON.stringify([{ text: "The return." }]));
  expect(await soon(() => over)).toBe(true);
  await update;
  expect(calls).toEqual(["npm", "imprnt-hub", "stop chats", "start chats"]);
  expect((await h.sql`select state from updates`)[0].state).toBe("done");
  expect(await soon(async () => (await h.message(b.id)).delivered_at !== null)).toBe(true);
  expect((await h.said("discord", garden.place)).filter((t) => t.includes("In May."))).toHaveLength(1);
  const first = await h.message(a.id);
  if (long) expect(first.outcome).toBe("cut");
  else expect(first).toMatchObject({ answer: "The return.", outcome: null });
}, SLOW);

test("[IH29] while an update program works or waits, the machine's runtime starts no second one", async () => {
  const h = await chatHome();
  const { FakeParts } = await import("../repair/test-repair.ts");
  const { startMachine } = await import("./runtime.ts");
  const { FakeRegistry } = await import("./releases.ts");
  await offer(h);
  await askUpdate(h.sql, h.t.clock.now());
  const services = new FakeParts(h.t.home.logs);
  const runtime = startMachine({ home: h.t.home, sql: h.sql, clock: h.t.clock, machine: h.t.machine, log: h.t.log, services, tailscale: h.t.tailscale, version: () => "1.0.0", registry: new FakeRegistry("1.1.0"), programs: h.t.programs });
  onDone(() => runtime.stop());
  const ticks = async (n: number) => { for (let i = 0; i < n; i++) { h.t.clock.advance(1000); await runtime.idle(); } };
  await withUpdateLock(h.t.home, h.t.machine, async () => { await ticks(3); });
  expect(services.calls).not.toContain("update");
  await ticks(1);
  expect(services.calls).toContain("update");
}, SLOW);

test("[IH17][SR04] an update keeps repair until chats run again, then checks its restart", async () => {
  const h = await chatHome();
  await offer(h);
  expect(await askUpdate(h.sql, h.t.clock.now())).toEqual([h.t.machine]);
  const calls: string[] = [];
  let repairRuns = true;
  const services: Services = { starts: true, running: async (p) => (p === "repair" ? repairRuns : p === "chats"), start: async (p) => { calls.push(`start ${p}`); return "started"; },
    stop: async (p) => { calls.push(`stop ${p}`); if (p === "repair") repairRuns = false; }, startUpdate: async () => {}, programs: async () => [], stopProgram: async () => {}, removeProgram: async () => {} };
  const sql = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  onDone(() => sql.close({ timeout: 0 }));
  await runUpdate({ home: h.t.home, sql, machine: h.t.machine, clock: h.t.clock, log: h.t.log, runner: { run: async (c) => { calls.push(c.join(" ")); return 0; } }, services, version: () => "1.0.0" });
  expect(calls.indexOf("stop repair")).toBeGreaterThan(calls.indexOf("start chats"));
  expect(calls.filter((c) => c === "start repair").length).toBeGreaterThan(0);
  const row = (await h.sql`select state, cause from updates`)[0];
  expect(row.state).toBe("failed");
  expect(JSON.stringify(row.cause)).toContain("partRepair");
}, SLOW);


test("[IH29][BD50] an abandoned running update becomes retryable when its machine returns", async () => {
  const x = await twoMachines();
  await x.joined();
  await askUpdate(x.h.sql, x.h.t.clock.now(), "attic");
  await x.h.sql`update updates set state = 'running' where machine = 'attic'`;
  await x.run(4);
  expect((await x.h.sql`select state from updates where machine = 'attic'`)[0].state).toBe("failed");
  const page = (await x.board.settings()).text;
  expect(page).toContain(line("updateCauseInterrupted"));
  expect(page).not.toContain("It keeps 1.0.0");
  expect(await askUpdate(x.h.sql, x.h.t.clock.now(), "attic")).toEqual(["attic"]);
}, SLOW);

test("[IH17][SR04] failed installation and rollback still restart repair", async () => {
  const h = await chatHome();
  await offer(h);
  await askUpdate(h.sql, h.t.clock.now());
  const { FakeParts } = await import("../repair/test-repair.ts");
  const services = new FakeParts(h.t.home.logs);
  await runUpdate({ home: h.t.home, sql: h.sql, machine: h.t.machine, clock: h.t.clock, log: h.t.log, services, runner: { run: async () => 1 }, version: () => "1.0.0" });
  expect(services.calls.indexOf("stop repair")).toBeGreaterThan(services.calls.indexOf("start chats"));
  expect(services.calls.at(-1)).toBe("start repair");
  expect(await services.running("repair")).toBe(true);
  expect((await h.sql`select state from updates`)[0].state).toBe("failed");
}, SLOW);


test("[IH17][IH29][BD50] killing the updater after chats stop is recovered by the still-running supervisor", async () => {
  const { repairRig } = await import("../repair/test-repair.ts");
  const { superPass } = await import("../repair/runtime.ts");
  const r = await repairRig();
  await r.sql`insert into hub_release (singleton, checked_at, version) values (true, ${r.t.clock.now()}, '1.1.0')`;
  await askUpdate(r.sql, r.t.clock.now());
  const marker = join(r.t.root, "stopped-chats.json");
  const script = join(r.t.root, "updater.ts");
  writeFileSync(script, `
    import { runUpdate } from ${JSON.stringify(import.meta.dir + "/update.ts")};
    import { FakeParts } from ${JSON.stringify(import.meta.dir + "/../repair/test-repair.ts")};
    import { connect } from ${JSON.stringify(import.meta.dir + "/../store/postgres.ts")};
    import { PinnedClock } from ${JSON.stringify(import.meta.dir + "/../clock.ts")};
    import { writeFileSync } from "node:fs";
    const home = ${JSON.stringify(r.t.home)};
    const machine = ${JSON.stringify(r.t.machine)};
    const services = new FakeParts(home.logs);
    const stop = services.stop.bind(services);
    services.stop = async (part) => {
      await stop(part);
      if (part === "chats") {
        // Existence precedes complete contents, as with a preempted real write.
        writeFileSync(${JSON.stringify(marker)}, "[");
        await Bun.sleep(100);
        writeFileSync(${JSON.stringify(marker)}, JSON.stringify([...services.up]));
        await new Promise(() => {});
      }
    };
    const sql = connect(home, ${JSON.stringify(machineLogin(r.t.machine))});
    await runUpdate({ home, sql, machine, services, clock: new PinnedClock("2026-11-30T09:00:00Z"), log: { write() {} }, runner: { run: async () => 0 }, version: () => "1.0.0" });
    await sql.close();
  `);
  const child = Bun.spawn([process.execPath, script], {
    cwd: r.t.root, env: { PATH: r.t.programs.path, HOME: r.t.fakeHome, TMPDIR: r.t.root, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", IMPRNT_HUB_FAKES: "1",
      ...(process.env.IMPRNT_HUB_TEST_PORT ? { IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT } : {}) },
    stdout: "ignore", stderr: "pipe",
  });
  onDone(async () => { child.kill("SIGKILL"); await child.exited; });
  let running: Part[] | undefined;
  for (let i = 0; i < 300; i++) {
    try { running = JSON.parse(readFileSync(marker, "utf8")); break; } catch {}
    await Bun.sleep(10);
  }
  expect(running).toBeDefined();
  r.parts.up = new Set(running);
  expect(await r.parts.running("chats")).toBe(false);
  expect(await r.parts.running("repair")).toBe(true);
  // While the updater holds its lock, repair neither starts chats nor launches another update.
  await superPass(r.deps, r.state);
  expect(r.parts.calls).toEqual([]);
  child.kill("SIGKILL");
  await child.exited;
  const commands: string[][] = [];
  let recovery: Promise<void> | null = null;
  r.parts.startUpdate = async () => {
    recovery = runUpdate({ home: r.t.home, sql: r.sql, machine: r.t.machine, clock: r.t.clock, log: r.t.log, services: r.parts,
      runner: { run: async (c) => { commands.push(c); return 0; } }, version: () => "1.0.0" });
  };
  await superPass(r.deps, r.state);
  await recovery;
  expect((await r.sql`select state, cause from updates`)[0]).toEqual({ state: "failed", cause: { key: "updateCauseInterrupted" } });
  expect(commands).toEqual([restoreCommand("1.0.0")]);
  expect(await r.parts.running("chats")).toBe(true);
  expect(await r.parts.running("board")).toBe(true);
  expect(await r.parts.running("repair")).toBe(true);
  expect(await askUpdate(r.sql, r.t.clock.now())).toEqual([r.t.machine]);
}, SLOW);


test("[IH29][BD50] repair upgrades an old store before recovering an abandoned update", async () => {
  const { repairRig } = await import("../repair/test-repair.ts");
  const { superPass } = await import("../repair/runtime.ts");
  const { ADMIN_LOGIN } = await import("../home.ts");
  const r = await repairRig();
  await r.sql`insert into hub_release (singleton, checked_at, version) values (true, ${r.t.clock.now()}, '1.1.0')`;
  await askUpdate(r.sql, r.t.clock.now());
  await r.sql`update updates set state = 'running'`;
  // An installed store from before the recovery columns, with chats unavailable to migrate it.
  const admin = connect(r.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    // The annotations view reads before_version, which this older store lacks.
    await admin`drop view hub_v1_annotations`;
    await admin`alter table updates drop column before_version, drop column programs`;
  }
  finally { await admin.close(); }
  r.parts.up.delete("chats");
  let recovery: Promise<void> | null = null;
  r.parts.startUpdate = async () => {
    recovery = runUpdate({ home: r.t.home, sql: r.sql, machine: r.t.machine, clock: r.t.clock, log: r.t.log, services: r.parts,
      runner: r.t.runner, version: () => "1.0.0" });
  };
  await superPass(r.deps, r.state);
  await expect(recovery).resolves.toBeUndefined();
  expect((await r.sql`select to_regclass('hub_v1_annotations') is not null as restored`)[0].restored).toBe(true);
  expect((await r.sql`select state, cause from updates`)[0]).toEqual({ state: "failed", cause: { key: "updateCauseInterrupted" } });
  // An old row has no prior-version snapshot: it must not pretend to restore a version it never recorded.
  expect(r.t.runner.ran).toEqual([]);
  await r.pass();
  expect(await r.parts.running("chats")).toBe(true);
  expect(await askUpdate(r.sql, r.t.clock.now())).toEqual([r.t.machine]);
}, SLOW);

test("[IH29][BD50] a press that moves a waiting request to a newer version while its machine reads it: the machine installs the newer one, never the version it read first", async () => {
  const h = await chatHome();
  await offer(h);
  expect(await askUpdate(h.sql, h.t.clock.now())).toEqual([h.t.machine]);
  const ran: string[][] = [];
  let version = "1.0.0";
  let pressed = false;
  // The second press lands after the updater read its request and before it claims it.
  const services: Services = { starts: true, start: async () => "started", stop: async () => {}, startUpdate: async () => {}, programs: async () => [], stopProgram: async () => {}, removeProgram: async () => {},
    running: async (p) => {
      if (!pressed) { pressed = true; expect(await askUpdate(h.sql, h.t.clock.now(), undefined, "1.2.0")).toEqual([h.t.machine]); }
      return p === "repair";
    } };
  const run = () => runUpdate({ home: h.t.home, sql: h.sql, machine: h.t.machine, clock: h.t.clock, log: h.t.log, services, version: () => version,
    runner: { run: async (c) => { ran.push(c); if (c[0] === "npm") version = c.at(-1)!.split("@")[1]!; return 0; } } });
  await run();
  await run();
  expect(ran[0]).toEqual(updateCommand("1.2.0"));
  expect(ran.filter((c) => c[0] === "npm")).toEqual([updateCommand("1.2.0")]);
  expect(await h.sql`select state, target_version, version from updates`).toEqual([{ state: "done", target_version: "1.2.0", version: "1.2.0" }]);
}, SLOW);

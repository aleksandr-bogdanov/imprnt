import { afterEach, expect, test } from "bun:test";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { doneAll } from "../test-home.ts";
import { startSupervisor, stopHeld, storeWhenUp, superPass, type SuperState } from "./runtime.ts";
import { closeMachine, jobsOn, stopAsked } from "../chat/jobs.ts";
import type { Observer } from "./observe.ts";
import { existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { writeJoined } from "../machines/joined.ts";
import { fileLog } from "../log.ts";
import { ADMIN_LOGIN, DATABASE_NAME, machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { migrate, upgradeStore } from "../install.ts";
import { freePort, onDone, testHome } from "../test-home.ts";
import { runCheck } from "../check.ts";
import { repairRig, type RepairRig } from "./test-repair.ts";
import { shownTime } from "../chat/turns.ts";
import { managerServices } from "../service-manager.ts";
import { installFakeManager } from "../test-manager.ts";
import { said } from "../text/said.ts";
import { warnings, type Said } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 60_000;

const set = (r: RepairRig, typed: Record<string, string>) => {
  const saved = saveSettings(r.t.home.settings, typed, readSettings(r.t.home.settings).version);
  if (!saved.ok) throw new Error(saved.line);
};
const repairWarnings = async (r: RepairRig) => (await r.warnings()).filter((w) => w.kind.startsWith("repair-"));
const repaired = async (r: RepairRig) => (await r.history()).filter((h) => lineLike("repairWorked").test(h));

test("[IH17] chats and the supervisor can upgrade the same store at startup", async () => {
  const { t } = await repairRig();
  const admin = connect(t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  onDone(() => admin.close());
  // Hold a function both programs refresh so overlapping updates reach the same catalog row.
  const starts = await admin.begin(async (tx) => {
    await tx`select oid from pg_proc where proname = 'hub_said' for update`;
    const both = Promise.allSettled([upgradeStore(t.home, t.machine), migrate(t.home)]);
    for (let i = 0; i < 200; i++) {
      if ((await tx`select pid from pg_locks where not granted group by pid`).length >= 2) break;
      await Bun.sleep(10);
    }
    return { both };
  });
  expect((await starts.both).filter((s) => s.status === "rejected")).toEqual([]);
}, SLOW);

test("[SR01][SR04][SR02] a stopped part is started in the same pass that found it, by code alone: one history line, no warning", async () => {
  const r = await repairRig();
  r.parts.up.delete("chats");
  await r.pass();
  expect(r.parts.calls).toEqual(["start chats"]);
  expect(await repaired(r)).toEqual([`2026-11-30 09:00: The chats on ${r.t.machine} is stopped, repaired by choosing to start the chats.`]);
  expect(await repairWarnings(r)).toEqual([]);
  // No model ran: a repair is code and the machine's own programs (SR02).
  expect(r.t.engines.calls()).toEqual([]);
  // Running again, nothing more happens.
  r.minutes(1);
  await r.pass();
  expect(r.parts.calls).toEqual(["start chats"]);
}, SLOW);

test("[SR04] the stopped chats run again within a minute on the supervisor's own clock, with one line in the history", async () => {
  const r = await repairRig();
  const runtime = startSupervisor(r.deps);
  try {
    r.parts.up.delete("chats");
    r.minutes(1);
    await runtime.idle();
    expect(await r.parts.running("chats")).toBe(true);
    expect((await repaired(r)).length).toBe(1);
  } finally { await runtime.stop(); }
}, SLOW);

test("[X08] with a permission off the Hub leaves the problem and warns instead; switched on, it repairs and the warning goes", async () => {
  const r = await repairRig();
  set(r, { ownPrograms: "off" });
  r.parts.up.delete("chats");
  await r.pass();
  expect(r.parts.calls).toEqual([]);
  expect(await repairWarnings(r)).toEqual([{ kind: "repair-off", text: line("repairPermissionOff", { Problem: `The chats on ${r.t.machine} is stopped`, repair: "start the chats" }), facts: [] }]);
  const [off] = await r.sql`select todo from warnings where kind = 'repair-off'` as { todo: Said }[];
  expect(said(off!.todo)).toBe(line("repairOffTodo", { setting: line("settingOwnPrograms") }));
  r.minutes(1);
  await r.pass();
  expect(r.parts.calls).toEqual([]);
  expect((await repairWarnings(r)).length).toBe(1);
  set(r, { ownPrograms: "on" });
  r.minutes(1);
  await r.pass();
  expect(r.parts.calls).toEqual(["start chats"]);
  expect(await repairWarnings(r)).toEqual([]);
  // The permission is a row of the Board's settings, on by default (X08).
  expect(readSettings(r.t.home.settings).settings.stuckWork).toBe("on");
}, SLOW);

test("[SR30][SR11][SR12] three tries, at once, after 5 and after 30 minutes; the last failed one is one warning with its tries in the fold; then once per check run", async () => {
  const r = await repairRig();
  r.parts.failing.set("board", "");
  r.parts.up.delete("board");
  const starts = () => r.parts.calls.filter((c) => c === "start board").length;
  await r.pass();
  expect(starts()).toBe(1);
  r.minutes(4);
  await r.pass();
  expect(starts()).toBe(1);
  r.minutes(1);
  await r.pass();
  expect(starts()).toBe(2);
  expect(await repairWarnings(r)).toEqual([]);
  r.minutes(29);
  await r.pass();
  expect(starts()).toBe(2);
  r.minutes(1);
  await r.pass();
  expect(starts()).toBe(3);
  const w = await repairWarnings(r);
  expect(w.length).toBe(1);
  expect(w[0]!.text).toBe(line("repairLastFailed", { Problem: `The Board on ${r.t.machine} is stopped`, repair: "start the Board", n: "3", cause: line("repairCauseStoppedAgain") }));
  expect(w[0]!.facts).toEqual([`Tried to start the Board at 2026-11-30 09:00, 2026-11-30 09:05, 2026-11-30 09:35. Next retry: ${line("repairNextCheck")}.`]);
  // No try between check runs now; the next check run tries once more (SR12).
  r.minutes(10);
  await r.pass();
  expect(starts()).toBe(3);
  r.minutes(25);
  expect((await r.pass()).checked).toBe(true);
  expect(starts()).toBe(4);
  expect((await repairWarnings(r))[0]!.text).toContain("4 times");
  // It works again: the warning goes, the repair is one line.
  r.parts.failing.delete("board");
  r.minutes(60);
  await r.pass();
  expect(await repairWarnings(r)).toEqual([]);
  expect((await repaired(r)).length).toBe(1);
}, SLOW);

test("[SR13] a part that stops after each start: the warning quotes its last error", async () => {
  const r = await repairRig();
  r.parts.failing.set("database", "FATAL: could not bind to its socket");
  r.parts.up.delete("database");
  for (const m of [0, 5, 30]) { r.minutes(m); await r.pass(); }
  const w = await repairWarnings(r);
  expect(w.map((x) => x.text)).toEqual([line("repairStopsEachStart", { Part: "The database", line: "FATAL: could not bind to its socket" })]);
  expect(w[0]!.facts[0]).toBe(line("repairLastFailed", { Problem: `The database on ${r.t.machine} is stopped`, repair: "start the database", n: "3", cause: line("repairCauseStoppedAgain") }));
}, SLOW);

test("[SR11] the database's tries while the store did not answer reach it with their times and last cause, also when the database came back without self-repair", async () => {
  const r = await repairRig();
  // The store does not answer while the database is down.
  let down = true;
  const store = r.deps.db;
  r.deps.db = async () => (down ? null : await store());
  // What the store holds of them as this pass looks whether the database runs, after it answered.
  const seen: { text: string; facts: string[] }[][] = [];
  const running = r.parts.running.bind(r.parts);
  r.parts.running = async (p) => { if (!down && p === "database") seen.push(await repairWarnings(r)); return await running(p); };
  const outage = async (then: () => void) => {
    r.parts.failing.set("database", "FATAL: could not bind to its socket");
    r.parts.up.delete("database");
    down = true;
    const at: string[] = [];
    for (const m of [60, 5, 30]) { r.minutes(m); at.push(shownTime(r.t.clock.now(), "UTC")); await r.pass(); }
    r.parts.failing.delete("database");
    then();
    down = false;
    seen.length = 0;
    r.minutes(60);
    await r.pass();
    return at;
  };
  set(r, { timeZone: "UTC" });
  // Started by something else: the next pass finds it running, and the three tries go into the store before they are forgotten.
  const at = await outage(() => r.parts.up.add("database"));
  expect(r.parts.calls.filter((c) => c === "start database").length).toBe(3);
  const warned = { text: line("repairStopsEachStart", { Part: "The database", line: "FATAL: could not bind to its socket" }), facts: [
    line("repairLastFailed", { Problem: `The database on ${r.t.machine} is stopped`, repair: "start the database", n: "3", cause: line("repairCauseStoppedAgain") }),
    line("repairRecord", { repair: "start the database", times: at.join(", "), time: line("repairNextCheck") })] };
  expect(seen.some((w) => JSON.stringify(w) === JSON.stringify([{ kind: "repair-failed", ...warned }]))).toBe(true);
  expect(await repairWarnings(r)).toEqual([]);
  expect((await r.history()).filter((h) => h.startsWith("Resolved: "))).toEqual([`Resolved: ${warned.text}`]);
  expect(await r.sql`select 1 from repairs where part = 'database'`).toEqual([]);
  // Again, and the next try, the Hub's own at the check run, works: the three were in the store before its line.
  await outage(() => {});
  expect(r.parts.calls.filter((c) => c === "start database").length).toBe(7);
  expect((await r.history()).filter((h) => h.startsWith("Resolved: "))).toEqual([`Resolved: ${warned.text}`, `Resolved: ${warned.text}`]);
  expect((await r.history()).filter((h) => h.includes("repaired by choosing to start the database"))).toHaveLength(1);
  expect(await r.sql`select 1 from repairs where part = 'database'`).toEqual([]);
}, SLOW);

test("[SR04][SR11] a stop that fails while the manager's state cannot be read is a failure, never a program gone; the manager's own words are the repair's cause", async () => {
  const r = await repairRig();
  const fake = installFakeManager(r.t.bin, join(r.t.root, "manager"));
  const hub = { bun: process.execPath, cli: "/opt/hub/cli.ts" };
  // A Linux manager that lists a stray, refuses to stop it, and then cannot say what it holds.
  const linux = managerServices({ platform: "linux", home: r.t.home, hub, programs: r.t.programs, clock: r.t.clock, run: async (a) => {
    if (a[1] === "list-units") return { code: 0, out: "imprnt.hub.voice.service loaded active running Voice\n", err: "" };
    if (a[1] === "stop") return { code: 1, out: "", err: "Failed to stop imprnt.hub.voice.service: Access denied" };
    // It still names the stray's definition in this home, so the stray is this home's to stop.
    if (a[1] === "show" && a[3] === "FragmentPath") return { code: 0, out: join(r.t.home.services, "imprnt.hub.voice.service") + "\n", err: "" };
    if (a[1] === "show") return null;
    return { code: 0, out: "active\n", err: "" };
  } });
  await expect(linux.stopProgram("imprnt.hub.voice")).rejects.toThrow("Failed to stop voice: Access denied");
  // The installed helper's refusal is its catalog line (IH04); an unreadable state is refused in the manager's own words.
  const mac = managerServices({ platform: "darwin", home: r.t.home, hub, programs: r.t.programs, clock: r.t.clock, uid: 501, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  await mac.register!("chats");
  fake.set({ loaded: { "imprnt.hub.chats": { running: true, file: join(fake.daemons, "imprnt.hub.chats.plist") } },
    failures: { bootout: { code: 5, err: "Boot-out failed: 5: Input/output error" } } });
  await expect(mac.stopProgram("imprnt.hub.chats")).rejects.toThrow(lineLike("repairCauseHelperControl"));
  fake.set({ ...fake.state(), failures: { print: { code: 5, err: "Cannot read service state" } } });
  const before = fake.calls().length;
  await expect(mac.stopProgram("imprnt.hub.chats")).rejects.toThrow("Cannot read service state");
  expect(fake.calls().slice(before).some((c) => c[0] === "launchctl" && c[1] === "bootout")).toBe(false);
  // Through self-repair: the stray's stop failed, with the manager's own words as its cause.
  r.deps.services = linux;
  await r.pass();
  const rows = await r.sql`select cause from repairs where kind = 'program-stray'` as { cause: Said }[];
  expect(rows.map((x) => String(said(x.cause)))).toEqual(["the service manager reported: Failed to stop voice: Access denied"]);
}, SLOW);

test("[SR16][IH16] self-repair on a Mac whose service helper is missing, with no terminal for the password, says to run the install again at that machine's terminal", async () => {
  const r = await repairRig();
  set(r, { repairTries: "2", repairWaits: "1" });
  const fake = installFakeManager(r.t.bin, join(r.t.root, "manager"));
  onDone(() => fake.powerOff());
  // No helper was ever set up, and sudo has no terminal to ask on, as for a service the boot started.
  fake.set({ ...fake.state(), noTerminal: true });
  r.deps.services = managerServices({ platform: "darwin", home: r.t.home, hub: { bun: process.execPath, cli: "/opt/hub/cli.ts" }, programs: r.t.programs, clock: r.t.clock, uid: 501, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  await r.pass();
  r.minutes(1);
  await r.pass();
  const failed = (await warnings(r.sql)).filter((w) => w.kind === "repair-failed");
  expect(failed.length).toBeGreaterThan(0);
  for (const w of failed) {
    expect(said(w.what)).toContain(`Last error: ${line("repairCausePassword")}.`);
    expect(String(said(w.todo))).toBe(line("repairHelperTodo"));
  }
}, SLOW);

test("[SR30] the tries and their waits are settings", async () => {
  const r = await repairRig();
  set(r, { repairTries: "2", repairWaits: "1" });
  r.parts.failing.set("board", "");
  r.parts.up.delete("board");
  await r.pass();
  r.minutes(1);
  await r.pass();
  expect(r.parts.calls.filter((c) => c === "start board").length).toBe(2);
  expect((await repairWarnings(r))[0]!.text).toContain("2 times");
}, SLOW);

test("[SR14] the same repair on one part working 6 times in one day is one warning that says 6 times today; it goes the first day it works fewer times", async () => {
  const r = await repairRig({ start: "2026-11-30T06:00:00Z" });
  set(r, { timeZone: "UTC" });
  for (let i = 0; i < 6; i++) {
    r.parts.up.delete("chats");
    await r.pass();
    r.minutes(10);
  }
  expect((await repaired(r)).length).toBe(6);
  expect(await repairWarnings(r)).toEqual([{ kind: "repair-often", text: line("repairTooOften", { Part: "The chats", machine: r.t.machine, n: "6", repair: "start the chats" }), facts: [] }]);
  // The next day: once only, fewer than the setting, and the day after that the warning goes with one line.
  r.minutes(24 * 60);
  const today = async () => (await warnings(r.sql)).find((w) => w.kind === "repair-often")?.what.slots?.n;
  await r.pass();
  expect(await today()).toBe(0);
  r.parts.up.delete("chats");
  await r.pass();
  expect(await today()).toBe(1);
  r.minutes(24 * 60);
  await r.pass();
  expect(await repairWarnings(r)).toEqual([]);
  expect((await r.history()).some((h) => h.endsWith(line("repairTooOftenGone", { time: "", part: "the chats", machine: r.t.machine, repair: "start the chats", limit: "5" })))).toBe(true);
}, SLOW);

test("[SR32][SR04] a stray program with the Hub's name is stopped and its file kept, at every later pass too; a part's own definition this machine does not run is removed", async () => {
  const r = await repairRig({ listen: "127.0.0.1" });
  // This fixture's joined address reaches its own lane database, including the supervisor's update lock.
  // An added machine runs the chats and the self-repair only: a Board definition left from before it joined is left over.
  writeJoined(r.t.home, { machine: r.t.machine, main: "127.0.0.1", board: 1 });
  r.parts.others = [
    { label: "imprnt.hub.voice", running: true, file: "/x/imprnt.hub.voice.plist" },
    { label: "imprnt.hub.board", running: false, file: join(r.t.home.services, "imprnt.hub.board.plist") },
    { label: "com.other.thing", running: true, file: null },
  ];
  r.parts.up.delete("board");
  r.parts.up.delete("database");
  await r.pass();
  expect(r.parts.calls.sort()).toEqual(["remove imprnt.hub.board", "stop imprnt.hub.voice"]);
  // The stray stays stopped with its file, and nothing of a later pass removes it.
  for (let i = 0; i < 3; i++) { r.minutes(60); await r.pass(); }
  expect(r.parts.calls.sort()).toEqual(["remove imprnt.hub.board", "stop imprnt.hub.voice"]);
  expect(r.parts.others.map((o) => [o.label, o.running, o.file])).toEqual([["imprnt.hub.voice", false, "/x/imprnt.hub.voice.plist"], ["com.other.thing", true, null]]);
  const lines = await repaired(r);
  expect(lines.length).toBe(2);
  // Named by its own part of the label: never a service's name (X03).
  expect(lines.join("\n")).not.toContain("imprnt.hub");
}, SLOW);

test("[SR04][SR08] the supervisor needs no database: it starts a stopped one before asking it, and makes a missing one by its install step", async () => {
  const t = testHome();
  const store = storeWhenUp(t.home, t.machine);
  onDone(() => store.close());
  let asked = 0;
  // The database through the fake seam's own Postgres; every other part taken as running and registered, so no Hub program starts here.
  const services = { ...t.services, registered: async (p: "database" | "board" | "chats" | "repair") => p === "database" ? await t.services.registered!(p) : true, running: async (p: "database" | "board" | "chats" | "repair") => (p === "database" ? await t.services.running(p) : true) };
  const deps = { home: t.home, db: async () => { asked++; return await store.db(); }, clock: t.clock, machine: t.machine, log: fileLog(t.home, t.clock), services, tailscale: t.tailscale, programs: t.programs };
  const st: SuperState = { since: t.clock.now(), checkedAt: null, slow: null };
  // Nothing is installed: no cluster and no database. The pass makes it, starts it, and only then asks it.
  expect(existsSync(join(t.home.data, "PG_VERSION"))).toBe(false);
  await superPass(deps, st);
  await st.slow?.done;
  expect(existsSync(join(t.home.data, "PG_VERSION"))).toBe(true);
  expect(await t.services.running("database")).toBe(true);
  expect(asked).toBe(1);
  const sql = (await store.db())!;
  expect((await sql`select what from history` as { what: { key: string } }[]).map((h) => h.what.key)).toContain("repairWorked");
  // Stopped behind its back: the next pass starts it again before the store is asked.
  await t.services.stop("database");
  t.clock.advance(60_000);
  await superPass(deps, st);
  await st.slow?.done;
  expect(await t.services.running("database")).toBe(true);
  expect((await (await store.db())!`select count(*)::int as n from history where what->>'key' = 'repairWorked'` as { n: number }[])[0]!.n).toBe(2);
}, SLOW);

test("[SR03] each machine's Hub runs its own check every Check every minutes on the Hub's clock", async () => {
  const r = await repairRig();
  const checks = async () => (await r.sql`select count(*)::int as n from checks where machine = ${r.t.machine}` as { n: number }[])[0]!.n;
  // Its own first pass runs its check, whatever check ran last; the next is due Check every minutes after it.
  const first = await checks();
  expect((await r.pass()).checked).toBe(true);
  expect(await checks()).toBe(first + 1);
  r.minutes(59);
  expect((await r.pass()).checked).toBe(false);
  r.minutes(1);
  expect((await r.pass()).checked).toBe(true);
  expect(await checks()).toBe(first + 2);
  // Another check, such as the Board's, in between does not stand in for this one's.
  r.minutes(59);
  await runCheck({ home: r.t.home, tailscale: r.t.tailscale, clock: r.t.clock, machine: r.t.machine, log: r.t.log, programs: r.t.programs });
  r.minutes(1);
  expect((await r.pass()).checked).toBe(true);
  r.minutes(59);
  expect((await r.pass()).checked).toBe(false);
  r.minutes(1);
  expect((await r.pass()).checked).toBe(true);
  expect(await checks()).toBe(first + 5);
  set(r, { checkEvery: "10" });
  r.minutes(10);
  expect((await r.pass()).checked).toBe(true);
}, SLOW);

test("[X08] each repair reads its permission as it acts: one switched off while an earlier repair of the same pass runs is left, with its warning", async () => {
  const r = await repairRig();
  r.parts.up.delete("board");
  r.parts.up.delete("chats");
  // Starting the Board takes a while, and meanwhile the household switches Its own programs off.
  const start = r.parts.start.bind(r.parts);
  r.parts.start = async (p) => { if (p === "board") set(r, { ownPrograms: "off" }); return await start(p); };
  await r.pass();
  expect(r.parts.calls).toEqual(["start board"]);
  expect((await repairWarnings(r)).map((w) => w.kind)).toEqual(["repair-off"]);
}, SLOW);

test("[SR25][IH17] a new version's self-repair applies its tables and keeps every machine's verifier as it first reaches the store", async () => {
  const r = await repairRig();
  // A table of this version missing, as an older version's store has it, and a machine's verifier not kept yet.
  const admin = connect(r.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  onDone(() => admin.close({ timeout: 0 }));
  await admin`drop table health_samples cascade`;
  await admin`delete from login_verifiers`;
  await r.pass();
  expect((await admin`select to_regclass('health_samples') as t`)[0].t).not.toBeNull();
  expect((await admin`select login from login_verifiers`).map((x: { login: string }) => x.login)).toContain(machineLogin(r.t.machine));
}, SLOW);

test("[SR03][IH30] self-repair's slow work is a job of the machine its supervisor holds: the chats leave it, a retirement's stop ends its work before the job counts as stopped, and a closed machine starts none", async () => {
  const r = await repairRig();
  // Slow work that runs until its stop: a look of a check run.
  let began!: () => void;
  const running = new Promise<void>((res) => { began = res; });
  let ended = false;
  let stoppedFirst: unknown = "not yet";
  const slow: Observer = {
    kinds: ["test-slow"],
    async look(o) {
      began();
      await new Promise<void>((res) => { if (o.signal?.aborted) return res(); o.signal?.addEventListener("abort", () => res(), { once: true }); });
      stoppedFirst = (await o.sql`select stopped_at from jobs where kind = 'repair'`)[0]?.stopped_at;
      ended = true;
      return [];
    },
  };
  r.deps.slow = [slow];
  await superPass(r.deps, r.state);
  await running;
  expect(await r.sql`select chat, held_by, cancellable from jobs where kind = 'repair' and stopped_at is null`).toEqual([{ chat: null, held_by: "repair", cancellable: false }]);
  expect(await jobsOn(r.sql, r.t.machine)).toBe(1);
  // A retirement asks every job of the machine to stop and admits none after (IH30).
  await closeMachine(r.sql, r.t.machine, true);
  // The chats' stop leaves a job the supervisor holds to it: its work still runs, and it is not recorded stopped.
  const ends: Promise<unknown>[] = [];
  await stopAsked(r.sql, r.t.machine, () => r.t.clock.now(), async () => {}, (w) => ends.push(w));
  await Promise.all(ends);
  expect(ended).toBe(false);
  expect(await jobsOn(r.sql, r.t.machine)).toBe(1);
  // The supervisor's own stop ends the work, and only then is the job stopped, so the retirement waits for it.
  await stopHeld(r.deps);
  expect(ended).toBe(true);
  expect(stoppedFirst).toBeNull();
  expect(await jobsOn(r.sql, r.t.machine)).toBe(0);
  await r.state.slow?.done;
  // A machine being retired starts no slow work.
  ended = false;
  r.minutes(60);
  await superPass(r.deps, r.state);
  await r.state.slow?.done;
  expect((await r.sql`select count(*)::int as n from jobs where kind = 'repair'`)[0].n).toBe(1);
  expect(ended).toBe(false);
}, SLOW);


test("[IH20] repair refuses a stopped wide-listening database before starting any service", async () => {
  const t = testHome();
  await t.install();
  await t.services.stop("database");
  appendFileSync(join(t.home.data, "postgresql.auto.conf"), "\nlisten_addresses = '*'\n");
  let starts = 0;
  const services = { ...t.services, start: async (p: Parameters<typeof t.services.start>[0]) => { starts++; return await t.services.start(p); } };
  const st: SuperState = { since: t.clock.now(), checkedAt: null, slow: null };
  await expect(superPass({ home: t.home, db: async () => null, clock: t.clock, machine: t.machine, log: t.log, services, tailscale: t.tailscale, programs: t.programs }, st)).rejects.toThrow("IH20");
  expect(starts).toBe(0);
  expect(await t.services.running("database")).toBe(false);
}, SLOW);


test("[IH20] repair refuses a running wide listener even when its configuration is safe", async () => {
  const r = await repairRig();
  r.parts.up.delete("chats");
  let inspected = false;
  // Store seam: model SHOW from a server still running on its old addresses. The real test cluster stays socket-only.
  const store = new Proxy(r.sql, { apply(target, self, args) {
    if (String(args[0]).trim() === "show listen_addresses") { inspected = true; return Promise.resolve([{ listen_addresses: "*" }]); }
    return Reflect.apply(target, self, args);
  } });
  r.deps.db = async () => store;
  await expect(r.pass()).rejects.toThrow("IH20");
  expect(inspected).toBe(true);
  expect(r.parts.calls).toEqual([]);
}, SLOW);


test("[IH10][IH20] added startup judges the database by its main machine and has no local Board", async () => {
  const { refuseListeners } = await import("../listen.ts");
  const r = await repairRig();
  // Only the fake SHOW response names this address; the cluster itself stays socket-only.
  const main = "100.64.0.7";
  writeJoined(r.t.home, { machine: r.t.machine, main, board: freePort() });
  set(r, { address: main });
  let listening = main;
  const store = new Proxy(r.sql, { apply(target, self, args) {
    if (String(args[0]).trim() === "show listen_addresses") return Promise.resolve([{ listen_addresses: listening }]);
    return Reflect.apply(target, self, args);
  } });
  expect((await refuseListeners(r.t.home, r.t.machine, "100.64.0.8", store)).database).toContain(main);
  listening = "*";
  await expect(refuseListeners(r.t.home, r.t.machine, "100.64.0.8", store)).rejects.toThrow("IH20");
}, SLOW);

import { fileDoor } from "./test-transfer.ts";
import { FileChannel, fileSockets } from "./transfer.ts";
import { sessionTurns, type Call } from "../engines/test-engine.ts";
import { afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import { household, otherMachine, ownTurn, read, tool, until } from "../chat/test-lifecycle.ts";
import { OPUS, setting, type ChatHome } from "../chat/test-chats.ts";
import { openRecord } from "../chat/cutoff.ts";
import { presetId, type Preset } from "../engines/presets.ts";
import { bootId } from "../machine.ts";
import { twoMachines } from "../machines/test-machines.ts";
import { testBoard } from "../board/test-board.ts";
import { doneAll, onDone } from "../test-home.ts";
import { readSettings } from "../settings/settings.ts";
import { joinedTo, writeJoined } from "../machines/joined.ts";
import { request } from "../chat/lifecycle.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { recordLeft } from "../chat/cutoff.ts";
import { ADMIN_LOGIN, DATABASE_NAME } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { stopWorker } from "./workers.ts";
import { markerGone, TURN_MARKER } from "../engines/process-tree.ts";

afterEach(doneAll, 60_000);
const SLOW = 240_000;

const WORKER = "You are worker";
const REPORT = "The report of your worker";
const KEYED: Preset = { engine: "opencode", model: "qwen/qwen3-coder", provider: "openrouter", effort: "default", pays: "key", key: "openrouter" };
const NOON = new Date("2026-11-30T12:00:00Z");
const workers = async (sql: ChatHome["sql"]) => await sql`select * from workers order by id` as any[];
const start = (task: string, more: Record<string, unknown> = {}) => ({ call: { server: "hub", tool: "hub_worker", arguments: { action: "start", task, ...more } } });
const reportOf = async (sql: ChatHome["sql"], w: { id: number }) => (await sql`select * from messages where platform_id = ${`worker-${w.id}`}`)[0];
const promptOf = (h: ChatHome, c: Call) => c.session ? sessionTurns(h.t.engines.dir, c.pid).join("\n") : c.engine === "opencode" ? c.args.at(-1)! : c.stdin;

/** A statement the store's owner runs, such as a trigger a test puts in the way of a write. */
async function asOwner(h: ChatHome, statement: string): Promise<void> {
  const admin = connect(h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try { await admin.unsafe(statement); } finally { await admin.close(); }
}

/** A process group this test may signal: a whole number above 1 that is not this process. */
const owned = (pid: unknown): number => { const n = Number(pid); return Number.isInteger(n) && n > 1 && n !== process.pid ? n : 0; };
const running = (pid: number) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

/** An engine's launch gate that a Hub which died left running, as a Hub starts one: Bun in its own group, carrying the
 * launch's marker, with the launch row the Hub saved before starting it and an owning Hub process that has since gone. */
async function leftRunning(h: ChatHome, launch: { boot: string; job: number; record: number }): Promise<number> {
  const marker = crypto.randomUUID();
  const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 60000)"], { env: { HOME: h.t.fakeHome, [TURN_MARKER]: marker }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
  const pid = owned(child.pid);
  onDone(async () => { if (pid) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } });
  expect(pid).toBeGreaterThan(1);
  while (markerGone(marker)) await Bun.sleep(10);
  const owner = Bun.spawn(["/usr/bin/true"], { env: { HOME: h.t.fakeHome } });
  await owner.exited;
  await h.sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
              values (${marker}, ${h.t.machine}, ${launch.boot}, ${owner.pid}, ${pid}, ${launch.job}, ${launch.record})`;
  return pid;
}

/** Files of a chat's folder in a home, by their names. */
const filesOf = (home: { files: string }, chat: number) => { const dir = join(home.files, String(chat)); return existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String) : []; };

/** Polls without moving the clock, so no tick of the Hub runs meanwhile. */
async function meanwhile(ok: () => Promise<boolean> | boolean, tries = 1000): Promise<boolean> {
  for (let i = 0; i < tries; i++) { if (await ok()) return true; await Bun.sleep(20); }
  return await ok();
}

test("[WK14][WK31] a worker works in its own folder on its machine, never its chat's; when it finishes its own folder is removed as Finished helpers says, and its report, commands and cost stay", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cost: 0.5, cases: [{ when: WORKER, steps: [{ tool: "Bash", input: { command: "make draft" } }, { write: "draft.txt" }, { text: "Drafted." }] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [start("Draft")] });
  h.discord.say(recipes.place, "111", "Have a worker draft it");
  expect(await until(h, async () => (await workers(h.sql))[0]?.reported && (await workers(h.sql))[0].folder === null, 90)).toBe(true);
  const call = h.t.engines.calls().find((c) => c.stdin.includes(WORKER))!;
  const chatCall = h.t.engines.calls().find((c) => c.stdin.includes("draft it"))!;
  // Its own folder in the work folder of the machine it ran on, named for its chat: not the chat's turn's, nor the chat's files.
  expect(call.cwd.startsWith(h.t.work)).toBe(true);
  expect(basename(call.cwd).startsWith(`${recipes.id}-`)).toBe(true);
  expect(call.cwd).not.toBe(chatCall.cwd);
  expect(call.cwd.startsWith(h.t.home.files)).toBe(false);
  // Finished, with Finished helpers on: its own folder is gone; what it reported, ran and cost is kept.
  expect(existsSync(call.cwd)).toBe(false);
  const w = (await workers(h.sql))[0];
  expect(w.folder).toBeNull();
  expect(w.result).toBe("Drafted.");
  expect((await h.sql`select events from turn_records where id = ${w.record}`)[0].events.some((e: any) => e.kind === "tool" && e.input?.command === "make draft")).toBe(true);
  expect(Number((await h.sql`select cost from turns where worker = ${w.id}`)[0].cost)).toBe(0.5);
  // With Finished helpers off, a finished worker's own folder stays.
  setting(h, { finishedHelpers: "off" });
  h.discord.say(recipes.place, "111", "Another draft");
  expect(await until(h, async () => (await workers(h.sql))[1]?.reported, 90)).toBe(true);
  await h.run(2);
  const kept = h.t.engines.calls().filter((c) => c.stdin.includes(WORKER))[1]!;
  expect(existsSync(join(kept.cwd, "draft.txt"))).toBe(true);
  expect((await workers(h.sql))[1].folder).toBe(basename(kept.cwd));
}, SLOW);

test("[WK32] a worker on another machine makes a file: once it ends the file is in its chat's own folder on the chat's machine, the report names where, and its own folder is gone", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  x.a.engines.script({ steps: [{ write: "output/soups.pdf" }, { text: "Made the PDF." }] });
  x.h.script({ cases: [{ when: REPORT, steps: [{ text: "Your PDF is ready." }] }], steps: [start("Make a PDF of soups", { machine: "attic" })] });
  x.h.discord.say(recipes.place, "111", "Have a worker on the attic make a PDF");
  expect(await x.until(async () => !!(await x.h.sql`select 1 from messages where kind = 'worker' and answer is not null`).length, 120)).toBe(true);
  const w = (await workers(x.h.sql))[0];
  expect(w.machine).toBe("attic");
  const [f] = await x.h.sql`select * from worker_files where worker = ${w.id}`;
  expect(f.name).toBe("soups.pdf");
  // In the chat's own folder on the main machine, where the chat runs.
  expect(f.placed.startsWith(join(x.h.t.home.files, String(recipes.id)))).toBe(true);
  expect(basename(f.placed)).toBe("soups.pdf");
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
  const report = await reportOf(x.h.sql, w);
  expect(report.text).toBe(`Made the PDF.\n\nFiles from worker ${w.name}, now in this chat's folder: ${f.placed}`);
  // The worker's own folder on the attic is gone.
  const call = x.a.engines.calls().find((c) => c.stdin.includes(WORKER))!;
  expect(existsSync(call.cwd)).toBe(false);
  expect(call.cwd.startsWith(x.a.work)).toBe(true);
}, SLOW);

test("[WK32] a worker on the main machine makes a file for a chat on the added machine: the chat's machine fetches it into its own folder before the report comes", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  await x.run(2);
  x.h.script({ steps: [{ write: "output/plan.txt" }, { text: "Planned." }] });
  const ctx = await ownTurn(x.h, loft.id, x.mara.id);
  expect((await tool(ctx, "hub_worker", { action: "start", task: "Plan", machine: x.h.t.machine })).refused).toBe(false);
  expect(await x.until(async () => !!(await reportOf(x.h.sql, (await workers(x.h.sql))[0] ?? { id: 0 })), 120)).toBe(true);
  const w = (await workers(x.h.sql))[0];
  const [f] = await x.h.sql`select * from worker_files where worker = ${w.id}`;
  expect(f.placed.startsWith(join(x.a.home.files, String(loft.id)))).toBe(true);
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
  expect((await reportOf(x.h.sql, w)).text).toBe(`Planned.\n\nFiles from worker ${w.name}, now in this chat's folder: ${f.placed}`);
}, SLOW);

test("[WK32] a hand-over to a main machine that does not answer holds up nothing else on the worker's machine: it gives up at its deadline, is tried again, and the report comes once the file is there", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  // The attic's calls to the main machine go to a Board that never answers.
  const stall = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Promise<Response>(() => {}) });
  onDone(async () => { stall.stop(true); });
  const board = joinedTo(x.a.home)!.board;
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: stall.port! });
  x.a.engines.script({ cases: [{ when: "Second", steps: [{ text: "Second done." }] }], steps: [{ write: "output/list.txt" }, { text: "First done." }] });
  const ctx = await ownTurn(x.h, recipes.id, x.mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "First", machine: "attic" });
  expect(await x.until(async () => (await workers(x.h.sql))[0]?.state === "done", 60)).toBe(true);
  const first = (await workers(x.h.sql))[0];
  // Another worker on the attic starts and ends meanwhile.
  await tool(ctx, "hub_worker", { action: "start", task: "Second", machine: "attic" });
  expect(await x.until(async () => !!(await reportOf(x.h.sql, (await workers(x.h.sql))[1] ?? { id: 0 })), 60)).toBe(true);
  expect(await reportOf(x.h.sql, first)).toBeUndefined();
  // Its deadline passes: the hand-over gives up, and is tried again once the Board answers.
  x.h.t.clock.advance(61_000);
  expect(await x.until(async () => !!(await x.h.sql`select cause from worker_files where worker = ${first.id}`)[0]?.cause, 20)).toBe(true);
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board });
  // A try already on its way to the Board that does not answer ends at its own deadline first.
  expect(await x.until(async () => !!(await reportOf(x.h.sql, first)), 150)).toBe(true);
  const [f] = await x.h.sql`select * from worker_files where worker = ${first.id}`;
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
  expect((await reportOf(x.h.sql, first)).text).toBe(`First done.\n\nFiles from worker ${first.name}, now in this chat's folder: ${f.placed}`);
}, SLOW);

test("[WK35][WK33] a worker on another machine stopped on the Board: its file is copied to the chat's folder, the report names where and that its own folder is kept 7 days, then it is removed", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  x.a.engines.script({ steps: [{ write: "output/half.txt" }, { start: "Bash", input: { command: "sleep 600" } }] });
  // The attic writes dates in the household's zone once its copy of the settings is there.
  expect(await x.until(() => readSettings(x.a.home.settings).settings.timeZone === "UTC", 30)).toBe(true);
  const ctx = await ownTurn(x.h, recipes.id, x.mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Half a job", machine: "attic" });
  expect(await x.until(async () => (await workers(x.h.sql))[0]?.state === "working" && x.a.engines.calls().some((c) => existsSync(join(c.cwd, "output", "half.txt"))), 60)).toBe(true);
  const w = (await workers(x.h.sql))[0];
  await x.board.post(`/workers/${w.id}/stop`, {});
  expect(await x.until(async () => !!(await reportOf(x.h.sql, w)), 60)).toBe(true);
  const after = (await workers(x.h.sql))[0];
  expect(after.state).toBe("stopped");
  const [f] = await x.h.sql`select * from worker_files where worker = ${w.id}`;
  expect(f.placed.startsWith(join(x.h.t.home.files, String(recipes.id)))).toBe(true);
  const until = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }).format(new Date(after.keep_until));
  expect(new Date(after.keep_until).getTime() - new Date(after.ended_at).getTime()).toBe(7 * 86_400_000);
  expect((await reportOf(x.h.sql, w)).text).toBe(`Worker ${w.name} was stopped on the Board before it finished, so it has no result. What it had already done was not undone. Start a new worker if the job is still needed.\n\nFiles from worker ${w.name}, now in this chat's folder: ${f.placed}. Its own folder on attic is kept until ${until}.`);
  const own = join(x.a.work, after.folder);
  expect(existsSync(join(own, "output", "half.txt"))).toBe(true);
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
  // Kept for the Failed helper files kept time, then removed on the clock.
  x.h.t.clock.advance(7 * 86_400_000 - 60_000);
  await x.run(2);
  expect(existsSync(own)).toBe(true);
  x.h.t.clock.advance(120_000);
  expect(await x.until(() => !existsSync(own), 10)).toBe(true);
  expect((await workers(x.h.sql))[0].folder).toBeNull();
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
}, SLOW);

test("[WK20] a worker cut off, its Hub gone with it, ends as failed once its engine is shown gone: it never carries on by itself, its files go to its chat and its own folder is kept", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  // What a process that died left: a worker taken, its job, its record handed over to an engine that is gone now.
  const dead = Bun.spawn(["true"]);
  await dead.exited;
  const at = h.t.clock.now();
  const [w] = await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at, started_at, output_at)
                          values (${recipes.id}, 'recipes-moss', 'Cut short', ${presetId(OPUS)}, 'opus', ${h.t.machine}, ${mara.id}, 'working', ${at}, ${at}, ${at}) returning *`;
  const [job] = await h.sql`insert into jobs (chat, kind, label, machine, started_at) values (${recipes.id}, 'worker', 'the worker recipes-moss', ${h.t.machine}, ${at}) returning id`;
  const record = await openRecord(h.sql, { owner: "worker", message: null, chat: recipes.id, job: Number(job.id), machine: h.t.machine, at, preset: OPUS, presetId: presetId(OPUS), model: "opus" });
  const folder = `${recipes.id}-left`;
  mkdirSync(join(h.t.work, folder, "output"), { recursive: true });
  writeFileSync(join(h.t.work, folder, "output", "notes.txt"), "half done\n");
  await h.sql`update turn_records set handed = true, pid = ${dead.pid}, boot = ${await bootId()}, folder = ${folder}, events = ${JSON.stringify([{ kind: "tool", name: "Read", input: { file_path: "x" } }])}::text::jsonb where id = ${record}`;
  await h.sql`update workers set job = ${job.id}, record = ${record}, folder = ${folder} where id = ${w.id}`;
  // A fresh process, as after a restart: the record is not this one's.
  const { recordLeft } = await import("../chat/cutoff.ts");
  recordLeft(record);
  h.script({ cases: [{ when: REPORT, steps: [{ text: "It was cut off." }] }], steps: [{ text: "never" }] });
  await h.start();
  expect(await until(h, async () => !!(await reportOf(h.sql, w))?.answer, 60)).toBe(true);
  const after = (await workers(h.sql))[0];
  expect(after.state).toBe("failed");
  const [f] = await h.sql`select * from worker_files where worker = ${w.id}`;
  expect(readFileSync(f.placed, "utf8")).toBe("half done\n");
  expect((await reportOf(h.sql, w)).text).toContain(`Worker recipes-moss failed before it finished, so it has no result: its session was interrupted and there is nobody to ask whether it should go on.`);
  // Never rerun, nor carried on: no engine ran it again, and no cut-off question was asked.
  expect(h.t.engines.calls().filter((c) => c.stdin.includes(WORKER))).toEqual([]);
  expect(await h.sql`select * from questions where kind = 'cut-off'`).toEqual([]);
  expect(existsSync(join(h.t.work, folder))).toBe(true);
  expect((await h.sql`select stopped_at from jobs where id = ${job.id}`)[0].stopped_at).not.toBeNull();
}, SLOW);

test("[WK36][WK26] while its plan is used up a worker runs on its person's fallback setup, with one line that says so; with no fallback it waits for the plan", async () => {
  const { h, mara } = await household();
  setting(h, { presets: [OPUS, KEYED], household: presetId(OPUS), people: { [String(mara.id)]: { fallback: presetId(KEYED) } } });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.run(2);
  await h.sql`insert into windows (engine, login, name, used, resets_at, read_at) values ('claude-code', 'household', 'five_hour', 100, ${NOON}, ${h.t.clock.now()})`;
  h.script({ steps: [{ text: "Done on the fallback." }] });
  const ctx = await ownTurn(h, recipes.id, mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Plan used up" });
  expect(await until(h, async () => (await workers(h.sql))[0]?.state === "done", 60)).toBe(true);
  const w = (await workers(h.sql))[0];
  expect(w.ran_on).toBe(presetId(KEYED));
  expect(w.preset).toBe(presetId(OPUS));
  const line = `Worker ${w.name} runs on OpenCode qwen/qwen3-coder, because the plan for Claude is used up.`;
  expect(await until(h, () => read(h, recipes.place).includes(line), 10)).toBe(true);
  expect(read(h, recipes.place).filter((l) => l === line)).toHaveLength(1);
  expect(h.t.engines.calls().filter((c) => promptOf(h, c).includes(WORKER)).map((c) => c.engine)).toEqual(["opencode"]);
  // With no fallback set, a worker waits for the plan, and runs on its own setup once the plan is back.
  setting(h, { people: {} });
  await tool(ctx, "hub_worker", { action: "start", task: "Waits for the plan" });
  await until(h, () => false, 5);
  expect((await workers(h.sql))[1].state).toBe("waiting");
  h.t.clock.advance(NOON.getTime() - h.t.clock.now().getTime() + 1000);
  expect(await until(h, async () => (await workers(h.sql))[1].state === "done", 60)).toBe(true);
  expect((await workers(h.sql))[1].ran_on).toBe(presetId(OPUS));
  expect(h.t.engines.calls().filter((c) => promptOf(h, c).includes(WORKER)).map((c) => c.engine)).toEqual(["opencode", "claude-code"]);
  void testBoard;
}, SLOW);

test("[WK32] a worker's files in folders inside its output folder reach its chat under their path there, whole, and are read there after its own folder is gone", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: WORKER, steps: [{ write: "output/images/chart.png" }, { write: "output/notes.txt" }, { text: "Charted." }] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [start("Chart it")] });
  h.discord.say(recipes.place, "111", "Have a worker chart it");
  expect(await until(h, async () => (await workers(h.sql))[0]?.reported && (await workers(h.sql))[0].folder === null, 90)).toBe(true);
  const w = (await workers(h.sql))[0];
  const files = await h.sql`select * from worker_files where worker = ${w.id} order by name`;
  expect(files.map((f: any) => f.name)).toEqual(["images/chart.png", "notes.txt"]);
  expect(files[0].placed.startsWith(join(h.t.home.files, String(recipes.id)))).toBe(true);
  expect(files[0].placed.endsWith(join("images", "chart.png"))).toBe(true);
  const call = h.t.engines.calls().find((c) => c.stdin.includes(WORKER))!;
  expect(existsSync(call.cwd)).toBe(false);
  for (const f of files) expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
  expect((await reportOf(h.sql, w)).text).toBe(`Charted.\n\nFiles from worker ${w.name}, now in this chat's folder: ${files[0].placed}, ${files[1].placed}`);
}, SLOW);

test("[WK32] a file staged on the main machine for a chat whose added machine is away keeps the worker's own folder until it is in the chat's folder; once the chat runs on the main machine, the staged copy is where it is", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  await x.run(2);
  await x.atticServices.stop("chats");
  x.h.script({ cases: [{ when: REPORT, steps: [{ text: "noted" }] }], steps: [{ write: "output/plan.txt" }, { text: "Planned." }] });
  const ctx = await ownTurn(x.h, loft.id, x.mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Plan", machine: x.h.t.machine });
  expect(await x.until(async () => (await workers(x.h.sql))[0]?.state === "done", 60)).toBe(true);
  await x.run(3);
  const w = (await workers(x.h.sql))[0];
  const [f] = await x.h.sql`select * from worker_files where worker = ${w.id}`;
  expect(f.at_main).not.toBeNull();
  expect(f.placed).toBeNull();
  const call = x.h.t.engines.calls().find((c) => c.stdin.includes(WORKER))!;
  expect(existsSync(join(call.cwd, "output", "plan.txt"))).toBe(true);
  expect(await reportOf(x.h.sql, w)).toBeUndefined();
  // The chat runs on the main machine again, as one reopened after its machine was retired.
  await x.h.sql`update chats set machine = ${x.h.t.machine} where id = ${loft.id}`;
  expect(await x.until(async () => !!(await reportOf(x.h.sql, w)) && !existsSync(call.cwd), 30)).toBe(true);
  const [g] = await x.h.sql`select * from worker_files where worker = ${w.id}`;
  expect(g.placed).toBe(f.at_main);
  expect(readFileSync(g.placed, "utf8")).toBe("written by the engine\n");
  expect((await reportOf(x.h.sql, w)).text).toBe(`Planned.\n\nFiles from worker ${w.name}, now in this chat's folder: ${g.placed}`);
}, SLOW);

test("[WK14][WK35] with Finished helpers off, a stopped worker's own folder stays also after the Failed helper files kept time, and its file is in the chat's folder", async () => {
  const { h, mara } = await household();
  setting(h, { finishedHelpers: "off" });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  h.script({ cases: [{ when: WORKER, steps: [{ write: "output/half.txt" }, { start: "Bash", input: { command: "sleep 600" } }] }], steps: [{ text: "ok" }] });
  const ctx = await ownTurn(h, recipes.id, mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Half a job" });
  expect(await until(h, async () => (await workers(h.sql))[0]?.state === "working" && h.t.engines.calls().some((c) => existsSync(join(c.cwd, "output", "half.txt"))), 60)).toBe(true);
  const w = (await workers(h.sql))[0];
  await tool(ctx, "hub_worker", { action: "stop", worker: w.name });
  expect(await until(h, async () => !!(await reportOf(h.sql, w)), 60)).toBe(true);
  const after = (await workers(h.sql))[0];
  const own = join(h.t.work, after.folder);
  const [f] = await h.sql`select * from worker_files where worker = ${w.id}`;
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
  h.t.clock.advance(8 * 86_400_000);
  await h.run(3);
  expect(existsSync(join(own, "output", "half.txt"))).toBe(true);
  expect((await workers(h.sql))[0].folder).toBe(after.folder);
  // Stop cancels the streaming copy with the worker; its retry finishes as a file job before the report is released.
  expect((await h.sql`select count(*)::int as n from jobs where kind = 'file' and stopped_at is null`)[0].n).toBe(0);
}, SLOW);

test("[WK32] a hand-over whose answer stops part way through its body gives up at its deadline too, and is tried again", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  // The main machine's Board answers, then stops in the middle of what it says.
  const stall = Bun.serve<FileChannel>({ port: 0, hostname: "127.0.0.1",
    fetch(req, server) { if (server.upgrade(req, { data: new FileChannel(x.h.t.clock) })) return; return new Response(null, { status: 404 }); },
    websocket: { ...fileSockets, open(ws) { fileSockets.open!(ws); void (async () => {
      const reader = ws.data.stream().getReader();
      while (!(await reader.read()).done) {} // Receive the whole file, but never acknowledge its claim.
    })().catch(() => {}); } },
  });
  onDone(async () => { stall.stop(true); });
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: stall.port! });
  x.a.engines.script({ steps: [{ write: "output/list.txt" }, { text: "Done." }] });
  const ctx = await ownTurn(x.h, recipes.id, x.mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "List", machine: "attic" });
  expect(await x.until(async () => (await workers(x.h.sql))[0]?.state === "done", 60)).toBe(true);
  const w = (await workers(x.h.sql))[0];
  await x.run(2);
  expect((await x.h.sql`select cause from worker_files where worker = ${w.id}`)[0].cause).toBeNull();
  x.h.t.clock.advance(61_000);
  expect(await x.until(async () => !!(await x.h.sql`select cause from worker_files where worker = ${w.id}`)[0].cause, 20)).toBe(true);
}, SLOW);

test("[WK32][CH23] an added machine fetches a staged file as a file job of its chat, and drops its copy when the file's row no longer wants it", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  await x.run(2);
  // The attic's way to the main machine's Board goes through a door the test holds for a staged file's fetch.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const real = joinedTo(x.a.home)!.board;
  const door = fileDoor(real, async req => { if (req.headers.has("x-imprnt-worker-file")) await held; });
  onDone(async () => { release(); door.stop(true); });
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: door.port! });
  x.h.script({ steps: [{ write: "output/plan.txt" }, { text: "Planned." }] });
  const ctx = await ownTurn(x.h, loft.id, x.mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Plan", machine: x.h.t.machine });
  const fileJob = async () => (await x.h.sql`select 1 from jobs where chat = ${loft.id} and kind = 'file' and machine = 'attic' and stopped_at is null`).length > 0;
  expect(await x.until(fileJob, 60)).toBe(true);
  // Another copy came first meanwhile.
  await x.h.sql`update worker_files set placed = '/elsewhere/plan.txt'`;
  release();
  expect(await x.until(async () => !(await fileJob()), 30)).toBe(true);
  const dir = join(x.a.home.files, String(loft.id));
  expect(existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((n) => n.endsWith("plan.txt")) : []).toEqual([]);
}, SLOW);

test("[WK27][CH23] a delete erases each worker's conversation on the machine it ran on before the chat's records go", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  x.a.engines.script({ steps: [{ text: "Done on the attic." }] });
  x.h.script({ cases: [{ when: REPORT, steps: [{ text: "noted" }] }], steps: [{ text: "ok" }] });
  const ctx = await ownTurn(x.h, recipes.id, x.mara.id);
  await tool(ctx, "hub_worker", { action: "start", task: "Attic job", machine: "attic" });
  expect(await x.until(async () => (await workers(x.h.sql))[0]?.state === "done", 60)).toBe(true);
  const w = (await workers(x.h.sql))[0];
  const session = (await x.h.sql`select session from turns where worker = ${w.id}`)[0].session as string;
  expect(session).toBeTruthy();
  // Its conversation as Claude Code keeps it in the attic's engine home, beside another one that stays.
  const projects = join(engineHome(x.a.home, "claude-code", HOUSEHOLD_LOGIN), "projects", "-turn");
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, `${session}.jsonl`), "{}\n");
  writeFileSync(join(projects, "another-session.jsonl"), "{}\n");
  // A worker that never ran, waiting on a machine that is away, holds up nothing: it has no conversation to erase.
  await x.h.sql`insert into in_touch (machine, at, logins) values ('loft', ${x.h.t.clock.now()}, ${x.h.sql.array(["claude-code"], "text")})`;
  await tool(await ownTurn(x.h, recipes.id, x.mara.id), "hub_worker", { action: "start", task: "Never runs", machine: "loft" });
  await x.h.sql`update turn_records set decided = 'answered' where chat = ${recipes.id}`;
  await request(x.h.sql, { chat: recipes.id, kind: "delete", person: x.mara.id, at: x.h.t.clock.now() });
  expect(await x.until(async () => !(await x.h.sql`select 1 from chats where id = ${recipes.id}`).length, 120)).toBe(true);
  expect(existsSync(join(projects, `${session}.jsonl`))).toBe(false);
  expect(existsSync(join(projects, "another-session.jsonl"))).toBe(true);
}, SLOW);

test("[WK20][WK33] a worker whose engine outlived its Hub is stopped after the restart: Stop on the Board ends its process group, waits for it to go, and the worker ends stopped; one whose group this boot cannot vouch for keeps its hold", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const at = h.t.clock.now();
  // What a Hub that died left: a worker taken, its job, its record handed over to an engine whose group still runs.
  const left = async (name: string, boot: string) => {
    const [w] = await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at, started_at, output_at)
                            values (${recipes.id}, ${name}, 'Outlives its Hub', ${presetId(OPUS)}, 'opus', ${h.t.machine}, ${mara.id}, 'working', ${at}, ${at}, ${at}) returning *`;
    const [job] = await h.sql`insert into jobs (chat, kind, label, machine, started_at) values (${recipes.id}, 'worker', ${`the worker ${name}`}, ${h.t.machine}, ${at}) returning id`;
    const record = await openRecord(h.sql, { owner: "worker", message: null, chat: recipes.id, job: Number(job.id), machine: h.t.machine, at, preset: OPUS, presetId: presetId(OPUS), model: "opus" });
    const pid = await leftRunning(h, { boot, job: Number(job.id), record });
    const folder = `${recipes.id}-${name}`;
    mkdirSync(join(h.t.work, folder, "output"), { recursive: true });
    await h.sql`update turn_records set handed = true, pid = ${pid}, boot = ${boot}, folder = ${folder} where id = ${record}`;
    await h.sql`update workers set job = ${job.id}, record = ${record}, folder = ${folder} where id = ${w.id}`;
    recordLeft(record);
    return { id: Number(w.id), job: Number(job.id), pid };
  };
  const a = await left("recipes-moss", await bootId());
  // Its boot could not be read: the group under its number may be another one since, so it is never ended.
  const b = await left("recipes-reed", "");
  const c = await left("recipes-fir", await bootId());
  const [vouched, unknown, byItself] = [a.pid, b.pid, c.pid];
  h.script({ cases: [{ when: REPORT, steps: [{ text: "noted" }] }], steps: [{ text: "never" }] });
  await h.start();
  await h.run(2);
  const stateOf = async (w: { id: number }) => (await h.sql`select state from workers where id = ${w.id}`)[0].state;
  expect(await stateOf(a)).toBe("working");
  expect(await stopWorker(h.sql, a.id, "board", h.t.clock.now())).toBe(true);
  expect(await stopWorker(h.sql, b.id, "board", h.t.clock.now())).toBe(true);
  expect(await until(h, async () => (await stateOf(a)) === "stopped", 30)).toBe(true);
  expect(running(vouched)).toBe(false);
  expect((await h.sql`select stopped_at from jobs where id = ${a.job}`)[0].stopped_at).not.toBeNull();
  expect((await reportOf(h.sql, a)).text).toStartWith("Worker recipes-moss was stopped on the Board before it finished");
  // The one this boot cannot vouch for is held, as any engine that may still run (CT17).
  await h.run(3);
  expect(running(unknown)).toBe(true);
  expect(await stateOf(b)).toBe("working");
  expect((await h.sql`select stopped_at from jobs where id = ${b.job}`)[0].stopped_at).toBeNull();
  // One whose engine ends by itself, with no Stop: once it is shown gone the worker ends cut off and its job with it.
  process.kill(-byItself, "SIGKILL");
  expect(await until(h, async () => (await stateOf(c)) === "failed" && !!(await h.sql`select stopped_at from jobs where id = ${c.job}`)[0].stopped_at, 30)).toBe(true);
}, SLOW);

test("[WK20] a worker whose engine outlived its Hub is cut off by the next Hub's ordinary stop, with no Stop pressed: its process group is ended and waited for, and the worker ends failed", async () => {
  const { h, mara } = await household({ start: false });
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  const at = h.t.clock.now();
  const [w] = await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at, started_at, output_at)
                          values (${recipes.id}, 'recipes-moss', 'Outlives its Hub', ${presetId(OPUS)}, 'opus', ${h.t.machine}, ${mara.id}, 'working', ${at}, ${at}, ${at}) returning *`;
  const [job] = await h.sql`insert into jobs (chat, kind, label, machine, started_at) values (${recipes.id}, 'worker', 'the worker recipes-moss', ${h.t.machine}, ${at}) returning id`;
  const record = await openRecord(h.sql, { owner: "worker", message: null, chat: recipes.id, job: Number(job.id), machine: h.t.machine, at, preset: OPUS, presetId: presetId(OPUS), model: "opus" });
  const pid = await leftRunning(h, { boot: await bootId(), job: Number(job.id), record });
  const folder = `${recipes.id}-recipes-moss`;
  mkdirSync(join(h.t.work, folder, "output"), { recursive: true });
  await h.sql`update turn_records set handed = true, pid = ${pid}, boot = ${await bootId()}, folder = ${folder} where id = ${record}`;
  await h.sql`update workers set job = ${job.id}, record = ${record}, folder = ${folder} where id = ${w.id}`;
  recordLeft(record);
  h.script({ steps: [{ text: "never" }] });
  await h.start();
  await h.run(2);
  expect(running(pid)).toBe(true);
  expect((await h.sql`select state from workers where id = ${w.id}`)[0].state).toBe("working");
  // The stop a SIGTERM gives the chats, with no option of a test's teardown and nothing asked of the job.
  await h.stop();
  expect(running(pid)).toBe(false);
  const after = (await h.sql`select state, reason from workers where id = ${w.id}`)[0];
  expect(after.state).toBe("failed");
  expect(after.reason).toBe("its session was interrupted and there is nobody to ask whether it should go on");
  expect((await h.sql`select stopped_at from jobs where id = ${job.id}`)[0].stopped_at).not.toBeNull();
}, SLOW);

test("[WK32][WK09] a worker on another machine hands over an output file larger than a request of encoded bytes could carry: its bytes are streamed whole to its chat's folder, and its report arrives", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  const go = join(x.a.root, "go.json");
  x.a.engines.script({ steps: [{ write: "output/scan.bin" }, { wait: go }] });
  x.h.script({ cases: [{ when: REPORT, steps: [{ text: "noted" }] }], steps: [{ text: "ok" }] });
  await tool(await ownTurn(x.h, recipes.id, x.mara.id), "hub_worker", { action: "start", task: "Scan it", machine: "attic" });
  const call = async () => x.a.engines.calls().find((c) => c.stdin.includes(WORKER));
  expect(await x.until(async () => { const c = await call(); return !!c && existsSync(join(c.cwd, "output", "scan.bin")); }, 60)).toBe(true);
  // 130 MiB: more than Bun's own 128 MiB body limit, and far more than the 96 MiB that fit once encoded. Sparse on
  // disk, with a mark at its end.
  const size = 130 * 1024 * 1024;
  const mark = "the end of the scan\n";
  const out = join((await call())!.cwd, "output", "scan.bin");
  const fd = openSync(out, "w");
  try { ftruncateSync(fd, size - mark.length); writeSync(fd, mark, size - mark.length); } finally { closeSync(fd); }
  writeFileSync(go, JSON.stringify([{ text: "Scanned." }]));
  // Polled with the clock still, so no deadline of the hand-over passes on the clock meanwhile.
  const fileOf = async () => (await x.h.sql`select f.* from worker_files f join workers w on w.id = f.worker where w.chat = ${recipes.id}`)[0];
  expect(await meanwhile(async () => !!(await fileOf())?.placed, 3000)).toBe(true);
  const f = await fileOf();
  expect(f.placed.startsWith(join(x.h.t.home.files, String(recipes.id)))).toBe(true);
  expect(statSync(f.placed).size).toBe(size);
  const tail = Buffer.alloc(mark.length);
  const read = openSync(f.placed, "r");
  try { readSync(read, tail, 0, mark.length, size - mark.length); } finally { closeSync(read); }
  expect(tail.toString()).toBe(mark);
  rmSync(f.placed);
  const w = (await workers(x.h.sql))[0];
  expect(await x.until(async () => !!(await reportOf(x.h.sql, w)), 60)).toBe(true);
  expect((await reportOf(x.h.sql, w)).text).toBe(`Scanned.\n\nFiles from worker ${w.name}, now in this chat's folder: ${f.placed}`);
}, SLOW);

test("[WK32] a copy a worker's own machine wrote into its chat's folder is removed when its claim fails in the store, and the hand-over is tried again", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await asOwner(h, `create function no_place() returns trigger language plpgsql as $$ begin raise exception 'no place'; end $$`);
  await asOwner(h, `create trigger no_place before update on worker_files for each row when (new.placed is not null) execute function no_place()`);
  h.script({ cases: [{ when: WORKER, steps: [{ write: "output/plan.txt" }, { text: "Planned." }] }, { when: REPORT, steps: [{ text: "noted" }] }], steps: [{ text: "ok" }] });
  await tool(await ownTurn(h, recipes.id, mara.id), "hub_worker", { action: "start", task: "Plan" });
  const fileOf = async () => (await h.sql`select f.* from worker_files f join workers w on w.id = f.worker where w.chat = ${recipes.id}`)[0];
  expect(await until(h, async () => !!(await fileOf())?.cause, 60)).toBe(true);
  expect(filesOf(h.t.home, recipes.id).filter((n) => n.endsWith("plan.txt"))).toEqual([]);
  await asOwner(h, "drop trigger no_place on worker_files");
  expect(await until(h, async () => !!(await fileOf())?.placed, 60)).toBe(true);
  expect(readFileSync((await fileOf()).placed, "utf8")).toBe("written by the engine\n");
  expect(filesOf(h.t.home, recipes.id).filter((n) => n.endsWith("plan.txt"))).toHaveLength(1);
}, SLOW);

test("[WK32] a file an added machine fetched and claimed stays in its chat's folder when its report cannot be written then; the report comes later", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  await x.run(2);
  await asOwner(x.h, `create function no_worker_report() returns trigger language plpgsql as $$ begin raise exception 'no worker report'; end $$`);
  await asOwner(x.h, `create trigger no_worker_report before insert on messages for each row when (new.kind = 'worker') execute function no_worker_report()`);
  x.h.script({ steps: [{ write: "output/plan.txt" }, { text: "Planned." }] });
  await tool(await ownTurn(x.h, loft.id, x.mara.id), "hub_worker", { action: "start", task: "Plan", machine: x.h.t.machine });
  const fileOf = async () => (await x.h.sql`select f.* from worker_files f join workers w on w.id = f.worker where w.chat = ${loft.id}`)[0];
  expect(await x.until(async () => !!(await fileOf())?.placed, 90)).toBe(true);
  await x.run(3);
  const f = await fileOf();
  expect(f.placed.startsWith(join(x.a.home.files, String(loft.id)))).toBe(true);
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
  await asOwner(x.h, "drop trigger no_worker_report on messages");
  expect(await x.until(async () => !!(await reportOf(x.h.sql, { id: Number(f.worker) })), 30)).toBe(true);
  expect(readFileSync(f.placed, "utf8")).toBe("written by the engine\n");
}, SLOW);

test("[WK32][CH23] the main machine claims a file an added machine hands over only while its chat takes work: one written as a delete came is removed, never left in the chat's folder", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  // The attic's way to the main machine's Board goes through a door the test holds for a worker's hand-over.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let pushed = false;
  const real = joinedTo(x.a.home)!.board;
  const door = fileDoor(real, async req => { if (req.headers.has("x-imprnt-worker")) { pushed = true; await held; } });
  onDone(async () => { release(); door.stop(true); });
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: door.port! });
  x.a.engines.script({ steps: [{ write: "output/soups.pdf" }, { text: "Made the PDF." }] });
  await tool(await ownTurn(x.h, recipes.id, x.mara.id), "hub_worker", { action: "start", task: "Make a PDF", machine: "attic" });
  expect(await x.until(async () => pushed, 60)).toBe(true);
  const w = (await workers(x.h.sql))[0];
  // The file's row is held, so the main machine writes the copy and then waits at its claim.
  let free!: () => void;
  const freed = new Promise<void>((r) => { free = r; });
  let hold!: () => void;
  const holding = new Promise<void>((r) => { hold = r; });
  const own = connect(x.h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  const row = own.begin(async (tx) => { await tx`select 1 from worker_files where worker = ${w.id} for update`; hold(); await freed; }).finally(() => own.close());
  await holding;
  release();
  expect(await meanwhile(() => filesOf(x.h.t.home, recipes.id).some((n) => n.endsWith("soups.pdf")))).toBe(true);
  // Written and claimed as a file job of the chat on the main machine, which an archive or a delete waits for.
  expect((await x.h.sql`select 1 from jobs where chat = ${recipes.id} and kind = 'file' and machine = ${x.h.t.machine} and stopped_at is null`).length).toBe(1);
  // A delete closes the chat now, between the write and the claim.
  await x.h.sql`update chats set state = 'deleting' where id = ${recipes.id}`;
  free();
  await row;
  expect(await meanwhile(() => !filesOf(x.h.t.home, recipes.id).some((n) => n.endsWith("soups.pdf")))).toBe(true);
  const [f] = await x.h.sql`select * from worker_files where worker = ${w.id}`;
  expect(f.at_main).toBeNull();
  expect(f.placed).toBeNull();
}, SLOW);

test("[WK32][CH23] a delete stops an added machine's fetch of a staged file while its body is still coming: the transfer is cancelled, its file job ends before the chat is erased, and no copy comes late", async () => {
  const x = await twoMachines();
  await x.joined();
  const loft = await x.h.chat(x.mara.id, "discord", "Loft");
  await x.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  await x.run(2);
  // The main machine's answer to the attic's fetch sends part of the file and holds the rest.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let sending = false;
  let cancelled = false;
  const door = Bun.serve<FileChannel>({
    port: 0, hostname: "127.0.0.1",
    fetch(req, server) { if (server.upgrade(req, { data: new FileChannel(x.h.t.clock) })) return; return new Response(null, { status: 404 }); },
    websocket: { ...fileSockets,
      open(ws) {
        fileSockets.open!(ws);
        void (async () => {
          await ws.data.next(); sending = true;
          ws.data.send(new TextEncoder().encode("written by"));
          await ws.data.next(); await held;
          ws.data.send(new TextEncoder().encode(" the engine\n"));
          await ws.data.next(); ws.data.send("end");
        })().catch(() => {});
      },
      close(ws) { cancelled = true; fileSockets.close!(ws, 1000, ""); },
    },
  });
  onDone(async () => { release(); door.stop(true); });
  writeJoined(x.a.home, { ...joinedTo(x.a.home)!, board: door.port! });
  x.h.script({ cases: [{ when: REPORT, steps: [{ text: "noted" }] }], steps: [{ write: "output/plan.txt" }, { text: "Planned." }] });
  await tool(await ownTurn(x.h, loft.id, x.mara.id), "hub_worker", { action: "start", task: "Plan", machine: x.h.t.machine });
  const job = async () => (await x.h.sql`select id, stopped_at from jobs where chat = ${loft.id} and kind = 'file' and machine = 'attic' order by id desc limit 1`)[0];
  expect(await x.until(async () => sending && !!(await job()), 60)).toBe(true);
  const fileJob = Number((await job()).id);
  await x.h.sql`update turn_records set decided = 'answered' where chat = ${loft.id}`;
  await request(x.h.sql, { chat: loft.id, kind: "delete", person: x.mara.id, at: x.h.t.clock.now() });
  // Well within the hand-over's own deadline, the body still held: the delete's stop ended the fetch and its job.
  expect(await x.until(async () => !!(await x.h.sql`select stopped_at from jobs where id = ${fileJob}`)[0]?.stopped_at, 20)).toBe(true);
  expect(cancelled).toBe(true);
  expect(await x.until(async () => !(await x.h.sql`select 1 from chats where id = ${loft.id}`).length, 120)).toBe(true);
  release();
  await x.run(3);
  expect(filesOf(x.a.home, loft.id).filter((n) => n.endsWith("plan.txt"))).toEqual([]);
}, SLOW);

test("[WK27][CH23][CH28] a delete erases a worker's conversation its record alone holds, as one whose Hub died before its turn was written, and waits for the machine that holds one, saying so while it is offline", async () => {
  const { h, mara } = await household();
  const recipes = await h.chat(mara.id, "discord", "Recipes");
  await h.sql`insert into in_touch (machine, at, logins) values ('loft', ${h.t.clock.now()}, ${h.sql.array(["claude-code"], "text")})`;
  const at = h.t.clock.now();
  const projects = join(engineHome(h.t.home, "claude-code", HOUSEHOLD_LOGIN), "projects", "-turn");
  mkdirSync(projects, { recursive: true });
  // Two workers cut off with their Hub: one ran here, one on the loft; no turn of either was written, only its record.
  const cut = async (name: string, machine: string, session: string) => {
    const [w] = await h.sql`insert into workers (chat, name, task, preset, model, machine, asker, state, asked_at, started_at, ended_at, reported)
                            values (${recipes.id}, ${name}, 'Cut off', ${presetId(OPUS)}, 'opus', ${machine}, ${mara.id}, 'failed', ${at}, ${at}, ${at}, true) returning id`;
    const [job] = await h.sql`insert into jobs (chat, kind, label, machine, started_at, stopped_at) values (${recipes.id}, 'worker', ${`the worker ${name}`}, ${machine}, ${at}, ${at}) returning id`;
    const record = await openRecord(h.sql, { owner: "worker", message: null, chat: recipes.id, job: Number(job.id), machine, at, preset: OPUS, presetId: presetId(OPUS), model: "opus" });
    recordLeft(record);
    await h.sql`update turn_records set handed = true, session = ${session}, ended = 'cut', decided = 'worker' where id = ${record}`;
    await h.sql`update workers set record = ${record}, job = ${job.id} where id = ${w.id}`;
    writeFileSync(join(projects, `${session}.jsonl`), "{}\n");
    return Number(w.id);
  };
  const here = await cut("recipes-moss", h.t.machine, "session-here");
  await cut("recipes-reed", "loft", "session-loft");
  await request(h.sql, { chat: recipes.id, kind: "delete", person: mara.id, at: h.t.clock.now() });
  expect(await until(h, async () => (await h.sql`select erased from workers where id = ${here}`)[0]?.erased !== null, 60)).toBe(true);
  expect(existsSync(join(projects, "session-here.jsonl"))).toBe(false);
  // The loft, offline, has not erased its worker's conversation: the delete waits for it and says so.
  await h.run(10);
  expect((await h.sql`select 1 from chats where id = ${recipes.id}`).length).toBe(1);
  expect(existsSync(join(projects, "session-loft.jsonl"))).toBe(true);
  const waits = "Deleting the chat Recipes is not finished: still waiting to hear that its agent's saved conversation on loft was erased. It is not complete until then.";
  expect(await until(h, () => read(h, mara.discord!.place).includes(waits), 10)).toBe(true);
  const loft = await otherMachine(h, "loft");
  for (let i = 0; i < 60 && (await h.sql`select 1 from chats where id = ${recipes.id}`).length; i++) await loft.run(1);
  expect((await h.sql`select 1 from chats where id = ${recipes.id}`).length).toBe(0);
  expect(existsSync(join(projects, "session-loft.jsonl"))).toBe(false);
}, SLOW);

test("[WK32][CH23] a copy the main machine wrote is removed when its claim fails in the store, and the hand-over is tried again", async () => {
  const x = await twoMachines();
  await x.joined();
  const recipes = await x.h.chat(x.mara.id, "discord", "Recipes");
  await x.run(2);
  await asOwner(x.h, `create function no_claim() returns trigger language plpgsql as $$ begin raise exception 'no claim'; end $$`);
  await asOwner(x.h, `create trigger no_claim before update on worker_files for each row when (new.at_main is not null) execute function no_claim()`);
  x.a.engines.script({ steps: [{ write: "output/soups.pdf" }, { text: "Made the PDF." }] });
  x.h.script({ cases: [{ when: REPORT, steps: [{ text: "noted" }] }], steps: [{ text: "ok" }] });
  await tool(await ownTurn(x.h, recipes.id, x.mara.id), "hub_worker", { action: "start", task: "Make a PDF", machine: "attic" });
  const fileOf = async () => (await x.h.sql`select f.* from worker_files f join workers w on w.id = f.worker where w.chat = ${recipes.id}`)[0];
  expect(await x.until(async () => !!(await fileOf())?.cause, 60)).toBe(true);
  expect(filesOf(x.h.t.home, recipes.id).filter((n) => n.endsWith("soups.pdf"))).toEqual([]);
  await asOwner(x.h, "drop trigger no_claim on worker_files");
  expect(await x.until(async () => !!(await fileOf())?.placed, 60)).toBe(true);
  expect(readFileSync((await fileOf()).placed, "utf8")).toBe("written by the engine\n");
  expect(filesOf(x.h.t.home, recipes.id).filter((n) => n.endsWith("soups.pdf"))).toHaveLength(1);
}, SLOW);

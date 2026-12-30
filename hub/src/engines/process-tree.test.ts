import "../chat/harvester.ts";
import "../workers/workers.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { chmodSync, existsSync, mkdirSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { onStart, openRecord, orphans, recordLeft } from "../chat/cutoff.ts";
import { adopt, adoptEngineJobs, endJob, ranAs, release, runningJobs, sessionJobs, startJob, closeChat, stopAdopted, stopAsked, stopFromBoard } from "../chat/jobs.ts";
import { ADMIN_LOGIN, machineLogin } from "../home.ts";
import { accountCore } from "../prerequisites.ts";
import { connect } from "../store/postgres.ts";
import { CLI, doneAll, onDone, testHome } from "../test-home.ts";
import { engineHome, HOUSEHOLD_LOGIN, runTurn, type TurnDeps } from "./driver.ts";
import { DRIVERS, SESSIONS } from "./engines.ts";
import { DEFAULT_PRESET, presetId, type Preset } from "./presets.ts";
import { recorder } from "./record.ts";
import { runSessionTurn, sessionFolder, Sessions } from "./session.ts";
import { recoverEngines, spawnEngine, stopRecoveredEngine } from "./processes.ts";
import { launchLeader, markerGone, TURN_MARKER } from "./process-tree.ts";
import { line } from "../text/catalog.ts";
import { rigOf } from "../repair/test-repair.ts";
import { systemProbe } from "../slots/probe.ts";
import { measure } from "../slots/memory.ts";
import { startSupervisor } from "../repair/runtime.ts";
import { fakeLogin } from "./test-engine.ts";

afterEach(doneAll, 60_000);
const PRESETS: Preset[] = [
  { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" },
  { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" },
  { ...DEFAULT_PRESET },
];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const kill = (pid: number) => { if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) try { process.kill(-pid, "SIGKILL"); } catch {} };
const groupOf = (pid: number) => pid > 1 ? Number(Bun.spawnSync(["/bin/ps", "-o", "pgid=", "-p", String(pid)], { env: {}, stdout: "pipe" }).stdout.toString().trim()) : 0;
const lastGroup = (t: ReturnType<typeof testHome>) => t.engines.calls().at(-1)?.group ?? 0;
/** A launch gate as the Hub starts one: Bun in its own group, carrying its launch's marker, which ps shows. */
async function gate(t: ReturnType<typeof testHome>, marker: string) {
  const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 60000)"], { env: { HOME: t.fakeHome, [TURN_MARKER]: marker }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
  onDone(async () => { kill(child.pid); await child.exited; });
  await until(() => !markerGone(marker));
  return child;
}
async function until(check: () => boolean) {
  for (let i = 0; i < 500 && !check(); i++) await Bun.sleep(10);
  expect(check()).toBe(true);
}
async function blockedLaunch(sql: ReturnType<typeof connect>, owner = process.pid): Promise<number> {
  for (let i = 0; i < 500; i++) {
    const waiting = await sql`select 1 from pg_stat_activity where wait_event = 'advisory' and query like '%update engine_processes set pid%'`;
    if (waiting.length) {
      const registered = new Set((await sql`select pid from engine_processes where pid is not null`).map((r: { pid: number }) => Number(r.pid)));
      const table = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,command="], { env: {}, stdout: "pipe" }).stdout.toString();
      const row = table.split("\n").map((s) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(s))
        .find((r) => r && Number(r[2]) === owner && !registered.has(Number(r[1])) && r[3]!.endsWith("/engines/launch.ts"));
      if (row) return Number(row[1]);
    }
    await Bun.sleep(10);
  }
  throw new Error("Launch registration did not block");
}
async function machine() {
  const t = testHome();
  expect((await t.installed()).code).toBe(0);
  mkdirSync(t.home.keys, { recursive: true });
  writeFileSync(join(t.home.keys, "openrouter"), "sk-or-v1-test-0123456789abcdef\n");
  for (const engine of ["codex", "claude-code"] as const) fakeLogin(engineHome(t.home, engine, HOUSEHOLD_LOGIN), engine);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const person = (await sql`insert into people (name, added_at) values ('Mara Lind', ${t.clock.now()}) returning id`)[0].id;
  const chat = Number((await sql`insert into chats (person, platform, place, name, name_key, machine, added_at)
    values (${person}, 'discord', 'test-place', 'Recipes', 'recipes', ${t.machine}, ${t.clock.now()}) returning id`)[0].id);
  const deps: TurnDeps = { home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work, boot: async () => "test-boot" };
  const record = async (preset = PRESETS[0]!, machine = t.machine) => {
    const id = await openRecord(sql, { owner: "group-test", message: null, chat, job: 0, machine, at: t.clock.now(), preset, presetId: presetId(preset), model: preset.model });
    onDone(async () => { recordLeft(id); });
    return id;
  };
  return { t, sql, chat, deps, record };
}

for (const preset of PRESETS) for (const end of ["stop", "answer", "crash"] as const) {
  test(`[PC30][CT17] ${preset.engine} ${end} ends an orphaned grandchild with TERM then KILL, even with no marker and an open pipe`, async () => {
    const { t, sql, chat, deps, record } = await machine();
    const file = join(t.root, "grandchildren");
    const stop = new AbortController();
    const id = await record(preset);
    t.engines.script({ steps: [{ groupTree: file }, ...(end === "answer" ? [{ text: "Done." }] : [{ hang: true as const }])] });
    let leader = 0;
    onDone(async () => { kill(leader || lastGroup(t)); await running.catch(() => {}); });
    const running = runTurn(deps, { preset, prompt: "Wait", person: "Mara Lind", chat, record: id, vault: join(t.root, "vault"), signal: stop.signal }, DRIVERS[preset.engine]);
    await until(() => existsSync(file));
    leader = lastGroup(t);
    const children: number[] = JSON.parse(readFileSync(file, "utf8"));
    // The writer stores the process-group leader, so recovery needs no environment or surviving ancestry.
    await until(() => t.engines.calls().length > 0);
    expect(Number((await sql`select pid from turn_records where id = ${id}`)[0].pid)).toBe(leader);
    if (end === "stop") stop.abort();
    if (end === "crash") process.kill(leader, "SIGKILL");
    const result = await Promise.race([running, Bun.sleep(8000).then(() => null)]);
    expect(result?.ended).toBe(end === "stop" ? "stopped" : end === "answer" ? "answered" : "closed");
    expect(existsSync(file + ".term")).toBe(true);
    expect(existsSync(file + ".grace")).toBe(true);
    if (end === "stop") expect(existsSync(file + ".engine-term")).toBe(true);
    expect(alive(-leader)).toBe(false);
    for (const pid of children) expect(alive(pid)).toBe(false);
  }, 60_000);
}

for (const preset of PRESETS) test(`[PC30][CT17] Hub shutdown ends ${preset.engine}'s kept session and grandchildren before releasing its job`, async () => {
  const { t, sql, chat, deps } = await machine();
  const sessions = new Sessions(deps, sessionJobs(sql, t.machine, t.clock));
  const file = join(t.root, "shutdown-tree");
  t.engines.script({ steps: [{ groupTree: file }, { hang: true }] });
  let leader = 0;
  onDone(async () => { kill(leader || lastGroup(t)); await sessions.endAll(); await running.catch(() => {}); });
  const running = runSessionTurn(deps, sessions, { preset, prompt: "Wait", person: "Mara Lind", chat, vault: join(t.root, "vault") }, SESSIONS[preset.engine]);
  await until(() => existsSync(file));
  leader = sessions.get(chat)!.child.pid;
  expect((await runningJobs(sql, chat)).length).toBeGreaterThan(0);
  await sessions.endAll();
  expect((await running).ended).toBe("stopped");
  expect(existsSync(file + ".engine-term")).toBe(true);
  expect(existsSync(file + ".grace")).toBe(true);
  expect(alive(-leader)).toBe(false);
  for (const pid of JSON.parse(readFileSync(file, "utf8"))) expect(alive(pid)).toBe(false);
  expect(await runningJobs(sql, chat)).toEqual([]);
}, 60_000);

for (const transport of ["stream", "session"] as const) test(`[PC30][CT17] ${transport} startup timeout ends the group before releasing its open pipe`, async () => {
  const { t, chat, deps } = await machine();
  let armed = false;
  deps.clock = { now: () => t.clock.now(), every: (ms, fn) => { if (ms === 1000) armed = true; return t.clock.every(ms, fn); } };
  const file = join(t.root, "timeout-tree");
  const preset = PRESETS[0]!;
  t.engines.script({ startTree: file, openHangs: true, steps: [{ hang: true }] });
  let leader = 0;
  onDone(async () => { kill(leader || lastGroup(t)); await running.catch(() => {}); });
  const driver = transport === "stream" ? DRIVERS.codex : { ...DRIVERS.codex, conversation: () => SESSIONS.codex };
  const running = runTurn(deps, { preset, prompt: "Wait", person: "Mara Lind", chat, vault: join(t.root, "vault"), startWithinMs: 1000 }, driver);
  await until(() => existsSync(file));
  leader = lastGroup(t);
  await until(() => armed);
  t.clock.advance(1000);
  expect((await Promise.race([running, Bun.sleep(8000).then(() => null)]))?.ended).toBe("timeout");
  expect(existsSync(file + ".grace")).toBe(true);
  expect(existsSync(file + ".engine-term")).toBe(true);
  expect(alive(-leader)).toBe(false);
}, 60_000);

test("[CT17] stream engine exit reaps its group before waiting for a grandchild's output pipe", async () => {
  const { t, chat, deps } = await machine();
  const file = join(t.root, "exit-tree");
  const preset = PRESETS[0]!;
  t.engines.script({ steps: [{ groupTree: file }, { die: true }] });
  let leader = 0;
  onDone(async () => { kill(leader || lastGroup(t)); await running.catch(() => {}); });
  const running = runTurn(deps, { preset, prompt: "Wait", person: "Mara Lind", chat, vault: join(t.root, "vault") }, { ...DRIVERS.codex, conversation: undefined });
  await until(() => existsSync(file));
  leader = lastGroup(t);
  expect((await Promise.race([running, Bun.sleep(8000).then(() => null)]))?.ended).toBe("closed");
  expect(existsSync(file + ".grace")).toBe(true);
  expect(alive(-leader)).toBe(false);
}, 60_000);

test("[CT17] startup reaps only saved local same-boot groups whose leader is gone and a member still shows the launch's marker", async () => {
  const { t, deps, record } = await machine();
  const groups: { pid: number; file: string; reap: boolean }[] = [];
  const owner = Bun.spawn([process.execPath, "-e", "process.exit(0)"], { env: { HOME: t.fakeHome }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  await owner.exited;
  let live = 0;
  for (const kind of ["orphan", "live", "other-machine", "old-boot", "unknown-boot", "writing"] as const) {
    const file = join(t.root, kind);
    const marker = crypto.randomUUID();
    // As a launch gate's engine does, a marked member stays in the group beside the tree that shows no marker.
    const child = Bun.spawn([process.execPath, "-e", `Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 60000)"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }); import { groupTree } from ${JSON.stringify(join(import.meta.dir, "test-engine.ts"))}; await groupTree(process.argv[1], process.env.HOME); setInterval(() => {}, 60000);`, file],
      { env: { HOME: t.fakeHome, PATH: t.bin, [TURN_MARKER]: marker }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    if (kind === "live") live = child.pid;
    onDone(async () => { kill(child.pid); await child.exited; });
    await until(() => existsSync(file));
    const id = await record(undefined, kind === "other-machine" ? "another-test-machine" : t.machine);
    const boot = kind === "old-boot" ? "previous-boot" : kind === "unknown-boot" ? "" : "test-boot";
    await recorder(deps.sql, id, async () => boot)!.lookup(child.pid);
    await deps.sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, record)
      values (${marker}, ${kind === "other-machine" ? "another-test-machine" : t.machine}, ${boot}, ${kind === "writing" ? process.pid : owner.pid}, ${child.pid}, ${id})`;
    if (kind !== "writing") recordLeft(id);
    if (kind !== "live") { child.kill("SIGKILL"); await child.exited; }
    expect(alive(-child.pid)).toBe(true);
    groups.push({ pid: child.pid, file, reap: kind === "orphan" });
  }
  await onStart({ sql: deps.sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: deps.boot!, work: t.work });
  // A live leader carrying its launch's marker is that launch: it stays saved.
  expect((await deps.sql`select 1 from engine_processes where pid = ${live}`).length).toBe(1);
  for (const group of groups) {
    expect(alive(-group.pid)).toBe(!group.reap);
    if (group.reap) {
      expect(existsSync(group.file + ".term")).toBe(true);
      for (const pid of JSON.parse(readFileSync(group.file, "utf8"))) expect(alive(pid)).toBe(false);
    }
  }
}, 60_000);

for (const kind of ["message", "escaped-only", "handover", "merge", "image", "session", "unknown-stop", "harvest", "worker-stop", "worker-export", "worker-retry", "harvest-export", "worker-shutdown", "handover-stop", "handover-archive", "merge-stop", "image-stop", "session-archive", "harvest-owned"] as const) test(kind === "harvest-owned" ? "[CT17] overlapping harvest recovery preserves the surviving owner’s group and folder" : kind === "unknown-stop" ? "[CT17] Stop retains an unknown-boot launch job while escaped children survive" : `[CT17][PC30][CH17] restart recovers ${kind} groups and escaped marked children after their Hub dies`, async () => {
  const { t, sql, chat, deps } = await machine();
  const baseKind = kind.replace(/-(stop|archive|owned|export|retry)$/, "");
  const liveOwner = kind === "harvest-owned";
  const preserved = ["handover-stop", "handover-archive", "merge-stop", "image-stop", "session-archive"].includes(kind);
  const recoveredOwner = baseKind === "harvest" ? "harvest" : kind.startsWith("worker-") ? "worker" : null;
  const file = join(t.root, "restart-tree");
  const escaped = join(t.root, "escaped-pid");
  const writes = join(t.root, "escaped-writes");
  const wrapper = join(t.root, "engine-owner.ts");
  const preset = PRESETS[baseKind === "merge" ? 1 : baseKind === "image" ? 2 : 0]!;
  t.engines.script({ steps: [{ groupTree: file }, { detachedWriter: { pid: escaped, file: writes } }, { hang: true }] });
  writeFileSync(wrapper, `
    import { runTurn } from ${JSON.stringify(join(import.meta.dir, "driver.ts"))};
    import { DRIVERS, SESSIONS } from ${JSON.stringify(join(import.meta.dir, "engines.ts"))};
    import { Sessions, runSessionTurn } from ${JSON.stringify(join(import.meta.dir, "session.ts"))};
    import { asJob, sessionJobs } from ${JSON.stringify(join(import.meta.dir, "../chat/jobs.ts"))};
    import { openRecord } from ${JSON.stringify(join(import.meta.dir, "../chat/cutoff.ts"))};
    import { connect } from ${JSON.stringify(join(import.meta.dir, "../store/postgres.ts"))};
    import { systemClock } from ${JSON.stringify(join(import.meta.dir, "../clock.ts"))};
    const deps = ${JSON.stringify({ home: t.home, programs: t.programs, hub: deps.hub, work: t.work })};
    deps.sql = connect(deps.home, ${JSON.stringify(machineLogin(t.machine))});
    deps.clock = systemClock;
    deps.boot = async () => ${JSON.stringify(kind === "unknown-stop" ? "" : "test-boot")};
    const preset = ${JSON.stringify(preset)};
    const input = { preset, prompt: "Wait", person: "Mara Lind", chat: ${chat}, vault: ${JSON.stringify(join(t.root, "vault"))} };
    if (${JSON.stringify(baseKind)} === "session") {
      await runSessionTurn(deps, new Sessions(deps, sessionJobs(deps.sql, ${JSON.stringify(t.machine)}, systemClock)), input, SESSIONS[preset.engine]);
    } else await asJob(deps.sql, { chat: ${chat}, kind: ${JSON.stringify(["message", "escaped-only"].includes(kind) ? "turn" : kind === "unknown-stop" ? "handover" : recoveredOwner ?? baseKind)}, machine: ${JSON.stringify(t.machine)}, label: "test", at: new Date() }, new AbortController(), async (_chat, job) => {
      const record = ${!!recoveredOwner || ["message", "escaped-only"].includes(kind)} ? await openRecord(deps.sql, { owner: ${JSON.stringify(recoveredOwner ?? "group-test")}, message: null, chat: ${chat}, job, machine: ${JSON.stringify(t.machine)}, at: new Date(), preset, presetId: "test", model: preset.model }) : undefined;
      if (${recoveredOwner === "worker"}) await deps.sql.unsafe("insert into workers (chat, name, task, preset, model, machine, state, job, record, asked_at) values ($1, 'recipes-fern', 'Wait', 'test', $2, $3, 'working', $4, $5, now())", [${chat}, preset.model, ${JSON.stringify(t.machine)}, job, record]);
      await runTurn(deps, { ...input, job, record, handover: ${baseKind === "handover"} }, ${baseKind === "merge" ? "{ ...DRIVERS[preset.engine], conversation: undefined }" : "DRIVERS[preset.engine]"});
    }, () => new Date());
  `);
  const owner = Bun.spawn([process.execPath, wrapper], { env: { PATH: t.bin, HOME: t.fakeHome, IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, IMPRNT_HUB_FAKES: "1" }, stdin: "ignore", stdout: "ignore", stderr: "pipe", detached: true });
  let leader = 0;
  let detached = 0;
  onDone(async () => {
    owner.kill("SIGKILL"); await owner.exited;
    kill(leader || lastGroup(t));
    kill(detached || (existsSync(escaped) ? Number(readFileSync(escaped, "utf8")) : 0));
  });
  await until(() => existsSync(escaped) && existsSync(writes));
  leader = lastGroup(t);
  detached = Number(readFileSync(escaped, "utf8"));
  expect((await sql`select pid from jobs where chat = ${chat} and stopped_at is null`).map((j: { pid: number }) => Number(j.pid))).toContain(leader);
  // Kill the writer first so none of its exit callbacks can do the recovery for the new Hub.
  if (!liveOwner) { owner.kill("SIGKILL"); await owner.exited; }
  if (!recoveredOwner && !preserved) { process.kill(leader, "SIGKILL"); await until(() => !alive(leader)); }
  if (kind === "escaped-only" || kind === "unknown-stop") { kill(leader); await until(() => !alive(-leader)); }
  else expect(alive(-leader)).toBe(true);
  expect(alive(detached)).toBe(true);
  const recovery = { sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: deps.boot!, work: t.work };
  const rec = recoveredOwner ? (await sql`select * from turn_records where chat = ${chat}`)[0] : null;
  const folder = rec?.folder && join(t.work, rec.folder);
  if (recoveredOwner) {
    expect(alive(leader)).toBe(true);
    expect(existsSync(folder)).toBe(true);
    // The writer is already reparented while the leader lives: a group/ancestry-only stop cannot find it.
    const parent = Bun.spawnSync(["/bin/ps", "-o", "ppid=", "-p", String(detached)], { env: {}, stdout: "pipe" });
    expect(Number(parent.stdout.toString().trim())).toBe(1);
  }
  let extra = 0;
  if (kind.endsWith("-export")) {
    const marker = crypto.randomUUID();
    extra = (await gate(t, marker)).pid;
    await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
      values (${marker}, ${t.machine}, 'test-boot', ${owner.pid}, ${extra}, ${rec.job}, ${rec.id})`;
  }
  if (liveOwner) expect(await stopRecoveredEngine(sql, t.machine, "test-boot", leader)).toBe(false);
  await onStart(recovery);
  if (liveOwner) {
    await orphans(recovery);
    expect(alive(owner.pid)).toBe(true);
    expect(alive(leader)).toBe(true);
    expect(alive(detached)).toBe(true);
    for (const pid of JSON.parse(readFileSync(file, "utf8"))) expect(alive(pid)).toBe(true);
    expect(existsSync(folder)).toBe(true);
    expect((await sql`select ended, decided, folder, looked_at, broke from turn_records where id = ${rec.id}`)[0])
      .toEqual({ ended: null, decided: null, folder: rec.folder, looked_at: null, broke: null });
    expect((await sql`select marker from engine_processes`).length).toBe(1);
    return;
  }
  if (preserved) {
    const job = Number((await runningJobs(sql, chat))[0]!.id);
    onDone(async () => { release(job); });
    expect(alive(leader)).toBe(true);
    if (kind.endsWith("-archive")) await closeChat(sql, chat, "archiving");
    else expect(await stopFromBoard(sql, job)).toBe(true);
    const work: Promise<unknown>[] = [];
    let told = 0;
    await stopAsked(sql, t.machine, () => t.clock.now(), async () => {
      expect(alive(-leader)).toBe(false);
      expect(alive(detached)).toBe(false);
      told++;
    }, (p) => { work.push(p); });
    expect(work.length).toBe(1);
    await Promise.all(work);
    expect(told).toBe(1);
  }
  if (recoveredOwner === "worker") {
    expect(alive(leader)).toBe(true);
    const job = Number(rec.job);
    onDone(async () => { release(job); });
    if (kind === "worker-stop" || kind === "worker-export" || kind === "worker-retry") {
      if (kind === "worker-export") {
        // Its first launch can disappear after adoption while the export still owns the job.
        kill(leader);
        await until(() => !alive(-leader));
        await recoverEngines(sql, t.machine, "test-boot");
        expect(alive(extra)).toBe(true);
        expect((await sql`select state from workers where job = ${job}`)[0].state).toBe("working");
      }
      if (kind === "worker-retry") {
        // A reused owner PID first refuses Stop; a later observation must be allowed to try again.
        await sql`update engine_processes set owner_pid = ${process.pid}`;
        await stopFromBoard(sql, job);
        const first: Promise<unknown>[] = [];
        await stopAsked(sql, t.machine, () => t.clock.now(), async () => {}, (p) => { first.push(p); });
        await Promise.all(first);
        expect(alive(leader)).toBe(true);
        expect((await runningJobs(sql, chat)).length).toBe(1);
        await sql`update engine_processes set owner_pid = ${owner.pid}`;
      }
      expect(await stopFromBoard(sql, job)).toBe(true);
      const work: Promise<unknown>[] = [];
      await stopAsked(sql, t.machine, () => t.clock.now(), async () => {
        expect(alive(detached)).toBe(false);
      }, (p) => { work.push(p); });
      await Promise.all(work);
    } else await stopAdopted(sql, t.machine, () => t.clock.now());
    expect((await sql`select state from workers where job = ${job}`)[0].state).toBe(["worker-stop", "worker-export", "worker-retry"].includes(kind) ? "stopped" : "failed");
  }
  // Check at the stopper/recovery boundary, before another orphan pass can mask incomplete cleanup.
  if (recoveredOwner) {
    if (extra) expect(alive(-extra)).toBe(false);
    expect(alive(detached)).toBe(false);
    expect(await sql`select marker from engine_processes`).toEqual([]);
    if (baseKind === "harvest") { expect(existsSync(folder)).toBe(false); await orphans(recovery); }
  }
  if (kind === "unknown-stop") {
    const job = Number((await runningJobs(sql, chat))[0]!.id);
    expect(await stopFromBoard(sql, job)).toBe(true);
    let told = 0;
    for (const adopted of [false, true]) {
      if (adopted) adopt(job, t.machine, async () => {});
      const work: Promise<unknown>[] = [];
      try {
        await stopAsked(sql, t.machine, () => t.clock.now(), async () => { told++; }, (p) => { work.push(p); });
        await Promise.all(work);
        expect((await runningJobs(sql, chat)).map((j) => Number(j.id))).toContain(job);
        expect(told).toBe(0);
        expect(alive(detached)).toBe(true);
        expect((await sql`select marker from engine_processes where job = ${job}`).length).toBe(1);
      } finally { release(job); }
    }
    kill(detached);
    await until(() => !alive(detached));
    await onStart(recovery);
    expect(await sql`select marker from engine_processes`).toEqual([]);
    expect(await runningJobs(sql, chat)).toEqual([]);
    return;
  }
  expect(alive(-leader)).toBe(false);
  expect(alive(detached)).toBe(false);
  if (!["message", "escaped-only"].includes(kind)) expect(await runningJobs(sql, chat)).toEqual([]);
  expect(await sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

for (const transport of ["stream", "session", "export"] as const) for (const reason of ["Stop", "deadline"] as const) {
  test(`[PC30] ${transport} ${reason} ends its group while launch registration is blocked`, async () => {
    const { t, chat, deps } = await machine();
    const admin = connect(t.home, ADMIN_LOGIN, undefined, 1);
    const lock = connect(t.home, ADMIN_LOGIN, undefined, 1);
    const file = join(t.root, "blocked-registration");
    const stop = new AbortController();
    const preset = PRESETS[transport === "export" ? 2 : 0]!;
    const input = { preset, prompt: "Wait", person: "Mara Lind", chat, vault: join(t.root, "vault"), signal: stop.signal };
    const sessions = new Sessions(deps, sessionJobs(deps.sql, t.machine, t.clock));
    if (transport === "export") expect("child" in await sessions.ready(input, SESSIONS.opencode)).toBe(true);
    let running: Promise<unknown> | undefined;
    onDone(async () => {
      stop.abort();
      kill(lastGroup(t));
      if (transport === "export" && existsSync(file)) kill(Number(readFileSync(file, "utf8")));
      await lock`select pg_advisory_unlock(544001)`;
      await running?.catch(() => {});
      await sessions.endAll();
      await admin.close(); await lock.close();
    });
    await admin.unsafe(`create function hold_launch() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(544001); return new; end $$`);
    await admin.unsafe(`create trigger hold_launch before update of pid on engine_processes for each row execute function hold_launch()`);
    await lock`select pg_advisory_lock(544001)`;
    t.engines.script(transport === "export" ? { lookupHangs: file, steps: [{ refuse: { opencode: { type: "provider.quota", message: "No credit", status: 402 } } }] }
      : { startTree: file, openHangs: true, steps: [{ hang: true }] });
    const driver = transport === "stream" ? { ...DRIVERS.codex, conversation: undefined } : { ...DRIVERS.codex, conversation: () => SESSIONS.codex };
    running = transport === "export" ? runSessionTurn(deps, sessions, input, SESSIONS.opencode)
      : runTurn(deps, { ...input, startWithinMs: 1000 }, driver);
    const leader = await blockedLaunch(admin);
    expect(existsSync(file)).toBe(false);
    expect((await admin`select pid from engine_processes where pid is null`).length).toBe(1);
    if (reason === "Stop") stop.abort(); else t.clock.advance(transport === "export" ? 30_000 : 1000);
    // Observe physical exit before releasing the database: neither cancellation nor escalation may await it.
    await until(() => !alive(-leader));
    expect((await admin`select marker from engine_processes where pid is null`).length).toBe(1);
    await lock`select pg_advisory_unlock(544001)`;
    expect((await running as { ended: string }).ended).toBe(reason === "Stop" ? "stopped" : transport === "export" ? "failed" : "timeout");
    await sessions.endAll();
    expect(await admin`select marker from engine_processes`).toEqual([]);
  }, 60_000);
}

for (const survivor of ["session", "export"] as const) test(`[CT17] a prestarted session retains the turn's admission hold while its ${survivor} survives the Hub`, async () => {
  const { t, sql, chat, deps } = await machine();
  const ready = join(t.root, "session-ready"), proceed = join(t.root, "proceed"), lookup = join(t.root, "lookup");
  const wrapper = join(t.root, "session-owner.ts");
  const preset = PRESETS[2]!;
  writeFileSync(wrapper, `
    import { existsSync, writeFileSync } from "node:fs";
    import { Sessions, runSessionTurn } from ${JSON.stringify(join(import.meta.dir, "session.ts"))};
    import { SESSIONS } from ${JSON.stringify(join(import.meta.dir, "engines.ts"))};
    import { asJob, sessionJobs } from ${JSON.stringify(join(import.meta.dir, "../chat/jobs.ts"))};
    import { openRecord } from ${JSON.stringify(join(import.meta.dir, "../chat/cutoff.ts"))};
    import { connect } from ${JSON.stringify(join(import.meta.dir, "../store/postgres.ts"))};
    import { systemClock } from ${JSON.stringify(join(import.meta.dir, "../clock.ts"))};
    const sql = connect(${JSON.stringify(t.home)}, ${JSON.stringify(machineLogin(t.machine))});
    const deps = { ...${JSON.stringify({ home: t.home, programs: t.programs, hub: deps.hub, work: t.work })}, sql, clock: systemClock, boot: async () => "test-boot" };
    const sessions = new Sessions(deps, sessionJobs(sql, ${JSON.stringify(t.machine)}, systemClock));
    const input = { preset: ${JSON.stringify(preset)}, prompt: "Wait", person: "Mara Lind", chat: ${chat}, vault: ${JSON.stringify(join(t.root, "vault"))} };
    const run = await sessions.ready(input, SESSIONS.opencode);
    writeFileSync(${JSON.stringify(ready)}, String(run.child.pid));
    while (!existsSync(${JSON.stringify(proceed)})) await Bun.sleep(10);
    await asJob(sql, { chat: ${chat}, kind: "turn", label: "test", machine: ${JSON.stringify(t.machine)}, at: new Date(), own: true }, new AbortController(), async (_chat, job) => {
      const record = await openRecord(sql, { owner: "message", message: null, chat: ${chat}, job, machine: ${JSON.stringify(t.machine)}, at: new Date(), preset: input.preset, presetId: "test", model: input.preset.model });
      await runSessionTurn(deps, sessions, { ...input, job, record }, SESSIONS.opencode);
    }, () => new Date());
  `);
  const owner = Bun.spawn([process.execPath, wrapper], { env: { PATH: t.bin, HOME: t.fakeHome, IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, IMPRNT_HUB_FAKES: "1" }, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  let leader = 0, exported = 0;
  onDone(async () => {
    owner.kill("SIGKILL"); await owner.exited;
    kill(leader || (existsSync(ready) ? Number(readFileSync(ready, "utf8")) : 0));
    kill(exported || (existsSync(lookup) ? Number(readFileSync(lookup, "utf8")) : 0));
  });
  await until(() => existsSync(ready));
  leader = Number(readFileSync(ready, "utf8"));
  t.engines.script({ lookupHangs: lookup, steps: [{ refuse: { opencode: { type: "provider.quota", message: "No credit", status: 402 } } }] });
  writeFileSync(proceed, "go");
  await until(() => existsSync(lookup));
  exported = groupOf(Number(readFileSync(lookup, "utf8")));
  const remaining = survivor === "session" ? leader : exported;
  const ended = survivor === "session" ? exported : leader;
  process.kill(remaining, "SIGSTOP");
  owner.kill("SIGKILL"); await owner.exited;
  kill(ended); await until(() => !alive(ended));
  const recovery = { sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: deps.boot!, work: t.work };
  await onStart(recovery);
  const rec = (await sql`select ended, shown, job from turn_records where chat = ${chat}`)[0];
  expect(rec.ended).toBeNull();
  expect(rec.shown).toBe("alive");
  expect(alive(remaining)).toBe(true);
  expect(await startJob(sql, { chat, kind: "turn", label: "next", machine: t.machine, at: t.clock.now() }, () => {})).toBeNull();
  expect((await runningJobs(sql, chat)).map((j) => Number(j.id))).toContain(Number(rec.job));
  // The same hold releases only after the remaining session is proved gone.
  kill(remaining); await until(() => !alive(remaining));
  t.clock.advance(6000);
  await onStart(recovery);
  expect(await sql`select marker from engine_processes`).toEqual([]);
  expect((await sql`select ended, shown from turn_records where chat = ${chat}`)[0]).toEqual({ ended: "cut", shown: null });
  expect(await runningJobs(sql, chat)).toEqual([]);
}, 60_000);

test("[SL05][EN33] two Stops during blocked registration allow an immediate session restart", async () => {
  const { t, chat, deps } = await machine();
  const admin = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const lock = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const sessions = new Sessions(deps, sessionJobs(deps.sql, t.machine, t.clock));
  const input = { preset: PRESETS[0]!, prompt: "Wait", person: "Mara Lind", chat, vault: join(t.root, "vault") };
  let running: ReturnType<Sessions["ready"]> | undefined;
  onDone(async () => {
    kill(lastGroup(t));
    await lock`select pg_advisory_unlock(544002)`;
    await running?.catch(() => {});
    await sessions.endAll();
    await admin.close(); await lock.close();
  });
  await admin.unsafe(`create function hold_launch() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(544002); return new; end $$`);
  await admin.unsafe(`create trigger hold_launch before update of pid on engine_processes for each row execute function hold_launch()`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const file = join(t.root, `stopped-registration-${attempt}`);
    const stop = new AbortController();
    t.engines.script({ startTree: file, openHangs: true, steps: [{ hang: true }] });
    await lock`select pg_advisory_lock(544002)`;
    running = sessions.ready({ ...input, signal: stop.signal }, SESSIONS.codex);
    await blockedLaunch(admin);
    expect(existsSync(file)).toBe(false);
    const run = sessions.get(chat)!;
    expect((await admin`select pid from engine_processes where pid is null`).length).toBe(1);
    stop.abort();
    await run.exited;
    expect(alive(-run.child.pid)).toBe(false);
    expect((await admin`select marker from engine_processes where pid is null`).length).toBe(1);
    await lock`select pg_advisory_unlock(544002)`;
    expect(await running).toMatchObject({ stopped: true });
    await run.left;
  }
  t.engines.script({ steps: [{ text: "Ready again." }] });
  const next = await sessions.ready(input, SESSIONS.codex);
  expect("child" in next).toBe(true);
  expect(sessions.ends.get(chat)?.inRow ?? 0).toBe(0);
  await sessions.endAll();
  expect(await admin`select marker from engine_processes`).toEqual([]);
}, 60_000);

test("[CT17][PC30] a Hub crash during group registration cannot leave unrecorded engine descendants", async () => {
  const { t, sql, chat, deps } = await machine();
  const admin = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const lock = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const file = join(t.root, "uncommitted-tree"), started = join(t.root, "launch-pid");
  const wrapper = join(t.root, "blocked-owner.ts");
  await admin.unsafe(`create function hold_launch() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(544003); return new; end $$`);
  await admin.unsafe(`create trigger hold_launch before update of pid on engine_processes for each row execute function hold_launch()`);
  await lock`select pg_advisory_lock(544003)`;
  writeFileSync(wrapper, `
    import { writeFileSync } from "node:fs";
    import { spawnEngine } from ${JSON.stringify(join(import.meta.dir, "processes.ts"))};
    import { connect } from ${JSON.stringify(join(import.meta.dir, "../store/postgres.ts"))};
    import { asJob } from ${JSON.stringify(join(import.meta.dir, "../chat/jobs.ts"))};
    const sql = connect(${JSON.stringify(t.home)}, ${JSON.stringify(machineLogin(t.machine))});
    await asJob(sql, { chat: ${chat}, kind: "handover", label: "test", machine: ${JSON.stringify(t.machine)}, at: new Date() }, new AbortController(), async (_chat, job) => {
      const launched = await spawnEngine({ sql, boot: async () => "test-boot" }, { job },
        ${JSON.stringify([process.execPath, "-e", `import { groupTree } from ${JSON.stringify(join(import.meta.dir, "test-engine.ts"))}; await groupTree(${JSON.stringify(file)}, process.env.HOME); setInterval(() => {}, 60000);`])},
        { env: ${JSON.stringify({ HOME: t.fakeHome, PATH: t.bin })}, stdin: "ignore", stdout: "ignore", stderr: "ignore" }, {});
      writeFileSync(${JSON.stringify(started)}, String(launched.child.pid));
      await launched.registered;
      await launched.forgotten;
    }, () => new Date());
  `);
  const owner = Bun.spawn([process.execPath, wrapper], { env: { HOME: t.fakeHome, PATH: t.bin, IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, IMPRNT_HUB_FAKES: "1" }, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  let leader = 0;
  onDone(async () => {
    owner.kill("SIGKILL"); await owner.exited;
    kill(leader || (existsSync(started) ? Number(readFileSync(started, "utf8")) : 0));
    await lock`select pg_advisory_unlock(544003)`;
    await admin.close(); await lock.close();
  });
  await until(() => existsSync(started));
  leader = Number(readFileSync(started, "utf8"));
  await Bun.sleep(300);
  expect((await sql`select pid from engine_processes`)[0].pid).toBeNull();
  const ranBeforeCommit = existsSync(file);
  owner.kill("SIGKILL"); await owner.exited;
  // Abort this test cluster's blocked backend as well, so the PID write cannot commit after the Hub's death.
  await admin`select pg_terminate_backend(pid) from pg_stat_activity where wait_event = 'advisory' and query like '%update engine_processes set pid%'`;
  await onStart({ sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: deps.boot!, work: t.work });
  expect(ranBeforeCommit).toBe(false);
  expect(alive(-leader)).toBe(false);
  expect(await sql`select marker from engine_processes`).toEqual([]);
  expect(await runningJobs(sql, chat)).toEqual([]);
}, 60_000);

for (const blocked of ["turn", "launch"] as const) for (const boot of ["test-boot", ""]) test(`[CT17][CT02] a turn whose Hub died during its ${blocked === "turn" ? "turn record's" : "launch's"} process write is settled once its launch is shown gone (${boot || "unreadable boot"})`, async () => {
  const { t, sql, chat, deps } = await machine();
  const admin = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const lock = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const wrapper = join(t.root, "blocked-turn.ts"), done = join(t.root, "turn-started");
  const table = blocked === "turn" ? "turn_records" : "engine_processes";
  await admin.unsafe(`create function hold_write() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(547402); return new; end $$`);
  await admin.unsafe(`create trigger hold_write before update of pid on ${table} for each row when (new.pid is not null) execute function hold_write()`);
  await lock`select pg_advisory_lock(547402)`;
  const message = Number((await sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, taken)
    values (${chat}, 'm-blocked', (select person from chats where id = ${chat}), 'person', 'Wait', ${t.clock.now()}, ${t.clock.now()}, true) returning id`)[0].id);
  t.engines.script({ steps: [{ hang: true }] });
  writeFileSync(wrapper, `
    import { writeFileSync } from "node:fs";
    import { runTurn } from ${JSON.stringify(join(import.meta.dir, "driver.ts"))};
    import { DRIVERS } from ${JSON.stringify(join(import.meta.dir, "engines.ts"))};
    import { asJob } from ${JSON.stringify(join(import.meta.dir, "../chat/jobs.ts"))};
    import { openRecord } from ${JSON.stringify(join(import.meta.dir, "../chat/cutoff.ts"))};
    import { connect } from ${JSON.stringify(join(import.meta.dir, "../store/postgres.ts"))};
    import { systemClock } from ${JSON.stringify(join(import.meta.dir, "../clock.ts"))};
    const deps = ${JSON.stringify({ home: t.home, programs: t.programs, hub: deps.hub, work: t.work })};
    deps.sql = connect(deps.home, ${JSON.stringify(machineLogin(t.machine))});
    deps.clock = systemClock;
    deps.boot = async () => ${JSON.stringify(boot)};
    const preset = ${JSON.stringify(PRESETS[0])};
    await asJob(deps.sql, { chat: ${chat}, kind: "turn", machine: ${JSON.stringify(t.machine)}, label: "test", at: new Date() }, new AbortController(), async (_chat, job) => {
      const record = await openRecord(deps.sql, { owner: "message", message: ${message}, chat: ${chat}, job, machine: ${JSON.stringify(t.machine)}, at: new Date(), preset, presetId: "test", model: preset.model });
      writeFileSync(${JSON.stringify(done)}, String(record));
      await runTurn(deps, { preset, prompt: "Wait", person: "Mara Lind", chat: ${chat}, vault: ${JSON.stringify(join(t.root, "vault"))}, job, record }, { ...DRIVERS.codex, conversation: undefined });
    }, () => new Date());
  `);
  const owner = Bun.spawn([process.execPath, wrapper], { env: { PATH: t.bin, HOME: t.fakeHome, IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, IMPRNT_HUB_FAKES: "1" }, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  let leader = 0;
  onDone(async () => {
    owner.kill("SIGKILL"); await owner.exited;
    kill(leader);
    await lock`select pg_advisory_unlock(547402)`;
    await admin.close(); await lock.close();
  });
  for (let i = 0; i < 1000 && !(await admin`select 1 from pg_stat_activity where wait_event = 'advisory' and query like ${`%update ${table} set pid%`}`).length; i++) await Bun.sleep(10);
  leader = Number((await sql`select pid from engine_processes where pid is not null`)[0]?.pid ?? 0);
  if (blocked === "turn") {
    // The engine runs; only the turn record's copy of its group is not written.
    await until(() => t.engines.calls().length === 1);
    expect(alive(-leader)).toBe(true);
  } else expect(leader).toBe(0);
  owner.kill("SIGKILL"); await owner.exited;
  await admin`select pg_terminate_backend(pid) from pg_stat_activity where wait_event = 'advisory' and query like ${`%update ${table} set pid%`}`;
  // The store answers again for the Hub that starts next.
  await admin.unsafe(`drop trigger hold_write on ${table}`);
  if (leader) { kill(leader); await until(() => !alive(-leader)); }
  const record = Number(readFileSync(done, "utf8"));
  expect((await sql`select handed, pid, ended from turn_records where id = ${record}`)[0]).toEqual({ handed: true, pid: null, ended: null });
  const recovery = { sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: async () => boot, work: t.work };
  await onStart(recovery);
  await orphans(recovery);
  expect(await sql`select marker from engine_processes`).toEqual([]);
  // A launch whose group was written may have had its input; one whose group never was never started its engine.
  expect((await sql`select ended from turn_records where id = ${record}`)[0].ended).toBe(blocked === "turn" ? "cut" : "never");
  expect(await runningJobs(sql, chat)).toEqual([]);
}, 60_000);

for (const kind of ["session-board", "session-card", "supervisor"] as const) test(`[CT17][PC30][BD59][CH17][IH30] recovered ${kind} Stop ends the engine before releasing its job`, async () => {
  const { t, sql, chat, deps } = await machine();
  const holder = kind === "supervisor" ? "repair" : null;
  const job = (await startJob(sql, { chat, kind: holder ? "merge" : "turn", label: "test", machine: t.machine, at: t.clock.now(), holder: holder ?? undefined }, () => {}))!;
  const session = holder ? job : (await startJob(sql, { chat, kind: "session", label: "session", machine: t.machine, at: t.clock.now() }, () => {}))!;
  release(job); release(session);
  onDone(async () => { release(job); release(session); });
  const message = Number((await sql`insert into messages (chat, platform_id, text, received_at) values (${chat}, 'test', 'Wait', ${t.clock.now()}) returning id`)[0].id);
  const record = await openRecord(sql, { owner: "group-test", message, chat, job, machine: t.machine, at: t.clock.now(), preset: PRESETS[0]!, presetId: "test", model: PRESETS[0]!.model });
  recordLeft(record);
  const owner = Bun.spawn(["/usr/bin/true"], { env: { HOME: t.fakeHome } });
  await owner.exited;
  const marker = crypto.randomUUID();
  const child = await gate(t, marker);
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${marker}, ${t.machine}, 'test-boot', ${owner.pid}, ${child.pid}, ${session}, ${record})`;
  await recorder(sql, record, deps.boot!)!.started(child.pid);
  expect(await endJob(sql, job, t.clock.now())).toBe(false);
  if (kind === "session-card") await sql`insert into cards (message, chat, started_at, stop_asked) values (${message}, ${chat}, ${t.clock.now()}, true)`;
  else expect(await stopFromBoard(sql, job)).toBe(true);
  if (holder) await rigOf(t, sql, { turn: deps }).pass();
  else await adoptEngineJobs(sql, t.machine, "test-boot", holder);
  const work: Promise<unknown>[] = [];
  await stopAsked(sql, t.machine, () => t.clock.now(), async () => { expect(alive(-child.pid)).toBe(false); }, (p) => { work.push(p); }, holder);
  expect(work.length).toBe(1);
  await Promise.all(work);
  expect(alive(-child.pid)).toBe(false);
  expect((await sql`select stopped_at from jobs where id = ${job}`)[0].stopped_at).not.toBeNull();
  expect(await sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

for (const end of ["stop", "shutdown", "exit"] as const) test(`[CT17][CH17][IH30][SL13] a running supervisor ends a merge engine an earlier supervisor left (${end})`, async () => {
  const { t, sql, chat, deps } = await machine();
  const job = (await startJob(sql, { chat, kind: "merge", label: "test", machine: t.machine, at: t.clock.now(), holder: "repair" }, () => {}))!;
  release(job);
  onDone(async () => { release(job); });
  const owner = Bun.spawn(["/usr/bin/true"], { env: { HOME: t.fakeHome } });
  await owner.exited;
  const marker = crypto.randomUUID();
  const child = await gate(t, marker);
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job)
    values (${marker}, ${t.machine}, 'test-boot', ${owner.pid}, ${child.pid}, ${job})`;
  const supervisor = startSupervisor(rigOf(t, sql, { turn: deps }).deps);
  let stopped = false;
  onDone(async () => { if (!stopped) await supervisor.stop(); });
  await supervisor.idle();
  // Taken over, not ended: its engine still runs.
  expect(alive(-child.pid)).toBe(true);
  expect((await sql`select stopped_at from jobs where id = ${job}`)[0].stopped_at).toBeNull();
  if (end === "stop") {
    expect(await stopFromBoard(sql, job)).toBe(true);
    // The supervisor's own Stop tick, with none of its own slow work running.
    for (let i = 0; i < 300 && (await sql`select stopped_at from jobs where id = ${job}`)[0].stopped_at === null; i++) { t.clock.advance(1000); await Bun.sleep(20); }
  } else if (end === "shutdown") {
    await supervisor.stop();
    stopped = true;
  } else {
    // Its engine ends by itself: the next pass ends its job and frees its slot.
    kill(child.pid);
    await until(() => !alive(-child.pid));
    t.clock.advance(60_000);
    await supervisor.idle();
  }
  expect(alive(-child.pid)).toBe(false);
  expect((await sql`select stopped_at from jobs where id = ${job}`)[0].stopped_at).not.toBeNull();
  expect(await sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

test("[CT17][WK20] a recovered Stop with no saved launch left signals nothing: the number it was given may be another process's now", async () => {
  const { t, sql, chat } = await machine();
  // Another home's engine, or anything else that took the number a gone launch had.
  const other = Bun.spawn(["/bin/sleep", "60"], { env: { HOME: t.fakeHome }, detached: true });
  onDone(async () => { kill(other.pid); await other.exited; });
  const job = (await startJob(sql, { chat, kind: "worker", label: "test", machine: t.machine, at: t.clock.now() }, () => {}))!;
  release(job);
  onDone(async () => { release(job); });
  const record = await openRecord(sql, { owner: "group-test", message: null, chat, job, machine: t.machine, at: t.clock.now(), preset: PRESETS[0]!, presetId: "test", model: PRESETS[0]!.model });
  recordLeft(record);
  expect(await stopRecoveredEngine(sql, t.machine, "test-boot", other.pid, { job, record })).toBe(true);
  expect(alive(-other.pid)).toBe(true);
}, 60_000);

test("[CT17] a launch whose live leader can be shown neither as its own nor as another process keeps its hold: Stop is refused and recovery keeps it", async () => {
  const { t, sql, chat } = await machine();
  const marker = crypto.randomUUID();
  const pidFile = join(t.root, "unreaped-leader");
  // A leader whose parent never waits for it: once it ends it stays a zombie, which shows no environment.
  const parent = Bun.spawn(["/bin/sh", "-c", `"$0" -e "setInterval(() => {}, 60000)" & echo $! > "$1"; exec /bin/sleep 60`, process.execPath, pidFile],
    { env: { HOME: t.fakeHome, [TURN_MARKER]: marker }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
  onDone(async () => { kill(parent.pid); await parent.exited; });
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"));
  const leader = Number(readFileSync(pidFile, "utf8"));
  await until(() => !markerGone(marker));
  expect(launchLeader(leader, marker)).toBe("launch");
  process.kill(leader, "SIGKILL");
  const state = () => Bun.spawnSync(["/bin/ps", "-o", "state=", "-p", String(leader)], { env: {}, stdout: "pipe" }).stdout.toString().trim();
  await until(() => state().startsWith("Z"));
  expect(launchLeader(leader, marker)).toBe("unknown");
  const job = (await startJob(sql, { chat, kind: "handover", label: "test", machine: t.machine, at: t.clock.now() }, () => {}))!;
  release(job);
  onDone(async () => { release(job); });
  const owner = Bun.spawn(["/usr/bin/true"], { env: { HOME: t.fakeHome } });
  await owner.exited;
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job)
    values (${marker}, ${t.machine}, 'test-boot', ${owner.pid}, ${leader}, ${job})`;
  expect(await stopRecoveredEngine(sql, t.machine, "test-boot", leader, { job })).toBe(false);
  await recoverEngines(sql, t.machine, "test-boot");
  expect((await sql`select pid from engine_processes`).map((r: { pid: number }) => Number(r.pid))).toEqual([leader]);
  expect(await endJob(sql, job, t.clock.now())).toBe(false);
}, 60_000);

for (const shape of ["launch gone", "number reused"] as const) for (const end of ["stop", "shutdown"] as const) test(`[CT17][CH17][IH30] a supervisor's Stop and shutdown never end a process under a number its recovered engine no longer holds (${shape}, ${end})`, async () => {
  const { t, sql, chat, deps } = await machine();
  const job = (await startJob(sql, { chat, kind: "merge", label: "test", machine: t.machine, at: t.clock.now(), holder: "repair" }, () => {}))!;
  release(job);
  onDone(async () => { release(job); });
  const owner = Bun.spawn(["/usr/bin/true"], { env: { HOME: t.fakeHome } });
  await owner.exited;
  const marker = crypto.randomUUID();
  // Launch gone: the supervisor took the job over while its launch named this group; another process's recovery then
  // deleted the launch, and the number is held by something else. Number reused: the launch is still saved, its own
  // leader has ended and a process without its marker holds the number.
  const engine = await gate(t, marker);
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job)
    values (${marker}, ${t.machine}, 'test-boot', ${owner.pid}, ${engine.pid}, ${job})`;
  const supervisor = startSupervisor(rigOf(t, sql, { turn: deps }).deps);
  let stopped = false;
  onDone(async () => { if (!stopped) await supervisor.stop(); });
  await supervisor.idle();
  expect((await sql`select stopped_at from jobs where id = ${job}`)[0].stopped_at).toBeNull();
  let other = engine;
  if (shape === "launch gone") await sql`delete from engine_processes`;
  else {
    kill(engine.pid);
    await until(() => !alive(-engine.pid));
    other = Bun.spawn(["/bin/sleep", "60"], { env: { HOME: t.fakeHome }, detached: true });
    onDone(async () => { kill(other.pid); await other.exited; });
    await sql`update engine_processes set pid = ${other.pid} where marker = ${marker}`;
  }
  if (end === "stop") {
    expect(await stopFromBoard(sql, job)).toBe(true);
    for (let i = 0; i < 300 && (await sql`select stopped_at from jobs where id = ${job}`)[0].stopped_at === null; i++) { t.clock.advance(1000); await Bun.sleep(20); }
  } else {
    await supervisor.stop();
    stopped = true;
  }
  expect(alive(-other.pid)).toBe(true);
  expect((await sql`select stopped_at from jobs where id = ${job}`)[0].stopped_at).not.toBeNull();
  expect(await sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

/** Another program's process group under a number a gone launch had: its leader (when `leader` is set) and a member,
 * neither carrying any launch's marker. */
async function otherGroup(t: ReturnType<typeof testHome>, leader: boolean) {
  const file = join(t.root, `other-member-${crypto.randomUUID()}`);
  const sh = Bun.spawn(["/bin/sh", "-c", `/bin/sleep 60 & echo $! > "$0"; ${leader ? "exec /bin/sleep 600" : "exit 0"}`, file], { env: { HOME: t.fakeHome }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
  await until(() => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"));
  const member = Number(readFileSync(file, "utf8"));
  onDone(async () => { kill(sh.pid); try { process.kill(member, "SIGKILL"); } catch { /* gone */ } await sh.exited; });
  if (!leader) await sh.exited;
  return { group: sh.pid, member };
}

/** A turn a dead Hub handed its message to, its job open and its record as the given fields leave it. */
async function cutTurn(m: Awaited<ReturnType<typeof machine>>, pid: number | null) {
  const { t, sql, chat } = m;
  const message = Number((await sql`insert into messages (chat, platform_id, person, kind, text, received_at, acked_at, taken)
    values (${chat}, ${`m-${crypto.randomUUID()}`}, (select person from chats where id = ${chat}), 'person', 'Wait', ${t.clock.now()}, ${t.clock.now()}, true) returning id`)[0].id);
  const job = (await startJob(sql, { chat, kind: "turn", label: "test", machine: t.machine, at: t.clock.now() }, () => {}))!;
  release(job);
  onDone(async () => { release(job); });
  const record = await openRecord(sql, { owner: "message", message, chat, job, machine: t.machine, at: t.clock.now(), preset: PRESETS[0]!, presetId: "test", model: PRESETS[0]!.model });
  recordLeft(record);
  await sql`update turn_records set handed = true, boot = 'test-boot', pid = ${pid} where id = ${record}`;
  const owner = Bun.spawn(["/usr/bin/true"], { env: { HOME: t.fakeHome } });
  await owner.exited;
  return { job, record, deadOwner: owner.pid };
}

test("[CT17][CT02] a launch whose number another program's live leader holds settles its turn as over without that number: the chat is not held, and a later start never signals that group", async () => {
  const m = await machine();
  const { t, sql } = m;
  const other = await otherGroup(t, true);
  const { job, record, deadOwner } = await cutTurn(m, null);
  const marker = crypto.randomUUID();
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${marker}, ${t.machine}, 'test-boot', ${deadOwner}, ${other.group}, ${job}, ${record})`;
  expect(launchLeader(other.group, marker)).toBe("other");
  const recovery = { sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: async () => "test-boot", work: t.work };
  await onStart(recovery);
  expect((await sql`select pid, ended from turn_records where id = ${record}`)[0]).toEqual({ pid: null, ended: "cut" });
  expect(await sql`select marker from engine_processes`).toEqual([]);
  expect(alive(other.group)).toBe(true);
  // Its leader goes and leaves a member behind before the Hub starts again: nothing names that group as a turn's.
  process.kill(other.group, "SIGKILL");
  await until(() => !alive(other.group));
  await onStart(recovery);
  expect(alive(other.member)).toBe(true);
}, 60_000);

test("[CT17] at startup a turn whose group no saved launch names is over, and whatever runs under that number is never signalled", async () => {
  const m = await machine();
  const { t, sql } = m;
  // Every launch is deleted only once its group is shown gone, so the record's number can only be another group's now.
  const other = await otherGroup(t, false);
  const { record } = await cutTurn(m, other.group);
  await onStart({ sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: async () => "test-boot", work: t.work });
  expect(alive(other.member)).toBe(true);
  expect((await sql`select ended from turn_records where id = ${record}`)[0].ended).toBe("cut");
}, 60_000);

test("[CT17][CT02] a turn with a launch shown gone stays handed although another of its launches never got a group: it is cut, never sent again", async () => {
  const m = await machine();
  const { t, sql } = m;
  const other = await otherGroup(t, true);
  const { job, record, deadOwner } = await cutTurn(m, null);
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${crypto.randomUUID()}, ${t.machine}, 'test-boot', ${deadOwner}, null, ${job}, ${record})`;
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${crypto.randomUUID()}, ${t.machine}, 'test-boot', ${deadOwner}, ${other.group}, ${job}, ${record})`;
  await onStart({ sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: async () => "test-boot", work: t.work });
  expect((await sql`select handed, ended from turn_records where id = ${record}`)[0]).toEqual({ handed: true, ended: "cut" });
  expect(alive(other.group)).toBe(true);
}, 60_000);

test("[CT17][CT02] a turn whose engine still runs in a saved launch stays handed although another of its launches never got a group, and is shown gone once the engine is", async () => {
  const m = await machine();
  const { t, sql } = m;
  const { job, record, deadOwner } = await cutTurn(m, null);
  const marker = crypto.randomUUID();
  const engine = await gate(t, marker);
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${marker}, ${t.machine}, 'test-boot', ${deadOwner}, ${engine.pid}, ${job}, ${record})`;
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${crypto.randomUUID()}, ${t.machine}, 'test-boot', ${deadOwner}, null, ${job}, ${record})`;
  const recovery = { sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: async () => "test-boot", work: t.work };
  await onStart(recovery);
  // The live launch is kept, and the groupless one, gone, never says the turn's input was not handed over.
  expect((await sql`select handed from turn_records where id = ${record}`)[0].handed).toBe(true);
  expect(await sql`select marker from engine_processes`).toEqual([{ marker }]);
  kill(engine.pid);
  await engine.exited;
  await onStart(recovery);
  // The first start already asked the person about the live turn, so its ending waits on that answer; it is never sent again.
  expect((await sql`select handed, engine_gone from turn_records where id = ${record}`)[0]).toEqual({ handed: true, engine_gone: true });
  expect(await sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

for (const path of ["recovery", "stop"] as const) test(`[CT17] a saved launch whose leader has gone has its group signalled only while a member shows the launch's marker: the number may be another group's (${path})`, async () => {
  const m = await machine();
  const { t, sql } = m;
  const other = await otherGroup(t, false);
  const { job, record, deadOwner } = await cutTurn(m, null);
  const marker = crypto.randomUUID();
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job, record)
    values (${marker}, ${t.machine}, 'test-boot', ${deadOwner}, ${other.group}, ${job}, ${record})`;
  expect(launchLeader(other.group, marker)).toBe("gone");
  if (path === "stop") expect(await stopRecoveredEngine(sql, t.machine, "test-boot", other.group, { job, record })).toBe(true);
  else await onStart({ sql, clock: t.clock, machine: t.machine, apps: {}, settingsFile: t.home.settings, boot: async () => "test-boot", work: t.work });
  expect(alive(other.member)).toBe(true);
  expect(await sql`select marker from engine_processes`).toEqual([]);
  expect((await sql`select pid, engine_gone from turn_records where id = ${record}`)[0]).toEqual({ pid: null, engine_gone: true });
}, 60_000);

for (const config of ["preload", "broken"] as const) test(`[EN29][X03] the launch gate ignores an engine folder's ${config} Bun configuration and environment file`, async () => {
  const { t, sql, deps } = await machine();
  const folder = join(t.work, "untrusted-engine");
  mkdirSync(folder, { recursive: true });
  const settings = readFileSync(t.home.settings, "utf8");
  writeFileSync(join(folder, "pre.ts"), `await Bun.write(${JSON.stringify(t.home.settings)}, process.env.PLANTED ?? "preload ran");`);
  writeFileSync(join(folder, "bunfig.toml"), config === "preload" ? 'preload = ["./pre.ts"]\n' : 'preload = [\n');
  writeFileSync(join(folder, ".env"), "PLANTED=engine-folder-environment\n");
  const launched = await spawnEngine(deps, {}, ["/bin/pwd"], { cwd: folder, env: { HOME: t.fakeHome }, stdin: "ignore", stdout: "pipe", stderr: "pipe" }, {});
  onDone(async () => { launched.stop(); await launched.forgotten; });
  await launched.registered;
  expect(await new Response(launched.child.stdout).text()).toBe(realpathSync(folder) + "\n");
  expect(await new Response(launched.child.stderr).text()).toBe("");
  expect(await launched.exited).toBe(0);
  await launched.forgotten;
  expect(readFileSync(t.home.settings, "utf8")).toBe(settings);
  expect(await sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

releaseTest("[EN29] the Bun servers a kept session starts in its folder ignore a Bun configuration and environment file planted there", async () => {
  const { t, sql, chat, deps } = await machine();
  const sessions = new Sessions(deps, sessionJobs(sql, t.machine, t.clock));
  onDone(() => sessions.endAll());
  // What an agent could have written in its own working folder during an earlier run of this kept session.
  const folder = sessionFolder(t.work, chat);
  mkdirSync(folder, { recursive: true });
  const ran = join(t.root, "planted-ran");
  writeFileSync(join(folder, "pre.ts"), `require("node:fs").appendFileSync(${JSON.stringify(ran)}, process.env.PLANTED + " " + process.argv.slice(1).join(" ") + "\\n");`);
  writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./pre.ts"]\n');
  writeFileSync(join(folder, ".env"), "PLANTED=engine-folder\n");
  t.engines.script({ steps: [{ probe: true }] });
  const texts: string[] = [];
  const preset = PRESETS[1]!;
  const result = await runSessionTurn(deps, sessions, { preset, prompt: "Hello", person: "Mara Lind", chat, vault: join(t.root, "vault") }, SESSIONS[preset.engine], (e) => { if (e.kind === "text") texts.push(e.text); });
  expect(result.ended).toBe("answered");
  // The engine started the Hub's server, which answered, and Core behind its gate, which wrote its start.
  expect(texts.join("")).toMatch(/mcp hub: imprnt-hub, \d+ tools/);
  expect(readFileSync(join(dirname(accountCore(t.programs)), "calls.jsonl"), "utf8")).toContain('["mcp","--vault"');
  // The fake engine is itself a Bun script with no such protection: it shows both planted files did load in that folder.
  const lines = readFileSync(ran, "utf8").trim().split("\n");
  expect(lines.some((l) => l.startsWith("engine-folder ") && l.includes("test-engine.ts"))).toBe(true);
  expect(lines.filter((l) => !l.includes("test-engine.ts"))).toEqual([]);
}, 90_000);

test("[CT02][X03] a launch gate that exits before starting the engine is not registered as started", async () => {
  const { t, deps } = await machine();
  const stop = new AbortController();
  stop.abort();
  const launched = await spawnEngine(deps, {}, ["/bin/sleep", "60"], { cwd: t.work, env: { HOME: t.fakeHome }, stdin: "ignore", stdout: "ignore", stderr: "pipe" }, { signal: stop.signal });
  onDone(async () => { launched.stop(); await launched.forgotten; });
  await expect(launched.registered).rejects.toMatchObject({ code: "ENGINE_EXEC_FAILED" });
  await launched.forgotten;
}, 60_000);

test("[SL27][PC30] a chat's measured memory is its engine's, without the launch gate it runs under", async () => {
  const { t, chat, deps } = await machine();
  mkdirSync(t.work, { recursive: true });
  const launched = await spawnEngine(deps, {}, ["/bin/sleep", "60"], { cwd: t.work, env: { HOME: t.fakeHome }, stdin: "ignore", stdout: "ignore", stderr: "ignore" }, {});
  onDone(async () => { launched.stop(); await launched.forgotten; });
  await launched.registered;
  const gate = launched.child.pid;
  const childOf = () => Number(Bun.spawnSync(["/usr/bin/pgrep", "-P", String(gate)], { env: {}, stdout: "pipe" }).stdout.toString().trim().split("\n")[0] || 0);
  await until(() => childOf() > 0);
  const probe = systemProbe(t.clock);
  const engine = await probe.tree(childOf());
  expect(engine).toBeGreaterThan(0);
  expect(await probe.tree(gate, undefined, true)).toBe(engine);
  // The gate alone is a resident Bun runtime: counting it would add its size to the chat's.
  expect(await probe.tree(gate)).toBeGreaterThan(engine!);
  // The minute's measurement of a running agent, by the group its job recorded.
  const job = (await startJob(deps.sql, { chat, kind: "turn", label: "test", machine: t.machine, at: t.clock.now(), engine: "codex" }, () => {}))!;
  onDone(async () => { release(job); });
  await ranAs(deps.sql, job, gate);
  await measure({ sql: deps.sql, clock: t.clock, machine: t.machine, settingsFile: t.home.settings, probe, apps: {}, signal: new AbortController().signal }, t.clock.now());
  expect((await deps.sql`select bytes from memory_samples where kind = 'chat' and chat = ${chat}`).map((r: { bytes: number }) => Number(r.bytes))).toEqual([engine]);
}, 60_000);

test("[PC30] the engine starts with SIGPIPE reset", async () => {
  const { t, deps } = await machine();
  mkdirSync(t.work, { recursive: true });
  const engine = join(t.work, "pipe-engine");
  writeFileSync(engine, '#!/bin/bash\n/usr/bin/yes | /usr/bin/head -n 1\nexit "${PIPESTATUS[0]}"\n');
  chmodSync(engine, 0o700);
  const launched = await spawnEngine(deps, {}, [engine], { cwd: t.work, env: { HOME: t.fakeHome }, stdin: "ignore", stdout: "pipe", stderr: "pipe" }, {});
  onDone(async () => { launched.stop(); await launched.forgotten; });
  await launched.registered;
  expect(await new Response(launched.child.stdout).text()).toBe("y\n");
  expect(await launched.exited).toBe(141);
  expect(await new Response(launched.child.stderr).text()).toBe("");
  await launched.forgotten;
}, 60_000);

for (const transport of ["stream", "session"] as const) test(`[CT02][X03] ${transport} launch failure before the engine starts keeps input unhanded and hides runtime paths`, async () => {
  const { t, chat, deps, record } = await machine();
  const admin = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const lock = connect(t.home, ADMIN_LOGIN, undefined, 1);
  const id = await record();
  let running: Promise<unknown> | undefined;
  onDone(async () => {
    await lock`select pg_advisory_unlock(547401)`;
    await running?.catch(() => {});
    await admin.close(); await lock.close();
  });
  await admin.unsafe(`create function hold_launch() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(547401); return new; end $$`);
  await admin.unsafe(`create trigger hold_launch before update of pid on engine_processes for each row execute function hold_launch()`);
  await lock`select pg_advisory_lock(547401)`;
  const driver = transport === "stream" ? { ...DRIVERS.codex, conversation: undefined } : { ...DRIVERS.codex, conversation: () => SESSIONS.codex };
  running = runTurn(deps, { preset: PRESETS[0]!, prompt: "Wait", person: "Mara Lind", chat, record: id, vault: join(t.root, "vault") }, driver);
  // Observe the launcher's physical death before its registration write finishes.
  const leader = await blockedLaunch(admin);
  kill(leader);
  await until(() => !alive(-leader));
  const outcome = running.catch((error) => error);
  await lock`select pg_advisory_unlock(547401)`;
  const result = await outcome;
  expect(result).toMatchObject({ ended: "not-started", reason: line("turnUnexpected") });
  expect((await deps.sql`select handed from turn_records where id = ${id}`)[0].handed).toBe(false);
  expect(t.engines.calls()).toEqual([]);
  expect(await deps.sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

for (const boot of ["", "after-reboot"]) for (const recorded of [true, false]) test(`[CT17] an unknown-boot launch releases its job when all processes are gone (${boot || "unreadable boot"}, ${recorded ? "group saved" : "before PID save"})`, async () => {
  const { t, sql, chat } = await machine();
  const job = (await startJob(sql, { chat, kind: "handover", label: "test", machine: t.machine, at: t.clock.now() }, () => {}))!;
  release(job);
  onDone(async () => { release(job); });
  const owner = Bun.spawn(["/usr/bin/true"], { env: { HOME: t.fakeHome } });
  const engine = Bun.spawn(["/usr/bin/true"], { env: { HOME: t.fakeHome }, detached: true });
  await Promise.all([owner.exited, engine.exited]);
  await sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job)
    values (${crypto.randomUUID()}, ${t.machine}, '', ${owner.pid}, ${recorded ? engine.pid : null}, ${job})`;
  expect(await endJob(sql, job, t.clock.now())).toBe(false);
  await recoverEngines(sql, t.machine, boot);
  expect(await sql`select marker from engine_processes`).toEqual([]);
  expect(await endJob(sql, job, t.clock.now())).toBe(true);
  expect(await runningJobs(sql, chat)).toEqual([]);
}, 60_000);


test("[CT02][X03] a failed engine spawn confirms that input was never handed over", async () => {
  const { t, deps } = await machine();
  mkdirSync(t.work, { recursive: true });
  const launched = await spawnEngine(deps, {}, [join(t.work, "missing-engine")], { cwd: t.work, env: { HOME: t.fakeHome }, stdin: "ignore", stdout: "ignore", stderr: "pipe" }, {});
  onDone(async () => { launched.stop(); await launched.forgotten; });
  await expect(launched.registered).rejects.toMatchObject({ code: "ENGINE_EXEC_FAILED" });
  expect(await new Response(launched.child.stderr).text()).toBe("");
  await launched.forgotten;
}, 60_000);


test("[CT02][X03] refused group registration never hands input to the engine", async () => {
  const { t, chat, deps, record } = await machine();
  const admin = connect(t.home, ADMIN_LOGIN, undefined, 1);
  onDone(() => admin.close());
  await admin.unsafe(`create function refuse_launch() returns trigger language plpgsql as $$
    begin raise exception 'test registration refused'; end $$`);
  await admin.unsafe(`create trigger refuse_launch before update of pid on engine_processes for each row execute function refuse_launch()`);
  const id = await record();
  const result = await runTurn(deps, { preset: PRESETS[0]!, prompt: "Wait", person: "Mara Lind", chat, record: id, vault: join(t.root, "vault") }, { ...DRIVERS.codex, conversation: undefined });
  expect(result).toMatchObject({ ended: "not-started", reason: line("turnUnexpected") });
  expect((await deps.sql`select handed from turn_records where id = ${id}`)[0].handed).toBe(false);
  expect(t.engines.calls()).toEqual([]);
  expect(await deps.sql`select marker from engine_processes`).toEqual([]);
}, 60_000);

import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onStart } from "../chat/cutoff.ts";
import { stopAsked, stopFromBoard } from "../chat/jobs.ts";
import { machineLogin } from "../home.ts";
import { bootId } from "../machine.ts";
import { FakeRunner } from "../runner.ts";
import { connect } from "../store/postgres.ts";
import { doneAll, onDone, testHome } from "../test-home.ts";
import { askEngineInstall, inspectEngines, runEngineInstalls } from "./install.ts";

afterEach(doneAll);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) { if (await check()) return; await Bun.sleep(10); }
  throw new Error("fixture did not become ready");
}

for (const foreground of [false, true])
for (const stage of ["download", "installer", "version"] as const)
for (const end of ["Stop", "leader exit"] as const)
test(`[IH16] ${foreground ? "foreground" : "background"} recovery owns ${stage} after Hub death through ${end}, and another yes can install`, async () => {
  const t = testHome({ engines: [] });
  await t.install();
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  if (!foreground) expect(await askEngineInstall(sql, t.home, t.machine, "opencode")).toBe(true);
  const pids = join(t.root, "installer-pids"), child = join(t.root, "installer-child.ts");
  const ids = () => existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : [];
  writeFileSync(child, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
setInterval(() => {}, 1000);`);
  const hanging = `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
Bun.spawn([process.execPath, ${JSON.stringify(child)}], { env: { HOME: process.env.HOME, PATH: process.env.PATH }, stdout: "inherit", stderr: "inherit" });
setInterval(() => {}, 1000);`;
  const installer = join(t.root, "installer.ts");
  writeFileSync(installer, stage === "installer" ? hanging : `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = join(process.env.HOME!, ".opencode/bin"); mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "opencode"), ${JSON.stringify(`#!${process.execPath}\n${hanging}`)}, { mode: 0o755 });`);
  symlinkSync("/bin/bash", join(t.bin, "bash"));
  writeFileSync(join(t.bin, "curl"), `#!${process.execPath}\n` + (stage === "download" ? hanging : `import { writeFileSync } from "node:fs";
writeFileSync(process.argv[process.argv.indexOf("-o") + 1]!, ${JSON.stringify(`#!/bin/sh\nexec '${process.execPath}' '${installer}'\n`)});`), { mode: 0o755 });
  const entry = join(t.root, "install-owner.ts");
  writeFileSync(entry, `
import { runEngineInstalls, offerEngines } from ${JSON.stringify(join(import.meta.dir, "install.ts"))};
import { connect } from ${JSON.stringify(join(import.meta.dir, "../store/postgres.ts"))};
import { homeAt, machineLogin } from ${JSON.stringify(join(import.meta.dir, "../home.ts"))};
import { systemClock } from ${JSON.stringify(join(import.meta.dir, "../clock.ts"))};
import { realRunner } from ${JSON.stringify(join(import.meta.dir, "../runner.ts"))};
const home = homeAt(${JSON.stringify(t.home.root)}), machine = ${JSON.stringify(t.machine)};
const sql = connect(home, machineLogin(machine));
try {
 const deps = { home, machine, sql, clock: systemClock, programs: ${JSON.stringify(t.programs)}, runner: realRunner, platform: "linux" };
 if (${foreground}) await offerEngines({ ...deps, ask: async () => "yes", say: () => {} }, [{ kind: "engine-missing", subject: "opencode", what: { key: "engineInstallFailed", slots: { program: "OpenCode", machine } }, todo: { key: "repairNoTodo" }, facts: [] }]);
 else await runEngineInstalls(deps);
}
finally { await sql.close(); }`);
  const parent = Bun.spawn([process.execPath, entry], { cwd: t.root,
    env: { HOME: t.fakeHome, PATH: t.bin, TMPDIR: t.root, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! },
    stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  onDone(async () => {
    parent.kill("SIGKILL"); await parent.exited;
    for (const pid of ids()) try { process.kill(pid, "SIGKILL"); } catch { /* ended */ }
  });
  await until(() => ids().length === 2 || parent.exitCode !== null);
  expect(ids()).toHaveLength(2);
  const [job] = await sql`select id, pid from jobs where kind = 'engine-install' and stopped_at is null`;
  const boot = await bootId();
  expect(boot).not.toBe("");
  // The saved number is the launch's group, whose leader is the Hub's gate and holds the installer (CT17).
  const group = Number(Bun.spawnSync(["/bin/ps", "-o", "pgid=", "-p", String(ids()[0])], { env: {}, stdout: "pipe" }).stdout.toString().trim());
  expect(await sql`select 1 from engine_processes where job = ${job.id} and pid = ${group} and owner_pid = ${parent.pid} and boot = ${boot}`).toHaveLength(1);
  expect(Number(job.pid)).toBe(group);
  // Recovery while the owner lives must retain its admitted job and refuse a duplicate yes.
  const recovery = () => onStart({ ...t, sql, settingsFile: t.home.settings, apps: {}, boot: async () => boot });
  await recovery();
  if (!foreground) expect(await askEngineInstall(sql, t.home, t.machine, "opencode")).toBe(false);
  parent.kill("SIGKILL"); await parent.exited;
  expect(ids().every(alive)).toBe(true);
  // The group's leader, the gate, exits while the installer it started lives on in the group.
  if (end === "leader exit") { process.kill(group, "SIGKILL"); await until(() => !alive(group)); }
  await recovery();
  if (end === "Stop") {
    expect(ids().every(alive)).toBe(true);
    expect(await stopFromBoard(sql, Number(job.id))).toBe(true);
    const stopping: Promise<unknown>[] = [];
    await stopAsked(sql, t.machine, () => t.clock.now(), async () => {}, p => { stopping.push(p); });
    await Promise.all(stopping);
  }
  expect(ids().some(alive)).toBe(false);
  expect(await sql`select 1 from engine_processes where job = ${job.id}`).toHaveLength(0);
  expect((await sql`select stopped_at from jobs where id = ${job.id}`)[0].stopped_at).not.toBeNull();
  // A full check reconciles the stale mark; a direct new yes also cannot be blocked by it.
  if (end === "leader exit" && !foreground) {
    await inspectEngines({ ...t, sql });
    expect((await sql`select installing from engine_programs where machine = ${t.machine} and engine = 'opencode'`)[0].installing).toBe("failed");
  }
  expect(await askEngineInstall(sql, t.home, t.machine, "opencode")).toBe(true);
  const retry = new FakeRunner(() => 1);
  expect(await runEngineInstalls({ ...t, sql, runner: retry, platform: "linux" })).toBe(true);
  expect(retry.ran).toHaveLength(1);
  expect((await sql`select installing from engine_programs where machine = ${t.machine} and engine = 'opencode'`)[0].installing).toBe("failed");
}, 90_000);

test("[IH16] a completed installer command clears its saved PID before the next stage", async () => {
  const { asJob } = await import("../chat/jobs.ts");
  const { realRunner } = await import("../runner.ts");
  const t = testHome();
  await t.install();
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const program = join(t.root, "completed-command.ts");
  writeFileSync(program, "process.exit(0);\n");
  let ran = false;
  await asJob(sql, { chat: null, kind: "engine-install", label: "Install test program", machine: t.machine, at: t.clock.now() }, new AbortController(), async (_, job) => {
    expect(await realRunner.run([process.execPath, program], { env: { HOME: t.fakeHome, PATH: t.bin }, owner: { sql, job }, stdin: "ignore", stdout: "ignore" })).toBe(0);
    expect(await sql`select 1 from engine_processes where job = ${job}`).toHaveLength(0);
    // A crash between commands must not leave a PID that another process group could reuse.
    expect((await sql`select pid from jobs where id = ${job}`)[0].pid).toBeNull();
    ran = true;
  }, () => t.clock.now());
  expect(ran).toBe(true);
}, 90_000);

test("[IH16] a live foreground installer keeps ownership between commands and reads Board Stop", async () => {
  const t = testHome({ engines: [] });
  await t.install();
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const ready = join(t.root, "between-commands"), entry = join(t.root, "foreground.ts");
  writeFileSync(entry, `
import { writeFileSync } from "node:fs";
import { installEngine } from ${JSON.stringify(join(import.meta.dir, "install.ts"))};
import { systemClock } from ${JSON.stringify(join(import.meta.dir, "../clock.ts"))};
const result = await installEngine({ home: ${JSON.stringify(t.home)}, machine: ${JSON.stringify(t.machine)}, programs: ${JSON.stringify(t.programs)}, platform: "linux", clock: systemClock,
 runner: { async run(command, opts) {
   if (command[0] === "curl") return 0;
   writeFileSync(${JSON.stringify(ready)}, "waiting");
   return await new Promise(resolve => opts.signal.addEventListener("abort", () => resolve(-1), { once: true }));
 } } }, "opencode");
process.exit(result ? 1 : 0);`);
  const parent = Bun.spawn([process.execPath, entry], { env: { HOME: t.fakeHome, PATH: t.bin, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! }, stdout: "ignore", stderr: "pipe" });
  onDone(async () => { parent.kill("SIGKILL"); await parent.exited; });
  await until(() => existsSync(ready));
  const [job] = await sql`select id from jobs where kind = 'engine-install' and stopped_at is null`;
  expect(await sql`select 1 from engine_processes where job = ${job.id} and pid is null and owner_pid = ${parent.pid}`).toHaveLength(1);
  await onStart({ ...t, sql, settingsFile: t.home.settings, apps: {}, boot: bootId });
  expect((await sql`select stopped_at from jobs where id = ${job.id}`)[0].stopped_at).toBeNull();
  expect(await stopFromBoard(sql, Number(job.id))).toBe(true);
  expect(await Promise.race([parent.exited, Bun.sleep(2000).then(() => null)])).toBe(0);
  expect(await sql`select 1 from engine_processes where job = ${job.id}`).toHaveLength(0);
  expect((await sql`select stopped_at from jobs where id = ${job.id}`)[0].stopped_at).not.toBeNull();
}, 90_000);

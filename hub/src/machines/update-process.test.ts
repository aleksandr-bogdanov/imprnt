import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { repairRig } from "../repair/test-repair.ts";
import { realRunner } from "../runner.ts";
import { machineLogin } from "../home.ts";
import { askUpdate, runUpdate, withUpdateLock } from "./update.ts";

afterEach(doneAll, 60_000);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(ok: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 300; i++) { if (await ok()) return true; await Bun.sleep(10); }
  return await ok();
}

for (const held of [false, true]) test(`[IH29][BD50] killed updater cannot leave an installer writing after rollback${held ? "; recovery waits for the surviving command lease" : ""}`, async () => {
  const r = await repairRig();
  const version = join(r.t.root, "version");
  const ready = join(r.t.root, "installer.json");
  const writerReady = join(r.t.root, "writer-ready");
  const release = join(r.t.root, "release");
  const writer = join(r.t.root, "writer.ts");
  const installer = join(r.t.bin, "fixture-installer");
  const updater = join(r.t.root, "updater.ts");
  writeFileSync(version, "1.0.0");
  writeFileSync(writer, `
    import { existsSync, writeFileSync } from "node:fs";
    process.on("SIGTERM", () => {});
    writeFileSync(${JSON.stringify(writerReady)}, "ready");
    while (!existsSync(${JSON.stringify(release)})) await Bun.sleep(10);
    writeFileSync(${JSON.stringify(version)}, "1.1.0");
  `);
  writeFileSync(installer, `#!${process.execPath}
    import { writeFileSync } from "node:fs";
    if (process.argv.at(-1).endsWith("@1.1.0")) {
      const child = Bun.spawn([process.execPath, ${JSON.stringify(writer)}], { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
      writeFileSync(${JSON.stringify(ready)}, JSON.stringify([process.pid, child.pid, process.ppid]));
      await child.exited;
      writeFileSync(${JSON.stringify(version)}, "1.1.0");
    } else writeFileSync(${JSON.stringify(version)}, "1.0.0");
  `, { mode: 0o755 });
  writeFileSync(updater, `
    import { runUpdate } from ${JSON.stringify(import.meta.dir + "/update.ts")};
    import { realRunner } from ${JSON.stringify(import.meta.dir + "/../runner.ts")};
    import { FakeParts } from ${JSON.stringify(import.meta.dir + "/../repair/test-repair.ts")};
    import { connect } from ${JSON.stringify(import.meta.dir + "/../store/postgres.ts")};
    import { systemClock } from ${JSON.stringify(import.meta.dir + "/../clock.ts")};
    import { readFileSync } from "node:fs";
    const home = ${JSON.stringify(r.t.home)};
    const sql = connect(home, ${JSON.stringify(machineLogin(r.t.machine))});
    await runUpdate({ home, sql, machine: ${JSON.stringify(r.t.machine)}, services: new FakeParts(home.logs), clock: systemClock,
      log: { write() {} }, version: () => readFileSync(${JSON.stringify(version)}, "utf8"),
      runner: { run: (command, opts) => realRunner.run([${JSON.stringify(installer)}, ...command.slice(1)], opts) } });
    await sql.close();
  `);
  await r.sql`insert into hub_release (singleton, checked_at, version) values (true, ${r.t.clock.now()}, '1.1.0')`;
  await askUpdate(r.sql, r.t.clock.now());
  const child = Bun.spawn([process.execPath, updater], { cwd: r.t.root,
    env: { PATH: r.t.programs.path, HOME: r.t.fakeHome, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT ?? "", IMPRNT_HUB_FAKES: "1" },
    stdin: "ignore", stdout: "ignore", stderr: "pipe", detached: true });
  let pids: number[] = [];
  onDone(async () => {
    // Only processes created by this fixture: never a name-based cleanup.
    for (const pid of pids) { try { process.kill(pid, "SIGCONT"); } catch {} }
    child.kill("SIGKILL");
    await child.exited;
    for (const pid of pids) { try { process.kill(-pid, "SIGKILL"); } catch {} try { process.kill(pid, "SIGKILL"); } catch {} }
    await until(() => pids.every((pid) => !alive(pid)));
  });
  expect(await until(() => existsSync(ready) && existsSync(writerReady))).toBe(true);
  pids = JSON.parse(readFileSync(ready, "utf8"));
  expect(pids.slice(0, 2).every(alive)).toBe(true);
  const companion = pids[2]!;
  if (held) process.kill(companion, "SIGSTOP");
  child.kill("SIGKILL");
  await child.exited;
  let finished = false;
  const recovery = runUpdate({ home: r.t.home, sql: r.sql, machine: r.t.machine, clock: r.t.clock, log: r.t.log, services: r.parts,
    version: () => readFileSync(version, "utf8"), runner: { run: (command, opts) => realRunner.run([installer, ...command.slice(1)], {
      ...opts, env: { PATH: r.t.programs.path, HOME: r.t.fakeHome, LANG: "C.UTF-8" },
    }) } }).then(() => { finished = true; });
  onDone(async () => { try { process.kill(companion, "SIGCONT"); } catch {} await recovery; });
  if (held) {
    expect(await until(async () => (await r.sql`select 1 from pg_locks where locktype = 'advisory' and not granted`).length > 0)).toBe(true);
    expect(finished).toBe(false);
    expect((await r.sql`select state from updates`)[0].state).toBe("running");
    process.kill(companion, "SIGCONT");
  }
  await recovery;
  // Give any surviving writer its go-ahead, then wait for its exit before judging the final installation.
  writeFileSync(release, "go");
  expect(await until(() => pids.every((pid) => !alive(pid)))).toBe(true);
  expect(readFileSync(version, "utf8")).toBe("1.0.0");
  expect((await r.sql`select state, cause from updates`)[0]).toEqual({ state: "failed", cause: { key: "updateCauseInterrupted" } });
  expect(await askUpdate(r.sql, r.t.clock.now())).toEqual([r.t.machine]);
}, 60_000);


test("[IH29] a delayed installer cannot start after its updater lost the machine lock", async () => {
  const r = await repairRig();
  const marker = join(r.t.root, "late-write");
  const program = join(r.t.root, "late.ts");
  writeFileSync(program, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "late");`);
  const owner = await withUpdateLock(r.t.home, r.t.machine, async (sql) => Number((await sql`select pg_backend_pid() as pid`)[0].pid));
  expect(owner).not.toBeNull();
  const code = await realRunner.run([process.execPath, program], { cwd: r.t.home.root,
    env: { PATH: r.t.programs.path, HOME: r.t.fakeHome }, lease: { home: r.t.home, machine: r.t.machine, owner: owner! } });
  expect(existsSync(marker)).toBe(false);
  expect(code).not.toBe(0);
}, 60_000);

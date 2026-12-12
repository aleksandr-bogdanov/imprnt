import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { stopAsked } from "../chat/jobs.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { doneAll, onDone, testHome, type TestHome } from "../test-home.ts";

afterEach(doneAll);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) { if (await check()) return; await Bun.sleep(10); }
  throw new Error("fixture did not become ready");
}
function probe(t: TestHome, program = "opencode") {
  const file = join(t.root, "probe-pids"), child = join(t.root, "probe-child.ts");
  writeFileSync(child, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(file)}, process.pid + "\\n");
setInterval(() => {}, 1000);`);
  writeFileSync(join(t.bin, program), `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(file)}, process.pid + "\\n");
Bun.spawn([process.execPath, ${JSON.stringify(child)}], { env: { HOME: process.env.HOME, PATH: process.env.PATH }, stdout: "inherit", stderr: "inherit" });
setInterval(() => {}, 1000);`, { mode: 0o755 });
  const ids = () => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(Number) : [];
  onDone(async () => { for (const pid of ids()) try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } });
  return ids;
}

for (const program of ["opencode", "git"])
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
test(`[IH16] check CLI ${program} ${signal} reaps its version probe and descendant before exiting`, async () => {
  const t = testHome();
  await t.install();
  const ids = probe(t, program), parent = t.cliRunning(["check"]);
  await until(() => ids().length === 2);
  parent.kill(signal);
  expect(await Promise.race([parent.exited, Bun.sleep(3000).then(() => null)])).toBe(signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143);
  expect(ids().some(alive)).toBe(false);
  const sql = connect(t.home, machineLogin(t.machine));
  try {
    expect(await sql`select 1 from warnings where kind in ('engine-unread', 'program-version', 'tailscale-down')`).toHaveLength(0);
    expect(await sql`select 1 from engine_programs where problem = 'engine-unread'`).toHaveLength(0);
  } finally { await sql.close(); }
  expect(await new Response(parent.stdout as ReadableStream<Uint8Array>).text()).not.toContain("check: all");
}, 90_000);

test("[IH16] Board shutdown cancels Check again and awaits its whole probe group", async () => {
  const t = testHome();
  await t.install();
  const b = await testBoard(t);
  onDone(() => b.stop());
  const ids = probe(t);
  expect((await b.post("/check", {})).status).toBe(200);
  await until(() => ids().length === 2);
  expect(await Promise.race([b.stop().then(() => true), Bun.sleep(3000).then(() => false)])).toBe(true);
  expect(ids().some(alive)).toBe(false);
  const sql = connect(t.home, machineLogin(t.machine));
  try {
    expect(await sql`select 1 from warnings where kind in ('engine-unread', 'program-version', 'tailscale-down')`).toHaveLength(0);
    expect(await sql`select 1 from engine_programs where problem = 'engine-unread'`).toHaveLength(0);
  } finally { await sql.close(); }
}, 90_000);

test("[IH16] Settings probes obey machine admission and shared Stop, then can be checked again", async () => {
  const t = testHome();
  await t.install();
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const b = await testBoard(t);
  onDone(() => b.stop());
  const ids = probe(t);
  await sql`update machines set closed = true where machine = ${t.machine}`;
  await b.get("/settings");
  expect(await Promise.race([b.settle().then(() => true), Bun.sleep(2000).then(() => false)])).toBe(true);
  expect(ids()).toEqual([]);
  expect(await sql`select 1 from jobs where kind = 'engine-check' and stopped_at is null`).toHaveLength(0);
  await sql`update machines set closed = false where machine = ${t.machine}`;
  await b.get("/settings");
  await until(() => ids().length === 2);
  expect(await sql`select 1 from jobs where kind = 'engine-check' and stopped_at is null`).toHaveLength(1);
  await sql`update jobs set stop_asked = true where kind = 'engine-check' and stopped_at is null`;
  const stopping: Promise<unknown>[] = [];
  await stopAsked(sql, t.machine, () => t.clock.now(), async () => {}, p => { stopping.push(p); }, "board");
  expect(await Promise.race([Promise.all(stopping).then(() => true), Bun.sleep(3000).then(() => false)])).toBe(true);
  expect(ids().some(alive)).toBe(false);
  expect(await sql`select 1 from jobs where kind = 'engine-check' and stopped_at is null`).toHaveLength(0);
  await b.get("/settings");
  await until(() => ids().length === 4);
  await b.stop();
  expect(ids().some(alive)).toBe(false);
}, 90_000);

for (const lock of [false, true]) test(`[IH16] regular Board check ${lock ? "can stop while waiting for the check lock" : "obeys machine admission and shared Stop"}`, async () => {
  const t = testHome();
  await t.install();
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  const b = await testBoard(t);
  onDone(() => b.stop());
  const ids = probe(t);
  if (lock) {
    const { checkLockKey } = await import("../store/store.ts");
    await sql`select pg_advisory_lock(hashtext(${checkLockKey(t.machine)}))`;
  } else {
    await sql`update machines set closed = true where machine = ${t.machine}`;
    await b.post("/check", {});
    expect(await Promise.race([b.settle().then(() => true), Bun.sleep(1000).then(() => false)])).toBe(true);
    expect(ids()).toEqual([]);
    expect(await sql`select 1 from jobs where kind = 'engine-check' and stopped_at is null`).toHaveLength(0);
    await sql`update machines set closed = false where machine = ${t.machine}`;
  }
  await b.post("/check", {});
  await until(async () => (await sql`select 1 from jobs where kind = 'engine-check' and stopped_at is null`).length === 1);
  if (!lock) await until(() => ids().length === 2);
  await sql`update jobs set stop_asked = true where kind = 'engine-check' and stopped_at is null`;
  const stopping: Promise<unknown>[] = [];
  await stopAsked(sql, t.machine, () => t.clock.now(), async () => {}, p => { stopping.push(p); }, "board");
  try {
    expect(await Promise.race([Promise.all(stopping).then(() => true), Bun.sleep(2000).then(() => false)])).toBe(true);
    expect(ids().some(alive)).toBe(false);
  } finally { await sql`select pg_advisory_unlock_all()`; }
  await b.stop();
}, 90_000);

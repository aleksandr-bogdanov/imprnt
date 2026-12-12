import { afterEach, expect, test } from "bun:test";
import { doneAll, onDone } from "../test-home.ts";
import { repairRig } from "../repair/test-repair.ts";
import { twoMachines } from "./test-machines.ts";
import { askUpdate, runUpdate } from "./update.ts";
import { startMachine } from "./runtime.ts";
import { stopAsked, stopFromBoard } from "../chat/jobs.ts";
import type { Runner } from "../runner.ts";

afterEach(doneAll);
async function until(ok: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 300; i++) { if (await ok()) return true; await Bun.sleep(10); }
  return false;
}

test("[IH36][IH29] recovery publishes the restored main version before a join can select it", async () => {
  const x = await twoMachines({ release: "1.2.0" });
  const main = x.h.t.machine;
  const start = x.services.start;
  x.services.start = async part => {
    if (part === "repair" && x.installed[main]!.version === "1.2.0") {
      // A restarted runtime has already reported the version that recovery must replace.
      await x.h.sql`update machines set version = '1.2.0' where machine = ${main}`;
      throw new Error("repair cannot start");
    }
    return start(part);
  };
  await askUpdate(x.h.sql, x.h.t.clock.now());
  await runUpdate({ ...x.h.t, sql: x.h.sql, services: x.services, runner: x.runners[main]!, version: () => x.installed[main]!.version });
  expect(x.installed[main]!.version).toBe("1.0.0");
  expect((await x.h.sql`select version from machines where machine = ${main}`)[0].version).toBe("1.0.0");
  x.installed.attic!.version = "1.3.0";
  await x.joined();
  expect(x.installed.attic!.version).toBe("1.0.0");
  await x.run(2);
  expect((await x.h.sql`select distinct version from machines where state = 'joined'`).map((r: { version: string }) => r.version)).toEqual(["1.0.0"]);
}, 120_000);

for (const stage of ["npm", "imprnt-hub", "recovery"]) test(`[IH29][BD50] a stalled ${stage} command reaches its deadline and releases the update for Retry`, async () => {
  const r = await repairRig();
  let version = "1.0.0";
  await r.sql`update machines set version = ${version}`;
  await askUpdate(r.sql, r.t.clock.now(), undefined, "1.2.0");
  let cancel!: () => void;
  let waiting = false;
  let ended = false;
  const runner: Runner = { async run(command, opts) {
    const restore = command.includes("imprnt-hub@1.0.0");
    if (stage === "recovery" && !restore) return 1;
    if ((stage === "recovery" && restore) || (stage !== "recovery" && command[0] === stage && !restore)) {
      waiting = true;
      await new Promise<void>(resolve => { cancel = resolve; opts?.signal?.addEventListener("abort", () => resolve(), { once: true }); });
      ended = true;
      return 1;
    }
    if (command[0] === "npm") version = command.at(-1)!.split("@")[1]!;
    return 0;
  } };
  const deps = { ...r.t, sql: r.sql, services: r.parts, runner, version: () => version };
  const work = runUpdate(deps);
  try {
    expect(await until(() => waiting)).toBe(true);
    r.t.clock.advance(10 * 60_000 - 1);
    expect(ended).toBe(false);
    r.t.clock.advance(1);
    expect(await until(() => ended)).toBe(true);
    await work;
    expect((await r.sql`select state from updates`)[0].state).toBe("failed");
    expect(await askUpdate(r.sql, r.t.clock.now(), r.t.machine)).toEqual([r.t.machine]);
    await runUpdate({ ...deps, runner: { async run(c) { if (c[0] === "npm") version = c.at(-1)!.split("@")[1]!; return 0; } } });
    expect((await r.sql`select state from updates order by id desc limit 1`)[0].state).toBe("done");
  } finally { cancel?.(); await work; }
}, 60_000);

test("[IH35] stopping a release check leaves tomorrow's check and runtime shutdown working", async () => {
  const r = await repairRig();
  let calls = 0;
  let aborted = 0;
  const runtime = startMachine({ ...r.t, sql: r.sql, services: r.parts, registry: { async latest(signal) {
    calls++;
    if (calls === 2) return "1.2.0";
    await new Promise<void>(resolve => signal.addEventListener("abort", () => { aborted++; resolve(); }, { once: true }));
    return null;
  } } });
  onDone(() => runtime.stop());
  r.t.clock.advance(1000);
  expect(await until(() => calls === 1)).toBe(true);
  const [job] = await r.sql`select id from jobs where kind = 'release-check' and stopped_at is null`;
  expect(await stopFromBoard(r.sql, Number(job.id))).toBe(true);
  const stops: Promise<unknown>[] = [];
  await stopAsked(r.sql, r.t.machine, () => r.t.clock.now(), async () => {}, p => { stops.push(p); });
  await Promise.all(stops);
  await runtime.idle();
  expect(aborted).toBe(1);
  r.t.clock.advance(86_400_000);
  await runtime.idle();
  r.t.clock.advance(1000);
  await runtime.idle();
  expect(calls).toBe(2);
  expect((await r.sql`select version from hub_release`)[0].version).toBe("1.2.0");
  r.t.clock.advance(86_400_000);
  await runtime.idle();
  r.t.clock.advance(1000);
  expect(await until(() => calls === 3)).toBe(true);
  await runtime.stop();
  expect(aborted).toBe(2);
}, 60_000);

for (const stage of ["packages", "verification"] as const) test(`[IH29][BD50] an unreadable version after ${stage} and failed recovery still ends with Retry`, async () => {
  const r = await repairRig();
  let readable = true;
  const commands: string[][] = [];
  await askUpdate(r.sql, r.t.clock.now(), undefined, "1.2.0");
  await runUpdate({ ...r.t, sql: r.sql, services: r.parts,
    version: () => { if (!readable) throw new Error("package.json is unreadable"); return "1.0.0"; },
    runner: { async run(c) { commands.push(c); readable = false; return stage === "packages" || c.includes("imprnt-hub@1.0.0") ? 1 : 0; } },
  });
  const [row] = await r.sql`select state, ended_at, cause from updates`;
  expect(row.state).toBe("failed");
  expect(row.ended_at).not.toBeNull();
  expect(row.cause.key).toBe("updateCauseNotRecovered");
  expect(commands.at(-1)).toContain("imprnt-hub@1.0.0");
  expect((await r.sql`select version from machines where machine = ${r.t.machine}`)[0].version).toBeNull();
  expect(await askUpdate(r.sql, r.t.clock.now(), r.t.machine)).toEqual([r.t.machine]);
}, 60_000);

test("[IH29][BD50] a version unreadable before the update claims it still ends in failure with Retry", async () => {
  const r = await repairRig();
  const commands: string[][] = [];
  await askUpdate(r.sql, r.t.clock.now(), undefined, "1.2.0");
  await runUpdate({ ...r.t, sql: r.sql, services: r.parts,
    version: () => { throw new Error("package.json is unreadable"); },
    runner: { async run(c) { commands.push(c); return 0; } },
  });
  const [row] = await r.sql`select state, ended_at, before_version from updates`;
  expect(row.state).toBe("failed");
  expect(row.ended_at).not.toBeNull();
  expect(row.before_version).toBeNull();
  expect(commands[0]).toEqual(["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"]);
  expect(await askUpdate(r.sql, r.t.clock.now(), r.t.machine)).toEqual([r.t.machine]);
}, 60_000);

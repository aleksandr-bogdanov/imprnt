import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { realRunner } from "./runner.ts";
import { doneAll, onDone, testHome } from "./test-home.ts";

afterEach(doneAll);

test("[IH29] the command runner ends descendants holding stderr when their parent exits", async () => {
  const t = testHome();
  const ready = join(t.root, "ready");
  const ids = join(t.root, "pids.json");
  const program = join(t.root, "command.ts");
  writeFileSync(program, `
    import { existsSync, writeFileSync } from "node:fs";
    if (process.argv[2] === "child") {
      process.stderr.write("child ready\\n");
      writeFileSync(${JSON.stringify(ready)}, "ready");
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    } else {
      const child = Bun.spawn([process.execPath, import.meta.path, "child"], { stdout: "inherit", stderr: "inherit", stdin: "ignore" });
      writeFileSync(${JSON.stringify(ids)}, JSON.stringify([process.pid, child.pid]));
      while (!existsSync(${JSON.stringify(ready)})) await Bun.sleep(10);
      process.exit(0);
    }
  `);
  let errors = "";
  let ended = false;
  const running = realRunner.run([process.execPath, program], { env: { PATH: t.bin, HOME: t.fakeHome }, errors: (text) => { errors += text; } })
    .then((code) => { ended = true; return code; });
  onDone(async () => {
    if (existsSync(ids)) for (const pid of JSON.parse(readFileSync(ids, "utf8")) as number[]) {
      try { process.kill(-pid, "SIGKILL"); } catch {} try { process.kill(pid, "SIGKILL"); } catch {}
    }
    await running;
  });
  for (let i = 0; i < 300 && !ended; i++) await Bun.sleep(10);
  expect(ended).toBe(true);
  expect(await running).toBe(0);
  expect(errors).toContain("child ready");
  const child = (JSON.parse(readFileSync(ids, "utf8")) as number[])[1]!;
  const alive = () => { try { process.kill(child, 0); return true; } catch { return false; } };
  for (let i = 0; i < 100 && alive(); i++) await Bun.sleep(10);
  expect(alive()).toBe(false);
}, 15_000);

for (const caller of ["runner", "backup", "sync"] as const) for (const stop of [false, true]) test(`[${caller === "runner" ? "IH29" : caller === "sync" ? "SY17" : "CH17"}] ${caller} wrapper retains ownership of TERM-resistant descendants with closed pipes${stop ? " on abort" : " on success"}`, async () => {
  const t = testHome();
  const ids = join(t.root, "resistant.json");
  const ready = join(t.root, "resistant-ready");
  const program = join(t.root, "resistant.ts");
  const wrapper = join(t.root, "wrapper.ts");
  writeFileSync(program, `
    import { existsSync, writeFileSync } from "node:fs";
    if (process.argv[2] === "child") {
      process.on("SIGTERM", () => {});
      writeFileSync(${JSON.stringify(ready)}, "ready");
      setInterval(() => {}, 1000);
    } else {
      const child = Bun.spawn([process.execPath, import.meta.path, "child"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: ${caller !== "runner"} });
      writeFileSync(${JSON.stringify(ids)}, JSON.stringify([process.pid, child.pid]));
      while (!existsSync(${JSON.stringify(ready)})) await Bun.sleep(10);
      ${stop ? "setInterval(() => {}, 1000);" : "process.exit(0);"}
    }
  `);
  const bin = join(t.root, "tools");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!${process.execPath}\n` + readFileSync(program, "utf8"), { mode: 0o700 });
  mkdirSync(t.home.root, { recursive: true });
  const command = JSON.stringify([process.execPath, program]);
  const env = JSON.stringify({ PATH: t.bin, HOME: t.fakeHome });
  const invoke = caller === "runner" ? `realRunner.run(${command}, { env: ${env}, signal: stop.signal })`
    : caller === "backup" ? `pipeline([${command}], { env: ${env}, signal: stop.signal })`
    : `cloneInto({ home: ${JSON.stringify(t.home)}, programs: ${JSON.stringify({ ...t.programs, path: bin })}, from: "fixture", into: ${JSON.stringify(join(t.home.root, "copy"))}, args: [], signal: stop.signal })`;
  writeFileSync(wrapper, `
    import { pipeline } from ${JSON.stringify(join(import.meta.dir, "backup/programs.ts"))};
    import { cloneInto } from ${JSON.stringify(join(import.meta.dir, "sync/git.ts"))};
    import { realRunner } from ${JSON.stringify(join(import.meta.dir, "runner.ts"))};
    import { existsSync } from "node:fs";
    const stop = new AbortController();
    const result = ${invoke};
    ${stop ? `while (!existsSync(${JSON.stringify(ready)})) await Bun.sleep(10); stop.abort();` : ""}
    await result;
    process.exit(0);
  `);
  const child = Bun.spawn([process.execPath, wrapper], { env: { PATH: t.bin, HOME: t.fakeHome }, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  onDone(async () => {
    child.kill("SIGKILL"); await child.exited;
    if (existsSync(ids)) for (const pid of JSON.parse(readFileSync(ids, "utf8"))) {
      try { process.kill(-pid, "SIGKILL"); } catch {} try { process.kill(pid, "SIGKILL"); } catch {}
    }
  });
  expect(await child.exited).toBe(0);
  expect(existsSync(ready)).toBe(true);
  for (const pid of JSON.parse(readFileSync(ids, "utf8"))) {
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
  }
}, 15_000);

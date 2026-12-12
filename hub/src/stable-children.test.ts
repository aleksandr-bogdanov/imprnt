import { afterEach, expect, test } from "bun:test";
import { constants, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone, sources, testHome } from "./test-home.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "./engines/driver.ts";
import { fakeLogin } from "./engines/test-engine.ts";

afterEach(doneAll, 60_000);

test("[IH34] a running Hub starts engines, Core, MCP and leased commands after its executable is deleted", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  t.engines.script({ steps: [{ text: "still answering" }] });
  const runtime = join(t.root, "Cellar/bun/old/bin/bun");
  mkdirSync(join(runtime, ".."), { recursive: true });
  copyFileSync(process.execPath, runtime, constants.COPYFILE_FICLONE);
  const probe = join(t.root, "survivor.ts");
  const marker = join(t.root, "installed");
  const updateMarker = join(t.root, "update-started");
  const updater = join(t.root, "update-fixture.ts");
  writeFileSync(updater, `require("node:fs").writeFileSync(${JSON.stringify(updateMarker)}, "started");`);
  const source = (name: string) => JSON.stringify(join(import.meta.dir, name));
  writeFileSync(probe, `
    import { rmSync, existsSync } from "node:fs";
    import { hubProgram, runTurn, mcpFor } from ${source("engines/driver.ts")};
    import { DRIVERS } from ${source("engines/engines.ts")};
    import { managerServices } from ${source("service-manager.ts")};
    import { connect } from ${source("store/postgres.ts")};
    import { machineLogin } from ${source("home.ts")};
    import { systemClock } from ${source("clock.ts")};
    import { realRunner, runProgram } from ${source("runner.ts")};
    const home = ${JSON.stringify(t.home)}, programs = ${JSON.stringify(t.programs)}, machine = ${JSON.stringify(t.machine)};
    const hub = hubProgram(programs);
    const services = managerServices({ platform: "darwin", home, programs, clock: systemClock,
      hub: { bun: process.execPath, cli: ${JSON.stringify(updater)} } });
    rmSync(process.execPath);
    const sql = connect(home, machineLogin(machine), undefined, 1);
    const env = { PATH: programs.path, HOME: programs.home, IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, IMPRNT_HUB_FAKES: "1" };
    try {
      const deps = { home, programs, hub, sql, clock: systemClock, work: ${JSON.stringify(t.work)} };
      const input = { person: "1", vault: ${JSON.stringify(join(t.root, "vault"))}, prompt: "Continue", preset: { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" } };
      const turn = await runTurn(deps, input, DRIVERS["claude-code"]);
      if (turn.ended !== "answered" || turn.text !== "still answering") throw new Error(JSON.stringify(turn));
      const servers = mcpFor(deps, input);
      if (!Array.isArray(servers)) throw new Error("MCP refused");
      for (const server of servers) {
        if (server.command !== hub.bun) throw new Error("MCP lost its stable runtime");
        const result = await runProgram([server.command, ...server.args], { env, clock: systemClock, withinMs: 10000,
          input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fixture", version: "1" } } }) + "\\n" });
        if (result?.code !== 0) throw new Error(JSON.stringify(result));
        if (server.name === "hub" && !result.out.includes('"result"')) throw new Error("MCP did not initialize");
      }
      await sql\`select pg_advisory_lock(hashtext(\${"update:" + machine}))\`;
      const owner = Number((await sql\`select pg_backend_pid() as pid\`)[0].pid);
      const code = await realRunner.run([hub.bun, "-e", ${JSON.stringify(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "done")`)}],
        { env, cwd: home.root, lease: { home, machine, owner }, stdin: "ignore" });
      if (code !== 0 || !existsSync(${JSON.stringify(marker)})) throw new Error("Leased command did not run");
      await services.startUpdate();
      for (let i = 0; i < 100 && !existsSync(${JSON.stringify(updateMarker)}); i++) await Bun.sleep(20);
      if (!existsSync(${JSON.stringify(updateMarker)})) throw new Error("Update program did not start");
      console.log("children survived");
    } finally { await sql.close(); }
  `);
  const child = Bun.spawn([runtime, probe], { env: { PATH: t.bin, HOME: t.fakeHome, TMPDIR: t.root,
    IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, stdout: "pipe", stderr: "pipe" });
  onDone(async () => { child.kill(); await child.exited; });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(err).toBe("");
  expect(code).toBe(0);
  expect(out).toContain("children survived");
}, 60_000);

test("[IH34] runtime callers never pass process.execPath to child programs", () => {
  // The resolver alone may inspect the original executable to locate Homebrew's stable link.
  // The CLI's removal/preview path publishes no executable and is covered by uninstall.test.ts.
  const offenders = sources().flatMap(f => f.text.split("\n").flatMap((text, i) =>
    text.includes("process.execPath") && f.name !== "service-bun.ts"
      && !(f.name === "cli.ts" && text.includes("registers ? serviceBun(programs.path) : process.execPath")) ? [`${f.name}:${i + 1}`] : []));
  expect(offenders).toEqual([]);
});

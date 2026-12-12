import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { absolutePath, BUN_SEALED, bunScript, hostPrograms } from "./bun-run.ts";
import { runLeased } from "./runner-worker.ts";
import { mcpFor } from "./engines/driver.ts";
import { coreCommand } from "./prerequisites.ts";
import { CLI, doneAll, testHome } from "./test-home.ts";

afterEach(doneAll);

test("[EN29] a Bun script the Hub starts ignores the Bun configuration and environment file of the folder it starts in", async () => {
  const t = testHome();
  const folder = join(t.root, "engine-folder"), scripts = join(t.root, "hub-scripts");
  mkdirSync(folder, { recursive: true });
  mkdirSync(scripts, { recursive: true });
  const ran = join(t.root, "planted-ran");
  // What an agent could leave in its own working folder for the next Bun program started there.
  writeFileSync(join(folder, "pre.ts"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "preload ran");`);
  writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./pre.ts"]\n');
  writeFileSync(join(folder, ".env"), "PLANTED=from-engine-folder\n");
  const script = join(scripts, "server.ts");
  writeFileSync(script, 'process.stdout.write(String(process.env.PLANTED ?? "none"));');
  const run = Bun.spawnSync(bunScript(process.execPath, script), { cwd: folder, env: { HOME: t.fakeHome, PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toBe("none");
  expect(existsSync(ran)).toBe(false);
});

test("[EN29] every Bun server the Hub hands an engine starts with Bun configuration and environment files off", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const settings = JSON.parse(readFileSync(t.home.settings, "utf8"));
  // A person's tool that signs in goes through the Hub's proxy, which is a Bun server of the Hub's too.
  writeFileSync(t.home.settings, JSON.stringify({ ...settings, people: { "1": { mcp: { tasks: { url: "https://tasks.invalid/mcp", login: "sign-in" } } } } }));
  const deps = { home: t.home, programs: t.programs, hub: { bun: process.execPath, cli: CLI } };
  const core = coreCommand(t.programs, process.execPath)!;
  expect(core.slice(0, 1 + BUN_SEALED.length)).toEqual([process.execPath, ...BUN_SEALED]);
  const lists = [
    mcpFor(deps, { person: "1", vault: join(t.root, "vault"), chat: 7, asker: 1, message: 3 }, join(t.work, "turn")),
    mcpFor(deps, { person: "1", vault: join(t.root, "vault"), chat: 7 }, join(t.work, "session"), true),
    mcpFor(deps, { person: "1", vault: join(t.root, "vault"), chat: 7, worker: 2 }),
    mcpFor(deps, { person: "1", vault: join(t.root, "vault"), readsFor: 7, harvest: true }),
    // Core without the gate, as a turn of no chat and no worker gets it.
    mcpFor(deps, { person: "1", vault: join(t.root, "vault") }),
  ];
  const bun = lists.flatMap((list) => {
    if ("refused" in list) throw new Error(String(list.refused));
    return list.filter((e) => e.command === process.execPath);
  });
  expect(new Set(bun.map((e) => e.name))).toEqual(new Set(["hub", "imprnt", "tasks"]));
  for (const e of bun) {
    expect(e.args!.slice(0, BUN_SEALED.length)).toEqual([...BUN_SEALED]);
    // The gate starts Core with the command after "--": sealed as well.
    const inner = e.args!.indexOf("--");
    if (inner >= 0) expect(e.args!.slice(inner + 1, inner + 2 + BUN_SEALED.length)).toEqual([process.execPath, ...BUN_SEALED]);
  }
});

test("[EN29] only absolute PATH entries find a program, never one in the folder a program starts in", () => {
  expect(absolutePath(["bin", "/usr/bin", "", ".", "./tools", "/opt/tools/bin"].join(delimiter))).toBe(["/usr/bin", "/opt/tools/bin"].join(delimiter));
  // The programs every Hub process finds, from the PATH its service or its installer gave it.
  expect(hostPrograms({ PATH: ["rel", "/usr/bin"].join(delimiter), HOME: "/srv/household" })).toEqual({ path: "/usr/bin", home: "/srv/household" });
});

test("[EN29] an update's lease holder ignores the Bun configuration of the folder its command runs in", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const folder = join(t.root, "release");
  mkdirSync(folder, { recursive: true });
  const ran = join(t.root, "planted-ran");
  writeFileSync(join(folder, "pre.ts"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "preload ran");`);
  writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./pre.ts"]\n');
  // An owner that holds no update lease: the companion starts in the folder, then runs nothing.
  const code = await runLeased(["/usr/bin/true"], { cwd: folder, env: { PATH: "/usr/bin:/bin", HOME: t.fakeHome }, lease: { home: t.home, machine: t.machine, owner: 0 } });
  expect(code).toBe(1);
  expect(existsSync(ran)).toBe(false);
}, 60_000);

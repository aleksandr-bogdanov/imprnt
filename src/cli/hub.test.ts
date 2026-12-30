import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, renameSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundle, sandbox, unbundle, type Sandbox } from "./test-cli.ts";
import { runInstaller } from "./install-package.ts";
import { CORE_VERSION } from "../version.ts";
import { line } from "../text/catalog.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.done());
afterAll(unbundle);

/** A stand-in for the Hub's program on the test PATH: it records its arguments and exits with a status of its own. */
function fakeHub(status: number): string {
  const log = join(box.s.root, "hub-args");
  const node = box.node();
  writeFileSync(join(box.bin, "imprnt-hub"), `#!${node}
require("fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write("the Hub answered\\n");
process.exit(${status});
`);
  chmodSync(join(box.bin, "imprnt-hub"), 0o755);
  return log;
}

test.skipIf(process.platform === "win32")("[IH24] Core's imprnt hub hands everything after hub to the Hub's own program and passes its exit status through", () => {
  const log = fakeHub(7);
  const r = box.cli(["hub", "install", "database", "--home", "/srv/hub"]);
  expect(r.code).toBe(7);
  expect(r.out).toBe("the Hub answered\n");
  expect(JSON.parse(readFileSync(log, "utf8"))).toEqual(["install", "database", "--home", "/srv/hub"]);
  fakeHub(0);
  expect(box.cli(["hub", "check"]).code).toBe(0);
});

test("[IH24] with only Core installed, imprnt hub says the Hub is not installed and how to get it", () => {
  const r = box.cli(["hub", "check"]);
  expect(r.code).toBe(1);
  expect(r.err).toBe(`${line("hubMissing")}\n`);
});


test("[SU02][IH24] Core fetches its matching Hub release and runs install, and a failed fetch runs nothing", () => {
  const log = fakeHub(7);
  renameSync(join(box.bin, "imprnt-hub"), join(box.bin, "pending-hub"));
  const npm = join(box.bin, "fake-npm");
  const calls = join(box.s.root, "npm-args");
  const script = `#!${box.node()}
const fs = require("fs");
fs.writeFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)));
fs.renameSync(${JSON.stringify(join(box.bin, "pending-hub"))}, ${JSON.stringify(join(box.bin, "imprnt-hub"))});
`;
  writeFileSync(npm, script, { mode: 0o755 });
  const env = { IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_FAKE_NPM: npm };
  const r = box.cli(["hub", "install", "database", "--home", box.s.root], env);
  expect(r.code).toBe(7);
  expect(JSON.parse(readFileSync(calls, "utf8"))).toEqual(["i", "-g", `imprnt-hub@${CORE_VERSION}`]);
  expect(JSON.parse(readFileSync(log, "utf8"))).toEqual(["install", "database", "--home", box.s.root]);
  renameSync(join(box.bin, "imprnt-hub"), join(box.bin, "pending-hub"));
  writeFileSync(npm, `#!${box.node()}\nprocess.exit(3);\n`);
  const failed = box.cli(["hub", "install"], env);
  expect(failed.code).toBe(1);
  expect(failed.err).toBe(`${line("hubFetchFailed")}\n`);
  const noNpm = box.cli(["hub", "install"], { IMPRNT_HUB_FAKES: "1" });
  expect(noNpm.code).toBe(1);
  expect(noNpm.err).toBe(`${line("hubInstallFailed")}\n`);
});


test("[IH01][IH24] a Core-only machine installs the Hub runtime after a yes and keeps the remaining install answers", () => {
  const npm = join(box.bin, "fake-npm");
  const calls = join(box.s.root, "npm-calls");
  const ran = join(box.s.root, "bun-args");
  const input = join(box.s.root, "bun-input");
  const bun = `#!${box.node()}\nconst fs = require("fs"); fs.writeFileSync(${JSON.stringify(ran)}, JSON.stringify(process.argv.slice(2))); fs.writeFileSync(${JSON.stringify(input)}, fs.readFileSync(0)); process.exit(7);\n`;
  writeFileSync(npm, `#!${box.node()}
const fs = require("fs"), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
if (args.at(-1) === "bun") fs.writeFileSync(${JSON.stringify(join(box.bin, "bun"))}, ${JSON.stringify(bun)}, { mode: 0o755 });
else fs.writeFileSync(${JSON.stringify(join(box.bin, "imprnt-hub"))}, "#!/usr/bin/env bun\\n", { mode: 0o755 });
`, { mode: 0o755 });
  const env = { ...box.env, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_FAKE_NPM: npm };
  const run = (answer: string) => Bun.spawnSync([box.node(), bundle(), "hub", "install"], { env, cwd: box.s.root, stdin: Buffer.from(answer), stdout: "pipe", stderr: "pipe" });
  expect(run("n\n").exitCode).toBe(1);
  expect(readFileSync(calls, "utf8").trim().split("\n").map(s => JSON.parse(s))).toEqual([["i", "-g", `imprnt-hub@${CORE_VERSION}`]]);
  const yes = run("y\nmain\n");
  expect(yes.exitCode).toBe(7);
  expect(readFileSync(input, "utf8")).toBe("main\n");
  expect(JSON.parse(readFileSync(ran, "utf8"))).toEqual([join(box.bin, "imprnt-hub"), "install"]);
  expect(readFileSync(calls, "utf8").trim().split("\n").map(s => JSON.parse(s))).toEqual([["i", "-g", `imprnt-hub@${CORE_VERSION}`], ["i", "-g", "bun"]]);
});


const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function untilGone(pids: number[]): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (pids.every(pid => !alive(pid))) return true;
    await Bun.sleep(10);
  }
  return false;
}

/** A fake npm with a real child that writes until its process group ends, even when npm exits first. */
function writingInstaller(exit: number | null) {
  const npm = join(box.bin, "fake-npm");
  const pids = join(box.s.root, "installer-pids");
  const writes = join(box.s.root, "installer-writes");
  const writer = `const fs = require("fs");
    process.on("SIGTERM", () => {});
    fs.writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.ppid, process.pid]));
    fs.writeFileSync(${JSON.stringify(writes)}, "x");
    setInterval(() => fs.appendFileSync(${JSON.stringify(writes)}, "x"), 10);`;
  writeFileSync(npm, `#!${box.node()}
    const fs = require("fs");
    require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(writer)}], { stdio: "inherit" });
    process.on("SIGTERM", () => {});
    setInterval(() => { if (fs.existsSync(${JSON.stringify(writes)})) { ${exit === null ? "" : `process.exit(${exit});`} } }, 10);
  `, { mode: 0o755 });
  const ids = (): number[] => existsSync(writes) && existsSync(pids) ? JSON.parse(readFileSync(pids, "utf8")) : [];
  const stop = () => { for (const pid of ids()) { try { process.kill(-pid, "SIGKILL"); } catch {} try { process.kill(pid, "SIGKILL"); } catch {} } };
  return { npm, writes, ids, stop };
}

for (const status of [0, 3]) test.skipIf(process.platform === "win32")(`[IH24][SU02] Core ends npm's child group when npm exits ${status}, even with an inherited output pipe`, async () => {
  const fixture = writingInstaller(status);
  const cli = Bun.spawn([box.node(), bundle(), "hub", "install"], {
    cwd: box.s.root, env: { ...box.env, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_FAKE_NPM: fixture.npm },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  let expired = false;
  const watchdog = setTimeout(() => { expired = true; fixture.stop(); cli.kill("SIGKILL"); }, 3_000);
  try {
    const [code] = await Promise.all([cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text()]);
    expect(expired).toBe(false);
    expect(code).toBe(1);
    expect(fixture.ids()).toHaveLength(2);
    expect(await untilGone(fixture.ids())).toBe(true);
    const before = readFileSync(fixture.writes, "utf8");
    await Bun.sleep(100);
    expect(readFileSync(fixture.writes, "utf8")).toBe(before);
  } finally { clearTimeout(watchdog); fixture.stop(); cli.kill("SIGKILL"); await cli.exited; await untilGone(fixture.ids()); }
}, 10_000);

test.skipIf(process.platform === "win32")("[IH24] the package installer deadline ends and reaps a hung npm and its writer", async () => {
  const fixture = writingInstaller(null);
  let expired = false;
  const watchdog = setTimeout(() => { expired = true; fixture.stop(); }, 3_000);
  try {
    let expire!: () => void;
    let cleared = false;
    const running = runInstaller(fixture.npm, ["i", "-g", `imprnt-hub@${CORE_VERSION}`], { env: box.env }, 500, (fn, ms) => {
      expect(ms).toBe(500);
      expire = fn;
      return () => { cleared = true; };
    });
    while (!fixture.ids().length && !expired) await Bun.sleep(10);
    expire();
    expect(await running).toBe(false);
    expect(cleared).toBe(true);
    expect(expired).toBe(false);
    expect(fixture.ids()).toHaveLength(2);
    expect(await untilGone(fixture.ids())).toBe(true);
    const before = readFileSync(fixture.writes, "utf8");
    await Bun.sleep(100);
    expect(readFileSync(fixture.writes, "utf8")).toBe(before);
  } finally { clearTimeout(watchdog); fixture.stop(); await untilGone(fixture.ids()); }
}, 10_000);

for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) test.skipIf(process.platform === "win32")(`[IH16][IH24] Core forwards ${signal} to npm's whole group before exiting`, async () => {
  const fixture = writingInstaller(null);
  const cli = Bun.spawn([box.node(), bundle(), "hub", "install"], {
    cwd: box.s.root, env: { ...box.env, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_FAKE_NPM: fixture.npm },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  let expired = false;
  const watchdog = setTimeout(() => { expired = true; fixture.stop(); cli.kill("SIGKILL"); }, 5_000);
  try {
    while (!fixture.ids().length && !expired) await Bun.sleep(10);
    expect(fixture.ids()).toHaveLength(2);
    cli.kill(signal);
    expect(await cli.exited).toBe(status);
    expect(await untilGone(fixture.ids())).toBe(true);
    expect(expired).toBe(false);
    const before = readFileSync(fixture.writes, "utf8");
    await Bun.sleep(100);
    expect(readFileSync(fixture.writes, "utf8")).toBe(before);
  } finally { clearTimeout(watchdog); fixture.stop(); cli.kill("SIGKILL"); await cli.exited; await untilGone(fixture.ids()); }
}, 10_000);

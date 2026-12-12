import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { line } from "./text/catalog.ts";
import { doneAll, testHome } from "./test-home.ts";

afterEach(doneAll);

for (const status of [0, 7]) test(`[IH25] after a CLI answer only the administrator reads its typed line, then CLI input resumes after exit ${status}`, async () => {
  const root = mkdtempSync("/tmp/hub-terminal-");
  const parent = join(root, "install.ts");
  const pids = join(root, "pids");
  // Only sudo is replaced. FakeTailscale supplies the permission refusal; configureOperator and the runner are real.
  writeFileSync(join(root, "sudo"), `#!${process.execPath}
    import { closeSync, openSync, readSync, writeSync, appendFileSync } from "node:fs";
    import { isatty } from "node:tty";
    import { strict as assert } from "node:assert";
    appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
    assert.deepEqual(process.argv.slice(-3), ["tailscale", "set", "--operator=hub-user"]);
    assert.ok([0, 1, 2].every(isatty));
    const tty = openSync("/dev/tty", "r+");
    const groups = (pid) => {
      const p = Bun.spawnSync(["/bin/ps", "-o", "pgid=,tpgid=", "-p", String(pid)], { env: { PATH: "/usr/bin:/bin" } });
      assert.equal(p.exitCode, 0);
      return p.stdout.toString().trim().split(/\\s+/).map(Number);
    };
    const [group, foreground] = groups(process.pid);
    assert.notEqual(group, groups(process.ppid)[0]);
    assert.equal(group, foreground);
    writeSync(tty, "terminal opened\\n");
    writeSync(tty, "administrator input: ");
    let answer = "";
    const byte = Buffer.alloc(1);
    while (readSync(tty, byte, 0, 1, null) && byte[0] !== 10) answer += byte.toString();
    assert.equal(answer, "invented-password");
    writeSync(tty, "administrator read complete\\n");
    closeSync(tty);
    process.exit(${status});
  `, { mode: 0o700 });
  writeFileSync(parent, `
    import { appendFileSync, closeSync, openSync } from "node:fs";
    import { FakeTailscale } from ${JSON.stringify(join(import.meta.dir, "tailscale.ts"))};
    import { realRunner } from ${JSON.stringify(join(import.meta.dir, "runner.ts"))};
    import { systemClock } from ${JSON.stringify(join(import.meta.dir, "clock.ts"))};
    import { stdinAnswers } from ${JSON.stringify(join(import.meta.dir, "cli.ts"))};
    import { line } from ${JSON.stringify(join(import.meta.dir, "text/catalog.ts"))};
    import { strict as assert } from "node:assert";
    appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
    closeSync(openSync("/dev/tty", "r+"));
    console.log("parent has terminal");
    const answer = stdinAnswers();
    assert.equal(await answer(line("installAsk")), "main");
    const tailscale = new FakeTailscale();
    tailscale.operator = null;
    const ok = await tailscale.setOperator({
      programs: { path: ${JSON.stringify(root)}, home: ${JSON.stringify(root)} },
      clock: systemClock, runner: realRunner,
    });
    console.log("operator result: " + ok);
    assert.equal(await answer(line("installMainAddress")), "next-answer");
    console.log("CLI input resumed");
    process.exit(0);
  `);
  // pty.spawn gives the installer a controlling terminal and forwards typed input without a shell.
  const args = ["/usr/bin/python3", "-c", `
import os, pty, sys
def read_terminal(fd):
    data = os.read(fd, 1024)
    if not data: raise OSError("terminal closed")
    return data
sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:], master_read=read_terminal)))
`, process.execPath, parent];
  const child = Bun.spawn(args, {
    cwd: root, env: { PATH: "/usr/bin:/bin", HOME: root, SHELL: "/bin/sh", TERM: "dumb", IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! },
    stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true,
  });
  let out = "";
  const inputs = [
    [line("installAsk"), "main\n"],
    ["administrator input: ", "invented-password\n"],
    [line("installMainAddress"), "next-answer\n"],
  ] as const;
  let step = 0;
  const read = (async () => {
    for await (const chunk of child.stdout) {
      out += new TextDecoder().decode(chunk);
      if (step < inputs.length && out.includes(inputs[step]![0])) {
        child.stdin.write(inputs[step++]![1]);
        await child.stdin.flush();
      }
      if (out.includes("CLI input resumed")) child.stdin.end();
    }
  })();
  const errors = new Response(child.stderr).text();
  let timer: ReturnType<typeof setTimeout>;
  try {
    const code = await Promise.race([child.exited, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 8000); })]);
    expect(code, out).not.toBeNull();
    await read;
    expect(code, out + await errors).toBe(0);
    expect(await errors).toBe("");
    expect(out).toContain("parent has terminal");
    expect(out).toMatch(/(?:^|\n)terminal opened\r?(?:\n|$)/);
    expect(out).toContain("administrator read complete");
    expect(out).toContain(`operator result: ${status === 0}`);
    expect(out).toContain("CLI input resumed");
  } finally {
    clearTimeout(timer!);
    // End only this test's recorded processes, including when a terminal assertion or read fails.
    try { for (const pid of readFileSync(pids, "utf8").trim().split("\n").map(Number)) {
      try { process.kill(pid, "SIGKILL"); } catch { /* already reaped */ }
    } } catch { /* no child started */ }
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* terminal bridge ended */ }
    child.kill();
    await child.exited;
    await Promise.allSettled([read, errors]);
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

test("[IH04] interactive authorization inherits a real controlling terminal and foreground process group", async () => {
  const t = testHome();
  const child = join(t.root, "terminal.sh");
  writeFileSync(child, 'exec 3<>/dev/tty || exit 42\nparent=$(/bin/ps -o pgid= -p "$PPID")\nself=$(/bin/ps -o pgid= -p "$$")\n[ "$parent" != "$self" ] || exit 43\nprintf "terminal-opened\\n" >&3\n');
  const driver = join(t.root, "driver.ts");
  writeFileSync(driver, `import { runInteractive } from ${JSON.stringify(join(import.meta.dir, "runner-interactive.ts"))};\nprocess.exit(await runInteractive(["/bin/sh", ${JSON.stringify(child)}], { env: { HOME: ${JSON.stringify(t.fakeHome)}, PATH: ${JSON.stringify(t.bin)} } }));\n`);
  const command = [process.execPath, driver];
  const args = process.platform === "darwin" ? ["-q", "/dev/null", ...command] : ["-q", "-e", "-c", command.map((s) => "'" + s.replaceAll("'", "'\\''") + "'").join(" "), "/dev/null"];
  const p = Bun.spawn(["/usr/bin/script", ...args], { env: { HOME: t.fakeHome, PATH: t.bin, TERM: "xterm" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(out).toContain("terminal-opened");
}, 10_000);

for (const ending of ["SIGINT", "SIGTERM", "SIGHUP", "Ctrl-C", "deadline"] as const)
test(`[IH16][IH24] interactive install ${ending} ends its foreground group and descendants`, async () => {
  const { existsSync } = await import("node:fs");
  const t = testHome();
  rmSync(join(t.bin, "git-annex"));
  const pids = join(t.root, "pids"), parentPid = join(t.root, "parent-pid");
  const sleeper = join(t.root, "sleep.ts");
  writeFileSync(sleeper, `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n"); setInterval(() => {}, 1000);`);
  writeFileSync(join(t.bin, "sudo"), `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
Bun.spawn([process.execPath, ${JSON.stringify(sleeper)}], { env: process.env, stdout: "inherit", stderr: "inherit" });
setInterval(() => {}, 1000);`, { mode: 0o700 });
  const driver = join(t.root, "driver.ts");
  const source = (name: string) => JSON.stringify(join(import.meta.dir, name));
  writeFileSync(driver, `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { install } from ${source("install.ts")};
import { realRunner } from ${source("runner.ts")};
import { FakeTailscale } from ${source("tailscale.ts")};
import { fakeServices } from ${source("services.ts")};
import { PinnedClock } from ${source("clock.ts")};
import { fileLog } from ${source("log.ts")};
const home = ${JSON.stringify(t.home)}, clock = new PinnedClock("2026-11-30T09:00:00Z");
writeFileSync(${JSON.stringify(parentPid)}, String(process.pid));
const timer = setInterval(() => { if (${ending === "deadline"} && existsSync(${JSON.stringify(pids)}) && readFileSync(${JSON.stringify(pids)}, "utf8").trim().split("\\n").length === 2) clock.advance(600000); }, 20);
const code = await install({ home, clock, programs: ${JSON.stringify(t.programs)}, machine: ${JSON.stringify(t.machine)}, platform: "linux",
 runner: realRunner, tailscale: new FakeTailscale(), services: fakeServices(home), log: fileLog(home, clock), hub: { bun: process.execPath, cli: ${source("cli.ts")} },
 say: (...lines) => console.log(...lines), ask: async q => q.includes("main machine") ? "main" : "yes" }, "database");
clearInterval(timer); process.exit(code);`);
  const bridge = Bun.spawn(["/usr/bin/python3", "-c", "import os,pty,sys\ndef read(fd):\n data=os.read(fd,4096)\n if not data: raise OSError(\"terminal closed\")\n return data\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:],master_read=read)))", process.execPath, driver], {
    env: { HOME: t.fakeHome, PATH: t.bin, TERM: "dumb", IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! }, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true,
  });
  const out = new Response(bridge.stdout).text(), err = new Response(bridge.stderr).text();
  const ids = () => existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : [];
  try {
    for (let i = 0; i < 500 && ids().length < 2; i++) await Bun.sleep(10);
    expect(ids()).toHaveLength(2);
    if (ending === "Ctrl-C") { bridge.stdin.write("\x03"); await bridge.stdin.flush(); }
    else if (ending !== "deadline") process.kill(Number(readFileSync(parentPid, "utf8")), ending);
    expect(await Promise.race([bridge.exited, Bun.sleep(4000).then(() => null)])).toBe(ending === "SIGTERM" ? 143 : ending === "SIGHUP" ? 129 : ending === "deadline" ? 2 : 130);
    const text = await out;
    for (const pid of ids()) expect(() => process.kill(pid, 0)).toThrow();
    expect(text).not.toContain("the Hub is installed");
    if (ending !== "deadline") { expect(text).not.toContain("failed."); expect(text).not.toContain("still missing"); }
  } finally {
    for (const pid of [...ids(), ...(existsSync(parentPid) ? [Number(readFileSync(parentPid, "utf8"))] : [])]) try { process.kill(pid, "SIGKILL"); } catch {}
    try { process.kill(-bridge.pid, "SIGKILL"); } catch {}
    bridge.kill(); await bridge.exited; await Promise.allSettled([out, err]);
  }
}, 15_000);

test("[IH04][SR11] without a controlling terminal an administrator command runs in its own group, its exit kept and a stop ending it", async () => {
  const t = testHome();
  const pid = join(t.root, "pid"), driver = join(t.root, "driver.ts");
  writeFileSync(driver, `
import { closeSync, openSync, readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { runInteractive } from ${JSON.stringify(join(import.meta.dir, "runner-interactive.ts"))};
assert.throws(() => closeSync(openSync("/dev/tty", "r+")));
const env = { HOME: ${JSON.stringify(t.fakeHome)}, PATH: "/usr/bin:/bin" };
console.log("exit " + await runInteractive(["sh", "-c", "echo the manager refused >&2; exit 7"], { env }));
const stop = new AbortController();
const ended = runInteractive(["sh", "-c", "echo $$ > ${pid}; exec sleep 30"], { env, signal: stop.signal });
while (!(await Bun.file(${JSON.stringify(pid)}).exists()) || !readFileSync(${JSON.stringify(pid)}, "utf8").trim()) await Bun.sleep(10);
stop.abort();
console.log("stopped " + await ended);
`);
  // A new session has no controlling terminal, as under launchd, self-repair or an update.
  const p = Bun.spawn([process.execPath, driver], { env: { HOME: t.fakeHome, PATH: t.bin }, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect({ code, out, err }).toEqual({ code: 0, out: "exit 7\nstopped -1\n", err: "the manager refused\n" });
  expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrow();
}, 10_000);

import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, testHome } from "./test-home.ts";
import { INSTALL_COMMANDS } from "./prerequisites.ts";
import { DOCKER_INSTALL, OWN } from "./grafana/docker.ts";

afterEach(doneAll);

for (const terminal of [true, false]) for (const stage of ["prerequisites", "docker", "commands"] as const) {
  test(`[IH24][IH25][GF01] ${stage} ${terminal ? "lets sudo read its password on the foreground terminal" : "refuses without a terminal and names the manual command"}`, async () => {
    const t = testHome();
    if (stage === "docker") expect((await t.install()).code).toBe(0);
    if (stage === "prerequisites") rmSync(join(t.bin, "git-annex"));
    const calls = join(t.root, "sudo-calls"), pids = join(t.root, "sudo-pids"), driver = join(t.root, "driver.ts");
    writeFileSync(join(t.bin, "sudo"), `#!${process.execPath}
      import { appendFileSync, openSync, closeSync, readSync, writeSync } from "node:fs";
      import { isatty } from "node:tty";
      import { strict as assert } from "node:assert";
      appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
      assert.ok(!process.argv.includes("--non-interactive"));
      assert.ok([0, 1, 2].every(isatty));
      const tty = openSync("/dev/tty", "r+");
      const groups = (pid) => Bun.spawnSync(["/bin/ps", "-o", "pgid=,tpgid=", "-p", String(pid)], { env: { PATH: "/usr/bin:/bin" } }).stdout.toString().trim().split(/\\s+/).map(Number);
      assert.notEqual(groups(process.pid)[0], groups(process.ppid)[0]);
      assert.equal(groups(process.pid)[0], groups(process.pid)[1]);
      writeSync(tty, "password please: ");
      const byte = Buffer.alloc(1);
      let answer = "";
      while (readSync(tty, byte, 0, 1, null) && byte[0] !== 10) answer += byte.toString();
      assert.equal(answer, "invented-password");
      writeSync(tty, "password accepted\\n");
      closeSync(tty);
      process.exit(${stage === "commands" ? 0 : 7});
    `, { mode: 0o700 });
    const commands = [...Object.values(INSTALL_COMMANDS.linux!).flat().filter(c => c[0] === "sudo"), DOCKER_INSTALL.linux!];
    const source = (name: string) => JSON.stringify(join(import.meta.dir, name));
    writeFileSync(driver, `
      import { strict as assert } from "node:assert";
      import { install } from ${source("install.ts")};
      import { runInstallCommand } from ${source("install-command.ts")};
      import { realRunner } from ${source("runner.ts")};
      import { fakeServices } from ${source("services.ts")};
      import { FakeTailscale } from ${source("tailscale.ts")};
      import { systemClock } from ${source("clock.ts")};
      import { fileLog } from ${source("log.ts")};
      const home = ${JSON.stringify(t.home)}, programs = ${JSON.stringify(t.programs)}, said = [];
      if (${JSON.stringify(stage)} === "commands") {
        for (const command of ${JSON.stringify(commands)}) {
          const failure = await runInstallCommand(realRunner, command, programs);
          ${terminal ? 'assert.equal(failure, null);' : 'assert.ok(failure?.includes("in Terminal on this machine")); console.log(failure);'}
        }
      } else {
        const code = await install({
          home, programs, platform: "linux", machine: ${JSON.stringify(t.machine)},
          hub: { bun: process.execPath, cli: ${source("cli.ts")} },
          tailscale: new FakeTailscale(), services: fakeServices(home), runner: realRunner,
          clock: systemClock, log: fileLog(home, systemClock),
          say: (...lines) => { said.push(...lines); console.log(...lines); },
          ask: async q => {
            if (q.includes("is this the main machine")) return "main";
            ${!terminal ? 'throw new Error("must refuse before asking for approval");' : 'return "yes";'}
          },
        }, ${JSON.stringify(stage === "docker" ? "grafana" : "database")}, false, ${stage !== "docker" && !terminal});
        // A failed Docker install is a failed part: the install ends with its line, never "nothing changed".
        assert.equal(code, 2);
        assert.ok(!said.some(l => l.includes("nothing changed")));
        assert.ok(said.some(l => l.includes(${JSON.stringify(!terminal ? "in Terminal on this machine" : stage === "docker" ? "failed, so Grafana was not set up." : "failed. Nothing more was changed.")})));
      }
      console.log("driver complete");
      process.exit(0);
    `);
    const command = [process.execPath, driver];
    const args = terminal ? ["/usr/bin/python3", "-c", `
import os, pty, sys
def read_terminal(fd):
    data = os.read(fd, 4096)
    if not data: raise OSError("terminal closed")
    return data
sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:], master_read=read_terminal)))
`, ...command] : command;
    const child = Bun.spawn(args, { cwd: t.root, env: { PATH: t.bin, HOME: t.fakeHome, TERM: "dumb", IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, ...(!terminal && stage === "prerequisites" ? { IMPRNT_HUB_PG_BIN: t.root } : {}) }, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
    let out = "", answered = 0;
    const read = (async () => {
      for await (const chunk of child.stdout) {
        out += new TextDecoder().decode(chunk);
        const prompts = out.split("password please: ").length - 1;
        while (answered < prompts) { child.stdin.write("invented-password\n"); await child.stdin.flush(); answered++; }
        if (out.includes("driver complete")) child.stdin.end();
      }
    })();
    const errors = new Response(child.stderr).text();
    let timer: ReturnType<typeof setTimeout>;
    try {
      const code = await Promise.race([child.exited, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 12_000); })]);
      expect(code, out).not.toBeNull();
      await read;
      expect(code, out + await errors).toBe(0);
      if (terminal) {
        expect(answered).toBe(stage === "commands" ? commands.length : 1);
        expect(out.split("password accepted").length - 1).toBe(answered);
        const ran = readFileSync(calls, "utf8").trim().split("\n").map(l => JSON.parse(l));
        expect(ran).toEqual((stage === "commands" ? commands : [stage === "docker" ? DOCKER_INSTALL.linux! : INSTALL_COMMANDS.linux!["git-annex"][0]!]).map(c => c.slice(1)));
      } else {
        expect(existsSync(calls)).toBe(false);
        if (stage === "prerequisites") {
          expect(out).toContain("  sudo sed -i -E 's/^#?[[:space:]]*create_main_cluster[[:space:]]*=.*/create_main_cluster = false/' /etc/postgresql-common/createcluster.conf");
          expect(out).toContain("Run sudo apt-get install --yes postgresql-common && sudo sed -i -E 's/^#?[[:space:]]*create_main_cluster[[:space:]]*=.*/create_main_cluster = false/' /etc/postgresql-common/createcluster.conf && sudo apt-get install --yes postgresql-17 && sudo apt-get install --yes git-annex in Terminal");
        } else expect(out).toContain(stage === "docker" ? "Run sudo apt-get install --yes docker.io in Terminal" : "Run sudo apt-get install --yes git-annex in Terminal");
      }
    } finally {
      clearTimeout(timer!);
      if (existsSync(pids)) for (const pid of readFileSync(pids, "utf8").trim().split("\n").map(Number)) {
        try { process.kill(pid, "SIGKILL"); } catch { /* reaped */ }
      }
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* reaped */ }
      child.kill();
      await child.exited;
      await Promise.allSettled([read, errors]);
    }
  }, 30_000);
}

// The person's endings at the prompt, then the failures the install line names: a password sudo refused (at the database
// stage, where a first install meets the prompt), the setup failing once the password was accepted, and the service
// manager's own refusal, said in its words.
const FAILED = (cause: string) => `install: the Hub's services could not be set up: ${cause}. Run the install again. [SERVICE_FAILED]`;
const PROMPT_LINES: Record<string, string> = {
  deadline: FAILED("the administrator password prompt timed out after 10 minutes"),
  "wrong password": FAILED("the administrator password was not accepted"),
  "setup fails": FAILED("setting up the service helper failed after the administrator password was accepted"),
  // The helper reports the manager's refusal by its own cause, which names its next step itself: never a second one.
  "manager refuses": "install: the Hub's services could not be set up: the Mac service manager refused the change. Ask an administrator to reinstall the Hub's services, then try again. Board cannot do this. [SERVICE_FAILED]",
};
for (const ending of ["Ctrl-C", "SIGTERM", "SIGHUP", "deadline", "wrong password", "setup fails", "manager refuses"] as const)
test(`[IH16][IH04][X05][X07] ${ending} at the Mac service helper's administrator prompt ends the prompt and the install${PROMPT_LINES[ending] ? ", in one line with its cause and next step" : ""}`, async () => {
  const { copyFileSync, mkdirSync, readdirSync } = await import("node:fs");
  const { installFakeManager } = await import("./test-manager.ts");
  const t = testHome();
  const managerDir = join(t.root, "manager");
  const fake = installFakeManager(t.bin, managerDir, { loaded: {} });
  if (ending === "setup fails") fake.set({ ...fake.state(), invalidSudoers: true });
  if (ending === "manager refuses") fake.set({ ...fake.state(), failures: { enable: { code: 1, err: "Could not enable service: Operation not permitted\n" } } });
  // The fake manager's own sudo moves behind a wrapper that prompts on the terminal for the helper's installation.
  const real = join(t.root, "realbin"); mkdirSync(real);
  for (const f of readdirSync(t.bin)) if (["launchctl", "systemctl", "loginctl", "sudo", "install", "visudo", "cat"].includes(f) || f.startsWith(".")) copyFileSync(join(t.bin, f), join(real, f));
  for (const f of readdirSync(t.bin)) if (!existsSync(join(real, f)) && readFileSync(join(t.bin, f), "utf8").trim() === managerDir) copyFileSync(join(t.bin, f), join(real, f));
  const calls = join(t.root, "sudo-calls"), pids = join(t.root, "sudo-pids"), driverPid = join(t.root, "driver-pid"), driver = join(t.root, "driver.ts");
  writeFileSync(join(t.bin, "sudo"), `#!${process.execPath}
    import { appendFileSync, openSync, readSync, writeSync } from "node:fs";
    appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
    if (process.argv[2] !== "-n") {
      appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
      const tty = openSync("/dev/tty", "r+");
      writeSync(tty, "password please: ");
      const byte = Buffer.alloc(1);
      while (readSync(tty, byte, 0, 1, null) && byte[0] !== 10) {}
      if (${ending === "wrong password"}) { process.stderr.write("Sorry, try again.\\nsudo: 3 incorrect password attempts\\n"); process.exit(1); }
    }
    const p = Bun.spawn([${JSON.stringify(join(real, "sudo"))}, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
    process.exit(await p.exited);
  `, { mode: 0o700 });
  const source = (name: string) => JSON.stringify(join(import.meta.dir, name));
  writeFileSync(driver, `
    import { existsSync, writeFileSync } from "node:fs";
    import { install } from ${source("install.ts")};
    import { realRunner } from ${source("runner.ts")};
    import { managerServices } from ${source("service-manager.ts")};
    import { FakeTailscale } from ${source("tailscale.ts")};
    import { PinnedClock } from ${source("clock.ts")};
    import { fileLog } from ${source("log.ts")};
    import { HubError } from ${source("errors.ts")};
    import { line } from ${source("text/catalog.ts")};
    writeFileSync(${JSON.stringify(driverPid)}, String(process.pid));
    const home = ${JSON.stringify(t.home)}, programs = ${JSON.stringify(t.programs)}, clock = new PinnedClock("2026-11-30T09:00:00Z");
    // The deadline passes once the prompt is up.
    const timer = setInterval(() => { if (${ending === "deadline"} && existsSync(${JSON.stringify(pids)})) { clearInterval(timer); clock.advance(10 * 60_000); } }, 20);
    const services = managerServices({ platform: "darwin", home, hub: { bun: process.execPath, cli: ${source("cli.ts")} }, programs, clock,
      daemonDirectory: ${JSON.stringify(fake.daemons)}, sudoersDirectory: ${JSON.stringify(fake.sudoers)} });
    let code;
    try {
      code = await install({ home, programs, platform: "darwin", machine: ${JSON.stringify(t.machine)},
        hub: { bun: process.execPath, cli: ${source("cli.ts")} }, tailscale: new FakeTailscale(), services, runner: realRunner,
        clock, log: fileLog(home, clock), say: (...l) => console.log(...l),
        ask: async q => q.includes("is this the main machine") ? "main" : "yes" }, ${JSON.stringify(ending === "wrong password" ? "database" : "services")});
    } catch (e) {
      // Printed as the CLI prints a refusal.
      if (e instanceof HubError) console.log("CLI LINE: " + line("failed", { reason: e.line, code: e.code }));
      else console.log("install threw " + String(e?.message ?? e));
      code = 2;
    }
    clearInterval(timer);
    process.exit(code);
  `);
  const bridge = Bun.spawn(["/usr/bin/python3", "-c", "import os,pty,sys\ndef read(fd):\n data=os.read(fd,4096)\n if not data: raise OSError(\"terminal closed\")\n return data\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:],master_read=read)))", process.execPath, driver], {
    cwd: t.root, env: { PATH: t.bin, HOME: t.fakeHome, TERM: "dumb", IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! }, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true,
  });
  let out = "", prompted = false;
  const read = (async () => {
    for await (const chunk of bridge.stdout) {
      out += new TextDecoder().decode(chunk);
      if (prompted || !out.includes("password please: ")) continue;
      prompted = true;
      if (ending === "Ctrl-C") { bridge.stdin.write("\x03"); await bridge.stdin.flush(); }
      else if (ending === "SIGTERM" || ending === "SIGHUP") process.kill(Number(readFileSync(driverPid, "utf8")), ending);
      else if (ending !== "deadline") { bridge.stdin.write("a password\n"); await bridge.stdin.flush(); }
    }
  })();
  const ids = () => existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : [];
  try {
    const code = await Promise.race([bridge.exited, Bun.sleep(8000).then(() => null)]);
    await read.catch(() => {});
    expect(prompted).toBe(true);
    expect(code, out).toBe(ending === "Ctrl-C" ? 130 : ending === "SIGTERM" ? 143 : ending === "SIGHUP" ? 129 : 2);
    for (const pid of ids()) expect(() => process.kill(pid, 0)).toThrow();
    expect(out).not.toContain("install threw");
    if (PROMPT_LINES[ending]) expect(out).toContain(`CLI LINE: ${PROMPT_LINES[ending]}`);
    else expect(out).not.toContain("CLI LINE");
    expect(out).not.toMatch(/wrote the services|already as they should be/);
  } finally {
    for (const pid of [...ids(), ...(existsSync(driverPid) ? [Number(readFileSync(driverPid, "utf8"))] : [])]) try { process.kill(pid, "SIGKILL"); } catch {}
    try { process.kill(-bridge.pid, "SIGKILL"); } catch {}
    bridge.kill(); await bridge.exited; await read.catch(() => {});
    await fake.powerOff().catch(() => {});
  }
}, 30_000);

test("[IH16] SIGTERM while initdb runs starts no database service after the cancel", async () => {
  const { mkdirSync } = await import("node:fs");
  const { pgProgram } = await import("./store/postgres.ts");
  const t = testHome();
  const pg = join(t.root, "pgbin"); mkdirSync(pg);
  for (const name of ["postgres", "pg_ctl", "pg_dump", "psql"] as const) writeFileSync(join(pg, name), `#!/bin/sh\nexec '${pgProgram(name)}' "$@"\n`, { mode: 0o755 });
  const marker = join(t.root, "initdb-started"), starts = join(t.root, "starts"), driver = join(t.root, "driver.ts");
  writeFileSync(join(pg, "initdb"), `#!/bin/sh\n/usr/bin/touch '${marker}'\n/bin/sleep 2\nexec '${pgProgram("initdb")}' "$@"\n`, { mode: 0o755 });
  const source = (name: string) => JSON.stringify(join(import.meta.dir, name));
  writeFileSync(driver, `
    import { appendFileSync } from "node:fs";
    import { install } from ${source("install.ts")};
    import { realRunner } from ${source("runner.ts")};
    import { fakeServices } from ${source("services.ts")};
    import { FakeTailscale } from ${source("tailscale.ts")};
    import { PinnedClock } from ${source("clock.ts")};
    import { fileLog } from ${source("log.ts")};
    const home = ${JSON.stringify(t.home)}, clock = new PinnedClock("2026-11-30T09:00:00Z");
    const base = fakeServices(home);
    const services = { ...base, start: async (p, signal) => { appendFileSync(${JSON.stringify(starts)}, p + "\\n"); return base.start(p, signal); } };
    process.exit(await install({ home, programs: ${JSON.stringify(t.programs)}, platform: process.platform, machine: ${JSON.stringify(t.machine)},
      hub: { bun: process.execPath, cli: ${source("cli.ts")} }, tailscale: new FakeTailscale(), services, runner: realRunner,
      clock, log: fileLog(home, clock), say: (...l) => console.log(...l),
      ask: async q => q.includes("is this the main machine") ? "main" : null }, "database"));
  `);
  const child = Bun.spawn([process.execPath, driver], { cwd: t.root, env: { PATH: t.bin, HOME: t.fakeHome, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, IMPRNT_HUB_PG_BIN: pg }, stdout: "pipe", stderr: "pipe" });
  try {
    for (let i = 0; i < 1000 && !existsSync(marker); i++) await Bun.sleep(10);
    expect(existsSync(marker)).toBe(true);
    child.kill("SIGTERM");
    expect(await child.exited).toBe(143);
    expect(existsSync(starts)).toBe(false);
  } finally {
    child.kill("SIGKILL"); await child.exited;
    // Without the guard the cluster was started: stop it before the folder goes.
    await t.services.stop("database").catch(() => {});
  }
}, 30_000);

/**
 * Runs a driver at a pseudo-terminal of its own, or with piped streams and no terminal at all, answering each password
 * prompt; its exit code (null when it hung) and everything it printed. Every sudo it started is ended afterwards.
 */
async function drive(t: ReturnType<typeof testHome>, driver: string, terminal: boolean, pids: string): Promise<{ code: number | null; out: string }> {
  const command = [process.execPath, driver];
  const args = terminal ? ["/usr/bin/python3", "-c", "import os,pty,sys\ndef read(fd):\n data=os.read(fd,4096)\n if not data: raise OSError(\"terminal closed\")\n return data\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:],master_read=read)))", ...command] : command;
  const child = Bun.spawn(args, { cwd: t.root, env: { PATH: t.bin, HOME: t.fakeHome, TERM: "dumb", IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! }, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
  let out = "", answered = 0;
  const read = (async () => {
    for await (const chunk of child.stdout) {
      out += new TextDecoder().decode(chunk);
      const prompts = out.split("password please: ").length - 1;
      while (answered < prompts) { child.stdin.write("invented-password\n"); await child.stdin.flush(); answered++; }
    }
  })();
  const errors = new Response(child.stderr).text();
  try {
    const code = await Promise.race([child.exited, Bun.sleep(20_000).then(() => null)]);
    await read.catch(() => {});
    return { code, out: out + await errors };
  } finally {
    if (existsSync(pids)) for (const pid of readFileSync(pids, "utf8").trim().split("\n").map(Number)) try { process.kill(pid, "SIGKILL"); } catch { /* reaped */ }
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* reaped */ }
    child.kill(); await child.exited; await Promise.allSettled([read, errors]);
  }
}

/** A fake sudo that records its arguments and pid, then prompts on the terminal and ends with `code`; `before` runs first. */
const promptingSudo = (calls: string, pids: string, code: number, before = "") => `#!${process.execPath}
  import { appendFileSync, closeSync, openSync, readSync, writeSync } from "node:fs";
  appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
  ${before}
  const tty = openSync("/dev/tty", "r+");
  writeSync(tty, "password please: ");
  const byte = Buffer.alloc(1);
  while (readSync(tty, byte, 0, 1, null) && byte[0] !== 10) {}
  writeSync(tty, "password accepted\\n");
  closeSync(tty);
  process.exit(${code});
`;

const sudoCalls = (calls: string) => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : [];

// The voice part's ffmpeg on Linux comes with sudo: at the person's terminal sudo asks there, without one the part
// refuses before asking anything, and a failure there is never followed by the install saying nothing changed.
for (const row of ["terminal", "terminal, sudo fails", "terminal, whole install, sudo fails", "no terminal"] as const)
test(`[IH24][IH16][VN04] the voice part's ffmpeg install, ${row}`, async () => {
  const terminal = row !== "no terminal";
  const whole = row.includes("whole install");
  const t = testHome();
  if (whole) expect((await t.install()).code).toBe(0);
  rmSync(join(t.bin, "ffmpeg"), { force: true });
  const calls = join(t.root, "sudo-calls"), pids = join(t.root, "sudo-pids"), driver = join(t.root, "driver.ts");
  writeFileSync(join(t.bin, "sudo"), promptingSudo(calls, pids, row.includes("fails") ? 7 : 0), { mode: 0o700 });
  const source = (name: string) => JSON.stringify(join(import.meta.dir, name));
  writeFileSync(driver, `
    import { install } from ${source("install.ts")};
    import { realRunner } from ${source("runner.ts")};
    import { fakeServices } from ${source("services.ts")};
    import { FakeTailscale } from ${source("tailscale.ts")};
    import { systemClock } from ${source("clock.ts")};
    import { fileLog } from ${source("log.ts")};
    const home = ${JSON.stringify(t.home)};
    const code = await install({ home, programs: ${JSON.stringify(t.programs)}, platform: "linux", machine: ${JSON.stringify(t.machine)},
      hub: { bun: process.execPath, cli: ${source("cli.ts")} }, tailscale: new FakeTailscale(), services: fakeServices(home), runner: realRunner,
      clock: systemClock, log: fileLog(home, systemClock), say: (...l) => console.log(...l),
      ask: async (q) => {
        if (q.includes("is this the main machine")) return "main";
        if (q.includes("Answer parakeet")) return "deepgram";
        if (q.includes("paste the Deepgram key")) return "invented-key";
        if (q.includes("run these commands now")) { ${terminal ? 'return "yes";' : 'throw new Error("must refuse before asking to run");'} }
        if (q.includes("Charts need Docker")) return "no";
        return null;
      } }${whole ? "" : ', "voice"'});
    console.log("driver exit " + code);
    process.exit(code);
  `);
  const { code, out } = await drive(t, driver, terminal, pids);
  expect(code, out).toBe(row === "terminal" ? 0 : 2);
  expect(out).not.toContain("nothing changed: everything was already in place");
  if (!terminal) {
    expect(sudoCalls(calls)).toEqual([]);
    expect(out).toContain("Run sudo apt-get install --yes ffmpeg in Terminal on this machine, then try again.");
    return;
  }
  expect(sudoCalls(calls)).toEqual([["apt-get", "install", "--yes", "ffmpeg"]]);
  expect(out).toContain("password accepted");
  if (row === "terminal") expect(out).toContain("install: voice notes are transcribed by deepgram now.");
  else expect(out).toContain("install: sudo apt-get install --yes ffmpeg failed, so the voice part was not set up.");
  // A whole install goes on past the failed part, to its other steps, and ends saying the part was not set up.
  if (whole) {
    expect(out).toContain("install: Docker was not installed, so Grafana was not started.");
    expect(out).toContain("install: the rest is in place, but the parts that failed above were not set up. Run the install again once they are fixed.");
    expect(out).not.toContain("install: the Hub is installed on this machine.");
  }
}, 60_000);

// Docker's start on Linux tries sudo without a password; when sudo says one is required, the install hands the start
// to sudo at the person's terminal, or without one names it to run by hand, never saying its installer stopped.
for (const terminal of [true, false])
test(`[IH24][IH34][GF01] Docker's start needing the administrator password at the install, ${terminal ? "at a terminal" : "without one"}`, async () => {
  const { installFakeDocker } = await import("./grafana/test-docker.ts");
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const docker = installFakeDocker(t.bin, join(t.root, "docker"), { bootEnabled: false, running: false });
  const calls = join(t.root, "sudo-calls"), pids = join(t.root, "sudo-pids"), driver = join(t.root, "driver.ts");
  // Without a password sudo refuses, as sudo -n does; at the terminal it asks, then Docker's service starts.
  writeFileSync(join(t.bin, "sudo"), promptingSudo(calls, pids, 0, `
    if (process.argv[2] === "--non-interactive") { process.stderr.write("sudo: a password is required\\n"); process.exit(1); }
    // The fake Docker's own state file: its service enabled at boot and started, as systemctl enable --now does.
    const state = ${JSON.stringify(join(docker.dir, "state.json"))};
    const started = () => { const s = JSON.parse(require("node:fs").readFileSync(state, "utf8")); s.bootEnabled = true; s.running = true; require("node:fs").writeFileSync(state, JSON.stringify(s)); };
  `).replace("process.exit(0);", "started(); process.exit(0);"), { mode: 0o700 });
  const source = (name: string) => JSON.stringify(join(import.meta.dir, name));
  writeFileSync(driver, `
    import { install } from ${source("install.ts")};
    import { realRunner } from ${source("runner.ts")};
    import { fakeServices } from ${source("services.ts")};
    import { FakeTailscale } from ${source("tailscale.ts")};
    import { systemClock } from ${source("clock.ts")};
    import { fileLog } from ${source("log.ts")};
    const home = ${JSON.stringify(t.home)};
    const code = await install({ home, programs: ${JSON.stringify(t.programs)}, platform: "linux", machine: ${JSON.stringify(t.machine)},
      hub: { bun: process.execPath, cli: ${source("cli.ts")} }, tailscale: new FakeTailscale(), services: fakeServices(home), runner: realRunner,
      clock: systemClock, log: fileLog(home, systemClock), say: (...l) => console.log(...l),
      ask: async (q) => q.includes("is this the main machine") ? "main" : null }, "grafana");
    console.log("driver exit " + code);
    process.exit(code);
  `);
  const { code, out } = await drive(t, driver, terminal, pids);
  expect(code, out).toBe(terminal ? 0 : 2);
  expect(out).not.toContain("its installer failed with an error");
  const tried = ["--non-interactive", "systemctl", "enable", "--now", "docker.service"];
  if (!terminal) {
    expect(sudoCalls(calls)).toEqual([tried]);
    expect(out).toContain("Run sudo systemctl enable --now docker.service in Terminal on this machine, then try again.");
    expect(out).not.toContain("Docker's service has to start now");
    expect(docker.state().bootEnabled).toBe(false);
    return;
  }
  expect(sudoCalls(calls)).toEqual([tried, tried.slice(1)]);
  expect(out).toContain("password accepted");
  // What the password is for, and the command, come before sudo's own prompt.
  const prompt = out.indexOf("password please: ");
  expect(out.indexOf("install: Docker's service has to start now and at every boot.")).toBeGreaterThan(-1);
  expect(out.indexOf("install: Docker's service has to start now and at every boot.")).toBeLessThan(prompt);
  expect(out.indexOf("  sudo systemctl enable --now docker.service")).toBeGreaterThan(-1);
  expect(out.indexOf("  sudo systemctl enable --now docker.service")).toBeLessThan(prompt);
  expect(docker.state().bootEnabled).toBe(true);
  expect(docker.container(OWN.grafana)?.running).toBe(true);
}, 60_000);

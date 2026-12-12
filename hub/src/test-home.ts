// Test-only: a Hub home in a fresh folder under /tmp (short enough for the database's socket path), a fake HOME and a
// PATH of its own beside it, and the Hub's real code wired to the fakes. Every cluster a test makes is its own, on its
// socket only, and `done` stops it through the services seam, and removes the folder only once it has stopped, so a
// test file leaves no postgres behind.
import type { Subprocess } from "bun";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { PinnedClock } from "./clock.ts";
import { ENGINES, type Engine } from "./engines/presets.ts";
import { callsIn, installFakeEngines, writeScript, type Call, type Script } from "./engines/test-engine.ts";
import { homeAt, machineName, type Home } from "./home.ts";
import { install } from "./install.ts";
import { fileLog, type Log } from "./log.ts";
import { accountCore, type Machine } from "./prerequisites.ts";
import { FakeRunner } from "./runner.ts";
import { fakeServices, type Services } from "./services.ts";
import { pgEnv } from "./store/postgres.ts";
import { FakeTailscale } from "./tailscale.ts";
import type { Line } from "./text/catalog.ts";


/** A test lane's own database port, handed to every process a test starts (see DATABASE_PORT). */
const LANE: Record<string, string> = process.env.IMPRNT_HUB_TEST_PORT ? { IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT } : {};
export const CLI = join(import.meta.dir, "cli.ts");

/** A stand-in for Core's program: it writes each start, as its arguments, to a file beside it, and refuses `setup`. */
export const FAKE_CORE = `import { appendFileSync } from "node:fs";
appendFileSync(new URL("./calls.jsonl", import.meta.url), JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.argv[2] === "setup") process.exit(1);
`;
const BUN = process.execPath;

/**
 * The platform the test machine's install takes: the host's, or the one IMPRNT_HUB_TEST_PLATFORM names, so a Mac can
 * run the suite's installs as a Linux machine's (their runner is the fake, so no real sudo or systemctl ever runs).
 */
export function testPlatform(): NodeJS.Platform {
  const forced = process.env.IMPRNT_HUB_TEST_PLATFORM;
  if (forced === "linux" || forced === "darwin") return forced;
  return process.platform === "win32" ? "linux" : process.platform;
}

export interface TestHome {
  root: string;
  home: Home;
  /** The fake HOME every program run here gets. */
  fakeHome: string;
  /** The folder of this machine's own programs, first on its PATH: Bun, git and a stand-in git-annex. */
  bin: string;
  programs: Machine;
  tailscale: FakeTailscale;
  services: Services;
  /** The install's runner: records the install commands it would run (IH24). */
  runner: FakeRunner;
  clock: PinnedClock;
  log: Log;
  machine: string;
  /** Where engine turns get their own folders: beside the Hub's home, never inside it. */
  work: string;
  /** The fake engines in `bin`: the script they answer from, and every start they recorded. */
  engines: { dir: string; script(s: Script): void; calls(): Call[] };
  /** The real CLI as a program, with the fakes, the fake HOME and no variable that could name another database. */
  cli(args: string[], stdin?: string, env?: Record<string, string>): { code: number; out: string; err: string };
  /** The same, run beside this process, so a Board this process serves can answer it. */
  cliBeside(args: string[]): Promise<{ code: number; out: string; err: string }>;
  /** The same, started and left running, as a service starts a program that runs until stopped; its process. */
  cliRunning(args: string[]): Subprocess;
  /**
   * The install in this process, through the same code the CLI runs, as a person runs it at a terminal: a command that
   * needs sudo is offered and asked about on every platform alike, and the fake runner only records it; returns what it said.
   */
  install(answers?: string[], stage?: string): Promise<{ code: number; said: string[] }>;
  done(): Promise<void>;
}

const made: TestHome[] = [];
const cleanups: (() => Promise<void>)[] = [];

/** Runs `stop` before the homes go, whatever the test did: for every Board a test starts. */
export function onDone(stop: () => Promise<void>): void {
  cleanups.push(stop);
}

/**
 * A machine for the install; with `core: false`, one without imprnt Core yet; `engines` the engine programs it has (all
 * three); `listen` where its database listens besides its socket, for a test's added machine; `machine` its name;
 * `inside` the folder of another test machine it shares a temp root with.
 */
export function testHome(opts: { start?: string; core?: boolean; engines?: readonly Engine[]; runs?: (command: string[]) => number; listen?: string; machine?: string; inside?: string } = {}): TestHome {
  // A second machine of a household lives inside the first one's folder: one temp root for both.
  const root = realpathSync(mkdtempSync(opts.inside ? join(opts.inside, "machine-") : "/tmp/imprnt-hub-"));
  const fakeHome = join(root, "home");
  mkdirSync(fakeHome);
  const bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(BUN, join(bin, "bun"));
  // Relocatable Git builds find git-upload-pack and templates beside their executable. A symlink in this
  // isolated bin can make them search the test home instead; execute the installed path with its own argv[0].
  const git = realpathSync(Bun.which("git")!);
  writeFileSync(join(bin, "git"), `#!/bin/sh\nexec '${git.replace(/'/g, "'\\''")}' "$@"\n`, { mode: 0o755 });
  // The annex fake stores real bytes and files; no installed git-annex is needed (SY21). IMPRNT_HUB_REAL_ANNEX names a
  // real git-annex program instead, such as a scratch copy of the official build, to prove the fake matches it; that
  // build's launcher script needs the system's own tools after the machine's.
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  const realAnnex = process.env.IMPRNT_HUB_REAL_ANNEX;
  writeFileSync(join(bin, "git-annex"), `#!/bin/sh\n${realAnnex ? `PATH="$PATH:/usr/bin:/bin" exec ${q(realAnnex)}` : `exec ${q(BUN)} ${q(join(import.meta.dir, "sync/test-annex.ts"))}`} "$@"\n`);
  chmodSync(join(bin, "git-annex"), 0o755);
  // The machine's engine programs are the fake engine, so no test can start a real one. It matches a credential it is
  // handed against the Hub's secret store and records only which file held it, never the value.
  const engineDir = join(root, "engine");
  installFakeEngines(bin, engineDir, BUN, opts.engines ?? ENGINES, join(root, "hub", "secrets"));
  // The install looks for its programs in this folder only, so what a test takes out of it is gone from the machine.
  const programs: Machine = { path: bin, home: fakeHome };
  if (opts.core !== false) {
    mkdirSync(join(accountCore(programs), ".."), { recursive: true });
    writeFileSync(accountCore(programs), FAKE_CORE);
  }
  const home = homeAt(join(root, "hub"));
  const clock = new PinnedClock(opts.start ?? "2026-11-30T09:00:00Z");
  const tailscale = new FakeTailscale();
  const services = fakeServices(home, { bun: BUN, cli: CLI, env: { ...pgEnv(), PATH: bin, HOME: fakeHome, IMPRNT_HUB_FAKES: "1", TMPDIR: root, ...LANE } }, opts.listen);
  // Bun keeps its own cache of a large source file it compiles in its user's home: Bun's, not the Hub's, so it is off
  // here, where a test reads every file the Hub writes outside its home (IH04).
  const cliEnv = (extra: Record<string, string>) => ({ ...pgEnv(), PATH: bin, HOME: fakeHome, IMPRNT_HUB_FAKES: "1", TMPDIR: root, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", ...LANE, ...extra });
  const t: TestHome = {
    root, home, fakeHome, bin, programs, tailscale, services, clock, runner: new FakeRunner(opts.runs), log: fileLog(home, clock), machine: opts.machine ?? machineName(), work: join(root, "work"),
    engines: { dir: engineDir, script: (s) => writeScript(engineDir, s), calls: () => callsIn(engineDir) },
    cli(args, stdin = "", extra = {}) {
      const r = Bun.spawnSync([BUN, CLI, ...args, "--home", home.root], { env: cliEnv(extra), cwd: root, stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe", timeout: 60_000 });
      return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
    },
    async cliBeside(args) {
      const p = Bun.spawn([BUN, CLI, ...args, "--home", home.root], { env: cliEnv({}), cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { code, out, err };
    },
    cliRunning(args) {
      const p = Bun.spawn([BUN, CLI, ...args, "--home", home.root], { env: cliEnv({}), cwd: root, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      onDone(async () => { p.kill("SIGTERM"); await Promise.race([p.exited, Bun.sleep(5000)]); p.kill("SIGKILL"); await p.exited; });
      return p;
    },
    async install(answers = ["main", ""], stage) {
      const said: string[] = [];
      const queue = [...answers];
      const code = await install({
        home, tailscale, services, platform: testPlatform(), machine: t.machine,
        hub: { bun: BUN, cli: CLI }, log: t.log, programs, clock, runner: t.runner, terminal: () => true,
        say: (...lines: Line[]) => said.push(...lines),
        ask: async (q: Line) => { said.push(q); return queue.length ? queue.shift()! : null; },
      }, stage);
      return { code, said };
    },
    async done() {
      await services.stop("chats");
      await services.stop("repair");
      if (existsSync(home.data)) {
        await services.stop("database");
        // A cluster that is still running keeps its folder: removing it would leave a postgres with no files behind it.
        if (await services.running("database")) throw new Error(`the test database in ${home.data} did not stop`);
      }
      // git-annex makes its stored files' folders read-only; they are made writable again so the root can go.
      Bun.spawnSync(["chmod", "-R", "u+w", root], { stdout: "ignore", stderr: "ignore" });
      rmSync(root, { recursive: true, force: true });
    },
  };
  made.push(t);
  return t;
}

/** Stops every Board a test started, then stops and removes every home this file made: for afterEach. */
export async function doneAll(): Promise<void> {
  while (cleanups.length) await cleanups.pop()!().catch(() => {});
  while (made.length) await made.pop()!.done();
}

/** A free port on the machine itself, for a Board under test. */
export function freePort(): number {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = s.port!;
  s.stop(true);
  return port;
}

/** The Hub's own source files, without tests and test helpers unless `all`. */
export function sources(all = false): { name: string; text: string; path: string }[] {
  const out: { name: string; text: string; path: string }[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".ts") && (all || (!p.endsWith(".test.ts") && !e.name.startsWith("test-")))) {
        out.push({ name: relative(import.meta.dir, p).split(sep).join("/"), text: readFileSync(p, "utf8"), path: p });
      }
    }
  };
  walk(import.meta.dir);
  return out;
}

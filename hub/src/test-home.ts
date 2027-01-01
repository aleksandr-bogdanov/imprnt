// Test-only: a Hub home in a fresh folder under /tmp (short enough for the database's socket path), a fake HOME and a
// PATH of its own beside it, and the Hub's real code wired to the fakes. Every cluster a test makes is its own, on its
// socket only, and `done` stops it through the services seam, and removes the folder only once it has stopped, so a
// test file leaves no postgres behind.
import type { Subprocess } from "bun";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
import { line, type Line } from "./text/catalog.ts";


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
   * Which AI a new household starts with is answered by `ai`, OpenRouter when not given, and takes none of `answers`.
   */
  install(answers?: string[], stage?: string, ai?: string): Promise<{ code: number; said: string[] }>;
  /**
   * A plain install as a starting point for a test that is not about installing: the file's first one is real and
   * kept, and a later one on an untouched home is a copy of it.
   */
  installed(): Promise<{ code: number; said: string[] }>;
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
  const plain = !opts.inside && !opts.engines && opts.core === undefined && !opts.runs &&
    process.env.IMPRNT_HUB_TEST_FRESH !== "1";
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
  let fresh = "";
  const realInstall = async (answers: string[], stage?: string, ai = "openrouter") => {
    const said: Line[] = [];
    const queue = [...answers];
    const code = await install({
      home, tailscale, services, platform: testPlatform(), machine: t.machine,
      hub: { bun: BUN, cli: CLI }, log: t.log, programs, clock, runner: t.runner, terminal: () => true,
      say: (...lines: Line[]) => said.push(...lines),
      ask: async (q: Line) => { said.push(q); if (q === line("installAiAsk")) return ai; return queue.length ? queue.shift()! : null; },
    }, stage);
    return { code, said };
  };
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
    async install(answers = ["main", ""], stage, ai) {
      return await realInstall(answers, stage, ai);
    },
    async installed() {
      const answers = ["main", ""];
      const key = JSON.stringify([opts.start ?? "", opts.machine ?? "", opts.listen ?? ""]);
      const reuse = plain && shapeOf(root) === fresh;
      const copy = reuse ? kept.get(key) : undefined;
      if (copy) {
        cloneInto(copy.dir, root);
        for (const f of copy.naming) writeFileSync(join(root, f), readFileSync(join(root, f), "utf8").replaceAll(copy.root, root));
        await services.start("database");
        return { code: copy.code, said: [...copy.said] };
      }
      const r = await realInstall(answers);
      if (reuse && r.code === 0) {
        await services.stop("database");
        const dir = `${KEPT}-${kept.size}`;
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir);
        cloneInto(root, dir);
        const naming = Bun.spawnSync(["grep", "-rIl", "--fixed-strings", root, "."], { cwd: dir }).stdout.toString().split("\n").filter(Boolean);
        kept.set(key, { dir, root, naming, code: r.code, said: [...r.said] });
        await services.start("database");
      }
      return r;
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
  // What the home looks like before any test touches it, so an install over a changed home is always a real one.
  fresh = plain ? shapeOf(root) : "";
  made.push(t);
  return t;
}

/** Stops every Board a test started, then stops and removes every home this file made: for afterEach. */
export async function doneAll(): Promise<void> {
  while (cleanups.length) await cleanups.pop()!().catch(() => {});
  while (made.length) await made.pop()!.done();
}

// A plain install takes seconds, and most tests need one only as their starting point. So the first plain install of a
// test file is kept as a copy, and a later test with the same kind of home starts from that copy instead of installing
// again. The database's settings, the services and the fake programs name the home's folder, so those files get the new
// home's folder written in. Every test keeps a folder of its own, since some of the Hub's state in memory is kept by
// folder. IMPRNT_HUB_TEST_FRESH=1 makes every install real.
const KEPT = `/tmp/imprnt-hub-p${process.pid}-kept`;
const kept = new Map<string, { dir: string; root: string; naming: string[]; code: number; said: Line[] }>();
const dropKept = () => { for (const k of kept.values()) rmSync(k.dir, { recursive: true, force: true }); kept.clear(); };
process.on("exit", dropKept);
// Under bun test the process ends without its exit handlers, so each test file drops its copies once it ends.
if (process.env.NODE_ENV === "test") (await import("bun:test")).afterAll(dropKept);
// A test process that was killed leaves its copies behind; the next one removes those of processes that are gone.
for (const name of readdirSync("/tmp")) {
  const pid = Number(name.match(/^imprnt-hub-p(\d+)-kept-\d+$/)?.[1]);
  if (!pid) continue;
  try { process.kill(pid, 0); } catch { rmSync(join("/tmp", name), { recursive: true, force: true }); }
}

/** The files under a folder with their sizes and times, to tell a home a test changed before its install from a fresh one. */
function shapeOf(root: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      out.push(`${relative(root, p)} ${st.size} ${st.mtimeMs} ${st.mode}`);
      if (st.isDirectory()) walk(p);
    }
  };
  walk(root);
  return out.join("\n");
}

/** Copies a folder's contents into another as cheap file clones where the disk allows it. */
function cloneInto(from: string, to: string): void {
  const r = process.platform === "darwin"
    ? Bun.spawnSync(["/bin/cp", "-c", "-R", `${from}/.`, `${to}/`], { stdout: "ignore", stderr: "pipe" })
    : Bun.spawnSync(["cp", "-a", "--reflink=auto", `${from}/.`, `${to}/`], { stdout: "ignore", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`copying ${from} failed: ${r.stderr.toString()}`);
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

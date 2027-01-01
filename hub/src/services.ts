import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HubError } from "./errors.ts";
import { accountName, linkFree, writeInHome, type Home } from "./home.ts";
import { pgEnv, pgProgram, runPg } from "./store/postgres.ts";
import type { Said } from "./store/store.ts";
import { line } from "./text/catalog.ts";
import { said as sayOf } from "./text/said.ts";

// The services seam: starting, stopping and asking about the Hub's own programs, which run as the machine's own
// services, never in Docker (IH03), and start at boot without changing system boot files (IH04). The real seam is the
// machine's service manager (service-manager.ts). The fake runs the Hub's own Postgres as a program of its own, on its socket only, and
// the chats as the Hub's own program.

/**
 * The Hub's programs: its database, the Board, the chats, which read the platforms, run turns and post (H3), and the
 * repair supervisor, which keeps the others running on its own and so needs none of them (SR04 SR08).
 */
export const PARTS = ["database", "board", "chats", "repair"] as const;
export type Part = (typeof PARTS)[number];

export const labelOf = (part: Part) => `imprnt.hub.${part}`;

export interface Services {
  /** Whether this implementation can start programs: the real one where the machine has its service manager. */
  readonly starts: boolean;
  /**
   * Register for unattended boot; starting also ensures this registration (IH04). `signal` ends an administrator prompt
   * the registration needs, as it ends the install that asked (IH16).
   */
  register?(part: Part, signal?: AbortSignal): Promise<void>;
  registered?(part: Part): Promise<boolean>;
  /**
   * Whether the service manager already holds this home's registration of the part, whatever definition it names: the
   * system's own copy, which a definition rendered since (a moved program) does not change (IH19 IH36).
   */
  known?(part: Part): Promise<boolean>;
  start(part: Part, signal?: AbortSignal): Promise<"started" | "running">;
  stop(part: Part): Promise<void>;
  running(part: Part): Promise<boolean>;
  /**
   * Starts this machine's update as a program of its own, apart from the programs it stops and starts again, which
   * installs, restarts them and records how it went, then ends (IH17 IH29).
   */
  startUpdate(): Promise<void>;
  /** Every program with the Hub's name on this machine: its label, whether it runs, and its service file, if any (SR04 SR32). */
  programs(): Promise<Program[]>;
  /** Stops a program by its label and keeps its service file (SR32). */
  stopProgram(label: string): Promise<void>;
  /** Removes a left-over program: stopped first, then its service file (SR04). */
  removeProgram(label: string): Promise<void>;
  /**
   * Refuse an unavailable helper or another home's registrations before uninstall changes anything. On macOS it ends
   * with uninstall's first change, repair stopped through the helper, which proves the helper runs without a password.
   */
  checkUninstall?(): Promise<void>;
  uninstall?(): Promise<void>;
}

/** A failure of the service manager, with its cause as a repair reports it (SR11), and as its message the same words. */
export class ServiceError extends HubError {
  /** `interrupted`: a person pressed Ctrl-C at an administrator prompt, which reaches only that prompt's group (IH16). */
  constructor(readonly said: Said, readonly interrupted = false) { super("SERVICE_REFUSED", sayOf(said)); }
}

/** The cause an error of the services seam carries, `otherwise` for any other error. */
export const causeOf = (e: unknown, otherwise: Said): Said => (e instanceof ServiceError ? e.said : otherwise);

/** A program with the Hub's name, as the service manager knows it. */
export interface Program { label: string; running: boolean; file: string | null }

/** Every label that is the Hub's: its parts' and any other program named as one of them. */
export const HUB_LABEL = /^imprnt\.hub\.[a-z0-9-]+$/;

export interface Rendered { part: Part; label: string; file: string; text: string }

/** What each service runs. The Board and the chats run this program; the database runs Postgres on the home's cluster. */
function programOf(part: Part, home: Home, hub: { bun: string; cli: string }): string[] {
  return part === "database" ? [pgProgram("postgres"), "-D", home.data] : [hub.bun, hub.cli, part, "--home", home.root];
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Each service's text for this platform: a launchd system daemon on macOS, a systemd user unit on Linux. */
export function renderServices(platform: NodeJS.Platform, home: Home, hub: { bun: string; cli: string }, programs = { path: dirname(hub.bun), home: home.root }, account = accountName()): Rendered[] {
  return PARTS.map((part) => {
    const label = labelOf(part);
    const args = programOf(part, home, hub);
    if (platform === "darwin") {
      // launchd never opens account-controlled files for stdio. The account's launcher opens the log,
      // then execs the service with the same PID and process group (IH04 SR13).
      const command = [hub.bun, join(import.meta.dir, "service-run.ts"), part, home.root, ...args];
      const text = [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
        `<plist version="1.0">`,
        `<dict>`,
        `  <key>Label</key><string>${xml(label)}</string>`,
        `  <key>UserName</key><string>${xml(account)}</string>`,
        `  <key>ProgramArguments</key>`,
        `  <array>`,
        ...command.map((a) => `    <string>${xml(a)}</string>`),
        `  </array>`,
        `  <key>EnvironmentVariables</key><dict>`,
        `    <key>PATH</key><string>${xml(programs.path)}</string>`,
        `    <key>HOME</key><string>${xml(programs.home)}</string>`,
        `  </dict>`,
        `  <key>RunAtLoad</key><true/>`,
        `  <key>KeepAlive</key><true/>`,
        `</dict>`,
        `</plist>`,
        ``,
      ].join("\n");
      return { part, label, file: join(home.services, `${label}.plist`), text };
    }
    const quote = (words: string[]) => words.map((a) => /[\s"\\]/.test(a) ? `"${a.replace(/["\\]/g, (c) => `\\${c}`)}"` : a).join(" ");
    const text = [
      `[Unit]`,
      `Description=${label}`,
      // A slow network or database at boot must not exhaust the manager's start limit (IH34).
      `StartLimitIntervalSec=0`,
      ``,
      `[Service]`,
      ...(part === "database" ? [`ExecStartPre=-${quote([hub.bun, join(import.meta.dir, "database-wait.ts"), home.root])}`] : []),
      `ExecStart=${quote(args)}`,
      ...Object.entries({ PATH: programs.path, HOME: programs.home }).map(([k, v]) => `Environment="${k}=${v.replace(/[%"\\]/g, (c) => c === "%" ? "%%" : `\\${c}`).replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`),
      `Restart=always`,
      `RestartSec=5s`,
      // Its output and errors in its own log in the home, the last line of which a repair's warning quotes (SR13;
      // systemd.exec(5), StandardOutput=append:).
      `StandardOutput=append:${join(home.logs, `${part}.log`)}`,
      `StandardError=append:${join(home.logs, `${part}.log`)}`,
      ``,
      `[Install]`,
      `WantedBy=default.target`,
      ``,
    ].join("\n");
    return { part, label, file: join(home.services, `${label}.service`), text };
  });
}

/**
 * Writes the rendered services into the home's services folder, the one writer of a definition: the folders they and
 * their logs name are made first, and nothing is written through a link, a definition behind one refused (X42); a
 * service already as it should be is left alone.
 */
export function writeServices(home: Home, rendered: Rendered[]): { written: Rendered[] } {
  for (const r of rendered) checkService(home, r);
  for (const dir of [home.services, home.logs]) if (linkFree(home.root, dir) === "absent") mkdirSync(dir, { recursive: true, mode: 0o700 });
  const written: Rendered[] = [];
  for (const r of rendered) {
    const at = linkFree(home.root, r.file, "file");
    if (at === "ok" && readFileSync(r.file, "utf8") === r.text) continue;
    writeInHome(home, r.file, r.text);
    written.push(r);
  }
  return { written };
}

/**
 * The paths a service names in the home, checked before it is written or handed to a service manager (X42): its
 * definition, the log its output and errors go to, and every folder on their way, none of them a link, a dangling one
 * included. Throws for one that is.
 */
export function checkService(home: Home, r: Rendered): void {
  const paths: [string, "folder" | "file"][] = [[home.services, "folder"], [home.logs, "folder"], [r.file, "file"], [join(home.logs, `${r.part}.log`), "file"]];
  for (const [path, leaf] of paths) if (linkFree(home.root, path, leaf) === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path }));
}

/** What the fake starts the Hub's own program with: the program, and the environment it runs in. */
export interface FakeRun { bun: string; cli: string; env: Record<string, string> }

/**
 * The fake: the Hub's own Postgres, started with pg_ctl on its socket only and stopped the same way; and the chats, the
 * Hub's own program started as `chats` with the fakes, its process id kept in the home, stopped with SIGTERM. The
 * database listens on its socket only, unless `listen` names the machine itself, where a test's added machine reaches it.
 */
export function fakeServices(home: Home, run?: FakeRun, listen = ""): Services {
  const pidFile = () => join(home.data, "postmaster.pid");
  const pidFileOf = (part: Part) => join(home.services, `${part}.pid`);
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const pidOf = (part: Part) => (existsSync(pidFileOf(part)) ? Number(readFileSync(pidFileOf(part), "utf8")) : 0);
  const own = (part: Part) => part === "chats";
  // The supervisor is marked started and never run here: a test that installs a machine gets no self-repair of its
  // own acting beside it; the supervisor's own tests run its passes in the test's process.
  const marker = () => join(home.services, "imprnt.hub.repair.started");
  const running = async (part: Part) => {
    if (part === "repair") return existsSync(marker());
    if (own(part)) return pidOf(part) > 0 && alive(pidOf(part));
    return part === "database" && existsSync(pidFile()) &&
      Bun.spawnSync([pgProgram("pg_ctl"), "status", "-D", home.data], { env: pgEnv(), stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  };
  const bootFile = (part: Part) => join(home.services, `${labelOf(part)}.boot`);
  const register = async (part: Part) => {
    if (linkFree(home.root, bootFile(part), "file") === "ok") return;
    mkdirSync(home.services, { recursive: true });
    writeInHome(home, bootFile(part), "");
  };
  const self: Services = {
    register,
    registered: async (part) => linkFree(home.root, bootFile(part), "file") === "ok",
    known: async (part) => linkFree(home.root, bootFile(part), "file") === "ok",
    starts: true,
    running,
    async start(part) {
      await register(part);
      if (part === "repair") { if (existsSync(marker())) return "running"; mkdirSync(home.services, { recursive: true }); writeFileSync(marker(), ""); return "started"; }
      if (part === "board" || (own(part) && !run)) throw new HubError("NOT_BUILT", line("installStartLater", { stage: part }));
      if (await running(part)) return "running";
      mkdirSync(home.logs, { recursive: true });
      if (own(part)) {
        mkdirSync(home.services, { recursive: true });
        const log = Bun.file(join(home.logs, `${part}.log`));
        const child = Bun.spawn([run!.bun, run!.cli, part, "--home", home.root], { env: run!.env, cwd: home.root, stdin: "ignore", stdout: log, stderr: log });
        writeFileSync(pidFileOf(part), String(child.pid));
        return "started";
      }
      runPg("pg_ctl", ["start", "-w", "-D", home.data, "-l", join(home.logs, "database.log"), "-o", `-c listen_addresses='${listen}'`]);
      return "started";
    },
    async stop(part) {
      if (part === "repair") { rmSync(marker(), { force: true }); return; }
      if (!(await running(part))) return;
      if (own(part)) {
        const pid = pidOf(part);
        process.kill(pid, "SIGTERM");
        for (let i = 0; i < 200 && alive(pid); i++) await Bun.sleep(25);
        if (alive(pid)) process.kill(pid, "SIGKILL");
        rmSync(pidFileOf(part), { force: true });
        return;
      }
      if (part === "database") {
        const lane = process.env.IMPRNT_HUB_TEST_PORT;
        if (lane && readFileSync(pidFile(), "utf8").split("\n")[3] !== lane) throw new Error("refusing to stop another test lane");
        runPg("pg_ctl", ["stop", "-m", "fast", "-w", "-D", home.data]);
      }
    },
    async startUpdate() {
      if (!run) throw new HubError("NOT_BUILT", line("installStartLater", { stage: "update" }));
      mkdirSync(home.logs, { recursive: true });
      const log = Bun.file(join(home.logs, "update.log"));
      // Not the chats' child to wait for: it outlives the chats it stops.
      Bun.spawn([run.bun, run.cli, "update", "--home", home.root], { env: run.env, cwd: home.root, stdin: "ignore", stdout: log, stderr: log }).unref();
    },
    // The fake runs only the Hub's own parts, so it has no other program to list, stop or remove.
    programs: async () => Promise.all(PARTS.filter((p) => linkFree(home.root, bootFile(p), "file") === "ok").map(async (p) => ({ label: labelOf(p), file: bootFile(p), running: await running(p) }))),
    stopProgram: async (label) => { const part = PARTS.find((p) => labelOf(p) === label); if (part) await self.stop(part); },
    removeProgram: async (label) => {
      const part = PARTS.find((p) => labelOf(p) === label);
      if (!part) return;
      await self.stop(part);
      for (const file of [bootFile(part), ...[".plist", ".service"].map((ext) => join(home.services, label + ext))]) {
        if (linkFree(home.root, file, "file") === "ok") rmSync(file);
      }
    },
  };
  return self;
}

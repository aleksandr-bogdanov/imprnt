import { serviceBun } from "../service-bun.ts";
// Test-only: a household of two machines in one temp root, one Hub cluster. The main machine is an installed home with
// the fake Discord, its chats, its Board and its own runtime; its database listens on its socket and on the machine
// itself, which the fake Tailscale gives as the Tailscale address. The added machine, "attic", is a second Hub home
// that joins through its own install, with its own login and its own key, and runs its chats' turns in this process
// on the same pinned clock. Each machine's programs start and stop through its services seam as installed programs
// do: the chats with the runtime beside them, the main machine's Board, and the update as a program of its own that
// outlives the programs it restarts. What each machine has installed is a version, and whether it runs.
import { FakeRegistry, checkRelease } from "./releases.ts";
import type { SQL } from "bun";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { install } from "../install.ts";
import type { Runner } from "../runner.ts";
import type { Part, Services } from "../services.ts";
import { connect } from "../store/postgres.ts";
import { CLI, onDone, testHome, type TestHome } from "../test-home.ts";
import type { Line } from "../text/catalog.ts";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { startBoard, type Board } from "../board/server.ts";
import { runUpdate } from "./update.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { openApps, startChats, type Chats } from "../chat/runtime.ts";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { makeFolders, startLife } from "../chat/test-lifecycle.ts";
import type { ChatRow } from "../chat/posts.ts";
import { ADMIN_LOGIN, DATABASE_NAME, machineLogin, type Home } from "../home.ts";
import { joinedTo } from "./joined.ts";
import { partsOf, startMachine, type MachineRuntime } from "./runtime.ts";
import { FakeVaultCopies } from "./vault-copies.ts";
import { retiredAtStart } from "../secrets/handover.ts";

/** One answer at the install: words typed, or what a person does before typing them, such as pressing Yes on the Board. */
export type Answer = string | (() => Promise<string | null>);

/** One program of a machine, run in this process. */
export interface InProcessPart { on(): boolean; start(): Promise<void>; stop(): Promise<void> }

/**
 * The services seam of a machine whose programs run in this process: the parts named are started and stopped here,
 * every other part is the machine's own fake services', and the update runs as its own task.
 */
export function inProcess(base: Services, parts: Partial<Record<Part, InProcessPart>>, update: () => void, stuck = new Set<Part>()): Services {
  return {
    starts: true,
    running: async (p) => parts[p]?.on() ?? await base.running(p),
    start: async (p) => {
      const own = parts[p];
      if (!own) return await base.start(p);
      if (own.on()) return "running";
      await own.start();
      return "started";
    },
    stop: async (p) => {
      if (stuck.has(p)) throw new Error(`${p} does not stop`);
      const own = parts[p];
      if (!own) return await base.stop(p);
      if (own.on()) await own.stop();
    },
    startUpdate: async () => update(),
    programs: async () => [],
    stopProgram: async () => {},
    removeProgram: async () => {},
  };
}

/** What a machine has installed: the Hub's version, and whether its programs start on it. */
export interface Installed { version: string; runs: boolean }

export interface Household {
  h: ChatHome;
  mara: { id: number; discord?: ChatRow };
  board: TestBoard;
  copies: FakeVaultCopies;
  /** The main machine's services: its database, its chats with its runtime, and its Board. */
  services: Services;
  /** What each machine has installed now. */
  installed: Record<string, Installed>;
  /** What the release channel's update command installs on each machine; 1.1.0, which runs, unless a test says else. */
  next: Record<string, Installed>;
  registry: FakeRegistry;
  /** What runs each machine's commands; the default plays the update command and the command that puts a version back. */
  runners: Record<string, Runner>;
  /** Every update command each machine ran, in order. */
  ran: Record<string, string[][]>;
  /** The programs of each machine whose stop fails, as one that hangs on would. */
  stuck: Record<string, Set<Part>>;
  a: TestHome;
  /** The added machine's services: its chats with its runtime, once its install starts them. */
  atticServices: Services;
  attic: { sql: SQL | null; chats: Chats | null; runtime: MachineRuntime | null };
  /** The runtime beside the main machine's chats while they run. */
  mainRuntime(): MachineRuntime | null;
  /** The added machine's install, as `install` asks and answers it. */
  join(answers: Answer[]): Promise<{ code: number; said: string[] }>;
  /** Yes on the main machine's Board for the attic's request, with the name typed there. */
  yes(name?: string): Promise<string>;
  /** Joins the attic: its install and Yes on the Board, which start its chats and runtime. */
  joined(): Promise<void>;
  /** Moves the clock a second at a time, waiting each second for every machine's chats, runtime and update. */
  run(seconds?: number): Promise<void>;
  until(ok: () => Promise<boolean> | boolean, most?: number): Promise<boolean>;
}

/**
 * `listen`: where the cluster listens besides its socket, the machine itself unless a test names more; `tailscale`: the
 * main machine's Tailscale address when it is not the machine itself, its Board then on the machine itself only;
 * `realCopies`: the vault sync's own copies at the join and on the Board, instead of the fake.
 */
export async function twoMachines(opts: { start?: string; listen?: string; tailscale?: string; realCopies?: boolean; release?: string } = {}): Promise<Household> {
  const h = await chatHome({ start: opts.start, listen: opts.listen ?? "127.0.0.1" });
  if (opts.tailscale) {
    h.t.tailscale.current = opts.tailscale;
    const saved = saveSettings(h.t.home.settings, { address: "127.0.0.1" }, readSettings(h.t.home.settings).version);
    if (!saved.ok) throw new Error(saved.line);
  }
  // The cluster lets in over TCP only the lines a Yes adds: initdb's own lines for the machine itself go, so an added
  // machine reaches the store only once its own access line is loaded (IH22).
  const hba = join(h.t.home.data, "pg_hba.conf");
  writeFileSync(hba, readFileSync(hba, "utf8").split("\n").filter((l) => !/^\s*host\s/.test(l)).join("\n"));
  const admin = connect(h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try { await admin`select pg_reload_conf()`; } finally { await admin.close(); }
  await makeFolders(h);
  const mara = await h.person("Mara Lind", { discord: "111" });
  const copies = new FakeVaultCopies((machine) => ({ copied: [`${machine}:Mara Lind`], failed: [] }));
  const main = h.t.machine;
  const registry = new FakeRegistry(opts.release ?? "1.1.0");
  await checkRelease({ sql: h.sql, clock: h.t.clock, machine: main, registry, stop: new AbortController() });
  const installed: Record<string, Installed> = { [main]: { version: "1.0.0", runs: true }, attic: { version: "1.0.0", runs: true } };
  await h.sql`update machines set version = ${installed[main]!.version} where machine = ${main}`;
  const next: Record<string, Installed> = { [main]: { version: "1.1.0", runs: true }, attic: { version: "1.1.0", runs: true } };
  const ran: Record<string, string[][]> = { [main]: [], attic: [] };
  const stuck: Record<string, Set<Part>> = { [main]: new Set(), attic: new Set() };
  const plays = (machine: string): Runner => ({
    run: async (c) => {
      if (c[0] === "npm") {
        const version = c.at(-1)!.split("@")[1]!;
        installed[machine] = { version, runs: version === next[machine]!.version ? next[machine]!.runs : true };
      }
      return 0;
    },
  });
  const runners: Record<string, Runner> = { [main]: plays(main), attic: plays("attic") };
  const runnerOf = (machine: string): Runner => ({ run: async (c) => { ran[machine]!.push(c); return await runners[machine]!.run(c); } });
  // A program does not start on an install that does not run, as a broken release would not.
  const starts = (machine: string) => { if (!installed[machine]!.runs) throw new Error(`${machine}: the installed Hub does not start`); };

  // Each update runs on its own until it ends; a test waits for the ones running, and teardown for every one.
  const updates = new Set<Promise<void>>();
  const updater = (home: Home, machine: string, services: () => Services) => () => {
    const run = (async () => {
      const sql = connect(home, machineLogin(machine), undefined, 1);
      try { await runUpdate({ home, sql, machine, clock: h.t.clock, log: home === h.t.home ? h.t.log : a.log, runner: runnerOf(machine), services: services(), version: () => installed[machine]!.version }); }
      finally { await sql.close({ timeout: 0 }).catch(() => {}); }
    })();
    updates.add(run);
    void run.finally(() => updates.delete(run));
  };
  onDone(async () => { await Promise.allSettled([...updates]); });

  // The main machine: its chats with their runtime, and its Board on the port its settings name.
  let mainRuntime: MachineRuntime | null = null;
  const shared = opts.realCopies ? {} : { vaultCopies: copies };
  const tb = await testBoard(h.t, shared);
  let boardNow: Board | null = tb.board;
  const board: TestBoard = { ...tb, settle: async () => { await boardNow?.pending(); }, stop: async () => { await boardNow?.stop(); } };
  const services: Services = inProcess(h.t.services, {
    chats: {
      on: () => mainRuntime !== null,
      async start() {
        starts(main);
        await startLife(h);
        mainRuntime = startMachine({ home: h.t.home, sql: h.sql, clock: h.t.clock, machine: main, log: h.t.log, services, tailscale: h.t.tailscale, version: () => installed[main]!.version, registry,
          programs: h.t.programs, turn: { home: h.t.home, programs: h.t.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: h.t.work } });
      },
      async stop() { const r = mainRuntime; mainRuntime = null; await r?.stop(); await h.stop(); },
    },
    board: {
      on: () => boardNow !== null,
      async start() {
        starts(main);
        const b = await startBoard({ home: h.t.home, tailscale: h.t.tailscale, clock: h.t.clock, machine: main, log: h.t.log, programs: h.t.programs, ...shared });
        onDone(() => b.stop());
        boardNow = b;
      },
      async stop() { const b = boardNow; boardNow = null; await b?.stop(); },
    },
  }, updater(h.t.home, main, () => services), stuck[main]);
  await services.start("chats");
  onDone(async () => { const r = mainRuntime; mainRuntime = null; await r?.stop(); });

  const a = testHome({ machine: "attic", inside: h.t.root });
  a.clock = h.t.clock;
  fakeLogin(engineHome(a.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  const attic: Household["attic"] = { sql: null, chats: null, runtime: null };
  const atticServices: Services = inProcess(a.services, {
    chats: {
      on: () => attic.chats !== null,
      async start() {
        starts("attic");
        // As the chats command starts: a retired machine ends what it holds before anything needs the database (SE16).
        if (await retiredAtStart(a.home, a.programs, h.t.clock)) return;
        attic.sql ??= connect(a.home, machineLogin(joinedTo(a.home)!.machine), undefined, 4);
        const apps = await openApps(a.home, attic.sql);
        attic.chats = startChats({
          home: a.home, sql: attic.sql, clock: h.t.clock, machine: "attic", log: a.log, apps, parts: partsOf(a.home),
          turn: { home: a.home, programs: a.programs, sql: attic.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: a.work },
        });
        attic.runtime = startMachine({ home: a.home, sql: attic.sql, clock: h.t.clock, machine: "attic", log: a.log, services: atticServices, tailscale: a.tailscale, version: () => installed.attic!.version,
          programs: a.programs, turn: { home: a.home, programs: a.programs, sql: attic.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: a.work } });
      },
      async stop() {
        const r = attic.runtime, c = attic.chats;
        attic.runtime = null;
        attic.chats = null;
        await r?.stop();
        await c?.stop({ endTurns: true });
      },
    },
  }, updater(a.home, "attic", () => atticServices), stuck.attic);
  onDone(async () => {
    await atticServices.stop("chats");
    await attic.sql?.close({ timeout: 0 }).catch(() => {});
  });

  const x: Household = {
    h, mara, board, copies, services, installed, next, registry, runners, ran, stuck, a, atticServices, attic,
    mainRuntime: () => mainRuntime,
    async join(answers) {
      const said: string[] = [];
      const queue = [...answers];
      const code = await install({
        home: a.home, tailscale: a.tailscale, services: atticServices, platform: process.platform === "win32" ? "linux" : process.platform,
        machine: "attic", hub: { bun: serviceBun(a.programs.path), cli: CLI }, log: a.log, programs: a.programs, clock: h.t.clock, runner: runnerOf("attic"), version: () => installed.attic!.version,
        ...(opts.realCopies ? {} : { vaultCopies: x.copies }),
        say: (...lines: Line[]) => said.push(...lines),
        ask: async (q: Line) => {
          said.push(q);
          const next = queue.shift();
          return next === undefined ? null : typeof next === "string" ? next : await next();
        },
      });
      return { code, said };
    },
    async yes(name = "") {
      return (await board.post("/machines/yes", { machine: "attic", name, request: (await h.sql`select request_id from machines where machine = 'attic'`)[0]?.request_id ?? "" })).text;
    },
    async joined() {
      const r = await x.join(["added", `127.0.0.1:${board.port}`, async () => { await x.yes("Attic"); return ""; }]);
      if (r.code !== 0) throw new Error(r.said.join("\n"));
    },
    async run(seconds = 1) {
      for (let i = 0; i < seconds; i++) {
        await h.run(1, ["turn"]);
        await attic.chats?.idle(["turn"]);
        await mainRuntime?.idle();
        await attic.runtime?.idle();
        await Promise.allSettled([...updates]);
        await Bun.sleep(10);
      }
    },
    async until(ok, most = 60) {
      for (let i = 0; i < most; i++) {
        if (await ok()) return true;
        await x.run(1);
      }
      return await ok();
    },
  };
  return x;
}

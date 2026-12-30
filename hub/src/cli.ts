#!/usr/bin/env bun
import { keepGaps, flushGaps } from "./text/gaps.ts";
import type { SQL } from "bun";
import { existsSync } from "node:fs";
import { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { createInterface } from "node:readline";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApps, startChats } from "./chat/runtime.ts";
import { startBoard } from "./board/server.ts";
import { runCheck } from "./check.ts";
import { systemClock } from "./clock.ts";
import { refuseListeners } from "./listen.ts";
import { HubError } from "./errors.ts";
import { homeAt, machineLogin, type Home } from "./home.ts";
import { uninstallHub } from "./uninstall.ts";
import { install, upgradeStore, type InstallDeps } from "./install.ts";
import { serve } from "./mcp/server.ts";
import { serveProxy } from "./tools/proxy.ts";
import { fileLog } from "./log.ts";
import type { Machine } from "./prerequisites.ts";
import { FakeRunner, realRunner, type Runner } from "./runner.ts";
import { fakeServices, type Services } from "./services.ts";
import { macHelperPath, managerServices } from "./service-manager.ts";
import { hubServices } from "./mac-app.ts";
import { serviceBun } from "./service-bun.ts";
import { connect } from "./store/postgres.ts";
import { FakeTailscale, realTailscale, type Tailscale } from "./tailscale.ts";
import { line, type Line, type LineKey } from "./text/catalog.ts";
import { ask, endAnswer, reply, show } from "./text/out.ts";
import { said } from "./text/said.ts";
import { joinedTo, thisMachine } from "./machines/joined.ts";
import { parseRecovery } from "./backup/keys.ts";
import { restoreWhole } from "./backup/restore.ts";
import { readFileSync } from "node:fs";
import { partsOf, startMachine } from "./machines/runtime.ts";
import { hubVersion } from "./machines/machines.ts";
import { runUpdate } from "./machines/update.ts";
import { gateCore } from "./workers/core-gate.ts";
import { moveOldValues } from "./secrets/store.ts";
import { retiredAtStart } from "./secrets/handover.ts";
import { FakeProbe, systemProbe, type MemoryProbe } from "./slots/probe.ts";
import { holdStarts, quiet, QUIET_MOST_MS } from "./slots/slots.ts";
import { startChatRepairs, startSupervisor, storeWhenUp } from "./repair/runtime.ts";
import { hostPrograms } from "./bun-run.ts";
import { loadPlugins } from "./plugins/registry.ts";
import { openRouterModels } from "./engines/openrouter.ts";

// `imprnt-hub`, which Core's `imprnt hub` hands everything after `hub` to (IH24). This entry is the one place that
// chooses the seams: IMPRNT_HUB_FAKES=1 picks the fake services, the fake Tailscale and the fake memory probe, as every
// test sets it. Its runner only records commands, so its install takes a person at a terminal on every platform alike.

const COMMANDS = ["uninstall", "install", "check", "board", "chats", "repair", "update", "quiet", "mcp", "tool", "core", "restore", "services", "help"];

/** How long starts stay held for a deploy by hand once nothing runs: the time an update gives one of its own commands. */
const DEPLOY_MS = 10 * 60_000;

interface Seams { services: (home: Home) => Services; tailscale: Tailscale; runner: Runner; probe: MemoryProbe; terminal?: () => boolean }

export function seams(programs: Machine, hub = { bun: serviceBun(programs.path), cli: import.meta.path }): Seams {
  if (process.env.IMPRNT_HUB_FAKES === "1") {
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    return { services: (home) => fakeServices(home, { ...hub, env }), tailscale: new FakeTailscale(), runner: new FakeRunner(), probe: new FakeProbe(), terminal: () => true };
  }
  // The machine's own service manager, found on its own PATH only (service-manager.ts).
  return { services: (home) => managerServices({ platform: process.platform, home, hub, programs, clock: systemClock }), tailscale: realTailscale, runner: realRunner, probe: systemProbe(systemClock) };
}

function homeOf(args: string[]): { home: Home; rest: string[] } {
  const rest: string[] = [];
  let root: string | undefined = process.env.IMPRNT_HUB_HOME ?? join(process.env.HOME || homedir(), ".local", "share", "imprnt-hub");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--home") { root = args[++i]; continue; }
    rest.push(args[i]!);
  }
  if (!root) throw new HubError("NO_HOME", line("noHome"));
  return { home: homeAt(resolve(root)), rest };
}

/** The answers typed at the CLI, one line each; null once none will come. */
export function stdinAnswers(): InstallDeps["ask"] {
  // One queue of lines for the whole run: answers pasted together belong to the questions after the first. A hidden
  // answer borrows the terminal from it, and whole lines that came in with the hidden one go back into it. While a foreground
  // installer owns the terminal it pauses stdin (IH25).
  const lines: string[] = [];
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let ended = false;
  let listening = false;
  let waiting: ((answer: string | null) => void) | null = null;
  const hand = () => {
    if (!waiting || (!lines.length && !ended)) return;
    const w = waiting;
    waiting = null;
    w(lines.length ? lines.shift()! : null);
  };
  const add = (text: string) => {
    const parts = (rest + text).split("\n");
    rest = parts.pop()!;
    lines.push(...parts.map((l) => l.endsWith("\r") ? l.slice(0, -1) : l));
    hand();
  };
  const onData = (chunk: Buffer | string) => add(typeof chunk === "string" ? chunk : decoder.write(chunk));
  const onEnd = () => { if (rest) lines.push(rest); rest = ""; ended = true; hand(); };
  const listen = () => {
    if (!listening) process.stdin.on("end", onEnd);
    listening = true;
    process.stdin.on("data", onData);
    process.stdin.resume();
  };
  const plain = (signal?: AbortSignal) => new Promise<string | null>((resolve) => {
    const stop = () => { waiting = null; resolve(null); };
    signal?.addEventListener("abort", stop, { once: true });
    waiting = (answer) => { signal?.removeEventListener("abort", stop); resolve(answer); };
    hand();
  });
  const hidden = (question: Line, signal?: AbortSignal) => new Promise<string | null>((resolve) => {
    process.stdin.off("data", onData);
    // Readline disables terminal echo and handles editing; its redraws must not reveal the value either.
    const reader = createInterface({ input: process.stdin, terminal: true, output: new Writable({ write(_chunk, _encoding, done) { done(); } }) });
    let answer: string | null = null;
    let answered = false;
    const cancel = () => reader.close();
    const interrupt = () => { reader.close(); if (!process.emit("SIGINT")) process.kill(process.pid, "SIGINT"); };
    reader.on("line", (l: string) => {
      if (answered) { lines.push(l); return; }
      answered = true;
      answer = l;
      // The rest of a paste is still being read: close once it has reached the queue.
      setImmediate(cancel);
    });
    reader.on("SIGINT", interrupt);
    reader.on("close", () => {
      signal?.removeEventListener("abort", cancel);
      endAnswer();
      listen();
      resolve(answer);
    });
    signal?.addEventListener("abort", cancel, { once: true });
    // Only now that echo is off: a key pasted the moment its question shows is never echoed.
    ask(question);
  });
  return async (question, options) => {
    if (options?.signal?.aborted) return null;
    if (!listening) listen();
    if (options?.secret && process.stdin.isTTY && !lines.length && !ended) return await hidden(question, options.signal);
    ask(question);
    return await plain(options?.signal);
  };
}

/** Keeps the CLI's shown gaps locally, then counts them when the database answers (X03). */
async function countGaps(home: Home, machine: string, gaps: LineKey[]): Promise<void> {
  keepGaps(home, gaps, fileLog(home, systemClock));
  let sql: SQL | null = null;
  try {
    sql = connect(home, machineLogin(machine), undefined, 1);
    await flushGaps(home, sql);
  } catch { /* the saved showings wait for the database */ } finally { await sql?.close().catch(() => {}); }
}

async function run(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command === undefined || command === "help" || command === "--help") { show("out", line("usage")); return 0; }
  if (!COMMANDS.includes(command)) throw new HubError("BAD_ARGUMENTS", line("unknownCommand", { word: command, words: COMMANDS.join(", ") }));
  const { home, rest } = homeOf(args);
  // The Mac app's view of this machine's programs (MA20): it reads and changes nothing else, and needs no home.
  if (command === "services") {
    const services = () => {
      const programs = hostPrograms(process.env);
      const hub = { bun: serviceBun(programs.path), cli: import.meta.path };
      return process.env.IMPRNT_HUB_FAKES === "1" ? seams(programs, hub).services(home)
        : managerServices({ platform: process.platform, home, hub, programs, clock: systemClock, interactive: false });
    };
    const answer = await hubServices({ home, services, helper: () => process.platform !== "darwin" || existsSync(macHelperPath({ home })) }, rest);
    reply({ ...answer });
    return 0;
  }
  // An existing home's values move into the secret store once, before any program of the Hub reads them (decision 1).
  if (command !== "install" && existsSync(home.root)) moveOldValues(home);
  // Before the store is made or anything reads a plugin's part. The gates beside an engine read none.
  if (command !== "core" && command !== "tool") await loadPlugins(existsSync(home.root) ? home : null);
  const programs: Machine = hostPrograms(process.env);
  // Removal and a preview publish no startup command, so neither needs a surviving Bun link.
  const registers = command !== "uninstall" && !(command === "install" && rest.includes("--dry"));
  const hub = { bun: registers ? serviceBun(programs.path) : process.execPath, cli: import.meta.path };
  const s = seams(programs, hub);
  // An added machine is called by the name it joined with, whatever its host name (IH22).
  const machine = thisMachine(home);
  const log = fileLog(home, systemClock);
  switch (command) {
    case "install": {
      const dry = rest.includes("--dry");
      const refresh = rest.includes("--refresh");
      const stages = rest.filter((v) => v !== "--dry" && v !== "--refresh" && v !== "--defer-start");
      if (stages.length > 1) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[1]!, command }));
      return await install({
        programs, clock: systemClock, runner: s.runner, deferStart: refresh && rest.includes("--defer-start"), ...(s.terminal ? { terminal: s.terminal } : {}),
        home, tailscale: s.tailscale, services: s.services(home), platform: process.platform, machine,
        hub, log,
        say: (...lines) => show("out", ...lines), ask: refresh ? async () => null : stdinAnswers(),
      }, stages[0], dry, refresh);
    }
    case "uninstall": {
      if (rest.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[0]!, command }));
      const { keptLogin, keptDocker } = await uninstallHub(s.services(home), { home, programs, clock: systemClock, platform: process.platform });
      if (keptDocker.length) show("out", line("uninstallDockerKept", { parts: keptDocker.join(", ") }));
      if (keptLogin) show("out", line("uninstallLoginKept", { file: keptLogin }));
      show("out", line("uninstallServicesDone"));
      return 0;
    }
    case "check": {
      if (rest.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[0]!, command }));
      const stop = new AbortController();
      let interrupted = 0;
      const interrupt = () => { interrupted ||= 130; stop.abort(); };
      const terminate = () => { interrupted ||= 143; stop.abort(); };
      const hangup = () => { interrupted ||= 129; stop.abort(); };
      process.on("SIGHUP", hangup);
      process.on("SIGINT", interrupt);
      process.on("SIGTERM", terminate);
      let r;
      try { r = await runCheck({ home, tailscale: s.tailscale, clock: systemClock, machine, log, programs, signal: stop.signal }); }
      finally { process.removeListener("SIGHUP", hangup); process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", terminate); }
      if (interrupted) return interrupted;
      if (!r.finished) { show("err", line("checkUnfinished", { reason: r.reason ?? line("reasonUnexpected") })); return 2; }
      if (!r.findings.length) { show("out", line("checkClean")); return 0; }
      const gaps: LineKey[] = [];
      show("out", ...r.findings.flatMap((f) => [
        line("checkWarning", { what: said(f.what, gaps), todo: said(f.todo, gaps) }),
        ...f.facts.map((fact) => line("checkFact", { fact: said(fact, gaps) })),
      ]));
      // Count displayed gaps even when the check could not record (X03).
      await countGaps(home, machine, gaps);
      return 1;
    }
    case "mcp": {
      // The chat it serves, the person whose message the turn answers and its engine's folder, which names the one turn
      // each call belongs to: the Hub names them when it starts an engine for that chat (AP21 AP04 X43).
      let left = rest;
      const take = (flag: string): number | null => {
        const at = left.indexOf(flag);
        if (at < 0 || !/^\d+$/.test(left[at + 1] ?? "")) return null;
        const n = Number(left[at + 1]);
        left = left.filter((_, i) => i !== at && i !== at + 1);
        return n;
      };
      const chat = take("--chat");
      const person = take("--person");
      const message = take("--message");
      // A worker's own server: the worker it serves, whose chat and asker the server reads from the store (WK19 WK34).
      const worker = take("--worker");
      // A kept-running chat's server reads each call's turn from the store (EN33).
      const kept = left.includes("--kept");
      const harvest = left.includes("--harvest");
      left = left.filter((a) => a !== "--kept" && a !== "--harvest");
      const at = left.indexOf("--folder");
      const folder = at >= 0 && left[at + 1] ? left[at + 1]! : null;
      if (at >= 0) left = left.filter((_, i) => i !== at && i !== at + 1);
      if (left.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: left[0]!, command }));
      await serve({ home, chat, person, message, folder, kept, worker, harvest });
      return 0;
    }
    case "core": {
      // The gate to Core's server, which the Hub names in a worker's or a chat's MCP list: the worker, or the chat and
      // the folder of the engine it serves, whose turn alone it reads; then Core's own command (WK34 AM08 X43).
      const at = rest.indexOf("--");
      const flags = at < 0 ? rest : rest.slice(0, at);
      const harvest = flags.length === 1 && flags[0] === "--harvest";
      const folder = flags.length === 4 && flags[0] === "--chat" && flags[2] === "--folder" && flags[3] ? flags[3] : undefined;
      if ((!harvest && ((flags.length !== 2 && folder === undefined) || (flags[0] !== "--worker" && flags[0] !== "--chat") || !/^\d+$/.test(flags[1]!))) || at < 0 || at === rest.length - 1) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: flags[0] ?? command, command }));
      const of = harvest ? { harvest: true as const } : flags[0] === "--worker" ? { worker: Number(flags[1]) } : { chat: Number(flags[1]), ...(folder === undefined ? {} : { folder }) };
      process.exit(await gateCore({ home, ...of }, rest.slice(at + 1)));
    }
    case "tool": {
      // The proxy for one person's tool, which the Hub names in a chat's MCP list: the tool's name, its person, the chat
      // it serves and its engine's folder, whose turn it reads from the store on each call (LG29 LG42 X43).
      let left = rest;
      const take = (flag: string, digits = true): string | null => {
        const at = left.indexOf(flag);
        const v = left[at + 1];
        if (at < 0 || v === undefined || (digits ? !/^\d+$/.test(v) : !/^[A-Za-z0-9_-]+$/.test(v))) return null;
        left = left.filter((_, i) => i !== at && i !== at + 1);
        return v;
      };
      const name = take("--name", false);
      const person = take("--person");
      const chat = take("--chat");
      const worker = take("--worker");
      // A folder is a path, never a plain word.
      const at = left.indexOf("--folder");
      const folder = at >= 0 && left[at + 1] ? left[at + 1]! : null;
      if (at >= 0) left = left.filter((_, i) => i !== at && i !== at + 1);
      if (left.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: left[0]!, command }));
      if (name === null || person === null) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: "--name", command }));
      await serveProxy({ home, tool: name, person: Number(person), chat: chat === null ? null : Number(chat), folder, ...(worker === null ? {} : { worker: Number(worker) }) });
      return 0;
    }
    case "chats": {
      if (rest.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[0]!, command }));
      // A retired added machine ends what it holds before anything that needs the database, whose login is gone (SE16).
      if (await retiredAtStart(home, programs, systemClock)) { show("out", line("chatsRetired")); return 0; }
      await refuseListeners(home, machine, await s.tailscale.address());
      // An existing main machine's store is brought up to this Hub before anything serves (decision 1).
      await upgradeStore(home, machine);
      const sql = connect(home, machineLogin(machine), undefined, 4);
      const apps = await openApps(home, sql);
      // Each turn's own folder lies outside the Hub's home.
      const work = join(tmpdir(), "imprnt-hub-turns");
      const chats = startChats({ home, sql, clock: systemClock, machine, log, apps, parts: partsOf(home), turn: { home, programs, sql, clock: systemClock, hub, work, machine, models: openRouterModels }, probe: s.probe });
      // Beside the chats, this machine's own runtime: its settings copy and its updates (IH12 IH29).
      const runtime = startMachine({ home, sql, clock: systemClock, machine, log, services: s.services(home), tailscale: s.tailscale, programs, runner: s.runner, apps,
        turn: { home, programs, sql, clock: systemClock, hub, work, machine, models: openRouterModels } });
      // And the repairs that act through the chats' own adapters, and Fix with an agent (SR07 SR34 SR21).
      const repairs = startChatRepairs({ home, sql, clock: systemClock, machine, log, services: s.services(home), programs, reconnect: (p) => chats.reconnect(p), keepCards: (c) => chats.keepCards(c),
        turn: { home, programs, sql, clock: systemClock, hub, work, machine, models: openRouterModels } });
      show("out", line("chatsRunning", { apps: Object.keys(apps).join(", ") || line("settingsNone") }));
      // Stopped by its service: the turns running end with their engines, and nothing is left behind.
      await new Promise<void>((resolve) => { process.once("SIGTERM", resolve); process.once("SIGINT", resolve); });
      await repairs.stop();
      await runtime.stop();
      await chats.stop();
      await sql.close();
      return 0;
    }
    case "repair": {
      // This machine's self-repair, a program of its own: it starts the database and the chats, and makes a missing
      // database, before anything asks the database (SR04 SR08).
      if (rest.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[0]!, command }));
      const store = storeWhenUp(home, machine);
      const work = join(tmpdir(), "imprnt-hub-turns");
      const sup = startSupervisor({ home, db: store.db, clock: systemClock, machine, log, services: s.services(home), tailscale: s.tailscale, programs, runner: s.runner,
        turn: { home, programs, clock: systemClock, hub, work, machine, models: openRouterModels } });
      await new Promise<void>((resolve) => { process.once("SIGTERM", resolve); process.once("SIGINT", resolve); });
      await sup.stop();
      await store.close();
      return 0;
    }
    case "update": {
      // The update program the chats asked the services for: it outlives the programs it restarts (IH17 IH29).
      if (rest.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[0]!, command }));
      const sql = connect(home, machineLogin(machine), undefined, 1);
      try { await runUpdate({ home, sql, machine, clock: systemClock, log, runner: s.runner, services: s.services(home), version: hubVersion }); } finally { await sql.close(); }
      return 0;
    }
    case "quiet": {
      // For a restart by hand. The pause ends by itself, so a deploy that never comes leaves nothing held (IH29).
      if (rest.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[0]!, command }));
      const sql = connect(home, machineLogin(machine), undefined, 1);
      try {
        const left = await s.services(home).running("chats")
          ? await quiet(sql, machine, systemClock, (jobs) => show("out", line("quietWaiting", { jobs: jobs.join(", ") }))) : [];
        await holdStarts(sql, machine, systemClock.now(), left.length ? 0 : DEPLOY_MS);
        if (left.length) { show("err", line("quietGaveUp", { minutes: QUIET_MOST_MS / 60_000, jobs: left.join(", ") })); return 1; }
        show("out", line("quietDone", { minutes: DEPLOY_MS / 60_000 }));
        return 0;
      } finally { await sql.close(); }
    }
    case "restore": {
      // A whole machine back from the backup, with the recovery file alone (BK16), before anything of the Hub starts:
      // the main machine by default, an added one by its name; recovery preserves the household identity.
      const flag = (name: string) => { const at = rest.indexOf(name); return at >= 0 ? rest[at + 1] : undefined; };
      const file = flag("--recovery");
      const named = flag("--machine");
      if (!file || rest.length !== (named ? 4 : 2)) throw new HubError("BAD_ARGUMENTS", line("restoreUsage"));
      let text: string;
      try { text = readFileSync(resolve(file), "utf8"); } catch { show("err", line("restoreNoFile", { file })); return 2; }
      const rec = parseRecovery(text);
      if (!rec) { show("err", line("restoreBadFile", { file })); return 2; }
      const target = named ?? rec.copy?.machine ?? rec.main ?? machine;
      const r = await restoreWhole({ home, programs, machine: target, clock: systemClock, recovery: text, services: s.services(home), address: (await s.tailscale.address()) ?? "127.0.0.1" });
      if (!r.ok) { show("err", line("restoreFailed", { step: r.step, reason: r.reason })); return 2; }
      show("out", line("restoreDone", { time: r.at.toISOString() }));
      // Every machine's login comes back as it was; a restored added machine has a new one of its own (SR25 SR33).
      show("out", target === rec.main ? line("repairRestoreDone") : line("repairRestoreMachine", { machine: target }));
      return 0;
    }
    case "board": {
      if (rest.length) throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: rest[0]!, command }));
      await upgradeStore(home, machine).catch(() => { /* the Board serves without its store, and says so */ });
      const board = await startBoard({ home, tailscale: s.tailscale, clock: systemClock, machine, log, programs, runner: s.runner });
      // Service termination must reach the Board's probes before this process exits.
      const ended = new Promise<number>((resolve) => {
        process.once("SIGINT", () => resolve(130));
        process.once("SIGTERM", () => resolve(143));
      });
      show("out", line("boardListening", { addresses: board.addresses.join(", "), port: board.port }));
      const code = await ended;
      await board.stop();
      return code;
    }
  }
  return 0;
}

if (import.meta.main) {
  run(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    if (e instanceof HubError) { show("err", line("failed", { reason: e.line, code: e.code })); process.exit(2); }
    throw e;
  });
}

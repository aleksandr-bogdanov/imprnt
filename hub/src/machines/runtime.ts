import { runCheck } from "../check.ts";
import { asJob } from "../chat/jobs.ts";
import { line } from "../text/catalog.ts";
import { inspectEngines, runEngineInstalls } from "../engines/install.ts";
import { readSettings } from "../settings/settings.ts";
import { checkRelease, registry, type Registry } from "./releases.ts";
import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import type { Home } from "../home.ts";
import type { Log } from "../log.ts";
import type { Services } from "../services.ts";
import type { Tailscale } from "../tailscale.ts";
import { joinedTo } from "./joined.ts";
import { hubVersion } from "./machines.ts";
import { fetchSettings, publishSettings } from "./settings-copy.ts";
import { fetchSkills, publishSkills } from "../instructions/skills-copy.ts";
import type { TurnDeps } from "../engines/driver.ts";
import type { Machine } from "../prerequisites.ts";
import type { Runner } from "../runner.ts";
import { startSync } from "../sync/loop.ts";
import { fetchHanded } from "../secrets/handover.ts";
import { startBackup } from "../backup/loop.ts";
import { hostPrograms } from "../bun-run.ts";
import type { ChatApp, Platform } from "../chat/app.ts";

// Each machine's own runtime, beside its chats: every tick the main machine records its settings version in the store
// and an added machine fetches a newer one (IH12 IH21); every machine reports its Hub version and starts its update
// program when an update is asked of it (IH29).

/**
 * Which parts of the chats run here: the main machine reads the chat apps and posts, and runs its own chats' turns;
 * an added machine runs only its own chats' turns, and nothing takes the main machine's part over (IH10 IH11).
 */
export function partsOf(home: Home): { read: boolean; post: boolean; turns: boolean } {
  return joinedTo(home) ? { read: false, post: false, turns: true } : { read: true, post: true, turns: true };
}

export interface MachineDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  machine: string;
  log: Log;
  services: Services;
  tailscale: Tailscale;
  version?: () => string;
  registry?: Registry;
  /** Where this machine's programs are, git's among them, for its vault sync (SY02); the process's own when none. */
  programs?: Machine;
  /** The engine driver's deps, for the agent that merges two versions of a note (SY24). */
  turn?: TurnDeps;
  /** What runs git-annex for the vaults' files (SY21). */
  runner?: Runner;
  /** The chat apps, through whose adapters the backup's lines reach General as every Hub line does (MS23 BK23). */
  apps?: Partial<Record<Platform, ChatApp>>;
}

export interface MachineRuntime {
  idle(): Promise<void>;
  stop(): Promise<void>;
}

export function startMachine(d: MachineDeps): MachineRuntime {
  // The version this machine runs: its package file as this runtime started on it, not one installed since (BD50).
  const version = (d.version ?? hubVersion)();
  let running: Promise<void> | null = null;
  let stopped = false;
  const installStop = new AbortController();
  let engineSettings = "";
  let enginesCheckedAt = 0;
  let engineWork: Promise<void> | null = null;
  // The release check has its own stopper: its job may be cancelled without ending engine work.
  let releaseStop = new AbortController();
  const releases = d.registry ?? registry();
  /** The added machine's fetch of what the Board handed it, while one runs (decision 2). */
  let handing: Promise<unknown> | null = null;
  const programs = d.programs ?? hostPrograms(process.env);
  const tick = async () => {
    const main = joinedTo(d.home) === null;
    if (main) {
      if (stopped) return;
      releaseStop = new AbortController();
      await checkRelease({ ...d, registry: releases, stop: releaseStop });
      await publishSettings(d.sql, d.home, d.machine, d.clock.now());
      // Each person's skills folder, which every machine holds a copy of (PL25).
      await publishSkills(d.sql, d.home);
      // Its Tailscale address, by which an added machine judges where the database listens (IH20).
      const address = await d.tailscale.address();
      if (address !== null) await d.sql`update machines set address = ${address} where machine = ${d.machine} and address is distinct from ${address}`;
    }
    else {
      // What the Board set or removed for this machine: it needs no database, so a retired machine still hears (SE16).
      // It runs beside the tick, one fetch at a time, so a main machine that answers slowly holds up nothing else here.
      // A retire it could not finish says why, and is tried again at the next tick with the key it kept (SE16 X05).
      handing ??= fetchHanded(d.home, programs, d.clock).then((r) => { if (typeof r === "object") d.log.write("error", "logStepFailed", { reason: r.unfinished }); })
        .catch(() => {}).finally(() => { handing = null; });
      await fetchSettings(d.sql, d.home, d.machine);
      await fetchSkills(d.sql, d.home);
    }
    // Probes and downloads run beside distribution and update dispatch, one batch at a time.
    if (!installStop.signal.aborted) engineWork ??= (async () => {
      const settings = readSettings(d.home.settings);
      const check = settings.version !== engineSettings || d.clock.now().getTime() - enginesCheckedAt >= settings.settings.checkEvery * 60_000;
      if (!check && !(d.runner && (await d.sql`select 1 from engine_programs where machine = ${d.machine} and installing = 'asked'`).length)) return;
      const stop = new AbortController();
      const signal = AbortSignal.any([installStop.signal, stop.signal]);
      await asJob(d.sql, { chat: null, kind: "engine-check", label: line("checkingNow"), machine: d.machine, at: d.clock.now() }, stop, async () => {
        if (check) {
          await inspectEngines({ ...d, programs, signal });
          if (!signal.aborted) {
            engineSettings = settings.version;
            enginesCheckedAt = d.clock.now().getTime();
          }
        }
        if (d.runner && !signal.aborted && await runEngineInstalls({ ...d, programs, runner: d.runner, platform: process.platform }, signal)) await runCheck({ ...d, programs, signal });
      }, () => d.clock.now());
    })().catch((e) => { d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { engineWork = null; });
    await d.sql`update machines set version = ${version} where machine = ${d.machine} and version is distinct from ${version}`;
    // An update asked of this machine runs as its own program, which these chats only ask for (IH17 IH29).
    // One that holds the machine's lock works already, or waits for running agents, and needs no second one beside it.
    if (d.services.starts && (await d.sql`select 1 from updates where machine = ${d.machine} and state in ('asked', 'running')`).length
      && (await d.sql`select pg_try_advisory_xact_lock(hashtext(${`update:${d.machine}`})) as free`)[0].free) await d.services.startUpdate();
  };
  const stopTick = d.clock.every(1000, () => {
    if (running || stopped) return;
    running = tick().catch((e) => { d.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { running = null; });
  });
  // Every machine that runs chats syncs its vault copies by itself, beside the rest: no person adds it (SY02).
  const sync = startSync({
    home: d.home, sql: d.sql, clock: d.clock, machine: d.machine, log: d.log,
    programs,
    ...(d.turn ? { turn: d.turn } : {}), ...(d.runner ? { runner: d.runner } : {}),
  });
  // Every machine makes its own backup copies when the main machine asks, and the main machine leads (BK05).
  const backup = startBackup({
    home: d.home, sql: d.sql, clock: d.clock, machine: d.machine, log: d.log,
    programs: d.programs ?? hostPrograms(process.env), ...(d.runner ? { runner: d.runner } : {}), ...(d.apps ? { apps: d.apps } : {}),
  });
  return {
    idle: async () => { await running; await engineWork; await sync.idle(); await backup.idle(); },
    async stop() { stopped = true; installStop.abort(); releaseStop.abort(); stopTick(); await running; await engineWork; await handing; await sync.stop(); await backup.stop(); },
  };
}

import { machineShown } from "../sync/copies.ts";
import type { SQL } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import type { Machine } from "../prerequisites.ts";
import type { Finding } from "../store/store.ts";
import { engineProgram } from "./installed.ts";
import type { Home } from "../home.ts";
import { runProgram, type ProgramOwner } from "../runner.ts";
import { DRIVERS } from "./engines.ts";
import { ENGINE_NAMES, ENGINES, type Engine, type Preset } from "./presets.ts";

// The engine programs on this machine that the presets use, which the check looks at every time (IH16 EN21): each is
// found on the machine's PATH and asked its version. A missing one is a warning that says what to install; one older
// than the Hub was tried on is a warning that says to update it; a version the Hub was not tried on is one Board line,
// once, and chats keep running on it.

/**
 * The versions the Hub was tried on, per engine: the oldest is the oldest the Hub runs. They are the versions whose
 * launch the drivers speak (their saved help in `help/`); an older engine may lack a flag a driver passes (OpenCode
 * 1.18.34 has no `--standalone`), so it is old.
 */
export const TRIED: Record<Engine, readonly string[]> = {
  "claude-code": ["2.1.332"],
  codex: ["0.163.0"],
  opencode: ["2.1.4"],
};

const parts = (v: string) => v.split(".").map(Number);
/** Compares two dotted versions: below zero when `a` is older. */
export function compareVersions(a: string, b: string): number {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

export const oldestTried = (e: Engine) => [...TRIED[e]].sort(compareVersions)[0]!;

/**
 * The engine's version, from its own `--version`, with its home pointed into an empty folder that is removed after, so
 * no person's engine settings are read. Null when the program is not on this machine; "unread" when it did not say a
 * version (it failed to start, exited with an error, took longer than its deadline on the Hub's clock, or said none).
 */
export async function engineVersion(programs: Machine, clock: Clock, engine: Engine, home?: Home, signal?: AbortSignal): Promise<string | null | "unread"> {
  const program = engineProgram(home, programs, engine);
  if (!program) return null;
  return versionOfProgram(program, programs, clock, engine, signal);
}

/** A newly installed regular executable is checked before it becomes the Hub's selected copy. */
export async function versionOfProgram(program: string, programs: Machine, clock: Clock, engine: Engine, signal?: AbortSignal, owner?: ProgramOwner): Promise<string | "unread"> {
  const driver = DRIVERS[engine];
  const dir = mkdtempSync(join(tmpdir(), "imprnt-hub-version-"));
  try {
    const result = await runProgram([program, "--version"], {
      cwd: dir, signal, owner,
      env: { PATH: programs.path, HOME: dir, TMPDIR: dir, ...driver.versionEnv(dir) }, clock, withinMs: 15_000,
    });
    return result?.code === 0 ? result.out.match(/\d+(?:\.\d+)+/)?.[0] ?? "unread" : "unread";
  } catch {
    return "unread";
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export interface EngineLook {
  findings: Finding[];
  /** The versions the Hub was not tried on, each one Board line once (EN21). */
  versions: { engine: Engine; version: string }[];
  /** Every version read, tried or not (EN25). */
  read: { engine: Engine; version: string }[];
  /** The engines whose version could not be read: their warnings stay as they were. */
  unread: Engine[];
}

/**
 * What the check finds about each engine program a preset uses (IH16): an engine no preset uses is not looked at and
 * raises nothing.
 */
export async function lookAtEngines(programs: Machine, clock: Clock, machine: string, presets: readonly Preset[], home?: Home, signal?: AbortSignal): Promise<EngineLook> {
  const out: EngineLook = { findings: [], versions: [], read: [], unread: [] };
  for (const engine of ENGINES.filter((e) => presets.some((p) => p.engine === e))) {
    const program = { key: ENGINE_NAMES[engine] } as const;
    const version = await engineVersion(programs, clock, engine, home, signal);
    if (version === null) {
      out.findings.push({ kind: "engine-missing", subject: engine, what: { key: "engineMissingWhat", slots: { program, machine } }, todo: { key: "engineMissingTodo", slots: { program, machine } }, facts: [] });
      continue;
    }
    if (version === "unread") {
      out.unread.push(engine);
      out.findings.push({ kind: "engine-unread", subject: engine, what: { key: "engineUnreadWhat", slots: { program, machine } }, todo: { key: "engineUnreadTodo", slots: { program, machine } }, facts: [] });
      continue;
    }
    out.read.push({ engine, version });
    const oldest = oldestTried(engine);
    if (compareVersions(version, oldest) < 0) {
      out.findings.push({ kind: "engine-old", subject: engine, what: { key: "engineOldWhat", slots: { program, version, machine, oldest } }, todo: { key: "engineOldTodo", slots: { program, machine } }, facts: [] });
    } else if (!TRIED[engine].includes(version)) out.versions.push({ engine, version });
  }
  return out;
}

/**
 * One Board line for each engine version this machine runs that the Hub was not tried on, the first time a check sees
 * it; never again for the same version on the same machine, and never a line in a chat (EN21).
 */
export async function noteNewVersions(sql: SQL, machine: string, versions: EngineLook["versions"], at: Date): Promise<void> {
  for (const { engine, version } of versions) {
    await sql.begin(async (tx) => {
      const made = await tx`insert into engine_versions (machine, engine, version) values (${machine}, ${engine}, ${version}) on conflict do nothing returning version`;
      if (made.length) {
        await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "engineNewVersion", slots: { machine: await machineShown(tx, machine), program: { key: ENGINE_NAMES[engine] }, version } }})`;
      }
    });
  }
}

/**
 * The version of each engine this check read on this machine: the effort lists and refusals its runs and saves read
 * are that version's, so a newer one judges each effort again on its next run (EN25 EN21). An unread version keeps
 * the one read before.
 */
export async function noteEngineVersions(sql: SQL, machine: string, read: EngineLook["read"]): Promise<void> {
  for (const { engine, version } of read) await sql`update engine_programs set version = ${version} where machine = ${machine} and engine = ${engine}`;
}

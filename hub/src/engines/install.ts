import { bootId } from "../machine.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import type { Finding } from "../store/store.ts";
import type { SQL } from "bun";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { linkFree, writeInHome, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import type { Runner, ProgramOwner } from "../runner.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import { asJob } from "../chat/jobs.ts";
import { ENGINE_NAMES, ENGINES, type Engine } from "./presets.ts";
import { compareVersions, versionOfProgram, lookAtEngines, oldestTried, type EngineLook } from "./programs.ts";
import { programFolder, programRecord } from "./installed.ts";

/** Native installers documented for both macOS and Linux; no package manager or administrator account.
 * Claude: https://code.claude.com/docs/en/setup#install-a-specific-version
 * Codex: https://learn.chatgpt.com/docs/codex/cli and /docs/config-file/environment-variables
 * OpenCode: https://opencode.ai/docs/ and https://opencode.ai/v2/install (--version, --no-modify-path).
 * Codex's documented standalone installer selects its current release; its result must meet the Hub's minimum.
 */
export const INSTALLER: Record<Engine, { url: string; shell: string; args: string[]; bin: string }> = {
  "claude-code": { url: "https://claude.ai/install.sh", shell: "bash", args: [oldestTried("claude-code")], bin: ".local/bin/claude" },
  codex: { url: "https://chatgpt.com/codex/install.sh", shell: "sh", args: [], bin: ".local/bin/codex" },
  opencode: { url: "https://opencode.ai/v2/install", shell: "bash", args: ["--version", oldestTried("opencode"), "--no-modify-path"], bin: ".opencode/bin/opencode" },
};

export interface EngineInstallDeps {
  home: Home; programs: Machine; clock: Clock; machine: string; runner: Runner; platform: NodeJS.Platform;
}

/** Only called after a yes. A fresh private HOME isolates installer configuration and keeps existing copies intact. */
export async function installEngine(d: EngineInstallDeps, engine: Engine, signal?: AbortSignal, owner?: ProgramOwner): Promise<boolean> {
  if (d.platform !== "darwin" && d.platform !== "linux") return false;
  if (signal?.aborted) return false;
  if (!owner) {
    const sql = connect(d.home, machineLogin(d.machine));
    const stop = new AbortController();
    const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    try {
      const result = await asJob(sql, { chat: null, kind: "engine-install", label: line("engineInstallJob", { program: line(ENGINE_NAMES[engine]) }), machine: d.machine, at: d.clock.now(), launchOwner: { marker: randomUUID(), boot: await bootId() } }, stop,
        async (_, job) => {
          // The CLI is a different process from chats: retain ownership between commands and read its shared Stop.
          let reading: Promise<void> | null = null;
          const watch = d.clock.every(250, () => {
            reading ??= (async () => {
              const [row] = await sql`select stop_asked, stopped_at from jobs where id = ${job}`;
              if (!row || row.stop_asked || row.stopped_at) stop.abort();
            })().catch(() => { stop.abort(); }).finally(() => { reading = null; });
          });
          try { return await installEngine(d, engine, both, { sql, job }); }
          finally { watch(); await reading; }
        }, () => d.clock.now());
      return result?.done ?? false;
    } catch { return false; } finally { await sql.close(); }
  }
  const folder = programFolder(d.home);
  let dir: string | null = null;
  const stop = new AbortController();
  const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const deadline = d.clock.every(10 * 60_000, () => stop.abort());
  let kept = false;
  try {
    if (linkFree(d.home.root, folder) === "refused" || linkFree(d.home.root, programRecord(d.home, engine), "file") === "refused") return false;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    dir = mkdtempSync(join(folder, `${engine}-`));
    const spec = INSTALLER[engine];
    const script = join(dir, "install.sh");
    writeInHome(d.home, script, "", { fresh: true, mode: 0o600 });
    const installerBin = join(dir, "installer-bin");
    if (engine === "opencode") {
      // OpenCode's installer probes the PATH copy before replacing it, accepting a failed version read.
      // Mask that copy for this installer only: an unreadable program may itself be why we are installing.
      if (linkFree(d.home.root, installerBin) === "refused") return false;
      mkdirSync(installerBin, { mode: 0o700 });
      writeInHome(d.home, join(installerBin, "opencode"), "#!/bin/sh\nexit 127\n", { fresh: true, mode: 0o700 });
      // The mask makes the vendor's `command -v` succeed, so its following `which` must work on minimal Linux too.
      writeInHome(d.home, join(installerBin, "which"), '#!/bin/sh\ncommand -v "$@"\n', { fresh: true, mode: 0o700 });
    }
    const env = { PATH: engine === "opencode" ? `${installerBin}:${d.programs.path}` : d.programs.path, HOME: dir, TMPDIR: dir, LANG: "C.UTF-8", CODEX_NON_INTERACTIVE: "1", DISABLE_AUTOUPDATER: "1" };
    const opts = { cwd: dir, env, signal: both, owner, stdin: "ignore" as const, stdout: "ignore" as const, errors: (_: string) => {} };
    if (await d.runner.run(["curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https", spec.url, "-o", script], opts) !== 0) return false;
    if (both.aborted || linkFree(d.home.root, script, "file") !== "ok") return false;
    if (await d.runner.run([spec.shell, script, ...spec.args], opts) !== 0 || both.aborted) return false;
    if (engine === "opencode" && linkFree(d.home.root, installerBin) === "ok") rmSync(installerBin, { recursive: true });
    // Native installers may make a launcher link. Resolve it only inside this fresh private installation, then
    // retain the regular executable's path. The Hub never reads or starts a linked leaf in its home.
    const binary = realpathSync(join(dir, spec.bin));
    if (linkFree(dir, binary, "file") !== "ok") return false;
    const version = await versionOfProgram(binary, d.programs, d.clock, engine, both, owner);
    if (!version || version === "unread" || compareVersions(version, oldestTried(engine)) < 0 || both.aborted) return false;
    writeInHome(d.home, programRecord(d.home, engine), JSON.stringify(binary), { mode: 0o600, fresh: linkFree(d.home.root, programRecord(d.home, engine), "file") === "absent" });
    kept = true;
    return true;
  } catch { return false; } finally {
    deadline();
    if (!kept && dir && linkFree(d.home.root, dir) === "ok") rmSync(dir, { recursive: true, force: true });
  }
}

/** The install's final check offers each used engine once; no answer, or no, leaves its warning in place. */
export async function offerEngines(d: EngineInstallDeps & { signal?: AbortSignal; ask(q: Line): Promise<string | null>; say(...lines: Line[]): void }, findings: readonly Finding[]): Promise<boolean> {
  let changed = false;
  for (const f of findings.filter(f => f.kind.startsWith("engine-"))) {
    if (d.signal?.aborted) break;
    const engine = f.subject as Engine;
    const slots = { program: line(ENGINE_NAMES[engine]), machine: d.machine, version: oldestTried(engine) };
    d.say(said(f.what));
    const answer = (await d.ask(line("engineInstallAsk", slots)))?.trim().toLowerCase();
    if (d.signal?.aborted) break;
    if (answer !== "yes" && answer !== "y") { d.say(line("engineInstallDeclined", slots)); continue; }
    const installed = await installEngine(d, engine, d.signal);
    changed ||= installed;
    d.say(line(installed ? "engineInstallDone" : "engineInstallFailed", slots));
  }
  return changed;
}

export interface EngineState { machine: string; engine: Engine; problem: string | null; installing: string | null }

/** Claim before observing, so a newer check (including after an install) supersedes a pending probe. */
export async function beginEngineInspection(sql: SQL, home: Home, machine: string): Promise<string> {
  const token = randomUUID();
  const engines = [...new Set(readSettings(home.settings).agents.presets.map(p => p.engine))];
  await sql`insert into engine_programs (machine, engine, observation)
    select ${machine}, unnest(${sql.array(engines, "text")}), ${token}
    on conflict (machine, engine) do update set observation = excluded.observation`;
  return token;
}

/** Each machine publishes only what it has observed, leaving a person's pending yes intact. */
export async function inspectEngines(d: Pick<EngineInstallDeps, "home" | "programs" | "clock" | "machine"> & { sql: SQL; signal?: AbortSignal }, seen?: { look: EngineLook; token: string }): Promise<void> {
  await settleInstalls(d.sql, d.machine);
  const presets = readSettings(d.home.settings).agents.presets;
  const token = seen?.token ?? await beginEngineInspection(d.sql, d.home, d.machine);
  const look = seen?.look ?? await lookAtEngines(d.programs, d.clock, d.machine, presets, d.home, d.signal);
  if (d.signal?.aborted) return;
  for (const engine of ENGINES.filter(e => presets.some(p => p.engine === e))) {
    const problem = look.findings.find(f => f.subject === engine)?.kind ?? null;
    await d.sql`update engine_programs set problem = ${problem}
      where machine = ${d.machine} and engine = ${engine} and observation = ${token}`;
  }
}

/** Completed or recovered jobs cannot leave a permanent installing mark or block another yes. */
async function settleInstalls(sql: SQL, machine: string): Promise<void> {
  await sql`update engine_programs e set installing = 'failed' where machine = ${machine} and installing = 'running'
    and not exists (select 1 from jobs j where j.id = e.install_job and j.stopped_at is null)`;
}

/** A Board yes targets one joined machine and an engine still used by a preset, never a posted program or command. */
export async function askEngineInstall(sql: SQL, home: Home, machine: string, engine: string): Promise<boolean> {
  await settleInstalls(sql, machine);
  if (!readSettings(home.settings).agents.presets.some(p => p.engine === engine)) return false;
  const rows = await sql`update engine_programs set installing = 'asked' where machine = ${machine} and engine = ${engine}
    and problem is not null and (installing is null or installing in ('done', 'failed'))
    and exists (select 1 from machines m where m.machine = ${machine} and m.state = 'joined' and not m.closed) returning engine`;
  return rows.length > 0;
}

/** The owning machine runs approved installs through job admission; its stop ends and reaps the installer. */
export async function runEngineInstalls(d: EngineInstallDeps & { sql: SQL }, signal?: AbortSignal): Promise<boolean> {
  await settleInstalls(d.sql, d.machine);
  let ran = false;
  const pending = await d.sql`select engine from engine_programs where machine = ${d.machine} and installing = 'asked'` as { engine: Engine }[];
  for (const { engine } of pending) {
    if (signal?.aborted) break;
    if (!ENGINES.includes(engine)) continue;
    const stop = new AbortController();
    const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    await asJob(d.sql, { chat: null, kind: "engine-install", label: line("engineInstallJob", { program: line(ENGINE_NAMES[engine]) }), machine: d.machine, at: d.clock.now() }, stop, async (_, job) => {
      const taken = await d.sql`update engine_programs set installing = 'running', install_job = ${job} where machine = ${d.machine} and engine = ${engine} and installing = 'asked' returning engine`;
      if (!taken.length) return;
      ran = true;
      const used = readSettings(d.home.settings).agents.presets.some(p => p.engine === engine);
      const ok = used && await installEngine(d, engine, both, { sql: d.sql, job });
      await inspectEngines({ ...d, signal: both });
      await d.sql`update engine_programs set installing = ${ok ? "done" : "failed"} where machine = ${d.machine} and engine = ${engine} and installing = 'running' and install_job = ${job}`;
    }, () => d.clock.now());
  }
  return ran;
}

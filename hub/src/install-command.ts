import { closeSync, openSync } from "node:fs";
import type { Machine } from "./prerequisites.ts";
import { connect } from "./store/postgres.ts";
import { machineLogin, type Home } from "./home.ts";
import { settleWarnings } from "./store/store.ts";
import type { Clock } from "./clock.ts";
import type { Runner } from "./runner.ts";
import { line, type Line } from "./text/catalog.ts";

/** A manual command must preserve arguments containing spaces, including PostgreSQL's sed expression. */
export const shown = (command: string[]) => command.map((arg) => /^[\w./=-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
/** A command that may ask for the administrator password, which only the person's terminal can give. */
export const needsTerminal = (command: string[]) => command[0] === "sudo";

function hasTerminal(): boolean {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) return false;
  try { closeSync(openSync("/dev/tty", "r+")); return true; } catch { return false; }
}

/** Where an install command runs: its stop, and whether a terminal can take sudo's password, this process's own unless handed. */
export interface CommandAt { signal?: AbortSignal; terminal?: () => boolean }

/** Whether the person's terminal is there to take sudo's password prompt. */
export const terminalOf = (at: CommandAt): boolean => (at.terminal ?? hasTerminal)();

/** Refuse before asking or starting anything: updates and the Board cannot collect an administrator password. */
export function installCommandRefusal(command: string[], terminal: boolean): Line | null {
  return installCommandsRefusal([command], terminal);
}

/** Give the whole prerequisite sequence: running only PostgreSQL's first package cannot finish its setup. */
export function installCommandsRefusal(commands: string[][], terminal: boolean): Line | null {
  return commands.some(needsTerminal) && !terminal
    ? line("installNeedsTerminal", { command: commands.map(shown).join(" && ") }) : null;
}

/**
 * Password prompts belong to the person's terminal; other installs retain their cancellable process group. A failure
 * of an optional part's command names the part it leaves unset, as the install goes on past it (IH24).
 */
export async function runInstallCommand(runner: Runner, command: string[], programs: Machine, at: CommandAt = {}, part?: string): Promise<Line | null> {
  const signal = at.signal;
  const failed = () => part ? line("installPartRunFailed", { command: shown(command), part }) : line("installRunFailed", { command: shown(command) });
  if (signal?.aborted) return failed();
  const refusal = installCommandRefusal(command, terminalOf(at));
  if (refusal) return refusal;
  const env = { PATH: programs.path, HOME: programs.home, LANG: "C.UTF-8" };
  try {
    const code = await runner.run(command, needsTerminal(command) ? { env, interactive: true, signal } : { env, signal });
    if (code === 0) return null;
  } catch { /* Missing programs and failed starts are reported with the command too. */ }
  return failed();
}

/** Refresh output has no terminal reader. Keep its actionable refusal on Status until that stage succeeds. */
export async function recordManualInstall(d: { home: Home; machine: string; clock: Clock }, subject: string, commands: string[][] | null): Promise<void> {
  let sql: ReturnType<typeof connect> | undefined;
  try {
    sql = connect(d.home, machineLogin(d.machine));
    await settleWarnings(sql, d.machine, ["install-manual"], commands ? [{ kind: "install-manual", subject,
      what: { key: "installNeedsTerminal", slots: { command: commands.map(shown).join(" && ") } },
      todo: { key: "repairNoTodo" }, facts: [] }] : [], d.clock.now(), subject);
  } catch { /* A first install can have no database yet; its terminal still shows the refusal. */ }
  finally { await sql?.close({ timeout: 0 }); }
}

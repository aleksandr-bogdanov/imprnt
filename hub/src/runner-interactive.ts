import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { endGroup, groupGone, reapTree, TURN_MARKER } from "./engines/process-tree.ts";
import { spawnProcess } from "./engines/processes.ts";
import { foreground, terminal } from "./runner-terminal.ts";
import { serviceBun } from "./service-bun.ts";
import { bunScript } from "./bun-run.ts";

export interface InteractiveOptions {
  cwd?: string;
  env: Record<string, string>;
  signal?: AbortSignal;
}

/** Give the command its own foreground group and restore the terminal only after all children end. */
export async function runInteractive(command: string[], opts: InteractiveOptions): Promise<number> {
  if (opts.signal?.aborted) return -1;
  const program = Bun.which(command[0]!, { PATH: opts.env.PATH ?? "" });
  if (!program) return 127;
  let fd: number;
  try { fd = openSync("/dev/tty", "r+"); } catch { return await withoutTerminal([program, ...command.slice(1)], opts); }
  const caller = terminal.tcgetpgrp(fd);
  const resume = process.stdin.readableFlowing === true;
  process.stdin.pause();
  const marker = crypto.randomUUID();
  let grouped = false;
  let child: ReturnType<typeof Bun.spawn> | undefined;
  const abort = () => { if (child) { if (grouped) endGroup(child.pid); else child.kill("SIGKILL"); } };
  try {
    // The stable Bun, as every child the Hub starts, sealed from the folder's Bun configuration and environment file.
    child = Bun.spawn(bunScript(serviceBun(opts.env.PATH ?? ""), join(import.meta.dir, "runner-terminal.ts")), {
      cwd: opts.cwd, env: { ...opts.env, [TURN_MARKER]: marker },
      stdin: "inherit", stdout: "inherit", stderr: "inherit", detached: false,
      ipc(message, process) {
        if (message !== "ready") return;
        grouped = true;
        if (opts.signal?.aborted || !foreground(fd, process.pid)) { endGroup(process.pid); return; }
        process.send({ command: [program, ...command.slice(1)], env: { ...opts.env, [TURN_MARKER]: marker } });
      },
    });
    opts.signal?.addEventListener("abort", abort, { once: true });
    if (opts.signal?.aborted) abort();
    await reapTree(child, marker);
    return opts.signal?.aborted ? -1 : await child.exited;
  } finally {
    opts.signal?.removeEventListener("abort", abort);
    if (child && grouped) { endGroup(child.pid); await groupGone(child.pid); }
    foreground(fd, caller);
    closeSync(fd);
    if (resume) process.stdin.resume();
  }
}

/**
 * With no controlling terminal (self-repair, an update, a launchd start) there is no prompt to hand over: the command
 * runs in a cancellable group of its own, so sudo says it needs a terminal and the caller reports that no password was accepted.
 */
async function withoutTerminal(command: string[], opts: InteractiveOptions): Promise<number> {
  const launched = spawnProcess(command, { cwd: opts.cwd, env: opts.env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }, { signal: opts.signal });
  try {
    const code = await launched.exited;
    return launched.stopped ? -1 : code;
  } finally {
    launched.stop();
    await launched.exited;
  }
}

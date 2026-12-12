import type { SQL } from "bun";
import type { Home } from "./home.ts";
import type { Clock } from "./clock.ts";
import { runInteractive, type InteractiveOptions } from "./runner-interactive.ts";
import { spawnEngine, spawnProcess } from "./engines/processes.ts";

// The seam the install runs other programs' install commands through (IH24), as services run the Hub's own programs:
// the real one runs a command with an argument array, its output to the person's screen; the fake records it.

export interface ProgramOwner { sql: SQL; job: number; boot?: () => Promise<string> }

export type RunOptions = {
  cwd?: string;
  env?: Record<string, string>;
} & ({
  /** Foreground terminal command; retains terminal input while cancellation ends its own group. */
  interactive: true;
  signal?: AbortSignal;
  errors?: never;
  stdin?: never;
  lease?: never;
  owner?: never;
} & InteractiveOptions | {
  interactive?: false;
  signal?: AbortSignal;
  /** Persist this job's process group before the launcher can execute it. */
  owner?: ProgramOwner;
  errors?: (text: string) => void;
  stdin?: "inherit" | "ignore";
  stdout?: "inherit" | "ignore";
  /** An update command keeps its own database lease until its entire process group has ended (IH29). */
  lease?: { home: Home; machine: string; owner: number };
});

export interface Runner {
  /**
   * Runs one command, in `cwd` when given; its exit code. `env`, when given, is its whole environment; `signal` ends
   * its whole process group at once; `errors`, when given, is handed what it writes on its error stream in place of the screen.
   * `interactive` keeps the caller's terminal and foreground process group for commands that prompt there.
   */
  run(command: string[], opts?: RunOptions): Promise<number>;
}

export const realRunner: Runner = {
  async run(command, opts) {
    if (opts?.interactive) return await runInteractive(command, opts);
    if (opts?.lease) return await (await import("./runner-worker.ts")).runLeased(command, opts);
    if (opts?.signal?.aborted) return -1;
    const errors = opts?.errors;
    const options = { stdin: opts?.stdin ?? "inherit", stdout: opts?.stdout ?? "inherit", stderr: errors ? "pipe" as const : "inherit" as const, ...(opts?.cwd ? { cwd: opts.cwd } : {}), env: opts?.env };
    const launched = opts?.owner
      ? await spawnEngine(opts.owner, { job: opts.owner.job }, command, options, { signal: opts.signal })
      : spawnProcess(command, options, { signal: opts?.signal });
    const { child } = launched;
    // Read as it comes, by the caller, which says what it means in its own words (X18).
    const read = errors && child.stderr instanceof ReadableStream ? (async () => {
      const text = new TextDecoder();
      for await (const chunk of child.stderr as ReadableStream<Uint8Array>) errors(text.decode(chunk, { stream: true }));
    })() : null;
    try {
      if ("registered" in launched) await launched.registered;
      const code = await launched.exited;
      // A child holding stderr open must not outlive the command or keep the runner waiting forever.
      await read;
      return code;
    } finally {
      launched.stop();
      await launched.exited;
      if ("forgotten" in launched) await launched.forgotten;
    }
  },
};

/** sudo's own words when it needs a password it may not ask for (sudo(8), -n, --non-interactive): `sudo: a password is required`. */
export const PASSWORD_REQUIRED = /^sudo: a password is required\s*$/m;

/**
 * An install command a person pressed for, run through `runner` from the machine's own programs in an environment built
 * from nothing, and how it ended as a person is told it (SR16 X03): null when it worked; "admin" only when sudo itself
 * said a password is required, which only a person at that machine can give; "missing" when its program is not there;
 * "failed" for any other failure, whatever its exit status.
 */
export async function runInstall(runner: Runner, command: string[], programs: { path: string; home: string }, signal?: AbortSignal): Promise<null | "admin" | "missing" | "failed"> {
  let said = "";
  let code: number;
  try { code = await runner.run(command, { env: { PATH: programs.path, HOME: programs.home, LANG: "C.UTF-8" }, errors: (t) => { said += t; }, ...(signal ? { signal } : {}) }); } catch { return "missing"; }
  if (code === 0) return null;
  return PASSWORD_REQUIRED.test(said) ? "admin" : "failed";
}

/** Records every command and runs none; `then` lets a test make a command's program appear, or fail it. */
export class FakeRunner implements Runner {
  ran: string[][] = [];
  constructor(private readonly then: (command: string[]) => number = () => 0) {}
  async run(command: string[]): Promise<number> {
    this.ran.push(command);
    return this.then(command);
  }
}

/**
 * A program the Hub drives while it runs, such as an engine's own login (LG04): started with an argument array in a
 * process group of its own, its output read as it comes, its input written to, and the whole group ended at once.
 */
export interface Running {
  output: ReadableStream<Uint8Array>[];
  send(text: string): void;
  end(): void;
  exited: Promise<number>;
}

export function startProgram(command: string[], opts: { cwd: string; env: Record<string, string> }): Running {
  const launched = spawnProcess(command, { cwd: opts.cwd, env: opts.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const { child } = launched;
  return {
    output: [child.stdout, child.stderr],
    send(text) { try { child.stdin.write(text); child.stdin.flush(); } catch { /* it ended */ } },
    end: launched.stop,
    exited: launched.exited,
  };
}

/**
 * A program the Hub reads an answer from, such as the system's memory readings (SL15 SL27): started with an argument
 * array and the environment given, in a process group of its own, which ends with it, at the deadline on the Hub's
 * clock, or at `signal`. Its output; null when it failed, ended by its deadline or a stop, or could not start.
 */
export async function readProgram(command: string[], opts: { env: Record<string, string>; clock: Clock; withinMs: number; signal?: AbortSignal }): Promise<string | null> {
  const r = await runProgram(command, opts);
  return r && r.code === 0 ? r.out : null;
}

/**
 * Runs a program to its end as `readProgram` does, in `cwd` when given: its exit code, its output and its errors; null
 * when it ended by its deadline or a stop, or could not start. Its whole process group has ended when this returns.
 */
export async function runProgram(command: string[], opts: { env: Record<string, string>; clock: Clock; withinMs: number; signal?: AbortSignal; owner?: ProgramOwner; cwd?: string; input?: string }): Promise<{ code: number; out: string; err: string } | null> {
  if (opts.signal?.aborted) return null;
  let launched;
  try {
    const options = { env: opts.env, ...(opts.cwd ? { cwd: opts.cwd } : {}), stdin: opts.input === undefined ? "ignore" as const : Buffer.from(opts.input), stdout: "pipe" as const, stderr: "pipe" as const };
    const limits = { signal: opts.signal, deadline: { clock: opts.clock, ms: opts.withinMs } };
    launched = opts.owner ? await spawnEngine(opts.owner, { job: opts.owner.job }, command, options, limits) : spawnProcess(command, options, limits);
  } catch { return null; }
  const { child } = launched;
  try {
    if ("registered" in launched) await launched.registered;
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), launched.exited]);
    return launched.stopped || launched.timedOut ? null : { code, out, err };
  } finally {
    launched.stop();
    await launched.exited;
    if ("forgotten" in launched) await launched.forgotten;
  }
}

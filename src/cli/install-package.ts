import { spawn } from "node:child_process";

const schedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/** A package install has a deadline and owns every child it starts, including ones left after npm exits (IH24). */
export async function runInstaller(file: string, args: string[], options: { env: NodeJS.ProcessEnv; windowsVerbatimArguments?: boolean }, withinMs = 300_000, after = schedule): Promise<boolean> {
  const child = spawn(file, args, { ...options, stdio: "inherit", detached: true });
  const end = () => {
    if (child.pid === undefined) return;
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  };
  let interrupted = 0;
  const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
  const handlers = Object.entries(signals).map(([signal, code]) => {
    const handler = () => { interrupted ||= code; end(); };
    process.on(signal, handler);
    return { signal, handler };
  });
  let expired = false;
  const clearDeadline = after(() => { expired = true; end(); }, withinMs);
  try {
    return await new Promise<boolean>(resolve => {
      child.once("error", () => resolve(false));
      // Waiting for exit reaps npm; its descendants must end before a pipe they hold can delay the caller.
      child.once("exit", code => resolve(!expired && code === 0));
    });
  } finally {
    clearDeadline();
    end();
    for (const { signal, handler } of handlers) process.removeListener(signal, handler);
    // Exit only after npm has been reaped and its whole group has been ended.
    if (interrupted) process.exit(interrupted);
  }
}

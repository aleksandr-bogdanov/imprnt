import { serviceBun } from "./service-bun.ts";
import { bunScript } from "./bun-run.ts";
import { spawnProcess } from "./engines/processes.ts";
import { machineLogin } from "./home.ts";
import { connect } from "./store/postgres.ts";
import { realRunner, type RunOptions } from "./runner.ts";

/**
 * The command's lease lives in a companion process, so killing the updater cannot release it ahead of the installer.
 * EOF on a private pipe ends the command's group. Recovery waits for this lease, including while that group is reaped.
 */
export async function runLeased(command: string[], opts: RunOptions): Promise<number> {
  if (opts.signal?.aborted) return -1;
  const launched = spawnProcess(bunScript(serviceBun(opts.env?.PATH ?? ""), import.meta.path, JSON.stringify({ command, cwd: opts.cwd, env: opts.env, lease: opts.lease })), {
    cwd: opts.cwd,
    env: { PATH: opts.env?.PATH ?? "/usr/bin:/bin", HOME: opts.env?.HOME ?? opts.lease!.home.root,
      LANG: "C.UTF-8", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      ...(process.env.IMPRNT_HUB_TEST_PORT ? { IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT } : {}),
      ...(process.env.IMPRNT_HUB_FAKES ? { IMPRNT_HUB_FAKES: process.env.IMPRNT_HUB_FAKES } : {}) },
    stdin: "pipe", stdout: "inherit", stderr: opts.errors ? "pipe" : "inherit",
  });
  const { child } = launched;
  // Closing this pipe asks the companion to stop and reap; killing it directly would drop its lock too early.
  const stop = () => { try { child.stdin.end(); } catch { /* already closed */ } };
  opts.signal?.addEventListener("abort", stop, { once: true });
  if (opts.signal?.aborted) stop();
  const read = opts.errors && child.stderr instanceof ReadableStream ? (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stderr as ReadableStream<Uint8Array>) opts.errors!(decoder.decode(chunk, { stream: true }));
  })() : null;
  try {
    const code = await launched.exited;
    await read;
    return code;
  }
  finally { stop(); await launched.exited; opts.signal?.removeEventListener("abort", stop); }
}

if (import.meta.main) {
  const { command, cwd, env, lease } = JSON.parse(process.argv[2]!) as {
    command: string[]; cwd: string; env: Record<string, string>; lease: NonNullable<RunOptions["lease"]>;
  };
  const gone = new AbortController();
  process.stdin.on("end", () => gone.abort());
  process.stdin.resume();
  process.on("SIGTERM", () => gone.abort());
  process.on("SIGINT", () => gone.abort());
  const sql = connect(lease.home, machineLogin(lease.machine), undefined, 1);
  let code = 1;
  try {
    await sql`select pg_advisory_lock(hashtext(${`installer:${lease.machine}`}))`;
    // A companion scheduled only after its updater died must not install after recovery has already run.
    const live = (await sql`select 1 from pg_locks where locktype = 'advisory' and granted
                           and pid = ${lease.owner} and objid = hashtext(${`update:${lease.machine}`})::oid`).length > 0;
    if (live && !gone.signal.aborted) code = await realRunner.run(command, { cwd, env, signal: gone.signal, stdin: "ignore" });
  } finally { await sql.close({ timeout: 0 }); }
  process.exit(code);
}

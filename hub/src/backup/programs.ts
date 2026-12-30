import { versionProblem } from "../program-versions.ts";
import type { Subprocess } from "bun";
import { closeSync, mkdirSync, mkdtempSync, openSync, read, rmSync, write } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnProcess } from "../engines/processes.ts";
import { HubError } from "../errors.ts";
import { linkFree, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { runInstall, type Runner } from "../runner.ts";
import { needsTerminal, shown } from "../install-command.ts";
import type { Said } from "../store/store.ts";
import type { Clock } from "../clock.ts";
import { timeLimit } from "../sync/git.ts";
import { pgProgram } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";

// The one way the backup runs an outside program: restic, rclone, openssl, tar and Postgres's pg_dump and psql (decided
// for page 214: restic for the daily copies, tar and openssl for the full ones, rclone to reach the destination). Each
// starts with an argument array in its own process group, in an environment built from nothing: no RESTIC_*, RCLONE_*,
// PG* or HOME setting of the person's reaches it. rclone reads only the Hub's own config file (rclone docs, "--config"
// and RCLONE_CONFIG), which is never a link; the home, the temp folder and restic's cache are folders of the Hub's home,
// so psql finds no startup file there either, and is given -X besides (PostgreSQL 17 docs, psql, "-X").

export const TOOLS = ["restic", "rclone", "openssl", "tar"] as const;
export type Tool = (typeof TOOLS)[number] | "pg_dump" | "psql";

/** The backup's own folder in the Hub's home: its keys, its rclone config, its scratch; never inside an archive. */
export function backupFolder(home: Home): string {
  const dir = join(home.root, "backup");
  for (const d of [dir, join(dir, "home"), join(dir, "tmp"), join(dir, "cache"), join(dir, "keys")]) {
    const at = linkFree(home.root, d);
    if (at === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: d }));
    if (at === "absent") mkdirSync(d, { mode: 0o700, recursive: true });
  }
  return dir;
}

/** The Hub's own rclone config: the destinations it knows, and nothing of the person's (BK18). */
export const rcloneConfig = (home: Home) => join(home.root, "backup", "rclone.conf");

/** Where a program is on this machine, or null. */
export function toolPath(programs: Machine, tool: Tool): string | null {
  if (tool === "pg_dump" || tool === "psql") { try { return pgProgram(tool); } catch { return null; } }
  return Bun.which(tool, { PATH: programs.path });
}

/** The tools the backup needs that this machine lacks (BK20). */
export async function missingTools(programs: Machine): Promise<Tool[]> {
  const missing: Tool[] = TOOLS.filter((t) => !toolPath(programs, t));
  if (!missing.includes("restic") && await versionProblem(programs, "restic")) missing.push("restic");
  return missing;
}

/** The commands that install the backup's tools, by platform: Homebrew on macOS, apt on Debian. */
const INSTALL: Partial<Record<NodeJS.Platform, (tools: Tool[]) => string[][]>> = {
  darwin: (tools) => [["brew", "install", ...tools]],
  linux: (tools) => [["sudo", "apt-get", "install", "--yes", ...tools]],
};

/**
 * The backup's tools on this machine, installed where missing, before anything else of the backup runs: at setup on the
 * main machine, and on every machine at its first copy (BK20). An install ends at the job's stop and after half an hour
 * on the Hub's clock, whichever comes first. True when they are all there now; false when they are not; or, when sudo
 * said a password is required, the reason that names the command to run by hand on this machine (SR16 IH24).
 */
export async function installTools(d: { programs: Machine; clock: Clock; runner?: Runner; platform?: NodeJS.Platform }, signal?: AbortSignal): Promise<boolean | Said> {
  const missing = await missingTools(d.programs);
  if (!missing.length) return true;
  const runner = d.runner;
  let byHand: string[] | null = null;
  if (runner) await within(d.clock, 30, signal, async (limit) => {
    for (const c of INSTALL[d.platform ?? process.platform]?.(missing) ?? []) {
      // No terminal is ever there for sudo to ask on, so it only tries without a password.
      const unattended = needsTerminal(c) ? ["sudo", "--non-interactive", ...c.slice(1)] : c;
      const failed = await runInstall(runner, unattended, d.programs, limit);
      if (failed === "admin") byHand = c;
      if (failed || limit.aborted) break;
    }
  });
  if ((await missingTools(d.programs)).length === 0) return true;
  return byHand ? { key: "backupToolsByHand", slots: { command: shown(byHand) } } : false;
}

/** Work that ends at `signal` and after `minutes` on the Hub's clock, whichever comes first: a cleanup or an install (CH17). */
export async function within<T>(clock: Clock, minutes: number, signal: AbortSignal | undefined, work: (limit: AbortSignal) => Promise<T>): Promise<T> {
  const limit = timeLimit(clock, minutes, signal);
  try { return await work(limit.signal); } finally { limit.end(); }
}

/**
 * The environment every backup program gets, built from nothing. The rclone config is checked as a leaf each time: a
 * link there, or one on its way, could hand rclone another config, the person's own remotes among them.
 */
export function toolEnv(home: Home, programs: Machine, more: Record<string, string> = {}): Record<string, string> {
  const own = backupFolder(home);
  const config = rcloneConfig(home);
  if (linkFree(home.root, config, "file") === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: config }));
  return {
    PATH: programs.path, HOME: join(own, "home"), TMPDIR: join(own, "tmp"), XDG_CACHE_HOME: join(own, "cache"), XDG_CONFIG_HOME: join(own, "home"),
    PGSYSCONFDIR: join(own, "home"), RCLONE_CONFIG: config, LC_ALL: "C", TZ: "UTC", ...more,
  };
}

/**
 * A path as restic's and tar's patterns take it, matching itself only: their wildcard characters escaped with a
 * backslash (restic 0.19.1 docs, "Excluding Files": Go's filepath.Match; bsdtar(1) and GNU tar, "wildcards").
 */
export const literal = (path: string) => path.replace(/[\\*?[\]]/g, "\\$&");

/** Whether this machine's tar is GNU tar, which matches the names it extracts literally unless told --wildcards. */
export async function gnuTar(programs: Machine, home: Home, signal?: AbortSignal): Promise<boolean> {
  const tar = toolPath(programs, "tar");
  return !!tar && (await pipeline([[tar, "--version"]], { env: toolEnv(home, programs), ...(signal ? { signal } : {}) })).out.includes("GNU tar");
}

export interface Ran { code: number; out: string; bytes: Uint8Array; err: string; stopped: boolean }

/** Runs one program to its end; its output. `stdin` is written to it; `signal` ends its whole group. */
export async function runTool(command: string[], o: { env: Record<string, string>; cwd?: string; signal?: AbortSignal; stdin?: Uint8Array }): Promise<Ran> {
  const r = await pipeline([command], o);
  return { code: r.codes[0] ?? -1, out: r.out, bytes: r.bytes, err: r.err, stopped: r.stopped };
}

export interface Piped { ok: boolean; codes: number[]; out: string; bytes: Uint8Array; err: string; stopped: boolean }

/**
 * Programs as one pipeline, each owned from the moment it starts: its group is ended as soon as it exits, so no
 * descendant holding a pipe keeps a read waiting, and as soon as any of them fails, or one cannot start, or `signal`
 * comes, every one started is ended, and all are waited for before this returns. With `tap`, the Hub carries the bytes
 * between program `tap.after` and the next, and sees each chunk as it passes, which holds the next one after it (BK10 BK26).
 */
export async function pipeline(commands: string[][], o: { env: Record<string, string>; cwd?: string; signal?: AbortSignal; stdin?: Uint8Array; tap?: { after: number; see(chunk: Uint8Array): void } }): Promise<Piped> {
  const started: { child: Subprocess<any, any, "pipe">; exited: Promise<number>; stop(): void }[] = [];
  let stopped = false;
  const endAll = () => { for (const c of started) c.stop(); };
  const stop = () => { stopped = true; endAll(); };
  if (o.signal?.aborted) return { ok: false, codes: [], out: "", bytes: new Uint8Array(), err: "", stopped: true };
  o.signal?.addEventListener("abort", stop, { once: true });
  // The ends of pipes this process still holds.
  const held = new Set<number>();
  const pipe = () => { const p = systemPipe(); held.add(p.read).add(p.write); return p; };
  const drop = (fd: number) => { if (held.delete(fd)) closeSync(fd); };
  try {
    let failed = false, from: number | null = null, tapped: Promise<void> | null = null;
    for (const [i, command] of commands.entries()) {
      let launched;
      const input = from, next = i < commands.length - 1 ? pipe() : null;
      from = next?.read ?? null;
      try {
        launched = spawnProcess(command, {
          env: o.env, ...(o.cwd ? { cwd: o.cwd } : {}), stdout: next ? next.write : "pipe", stderr: "pipe",
          stdin: input ?? (o.stdin !== undefined ? "pipe" : "ignore"),
        }, { signal: o.signal });
      } catch (e) { failed = true; endAll(); return await settle(started, String((e as Error).message ?? e), stopped); }
      started.push(launched);
      // Each end is its program's alone from here, so a program's end is the end of its pipe.
      if (input !== null) drop(input);
      if (next) drop(next.write);
      // Its group ends as it exits; a failure ends the whole pipeline.
      void launched.child.exited.then((code) => { if (code !== 0 && !failed) { failed = true; endAll(); } });
      if (next && o.tap?.after === i) {
        const on = pipe();
        from = on.read;
        tapped = carry(next.read, on.write, o.tap.see).catch(() => {}).finally(() => { drop(next.read); drop(on.write); });
      }
    }
    const fed = o.stdin !== undefined ? give(o.stdin, started[0]!.child.stdin as unknown as Sink).catch(() => {}) : null;
    const [codes, out, errs] = await Promise.all([
      Promise.all(started.map((c) => c.exited)),
      new Response(started.at(-1)!.child.stdout as ReadableStream<Uint8Array>).arrayBuffer(),
      Promise.all(started.map((c) => new Response(c.child.stderr).text())),
      tapped, fed,
    ]);
    const bytes = new Uint8Array(out);
    return { ok: codes.every((c) => c === 0) && !stopped, codes, out: new TextDecoder().decode(bytes), bytes, err: errs.join("\n").trim(), stopped };
  } finally { endAll(); await Promise.all(started.map((c) => c.exited)); for (const fd of [...held]) drop(fd); o.signal?.removeEventListener("abort", stop); }
}

interface Sink { write(chunk: Uint8Array): unknown; flush(): unknown; end(): unknown }

/** Writes a few bytes into a program's input and ends it. */
async function give(bytes: Uint8Array, to: Sink): Promise<void> {
  try { await to.write(bytes); await to.flush(); } finally { try { await to.end(); } catch { /* it ended */ } }
}

/**
 * A pipe of the system's own, by a name that is gone at once. Bun reads a program's
 * output as fast as it comes, whoever waits for it, so an archive of gigabytes would be held in memory whole.
 */
function systemPipe(): { read: number; write: number } {
  const dir = mkdtempSync(join(tmpdir(), "imprnt-hub-pipe-"));
  try {
    const name = join(dir, "p");
    const made = Bun.spawnSync(["mkfifo", "-m", "600", name], { env: { PATH: "/usr/bin:/bin" }, stdout: "ignore", stderr: "pipe" });
    if (made.exitCode !== 0) throw new Error(made.stderr.toString().trim());
    // Opening one end waits for the other, so both are opened through an end that is already both.
    const both = openSync(name, "r+");
    try {
      const read = openSync(name, "r");
      try { return { read, write: openSync(name, "w") }; } catch (e) { closeSync(read); throw e; }
    } finally { closeSync(both); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Carries bytes from one pipe into another as the Hub looks on, each piece read once the one before it was taken. */
async function carry(from: number, to: number, see: (chunk: Uint8Array) => void): Promise<void> {
  // Not a Buffer, whose slice is a view: what `see` slices off to keep must outlive the next read.
  const room = new Uint8Array(262_144);
  for (;;) {
    const n = await moved((done) => read(from, room, 0, room.length, null, done));
    if (!n) return;
    see(room.subarray(0, n));
    for (let at = 0; at < n;) at += await moved((done) => write(to, room, at, n - at, null, done));
  }
}

const moved = (io: (done: (e: Error | null, n: number) => void) => void) => new Promise<number>((resolve, reject) => io((e, n) => (e ? reject(e) : resolve(n))));

async function settle(started: { exited: Promise<number> }[], err: string, stopped: boolean): Promise<Piped> {
  const codes = await Promise.all(started.map((c) => c.exited));
  return { ok: false, codes: [...codes, -1], out: "", bytes: new Uint8Array(), err, stopped };
}

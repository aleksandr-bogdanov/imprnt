import { readFileSync } from "node:fs";
import { bunScript } from "imprnt-hub/plugin";
import { join } from "node:path";
import type { Words } from "./files.ts";

// What strangers sent is unpacked and read here and nowhere else (ML17): in a process of its own with no way to the
// network and no file it may write, which ends with that one text, or at its limit of time or memory. So no mail, however it is built,
// holds up the process that runs the chats or reaches anything through it.

export type Apart = { encoding: string; /** Leaves each link whole, for the person's own agent (ML56). */ full?: boolean } & ({ kind: "text"; type: string; charset: string } | { kind: "file"; name: string; most: number; /** The program that reads the words in a picture. */ sees: string | null });

export const NO_NETWORK = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))';
/** It imports nothing of the Hub, so it starts small and at once. */
const READS = join(import.meta.dir, "apart-reads.ts");
let closed: string[] | null = null;
/** What closes a process off on this machine. A Linux that lets no account do so runs it as an ordinary process, which still holds nothing of the Hub's. */
function closing(): string[] {
  const works = (cmd: string[]) => { try { return Bun.spawnSync([...cmd, "/usr/bin/true"], { env: {}, stdout: "ignore", stderr: "ignore" }).exitCode === 0; } catch { return false; } };
  return closed ??= [["/usr/bin/sandbox-exec", "-p", NO_NETWORK], ["/usr/bin/unshare", "--user", "--net"]].find(works) ?? [];
}

/** The memory a process holds, in bytes; 0 once it is gone. */
function heldBy(pid: number): number {
  if (process.platform !== "linux") return Number(Bun.spawnSync(["/bin/ps", "-o", "rss=", "-p", String(pid)], { env: {}, stderr: "ignore" }).stdout.toString()) * 1024;
  try { return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) * 1024; } catch { return 0; }
}
/** The most memory the process may hold: a small file may be built to take more than the machine has. */
const MOST_MEMORY = 768 * 1024 * 1024;

/** The words of one text part or file; null when it holds none that can be read, took longer than `ms` or more memory than `memory`. */
export async function wordsOf(what: Apart, raw: Buffer, ms: number, memory = MOST_MEMORY): Promise<Words | null> {
  // Nothing of the Hub's own is handed on: no variable, no folder that sets one.
  const p = Bun.spawn([...closing(), ...bunScript(process.execPath, READS, String(Math.max(1, Math.round(ms))))], { cwd: "/", env: {}, stdin: Buffer.concat([Buffer.from(`${JSON.stringify(what)}\n`), raw]), stdout: "pipe", stderr: "ignore", timeout: Math.max(1, Math.round(ms)), killSignal: "SIGKILL" });
  const watch = setInterval(() => { if (heldBy(p.pid) > memory) p.kill("SIGKILL"); }, 100);
  const said = await new Response(p.stdout).text().finally(() => clearInterval(watch));
  return (await p.exited) === 0 ? JSON.parse(said) as Words | null : null;
}

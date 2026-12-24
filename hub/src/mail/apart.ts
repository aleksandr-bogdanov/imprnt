import { readFileSync } from "node:fs";
import { bunScript } from "../bun-run.ts";
import { fileText, type Words } from "./files.ts";
import { cutLinks, decodeBytes, decodePart, htmlText, linkHosts, plainText } from "./parse.ts";

// What strangers sent is unpacked and read here and nowhere else (ML17): in a process of its own with no way to the
// network and no file it may write, which ends with that one text, or at its limit of time or memory. So no mail, however it is built,
// holds up the process that runs the chats or reaches anything through it.

export type Apart = { encoding: string } & ({ kind: "text"; type: string; charset: string } | { kind: "file"; name: string; most: number; /** The program that reads the words in a picture. */ sees: string | null });

export const NO_NETWORK = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))';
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
  const p = Bun.spawn([...closing(), ...bunScript(process.execPath, import.meta.path, String(Math.max(1, Math.round(ms))))], { cwd: "/", env: {}, stdin: Buffer.concat([Buffer.from(`${JSON.stringify(what)}\n`), raw]), stdout: "pipe", stderr: "ignore", timeout: Math.max(1, Math.round(ms)), killSignal: "SIGKILL" });
  const watch = setInterval(() => { if (heldBy(p.pid) > memory) p.kill("SIGKILL"); }, 100);
  const said = await new Response(p.stdout).text().finally(() => clearInterval(watch));
  return (await p.exited) === 0 ? JSON.parse(said) as Words | null : null;
}

function read(what: Apart, raw: Buffer, ms: number): Words | null {
  const bytes = decodePart(raw, what.encoding);
  if (what.kind === "text") {
    const words = decodeBytes(bytes, what.charset || "utf-8");
    return { text: cutLinks(plainText(what.type === "text/html" ? htmlText(words) : words)), cut: false, links: linkHosts(words) };
  }
  const sees = what.sees;
  const seen = !sees ? null : (picture: Buffer): string => {
    const run = (args: string[], stdin?: Buffer) => Bun.spawnSync([sees, ...args], { env: {}, ...(stdin ? { stdin } : {}), stdout: "pipe", stderr: "ignore", timeout: ms }).stdout.toString();
    const langs = run(["--list-langs"]).split("\n").slice(1).map((l) => l.trim()).filter((l) => /^[a-z_]{3,}$/i.test(l) && l !== "osd" && l !== "snum").slice(0, 6);
    return run(["stdin", "stdout", ...(langs.length ? ["-l", langs.join("+")] : [])], picture);
  };
  const found = fileText(bytes, what.name, what.most, seen);
  return found && { ...found, text: cutLinks(found.text), links: linkHosts(found.text) };
}

if (import.meta.main) {
  const all = Buffer.from(await new Response(Bun.stdin.stream()).arrayBuffer());
  const end = all.indexOf("\n");
  await Bun.write(Bun.stdout, JSON.stringify(read(JSON.parse(all.subarray(0, end).toString()) as Apart, all.subarray(end + 1), Number(process.argv.at(-1)))));
}

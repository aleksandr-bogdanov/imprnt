import { readFileSync } from "node:fs";
import { bunScript } from "../bun-run.ts";
import { fileText, type Words } from "./files.ts";
import { cutLinks, decodeBytes, decodePart, htmlText, linkHosts, plainText } from "./parse.ts";

// What strangers sent is unpacked and read here and nowhere else (ML17): in a process of its own with no way to the
// network and no file it may write, which ends with that one text, or at its limit of time or memory. So no mail, however it is built,
// holds up the process that runs the chats or reaches anything through it.

export type Apart = { encoding: string; /** Leaves each link whole, for the person's own agent (ML56). */ full?: boolean } & ({ kind: "text"; type: string; charset: string } | { kind: "file"; name: string; most: number; /** The program that reads the words in a picture. */ sees: string | null });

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

/** Where a system keeps the programs that read files. */
const PROGRAMS = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin";
/** The most pages of a scan that are read. */
const MOST_PAGES = 30;
/** Reads a PDF the Hub's own reader finds no text in, with the programs for it where this machine has them, and says when it opens only with a password. */
function pdfByProgram(bytes: Buffer, most: number, ms: number, seen: ((picture: Buffer) => string) | null): Words | null {
  const encrypted = /\/Encrypt\s+\d+\s+\d+\s+R/.test(bytes.toString("latin1")), text = Bun.which("pdftotext", { PATH: PROGRAMS }), draw = Bun.which("pdftoppm", { PATH: PROGRAMS });
  const locked = { text: "", cut: false, locked: true };
  if (!text) return encrypted ? locked : null;
  const run = (args: string[]) => Bun.spawnSync(args, { env: {}, stdin: bytes, stdout: "pipe", stderr: "pipe", timeout: ms });
  const plain = run([text, "-enc", "UTF-8", "-", "-"]);
  if (/incorrect password/i.test(plain.stderr.toString())) return locked;
  let words = plainText(plain.stdout.toString()).trim(), cut = false;
  if ((words.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 20 && seen && draw) {
    words = "";
    for (let page = 1; words.length <= most; page++) {
      const picture = run([draw, "-r", "200", "-gray", "-f", String(page), "-l", String(page), "-"]).stdout;
      if (!picture.length) break;
      if (page > MOST_PAGES) { cut = true; break; }
      words += `${plainText(seen(picture))}\n\n`;
    }
    words = words.trim();
  }
  return words ? { text: words.slice(0, most), cut: cut || words.length > most } : null;
}

/** Reads a Word or Excel file from before 2007 with the programs for it, where this machine has them. */
function oldOffice(bytes: Buffer, most: number, ms: number): Words | null {
  if (bytes.subarray(0, 4).toString("hex") !== "d0cf11e0") return null;
  const has = (name: string) => bytes.includes(Buffer.from(name, "utf16le")), sheet = has("Workbook"), program = sheet || has("WordDocument") ? Bun.which(sheet ? "xls2csv" : "catdoc", { PATH: PROGRAMS }) : null;
  if (!program) return null;
  const text = plainText(Bun.spawnSync([program, "-d", "utf-8", "/dev/stdin"], { env: {}, stdin: bytes, stdout: "pipe", stderr: "ignore", timeout: ms }).stdout.toString());
  return text ? { text: text.slice(0, most), cut: text.length > most } : null;
}

function read(what: Apart, raw: Buffer, ms: number): Words | null {
  const bytes = decodePart(raw, what.encoding), links = (s: string) => what.full ? s : cutLinks(s);
  if (what.kind === "text") {
    const words = decodeBytes(bytes, what.charset || "utf-8");
    return { text: links(plainText(what.type === "text/html" ? htmlText(words) : words)), cut: false, links: linkHosts(words) };
  }
  const sees = what.sees;
  const seen = !sees ? null : (picture: Buffer): string => {
    const run = (args: string[], stdin?: Buffer) => Bun.spawnSync([sees, ...args], { env: {}, ...(stdin ? { stdin } : {}), stdout: "pipe", stderr: "ignore", timeout: ms }).stdout.toString();
    const langs = run(["--list-langs"]).split("\n").slice(1).map((l) => l.trim()).filter((l) => /^[a-z_]{3,}$/i.test(l) && l !== "osd" && l !== "snum").slice(0, 6);
    return run(["stdin", "stdout", ...(langs.length ? ["-l", langs.join("+")] : [])], picture);
  };
  const found = fileText(bytes, what.name, what.most, seen) ?? (bytes.subarray(0, 1024).includes("%PDF-") ? pdfByProgram(bytes, what.most, ms, seen) : oldOffice(bytes, what.most, ms));
  return found && { ...found, text: links(found.text), links: linkHosts(found.text) };
}

if (import.meta.main) {
  const all = Buffer.from(await new Response(Bun.stdin.stream()).arrayBuffer());
  const end = all.indexOf("\n");
  await Bun.write(Bun.stdout, JSON.stringify(read(JSON.parse(all.subarray(0, end).toString()) as Apart, all.subarray(end + 1), Number(process.argv.at(-1)))));
}

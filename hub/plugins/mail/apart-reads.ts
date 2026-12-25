import type { Apart } from "./apart.ts";
import { fileText, type Words } from "./files.ts";
import { cutLinks, decodeBytes, decodePart, htmlText, linkHosts, plainText } from "./parse.ts";

// The program apart.ts starts: it reads one text part or file and says its words.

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

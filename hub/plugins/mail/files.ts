import { inflateRawSync } from "node:zlib";
import { decodeBytes, htmlText, plainText } from "./parse.ts";
import { pdfText, scansOf } from "./pdf.ts";

// The text of what is attached to a mail (ML17), read inside the closed process of apart.ts: PDFs, office files,
// archives and pictures of text. Nothing is run or drawn, a macro is no text, and what cannot be read says so.

export interface Words { text: string; cut: boolean; /** The hosts its links lead to. */ links?: string[]; /** It, or a file in it, opens only with a password. */ locked?: boolean }

/** The most an archive may unpack to in all, so a small one that unpacks to a huge one stops here. */
const MOST = 64 * 1024 * 1024;
const SOME_FILES = 2_000;

interface Entry { name: string; locked: boolean; read(): Buffer }
/** A ZIP's files by its own list at its end; null when it is none, or broken. */
function zipOf(b: Buffer, budget: { left: number }): Entry[] | null {
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > b.length) return null;
  const out: Entry[] = [];
  let at = b.readUInt32LE(end + 16);
  for (let n = Math.min(b.readUInt16LE(end + 10), SOME_FILES); n > 0; n--) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return null;
    const flags = b.readUInt16LE(at + 8), how = b.readUInt16LE(at + 10), size = b.readUInt32LE(at + 20), from = b.readUInt32LE(at + 42), long = b.readUInt16LE(at + 28);
    out.push({ name: b.subarray(at + 46, at + 46 + long).toString("utf8"), locked: (flags & 1) === 1, read: () => {
      const start = from + 30 + b.readUInt16LE(from + 26) + b.readUInt16LE(from + 28), raw = b.subarray(start, start + size);
      const got = how === 0 ? raw : how === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, budget.left) }) : Buffer.alloc(0);
      budget.left -= got.length;
      return got;
    } });
    at += 46 + long + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return out;
}

const unescape = (s: string): string => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(lt|gt|amp|quot|apos));/gi, (_, d: string, x: string, n: string) => n ? { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[n.toLowerCase()]! : String.fromCodePoint(Math.min(0x10ffff, d ? Number(d) : parseInt(x, 16))));
/** An XML page's words, with a new line where one of these elements ends. */
const words = (xml: string, lines: RegExp): string => unescape(xml.replace(lines, "\n").replace(/<(?:w:tab|text:tab)\b[^>]*>/g, " ").replace(/<[^>]*>/g, ""));

function officeText(files: Entry[]): string | null {
  const has = (re: RegExp) => files.filter((f) => re.test(f.name) && !f.locked).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const text = (f: Entry) => f.read().toString("utf8");
  const word = has(/^word\/(?:document|header\d*|footer\d*|footnotes)\.xml$/);
  if (word.length) return word.map((f) => words(text(f), /<\/w:p>|<w:br\b[^>]*>/g)).join("\n");
  const slides = has(/^ppt\/slides\/slide\d+\.xml$/);
  if (slides.length) return slides.map((f) => words(text(f), /<\/a:p>/g)).join("\n\n");
  const sheets = has(/^xl\/worksheets\/sheet\d+\.xml$/);
  if (sheets.length) {
    const shared = has(/^xl\/sharedStrings\.xml$/).flatMap((f) => [...text(f).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => words(m[1]!, /$^/g)));
    return sheets.map((f) => [...text(f).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((r) => [...r[1]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)]
      .map(([, how = "", c = ""]) => { const v = /<v>([^<]*)<\/v>/.exec(c)?.[1]; return /\bt="s"/.test(how) ? shared[Number(v)] ?? "" : v !== undefined ? unescape(v) : words(c, /$^/g); }).filter(Boolean).join(" | ")).join("\n")).join("\n\n");
  }
  const open = has(/^content\.xml$/);
  return open.length && has(/^mimetype$/).length ? words(text(open[0]!), /<\/(?:text:p|text:h|table:table-row)>/g) : null;
}

/** Reads the words in a picture by the program for it, when this machine has one. */
export type Seen = (picture: Buffer) => string;

/** What an attachment says; null when it holds no text that can be read here. Its kind is told by its own first bytes, never by its name alone. */
export function fileText(b: Buffer, name: string, most: number, seen: Seen | null, deep = 0): Words | null {
  if (b.subarray(0, 1024).includes("%PDF-")) {
    const found = pdfText(b, most);
    if (found || !seen) return found && { ...found, text: plainText(found.text) };
    const text = scansOf(b).slice(0, 10).map(seen).join("\n\n").trim();
    return text ? { text: plainText(text).slice(0, most), cut: text.length > most } : null;
  }
  if (b.subarray(0, 2).toString("latin1") === "PK") {
    const files = zipOf(b, { left: MOST });
    if (!files) return null;
    const office = officeText(files);
    if (office !== null) { const text = plainText(office); return text ? { text: text.slice(0, most), cut: text.length > most } : null; }
    // An archive: what is in it, and the words of each file that has some.
    if (deep) return null;
    let text = `${files.filter((f) => !f.name.endsWith("/")).slice(0, 100).map((f) => f.name).join("\n")}\n`, cut = files.length > 100;
    for (const f of files.slice(0, 100)) {
      if (f.locked || f.name.endsWith("/") || canRun(f.name) || text.length > most) { cut ||= text.length > most; continue; }
      const got = fileText(f.read(), f.name, most, seen, deep + 1);
      if (got) text += `\n${f.name}:\n${got.text}\n`;
    }
    return { text: plainText(text).slice(0, most), cut: cut || text.length > most, ...(files.some((f) => f.locked) ? { locked: true } : {}) };
  }
  // An office file with a password is a container that holds it encrypted.
  if (b.subarray(0, 4).toString("hex") === "d0cf11e0") return b.includes(Buffer.from("EncryptedPackage", "utf16le")) ? { text: "", cut: false, locked: true } : null;
  if (/^(?:\xff\xd8\xff|\x89PNG|II\*\0|MM\0\*|RIFF....WEBP)/s.test(b.subarray(0, 12).toString("latin1"))) {
    const text = seen ? plainText(seen(b)) : "";
    return text ? { text: text.slice(0, most), cut: text.length > most } : null;
  }
  if (/\.(?:x?html?)$/i.test(name)) { const text = plainText(htmlText(decodeBytes(b, "utf-8"))).trim(); return text ? { text: text.slice(0, most), cut: text.length > most } : null; }
  if (!/\.(?:txt|csv|tsv|ics|vcf|md|log|json|xml|eml)$/i.test(name) || b.subarray(0, 4096).includes(0)) return null;
  const text = plainText(decodeBytes(b.subarray(0, 4 * most), "utf-8"));
  return { text: text.slice(0, most), cut: text.length > most };
}

/** Whether a file can only be run, by what its name ends in: a program, a script, a shortcut, a disk image. */
export const canRun = (name: string): boolean =>
  /\.(?:exe|com|scr|pif|msi|msix|appx?|bat|cmd|ps1|psm1|vbs|vbe|js|mjs|jse|wsf|wsh|hta|jar|sh|bash|zsh|command|tool|py|rb|pl|php|apk|ipa|deb|rpm|pkg|dmg|iso|img|vhdx?|lnk|url|webloc|desktop|scf|reg|cpl|dll|mht|mhtml|svg|chm|one|workflow|action|terminal|mobileconfig)$/i.test(name.trim());


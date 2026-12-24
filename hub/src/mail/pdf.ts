import { inflateRawSync, inflateSync, constants } from "node:zlib";
import { decodeBytes } from "./parse.ts";

// The text of a PDF attached to a mail (ML17), read by the Hub's own code (apart.ts): no other program is started on a stranger's file
// and nothing in it is run. It reads what a letter or a bill holds: pages with text whose fonts say what their
// characters are. Anything else, such as a scan or an encrypted file, has no text here.

type Ref = { ref: number };
type Dict = { [key: string]: Pdf };
type Pdf = null | boolean | number | string | { name: string } | Ref | Pdf[] | { dict: Dict; stream?: Buffer };

/** The most a file may unpack to in all, so a small file that unpacks to a huge one stops here. */
const MOST_UNPACKED = 64 * 1024 * 1024;

const isDict = (v: Pdf | undefined): v is { dict: Dict; stream?: Buffer } => !!v && typeof v === "object" && "dict" in v;
const nameOf = (v: Pdf | undefined): string | null => v && typeof v === "object" && "name" in v ? v.name : null;

const DELIMITER = /[\s\0()<>[\]{}/%]/;

/** Reads PDF's own notation: objects, and a page's drawing commands, which it gives as `{ op }`. */
class Reader {
  constructor(readonly s: string, public i = 0) {}
  private space(): void {
    for (; this.i < this.s.length; this.i++) {
      const c = this.s[this.i]!;
      if (c === "%") { while (this.i < this.s.length && !/[\r\n]/.test(this.s[this.i]!)) this.i++; }
      else if (!/[\s\0]/.test(c)) return;
    }
  }
  /** The next value or command; undefined at the end or at a closing mark. */
  next(depth = 0): Pdf | { op: string } | undefined {
    this.space();
    const { s } = this;
    const c = s[this.i];
    if (c === undefined || depth > 60) return undefined;
    if (c === "/") {
      const from = ++this.i;
      while (this.i < s.length && !DELIMITER.test(s[this.i]!)) this.i++;
      return { name: s.slice(from, this.i).replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === "(") return this.literal();
    if (c === "<" && s[this.i + 1] === "<") {
      this.i += 2;
      const dict: Dict = {};
      for (;;) {
        const key = this.next(depth + 1);
        const name = nameOf(key as Pdf);
        if (name === null) break;
        const v = this.next(depth + 1);
        if (v === undefined) break;
        dict[name] = v && typeof v === "object" && "op" in v ? null : v as Pdf;
      }
      this.space();
      if (s.startsWith(">>", this.i)) this.i += 2;
      return { dict };
    }
    if (c === "<") {
      const end = s.indexOf(">", this.i);
      const hex = s.slice(this.i + 1, end < 0 ? s.length : end).replace(/[^0-9A-Fa-f]/g, "");
      this.i = end < 0 ? s.length : end + 1;
      return Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex").toString("latin1");
    }
    if (c === "[") {
      this.i++;
      const list: Pdf[] = [];
      for (;;) {
        const v = this.next(depth + 1);
        if (v === undefined) break;
        if (!(v && typeof v === "object" && "op" in v)) list.push(v as Pdf);
      }
      this.space();
      if (s[this.i] === "]") this.i++;
      return list;
    }
    if (c === "]" || c === ">") return undefined;
    if (c === ")" || c === "{" || c === "}") { this.i++; return { op: c }; }
    const from = this.i;
    while (this.i < s.length && !DELIMITER.test(s[this.i]!)) this.i++;
    const word = s.slice(from, this.i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      const ref = /^\d+$/.test(word) && /^\s+\d+\s+R(?![A-Za-z])/.exec(s.slice(this.i, this.i + 24));
      if (ref) { this.i += ref[0].length; return { ref: Number(word) }; }
      return Number(word);
    }
    return word === "true" ? true : word === "false" ? false : word === "null" ? null : { op: word };
  }
  private literal(): string {
    const { s } = this;
    let out = "", depth = 1;
    for (this.i++; this.i < s.length; this.i++) {
      const c = s[this.i]!;
      if (c === "\\") {
        const e = s[++this.i] ?? "";
        const octal = /^[0-7]{1,3}/.exec(s.slice(this.i, this.i + 3));
        if (octal) { out += String.fromCharCode(parseInt(octal[0], 8) & 255); this.i += octal[0].length - 1; }
        else if (e === "\r") { if (s[this.i + 1] === "\n") this.i++; }
        else if (e !== "\n") out += { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[e] ?? e;
      } else if (c === "(") { depth++; out += c; }
      else if (c === ")") { if (--depth === 0) { this.i++; break; } out += c; }
      else out += c;
    }
    return out;
  }
}

class Pdfs {
  readonly objects = new Map<number, Pdf>();
  private unpacked = 0;
  constructor(bytes: Buffer) {
    const s = bytes.toString("latin1");
    for (const m of s.matchAll(/(?:^|[\s\0])(\d{1,8})\s+\d{1,5}\s+obj(?![A-Za-z])/g)) {
      const r = new Reader(s, m.index + m[0].length);
      const v = r.next() as Pdf | undefined;
      if (v === undefined) continue;
      if (isDict(v)) {
        const at = /^[\s\0]*stream\r?\n?/.exec(s.slice(r.i, r.i + 40));
        if (at) {
          const from = r.i + at[0].length;
          const length = v.dict.Length;
          const given = typeof length === "number" && /^\s*endstream/.test(s.slice(from + length, from + length + 20)) ? from + length : s.indexOf("endstream", from);
          v.stream = bytes.subarray(from, given < 0 ? bytes.length : given);
        }
      }
      // The same number written again later in the file is that object's newer form.
      this.objects.set(Number(m[1]), v);
    }
    for (const v of [...this.objects.values()]) {
      if (!isDict(v) || nameOf(v.dict.Type) !== "ObjStm") continue;
      const text = this.data(v).toString("latin1");
      const head = new Reader(text);
      const first = Number(this.at(v.dict.First));
      for (let i = 0; i < Math.min(Number(this.at(v.dict.N)) || 0, 100_000); i++) {
        const id = head.next(), offset = head.next();
        if (typeof id !== "number" || typeof offset !== "number") break;
        const inner = new Reader(text, first + offset).next() as Pdf | undefined;
        if (inner !== undefined && !this.objects.has(id)) this.objects.set(id, inner);
      }
    }
  }
  at(v: Pdf | undefined): Pdf {
    for (let i = 0; i < 10 && v && typeof v === "object" && "ref" in v; i++) v = this.objects.get(v.ref);
    return v ?? null;
  }
  dict(v: Pdf | undefined): Dict { const d = this.at(v); return isDict(d) ? d.dict : {}; }
  data(v: { dict: Dict; stream?: Buffer }): Buffer {
    const filter = this.at(v.dict.Filter);
    let b: Buffer = v.stream ?? Buffer.alloc(0);
    for (const f of (Array.isArray(filter) ? filter : filter ? [filter] : []).map((x) => nameOf(this.at(x)))) {
      if (f !== "FlateDecode" && f !== "Fl") return Buffer.alloc(0);
      const opts = { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: Math.max(1, MOST_UNPACKED - this.unpacked) };
      try { b = inflateSync(b, opts); } catch { try { b = inflateRawSync(b.subarray(2), opts); } catch { return Buffer.alloc(0); } }
      this.unpacked += b.length;
    }
    return b;
  }
  pages(): { dict: Dict; resources: Dict }[] {
    const out: { dict: Dict; resources: Dict }[] = [];
    const seen = new Set<Dict>();
    const walk = (v: Pdf | undefined, above: Dict): void => {
      const d = this.dict(v);
      if (seen.has(d) || seen.size > 5000) return;
      seen.add(d);
      const resources = d.Resources ? this.dict(d.Resources) : above;
      const kids = this.at(d.Kids);
      if (Array.isArray(kids)) for (const k of kids) walk(k, resources);
      else if (nameOf(d.Type) === "Page") out.push({ dict: d, resources });
    };
    for (const v of this.objects.values()) if (isDict(v) && nameOf(v.dict.Type) === "Catalog") walk(v.dict.Pages, {});
    return out;
  }
}

const utf16 = (s: string): string => new TextDecoder("utf-16be").decode(Buffer.from(s, "latin1"));
const code = (s: string): number => [...s].reduce((n, c) => n * 256 + c.charCodeAt(0), 0);

/** What a font's codes stand for, by its own ToUnicode table: the codes' length in bytes, and each one's characters. */
function table(text: string): { width: number; map: Map<number, string> } {
  const map = new Map<number, string>();
  let width = 0;
  const r = new Reader(text);
  let before: Pdf[] = [];
  for (let v = r.next(); r.i < text.length || v !== undefined; v = r.next()) {
    if (v === undefined) { r.i++; continue; }
    if (!(v && typeof v === "object" && "op" in v)) { before.push(v as Pdf); continue; }
    if (v.op === "endcodespacerange") { if (typeof before[0] === "string") width = before[0].length; }
    else if (v.op === "endbfchar") { for (let i = 0; i + 1 < before.length; i += 2) if (typeof before[i] === "string" && typeof before[i + 1] === "string") map.set(code(before[i] as string), utf16(before[i + 1] as string)); }
    else if (v.op === "endbfrange") {
      for (let i = 0; i + 2 < before.length; i += 3) {
        const [from, to, as] = [before[i], before[i + 1], before[i + 2]];
        if (typeof from !== "string" || typeof to !== "string") continue;
        for (let c = code(from), n = 0; c <= code(to) && n < 65_536; c++, n++) {
          if (Array.isArray(as)) { if (typeof as[n] === "string") map.set(c, utf16(as[n] as string)); }
          else if (typeof as === "string" && as.length >= 2) { const base = utf16(as); map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + n)); }
        }
      }
    }
    before = [];
  }
  return { width, map };
}

/** The glyph names a letter's own encoding uses beside plain letters and `uni0000`. */
const GLYPHS: Record<string, string> = {
  space: " ", period: ".", comma: ",", colon: ":", semicolon: ";", hyphen: "-", minus: "-", endash: "\u2013", emdash: "\u2014", slash: "/", parenleft: "(", parenright: ")", at: "@", ampersand: "&", percent: "%", plus: "+", equal: "=",
  numbersign: "#", underscore: "_", question: "?", exclam: "!", quotesingle: "'", quotedbl: '"', quoteright: "\u2019", quoteleft: "\u2018", quotedblleft: "\u201c", quotedblright: "\u201d", quotedblbase: "\u201e", asterisk: "*", section: "\u00a7",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", Euro: "\u20ac", sterling: "\u00a3", dollar: "$", bullet: "\u2022", germandbls: "\u00df", fi: "fi", fl: "fl", ff: "ff", ffi: "ffi",
  adieresis: "\u00e4", odieresis: "\u00f6", udieresis: "\u00fc", Adieresis: "\u00c4", Odieresis: "\u00d6", Udieresis: "\u00dc", eacute: "\u00e9", egrave: "\u00e8", agrave: "\u00e0", aacute: "\u00e1", ccedilla: "\u00e7", ntilde: "\u00f1",
};
const glyph = (n: string): string => GLYPHS[n] ?? (/^[A-Za-z]$/.test(n) ? n : /^uni[0-9A-F]{4}$/.test(n) ? String.fromCharCode(parseInt(n.slice(3), 16)) : "\ufffd");

type Font = (s: string) => string;

function fontOf(pdf: Pdfs, font: Dict): Font {
  const given = pdf.at(font.ToUnicode);
  const composite = nameOf(font.Subtype) === "Type0";
  const encoding = pdf.at(font.Encoding);
  const own = new Map<number, string>();
  const differences = isDict(encoding) ? pdf.at(encoding.dict.Differences) : null;
  if (Array.isArray(differences)) { let c = 0; for (const d of differences) if (typeof d === "number") c = d; else own.set(c++, glyph(nameOf(d) ?? "")); }
  const t = isDict(given) && given.stream ? table(pdf.data(given).toString("latin1")) : null;
  const width = composite ? t?.width || 2 : 1;
  const base = (nameOf(encoding) ?? nameOf(isDict(encoding) ? encoding.dict.BaseEncoding : null)) === "MacRomanEncoding" ? "macintosh" : "windows-1252";
  return (s) => {
    let out = "";
    for (let i = 0; i < s.length; i += width) {
      const c = code(s.slice(i, i + width));
      out += t?.map.get(c) ?? (composite ? "\ufffd" : own.get(c) ?? decodeBytes(Buffer.from([c]), base));
    }
    return out;
  };
}

const MOST_COMMANDS = 2_000_000;

/** Reads a page's commands: each text shown, a new line where the text moves down, a space where it moves along. */
function pageText(pdf: Pdfs, content: Buffer, resources: Dict, fonts: Map<Dict, Font>, budget: { left: number }, most: number, depth = 0): string {
  const r = new Reader(content.toString("latin1"));
  let out = "", font: Font = () => "", args: Pdf[] = [], y: number | null = null;
  const gap = (c: string) => { if (out && !/\s$/.test(out)) out += c; };
  while (budget.left-- > 0 && out.length <= most) {
    const v = r.next();
    if (v === undefined) { if (r.i >= r.s.length) break; r.i++; continue; }
    if (!(v && typeof v === "object" && "op" in v)) { args.push(v as Pdf); continue; }
    const last = args[args.length - 1];
    switch (v.op) {
      case "Tf": {
        const f = pdf.dict(pdf.dict(resources.Font)[nameOf(args[0]) ?? ""]);
        if (!fonts.has(f)) fonts.set(f, fontOf(pdf, f));
        font = fonts.get(f)!;
        break;
      }
      case "Tj": if (typeof last === "string") out += font(last); break;
      case "'": case '"': gap("\n"); if (typeof last === "string") out += font(last); break;
      case "TJ": if (Array.isArray(last)) for (const x of last) { if (typeof x === "string") out += font(x); else if (typeof x === "number" && x < -180) gap(" "); } break;
      case "T*": gap("\n"); break;
      case "Td": case "TD": gap(Math.abs(Number(last)) > 1 ? "\n" : " "); break;
      case "Tm": gap(y === null || Math.abs(Number(last) - y) > 1 ? "\n" : " "); y = Number(last); break;
      case "ET": gap(" "); break;
      case "Do": {
        const x = pdf.at(pdf.dict(resources.XObject)[nameOf(last) ?? ""]);
        if (isDict(x) && nameOf(x.dict.Subtype) === "Form" && depth < 5) { gap("\n"); out += pageText(pdf, pdf.data(x), x.dict.Resources ? pdf.dict(x.dict.Resources) : resources, fonts, budget, most, depth + 1); }
        break;
      }
      // A picture written into the page itself, whose bytes are no commands.
      case "ID": { const end = r.s.indexOf("EI", r.i); r.i = end < 0 ? r.s.length : end + 2; break; }
    }
    args = [];
  }
  return out;
}

/** The first `most` characters of a PDF's text; null when it holds none that can be read. */
export function pdfText(bytes: Buffer, most: number): { text: string; cut: boolean } | null {
  if (!bytes.subarray(0, 1024).includes("%PDF-") || /\/Encrypt\s+\d+\s+\d+\s+R/.test(bytes.toString("latin1"))) return null;
  const pdf = new Pdfs(bytes);
  const fonts = new Map<Dict, Font>();
  const budget = { left: MOST_COMMANDS };
  let text = "";
  for (const { dict, resources } of pdf.pages()) {
    const c = pdf.at(dict.Contents);
    const streams = (Array.isArray(c) ? c : [c]).map((x) => pdf.at(x)).filter(isDict);
    text += `${pageText(pdf, Buffer.concat(streams.flatMap((x) => [pdf.data(x), Buffer.from("\n")])), resources, fonts, budget, 4 * most)}\n\n`;
    if (text.length > most || budget.left <= 0) break;
  }
  text = text.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  const unknown = text.match(/\ufffd/g)?.length ?? 0;
  if (letters < 20 || unknown > letters / 4) return null;
  return { text: text.slice(0, most), cut: text.length > most || budget.left <= 0 };
}

/** The pictures a PDF's pages are made of, for a scan, whose text is only in them: as JPEG, or as plain pixels (PNM). */
export function scansOf(bytes: Buffer): Buffer[] {
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(bytes.toString("latin1"))) return [];
  const pdf = new Pdfs(bytes);
  const out: Buffer[] = [];
  for (const { resources } of pdf.pages()) for (const ref of Object.values(pdf.dict(resources.XObject))) {
    const x = pdf.at(ref);
    if (!isDict(x) || nameOf(x.dict.Subtype) !== "Image" || !x.stream) continue;
    const filter = pdf.at(x.dict.Filter), last = nameOf(pdf.at(Array.isArray(filter) ? filter.at(-1) : filter));
    const [width, height, bits] = [x.dict.Width, x.dict.Height, x.dict.BitsPerComponent].map((v) => Number(pdf.at(v)));
    // A small one is a logo or a line.
    if (!(width! > 300 && height! > 300)) continue;
    if (last === "DCTDecode") { out.push(x.stream); continue; }
    if (last !== "FlateDecode" || isDict(pdf.at(x.dict.DecodeParms))) continue;
    const pixels = pdf.data(x);
    const kind = bits === 1 ? "P4" : pixels.length >= width! * height! * 3 ? "P6" : "P5";
    // A black dot is 1 in P4 and 0 in a PDF.
    out.push(Buffer.concat([Buffer.from(`${kind}\n${width} ${height}\n${bits === 1 ? "" : "255\n"}`), bits === 1 ? Buffer.from(pixels.map((v) => ~v)) : pixels]));
  }
  return out;
}

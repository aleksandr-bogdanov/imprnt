import { createHash } from "node:crypto";
import type { Platform } from "imprnt-hub/plugin";
import { CHARSETS } from "./charsets.ts";
import type { Value } from "./imap.ts";

// What a mail says, read from what its host gives (ML12 ML17 ML19): its header, its parts, and its text as a person
// would see it.

/**
 * A mail's identity: its whole header, which holds the route it was delivered by (ML12). A move or a new number changes
 * none of it, and another sender's copy of its id has another route.
 */
export const printOf = (head: Buffer): string => createHash("sha256").update(head.toString("latin1").replace(/(\r?\n)+$/, "")).digest("hex");

export function decodeBytes(bytes: Uint8Array, charset: string): string {
  const set = charset.trim().toLowerCase().replace(/^cp-?(\d+)$/, "windows-$1").replace(/^x-/, "").replace(/^iso8859/, "iso-8859").replace(/^(iso-8859)-(\d+)-[ie]$/, "$1-$2") || "utf-8";
  const own = CHARSETS[set];
  if (own) return Array.from(bytes, (b) => b < 128 ? String.fromCharCode(b) : own[b - 128]!).join("");
  try { return new TextDecoder((set === "us-ascii" ? "utf-8" : set) as Bun.Encoding).decode(bytes); } catch { return new TextDecoder("utf-8").decode(bytes); }
}

const quotedPrintable = (s: string): Buffer => Buffer.from(s.replace(/[ \t]+(?=\r?\n)/g, "").replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");

/** A part's bytes as they were before its encoding for the way. */
export const decodePart = (raw: Buffer, encoding: string): Buffer =>
  /^base64$/i.test(encoding) ? Buffer.from(raw.toString("latin1").replace(/[^A-Za-z0-9+/]/g, ""), "base64") : /^quoted-printable$/i.test(encoding) ? quotedPrintable(raw.toString("latin1")) : raw;

/** The first `n` characters of a stranger's or a model's words, never half of one: the database takes no half. */
export const cut = (s: string, n: number): string => s.slice(0, n).replace(/\p{Cs}/gu, "");

/** The most of one header line that is read: more than any person writes, less than one built to be slow. */
const MOST_LINE = 8_000;

/** A header's words, its encoded ones read (RFC 2047); a header sent as plain bytes is read as UTF-8. */
export function headerWords(raw: string): string {
  const joined = raw.slice(0, MOST_LINE).replace(/(=\?[^?]+\?[bqBQ]\?[^?]*\?=)\s+(?==\?)/g, "$1");
  // Two encoded words may split one character between them, so neighbours in one set are read together.
  const read = joined.replace(/(?:=\?[^?]+\?[bqBQ]\?[^?]*\?=)+/g, (run) => {
    const parts: { set: string; bytes: Buffer }[] = [];
    for (const [, set = "", how = "", text = ""] of run.matchAll(/=\?([^?*]+)(?:\*[^?]*)?\?([bqBQ])\?([^?]*)\?=/g)) {
      const bytes = how.toLowerCase() === "b" ? Buffer.from(text, "base64") : quotedPrintable(text.replace(/_/g, " "));
      const last = parts[parts.length - 1];
      if (last && last.set.toLowerCase() === set.toLowerCase()) last.bytes = Buffer.concat([last.bytes, bytes]);
      else parts.push({ set, bytes });
    }
    return Buffer.from(parts.map((p) => decodeBytes(p.bytes, p.set)).join(""), "utf8").toString("latin1");
  });
  return tidy(new TextDecoder().decode(Buffer.from(read, "latin1")));
}

/** One line of a stranger's words: no line ends, no marks that hide or turn text around. */
export const tidy = (s: string): string => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\p{Cf}\u034f\u115f\u1160\u3164]/gu, "").replace(/\s+/g, " ").trim();

export type Headers = Map<string, string[]>;

/** A header's lines by name, in lower case, each as sent and unfolded, top first. */
export function headersOf(head: Buffer): Headers {
  const out: Headers = new Map();
  for (const l of head.toString("latin1").replace(/\0/g, "").replace(/\r?\n(?=[ \t])/g, "").split(/\r?\n/)) {
    const at = l.indexOf(":");
    if (at <= 0) continue;
    const name = l.slice(0, at).trim().toLowerCase();
    const same = out.get(name);
    if (same) same.push(l.slice(at + 1).trim()); else out.set(name, [l.slice(at + 1).trim()]);
  }
  return out;
}

export interface Address { name: string; address: string }

/** The addresses of a From or a To line, in order (RFC 5322); a comma inside quotes or a comment ends none. */
export function addresses(raw: string): Address[] {
  const out: Address[] = [];
  raw = raw.slice(0, MOST_LINE);
  let quote = false, angle = "", inAngle = false, words = "", depth = 0;
  const end = () => {
    const address = (angle || words).trim().replace(/\s+/g, "");
    if (address.includes("@")) out.push({ name: angle ? headerWords(words) : "", address: tidy(address) });
    angle = ""; words = "";
  };
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quote) { if (c === "\\") words += raw[++i] ?? ""; else if (c === '"') quote = false; else words += c; }
    else if (depth) { if (c === "(") depth++; else if (c === ")") depth--; }
    else if (inAngle) { if (c === ">") inAngle = false; else angle += c; }
    else if (c === '"') quote = true;
    else if (c === "(") depth++;
    else if (c === "<") { inAngle = true; angle = ""; }
    else if (c === ",") end();
    else if (c === ";") end();
    else if (c === ":") words = "";
    else words += c;
  }
  end();
  return out;
}

export interface Envelope {
  sender: Address; subject: string; date: Date | null; messageId: string | null;
  /** The mails this one answers, by their ids, the newest last. */
  refs: string[]; replyTo: string | null;
  /** What the host's own check of the sender found (ML19); unknown when it wrote none, none when the Hub can read no check of that host at all. */
  proof: Proof;
  /** Whether its sender takes a one-press unsubscribe (RFC 8058): the address for it, else null. */
  leave: string | null;
  /** False for a draft or a sent mail of the mailbox's own (ML11). */
  received: boolean;
}
export type Proof = "proven" | "failed" | "unknown" | "none";

/** A mail's ids, each at a length the store and its indexes take: a longer one is known by its hash. */
const ids = (s: string | undefined): string[] => ((s ?? "").slice(0, MOST_LINE).match(/<[^<>\s]+>/g) ?? []).map((id) => id.length > 250 ? `<${createHash("sha256").update(id).digest("hex")}>` : id);

/**
 * What each host calls itself in the lines it writes about its check of a sender (RFC 8601), above every line the mail
 * brought. The first of each is the one that wrote its DMARC result. At any other host no check can be read, so no sender is proven there and none is doubted for that.
 */
const CHECKERS: Record<string, string[]> = {
  "imap.mail.me.com": ["dmarc.icloud.com", "bimi.icloud.com", "arc.icloud.com", "dkim-verifier.icloud.com", "spf.icloud.com"],
  "imap.gmail.com": ["mx.google.com"],
};

/**
 * Whether the host found the sender to be who the mail says (ML19). Only its own lines count, up to the first of another
 * name, since a sender can write such lines too, and a mail moved here from another host has that one's on top. Only its
 * DMARC result speaks for the address a person sees, and only for a mail with 1 sender.
 */
function proofOf(h: Headers, host: string): Proof {
  const names = CHECKERS[host];
  if (!names) return "none";
  // Quoted words and comments are the sender's to fill.
  const lines = (h.get("authentication-results") ?? []).map((l) => l.slice(0, MOST_LINE).replace(/"(?:[^"\\]|\\.)*"/g, "").replace(/\([^()]*\)/g, "").toLowerCase().split(";").map((p) => p.trim()));
  for (const [name = "", ...results] of lines) {
    if (!names.includes(name.split(/\s/)[0]!)) return "unknown";
    if (name.split(/\s/)[0] !== names[0]) continue;
    const dmarc = results.find((p) => /^dmarc\s*=/.test(p)) ?? "", said = /^dmarc\s*=\s*(\w+)/.exec(dmarc)?.[1];
    if (said === "fail") return "failed";
    const from = h.get("from") ?? [], all = addresses(from[0] ?? "");
    const domain = /\sheader\.from\s*=\s*([a-z0-9.-]+)/.exec(dmarc)?.[1];
    return said === "pass" && from.length === 1 && all.length === 1 && all[0]!.address.toLowerCase().endsWith(`@${domain}`) ? "proven" : "unknown";
  }
  return "unknown";
}

/** An address as it is stored, matched and shown: only a plain one, so that none can pass for a link. */
const plainAddress = (a: string): string => /^[\p{L}\p{N}._+'&=-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.)+[\p{L}\p{N}-]{2,63}$/u.test(a) ? a : "";
/** A stranger's name for a person or a file: 1 line with no link and no mark a chat would read. */
const plainName = (s: string): string => cutLinks(s).replace(/\(link to ([^)]*)\)/g, "$1").replace(/[*`~|<>[\]\\]/g, "").trim();
/** Words a chat makes no link of, though they hold a host's name. */
export const unlinked = (s: string): string => s.replace(/(?<=[\p{L}\p{N}])\.(?=\p{L}{2,})/gu, ".\u2060");

/** What a mail's header says, each value cleaned and at a length the store takes: nothing else reads the raw one (ML19). `host` is whose check of the sender counts. */
export function envelope(head: Buffer, own: string[], host: string): Envelope {
  const h = headersOf(head);
  const one = (name: string) => h.get(name)?.[0];
  const by = addresses(one("from") ?? "")[0] ?? addresses(one("sender") ?? "")[0] ?? { name: headerWords(one("from") ?? ""), address: "" };
  const sender = { name: plainName(by.name), address: plainAddress(by.address) };
  const date = new Date((one("date") ?? "").slice(0, 200).replace(/\([^)]*\)/g, "").trim());
  const mine = own.some((a) => a.toLowerCase() === sender.address.toLowerCase());
  const leave = /^\s*list-unsubscribe\s*=\s*one-click\s*$/i.test(one("list-unsubscribe-post") ?? "") ? /<(https:\/\/[^>\s]{1,2000})>/i.exec((one("list-unsubscribe") ?? "").slice(0, MOST_LINE))?.[1] ?? null : null;
  return {
    sender, subject: cutLinks(headerWords(one("subject") ?? "")), date: isNaN(date.getTime()) ? null : date, messageId: ids(one("message-id"))[0] ?? null,
    refs: [...new Set([...ids(one("references")), ...ids(one("in-reply-to"))])], replyTo: plainAddress(addresses(one("reply-to") ?? "")[0]?.address ?? "") || null,
    proof: proofOf(h, host), leave, received: !mine || h.has("received"),
  };
}

export interface Part { section: string; type: string; charset: string; encoding: string; name: string | null; size: number; attached: boolean }

const text = (v: Value | undefined): string => v === null || v === undefined || Array.isArray(v) ? "" : typeof v === "string" ? v : v.toString("latin1");
/** A part's parameters; a name written in pieces or in a set of its own (RFC 2231) is put together. */
function params(v: Value | undefined): Map<string, string> {
  const flat = new Map<string, string>();
  if (Array.isArray(v)) for (let i = 0; i + 1 < v.length; i += 2) flat.set(text(v[i]).toLowerCase(), text(v[i + 1]));
  const out = new Map<string, string>();
  for (const [k, value] of flat) if (!k.includes("*")) out.set(k, headerWords(value));
  for (const base of new Set([...flat.keys()].filter((k) => k.includes("*")).map((k) => k.split("*")[0]!))) {
    const pieces = [...flat].filter(([k]) => k.startsWith(`${base}*`)).sort(([a], [b]) => (Number(a.split("*")[1]) || 0) - (Number(b.split("*")[1]) || 0));
    const all = pieces.map(([k, s]) => k.endsWith("*") ? s : s.replace(/%/g, "%25")).join("");
    const m = /^([^']*)'[^']*'(.*)$/s.exec(all);
    const bytes = Buffer.from((m ? m[2]! : all).replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
    out.set(base, tidy(decodeBytes(bytes, m?.[1] || "utf-8")));
  }
  return out;
}

/** A mail's parts from its BODYSTRUCTURE (RFC 3501, 7.4.2), each with the number its host knows it by. */
/** Up to what size on the way a picture within a mail's text is taken for decoration. */
const SMALL_PICTURE = 27_000;
export function partsOf(structure: Value): { part: Part; alternative: string | null }[] {
  const out: { part: Part; alternative: string | null }[] = [];
  const walk = (v: Value, at: string, alternative: string | null): void => {
    if (!Array.isArray(v)) return;
    if (Array.isArray(v[0])) {
      const end = v.findIndex((x) => !Array.isArray(x)), kids = end < 0 ? v : v.slice(0, end);
      const kind = text(v[kids.length]).toLowerCase();
      kids.forEach((k, i) => walk(k, at ? `${at}.${i + 1}` : String(i + 1), kind === "alternative" ? at || "0" : alternative));
      return;
    }
    const type = `${text(v[0])}/${text(v[1])}`.toLowerCase();
    const own = params(v[2]);
    // Where the disposition stands depends on the kind of part: a text also has its lines, a mail its envelope and structure.
    const rest = v.slice(type.startsWith("text/") ? 8 : type === "message/rfc822" ? 10 : 7);
    const disposition = rest.find((x) => Array.isArray(x) && /^(attachment|inline)$/i.test(text(x[0]))) as Value[] | undefined;
    const said = params(disposition?.[1]).get("filename") ?? own.get("name"), name = said === undefined ? null : plainName(said).slice(-200);
    const attached = /^attachment$/i.test(text(disposition?.[0])) || !type.startsWith("text/") || (name !== null && !/^text\/(plain|html)$/.test(type));
    // A small picture the text itself shows is a logo or a line. A larger one may be a screenshot, which says something.
    if (type.startsWith("image/") && Number(text(v[6])) < SMALL_PICTURE && text(v[3]) && !/^attachment$/i.test(text(disposition?.[0]))) return;
    out.push({ part: { section: at || "1", type, charset: own.get("charset") ?? "", encoding: text(v[5]), name, size: Number(text(v[6])) || 0, attached }, alternative });
  };
  walk(structure, "", null);
  return out;
}

/** The parts that hold a mail's text, in order: of one text in two forms, the one a mail program shows. */
export function textParts(all: { part: Part; alternative: string | null }[]): Part[] {
  const texts = all.filter(({ part }) => !part.attached && /^text\/(plain|html)$/.test(part.type));
  const html = new Set(texts.filter((t) => t.alternative && t.part.type === "text/html").map((t) => t.alternative));
  return texts.filter((t) => !t.alternative || !html.has(t.alternative) || t.part.type === "text/html").map((t) => t.part);
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", pound: "£", copy: "©", reg: "®", trade: "™", hellip: "…", ndash: "–", mdash: "—",
  lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„", laquo: "«", raquo: "»", bull: "•", middot: "·", sect: "§", deg: "°", shy: "", zwnj: "", zwj: "",
  auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", eacute: "é", egrave: "è", ecirc: "ê", agrave: "à", aacute: "á", acirc: "â",
  ccedil: "ç", ntilde: "ñ", oacute: "ó", iacute: "í", uacute: "ú", ocirc: "ô", icirc: "î", aring: "å", oslash: "ø", aelig: "æ",
};
const entities = (s: string): string => s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]*));?/g, (all, d: string, x: string, name: string) => {
  if (name) return ENTITIES[name] ?? all;
  const n = d ? Number(d) : parseInt(x, 16);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});

const UNSEEN = new Set(["script", "style", "head", "title", "template", "noscript", "svg"]);
const LINES = new Set(["div", "tr", "li", "table", "section", "article", "header", "footer"]);
/** Those a mail program also leaves space around. */
const SPACED = new Set(["p", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "hr", "pre"]);
/** Signs for a space around and a <br>, until it is known what they come to together. */
const SPACE = "\x01", BREAK = "\x02";
/** How deep rows of tables are followed: a mail built of more is not worth its time. */
const MOST_ROWS = 50;

/** One row's cells: side by side, line for line, when each is as short as in a list of prices, else one under the other. */
function rowText(cells: string[]): string {
  const full = cells.filter((c) => /[^ \n\x01\x02]/.test(c));
  if (full.length < 2) return full[0] ?? "";
  const lines = full.map((c) => c.split(/[\n\x01\x02]/).map((l) => l.trim()).filter(Boolean)), most = Math.max(...lines.map((l) => l.length));
  return most > 3 ? full.join("\n") : Array.from({ length: most }, (_, i) => lines.flatMap((l) => l[i] ?? []).join(" ")).join("\n");
}

/** A page's lines as it shows them: any number of boxes end 1 line, and only a space around or an empty line of its own leaves one free. */
const linesOf = (s: string): string => s.replace(/[ \n\x01\x02]+/g, (run) => {
  const first = run.indexOf(BREAK), line = run.indexOf("\n");
  if (run.includes(SPACE) || (first >= 0 && ((line >= 0 && line < first) || run.includes(BREAK, first + 1)))) return "\n\n";
  return first >= 0 || line >= 0 ? "\n" : " ";
});
const HIDDEN = /display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|(?:max-height|opacity)\s*:\s*0+(?:\.0+)?(?:px|pt|em|rem|%)?\s*(?:;|!|$)/i;
const SIZE = /(?:^|[;\s])font-size\s*:\s*([^;!]+)/gi, NO_SIZE = /^0+(?:\.0+)?(?:px|pt|em|rem|%)?\s*$/i;

interface Tag { from: number; to: number; name: string; closes: boolean; attributes: string; /** The tag that ends this one, by its place in the list. */ end: number }

/** A page's tags and comments in one walk, however broken the page is: a stranger's mail may be built to be slow. */
function tagsOf(html: string): Tag[] {
  const out: Tag[] = [];
  const open = new Map<string, number[]>();
  for (let at = html.indexOf("<"); at >= 0; at = html.indexOf("<", at + 1)) {
    let to: number;
    if (html.startsWith("<!--", at)) { const e = html.indexOf("-->", at + 4); to = e < 0 ? html.length : e + 3; }
    else {
      if (!/[A-Za-z/!?]/.test(html[at + 1] ?? "")) continue;
      const first = html.indexOf(">", at);
      if (first < 0) break;
      let quote = "";
      for (to = at + 1; to < html.length && (quote || html[to] !== ">"); to++) if (quote ? html[to] === quote : /["']/.test(html[to]!)) quote = quote ? "" : html[to]!;
      // A quote that never ends would take the rest of the mail with it.
      to = (to < html.length ? to : first) + 1;
    }
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9:]*)([^]*)>$/.exec(html.slice(at, to));
    const tag: Tag = { from: at, to, name: m?.[2]!.toLowerCase() ?? "", closes: m?.[1] === "/", attributes: m?.[3] ?? "", end: -1 };
    if (tag.name) {
      const same = open.get(tag.name) ?? [];
      open.set(tag.name, same);
      if (!tag.closes) same.push(out.length);
      else if (same.length) out[same.pop()!]!.end = out.length;
    }
    out.push(tag);
    at = to - 1;
  }
  return out;
}

/** The words an HTML mail shows a person: no hidden text, no comments, no addresses behind its links or pictures. */
export function htmlText(html: string): string {
  const tags = tagsOf(html);
  // Text of size 0 is not seen, but a child with a size of its own is: newsletters set 0 on their columns to close the gaps between them.
  const sizes: { end: number; none: boolean }[] = [];
  // The rows it is in now, each with its cells so far; the first is the page itself.
  const rows: { end: number; cells: string[] }[] = [{ end: Infinity, cells: [""] }];
  const add = (s: string) => { const c = rows.at(-1)!.cells; c[c.length - 1] += s; };
  html = html.replace(/[\x01\x02]/g, "");
  let at = 0;
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i]!;
    if (!sizes.at(-1)?.none) add(html.slice(at, t.from).replace(/\s+/g, " "));
    while (sizes.length && sizes.at(-1)!.end <= i) sizes.pop();
    at = t.to;
    while (rows.at(-1)!.end <= i) { const text = rowText(rows.pop()!.cells); add(text); }
    if (LINES.has(t.name)) add("\n");
    else if (SPACED.has(t.name)) add(SPACE);
    else if (t.name === "br") add(BREAK);
    else if (t.name === "td" || t.name === "th") { if (rows.length > 1 && !t.closes) rows.at(-1)!.cells.push(""); else add(" "); }
    // One that never ends hides nothing, so no broken mail loses its text.
    if (!t.name || t.closes || t.end < 0) continue;
    const style = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(t.attributes);
    const css = entities(style?.[1] ?? style?.[2] ?? "");
    if (!UNSEEN.has(t.name) && !HIDDEN.test(css) && !/(?:^|\s)hidden(?:\s|=|$)/i.test(t.attributes)) {
      const size = [...css.matchAll(SIZE)].at(-1)?.[1];
      if (size !== undefined) sizes.push({ end: t.end, none: NO_SIZE.test(size.trim()) });
      if (t.name === "tr" && rows.length <= MOST_ROWS) rows.push({ end: t.end, cells: [""] });
      continue;
    }
    i = t.end;
    at = tags[i]!.to;
  }
  while (rows.length > 1) { const text = rowText(rows.pop()!.cells); add(text); }
  add(html.slice(at).replace(/\s+/g, " "));
  return entities(linesOf(rows[0]!.cells[0]!));
}

/** The hosts a text's or a page's links lead to, in order. */
export function linkHosts(text: string): string[] {
  return [...new Set([...text.slice(0, 500_000).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?=[/:?#\s"'<>)]|$)/gi)].map((m) => m[1]!.toLowerCase()))];
}
/** A text with each link cut to its host: that says where it leads, and the rest of one only takes room. */
export const cutLinks = (s: string): string => s.replace(/[a-z][a-z0-9+.-]{0,20}:\/\/([^\s/?#<>"')\]]*)[^\s<>"')\]]*/gi, (_, host: string) => `(link to ${host.replace(/^.*@/, "")})`)
  // One with no scheme, which mail programs open all the same.
  .replace(/(?<![\w@.:/-])((?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24})(?::\d+)?[/?][^\s<>"')\]]+/gi, "(link to $1)");

/** A text with its marks that hide or turn words taken out, and no run of empty lines. */
export const plainText = (s: string): string =>
  s.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "").replace(/[\p{Cf}\u034f\u115f\u1160\u3164]/gu, "").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/** Words in bold, where the platform takes them so. */
export const bold = (platform: Platform, s: string): string => platform === "discord" ? `**${s.replace(/\*/g, "")}**` : s;

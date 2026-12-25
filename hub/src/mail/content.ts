import type { SQL } from "bun";
import { wordsOf } from "./apart.ts";
import type { Imap, Spot } from "./imap.ts";
import type { MailRow } from "./boxes.ts";
import { createHash } from "node:crypto";
import { canRun } from "./files.ts";
import { cut as cutTo, cutLinks, decodePart, partsOf, textParts, type Part } from "./parse.ts";
import { line, type Line } from "../text/catalog.ts";

// A mail's text as a person would see it, with the text of its attachments, fetched fresh from the
// mailbox each time it is needed (ML17 ML18 ML26).

export interface Attachment { name: string; size: number; section: string; type: string; encoding: string; /** False when nothing of it was read. */ read: boolean; /** It opens only with a password. */ locked: boolean; /** It can only be run, so it is named and never opened. */ runs: boolean }
export interface Content { text: string; cut: boolean; attachments: Attachment[]; /** The text of each attachment that has one. */ files: { name: string; text: string; cut: boolean }[]; /** The hosts its links lead to. */ links: string[] }

/** Where a mail's keys stand, by their places in each of its texts, the mail's own first (ML56). `print` tells whether the texts are still the ones it was made for. */
export interface Mask { print: string; at: [number, number][][] }
const textsOf = (c: Content): string[] => [c.text, ...c.files.map((f) => f.text)];
const printOf = (c: Content): string => createHash("sha256").update(textsOf(c).map((t) => t.slice(0, 1_000)).join("\n")).digest("hex");

/** Finds keys as the reader named them, also with spaces or hyphens a person reads over. */
export const keyPattern = (key: string): RegExp => new RegExp([...key.replace(/[\s-]/g, "")].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("[\\s-]?"), "gi");
export function maskOf(c: Content, keys: string[]): Mask {
  return { print: printOf(c), at: textsOf(c).map((t) => keys.flatMap((k) => [...t.matchAll(keyPattern(k))].map((m): [number, number] => [m.index, m[0].length]))) };
}
/** A mail's texts with its keys taken out; null when they changed since, so nobody can tell where the keys are now. */
export function masked(c: Content, mask: Mask): Content | null {
  if (printOf(c) !== mask.print) return null;
  const out = (t: string, at: [number, number][]) => [...at].sort((a, b) => b[0] - a[0]).reduce((s, [from, n]) => s.slice(0, from) + line("mailKeyOut") + s.slice(from + n), t);
  return { ...c, text: out(c.text, mask.at[0] ?? []), files: c.files.map((f, i) => ({ ...f, text: out(f.text, mask.at[i + 1] ?? []) })) };
}

/** The most characters of 1 mail's text a model gets (ML17). */
export const MOST_TEXT = 20_000;
/** The most bytes one text part is fetched with: more than any text a person wrote, less than a mail built to be slow. */
const MOST_TEXT_BYTES = 1024 * 1024;
const BEGINNING_BYTES = 16 * 1024;
/** The largest attachment that is opened (ML17). */
export const MOST_FILE_BYTES = 20 * 1024 * 1024;
/** Base64's own share, with its line ends, of a part's size on the way. */
const BASE64 = 0.73;

const bytesOf = (p: Part): number => /^base64$/i.test(p.encoding) ? Math.round(p.size * BASE64) : p.size;

/** How long the reading of one mail's texts may take in all: a scan of many pages takes seconds on a small machine. */
const MOST_MS = 180_000;

/** Where a mail lies now, the inbox first and Gmail's All Mail last; null when it is nowhere the Hub looks. `path` asks about that folder alone. */
export async function placeOf(sql: SQL, mail: number, path: string | null = null): Promise<(Spot & { role: string | null }) | null> {
  const [row] = await sql`select p.path, p.uid, f.validity, f.role from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${mail} and (${path}::text is null or p.path = ${path})
                          order by case f.role when 'inbox' then 0 when 'all' then 2 else 1 end, p.path limit 1` as (Spot & { role: string | null })[];
  return row ? { ...row, uid: Number(row.uid), validity: Number(row.validity) } : null;
}

/** What a part its sender gave no name is called, so its kind is known. */
const BARE: Record<string, string> = { "text/calendar": "invite.ics", "text/csv": "table.csv", "application/pdf": "document.pdf", "image/png": "picture.png", "image/jpeg": "picture.jpg", "message/rfc822": "mail.eml" };

/** Reads one mail, at most `most` characters of its text and as many of its attachments' together; not `whole`, only how its text begins. Null when it is not there any more. */
export async function contentOf(imap: Imap, at: Spot, most: number, sees: string | null, whole = true): Promise<Content | null> {
  const structure = await imap.structure(at);
  if (structure === null) return null;
  const parts = partsOf(structure);
  const bytes = whole ? MOST_TEXT_BYTES : BEGINNING_BYTES;
  const until = performance.now() + MOST_MS;
  const time = () => until - performance.now();
  let text = "", cut = false;
  const links: string[] = [];
  for (const p of textParts(parts)) {
    const read = time() > 0 ? await wordsOf({ kind: "text", encoding: p.encoding, type: p.type, charset: p.charset }, await imap.part(at, p.section, bytes), time()) : null;
    cut ||= !read || p.size > bytes;
    links.push(...read?.links ?? []);
    text += `${read?.text ?? ""}\n\n`;
    if (text.length > most || !read) break;
  }
  text = text.trim();
  const attachments = parts.filter((p) => p.part.attached).map(({ part: p }): Attachment => ({ name: p.name ?? BARE[p.type] ?? p.type, size: bytesOf(p), section: p.section, type: p.type, encoding: p.encoding, read: false, locked: false, runs: canRun(p.name ?? "") }));
  const files: Content["files"] = [];
  let left = whole ? most : 0;
  for (const a of attachments) {
    if (left <= 0 || time() <= 0 || a.runs || a.size > MOST_FILE_BYTES) continue;
    const found = await wordsOf({ kind: "file", name: a.name, encoding: a.encoding, most: left, sees }, await sent(imap, at, a), time());
    if (!found) continue;
    a.locked = found.locked === true;
    if (!found.text) continue;
    a.read = true;
    left -= found.text.length;
    files.push({ name: a.name, text: cutTo(found.text, most), cut: found.cut });
    links.push(...found.links ?? []);
  }
  return { text: cutTo(text, most), cut: cut || text.length > most, attachments, files, links: [...new Set(links)] };
}

const sent = (imap: Imap, at: Spot, a: Attachment): Promise<Buffer> => imap.part(at, a.section, Math.ceil(MOST_FILE_BYTES / BASE64) + 1024);
export const attachmentBytes = async (imap: Imap, at: Spot, a: Attachment): Promise<Buffer> => decodePart(await sent(imap, at, a), a.encoding);

/** Whether a file may show one of its mail's keys: one is in its words, or nobody could read them all (ML56). One that is locked shows nothing. */
export function mayShowKey(c: Content, m: Pick<MailRow, "mask" | "answer">, a: Attachment): boolean {
  const { mask } = m, link = m.answer?.key === "link";
  if ((!mask && !link) || a.locked) return false;
  const i = c.files.findIndex((f) => f.name === a.name);
  // A link that signs in has no place in a mask: any link in the file may be it.
  if (link && (i < 0 || /https?:|\(link to /i.test(c.files[i]!.text))) return true;
  if (!mask) return false;
  return i < 0 || c.files[i]!.cut || (mask.at[i + 1] ?? []).length > 0 || printOf(c) !== mask.print || c.files.filter((f) => f.name === a.name).length > 1;
}

/** A size as a person reads it. */
export const sizeWords = (bytes: number): Line => bytes >= 1024 ** 3 ? line("mailSizeGb", { size: (bytes / 1024 ** 3).toFixed(1) }) : bytes >= 1024 * 1024 ? line("mailSizeMb", { size: (bytes / 1024 / 1024).toFixed(1) }) : line("mailSizeKb", { size: Math.max(1, Math.round(bytes / 1024)) });

/**
 * A mail's own words as an agent is given them (ML14 ML27): each line of it carries the mark of another's text, so no
 * line of a mail can pass for the Hub's, whatever it says.
 */
export function markedMail(m: Pick<MailRow, "sender_name" | "sender" | "subject" | "arrived_at" | "proof">, c: Content): string {
  const all = [
    line("mailDataFrom", { sender: m.sender_name, address: m.sender }), line("mailDataSubject", { subject: cutLinks(m.subject) }), line("mailDataDate", { date: new Date(m.arrived_at).toISOString().slice(0, 16).replace("T", " ") }),
    ...(m.proof === "proven" || m.proof === "none" ? [] : [line("mailDataUnconfirmed")]),
    ...c.attachments.map((a) => line(a.locked ? "mailDataAttachmentLocked" : a.read ? "mailDataAttachmentRead" : a.runs ? "mailDataAttachmentRuns" : "mailDataAttachment", { name: a.name, size: sizeWords(a.size) })),
    "", c.text || line("mailDataNoText"), ...(c.cut ? [line("mailDataCut")] : []),
    ...c.files.flatMap((p) => ["", line("mailDataFile", { name: p.name }), p.text, ...(p.cut ? [line("mailDataCut")] : [])]),
  ];
  return marked(all.join("\n"));
}
export const marked = (text: string): string => text.split(/\r\n|[\n\r\u0085\u2028\u2029]/).map((l) => `${line("agentTextMark")} ${l}`).join("\n");

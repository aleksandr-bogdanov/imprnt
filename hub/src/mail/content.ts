import type { SQL } from "bun";
import { wordsOf } from "./apart.ts";
import type { Imap, Spot } from "./imap.ts";
import type { MailRow } from "./boxes.ts";
import { cut as cutTo, decodePart, partsOf, textParts, type Part } from "./parse.ts";
import { line, type Line } from "../text/catalog.ts";

// A mail's text as a person would see it, with its PDFs' text and its other attachments by name, fetched fresh from the
// mailbox each time it is needed (ML17 ML18 ML26).

export interface Attachment { name: string; size: number; section: string; type: string; encoding: string; /** False when nothing of it was read. */ read: boolean }
export interface Content { text: string; cut: boolean; attachments: Attachment[]; /** The text of each PDF that has one. */ pdfs: { name: string; text: string; cut: boolean }[] }

/** The most bytes one text part is fetched with: more than any text a person wrote, less than a mail built to be slow. */
const MOST_TEXT_BYTES = 1024 * 1024;
const BEGINNING_BYTES = 16 * 1024;
/** The largest PDF that is opened (ML17). */
export const MOST_PDF_BYTES = 20 * 1024 * 1024;
/** Base64's own share, with its line ends, of a part's size on the way. */
const BASE64 = 0.73;

const bytesOf = (p: Part): number => /^base64$/i.test(p.encoding) ? Math.round(p.size * BASE64) : p.size;

/** How long the reading of one mail's texts may take in all: a scan of many pages takes seconds on a small machine. */
const MOST_MS = 20_000;

/** Where a mail lies now, the inbox first and Gmail's All Mail last; null when it is nowhere the Hub looks. `path` asks about that folder alone. */
export async function placeOf(sql: SQL, mail: number, path: string | null = null): Promise<(Spot & { role: string | null }) | null> {
  const [row] = await sql`select p.path, p.uid, f.validity, f.role from mail_places p join mail_folders f on f.mailbox = p.mailbox and f.path = p.path where p.mail = ${mail} and (${path}::text is null or p.path = ${path})
                          order by case f.role when 'inbox' then 0 when 'all' then 2 else 1 end, p.path limit 1` as (Spot & { role: string | null })[];
  return row ? { ...row, uid: Number(row.uid), validity: Number(row.validity) } : null;
}

/** Reads one mail, at most `most` characters of its text and as many of its PDFs' together; not `whole`, only how its text begins. Null when it is not there any more. */
export async function contentOf(imap: Imap, at: Spot, most: number, whole = true): Promise<Content | null> {
  const structure = await imap.structure(at);
  if (structure === null) return null;
  const parts = partsOf(structure);
  const bytes = whole ? MOST_TEXT_BYTES : BEGINNING_BYTES;
  const until = performance.now() + MOST_MS;
  const time = () => until - performance.now();
  let text = "", cut = false;
  for (const p of textParts(parts)) {
    const read = time() > 0 ? await wordsOf({ kind: "text", encoding: p.encoding, type: p.type, charset: p.charset }, await imap.part(at, p.section, bytes), time()) : null;
    cut ||= !read || p.size > bytes;
    text += `${read?.text ?? ""}\n\n`;
    if (text.length > most || !read) break;
  }
  text = text.trim();
  const attachments = parts.filter((p) => p.part.attached).map(({ part: p }): Attachment => ({ name: p.name ?? p.type, size: bytesOf(p), section: p.section, type: p.type, encoding: p.encoding, read: false }));
  const pdfs: Content["pdfs"] = [];
  let left = whole ? most : 0;
  for (const a of attachments) {
    if (left <= 0 || time() <= 0 || a.size > MOST_PDF_BYTES || !(a.type === "application/pdf" || /\.pdf$/i.test(a.name))) continue;
    const found = await wordsOf({ kind: "pdf", encoding: a.encoding, most: left }, await sent(imap, at, a), time());
    if (!found) continue;
    a.read = true;
    left -= found.text.length;
    pdfs.push({ name: a.name, text: cutTo(found.text, most), cut: found.cut });
  }
  return { text: cutTo(text, most), cut: cut || text.length > most, attachments, pdfs };
}

const sent = (imap: Imap, at: Spot, a: Attachment): Promise<Buffer> => imap.part(at, a.section, Math.ceil(MOST_PDF_BYTES / BASE64) + 1024);
export const attachmentBytes = async (imap: Imap, at: Spot, a: Attachment): Promise<Buffer> => decodePart(await sent(imap, at, a), a.encoding);

/** A size as a person reads it. */
export const sizeWords = (bytes: number): Line => bytes >= 1024 ** 3 ? line("mailSizeGb", { size: (bytes / 1024 ** 3).toFixed(1) }) : bytes >= 1024 * 1024 ? line("mailSizeMb", { size: (bytes / 1024 / 1024).toFixed(1) }) : line("mailSizeKb", { size: Math.max(1, Math.round(bytes / 1024)) });

/**
 * A mail's own words as an agent is given them (ML14 ML27): each line of it carries the mark of another's text, so no
 * line of a mail can pass for the Hub's, whatever it says.
 */
export function markedMail(m: Pick<MailRow, "sender_name" | "sender" | "subject" | "arrived_at" | "confirmed">, c: Content): string {
  const all = [
    line("mailDataFrom", { sender: m.sender_name, address: m.sender }), line("mailDataSubject", { subject: m.subject }), line("mailDataDate", { date: new Date(m.arrived_at).toISOString().slice(0, 16).replace("T", " ") }),
    ...(m.confirmed ? [] : [line("mailDataUnconfirmed")]),
    ...c.attachments.map((a) => line(a.read ? "mailDataAttachmentRead" : "mailDataAttachment", { name: a.name, size: sizeWords(a.size) })),
    "", c.text || line("mailDataNoText"), ...(c.cut ? [line("mailDataCut")] : []),
    ...c.pdfs.flatMap((p) => ["", line("mailDataPdf", { name: p.name }), p.text, ...(p.cut ? [line("mailDataCut")] : [])]),
  ];
  return marked(all.join("\n"));
}
export const marked = (text: string): string => text.split(/\r\n|[\n\r\u0085\u2028\u2029]/).map((l) => `${line("agentTextMark")} ${l}`).join("\n");

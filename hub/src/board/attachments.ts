import type { SQL } from "bun";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { linkFree, type Home } from "../home.ts";
import { line, type LineKey } from "../text/catalog.ts";

// A message's attachments on a chat's page (BD73): what the person sent, kept on disk (VN32), and what the chat sent
// back, kept in the store with its answer (VN26). Each is found again by its message and its chat, never by a path
// from a request, and only a picture a browser draws is ever served as one, so no file opens as a page of the Board.

/** A picture is drawn in the history; anything else, a voice note too, is a row with its name, kind and size. */
export type AttachmentKind = "image" | "voice" | "file";

export interface Attachment {
  /** `in-` and a received file's id, or `out-` and the id of a file the chat sent. */
  id: string;
  /** The history row it shows on, and whether under the person's words or under the answer. */
  message: number;
  side: "in" | "out";
  name: string;
  kind: AttachmentKind;
  size: number;
}

/** The pictures every browser and the Mac draw, by their bytes' own signature; null for any other file. */
export function pictureType(head: Uint8Array): string | null {
  const text = (at: number, n: number) => String.fromCharCode(...head.subarray(at, at + n));
  if (text(1, 3) === "PNG" && head[0] === 0x89) return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (text(0, 4) === "GIF8") return "image/gif";
  if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") return "image/webp";
  return null;
}

/** The first bytes of a file on disk, enough for its signature. */
function headOf(path: string): Uint8Array {
  const head = new Uint8Array(12);
  const fd = openSync(path, "r");
  try { return head.subarray(0, readSync(fd, head, 0, 12, 0)); } finally { closeSync(fd); }
}

const kindOf = (head: Uint8Array, stored: string): AttachmentKind => stored === "voice" ? "voice" : pictureType(head) ? "image" : "file";

/**
 * The attachments of a page of history, in the order they came. A received file shows only while the Hub holds it on
 * this machine, with no link on its way; one still downloading or deleted by Stored files shows nothing (VN33). A file
 * the chat sent shows under the answer that carried it.
 */
export async function attachmentsOf(sql: SQL, home: Home, messages: number[]): Promise<Attachment[]> {
  const ids = messages.filter((m) => m > 0);
  if (!ids.length) return [];
  const received = await sql`select f.id, f.message, f.kind, f.name, f.path from files f
                             where f.message = any(${sql.array(ids, "int8")}) and f.path is not null and f.deleted_at is null order by f.id` as
    { id: number; message: number; kind: string; name: string; path: string }[];
  const sent = await sql`select u.id, p.message, u.name, octet_length(u.bytes)::float8 as size, substring(u.bytes from 1 for 12) as head
                         from posts p join uploads u on u.id = p.upload where p.message = any(${sql.array(ids, "int8")}) order by u.id` as
    { id: number; message: number; name: string; size: number; head: Uint8Array }[];
  const out: Attachment[] = [];
  for (const f of received) {
    if (linkFree(home.root, f.path, "file") !== "ok") continue;
    out.push({ id: `in-${f.id}`, message: Number(f.message), side: "in", name: f.name, kind: kindOf(headOf(f.path), f.kind), size: statSync(f.path).size });
  }
  for (const u of sent) out.push({ id: `out-${u.id}`, message: Number(u.message), side: "out", name: u.name, kind: kindOf(new Uint8Array(u.head), "file"), size: u.size });
  return out;
}

/**
 * One attachment's file, for its route: looked up by its id, its message and its chat, under the history's own rules
 * (a message moved to the backups, a reply's copy or another chat's message not yet taken never shows). Null for one
 * that is not there.
 */
export async function attachmentFile(sql: SQL, home: Home, chat: number, id: string): Promise<{ name: string; body: string | Uint8Array; type: string | null } | null> {
  const [side, n] = id.split("-") as ["in" | "out", string];
  if (side === "in") {
    const f = (await sql`select f.name, f.path from files f join messages m on m.id = f.message left join messages o on o.id = m.carry_of
                         where f.id = ${Number(n)} and m.chat = ${chat} and f.path is not null and f.deleted_at is null
                           and m.moved_at is null and m.kind != 'replied' and reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id))` as { name: string; path: string }[])[0];
    if (!f || linkFree(home.root, f.path, "file") !== "ok") return null;
    return { name: f.name, body: f.path, type: pictureType(headOf(f.path)) };
  }
  const u = (await sql`select u.name, u.bytes from uploads u join posts p on p.upload = u.id join messages m on m.id = p.message left join messages o on o.id = m.carry_of
                       where u.id = ${Number(n)} and p.chat = ${chat} and m.chat = ${chat}
                         and m.moved_at is null and m.kind != 'replied' and reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id)) limit 1` as { name: string; bytes: Uint8Array }[])[0];
  if (!u) return null;
  const bytes = new Uint8Array(u.bytes);
  return { name: u.name, body: bytes, type: pictureType(bytes) };
}

/**
 * The answer that sends a file: a picture as itself, anything else only as a download of no type a browser runs. The
 * sandbox keeps even a picture opened on its own from running anything on the Board's address.
 */
export function attachmentResponse(f: { name: string; body: string | Uint8Array; type: string | null }): Response {
  const headers = {
    "content-type": f.type ?? "application/octet-stream",
    "content-disposition": `${f.type ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox",
    // A file under its id never changes (VN32).
    "cache-control": "private, max-age=86400",
  };
  return new Response(typeof f.body === "string" ? Bun.file(f.body) : f.body, { headers });
}

const KINDS: Record<AttachmentKind, LineKey> = { image: "attachKindImage", voice: "attachKindVoice", file: "attachKindFile" };

/** A size as Finder words it, in thousands. */
export function sizeWords(n: number): string {
  const one = (x: number) => x < 10 ? (Math.round(x * 10) / 10).toString() : Math.round(x).toString();
  if (n < 1000) return line("attachBytes", { n });
  if (n < 1e6) return line("attachKilobytes", { n: Math.round(n / 1000) });
  if (n < 1e9) return line("attachMegabytes", { n: one(n / 1e6) });
  return line("attachGigabytes", { n: one(n / 1e9) });
}

/** An attachment's kind and size, as its row words them. */
export const attachmentLine = (a: Attachment) => line("attachLine", { kind: line(KINDS[a.kind]), size: sizeWords(a.size) });

/** Its route, under its chat's page. */
export const attachmentPath = (chat: number, a: Attachment) => `/chats/${chat}/files/${a.id}`;

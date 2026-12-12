import type { SQL } from "bun";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { UPLOADS, type ChatApp, type Platform, type Upload } from "../chat/app.ts";
import { PLATFORM_NAMES } from "../chat/intake.ts";
import type { ChatRow } from "../chat/posts.ts";
import type { Clock } from "../clock.ts";
import { linkFree, machineLogin, type Home } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import { connect } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";
import { volumes, zipOne } from "./zip.ts";

// Send a file (VN26 VN28): the chat's agent names a file in the chat's own folders and it goes out with its answer, a
// photo as a picture, anything else as an attachment. The bytes are stored in the store at once, before the turn's own
// folder goes and before anything is posted (X14), so whichever machine posts has them, and they are tried again like
// any part of an answer (MS20). A file over the platform's limit is stored as the parts of an archive.

/** What a picture is, by the name's ending: the formats both platforms show as an image. */
const PICTURE = /\.(jpe?g|png|gif|webp)$/i;

/** Room left in each part for the request around it. */
const MARGIN = 64 * 1024;

export interface SendContext { home: Home; chat: number | null; message?: number | null; folder?: string | null; clock: Clock }

type ToolResult = Record<string, unknown>;
const said = (text: string, isError = false): ToolResult => ({ content: [{ type: "text", text }], isError });

/** Whether a path, as written, lies in a folder below it. */
const under = (folder: string, path: string) => path.startsWith(folder + sep);
/** A path in the spelling the Hub gives `root`, when it names root by its real path instead (a home under /tmp on macOS). */
function spelled(root: string, path: string): string {
  let real: string;
  try { real = realpathSync(root); } catch { return path; }
  return real !== root && under(real, path) ? root + path.slice(real.length) : path;
}

/**
 * Where a file the agent names may be sent from: the chat's own folders as the Hub made them, each checked part by part
 * with no link on the way and the file itself no link (VN26). They are the files people sent in it, the voice notes of
 * its messages as stored, and the folder of the turn that calls the tool, where the agent makes its files, which lies in
 * the work folder outside the home. "absent" when it names no file there; "refused" for any other path.
 */
async function allowed(sql: SQL, ctx: SendContext, path: string): Promise<"ok" | "absent" | "refused"> {
  const inHome = spelled(ctx.home.root, path);
  if (under(join(ctx.home.files, String(ctx.chat)), inHome)) return linkFree(ctx.home.root, inHome, "file");
  if (ctx.folder) {
    const work = dirname(ctx.folder);
    const inTurn = spelled(work, path);
    if (under(ctx.folder, inTurn)) return linkFree(work, inTurn, "file");
  }
  const stored = await sql`select 1 from files f join messages m on m.id = f.message where m.chat = ${ctx.chat} and f.path = ${inHome}`;
  return stored.length ? linkFree(ctx.home.root, inHome, "file") : "refused";
}

/**
 * A picture's width and height from its own header: PNG's IHDR, GIF's logical screen, JPEG's start of frame, WebP's canvas; null for
 * any other, which then goes as a document.
 */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  try {
    if (text(1, 3) === "PNG") return { width: v.getUint32(16), height: v.getUint32(20) };
    if (text(0, 3) === "GIF") return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
    // https://developers.google.com/speed/webp/docs/riff_container
    if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
      const end = v.getUint32(4, true) + 8;
      if (end > b.length) return null;
      for (let at = 12; at + 8 <= end;) {
        const kind = text(at, 4), size = v.getUint32(at + 4, true), data = at + 8;
        if (data + size > end) return null;
        if (kind === "VP8X" && size >= 10) {
          const uint24 = (n: number) => v.getUint16(n, true) + v.getUint8(n + 2) * 65536;
          return { width: uint24(data + 4) + 1, height: uint24(data + 7) + 1 };
        }
        if (kind === "VP8L" && size >= 5 && b[data] === 0x2f) {
          const bits = v.getUint32(data + 1, true);
          return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        }
        if (kind === "VP8 " && size >= 10 && text(data + 3, 3) === "\x9d\x01\x2a")
          return { width: v.getUint16(data + 6, true) & 0x3fff, height: v.getUint16(data + 8, true) & 0x3fff };
        at = data + size + (size % 2);
      }
    }
    if (v.getUint16(0) === 0xffd8) {
      for (let at = 2; at + 9 < b.length;) {
        if (b[at] !== 0xff) return null;
        const marker = b[at + 1]!;
        // A start of frame (SOF0 to SOF15, not DHT, JPG or DAC) holds the height, then the width.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
        at += 2 + v.getUint16(at + 2);
      }
    }
  } catch { /* cut short: unreadable */ }
  return null;
}

/**
 * Whether a picture goes as a photo: within the platform's photo size, and on Telegram within sendPhoto's other limits,
 * "width and height must not exceed 10000 in total" and "width and height ratio must be at most 20" (Bot API:
 * sendPhoto). Anything else, one whose size cannot be read too, goes as a document with its bytes as they are.
 */
function asPhoto(platform: Platform, name: string, bytes: Uint8Array): boolean {
  if (!PICTURE.test(name) || bytes.length > UPLOADS[platform].photo) return false;
  if (platform !== "telegram") return true;
  const size = imageSize(bytes);
  return !!size && size.width > 0 && size.height > 0 && size.width + size.height <= 10_000 && Math.max(size.width / size.height, size.height / size.width) <= 20;
}

/** The parts a file goes out as on a platform: itself when it fits, else the archive's volumes, the first with its line. */
export function partsOf(platform: Platform, name: string, bytes: Uint8Array, at: Date): (Upload & { caption: string | null })[] {
  const limit = UPLOADS[platform];
  if (bytes.length <= limit.send) return [{ name, bytes, photo: asPhoto(platform, name, bytes), caption: null }];
  const parts = volumes(name, zipOne(name, bytes, at), limit.send - MARGIN);
  const words = line("lineInParts", { name, mb: Math.ceil(bytes.length / (1024 * 1024)), platform: line(PLATFORM_NAMES[platform]), parts: parts.length });
  return parts.map((p, i) => ({ ...p, photo: false, caption: i === 0 ? words : null }));
}

/** The Send a file tool: refused, with a catalogued error, for a path outside the chat's own folders. */
export async function sendFileTool(ctx: SendContext, args: Record<string, unknown>): Promise<ToolResult> {
  if (ctx.chat === null || ctx.message == null) return said(line("mcpNoChat"), true);
  const asked = typeof args.path === "string" ? args.path : "";
  if (!asked) return said(line("mcpSendMissing"), true);
  // A path of the agent's own is read from its working folder, the turn's; either is taken as written, never resolved
  // through a link.
  const path = isAbsolute(asked) || !ctx.folder ? resolve(asked) : resolve(ctx.folder, asked);
  // The machine running the turn, an added one by the name it joined with (IH10).
  const sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
  try {
    const where = await allowed(sql, ctx, path);
    if (where === "absent") return said(line("mcpSendMissing"), true);
    if (where === "refused") return said(line("mcpSendOutside"), true);
    const name = basename(path);
    const bytes = new Uint8Array(readFileSync(path));
    const at = ctx.clock.now();
    await sql.begin(async (tx) => {
      const chat = (await tx`select platform from chats where id = ${ctx.chat}` as { platform: Platform }[])[0]!;
      for (const p of partsOf(chat.platform, name, bytes, at)) {
        await tx`insert into uploads (chat, message, name, photo, bytes, caption, stored_at) values (${ctx.chat}, ${ctx.message}, ${p.name}, ${p.photo}, ${p.bytes}, ${p.caption}, ${at})`;
      }
    });
    return said(line("mcpSendStored", { name }));
  } catch {
    return said(line("mcpSendFailed"), true);
  } finally { await sql.close().catch(() => {}); }
}

/**
 * The files the agent sent, as parts of its answer, stored with it in its transaction (X14 VN26): a carry-on's answer
 * takes those its cut-off attempts sent too, as it is the original's answer (CT03): a message and its carry-ons settle
 * one answer between them, so each file goes once.
 */
export async function storeUploads(tx: SQL, chat: ChatRow, message: number, app: ChatApp | undefined, at: Date): Promise<void> {
  const ups = await tx`select u.id, u.caption from uploads u join messages m on m.id = u.message
                       where coalesce(m.carry_of, m.id) = (select coalesce(carry_of, id) from messages where id = ${message}) order by u.id` as { id: number; caption: string | null }[];
  for (const u of ups) {
    const text = u.caption ? (app ? app.hubLine(u.caption) : u.caption) : "";
    await tx`insert into posts (chat, message, kind, text, upload, stored_at, next_try_at) values (${chat.id}, ${message}, 'answer', ${text}, ${u.id}, ${at}, ${at})`;
  }
}

/** One stored file to post. */
export async function uploadOf(sql: SQL, id: number): Promise<Upload> {
  const u = (await sql`select name, photo, bytes from uploads where id = ${id}` as { name: string; photo: boolean; bytes: Uint8Array }[])[0]!;
  return { name: u.name, photo: u.photo, bytes: new Uint8Array(u.bytes) };
}

import { probeFile } from "./readable.ts";
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { CoreError } from "../errors.ts";
import { slug } from "../notes/slug.ts";
import { readSettings } from "../settings/settings.ts";
import { isSystemFile } from "./layout.ts";
import type { FileWrite } from "./write.ts";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface Source {
  bytes: Uint8Array | string;
  /** The caller's word on what the source is: text is kept in `raw/` in git, a binary in `files/` outside it (IG27 DC26). */
  kind: "text" | "binary";
  /** What the source is, in a few words, such as "voice note" or "rental contract". */
  what: string;
  /** The raw records' folder for a text source, such as "transcripts" or "texts". */
  folder?: string;
  /** The file's extension, such as ".pdf". A text source without one gets ".md". */
  ext?: string;
}

export interface KeptSource {
  /** Where the source is kept, relative to the vault. A note names it in its `source` field. */
  path: string;
  /** The full fingerprint of the bytes; the path carries its first characters. */
  fingerprint: string;
  /** The file to write in the same save, or none when the same bytes are kept already (IG30). */
  write?: FileWrite;
}

/**
 * Where a source is kept, and the file to write for it. The same bytes already kept are found by their fingerprint and
 * reused, whatever name and date they were kept under (IG30). A new one is named by date, what it is and a short
 * fingerprint: text in `raw/<folder>/`, a binary in `files/<year>/<month>/` (IG34 DC26). Nothing is written here: the
 * caller writes it with the note that names it, in one write, under the same lock as this plan.
 */
export function planSource(vault: string, source: Source, now: Date): KeptSource {
  const bytes = typeof source.bytes === "string" ? Buffer.from(source.bytes, "utf8") : Buffer.from(source.bytes);
  const fingerprint = sha256(bytes);
  const kept = findKept(vault, source.kind === "text" ? "raw" : "files", fingerprint, bytes);
  if (kept) return { path: kept, fingerprint };

  const what = slug(source.what);
  if (!what) throw new CoreError("BAD_SOURCE", "a kept source needs a few words for what it is, such as \"voice note\".");
  const ext = source.ext ?? (source.kind === "text" ? ".md" : "");
  if (ext && !/^\.[a-z0-9]+$/i.test(ext)) throw new CoreError("BAD_SOURCE", `${JSON.stringify(ext)} is not a file extension, such as ".pdf".`);
  const short = fingerprint.slice(0, readSettings(vault).fingerprintLength);
  const pad = (n: number) => String(n).padStart(2, "0");
  const [y, m, d] = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())];
  let path: string;
  if (source.kind === "text") {
    const folder = slug(source.folder ?? "");
    if (!folder) throw new CoreError("BAD_SOURCE", "a text source needs the raw records' folder for its kind, such as \"transcripts\".");
    path = `raw/${folder}/${y}-${m}-${d}-${what}-${short}${ext}`;
  } else {
    path = `files/${y}/${m}/${what}-${short}${ext}`;
  }
  return { path, fingerprint, write: { path, bytes } };
}

/** The short fingerprint a kept file's name ends in, before its extension, or undefined (IG34 DC26). */
export const fingerprintIn = (path: string) => basename(path).match(/-([0-9a-f]{4,64})(\.[^./]*)?$/)?.[1];

/**
 * The kept file with these exact bytes, found by the fingerprint its name ends in, or null. Only the folder of the
 * caller's kind is searched, so a document's original is never answered with a raw record (DC10).
 */
function findKept(vault: string, top: string, fingerprint: string, bytes: Buffer): string | null {
  return walk(vault, top, (name) => {
    const short = fingerprintIn(name);
    return short !== undefined && fingerprint.startsWith(short);
  }).find((p) => statSync(join(vault, p)).size === bytes.length && readFileSync(join(vault, p)).equals(bytes)) ?? null;
}

/**
 * Every readable file under a folder of the vault whose name passes `keep`, in a fixed order; links are not followed.
 * Unreadable files and folders are named in `unread` and left untouched.
 */
export function walk(vault: string, rel: string, keep: (name: string) => boolean = () => true, unread: string[] = []): string[] {
  const dir = join(vault, rel);
  const out: string[] = [];
  let entries;
  try {
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st?.isDirectory()) return [];
    accessSync(dir, constants.R_OK | constants.X_OK);
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    unread.push(rel);
    return [];
  }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const p = `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...walk(vault, p, keep, unread));
    else if (e.isFile() && !isSystemFile(e.name) && keep(e.name)) {
      try { probeFile(join(vault, p)); out.push(p); }
      catch { unread.push(p); }
    }
  }
  return out;
}

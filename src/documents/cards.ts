import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wikiLink } from "../notes/links.ts";
import { linksIn, parseNote, valuesOf, type Note } from "../notes/note.ts";
import { listWiki } from "../notes/wiki.ts";
import { REASONS, type Reason } from "../save/reasons.ts";
import { ARCHIVE, BUNDLES, readSettings } from "../settings/settings.ts";
import { isDocumentFile } from "../vault/layout.ts";
import { fingerprintIn, sha256 } from "../vault/records.ts";

/**
 * Whether a card sits in an evergreen place, `documents/<area>/<name>`: the place is the truth, so a card in the
 * archive, with the bundles or anywhere else names its file in `files/` (DC26 DC27 DC28).
 */
export function isEvergreenPlace(id: string, zone?: string): boolean {
  // A shared card keeps the same places inside the zone, as Documents decides (SZ22).
  const p = (zone && id.startsWith(`${zone}/`) ? id.slice(zone.length + 1) : id).split("/");
  return p.length === 3 && p[0] === "documents" && p[1] !== ARCHIVE && p[1] !== BUNDLES;
}

export { isDocumentFile };

/**
 * The `file` value of an evergreen card: the link to the file beside it, under its name, and its short fingerprint in
 * brackets, since the name carries none (DC26).
 */
export const evergreenValue = (id: string, ext: string, short: string) => `${wikiLink(`${id}${ext}`)} (${short})`;

export interface CardFile {
  /** The file's vault path: in `files/`, or beside its card in `wiki/documents/` (DC26). */
  path: string;
  /** The short fingerprint the card keeps for it, or undefined. */
  short: string | undefined;
}

/**
 * The file one `file` value names. A link into `files/` or `raw/` is a vault path whose name ends in its fingerprint;
 * any other link names a file inside `wiki/`, an evergreen file, whose fingerprint is the bracket after it (DC26 IG34).
 */
function fileOfValue(value: string): CardFile | null {
  const v = value.trim();
  if (!v) return null;
  const link = linksIn(v)[0];
  // A shared card's archive file is in the zone's `_files/`, named with its fingerprint as in `files/` (SZ22).
  if (link && /^[^/]+\/_(files|raw)\//.test(link)) return { path: `wiki/${link}`, short: fingerprintIn(link) };
  if (link && !/^(files|raw)\//.test(link)) return { path: `wiki/${link}`, short: /\(([0-9a-f]{4,64})\)$/.exec(v)?.[1] };
  const path = link ?? v;
  return { path, short: fingerprintIn(path) };
}

/** A card's original, as its `file` field names it, or null (IG49 DC02 DC26). */
export function cardFile(n: Pick<Note, "fields">): CardFile | null {
  if (n.fields.type !== "document") return null;
  return fileOfValue(valuesOf(n.fields.file)[0] ?? "");
}

/** A card's original: the vault path its `file` field names, as a link or as plain text, or null (IG49 DC02 DC26). */
export const fileOfCard = (n: Pick<Note, "fields">): string | null => cardFile(n)?.path ?? null;

/**
 * The card whose original holds these exact bytes, under whatever name, or null: a document is kept once by its
 * fingerprint, so another copy of the same bytes in `files/` is that document too, and an evergreen file is found by
 * the fingerprint its card keeps (DC07 IG29 DC26).
 */
export function cardOfBytes(vault: string, notes: (Pick<Note, "fields"> & { id: string })[], bytes: Uint8Array): string | null {
  const sha = sha256(bytes);
  for (const n of notes) {
    const f = cardFile(n);
    if (!f?.short || !sha.startsWith(f.short) || !existsSync(join(vault, f.path))) continue;
    if (readFileSync(join(vault, f.path)).equals(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))) return n.id;
  }
  return null;
}

/**
 * What breaks a card's one file, in plain words, or null, among these notes: a card names exactly one original, in its
 * place, and no other card names it. An evergreen card names the file beside it under its own name, its fingerprint in
 * brackets after it, and `beside` says whether that file is there; an archive or bundle card names a file in `files/`,
 * whose absence Vault Check reports as a missing file. Save and Vault Check both judge a card by this (DC02 DC16 DC26 VC39).
 */
export function cardProblem(id: string, notes: Map<string, Note["fields"]>, beside?: (path: string) => boolean, zone?: string): string | null {
  const fields = notes.get(id);
  if (!fields || fields.type !== "document") return null;
  const named = valuesOf(fields.file).map(fileOfValue).filter((f): f is CardFile => f !== null);
  if (named.length !== 1) return `it names ${named.length ? named.map((f) => f.path).join(" and ") : "none"}`;
  const { path: file, short } = named[0]!;
  if (isEvergreenPlace(id, zone)) {
    if (!(isDocumentFile(file, zone && `wiki/${zone}`) && file.startsWith(`wiki/${id}.`) && !file.slice(`wiki/${id}.`.length).includes("/"))) return `it names ${file}`;
    if (!short) return `it names ${file} with no fingerprint in brackets after it`;
    if (beside && !beside(file)) return `${file} is not there`;
  } else if (!file.startsWith(zone && id.startsWith(`${zone}/`) ? `wiki/${zone}/_files/` : "files/")) return `it names ${file}`;
  const others = [...notes].filter(([other, f]) => other !== id && fileOfCard({ fields: f }) === file).map(([other]) => other);
  return others.length ? `${file} is the original of ${others.join(", ")} too` : null;
}

/** The reason Save gives for a card that breaks its one file (DC02 DC26). */
export function cardReasons(id: string, notes: Map<string, Note["fields"]>, zone?: string): Reason[] {
  const why = cardProblem(id, notes, undefined, zone);
  return why ? [{ code: "CARD_FILE", rule: "DC02", note: id, words: REASONS.cardOriginal(why) }] : [];
}

export interface CardRead { id: string; path: string; text: string; fields: Note["fields"] }

/** Every card in the vault, read from disk now: the notes of type `document` (DC02). */
export function readCards(vault: string): CardRead[] {
  return listWiki(vault, readSettings(vault).sharedFolders).notes.flatMap((n) => {
    const text = readFileSync(join(vault, n.path), "utf8");
    const { fields } = parseNote(text);
    return fields.type === "document" ? [{ id: n.id, path: n.path, text, fields }] : [];
  });
}

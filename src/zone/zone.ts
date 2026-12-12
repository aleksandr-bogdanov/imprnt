import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Settings } from "../settings/settings.ts";

// The shared zone as Core sees it (page 221): the vault's one shared folder, its own git repository inside `wiki/`,
// which Core writes only when the Hub has put the zone's rules at its top (SZ01 SZ07 SZ21). Core passes the rule text
// on to the model without reading its meaning (RL22 SZ08).

/** The zone's rules, at the zone's top, written by the Hub (SZ07). */
export const ZONE_RULES = "_rules.md";
/** The zone's raw records and its files, folders Search and Vault Check skip (SZ22). */
export const ZONE_RAW = "_raw";
export const ZONE_FILES = "_files";
/** What sits at the zone's top and is no note: its rules, its records, its files and git's own files (SZ07 SZ22 SZ35). */
export const ZONE_TOP_SKIPPED = new Set([ZONE_RULES, ZONE_RAW, ZONE_FILES, ".gitignore", ".gitattributes"]);
/** What no write of Core's may take at the zone's top, in any case: the rules, which change only on the Board, and git's and the sync's own (SZ07 SZ35). */
export const ZONE_RESERVED = new Set([ZONE_RULES, ".git", ".gitignore", ".gitattributes", ".imprnt"]);

export interface Zone {
  /** The zone's folder as a vault path, such as `wiki/household`. */
  folder: string;
  /** Its folder as a note ID prefix, such as `household`. */
  id: string;
  /** The zone's repository on disk: in the vault, or for a harvest's working copy its own view of the zone (SZ09). */
  root: string;
  /** The zone's rules as the file holds them, or null when the Hub wrote none: then Core writes nothing there (SZ21). */
  rules: string | null;
}

/** The vault's zone: its one shared folder (SZ25), with its rules; null when it declares none. */
export function zoneOf(vault: string, settings: Pick<Settings, "sharedFolders">): Zone | null {
  const folder = settings.sharedFolders[0];
  if (!folder) return null;
  // A harvest's working copy holds its own view of the zone at the same folder (SZ09).
  const root = join(vault, folder);
  const file = join(root, ZONE_RULES);
  // A link is never followed: the rules come only from a real file in a zone reached through real folders of the vault,
  // with its own git folder, so nothing Core writes or locks there can land outside the vault (SZ06).
  const real = (p: string) => !lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink();
  const way = folder.split("/").map((_, i, parts) => join(vault, ...parts.slice(0, i + 1)));
  const confined = way.every(real) && !!lstatSync(join(root, ".git"), { throwIfNoEntry: false })?.isDirectory();
  const st = confined ? lstatSync(file, { throwIfNoEntry: false }) : undefined;
  // The Hub closes a copy of the zone it does not go into to Core's writes, as a zone without its rules (SZ21 SY20).
  const rules = st?.isFile() && process.env.IMPRNT_ZONE_CLOSED !== "1" ? readFileSync(file, "utf8") : null;
  return { folder, id: folder.slice("wiki/".length), root, rules };
}

/** Whether a vault path is inside the zone. */
export const inZone = (z: Zone | null, path: string) => !!z && path.startsWith(`${z.folder}/`);

/** Whether a note ID is a shared note's. */
export const isShared = (z: Zone | null, id: string) => !!z && id.startsWith(`${z.id}/`);

/** Whether a link target is one of the zone's raw records or files, which count as records like `raw/` and `files/` (SZ22). */
export const isZoneRecord = (z: Zone | null, target: string) => !!z && (target.startsWith(`${z.id}/${ZONE_RAW}/`) || target.startsWith(`${z.id}/${ZONE_FILES}/`));

/** The time a fact was told, as the Save tool stamps it: the vault's clock to the minute (SZ37 IG45). */
export function toldAt(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

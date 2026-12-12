import { UNREADABLE } from "../vault/readable.ts";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CoreError } from "../errors.ts";
import { fingerprintOf } from "../notes/note.ts";
import { openVault } from "../vault/locate.ts";
import { vaultPath } from "../vault/layout.ts";
import { settingsOrDefaults } from "../settings/settings.ts";
import { isZoneRecord, zoneOf } from "../zone/zone.ts";

export interface Opened {
  /** The vault path of what was opened: the note's file in `wiki/`, or the raw record. */
  path: string;
  /** Its whole text: a note's frontmatter and body, or the record as it was kept. */
  text: string;
  /** A note's fingerprint, which a whole-text update hands back to the Save tool (X17). */
  fingerprint?: string;
}

/**
 * Opens one note by its ID, such as `people/a-person`, and returns it whole (RC24). Every ID a search returns opens
 * here, also one in a folder named `raw`. The path never leaves the vault.
 */
export function openNote(folder: string, id: string): Opened {
  const vault = openVault(folder);
  const path = `wiki/${id}.md`;
  const full = vaultPath(vault, path);
  if (!isFile(full)) throw new CoreError("NOT_FOUND", `there is no note ${id}. Open a note by the ID a search hit gives, such as people/a-person.`);
  let text: string;
  try { text = readFileSync(full, "utf8"); } catch { throw new CoreError("VAULT_UNREADABLE", `${path} ${UNREADABLE}.`); }
  return { path, text, fingerprint: fingerprintOf(text) };
}

/**
 * Opens one raw record by its path, such as one a note's source or Archive section links, and returns it whole (RC24
 * IG50). A record may be named without its extension, the way a link names it; only its own folder is looked in. This
 * is no search: a search never reads the raw records (IG32).
 */
export function openRecord(folder: string, named: string): Opened {
  const vault = openVault(folder);
  const missing = () => new CoreError("NOT_FOUND", `there is no raw record ${named}. Open a record by the path in raw/ that a note's source or Archive section names.`);
  // A shared note's record is the zone's, named as a link names it, such as household/_raw/... (SZ22).
  const zoned = isZoneRecord(zoneOf(vault, settingsOrDefaults(vault)), named);
  if (!named.startsWith("raw/") && !zoned) throw missing();
  const path = zoned ? `wiki/${named}` : named;
  const full = vaultPath(vault, path);
  const read = (path: string): Opened => {
    try { return { path, text: readFileSync(vaultPath(vault, path), "utf8") }; }
    catch { throw new CoreError("VAULT_UNREADABLE", `${path} ${UNREADABLE}.`); }
  };
  if (isFile(full)) return read(path);
  const dir = dirname(full);
  const name = existsSync(dir) && lstatSync(dir).isDirectory()
    ? readdirSync(dir).sort().find((n) => n.replace(/\.[^.]*$/, "") === basename(path) && isFile(join(dir, n)))
    : undefined;
  if (!name) throw missing();
  return read(`${dirname(path)}/${name}`);
}

const isFile = (p: string) => existsSync(p) && lstatSync(p).isFile();

/**
 * What the Search tool and the CLI open by a name: a raw record by its path, and when no raw record has that path, the
 * note with that ID, so a note in an area folder named `raw` opens too (RC24).
 */
export function openNamed(folder: string, name: string): Opened {
  if (!name.startsWith("raw/") && !isZoneRecord(zoneOf(openVault(folder), settingsOrDefaults(openVault(folder))), name)) return openNote(folder, name);
  try { return openRecord(folder, name); } catch (e) {
    if (!(e instanceof CoreError) || e.code !== "NOT_FOUND") throw e;
    try { return openNote(folder, name); } catch { throw e; }
  }
}

import { existsSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { realPlace } from "./locate.ts";
import { CoreError } from "../errors.ts";

/** The names core may write at the top of a vault (SU24). Anything else, `.git/` included, is outside what core writes. */
export const TOP_NAMES = ["wiki", "raw", "files", ".imprnt", "README.md", ".gitignore", ".gitattributes"] as const;

/**
 * The files a system leaves in the folders it shows, which setup's ignore file leaves out of git: no item of the vault
 * anywhere, never a note, a record or an unknown item (SU08 VC37).
 */
export const SYSTEM_FILES = [".DS_Store", "Thumbs.db", "desktop.ini"] as const;
export const isSystemFile = (name: string) => (SYSTEM_FILES as readonly string[]).includes(name);

/** The folders whose files are written once and never replaced: the raw records, kept byte for byte, and the binaries (IG27 DC26). */
const CREATE_ONLY = ["raw", "files"] as const;

const outside = (path: string, why: string) =>
  new CoreError("OUTSIDE_VAULT", `refusing ${JSON.stringify(path)}: ${why}. A path is relative to the vault, inside wiki/, raw/, files/ or .imprnt/.`);

/**
 * Checks a path handed to core (by a model or a program) and returns its absolute place in the vault. The vault is one
 * folder (SU24): an absolute path, a `..`, a name outside the layout, or a link anywhere on the way is refused.
 */
export function vaultPath(vault: string, path: string, opts: { removal?: boolean } = {}): string {
  if (!path || isAbsolute(path) || path.includes("\\") || path.includes("\0")) throw outside(path, "it is not a plain relative path");
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) throw outside(path, "it has an empty, . or .. part");
  // An item at the top that is no part of a vault may be removed, on a person's yes, but never git's own folder (VU40).
  const known = (TOP_NAMES as readonly string[]).includes(parts[0]!);
  if (!known && !(opts.removal && parts[0] !== ".git")) throw outside(path, `${parts[0]} is not part of a vault`);
  if (parts.length === 1 && (parts[0] === "wiki" || parts[0] === "raw" || parts[0] === "files" || parts[0] === ".imprnt")) {
    throw outside(path, "it names a folder, not a file");
  }
  const full = join(vault, path);
  // A link on the way could lead anywhere, so every existing part must be a real folder and the file itself no link.
  let at = vault;
  for (const part of parts) {
    at = join(at, part);
    if (!existsSync(at) && !isLink(at)) break;
    if (isLink(at)) throw outside(path, `${relative(vault, at)} is a link`);
  }
  const real = realPlace(dirname(full));
  if (real !== vault && !real.startsWith(vault + sep)) throw outside(path, "it leads outside the vault");
  return full;
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** Whether a vault path is a file inside `wiki/documents/` that is no note: an evergreen document's file (DC26). */
export const isDocumentFile = (path: string, zoneFolder?: string) =>
  (path.startsWith("wiki/documents/") || (!!zoneFolder && path.startsWith(`${zoneFolder}/documents/`))) && !path.endsWith(".md");

export const isCreateOnly = (path: string) => (CREATE_ONLY as readonly string[]).includes(path.split("/")[0]!);

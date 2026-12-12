import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isSystemFile } from "../vault/layout.ts";
import { ZONE_TOP_SKIPPED } from "../zone/zone.ts";

export interface WikiNote {
  /** The note's permanent ID, what a link names: its path inside `wiki/` without `.md`, such as `people/sam-miller`. */
  id: string;
  /** Its path relative to the vault. */
  path: string;
}

export interface WikiWalk {
  /** Leaves out every file and folder whose name starts with a dot or an underscore, as search does (RC06). */
  skipHidden?: boolean;
  /** When given, a folder that cannot be read is named here and the walk goes on without it, as search does (RC08). */
  unread?: string[];
}

/** A vault path's note ID, such as `people/sam-miller` for `wiki/people/sam-miller.md`, or null for a path that is no note. */
export const noteIdOf = (path: string): string | null => (path.startsWith("wiki/") && path.endsWith(".md") ? path.slice("wiki/".length, -".md".length) : null);

/**
 * Every note in `wiki/` and every item there that is not a note (VC37), in one fixed order so the same vault always
 * gives the same answer (VC02). A shared folder is walked like any other, without its own `.git/`. A link is never
 * followed and never a note (RC06).
 */
export function listWiki(vault: string, sharedFolders: string[], opts: WikiWalk = {}): { notes: WikiNote[]; strays: string[] } {
  const notes: WikiNote[] = [];
  // Vault paths of what is not a note, a git repository that is not a shared folder among them.
  const strays: string[] = [];
  const walk = (rel: string) => {
    let names: string[];
    try { names = readdirSync(join(vault, rel)).sort(); } catch (e) {
      if (!opts.unread) throw e;
      opts.unread.push(rel);
      return;
    }
    for (const name of names) {
      if (isSystemFile(name)) continue;
      if (opts.skipHidden && (name.startsWith(".") || name.startsWith("_"))) continue;
      const path = `${rel}/${name}`;
      // A shared folder's repository, a folder or the file that points to one elsewhere, is no stray.
      if (name === ".git" && sharedFolders.includes(rel)) continue;
      // The zone's rules, raw records and files are no notes and no strays: Search and Vault Check skip them (SZ07 SZ22).
      if (sharedFolders.includes(rel) && ZONE_TOP_SKIPPED.has(name)) continue;
      let st;
      try { st = lstatSync(join(vault, path)); } catch (e) {
        if (!opts.unread) throw e;
        opts.unread.push(path);
        continue;
      }
      if (st.isDirectory()) {
        if (!sharedFolders.includes(path) && existsSync(join(vault, path, ".git"))) strays.push(path);
        else walk(path);
      } else if (st.isFile() && name.endsWith(".md") && name !== ".md") {
        notes.push({ id: noteIdOf(path)!, path });
      } else {
        strays.push(path);
      }
    }
  };
  // A search never follows wiki/ itself when it is a link, and names it (RC06 RC08).
  if (opts.unread && lstatSync(join(vault, "wiki"), { throwIfNoEntry: false })?.isSymbolicLink()) opts.unread.push("wiki");
  else if (existsSync(join(vault, "wiki"))) walk("wiki");
  return { notes, strays };
}

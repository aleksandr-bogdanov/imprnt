import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { RECEIPTS } from "../engines/driver.ts";
import { linkFree, writeInHome, type Home } from "../home.ts";

// A turn's receipts (SZ17): what its Core server told of each write in the turn's or the session's folder, taken into
// the Hub's home as the turn ends, where they wait until their line is stored. Kept apart from the line itself, which
// the questions build, so a turn takes them without loading the questions.

/** The tag of a daily harvest's receipts whose line is posted without a notification (X32). */
export const QUIET_HARVEST = "harvest-quiet";

/** Where a turn's receipts wait for their line once taken from its folder: in the Hub's home, named by the chat, so they outlive the folder (SZ17). */
export const WAITING = "zone-receipts";

/**
 * Takes what a turn's or a session's Core server told in its folder into the Hub's home, each file as one file named by
 * the chat and `tag`, for `tellReceipts`: the file is moved aside first, so a write the server makes next goes to a new
 * file, and a file a take cut short is taken the next time (SZ17). True once the folder holds no receipt left to take;
 * false, or a throw, while it does: then the folder stays, for a later take, until their line is stored.
 */
export function takeReceipts(home: Home, folder: string, chat: number, tag: string): boolean {
  const file = join(folder, RECEIPTS);
  const aside = `${file}.taken`;
  const base = dirname(dirname(folder));
  if (linkFree(base, folder) === "refused" || [file, aside].some((p) => linkFree(base, p, "file") === "refused")) return false;
  // A file a take cut short is taken first, then what the server wrote since, each a file of its own in the home.
  for (;;) {
    if (linkFree(folder, aside, "file") !== "ok") {
      // A link is none of the server's receipts, which it writes as files of its own.
      if (linkFree(folder, file, "file") !== "ok") return true;
      renameSync(file, aside);
    }
    waitInHome(home, chat, tag, readFileSync(aside));
    rmSync(aside, { force: true });
  }
}

/** Whether a folder's receipts are in the home now, so the folder may go; a take that throws leaves them where they are. */
export const receiptsTaken = (home: Home, folder: string, chat: number, tag: string): boolean => {
  try { return takeReceipts(home, folder, chat, tag); } catch { return false; }
};

/** One receipts file waiting in the home for its line, named by its chat and `tag`, made new beside any of the same name. */
export function waitInHome(home: Home, chat: number, tag: string, bytes: string | Uint8Array): void {
  const dir = join(home.root, WAITING);
  const at = linkFree(home.root, dir);
  if (at === "refused") throw new Error("the home's receipts folder is behind a link");
  if (at === "absent") mkdirSync(dir, { mode: 0o700 });
  for (let n = 0; ; n++) {
    const file = join(dir, `${chat}-${tag}${n ? `-${n}` : ""}.jsonl`);
    if (linkFree(home.root, file, "file") === "absent") return writeInHome(home, file, bytes, { fresh: true });
  }
}

/** The receipts files waiting in the home under a chat and `tag`. */
export function waiting(home: Home, chat: number, tag: string): string[] {
  const dir = join(home.root, WAITING);
  if (linkFree(home.root, dir) !== "ok") return [];
  return readdirSync(dir).filter((n) => n === `${chat}-${tag}.jsonl` || (n.startsWith(`${chat}-${tag}-`) && /^-\d+\.jsonl$/.test(n.slice(`${chat}-${tag}`.length))));
}

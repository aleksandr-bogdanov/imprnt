import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CoreError } from "../errors.ts";
import { git, history, reverts } from "../git/git.ts";
import { writeVault } from "../vault/write.ts";
import { CHANGE_TRAILER, RESTS_TRAILER, restsOf } from "./change.ts";
import type { Change } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

/** Every No a person gave a proposal, in the vault's control files next to the review list, in git (VU26). */
export const REFUSED_FILE = ".imprnt/refused.json";

interface No { key: string; rests: string; what: string; at: string }

/** The Nos recorded; a file that does not parse fails the call, never read as empty and written over (X09 VU26). */
function readNos(vault: string): No[] {
  const p = join(vault, REFUSED_FILE);
  if (!existsSync(p)) return [];
  let list: unknown;
  try { list = JSON.parse(readFileSync(p, "utf8")); } catch { list = null; }
  if (!Array.isArray(list)) throw new CoreError("BAD_SETTINGS", `${REFUSED_FILE} does not parse as a JSON list. Fix it, or undo the change that broke it. Nothing was changed.`);
  return list as No[];
}

/** Records a person's No in the vault itself, so it holds whatever the run does (VU26). */
export function recordNo(vault: string, c: Change, now: Date): string | null {
  const list = [...readNos(vault), { key: c.key, rests: restsOf(c.rests), what: c.what, at: now.toISOString() }];
  return writeVault(vault, [{ path: REFUSED_FILE, bytes: JSON.stringify(list, null, 1) + "\n" }], W.noCommit(c.what)).commit;
}

/** The changes of earlier runs the Undo tool took back, read from the vault's history as it is now (VU35). */
function undone(vault: string): { key: string; rests: string }[] {
  const out: { key: string; rests: string }[] = [];
  for (const { undone: sha } of reverts(history(vault))) {
    const body = git(vault, ["log", "-1", "--format=%B", sha]);
    const key = body.match(new RegExp(`^${CHANGE_TRAILER}: (.+)$`, "m"))?.[1];
    const rests = body.match(new RegExp(`^${RESTS_TRAILER}: (\\S+)$`, "m"))?.[1];
    if (key && rests) out.push({ key, rests });
  }
  return out;
}

/**
 * Whether a change was refused before, by a No or by an Undo of it, while the lines it rests on are the same lines as
 * then: an edit elsewhere in the note does not bring it back, a change to those lines does (VU26 VU35).
 */
export function refusedBefore(vault: string): (c: Change) => boolean {
  const seen = new Set([...readNos(vault), ...undone(vault)].map((n) => `${n.key}\u0000${n.rests}`));
  return (c) => seen.has(`${c.key}\u0000${restsOf(c.rests)}`);
}

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CoreError } from "../errors.ts";
import { git, history, reverts } from "../git/git.ts";
import { writeVault } from "../vault/write.ts";
import { CHANGE_TRAILER, RESTS_TRAILER, restsOf } from "./change.ts";
import type { Settled } from "./types.ts";

/** Every No of a person and every answer that leaves the notes as they are, in the vault's control files, in git (VU26). */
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

/** Records settled answers in the vault itself, so they hold whatever the run does (VU26). */
export function recordSettled(vault: string, settled: Settled[], now: Date, message: string): void {
  const list = [...readNos(vault), ...settled.map((s) => ({ key: s.key, rests: restsOf(s.rests), what: s.what, at: now.toISOString() }))];
  writeVault(vault, [{ path: REFUSED_FILE, bytes: JSON.stringify(list, null, 1) + "\n" }], message);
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
 * Whether a question or a change was settled before, by an answer, a No or an Undo, while the lines it rests on are the
 * same lines as then (VU26 VU35).
 */
export function settledBefore(vault: string): (s: Pick<Settled, "key" | "rests">) => boolean {
  const seen = new Set([...readNos(vault), ...undone(vault)].map((n) => `${n.key}\u0000${n.rests}`));
  return (c) => seen.has(`${c.key}\u0000${restsOf(c.rests)}`);
}

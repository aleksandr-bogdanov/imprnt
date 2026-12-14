import { systemClock, type Clock } from "../clock.ts";
import { readSettings } from "../settings/settings.ts";
import type { SQL } from "bun";
import { join } from "node:path";
import { vaultPath, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { referenceOf, sharedFolder, there, type Copy } from "./copies.ts";
import { openRepo, timeLimit } from "./git.ts";

// What starts a run, written into the store for the machine's own sync to take at its next tick (SY22 SY23): a turn
// that committed, the Sync tool; and what an answer needs to know of the zone's sync (SY20). Kept apart from the run
// itself, so a chat's turn reaches it without loading the run.

/**
 * What a request is told: the changes sent and taken, the copies that did not sync, as people call them, and how many
 * copies hold changes the main machine's copy does not, null when not known: the sync was off, or the run broke.
 */
export interface Told { off?: true; broke?: true; sent: number; taken: number; failed: string[]; unsynced: number | null }

/** Sync now on the Board: one request for every machine the Hub expects (SY23). */
export async function askSyncNow(sql: SQL): Promise<void> {
  await sql`insert into sync_requests (machine, copy) select machine, null from machines where state = 'joined'`;
}

/** One request for one machine; its id. */
export async function askSync(sql: SQL, machine: string, copy: string | null): Promise<number> {
  return Number((await sql`insert into sync_requests (machine, copy) values (${machine}, ${copy}) returning id` as { id: number }[])[0]!.id);
}

/**
 * A vault's last commit and its zone's, or null for none: read before and after a turn, so a turn that committed syncs
 * its vault (SY22). Read through the one way into a repository: one that names a program gives none.
 */
export async function headsOf(home: Home, programs: Machine, person: number, stop?: AbortSignal, clock: Clock = systemClock): Promise<{ vault: string | null; zone: string | null }> {
  const limit = timeLimit(clock, readSettings(home.settings).settings.longestRun, stop);
  const signal = limit.signal;
  const vault = vaultPath(home, person);
  const head = async (dir: string, kind: Copy["kind"]) => {
    if (!there(join(dir, ".git"))) return null;
    const opened = await openRepo({ home, programs, dir, remote: referenceOf(home, kind, person), signal });
    if ("refused" in opened) return null;
    const r = await opened.git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    return r.code === 0 ? r.out.trim() : null;
  };
  const folder = sharedFolder(home, vault);
  try { return { vault: await head(vault, "vault"), zone: folder ? await head(join(vault, folder), "zone") : null }; }
  finally { limit.end(); }
}

/** After a turn: when it committed to its person's vault or to the zone there, this machine syncs that one at once (SY22). */
export async function afterTurnSync(d: { sql: SQL; machine: string; programs: Machine; home: Home; signal?: AbortSignal; clock?: Clock }, person: number, before: { vault: string | null; zone: string | null }): Promise<void> {
  const after = await headsOf(d.home, d.programs, person, d.signal, d.clock);
  if (after.vault !== null && after.vault !== before.vault) await askSync(d.sql, d.machine, `vault:${person}`);
  if (after.zone !== null && after.zone !== before.zone) await askSync(d.sql, d.machine, "zone");
}

/**
 * The time a person's copy of the zone last synced on a machine, while its sync is stopped there; null while it works
 * or there is none (SY20). "never" is a time too: a zone that never synced here may be out of date as well.
 */
export async function zoneStale(sql: SQL, machine: string, person: number): Promise<{ last: Date | null } | null> {
  const row = (await sql`select ok, last_ok_at from sync_copies where machine = ${machine} and copy = ${`zone:${person}`}` as { ok: boolean; last_ok_at: Date | null }[])[0];
  return row && !row.ok ? { last: row.last_ok_at ? new Date(row.last_ok_at) : null } : null;
}

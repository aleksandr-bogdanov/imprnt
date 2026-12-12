import { machineHeaders } from "../machines/request.ts";
import type { SQL } from "bun";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Clock } from "../clock.ts";
import { linkFree, writeInHome, type Home } from "../home.ts";
import { HubError } from "../errors.ts";
import { closeLogins, signOutPlans } from "../logins/command.ts";
import { joinedTo } from "../machines/joined.ts";
import { keyHash, type MachineRow } from "../machines/machines.ts";
import type { Machine } from "../prerequisites.ts";
import { line, type Line } from "../text/catalog.ts";
import { everywhere, handOver, heldHere, readValue, removeValue, writeValue, type Handed } from "./store.ts";

// The handover of a value typed on the Board to the machine that holds it (decision 2), over the machine-key channel
// an added machine already proves itself with (IH22): the main machine keeps the value in its outbox for that machine
// until the machine's next fetch says it has that version, then deletes it, so an answer lost on the way is handed
// again. A machine that asks once it is retired is told so, and ends every secret it holds (SE16).

/** What the main machine answers a machine's fetch with. */
export type Fetched = { handed: Handed[] } | { retired: true } | null;

/**
 * The main machine's side: a machine proving itself with its key gets what waits for it, less what it says it has; a
 * retired machine is told it is retired, whatever key it sends, since nothing it holds is of use any more; else null.
 */
export async function handOut(home: Home, sql: SQL, body: { machine?: unknown; key?: unknown; have?: unknown }): Promise<Fetched> {
  if (typeof body.machine !== "string" || typeof body.key !== "string") return null;
  const row = (await sql`select * from machines where machine = ${body.machine} and kind = 'added'` as MachineRow[])[0];
  if (!row) return null;
  if (row.state === "retired") return row.retired_key_hash === keyHash(body.key) ? { retired: true } : null;
  if (row.state !== "joined" || row.key_hash !== keyHash(body.key)) return null;
  const have = body.have && typeof body.have === "object" ? body.have as Record<string, unknown> : {};
  return { handed: await handOver(sql, home, body.machine, have) };
}

/** The address of the main machine's Board, from an added machine's home. */
const boardOf = (home: Home) => { const j = joinedTo(home); return j ? `http://${j.main}:${j.board}` : null; };

/** The versions of each handed secret this machine has taken: names and numbers, never a value. */
const takenFile = (home: Home) => join(home.secrets, ".taken");

function taken(home: Home): Record<string, number> {
  if (linkFree(home.root, takenFile(home), "file") !== "ok") return {};
  try { return JSON.parse(readFileSync(takenFile(home), "utf8")) as Record<string, number>; } catch { return {}; }
}

function keepTaken(home: Home, have: Record<string, number>): void {
  const fresh = `${takenFile(home)}.${randomBytes(6).toString("hex")}`;
  writeInHome(home, fresh, JSON.stringify(have), { mode: 0o600, fresh: true });
  renameSync(fresh, takenFile(home));
}

/**
 * A retired machine ends what it holds (SE16): first every plan login it is running, which no new one follows, so
 * nothing can sign one in again; then each plan login by its engine's own sign-out, every value of its store, and its
 * key for the vault copies last, so a cleanup cut short still proves itself at its next start and is told again. Null
 * once all of it is gone; else why not, with the key kept (X05).
 */
async function endHeld(home: Home, programs: Machine, clock: Clock): Promise<Line | null> {
  await closeLogins(home);
  const why = await signOutPlans(home, programs, clock);
  for (const name of heldHere(home)) if (name !== "key") removeValue(home, name);
  if (why) return why;
  if (heldHere(home).some((n) => n !== "key")) return line("whySecretsLeft");
  removeValue(home, "key");
  return null;
}

/**
 * Whether this is an added machine its main machine has retired: then it has ended what it held, and runs nothing
 * (SE16). A cleanup that could not end everything throws with its reason, and the machine keeps its key to try again.
 */
export async function retiredAtStart(home: Home, programs: Machine, clock: Clock): Promise<boolean> {
  if (joinedTo(home) === null) return false;
  const r = await fetchHanded(home, programs, clock);
  if (typeof r === "object") throw new HubError("RETIRE_UNFINISHED", line("chatsRetireUnfinished", { why: r.unfinished }));
  return r === "retired";
}

/**
 * The added machine's side, at its start and at each tick of its runtime: fetches what the Board set or removed for it,
 * writes it in its own store and says which versions it has; told it is retired, it ends every secret it holds (SE16).
 * It needs no database, so a retired machine, whose login is gone, still hears. "retired" once told so and all it held
 * is ended, else why not; a main machine that does not answer is asked again later.
 */
export async function fetchHanded(home: Home, programs: Machine, clock: Clock): Promise<"retired" | "fetched" | "unreached" | { unfinished: Line }> {
  const j = joinedTo(home);
  const board = boardOf(home);
  // A machine with no key of its own is not one the main machine knows: nothing is asked, and no key is made for it.
  const key = readValue(home, "key")?.trim();
  if (!j || !board || !key) return "unreached";
  const have = taken(home);
  let got: Fetched;
  try {
    const res = await fetch(`${board}/secrets/fetch`, {
      method: "POST", headers: machineHeaders({ machine: j.machine, key }), body: JSON.stringify({ machine: j.machine, key, have }), signal: AbortSignal.timeout(10_000),
    });
    got = res.ok ? await res.json() as Fetched : null;
  } catch { return "unreached"; }
  if (!got) return "unreached";
  if ("retired" in got) { const why = await endHeld(home, programs, clock); return why ? { unfinished: why } : "retired"; }
  // Only a value the Board hands every machine is taken this way; nothing else of this machine's is written from outside.
  for (const h of got.handed) {
    if (!everywhere(h.name)) continue;
    if ("remove" in h) removeValue(home, h.name);
    else writeValue(home, h.name, h.value);
    have[h.name] = h.version;
  }
  if (got.handed.length) keepTaken(home, have);
  return "fetched";
}

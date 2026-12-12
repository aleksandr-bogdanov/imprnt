import { machineHeaders } from "./request.ts";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HubError } from "../errors.ts";
import { linkFree, machineName, writeInHome, type Home } from "../home.ts";
import { line } from "../text/catalog.ts";

// An added machine's home says it joined a household: its own name there, which names its chats, its login and its
// warnings for good, and the main machine's Tailscale address and Board port (IH22). The file is the one thing that
// makes a home an added machine's, so the store is reached over Tailscale and the Board does not run here (IH10).

export interface Joined {
  /** This machine's name in the household, as its join request gave it; the Board's shown name may differ (IH14). */
  machine: string;
  /** The main machine's Tailscale address, where its database and Board answer. */
  main: string;
  /** The main machine's Board port, where the join request went. */
  board: number;
}

const fileOf = (home: Home) => join(home.root, "household.json");

/** The household this home joined, or null on a main machine or one not joined yet. */
export function joinedTo(home: Home): Joined | null {
  const file = fileOf(home);
  if (!existsSync(file)) return null;
  const j = JSON.parse(readFileSync(file, "utf8")) as Joined;
  return typeof j.machine === "string" && typeof j.main === "string" && Number.isInteger(j.board) ? j : null;
}

export function writeJoined(home: Home, j: Joined): void {
  mkdirSync(home.root, { recursive: true, mode: 0o700 });
  writeInHome(home, fileOf(home), JSON.stringify(j) + "\n", { mode: 0o600 });
}

/** This machine's household name: the joined or restored identity, otherwise the main machine's host name. */
export function thisMachine(home: Home): string {
  const file = join(home.root, "main-machine.json");
  const kept = linkFree(home.root, file, "file") === "ok" ? JSON.parse(readFileSync(file, "utf8")) as { machine?: string } : null;
  return joinedTo(home)?.machine ?? kept?.machine ?? machineName();
}

/** A replacement main machine keeps its household identity even with a different host name (BK16). */
export function restoredMain(home: Home, machine: string): void {
  writeInHome(home, join(home.root, "main-machine.json"), JSON.stringify({ machine }) + "\n", { mode: 0o600 });
}

/** The machine's key: made once, kept in its home where only the Hub's account reads it, and sent with its join request. */
export function keyOf(home: Home): string {
  const file = join(home.root, "key");
  if (lstatSync(file, { throwIfNoEntry: false })) {
    if (linkFree(home.root, file, "file") === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: file }));
    return readFileSync(file, "utf8").trim();
  }
  mkdirSync(home.root, { recursive: true, mode: 0o700 });
  chmodSync(home.root, 0o700);
  const key = randomBytes(32).toString("hex");
  writeInHome(home, file, key + "\n", { mode: 0o600, fresh: true });
  return key;
}

/**
 * An added machine asks its main machine's Board, proving itself with its key (IH22): the answer, or null when this is
 * no added machine, it holds no key, or the main machine refuses or does not answer.
 */
export async function askMain<T>(home: Home, path: string, body: Record<string, unknown>): Promise<T | null> {
  const j = joinedTo(home);
  const file = join(home.root, "key");
  const key = j && linkFree(home.root, file, "file") === "ok" ? readFileSync(file, "utf8").trim() : "";
  if (!j || !key) return null;
  try {
    const res = await fetch(`http://${j.main}:${j.board}${path}`, {
      method: "POST", headers: machineHeaders({ machine: j.machine, key }), signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ ...body, machine: j.machine, key }),
    });
    return res.ok ? await res.json() as T : null;
  } catch { return null; }
}

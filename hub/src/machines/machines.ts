import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { machineLogin } from "../home.ts";

// The household's machines as the store holds them: the main machine, which the install registers (IH10), and each
// added machine from its join request until it is retired (IH22 IH31).

export interface MachineRow {
  machine: string;
  name: string;
  kind: "main" | "added";
  state: "asking" | "joined" | "retired";
  key_hash: string | null;
  retired_key_hash: string | null;
  request_id: string;
  login: string | null;
  address: string | null;
  asked_at: Date;
  join_expires_at?: Date | null;
  joined_at: Date | null;
  retired_at: Date | null;
  retired_as: "retired" | "gone" | null;
  gone_said: boolean;
  version: string | null;
  settings_version: string | null;
  settings_changed: boolean;
  closed: boolean;
  /** The verifier of the password an asking machine made and keeps (SR24). */
  verifier?: string | null;
}

/** A key is kept only as its hash, so the store never holds what proves a machine's calls (IH22). */
export const keyHash = (key: string) => createHash("sha256").update(key).digest("hex");

/** The main machine, registered by its install: it is joined from the start and holds the store. */
export async function mainMachine(sql: SQL, machine: string, at: Date): Promise<void> {
  await sql`insert into machines (machine, name, kind, state, login, asked_at, joined_at, version) values (${machine}, ${machine}, 'main', 'joined', ${machineLogin(machine)}, ${at}, ${at}, ${hubVersion()})
            on conflict (machine) do nothing`;
}

export async function machineRows(sql: SQL): Promise<MachineRow[]> {
  return await sql`select * from machines order by (kind = 'main') desc, asked_at, machine` as MachineRow[];
}

/**
 * The machines the Hub expects: the main machine and every joined added one. Settings copies, update requests and
 * backup requests go only to these, so a retired machine gets none (IH31).
 */
export async function expectedMachines(sql: SQL): Promise<MachineRow[]> {
  return (await machineRows(sql)).filter((m) => m.state === "joined");
}

/** The Hub's version on this machine, read from its package file each time, so an update shows the new one (BD50). */
export function hubVersion(): string {
  return String((JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8")) as { version?: unknown }).version ?? "");
}

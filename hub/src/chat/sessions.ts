import type { SQL } from "bun";
import type { Engine } from "../engines/presets.ts";

/**
 * The engine conversations a chat's delete erases (CH23 WK27 BK17): each turn's, and each one only a record of its turn
 * names, as a worker's cut off before its turn was written; with `worker`, that worker's alone on its machine. A
 * deletion record keeps these, and a restore erases them again.
 */
export async function sessionsOf(sql: SQL, chat: number, worker?: { worker: number; machine: string }): Promise<{ engine: Engine; session: string }[]> {
  return (worker
    ? await sql`select engine, session from turns where worker = ${worker.worker} and session is not null
                union select preset->>'engine', session from turn_records where owner = 'worker' and chat = ${chat} and machine = ${worker.machine} and session is not null`
    : await sql`select engine, session from turns where chat = ${chat} and session is not null
                union select preset->>'engine', session from turn_records where chat = ${chat} and session is not null`) as { engine: Engine; session: string }[];
}

// Test-only: what page 219's tests share. A value a test makes up, and the "no copy" search for it: every file of the
// test's own folder (each Hub home with its settings, logs, store and vaults, the fake HOME, the fake engines' records
// and homes, every turn's own folder) but the exact holder files the test names for that value, and the whole database
// as text (SE04).
import type { SQL } from "bun";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Home } from "../home.ts";

/** A made-up value of the shape a real one has, new for each test, so a search finds only the test's own. */
export const madeUp = (prefix: string): string => `${prefix}${randomBytes(12).toString("hex")}`;

/** The whole database as text: every row of every table of the Hub's. */
export async function databaseText(sql: SQL): Promise<string> {
  const tables = await sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name` as { table_name: string }[];
  const out: string[] = [];
  for (const t of tables) {
    const rows = await sql.unsafe(`select x::text as row from "${t.table_name.replace(/"/g, '""')}" x`) as { row: string }[];
    out.push(...rows.map((r) => `${t.table_name}: ${r.row}`));
  }
  return out.join("\n");
}

/**
 * Where a made-up value has a copy it should not (SE04): each file under the test's folder that holds it, by its path
 * there, and "database" when a row holds it. Only the exact files in `held` may hold it, the store's holder files for
 * that value, and each home's database files, which the dump stands for, all but the server's log. A test asserts the
 * list is empty; it never prints the value.
 */
export async function copiesOf(root: string, homes: Home[], sql: SQL | null, value: string, held: string[] = []): Promise<string[]> {
  const found: string[] = [];
  const inside = (dir: string, p: string) => p === dir || p.startsWith(dir + sep);
  const skip = (p: string) => held.includes(p) || homes.some((h) => inside(h.database, p) && !inside(join(h.data, "log"), p));
  for (const name of readdirSync(root, { recursive: true }).map(String)) {
    const p = join(root, name);
    if (skip(p)) continue;
    try {
      if (lstatSync(p).isFile() && readFileSync(p, "latin1").includes(value)) found.push(relative(root, p));
    } catch { /* gone meanwhile */ }
  }
  if (sql && (await databaseText(sql)).includes(value)) found.push("database");
  return found;
}

/** Whether a file holds a value, as a yes or no a test asserts, so a failing test never prints the value. */
export const holds = (file: string, value: string): boolean => existsSync(file) && readFileSync(file, "utf8").includes(value);

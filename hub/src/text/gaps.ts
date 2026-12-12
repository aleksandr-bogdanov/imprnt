import type { SQL } from "bun";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { linkFree, writeInHome, type Home } from "../home.ts";
import { addGaps } from "../store/store.ts";
import { isGap, LINE_KEYS, type LineKey } from "./catalog.ts";
import type { Log } from "../log.ts";

function failed(log?: Log) { try { log?.write("warning", "logGapUnreadable"); } catch { /* A full disk cannot prevent the original page or check. */ } }

/** A shown gap counts even while the database is down, and survives the CLI or Board ending (X03). */
export function keepGaps(home: Home, keys: LineKey[], log?: Log): void {
  if (!keys.length) return;
  try {
  const folder = join(home.root, "gaps");
  if (linkFree(home.root, folder) === "refused") { failed(log); return; }
  mkdirSync(folder, { recursive: true });
  writeInHome(home, join(folder, `${crypto.randomUUID()}.json`), JSON.stringify(keys), { fresh: true, mode: 0o600 });
  } catch { failed(log); }
}

/**
 * Drain recorded showings under one shared lock, so concurrent Board and CLI readers never count a batch twice. A batch
 * that cannot be read stays where it is; only a check passes its log, so it is reported once per check, not on every
 * page a person opens.
 */
export async function flushGaps(home: Home, sql: SQL, log?: Log): Promise<void> {
  const folder = join(home.root, "gaps");
  if (linkFree(home.root, folder) !== "ok") return;
  let unread = false;
  await sql`select pg_advisory_lock(hashtext('imprnt-hub-gap-counts'))`;
  try {
    for (const name of (() => { try { return readdirSync(folder); } catch { unread = true; return []; } })()) {
      if (!/^[\da-f-]+\.json$/.test(name)) continue;
      const path = join(folder, name);
      let keys: string[];
      try {
        if (linkFree(home.root, path, "file") !== "ok") { unread = true; continue; }
        const value: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!Array.isArray(value) || !value.every(k => typeof k === "string" && LINE_KEYS.includes(k as LineKey) && isGap(k as LineKey))) throw new Error();
        keys = value;
      } catch { unread = true; continue; }
      await sql.begin(tx => addGaps(tx, keys));
      try { if (linkFree(home.root, path, "file") === "ok") rmSync(path); } catch { unread = true; }
    }
  } finally { await sql`select pg_advisory_unlock(hashtext('imprnt-hub-gap-counts'))`; }
  if (unread) failed(log);
}

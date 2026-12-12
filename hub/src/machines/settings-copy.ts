import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeInHome, type Home } from "../home.ts";
import { readSettings, saveSettings, underSettingsLock } from "../settings/settings.ts";

// The settings reach every machine by themselves (IH12): the main machine records each version of its settings file in
// the store, and each added machine compares the newest with the one it holds at every tick and fetches it when it
// differs. A copy changed on the added machine itself is never merged: that machine keeps it, takes no newer one, and
// the Board says it runs an older copy (IH21).

/**
 * The main machine's side: its settings file, as one read of it gave it, goes into the store when it is a version the
 * store lacks; the version and the body come from that one read, so they always describe the same file.
 */
export async function publishSettings(sql: SQL, home: Home, machine: string, at: Date): Promise<void> {
  await underSettingsLock(sql, async tx => {
    // Legacy files used the main machine's local zone. Pin it before publishing, also after a manual sparse edit.
    const saved = saveSettings(home.settings, {}, readSettings(home.settings).version);
    if (!saved.ok) return;
    const read = readSettings(home.settings);
    const latest = (await tx`select version from settings_versions order by id desc limit 1` as { version: string }[])[0];
    if (latest?.version !== read.version) await tx`insert into settings_versions (version, body, at) values (${read.version}, ${read.text}, ${at})`;
    await tx`update machines set settings_version = ${read.version}, settings_changed = false where machine = ${machine}`;
  });
}

/** What an added machine knows of its copy: the main machine's version it holds, and the fingerprint of what it wrote. */
interface Held { from: string; wrote: string }

const heldFile = (home: Home) => join(home.root, "settings-copy.json");
const fingerprint = (bytes: string) => createHash("sha256").update(bytes).digest("hex");

/**
 * The added machine's side: fetches the newest version when it differs from the one held, unless the copy here was
 * changed since it was written. Returns whether it wrote a new copy.
 */
export async function fetchSettings(sql: SQL, home: Home, machine: string): Promise<boolean> {
  const latest = (await sql`select version, body from settings_versions order by id desc limit 1` as { version: string; body: string }[])[0];
  const held: Held | null = existsSync(heldFile(home)) ? JSON.parse(readFileSync(heldFile(home), "utf8")) as Held : null;
  const here = existsSync(home.settings) ? readFileSync(home.settings, "utf8") : null;
  const changedHere = held !== null && (here === null || fingerprint(here) !== held.wrote);
  if (changedHere || !latest || latest.version === held?.from) {
    await sql`update machines set settings_version = ${held?.from ?? null}, settings_changed = ${changedHere} where machine = ${machine}`;
    return false;
  }
  // The copy says it is one, so nothing on this machine saves over it (BD47).
  const copy = JSON.stringify({ ...(JSON.parse(latest.body) as Record<string, unknown>), copy: true }, null, 2) + "\n";
  writeInHome(home, home.settings, copy);
  writeInHome(home, heldFile(home), JSON.stringify({ from: latest.version, wrote: fingerprint(copy) } satisfies Held) + "\n");
  await sql`update machines set settings_version = ${latest.version}, settings_changed = false where machine = ${machine}`;
  return true;
}

/** The newest settings version the main machine published, which every machine should run. */
export async function latestSettings(sql: SQL): Promise<string | null> {
  return (await sql`select version from settings_versions order by id desc limit 1` as { version: string }[])[0]?.version ?? null;
}

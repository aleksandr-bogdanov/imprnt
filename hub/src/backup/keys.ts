import { machineHeaders } from "../machines/request.ts";
import type { SQL } from "bun";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linkFree, writeInHome, type Home } from "../home.ts";
import { joinedTo, keyOf } from "../machines/joined.ts";
import { keyHash } from "../machines/machines.ts";
import { readSettings } from "../settings/settings.ts";
import { backupFolder, rcloneConfig } from "./programs.ts";
import { listBackup } from "../secrets/store.ts";

// The two archive keys and the recovery file (BK19 BK24 BK39 BK40). The keys are made once, on the main machine, at
// setup, and kept as files in the Hub's home, outside every archive: they open the archives, so no archive holds them.
// Every added machine gets them from the main machine's Board, proving itself with its machine key as it does for a
// file (IH10), together with the destinations' rclone sections. The recovery file holds both keys, the main machine's
// name and Board, the destinations in use, the active one first, and their rclone sections with every section they
// lean on: with it alone, the archives open on any machine and a lost machine comes back (BK16).

export const ARCHIVES = ["notes", "chats"] as const;
export type Archive = (typeof ARCHIVES)[number];

/** The folder at every destination that holds the archives and the full copies. */
export const BACKUP_DIR = "imprnt-hub-backup";

export const keyFile = (home: Home, archive: Archive) => join(home.root, "backup", "keys", archive);

/**
 * An archive's key file as restic and openssl are given it: a regular file of the Hub's home with no link on its way,
 * looked at where the program is started, or null (X42).
 */
export const keyLeaf = (home: Home, archive: Archive): string | null => linkFree(home.root, keyFile(home, archive), "file") === "ok" ? keyFile(home, archive) : null;
export const recoveryFile = (home: Home) => join(home.root, "backup", "recovery-file.txt");

/** A key in capitals and digits only: a word of its own, typed or pasted without mistakes. */
function newKey(): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  return [...randomBytes(40)].map((b) => abc[b & 31]).join("");
}

function readKey(home: Home, a: Archive): string | null {
  const f = keyFile(home, a);
  try { return linkFree(home.root, f, "file") === "ok" ? readFileSync(f, "utf8").trim() || null : null; } catch { return null; }
}

/** The two keys, or null where this machine has not both. */
export function keysOf(home: Home): Record<Archive, string> | null {
  const notes = readKey(home, "notes");
  const chats = readKey(home, "chats");
  return notes && chats ? { notes, chats } : null;
}

export function writeKeys(home: Home, keys: Record<Archive, string>): void {
  backupFolder(home);
  for (const a of ARCHIVES) if (readKey(home, a) !== keys[a]) writeInHome(home, keyFile(home, a), keys[a] + "\n", { mode: 0o600 });
}

/**
 * Setup on the main machine (BK19 BK22): the two keys, made only when the machine has neither. A key that went missing
 * comes back from the recovery file it saved; never is a surviving key replaced, since the archives open only with it.
 * Null when one is lost beyond that.
 */
export function makeKeys(home: Home): Record<Archive, string> | null {
  const have = { notes: readKey(home, "notes"), chats: readKey(home, "chats") };
  if (!have.notes && !have.chats) {
    const saved = parseRecovery(readRecovery(home) ?? "")?.keys;
    const keys = saved ?? { notes: newKey(), chats: newKey() };
    writeKeys(home, keys);
    return keys;
  }
  const saved = parseRecovery(readRecovery(home) ?? "")?.keys;
  const keys = { notes: have.notes ?? saved?.notes ?? null, chats: have.chats ?? saved?.chats ?? null };
  if (!keys.notes || !keys.chats) return null;
  writeKeys(home, keys as Record<Archive, string>);
  return keys as Record<Archive, string>;
}

/** The Hub's rclone config as text, empty when none. */
export function configText(home: Home): string {
  const f = rcloneConfig(home);
  return linkFree(home.root, f, "file") === "ok" ? readFileSync(f, "utf8") : "";
}

/** The sections of an rclone config, by remote name. */
export function sections(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let name: string | null = null;
  for (const row of text.split("\n")) {
    const m = row.match(/^\[([^\]]+)\]\s*$/);
    if (m) { name = m[1]!; out.set(name, `${row.trim()}\n`); continue; }
    if (name !== null && row.trim()) out.set(name, out.get(name)! + row + "\n");
  }
  return out;
}

/**
 * The sections the named remotes need: each one, and every section a value of it names as `name:`, as an alias, a crypt
 * or a union does, and theirs in turn. A value is one remote (`remote = name:path`, which may hold spaces), or a union's
 * upstreams, separated by spaces, one with a space in it in double quotes (rclone 1.75.0, "rclone help backend union":
 * '"upstreama:test/space:ro dir" upstreamb:').
 */
export function needed(all: Map<string, string>, names: string[]): string[] {
  const out = new Set<string>();
  const add = (n: string) => {
    if (out.has(n) || !all.has(n)) return;
    out.add(n);
    for (const row of all.get(n)!.split("\n").slice(1)) {
      const value = row.slice(row.indexOf("=") + 1).trim();
      for (const named of [value, ...(value.match(/"[^"]*"|\S+/g) ?? []).map((u) => u.replace(/^"|"$/g, ""))]) {
        if (named.includes(":")) add(named.slice(0, named.indexOf(":")));
      }
    }
  };
  for (const n of names) add(n);
  return [...out].map((n) => all.get(n)!);
}

/** Puts sections into the Hub's rclone config, each replacing the one of its name. */
export function addSections(home: Home, more: Map<string, string>): void {
  backupFolder(home);
  const all = sections(configText(home));
  for (const [k, v] of more) all.set(k, v);
  writeInHome(home, rcloneConfig(home), [...all.values()].join("\n"), { mode: 0o600 });
}

/** The remote name a destination lives in: `name` of `name:path`. */
export const remoteName = (remote: string) => remote.slice(0, remote.indexOf(":"));

export interface RestoreCopy { remote: string; machine: string; run: string; kind: "daily" | "full" }
export interface Recovery { copy?: RestoreCopy; keys: Record<Archive, string>; main: string | null; board: string | null; destinations: string[]; config: string }

/** The recovery file's text (BK39). */
export function recoveryText(r: Recovery): string {
  return [
    "imprnt Hub recovery file",
    `notes key: ${r.keys.notes}`,
    `chats key: ${r.keys.chats}`,
    ...(r.main ? [`main machine: ${r.main}`] : []),
    ...(r.board ? [`main board: ${r.board}`] : []),
    ...(r.copy ? [`restore copy: ${JSON.stringify(r.copy)}`] : []),
    ...r.destinations.map((d) => `destination: ${d}`),
    "",
    r.config,
  ].join("\n");
}

/** A recovery file read back, or null when it is not one. A remote's name may hold spaces, so a value runs to the line's end. */
export function parseRecovery(text: string): Recovery | null {
  const value = (k: string) => text.match(new RegExp(`^${k}: (.+?)\\s*$`, "m"))?.[1] ?? null;
  const notes = value("notes key");
  const chats = value("chats key");
  const destinations = [...text.matchAll(/^destination: (.+?)\s*$/gm)].map((m) => m[1]!);
  const at = text.search(/^\[/m);
  if (!text.startsWith("imprnt Hub recovery file") || !notes || !chats || !destinations.length) return null;
  let copy: RestoreCopy | undefined;
  const selected = value("restore copy");
  if (/^restore copy:/m.test(text) && !selected) return null;
  if (selected) {
    try { copy = JSON.parse(selected); } catch { return null; }
    if (!copy || !destinations.includes(copy.remote) || typeof copy.machine !== "string" || !copy.machine
      || typeof copy.run !== "string" || !/^[a-zA-Z0-9_-]+$/.test(copy.run) || !["daily", "full"].includes(copy.kind)) return null;
  }
  return { ...(copy ? { copy } : {}), keys: { notes, chats }, main: value("main machine"), board: value("main board"), destinations, config: at >= 0 ? text.slice(at) : "" };
}

/** The destinations in use: the active one first, then one on trial (BK22). */
export async function inUse(sql: SQL): Promise<{ id: number; remote: string; name: string; state: string }[]> {
  return (await sql`select id, remote, name, state from backup_destinations where state in ('active', 'trial') order by state = 'active' desc, id` as { id: number; remote: string; name: string; state: string }[]).map((d) => ({ ...d, id: Number(d.id) }));
}

/** Destinations whose copies remain reachable, even after copying there has stopped (BK35 X25). */
export async function recoverableDestinations(sql: SQL): Promise<{ remote: string }[]> {
  return await sql`select d.remote from backup_destinations d where d.state in ('active', 'trial')
    or exists (select 1 from backup_copies c where c.destination = d.id and c.removed_at is null)
    order by d.state = 'active' desc, d.id`;
}

/**
 * Writes the recovery file of the main machine as it is now, and returns its text (BK39 BK40): at setup, and again when
 * a switch of destination completes, so it opens the active destination first and every earlier destination with retained copies.
 */
export async function writeRecovery(home: Home, sql: SQL): Promise<string | null> {
  const keys = keysOf(home);
  if (!keys) return null;
  const main = (await sql`select machine, address from machines where kind = 'main'` as { machine: string; address: string | null }[])[0];
  const dests = (await recoverableDestinations(sql)).map((d) => d.remote);
  const text = recoveryText({
    keys, main: main?.machine ?? null, board: main?.address ? `${main.address}:${readSettings(home.settings).settings.port}` : null,
    destinations: dests, config: needed(sections(configText(home)), dests.map(remoteName)).join("\n"),
  });
  writeInHome(home, recoveryFile(home), text, { mode: 0o600 });
  // The keys, the destinations' logins and the file that holds them, listed on the main machine (SE02).
  if (main) await listBackup(sql, home, main.machine);
  return text;
}

/** The recovery file as last written, or null. */
export function readRecovery(home: Home): string | null {
  const f = recoveryFile(home);
  return linkFree(home.root, f, "file") === "ok" && existsSync(f) ? readFileSync(f, "utf8") : null;
}

/** Main side of the delivery: the keys and the destinations' sections, for a joined added machine proven by its key; else null. */
export async function keysFor(home: Home, sql: SQL, r: { machine?: unknown; key?: unknown }): Promise<{ notes: string; chats: string; config: string } | null> {
  if (typeof r.machine !== "string" || typeof r.key !== "string") return null;
  const ok = await sql`select 1 from machines where machine = ${r.machine} and kind = 'added' and state = 'joined' and key_hash = ${keyHash(r.key)}`;
  const keys = keysOf(home);
  if (!ok.length || !keys) return null;
  return { ...keys, config: needed(sections(configText(home)), (await recoverableDestinations(sql)).map((d) => remoteName(d.remote))).join("\n") };
}

/** What proves a machine's restore holds the recovery file: both keys and its name, hashed (BK16). */
export const recoveryProof = (keys: Record<Archive, string>, machine: string) => createHash("sha256").update(`${keys.notes}\n${keys.chats}\n${machine}`).digest("hex");

/**
 * An added machine's side (BK19): when it lacks the keys, or a destination in use or a section it leans on is not in
 * its rclone config, it asks the main machine's Board. True when it holds everything it needs now.
 */
export async function fetchKeys(home: Home, sql: SQL, signal?: AbortSignal): Promise<boolean> {
  const j = joinedTo(home);
  // The main machine made them: a key it cannot read fails that archive's copy alone.
  if (!j) return ARCHIVES.every((a) => linkFree(home.root, keyFile(home, a), "file") === "ok");
  const known = sections(configText(home));
  const dests = await recoverableDestinations(sql);
  // No backup set up yet: nothing to ask for.
  if (!dests.length) return false;
  const need = dests.some((d) => !known.has(remoteName(d.remote)));
  if (keysOf(home) && !need) return true;
  try {
    const res = await fetch(`http://${j.main}:${j.board}/backup/keys`, {
      method: "POST", headers: machineHeaders({ machine: j.machine, key: keyOf(home) }),
      body: JSON.stringify({ machine: j.machine, key: keyOf(home) }), signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
    });
    if (!res.ok) return false;
    const got = await res.json() as { notes: string; chats: string; config: string };
    writeKeys(home, { notes: got.notes, chats: got.chats });
    addSections(home, sections(got.config));
    // Held here now, listed on this machine (SE02).
    await listBackup(sql, home, j.machine);
    return true;
  } catch { return false; }
}

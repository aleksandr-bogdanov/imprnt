import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { HubError } from "./errors.ts";
import { line } from "./text/catalog.ts";

// The Hub's home: one folder that holds its settings, its database, its password files, its services and its logs.
// It is always named (by --home or IMPRNT_HUB_HOME), so no default can lead the Hub, or a test, into another one.

export interface Home {
  root: string;
  settings: string;
  /** The Hub's own cluster: its data in `data/`, its socket beside it. */
  database: string;
  data: string;
  passwords: string;
  services: string;
  logs: string;
  /**
   * The secret store's values on this machine (SE02): one file each, readable by the Hub's account only. A database
   * password and the machine's key stay where the machine made them (`passwords/`, `key`), since the Hub makes those
   * again by itself (SE05 SE18).
   */
  secrets: string;
  /** The keys agent setups pay with, one file each in the store, named as a preset names its key (EN18). */
  keys: string;
  /**
   * Each engine's own home, one per engine and login (`engines/<engine>/<login>/`): its login and its conversations live
   * there, never in a person's own engine settings, and a turn's own settings come in by the engine's flags instead.
   */
  engines: string;
  /** Each chat app's bot token, one file each in the store, named for its platform. */
  bots: string;
  /** The files people attached to their messages, by chat. */
  files: string;
  /** Each person's own folder: their vault, made by Core's setup, unless they named one they have (IH26 IH06). */
  people: string;
}

export function homeAt(root: string): Home {
  return {
    root,
    settings: join(root, "settings.json"),
    database: join(root, "database"),
    data: join(root, "database", "data"),
    passwords: join(root, "passwords"),
    services: join(root, "services"),
    logs: join(root, "logs"),
    secrets: join(root, "secrets"),
    keys: join(root, "secrets", "keys"),
    engines: join(root, "engines"),
    bots: join(root, "secrets", "bots"),
    files: join(root, "files"),
    people: join(root, "people"),
  };
}

/** A person's own folder, named by the id the store gave them, never by their name (IH26). */
export const personFolder = (home: Home, person: number) => join(home.people, String(person));

/** Where this machine keeps the place of each vault a person named (IH06 IH26): person id to the vault's real path. */
export const vaultsFile = (home: Home) => join(home.root, "vaults.json");

let namedCache: { file: string; stamp: string; vaults: Map<number, string> } | undefined;

/**
 * The vaults people named on this machine, by person (IH06): read from the home's own file, none when it does not read.
 * Kept while the file's stamp holds, as a sync looks a path up for every file it walks.
 */
export function namedVaults(home: Home): Map<number, string> {
  const file = vaultsFile(home);
  if (linkFree(home.root, file, "file") !== "ok") return new Map();
  try {
    const s = statSync(file);
    const stamp = `${s.ino}:${s.size}:${s.mtimeMs}`;
    if (namedCache?.file === file && namedCache.stamp === stamp) return namedCache.vaults;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const vaults = new Map<number, string>();
    for (const [id, path] of Object.entries(parsed)) if (/^\d+$/.test(id) && typeof path === "string" && isAbsolute(path)) vaults.set(Number(id), path);
    namedCache = { file, stamp, vaults };
    return vaults;
  } catch { return new Map(); }
}

/**
 * Where a person's vault is on this machine (IH06): where they named it, else in their own folder in the home. The one
 * place every part of the Hub takes a vault's path from.
 */
export const vaultPath = (home: Home, person: number): string => namedVaults(home).get(person) ?? join(personFolder(home, person), "vault");

/**
 * Records where a person's named vault is on this machine, the file written whole and then moved into place (IH26). The
 * person's own folder is made too: it is Core's home and holds their other files, wherever their vault is.
 */
export function nameVault(home: Home, person: number, path: string): void {
  const own = personFolder(home, person);
  const at = linkFree(home.root, own);
  if (at === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: own }));
  if (at === "absent") mkdirSync(own, { recursive: true, mode: 0o700 });
  const all: Record<string, string> = Object.fromEntries([...namedVaults(home)].map(([id, p]) => [String(id), p]));
  all[String(person)] = path;
  const file = vaultsFile(home);
  const fresh = `${file}.${process.pid}.tmp`;
  writeInHome(home, fresh, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  renameSync(fresh, file);
}

/**
 * `linkFree` for a path of the Hub's: one in its home, checked from the home, or one in a vault a person named on this
 * machine, checked from that vault, which they chose where it is (IH26). Anywhere else is refused, as outside the home.
 */
export function inHome(home: Home, path: string, leaf: "folder" | "file" = "folder"): "ok" | "absent" | "refused" {
  const at = linkFree(home.root, path, leaf);
  if (at !== "refused") return at;
  for (const vault of namedVaults(home).values()) if (path === vault || path.startsWith(vault + sep)) return linkFree(vault, path, leaf);
  return at;
}

/** The port in the name of the database's socket, and the port it listens on over Tailscale. Never 5432.
 * Test lanes that run at the same time each name their own port in IMPRNT_HUB_TEST_PORT (5435 to 5499), because every
 * test cluster also listens on 127.0.0.1 and two clusters cannot share one port there. */
export const DATABASE_PORT = lanePort(process.env.IMPRNT_HUB_TEST_PORT);

export function lanePort(named: string | undefined): number {
  const n = Number(named);
  return Number.isInteger(n) && n >= 5435 && n <= 5499 ? n : 5434;
}

/** The Hub's database inside its cluster. */
export const DATABASE_NAME = "imprnt_hub";

/** The cluster's own administrator, made by initdb, which makes the database, its tables and every machine's login. */
export const ADMIN_LOGIN = "hub_admin";

/** This machine's name as the household knows it before a person names it: its host name, without a domain. */
export function machineName(): string {
  return hostname().split(".")[0] || "this-machine";
}

/** This machine's own database login (each machine has its own). */
export function machineLogin(machine: string): string {
  return `hub_${machine.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`.slice(0, 60);
}

/**
 * Whether a path lies inside `base` with no link on the way (CH23 CH25 VN26 VN31 VN32): each part of it below the base
 * is read as itself, never followed, since a link could lead out of the Hub's home. Every part is a folder; with `leaf`
 * "file" the last part is a regular file instead. The base is taken by its real path, and the path may name it either
 * way, as a home configured through a link is still the home. "absent" when a part is not there yet; every part before
 * it was checked. The one check every create, delete and send of a stored file goes through.
 */
export function linkFree(base: string, path: string, leaf: "folder" | "file" = "folder"): "ok" | "absent" | "refused" {
  let at: string;
  try { at = realpathSync(base); } catch { return "absent"; }
  const inside = (rel: string) => rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  let rel = relative(base, path);
  if (!inside(rel)) rel = relative(at, path);
  if (!inside(rel)) return "refused";
  const parts = rel.split(sep).filter(Boolean);
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    const e = lstatSync(at, { throwIfNoEntry: false });
    if (!e) return "absent";
    if (e.isSymbolicLink()) return "refused";
    const last = i === parts.length - 1 && leaf === "file";
    if (last ? !e.isFile() : !e.isDirectory()) return "refused";
  }
  return leaf === "file" && !parts.length ? "refused" : "ok";
}

/**
 * Writes one file of the Hub's home, or of a vault a person named (IH26), only when neither the file nor a folder on
 * its way there is a link, so a link a person left in the home never leads a write outside it (IH22). `fresh` makes the file only if none is there.
 */
export function writeInHome(home: Home, path: string, data: string | Uint8Array, opts: { mode?: number; append?: boolean; fresh?: boolean } = {}): void {
  if (inHome(home, dirname(path)) === "refused" || inHome(home, path, "file") === "refused") {
    throw new HubError("BEHIND_LINK", line("causeBehindLink", { path }));
  }
  if (opts.append) appendFileSync(path, data);
  else writeFileSync(path, data, { ...(opts.mode === undefined ? {} : { mode: opts.mode }), flag: opts.fresh ? "wx" : "w" });
}

let account: string | undefined;
/**
 * The account this process runs as, named from its user id. Bun's `userInfo()` takes the name from USER and says
 * "unknown" without it, and an update runs the install in an environment built from nothing (IH04 IH25 IH37).
 */
export function accountName(): string {
  if (account !== undefined) return account;
  const p = Bun.spawnSync(["/usr/bin/id", "-un"], { env: {}, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
  const named = p.exitCode === 0 ? p.stdout.toString().trim() : "";
  return account = named || userInfo().username;
}

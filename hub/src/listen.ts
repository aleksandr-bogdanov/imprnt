import type { SQL } from "bun";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ADMIN_LOGIN, linkFree, machineLogin, type Home } from "./home.ts";
import { HubError } from "./errors.ts";
import { answers, connect, pgEnv, pgProgram } from "./store/postgres.ts";
import { joinedTo } from "./machines/joined.ts";
import { line } from "./text/catalog.ts";
import { runProgram } from "./runner.ts";
import { systemClock } from "./clock.ts";
import { readSettings } from "./settings/settings.ts";

// Where the Hub's database and the Board listen (IH20), answered in one place for the check and for the Board's start,
// so a database that listens wider stops the Board from starting exactly as it raises the check's warning.

const LOCAL = new Set(["", "localhost", "127.0.0.1", "::1"]);
const inTailscale = (a: string) => {
  const m = a.match(/^100\.(\d+)\.\d+\.\d+$/);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
};

/** The addresses of a listen list that are wider than the machine's Tailscale address and the machine itself (IH20). */
export function wider(addresses: string[], tailscale: string | null): string[] {
  return [...new Set(addresses.map((a) => a.trim()))].filter((a) => {
    if (LOCAL.has(a) || a === tailscale) return false;
    // With Tailscale down its address is unknown, so an address in its range is not judged wider.
    return !(tailscale === null && inTailscale(a));
  });
}

/** What the Board listens on: the Address setting or the Tailscale address, and the machine itself. */
export function boardAddresses(address: string | null, tailscale: string | null): string[] {
  return [...new Set([address ?? tailscale, "127.0.0.1"].filter((a): a is string => !!a))];
}

/** Check every configuration input before PostgreSQL reads it; never follow an include outside the home or a link. */
function checkConfig(home: Home, file: string, optional = false, depth = 0): void {
  const refused = () => new HubError("DATABASE_UNINSPECTED", line("refuseUninspected"));
  if (depth > 10) throw refused();
  const checked = linkFree(home.root, file, "file");
  if (checked === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: file }));
  if (checked === "absent") { if (optional) return; throw refused(); }
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(#.*)?$/.test(raw)) continue;
    // PostgreSQL's single-quoted strings permit doubled quotes and backslash escapes. Refuse syntax we
    // cannot inspect rather than let an unseen include reach another file. PostgreSQL validates the values.
    const m = raw.match(/^\s*([a-zA-Z_][a-zA-Z_0-9.]*)\s*=?\s*('(?:[^'\\]|\\.|'')*'|[^\s#'=]+)\s*(?:#.*)?$/);
    if (!m) throw refused();
    const name = m[1]!.toLowerCase();
    if (!name.startsWith("include") && name !== "data_directory") continue;
    const quoted = m[2]!;
    const value = quoted.startsWith("'") ? quoted.slice(1, -1).replace(/''|\\([0-7]{1,3}|.)/g, (all, c: string | undefined) => {
      if (all === "''") return "'";
      if (/^[0-7]+$/.test(c!)) return String.fromCharCode(parseInt(c!, 8));
      return ({ b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" } as Record<string, string>)[c!] ?? c!;
    }) : quoted;
    if (name === "data_directory") {
      // A different data directory also redirects postgresql.auto.conf, outside this installation's cluster.
      if (resolve(value) !== home.data) throw refused();
    } else if (name === "include_dir") {
      const dir = resolve(dirname(file), value);
      if (linkFree(home.root, dir) !== "ok") throw refused();
      for (const entry of readdirSync(dir).filter((n) => !n.startsWith(".") && n.endsWith(".conf"))) {
        checkConfig(home, join(dir, entry), false, depth + 1);
      }
    } else if (name === "include" || name === "include_if_exists") {
      checkConfig(home, resolve(dirname(file), value), name === "include_if_exists", depth + 1);
    } else throw refused();
  }
}

/** Ask PostgreSQL for its effective next-start value, including nested includes and ALTER SYSTEM, without starting it. */
export async function configuredListen(home: Home): Promise<string[]> {
  const config = join(home.data, "postgresql.conf");
  if (linkFree(home.root, config, "file") === "absent" && !existsSync(join(home.data, "PG_VERSION"))) return [];
  checkConfig(home, config);
  checkConfig(home, join(home.data, "postgresql.auto.conf"), true);
  const result = await runProgram([pgProgram("postgres"), "-D", home.data, "-C", "listen_addresses"], {
    env: pgEnv(), clock: systemClock, withinMs: 5000,
  });
  if (!result || result.code !== 0) throw new HubError("DATABASE_UNINSPECTED", line("refuseUninspected"));
  return result.out.trim().split(",");
}

export interface Listening { board: string[]; database: string[] }

/**
 * Where each part listens. The database: what the running server says when it answers, together with what its files
 * set, because a server still running wide after its file was edited back, and a file set wide that the next start
 * picks up, are both wider. The Board: the addresses its running servers are bound to, given by the Board itself, or,
 * with no Board running, the addresses it would bind.
 */
export async function listening(home: Home, tailscale: string | null, sql: SQL | null, board?: string[]): Promise<Listening> {
  const database = await configuredListen(home);
  if (sql) {
    // A running server that cannot be asked is not judged by its files: the error goes to the caller (IH20).
    const rows = await sql`show listen_addresses` as { listen_addresses: string }[];
    database.push(...String(rows[0]?.listen_addresses ?? "").split(","));
  }
  return {
    board: board ?? boardAddresses(readSettings(home.settings).settings.address, tailscale),
    database: [...new Set(database.map((a) => a.trim()))],
  };
}

/**
 * The addresses of each part that are wider than IH20 allows. The Board binds only addresses it names, so anything but
 * the Tailscale address and 127.0.0.1 is wider, a server bound to every address included (Bun names that one
 * "localhost"). The database's list is Postgres's own, where "localhost" and "" mean the machine itself.
 */
export function widerParts(l: Listening, tailscale: string | null): Listening {
  return {
    board: [...new Set(l.board)].filter((a) => a !== "127.0.0.1" && a !== tailscale && !(tailscale === null && inTailscale(a))),
    database: wider(l.database, tailscale),
  };
}


/** Every startup checks both the next configuration and the running server before starting any Hub part (IH20). */
export async function refuseListeners(home: Home, machine: string, address: string | null, store?: SQL | null): Promise<Listening> {
  if (address === null) throw new HubError("TAILSCALE_DOWN", line("refuseTailscale"));
  const joined = joinedTo(home);
  const check = (l: Listening) => {
    // An added machine has no Board and reaches the database at the main machine's address (IH10 IH20).
    const wide = joined ? { board: [], database: wider(l.database, joined.main) } : widerParts(l, address);
    for (const part of ["board", "database"] as const) if (wide[part].length) {
      throw new HubError("LISTENS_WIDE", line("refuseWide", { part: line(part === "board" ? "partBoard" : "partDatabase"), addresses: wide[part].join(", ") }));
    }
    return l;
  };
  check(await listening(home, address, null));
  // Repair can create a missing main cluster. There is no running database to inspect yet.
  if (!joined && !existsSync(join(home.data, "PG_VERSION"))) return await listening(home, address, null);
  if (store) {
    const live = await listening(home, address, store).catch(() => { throw new HubError("DATABASE_UNINSPECTED", line("refuseUninspected")); });
    return check(live);
  }
  let sql: SQL | null = null;
  let l: Listening;
  try {
    sql = connect(home, joined ? machineLogin(machine) : ADMIN_LOGIN, joined ? undefined : "postgres", 1);
    const a = await answers(sql);
    if (!a.ok && a.why !== "notRunning") throw new Error("uninspected");
    l = await listening(home, address, a.ok ? sql : null);
  } catch { throw new HubError("DATABASE_UNINSPECTED", line("refuseUninspected")); }
  finally { await sql?.close({ timeout: 0 }).catch(() => {}); }
  return check(l);
}

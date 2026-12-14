import { SQL } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HubError } from "../errors.ts";
import { DATABASE_NAME, DATABASE_PORT, type Home } from "../home.ts";
import { line } from "../text/catalog.ts";
import { joinedTo } from "../machines/joined.ts";

// The Hub's own Postgres cluster, inside its home. The Hub connects only through the socket in its home, with a login
// and a password file it made, so no default (PGHOST, PGPORT, port 5432) can lead it to another Postgres.

/** Where each platform's package puts PostgreSQL 17's programs, after IMPRNT_HUB_PG_BIN, which another machine sets. */
const PG_DIRS = [
  "/opt/homebrew/opt/postgresql@17/bin",
  "/usr/local/opt/postgresql@17/bin",
  "/usr/lib/postgresql/17/bin",
];

/** One of PostgreSQL's programs, found in one place, so another machine can point elsewhere: with IMPRNT_HUB_PG_BIN set, only there. */
export function pgProgram(name: "initdb" | "postgres" | "pg_ctl" | "pg_dump" | "psql"): string {
  const pointed = process.env.IMPRNT_HUB_PG_BIN;
  for (const dir of pointed ? [pointed] : PG_DIRS) if (existsSync(join(dir, name))) return join(dir, name);
  const found = pointed ? null : Bun.which(name);
  if (found) return found;
  throw new HubError("POSTGRES_MISSING", line("postgresMissing", { program: name }));
}

/** The environment Postgres's programs run in: nothing from the caller's that could name another database. */
export function pgEnv(): Record<string, string> {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", LC_ALL: "C" };
}

/** Runs one of Postgres's programs with an argument array, and refuses with its own words when it fails. */
export function runPg(name: "initdb" | "pg_ctl", args: string[]): string {
  const r = Bun.spawnSync([pgProgram(name), ...args], { env: pgEnv(), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  if (r.exitCode !== 0) {
    throw new HubError("POSTGRES_FAILED", line("postgresFailed", { program: name, reason: (r.stderr.toString() || r.stdout.toString()).trim() }));
  }
  return r.stdout.toString();
}

export const socketPath = (home: Home) => join(home.database, `.s.PGSQL.${DATABASE_PORT}`);

/** A login's password, from its own file in the home. */
export const passwordOf = (home: Home, login: string) => readFileSync(join(home.passwords, login), "utf8").trim();

/**
 * A connection to the Hub's database (or another database of the cluster) as one login: over the home's socket on the
 * main machine, and over Tailscale to the main machine's address on an added one, which holds no database (IH22).
 */
export function connect(home: Home, login: string, database = DATABASE_NAME, max = 2): SQL {
  const joined = joinedTo(home);
  const options = { username: login, password: passwordOf(home, login), database, max, connectionTimeout: 5 };
  if (joined) return oneAtATime(new SQL({ ...options, hostname: joined.main, port: DATABASE_PORT }));
  const socket = socketPath(home);
  const sql = new SQL({ ...options, path: socket });
  if (sql.options.path === socket) return oneAtATime(sql);
  // Bun's client keeps a socket path only when the file exists when it is made, and otherwise connects over TCP to
  // PGHOST and PGPORT or localhost:5432, where another Postgres may answer. A missing socket means the Hub's database
  // is not running, so the client gets a path that is no socket: every query fails at once as not running
  // (`answers`), and nothing reaches a server.
  void sql.close({ timeout: 0 }).catch(() => {});
  return oneAtATime(new SQL({ ...options, path: "/dev/null" }));
}

/**
 * Bun's own SQL object, whose statements and transactions start one at a time. Under Bun 1.3.14 overlapping
 * transactions and statements have been seen to wait forever with no statement running on the server, at a pool of one
 * connection as at two, and its cause in Bun is not known; one at a time is what the store promises every caller,
 * the Board and the check included. Nothing else changes: a template call gives Bun's
 * own lazy query, so `.values()` and a helper such as `sql([ids])` work as they do on Bun's object, and only the
 * query's start waits for its turn. Code inside a transaction uses that transaction, never the object it came from, so
 * the line never waits on itself.
 *
 * Every way Bun 1.3.14 starts work goes through the line: on a query `then`, `catch`, `finally`, `execute` and `run`
 * (each of them starts it in Bun's Query); on the object `begin`, `transaction`, the distributed ones, `unsafe` and
 * `file`. A reserved connection would run outside the line, so the store refuses one.
 */
export function oneAtATime(sql: SQL): SQL {
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => PromiseLike<T>): Promise<T> => {
    const next = last.then(run, run);
    last = next.then(() => {}, () => {});
    return next;
  };
  const queued = <Q extends object>(query: Q): Q => {
    const own = (query as unknown as PromiseLike<unknown>).then.bind(query);
    let turn: Promise<unknown> | null = null;
    // Bun's own `then` starts the query; it is called only once the query's turn has come.
    const start = () => (turn ??= inTurn(() => new Promise((resolve, reject) => own(resolve, reject))));
    // An `await` takes the failure through `no` and drops the promise it chained, which would otherwise report it
    // again as unhandled; so does Bun's own `finally`, which it calls on every query to free its connection. Code that
    // chains on either still gets the failure.
    const handled = <T>(out: Promise<T>): Promise<T> => { out.catch(() => {}); return out; };
    const then = (ok?: (v: unknown) => unknown, no?: (e: unknown) => unknown) => handled(start().then(ok, no));
    const set = (name: string, value: unknown) => Object.defineProperty(query, name, { value });
    set("then", then);
    set("catch", (no?: (e: unknown) => unknown) => then(undefined, no));
    set("finally", (done?: () => void) => handled(start().finally(done)));
    // Started now, in its turn; a failure reaches whoever awaits the query.
    set("execute", () => { start().catch(() => {}); return query; });
    set("run", async () => { await start(); return query; });
    return query;
  };
  const strings = (a: unknown) => Array.isArray(a) && Object.hasOwn(a, "raw");
  const TURNS = ["begin", "transaction", "beginDistributed", "distributed", "commitDistributed", "rollbackDistributed"];
  return new Proxy(sql, {
    apply: (target, self, args) => {
      const made = Reflect.apply(target, self, args);
      return strings(args[0]) ? queued(made) : made;
    },
    get: (target, name) => {
      if (typeof name === "string" && TURNS.includes(name)) {
        return (...args: unknown[]) => inTurn(() => (Reflect.get(target, name) as (...a: unknown[]) => Promise<unknown>)(...args));
      }
      if (name === "unsafe") return (...args: Parameters<SQL["unsafe"]>) => queued(target.unsafe(...args));
      if (name === "file") return async (path: string, args: unknown[] = []) => await queued(target.unsafe(await Bun.file(path).text(), args as never));
      if (name === "reserve") return () => Promise.reject(new Error("The Hub's store takes no reserved connection: its statements go one at a time."));
      const value = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Whether the cluster in the home answers on its socket as this login: the check's "the database answers". */
export async function answers(sql: SQL): Promise<{ ok: true } | { ok: false; why: "notRunning" | "loginRefused" | "noAnswer" }> {
  try {
    await sql`select 1`;
    return { ok: true };
  } catch (e) {
    const text = String((e as Error).message ?? e);
    if (/password authentication failed|role .* does not exist/i.test(text)) return { ok: false, why: "loginRefused" };
    if (/ENOENT|ECONNREFUSED|no such file|connection closed|Failed to connect/i.test(text)) return { ok: false, why: "notRunning" };
    return { ok: false, why: "noAnswer" };
  }
}

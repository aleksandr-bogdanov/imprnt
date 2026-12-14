import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_LOGIN } from "./home.ts";
import { configuredListen, refuseListeners } from "./listen.ts";
import { answers, connect, socketPath } from "./store/postgres.ts";
import { superPass, type SuperState } from "./repair/runtime.ts";
import { doneAll, testHome } from "./test-home.ts";

afterEach(doneAll);
const SLOW = 180_000;

test("[IH20] install and repair refuse included wide listeners before starting a stopped cluster", async () => {
  const t = testHome();
  await t.install();
  await t.services.stop("database");
  const config = join(t.home.data, "postgresql.conf");
  const original = readFileSync(config, "utf8");
  const dir = join(t.home.data, "settings#included");
  mkdirSync(dir);
  writeFileSync(join(dir, "addresses.conf"), "listen_addresses = '*' # not local\n");
  // Relative names are resolved from each including file; a # inside quotes is not a comment.
  writeFileSync(join(t.home.data, "nested.conf"), "include 'settings#included/addresses.conf'\n");
  const starts: string[] = [];
  const start = t.services.start;
  t.services.start = async (part) => { starts.push(part); return await start(part); };
  for (const include of ["include 'nested.conf'", "include_if_exists 'nested.conf'", "include_dir 'settings#included'"]) {
    writeFileSync(config, `${original}\n${include}\n`);
    await expect(t.install(["main"], "database")).rejects.toThrow("IH20");
    const state: SuperState = { since: t.clock.now(), checkedAt: null, dbTries: [], slow: null };
    await expect(superPass({ home: t.home, db: async () => null, clock: t.clock, machine: t.machine,
      log: t.log, services: t.services, tailscale: t.tailscale, programs: t.programs }, state)).rejects.toThrow("IH20");
    expect(await configuredListen(t.home)).toEqual(["*"]);
    expect(starts).toEqual([]);
    expect(await t.services.running("database")).toBe(false);
  }
}, SLOW);

test("[IH20] a stopped database with another Postgres on the default port is not running, and nothing reaches that server", async () => {
  const t = testHome();
  await t.install();
  await t.services.stop("database");
  expect(existsSync(socketPath(t.home))).toBe(false);
  // Another Postgres on this machine: it turns down the Hub's login, as one on port 5432 would. The client's defaults
  // point at it, so a fallback to TCP would reach it.
  let reached = 0;
  const body = Buffer.from("SFATAL\0C28P01\0Mpassword authentication failed for user \"hub_admin\"\0\0");
  const head = Buffer.alloc(5);
  head.write("E");
  head.writeInt32BE(body.length + 4, 1);
  const other = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open() { reached++; }, data(s) { s.write(Buffer.concat([head, body])); s.end(); } } });
  const before = { host: process.env.PGHOST, port: process.env.PGPORT };
  process.env.PGHOST = "127.0.0.1";
  process.env.PGPORT = String(other.port);
  try {
    const sql = connect(t.home, ADMIN_LOGIN, "postgres", 1);
    try { expect(await answers(sql)).toEqual({ ok: false, why: "notRunning" }); } finally { await sql.close({ timeout: 0 }); }
    expect((await refuseListeners(t.home, t.machine, await t.tailscale.address())).database).not.toHaveLength(0);
    expect(reached).toBe(0);
  } finally {
    for (const [name, value] of [["PGHOST", before.host], ["PGPORT", before.port]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    other.stop(true);
  }
}, SLOW);

test("[IH20] effective configuration honors include order, optional absence and ALTER SYSTEM overrides", async () => {
  const t = testHome();
  await t.install();
  await t.services.stop("database");
  const dir = join(t.home.data, "settings");
  mkdirSync(dir);
  writeFileSync(join(dir, "10-wide.conf"), "listen_addresses = '*'\n");
  writeFileSync(join(dir, "20-local.conf"), "listen_addresses = '127.0.0.1'\n");
  writeFileSync(join(dir, ".hidden.conf"), "listen_addresses = '*'\n");
  writeFileSync(join(dir, "last.txt"), "listen_addresses = '*'\n");
  appendFileSync(join(t.home.data, "postgresql.conf"), "\ninclude_if_exists 'absent.conf'\ninclude_dir 'settings'\n");
  expect(await configuredListen(t.home)).toEqual(["127.0.0.1"]);
  appendFileSync(join(t.home.data, "postgresql.auto.conf"), "\nlisten_addresses = '::1'\n");
  expect(await configuredListen(t.home)).toEqual(["::1"]);
}, SLOW);

test("[IH20][X42] unreadable, cyclic and linked includes refuse inspection instead of hiding configuration", async () => {
  const t = testHome();
  await t.install();
  await t.services.stop("database");
  const config = join(t.home.data, "postgresql.conf");
  const original = readFileSync(config, "utf8");
  const outside = join(t.fakeHome, "external.conf");
  writeFileSync(outside, "listen_addresses = '*'\n");
  symlinkSync(outside, join(t.home.data, "linked.conf"));
  writeFileSync(join(t.home.data, "cycle.conf"), "include 'cycle.conf'\n");
  for (const name of ["missing.conf", "linked.conf", "cycle.conf", outside]) {
    writeFileSync(config, `${original}\ninclude '${name}'\n`);
    await expect(configuredListen(t.home)).rejects.toThrow();
    expect(await t.services.running("database")).toBe(false);
  }
}, SLOW);

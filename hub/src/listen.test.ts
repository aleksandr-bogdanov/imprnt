import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configuredListen } from "./listen.ts";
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

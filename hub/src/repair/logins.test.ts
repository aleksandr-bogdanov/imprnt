import { afterEach, expect, test } from "bun:test";
import { SQL } from "bun";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { machineLoginsBack, rejoinFor } from "../backup/restore.ts";
import { recoveryProof, writeKeys } from "../backup/keys.ts";
import { ADMIN_LOGIN, DATABASE_NAME, machineLogin } from "../home.ts";
import { askToJoin, joinState, sayYes } from "../machines/join.ts";
import { retire } from "../machines/retire.ts";
import { scramVerifier, VERIFIER } from "../machines/verifier.ts";
import { connect, passwordOf, socketPath } from "../store/postgres.ts";
import { doneAll, onDone, testHome, type TestHome } from "../test-home.ts";

afterEach(doneAll);

const SLOW = 60_000;
const KEY = (n: number) => String(n).repeat(64).slice(0, 64);

/** Whether a login connects to the Hub's database with a password, as a machine with that password would. */
async function connects(t: TestHome, login: string, password: string): Promise<boolean> {
  const sql = new SQL({ path: socketPath(t.home), username: login, password, database: DATABASE_NAME, max: 1, connectionTimeout: 5 });
  try { await sql`select 1`; return true; } catch { return false; } finally { await sql.close({ timeout: 0 }).catch(() => {}); }
}

async function main(): Promise<{ t: TestHome; sql: SQL; admin: SQL }> {
  const t = testHome();
  expect((await t.installed()).code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  const admin = connect(t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  onDone(async () => { await sql.close({ timeout: 0 }); await admin.close({ timeout: 0 }); });
  return { t, sql, admin };
}

/** An added machine that made its own password and joined with its verifier. */
async function joined(m: { t: TestHome; sql: SQL }, name: string, n: number): Promise<{ login: string; password: string }> {
  const password = `own-${name}-password-0123456789`;
  await askToJoin(m.sql, { machine: name, key: KEY(n), verifier: scramVerifier(password), address: "127.0.0.1" }, m.t.clock.now());
  await sayYes({ home: m.t.home, sql: m.sql, machine: m.t.machine }, name, name, m.t.clock.now());
  return { login: machineLogin(name), password };
}

test("[SR24] each machine connects with its own login and a password it makes and never sends: the main machine gets only its verifier", async () => {
  const m = await main();
  const attic = await joined(m, "attic", 1);
  expect(existsSync(join(m.t.home.passwords, attic.login))).toBe(false);
  expect(await connects(m.t, attic.login, attic.password)).toBe(true);
  expect(await joinState(m.t.home, m.sql, { machine: "attic", key: KEY(1) }, m.t.clock.now())).toEqual({ state: "joined", login: attic.login });
  const role = (await m.admin`select rolpassword from pg_authid where rolname = ${attic.login}` as { rolpassword: string }[])[0]!.rolpassword;
  expect(role).toMatch(VERIFIER);
  // A request with no verifier, or one that is not a verifier, is refused: the main machine makes no password in its place.
  for (const verifier of [undefined, "", "plain-password", "SCRAM-SHA-256$4096:abc$def:gh'i"]) {
    expect(await askToJoin(m.sql, { machine: "cellar", key: KEY(3), verifier, address: "127.0.0.1" }, m.t.clock.now())).toEqual({ state: "refused" });
  }
  expect((await m.sql`select 1 from machines where machine = 'cellar'`).length).toBe(0);
  expect(existsSync(join(m.t.home.passwords, machineLogin("cellar")))).toBe(false);
  expect(await sayYes({ home: m.t.home, sql: m.sql, machine: m.t.machine }, "cellar", "cellar", m.t.clock.now())).toBeNull();
  expect((await m.admin`select 1 from pg_roles where rolname = ${machineLogin("cellar")}`).length).toBe(0);
}, SLOW);

test("[SR25] a household from before, whose machine joined with a password the main machine made, keeps it as its verifier at the next install, unchanged, so a restore lets it in", async () => {
  const m = await main();
  // The old way: the main machine made the attic's password, and the store kept no verifier of it.
  const login = machineLogin("attic");
  const password = "an-old-password-from-before-0123456";
  await m.admin.unsafe(`create role ${login} login password '${password}'`);
  await m.sql`insert into machines (machine, name, kind, state, key_hash, login, address, asked_at, joined_at) values ('attic', 'attic', 'added', 'joined', 'x', ${login}, '127.0.0.1', ${m.t.clock.now()}, ${m.t.clock.now()})`;
  const before = (await m.admin`select rolpassword from pg_authid where rolname = ${login}` as { rolpassword: string }[])[0]!.rolpassword;
  expect((await m.sql`select 1 from login_verifiers where login = ${login}`).length).toBe(0);
  expect((await m.t.install()).code).toBe(0);
  // Kept as it was, nothing rotated.
  expect((await m.sql`select verifier from login_verifiers where login = ${login}` as { verifier: string }[])[0]!.verifier).toBe(before);
  expect((await m.admin`select rolpassword from pg_authid where rolname = ${login}` as { rolpassword: string }[])[0]!.rolpassword).toBe(before);
  // The cluster made new from the dump: the restore's step makes the login again, and the attic connects unchanged.
  await m.admin.unsafe(`drop role ${login}`);
  await machineLoginsBack(m.t.home, m.admin);
  expect(await connects(m.t, login, password)).toBe(true);
}, SLOW);

test("[SR25] the database keeps only each password's verifier, which its dump carries; after a restore every machine connects unchanged", async () => {
  const m = await main();
  const attic = await joined(m, "attic", 1);
  const own = machineLogin(m.t.machine);
  const kept = await m.sql`select login, verifier from login_verifiers order by login` as { login: string; verifier: string }[];
  expect(kept.map((k) => k.login).sort()).toEqual([attic.login, own].sort());
  for (const k of kept) expect(k.verifier).toMatch(VERIFIER);
  expect(kept.some((k) => k.verifier.includes(attic.password) || k.verifier.includes(passwordOf(m.t.home, own)))).toBe(false);
  // The cluster is made new from the dump: the roles are gone, the table that holds the verifiers came back.
  await m.admin.unsafe(`drop owned by ${attic.login}`);
  await m.admin.unsafe(`drop role ${attic.login}`);
  expect(await connects(m.t, attic.login, attic.password)).toBe(false);
  await machineLoginsBack(m.t.home, m.admin);
  expect(await connects(m.t, attic.login, attic.password)).toBe(true);
  expect(await connects(m.t, own, passwordOf(m.t.home, own))).toBe(true);
  expect(existsSync(join(m.t.home.passwords, attic.login))).toBe(false);
}, SLOW);

test("[SR33] a machine restored from the backups makes its database login again: a new password it keeps, its verifier to the database; nobody copies a password", async () => {
  const m = await main();
  const attic = await joined(m, "attic", 1);
  const keys = { notes: "a".repeat(64), chats: "b".repeat(64) };
  writeKeys(m.t.home, keys);
  const fresh = "a-new-password-made-on-the-attic-01";
  const proof = recoveryProof(keys, "attic");
  // Without a verifier nothing is made and no password is handed out.
  expect(await rejoinFor(m.t.home, m.sql, { machine: "attic", key: KEY(2), proof, address: "127.0.0.1" }, keys)).toBeNull();
  expect(await rejoinFor(m.t.home, m.sql, { machine: "attic", key: KEY(2), proof, verifier: scramVerifier(fresh), address: "127.0.0.1" }, keys)).toEqual({ login: attic.login });
  expect(await connects(m.t, attic.login, fresh)).toBe(true);
  expect(await connects(m.t, attic.login, attic.password)).toBe(false);
  expect(existsSync(join(m.t.home.passwords, attic.login))).toBe(false);
}, SLOW);

test("[SR26] when a machine is lost, only its login is removed", async () => {
  const m = await main();
  const attic = await joined(m, "attic", 1);
  const cellar = await joined(m, "cellar", 3);
  const none = { fetchAll: async () => ({ copied: [], failed: [] }), unsynced: async () => 0, lastSync: async () => null };
  // Unseen for longer than Gone after.
  m.t.clock.advance(30 * 86_400_000);
  const r = await retire({ home: m.t.home, sql: m.sql, clock: m.t.clock, vaultCopies: none, goneAfterDays: 7 }, "attic", "gone", m.t.clock.now());
  expect(r?.ok).toBe(true);
  expect(await connects(m.t, attic.login, attic.password)).toBe(false);
  expect(await connects(m.t, cellar.login, cellar.password)).toBe(true);
  expect(await connects(m.t, machineLogin(m.t.machine), passwordOf(m.t.home, machineLogin(m.t.machine)))).toBe(true);
  const left = (await m.sql`select login from login_verifiers order by login` as { login: string }[]).map((x) => x.login);
  expect(left).not.toContain(attic.login);
  expect(left).toContain(cellar.login);
}, SLOW);

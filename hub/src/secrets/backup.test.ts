import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { backupTick } from "../backup/loop.ts";
import { fetchHanded } from "./handover.ts";
import { join } from "node:path";
import type { SQL } from "bun";
import { doneAll } from "../test-home.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { runCheck } from "../check.ts";
import { said } from "../text/said.ts";
import { copyNow } from "../backup/copy.ts";
import { readRecovery } from "../backup/keys.ts";
import { answerRestores, filesIn, restoreFile, restoreWhole } from "../backup/restore.ts";
import { setting } from "../chat/test-chats.ts";
import { backupRig, bytesUnder, filesUnder, openSealedFile, pausing, restoreInto, snapshotsAt, type BackupRig } from "../backup/test-backup.ts";
import { engineHome } from "../engines/driver.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { loginEnded } from "../logins/command.ts";
import { listSet, setSecret, writeValue } from "./store.ts";
import { madeUp } from "./test-secrets.ts";
import { line } from "../text/catalog.ts";

// Page 219 with the backup (SE18): after a whole restore with Back up secrets off, what the Hub makes it makes again,
// and every secret whose value did not come back shows as not set, with one warning naming them until they are set.

afterEach(doneAll);

const SLOW = 240_000;

/** A connection of the machine's own login, made now, as a program started after the restore makes one. */
async function fresh<T>(r: BackupRig, work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  try { return await work(sql); } finally { await sql.close({ timeout: 0 }); }
}

releaseTest("[SE18] after a whole restore with Back up secrets off, the machines connect with nothing typed, every secret that did not come back shows as not set, and one warning names them until each is set on the Board", async () => {
  const r = await backupRig();
  const home = r.h.t.home;
  const at = r.h.t.clock.now();
  for (const name of ["bots/telegram", "keys/openrouter"]) await setSecret(r.h.sql, home, r.h.t.machine, name, () => writeValue(home, name, madeUp("v-")), "board", at);
  // A tool login, its tokens in the store, its row in the database.
  await r.h.sql`insert into tool_logins (person, tool, state, version, renewable, resource) values (1, 'tasks', 'works', 1, true, 'https://tasks.example.test/mcp')`;
  await setSecret(r.h.sql, home, r.h.t.machine, "tool-logins/1/tasks", () => writeValue(home, "tool-logins/1/tasks", JSON.stringify({ access: madeUp("at-"), refresh: madeUp("rt-"), clientSecret: null, version: 1 })), { account: "mara@example.test" }, at);
  await copyNow(r.deps);
  const recovery = readRecovery(home)!;
  // The machine is lost: its database, its passwords and the store's values with it.
  await r.h.t.services.stop("database");
  for (const p of [home.database, home.passwords, home.secrets, join(home.root, "backup")]) rmSync(p, { recursive: true, force: true });
  const back = await restoreWhole({ home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  expect(back).toMatchObject({ ok: true });
  // The machine's login connects with the password the restore made, which is listed as set by the install.
  const rows: string[] = await fresh(r, async (sql) => (await sql`select name, set_at is not null as set, set_by from secrets where holder = ${r.h.t.machine} order by name`).map((x: any) => `${x.name} ${x.set ? x.set_by : "not set"}`));
  // The backup's keys and logins came back from the recovery file, as the Hub makes them; what a person typed did not.
  expect(rows.filter((x) => !x.startsWith("passwords/"))).toEqual(["backup-keys/chats install", "backup-keys/notes install", "backup/rclone install", "backup/recovery install",
    "bots/telegram not set", "keys/openrouter not set", "tool-logins/1/tasks not set"]);
  // The tool login whose tokens did not come back is missing, as its person is told, never working with none.
  expect(await fresh(r, async (sql) => (await sql`select state, version, renewable from tool_logins`).map((x: any) => `${x.state} ${x.version} ${x.renewable}`))).toEqual(["missing 2 false"]);
  expect(rows.filter((x) => x.startsWith("passwords/")).every((x) => x.endsWith(" install"))).toBe(true);
  expect((await r.board.get("/secrets")).text).toContain(`Telegram bot token · Household · on ${r.h.t.machine} · Not set`);
  const restored = async () => {
    await runCheck({ home, tailscale: r.h.t.tailscale, clock: r.h.t.clock, machine: r.h.t.machine, log: r.h.t.log, programs: r.h.t.programs });
    return await fresh(r, async (sql) => (await sql`select what, todo from warnings where kind = 'secrets-restored'`).map((w: any) => `${said(w.what)} ${said(w.todo)}`));
  };
  expect(await restored()).toEqual([`${line("secretRestoredWhat", { n: "3", secrets: "the Telegram bot token, the openrouter key and the tasks account" })} ${line("secretRestoredTodo")}`]);
  expect((await r.board.get("/")).text).toContain(`${line("secretRestoredWhat", { n: "3", secrets: "the Telegram bot token, the openrouter key and the tasks account" })} ${line("secretRestoredTodo")}`);
  // Typed on the Board, one at a time: the warning names what is left, then goes.
  await r.board.post("/secrets/set", { name: "bots/telegram", value: madeUp("424242:") });
  expect(await restored()).toEqual([`${line("secretRestoredWhat", { n: "2", secrets: "the openrouter key and the tasks account" })} ${line("secretRestoredTodo")}`]);
  await r.board.post("/secrets/set", { name: "keys/openrouter", value: madeUp("sk-or-v1-") });
  expect(await restored()).toEqual([`${line("secretRestoredWhat", { n: "1", secrets: "the tasks account" })} ${line("secretRestoredTodo")}`]);
  // A tool login comes back by its own sign-in, never typed, which writes its tokens and lists it as set: the warning goes.
  writeValue(home, "tool-logins/1/tasks", JSON.stringify({ access: madeUp("at-"), refresh: null, clientSecret: null, version: 3 }));
  await fresh(r, (sql) => listSet(sql, "tool-logins/1/tasks", r.h.t.machine, { account: "mara@example.test" }, r.h.t.clock.now()));
  expect(await restored()).toEqual([]);
}, SLOW);

test("[SE03][SE14] with Back up secrets on, a one-file restore offers no credential and writes none, asked on this machine or through the store", async () => {
  const r = await backupRig();
  const home = r.h.t.home;
  setting(r.h, { backupSecrets: "on" });
  await setSecret(r.h.sql, home, r.h.t.machine, "keys/openrouter", () => writeValue(home, "keys/openrouter", madeUp("sk-or-v1-")), "board", r.h.t.clock.now());
  await copyNow(r.deps);
  const copy = Number((await r.h.sql`select id from backup_copies where archive = 'notes' and kind = 'daily' order by id desc limit 1`)[0].id);
  const credential = (f: string) => [home.secrets, home.passwords, join(home.root, "backup")].some((d) => f.startsWith(d + "/")) || f === join(home.root, "key");
  const files = await filesIn(r.deps, copy);
  expect([files.includes(home.settings), files.filter(credential).length]).toEqual([true, 0]);
  // Asked for all the same, it is refused, and no copy of it is written beside it.
  const refused = line("backupRestoreRefused");
  expect(String(await restoreFile(r.deps, copy, join(home.keys, "openrouter")))).toBe(refused);
  expect(readdirSync(home.keys)).toEqual(["openrouter"]);
  // Asked through the store, as another machine's Board asks this one: refused the same.
  const password = join(home.passwords, machineLogin(r.h.t.machine));
  await r.h.sql`insert into backup_restores (machine, copy, file, asked_at) values (${r.h.t.machine}, ${copy}, ${password}, ${r.h.t.clock.now()})`;
  await answerRestores(r.deps);
  expect((await r.h.sql`select said from backup_restores`)[0].said.text).toBe(refused);
  expect(readdirSync(home.passwords).filter((n) => n.includes("restored")).length).toBe(0);
}, SLOW);

test("[SE17] a plan login an engine writes while a copy runs is left out of every archive by its name", async () => {
  const r = await backupRig();
  const paused = pausing(r.h.t, "restic", "backup");
  const copying = copyNow(r.deps);
  for (let i = 0; i < 600 && !paused.reached(); i++) await Bun.sleep(50);
  expect(paused.reached()).toBe(true);
  // The copy knows what it holds already; the engine's sign-in finishes only now.
  const login = engineHome(r.h.t.home, "codex", "household");
  mkdirSync(login, { recursive: true });
  const value = madeUp("chatgpt-");
  writeFileSync(join(login, "auth.json"), JSON.stringify({ tokens: { access_token: value } }), { mode: 0o600 });
  writeFileSync(join(login, "history.jsonl"), "kept\n");
  paused.go();
  expect(await copying).toMatchObject({ daily: "ok", full: "ok" });
  // Daily: the session beside it is there, the login is not.
  const chats = restoreInto(r.deps, r.dest, "chats", snapshotsAt(r.deps, r.dest, "chats")[0]!.id, r.h.t.root);
  expect([filesUnder(chats).includes(join(login, "history.jsonl").slice(1)), bytesUnder(chats).includes(value)]).toEqual([true, false]);
  // Full: the same in its sealed file.
  const sealed = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "chats");
  const key = readRecovery(r.h.t.home)!.match(/^chats key: (\S+)$/m)![1]!;
  const listed = (await openSealedFile(key, join(sealed, readdirSync(sealed)[0]!), ["-t", "-f", "-"])).out;
  expect([listed.includes("household/history.jsonl"), listed.includes("household/auth.json")]).toEqual([true, false]);
}, SLOW);

test("[SE02][SE16][SE20] the backup's keys and its destination's login are listed on each machine that holds them; a machine retired as gone is named holding them, with new backup keys to make, and ends them when it next asks", async () => {
  const r = await backupRig();
  const attic = await r.addedBackup("attic");
  await backupTick(attic.deps, { lastProbe: 0 });
  const listed = async (m: string) => (await r.h.sql`select name from secrets where holder = ${m} and name like 'backup%' and set_at is not null order by name`).map((x: any) => x.name);
  expect(await listed(r.h.t.machine)).toEqual(["backup-keys/chats", "backup-keys/notes", "backup/rclone", "backup/recovery"]);
  expect(await listed("attic")).toEqual(["backup-keys/chats", "backup-keys/notes", "backup/rclone"]);
  expect((await r.board.get("/secrets")).text).toContain(`${line("secretBackupKeyNotesName")} · Household · on Attic · Set`);
  await r.board.post("/machines/gone", { machine: "attic" });
  expect((await r.board.post("/machines/retire-gone", { machine: "attic" })).text).toContain("Attic has been removed");
  const gone = (await r.h.sql`select what, todo from warnings where kind = 'secrets-gone'`).map((w: any) => `${said(w.what)} ${said(w.todo)}`);
  expect(gone.length).toBe(1);
  for (const words of [line("secretBackupKey", { archive: "chats" }), line("secretBackupKey", { archive: "notes" }), line("secretBackupLogin"), line("goneTodoBackupKeys")]) expect([words, gone[0]!.includes(words)]).toEqual([words, true]);
  // The machine, asking once more, is told it is retired, and ends them with the rest.
  expect(await fetchHanded(attic.t.home, attic.t.programs, r.h.t.clock)).toBe("retired");
  const files = [join(attic.t.home.root, "backup", "keys", "notes"), join(attic.t.home.root, "backup", "keys", "chats"), join(attic.t.home.root, "backup", "rclone.conf")];
  expect(files.map((f) => existsSync(f))).toEqual([false, false, false]);
}, SLOW);

releaseTest("[SE18][SE03] a plan login that did not come back with a whole restore shows as not set and is named in the restore's warning, until its engine signs in again", async () => {
  const r = await backupRig();
  const home = r.h.t.home;
  const m = r.h.t.machine;
  fakeLogin(engineHome(home, "codex", "household"), "codex");
  await r.h.sql`insert into logins (provider, login, machine, state, worked, account, since) values ('codex', 'household', ${m}, 'works', true, 'sam@example.test', ${r.h.t.clock.now()})`;
  expect((await r.board.get("/secrets")).text).toContain(`ChatGPT plan account · Everyone · on ${m} · Set`);
  await copyNow(r.deps);
  const recovery = readRecovery(home)!;
  await r.h.t.services.stop("database");
  for (const p of [home.database, home.passwords, home.secrets, home.engines, join(home.root, "backup")]) rmSync(p, { recursive: true, force: true });
  expect(await restoreWhole({ home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" })).toMatchObject({ ok: true });
  expect((await r.board.get("/secrets")).text).toContain(`ChatGPT plan account · Everyone · on ${m} · Not set`);
  const restored = async () => {
    await runCheck({ home, tailscale: r.h.t.tailscale, clock: r.h.t.clock, machine: m, log: r.h.t.log, programs: r.h.t.programs });
    return await fresh(r, async (sql) => (await sql`select what from warnings where kind = 'secrets-restored'`).map((w: any) => String(said(w.what))));
  };
  expect(await restored()).toEqual([line("secretRestoredWhat", { n: "1", secrets: "the Codex plan account" })]);
  // Its engine signs in again on this machine: held once more, and the warning goes.
  await fresh(r, async (sql) => {
    const [row] = await sql`insert into plan_logins (engine, login, machine, state, asked_at, started_at) values ('codex', 'household', ${m}, 'running', ${r.h.t.clock.now()}, ${r.h.t.clock.now()}) returning id, engine, login, machine`;
    fakeLogin(engineHome(home, "codex", "household"), "codex");
    await loginEnded({ sql, clock: r.h.t.clock, machine: m, home, programs: r.h.t.programs }, row, 0);
  });
  expect((await r.board.get("/secrets")).text).toContain(`ChatGPT plan account · Everyone · on ${m} · Set`);
  expect(await restored()).toEqual([]);
}, SLOW);

test("[SE12][SE18] a tool login renewed between the copy's database and its files comes back from a whole restore as not set and missing, never as a pair no renewal or call can use", async () => {
  const r = await backupRig();
  const home = r.h.t.home;
  setting(r.h, { backupSecrets: "on" });
  const name = "tool-logins/1/tasks";
  const tokens = (version: number) => JSON.stringify({ access: madeUp("at-"), refresh: madeUp("rt-"), clientSecret: null, version });
  await r.h.sql`insert into tool_logins (person, tool, state, version, renewable, resource) values (1, 'tasks', 'works', 1, true, 'https://tasks.example.test/mcp')`;
  await setSecret(r.h.sql, home, r.h.t.machine, name, () => writeValue(home, name, tokens(1)), { account: "mara@example.test" }, r.h.t.clock.now());
  const lose = async (renewing: boolean) => {
    // The renewal, as the renewer writes it: the next tokens in the store and the next version on the row, between
    // the copy's database, already taken, and its files, not yet.
    r.deps.between = renewing ? async () => { writeValue(home, name, tokens(2)); await r.h.sql`update tool_logins set version = 2`; } : undefined;
    r.h.t.clock.advance(60_000);
    await copyNow(r.deps);
    const recovery = readRecovery(home)!;
    await r.h.t.services.stop("database");
    for (const p of [home.database, home.passwords, home.secrets, join(home.root, "backup")]) rmSync(p, { recursive: true, force: true });
    expect(await restoreWhole({ home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" })).toMatchObject({ ok: true });
    return await fresh(r, async (sql) => [
      ...(await sql`select set_at is not null as set from secrets where name = ${name}`).map((x: any) => x.set ? "set" : "not set"),
      ...(await sql`select state from tool_logins`).map((x: any) => x.state),
    ]);
  };
  expect(await lose(true)).toEqual(["not set", "missing"]);
}, SLOW);

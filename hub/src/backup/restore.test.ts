import { machineHeaders } from "../machines/request.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { SQL } from "bun";
import { doneAll } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { chatOf } from "../chat/lifecycle.ts";
import { eraseAndRecord } from "../chat/tombstone.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { ADMIN_LOGIN, homeAt, machineLogin, personFolder } from "../home.ts";
import { joinedTo, keyOf } from "../machines/joined.ts";
import { keyHash } from "../machines/machines.ts";
import { connect } from "../store/postgres.ts";
import { syncRun } from "../sync/run.ts";
import { commit, sh, ZONE } from "../sync/test-sync.ts";
import { copyNow } from "./copy.ts";
import { readRecovery, writeRecovery } from "./keys.ts";
import { checkArchives, removeOld } from "./keep.ts";
import { backupTick } from "./loop.ts";
import { filesIn, restoreFile, restoreWhole } from "./restore.ts";
import { setUp } from "./destinations.ts";
import { backupRig, failingOn, localRemote, pausing, refusing, snapshotsAt, type BackupRig } from "./test-backup.ts";
import { ensureDatabase } from "../install.ts";
import type { Services } from "../services.ts";
import { line } from "../text/catalog.ts";
import { syncedCopies, zoneReference } from "../sync/copies.ts";

afterEach(doneAll);

const SLOW = 240_000;
const DAY = 86_400_000;

async function mara(r: BackupRig, zone = false) {
  const id = await r.person("Mara Lind", "4242", zone);
  const v = r.vault(id);
  const chat = (await r.h.sql`select id from chats where person = ${id}` as { id: number }[])[0]!.id;
  return { id, v, chat: Number(chat) };
}

const copyOf = async (r: BackupRig, kind: string, archive = "notes", machine = r.h.t.machine) => Number((await r.h.sql`select id from backup_copies where kind = ${kind} and archive = ${archive} and machine = ${machine} order by id desc limit 1`)[0].id);

/** Flips one byte in the middle of a file: its size and name stay, its content does not. */
function flip(file: string): void {
  chmodSync(file, 0o600);
  const b = readFileSync(file);
  b[Math.floor(b.length / 2)]! ^= 0xff;
  writeFileSync(file, b);
}

/** A store connection of its own, opened anew: a restore replaced the tables the test's own pool knew. */
async function fresh<T>(r: BackupRig, work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  try { return await work(sql); } finally { await sql.close({ timeout: 0 }); }
}

releaseTest("[BK15] a file restored from a copy comes back under its own name when it is gone, dated beside it when it is there, never over it and never through a link", async () => {
  const r = await backupRig();
  const { v } = await mara(r);
  const note = join(v, "wiki/people/mara-lind.md");
  await copyNow(r.deps);
  const copy = await copyOf(r, "daily");
  expect(await filesIn(r.deps, copy)).toContain(note);
  rmSync(note);
  expect(String(await restoreFile(r.deps, copy, note))).toBe("Restored under its original name. This does not reopen a chat.");
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  writeFileSync(note, "# Mara Lind\n\nChanged since.\n");
  expect(String(await restoreFile(r.deps, copy, note))).toBe("The original still exists, so the restored file gets a date beside it. This does not reopen a chat.");
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n\nChanged since.\n");
  const dated = readdirSync(join(v, "wiki/people")).filter((f) => f.startsWith("mara-lind.restored-"));
  expect(dated).toEqual(["mara-lind.restored-2026-11-30-0900.md"]);
  expect(readFileSync(join(v, "wiki/people", dated[0]!), "utf8")).toBe("# Mara Lind\n");
  // A folder swapped for a link is never written through.
  const outside = join(r.h.t.root, "outside");
  mkdirSync(outside);
  rmSync(join(v, "wiki/people"), { recursive: true });
  symlinkSync(outside, join(v, "wiki/people"));
  expect(String(await restoreFile(r.deps, copy, note))).toBe("The file was not restored: its place is not one the Hub writes into.");
  expect(readdirSync(outside)).toEqual([]);
}, SLOW);

/** The Backup page's link to each copy, newest first, and the file forms of the copy picked. */
const linksOf = (html: string) => [...html.matchAll(/href="\/backup\?copy=(\d+)#restore"/g)].map((m) => Number(m[1]));
const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const CLOSE = { connection: "close" };

releaseTest("[BK15] on the Backup page a person picks a daily or a full copy of any machine and a file in it, a shared note among them; another machine's file is restored by that machine", async () => {
  const r = await backupRig();
  const { v } = await mara(r, true);
  await syncRun(r.main);
  const attic = await r.addedBackup("attic");
  await backupTick(attic.deps, { lastProbe: 0 });
  mkdirSync(join(attic.t.home.files, "9"), { recursive: true });
  writeFileSync(join(attic.t.home.files, "9", "note.ogg"), "voice note on the attic");
  await copyNow(r.deps);
  await copyNow(attic.deps);
  const page = await r.board.get("/backup", CLOSE);
  const pick = async (copy: number, file: string) => {
    const shown = await r.board.get(`/backup?copy=${copy}`, CLOSE);
    expect(shown.html).toContain(`<input type="hidden" name="copy" value="${copy}"><input type="hidden" name="file" value="${escaped(file)}">`);
    return (await r.board.post("/backup/restore", { copy: String(copy), file }, CLOSE)).text;
  };
  // A full copy lists its files, and gives one back.
  const note = join(v, "wiki/people/mara-lind.md");
  const full = await copyOf(r, "full");
  expect(linksOf(page.html)).toContain(full);
  rmSync(note);
  expect(await pick(full, note)).toContain("Restored under its original name. This does not reopen a chat.");
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  // A shared note lives in the zone's reference, and comes back into the zone.
  const daily = await copyOf(r, "daily");
  expect(linksOf(page.html)).toContain(daily);
  const boiler = join(v, ZONE, "house", "boiler.md");
  rmSync(boiler);
  expect(await pick(daily, "zone:house/boiler.md")).toContain("Restored under its original name. This does not reopen a chat.");
  expect(readFileSync(boiler, "utf8")).toBe("# Boiler\n\nServiced in 2025.\n");
  // The attic's copy: the Board's machine asks, and the attic writes it at its next tick.
  const atticCopy = await copyOf(r, "daily", "chats", "attic");
  expect(linksOf(page.html)).toContain(atticCopy);
  const file = join(attic.t.home.files, "9", "note.ogg");
  rmSync(file);
  expect(await pick(atticCopy, file)).toContain("Attic restores the file at its next minute.");
  expect(existsSync(file)).toBe(false);
  await backupTick(attic.deps, { lastProbe: 0 });
  expect(readFileSync(file, "utf8")).toBe("voice note on the attic");
  expect((await r.board.get("/backup", CLOSE)).text).toContain("Restored under its original name. This does not reopen a chat.");
}, SLOW);

test("[BK34][BK26] a restore checks the free space for what it writes and refuses in one line without it; a full copy that is not what was sent writes nothing and is not good until a check reads it whole again", async () => {
  const r = await backupRig();
  const { v } = await mara(r);
  await copyNow(r.deps);
  const full = await copyOf(r, "full");
  const note = join(v, "wiki/people/mara-lind.md");
  rmSync(note);
  let free = -1;
  const refused = await restoreFile({ ...r.deps, freeSpace: () => 5 }, full, note);
  expect(String(refused)).toBe("Not enough free space to restore this full copy: it needs 1 megabytes, and 0 megabytes are free.");
  expect(existsSync(note)).toBe(false);
  // After room for the sealed scratch file, extraction asks for the selected file's bytes.
  expect(String(await restoreFile({ ...r.deps, freeSpace: (dir) => { if (dir !== r.h.t.home.root) return Number.MAX_SAFE_INTEGER; free = 1; return 12; } }, full, note))).toBe("Restored under its original name. This does not reopen a chat.");
  expect(free).toBe(1);
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n");
  // The sealed file changed at the destination, at its own size: nothing is written, and the copy is not good.
  const folder = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes");
  const sealed = join(folder, readdirSync(folder)[0]!);
  const was = readFileSync(sealed);
  flip(sealed);
  rmSync(note);
  expect(String(await restoreFile(r.deps, full, note))).toBe("The file could not be restored: a full copy at the destination is not the file that was sent");
  expect(existsSync(note)).toBe(false);
  expect((await r.h.sql`select bad from backup_copies where id = ${full}`)[0].bad).toBe(true);
  // Read whole again by a check, it is good again.
  writeFileSync(sealed, was);
  await checkArchives(r.deps, true);
  expect((await r.h.sql`select bad from backup_copies where id = ${full}`)[0].bad).toBe(false);
  // A daily copy whose archive does not give a file back is not good either: restic retries a destination that refuses
  // a read for many minutes, so a read that fails is stood in for here.
  const daily = await copyOf(r, "daily");
  failingOn(r.h.t, "restic", "dump").fail();
  expect(String(await restoreFile(r.deps, daily, note))).toBe("The file could not be restored: the backup program could not store the copy");
  expect((await r.h.sql`select bad from backup_copies where id = ${daily}`)[0].bad).toBe(true);
}, SLOW);

releaseTest("[BK33] while a restore reads an archive, its listing on the Backup page or the file it writes, removal waits", async () => {
  const r = await backupRig();
  const { v } = await mara(r);
  setting(r.h, { backupDailyKeep: 1, backupFull: "off" });
  await copyNow(r.deps);
  const daily = await copyOf(r, "daily");
  r.h.t.clock.advance(DAY);
  await copyNow(r.deps);
  const note = join(v, "wiki/people/mara-lind.md");
  for (const [word, read] of [["ls", () => filesIn(r.deps, daily)], ["dump", () => restoreFile(r.deps, daily, note)]] as const) {
    // restic stops at its first read of the archive's files, the restore lock held by then.
    const paused = pausing(r.h.t, "restic", word);
    const reading = (read as () => Promise<unknown>)();
    try {
    for (let i = 0; i < 400 && !paused.reached(); i++) await Bun.sleep(25);
    expect(paused.reached()).toBe(true);
    expect(await removeOld(r.deps)).toBe("waiting");
    expect(snapshotsAt(r.deps, r.dest, "notes").length).toBe(2);
    } finally { paused.go(); await reading; }
    rmSync(join(r.h.t.bin, "restic.reading"));
    rmSync(join(r.h.t.bin, "restic.go"));
  }
  expect(await removeOld(r.deps)).toBe("ok");
  expect(snapshotsAt(r.deps, r.dest, "notes").length).toBe(1);
}, SLOW);

test("[X42] a key file that is a link is never handed to restic or openssl, whatever it leads to", async () => {
  const r = await backupRig();
  const { v } = await mara(r);
  await copyNow(r.deps);
  const note = join(v, "wiki/people/mara-lind.md");
  rmSync(note);
  // The key moved outside the home and a link left in its place: the link leads to the right key, and still is not used.
  const key = join(r.h.t.home.root, "backup", "keys", "notes");
  const outside = join(r.h.t.root, "notes-key");
  writeFileSync(outside, readFileSync(key));
  rmSync(key);
  symlinkSync(outside, key);
  expect(String(await restoreFile(r.deps, await copyOf(r, "daily"), note))).toBe("The file could not be restored: the backup program could not store the copy");
  expect(String(await restoreFile(r.deps, await copyOf(r, "full"), note))).toBe("The file could not be restored: the backup program could not store the copy");
  expect(await checkArchives(r.deps, true)).toBe(false);
  expect(existsSync(note)).toBe(false);
}, SLOW);

test("[X42] the database's folder that is a link is never made, configured or started", async () => {
  const r = await backupRig();
  const elsewhere = homeAt(join(r.h.t.root, "elsewhere"));
  mkdirSync(elsewhere.root);
  const outside = join(r.h.t.root, "outside-db");
  mkdirSync(outside);
  symlinkSync(outside, elsewhere.database);
  // Nothing is ever started here: a database made through the link would be refused by these services, never run.
  const never: Services = { starts: true, start: async () => { throw new Error("not started in this test"); }, stop: async () => {}, running: async () => false, startUpdate: async () => {}, programs: async () => [], stopProgram: async () => {}, removeProgram: async () => {} };
  await expect(ensureDatabase({ home: elsewhere, services: never, machine: "kitchen", clock: r.h.t.clock }, "127.0.0.1")).rejects.toThrow(line("causeBehindLink", { path: elsewhere.database }));
  expect(readdirSync(outside)).toEqual([]);
}, SLOW);

/** A chat of Mara's on `machine`, with a message, an attachment and an engine session there. */
async function chatOn(r: BackupRig, person: number, name: string, machine: string, home = r.h.t.home) {
  const c = await r.h.chat(person, "discord", name);
  await r.h.sql`update chats set machine = ${machine}, session = ${`s-${name}`}, engine = 'claude-code' where id = ${c.id}`;
  await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${c.id}, ${`m-${name}`}, ${person}, ${`said in ${name}`}, ${r.h.t.clock.now()})`;
  mkdirSync(join(home.files, String(c.id)), { recursive: true });
  writeFileSync(join(home.files, String(c.id), "photo.jpg"), `photo of ${name}`);
  const session = join(engineHome(home, "claude-code", HOUSEHOLD_LOGIN), "projects", "-work", `s-${name}.jsonl`);
  mkdirSync(join(session, ".."), { recursive: true });
  writeFileSync(session, "{}\n");
  return { id: Number(c.id), files: join(home.files, String(c.id)), session };
}

/** The main machine's database lets a login in from the network only by the access line made for it: initdb's own lines for the machine itself go. */
async function accessLinesOnly(r: BackupRig): Promise<void> {
  const hba = join(r.h.t.home.data, "pg_hba.conf");
  writeFileSync(hba, readFileSync(hba, "utf8").split("\n").filter((l) => !/^host\s+all\s+all\s/.test(l)).join("\n"));
  const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  try { await admin`select pg_reload_conf()`; } finally { await admin.close(); }
}

releaseTest("[BK16][BK17][SR27][SR33] both machines lose everything, the cluster, its logins, their passwords and who they are: each comes back from the recovery file alone, its own chats to it, deleted chats staying deleted, and Grafana's saved dashboards marked to come back once it answers", async () => {
  const r = await backupRig({ listen: "127.0.0.1" });
  const { id, v, chat } = await mara(r);
  setting(r.h, { backupFull: "off" });
  await r.h.sql`update machines set address = '127.0.0.1' where kind = 'main'`;
  await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat}, 'm1', ${id}, 'the boiler code is 4711', ${r.h.t.clock.now()})`;
  const attic = await r.addedBackup("attic");
  // The attic joined from an address it no longer has: the machine that replaces it asks from its own.
  await r.h.sql`update machines set login = ${machineLogin("attic")}, address = '100.64.0.7' where machine = 'attic'`;
  await backupTick(attic.deps, { lastProbe: 0 });
  const kept = await chatOn(r, id, "garden", "attic", attic.t.home);
  const gone = await chatOn(r, id, "boiler", "attic", attic.t.home);
  // A worker of the boiler chat cut off before its turn was written: only its turn's record names its conversation.
  await r.h.sql`insert into turn_records (owner, chat, machine, started_at, preset, preset_id, model, session) values ('worker', ${gone.id}, 'attic', ${r.h.t.clock.now()}, ${{ engine: "claude-code" }}, 'opus', 'opus', 's-worker-boiler')`;
  const worker = join(engineHome(attic.t.home, "claude-code", HOUSEHOLD_LOGIN), "projects", "-work", "s-worker-boiler.jsonl");
  writeFileSync(worker, "{}\n");
  await copyNow(attic.deps);
  // The boiler chat is deleted after the attic's copy and before the main machine's.
  rmSync(gone.files, { recursive: true });
  rmSync(gone.session);
  rmSync(worker);
  await eraseAndRecord(r.h.sql, (await chatOf(r.h.sql, gone.id))!, r.h.t.clock.now());
  r.h.t.clock.advance(60_000);
  // Grafana ran, and its dashboards, a person's own too, were kept in the store.
  await r.h.sql`insert into grafana_state (machine, address, port, started_at) values (${r.h.t.machine}, '127.0.0.1', 3000, ${r.h.t.clock.now()}) on conflict do nothing`;
  await r.h.sql`insert into grafana_saved (uid, json) values ('mine', ${{ uid: "mine", title: "Mine", version: 3 }}) on conflict do nothing`;
  await copyNow(r.deps);
  await writeRecovery(r.h.t.home, r.h.sql);
  const recovery = readRecovery(r.h.t.home)!;
  expect(recovery.includes(`main machine: ${r.h.t.machine}`)).toBe(true);
  // Everything of the Hub's on both machines goes, the main machine's cluster and every password with it.
  await r.h.t.services.stop("database");
  for (const p of [r.h.t.home.database, r.h.t.home.passwords, join(r.h.t.home.root, "backup"), v, attic.t.home.files, attic.t.home.engines, attic.t.home.passwords, join(attic.t.home.root, "backup"), join(attic.t.home.root, "household.json"), join(attic.t.home.root, "key")]) rmSync(p, { recursive: true, force: true });
  // Nothing of either machine runs any more, its self-repair included.
  await r.h.t.services.stop("repair");
  await attic.t.services.stop("repair");
  // A startup file psql would run is never read.
  const marker = join(r.h.t.root, "psqlrc-ran");
  mkdirSync(join(r.h.t.home.root, "backup", "home"), { recursive: true });
  writeFileSync(join(r.h.t.home.root, "backup", "home", ".psqlrc"), `\\! touch ${marker}\n`);
  const main = await restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  expect(main).toMatchObject({ ok: true });
  // The machine runs again as an install leaves it: its self-repair started, which starts the rest (SR33).
  expect(await r.h.t.services.running("repair")).toBe(true);
  expect(existsSync(marker)).toBe(false);
  expect(readFileSync(join(v, "wiki/people/mara-lind.md"), "utf8")).toBe("# Mara Lind\n");
  expect(await fresh(r, async (sql) => (await sql`select text from messages order by id`).map((m: { text: string }) => m.text))).toEqual(["the boiler code is 4711", "said in garden"]);
  expect(await fresh(r, async (sql) => (await sql`select count(*)::int as n from chats where id = ${gone.id}`)[0].n)).toBe(0);
  await accessLinesOnly(r);
  // The restore marks the saved dashboards to go back into Grafana once it answers (SR27).
  expect(await fresh(r, async (sql) => (await sql`select import_saved from grafana_state`)[0].import_saved)).toBe(true);
  expect(await fresh(r, async (sql) => (await sql`select uid from grafana_saved`).map((x: { uid: string }) => x.uid))).toEqual(["mine"]);
  // Without the recovery file's proof the main machine gives nothing away, nor takes a new key.
  const before = await fresh(r, async (sql) => (await sql`select key_hash from machines where machine = 'attic'`)[0].key_hash);
  const refused = await fetch(`http://127.0.0.1:${r.board.port}/backup/rejoin`, { method: "POST", headers: machineHeaders({ machine: "attic", proof: "b".repeat(64) }), body: JSON.stringify({ machine: "attic", key: "a".repeat(64), proof: "b".repeat(64) }) });
  expect(refused.status).toBe(404);
  expect(await fresh(r, async (sql) => (await sql`select key_hash from machines where machine = 'attic'`)[0].key_hash === before)).toBe(true);
  // The attic proves itself with the recovery file, gets its place and its login back for the address it asks from,
  // then its own chats, over its own connection to the main machine's database.
  const back = await restoreWhole({ home: attic.t.home, programs: attic.t.programs, machine: "attic", clock: r.h.t.clock, recovery, services: attic.t.services, address: "127.0.0.1" });
  expect(back).toMatchObject({ ok: true });
  expect(await attic.t.services.running("repair")).toBe(true);
  expect(joinedTo(attic.t.home)).toEqual({ machine: "attic", main: "127.0.0.1", board: r.board.port });
  // Its login's password is its own, made there; nobody copies one, and the main machine keeps none of it (SR33).
  expect(existsSync(join(attic.t.home.passwords, machineLogin("attic")))).toBe(true);
  expect(existsSync(join(r.h.t.home.passwords, machineLogin("attic")))).toBe(false);
  expect(await fresh(r, async (sql) => (await sql`select address from machines where machine = 'attic'`)[0].address)).toBe("127.0.0.1");
  // Its login is a real one again, with what it may do, from where it is: it reads the restored store.
  const its = connect(attic.t.home, machineLogin("attic"), undefined, 1);
  try { expect((await its`select count(*)::int as n from messages`)[0].n).toBe(2); } finally { await its.close(); }
  expect(await fresh(r, async (sql) => (await sql`select key_hash from machines where machine = 'attic'`)[0].key_hash === keyHash(keyOf(attic.t.home)))).toBe(true);
  expect(readFileSync(join(kept.files, "photo.jpg"), "utf8")).toBe("photo of garden");
  expect(existsSync(kept.session)).toBe(true);
  // The deleted chat's attachment and its engine sessions were in the attic's older copy, and are gone again.
  expect(existsSync(gone.files)).toBe(false);
  expect(existsSync(gone.session)).toBe(false);
  expect(existsSync(worker)).toBe(false);
  expect(existsSync(join(r.h.t.home.files, String(kept.id)))).toBe(false);
}, SLOW);

releaseTest("[BK16][BK10][BK39] the newest run that reads back comes back, whatever its format: a newer full one before an older daily one, and from full copies alone with both daily archives gone; a run not whole never", async () => {
  const r = await backupRig();
  const { id, v, chat } = await mara(r);
  const note = join(v, "wiki/people/mara-lind.md");
  mkdirSync(join(v, "files"), { recursive: true });
  writeFileSync(join(v, "files", "lease.bin"), randomBytes(2_000_000));
  setting(r.h, { backupFull: "off" });
  await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat}, 'm1', ${id}, 'the boiler code is 4711', ${r.h.t.clock.now()})`;
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok", full: "off" });
  // Then only full copies: the older daily run stays at the destination beside them.
  writeFileSync(note, "# Mara Lind\n\nMoved to Lyon.\n");
  setting(r.h, { backupDaily: "off", backupFull: "on", backupFullPeriod: "1 day" });
  r.h.t.clock.advance(DAY);
  expect(await copyNow(r.deps)).toMatchObject({ daily: "off", full: "ok" });
  // A newer run whose chats copy failed is not a whole run: the restore takes the older whole one, never two halves.
  writeFileSync(note, "# Mara Lind\n\nHalf a run.\n");
  const chats = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "chats");
  const undo = refusing(chats);
  r.h.t.clock.advance(DAY);
  expect((await copyNow(r.deps)).full).toBe("failed");
  undo();
  expect(readdirSync(join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes")).length).toBe(1);
  const recovery = readRecovery(r.h.t.home)!;
  const lose = async () => {
    await r.h.t.services.stop("database");
    for (const p of [r.h.t.home.database, r.h.t.home.passwords, join(r.h.t.home.root, "backup"), v]) rmSync(p, { recursive: true, force: true });
  };
  await lose();
  // A replacement home with a link in the destination is refused before files or a cluster are written.
  const elsewhere = homeAt(join(r.h.t.root, "elsewhere"));
  mkdirSync(elsewhere.root);
  symlinkSync(r.h.t.home.people, elsewhere.people);
  expect(await restoreWhole({ home: elsewhere, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" }))
    .toEqual({ ok: false, step: line("restoreStepFiles"), reason: line("restoreReasonLink") });
  expect(existsSync(elsewhere.database)).toBe(false);
  const whole = () => restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  expect(await whole()).toMatchObject({ ok: true });
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n\nMoved to Lyon.\n");
  // The room it needs is what it writes: the large file is here already, whole, and is not written again.
  const room = (free: number) => restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1", freeSpace: (dir) => dir === r.h.t.home.root ? free : Number.MAX_SAFE_INTEGER });
  expect(await room(1_500_000)).toMatchObject({ ok: true });
  expect(await room(1000)).toEqual({ ok: false, step: line("restoreStepFiles"), reason: line("backupNoSpace", { need: 1, free: 0 }) });
  // Both daily archives gone too: the full copies alone bring it back.
  for (const a of ["notes", "chats"]) rmSync(join(r.dest, "imprnt-hub-backup", a), { recursive: true });
  await lose();
  expect(await whole()).toMatchObject({ ok: true });
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n\nMoved to Lyon.\n");
  expect(await fresh(r, async (sql) => (await sql`select text from messages`).map((m: { text: string }) => m.text))).toEqual(["the boiler code is 4711"]);
}, SLOW);

releaseTest("[BK16][BK39] a recovery file saved before a switch still brings the machine back: every destination it names is read, and the newest run of all comes back", async () => {
  const r = await backupRig();
  const { v } = await mara(r);
  setting(r.h, { backupFull: "off" });
  const note = join(v, "wiki/people/mara-lind.md");
  await copyNow(r.deps);
  localRemote(r.h.t, "newdest", join(r.h.t.root, "newdest"));
  expect((await setUp(r.deps, "newdest")).ok).toBe(true);
  // Saved while switching: the old destination first, the new one second.
  const saved = readRecovery(r.h.t.home)!;
  expect([...saved.matchAll(/^destination: (.+)$/gm)].map((m) => m[1])).toEqual(["testdest:imprnt-hub-backup", "newdest:imprnt-hub-backup"]);
  writeFileSync(note, "# Mara Lind\n\nMoved to Lyon.\n");
  r.h.t.clock.advance(DAY);
  await copyNow(r.deps);
  await checkArchives(r.deps);
  await backupTick(r.deps, { lastProbe: 0 });
  expect((await r.active()).remote).toBe("newdest:imprnt-hub-backup");
  // The old destination stopped: the newer run is at the new one alone.
  writeFileSync(note, "# Mara Lind\n\nMoved again.\n");
  r.h.t.clock.advance(DAY);
  await copyNow(r.deps);
  await r.h.t.services.stop("database");
  for (const p of [r.h.t.home.database, r.h.t.home.passwords, join(r.h.t.home.root, "backup"), v]) rmSync(p, { recursive: true, force: true });
  expect(await restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery: saved, services: r.h.t.services, address: "127.0.0.1" })).toMatchObject({ ok: true });
  expect(readFileSync(note, "utf8")).toBe("# Mara Lind\n\nMoved again.\n");
}, SLOW);

test("[BK16] the restore command takes the machine from the recovery file, an added one by its name, even when the main machine had another hostname", async () => {
  const r = await backupRig();
  const file = join(r.h.t.root, "recovery.txt");
  writeFileSync(file, readRecovery(r.h.t.home)!.replace(/^main machine: .*$/m, "main machine: old-kitchen"));
  const other = r.h.t.cli(["restore", "--recovery", file]);
  expect(other.code).toBe(2);
  expect(other.err).toContain("no destination holds a whole copy of this machine that reads back");
  const usage = r.h.t.cli(["restore", "--recovery", file, "--machine"]);
  expect(usage.code).not.toBe(0);
  expect(usage.err).toContain("imprnt hub restore --recovery <file> [--machine <name>]");
  writeFileSync(file, "not a recovery file\n");
  expect(r.h.t.cli(["restore", "--recovery", file]).err.trim()).toBe(`restore: ${file} is not a recovery file.`);
}, SLOW);

for (const holder of ["board", "repair"] as const) releaseTest(`[BK16][SR03] a ${holder === "board" ? "Board" : "self-repair"} job left open by a crash ends with the whole restore that stopped its program, the copy's open one at the next restore too`, async () => {
  const r = await backupRig();
  setting(r.h, { backupFull: "off" });
  const crashed = () => r.h.sql`insert into jobs (chat, kind, label, machine, started_at, cancellable, held_by)
    values (null, ${holder === "board" ? "engine-check" : "repair"}, 'x', ${r.h.t.machine}, ${r.h.t.clock.now()}, false, ${holder})`;
  // The copy is taken mid-job, so the restored store carries the job open as well.
  await crashed();
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" });
  const recovery = readRecovery(r.h.t.home)!;
  const whole = () => restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  expect(await whole()).toMatchObject({ ok: true });
  // The restored store carries the copy's job open, until its program starts again; a second restore ends it too.
  expect(await fresh(r, async (sql) => (await sql`select 1 from jobs where stopped_at is null and held_by = ${holder}`).length)).toBe(1);
  expect(await whole()).toMatchObject({ ok: true });
}, SLOW);

test("[BK16][SR03] a whole restore still waits for a job whose work may still run: one of the chats' with its process alive, and a Board job with its engine not shown gone", async () => {
  const r = await backupRig();
  setting(r.h, { backupFull: "off" });
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" });
  const recovery = readRecovery(r.h.t.home)!;
  const whole = () => restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  const refused = { ok: false as const, step: line("restoreStepStop"), reason: line("restoreReasonJobs") };
  const live = Number((await r.h.sql`insert into jobs (chat, kind, label, machine, started_at, cancellable, pid)
    values (null, 'turn', 'x', ${r.h.t.machine}, ${r.h.t.clock.now()}, true, ${process.pid}) returning id`)[0].id);
  expect(await whole()).toEqual(refused);
  await r.h.sql`update jobs set stopped_at = ${r.h.t.clock.now()} where id = ${live}`;
  const board = Number((await r.h.sql`insert into jobs (chat, kind, label, machine, started_at, cancellable, held_by)
    values (null, 'engine-check', 'x', ${r.h.t.machine}, ${r.h.t.clock.now()}, false, 'board') returning id`)[0].id);
  await r.h.sql`insert into engine_processes (marker, machine, boot, owner_pid, pid, job) values ('m1', ${r.h.t.machine}, 'b', ${process.pid}, ${process.pid}, ${board})`;
  expect(await whole()).toEqual(refused);
  expect((await r.h.sql`select stopped_at from jobs where id = ${board}`)[0].stopped_at).toBeNull();
}, SLOW);

test("[BK17] a store that survived keeps its newer deletion records through the restore: the chat, its files, its voice notes and its sessions stay deleted, a worker's known only from its turn's record among them", async () => {
  const r = await backupRig();
  const { id, v } = await mara(r);
  setting(r.h, { backupFull: "off" });
  const gone = await chatOn(r, id, "boiler", r.h.t.machine);
  // A worker cut off before its turn was written: only its turn's record names its conversation.
  await r.h.sql`insert into turn_records (owner, chat, machine, started_at, preset, preset_id, model, session) values ('worker', ${gone.id}, ${r.h.t.machine}, ${r.h.t.clock.now()}, ${{ engine: "claude-code" }}, 'opus', 'opus', 's-worker-only')`;
  const worker = join(engineHome(r.h.t.home, "claude-code", HOUSEHOLD_LOGIN), "projects", "-work", "s-worker-only.jsonl");
  writeFileSync(worker, "{}\n");
  const msg = (await r.h.sql`select id from messages where chat = ${gone.id}`)[0].id;
  const voice = join(personFolder(r.h.t.home, id), "voice", `20261130-chat-${gone.id}.ogg`);
  mkdirSync(join(voice, ".."), { recursive: true });
  writeFileSync(voice, "a voice note");
  await r.h.sql`insert into files (message, ref, kind, name, path) values (${msg}, 'f1', 'voice', 'voice.ogg', ${voice})`;
  // A copy an older Hub made, before the deletion records had a column this one has.
  const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  try { await admin`alter table tombstones drop column erased`; } finally { await admin.close(); }
  await copyNow(r.deps);
  const again = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  try { await again`alter table tombstones add column erased jsonb`; } finally { await again.close(); }
  // Deleted after the copy, as the Hub deletes a chat: its files first, then its rows, with the record kept.
  const row = (await chatOf(r.h.sql, gone.id))!;
  await eraseAndRecord(r.h.sql, row, r.h.t.clock.now());
  rmSync(gone.files, { recursive: true });
  rmSync(voice);
  rmSync(worker);
  const recovery = readRecovery(r.h.t.home)!;
  // The machine loses its files; its store answers still.
  for (const p of [v, r.h.t.home.files, r.h.t.home.engines, personFolder(r.h.t.home, id), join(r.h.t.home.root, "backup")]) rmSync(p, { recursive: true, force: true });
  const back = await restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  expect(back).toMatchObject({ ok: true });
  expect(readFileSync(join(v, "wiki/people/mara-lind.md"), "utf8")).toBe("# Mara Lind\n");
  expect(await fresh(r, async (sql) => [(await sql`select count(*)::int as n from chats where id = ${gone.id}`)[0].n, (await sql`select count(*)::int as n from tombstones where chat = ${gone.id}`)[0].n])).toEqual([0, 1]);
  expect([existsSync(gone.files), existsSync(voice), existsSync(gone.session), existsSync(worker)]).toEqual([false, false, false, false]);
}, SLOW);

releaseTest("[BK37][BK16] the shared changes a machine had not sent come back into its zone copy with a whole restore", async () => {
  const r = await backupRig();
  const { v } = await mara(r, true);
  await syncRun(r.main);
  setting(r.h, { backupFull: "off" });
  const zone = join(v, ZONE);
  commit(zone, "house/boiler.md", "# Boiler\n\nA change not sent yet.\n");
  const head = sh(zone, "rev-parse", "HEAD").trim();
  await copyNow(r.deps);
  const recovery = readRecovery(r.h.t.home)!;
  for (const p of [v, join(r.h.t.home.root, "backup")]) rmSync(p, { recursive: true, force: true });
  const back = await restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  expect(back).toMatchObject({ ok: true });
  expect(sh(zone, "rev-parse", "HEAD").trim()).toBe(head);
  expect(readFileSync(join(zone, "house", "boiler.md"), "utf8")).toBe("# Boiler\n\nA change not sent yet.\n");
}, SLOW);

releaseTest("[BK37][BK16] the shared changes a copy had not sent come back into it as the sync takes changes in: an edit not saved there is kept, and nothing is parked aside", async () => {
  const r = await backupRig();
  const { v } = await mara(r, true);
  const zone = join(v, ZONE);
  commit(zone, "house/garden.md", "# Garden\n");
  await syncRun(r.main);
  setting(r.h, { backupFull: "off" });
  commit(zone, "house/boiler.md", "# Boiler\n\nA change not sent yet.\n");
  const unsent = sh(zone, "rev-parse", "HEAD").trim();
  await copyNow(r.deps);
  const recovery = readRecovery(r.h.t.home)!;
  // The copy lost that commit, and holds an edit of its own nobody saved yet.
  sh(zone, "reset", "-q", "--hard", "HEAD~1");
  writeFileSync(join(zone, "house", "garden.md"), "# Garden\n\nWritten, not saved.\n");
  const back = await restoreWhole({ home: r.h.t.home, programs: r.h.t.programs, machine: null, clock: r.h.t.clock, recovery, services: r.h.t.services, address: "127.0.0.1" });
  expect(back).toMatchObject({ ok: true });
  expect(readFileSync(join(zone, "house", "garden.md"), "utf8")).toBe("# Garden\n\nWritten, not saved.\n");
  expect(readFileSync(join(zone, "house", "boiler.md"), "utf8")).toBe("# Boiler\n\nA change not sent yet.\n");
  expect(() => sh(zone, "merge-base", "--is-ancestor", unsent, "HEAD")).not.toThrow();
  expect(sh(zone, "branch", "--list").trim().split("\n").map((b) => b.replace(/^\*?\s*/, ""))).toEqual(["main"]);
  // The next run sends them.
  await syncRun(r.main);
  expect(sh(zoneReference(r.h.t.home), "show", "HEAD:house/boiler.md")).toBe("# Boiler\n\nA change not sent yet.\n");
}, SLOW);

releaseTest("[BK16][BK37] failed added-machine vault recovery retains its bundles across another copy until import succeeds", async () => {
  const r = await backupRig({ listen: "127.0.0.1" });
  const { id } = await mara(r, true); await syncRun(r.main);
  setting(r.h, { backupFull: "off" });
  await r.h.sql`update machines set address = '127.0.0.1' where kind = 'main'`;
  const attic = await r.addedBackup("attic");
  expect((await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic")).failed).toEqual([]);
  await r.h.sql`update machines set login = ${machineLogin("attic")} where machine = 'attic'`;
  await backupTick(attic.deps, { lastProbe: 0 });
  const v = join(attic.t.home.root, "people", String(id), "vault");
  const zone = join(v, ZONE);
  writeFileSync(join(zone, "house/boiler.md"), "unsent from attic\n");
  await copyNow(attic.deps); await writeRecovery(r.h.t.home, r.h.sql);
  const recovery = readRecovery(r.h.t.home)!;
  rmSync(v, { recursive: true });
  const fail = failingOn(attic.t, "git", "clone"); fail.fail();
  const restore = () => restoreWhole({ home: attic.t.home, programs: attic.t.programs, machine: "attic", clock: r.h.t.clock, recovery, services: attic.t.services, address: "127.0.0.1" });
  expect(await restore()).toMatchObject({ ok: false, reason: line("restoreReasonVaults") });
  const retained = join(attic.t.home.root, "backup/restored");
  expect(readdirSync(retained).some((n) => n.endsWith(".bundle"))).toBe(true);
  r.h.t.clock.advance(DAY); await copyNow(attic.deps);
  expect(readdirSync(retained).some((n) => n.endsWith(".bundle"))).toBe(true);
  fail.work();
  expect(await restore()).toMatchObject({ ok: true });
  expect(readFileSync(join(zone, "house/boiler.md"), "utf8")).toBe("unsent from attic\n");
  expect(existsSync(retained)).toBe(false);
}, SLOW);

test("[BK16] an added machine refuses recovery when its vault download fails even with no shared zone", async () => {
  const r = await backupRig({ listen: "127.0.0.1" }); const { id } = await mara(r);
  setting(r.h, { backupFull: "off" });
  await r.h.sql`update machines set address = '127.0.0.1' where kind = 'main'`;
  const attic = await r.addedBackup("attic");
  expect((await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic")).failed).toEqual([]);
  await r.h.sql`update machines set login = ${machineLogin("attic")} where machine = 'attic'`;
  await backupTick(attic.deps, { lastProbe: 0 }); await copyNow(attic.deps);
  await writeRecovery(r.h.t.home, r.h.sql);
  rmSync(join(attic.t.home.root, "people", String(id), "vault"), { recursive: true });
  failingOn(attic.t, "git", "clone").fail();
  expect(await restoreWhole({ home: attic.t.home, programs: attic.t.programs, machine: "attic", clock: r.h.t.clock, recovery: readRecovery(r.h.t.home)!, services: attic.t.services, address: "127.0.0.1" })).toMatchObject({ ok: false, reason: line("restoreReasonVaults") });
}, SLOW);

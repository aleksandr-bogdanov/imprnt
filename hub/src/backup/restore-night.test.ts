import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, testHome } from "../test-home.ts";
import { setting } from "../chat/test-chats.ts";
import { chatOf } from "../chat/lifecycle.ts";
import { eraseAndRecord } from "../chat/tombstone.ts";
import { connect } from "../store/postgres.ts";
import { ADMIN_LOGIN, machineLogin, vaultPath } from "../home.ts";
import { copyNow } from "./copy.ts";
import { readRecovery, writeRecovery } from "./keys.ts";
import { filesIn, restoreFile, restoreWhole } from "./restore.ts";
import { ensureLogin, grantLogin, writePassword } from "../install.ts";
import { syncedCopies } from "../sync/copies.ts";
import { syncRun } from "../sync/run.ts";
import { ZONE } from "../sync/test-sync.ts";
import { backupTick } from "./loop.ts";
import { line } from "../text/catalog.ts";
import { thisMachine } from "../machines/joined.ts";
import { backupRig, withTools } from "./test-backup.ts";
import { retire } from "../machines/retire.ts";
import { keyHash } from "../machines/machines.ts";
import { keyOf } from "../machines/joined.ts";
import { applyVerifier, scramVerifier } from "../machines/verifier.ts";
import { setAccess } from "../machines/join.ts";
import type { VaultCopies } from "../machines/vault-copies.ts";

afterEach(doneAll);

async function workerFile(sql: ReturnType<typeof connect>, chat: number, machine: string, path: string, name: string) {
  const worker = (await sql`insert into workers (chat, name, task, preset, model, machine, state, asked_at)
    values (${chat}, ${name}, 'Make a plan', 'test', 'test', ${machine}, 'done', now()) returning id`)[0].id;
  return (await sql`insert into worker_files (worker, name, placed, at_main) values (${worker}, 'plan.txt', ${path}, ${path}) returning id`)[0].id;
}

releaseTest("[BK16][BK17] whole restore stops every writer before replacing a surviving store and starts only after deletion records apply", async () => {
  const r = await backupRig();
  const person = await r.person("Mara Lind", "4242");
  const chat = await r.h.chat(person, "discord", "boiler");
  setting(r.h, { backupFull: "off" });
  await copyNow(r.deps);
  await eraseAndRecord(r.h.sql, (await chatOf(r.h.sql, chat.id))!, r.h.t.clock.now());
  const note = join(r.vault(person), "wiki/people/mara-lind.md");
  rmSync(note);
  const running = new Set(["repair", "chats", "board"]);
  const stopped: string[] = [];
  let restarted = false;
  const services = {
    ...r.h.t.services,
    async stop(part: "repair" | "chats" | "board" | "database") {
      expect(existsSync(note)).toBe(false);
      stopped.push(part);
      running.delete(part);
      await r.h.t.services.stop(part);
    },
    async running(part: "repair" | "chats" | "board" | "database") { return part === "database" ? r.h.t.services.running(part) : running.has(part); },
    async start(part: "repair" | "chats" | "board" | "database") {
      if (part === "repair") {
        expect(stopped).toEqual(["repair", "chats", "board"]);
        const sql = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
        try { expect((await sql`select id from chats where id = ${chat.id}`).length).toBe(0); } finally { await sql.close(); }
        expect(existsSync(note)).toBe(true);
        restarted = true;
      }
      return r.h.t.services.start(part);
    },
  };
  const whole = { ...r.deps, machine: null, recovery: readRecovery(r.h.t.home)!, address: "127.0.0.1", services };
  // A stop that returns without stopping is a failure, and no archived file is written.
  expect(await restoreWhole({ ...whole, services: { ...services, stop: async () => {} } })).toMatchObject({ ok: false, step: "stopping the machine's programs" });
  expect(existsSync(note)).toBe(false);
  expect(await restoreWhole(whole)).toMatchObject({ ok: true });
  expect(restarted).toBe(true);
}, 120_000);

// Daily only: a whole restore from full copies is proven in restore.test.ts, and what this test adds is the same for both kinds.
for (const kind of ["daily"] as ("daily" | "full")[]) releaseTest(`[BK15][BK16][BK17][IH10][WK32] ${kind} recovery relocates an old main machine onto a new home and hostname, keeping attachment ownership, identity and deletion records`, async () => {
  const r = await backupRig();
  const person = await r.person("Mara Lind", "4242", true);
  await syncRun(r.main);
  const chat = await r.h.chat(person, "discord", "boiler");
  const gone = await r.h.chat(person, "discord", "old-boiler");
  const old = "old-kitchen";
  const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  try { await ensureLogin(r.h.t.home, admin, machineLogin(old)); await grantLogin(admin, machineLogin(old)); } finally { await admin.close(); }
  await r.h.sql`update machines set machine = ${old}, login = ${machineLogin(old)} where kind = 'main'`;
  await r.h.sql`update chats set machine = ${old}`;
  r.deps.machine = old;
  const voice = join(r.h.t.home.people, String(person), "voice", "old.ogg");
  mkdirSync(join(voice, ".."), { recursive: true });
  writeFileSync(voice, "deleted voice");
  const dead = (await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${gone.id}, 'gone', ${person}, 'gone', ${r.h.t.clock.now()}) returning id`)[0].id;
  await r.h.sql`insert into files (message, ref, kind, name, path) values (${dead}, 'gone', 'voice', 'old.ogg', ${voice})`;
  await eraseAndRecord(r.h.sql, (await chatOf(r.h.sql, gone.id))!, r.h.t.clock.now());
  // The stale bytes stay in the archive; its tombstone must remove them at the new location.
  const photo = join(r.h.t.home.files, String(chat.id), "photo.jpg");
  mkdirSync(join(photo, ".."), { recursive: true });
  writeFileSync(photo, "kept photo");
  const msg = (await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat.id}, 'kept', ${person}, 'kept', ${r.h.t.clock.now()}) returning id`)[0].id;
  await r.h.sql`insert into files (message, ref, kind, name, path) values (${msg}, 'kept', 'photo', 'photo.jpg', ${photo})`;
  // Incoming originals and transcripts stay on main even when this chat runs elsewhere.
  await r.h.sql`update chats set machine = 'attic' where id = ${chat.id}`;
  const words = join(r.h.t.home.people, String(person), "voice", "kept.txt");
  writeFileSync(words, "kept transcript");
  const attachment = (await r.h.sql`select id from files where message = ${msg}`)[0].id;
  await r.h.sql`update files set copy_path = ${photo} where id = ${attachment}`;
  await r.h.sql`insert into voices (file, state, words, words_path, next_try_at) values (${attachment}, 'done', 'kept transcript', ${words}, ${r.h.t.clock.now()})`;
  const mainChat = await r.h.chat(person, "discord", "main-output");
  await r.h.sql`update chats set machine = ${old} where id = ${mainChat.id}`;
  const output = join(r.h.t.home.files, String(mainChat.id), "plan.txt");
  mkdirSync(join(output, ".."), { recursive: true }); writeFileSync(output, "worker output");
  const localOutput = await workerFile(r.h.sql, mainChat.id, "attic", output, "local-output");
  const remoteOutput = await workerFile(r.h.sql, chat.id, old, output, "remote-output");
  setting(r.h, { backupDaily: kind === "daily" ? "on" : "off", backupFull: kind === "full" ? "on" : "off", backupFullPeriod: "1 day" });
  expect(await copyNow(r.deps)).toMatchObject({ [kind]: "ok" });
  // A later backup includes the catalog row for the first, which the Backup page offers after recovery.
  r.h.t.clock.advance(86_400_000);
  expect(await copyNow(r.deps)).toMatchObject({ [kind]: "ok" });
  await writeRecovery(r.h.t.home, r.h.sql);
  const recovery = readRecovery(r.h.t.home)!;
  // Legacy archives carry only their old absolute paths, without the explicit home field.
  const runs = join(r.dest, "imprnt-hub-backup", "runs", old);
  for (const name of readdirSync(runs)) {
    const file = join(runs, name), parts = JSON.parse(readFileSync(file, "utf8"));
    for (const part of Object.values(parts) as { home?: string }[]) delete part.home;
    writeFileSync(file, JSON.stringify(parts));
  }
  writeFileSync(photo, "newer bytes on original machine");
  const replacement = testHome({ inside: r.h.t.root });
  withTools(replacement);
  const recoveryFile = join(replacement.root, "recovery.txt");
  writeFileSync(recoveryFile, recovery);
  const back = await replacement.cliBeside(["restore", "--recovery", recoveryFile, "--machine", old]);
  expect([back.code, back.err]).toEqual([0, ""]);
  expect(thisMachine(replacement.home)).toBe(old);
  expect(readFileSync(join(replacement.home.files, String(chat.id), "photo.jpg"), "utf8")).toBe("kept photo");
  expect(readFileSync(photo, "utf8")).toBe("newer bytes on original machine");
  expect(existsSync(join(replacement.home.people, String(person), "voice", "old.ogg"))).toBe(false);
  const sql = connect(replacement.home, machineLogin(old), undefined, 1);
  try {
    expect((await sql`select path from files where message = ${msg}`)[0].path).toBe(join(replacement.home.files, String(chat.id), "photo.jpg"));
    expect((await sql`select copy_path from files where message = ${msg}`)[0].copy_path).toBe(photo);
    expect((await sql`select words_path from voices where file = ${attachment}`)[0].words_path).toBe(join(replacement.home.people, String(person), "voice", "kept.txt"));
    expect((await sql`select id from chats where id = ${gone.id}`).length).toBe(0);
    const newOutput = join(replacement.home.files, String(mainChat.id), "plan.txt");
    expect((await sql`select placed, at_main from worker_files where id = ${localOutput}`)[0]).toMatchObject({ placed: newOutput, at_main: newOutput });
    expect((await sql`select placed, at_main from worker_files where id = ${remoteOutput}`)[0]).toMatchObject({ placed: output, at_main: newOutput });
    expect(readFileSync(newOutput, "utf8")).toBe("worker output");
    // The Backup page still offers old archive paths, which restore into the current home.
    const deps = { ...r.deps, home: replacement.home, programs: replacement.programs, sql };
    const copy = (await sql`select id from backup_copies where archive = 'notes' and kind = ${kind} order by id desc limit 1`)[0].id;
    const offered = await filesIn(deps, copy);
    const oldNote = join(r.vault(person), "wiki/people/mara-lind.md");
    const newNote = join(vaultPath(replacement.home, person), "wiki/people/mara-lind.md");
    expect(offered).toContain(oldNote);
    rmSync(newNote);
    expect(await restoreFile(deps, copy, oldNote)).toBe(line("backupRestoredName"));
    expect(readFileSync(newNote, "utf8")).toBe("# Mara Lind\n");
    expect(await restoreFile(deps, copy, oldNote)).toBe(line("backupRestoredDated"));
    const shared = offered.find((p) => p.startsWith("zone:") && p.endsWith("house/boiler.md"))!;
    expect(shared).toBeDefined();
    const sharedNote = join(vaultPath(replacement.home, person), ZONE, "house/boiler.md");
    const sharedBytes = readFileSync(sharedNote, "utf8");
    rmSync(sharedNote);
    expect(await restoreFile(deps, copy, shared)).toBe(line("backupRestoredName"));
    expect(readFileSync(sharedNote, "utf8")).toBe(sharedBytes);
  } finally { await sql.close(); }
}, 120_000);


// Daily only: a whole restore from full copies is proven in restore.test.ts, and what this test adds is the same for both kinds.
for (const kind of ["daily"] as ("daily" | "full")[]) releaseTest(`[BK16][BK37][IH10][WK32] ${kind} chats-only added recovery rebuilds vaults around shared binaries and relocates its attachment copies`, async () => {
  const r = await backupRig({ listen: "127.0.0.1" });
  const people = [await r.person("Mara Lind", "4242", true), await r.person("Ivo Reed", "4343", true)];
  await syncRun(r.main);
  setting(r.h, { backupDaily: kind === "daily" ? "on" : "off", backupFull: kind === "full" ? "on" : "off", backupFullPeriod: "1 day" });
  await r.h.sql`update machines set address = '127.0.0.1' where kind = 'main'`;
  const attic = await r.addedBackup("attic");
  expect((await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic")).failed).toEqual([]);
  await r.h.sql`update machines set login = ${machineLogin("attic")} where machine = 'attic'`;
  await backupTick(attic.deps, { lastProbe: 0 });
  for (const [i, person] of people.entries()) {
    const binary = join(vaultPath(attic.t.home, person), ZONE, "_files/plan.png");
    mkdirSync(join(binary, ".."), { recursive: true });
    writeFileSync(binary, `unique shared bytes ${i}`);
  }
  const chat = await r.h.chat(people[0]!, "discord", "attic-chat");
  await r.h.sql`update chats set machine = 'attic' where id = ${chat.id}`;
  const msg = (await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat.id}, 'photo', ${people[0]!}, 'photo', ${r.h.t.clock.now()}) returning id`)[0].id;
  const photo = join(attic.t.home.files, String(chat.id), "photo.jpg");
  mkdirSync(join(photo, ".."), { recursive: true }); writeFileSync(photo, "copied photo");
  // Two machines may use the same absolute home. Ownership, not the prefix alone, selects what moves.
  const file = (await r.h.sql`insert into files (message, ref, kind, name, path, copy_path) values (${msg}, 'photo', 'photo', 'photo.jpg', ${photo}, ${photo}) returning id`)[0].id;
  await r.h.sql`insert into voices (file, state, words_path, next_try_at) values (${file}, 'done', ${photo}, ${r.h.t.clock.now()})`;
  const mainChat = await r.h.chat(people[0]!, "discord", "main-output");
  const localOutput = await workerFile(r.h.sql, chat.id, r.h.t.machine, photo, "local-output");
  const remoteOutput = await workerFile(r.h.sql, mainChat.id, "attic", photo, "remote-output");
  expect(await copyNow(attic.deps)).toMatchObject({ [kind]: "ok" });
  await writeRecovery(r.h.t.home, r.h.sql);
  const replacement = testHome({ inside: r.h.t.root }); withTools(replacement);
  expect(await restoreWhole({ home: replacement.home, programs: replacement.programs, machine: "attic", clock: r.h.t.clock,
    recovery: readRecovery(r.h.t.home)!, services: replacement.services, address: "127.0.0.1" })).toMatchObject({ ok: true });
  for (const [i, person] of people.entries()) {
    const v = vaultPath(replacement.home, person);
    expect(existsSync(join(v, ".git"))).toBe(true);
    expect(existsSync(join(v, ZONE, ".git"))).toBe(true);
    expect(readFileSync(join(v, ZONE, "_files/plan.png"), "utf8")).toBe(`unique shared bytes ${i}`);
  }
  const row = (await r.h.sql`select path, copy_path from files where id = ${file}`)[0];
  expect(row.path).toBe(photo);
  expect((await r.h.sql`select words_path from voices where file = ${file}`)[0].words_path).toBe(photo);
  expect(row.copy_path).toBe(join(replacement.home.files, String(chat.id), "photo.jpg"));
  expect(readFileSync(row.copy_path, "utf8")).toBe("copied photo");
  expect((await r.h.sql`select placed, at_main from worker_files where id = ${localOutput}`)[0]).toMatchObject({ placed: row.copy_path, at_main: photo });
  expect((await r.h.sql`select placed, at_main from worker_files where id = ${remoteOutput}`)[0]).toMatchObject({ placed: photo, at_main: photo });
}, 180_000);

test("[IH30][IH31][BK16] a whole restore from a copy older than a retire keeps that machine retired: no login, verifier or access line comes back, it is told it is retired, and its chats are archived again", async () => {
  const r = await backupRig({ listen: "127.0.0.1" });
  const person = await r.person("Mara Lind", "4242");
  setting(r.h, { backupFull: "off" });
  const attic = await r.addedBackup("attic");
  const login = machineLogin("attic");
  const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
  try {
    await applyVerifier(admin, login, scramVerifier(writePassword(attic.t.home, login)));
    await grantLogin(admin, login);
    await setAccess(r.h.t.home, admin, login, "127.0.0.1", true);
  } finally { await admin.close(); }
  await r.h.sql`update machines set login = ${login}, address = '127.0.0.1' where machine = 'attic'`;
  const loft = await r.h.chat(person, "discord", "Loft");
  await r.h.sql`update chats set machine = 'attic' where id = ${loft.id}`;
  // The copy is made while the attic is joined; the attic is retired after it.
  await copyNow(r.deps);
  const copies = { unsynced: async () => 0 } as unknown as VaultCopies;
  expect(await retire({ home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock, vaultCopies: copies, goneAfterDays: 7 }, "attic", "retired", r.h.t.clock.now())).toMatchObject({ ok: true });
  const retiredAt = (await r.h.sql`select retired_at from machines where machine = 'attic'`)[0].retired_at;
  await r.h.sql`update in_touch set gone_told = true where machine = 'attic'`;
  expect(await restoreWhole({ ...r.deps, machine: null, recovery: readRecovery(r.h.t.home)!, address: "127.0.0.1", services: r.h.t.services })).toMatchObject({ ok: true });
  const sql = connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1);
  try {
    expect((await sql`select state, login, key_hash, retired_as, retired_at, retired_key_hash from machines where machine = 'attic'`)[0])
      .toEqual({ state: "retired", login: null, key_hash: null, retired_as: "retired", retired_at: retiredAt, retired_key_hash: keyHash(keyOf(attic.t.home)) });
    expect(await sql`select 1 from login_verifiers where login = ${login}`).toEqual([]);
    expect(await sql`select 1 from pg_roles where rolname = ${login}`).toEqual([]);
    expect(readFileSync(join(r.h.t.home.data, "pg_hba.conf"), "utf8")).not.toContain(login);
    // Its chats carry the mark again, to be archived and told once more.
    expect((await sql`select retired_gone_at is not null as marked, gone_told from in_touch where machine = 'attic'`)[0]).toEqual({ marked: true, gone_told: false });
  } finally { await sql.close(); }
}, 180_000);

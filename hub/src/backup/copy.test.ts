import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll } from "../test-home.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { syncedCopies } from "../sync/copies.ts";
import { syncRun } from "../sync/run.ts";
import { annexFolder, REFERENCE } from "../sync/files.ts";
import { commit, sh, ZONE } from "../sync/test-sync.ts";
import { copyNow } from "./copy.ts";
import { chatTables } from "./contents.ts";
import { pipeline } from "./programs.ts";
import { personFolder } from "../home.ts";
import { randomBytes } from "node:crypto";
import { keysOf, readRecovery } from "./keys.ts";
import { backupTick } from "./loop.ts";
import { backupRig, bytesUnder, failingOn, filesUnder, localRemote, openSealedFile, restoreInto, snapshotsAt, type BackupRig } from "./test-backup.ts";
import { addSections } from "./keys.ts";
import { checkArchives } from "./keep.ts";
import { setUp } from "./destinations.ts";
import { rclone } from "./copy.ts";
import { setting } from "../chat/test-chats.ts";
import { writeValue } from "../secrets/store.ts";
import { madeUp } from "../secrets/test-secrets.ts";

afterEach(doneAll);

const SLOW = 120_000;

/** Mara with a vault, the zone and its reference, a chat with a message, an attachment, an engine session and a log. */
async function household(r: BackupRig) {
  const mara = await r.person("Mara Lind", "4242", true);
  await syncRun(r.main);
  const v = r.vault(mara);
  mkdirSync(join(v, "files"), { recursive: true });
  writeFileSync(join(v, "files", "scan.pdf"), "%PDF scan of the lease");
  writeFileSync(join(v, "files", "lease.bin"), randomBytes(1_500_000));
  mkdirSync(join(v, ZONE, "_files"), { recursive: true });
  writeFileSync(join(v, ZONE, "_files", "plan.png"), "PNG floor plan");
  const chat = (await r.h.sql`select id from chats where person = ${mara}` as { id: number }[])[0]!.id;
  await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat}, 'm1', ${mara}, 'the boiler code is 4711', ${r.h.t.clock.now()})`;
  const home = r.h.t.home;
  mkdirSync(join(home.files, String(chat)), { recursive: true });
  writeFileSync(join(home.files, String(chat), "photo.jpg"), "JPEG photo of the boiler");
  const session = join(engineHome(home, "claude-code", HOUSEHOLD_LOGIN), "projects", "s1.jsonl");
  mkdirSync(join(session, ".."), { recursive: true });
  writeFileSync(session, "{\"session\":\"one\"}\n");
  mkdirSync(home.logs, { recursive: true });
  writeFileSync(join(home.logs, "hub.log"), "a log line\n");
  // A voice note and its words, beside the vault in Mara's own folder (VN31).
  mkdirSync(join(personFolder(home, mara), "voice"), { recursive: true });
  writeFileSync(join(personFolder(home, mara), "voice", `20261130-chat-${chat}.ogg`), "OGG voice note");
  // What is on the machine and not the Hub's (X42).
  writeFileSync(join(home.root, "stray.txt"), "not the Hub's");
  mkdirSync(join(r.h.t.fakeHome, "Documents"), { recursive: true });
  writeFileSync(join(r.h.t.fakeHome, "Documents", "private.txt"), "a person's own file");
  return { mara, chat, v };
}

releaseTest("[BK01][BK02][BK03][X42] two archives, notes and chats, each machine's copies tagged with it: notes holds the vaults with history and files, the zone once with its files, the settings and the database without chat text; chats holds the attachments, sessions, logs and the chat text; nothing else", async () => {
  const r = await backupRig();
  const { chat, v, mara } = await household(r);
  const council = (await r.h.sql`insert into councils (chat, label, question, started_at, checkpoint_at) values (${chat}, 'Boiler', 'Which spare part?', ${r.h.t.clock.now()}, ${r.h.t.clock.now()}) returning id`)[0].id;
  await r.h.sql`insert into council_answers (council, seat, round, revision, text, at) values (${council}, 1, 1, 1, 'The council chose a spare valve.', ${r.h.t.clock.now()})`;
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok" });
  expect(readdirSync(join(r.dest, "imprnt-hub-backup")).sort()).toEqual(expect.arrayContaining(["chats", "notes"]));
  const home = r.h.t.home;
  const notes = snapshotsAt(r.deps, r.dest, "notes");
  const chats = snapshotsAt(r.deps, r.dest, "chats");
  expect(notes.length).toBe(1);
  expect(chats.length).toBe(1);
  expect(notes[0]!.tags).toContain(`machine=${r.h.t.machine}`);
  const n = restoreInto(r.deps, r.dest, "notes", notes[0]!.id, r.h.t.root);
  const c = restoreInto(r.deps, r.dest, "chats", chats[0]!.id, r.h.t.root);
  const nFiles = filesUnder(n);
  const cFiles = filesUnder(c);
  const at = (base: string, p: string) => join(base, p).slice(1);
  expect(nFiles).toContain(at(v, ".git/HEAD"));
  expect(nFiles).toContain(at(v, "wiki/people/mara-lind.md"));
  expect(nFiles).toContain(at(v, "files/scan.pdf"));
  expect(nFiles).toContain(at(v, `${ZONE}/_files/plan.png`));
  expect(nFiles).toContain(at(home.root, "zone.git/HEAD"));
  expect(nFiles).toContain(at(home.root, "settings.json"));
  // The zone is copied once, from its reference: the copy inside the vault is left out.
  expect(nFiles.filter((f) => f.endsWith("house/boiler.md"))).toEqual([]);
  const notesDb = readFileSync(join(n, at(home.root, "backup/stage/notes-database.sql")), "utf8");
  expect(notesDb).toContain("Mara Lind");
  expect(notesDb).not.toContain("the boiler code is 4711");
  expect(notesDb).not.toContain("Which spare part?");
  expect(notesDb).not.toContain("The council chose a spare valve.");
  // Chats: attachments, sessions and logs, and the chat text; no vault and no engine login.
  expect(cFiles).toContain(at(home.files, `${chat}/photo.jpg`));
  expect(cFiles).toContain(at(engineHome(home, "claude-code", HOUSEHOLD_LOGIN), "projects/s1.jsonl"));
  expect(cFiles).toContain(at(home.logs, "hub.log"));
  expect(cFiles).toContain(at(personFolder(home, mara), `voice/20261130-chat-${chat}.ogg`));
  expect(nFiles.filter((f) => f.includes("/voice/"))).toEqual([]);
  expect(readFileSync(join(c, at(home.root, "backup/stage/chats-database.sql")), "utf8")).toContain("the boiler code is 4711");
  expect(readFileSync(join(c, at(home.root, "backup/stage/chats-database.sql")), "utf8")).toContain("Which spare part?");
  expect(readFileSync(join(c, at(home.root, "backup/stage/chats-database.sql")), "utf8")).toContain("The council chose a spare valve.");
  expect(cFiles.filter((f) => f.includes("/vault/") || f.endsWith(".credentials.json"))).toEqual([]);
  expect(nFiles.filter((f) => f.includes(`/files/${chat}/`))).toEqual([]);
  // Nothing outside the Hub's own things: every path is under one the Hub keeps.
  // The files references on the main machine are the Hub's own; a copy's transit store is not.
  const references = (existsSync(annexFolder(home)) ? readdirSync(annexFolder(home)) : []).filter((n) => REFERENCE.test(n)).map((n) => join(annexFolder(home), n));
  const own = [v, join(home.root, "zone.git"), ...references, home.settings, join(home.root, "backup/stage"), home.files, home.engines, home.logs, join(personFolder(home, mara), "voice")].map((p) => p.slice(1));
  for (const f of [...nFiles, ...cFiles]) expect([f, own.some((o) => f === o || f.startsWith(o + "/"))]).toEqual([f, true]);
  // Yes or no about the archives' bytes, which a failing test would otherwise print whole.
  expect(["a person's own file", "not the Hub's"].map((x) => (bytesUnder(n) + bytesUnder(c)).includes(x))).toEqual([false, false]);
}, SLOW);

releaseTest("[BK09] a daily copy stores only what changed, and each copy restores the whole archive alone", async () => {
  const r = await backupRig();
  const { v } = await household(r);
  await copyNow(r.deps);
  commit(v, "wiki/life/bike.md", "# Bike\n");
  r.h.t.clock.advance(86_400_000);
  await copyNow(r.deps);
  const notes = snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine) as unknown as { id: string; summary: { data_added: number } }[];
  // The first copy stored the lease; the second only what changed, a note, its commit and the database, never the lease again.
  const second = notes.at(-1)!;
  expect(second.summary.data_added).toBeLessThan(700_000);
  expect(notes.length).toBe(2);
  expect(notes[0]!.summary.data_added).toBeGreaterThan(1_400_000);
  const back = restoreInto(r.deps, r.dest, "notes", second.id, r.h.t.root);
  expect(readFileSync(join(back, v.slice(1), "wiki/life/bike.md"), "utf8")).toBe("# Bike\n");
  expect(readFileSync(join(back, v.slice(1), "wiki/people/mara-lind.md"), "utf8")).toBe("# Mara Lind\n");
}, SLOW);

releaseTest("[BK10][BK11][BK37] a full copy is one sealed file per archive, each of which opens with openssl and tar alone and the password from the recovery file, with no daily copy; the zone's files are in it once", async () => {
  const r = await backupRig();
  const { v, chat } = await household(r);
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok", full: "ok" });
  const machineDir = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine);
  expect(readdirSync(machineDir).sort()).toEqual(["chats", "notes"]);
  const sealed = readdirSync(join(machineDir, "notes"));
  expect(sealed.length).toBe(1);
  // On a laptop without the Hub: the archives' daily copies gone, only openssl, tar and the recovery file's words.
  rmSync(join(r.dest, "imprnt-hub-backup", "notes"), { recursive: true });
  const password = readRecovery(r.h.t.home)!.match(/^notes key: (\S+)$/m)![1]!;
  const out = join(r.h.t.root, "laptop");
  mkdirSync(out);
  expect((await openSealedFile(password, join(machineDir, "notes", sealed[0]!), ["-x", "-f", "-", "-C", out])).codes).toEqual([0, 0]);
  expect(readFileSync(join(out, v.slice(1), "wiki/people/mara-lind.md"), "utf8")).toBe("# Mara Lind\n");
  expect(readFileSync(join(out, v.slice(1), "files/scan.pdf"), "utf8")).toBe("%PDF scan of the lease");
  // The zone's files are in it once.
  const listed = (await openSealedFile(password, join(machineDir, "notes", sealed[0]!), ["-t", "-f", "-"])).out.split("\n");
  expect(listed.filter((f) => f.endsWith(`${ZONE}/_files/plan.png`)).length).toBe(1);
  // The chats archive's sealed file opens the same way, with its own key, the chat text in it.
  rmSync(join(r.dest, "imprnt-hub-backup", "chats"), { recursive: true });
  const chatsKey = readRecovery(r.h.t.home)!.match(/^chats key: (\S+)$/m)![1]!;
  const chatsOut = join(r.h.t.root, "laptop-chats");
  mkdirSync(chatsOut);
  const sealedChats = readdirSync(join(machineDir, "chats"));
  expect(sealedChats.length).toBe(1);
  expect((await openSealedFile(chatsKey, join(machineDir, "chats", sealedChats[0]!), ["-x", "-f", "-", "-C", chatsOut])).codes).toEqual([0, 0]);
  expect(readFileSync(join(chatsOut, r.h.t.home.files.slice(1), String(chat), "photo.jpg"), "utf8")).toBe("JPEG photo of the boiler");
  expect(readFileSync(join(chatsOut, r.h.t.home.root.slice(1), "backup/stage/chats-database.sql"), "utf8")).toContain("the boiler code is 4711");
}, SLOW);

releaseTest("[BK19][BK04] the two keys are made on the main machine and reach an added machine by themselves; each machine copies what its ticks say, an added machine its chats", async () => {
  const r = await backupRig();
  await household(r);
  const attic = await r.addedBackup("attic");
  expect(keysOf(attic.t.home) === null).toBe(true);
  await backupTick(attic.deps, { lastProbe: 0 });
  // Yes or no about the keys, so a failing test never prints one.
  expect(JSON.stringify(keysOf(attic.t.home)) === JSON.stringify(keysOf(r.h.t.home))).toBe(true);
  mkdirSync(join(attic.t.home.files, "9"), { recursive: true });
  writeFileSync(join(attic.t.home.files, "9", "note.ogg"), "OGG voice note on the attic");
  expect(await copyNow(attic.deps)).toMatchObject({ daily: "ok" });
  expect(snapshotsAt(r.deps, r.dest, "chats", "attic").length).toBe(1);
  expect(snapshotsAt(r.deps, r.dest, "notes", "attic").length).toBe(0);
  // Ticks changed on the Backup page: the attic copies its own settings files too, the main machine no chats.
  await r.h.sql`insert into backup_ticks (machine, notes, chats, settings) values ('attic', false, true, true), (${r.h.t.machine}, true, false, true)`;
  r.h.t.clock.advance(60_000);
  await copyNow(attic.deps);
  await copyNow(r.deps);
  const atticNotes = snapshotsAt(r.deps, r.dest, "notes", "attic");
  expect(atticNotes.length).toBe(1);
  const files = filesUnder(restoreInto(r.deps, r.dest, "notes", atticNotes[0]!.id, r.h.t.root));
  expect(files).toContain(join(attic.t.home.root, "household.json").slice(1));
  expect(files.filter((f) => f.includes("/vault/"))).toEqual([]);
  expect(snapshotsAt(r.deps, r.dest, "chats", r.h.t.machine).length).toBe(0);
  expect(snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).length).toBe(1);
}, SLOW);

releaseTest("[BK24][SE17] the secret store's values go into the notes archive only with Back up secrets on; the two backup keys and the plan logins are never in any archive", async () => {
  const r = await backupRig();
  await household(r);
  // A tool login's tokens, held in the store as every value is (SE04), and a plan login the engine keeps in its home.
  const value = madeUp("tok-mail-");
  writeValue(r.h.t.home, "tool-logins/1/mail", JSON.stringify({ access: value, refresh: null, clientSecret: null, version: 1 }));
  const keys = keysOf(r.h.t.home)!;
  const look = async () => {
    const notes = snapshotsAt(r.deps, r.dest, "notes").at(-1)!;
    const chats = snapshotsAt(r.deps, r.dest, "chats").at(-1)!;
    const n = restoreInto(r.deps, r.dest, "notes", notes.id, r.h.t.root);
    const c = restoreInto(r.deps, r.dest, "chats", chats.id, r.h.t.root);
    const all = bytesUnder(n) + bytesUnder(c);
    const files = filesUnder(n).concat(filesUnder(c));
    // Yes or no about each, so a failing test never prints a value.
    return {
      keys: all.includes(keys.notes) || all.includes(keys.chats),
      planLogin: all.includes("test-login") || files.some((f) => f.endsWith(".credentials.json")),
      value: all.includes(value),
      store: filesUnder(n).some((f) => f.includes("/secrets/")),
      passwords: filesUnder(n).some((f) => f.includes("/passwords/")),
    };
  };
  await copyNow(r.deps);
  expect(await look()).toEqual({ keys: false, planLogin: false, value: false, store: false, passwords: false });
  writeFileSync(r.h.t.home.settings, JSON.stringify({ ...JSON.parse(readFileSync(r.h.t.home.settings, "utf8")), backupSecrets: "on" }));
  r.h.t.clock.advance(60_000);
  await copyNow(r.deps);
  expect(await look()).toEqual({ keys: false, planLogin: false, value: true, store: true, passwords: true });
}, SLOW);

releaseTest("[BK28] both parts of the database come from one snapshot: a write between the two dumps is in neither", async () => {
  const r = await backupRig();
  const { chat, mara } = await household(r);
  r.deps.between = async () => {
    await r.h.sql`insert into messages (chat, platform_id, person, text, received_at) values (${chat}, 'm2', ${mara}, 'written between the dumps', ${r.h.t.clock.now()})`;
  };
  await copyNow(r.deps);
  const chats = snapshotsAt(r.deps, r.dest, "chats")[0]!;
  const c = restoreInto(r.deps, r.dest, "chats", chats.id, r.h.t.root);
  const db = readFileSync(join(c, r.h.t.home.root.slice(1), "backup/stage/chats-database.sql"), "utf8");
  expect(db).toContain("the boiler code is 4711");
  expect(db).not.toContain("written between the dumps");
}, SLOW);

releaseTest("[BK37] the zone is copied once, from its reference; a machine that copies only chats keeps its unsent shared changes in the notes archive", async () => {
  const r = await backupRig();
  await household(r);
  const attic = await r.addedBackup("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const z = join(attic.t.home.people, "1", "vault", ZONE);
  commit(z, "house/boiler.md", "# Boiler\n\nA clash stopped the sync.\n");
  const head = sh(z, "rev-parse", "HEAD").trim();
  await backupTick(attic.deps, { lastProbe: 0 });
  await copyNow(attic.deps);
  const notes = snapshotsAt(r.deps, r.dest, "notes", "attic");
  expect(notes.length).toBe(1);
  const back = restoreInto(r.deps, r.dest, "notes", notes[0]!.id, r.h.t.root);
  const bundle = filesUnder(back).find((f) => f.endsWith(".bundle"))!;
  expect(sh(r.h.t.root, "bundle", "list-heads", join(back, bundle))).toContain(head);
  expect(filesUnder(back).filter((f) => f.includes("/vault/"))).toEqual([]);
  // The main machine's notes: the reference once, no copy of the zone from a vault.
  await copyNow(r.deps);
  const main = filesUnder(restoreInto(r.deps, r.dest, "notes", snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine)[0]!.id, r.h.t.root));
  expect(main.filter((f) => f.endsWith("/zone.git/HEAD")).length).toBe(1);
  expect(main.filter((f) => f.endsWith("house/boiler.md"))).toEqual([]);
}, SLOW);

releaseTest("[BK24] a login file under a folder whose name holds pattern characters stays out of both kinds of copy", async () => {
  const r = await backupRig();
  await household(r);
  // restic's and tar's exclusions are patterns: a folder named like one must still be matched as itself alone.
  const odd = join(r.h.t.home.engines, "claude-code", "hub[1]");
  mkdirSync(odd, { recursive: true });
  writeFileSync(join(odd, ".credentials.json"), "secret-of-the-odd-folder");
  writeFileSync(join(odd, "session.jsonl"), "kept");
  const near = join(r.h.t.home.engines, "claude-code", "hub1");
  mkdirSync(near, { recursive: true });
  writeFileSync(join(near, "notes.json"), "kept too");
  expect(await copyNow(r.deps)).toMatchObject({ daily: "ok", full: "ok" });
  const chats = restoreInto(r.deps, r.dest, "chats", snapshotsAt(r.deps, r.dest, "chats")[0]!.id, r.h.t.root);
  expect(bytesUnder(chats).includes("secret-of-the-odd-folder")).toBe(false);
  expect(filesUnder(chats)).toContain(join(odd, "session.jsonl").slice(1));
  expect(filesUnder(chats)).toContain(join(near, "notes.json").slice(1));
  const sealed = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "chats");
  const key = readRecovery(r.h.t.home)!.match(/^chats key: (\S+)$/m)![1]!;
  const listed = (await openSealedFile(key, join(sealed, readdirSync(sealed)[0]!), ["-t", "-f", "-"])).out;
  expect(listed).toContain("hub[1]/session.jsonl");
  expect(listed).not.toContain("hub[1]/.credentials.json");
}, SLOW);

test("no table of the notes part points at one of the chats part, so the notes part replays first on its own", async () => {
  const r = await backupRig({ setUp: false });
  const points = await r.h.sql`select c.relname as table, f.relname as points_at from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_class f on f.oid = k.confrelid where k.contype = 'f'` as { table: string; points_at: string }[];
  expect(points.filter((p) => !chatTables().includes(p.table) && chatTables().includes(p.points_at))).toEqual([]);
}, SLOW);

/**
 * A program that leaves a sleeper behind holding its output open, writes the sleeper's id to the file it is given,
 * prints its second argument and exits with its third; with `stay` as its third, it becomes the sleeper itself.
 */
function leavesSleeper(r: BackupRig): string {
  const file = join(r.h.t.root, "leaves-sleeper");
  writeFileSync(file, "#!/bin/sh\nif [ \"$3\" = stay ]; then echo $$ > \"$1\"; exec sleep 30; fi\nsleep 30 &\necho $! > \"$1\"\nprintf '%s' \"$2\"\nexit \"$3\"\n", { mode: 0o755 });
  return file;
}

test("[BK10] a pipeline's programs are owned from their start: one that cannot start, or fails, ends the others, and a pipe a leftover holds open keeps nothing waiting", async () => {
  const r = await backupRig({ setUp: false });
  const pidFile = join(r.h.t.root, "sleeper");
  const env = { PATH: "/usr/bin:/bin" };
  const leaves = leavesSleeper(r);
  const started = Date.now();
  // The first leaves a sleeper holding its output open and fails; the second waits on that output.
  const failed = await pipeline([[leaves, pidFile, "", "3"], ["cat"]], { env });
  expect(failed.ok).toBe(false);
  expect(Date.now() - started).toBeLessThan(10_000);
  const sleeper = Number(readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(sleeper, 0); return true; } catch { return false; } };
  for (let i = 0; i < 40 && alive(); i++) await Bun.sleep(50);
  expect(alive()).toBe(false);
  // One that ends well leaves a sleeper holding the pipe: its group ends with it, so the read is never held.
  rmSync(pidFile);
  const fine = await pipeline([[leaves, pidFile, "hi", "0"], ["cat"]], { env });
  expect([fine.ok, fine.out]).toEqual([true, "hi"]);
  expect(Date.now() - started).toBeLessThan(15_000);
  // A program that cannot start ends the one started before it.
  rmSync(pidFile);
  const none = await pipeline([[leaves, pidFile, "", "stay"], [join(r.h.t.root, "no-such-program")]], { env });
  expect(none.ok).toBe(false);
  expect(Date.now() - started).toBeLessThan(20_000);
  const left = Number(readFileSync(pidFile, "utf8"));
  for (let i = 0; i < 40 && (() => { try { process.kill(left, 0); return true; } catch { return false; } })(); i++) await Bun.sleep(50);
  expect(() => process.kill(left, 0)).toThrow();
}, SLOW);

test("[BK10] a program waits while the next one is busy, so an archive larger than the memory is never held in it", async () => {
  const r = await backupRig({ setUp: false });
  for (const tap of [undefined, { after: 0, see: () => {} }]) {
    const sent = join(r.h.t.root, `sent-${!!tap}`);
    const run = pipeline([["sh", "-c", 'head -c 20000000 /dev/zero; : > "$1"', "sh", sent], ["sh", "-c", "sleep 2; wc -c"]], { env: { PATH: "/usr/bin:/bin" }, ...(tap ? { tap } : {}) });
    await Bun.sleep(1000);
    expect(existsSync(sent)).toBe(false);
    expect(Number((await run).out)).toBe(20_000_000);
  }
}, SLOW);

releaseTest("[BK10][BK26] a destination that keeps no SHA-256 of its own, as Yandex Disk keeps only MD5, takes full copies: each is read back whole to be compared, as sent and at each check", async () => {
  const r = await backupRig({ setUp: false });
  await household(r);
  // rclone's crypt backend keeps no hash of any kind (rclone docs, "crypt"): asked for a SHA-256 it has none to give.
  const sealed = join(r.h.t.root, "sealed");
  localRemote(r.h.t, "plain", sealed);
  const password = (await rclone(r.deps, ["obscure", "a test password"])).out.trim();
  addSections(r.h.t.home, new Map([["nohash", `[nohash]\ntype = crypt\nremote = plain:\npassword = ${password}\n`]]));
  expect((await setUp(r.deps, "nohash")).ok).toBe(true);
  setting(r.h, { backupDaily: "off" });
  expect(await copyNow(r.deps)).toMatchObject({ daily: "off", full: "ok" });
  const refs = (await r.h.sql`select ref from backup_copies where kind = 'full'`).map((c: { ref: string }) => c.ref);
  expect(refs.length).toBe(2);
  expect((await rclone(r.deps, ["hashsum", "sha256", refs[0]!])).code).not.toBe(0);
  expect(await checkArchives(r.deps, true)).toBe(true);
}, SLOW);

test("[BK37] shared changes not sent that could not be collected fail the copy: it never stands as one that holds them", async () => {
  const r = await backupRig();
  const { v } = await household(r);
  setting(r.h, { backupFull: "off" });
  commit(join(v, ZONE), "house/boiler.md", "# Boiler\n\nA change not sent yet.\n");
  // git cannot bundle them.
  failingOn(r.h.t, "git", "bundle").fail();
  expect(await copyNow(r.deps)).toMatchObject({ daily: "failed" });
  expect((await r.h.sql`select reason from backup_work where work = 'daily'`)[0].reason).toEqual({ key: "backupReasonUnsent" });
  expect((await r.h.sql`select count(*)::int as n from backup_copies`)[0].n).toBe(0);
}, SLOW);

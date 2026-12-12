import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join, relative } from "node:path";
import { connect as netConnect } from "node:net";
import { doneAll } from "../test-home.ts";
import { keyPairs, syncedCopies, vaultPath } from "./copies.ts";
import { loggedGit, put, recordingAnnex, syncRig, ZONE, type Rig } from "./test-sync.ts";
import { syncRun } from "./run.ts";
import { syncTick } from "./loop.ts";
import { retire } from "../machines/retire.ts";
import { copyGitDir, referenceGitDir } from "./files.ts";
import { backupRig, filesUnder, openSealedFile, restoreInto, snapshotsAt } from "../backup/test-backup.ts";
import { readRecovery } from "../backup/keys.ts";
import { machineLogin } from "../home.ts";
import { copyNow } from "../backup/copy.ts";
import { filesIn, restoreFile } from "../backup/restore.ts";

// Each test drives the Hub's own sync through the git-annex fake, or through the real git-annex when
// IMPRNT_HUB_REAL_ANNEX names it: the same assertions hold for both.

afterEach(doneAll, 60_000);
const SLOW = 300_000;
const ok = (run: Awaited<ReturnType<typeof syncRun>>) => expect(run.copies.map((c) => [c.copy, c.state, c.unsent])).toEqual(run.copies.map((c) => [c.copy, "ok", false]));
const key = (bytes: string) => `SHA256-s${Buffer.byteLength(bytes)}--${createHash("sha256").update(bytes).digest("hex")}`;
const files = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort() : [];
const plain = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).every((e) => e.isDirectory() || e.isFile());
const marked = (root: string) => existsSync(join(root, "ran"));
const authOf = (t: { home: Parameters<typeof keyPairs>[0] }) => ({ authorization: keyPairs(t.home)[0]![1].slice("Authorization: ".length) });

/** The files a copy's warning names on a machine, each as the Board says it (SY08). */
async function reported(r: Rig, machine: string): Promise<string[]> {
  const rows = await r.h.sql`select facts from warnings where kind = 'sync-files' and machine = ${machine}` as { facts: { slots: { file: unknown; why: { key: string } } }[] }[];
  return rows.flatMap((w) => w.facts.map((f) => `${typeof f.slots.file === "string" ? f.slots.file : "?"} ${f.slots.why.key}`)).sort();
}
const states = (run: Awaited<ReturnType<typeof syncRun>>) => run.copies.map((c) => c.state);
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

async function joined(r: Rig, ...names: string[]) {
  const out = [];
  for (const name of names) {
    const m = await r.added(name);
    await syncedCopies(m.t.home, m.t.programs, r.h.t.clock, r.h.sql).fetchAll(name);
    out.push(m);
  }
  return out;
}

/** The keys the main machine's reference of a vault's files holds, by its Board, of `wanted`. */
async function lacking(r: Rig, t: { home: Parameters<typeof keyPairs>[0] }, person: number, wanted: string[]): Promise<string[]> {
  const reply = await fetch(`http://127.0.0.1:${r.board.port}/git/vault/${person}/annex/missing`, { method: "POST", headers: authOf(t), body: wanted.join("\n") });
  expect(reply.ok).toBe(true);
  return (await reply.text()).split("\n").filter(Boolean);
}

test("[SY21][IH30][DC09] files saved on either side reach the main machine and a third one as plain files with nothing added beside them, and retirement then succeeds", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(vaultPath(attic!.t.home, mara), "files/2026/12/scan-1a2b3c.pdf", "added bytes\0");
  ok(await syncRun(attic!.deps));
  put(r.vault(mara), "files/main.pdf", "main bytes\0");
  ok(await syncRun(r.main));
  expect(readFileSync(join(r.vault(mara), "files/2026/12/scan-1a2b3c.pdf"), "utf8")).toBe("added bytes\0");
  ok(await syncRun(den!.deps));
  ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) {
    const dir = join(vaultPath(home, mara), "files");
    // Only the person's files are in the folder, each a plain file: no git or git-annex folder, link or pointer.
    expect(files(dir)).toEqual(["2026/12/scan-1a2b3c.pdf", "main.pdf"]);
    expect(plain(dir)).toBe(true);
    expect(readFileSync(join(dir, "2026/12/scan-1a2b3c.pdf"), "utf8")).toBe("added bytes\0");
    expect(readFileSync(join(dir, "main.pdf"), "utf8")).toBe("main bytes\0");
  }
  // A file that arrived is read-only, as Core keeps the files it writes there (DC26).
  expect(mode(join(vaultPath(den!.t.home, mara), "files/main.pdf"))).toBe("444");
  expect(mode(join(r.vault(mara), "files/2026/12/scan-1a2b3c.pdf"))).toBe("444");
  const retiring = retire({ home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock,
    vaultCopies: syncedCopies(r.h.t.home, r.h.t.programs, r.h.t.clock, r.h.sql), goneAfterDays: 7 }, "attic", "retired", r.h.t.clock.now());
  for (let i = 0; i < 200 && !(await r.h.sql`select 1 from sync_requests where machine = 'attic' and done_at is null`).length; i++) await Bun.sleep(10);
  await syncTick(attic!.deps, { lastFull: null }); r.h.t.clock.advance(1000);
  expect(await retiring).toMatchObject({ ok: true });
}, SLOW);

test("[SY21][SY16] nothing written in a files folder runs or changes how it syncs, and a hook in the Hub's own git folder stops the copy before it runs", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  const ran = `#!/bin/sh\n/usr/bin/touch '${join(r.h.t.root, "ran")}'\n`;
  // What an agent could write: git and git-annex hooks, settings that name a program, and attributes that would keep
  // bytes in git, pick another key or merge by union.
  for (const name of ["pre-init-annex", "freezecontent-annex", "commitmessage-annex", "pre-commit", "post-checkout", "post-merge"]) put(mine, `.git/hooks/${name}`, ran);
  for (const name of readdirSync(join(mine, ".git/hooks"))) chmodSync(join(mine, ".git/hooks", name), 0o755);
  put(mine, ".git/config", `[core]\n\tfsmonitor = ${join(mine, ".git/hooks/pre-commit")}\n[annex]\n\tfreezecontent-command = /usr/bin/touch ${join(r.h.t.root, "ran")}\n`);
  put(mine, ".gitattributes", "* filter=other annex.backend=MD5E annex.largefiles=nothing merge=union\n");
  put(mine, "scan.pdf", "scan bytes");
  // The folder named .git is never synced: reported once, and the machine is not counted as sent while it is there.
  const first = await syncRun(attic!.deps);
  expect(first.copies.map((c) => [c.state, c.unsent])).toEqual([["ok", true]]);
  expect(await reported(r, "attic")).toEqual([".git syncFileName"]);
  ok(await syncRun(r.main));
  expect(marked(r.h.t.root)).toBe(false);
  expect(readFileSync(join(r.vault(mara), "files/scan.pdf"), "utf8")).toBe("scan bytes");
  expect(await lacking(r, attic!.t, mara, [key("scan bytes"), key("* filter=other annex.backend=MD5E annex.largefiles=nothing merge=union\n")])).toEqual([]);
  // A git-annex hook in the copy's own git folder, in the Hub's home, refuses the copy before git-annex starts.
  const own = join(attic!.t.home.root, "sync/annex", `vault-${mara}.git`, "hooks");
  writeFileSync(join(own, "pre-init-annex"), ran, { mode: 0o755 }); renameSync(join(own, "pre-init-annex"), join(own, "freezecontent-annex"));
  rmSync(join(mine, ".git"), { recursive: true });
  put(mine, "more.pdf", "more bytes");
  expect((await syncRun(attic!.deps)).copies[0]).toMatchObject({ state: "failed", unsent: null, reason: { key: "syncReasonFiles" } });
  expect(marked(r.h.t.root)).toBe(false);
  rmSync(join(own, "freezecontent-annex"));
  ok(await syncRun(attic!.deps));
  expect(await reported(r, "attic")).toEqual([]);
}, SLOW);

test("[SY21][SY16] a setting written into the copy's git folder while git-annex runs stops the very next command", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  // Right after git-annex stores a file's bytes, a setting that names a program appears in the copy's git folder.
  const program = join(attic!.t.bin, "git-annex"), real = readFileSync(program, "utf8");
  const ran = join(r.h.t.root, "ran-monitor");
  writeFileSync(join(r.h.t.root, "monitor"), `#!/bin/sh\n/usr/bin/touch '${ran}'\n`, { mode: 0o755 });
  writeFileSync(program, real.replace(/exec (.*)\n$/, (_, run: string) => `${run}\ncode=$?\n[ "$1" = setkey ] && git config core.fsmonitor '${join(r.h.t.root, "monitor")}'\nexit $code\n`), { mode: 0o755 });
  put(vaultPath(attic!.t.home, mara), "files/scan.pdf", "scan bytes");
  expect((await syncRun(attic!.deps)).copies[0]).toMatchObject({ state: "failed", unsent: null, reason: { key: "syncReasonFiles" } });
  expect(existsSync(ran)).toBe(false);
}, SLOW);

test("[SY21][SY17] an unchanged round reads no file again, and a file moved inside files/ sends no bytes", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "scan.pdf", "scan bytes"); put(mine, "photo.jpg", "photo bytes");
  ok(await syncRun(attic!.deps));
  const ref = referenceGitDir(r.h.t.home, "vault", mara);
  const proofs = () => readFileSync(join(ref, "imprnt-proven"), "utf8").split("\n").filter(Boolean).length;
  const stored = () => readdirSync(join(ref, "annex/objects"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const s = statSync(join(e.parentPath, e.name)); return `${e.name} ${s.ino} ${s.mtimeMs}`; }).sort();
  const before = { proofs: proofs(), stored: stored() };
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  expect({ proofs: proofs(), stored: stored() }).toEqual(before);
  // The programs one unchanged round starts, on the machine and on the main machine for it, do not grow with the files.
  const starts = async (): Promise<number> => {
    const log = join(r.h.t.root, `starts-${crypto.randomUUID()}.log`);
    recordingAnnex(attic!.t, log); recordingAnnex(r.h.t, log);
    ok(await syncRun(attic!.deps));
    return readFileSync(log, "utf8").split("\n").filter(Boolean).length;
  };
  const few = await starts();
  for (const n of [1, 2, 3, 4]) put(mine, `more-${n}.pdf`, `more ${n}`);
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  expect(await starts()).toBe(few);
  for (const n of [1, 2, 3, 4]) rmSync(join(mine, `more-${n}.pdf`));
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  const after = { proofs: proofs(), stored: stored() };
  mkdirSync(join(mine, "2026")); renameSync(join(mine, "scan.pdf"), join(mine, "2026/scan.pdf"));
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  expect(files(join(r.vault(mara), "files"))).toEqual(["2026/scan.pdf", "photo.jpg"]);
  expect({ proofs: proofs(), stored: stored() }).toEqual(after);
}, SLOW);

test("[SY21][SY04] a file two machines changed keeps both versions, as plain files on every machine, and a later removal travels", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const main = join(r.vault(mara), "files"), mine = join(vaultPath(attic!.t.home, mara), "files");
  put(main, "scan.pdf", "first version");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  rmSync(join(main, "scan.pdf")); put(main, "scan.pdf", "main version"); rmSync(join(mine, "scan.pdf")); put(mine, "scan.pdf", "added version");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  const names = files(main);
  expect(names).toEqual([`scan.variant-${key("added version").slice(-64, -56)}.pdf`, `scan.variant-${key("main version").slice(-64, -56)}.pdf`].sort());
  for (const dir of [main, mine]) {
    expect(files(dir)).toEqual(names);
    expect(plain(dir)).toBe(true);
    expect(names.map((n) => readFileSync(join(dir, n), "utf8")).sort()).toEqual(["added version", "main version"]);
  }
  rmSync(join(mine, names[0]!));
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  expect(files(main)).toEqual([names[1]!]);
  // Every version stays in the reference, the first one included, and only there: the copies keep no bytes of their own.
  expect(await lacking(r, attic!.t, mara, ["first version", "main version", "added version"].map(key))).toEqual([]);
  const stored = (home: Parameters<typeof copyGitDir>[0]) => readdirSync(join(copyGitDir(home, { kind: "vault", person: mara } as Parameters<typeof copyGitDir>[1]), "annex/objects"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  expect([...stored(attic!.t.home), ...stored(r.h.t.home)]).toEqual([]);
}, SLOW);

test("[SY21][SY04] a new machine with an empty folder takes every file, a removal reaches a machine that was away, and a file changed there while it was away is kept", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const main = join(r.vault(mara), "files");
  put(main, "a.pdf", "a bytes"); put(main, "b.pdf", "b bytes"); put(main, "c.pdf", "c bytes");
  ok(await syncRun(r.main));
  const [attic, den] = await joined(r, "attic", "den");
  mkdirSync(join(vaultPath(den!.t.home, mara), "files"), { recursive: true });
  ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  const theirs = join(vaultPath(den!.t.home, mara), "files"), mine = join(vaultPath(attic!.t.home, mara), "files");
  expect(files(theirs)).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
  // The den is away: the attic removes a and c, and the den changes c meanwhile.
  rmSync(join(mine, "a.pdf")); rmSync(join(mine, "c.pdf"));
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  expect(files(main)).toEqual(["b.pdf"]);
  rmSync(join(theirs, "c.pdf")); put(theirs, "c.pdf", "c changed while away");
  ok(await syncRun(den!.deps)); ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const dir of [main, mine, theirs]) {
    expect(files(dir)).toEqual(["b.pdf", "c.pdf"]);
    expect(readFileSync(join(dir, "c.pdf"), "utf8")).toBe("c changed while away");
  }
  // No removal took the last copy: every version is still in the reference.
  expect(await lacking(r, attic!.t, mara, ["a bytes", "c bytes", "c changed while away"].map(key))).toEqual([]);
}, SLOW);

test("[SZ12][SY21][X42] a shared file taken back leaves every other person's shared folder on every machine and comes back to its owner's files", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true), ivo = await r.person("Ivo Reed", "222", true);
  ok(await syncRun(r.main));
  const [attic] = await joined(r, "attic");
  put(join(r.vault(mara), ZONE), "_files/shared.png", "shared bytes");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home]) for (const p of [mara, ivo]) expect(readFileSync(join(vaultPath(home, p), ZONE, "_files/shared.png"), "utf8")).toBe("shared bytes");
  // Taking it back moves the file from the zone to the owner's own files, as Core does.
  mkdirSync(join(r.vault(mara), "files"), { recursive: true });
  renameSync(join(r.vault(mara), ZONE, "_files/shared.png"), join(r.vault(mara), "files/shared.png"));
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home]) {
    for (const p of [mara, ivo]) expect(files(join(vaultPath(home, p), ZONE, "_files"))).toEqual([]);
    expect(readFileSync(join(vaultPath(home, mara), "files/shared.png"), "utf8")).toBe("shared bytes");
    expect(files(join(vaultPath(home, ivo), "files"))).toEqual([]);
  }
}, SLOW);

test("[SY21][SY14] two machines that send at once both succeed in their round", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  put(r.vault(mara), "files/base.pdf", "base");
  ok(await syncRun(r.main));
  const [attic, den] = await joined(r, "attic", "den");
  ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  put(vaultPath(attic!.t.home, mara), "files/attic.pdf", "from the attic");
  put(vaultPath(den!.t.home, mara), "files/den.pdf", "from the den");
  const [a, d] = await Promise.all([syncRun(attic!.deps), syncRun(den!.deps)]);
  ok(a); ok(d);
  ok(await syncRun(r.main));
  expect(files(join(r.vault(mara), "files"))).toEqual(["attic.pdf", "base.pdf", "den.pdf"]);
}, SLOW);

test("[SY21][IH30][SY08] an earlier version stored here whose bytes went bad is reported once and set aside, and the copy syncs on", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "scan.pdf", "new version");
  // A round that stopped after it stored an earlier version here and before the main machine took it.
  ok(await syncRun(attic!.deps));
  const spool = join(attic!.t.root, "spool");
  writeFileSync(spool, "old version");
  const gitDir = copyGitDir(attic!.t.home, { kind: "vault", person: mara } as Parameters<typeof copyGitDir>[1]);
  const stored = Bun.spawnSync([join(attic!.t.bin, "git-annex"), "setkey", key("old version"), spool], { cwd: gitDir, env: { PATH: attic!.t.bin, HOME: attic!.t.fakeHome, GIT_DIR: gitDir } });
  expect(stored.exitCode).toBe(0);
  const object = readdirSync(join(gitDir, "annex/objects"), { recursive: true, withFileTypes: true }).find((e) => e.isFile() && e.name === key("old version"))!;
  const bad = join(object.parentPath, object.name);
  // Bit rot: the bytes change, their size and time do not, so nothing but a hash tells.
  const times = join(r.h.t.root, "times");
  writeFileSync(times, ""); Bun.spawnSync(["touch", "-r", bad, times]);
  chmodSync(object.parentPath, 0o755); chmodSync(bad, 0o644); writeFileSync(bad, "old versioN"); Bun.spawnSync(["touch", "-r", times, bad]);
  put(mine, "more.pdf", "more");
  const run = await syncRun(attic!.deps);
  expect(run.copies.map((c) => [c.state, c.unsent])).toEqual([["ok", false]]);
  expect((await reported(r, "attic")).map((l) => l.split(" ").at(-1))).toEqual(["syncFileDamaged"]);
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  expect(await reported(r, "attic")).toEqual([]);
  expect(readFileSync(join(r.vault(mara), "files/more.pdf"), "utf8")).toBe("more");
  expect(await lacking(r, attic!.t, mara, [key("old version")])).toEqual([key("old version")]);
}, SLOW);

test("[SY21][IH22][SY16] the files routes check the machine's key before any body, take any size of file and refuse bytes that are not their key's", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const base = `http://127.0.0.1:${r.board.port}/git/vault/${mara}/annex`;
  const headers = authOf(attic!.t);
  // No key: refused at once, while the body is still being sent.
  expect(await answerBeforeBody(r.board.port, `/git/vault/${mara}/annex/content?key=${key("valid")}`)).toMatch(/^HTTP\/1\.1 401/);
  let close = () => {};
  expect((await fetch(`${base}/missing`, { method: "POST", body: key("valid") })).status).toBe(401);
  expect((await fetch(`${base}/content?key=${key("valid")}`, { method: "PUT", headers, body: "wrong" })).status).toBe(422);
  expect((await fetch(`${base}/content?key=../../escape`, { headers })).status).toBe(400);
  expect((await fetch(`${base}/content?key=${key("valid")}`, { headers })).status).toBe(404);
  expect((await fetch(`${base}/content?key=${key("valid")}`, { method: "PUT", headers, body: "valid" })).status).toBe(204);
  expect(await (await fetch(`${base}/content?key=${key("valid")}`, { headers })).text()).toBe("valid");
  expect((await fetch(`${base}/content?key=${key("")}`, { method: "PUT", headers })).status).toBe(204);
  expect(await lacking(r, attic!.t, mara, [key("valid"), key(""), key("never sent")])).toEqual([key("never sent")]);
  await r.h.sql`update machines set state = 'retired' where machine = 'attic'`;
  expect((await fetch(`${base}/content?key=${key("valid")}`, { headers })).status).toBe(401);
  await r.h.sql`update machines set state = 'joined' where machine = 'attic'`;
  // The files route streams a file larger than any other route takes into its part, its deadline ends the transfer,
  // and the bytes that arrived stay for the next one to carry on from (SY17).
  const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(64 * 1024)); close = () => { try { c.close(); } catch {} }; } });
  const since = (await r.h.sql`select now() as at`)[0].at as Date;
  const asking = new AbortController();
  const huge = `SHA256-s4294967297--${"a".repeat(64)}`;
  const answer = fetch(`${base}/content?key=${huge}`, { method: "PUT", headers: { ...headers, "content-length": "4294967297" }, body, signal: asking.signal, duplex: "half" } as RequestInit).catch(() => null);
  const part = join(r.h.t.home.root, `sync/annex/parts/reference-vault-${mara}.git`, huge);
  const arrived = () => existsSync(part) ? statSync(part).size : 0;
  try {
    for (let i = 0; i < 300 && arrived() < 64 * 1024; i++) await Bun.sleep(10);
    expect(arrived()).toBe(64 * 1024);
    expect(existsSync(join(r.h.t.home.root, "sync/annex/tmp")) && readdirSync(join(r.h.t.home.root, "sync/annex/tmp")).some((n) => n.includes("-incoming-"))).toBe(false);
    // While the bytes stream, the Board holds no connection to the store that it opened for this request.
    const opened = async () => (await r.h.sql`select count(*)::int as n from pg_stat_activity where usename = ${machineLogin(r.h.t.machine)} and backend_start > ${since}`)[0].n as number;
    let held = await opened();
    for (let i = 0; i < 40 && held > 0; i++) { await Bun.sleep(50); held = await opened(); }
    expect(held).toBe(0);
    // Until the deadline the transfer holds the part, and another one of the key is told where it stops and writes nothing.
    const more = async () => { const a = await fetch(`${base}/content?key=${huge}&from=${64 * 1024}`, { method: "PUT", headers, body: "0123456789" }); return [a.status, await a.text()]; };
    expect(await more()).toEqual([409, String(64 * 1024)]);
    r.h.t.clock.advance(31 * 60_000);
    let after: (string | number)[] = [];
    for (let i = 0; i < 300 && after[1] !== String(64 * 1024 + 10); i++) { await Bun.sleep(10); after = await more(); }
    expect(after).toEqual([409, String(64 * 1024 + 10)]);
    expect(arrived()).toBe(64 * 1024 + 10);
  } finally { close(); asking.abort(); await Promise.race([answer, Bun.sleep(5_000)]); }
  // Another route keeps the Board's own limit, on a connection of its own.
  expect(await wholeBodyAnswer(r.board.port, "/settings", 20 * 64 * 1024)).toMatch(/^HTTP\/1\.1 413/);
}, SLOW);

/** The first line the Board answers a request whose headers promise `length` bytes, after only 16 of them are sent. */
async function answerBeforeBody(port: number, path: string, method = "PUT", length = 1048576): Promise<string> {
  let got = "";
  const answered = Promise.withResolvers<void>();
  const socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data(_s, d) { got += d.toString(); if (got.includes("\r\n")) answered.resolve(); }, close() { answered.resolve(); } } });
  socket.write(`${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: ${length}\r\n\r\n` + "x".repeat(16));
  const late = setTimeout(() => answered.resolve(), 10_000);
  await answered.promise; clearTimeout(late); socket.end();
  return got.split("\r\n")[0] ?? "";
}

/** The first line the Board answers a form post of `length` bytes, all sent, on a connection of its own. */
async function wholeBodyAnswer(port: number, path: string, length: number): Promise<string> {
  const peer = netConnect({ host: "127.0.0.1", port });
  try {
    const first = new Promise<string>((resolve) => {
      let got = "";
      peer.on("data", (d) => { got += d.toString(); if (got.includes("\r\n")) resolve(got.split("\r\n")[0]!); });
      peer.on("error", () => resolve(got));
      peer.on("close", () => resolve(got));
    });
    await new Promise<void>((resolve) => peer.once("connect", resolve));
    peer.write(`POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${length}\r\n\r\n`);
    peer.write(Buffer.alloc(length, "x"));
    return await Promise.race([first, Bun.sleep(10_000).then(() => "no answer")]);
  } finally { peer.destroy(); }
}

/** Runs imprnt Core's own command line from this repository on a machine, as the Hub does (X20): its output and code. */
function core(t: { bin: string; fakeHome: string }, ...args: string[]): { code: number; out: string } {
  const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../../src/cli/main.ts"), ...args], { env: { PATH: t.bin, HOME: t.fakeHome }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: r.stdout.toString() + r.stderr.toString() };
}

test("[SY21][DC09][VC39][IG34] Core keeps a document after a sync, Vault Check finds nothing the sync made, and a file Core kept travels", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  const scan = join(r.h.t.root, "scan.pdf"), note = join(r.h.t.root, "scan.md");
  writeFileSync(scan, "%PDF-1.4\0\x01\x02 binary scan");
  writeFileSync(note, "---\ntype: note\ntags: [doc]\nsummary: A scan\n---\n# Scan\n\nThe scan of [[people/mara-lind]].\n");
  const v = vaultPath(attic!.t.home, mara);
  const findings = (t: typeof r.h.t, at: string) => JSON.parse(core(t, "check", "--vault", at, "--json").out.trim().split("\n").at(-1)!).findings;
  const before = findings(attic!.t, v);
  // Vault Check commits its run in the vault, which the notes sync carries; only the copies' states are compared here.
  const synced = (run: Awaited<ReturnType<typeof syncRun>>) => expect(run.copies.map((c) => c.state)).toEqual(run.copies.map(() => "ok"));
  // Core saves the binary into files/ on a machine the sync already ran on.
  synced(await syncRun(attic!.deps));
  const saved = core(attic!.t, "save", "--vault", v, "--note", note, "--area", "life", "--source", scan, "--what", "pdf");
  expect(saved.out).toMatch(/kept the source at files\/\d{4}\/\d{2}\/pdf-[0-9a-f]{6}\.pdf/);
  const kept = saved.out.match(/files\/\S+\.pdf/)![0];
  synced(await syncRun(attic!.deps)); synced(await syncRun(r.main)); synced(await syncRun(den!.deps));
  for (const [t, at] of [[attic!.t, v], [r.h.t, r.vault(mara)], [den!.t, vaultPath(den!.t.home, mara)]] as const) {
    expect(readFileSync(join(at, kept), "utf8")).toBe("%PDF-1.4\0\x01\x02 binary scan");
    expect(findings(t, at)).toEqual(before);
  }
  // On another machine after the sync, the same bytes are found as the file Core already kept (IG30), and a new one is kept.
  writeFileSync(note, "---\ntype: note\ntags: [doc]\nsummary: The scan again\n---\n# Scan again\n\nThe scan of [[people/mara-lind]].\n");
  const again = core(den!.t, "save", "--vault", vaultPath(den!.t.home, mara), "--note", note, "--area", "life", "--source", scan, "--what", "pdf");
  expect(again.out).not.toContain(".git");
  writeFileSync(scan, "%PDF-1.4\0\x01\x02 second scan");
  writeFileSync(note, "---\ntype: note\ntags: [doc]\nsummary: Another scan\n---\n# Another scan\n\nThe scan of [[people/mara-lind]].\n");
  const other = core(den!.t, "save", "--vault", vaultPath(den!.t.home, mara), "--note", note, "--area", "life", "--source", scan, "--what", "pdf");
  const second = other.out.match(/files\/\S+\.pdf/)![0];
  synced(await syncRun(den!.deps)); synced(await syncRun(r.main));
  expect(readFileSync(join(r.vault(mara), second), "utf8")).toBe("%PDF-1.4\0\x01\x02 second scan");
  expect(findings(r.h.t, r.vault(mara))).toEqual(before);
}, SLOW);

test("[SY21][BK15] a file restores from a daily and from a full backup taken after a sync, with its real bytes", async () => {
  const r = await backupRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  put(vaultPath(attic!.t.home, mara), "files/2026/12/scan-1a2b3c.pdf", "scan bytes\0");
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  const file = join(r.vault(mara), "files/2026/12/scan-1a2b3c.pdf");
  await copyNow(r.deps);
  for (const kind of ["daily", "full"]) {
    const copy = Number((await r.h.sql`select id from backup_copies where kind = ${kind} and archive = 'notes' order by id desc limit 1`)[0].id);
    expect(await filesIn(r.deps, copy)).toContain(file);
    rmSync(file);
    expect(String(await restoreFile(r.deps, copy, file))).toBe("Restored under its original name. This does not reopen a chat.");
    expect(readFileSync(file, "utf8")).toBe("scan bytes\0");
  }
}, SLOW);

test("[SY21][SY18] a file one person's shared copy saved on the main machine reaches an earlier shared copy there in the same round", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true), ivo = await r.person("Ivo Reed", "222", true);
  ok(await syncRun(r.main));
  put(join(r.vault(ivo), ZONE), "_files/plan.png", "plan bytes");
  ok(await syncRun(r.main));
  expect(readFileSync(join(r.vault(mara), ZONE, "_files/plan.png"), "utf8")).toBe("plan bytes");
}, SLOW);

test("[SY21][IH30][SY08] a repository of its own inside files/ is left there and reported, and the files beside it sync", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "2026/scan.pdf", "hidden scan");
  Bun.spawnSync(["git", "init", "-q", join(mine, "2026")], { env: { PATH: attic!.t.bin, HOME: attic!.t.fakeHome } });
  const run = await syncRun(attic!.deps);
  expect(run.copies.map((c) => [c.state, c.unsent])).toEqual([["ok", true]]);
  expect(await reported(r, "attic")).toEqual([".git syncFileName"]);
  ok(await syncRun(r.main));
  expect(readFileSync(join(r.vault(mara), "files/2026/scan.pdf"), "utf8")).toBe("hidden scan");
  rmSync(join(mine, "2026/.git"), { recursive: true });
  ok(await syncRun(attic!.deps));
  expect(await reported(r, "attic")).toEqual([]);
}, SLOW);

test("[SY21][SY17][SY08] a file a round could not write is reported by name, and the next round writes it with its bytes", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  put(r.vault(mara), "files/scan.pdf", "scan bytes");
  ok(await syncRun(r.main));
  const [attic] = await joined(r, "attic");
  // The folder takes no new file in one round.
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  mkdirSync(mine, { recursive: true }); chmodSync(mine, 0o555);
  expect((await syncRun(attic!.deps)).copies[0]).toMatchObject({ state: "ok", unsent: false, badFiles: [{ file: "scan.pdf", why: "unwritable" }] });
  expect(await reported(r, "attic")).toEqual(["scan.pdf syncFileUnwritable"]);
  expect(files(mine)).toEqual([]);
  chmodSync(mine, 0o755);
  ok(await syncRun(attic!.deps));
  expect(readFileSync(join(mine, "scan.pdf"), "utf8")).toBe("scan bytes");
}, SLOW);

test("[SY21][SY14] a send the main machine refuses once is tried again in the same round", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  // The attic's first push of the round is refused, as when another machine sent first.
  const flag = join(attic!.t.root, "refused-once");
  loggedGit(attic!.t, join(attic!.t.root, "git.log"), `case "$*" in "push "*"/annex refs/heads/main:"*) [ -e '${flag}' ] || { /usr/bin/touch '${flag}'; exit 1; };; esac`);
  put(vaultPath(attic!.t.home, mara), "files/scan.pdf", "scan bytes");
  ok(await syncRun(attic!.deps));
  expect(existsSync(flag)).toBe(true);
  ok(await syncRun(r.main));
  expect(readFileSync(join(r.vault(mara), "files/scan.pdf"), "utf8")).toBe("scan bytes");
}, SLOW);

test("[SY21][SY08] a file whose text looks like a git-annex pointer syncs as its own bytes, and every machine keeps syncing", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/base.pdf", "base");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  // An engine on the attic saves a file whose text names a key no machine holds.
  const text = `/annex/objects/SHA256-s9--${"ab".repeat(32)}\n`;
  put(vaultPath(attic!.t.home, mara), "files/odd.txt", text);
  ok(await syncRun(attic!.deps));
  put(r.vault(mara), "files/main-new.pdf", "saved on main after");
  ok(await syncRun(r.main)); ok(await syncRun(den!.deps)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) {
    const dir = join(vaultPath(home, mara), "files");
    expect(files(dir)).toEqual(["base.pdf", "main-new.pdf", "odd.txt"]);
    expect(readFileSync(join(dir, "odd.txt"), "utf8")).toBe(text);
  }
}, SLOW);

test("[SY21][SY14] a file written in place after the save and before the send is read again and sent as it is now, never as a name without bytes", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "base.pdf", "base");
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main)); ok(await syncRun(den!.deps));
  // Right when the attic fetches the main machine's files, after its save, a program writes notes.pdf in place.
  const arm = join(r.h.t.root, "arm");
  loggedGit(attic!.t, join(attic!.t.root, "git.log"), `case "$*" in "fetch --quiet --no-tags "*"/annex "*) [ -e '${arm}' ] && { /bin/rm '${arm}'; printf 'EDITED IN PLACE' 1<>'${join(mine, "notes.pdf")}'; };; esac`);
  put(mine, "notes.pdf", "notes first version");
  writeFileSync(arm, "");
  ok(await syncRun(attic!.deps));
  expect(existsSync(arm)).toBe(false);
  put(r.vault(mara), "files/main-new.pdf", "saved on main meanwhile");
  ok(await syncRun(r.main)); ok(await syncRun(den!.deps)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, den!.t.home]) {
    const dir = join(vaultPath(home, mara), "files");
    expect(files(dir)).toEqual(["base.pdf", "main-new.pdf", "notes.pdf"]);
    expect(readFileSync(join(dir, "notes.pdf"), "utf8")).toBe("EDITED IN PLACEsion");
  }
  // Every key the main machine's line has ever named is held there: no name went ahead of its bytes, even for a moment.
  const g = (...a: string[]) => Bun.spawnSync(["git", ...a], { env: { ...process.env, GIT_DIR: referenceGitDir(r.h.t.home, "vault", mara) } }).stdout.toString();
  const named = new Set(g("rev-list", "refs/heads/main").split("\n").filter(Boolean)
    .flatMap((c) => g("ls-tree", "-r", c).split("\n").filter(Boolean).map((l) => g("cat-file", "-p", l.split(/\s+/)[2]!).trim().split("/").at(-1)!)));
  expect(named.size).toBeGreaterThanOrEqual(3);
  expect(await lacking(r, attic!.t, mara, [...named])).toEqual([]);
}, SLOW);

test("[SY21][SY08] a file whose bytes the main machine lost is reported on a machine that lacks them, the rest syncs, and the machine that holds them sends them again", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/base.pdf", "base");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  put(vaultPath(attic!.t.home, mara), "files/lost.pdf", "lost bytes");
  ok(await syncRun(attic!.deps));
  // The main machine's reference loses them, as when its stored bytes went bad and were set aside.
  const ref = referenceGitDir(r.h.t.home, "vault", mara);
  const object = readdirSync(join(ref, "annex/objects"), { recursive: true, withFileTypes: true }).find((e) => e.isFile() && e.name === key("lost bytes"))!;
  chmodSync(object.parentPath, 0o755); rmSync(join(object.parentPath, object.name));
  put(vaultPath(den!.t.home, mara), "files/den.pdf", "from the den");
  ok(await syncRun(den!.deps));
  expect(await reported(r, "den")).toEqual(["lost.pdf syncFileMissing"]);
  expect(files(join(vaultPath(den!.t.home, mara), "files"))).toEqual(["base.pdf", "den.pdf"]);
  ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps)); ok(await syncRun(r.main));
  expect(await reported(r, "den")).toEqual([]);
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(["base.pdf", "den.pdf", "lost.pdf"]);
}, SLOW);

test("[SY21][SY16] the main machine's reference refuses a line that names a file whose bytes it does not hold", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  put(vaultPath(attic!.t.home, mara), "files/base.pdf", "base");
  ok(await syncRun(attic!.deps));
  const ref = referenceGitDir(r.h.t.home, "vault", mara);
  const env = { PATH: attic!.t.bin, HOME: attic!.t.fakeHome, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  // Started without blocking: the Board answering git runs in this same process.
  const git = async (dir: string, args: string[], stdin?: string) => {
    const p = Bun.spawn(["git", ...args], { cwd: dir, env, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { code, out: out.trim() };
  };
  const was = (await git(ref, ["rev-parse", "refs/heads/main"])).out;
  const scratch = join(attic!.t.root, "crafted.git");
  await git(attic!.t.root, ["init", "-q", "--bare", scratch]);
  const url = `http://127.0.0.1:${r.board.port}/git/vault/${mara}/annex`;
  const auth = ["-c", `http.extraHeader=${keyPairs(attic!.t.home)[0]![1]}`];
  expect((await git(scratch, [...auth, "fetch", "-q", url, "+refs/heads/main:refs/heads/main"])).code).toBe(0);
  const commit = async (tree: string, parent: string) => (await git(scratch, ["-c", "user.name=x", "-c", "user.email=x@x.invalid", "commit-tree", tree, "-p", parent, "-m", "x"])).out;
  const craft = async (text: string) => {
    const blob = (await git(scratch, ["hash-object", "-w", "--stdin"], text)).out;
    return commit((await git(scratch, ["mktree"], `100644 blob ${blob}\tx.pdf\n`)).out, was);
  };
  const unheld = await craft(`/annex/objects/${key("nobody holds these")}\n`);
  // The last: a tip naming only held bytes, over a commit that names bytes nobody holds.
  for (const line of [unheld, await craft("plain bytes in git\n"), await commit(`${was}^{tree}`, unheld)]) {
    expect((await git(scratch, [...auth, "push", "-q", url, `${line}:refs/heads/main`])).code).not.toBe(0);
    expect((await git(ref, ["rev-parse", "refs/heads/main"])).out).toBe(was);
  }
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
}, SLOW);

test("[SY21][SY06][IH30] a remade or removed folder removes nothing anywhere: it takes every file again from the reference", async () => {
  const { cloneCopy, copiesOf } = await import("./copies.ts");
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/a.pdf", "a bytes"); put(r.vault(mara), "files/2026/b.pdf", "b bytes");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  // The attic's vault folder is lost and the Hub's repair clones it again, with no files/.
  const v = vaultPath(attic!.t.home, mara);
  chmodSync(join(v, "files"), 0o755); Bun.spawnSync(["chmod", "-R", "u+w", v]); rmSync(v, { recursive: true, force: true });
  const c = (await copiesOf(attic!.t.home, r.h.sql)).find((x) => x.id === `vault:${mara}`)!;
  expect(await cloneCopy(attic!.t.home, attic!.t.programs, c, keyPairs(attic!.t.home), AbortSignal.timeout(120_000))).toBe(null);
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main)); ok(await syncRun(den!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(["2026/b.pdf", "a.pdf"]);
  // The den's whole files folder is removed: made again, it takes every file again too.
  Bun.spawnSync(["chmod", "-R", "u+w", join(vaultPath(den!.t.home, mara), "files")]); rmSync(join(vaultPath(den!.t.home, mara), "files"), { recursive: true });
  ok(await syncRun(den!.deps)); ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(["2026/b.pdf", "a.pdf"]);
  // Made again where the disk hands out the old folder's inode (ext4): the record names that inode, of an older folder.
  const denFiles = join(vaultPath(den!.t.home, mara), "files");
  Bun.spawnSync(["chmod", "-R", "u+w", denFiles]); rmSync(denFiles, { recursive: true }); mkdirSync(denFiles);
  const record = join(copyGitDir(den!.t.home, { kind: "vault", person: mara } as Parameters<typeof copyGitDir>[1]), "imprnt-folder.json");
  const was = JSON.parse(readFileSync(record, "utf8")), now = statSync(denFiles);
  was.folder = was.folder.split(":").length > 2 ? `${now.dev}:${now.ino}:${now.birthtimeMs - 60_000}` : `${now.dev}:${now.ino}`;
  writeFileSync(record, JSON.stringify(was));
  ok(await syncRun(den!.deps)); ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(["2026/b.pdf", "a.pdf"]);
  // A file removed from the folder the sync left is a removal.
  rmSync(join(vaultPath(den!.t.home, mara), "files/a.pdf"));
  ok(await syncRun(den!.deps)); ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(["2026/b.pdf"]);
}, SLOW);

test("[SY21][BK15] the main machine's references of the files are in the daily and the full backup, and a restored one fills a remade folder", async () => {
  const r = await backupRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "scan.pdf", "first version");
  ok(await syncRun(attic!.deps));
  rmSync(join(mine, "scan.pdf")); put(mine, "scan.pdf", "second version");
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  await copyNow(r.deps);
  const ref = referenceGitDir(r.h.t.home, "vault", mara), name = `sync/annex/reference-vault-${mara}.git`;
  const daily = restoreInto(r.deps, r.dest, "notes", snapshotsAt(r.deps, r.dest, "notes", r.h.t.machine).at(-1)!.id, r.h.t.root);
  const full = join(r.h.t.root, "full-restored");
  mkdirSync(full);
  const sealed = join(r.dest, "imprnt-hub-backup", "full", r.h.t.machine, "notes");
  const password = readRecovery(r.h.t.home)!.match(/^notes key: (\S+)$/m)![1]!;
  expect((await openSealedFile(password, join(sealed, readdirSync(sealed).sort().at(-1)!), ["-x", "-f", "-", "-C", full])).codes).toEqual([0, 0]);
  for (const root of [daily, full]) {
    const held = filesUnder(root).filter((f) => f.includes(`${name}/annex/objects/`)).map((f) => f.split("/").at(-1));
    expect(held.sort()).toEqual([key("first version"), key("second version")].sort());
    // The reference comes back from this copy, and the attic's folder, made again, takes its files from it.
    const at = join(root, filesUnder(root).find((f) => f.endsWith(`${name}/HEAD`))!.slice(0, -"/HEAD".length));
    Bun.spawnSync(["chmod", "-R", "u+w", ref]); rmSync(ref, { recursive: true, force: true });
    cpSync(at, ref, { recursive: true });
    Bun.spawnSync(["chmod", "-R", "u+w", mine]); rmSync(mine, { recursive: true, force: true });
    ok(await syncRun(attic!.deps));
    expect(readFileSync(join(mine, "scan.pdf"), "utf8")).toBe("second version");
    expect(await lacking(r, attic!.t, mara, [key("first version"), key("second version")])).toEqual([]);
  }
}, SLOW);

test("[SY21][DC26] a file that arrives is read-only and its own copy: a program cannot change it by mistake, and a change made on purpose is a new version that leaves the old one in the reference", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  const v = vaultPath(attic!.t.home, mara);
  const scan = join(r.h.t.root, "lease.pdf"), note = join(r.h.t.root, "lease.md");
  writeFileSync(scan, "%PDF-1.4\0 the lease");
  writeFileSync(note, "---\ntype: note\ntags: [doc]\nsummary: The lease\n---\n# Lease\n\nThe lease of [[people/mara-lind]].\n");
  ok(await syncRun(attic!.deps));
  const saved = core(attic!.t, "save", "--vault", v, "--note", note, "--area", "life", "--source", scan, "--what", "pdf");
  const kept = saved.out.match(/files\/\S+\.pdf/)![0];
  expect(mode(join(v, kept))).toBe("444");
  const synced = (run: Awaited<ReturnType<typeof syncRun>>) => expect(states(run)).toEqual(run.copies.map(() => "ok"));
  synced(await syncRun(attic!.deps)); synced(await syncRun(r.main)); synced(await syncRun(den!.deps));
  const onDen = join(vaultPath(den!.t.home, mara), kept), onMain = join(r.vault(mara), kept);
  for (const p of [onDen, onMain]) { expect(mode(p)).toBe("444"); expect(statSync(p).nlink).toBe(1); }
  expect(() => openSync(onDen, "r+")).toThrow();
  synced(await syncRun(den!.deps)); synced(await syncRun(r.main));
  expect(readFileSync(onMain, "utf8")).toBe("%PDF-1.4\0 the lease");
  // Made writable and changed on purpose: the change travels, and the reference keeps the original.
  chmodSync(onDen, 0o644);
  const fd = openSync(onDen, "r+"); writeSync(fd, "CHANGED", 0); closeSync(fd);
  synced(await syncRun(den!.deps)); synced(await syncRun(r.main));
  expect(readFileSync(onMain, "utf8")).toBe("CHANGED4\0 the lease");
  expect(await lacking(r, den!.t, mara, [key("%PDF-1.4\0 the lease"), key("CHANGED4\0 the lease")])).toEqual([]);
}, SLOW);

test("[SY21][SY04] a file changed on one machine and replaced by a folder of the same name on another keeps both", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const main = join(r.vault(mara), "files"), mine = join(vaultPath(attic!.t.home, mara), "files");
  put(main, "tax", "tax v1");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  rmSync(join(main, "tax")); put(main, "tax", "tax v2 changed on main");
  rmSync(join(mine, "tax")); put(mine, "tax/receipt.pdf", "receipt");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  const variant = `tax.variant-${key("tax v2 changed on main").slice(-64, -56)}`;
  for (const dir of [main, mine]) {
    expect(files(dir)).toEqual([variant, "tax/receipt.pdf"]);
    expect(readFileSync(join(dir, variant), "utf8")).toBe("tax v2 changed on main");
  }
}, SLOW);

test("[SZ12][SY21][X42] a shared file taken back never comes back into a shared folder from its key", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true), ivo = await r.person("Ivo Reed", "222", true);
  ok(await syncRun(r.main));
  const [attic] = await joined(r, "attic");
  put(join(r.vault(mara), ZONE), "_files/shared.png", "secret shared bytes");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  mkdirSync(join(r.vault(mara), "files"), { recursive: true });
  renameSync(join(r.vault(mara), ZONE, "_files/shared.png"), join(r.vault(mara), "files/shared.png"));
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  // An engine of Ivo's on the attic writes the taken-back file's key as a pointer into his shared files.
  const text = `/annex/objects/${key("secret shared bytes")}\n`;
  put(join(vaultPath(attic!.t.home, ivo), ZONE), "_files/back.png", text);
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  for (const home of [r.h.t.home, attic!.t.home]) for (const p of [mara, ivo]) {
    expect(files(join(vaultPath(home, p), ZONE, "_files"))).toEqual(["back.png"]);
    expect(readFileSync(join(vaultPath(home, p), ZONE, "_files/back.png"), "utf8")).toBe(text);
  }
}, SLOW);

test("[SY21][IH30] a file inside a folder named .git stays on its machine, reported, and that machine cannot be retired while it is there", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "unzipped/.git/report.pdf", "only here");
  put(mine, "seen.pdf", "seen");
  const run = await syncRun(attic!.deps);
  expect(run.copies.map((c) => [c.state, c.unsent])).toEqual([["ok", true]]);
  expect(await reported(r, "attic")).toEqual([".git syncFileName"]);
  ok(await syncRun(r.main));
  expect(files(join(r.vault(mara), "files"))).toEqual(["seen.pdf"]);
  const retiring = retire({ home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock,
    vaultCopies: syncedCopies(r.h.t.home, r.h.t.programs, r.h.t.clock, r.h.sql), goneAfterDays: 7 }, "attic", "retired", r.h.t.clock.now());
  for (let i = 0; i < 200 && !(await r.h.sql`select 1 from sync_requests where machine = 'attic' and done_at is null`).length; i++) await Bun.sleep(10);
  await syncTick(attic!.deps, { lastFull: null }); r.h.t.clock.advance(1000);
  expect(await retiring).toMatchObject({ ok: false });
}, SLOW);

test("[SY21][SY18] an attributes file in the shared files is a file like any other and never stops the copy", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true), ivo = await r.person("Ivo Reed", "222", true);
  ok(await syncRun(r.main));
  const [attic] = await joined(r, "attic");
  put(join(r.vault(mara), ZONE), "_files/plan.png", "plan bytes");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  put(join(vaultPath(attic!.t.home, mara), ZONE), "_files/.gitattributes", "* working-tree-encoding=UTF-16\n");
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  put(join(r.vault(ivo), ZONE), "_files/ivo.png", "ivo bytes");
  rmSync(join(r.vault(mara), ZONE, "_files/plan.png"));
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home]) for (const p of [mara, ivo]) {
    expect(files(join(vaultPath(home, p), ZONE, "_files"))).toEqual([".gitattributes", "ivo.png"]);
    expect(readFileSync(join(vaultPath(home, p), ZONE, "_files/ivo.png"), "utf8")).toBe("ivo bytes");
  }
}, SLOW);

// ---- Round 5: the names in a line, versions the reference lost, files the sync cannot look at, the folder's identity.

const badOf = (run: Awaited<ReturnType<typeof syncRun>>) => run.copies.flatMap((c) => (c.badFiles ?? []).map((b) => `${b.file} ${b.why}`)).sort();
const states2 = (run: Awaited<ReturnType<typeof syncRun>>) => run.copies.map((c) => [c.state, c.unsent]);
const gitIn = (gitDir: string, args: string[], stdin?: string) => {
  const p = Bun.spawnSync(["git", ...args], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_DIR: gitDir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, out: p.stdout.toString().trim() };
};
/** The files the main machine's reference of a person's vault names in its line, and the key each names. */
function referenceNames(r: Rig, person: number): Map<string, string> {
  const ref = referenceGitDir(r.h.t.home, "vault", person);
  const out = new Map<string, string>();
  for (const l of gitIn(ref, ["ls-tree", "-r", "-z", "refs/heads/main"]).out.split("\0").filter(Boolean)) {
    const m = l.match(/^100644 blob (\w+)\t([\s\S]+)$/)!;
    out.set(m[2]!, gitIn(ref, ["cat-file", "-p", m[1]!]).out.split("/").at(-1)!);
  }
  return out;
}
/** Removes a key's stored bytes from the main machine's reference, as when they went bad and were set aside. */
function loseAtReference(r: Rig, person: number, bytes: string): void {
  const ref = referenceGitDir(r.h.t.home, "vault", person);
  const object = readdirSync(join(ref, "annex/objects"), { recursive: true, withFileTypes: true }).find((e) => e.isFile() && e.name === key(bytes))!;
  chmodSync(object.parentPath, 0o755); rmSync(join(object.parentPath, object.name));
}

/**
 * A line made by hand from the main machine's reference line with `entries` (path to bytes, the path cut into folders at
 * each `/`, so a part may be `..` or `.git`), each file's bytes stored at the reference by the Board first. Pushed through
 * the Board with `from`'s key, or put straight into the reference with `seed`, as a reference written before its check.
 */
async function crafted(r: Rig, from: { t: { root: string; bin: string; fakeHome: string; home: Parameters<typeof keyPairs>[0] } }, person: number, entries: [string, string][], how: "push" | "seed" = "push") {
  const env = { PATH: from.t.bin, HOME: from.t.fakeHome, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const git = async (dir: string, args: string[], stdin?: string) => {
    const p = Bun.spawn(["git", ...args], { cwd: dir, env, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { code, out: out.trim() };
  };
  const base = `http://127.0.0.1:${r.board.port}/git/vault/${person}/annex`;
  const ref = referenceGitDir(r.h.t.home, "vault", person);
  const scratch = join(from.t.root, `crafted-${crypto.randomUUID()}.git`);
  await git(from.t.root, ["init", "-q", "--bare", scratch]);
  const auth = ["-c", `http.extraHeader=${keyPairs(from.t.home)[0]![1]}`];
  expect((await git(scratch, [...auth, "fetch", "-q", base, "+refs/heads/main:refs/heads/main"])).code).toBe(0);
  const was = (await git(scratch, ["rev-parse", "refs/heads/main"])).out;
  const all = new Map<string, string>();
  for (const l of (await git(scratch, ["ls-tree", "-r", "-z", was])).out.split("\0").filter(Boolean)) { const m = l.match(/^100644 blob (\w+)\t([\s\S]+)$/)!; all.set(m[2]!, m[1]!); }
  for (const [path, bytes] of entries) {
    expect((await fetch(`${base}/content?key=${key(bytes)}`, { method: "PUT", headers: authOf(from.t), body: bytes })).status).toBe(204);
    all.set(path, (await git(scratch, ["hash-object", "-w", "--stdin"], `/annex/objects/${key(bytes)}\n`)).out);
  }
  const build = async (list: [string[], string][]): Promise<string> => {
    const lines: string[] = [], dirs = new Map<string, [string[], string][]>();
    for (const [parts, blob] of list) {
      if (parts.length === 1) lines.push(`100644 blob ${blob}\t${parts[0]}`);
      else dirs.set(parts[0]!, [...(dirs.get(parts[0]!) ?? []), [parts.slice(1), blob]]);
    }
    for (const [name, sub] of dirs) lines.push(`040000 tree ${await build(sub)}\t${name}`);
    const t = await git(scratch, ["mktree", "--missing"], lines.join("\n") + "\n");
    expect(t.code).toBe(0);
    return t.out;
  };
  const tree = await build([...all].map(([p, b]) => [p.split("/"), b]));
  const commit = (await git(scratch, ["-c", "user.name=x", "-c", "user.email=x@x.invalid", "commit-tree", tree, "-p", was, "-m", "x"])).out;
  if (how === "push") return (await git(scratch, [...auth, "push", "-q", base, `${commit}:refs/heads/main`])).code;
  expect((await git(ref, ["fetch", "-q", scratch, `${commit}:refs/imprnt/seeded`])).code).toBe(0);
  expect((await git(ref, ["update-ref", "refs/heads/main", commit, was])).code).toBe(0);
  await git(ref, ["update-ref", "-d", "refs/imprnt/seeded"]);
  return 0;
}

test("[SY21][SY16] a name is refused unless every part of it is portable: no control character, backslash or colon, no trailing dot or space, not . or .., not .git in any form, no name Windows reserves, within length limits", async () => {
  const { refusedName } = await import("./files.ts");
  for (const p of ["/etc/x", "a//b", "./a", "a/./b", "../a", "a/../../b", "a/..", "", ".git", ".git/config", "a/.GIT/b", ".git./x", ".git ./x", "GIT~1/x", "git~1",
    ".g‌it/x", "x\\.git/y", "x\\y.pdf", ".git::$INDEX_ALLOCATION/x", "a:b.pdf", "a\u0001b.pdf", "a\nb.pdf", "a\u007fb", "tab\there", "notes.", "notes ", "...", "a../b",
    "CON", "con.txt", "a/LPT1.pdf", "nul", "Com9.tar.gz", "x".repeat(256), `${"d/".repeat(600)}x`])
    expect([p, refusedName(p)]).toEqual([p, true]);
  for (const p of ["a.pdf", "2026/12/scan-1a2b3c.pdf", ".gitattributes", ".gitignore", "git", "a.git", ".github/x", "..a", "Report.pdf", "café.pdf", "a b.pdf",
    "console.pdf", "com10.pdf", "lpt.pdf", "x".repeat(255), "scan.variant-1a2b3c4d.pdf"])
    expect([p, refusedName(p)]).toEqual([p, false]);
}, SLOW);

test("[SY21][SY16] the main machine's reference refuses a pushed line with a path outside the files folder, a .git in any spelling, a control character, or two names one disk cannot keep apart", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  put(vaultPath(attic!.t.home, mara), "files/base.pdf", "base");
  ok(await syncRun(attic!.deps));
  const ref = referenceGitDir(r.h.t.home, "vault", mara);
  const was = gitIn(ref, ["rev-parse", "refs/heads/main"]).out;
  for (const entries of [[["../planted.md", "planted"]], [[".git/config", "[core]\n"]], [["sub/.GIT/x", "x"]], [["x\\.git/y", "y"]],
    [[".git::$INDEX_ALLOCATION/thesis.pdf", "t"]], [["GIT~1/x", "x1"]], [[".git. /x", "x2"]], [["a\u0001b.pdf", "c"]],
    [["Report.pdf", "upper"], ["report.pdf", "lower"]], [["café.pdf", "nfc"], ["café.pdf", "nfd"]], [["tax", "file"], ["tax/receipt.pdf", "folder"]]] as [string, string][][]) {
    expect([entries[0]![0], await crafted(r, attic!, mara, entries)]).not.toEqual([entries[0]![0], 0]);
    expect(gitIn(ref, ["rev-parse", "refs/heads/main"]).out).toBe(was);
  }
  expect(await crafted(r, attic!, mara, [["fine.pdf", "fine"]])).toBe(0);
  ok(await syncRun(r.main));
  expect(files(join(r.vault(mara), "files"))).toEqual(["base.pdf", "fine.pdf"]);
}, SLOW);

test("[SY21][IH22][SY08] a line that names a path outside the files folder or inside a .git writes nothing there on any machine, each such file is reported and the others arrive", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111"), ivo = await r.person("Ivo Reed", "222");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/base.pdf", "base");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  const head = readFileSync(join(r.vault(mara), ".git/HEAD"), "utf8");
  // The reference holds such a line already, as one written before its check; then every machine syncs with it.
  const intoIvo = relative(join(r.vault(mara), "files"), join(r.vault(ivo), "injected.md"));
  await crafted(r, attic!, mara, [["../planted.md", "planted into the notes\n"], [intoIvo, "planted into Ivo's vault\n"],
    [".git/config", "[core]\n\tfsmonitor = /usr/bin/touch\n"], ["../.git/HEAD", "ref: refs/heads/evil\n"], ["good.pdf", "good bytes"]], "seed");
  for (const [m, deps] of [["main", r.main], ["den", den!.deps]] as const) {
    const run = await syncRun(deps);
    expect([m, states2(run)]).toEqual([m, run.copies.map(() => ["ok", false])]);
    expect(badOf(run)).toEqual(["../.git/HEAD name", `${intoIvo} name`, "../planted.md name", ".git/config name"].sort());
  }
  for (const home of [r.h.t.home, den!.t.home]) {
    expect(existsSync(join(vaultPath(home, mara), "planted.md"))).toBe(false);
    expect(existsSync(join(vaultPath(home, ivo), "injected.md"))).toBe(false);
    expect(existsSync(join(vaultPath(home, mara), "files/.git"))).toBe(false);
    expect(readFileSync(join(vaultPath(home, mara), "files/good.pdf"), "utf8")).toBe("good bytes");
  }
  expect(readFileSync(join(r.vault(mara), ".git/HEAD"), "utf8")).toBe(head);
  // Every copy goes on syncing.
  put(r.vault(mara), "files/after.pdf", "after");
  expect(states(await syncRun(r.main))).toEqual(["ok", "ok"]);
  expect(states(await syncRun(den!.deps))).toEqual(["ok", "ok"]);
  expect(files(join(vaultPath(den!.t.home, mara), "files"))).toEqual(["after.pdf", "base.pdf", "good.pdf"]);
}, SLOW);

test("[SY21][IH30][SY08] a file whose name git leaves out of a commit is never removed from its folder or counted as sent, and is reported by name", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "seen.pdf", "seen");
  put(mine, ".git::$INDEX_ALLOCATION/thesis.pdf", "the only copy of the thesis");
  expect(states2(await syncRun(attic!.deps))).toEqual([["ok", true]]);
  expect(files(mine)).toEqual([".git::$INDEX_ALLOCATION/thesis.pdf", "seen.pdf"]);
  // A git whose rules leave out a name this Hub's check lets through, as another version or setting of git may.
  loggedGit(attic!.t, join(attic!.t.root, "git.log"), `case "$*" in *update-index*) /usr/bin/tr '\\0' '\\n' | /usr/bin/grep -v 'dropped.pdf' | /usr/bin/tr '\\n' '\\0' | '${Bun.which("git")}' "$@"; exit $?;; esac`);
  put(mine, "dropped.pdf", "dropped by git");
  put(mine, "beside.pdf", "beside");
  const run = await syncRun(attic!.deps);
  expect(states2(run)).toEqual([["ok", true]]);
  expect(badOf(run)).toEqual([".git::$INDEX_ALLOCATION name", "dropped.pdf name"]);
  expect(files(mine)).toEqual([".git::$INDEX_ALLOCATION/thesis.pdf", "beside.pdf", "dropped.pdf", "seen.pdf"]);
  expect(states2(await syncRun(attic!.deps))).toEqual([["ok", true]]);
  expect(readFileSync(join(mine, "dropped.pdf"), "utf8")).toBe("dropped by git");
  ok(await syncRun(r.main));
  expect(files(join(r.vault(mara), "files"))).toEqual(["beside.pdf", "seen.pdf"]);
  expect(await lacking(r, attic!.t, mara, [key("dropped by git")])).toEqual([key("dropped by git")]);
}, SLOW);

test("[SY21][SY08] when the reference lost the newest version, a machine holding an older one never saves it back over the line, and the newest comes back from the machine that has it", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/doc.pdf", "doc v0");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  const atticFiles = join(vaultPath(attic!.t.home, mara), "files");
  rmSync(join(atticFiles, "doc.pdf")); put(atticFiles, "doc.pdf", "doc v1 newest");
  ok(await syncRun(attic!.deps));
  loseAtReference(r, mara, "doc v1 newest");
  const first = await syncRun(den!.deps);
  expect(badOf(first)).toEqual(["doc.pdf missing"]);
  ok(await syncRun(den!.deps));
  expect(referenceNames(r, mara).get("doc.pdf")).toBe(key("doc v1 newest"));
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main)); ok(await syncRun(den!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) {
    expect(files(join(vaultPath(home, mara), "files"))).toEqual(["doc.pdf"]);
    expect(readFileSync(join(vaultPath(home, mara), "files/doc.pdf"), "utf8")).toBe("doc v1 newest");
  }
  expect(await lacking(r, attic!.t, mara, [key("doc v0"), key("doc v1 newest")])).toEqual([]);
}, SLOW);

test("[SY21][SY04] a line that would write over a version the reference does not hold keeps that version beside it, and sends it", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/doc.pdf", "doc v0");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  const atticFiles = join(vaultPath(attic!.t.home, mara), "files");
  rmSync(join(atticFiles, "doc.pdf")); put(atticFiles, "doc.pdf", "doc v1 newest");
  ok(await syncRun(attic!.deps));
  loseAtReference(r, mara, "doc v1 newest");
  // Another machine's line puts the older version back over the newest one.
  expect(await crafted(r, den!, mara, [["doc.pdf", "doc v0"]])).toBe(0);
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  const variant = `doc.variant-${key("doc v1 newest").slice(-64, -56)}.pdf`;
  for (const home of [r.h.t.home, attic!.t.home]) {
    const dir = join(vaultPath(home, mara), "files");
    expect(files(dir)).toEqual(["doc.pdf", variant]);
    expect(readFileSync(join(dir, variant), "utf8")).toBe("doc v1 newest");
  }
  expect(await lacking(r, attic!.t, mara, [key("doc v1 newest")])).toEqual([]);
}, SLOW);

test("[SY21][SY08] a changed file this machine cannot read is never a removal: the line keeps its last version, and the new one travels once it can be read", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  const mine = join(vaultPath(attic!.t.home, mara), "files");
  put(mine, "u.pdf", "u version one");
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main)); ok(await syncRun(den!.deps));
  rmSync(join(mine, "u.pdf")); put(mine, "u.pdf", "u version two"); chmodSync(join(mine, "u.pdf"), 0o000);
  const run = await syncRun(attic!.deps);
  expect(states2(run)).toEqual([["ok", true]]);
  expect(badOf(run)).toEqual(["u.pdf unreadable"]);
  ok(await syncRun(r.main)); ok(await syncRun(den!.deps));
  for (const home of [r.h.t.home, den!.t.home]) expect(readFileSync(join(vaultPath(home, mara), "files/u.pdf"), "utf8")).toBe("u version one");
  chmodSync(join(mine, "u.pdf"), 0o644);
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  expect(readFileSync(join(r.vault(mara), "files/u.pdf"), "utf8")).toBe("u version two");
}, SLOW);

test("[SY21][SY08] a link where a file arrives, or a folder this machine cannot read, fails only those files, by name, and the others sync", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/base.pdf", "base");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  put(r.vault(mara), "files/s.pdf", "s bytes"); put(r.vault(mara), "files/t.pdf", "t bytes");
  ok(await syncRun(r.main));
  const denFiles = join(vaultPath(den!.t.home, mara), "files");
  symlinkSync(join(den!.t.root, "elsewhere.pdf"), join(denFiles, "s.pdf"));
  const linked = await syncRun(den!.deps);
  expect(states2(linked)).toEqual([["ok", false]]);
  expect(badOf(linked)).toEqual(["s.pdf link"]);
  expect(readFileSync(join(denFiles, "t.pdf"), "utf8")).toBe("t bytes");
  expect(existsSync(join(den!.t.root, "elsewhere.pdf"))).toBe(false);
  rmSync(join(denFiles, "s.pdf"));
  ok(await syncRun(den!.deps));
  expect(readFileSync(join(denFiles, "s.pdf"), "utf8")).toBe("s bytes");
  const atticFiles = join(vaultPath(attic!.t.home, mara), "files");
  put(atticFiles, "locked/inner.pdf", "inner");
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  chmodSync(join(atticFiles, "locked"), 0o000);
  put(atticFiles, "fresh.pdf", "a new file beside a locked folder");
  try {
    const locked = await syncRun(attic!.deps);
    expect(states2(locked)).toEqual([["ok", true]]);
    expect(badOf(locked)).toEqual(["locked unreadable"]);
    ok(await syncRun(r.main));
    expect(files(join(r.vault(mara), "files"))).toEqual(["base.pdf", "fresh.pdf", "locked/inner.pdf", "s.pdf", "t.pdf"]);
  } finally { chmodSync(join(atticFiles, "locked"), 0o755); }
  ok(await syncRun(attic!.deps));
}, SLOW);

test("[SY21][SY08] a name that differs only in case from one the line holds is refused and reported, and neither file is ever removed", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/base.pdf", "base");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  put(vaultPath(attic!.t.home, mara), "files/Report.pdf", "upper report");
  const denFiles = join(vaultPath(den!.t.home, mara), "files");
  put(denFiles, "report.pdf", "lower report");
  ok(await syncRun(attic!.deps));
  for (let i = 0; i < 2; i++) {
    const run = await syncRun(den!.deps);
    expect(states2(run)).toEqual([["ok", true]]);
    expect(badOf(run)).toEqual(["report.pdf name"]);
  }
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  expect(readFileSync(join(denFiles, "report.pdf"), "utf8")).toBe("lower report");
  for (const home of [r.h.t.home, attic!.t.home]) {
    expect(files(join(vaultPath(home, mara), "files"))).toEqual(["Report.pdf", "base.pdf"]);
    expect(readFileSync(join(vaultPath(home, mara), "files/Report.pdf"), "utf8")).toBe("upper report");
  }
  expect([...referenceNames(r, mara).keys()].sort()).toEqual(["Report.pdf", "base.pdf"]);
  // Renamed, it syncs.
  renameSync(join(denFiles, "report.pdf"), join(denFiles, "report-2.pdf"));
  ok(await syncRun(den!.deps)); ok(await syncRun(r.main));
  expect(readFileSync(join(r.vault(mara), "files/report-2.pdf"), "utf8")).toBe("lower report");
  // A rename that changes only the case of a name travels in one round, with nothing reported.
  const atticFiles = join(vaultPath(attic!.t.home, mara), "files");
  renameSync(join(atticFiles, "Report.pdf"), join(atticFiles, "REPORT.pdf"));
  const renamed = await syncRun(attic!.deps);
  ok(renamed);
  expect(badOf(renamed)).toEqual([]);
  ok(await syncRun(r.main));
  expect(files(join(r.vault(mara), "files"))).toEqual(["REPORT.pdf", "base.pdf", "report-2.pdf"]);
}, SLOW);

test("[SY21][SY06] a folder remade where the disk hands out the old inode and no birth time removes nothing, and a changed device number undoes no removal", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  put(r.vault(mara), "files/a.pdf", "a bytes"); put(r.vault(mara), "files/2026/b.pdf", "b bytes");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps)); ok(await syncRun(den!.deps));
  const denFiles = join(vaultPath(den!.t.home, mara), "files");
  const record = join(copyGitDir(den!.t.home, { kind: "vault", person: mara } as Parameters<typeof copyGitDir>[1]), "imprnt-folder.json");
  Bun.spawnSync(["chmod", "-R", "u+w", denFiles]); rmSync(denFiles, { recursive: true }); mkdirSync(denFiles);
  // The record names the remade folder exactly as the old one: its device, inode and birth time, every field it keeps.
  const was = JSON.parse(readFileSync(record, "utf8")), now = statSync(denFiles);
  for (const [k, v] of Object.entries(was)) if (typeof v === "string" && /^\d+:\d+:/.test(v)) was[k] = `${now.dev}:${now.ino}:${now.birthtimeMs}`;
  if ("ino" in was) was.ino = now.ino;
  writeFileSync(record, JSON.stringify(was));
  ok(await syncRun(den!.deps)); ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(["2026/b.pdf", "a.pdf"]);
  // The disk comes back under another device number: the folder is the same one, and a removal still travels.
  const again = JSON.parse(readFileSync(record, "utf8"));
  for (const [k, v] of Object.entries(again)) if (typeof v === "string" && /^\d+:\d+:/.test(v)) again[k] = v.replace(/^\d+:/, "99:");
  if ("dev" in again) again.dev = 99;
  writeFileSync(record, JSON.stringify(again));
  rmSync(join(denFiles, "a.pdf"));
  ok(await syncRun(den!.deps)); ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  for (const home of [r.h.t.home, attic!.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(["2026/b.pdf"]);
}, SLOW);

test("[SY21][SY06] a folder whose identity cannot be proven, with no stamp and no birth time, counts as remade", async () => {
  const { sameFolder } = await import("./files.ts");
  const record = { folder: "5:77:0", ino: 77, stamp: null };
  expect(sameFolder(record, { dev: 5, ino: 77, birthtimeMs: 0 }, null)).toBe(false);
  expect(sameFolder({ ...record, folder: "5:77:1700" }, { dev: 5, ino: 77, birthtimeMs: 1700 }, null)).toBe(true);
  expect(sameFolder({ ...record, stamp: "s1" }, { dev: 9, ino: 77, birthtimeMs: 0 }, "s1")).toBe(true);
  expect(sameFolder({ ...record, stamp: "s1" }, { dev: 5, ino: 78, birthtimeMs: 1700 }, "s1")).toBe(false);
  expect(sameFolder({ ...record, stamp: "s1" }, { dev: 5, ino: 77, birthtimeMs: 1700 }, null)).toBe(false);
  expect(sameFolder({ ...record, stamp: "s1" }, { dev: 5, ino: 77, birthtimeMs: 1700 }, "s2")).toBe(false);
  expect(sameFolder(null, { dev: 5, ino: 77, birthtimeMs: 1700 }, null)).toBe(false);
}, SLOW);

test("[SY21][SY04] a file a person changes while the sync is about to write a new version over it is kept as a version of its own", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  put(r.vault(mara), "files/note.pdf", "note v1");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  const main = join(r.vault(mara), "files"), mine = join(vaultPath(attic!.t.home, mara), "files");
  rmSync(join(main, "note.pdf")); put(main, "note.pdf", "note v2 from main");
  ok(await syncRun(r.main));
  // Right after the attic's save, while its round fetches, the person edits the file the line is about to replace.
  const arm = join(r.h.t.root, "arm");
  loggedGit(attic!.t, join(attic!.t.root, "git.log"), `case "$*" in "fetch --quiet --no-tags "*"/annex "*) [ -e '${arm}' ] && { /bin/rm '${arm}'; /bin/chmod u+w '${join(mine, "note.pdf")}'; printf 'edited by the person on the attic' > '${join(mine, "note.pdf")}'; };; esac`);
  writeFileSync(arm, "");
  ok(await syncRun(attic!.deps));
  expect(existsSync(arm)).toBe(false);
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main));
  for (const dir of [main, mine]) expect(files(dir).map((f) => readFileSync(join(dir, f), "utf8")).sort()).toEqual(["edited by the person on the attic", "note v2 from main"]);
}, SLOW);

test("[SY21][SY17] temporary files are never in a files folder, and those a stopped round left are cleaned at the start of the next", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  put(r.vault(mara), "files/a.pdf", "a bytes");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  const gone = Bun.spawn(["/usr/bin/true"]); await gone.exited;
  const tmp = join(attic!.t.home.root, "sync/annex/tmp");
  mkdirSync(tmp, { recursive: true });
  for (const name of [`${gone.pid}-arriving-left`, `${process.pid}-arriving-live`]) writeFileSync(join(tmp, name), "x");
  mkdirSync(join(tmp, `${gone.pid}-commit-left`)); writeFileSync(join(tmp, `${gone.pid}-commit-left`, "index"), "x");
  put(r.vault(mara), "files/b.pdf", "b bytes");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  expect(readdirSync(tmp).sort()).toEqual([`${process.pid}-arriving-live`]);
  expect(files(join(vaultPath(attic!.t.home, mara), "files"))).toEqual(["a.pdf", "b.pdf"]);
}, SLOW);

// ---- Round 6: a folder listed but not looked into, and variant names that always fit.

test("[SY21][SY08][IH30] a folder this machine can list but not look into removes nothing anywhere: each file is reported by name, the copy is unsent, and the machine cannot be retired", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic, den] = await joined(r, "attic", "den");
  const mine = join(vaultPath(attic!.t.home, mara), "files"), all = ["sub/a.pdf", "sub/b.pdf", "top.pdf"];
  put(mine, "sub/a.pdf", "a bytes"); put(mine, "sub/b.pdf", "b bytes"); put(mine, "top.pdf", "top bytes");
  ok(await syncRun(attic!.deps)); ok(await syncRun(r.main)); ok(await syncRun(den!.deps));
  const kept = async () => {
    ok(await syncRun(r.main)); ok(await syncRun(den!.deps));
    for (const home of [r.h.t.home, den!.t.home]) expect(files(join(vaultPath(home, mara), "files"))).toEqual(all);
    expect([...referenceNames(r, mara).keys()].sort()).toEqual(all);
  };
  try {
    // Listed (read) but not searched (no x): what `chmod -R 644` leaves on a folder.
    chmodSync(join(mine, "sub"), 0o644);
    const sub = await syncRun(attic!.deps);
    expect(states2(sub)).toEqual([["ok", true]]);
    expect(badOf(sub)).toEqual(["sub/a.pdf unreadable", "sub/b.pdf unreadable"]);
    await kept();
    chmodSync(join(mine, "sub"), 0o755); chmodSync(mine, 0o644);
    const top = await syncRun(attic!.deps);
    expect(states2(top)).toEqual([["ok", true]]);
    expect(badOf(top)).toEqual(["sub unreadable", "top.pdf unreadable"]);
    await kept();
    const retiring = retire({ home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock,
      vaultCopies: syncedCopies(r.h.t.home, r.h.t.programs, r.h.t.clock, r.h.sql), goneAfterDays: 7 }, "attic", "retired", r.h.t.clock.now());
    for (let i = 0; i < 200 && !(await r.h.sql`select 1 from sync_requests where machine = 'attic' and done_at is null`).length; i++) await Bun.sleep(10);
    await syncTick(attic!.deps, { lastFull: null }); r.h.t.clock.advance(1000);
    expect(await retiring).toMatchObject({ ok: false });
  } finally { chmodSync(mine, 0o755); chmodSync(join(mine, "sub"), 0o755); }
}, SLOW);

test("[SY21][SY04] a file two machines changed whose name part is 250 bytes keeps both versions, under variant names that fit, on every machine", async () => {
  const r = await syncRig(), mara = await r.person("Mara Lind", "111");
  const [attic] = await joined(r, "attic");
  // 246 bytes of stem: cut to fit, a byte cut would land inside a two-byte letter.
  const name = `x${"я".repeat(122)}y.pdf`;
  expect(Buffer.byteLength(name)).toBe(250);
  const main = join(r.vault(mara), "files"), mine = join(vaultPath(attic!.t.home, mara), "files");
  put(main, name, "v0");
  ok(await syncRun(r.main)); ok(await syncRun(attic!.deps));
  rmSync(join(main, name)); put(main, name, "changed on the main machine");
  rmSync(join(mine, name)); put(mine, name, "changed on the attic");
  ok(await syncRun(r.main));
  const joinedRun = await syncRun(attic!.deps);
  ok(joinedRun);
  expect(badOf(joinedRun)).toEqual([]);
  ok(await syncRun(r.main));
  for (const dir of [main, mine]) {
    const names = files(dir);
    expect(names.length).toBe(2);
    for (const n of names) {
      expect(Buffer.byteLength(n)).toBeLessThanOrEqual(255);
      expect(n).toMatch(/^xя+\.variant-[0-9a-f]{8}\.pdf$/);
    }
    expect(names.map((n) => readFileSync(join(dir, n), "utf8")).sort()).toEqual(["changed on the attic", "changed on the main machine"]);
  }
}, SLOW);

test("[SY21][SY04] a variant name stays within the names the sync carries: a long extension, a deep path and a folder with no room left", async () => {
  const { joinTrees, refusedName } = await import("./files.ts");
  const deep = Array.from({ length: 4 }, (_, i) => `${i}`.repeat(250)).join("/");
  const cases = [`a.${"e".repeat(250)}`, `${deep}/a.pdf`, `${deep}/${"f".repeat(17)}/a`, `${"я".repeat(125)}.md`];
  for (const p of cases) {
    expect(refusedName(p)).toBe(false);
    const k = (s: string) => `SHA256-s1--${createHash("sha256").update(p + s).digest("hex")}`;
    const out = joinTrees(new Map([[p, k("base")]]), new Map([[p, k("ours")]]), new Map([[p, k("theirs")]]));
    expect([...out.values()].sort()).toEqual([k("ours"), k("theirs")].sort());
    for (const n of out.keys()) expect(refusedName(n)).toBe(false);
  }
  // A name that fits keeps its whole stem and extension.
  const fits = joinTrees(new Map([["2026/plan.pdf", "SHA256-s1--" + "0".repeat(64)]]), new Map([["2026/plan.pdf", "SHA256-s1--" + "1".repeat(64)]]), new Map([["2026/plan.pdf", "SHA256-s1--" + "2".repeat(64)]]));
  expect([...fits.keys()].sort()).toEqual(["2026/plan.variant-11111111.pdf", "2026/plan.variant-22222222.pdf"]);
}, SLOW);

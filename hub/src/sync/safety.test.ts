import { afterEach, expect, test } from "bun:test";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { keyOf } from "../machines/joined.ts";
import { warnings } from "../store/store.ts";
import { doneAll, onDone } from "../test-home.ts";
import { syncedCopies, vaultPath } from "./copies.ts";
import { said, syncRun } from "./run.ts";
import { answersHeld } from "./serve.ts";
import { testBoard } from "../board/test-board.ts";
import { clashed, commit, loggedGit, put, read, recordingAnnex, sh, syncRig, type Added, type Rig } from "./test-sync.ts";

afterEach(doneAll);

const SLOW = 120_000;

async function withAttic(names: string[]): Promise<{ r: Rig; ids: number[]; attic: Added }> {
  const r = await syncRig();
  const ids: number[] = [];
  for (const [i, n] of names.entries()) ids.push(await r.person(n, String(111 * (i + 1))));
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  return { r, ids, attic };
}

test("[SY07] a copy reached through a link, one whose git folder is elsewhere, and one whose work tree is set elsewhere are never gone into", async () => {
  const { r, ids: [mara, sam, lee], attic } = await withAttic(["Mara Lind", "Sam Okafor", "Lee Brandt"]);
  // Mara's place is a link to her copy moved elsewhere.
  const linked = vaultPath(attic.t.home, mara!);
  const moved = join(attic.t.root, "moved-vault");
  renameSync(linked, moved);
  symlinkSync(moved, linked);
  put(moved, "wiki/life/diary.md", "# Diary\n");
  // Sam's git folder is elsewhere, named by a file.
  const pointed = vaultPath(attic.t.home, sam!);
  const gitDir = join(attic.t.root, "sam-git");
  renameSync(join(pointed, ".git"), gitDir);
  writeFileSync(join(pointed, ".git"), `gitdir: ${gitDir}\n`);
  put(pointed, "wiki/life/boat.md", "# Boat\n");
  const samHead = sh(pointed, "rev-parse", "HEAD");
  // Lee's work tree is set to another folder.
  const worked = vaultPath(attic.t.home, lee!);
  const other = join(attic.t.root, "other-tree");
  mkdirSync(other);
  writeFileSync(join(other, "keep.txt"), "mine\n");
  sh(worked, "config", "core.worktree", other);
  const leeHead = sh(worked, "rev-parse", "HEAD");
  for (const p of [mara!, sam!, lee!]) commit(r.vault(p), "wiki/life/car.md", "# Car\n");
  const run = await syncRun(attic.deps);
  expect(run.copies.map((c) => [c.state, c.reason?.key])).toEqual([["failed", "syncReasonOther"], ["failed", "syncReasonOther"], ["failed", "syncReasonProgram"]]);
  expect(sh(moved, "status", "--porcelain", "-uall")).toBe("?? wiki/life/diary.md\n");
  expect(read(moved, "wiki/life/car.md")).toBeNull();
  expect(sh(pointed, "rev-parse", "HEAD")).toBe(samHead);
  expect(read(pointed, "wiki/life/car.md")).toBeNull();
  expect(sh(worked, "rev-parse", "HEAD")).toBe(leeHead);
  expect(readdirSync(other)).toEqual(["keep.txt"]);
  for (const p of [mara!, sam!, lee!]) expect(sh(r.vault(p), "log", "--format=%s")).not.toContain("Saved");
}, SLOW);

test("[SY07] a copy whose storage is borrowed from elsewhere or reached through a link inside its git folder is never gone into", async () => {
  const { r, ids: [mara, sam, lee], attic } = await withAttic(["Mara Lind", "Sam Okafor", "Lee Brandt"]);
  const outside = join(attic.t.root, "outside.git");
  sh(attic.t.root, "init", "-q", "--bare", outside);
  // Mara's copy borrows objects from another repository.
  const borrowing = vaultPath(attic.t.home, mara!);
  writeFileSync(join(borrowing, ".git", "objects", "info", "alternates"), join(outside, "objects") + "\n");
  // Sam's copy names another repository as its common folder.
  const common = vaultPath(attic.t.home, sam!);
  writeFileSync(join(common, ".git", "commondir"), outside + "\n");
  // Lee's copy keeps its lines of changes behind a link.
  const linked = vaultPath(attic.t.home, lee!);
  const refs = join(attic.t.root, "lee-refs");
  renameSync(join(linked, ".git", "refs"), refs);
  symlinkSync(refs, join(linked, ".git", "refs"));
  const before = readdirSync(join(outside, "objects")).sort();
  for (const v of [borrowing, common, linked]) put(v, "wiki/life/diary.md", "# Diary\n");
  for (const p of [mara!, sam!, lee!]) commit(r.vault(p), "wiki/life/car.md", "# Car\n");
  const run = await syncRun(attic.deps);
  expect(run.copies.map((c) => [c.state, c.reason?.key])).toEqual([["failed", "syncReasonOther"], ["failed", "syncReasonOther"], ["failed", "syncReasonOther"]]);
  expect(readdirSync(join(outside, "objects")).sort()).toEqual(before);
  for (const v of [borrowing, common, linked]) expect(read(v, "wiki/life/car.md")).toBeNull();
  for (const p of [mara!, sam!, lee!]) expect(read(r.vault(p), "wiki/life/diary.md")).toBeNull();
}, SLOW);

test("[SY07] a vault's settings file reached through a link is never read: no shared folder is taken from it", async () => {
  const { ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const settings = join(vaultPath(attic.t.home, mara!), ".imprnt", "settings.json");
  const elsewhere = join(attic.t.root, "settings.json");
  writeFileSync(elsewhere, JSON.stringify({ sharedFolders: ["wiki/household"] }));
  rmSync(settings);
  symlinkSync(elsewhere, settings);
  expect((await syncRun(attic.deps)).copies.map((c) => c.copy)).toEqual([`vault:${mara}`]);
}, SLOW);

test("[SY16] the sync never runs a program a vault's own git settings name: a copy holding any setting off the Hub's short list is refused before git does anything more in it", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  const real = realpathSync(mine);
  const ran = join(attic.t.root, "ran");
  const program = join(attic.t.root, "program.sh");
  writeFileSync(program, `#!/bin/sh\ntouch '${ran}'\ncat\n`, { mode: 0o755 });
  const jar = join(attic.t.root, "cookies.txt");
  writeFileSync(jar, "# Netscape HTTP Cookie File\n");
  // Each kind of setting a repository can name a program or a place with: alternate lines, git-annex's own commands,
  // a cookie jar, a merge driver for every file, recorded resolutions, background housekeeping, a filter, a merge
  // option, and a remote's own address to send to.
  const kinds: [string, string][][] = [
    [["core.alternateRefsCommand", program]],
    [["annex.pre-commit-command", program], ["annex.post-update-command", program]],
    [["http.saveCookies", "true"], ["http.cookieFile", jar]],
    [["merge.default", "union"]],
    [["rerere.enabled", "true"], ["rerere.autoUpdate", "true"]],
    [["maintenance.auto", "true"], ["gc.auto", "1"]],
    [["filter.x.clean", program]],
    [["branch.main.mergeOptions", "-Xours"]],
    [["remote.hub.pushurl", join(attic.t.root, "elsewhere.git")]],
  ];
  // The filter would run on the save of any note (gitattributes, "filter").
  put(mine, ".gitattributes", "* -text\n*.md filter=x\n");
  put(mine, "wiki/life/garden.md", "# Garden\n");
  commit(r.vault(mara!), "wiki/life/car.md", "# Car\n");
  const head = sh(mine, "rev-parse", "HEAD");
  const log = join(attic.t.root, "git.log");
  loggedGit(attic.t, log, "", true);
  for (const pairs of kinds) {
    for (const [k, v] of pairs) sh(mine, "config", k, v);
    rmSync(log, { force: true });
    expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonProgram" } });
    const there = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith(`${real} `)).map((l) => l.slice(real.length + 1));
    expect(there).toEqual(["config --list --show-scope -z"]);
    for (const [k] of pairs) sh(mine, "config", "--unset", k);
  }
  expect(existsSync(ran)).toBe(false);
  expect(readFileSync(jar, "utf8")).toBe("# Netscape HTTP Cookie File\n");
  expect(sh(mine, "rev-parse", "HEAD")).toBe(head);
  expect(read(mine, "wiki/life/car.md")).toBeNull();
  // With none of them left, the copy syncs as any other.
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", taken: 1 });
  expect(read(r.vault(mara!), "wiki/life/garden.md")).toBe("# Garden\n");
  expect(existsSync(ran)).toBe(false);
}, SLOW);

test("[SY16] a setting added while a run works is caught before the next step that writes: nothing is sent", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  const log = join(attic.t.root, "git.log");
  // Something on the machine adds a setting the moment the run saves.
  loggedGit(attic.t, log, `case "$*" in "commit --quiet --no-verify -m Saved"*) '${Bun.which("git")}' config core.sshCommand '${join(attic.t.root, "program.sh")}' ;; esac`, true);
  put(mine, "wiki/life/garden.md", "# Garden\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonProgram" } });
  expect(readFileSync(log, "utf8")).not.toMatch(/ push /);
  expect(read(r.vault(mara!), "wiki/life/garden.md")).toBeNull();
}, SLOW);

test("[SY04] a merge never writes where a file this machine keeps out of the vault is: the copy fails with that reason and the file stays as it is", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  writeFileSync(join(mine, ".git", "info", "exclude"), "wiki/life/secret.md\n");
  put(mine, "wiki/life/secret.md", "# Mine alone\n");
  commit(mine, "wiki/life/garden.md", "# Garden\n");
  commit(r.vault(mara!), "wiki/life/secret.md", "# Secret\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonInTheWay" } });
  expect(read(mine, "wiki/life/secret.md")).toBe("# Mine alone\n");
  expect(sh(mine, "log", "--format=%s", "-1")).toBe("Changed wiki/life/garden.md\n");
}, SLOW);

test("[SY03][SY07] a copy left on another line of changes is neither saved nor sent, and the main machine gets no new line", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  sh(mine, "checkout", "-q", "-b", "scratch");
  commit(mine, "wiki/life/draft.md", "# Draft\n");
  put(mine, "wiki/life/loose.md", "# Loose\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonLine" } });
  expect(sh(r.vault(mara!), "branch", "--list")).toBe("* main\n");
  expect(read(r.vault(mara!), "wiki/life/draft.md")).toBeNull();
  expect(sh(mine, "status", "--porcelain", "-uall")).toBe("?? wiki/life/loose.md\n");
}, SLOW);

test("[SY07] the main machine's own copy, once it is another repository than the vault it was, is never saved or sent", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "ok" });
  const v = r.vault(mara);
  rmSync(join(v, ".git"), { recursive: true });
  sh(v, "init", "-q", "-b", "main");
  sh(v, "commit", "-q", "--allow-empty", "-m", "another history");
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonOther" } });
  expect(sh(v, "log", "--format=%s")).toBe("another history\n");
  expect(sh(v, "status", "--porcelain")).not.toBe("");
}, SLOW);

/** The attic's key as the Board's git endpoint asks for it. */
const basic = (attic: Added) => `Basic ${Buffer.from(`attic:${keyOf(attic.t.home)}`).toString("base64")}`;

/**
 * A push by hand from the attic's copy, with its key: run beside the Board in this process, so never a git that blocks
 * it while it waits for the Board's answer. What git said.
 */
async function pushAs(attic: Added, mine: string, ...args: string[]): Promise<string> {
  const p = Bun.spawn(["git", "-c", `http.extraHeader=Authorization: ${basic(attic)}`, "push", "--porcelain", ...args], { cwd: mine, env: { PATH: process.env.PATH ?? "", HOME: mine, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return out + err;
}

test("[SY04] the main machine refuses a push that rewrites or deletes a line of changes, from a machine with its key", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  const before = sh(r.vault(mara!), "rev-parse", "HEAD");
  const url = `http://127.0.0.1:${r.board.port}/git/vault/${mara}`;
  const push = (...args: string[]) => pushAs(attic, mine, ...args);
  sh(mine, "commit", "-q", "--amend", "-m", "rewritten");
  expect(await push("--force", url, "HEAD:refs/heads/main")).toContain("[remote rejected] (non-fast-forward)");
  expect(await push(url, ":refs/heads/main")).toContain("[remote rejected] (deletion prohibited)");
  expect(sh(r.vault(mara!), "rev-parse", "HEAD")).toBe(before);
}, SLOW);

test("[SY14] a send the main machine refuses because another machine's change landed first, after this one looked, is taken and sent again", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const ref = r.vault(mara!);
  let raced = false;
  // A machine in front of the Board that lets another machine's change land between the look and the send.
  const proxy = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.endsWith("/git-receive-pack") && !raced) { raced = true; commit(ref, "wiki/life/race.md", "# Race\n"); }
      const body = req.method === "POST" ? await req.arrayBuffer() : undefined;
      const pass = (from: Headers, names: string[]) => Object.fromEntries(names.flatMap((n) => (from.get(n) === null ? [] : [[n, from.get(n)!]])));
      const res = await fetch(`http://127.0.0.1:${r.board.port}${u.pathname}${u.search}`, {
        method: req.method, headers: pass(req.headers, ["authorization", "content-type", "content-encoding", "git-protocol"]), decompress: false, ...(body ? { body } : {}),
      });
      return new Response(await res.arrayBuffer(), { status: res.status, headers: pass(res.headers, ["content-type", "content-encoding", "cache-control", "www-authenticate"]) });
    },
  });
  onDone(async () => { proxy.stop(true); });
  const file = join(attic.t.home.root, "household.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), board: proxy.port }));
  const mine = vaultPath(attic.t.home, mara!);
  put(mine, "wiki/life/garden.md", "# Garden\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", taken: 1 });
  expect(raced).toBe(true);
  expect(read(ref, "wiki/life/garden.md")).toBe("# Garden\n");
  expect(read(mine, "wiki/life/race.md")).toBe("# Race\n");
  // The main machine's copy holds both, saved, and nothing of the refused send in its work tree.
  expect(read(ref, "wiki/life/race.md")).toBe("# Race\n");
  expect(sh(ref, "status", "--porcelain")).toBe("");
}, SLOW);

/** A git-annex in the attic's bin: it writes its git variables to `log`, and with `sleep`, says it started and waits. */
function annexAt(attic: Added, log: string, sleep = 0): void {
  writeFileSync(join(attic.t.bin, "git-annex"), `#!/bin/sh\n/usr/bin/env | /usr/bin/grep '^GIT_' | /usr/bin/sort > '${log}'\n${sleep ? `/usr/bin/touch '${log}.started'\n/bin/sleep ${sleep}\n` : ""}exec '${process.execPath}' '${join(import.meta.dir, "test-annex.ts")}' "$@"\n`, { mode: 0o755 });
}

test("[SY21][SY16][SY17] git-annex runs with git's protected settings and nothing the Hub's process inherited, only in the copy's own git folder in the Hub's home, never in one naming a program, and stops with its copy's time", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const files = join(vaultPath(attic.t.home, mara!), "files");
  put(files, "scan.pdf", "scan bytes");
  const log = join(attic.t.root, "annex.env");
  annexAt(attic, log);
  const was = process.env.GIT_DIR;
  process.env.GIT_DIR = join(attic.t.root, "elsewhere.git");
  try { expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" }); } finally {
    if (was === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = was;
  }
  const own = realpathSync(join(attic.t.home.root, "sync", "annex", `vault-${mara}.git`));
  const env = readFileSync(log, "utf8");
  expect(env).toContain("GIT_CONFIG_GLOBAL=/dev/null");
  expect(env).toContain("GIT_CONFIG_NOSYSTEM=1");
  expect(env).toContain(`GIT_DIR=${own}\n`);
  // A bare repository: git-annex is never pointed at the person's files folder.
  expect(env).not.toContain("GIT_WORK_TREE=");
  expect(env).toMatch(/GIT_CONFIG_KEY_\d+=core.hooksPath/);
  // No recorded resolution reused and no housekeeping left running after a command, whatever the machine says.
  for (const [k, v] of [["rerere.enabled", "false"], ["gc.auto", "0"], ["maintenance.auto", "false"]] as const) {
    const at = env.match(new RegExp(`GIT_CONFIG_KEY_(\\d+)=${k.replace(".", "\\.")}\n`))?.[1];
    expect(env).toContain(`GIT_CONFIG_VALUE_${at}=${v}\n`);
  }
  // A files repository whose settings name a program is not gone into.
  rmSync(log);
  sh(attic.t.root, "config", "-f", join(own, "config"), "filter.x.clean", "cat");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonFiles" } });
  expect(existsSync(log)).toBe(false);
  sh(attic.t.root, "config", "-f", join(own, "config"), "--unset", "filter.x.clean");
  // A git-annex that does not end is stopped once the copy's time runs out, and the copy fails.
  put(files, "more.pdf", "more bytes");
  annexAt(attic, log, 20);
  const start = Date.now();
  const running = syncRun(attic.deps);
  for (let i = 0; i < 500 && !existsSync(`${log}.started`); i++) await Bun.sleep(20);
  expect(existsSync(`${log}.started`)).toBe(true);
  r.h.t.clock.advance(31 * 60_000);
  expect((await running).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonTime" } });
  expect(Date.now() - start).toBeLessThan(10_000);
}, SLOW);

test("[IH30] a machine that does not answer the count of what it has not synced never counts as having none", async () => {
  const { r, attic } = await withAttic(["Mara Lind"]);
  void attic;
  const counted = syncedCopies(r.h.t.home, r.h.t.programs, r.h.t.clock, r.h.sql).unsynced("attic", 5_000);
  for (let i = 0; i < 200 && !(await r.h.sql`select 1 from sync_requests where machine = 'attic'`).length; i++) await Bun.sleep(10);
  r.h.t.clock.advance(32 * 60_000);
  expect(await counted).toBe(1);
}, SLOW);

test("[SY16] a repository refused while the agent merges is never gone into again in that run: what it has not sent is unknown, and the program it names never runs", async () => {
  const { attic, mine } = await clashed();
  const ran = join(attic.t.root, "ran");
  const monitor = join(attic.t.root, "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\n/usr/bin/touch '${ran}'\n`, { mode: 0o755 });
  const flag = join(attic.t.root, "go");
  attic.t.engines.script({ steps: [{ wait: flag }] });
  const running = syncRun(attic.deps);
  for (let i = 0; i < 300 && !attic.t.engines.calls().length; i++) await Bun.sleep(20);
  expect(attic.t.engines.calls().length).toBe(1);
  // Something on the machine names a program in the copy while the agent merges.
  sh(mine, "config", "core.fsmonitor", monitor);
  writeFileSync(flag, JSON.stringify([{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }]));
  expect((await running).copies[0]).toMatchObject({ state: "failed", unsent: null });
  expect(existsSync(ran)).toBe(false);
  expect(read(mine, "wiki/life/car.md")).toContain("Plate KA-124.");
}, SLOW);

test("[SY16] the main machine checks its copy again once a request's body is in, before git serves it: a setting added meanwhile is refused and nothing runs", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const log = join(r.h.t.root, "git.log");
  loggedGit(r.h.t, log);
  const ran = join(r.h.t.root, "ran");
  const monitor = join(r.h.t.root, "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\n/usr/bin/touch '${ran}'\n`, { mode: 0o755 });
  let send = (_b: Uint8Array) => {};
  const body = new ReadableStream<Uint8Array>({ start(c) { send = (b) => { c.enqueue(b); c.close(); }; } });
  const answer = fetch(`http://127.0.0.1:${r.board.port}/git/vault/${mara}/git-upload-pack`, {
    method: "POST", headers: { authorization: basic(attic), "content-type": "application/x-git-upload-pack-request" }, body,
  });
  // The endpoint has checked the copy and read its identity, and waits for the body.
  for (let i = 0; i < 500 && !(existsSync(log) && readFileSync(log, "utf8").includes("rev-list --max-parents=0 HEAD")); i++) await Bun.sleep(20);
  expect(readFileSync(log, "utf8")).toContain("rev-list --max-parents=0 HEAD");
  sh(r.vault(mara!), "config", "core.fsmonitor", monitor);
  send(new TextEncoder().encode("0000"));
  expect((await answer).status).toBe(404);
  expect(readFileSync(log, "utf8")).not.toContain("http-backend");
  expect(existsSync(ran)).toBe(false);
}, SLOW);

test("[SY21][SY16] the files sync names no reference but the main machine's: one written in the files folder is never used, one in the copy's own git folder refuses the copy", async () => {
  const { attic, ids: [mara] } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  const files = join(mine, "files");
  mkdirSync(files);
  sh(files, "init", "-q");
  const elsewhere = join(attic.t.root, "elsewhere.git");
  sh(attic.t.root, "init", "-q", "--bare", elsewhere);
  sh(files, "remote", "add", "hub", elsewhere);
  put(files, "scan.pdf", "scan bytes");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(sh(elsewhere, "for-each-ref")).toBe("");
  const log = join(attic.t.root, "annex.log");
  recordingAnnex(attic.t, log);
  const own = join(attic.t.home.root, "sync", "annex", `vault-${mara}.git`, "config");
  sh(attic.t.root, "config", "-f", own, "remote.hub.url", elsewhere);
  put(files, "more.pdf", "more bytes");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonFiles" } });
  expect(existsSync(log)).toBe(false);
  expect(sh(elsewhere, "for-each-ref")).toBe("");
}, SLOW);

test("[SY04][SY21] the main machine takes a push only to the vault's own line of changes, and serves no vault with a work tree outside it", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  commit(mine, "wiki/life/garden.md", "# Garden\n");
  const url = `http://127.0.0.1:${r.board.port}/git/vault/${mara}`;
  await pushAs(attic, mine, url, "HEAD:refs/heads/other");
  expect(sh(r.vault(mara!), "branch", "--list")).toBe("* main\n");
  // A work tree of the main machine's copy elsewhere, on a line of its own: the copy is served no more.
  const outside = join(r.h.t.root, "outside-tree");
  sh(r.vault(mara!), "worktree", "add", "-q", "-b", "elsewhere", outside);
  expect((await fetch(`${url}/info/refs?service=git-receive-pack`, { headers: { authorization: basic(attic) } })).status).toBe(404);
  await pushAs(attic, mine, url, "HEAD:refs/heads/elsewhere");
  expect(read(outside, "wiki/life/garden.md")).toBeNull();
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed" });
  expect(read(r.vault(mara!), "wiki/life/garden.md")).toBeNull();
}, SLOW);

test("[SY04] a push never writes where the main machine keeps a file out of its vault: the sending machine is told the main machine is busy, and the file stays as it is", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const main = r.vault(mara!);
  writeFileSync(join(main, ".git", "info", "exclude"), "wiki/life/secret.md\n");
  put(main, "wiki/life/secret.md", "# Mine alone\n");
  const head = sh(main, "rev-parse", "HEAD");
  commit(vaultPath(attic.t.home, mara!), "wiki/life/secret.md", "# Secret\n");
  const sent = (await syncRun(attic.deps)).copies[0];
  expect(read(main, "wiki/life/secret.md")).toBe("# Mine alone\n");
  expect(sh(main, "rev-parse", "HEAD")).toBe(head);
  expect(sent).toMatchObject({ state: "failed", reason: { key: "syncReasonMainBusy" } });
  expect((await r.h.sql`select copy from sync_requests where machine = ${r.h.t.machine}`).map((q: { copy: string }) => q.copy)).toEqual([`vault:${mara}`]);
}, SLOW);

test("[SY08] a copy whose folder cannot be looked into fails on its own, with its warning, and the other copies sync", async () => {
  const { r, ids: [mara, sam], attic } = await withAttic(["Mara Lind", "Sam Okafor"]);
  const closed = join(vaultPath(attic.t.home, mara!), ".imprnt");
  commit(r.vault(sam!), "wiki/life/boat.md", "# Boat\n");
  chmodSync(closed, 0);
  try {
    const run = await syncRun(attic.deps);
    expect(run.copies.map((c) => [c.copy, c.state])).toEqual([[`vault:${mara}`, "failed"], [`vault:${sam}`, "ok"]]);
  } finally { chmodSync(closed, 0o755); }
  expect(read(vaultPath(attic.t.home, sam!), "wiki/life/boat.md")).toBe("# Boat\n");
  expect((await r.h.sql`select failing_since from sync_copies where machine = 'attic' and copy = ${`vault:${mara}`}`)[0].failing_since).not.toBeNull();
  expect((await warnings(r.h.sql)).map((w) => said(w.what))).toContain("Mara Lind's vault failed to sync on Attic.");
}, SLOW);

test("[BD03][VN17] a vault push larger than the old 256 MiB bound lands, written to disk as it arrives with the Hub's memory bounded", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const mine = vaultPath(attic.t.home, mara!);
  // 300 pieces of 1 MiB of random bytes: no compression shortens them, so the pack git sends is over 300 MiB, chunked.
  const piece = new Uint8Array(1024 * 1024);
  for (let at = 0; at < piece.length; at += 65536) crypto.getRandomValues(piece.subarray(at, at + 65536));
  mkdirSync(join(mine, "raw/scans"), { recursive: true });
  const fd = openSync(join(mine, "raw/scans/archive.bin"), "w");
  for (let n = 0; n < 300; n++) { piece[0] = n; writeSync(fd, piece); }
  closeSync(fd);
  sh(mine, "add", "-A");
  sh(mine, "commit", "-q", "-m", "a large archive");
  // A file the main machine's copy does not track, elsewhere: the push's pack is unpacked aside to look first.
  put(r.vault(mara!), "notes/aside.txt", "kept here\n");
  Bun.gc(true);
  const before = process.memoryUsage().rss;
  let peak = before;
  const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  let said: string;
  try { said = await pushAs(attic, mine, `http://127.0.0.1:${r.board.port}/git/vault/${mara}`, "HEAD:refs/heads/main"); }
  finally { clearInterval(sample); }
  expect(said).not.toContain("413");
  expect(sh(r.vault(mara!), "rev-parse", "HEAD")).toBe(sh(mine, "rev-parse", "HEAD"));
  expect(statSync(join(r.vault(mara!), "raw/scans/archive.bin")).size).toBe(300 * 1024 * 1024);
  expect(peak - before).toBeLessThan(64 * 1024 * 1024);
  // Nothing of the push stays in the Hub's folder.
  expect(readdirSync(join(r.h.t.home.root, "sync")).filter((f) => f.startsWith("body-"))).toEqual([]);
}, 300_000);

test("[BD03] what git requests leave behind when their Board stops, a push's spooled body and unpacked objects and a fetch's answer, is removed at the Board's next start", async () => {
  const r = await syncRig();
  const folder = join(r.h.t.home.root, "sync");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // A process that has ended, as a Board killed mid-push has.
  const gone = Bun.spawn([process.execPath, "-e", "0"]);
  await gone.exited;
  const body = join(folder, `body-${gone.pid}-left`);
  writeFileSync(body, new Uint8Array(1024 * 1024));
  writeFileSync(join(folder, `answer-${gone.pid}-0-left`), "a fetch's answer");
  mkdirSync(join(folder, `incoming-${gone.pid}-left/ab`), { recursive: true });
  writeFileSync(join(folder, `incoming-${gone.pid}-left/ab/cdef`), "object");
  // A former Board that had this process's pid left one too; a live process's file stays, and a link is never followed.
  writeFileSync(join(folder, `body-${process.pid}-former`), "left");
  const running = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"]);
  onDone(async () => { running.kill(); await running.exited; });
  writeFileSync(join(folder, `body-${running.pid}-taking`), "taking");
  const outside = join(r.h.t.root, "outside.txt");
  writeFileSync(outside, "not the Hub's");
  symlinkSync(outside, join(folder, `body-${gone.pid}-link`));
  await r.board.stop();
  await testBoard(r.h.t);
  expect(readdirSync(folder).sort()).toEqual([`body-${gone.pid}-link`, `body-${running.pid}-taking`].sort());
  expect(readFileSync(outside, "utf8")).toBe("not the Hub's");
}, SLOW);

test("[BD03][SR16] a fetch's answer older than Longest run is removed by the Board's minute, with no later git request and whichever process made it; a younger one stays", async () => {
  const r = await syncRig();
  const folder = join(r.h.t.home.root, "sync");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const at = () => r.h.t.clock.now().getTime();
  // A live process that took a dead Board's pid: its old answer is the dead Board's, and the start sweep leaves it.
  const running = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"]);
  onDone(async () => { running.kill(); await running.exited; });
  writeFileSync(join(folder, `answer-${process.pid}-${at()}-sent`), "a fetch's answer");
  writeFileSync(join(folder, `answer-${running.pid}-${at()}-left`), "a former Board's answer");
  r.h.t.clock.advance(10 * 60_000);
  writeFileSync(join(folder, `answer-${process.pid}-${at()}-sending`), "a fetch's answer");
  const answers = () => readdirSync(folder).filter((f) => f.startsWith("answer-")).map((f) => f.split("-").pop());
  r.h.t.clock.advance(19 * 60_000);
  expect(answers().sort()).toEqual(["left", "sending", "sent"]);
  r.h.t.clock.advance(2 * 60_000);
  expect(answers()).toEqual(["sending"]);
  expect(answersHeld(r.h.t.home)).toBe("a fetch's answer".length);
}, SLOW);

test("[BD03][SY17] a send slower than Longest run arrives whole and byte for byte when the Board's minute removes its answer mid-send: the file was open before the client read a byte", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const main = r.vault(mara!);
  // 40 pieces of 1 MiB of random bytes, which no compression shortens: a 40 MiB answer sent at 4 MB/s takes 10 s.
  const piece = new Uint8Array(1024 * 1024);
  for (let at = 0; at < piece.length; at += 65536) crypto.getRandomValues(piece.subarray(at, at + 65536));
  mkdirSync(join(main, "raw/scans"), { recursive: true });
  const fd = openSync(join(main, "raw/scans/archive.bin"), "w");
  for (let n = 0; n < 40; n++) { piece[0] = n; writeSync(fd, piece); }
  closeSync(fd);
  sh(main, "add", "-A");
  sh(main, "commit", "-q", "-m", "a large archive");
  const url = `http://127.0.0.1:${r.board.port}/git/vault/${mara}`;
  const folder = join(r.h.t.home.root, "sync");
  const answers = () => readdirSync(folder).filter((f) => f.startsWith("answer-"));
  const want = `want ${sh(main, "rev-parse", "HEAD").trim()}\n`;
  const request = join(r.h.t.root, "upload-pack-request");
  writeFileSync(request, `${(want.length + 4).toString(16).padStart(4, "0")}${want}00000009done\n`);
  const got = join(r.h.t.root, "got.bin");
  const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } };
  const slow = Bun.spawn(["curl", "-q", "-s", "--noproxy", "*", "-o", got, "-w", "%{http_code} %{size_download}", "--limit-rate", "4M", "-H", `Authorization: ${basic(attic)}`, "-H", "Content-Type: application/x-git-upload-pack-request", "--data-binary", `@${request}`, `${url}/git-upload-pack`], { env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" });
  onDone(async () => { slow.kill(); await slow.exited; });
  // Mid-send: git's whole answer is in its file, the largest there, and the client has part of it.
  let name = "";
  for (let tries = 0; tries < 600 && !(name && size(join(folder, name)) > 40 * 1024 * 1024 && size(got) > 2 * 1024 * 1024); tries++) {
    await Bun.sleep(50);
    name = answers().sort((a, b) => size(join(folder, b)) - size(join(folder, a)))[0] ?? "";
  }
  const file = join(folder, name);
  expect(size(file)).toBeGreaterThan(40 * 1024 * 1024);
  const whole = new Bun.CryptoHasher("sha256").update(readFileSync(file)).digest("hex");
  r.h.t.clock.advance(31 * 60_000);
  expect(answers()).toEqual([]);
  expect(slow.exitCode).toBeNull();
  const [said] = await Promise.all([new Response(slow.stdout).text(), slow.exited]);
  const body = readFileSync(got);
  expect(said).toBe(`200 ${body.length}`);
  expect(new Bun.CryptoHasher("sha256").update(body).digest("hex")).toBe(whole);
}, 300_000);

test("[BD03][SY17] a vault fetch as large as the vault is sent from a file on disk with the Hub's memory bounded, and the file goes once a later git request finds it older than Longest run", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const main = r.vault(mara!);
  // 300 pieces of 1 MiB of random bytes: no compression shortens them, so the pack git answers with is over 300 MiB.
  const piece = new Uint8Array(1024 * 1024);
  for (let at = 0; at < piece.length; at += 65536) crypto.getRandomValues(piece.subarray(at, at + 65536));
  mkdirSync(join(main, "raw/scans"), { recursive: true });
  const fd = openSync(join(main, "raw/scans/archive.bin"), "w");
  for (let n = 0; n < 300; n++) { piece[0] = n; writeSync(fd, piece); }
  closeSync(fd);
  sh(main, "add", "-A");
  sh(main, "commit", "-q", "-m", "a large archive");
  const mine = vaultPath(attic.t.home, mara!);
  const url = `http://127.0.0.1:${r.board.port}/git/vault/${mara}`;
  Bun.gc(true);
  const before = process.memoryUsage().rss;
  let peak = before;
  const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  try {
    const p = Bun.spawn(["git", "-c", `http.extraHeader=Authorization: ${basic(attic)}`, "fetch", "-q", url, "refs/heads/main"], { cwd: mine, env: { PATH: process.env.PATH ?? "", HOME: mine, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, stdout: "pipe", stderr: "pipe" });
    const [, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    expect([code, err]).toEqual([0, ""]);
  } finally { clearInterval(sample); }
  expect(sh(mine, "rev-parse", "FETCH_HEAD")).toBe(sh(main, "rev-parse", "HEAD"));
  expect(sh(mine, "cat-file", "-s", "FETCH_HEAD:raw/scans/archive.bin").trim()).toBe(String(300 * 1024 * 1024));
  expect(peak - before).toBeLessThan(64 * 1024 * 1024);
  // The answer stays while it may still be sending, and a git request after Longest run removes it.
  const folder = join(r.h.t.home.root, "sync");
  const answers = () => readdirSync(folder).filter((f) => f.startsWith("answer-"));
  const refs = () => fetch(`${url}/info/refs?service=git-upload-pack`, { headers: { authorization: basic(attic) } }).then((res) => res.status);
  const sent = answers();
  expect(sent.length).toBeGreaterThan(0);
  expect(await refs()).toBe(200);
  expect(answers()).toEqual(sent);
  r.h.t.clock.advance(30 * 60_000);
  expect(await refs()).toBe(200);
  expect(answers()).toEqual([]);
  // A client slower than git, in a process of its own, as a machine on a slow link: an answer held in memory would
  // grow to all of git's answer while it waits; one sent from a file stays on disk, whole, until the client has it.
  const want = `want ${sh(main, "rev-parse", "HEAD").trim()}\n`;
  const request = join(r.h.t.root, "upload-pack-request");
  writeFileSync(request, `${(want.length + 4).toString(16).padStart(4, "0")}${want}00000009done\n`);
  Bun.gc(true);
  const quiet = process.memoryUsage().rss;
  let high = quiet;
  const watch = setInterval(() => { high = Math.max(high, process.memoryUsage().rss); }, 20);
  const slow = Bun.spawn(["curl", "-q", "-s", "--noproxy", "*", "-o", "/dev/null", "-w", "%{http_code} %{size_download}", "--limit-rate", "10M", "-H", `Authorization: ${basic(attic)}`, "-H", "Content-Type: application/x-git-upload-pack-request", "--data-binary", `@${request}`, `${url}/git-upload-pack`], { env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" });
  try {
    // Mid-send, the whole answer is a file in the sync folder.
    let midway: number[] = [];
    for (let tries = 0; tries < 600 && !midway.some((n) => n > 300 * 1024 * 1024); tries++) {
      await Bun.sleep(50);
      midway = answers().map((f) => statSync(join(folder, f)).size);
    }
    expect(slow.exitCode).toBeNull();
    expect(midway.some((n) => n > 300 * 1024 * 1024)).toBe(true);
    const [said] = await Promise.all([new Response(slow.stdout).text(), slow.exited]);
    expect(Number(said.split(" ")[0])).toBe(200);
    expect(Number(said.split(" ")[1])).toBeGreaterThan(300 * 1024 * 1024);
  } finally { clearInterval(watch); }
  expect(high - quiet).toBeLessThan(64 * 1024 * 1024);
}, 300_000);

test("[SY04][SY14] a push whose body comes gzip-compressed is read from its own decompressed copy: it lands, its pack looked at first", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  // A machine in front of the Board that compresses each push, as git's HTTP lets a client do.
  const proxy = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      const pass = (from: Headers, names: string[]) => Object.fromEntries(names.flatMap((n) => (from.get(n) === null ? [] : [[n, from.get(n)!]])));
      const raw = req.method === "POST" ? new Uint8Array(await req.arrayBuffer()) : undefined;
      const zipped = raw && u.pathname.endsWith("/git-receive-pack") && req.headers.get("content-encoding") === null;
      const res = await fetch(`http://127.0.0.1:${r.board.port}${u.pathname}${u.search}`, {
        method: req.method, decompress: false,
        headers: { ...pass(req.headers, ["authorization", "content-type", "content-encoding", "git-protocol"]), ...(zipped ? { "content-encoding": "gzip" } : {}) },
        ...(raw ? { body: zipped ? Bun.gzipSync(raw) : raw } : {}),
      });
      return new Response(await res.arrayBuffer(), { status: res.status, headers: pass(res.headers, ["content-type", "content-encoding", "cache-control", "www-authenticate"]) });
    },
  });
  onDone(async () => { proxy.stop(true); });
  const mine = vaultPath(attic.t.home, mara!);
  put(mine, "wiki/life/garden.md", "# Garden\n");
  sh(mine, "add", "-A");
  sh(mine, "commit", "-q", "-m", "a garden");
  put(r.vault(mara!), "notes/aside.txt", "kept here\n");
  const said = await pushAs(attic, mine, `http://127.0.0.1:${proxy.port}/git/vault/${mara}`, "HEAD:refs/heads/main");
  expect(said).not.toContain("rejected");
  expect(read(r.vault(mara!), "wiki/life/garden.md")).toBe("# Garden\n");
}, SLOW);

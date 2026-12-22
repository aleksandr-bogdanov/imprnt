import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decide, follow } from "../chat/questions.ts";
import { ADMIN_LOGIN, DATABASE_NAME, vaultPath } from "../home.ts";
import { keyOf } from "../machines/joined.ts";
import { retire } from "../machines/retire.ts";
import { connect } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";
import { doneAll } from "../test-home.ts";
import { syncedCopies, zoneReference } from "./copies.ts";
import { syncTick } from "./loop.ts";
import { syncRun } from "./run.ts";
import { commit, loggedGit, sh, syncRig, ZONE, type Added, type Rig } from "./test-sync.ts";

afterEach(doneAll);

const SLOW = 120_000;

/** Shell that, once, when `when` holds, says so in `<name>.at` and waits for `<name>.go`. */
const pause = (root: string, name: string, when: string) =>
  `if ${when} && [ ! -e '${root}/${name}.at' ]; then : > '${root}/${name}.at'; while [ ! -e '${root}/${name}.go' ]; do /bin/sleep 0.05; done; fi`;

async function until(file: string): Promise<boolean> {
  for (let i = 0; i < 600 && !existsSync(file); i++) await Bun.sleep(20);
  return existsSync(file);
}

/** Moves the Hub's clock by `minutes`, a second at a time, so every timer falls due on its way. */
function later(r: Rig, minutes: number): void {
  for (let s = 0; s < minutes * 60; s++) r.h.t.clock.advance(1000);
}

async function withAttic(names: string[], zone = false): Promise<{ r: Rig; ids: number[]; attic: Added }> {
  const r = await syncRig();
  const ids: number[] = [];
  for (const [i, n] of names.entries()) ids.push(await r.person(n, String(111 * (i + 1)), zone));
  const attic = await r.added("attic");
  return { r, ids, attic };
}

const auth = (attic: Added) => ({ authorization: `Basic ${Buffer.from(`attic:${keyOf(attic.t.home)}`).toString("base64")}` });

releaseTest("[SY17] one time limit covers a copy of the zone from its first pass to its second: time spent before its second pass counts", async () => {
  const { r, ids: [mara, sam] } = await withAttic(["Mara Lind", "Sam Okafor"], true);
  await syncRun(r.main);
  const maraZone = realpathSync(join(r.vault(mara!), ZONE));
  const samZone = join(r.vault(sam!), ZONE);
  commit(samZone, "house/garden.md", "# Garden\n");
  const root = r.h.t.root;
  // Mara's copy goes first and sends nothing; Sam's sends, so Mara's runs a second pass to take it.
  loggedGit(r.h.t, join(r.h.t.root, "git.log"), [
    pause(root, "one", `[ "$here" = '${maraZone}' ] && [ "$1" = status ]`),
    pause(root, "two", `[ "$here" = '${realpathSync(samZone)}' ] && [ "$1" = push ]`),
  ].join("\n"));
  const running = syncRun(r.main);
  expect(await until(join(root, "one.at"))).toBe(true);
  later(r, 20);
  writeFileSync(join(root, "one.go"), "");
  expect(await until(join(root, "two.at"))).toBe(true);
  later(r, 15);
  writeFileSync(join(root, "two.go"), "");
  const run = await running;
  // Sam's copy started 20 minutes later and has time left; Mara's has been at it 35 minutes by its second pass.
  expect(run.copies.find((c) => c.copy === `zone:${sam}`)).toMatchObject({ state: "ok", sent: 1 });
  expect(run.copies.find((c) => c.copy === `zone:${mara}`)).toMatchObject({ state: "failed", reason: { key: "syncReasonTime" } });
}, SLOW);

test("[SY17] the zone's first clone on the main machine is stopped with its copy's time, and the run goes on", async () => {
  const { r, ids: [mara] } = await withAttic(["Mara Lind"], true);
  const root = r.h.t.root;
  loggedGit(r.h.t, join(r.h.t.root, "git.log"), pause(root, "clone", `[ "$1" = clone ]`));
  const running = syncRun(r.main);
  expect(await until(join(root, "clone.at"))).toBe(true);
  later(r, 31);
  const run = await Promise.race([running, Bun.sleep(5000).then(() => null)]);
  writeFileSync(join(root, "clone.go"), "");
  expect(run?.copies.find((c) => c.copy === `zone:${mara}`)).toMatchObject({ state: "failed", reason: { key: "syncReasonTime" } });
  expect(existsSync(zoneReference(r.h.t.home))).toBe(false);
}, SLOW);

test("[SY17] each vault copy an added machine's install clones has Longest run on one copy on the Hub's clock, and ends at the stop signal", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const root = attic.t.root;
  const copies = syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql);
  const timedOut = { vault: `vault:${mara}`, path: vaultPath(attic.t.home, mara!), cause: line("syncReasonTime"), found: line("syncReasonFetch") };
  loggedGit(attic.t, join(root, "git.log"), pause(root, "clone", `[ "$1" = clone ]`));
  const fetching = copies.fetchAll("attic");
  expect(await until(join(root, "clone.at"))).toBe(true);
  later(r, 31);
  const got = await Promise.race([fetching, Bun.sleep(5000).then(() => null)]);
  writeFileSync(join(root, "clone.go"), "");
  expect(got).toEqual({ copied: [], failed: [timedOut] });
  loggedGit(attic.t, join(root, "git.log"), pause(root, "again", `[ "$1" = clone ]`));
  const stop = new AbortController();
  const again = copies.fetchAll("attic", stop.signal);
  expect(await until(join(root, "again.at"))).toBe(true);
  stop.abort();
  const stopped = await Promise.race([again, Bun.sleep(5000).then(() => null)]);
  writeFileSync(join(root, "again.go"), "");
  expect(stopped).toEqual({ copied: [], failed: [timedOut] });
}, SLOW);

test("[SY17] the main machine's git work for a request ends when the request ends", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  const root = r.h.t.root;
  const pid = join(root, "backend.pid");
  // It never ends by itself while its file is there, which the test's end removes.
  loggedGit(r.h.t, join(r.h.t.root, "git.log"), `if [ "$1" = http-backend ]; then echo $$ > '${pid}'; while [ -e '${pid}' ]; do /bin/sleep 0.05; done; exit 1; fi`);
  const asking = new AbortController();
  const answer = fetch(`http://127.0.0.1:${r.board.port}/git/vault/${mara}/info/refs?service=git-upload-pack`, { headers: auth(attic), signal: asking.signal }).catch(() => null);
  expect(await until(pid)).toBe(true);
  const backend = Number(readFileSync(pid, "utf8"));
  asking.abort();
  await answer;
  const alive = () => { try { process.kill(backend, 0); return true; } catch { return false; } };
  for (let i = 0; i < 150 && alive(); i++) await Bun.sleep(20);
  expect(alive()).toBe(false);
}, SLOW);

releaseTest("[SY03] a git request the main machine answers after more than the Board's idle time still gets its answer", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  loggedGit(r.h.t, join(r.h.t.root, "git.log"), `if [ "$1" = http-backend ]; then /bin/sleep 12; fi`);
  const res = await fetch(`http://127.0.0.1:${r.board.port}/git/vault/${mara}/info/refs?service=git-upload-pack`, { headers: auth(attic) });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("service=git-upload-pack");
}, SLOW);

test("[SY07] a copy that is another repository naming the right reference is refused before anything is taken into it, and the main machine serves no reference that is no longer the vault it was", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  const mine = vaultPath(attic.t.home, mara!);
  const url = sh(mine, "config", "--get", "remote.hub.url").trim();
  rmSync(join(mine, ".git"), { recursive: true });
  sh(mine, "init", "-q", "-b", "main");
  sh(mine, "commit", "-q", "--allow-empty", "-m", "another history");
  sh(mine, "remote", "add", "hub", url);
  commit(r.vault(mara!), "wiki/life/car.md", "# Car\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonOther" } });
  expect(existsSync(join(mine, ".git", "FETCH_HEAD"))).toBe(false);
  expect(sh(mine, "for-each-ref", "refs/remotes")).toBe("");
  // The main machine's own copy turns into another repository: its endpoint serves it no more.
  const refs = `http://127.0.0.1:${r.board.port}/git/vault/${mara}/info/refs?service=git-upload-pack`;
  expect((await fetch(refs, { headers: auth(attic) })).status).toBe(200);
  const v = r.vault(mara!);
  rmSync(join(v, ".git"), { recursive: true });
  sh(v, "init", "-q", "-b", "main");
  sh(v, "commit", "-q", "--allow-empty", "-m", "yet another history");
  expect((await fetch(refs, { headers: auth(attic) })).status).toBe(404);
}, SLOW);

releaseTest("[SY24][SY18] Undo of a shared note's merge counts as done only once its revert reached the zone's reference: until then the question stays and the note is named", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true);
  const sam = await r.person("Sam Okafor", "222", true);
  await syncRun(r.main);
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  commit(join(r.vault(mara), ZONE), "house/boiler.md", "# Boiler\n\nServiced in 2027.\n");
  commit(join(vaultPath(attic.t.home, sam), ZONE), "house/boiler.md", "# Boiler\n\nServiced in 2028.\n");
  await syncRun(r.main);
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Boiler\n\nServiced in 2028, after 2027.\n" }] });
  await syncRun(attic.deps);
  await syncRun(r.main);
  const [q] = await r.h.sql`select q.id, q.version from questions q join chats c on c.id = q.chat where q.kind = 'sync-merge' and c.person = ${sam}`;
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock };
  const press = async () => {
    const o = await decide(deps, Number(q.id), Number(q.version), 0, sam, r.h.t.clock.now());
    if (o.decided) await follow(deps, o.row);
  };
  const ref = zoneReference(r.h.t.home);
  const zone = join(r.vault(sam), ZONE);
  const reverts = (dir: string) => sh(dir, "log", "--format=%s", "main").split("\n").filter((l) => l.startsWith("Revert")).length;
  // The zone's reference is one the Hub will not go into for now: the revert is made, not sent.
  sh(ref, "config", "core.sshCommand", "false");
  await press();
  expect(reverts(zone)).toBe(1);
  expect(reverts(ref)).toBe(0);
  expect((await r.h.sql`select state, snapshot from questions where id = ${q.id}`)[0]).toEqual({ state: "open", snapshot: "" });
  expect((await r.h.sql`select clash from sync_copies where copy = ${`zone:${sam}`} and machine = ${r.h.t.machine}`)[0].clash).toEqual(["house/boiler.md"]);
  // Pressed again once it can be sent: it is sent, never reverted twice.
  sh(ref, "config", "--unset", "core.sshCommand");
  await press();
  expect(reverts(zone)).toBe(1);
  expect(reverts(ref)).toBe(1);
  expect((await r.h.sql`select state, snapshot from questions where id = ${q.id}`)[0]).toEqual({ state: "approved", snapshot: "undone" });
}, SLOW);

test("[IH30] Retire machine waits for a machine's fresh count no longer than its press may take: no answer by then is refused as unsynced, and jobs are admitted there again", async () => {
  const { r, attic } = await withAttic(["Mara Lind"]);
  void attic;
  {
    const conn = r.h.sql;
    const vaultCopies = syncedCopies(r.h.t.home, r.h.t.programs, r.h.t.clock, r.h.sql);
    let done: Awaited<ReturnType<typeof retire>> | undefined;
    const pressed = retire({ home: r.h.t.home, sql: conn, clock: r.h.t.clock, vaultCopies, goneAfterDays: 7 }, "attic", "retired", r.h.t.clock.now()).then((x) => { done = x; });
    for (let i = 0; i < 300 && !(await r.h.sql`select 1 from sync_requests where machine = 'attic'`).length; i++) await Bun.sleep(10);
    for (let s = 0; s < 10; s++) { r.h.t.clock.advance(1000); await Bun.sleep(30); }
    await Promise.race([pressed, Bun.sleep(3000)]);
    expect(done).toMatchObject({ ok: false });
    expect(String(done!.line)).toContain(line("retireRefused", { machine: "Attic", left: "1 vault copy not synced" }));
    expect((await r.h.sql`select closed, state from machines where machine = 'attic'`)[0]).toEqual({ closed: false, state: "joined" });
  }
}, SLOW);

releaseTest(`[SY15] a failure of ${line("syncZoneName")} reaches each person's General once, not once for every copy of them that failed`, async () => {
  const { r, ids: [mara, sam] } = await withAttic(["Mara Lind", "Sam Okafor"], true);
  await syncRun(r.main);
  // The zone's reference holds a setting the Hub does not go in with: both people's copies fail on this machine.
  sh(zoneReference(r.h.t.home), "config", "core.sshCommand", "false");
  commit(join(r.vault(mara!), ZONE), "house/garden.md", "# Garden\n");
  const run = await syncRun(r.main);
  expect(run.copies.filter((c) => c.copy.startsWith("zone")).map((c) => [c.state, c.reason?.key])).toEqual([["failed", "syncReasonProgram"], ["failed", "syncReasonProgram"]]);
  r.h.t.clock.advance(31 * 60_000);
  await syncRun(r.main);
  const told = await r.h.sql`select c.person from posts p join chats c on c.id = p.chat where p.kind = 'lineSyncFailing' order by c.person`;
  expect(told.map((p: { person: number }) => Number(p.person))).toEqual([mara, sam]);
  expect(sh(zoneReference(r.h.t.home), "log", "--format=%s", "main")).not.toContain("Changed house/garden.md");
}, SLOW);

test("[SY15][SY22] a marker commits with what it marks: a General line not stored leaves the copy untold, and a nudge not written leaves the change to nudge", async () => {
  const { r, ids: [mara], attic } = await withAttic(["Mara Lind"]);
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const admin = connect(r.h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try {
    // The store refuses the line: the copy stays untold, so the line comes once the store takes it.
    await admin`alter table posts add constraint no_sync_line check (kind <> 'lineSyncFailing')`;
    const mine = vaultPath(attic.t.home, mara!);
    sh(mine, "config", "core.sshCommand", "false");
    await syncRun(attic.deps);
    r.h.t.clock.advance(31 * 60_000);
    await expect(syncRun(attic.deps)).rejects.toThrow();
    expect((await r.h.sql`select told from sync_copies where machine = 'attic'`)[0].told).toBe(false);
    await admin`alter table posts drop constraint no_sync_line`;
    await syncRun(attic.deps);
    expect((await r.h.sql`select count(*)::int as n from posts where kind = 'lineSyncFailing'`)[0].n).toBe(1);
    // The store refuses the nudge's requests: the change stays to nudge, and is nudged once it takes them.
    await admin`alter table sync_requests add constraint no_nudge check (machine <> 'attic')`;
    commit(r.vault(mara!), "wiki/life/car.md", "# Car\n");
    await syncRun(r.main);
    await expect(syncTick(r.main, { lastFull: r.h.t.clock.now().getTime() })).rejects.toThrow();
    expect((await r.h.sql`select nudged from sync_sent`).map((s: { nudged: boolean }) => s.nudged)).toEqual([false]);
    await admin`alter table sync_requests drop constraint no_nudge`;
    await syncTick(r.main, { lastFull: r.h.t.clock.now().getTime() });
    expect((await r.h.sql`select machine, copy from sync_requests`)).toEqual([{ machine: "attic", copy: `vault:${mara}` }]);
  } finally { await admin.close(); }
}, SLOW);

import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheck } from "../check.ts";
import { ADMIN_LOGIN, DATABASE_NAME, vaultPath } from "../home.ts";
import { connect } from "../store/postgres.ts";
import type { Step } from "../engines/test-engine.ts";
import { doneAll } from "../test-home.ts";
import { warnings } from "../store/store.ts";
import { syncedCopies } from "./copies.ts";
import { syncTick } from "./loop.ts";
import { said, syncRun } from "./run.ts";
import { commit, loggedGit, put, read, recordingAnnex, sh, syncRig, ZONE } from "./test-sync.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

const SLOW = 120_000;

function settings(file: string, changes: Record<string, unknown>): void {
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...changes }));
}

releaseTest("[SY19] the permission to keep notes in sync is on by default, a setting on the Board; off, no run happens and the Board warns, until it is on again", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  expect((await r.board.settings()).text).toContain(line("settingsGroupSync"));
  const mine = vaultPath(attic.t.home, mara);
  put(mine, "wiki/life/garden.md", "# Garden\n");
  settings(attic.t.home.settings, { vaultSync: "off" });
  const log = join(attic.t.root, "git.log");
  loggedGit(attic.t, log);
  await r.h.sql`insert into sync_requests (machine, copy) values ('attic', null)`;
  await syncTick(attic.deps, { lastFull: null });
  expect(existsSync(log)).toBe(false);
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBeNull();
  expect((await warnings(r.h.sql)).map((w) => `${said(w.what)} ${said(w.todo)}`)).toEqual([`${line("syncOffWhat", { machine: "Attic" })} ${line("syncOffTodo")}`]);
  expect((await r.h.sql`select result from sync_requests`)[0].result).toEqual({ off: true, sent: 0, taken: 0, failed: [], unsynced: null });
  settings(attic.t.home.settings, { vaultSync: "on" });
  await syncTick(attic.deps, { lastFull: null });
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBe("# Garden\n");
  expect(await warnings(r.h.sql)).toEqual([]);
}, SLOW);

releaseTest("[SY10] at every extra sync each machine runs by itself, so a change reaches it with no nudge; a tick before that runs nothing", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const state = { lastFull: null as number | null };
  await syncTick(attic.deps, state);
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n");
  r.h.t.clock.advance(14 * 60_000);
  await syncTick(attic.deps, state);
  expect(read(vaultPath(attic.t.home, mara), "wiki/life/car.md")).toBeNull();
  r.h.t.clock.advance(60_000);
  await syncTick(attic.deps, state);
  expect(read(vaultPath(attic.t.home, mara), "wiki/life/car.md")).toBe("# Car\n");
  // The interval is a setting on the Board.
  expect((await r.board.settings()).text).toContain(line("settingSyncInterval"));
}, SLOW);

test("[SY23] Sync now asks every machine and each finishes its own interrupted request on restart", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  expect((await r.board.get("/")).text).toContain("Sync now");
  commit(vaultPath(attic.t.home, mara), "wiki/life/car.md", "# Car\n");
  const now = r.h.t.clock.now().getTime();
  // A tick with nothing asked and the interval not passed runs nothing.
  await syncTick(attic.deps, { lastFull: now });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBeNull();
  await r.board.post("/sync", {});
  expect((await r.h.sql`select machine from sync_requests order by machine`).map((q: { machine: string }) => q.machine).sort()).toEqual(["attic", r.h.t.machine].sort());
  await r.h.sql`update sync_requests set started_at = ${r.h.t.clock.now()}`;
  await syncTick(attic.deps, { lastFull: null });
  expect((await r.h.sql`select result from sync_requests where machine = 'attic'`)[0].result).toMatchObject({ sent: 1, failed: [] });
  expect((await r.h.sql`select done_at from sync_requests where machine = ${r.main.machine}`)[0].done_at).toBeNull();
  await syncTick(r.main, { lastFull: null });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n");
  expect((await r.h.sql`select count(*)::int as n from sync_requests where done_at is null`)[0].n).toBe(0);
}, SLOW);

releaseTest("[SY21][X08] a vault's files and the zone's files sync with git-annex on every machine, and nothing else on the machine is synced; a machine without git-annex is warned of", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true);
  await syncRun(r.main);
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  for (const dir of [join(mine, "files"), join(mine, ZONE, "_files")]) { mkdirSync(dir, { recursive: true }); sh(dir, "init", "-q"); put(dir, "scan.pdf", `bytes in ${dir}`); }
  const log = join(attic.t.root, "annex.log");
  recordingAnnex(attic.t, log);
  // A folder outside the vaults, which the settings file names: it is never synced.
  const other = join(attic.t.root, "photos");
  mkdirSync(other);
  sh(other, "init", "-q");
  commit(other, "trip.md", "# Trip\n");
  settings(attic.t.home.settings, { syncFolders: [other] });
  // The retired, unsupported setting makes the file invalid: automatic work pauses until it is removed.
  expect(await syncRun(attic.deps)).toEqual({ off: true, copies: [] });
  expect(existsSync(log)).toBe(false);
  settings(attic.t.home.settings, { syncFolders: undefined });
  const run = await syncRun(attic.deps);
  expect(run.copies.map((c) => [c.state, c.reason])).toEqual([["ok", undefined], ["ok", undefined]]);
  const calls = readFileSync(log, "utf8");
  // Each copy's bytes go into its own bare repository in the Hub's home; git-annex never runs in a person's folder.
  for (const kind of ["vault", "zone"]) expect(calls).toContain(`${join(attic.t.home.root, "sync", "annex", `${kind}-${mara}.git`)} setkey `);
  expect(calls).not.toContain(mine);
  expect(calls).not.toContain(other);
  expect(sh(other, "log", "--format=%s")).toBe("Changed trip.md\n");
  expect(sh(other, "remote")).toBe("");
  // git-annex failing fails the copy with its reason, once there are bytes to keep.
  recordingAnnex(attic.t, log, 1);
  put(join(mine, "files"), "more.pdf", "more bytes");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonFiles" } });
  // Without git-annex on the machine, the check warns.
  rmSync(join(r.h.t.bin, "git-annex"));
  const checked = await runCheck({ home: r.h.t.home, tailscale: r.h.t.tailscale, clock: r.h.t.clock, machine: r.h.t.machine, log: r.h.t.log, programs: r.h.t.programs });
  expect(checked.findings.map((f) => f.kind)).toContain("annex-missing");
}, SLOW);

releaseTest("[SY05] the sync never waits for a harvest: it runs while the harvest writes its own branch, and the next run after Core merges it sends the harvest's changes", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  // A harvest on the main machine writes its own branch in a work folder of its own, kept in the git folder (HV33).
  const tree = join(r.vault(mara), ".git", "imprnt-branch", "1", "tree");
  sh(r.vault(mara), "worktree", "add", "-q", "-b", "harvest/1", tree);
  commit(tree, "wiki/life/plans.md", "# Plans\n");
  commit(vaultPath(attic.t.home, mara), "wiki/life/garden.md", "# Garden\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", sent: 1 });
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBe("# Garden\n");
  expect(read(vaultPath(attic.t.home, mara), "wiki/life/plans.md")).toBeNull();
  // The harvest ends: Core merges its branch into the vault. The next runs send it.
  sh(r.vault(mara), "merge", "-q", "--no-edit", "harvest/1");
  const sent = await syncRun(r.main);
  expect(sent.copies[0]).toMatchObject({ state: "ok" });
  expect(sent.copies[0]!.sent).toBeGreaterThan(0);
  await syncRun(attic.deps);
  expect(read(vaultPath(attic.t.home, mara), "wiki/life/plans.md")).toBe("# Plans\n");
  expect(sh(vaultPath(attic.t.home, mara), "branch", "--list", "harvest/*")).toBe("");
}, SLOW);

releaseTest("[SY20] while the chat's person's copy of the zone fails to sync on a machine, an answer that used shared notes says they may be out of date, with when that copy last synced; not for another person's copy, and not once it works again", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true);
  const sam = await r.person("Sam Okafor", "222", true);
  const zone = join(r.vault(mara), ZONE);
  const samZone = join(r.vault(sam), ZONE);
  await syncRun(r.main);
  r.h.t.clock.advance(60 * 60_000);
  // Sam's copy of the zone fails here; Mara's works.
  sh(samZone, "config", "filter.x.clean", "cat");
  await syncRun(r.main);
  const at = r.h.t.clock.now();
  await r.h.start();
  const general = (await r.h.sql`select place from chats where person = ${mara} and general`)[0].place;
  const staleLines = async () => (await r.h.said("discord", general)).filter((t) => t.includes("may be out of date")).map((t) => t.replace(/^-# /, ""));
  const ask = async (steps: Step[]) => {
    r.h.script({ steps });
    const m = r.h.discord.say(general, "111", "when was the boiler serviced?");
    for (let i = 0; i < 60 && (await r.h.message(m.id))?.delivered_at == null; i++) await r.h.run(1);
  };
  await ask([{ tool: "mcp__imprnt__search", input: { open: "household/house/boiler" } }, { text: "In 2025." }]);
  expect(await staleLines()).toEqual([]);
  // Then Mara's fails and Sam's works again: her answers name her copy's own last sync.
  r.h.t.clock.advance(2 * 60 * 60_000);
  sh(samZone, "config", "--unset", "filter.x.clean");
  sh(zone, "config", "filter.x.clean", "cat");
  await syncRun(r.main);
  const stale = line("lineSharedStale", { machine: r.h.t.machine, time: new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at) });
  // A turn that read a note of its own vault only gets no such line.
  await ask([{ tool: "mcp__imprnt__search", input: { open: "people/mara-lind" } }, { text: "Not in your notes." }]);
  expect(await staleLines()).toEqual([]);
  // Nor does a question that only has the shared folder's last name as an ordinary word.
  await ask([{ tool: "mcp__imprnt__search", input: { question: "who services the household boiler?" } }, { text: "Not in your notes." }]);
  expect(await staleLines()).toEqual([]);
  // Core names a shared note by its ID, its path inside the notes' folder.
  await ask([{ tool: "mcp__imprnt__search", input: { open: "household/house/boiler" } }, { text: "In 2025." }]);
  expect(await staleLines()).toEqual([stale]);
  // A question that names the shared folder itself, inside its words.
  await ask([{ tool: "mcp__imprnt__search", input: { question: `In ${ZONE} who services the boiler?` } }, { text: "In 2025." }]);
  expect(await staleLines()).toEqual([stale, stale]);
  sh(zone, "config", "--unset", "filter.x.clean");
  await syncRun(r.main);
  await ask([{ tool: "mcp__imprnt__search", input: { question: `What does ${ZONE}/house/boiler.md say?` } }, { text: "In 2025." }]);
  expect((await staleLines()).length).toBe(2);
}, SLOW);

test("[SY08][SY23] what throws in one copy's work fails that copy alone, with its warning, and the run goes on and answers its request; the sync's own folder behind a link is never written through", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  await r.person("Sam Okafor", "222");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const outside = join(attic.t.root, "outside");
  mkdirSync(outside);
  rmSync(join(attic.t.home.root, "sync"), { recursive: true, force: true });
  symlinkSync(outside, join(attic.t.home.root, "sync"));
  put(vaultPath(attic.t.home, mara), "wiki/life/garden.md", "# Garden\n");
  await r.h.sql`insert into sync_requests (machine, copy) values ('attic', null)`;
  await syncTick(attic.deps, { lastFull: null });
  const [q] = await r.h.sql`select done_at, result from sync_requests`;
  expect(q.result).toEqual({ sent: 0, taken: 0, failed: ["Mara Lind's vault", "Sam Okafor's vault"], unsynced: 2 });
  const rows = await r.h.sql`select copy, ok, failing_since from sync_copies where machine = 'attic' order by copy`;
  expect(rows.map((c: { ok: boolean; failing_since: Date | null }) => [c.ok, c.failing_since !== null])).toEqual([[false, true], [false, true]]);
  expect((await warnings(r.h.sql)).map((w) => said(w.what))).toEqual([`Mara Lind's vault ${line("syncFailedValue")} on Attic.`, `Sam Okafor's vault ${line("syncFailedValue")} on Attic.`]);
  expect(readdirSync(outside)).toEqual([]);
}, SLOW);

test("[SY23] a run that breaks still answers every request it took", async () => {
  const r = await syncRig();
  await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  // The store loses the table each copy's result is kept in, so the run breaks past any one copy.
  const admin = connect(r.h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try { await admin`drop table sync_copies cascade`; } finally { await admin.close(); }
  await r.h.sql`insert into sync_requests (machine, copy) values ('attic', null)`;
  await expect(syncTick(attic.deps, { lastFull: null })).rejects.toThrow();
  const [q] = await r.h.sql`select done_at, result from sync_requests`;
  expect(q.done_at).not.toBeNull();
  expect(q.result).toEqual({ broke: true, sent: 0, taken: 0, failed: [], unsynced: null });
}, SLOW);

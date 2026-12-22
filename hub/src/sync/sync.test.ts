import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone } from "../test-home.ts";
import { warnings } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { vaultPath } from "../home.ts";
import { syncedCopies } from "./copies.ts";
import { syncRun } from "./run.ts";
import { syncTick } from "./loop.ts";
import { clashed, commit, loggedGit, put, read, sh, syncRig, ZONE } from "./test-sync.ts";
import { said } from "./run.ts";
import { decide, follow } from "../chat/questions.ts";
import { answer } from "../mcp/server.ts";
import { keyOf } from "../machines/joined.ts";

afterEach(doneAll);

const SLOW = 120_000;
// The shared zone test syncs two vaults and two zones on two machines, notes and files, several rounds: about two minutes.
const ZONE_SLOW = 300_000;

/** The warnings on the Board, as people read them. */
async function shown(sql: Parameters<typeof warnings>[0]): Promise<string[]> {
  return (await warnings(sql)).map((w) => `${said(w.what)} ${said(w.todo)}`);
}

releaseTest("[SY01][SY03] every person's vault has a copy on an added machine, the other people's included; a run saves what agents wrote there, takes the main machine's changes and sends its own", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const sam = await r.person("Sam Okafor", "222");
  const attic = await r.added("attic");
  const fetched = await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  expect(fetched).toEqual({ copied: [`vault:${mara}`, `vault:${sam}`], failed: [] });
  const mine = vaultPath(attic.t.home, mara);
  expect(read(mine, "wiki/people/mara-lind.md")).toBe("# Mara Lind\n");
  expect(read(vaultPath(attic.t.home, sam), "wiki/people/sam-okafor.md")).toBe("# Sam Okafor\n");
  // An agent wrote a note on the attic and left it unsaved; the main machine saved one of its own meanwhile.
  put(mine, "wiki/life/garden.md", "# Garden\n\nTomatoes in bed 3.\n");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-123.\n");
  const run = await syncRun(attic.deps);
  expect(run.copies.find((c) => c.copy === `vault:${mara}`)).toMatchObject({ state: "ok", sent: 2, taken: 1 });
  expect(read(mine, "wiki/life/car.md")).toBe("# Car\n\nPlate KA-123.\n");
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBe("# Garden\n\nTomatoes in bed 3.\n");
  expect(sh(mine, "status", "--porcelain")).toBe("");
  expect(sh(r.vault(mara), "status", "--porcelain")).toBe("");
  expect(sh(mine, "log", "-1", "--format=%s")).toContain("Merge");
}, SLOW);

test("[SY06] a vault with no copy on a machine yet is skipped with no failure: no warning, and the run worked", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  const run = await syncRun(attic.deps);
  expect(run.copies).toEqual([{ copy: `vault:${mara}`, state: "skipped", sent: 0, taken: 0 }]);
  expect(existsSync(vaultPath(attic.t.home, mara))).toBe(false);
  expect(await warnings(r.h.sql)).toEqual([]);
  expect((await r.h.sql`select last_ok_at from sync_runs where machine = 'attic'`)[0].last_ok_at).not.toBeNull();
}, SLOW);

test("[SY07] a folder at a vault's place that holds another repository is never changed or sent, and the warning says so", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const sam = await r.person("Sam Okafor", "222");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  // Mara's place holds a repository of its own; Sam's names the right main machine but has a history of its own.
  const other = vaultPath(attic.t.home, mara);
  sh(other, "remote", "set-url", "hub", "http://127.0.0.1:9/elsewhere");
  put(other, "wiki/life/diary.md", "# Diary\n");
  const stranger = vaultPath(attic.t.home, sam);
  sh(stranger, "checkout", "-q", "--orphan", "other");
  sh(stranger, "commit", "-q", "-m", "another history");
  sh(stranger, "branch", "-q", "-M", "main");
  commit(r.vault(sam), "wiki/life/boat.md", "# Boat\n");
  put(stranger, "wiki/life/letters.md", "# Letters\n");
  const before = sh(stranger, "rev-parse", "HEAD");
  const run = await syncRun(attic.deps);
  expect(run.copies.map((c) => [c.copy, c.state, c.reason?.key])).toEqual([[`vault:${mara}`, "failed", "syncReasonOther"], [`vault:${sam}`, "failed", "syncReasonOther"]]);
  expect(sh(other, "status", "--porcelain", "-uall")).toBe("?? wiki/life/diary.md\n");
  expect(sh(stranger, "rev-parse", "HEAD")).toBe(before);
  // Nothing in it is saved or staged before it is known to be the vault, and no remote is added.
  expect(sh(stranger, "status", "--porcelain", "-uall")).toBe("?? wiki/life/letters.md\n");
  expect(sh(stranger, "remote")).toBe("hub\n");
  expect(read(r.vault(mara), "wiki/life/diary.md")).toBeNull();
  expect(sh(r.vault(sam), "log", "--format=%s")).not.toContain("another history");
  expect(await shown(r.h.sql)).toContain(`Mara Lind's vault failed to sync on Attic. Reason: ${line("syncReasonOther")} The sync tries again by itself, and this warning goes once a sync works.`);
}, SLOW);

releaseTest("[SY16] the sync never runs a program a vault's own git settings name: a vault whose settings name one is refused with that reason, and a hook never runs", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const sam = await r.person("Sam Okafor", "222");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const ran = join(attic.t.root, "ran");
  const filtered = vaultPath(attic.t.home, mara);
  sh(filtered, "config", "filter.secret.clean", `touch ${ran}`);
  put(filtered, "wiki/life/garden.md", "# Garden\n");
  // Hooks in the copy's own folder, which git would run on every commit, merge and push.
  const hooked = vaultPath(attic.t.home, sam);
  for (const hook of ["pre-commit", "post-commit", "post-merge", "pre-push", "reference-transaction"]) {
    writeFileSync(join(hooked, ".git", "hooks", hook), `#!/bin/sh\ntouch ${ran}-${hook}\n`, { mode: 0o755 });
  }
  put(hooked, "wiki/life/boat.md", "# Boat\n");
  commit(r.vault(sam), "wiki/life/car.md", "# Car\n");
  const run = await syncRun(attic.deps);
  expect(run.copies.map((c) => [c.copy, c.state, c.reason?.key ?? null])).toEqual([[`vault:${mara}`, "failed", "syncReasonProgram"], [`vault:${sam}`, "ok", null]]);
  expect(sh(filtered, "status", "--porcelain", "-uall")).toBe("?? wiki/life/garden.md\n");
  expect(read(r.vault(sam), "wiki/life/boat.md")).toBe("# Boat\n");
  expect(existsSync(ran)).toBe(false);
  for (const hook of ["pre-commit", "post-commit", "post-merge", "pre-push", "reference-transaction"]) expect(existsSync(`${ran}-${hook}`)).toBe(false);
  expect(await shown(r.h.sql)).toContain(`Mara Lind's vault failed to sync on Attic. Reason: ${line("syncReasonProgram")} The sync tries again by itself, and this warning goes once a sync works.`);
  // The main machine serves no copy whose settings name a program, and runs none of its hooks when one is pushed to.
  writeFileSync(join(r.vault(sam), ".git", "hooks", "post-receive"), `#!/bin/sh\ntouch ${ran}-receive\n`, { mode: 0o755 });
  put(hooked, "wiki/life/tent.md", "# Tent\n");
  expect((await syncRun(attic.deps)).copies[1]).toMatchObject({ state: "ok", sent: 1 });
  expect(existsSync(`${ran}-receive`)).toBe(false);
  sh(r.vault(sam), "config", "core.fsmonitor", "touch " + ran);
  put(hooked, "wiki/life/kite.md", "# Kite\n");
  expect((await syncRun(attic.deps)).copies[1]).toMatchObject({ state: "failed", reason: { key: "syncReasonFetch" } });
  expect(existsSync(ran)).toBe(false);
  sh(r.vault(sam), "config", "--unset", "core.fsmonitor");
  // A program named in a work tree's own settings (git-config, extensions.worktreeConfig) is refused as one in the
  // repository's file is.
  sh(filtered, "config", "--unset", "filter.secret.clean");
  sh(filtered, "config", "extensions.worktreeConfig", "true");
  sh(filtered, "config", "--worktree", "filter.secret.clean", `touch ${ran}`);
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonProgram" } });
  // A file system monitor the attic's own copy names never runs, not even to count what the refused copy holds.
  const monitor = join(attic.t.root, "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\ntouch ${ran}-monitor\n`, { mode: 0o755 });
  sh(hooked, "config", "core.fsmonitor", monitor);
  put(hooked, "wiki/life/sail.md", "# Sail\n");
  expect((await syncRun(attic.deps)).copies[1]).toMatchObject({ state: "failed", reason: { key: "syncReasonProgram" } });
  expect(existsSync(`${ran}-monitor`)).toBe(false);
  expect(existsSync(ran)).toBe(false);
}, SLOW);

releaseTest("[SY04] the sync never throws away a change: changes on both sides and changes not saved all end up on both copies, and it never resets, cleans or forces", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const log = join(attic.t.root, "git.log");
  loggedGit(attic.t, log);
  const mine = vaultPath(attic.t.home, mara);
  commit(mine, "wiki/life/garden.md", "# Garden\n\nBed 1.\n");
  put(mine, "wiki/life/shed.md", "# Shed\n");
  put(mine, "wiki/people/mara-lind.md", "# Mara Lind\n\nLikes tea.\n");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n");
  put(r.vault(mara), "wiki/life/bike.md", "# Bike\n");
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "ok" });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  for (const v of [mine, r.vault(mara)]) {
    expect(read(v, "wiki/life/garden.md")).toBe("# Garden\n\nBed 1.\n");
    expect(read(v, "wiki/life/shed.md")).toBe("# Shed\n");
    expect(read(v, "wiki/people/mara-lind.md")).toBe("# Mara Lind\n\nLikes tea.\n");
    expect(read(v, "wiki/life/car.md")).toBe("# Car\n");
    expect(read(v, "wiki/life/bike.md")).toBe("# Bike\n");
  }
  const ran = readFileSync(log, "utf8").trim().split("\n");
  expect(ran.some((l) => l.startsWith("push"))).toBe(true);
  for (const l of ran) expect(l).not.toMatch(/^(reset|clean|rebase|checkout|restore|stash)\b|--force|(^| )-f( |$)|\+HEAD|--hard/);
}, SLOW);

releaseTest("[SY14] when another machine sent first, the run takes that change and sends again, Send tries at most, and neither change is lost", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  // Each push of the attic finds another machine's change sent just before it, as a machine sending at the same moment.
  const ref = r.vault(mara);
  const body = `n=$(/bin/ls '${ref}/wiki/life' 2>/dev/null | /usr/bin/wc -l | /usr/bin/tr -d ' '); printf 'n%s\\n' "$n" > '${ref}/wiki/life/race-'"$n"'.md'; git -C '${ref}' add -A >/dev/null; git -C '${ref}' -c user.name=x -c user.email=x@x commit -qm race >/dev/null`;
  const race = `if [ "$1" = push ]; then ${body}; fi`;
  loggedGit(attic.t, join(attic.t.root, "git.log"), race);
  mkdirSync(join(ref, "wiki", "life"), { recursive: true });
  const mine = vaultPath(attic.t.home, mara);
  put(mine, "wiki/life/garden.md", "# Garden\n");
  writeFileSync(r.h.t.home.settings, JSON.stringify({ ...JSON.parse(readFileSync(r.h.t.home.settings, "utf8")), sendTries: 1 }));
  writeFileSync(attic.t.home.settings, readFileSync(r.h.t.home.settings));
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonKeptSending" } });
  expect(read(mine, "wiki/life/garden.md")).toBe("# Garden\n");
  expect(read(ref, "wiki/life/garden.md")).toBeNull();
  // With three tries, the second push lands after it took the first race's change.
  writeFileSync(attic.t.home.settings, JSON.stringify({ ...JSON.parse(readFileSync(r.h.t.home.settings, "utf8")), sendTries: 3 }));
  loggedGit(attic.t, join(attic.t.root, "git.log"), `if [ "$1" = push ] && [ ! -e '${attic.t.root}/raced' ]; then /usr/bin/touch '${attic.t.root}/raced'; ${body}; fi`);
  const run = (await syncRun(attic.deps)).copies[0]!;
  expect(run).toMatchObject({ state: "ok" });
  expect(read(ref, "wiki/life/garden.md")).toBe("# Garden\n");
  const races = sh(ref, "ls-files", "wiki/life").split("\n").filter((f) => f.includes("race-"));
  expect(races.length).toBe(2);
  for (const f of races) expect(existsSync(join(mine, f))).toBe(true);
}, SLOW);

test("[SY11] when two copies changed the index, the tag list or the review list, both sides' lines are kept, with no clash", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(mine, ".imprnt/index.md", "# Index\n\n- people/mara-lind\n- life/garden\n");
  commit(mine, ".imprnt/tags.md", "## Tags\n\ngarden\n");
  commit(r.vault(mara), ".imprnt/index.md", "# Index\n\n- people/mara-lind\n- life/car\n");
  commit(r.vault(mara), ".imprnt/tags.md", "## Tags\n\ncar\n");
  const run = await syncRun(attic.deps);
  expect(run.copies[0]).toMatchObject({ state: "ok", taken: 2 });
  for (const v of [mine, r.vault(mara)]) {
    expect(read(v, ".imprnt/index.md")).toBe("# Index\n\n- people/mara-lind\n- life/garden\n- life/car\n");
    expect(read(v, ".imprnt/tags.md")).toBe("## Tags\n\ngarden\ncar\n");
  }
  expect(await r.h.sql`select 1 from questions`).toEqual([]);
}, SLOW);

releaseTest("[SY24] conflicting versions of one note are merged by an agent on the machine, on the household's default setup; code checks nothing is lost, and the line has Undo, which brings both versions back", async () => {
  const { r, mara, attic, mine } = await clashed();
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125, changed from KA-124.\n" }] });
  const run = await syncRun(attic.deps);
  expect(run.copies[0]).toMatchObject({ state: "ok", taken: 1 });
  expect(read(mine, "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125, changed from KA-124.\n");
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125, changed from KA-124.\n");
  // One turn of the household's default setup, given both versions.
  const calls = attic.t.engines.calls();
  expect(calls.length).toBe(1);
  expect(calls[0]!.engine).toBe("claude-code");
  expect(calls[0]!.args.join(" ") + calls[0]!.stdin).toContain("Plate KA-124.");
  expect(calls[0]!.args.join(" ") + calls[0]!.stdin).toContain("Plate KA-125.");
  // The agent has no tool that writes a vault: no MCP server at all.
  expect((calls[0]!.config as { mcp: Record<string, unknown> }).mcp).toEqual({});
  const [q] = await r.h.sql`select * from questions where kind = 'sync-merge'`;
  expect(q.shows).toBe(`Merged conflicting versions of Car, changed on Attic and ${r.h.t.machine}.`);
  expect(q.buttons.map((b: { label: string }) => b.label)).toEqual(["Undo", line("buttonWithdraw")]);
  expect((await r.h.sql`select person from chats where id = ${q.chat}`)[0].person).toBe(mara);
  // Only the sync asks this kind: an agent's Ask cannot name a commit for Undo to revert.
  const asked = await answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask", arguments: { action: { kind: "sync-merge", copy: `vault:${mara}`, commit: "HEAD", notes: [], shows: "Undo this?" } } } },
    { home: r.h.t.home, chat: Number(q.chat), person: mara, clock: r.h.t.clock }) as { result: { content: { type: string; text: string }[]; isError: boolean } };
  expect(asked.result).toEqual({ content: [{ type: "text", text: line("mcpAskOwnTool", { kind: "sync-merge" }) }], isError: true });
  // Undo on the main machine reverts the merge: both versions are back in the note, and the sync stops on it there.
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock };
  const o = await decide(deps, Number(q.id), Number(q.version), 0, mara, r.h.t.clock.now());
  expect(o.decided).toBe(true);
  if (o.decided) await follow(deps, o.row);
  // Its line is edited again once the merge is undone, and says so (AP15).
  const { questionView } = await import("../chat/questions.ts");
  const undone = (await r.h.sql`select q.*, p.name as by_name from questions q left join people p on p.id = q.by_person where q.id = ${q.id}`)[0];
  expect(Number(undone.version)).toBeGreaterThan(Number(q.version));
  expect(questionView(undone, "UTC").lead).toBe("Undone");
  const back = read(r.vault(mara), "wiki/life/car.md")!;
  expect(back).toContain("Plate KA-124.");
  expect(back).toContain("Plate KA-125.");
  expect((await syncRun(r.main)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  expect(await shown(r.h.sql)).toContain(`Mara Lind's vault: conflicting versions of Car Ask an agent on ${r.h.t.machine} to merge the two versions of Car in Mara Lind's vault. The next sync sends it.`);
}, SLOW);

releaseTest("[SY12][SY13] a merge code refuses stops the sync on that vault, both versions stay in the note and the Board names it; once the note holds one version the next run carries on by itself", async () => {
  const { r, mara, attic, mine } = await clashed();
  // The agent's merge drops the main machine's plate: refused.
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Car\n\nPlate KA-125.\n" }] });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  const note = read(mine, "wiki/life/car.md")!;
  expect(note).toContain("Plate KA-124.");
  expect(note).toContain("Plate KA-125.");
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-124.\n");
  expect(await shown(r.h.sql)).toContain("Mara Lind's vault: conflicting versions of Car Ask an agent on Attic to merge the two versions of Car in Mara Lind's vault. The next sync sends it.");
  expect(sh(mine, "status", "--porcelain")).toBe("");
  // The next run stops again, and asks no agent: the note still holds both versions.
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  expect(attic.t.engines.calls().length).toBe(1);
  // Another failure meanwhile, and its end, forget nothing: the note still holds both versions, so the sync still stops.
  sh(mine, "config", "filter.x.clean", "cat");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonProgram" } });
  sh(mine, "config", "--unset", "filter.x.clean");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", clash: ["wiki/life/car.md"] });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-124.\n");
  // A person had an agent merge it: the next run sends it, and the warning goes.
  put(mine, "wiki/life/car.md", "# Car\n\nPlate KA-125, before KA-124.\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-125, before KA-124.\n");
  expect(await warnings(r.h.sql)).toEqual([]);
  // Nobody ran a git step: the copy is not left half way through anything.
  expect(existsSync(join(mine, ".git", "MERGE_HEAD"))).toBe(false);
}, SLOW);

/** Writes settings into a machine's settings file, beside what it holds. */
function settings(file: string, changes: Record<string, unknown>): void {
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...changes }));
}

test("[SY17] one run keeps one copy Longest run on one copy at most: then its git work there stops, the copy fails, and the next run carries on", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  settings(attic.t.home.settings, { longestRun: 5 });
  // The main machine's Board takes the request and never answers it.
  const stall = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
  onDone(async () => { stall.stop(true); });
  const joined = JSON.parse(readFileSync(join(attic.t.home.root, "household.json"), "utf8"));
  writeFileSync(join(attic.t.home.root, "household.json"), JSON.stringify({ ...joined, board: stall.port }));
  const mine = vaultPath(attic.t.home, mara);
  put(mine, "wiki/life/garden.md", "# Garden\n");
  const running = syncRun(attic.deps);
  await Bun.sleep(500);
  r.h.t.clock.advance(4 * 60_000);
  await Bun.sleep(300);
  r.h.t.clock.advance(60_000);
  const run = await running;
  expect(run.copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonTime" } });
  expect(await shown(r.h.sql)).toContain(`Mara Lind's vault failed to sync on Attic. Reason: ${line("syncReasonTime")} The sync tries again by itself, and this warning goes once a sync works.`);
  // What the agent wrote is left where it is: nothing is saved before the copy is known to be the vault, and the next
  // run, with the Board answering, saves and sends it.
  expect(read(mine, "wiki/life/garden.md")).toBe("# Garden\n");
  writeFileSync(join(attic.t.home.root, "household.json"), JSON.stringify(joined));
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", sent: 1 });
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBe("# Garden\n");
  expect(await warnings(r.h.sql)).toEqual([]);
}, SLOW);

releaseTest("[SY18] the shared zone syncs like a vault, in every person's vault: one run on each machine brings a change to every copy, and the vaults never take it in", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111", true);
  const sam = await r.person("Sam Okafor", "222", true);
  expect((await syncRun(r.main)).copies.filter((c) => c.copy.startsWith("zone")).map((c) => c.state)).toEqual(["ok", "ok"]);
  const attic = await r.added("attic");
  const fetched = await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  expect(fetched.failed).toEqual([]);
  const zones = [join(r.vault(mara), ZONE), join(r.vault(sam), ZONE), join(vaultPath(attic.t.home, mara), ZONE), join(vaultPath(attic.t.home, sam), ZONE)];
  commit(zones[2]!, "house/boiler.md", "# Boiler\n\nServiced in 2025 and 2026.\n");
  commit(zones[1]!, "house/roof.md", "# Roof\n");
  await syncRun(attic.deps);
  await syncRun(r.main);
  await syncRun(attic.deps);
  for (const z of zones) {
    expect(read(z, "house/boiler.md")).toBe("# Boiler\n\nServiced in 2025 and 2026.\n");
    expect(read(z, "house/roof.md")).toBe("# Roof\n");
  }
  // The vaults leave the zone out: it is a repository of its own.
  for (const v of [r.vault(mara), vaultPath(attic.t.home, sam)]) expect(sh(v, "ls-files", ZONE)).toBe("");
  // Two people change the same line of a shared note: it is merged as a note is, with the line to every person.
  commit(zones[0]!, "house/boiler.md", "# Boiler\n\nServiced in 2027.\n");
  commit(zones[3]!, "house/boiler.md", "# Boiler\n\nServiced in 2028.\n");
  await syncRun(r.main);
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Boiler\n\nServiced in 2028, after 2027.\n" }] });
  const run = await syncRun(attic.deps);
  expect(run.copies.find((c) => c.copy === `zone:${sam}`)).toMatchObject({ state: "ok" });
  const asked = await r.h.sql`select q.shows, c.person from questions q join chats c on c.id = q.chat where q.kind = 'sync-merge' order by c.person`;
  expect(asked.map((q: { person: number }) => q.person)).toEqual([mara, sam]);
  await syncRun(r.main);
  for (const z of zones) expect(read(z, "house/boiler.md")).toBe("# Boiler\n\nServiced in 2028, after 2027.\n");
}, ZONE_SLOW);

test("[SY08][SY15] a failed copy is a warning naming the vault and the machine until a run works; after Notice after the person's General gets one line, and another only after a run worked", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  const broken = () => sh(mine, "config", "diff.secret.textconv", "cat");
  const mended = () => sh(mine, "config", "--unset", "diff.secret.textconv");
  // As the person reads them: a Hub line without the -# its platform shows it small with.
  const lines = async () => (await r.h.sql`select p.text, c.person from posts p join chats c on c.id = p.chat where p.kind = 'lineSyncFailing' order by p.id`).map((p: { text: string }) => p.text.replace(/^-# /gm, ""));
  broken();
  await syncRun(attic.deps);
  const warned = `Mara Lind's vault failed to sync on Attic. Reason: ${line("syncReasonProgram")} The sync tries again by itself, and this warning goes once a sync works.`;
  expect(await shown(r.h.sql)).toEqual([warned]);
  r.h.t.clock.advance(29 * 60_000);
  await syncRun(attic.deps);
  expect(await lines()).toEqual([]);
  r.h.t.clock.advance(2 * 60_000);
  await syncRun(attic.deps);
  const said = `syncing Mara Lind's vault on Attic has failed for 31 minutes: ${line("syncReasonProgram")} New notes stay on that machine until it works.`;
  expect(await lines()).toEqual([said]);
  expect((await r.h.sql`select c.person from posts p join chats c on c.id = p.chat where p.kind = 'lineSyncFailing'`)[0].person).toBe(mara);
  r.h.t.clock.advance(60 * 60_000);
  await syncRun(attic.deps);
  expect(await lines()).toEqual([said]);
  // A run that works ends the warning; the next failure waits Notice after again for its one line.
  mended();
  await syncRun(attic.deps);
  expect(await warnings(r.h.sql)).toEqual([]);
  broken();
  await syncRun(attic.deps);
  r.h.t.clock.advance(31 * 60_000);
  await syncRun(attic.deps);
  expect((await lines()).length).toBe(2);
}, SLOW);

test("[SY01] the main machine's copies go only to a joined machine proving itself with its key: no key, a wrong key or a retired machine's key fetch and send nothing", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  const base = `http://127.0.0.1:${r.board.port}/git/vault/${mara}`;
  const basic = (who: string, key: string) => ({ authorization: `Basic ${Buffer.from(`${who}:${key}`).toString("base64")}` });
  const ask = async (headers: Record<string, string>) => [
    (await fetch(`${base}/info/refs?service=git-upload-pack`, { headers })).status,
    (await fetch(`${base}/info/refs?service=git-receive-pack`, { headers })).status,
    (await fetch(`${base}/git-receive-pack`, { method: "POST", headers: { ...headers, "content-type": "application/x-git-receive-pack-request" }, body: "0000" })).status,
  ];
  expect(await ask({})).toEqual([401, 401, 401]);
  expect(await ask(basic("attic", "0".repeat(64)))).toEqual([401, 401, 401]);
  expect(await ask(basic("attic", keyOf(attic.t.home)))).toEqual([200, 200, 200]);
  await r.h.sql`update machines set state = 'retired' where machine = 'attic'`;
  expect(await ask(basic("attic", keyOf(attic.t.home)))).toEqual([401, 401, 401]);
  expect((await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic")).copied).toEqual([]);
  expect(existsSync(vaultPath(attic.t.home, mara))).toBe(false);
}, SLOW);

releaseTest("[SY03] vaults with many changes on both sides sync: every change of each side reaches the other", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  for (let i = 0; i < 60; i++) {
    commit(mine, `wiki/life/attic-${i}.md`, `# Attic ${i}\n\n${"A line of the attic's note. ".repeat(40)}\n`);
    commit(r.vault(mara), `wiki/life/main-${i}.md`, `# Main ${i}\n\n${"A line of the main machine's note. ".repeat(40)}\n`);
  }
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok", taken: 60 });
  for (let i = 0; i < 60; i++) {
    expect(existsSync(join(mine, `wiki/life/main-${i}.md`))).toBe(true);
    expect(existsSync(join(r.vault(mara), `wiki/life/attic-${i}.md`))).toBe(true);
  }
}, SLOW);

releaseTest("[SY04] a send the main machine refuses, while its copy holds changes it has not saved, loses nothing: it asks the main machine to save them, and the next run sends", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  put(r.vault(mara), "wiki/people/mara-lind.md", "# Mara Lind\n\nLikes tea.\n");
  put(mine, "wiki/life/garden.md", "# Garden\n");
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "failed", reason: { key: "syncReasonMainBusy" } });
  expect(read(r.vault(mara), "wiki/people/mara-lind.md")).toBe("# Mara Lind\n\nLikes tea.\n");
  expect((await r.h.sql`select machine, copy from sync_requests`)).toEqual([{ machine: r.h.t.machine, copy: `vault:${mara}` }]);
  await syncTick(r.main, { lastFull: r.h.t.clock.now().getTime() });
  expect((await syncRun(attic.deps)).copies[0]).toMatchObject({ state: "ok" });
  for (const v of [mine, r.vault(mara)]) {
    expect(read(v, "wiki/people/mara-lind.md")).toBe("# Mara Lind\n\nLikes tea.\n");
    expect(read(v, "wiki/life/garden.md")).toBe("# Garden\n");
  }
}, SLOW);

/** A process id that has ended: a Hub killed mid-sync by a power cut or a service manager's SIGKILL. */
function deadPid(): number {
  return Bun.spawnSync(["true"]).pid;
}

releaseTest("[SY04][X31] a vault lock left by a killed process is taken over at the next run, on an added machine's copy and in the main machine's vault; one held by a running process stays busy", async () => {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  const sam = await r.person("Sam Okafor", "222");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const samAttic = vaultPath(attic.t.home, sam);
  const samLock = join(samAttic, ".git", "imprnt.lock");
  // A running process holds the attic's copy of Sam's vault: nothing is merged there.
  writeFileSync(samLock, String(process.ppid));
  commit(r.vault(sam), "wiki/life/bike.md", "# Bike\n");
  await syncRun(attic.deps);
  expect(read(samAttic, "wiki/life/bike.md")).toBeNull();
  expect(readFileSync(samLock, "utf8")).toBe(String(process.ppid));
  // That process was killed: its lock is taken over and the note arrives at the next run, the lock gone after it.
  writeFileSync(samLock, String(deadPid()));
  await syncRun(attic.deps);
  expect(read(samAttic, "wiki/life/bike.md")).toBe("# Bike\n");
  expect(existsSync(samLock)).toBe(false);
  // The same in the main machine's vault, the reference an added machine sends to.
  const maraLock = join(r.vault(mara), ".git", "imprnt.lock");
  writeFileSync(maraLock, String(deadPid()));
  commit(vaultPath(attic.t.home, mara), "wiki/life/garden.md", "# Garden\n");
  await syncRun(attic.deps);
  await syncRun(r.main);
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBe("# Garden\n");
  expect(existsSync(maraLock)).toBe(false);
}, SLOW);

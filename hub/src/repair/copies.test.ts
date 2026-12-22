import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { decide, follow } from "../chat/questions.ts";
import { accountCore } from "../prerequisites.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { sharedFolder, syncedCopies, zoneReference } from "../sync/copies.ts";
import { addOnePerson, makeVault } from "../chat/people.ts";
import { chatHome } from "../chat/test-chats.ts";
import { connect } from "../store/postgres.ts";
import { ADMIN_LOGIN, machineLogin, vaultPath } from "../home.ts";
import { ensureLogin, grantLogin, quiet } from "../install.ts";
import { setAccess } from "../machines/join.ts";
import { commit, put, read, sh, syncRig } from "../sync/test-sync.ts";
import { doneAll } from "../test-home.ts";
import { rigOf } from "./test-repair.ts";
import { runCore } from "../zone/core.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 180_000;

/** Repair opens its own update-lock connection, as the real supervisor does on a joined machine. */
async function copiesRig() {
  const r = await syncRig({ listen: "127.0.0.1" });
  const added = r.added;
  r.added = async (name) => {
    const a = await added(name);
    const admin = connect(r.h.t.home, ADMIN_LOGIN, undefined, 1);
    try {
      await quiet(admin);
      await ensureLogin(a.t.home, admin, machineLogin(name));
      await grantLogin(admin, machineLogin(name));
      await setAccess(r.h.t.home, admin, machineLogin(name), "127.0.0.1", true);
    } finally { await admin.close(); }
    return a;
  };
  return r;
}

/** Git as a person runs it, which may fail: a cherry-pick that stops on a clash does. */
function git(dir: string, ...args: string[]): number {
  const env = { HOME: dir, PATH: "/usr/bin:/bin:/opt/homebrew/bin", GIT_AUTHOR_NAME: "Mara Lind", GIT_AUTHOR_EMAIL: "mara@example.invalid", GIT_COMMITTER_NAME: "Mara Lind", GIT_COMMITTER_EMAIL: "mara@example.invalid" };
  return Bun.spawnSync([Bun.which("git")!, ...args], { cwd: dir, env, stdout: "ignore", stderr: "ignore" }).exitCode;
}

test("[SR08] a vault copy missing on a machine is made by its install step; a copy that is there, however wrong it looks, is never replaced", async () => {
  const r = await copiesRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  const rig = rigOf(attic.t, r.h.sql);
  const mine = vaultPath(attic.t.home, mara);
  const pass = async () => { attic.t.clock.advance(61 * 60_000); await rig.pass(); };
  // With Install steps off it is left missing, and the Board says so.
  saveSettings(attic.t.home.settings, { installSteps: "off" }, readSettings(attic.t.home.settings).version);
  await pass();
  expect(existsSync(mine)).toBe(false);
  expect((await rig.warnings()).filter((w) => w.kind === "repair-off").map((w) => w.text)).toEqual([line("repairPermissionOff", { Problem: "Mara Lind's vault is missing on Attic", repair: "create Mara Lind's vault" })]);
  saveSettings(attic.t.home.settings, { installSteps: "on" }, readSettings(attic.t.home.settings).version);
  await pass();
  expect(read(mine, "wiki/people/mara-lind.md")).toBe("# Mara Lind\n");
  expect((await rig.history()).filter((h) => lineLike("repairWorked").test(h))).toEqual([expect.stringContaining("Mara Lind's vault is missing on Attic, repaired by choosing to create Mara Lind's vault.")]);
  // A copy that exists and looks wrong, its git gone and a file of its own in it, stays exactly as it is.
  rmSync(join(mine, ".git"), { recursive: true });
  put(mine, "wiki/odd.md", "# Odd\n");
  await pass();
  expect(existsSync(join(mine, ".git"))).toBe(false);
  expect(read(mine, "wiki/odd.md")).toBe("# Odd\n");
  expect((await rig.history()).filter((h) => lineLike("repairWorked").test(h)).length).toBe(1);
}, SLOW);

/** A copy of Mara's on the attic with its own commit, the main machine's commit it lacks, and a merge of its own left half done on a clash. */
async function brokenMerge() {
  const r = await copiesRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(mine, "wiki/life/garden.md", "# Garden\n\nTomatoes in bed 3.\n");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-123.\n");
  sh(mine, "checkout", "-q", "-b", "side", "HEAD~1");
  commit(mine, "wiki/life/garden.md", "# Garden\n\nBeans in bed 4.\n");
  sh(mine, "checkout", "-q", "main");
  expect(git(mine, "merge", "--no-edit", "side")).not.toBe(0);
  expect(existsSync(join(mine, ".git", "MERGE_HEAD"))).toBe(true);
  return { r, mara, attic, mine };
}

/** A copy as git itself sees it: where its lines are, what is half done, what is staged or changed, and its files. */
function gitView(dir: string) {
  return {
    refs: sh(dir, "show-ref", "--head"), unmerged: sh(dir, "ls-files", "-u"), status: sh(dir, "status", "--porcelain", "--untracked-files=all"),
    half: ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].filter((f) => existsSync(join(dir, ".git", f))),
    garden: read(dir, "wiki/life/garden.md"),
  };
}

releaseTest("[SR35] a copy with a commit the others lack and a merge left half done: snapshotted, its clash merged by the merge agent with nothing lost, published as one commit whose Undo brings back the other copies as they were before it", async () => {
  const { r, mara, attic, mine } = await brokenMerge();
  const main = r.vault(mara);
  const mainBefore = sh(main, "rev-parse", "HEAD").trim();
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Garden\n\nTomatoes in bed 3. Beans in bed 4.\n" }] });
  const rig = rigOf(attic.t, r.h.sql, { turn: attic.deps.turn!, runner: attic.deps.runner! });
  attic.t.clock.advance(61 * 60_000);
  await rig.pass();
  // The merge agent merged the clash, and code accepted it; no conflict marker went anywhere.
  expect(attic.t.engines.calls().length).toBe(1);
  expect(existsSync(join(mine, ".git", "MERGE_HEAD"))).toBe(false);
  expect(read(main, "wiki/life/garden.md")).toBe("# Garden\n\nTomatoes in bed 3. Beans in bed 4.\n");
  expect(read(mine, "wiki/life/car.md")).toBe("# Car\n\nPlate KA-123.\n");
  expect(sh(mine, "status", "--porcelain")).toBe("");
  // One commit of the repair's own: the copy's commit came with it, and no commit anywhere holds both versions.
  const published = sh(main, "rev-list", `${mainBefore}..HEAD`).trim().split("\n");
  expect(published.length).toBe(2);
  expect(published.filter((x) => sh(main, "log", "-1", "--format=%ae", x).trim() === "hub@imprnt.invalid")).toEqual([published[0]!]);
  for (const x of published) expect(Bun.spawnSync(["git", "grep", "-q", "^<<<<<<<", x], { cwd: main }).exitCode).toBe(1);
  // The snapshot holds the copy as it was, the unfinished merge included.
  const snaps = join(attic.t.home.root, "repair", "snapshots");
  expect(readdirSync(snaps).length).toBe(1);
  expect(existsSync(join(snaps, readdirSync(snaps)[0]!, ".git", "MERGE_HEAD"))).toBe(true);
  // One line with Undo in Mara's General, the repair's own.
  const qs = await r.h.sql`select * from questions where kind = 'sync-merge' and person = ${mara}`;
  expect(qs.length).toBe(1);
  expect(qs[0].shows).toBe(line("repairCopyMerged", { Vault: "Mara Lind's vault", machine: "Attic" }));
  expect(qs[0].buttons.map((b: { label: string }) => b.label)).toContain(line("buttonUndo"));
  expect((await rig.history()).filter((h) => h.includes(`repaired by choosing to ${line("repairMergeCopy", { vault: "Mara Lind's vault" })}.`))).toHaveLength(1);
  // Undo: the other copies as they were before the repair, never a note holding two versions.
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock, programs: r.h.t.programs };
  const o = await decide(deps, Number(qs[0].id), Number(qs[0].version), 0, mara, r.h.t.clock.now());
  expect(o.decided).toBe(true);
  if (o.decided) await follow(deps, o.row);
  expect(sh(main, "diff", "--stat", mainBefore, "HEAD")).toBe("");
  expect(read(main, "wiki/life/garden.md")).toBeNull();
}, SLOW);

releaseTest("[SR35] a step that fails once the operation is ended, the agent's merge or the send, leaves the copy exactly as it was, and the warning stays", async () => {
  const { r, mara, attic, mine } = await brokenMerge();
  const main = r.vault(mara);
  const was = gitView(mine);
  const mainWas = gitView(main);
  // The agent answers out of its shape: no merge, so nothing of the repair stays.
  attic.t.engines.script({ steps: [{ text: "I would rather not." }] });
  const rig = rigOf(attic.t, r.h.sql, { turn: attic.deps.turn!, runner: attic.deps.runner! });
  for (const m of [61, 5, 30]) { attic.t.clock.advance(m * 60_000); await rig.pass(); }
  expect(attic.t.engines.calls().length).toBe(3);
  expect(gitView(mine)).toEqual(was);
  expect(gitView(main)).toEqual(mainWas);
  expect((await rig.warnings()).filter((w) => w.kind === "repair-failed").map((w) => w.text)).toEqual([line("repairLastFailed", { Problem: line("problemDiverged", { vault: "Mara Lind's vault", machine: "Attic" }), repair: line("repairMergeCopy", { vault: "Mara Lind's vault" }), n: "3", cause: line("repairCauseMerge") })]);
  // The agent merges now, but the main machine's copy is held by another writer, so the send is refused.
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Garden\n\nTomatoes in bed 3. Beans in bed 4.\n" }] });
  writeFileSync(join(main, ".git", "imprnt.lock"), "1");
  attic.t.clock.advance(61 * 60_000);
  await rig.pass();
  expect(attic.t.engines.calls().length).toBe(4);
  expect(gitView(mine)).toEqual(was);
  rmSync(join(main, ".git", "imprnt.lock"));
  expect(gitView(main)).toEqual(mainWas);
  expect((await rig.warnings()).filter((w) => w.kind === "repair-failed").length).toBe(1);
  expect(existsSync(join(attic.t.home.root, "repair", "snapshots")) ? readdirSync(join(attic.t.home.root, "repair", "snapshots")) : []).toEqual([]);
  expect(await r.h.sql`select 1 from questions where kind = 'sync-merge'`).toEqual([]);
}, SLOW);

test("[SR35] a clash a person already began to settle, its markers still there and a line added, is left exactly as it is, with its warning", async () => {
  const { r, attic, mine } = await brokenMerge();
  const garden = join(mine, "wiki/life/garden.md");
  writeFileSync(garden, readFileSync(garden, "utf8") + "Weeded on Sunday.\n");
  const before = readFileSync(garden, "utf8");
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Garden\n\nTomatoes in bed 3. Beans in bed 4.\n" }] });
  const rig = rigOf(attic.t, r.h.sql, { turn: attic.deps.turn!, runner: attic.deps.runner! });
  for (const m of [61, 5, 30]) { attic.t.clock.advance(m * 60_000); await rig.pass(); }
  expect(readFileSync(garden, "utf8")).toBe(before);
  expect(existsSync(join(mine, ".git", "MERGE_HEAD"))).toBe(true);
  expect(attic.t.engines.calls()).toEqual([]);
  expect((await rig.warnings()).filter((w) => w.kind === "repair-failed").length).toBe(1);
}, SLOW);

releaseTest("[SR35] with no clash left, the repair's own line with Undo; Undo takes back the repaired copy's side on the others", async () => {
  const r = await copiesRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(mine, "wiki/life/garden.md", "# Garden\n\nTomatoes in bed 3.\n");
  commit(r.vault(mara), "wiki/life/car.md", "# Car\n\nPlate KA-123.\n");
  // A pick stopped before its commit: nothing to settle, the change kept as it stands.
  sh(mine, "checkout", "-q", "-b", "side");
  commit(mine, "wiki/life/shed.md", "# Shed\n");
  sh(mine, "checkout", "-q", "main");
  expect(git(mine, "cherry-pick", "--no-commit", "side")).toBe(0);
  writeFileSync(join(mine, ".git", "CHERRY_PICK_HEAD"), sh(mine, "rev-parse", "side"));
  const rig = rigOf(attic.t, r.h.sql, { turn: attic.deps.turn!, runner: attic.deps.runner! });
  attic.t.clock.advance(61 * 60_000);
  await rig.pass();
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBe("# Garden\n\nTomatoes in bed 3.\n");
  expect(read(r.vault(mara), "wiki/life/shed.md")).toBe("# Shed\n");
  const q = (await r.h.sql`select * from questions where kind = 'sync-merge' and person = ${mara}`)[0];
  expect(q.shows).toBe(line("repairCopyMerged", { Vault: "Mara Lind's vault", machine: "Attic" }));
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock, programs: r.h.t.programs };
  const o = await decide(deps, Number(q.id), Number(q.version), 0, mara, r.h.t.clock.now());
  expect(o.decided).toBe(true);
  if (o.decided) await follow(deps, o.row);
  expect((await r.h.sql`select snapshot from questions where id = ${q.id}`)[0].snapshot).toBe("undone");
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBeNull();
  expect(read(r.vault(mara), "wiki/life/car.md")).toBe("# Car\n\nPlate KA-123.\n");
}, SLOW);

releaseTest("[SR35] a pick stopped on a clash goes to the merge agent from the pick's own two sides; while another writer holds the vault, the copy is left exactly as it is and the warning stays", async () => {
  const r = await copiesRig();
  const mara = await r.person("Mara Lind", "111");
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(attic.t.home, mara);
  commit(mine, "wiki/life/garden.md", "# Garden\n\nTomatoes.\n");
  sh(mine, "checkout", "-q", "-b", "side", "HEAD~1");
  commit(mine, "wiki/life/garden.md", "# Garden\n\nBeans.\n");
  const side = sh(mine, "rev-parse", "HEAD").trim();
  sh(mine, "checkout", "-q", "main");
  expect(git(mine, "cherry-pick", side)).not.toBe(0);
  const before = readFileSync(join(mine, "wiki/life/garden.md"), "utf8");
  attic.t.engines.script({ steps: [{ text: "MERGED\n# Garden\n\nTomatoes. Beans.\n" }] });
  const rig = rigOf(attic.t, r.h.sql, { turn: attic.deps.turn!, runner: attic.deps.runner! });
  // Another writer holds the vault: the repair waits for it and changes nothing, no snapshot at any try.
  writeFileSync(join(mine, ".git", "imprnt.lock"), "1");
  for (const m of [61, 5, 30]) { attic.t.clock.advance(m * 60_000); await rig.pass(); }
  expect(existsSync(join(mine, ".git", "CHERRY_PICK_HEAD"))).toBe(true);
  expect(readFileSync(join(mine, "wiki/life/garden.md"), "utf8")).toBe(before);
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBeNull();
  expect(existsSync(join(attic.t.home.root, "repair", "snapshots")) ? readdirSync(join(attic.t.home.root, "repair", "snapshots")) : []).toEqual([]);
  expect((await rig.warnings()).filter((w) => w.kind === "repair-failed").map((w) => w.text)).toEqual([line("repairLastFailed", { Problem: line("problemDiverged", { vault: "Mara Lind's vault", machine: "Attic" }), repair: line("repairMergeCopy", { vault: "Mara Lind's vault" }), n: "3", cause: line("repairCauseUnfinished") })]);
  expect(attic.t.engines.calls()).toEqual([]);
  // Let go: the pick ends, its clash merged by the agent from both sides as the pick's stages held them, and sent.
  rmSync(join(mine, ".git", "imprnt.lock"));
  attic.t.clock.advance(61 * 60_000);
  await rig.pass();
  expect(existsSync(join(mine, ".git", "CHERRY_PICK_HEAD"))).toBe(false);
  const asked = attic.t.engines.calls();
  expect(asked.length).toBe(1);
  expect(asked[0]!.stdin).toContain("Tomatoes.");
  expect(asked[0]!.stdin).toContain("Beans.");
  expect(read(r.vault(mara), "wiki/life/garden.md")).toBe("# Garden\n\nTomatoes. Beans.\n");
  expect((await rig.warnings()).filter((w) => w.kind === "repair-failed")).toEqual([]);
}, SLOW);

test("[SR35] the main machine's own vault, a rebase stopped on a clash: carried on to its end on its own branch, the clash merged by the merge agent", async () => {
  const r = await copiesRig();
  const mara = await r.person("Mara Lind", "111");
  const v = r.vault(mara);
  commit(v, "wiki/life/garden.md", "# Garden\n\nTomatoes.\n");
  sh(v, "checkout", "-q", "-b", "side", "HEAD~1");
  commit(v, "wiki/life/garden.md", "# Garden\n\nBeans.\n");
  sh(v, "checkout", "-q", "main");
  expect(git(v, "rebase", "side")).not.toBe(0);
  expect(existsSync(join(v, ".git", "rebase-merge")) || existsSync(join(v, ".git", "rebase-apply"))).toBe(true);
  r.h.t.engines.script({ steps: [{ text: "MERGED\n# Garden\n\nTomatoes. Beans.\n" }] });
  const rig = rigOf(r.h.t, r.h.sql, { turn: r.main.turn!, runner: r.main.runner! });
  r.h.t.clock.advance(61 * 60_000);
  await rig.pass();
  expect(existsSync(join(v, ".git", "rebase-merge")) || existsSync(join(v, ".git", "rebase-apply"))).toBe(false);
  expect(sh(v, "symbolic-ref", "--short", "HEAD").trim()).toBe("main");
  expect(read(v, "wiki/life/garden.md")).toBe("# Garden\n\nTomatoes. Beans.\n");
  expect(r.h.t.engines.calls().length).toBe(1);
  expect((await rig.history()).filter((h) => h.includes(`repaired by choosing to ${line("repairMergeCopy", { vault: "Mara Lind's vault" })}.`))).toHaveLength(1);
  // Its one line's Undo brings the vault back to its own line as it stood before the repair, never to both versions.
  const q = (await r.h.sql`select * from questions where kind = 'sync-merge' and person = ${mara}`)[0];
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock, programs: r.h.t.programs };
  const o = await decide(deps, Number(q.id), Number(q.version), 0, mara, r.h.t.clock.now());
  expect(o.decided).toBe(true);
  if (o.decided) await follow(deps, o.row);
  expect(read(v, "wiki/life/garden.md")).toBe("# Garden\n\nTomatoes.\n");
}, SLOW);


const REPO = resolve(import.meta.dir, "..", "..", "..");

/** A household on its main machine with real Core: Mara and Sam added as the Board adds them, each vault joined to the zone. */
async function household() {
  const h = await chatHome();
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  const ids: number[] = [];
  for (const [name, discord] of [["Mara Lind", "111"], ["Sam Lind", "222"]] as const) {
    // Each Discord person has a server of their own (IH26).
    const server = h.discord.addServer(`${name} home`);
    h.discord.person(discord, name, [], server);
    const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
    const r = await addOnePerson({ home: h.t.home, programs: h.t.programs, clock: h.t.clock, machine: h.t.machine, hub: { bun: process.execPath } }, one, `discord ${discord} ${server}`).finally(() => one.close());
    if (!("added" in r)) throw new Error(r.refused.join(" "));
    ids.push(Number((await h.sql`select id from people where name = ${name}`)[0].id));
  }
  const zoneOf = (id: number) => { const f = sharedFolder(h.t.home, vaultPath(h.t.home, id)); return f ? join(vaultPath(h.t.home, id), f) : null; };
  return { h, mara: ids[0]!, sam: ids[1]!, zoneOf };
}

releaseTest("[SR08] the main machine's vault and the zone's reference both missing: the reference is made first, and the vault made again joins the zone in the same pass", async () => {
  const { h, mara, sam, zoneOf } = await household();
  const shared = readdirSync(zoneOf(sam)!);
  rmSync(vaultPath(h.t.home, mara), { recursive: true });
  rmSync(zoneReference(h.t.home), { recursive: true });
  const rig = rigOf(h.t, h.sql);
  h.t.clock.advance(61 * 60_000);
  await rig.pass();
  expect(existsSync(join(zoneReference(h.t.home), "HEAD"))).toBe(true);
  expect(existsSync(join(vaultPath(h.t.home, mara), ".git"))).toBe(true);
  // Joined: its shared folder declared, the zone's notes in it, the same history as Sam's copy.
  expect(zoneOf(mara)).not.toBeNull();
  expect(readdirSync(zoneOf(mara)!).sort()).toEqual(shared.sort());
  expect(sh(zoneOf(mara)!, "rev-list", "--max-parents=0", "HEAD")).toBe(sh(zoneOf(sam)!, "rev-list", "--max-parents=0", "HEAD"));
  expect((await h.sql`select zone_join from people where id = ${mara}`)[0].zone_join).toBeNull();
}, SLOW);

releaseTest("[SR08] a vault made again whose join to the zone did not finish is joined on its own at a later pass", async () => {
  const { h, mara, zoneOf } = await household();
  // Made again by its install step, as a repair whose join failed leaves it: a vault with no copy of the zone.
  rmSync(vaultPath(h.t.home, mara), { recursive: true });
  const made = await makeVault({ home: h.t.home, programs: h.t.programs, hub: { bun: process.execPath }, clock: h.t.clock }, mara, "Mara Lind", true);
  expect("reason" in made).toBe(false);
  expect(zoneOf(mara)).toBeNull();
  const rig = rigOf(h.t, h.sql);
  h.t.clock.advance(61 * 60_000);
  await rig.pass();
  expect(zoneOf(mara)).not.toBeNull();
  expect(existsSync(join(zoneOf(mara)!, ".git"))).toBe(true);
  expect((await rig.history()).filter((x) => lineLike("repairWorked").test(x))).toEqual([expect.stringContaining(`${line("repairZoneOf", { person: "Mara Lind" })} is missing on`)]);
}, SLOW);

test("[SR08][X42] Core's programs are never put or run behind a link: a vault made again with the people's .bin a link is refused before anything is made, and Core is not run from it", async () => {
  const r = await copiesRig();
  const mara = await r.person("Mara Lind", "111");
  const sam = await r.person("Sam Lind", "222");
  const home = r.h.t.home;
  const outside = join(r.h.t.root, "outside");
  mkdirSync(outside);
  const bin = join(home.people, ".bin");
  rmSync(bin, { recursive: true, force: true });
  symlinkSync(outside, bin);
  rmSync(vaultPath(home, mara), { recursive: true });
  const made = await makeVault({ home, programs: r.h.t.programs, hub: { bun: process.execPath }, clock: r.h.t.clock }, mara, "Mara Lind", true);
  expect("reason" in made).toBe(true);
  expect(readdirSync(outside)).toEqual([]);
  expect(existsSync(vaultPath(home, mara))).toBe(false);
  // Sam's vault is there, and Core on it would run from the linked folder: it is not run.
  const ran = await runCore({ home, programs: r.h.t.programs, bun: process.execPath, clock: r.h.t.clock }, sam, ["check", "--vault", vaultPath(home, sam)]);
  expect(ran.code).toBe(2);
  expect(ran.err).toBe(line("turnNoCore"));
}, SLOW);

test("[SR10][SR20] Core's rules edited: Core's own repair restores them as one commit, its line with Undo in the person's General, and Undo reverts it; any other Vault Check finding is one loud warning with Fix with an agent", async () => {
  const r = await copiesRig();
  // Core from this repo, on the machine's PATH, which makes the vault and checks it.
  symlinkSync(join(REPO, "src", "cli", "main.ts"), join(r.h.t.bin, "imprnt"));
  const mara = await r.person("Mara Lind", "111");
  const vault = vaultPath(r.h.t.home, mara);
  // The programs Core runs with, as the household step leaves them beside the people's folders.
  const bin = join(r.h.t.home.people, ".bin");
  mkdirSync(bin, { recursive: true });
  for (const p of ["git", "bun"]) symlinkSync(Bun.which(p)!, join(bin, p));
  expect((await runCore({ home: r.h.t.home, programs: r.h.t.programs, bun: process.execPath, clock: r.h.t.clock }, mara, ["setup", "--vault", vault])).code).toBe(0);
  const rules = join(vault, ".imprnt", "rules.md");
  writeFileSync(rules, readFileSync(rules, "utf8").replace("Search the vault first", "Search when you like"));
  sh(vault, "add", "-A");
  sh(vault, "commit", "-q", "-m", "edited the rules");
  const edited = sh(vault, "rev-parse", "HEAD").trim();
  const rig = rigOf(r.h.t, r.h.sql);
  r.h.t.clock.advance(61 * 60_000);
  await rig.pass();
  expect(readFileSync(rules, "utf8")).toContain("Search the vault first");
  // One commit of Core's own, the newest, besides the report Vault Check keeps.
  expect(sh(vault, "log", "-1", "--format=%s").trim()).toMatch(/^Core's rules in .+ are restored\.$/);
  expect((await rig.history()).filter((h) => lineLike("repairWorked").test(h))).toEqual([expect.stringContaining(`${line("repairProblemCoreRules", { vault: "Mara Lind's vault" })}, repaired by choosing to ${line("repairCoreRules")}.`)]);
  const q = (await r.h.sql`select * from questions where kind = 'zone-undo' and person = ${mara}`)[0];
  expect(q.shows).toMatch(/^Core's rules in .+ are restored\.$/);
  expect(q.buttons.map((b: { label: string }) => b.label)).toContain(line("buttonUndo"));
  const deps = { sql: r.h.sql, settingsFile: r.h.t.home.settings, clock: r.h.t.clock, programs: r.h.t.programs };
  // The press carries this machine's programs explicitly, as the chats' press handler does.
  const o = await decide(deps, Number(q.id), Number(q.version), 0, mara, r.h.t.clock.now());
  expect(o.decided).toBe(true);
  if (o.decided) await follow(deps, o.row);
  expect(readFileSync(rules, "utf8")).toContain("Search when you like");
  // A finding no code repairs for certain: one warning, owned by Mara's vault, offering Fix with an agent.
  writeFileSync(join(vault, "wiki", "broken.md"), "no title and links to [[nowhere]]\n");
  r.h.t.clock.advance(61 * 60_000);
  await rig.pass();
  const broken = (await r.h.sql`select key, kind, facts from warnings where kind = 'vault-broken'` as { key: string; kind: string; facts: unknown[] }[]);
  expect(broken.map((w) => w.key)).toEqual([`${r.h.t.machine}/vault-broken:vault:${mara}`]);
  expect(broken[0]!.facts.length).toBeGreaterThan(0);
  const { FIX_KINDS } = await import("./fix.ts");
  expect(FIX_KINDS.has("vault-broken")).toBe(true);
}, SLOW);

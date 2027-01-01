import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { testBoard } from "../board/test-board.ts";
import { decide, follow } from "../chat/questions.ts";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { raiseWarning, warningKey, type Said } from "../store/store.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { afterTurn } from "../logins/state.ts";
import { findPreset } from "../engines/presets.ts";
import { claudeDriver } from "../engines/claude.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { realRunner } from "../runner.ts";
import { basename, dirname, join } from "node:path";
import { slotsFrom } from "../slots/slots.ts";
import { planFixes, pressFix, type FixDeps } from "./fix.ts";
import { closeSync, mkdirSync, openSync, statSync, writeFileSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { addOnePerson } from "../chat/people.ts";
import { turnIn } from "../chat/asker.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin, vaultPath } from "../home.ts";
import { sh } from "../sync/test-sync.ts";
import { rigOf } from "./test-repair.ts";
import { line } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

const SLOW = 120_000;

const fixDeps = (h: ChatHome): FixDeps => ({ sql: h.sql, clock: h.t.clock, machine: h.t.machine, turn: { home: h.t.home, programs: h.t.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: h.t.work } });

/** A merge that failed in a copy: the warning code cannot repair for certain (SR20). */
async function failedMerge(h: ChatHome, copy: string): Promise<string> {
  await raiseWarning(h.sql, h.t.machine, { kind: "sync-failed", subject: copy, what: { key: "syncFailedWhat", slots: { vault: "the car note", machine: h.t.machine } }, todo: { key: "syncFailedTodo", slots: { reason: { key: "syncReasonFailed" } } }, facts: [] }, h.t.clock.now());
  return warningKey(h.t.machine, "sync-failed", copy);
}

const ask = (h: ChatHome) => ({ sql: h.sql, settingsFile: h.t.home.settings, clock: h.t.clock });

test("[SR20][SR21] Fix with an agent: the plan's turn has no tool and changes nothing, handed the warning to plan from; the question about one person's notes goes to their General, and only their yes runs the fix, once, with Core's tools", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const sam = await h.person("Sam Okafor", { discord: "222" });
  const key = await failedMerge(h, `vault:${mara.id}`);
  const b = await testBoard(h.t);
  const status = await b.get("/");
  expect(status.text).toContain(line("buttonFixWithAgent"));
  // Someone presses it on the Board, which has no sign-in.
  await b.post("/fix", { key });
  // The planning agent tries to change something before any yes: a file write and a shell write, both refused.
  const target = join(h.t.root, "outside", "fixed.txt");
  h.script({ steps: [{ write: target }, { shell: target }, { text: "Keep both plates in the car note." }] });
  await planFixes(fixDeps(h));
  expect(existsSync(target)).toBe(false);
  const plan = h.t.engines.calls();
  expect(plan.length).toBe(1);
  // Every tool off by the engine's own flag, no MCP server, and the warning in its prompt.
  expect(plan[0]!.args[plan[0]!.args.indexOf("--tools") + 1]).toBe("");
  expect(plan[0]!.args.join(" ")).toContain(`--mcp-config {"mcpServers":{}}`);
  expect(plan[0]!.stdin).toContain("the car note");
  const qs = await h.sql`select * from questions where kind = 'fix-agent' order by id`;
  expect(qs.map((q: { person: number }) => Number(q.person))).toEqual([Number(mara.id)]);
  expect(qs[0].shows).toMatch(lineLike("repairFixPlan"));
  expect(qs[0].buttons.map((x: { label: string }) => x.label)).toContain("Yes");
  // Another press while it is asked plans again from the warning as it is now, and the old plan can no longer be approved.
  const first = Number(qs[0].id);
  await b.post("/fix", { key });
  expect((await h.sql`select state from fixes order by id`).map((f: { state: string }) => f.state)).toEqual(["replaced", "planning"]);
  expect((await decide(ask(h), first, 1, 0, Number(mara.id), h.t.clock.now())).decided).toBe(false);
  // A press while the agent plans starts no second one, and says so.
  expect((await b.post("/fix", { key })).text).toContain(line("repairFixBusy"));
  h.script({ steps: [{ text: "Keep both plates in the car note." }] });
  await planFixes(fixDeps(h));
  qs.splice(0, qs.length, ...await h.sql`select * from questions where kind = 'fix-agent' and state = 'open'`);
  expect(qs).toHaveLength(1);
  // Another person's press does nothing; only Mara's yes approves the fix, which runs once at the next pass.
  expect((await decide(ask(h), Number(qs[0].id), 1, 0, Number(sam.id), h.t.clock.now())).decided).toBe(false);
  h.script({ steps: [{ write: target }, { text: "Done." }] });
  const o = await decide(ask(h), Number(qs[0].id), 1, 0, Number(mara.id), h.t.clock.now());
  expect(o.decided).toBe(true);
  if (o.decided) await follow(ask(h), o.row);
  expect(h.t.engines.calls().length).toBe(2);
  await planFixes(fixDeps(h));
  await planFixes(fixDeps(h));
  expect(readFileSync(target, "utf8")).toBe("written by the engine\n");
  const runs = h.t.engines.calls().slice(1);
  expect(runs.length).toBe(2);
  // The approved fix has Core's own server on Mara's vault, and her chat's.
  expect(runs[1]!.args.join(" ")).toContain(`"core"`);
  // Its Hub server is told the fix engine's own folder, the one its record carries, which names its turn on each call (X43).
  const hub = JSON.parse(runs[1]!.args[runs[1]!.args.indexOf("--mcp-config") + 1]!).mcpServers.hub.args as string[];
  const [ran] = await h.sql`select r.folder from fixes f join turn_records r on r.id = f.record`;
  expect(basename(hub[hub.indexOf("--folder") + 1] ?? "")).toBe(ran.folder);
  expect((await h.sql`select state from fixes order by id desc`)[0].state).toBe("done");
  // What it did is told where the yes was given.
  expect((await h.sql`select text from posts where kind = 'repairFixDone'`)[0].text).toContain("Done.");
}, SLOW);

test("[SR21] a plan that did not come back is said in the chat, and a new press plans again", async () => {
  const h = await chatHome({ telegram: false });
  const p = await h.person("Mara Lind", { discord: "111" });
  const key = await failedMerge(h, `vault:${p.id}`);
  expect(await pressFix(h.sql, key, h.t.clock.now())).toBe("planning");
  h.script({ steps: [{ text: "" }] });
  await planFixes(fixDeps(h));
  expect((await h.sql`select state from fixes`)[0].state).toBe("no-plan");
  expect(await h.sql`select 1 from posts where kind = 'repairFixNoPlan' and chat = ${p.discord!.id}`).toHaveLength(1);
  expect(await pressFix(h.sql, key, h.t.clock.now())).toBe("planning");
}, SLOW);

test("[SR21] a problem in the Hub's own parts goes to everyone, and the first yes runs the fix once; a full machine leaves the press waiting, never spent", async () => {
  const h = await chatHome({ telegram: false });
  const mara = await h.person("Mara Lind", { discord: "111" });
  const sam = await h.person("Sam Okafor", { discord: "222" });
  await raiseWarning(h.sql, h.t.machine, { kind: "grafana-query", subject: "today", what: { key: "grafanaChartsFail", slots: { dashboard: "Today", n: 2, version: "1.0.0" } }, todo: { key: "repairNoTodo" }, facts: [] }, h.t.clock.now());
  const b = await testBoard(h.t);
  const key = warningKey(h.t.machine, "grafana-query", "today");
  // Two presses at once claim one fix.
  await Promise.all([b.post("/fix", { key }), b.post("/fix", { key })]);
  expect((await h.sql`select count(*)::int as n from fixes` as { n: number }[])[0]!.n).toBe(1);
  // Every slot of the machine taken: the press waits.
  slotsFrom(h.t.machine, h.t.home.settings);
  onDone(async () => slotsFrom(h.t.machine, null));
  for (let i = 0; i < 5; i++) await h.sql`insert into jobs (chat, kind, label, machine, started_at, slot) values (${Number(mara.discord!.id)}, 'worker', 'busy', ${h.t.machine}, ${h.t.clock.now()}, 'shared')`;
  h.script({ steps: [{ text: "Point the chart at the new view." }] });
  await planFixes(fixDeps(h));
  expect(h.t.engines.calls().length).toBe(0);
  expect((await h.sql`select state from fixes`)[0].state).toBe("planning");
  await h.sql`update jobs set stopped_at = ${h.t.clock.now()} where label = 'busy'`;
  await planFixes(fixDeps(h));
  const qs = await h.sql`select * from questions where kind = 'fix-agent' order by id`;
  expect(qs.map((q: { person: number }) => Number(q.person))).toEqual([Number(mara.id), Number(sam.id)]);
  expect(qs[0].shows).toBe(line("repairFixPlan", { problem: line("grafanaChartsFail", { dashboard: "Today", n: "2", version: "1.0.0" }).replace(/[.\s]+$/, ""), plan: "Point the chart at the new view." }));
  for (const [q, p] of [[qs[1], sam], [qs[0], mara]] as const) {
    const o = await decide(ask(h), Number(q.id), 1, 0, Number(p.id), h.t.clock.now());
    if (o.decided) await follow(ask(h), o.row);
  }
  // A press while it is approved or running makes no second fix.
  await b.post("/fix", { key });
  await planFixes(fixDeps(h));
  expect(h.t.engines.calls().length).toBe(2);
  expect((await h.sql`select count(*)::int as n from fixes` as { n: number }[])[0]!.n).toBe(1);
  expect((await h.sql`select state from questions where id = ${qs[0].id}`)[0].state).toBe("stale");
}, SLOW);

test("[SR16] what only a person can fix says what to do there: Log in for an expired login, unlock that Mac for one its seam classified as a locked keychain, the admin password's program, free space by the Disk space needed setting; each goes once its cause is gone", async () => {
  const h = await chatHome({ telegram: false });
  const r = { t: h.t, sql: h.sql, minutes: (n: number) => h.t.clock.advance(n * 60_000) };
  const disk = { runner: null, memoryUsedGb: 1, memoryFreeGb: 1, memoryTotalGb: 2, chatsLoaded: null, load: 0, diskUsedGb: 98, diskFreeGb: 2, diskTotalGb: 100, temperature: null };
  const rig = rigOf(r.t, r.sql, { health: () => disk });
  // Two refusals at the login's own seam, as a turn's end records them: one the engine's, one macOS's locked keychain.
  const a = readSettings(h.t.home.settings).agents;
  const setup = { id: a.household!, base: findPreset(a, a.household!)!, preset: findPreset(a, a.household!)!, model: findPreset(a, a.household!)!.model };
  const gate = { sql: h.sql, clock: h.t.clock, machine: h.t.machine, home: h.t.home };
  await afterTurn(gate, setup, { ended: "refused", refused: "login", windows: [], reason: "Not logged in" } as never);
  await h.sql`update logins set worked = true, state = 'broken'`;
  // Claude Code's own result when the keychain is locked, as its driver reads it: a refused login, by its words alone.
  const words = "security: SecItemCopyMatching: User interaction is not allowed.";
  const read = claudeDriver.read({ type: "result", subtype: "success", is_error: true, result: words });
  expect(read).toContainEqual({ kind: "refused", as: "login" });
  await afterTurn(gate, { ...setup, login: "person-1" }, { ended: "refused", refused: "login", windows: [], reason: words } as never);
  // Only sudo’s own password-required answer raises the administrator warning.
  const marker = join(h.t.root, "sudo-started");
  writeFileSync(join(h.t.bin, "sudo"), `#!/bin/sh\nprintf started > '${marker}'\necho "sudo: a password is required" >&2\nexit 1\n`, { mode: 0o755 });
  const b = await testBoard(h.t, { runner: realRunner, platform: "linux" });
  const asked = await b.post("/grafana/docker", {});
  expect(asked.text).toContain("Run sudo apt-get install --yes docker.io in Terminal on this machine, then try again.");
  expect(existsSync(marker)).toBe(true);
  // The command stays with the warning after the press's own answer is gone.
  expect((await h.sql`select todo from warnings where kind = 'needs-admin'`).map((w: { todo: Said }) => said(w.todo))).toEqual([line("installNeedsTerminal", { command: "sudo apt-get install --yes docker.io" })]);
  rmSync(join(h.t.bin, "sudo"));
  // The disk's limit is a setting: 2 GB free is full once the Hub needs 5.
  saveSettings(h.t.home.settings, { diskNeeded: "5" }, readSettings(h.t.home.settings).version);
  r.minutes(61);
  await rig.pass();
  const shown = (await rig.warnings()).filter((w) => w.kind.startsWith("needs-")).map((w) => w.text).sort();
  expect(shown.join(" ")).not.toMatch(/sudo|apt-get|docker.io/);
  expect(shown).toEqual([
    line("repairAdmin", { Machine: h.t.machine, program: line("programDocker") }),
    line("repairEngineLogin", { engine: "Claude", machine: h.t.machine }),
    line("repairDiskFull", { machine: h.t.machine, free: "2", limit: "5" }),
    line("repairKeychain", { machine: h.t.machine }),
  ]);
  await h.sql`update logins set state = 'works', locked = false`;
  saveSettings(h.t.home.settings, { diskNeeded: "1" }, readSettings(h.t.home.settings).version);
  // A fetch's answer waiting in the sync folder takes its size on the disk, real blocks, so the disk's free space is
  // already short of it: the limit stays the setting, and a warning names what the answer holds.
  // The Board stops first: its minute removes any answer older than Longest run, and this test moves the clock on.
  await b.stop();
  const answer = join(h.t.home.root, "sync", `answer-${process.pid}-${h.t.clock.now().getTime()}-waiting`);
  mkdirSync(dirname(answer), { recursive: true });
  const fd = openSync(answer, "w");
  const piece = new Uint8Array(1024 * 1024).fill(7);
  for (let n = 0; n < 205; n++) writeSync(fd, piece);
  closeSync(fd);
  const onDisk = statSync(answer).blocks * 512;
  expect(onDisk).toBeGreaterThan(200 * 1024 * 1024);
  const freeOf = (base: number) => () => ({ ...disk, diskFreeGb: Math.round((base - onDisk / 1024 ** 3) * 10) / 10 });
  // 1.3 GB free without it is 1.1 with it: still more than the 1 GB needed.
  const roomy = rigOf(r.t, r.sql, { health: freeOf(1.3) });
  r.minutes(61);
  await roomy.pass();
  expect((await roomy.warnings()).filter((w) => w.kind === "needs-person").map((w) => w.text)).toEqual([]);
  const tight = rigOf(r.t, r.sql, { health: freeOf(1.1) });
  r.minutes(61);
  await tight.pass();
  expect((await tight.warnings()).filter((w) => w.kind === "needs-person").map((w) => w.text)).toEqual([line("repairDiskFullSending", { machine: h.t.machine, free: "0.9", limit: "1", held: "0.2", minutes: "30" })]);
  rmSync(answer);
  // Docker is there now, not running yet.
  symlinkSync("/usr/bin/false", join(h.t.bin, "docker"));
  r.minutes(61);
  await rig.pass();
  expect((await rig.warnings()).filter((w) => w.kind.startsWith("needs-"))).toEqual([]);
}, SLOW);

releaseTest("[SR21][X32] an approved fix is a turn: its record holds Vault Check's before and is its approver's to the tools' gate while it runs, its writes are committed and told in one line with Undo, and its vault is synced", async () => {
  const h = await chatHome({ telegram: false });
  symlinkSync(join(resolve(import.meta.dir, "..", "..", ".."), "src", "cli", "main.ts"), join(h.t.bin, "imprnt"));
  writeFileSync(h.t.home.settings, JSON.stringify({ ...JSON.parse(readFileSync(h.t.home.settings, "utf8")), timeZone: "UTC" }));
  h.discord.person("111", "Mara Lind");
  const one = connect(h.t.home, machineLogin(h.t.machine), undefined, 1);
  const added = await addOnePerson({ home: h.t.home, programs: h.t.programs, clock: h.t.clock, machine: h.t.machine, hub: { bun: process.execPath } }, one, `discord 111 ${h.discord.guild.id}`).finally(() => one.close());
  expect("added" in added).toBe(true);
  const [mara] = await h.sql`select id from people where name = 'Mara Lind'`;
  const id = Number(mara.id);
  const [general] = await h.sql`select id from chats where general and person = ${id}`;
  const vault = vaultPath(h.t.home, id);
  // A broken note in her own notes, pressed for a fix; the plan asked of her, and her yes approves it.
  await raiseWarning(h.sql, h.t.machine, { kind: "vault-broken", subject: `vault:${id}`, what: { key: "repairVaultBroken", slots: { vault: { key: "repairVaultOf", slots: { person: "Mara Lind" } }, n: 1 } }, todo: { key: "repairNoTodo" }, facts: [] }, h.t.clock.now());
  expect(await pressFix(h.sql, warningKey(h.t.machine, "vault-broken", `vault:${id}`), h.t.clock.now())).toBe("planning");
  h.script({ steps: [{ text: "Write the shed note again." }] });
  await planFixes(fixDeps(h));
  const [q] = await h.sql`select * from questions where kind = 'fix-agent'`;
  const o = await decide(ask(h), Number(q.id), 1, 0, id, h.t.clock.now());
  if (o.decided) await follow(ask(h), o.row);
  const before = sh(vault, "rev-parse", "HEAD").trim();
  // The fix's turn waits at a gate while the test looks at it and writes around Core's tools, as its agent would.
  const gate = join(h.t.root, "gate.json");
  h.script({ steps: [{ wait: gate }, { text: "Done." }] });
  const running = planFixes(fixDeps(h));
  let record: number | null = null;
  // Taken once its engine is about to start, its folder named on its record.
  for (let i = 0; i < 600 && record === null; i++) {
    record = (await h.sql`select f.record from fixes f join turn_records r on r.id = f.record where r.folder is not null`)[0]?.record ?? null;
    if (record === null) await Bun.sleep(20);
  }
  const rec = (await h.sql`select owner, chat, checked, decided, folder from turn_records where id = ${record}`)[0];
  expect(rec.owner).toBe("fix");
  expect(Number(rec.chat)).toBe(Number(general.id));
  // Vault Check ran before the engine started: its findings are the record's before.
  expect(rec.checked).not.toBeNull();
  // Its own engine's doors read the turn, by its folder, as hers while it runs (X43).
  expect(rec.folder).not.toBeNull();
  expect(await turnIn(h.sql, Number(general.id), rec.folder)).toEqual({ open: true, message: null, asker: id, agent: false, continues: null });
  mkdirSync(join(vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(vault, "wiki", "life", "shed.md"), "---\ntype: note\nsummary: Shed, a note.\ntags: [home]\n---\n\n# Shed\n\nThe shed key hangs by the door.\n");
  writeFileSync(gate, "[]");
  await running;
  expect((await h.sql`select state from fixes`)[0].state).toBe("done");
  const after = (await h.sql`select decided, unsettled from turn_records where id = ${record}`)[0];
  expect(after).toEqual({ decided: "fix", unsettled: null });
  expect(await turnIn(h.sql, Number(general.id), rec.folder)).toMatchObject({ open: false });
  // What it wrote is committed, synced, and told in her chat in one line with Undo (X32 SY22).
  expect(sh(vault, "rev-parse", "HEAD").trim()).not.toBe(before);
  expect((await h.sql`select copy from sync_requests`).map((r: { copy: string }) => r.copy)).toContain(`vault:${id}`);
  const told = await h.sql`select chat, shows, buttons from questions where kind = 'zone-undo'`;
  expect(told.length).toBe(1);
  expect(Number(told[0].chat)).toBe(Number(general.id));
  expect(told[0].shows).toContain(line("writeNew", { note: "**Shed**" }));
  expect(told[0].buttons.map((b: { label: string }) => b.label)).toContain(line("buttonShowChanges"));
}, SLOW);

test("[SR21] a fix interrupted before its turn record fails and permits a fresh press", async () => {
  const h = await chatHome({ telegram: false });
  const p = await h.person("Mara Lind", { discord: "111" });
  const key = await failedMerge(h, `vault:${p.id}`);
  await pressFix(h.sql, key, h.t.clock.now());
  await h.sql`update fixes set state = 'fixing' where warning = ${key}`;
  await planFixes(fixDeps(h));
  expect((await h.sql`select state from fixes`)[0].state).toBe("failed");
  expect(h.t.engines.calls()).toHaveLength(0);
  await pressFix(h.sql, key, h.t.clock.now());
  expect((await h.sql`select state from fixes order by id`).map((r: { state: string }) => r.state)).toEqual(["failed", "planning"]);
}, SLOW);

test("[SR20][SR21] an added machine plans and executes its own warning's fix", async () => {
  const { twoMachines } = await import("../machines/test-machines.ts");
  const { chatPass } = await import("./runtime.ts");
  const x = await twoMachines();
  await x.joined();
  const h = x.h;
  await raiseWarning(h.sql, "attic", { kind: "sync-failed", subject: `vault:${x.mara.id}`, what: { key: "syncFailedWhat", slots: { vault: "the car note", machine: "Attic" } }, todo: { key: "syncFailedTodo", slots: { reason: { key: "syncReasonFailed" } } }, facts: [] }, h.t.clock.now());
  const key = warningKey("attic", "sync-failed", `vault:${x.mara.id}`);
  await pressFix(h.sql, key, h.t.clock.now());
  await planFixes(fixDeps(h));
  expect(h.t.engines.calls()).toHaveLength(0);
  const turn = { ...fixDeps(h).turn, home: x.a.home, programs: x.a.programs, work: x.a.work };
  const state = { since: h.t.clock.now(), checkedAt: null, slow: null } as import("./runtime.ts").ChatState;
  const pass = async () => {
    await chatPass({ home: x.a.home, sql: h.sql, clock: h.t.clock, machine: "attic", log: x.a.log, services: x.atticServices, programs: x.a.programs, reconnect: () => {}, keepCards: async () => {}, turn }, state);
    await state.slow?.done;
  };
  x.a.engines.script({ steps: [{ text: "Repair this copy." }] });
  await pass();
  const q = (await h.sql`select * from questions where kind = 'fix-agent'`)[0];
  expect(q).toBeDefined();
  const o = await decide(ask(h), Number(q.id), 1, 0, x.mara.id, h.t.clock.now());
  if (o.decided) await follow(ask(h), o.row);
  await planFixes(fixDeps(h));
  expect(h.t.engines.calls()).toHaveLength(0);
  const target = join(x.a.root, "repaired.txt");
  x.a.engines.script({ steps: [{ write: target }, { text: "Done." }] });
  await pass();
  expect(existsSync(target)).toBe(true);
  expect(x.a.engines.calls().at(-1)?.args.join(" ")).toContain(vaultPath(x.a.home, x.mara.id));
  expect((await h.sql`select state from fixes`)[0].state).toBe("done");
  expect((await h.sql`select machine from turn_records where owner = 'fix'`)[0].machine).toBe("attic");
}, SLOW);

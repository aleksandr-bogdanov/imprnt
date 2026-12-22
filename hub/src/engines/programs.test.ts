import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { runCheck } from "../check.ts";
import { PinnedClock } from "../clock.ts";
import { ADMIN_LOGIN, machineLogin } from "../home.ts";
import { readSettings, saveAgents } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { CLI, doneAll, onDone, testHome, type TestHome } from "../test-home.ts";
import { engineHome, HOUSEHOLD_LOGIN, runTurn } from "./driver.ts";
import { DRIVERS } from "./engines.ts";
import { addPreset, type Preset } from "./presets.ts";
import { fakeLogin, installFakeEngines } from "./test-engine.ts";

afterEach(doneAll);

const SLOW = 60_000;
const CLAUDE: Preset = { engine: "claude-code", model: "opus", provider: "anthropic", effort: "high", pays: "plan" };
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };

async function installed(engines: ("claude-code" | "codex" | "opencode")[]): Promise<TestHome> {
  const t = testHome({ engines });
  const r = await t.install();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  return t;
}

const add = (t: TestHome, p: Preset) => {
  const saved = saveAgents(t.home.settings, readSettings(t.home.settings).version, (a) => addPreset(a, p));
  if (!saved.ok) throw new Error(saved.line);
};
const check = (t: TestHome, at = "2026-11-30T10:00:00Z") =>
  runCheck({ home: t.home, tailscale: t.tailscale, clock: new PinnedClock(at), machine: t.machine, log: t.log, programs: t.programs });

test("[IH16] the engine programs the presets use are checked: a missing or old one is a loud warning on the Board that says what to install, and an engine no preset uses raises nothing", async () => {
  // Only Codex is on this machine, and the one preset is the default on OpenCode. The install checks the engine
  // programs at its end: OpenCode, which a preset uses, is missing; Claude Code is missing too, and no preset uses it.
  const t = testHome({ engines: ["codex"] });
  const r = await t.install();
  expect(r.code).toBe(0);
  const missing = (program: string) => `check: ${program} is not installed on ${t.machine}, so its chats cannot start. Install ${program} on ${t.machine} from its preset, under Settings, Agent presets.`;
  expect(r.said.at(-1)).toBe(missing("OpenCode"));
  expect(r.said.join("\n")).not.toContain("Claude Code");
  const cli = t.cli(["check"]);
  expect(cli.code).toBe(1);
  expect(cli.out).toBe(`${missing("OpenCode")}\n`);
  expect((await check(t)).findings.map((f) => [f.kind, f.subject])).toEqual([["engine-missing", "opencode"]]);
  const b = await testBoard(t);
  const status = (await b.get("/")).text;
  expect(status).toContain(`OpenCode on ${t.machine}: not installed Install OpenCode on ${t.machine} from its preset, under Settings, Agent presets.`);
  expect(status).toContain(`OpenCode is not installed on ${t.machine}, so chats using it cannot start.`);
  expect((await b.get("/")).text).not.toContain("Claude Code is missing");
  // An old Codex is nothing while no preset uses it; once one does, it is a warning that says to update it.
  t.engines.script({ version: { codex: "codex-cli 0.120.3" } });
  expect((await check(t, "2026-11-30T10:04:00Z")).findings.map((f) => [f.kind, f.subject])).toEqual([["engine-missing", "opencode"]]);
  add(t, CODEX);
  const old = (await check(t, "2026-11-30T10:05:00Z")).findings.find((f) => f.kind === "engine-old")!;
  expect(old.subject).toBe("codex");
  const oldLine = `Codex on ${t.machine}: 0.120.3, needs 0.163.0 Update Codex on ${t.machine} from its preset, under Settings, Agent presets. or newer`;
  const oldPage = (await b.get("/")).text;
  expect(oldPage).toContain(oldLine);
  expect(oldPage).toContain(`Codex 0.120.3 on ${t.machine} is too old. The Hub needs version 0.163.0 or newer.`);
  // A version that cannot be read is a warning of its own, and the old one stays: the check never saw its cause go.
  t.engines.script({ version: { codex: "codex-cli, version unknown" } });
  expect((await check(t, "2026-11-30T10:07:00Z")).findings.map((f) => [f.kind, f.subject])).toEqual([["engine-unread", "codex"], ["engine-missing", "opencode"]]);
  const page = (await b.get("/")).text;
  expect(page).toContain(oldLine);
  expect(page).toContain(`Codex on ${t.machine} did not report its version, so the Hub cannot tell if it is new enough`);
  // So is a version check that exits with an error.
  t.engines.script({ versionFails: ["codex"] });
  expect((await check(t, "2026-11-30T10:08:00Z")).findings.map((f) => [f.kind, f.subject])).toEqual([["engine-unread", "codex"], ["engine-missing", "opencode"]]);
  expect((await b.get("/")).text).toContain(oldLine);
  // Once every program a preset uses is there and new enough, the warnings go; Claude Code is still not on the machine.
  t.engines.script({});
  installFakeEngines(t.bin, t.engines.dir, process.execPath, ["opencode"]);
  // An engine older than the launch its driver speaks is old: OpenCode 1.18.34 has no --standalone.
  t.engines.script({ version: { opencode: "1.18.34" } });
  expect((await check(t, "2026-11-30T10:09:00Z")).findings.map((f) => [f.kind, f.subject])).toEqual([["engine-old", "opencode"]]);
  expect((await b.get("/")).text).toContain(`OpenCode 1.18.34 on ${t.machine} is too old. The Hub needs version 2.1.4 or newer.`);
  t.engines.script({});
  expect((await check(t, "2026-11-30T10:10:00Z")).findings).toEqual([]);
  expect((await b.get("/")).text).toContain("No warnings.");
  await b.stop();
}, SLOW);

test("[EN21] when a machine has a new engine version, chats keep running on it, the Board gets one line, and no chat does", async () => {
  const t = await installed(["claude-code", "codex", "opencode"]);
  add(t, CLAUDE);
  t.engines.script({ version: { "claude-code": "2.1.340 (Claude Code)" } });
  expect((await check(t)).findings).toEqual([]);
  await check(t, "2026-11-30T10:05:00Z");
  const admin = connect(t.home, ADMIN_LOGIN);
  onDone(() => admin.close());
  const lines = (await admin`select what from history where what->>'key' = 'engineNewVersion'`).map((r: any) => r.what);
  expect(lines).toEqual([{ key: "engineNewVersion", slots: { machine: t.machine, program: { key: "engineClaude" }, version: "2.1.340" } }]);
  const b = await testBoard(t);
  const history = (await b.get("/")).text.split("History")[1]!;
  const shown = `Chats on ${t.machine} are using Claude Code 2.1.340. The Hub has not been tested with this version yet, but chats will continue to run.`;
  expect(history.split(shown).length - 1).toBe(1);
  await b.stop();
  // A chat on it still runs, and what it answers says nothing of the version.
  t.engines.script({ version: { "claude-code": "2.1.340 (Claude Code)" }, steps: [{ text: "Here is the plan." }] });
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  onDone(() => sql.close());
  fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
  const r = await runTurn({ home: t.home, programs: t.programs, sql, clock: t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work },
    { preset: CLAUDE, prompt: "plan the week", person: "Mara Lind", vault: join(t.root, "vault"), startWithinMs: 30_000 }, DRIVERS["claude-code"]);
  expect([r.ended, r.text]).toEqual(["answered", "Here is the plan."]);
  // A version the Hub was tried on gets no line.
  rmSync(join(t.root, "engine", "script.json"));
  await check(t, "2026-11-30T10:10:00Z");
  expect((await admin`select count(*)::int as n from history where what->>'key' = 'engineNewVersion'`)[0].n).toBe(1);
}, SLOW);

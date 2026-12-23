import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testBoard } from "../board/test-board.ts";
import { chatHome, OPUS, runUntil } from "../chat/test-chats.ts";
import { install } from "../install.ts";
import { installFakeDocker } from "../grafana/test-docker.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { runCheck } from "../check.ts";
import { stopAsked } from "../chat/jobs.ts";
import { twoMachines } from "../machines/test-machines.ts";
import { hubVersion } from "../machines/machines.ts";
import { startMachine } from "../machines/runtime.ts";
import { realRunner, type Runner, type RunOptions } from "../runner.ts";
import { removeValue } from "../secrets/store.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { CLI, doneAll, freePort, onDone, testHome, type TestHome } from "../test-home.ts";
import { inspectEngines, installEngine, runEngineInstalls } from "./install.ts";
import { engineProgram, PROGRAM, programFolder, programRecord } from "./installed.ts";
import { DEFAULT_PRESET, ENGINES, type Engine, type Preset } from "./presets.ts";
import { engineVersion, oldestTried } from "./programs.ts";
import { installFakeEngines } from "./test-engine.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);
const SLOW = 90_000;
const CODEX: Preset = { engine: "codex", model: "gpt-5.5", provider: "openai", effort: "medium", pays: "plan" };
const PRESETS = { "claude-code": OPUS, codex: CODEX, opencode: DEFAULT_PRESET };

// OpenCode's official check_version sequence, run by bash so missing external utilities are observable.
const OPENCODE_VERSION_PROBE = `set -euo pipefail
APP=opencode
if command -v "$APP" >/dev/null 2>&1; then
  opencode_path=$(which "$APP")
  installed_version=$("$APP" --version 2>/dev/null || echo "")
  installed_version="\${installed_version##* }"
  installed_version="\${installed_version#v}"
fi
`;

/** Fake the documented native installer: downloads nothing and places the engine in its documented user folder. */
function installer(t: TestHome, engine: Engine, fail = false): Runner & { calls: { command: string[]; opts?: RunOptions }[] } {
  // These paths and arguments are the vendors' documented contracts, independent of the install plan under test.
  const native = {
    "claude-code": { url: "https://claude.ai/install.sh", shell: "bash", args: ["2.1.332"], bin: ".local/bin/claude" },
    codex: { url: "https://chatgpt.com/codex/install.sh", shell: "sh", args: [], bin: ".local/bin/codex" },
    opencode: { url: "https://opencode.ai/v2/install", shell: "bash", args: ["--version", "2.1.4", "--no-modify-path"], bin: ".opencode/bin/opencode" },
  }[engine];
  const calls: { command: string[]; opts?: RunOptions }[] = [];
  return { calls, async run(command, opts) {
    calls.push({ command, opts });
    if (fail) return 1;
    if (command[0] === "curl") {
      expect(command).toEqual(["curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https", native.url, "-o", join(opts!.env!.HOME!, "install.sh")]);
      return 0;
    }
    const dir = opts!.env!.HOME!;
    expect(dir.startsWith(programFolder(t.home) + "/")).toBe(true);
    expect(opts!.env).toEqual({ PATH: engine === "opencode" ? `${join(dir, "installer-bin")}:${t.programs.path}` : t.programs.path, HOME: dir, TMPDIR: dir, LANG: "C.UTF-8", CODEX_NON_INTERACTIVE: "1", DISABLE_AUTOUPDATER: "1" });
    expect(command).toEqual([native.shell, join(dir, "install.sh"), ...native.args]);
    if (engine === "opencode") {
      const code = await realRunner.run(["/bin/bash", "-c", OPENCODE_VERSION_PROBE], opts);
      if (code !== 0) return code;
    }
    // A native installer may link its visible command to its regular executable in a versioned folder.
    const binaries = join(dir, "versions");
    mkdirSync(binaries);
    installFakeEngines(binaries, t.engines.dir, process.execPath, [engine], t.home.secrets);
    const target = join(dir, native.bin);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(join(binaries, PROGRAM[engine]), target);
    return 0;
  } };
}

test("[IH16] the full install offers a missing used engine, waits for yes, then finds it; no and no answer keep it marked", async () => {
  const t = testHome({ engines: [] });
  const declined = await t.install();
  expect(declined.code).toBe(0);
  expect(declined.said.join("\n")).toContain("install: install OpenCode for the Hub account");
  expect(declined.said.join("\n")).not.toContain("install Claude Code");
  expect(t.runner.ran).toHaveLength(0);
  expect(engineProgram(t.home, t.programs, "opencode")).toBeNull();
  const runner = installer(t, "opencode");
  // This unattended Linux run tests an engine install; Docker is already installed on the fixture machine.
  expect(saveSettings(t.home.settings, { grafanaPort: String(freePort()) }, readSettings(t.home.settings).version).ok).toBe(true);
  installFakeDocker(t.bin, join(t.root, "docker"));
  const setupRunner: Runner = { run: (command, opts) => command[0] === "sudo" ? realRunner.run(command, opts) : runner.run(command, opts) };
  let answer!: (s: string) => void;
  let offered!: () => void;
  const waiting = new Promise<void>(resolve => { offered = resolve; });
  const said: string[] = [];
  const running = install({ ...t, platform: "linux", hub: { bun: process.execPath, cli: CLI }, runner: setupRunner,
    say: (...lines) => { said.push(...lines); },
    ask: async q => {
      said.push(q);
      if (q.includes(line("installAsk"))) return "main";
      if (q.startsWith("install: install OpenCode")) { offered(); return new Promise<string>(resolve => { answer = resolve; }); }
      return null;
    },
  });
  await waiting;
  expect(runner.calls).toHaveLength(0);
  expect(engineProgram(t.home, t.programs, "opencode")).toBeNull();
  answer("yes");
  expect(await running).toBe(0);
  expect(runner.calls).toHaveLength(2);
  expect(said).toContain(line("engineInstallDone", { program: "OpenCode", machine: t.machine }));
  expect(await engineVersion(t.programs, t.clock, "opencode", t.home)).toBe("2.1.4");
  expect((await t.install()).said.join("\n")).not.toContain("install: install OpenCode");
}, SLOW);

for (const engine of ENGINES) test(`[IH16] Board setup offers ${engine}, waits through preview and no, then yes installs for a working preset without restarting the Hub`, async () => {
  const h = await chatHome({ preset: PRESETS[engine], telegram: false });
  const t = h.t;
  rmSync(join(t.bin, PROGRAM[engine]));
  const runner = installer(t, engine);
  const b = await testBoard(t);
  const runtime = startMachine({ ...t, sql: h.sql, runner });
  onDone(() => runtime.stop());
  const body = { machine: t.machine, engine };
  await b.settings(); await b.settle();
  expect((await b.settings()).html).toContain('action="/engine-install"');
  const preview = await b.post("/engine-install", { ...body, answer: "preview" });
  expect(preview.text).toMatch(lineLike("engineInstallConfirm"));
  expect(preview.text).toContain(line("engineInstallYes"));
  t.clock.advance(1000); await runtime.idle();
  expect(runner.calls).toHaveLength(0);
  expect((await b.post("/engine-install", { ...body, answer: "no" })).text).toContain("is not installed on");
  t.clock.advance(1000); await runtime.idle();
  expect(runner.calls).toHaveLength(0);
  // GET and a cross-origin press cannot approve the offer.
  expect((await b.get("/engine-install?answer=yes")).status).toBe(404);
  expect((await b.post("/engine-install", { ...body, answer: "yes" }, { origin: "https://elsewhere.invalid", "sec-fetch-site": "cross-site" })).status).toBe(404);
  expect((await b.post("/engine-install", { ...body, answer: "yes" })).text).toMatch(lineLike("engineInstallWaiting"));
  expect(runner.calls).toHaveLength(0);
  t.clock.advance(1000); await runtime.idle();
  expect(runner.calls).toHaveLength(2);
  expect(engineProgram(t.home, t.programs, engine)).toStartWith(programFolder(t.home));
  expect(await engineVersion(t.programs, t.clock, engine, t.home)).toBe(oldestTried(engine));
  expect((await b.settings()).html).not.toContain('action="/engine-install"');
  await b.post("/engine-install", { ...body, answer: "yes" });
  t.clock.advance(1000); await runtime.idle();
  expect(runner.calls).toHaveLength(2);
  // Real chat intake, admission, engine driver and delivery, using the newly installed program.
  const mara = await h.person("Mara Lind", { discord: "111" });
  h.script({ steps: [{ text: "The garden is ready." }] });
  await h.start();
  const message = h.discord.say(mara.discord!.place, "111", "How is the garden?");
  expect(await runUntil(h, message.id, row => row.delivered_at !== null)).toMatchObject({ answer: "The garden is ready." });
  expect(await h.said("discord", mara.discord!.place)).toContain("The garden is ready.");
}, SLOW);

releaseTest("[IH16] native installers on macOS and Linux are private, check the required versions, and never replace a good copy on failure", async () => {
  for (const platform of ["darwin", "linux"] as const) for (const engine of ENGINES) {
    const t = testHome({ engines: [] });
    await t.install();
    const runner = installer(t, engine);
    const deps = { ...t, runner, platform };
    expect(await installEngine(deps, engine)).toBe(true);
    expect(runner.calls.flatMap(c => c.command)).not.toContain("sudo");
    const before = readFileSync(programRecord(t.home, engine), "utf8");
    t.engines.script({ version: { [engine]: "0.1.0" } });
    expect(await installEngine(deps, engine)).toBe(false);
    expect(readFileSync(programRecord(t.home, engine), "utf8")).toBe(before);
    expect(readdirSync(programFolder(t.home))).toHaveLength(2);
    t.engines.script({ versionFails: [engine] });
    expect(await installEngine(deps, engine)).toBe(false);
    expect(await installEngine({ ...deps, runner: installer(t, engine, true) }, engine)).toBe(false);
    expect(await installEngine({ ...deps, platform: "win32" }, engine)).toBe(false);
    expect(readFileSync(programRecord(t.home, engine), "utf8")).toBe(before);
  }
}, SLOW);

test("[IH16] linked destinations are refused and an install deadline stops the command before reporting failure", async () => {
  const t = testHome({ engines: [] });
  await t.install();
  symlinkSync(t.fakeHome, programFolder(t.home));
  const runner = installer(t, "opencode");
  expect(await installEngine({ ...t, runner, platform: "linux" }, "opencode")).toBe(false);
  expect(runner.calls).toHaveLength(0);
  rmSync(programFolder(t.home));
  let started!: () => void;
  const ready = new Promise<void>(r => { started = r; });
  let stopped = false;
  const hanging: Runner = { async run(_, opts) {
    started();
    return await new Promise<number>(resolve => opts!.signal!.addEventListener("abort", () => { stopped = true; resolve(-1); }, { once: true }));
  } };
  const task = installEngine({ ...t, runner: hanging, platform: "linux" }, "opencode");
  await ready;
  t.clock.advance(10 * 60_000);
  expect(await task).toBe(false);
  expect(stopped).toBe(true);
  expect(existsSync(programRecord(t.home, "opencode"))).toBe(false);
  expect(readdirSync(programFolder(t.home))).toEqual([]);
}, SLOW);


test("[IH16] an added machine offers at join and a Board yes is executed only by that machine", async () => {
  const x = await twoMachines();
  rmSync(join(x.a.bin, "claude"));
  const joined = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Loft"); return ""; }, "no"]);
  expect(joined.code).toBe(0);
  expect(joined.said.join("\n")).toContain("install: install Claude Code for the Hub account on attic?");
  expect(x.a.runner.ran).toHaveLength(0);
  expect((await x.board.settings()).text).toContain(`${line("restoreReasonTool", { tool: "Claude Code" })} on Loft`);
  const form = { machine: "attic", engine: "claude-code", answer: "yes" };
  await x.board.post("/engine-install", form);
  const mainRunner = installer(x.h.t, "claude-code");
  await runEngineInstalls({ ...x.h.t, sql: x.h.sql, runner: mainRunner, platform: "darwin" });
  expect(mainRunner.calls).toHaveLength(0);
  const runner = installer(x.a, "claude-code");
  await runEngineInstalls({ ...x.a, sql: x.attic.sql!, runner, platform: "linux" });
  expect(runner.calls).toHaveLength(2);
  expect(await engineVersion(x.a.programs, x.a.clock, "claude-code", x.a.home)).toBe("2.1.332");
  expect((await x.board.settings()).text).not.toContain(`${line("restoreReasonTool", { tool: "Claude Code" })} on Loft`);
}, SLOW);

test("[IH16] adding a preset checks its old program, a failed install stays marked and a fresh yes retries", async () => {
  const h = await chatHome({ preset: DEFAULT_PRESET, telegram: false });
  const t = h.t;
  const b = await testBoard(t);
  t.engines.script({ version: { codex: "0.120.3" } });
  expect((await b.settings()).text).not.toContain("Codex on");
  await b.settle();
  const saved = await b.post("/presets/add", { engine: CODEX.engine, model: CODEX.model, provider: CODEX.provider, effort: CODEX.effort, pays: CODEX.pays, version: readSettings(t.home.settings).version });
  expect(saved.status).toBe(200);
  await b.settle();
  expect((await b.settings()).text).toContain(line("engineInstallOld", { version: "0.163.0", machine: t.machine }));
  const form = { machine: t.machine, engine: "codex", answer: "yes" };
  await b.post("/engine-install", form);
  await runEngineInstalls({ ...t, sql: h.sql, runner: installer(t, "codex", true), platform: "linux" });
  expect((await b.settings()).text).toContain(`Could not install or verify Codex on ${t.machine}`);
  const runner = installer(t, "codex");
  await runEngineInstalls({ ...t, sql: h.sql, runner, platform: "linux" });
  expect(runner.calls).toHaveLength(0);
  t.engines.script({});
  await b.post("/engine-install", form);
  await runEngineInstalls({ ...t, sql: h.sql, runner, platform: "linux" });
  expect(runner.calls).toHaveLength(2);
  expect((await b.settings()).html).not.toContain('action="/engine-install"');
  // An unused engine cannot be installed by a forged form.
  await b.post("/engine-install", { ...form, engine: "claude-code" });
  expect(await h.sql`select 1 from engine_programs where engine = 'claude-code' and installing = 'asked'`).toHaveLength(0);
}, SLOW);


test("[IH15][IH16] onboarding reports missing bot rights first and offers the engine once those rights pass", async () => {
  const h = await chatHome({ telegram: false });
  const t = h.t;
  rmSync(join(t.bin, "claude"));
  const flags = h.discord.application.flags;
  h.discord.application.flags = 0;
  // The person who runs the install names their Discord account and its server, where the rights are checked; Core
  // makes their vault.
  symlinkSync(join(import.meta.dir, "../../../src/cli/main.ts"), join(t.bin, "imprnt"));
  const blocked = await t.install(["main", "", "", "", `discord 111 ${h.discord.guild.id}`, "", "n"]);
  expect(blocked.said.join("\n")).toContain("The bot is missing the Message Content intent");
  expect(blocked.said.join("\n")).not.toContain("install: install Claude Code");
  expect(t.runner.ran).toHaveLength(0);
  h.discord.application.flags = flags;
  expect((await t.install()).said.join("\n")).toContain("install: install Claude Code");
  expect(t.runner.ran).toHaveLength(0);
}, SLOW);


test("[IH16] Settings stays accessible during a hung version probe and refreshes retain its reinstall offer", async () => {
  const t = testHome();
  await t.install();
  const calls = join(t.root, "version-calls");
  writeFileSync(join(t.bin, "opencode"), `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, "probe\\n");
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const b = await testBoard(t);
  const response = await Promise.race([b.settings(), Bun.sleep(2000).then(() => null)]);
  expect(response?.status).toBe(200);
  for (let i = 0; i < 100 && !existsSync(calls); i++) await Bun.sleep(10);
  expect(existsSync(calls)).toBe(true);
  expect((await b.settings()).status).toBe(200);
  expect(readFileSync(calls, "utf8")).toBe("probe\n");
  t.clock.advance(15_000);
  await b.settle();
  for (let i = 0; i < 2; i++) {
    const page = await b.settings();
    expect(page.status).toBe(200);
    expect(page.text).toMatch(lineLike("engineUnreadWhat"));
    expect(page.html).toContain('action="/engine-install"');
  }
  expect(readFileSync(calls, "utf8")).toBe("probe\n");
}, SLOW);


test("[IH12][IH16][IH29] a downloading engine leaves settings distribution and update dispatch running", async () => {
  const x = await twoMachines();
  await x.joined();
  await x.attic.runtime!.stop();
  x.attic.runtime = null;
  const t = x.a, sql = x.attic.sql!;
  rmSync(join(t.bin, "claude"));
  await inspectEngines({ ...t, sql });
  await x.board.post("/engine-install", { machine: "attic", engine: "claude-code", answer: "yes" });
  let calls = 0, ended = false, updates = 0;
  const runner: Runner = { async run(_, opts) {
    calls++;
    await new Promise<void>(resolve => opts!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    ended = true;
    return -1;
  } };
  const runtime = startMachine({ ...t, sql, runner, services: { ...t.services, startUpdate: async () => { updates++; } } });
  onDone(() => runtime.stop());
  t.clock.advance(1000);
  for (let i = 0; i < 200 && calls === 0; i++) await Bun.sleep(10);
  expect(calls).toBe(1);
  expect((await sql`select installing from engine_programs where machine = 'attic' and engine = 'claude-code'`)[0].installing).toBe("running");
  const saved = await x.board.post("/settings", { checkEvery: "30", version: readSettings(x.h.t.home.settings).version });
  expect(saved.status).toBe(200);
  await sql`insert into updates (machine, asked_at) values ('attic', ${t.clock.now()})`;
  for (let i = 0; i < 60; i++) {
    t.clock.advance(1000);
    await x.mainRuntime()!.idle();
    await Bun.sleep(10);
    if (readSettings(t.home.settings).settings.checkEvery === 30 && updates > 0) break;
  }
  expect(ended).toBe(false);
  expect(readSettings(t.home.settings).settings.checkEvery).toBe(30);
  expect(updates).toBeGreaterThan(0);
  expect(calls).toBe(1);
  await runtime.stop();
  expect(ended).toBe(true);
  expect(await sql`select 1 from jobs where machine = 'attic' and kind = 'engine-install' and stopped_at is null`).toHaveLength(0);
}, SLOW);


test("[IH15][IH16] unavailable bot permissions never pass onboarding, with or without an existing warning", async () => {
  const h = await chatHome({ telegram: false });
  const t = h.t;
  rmSync(join(t.bin, "claude"));
  const flags = h.discord.application.flags;
  h.discord.application.flags = 0;
  symlinkSync(join(import.meta.dir, "../../../src/cli/main.ts"), join(t.bin, "imprnt"));
  await t.install(["main", "", "", "", `discord 111 ${h.discord.guild.id}`, "", "n"]);
  expect(await h.sql`select 1 from warnings where kind = 'bot-rights'`).not.toHaveLength(0);
  h.discord.applicationUnavailable = true;
  const uncertain = await t.install();
  expect(await h.sql`select 1 from warnings where kind = 'bot-rights'`).not.toHaveLength(0);
  expect(uncertain.said.join("\n")).not.toContain("install: install Claude Code");
  h.discord.applicationUnavailable = false;
  h.discord.application.flags = flags;
  expect((await t.install()).said.join("\n")).toContain("install: install Claude Code");
  expect(await h.sql`select 1 from warnings where kind = 'bot-rights'`).toHaveLength(0);
  h.discord.applicationUnavailable = true;
  expect((await t.install()).said.join("\n")).not.toContain("install: install Claude Code");
  h.discord.applicationUnavailable = false;
  removeValue(t.home, "bots/discord");
  expect((await t.install()).said.join("\n")).not.toContain("install: install Claude Code");
  expect(t.runner.ran).toHaveLength(0);
}, SLOW);

for (const stage of [undefined, "voice", "grafana", "join"] as const) for (const signal of ["SIGINT", "SIGTERM"] as const) test(`[IH16][VN04] foreground ${stage ?? "engine"} ${signal} ends and reaps the command and its child before exiting`, async () => {
  const x = stage === "join" ? await twoMachines() : null;
  const t = x?.a ?? testHome({ engines: [] });
  if (x) {
    await x.join(["added", `127.0.0.1:${x.board.port}`]);
    await x.yes("Attic");
    // The foreground installer runs this checkout's version; a different household version would make its join run an
    // update before the vault fetch this test interrupts (IH36).
    for (const installed of Object.values(x.installed)) installed.version = hubVersion();
    await x.h.sql`update machines set version = ${hubVersion()} where kind = 'main'`;
  } else await t.install();
  if (stage === "voice") {
    // These local stubs keep voice's prerequisite command sequence entirely in the fixture PATH.
    for (const command of ["ffmpeg", "mkdir"]) writeFileSync(join(t.bin, command), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const pids = join(t.root, "download-pids");
  const descendant = join(t.root, "download-child.ts");
  writeFileSync(descendant, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
setInterval(() => {}, 1000);
`);
  writeFileSync(join(t.bin, stage === "grafana" ? "docker" : "curl"), `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
Bun.spawn([process.execPath, ${JSON.stringify(descendant)}], { env: { HOME: process.env.HOME!, PATH: process.env.PATH! }, stdout: "ignore", stderr: "inherit" });
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  // The actual foreground install and process runner; external commands, vault transport and services are local fakes.
  const entry = join(t.root, "foreground.ts");
  const effects = join(t.root, "foreground-effects");
  writeFileSync(entry, `\nimport { appendFileSync } from "node:fs";\nimport { install } from ${JSON.stringify(join(import.meta.dir, "../install.ts"))};\nimport { seams } from ${JSON.stringify(CLI)};\nimport { homeAt } from ${JSON.stringify(join(import.meta.dir, "../home.ts"))};\nimport { systemClock } from ${JSON.stringify(join(import.meta.dir, "../clock.ts"))};\nimport { fileLog } from ${JSON.stringify(join(import.meta.dir, "../log.ts"))};\nimport { realRunner, runProgram } from ${JSON.stringify(join(import.meta.dir, "../runner.ts"))};\nconst home = homeAt(${JSON.stringify(t.home.root)});\nconst programs = ${JSON.stringify(t.programs)};\nconst s = seams(programs);\nconst services = s.services(home);\nconst note = (text: string) => appendFileSync(${JSON.stringify(effects)}, text + "\\n");\nprocess.exit(await install({ home, programs, machine: ${JSON.stringify(t.machine)}, clock: systemClock,\n  platform: process.platform, log: fileLog(home, systemClock), runner: realRunner,\n  services: { ...services, start: async part => { note("start:" + part); return services.start(part); } },\n  vaultCopies: { fetchAll: async (machine, signal) => {\n    await runProgram(["curl"], { env: { HOME: programs.home, PATH: programs.path }, clock: systemClock, withinMs: 600_000, signal });\n    return { copied: [], failed: [] };\n  }, unsynced: async () => 0, lastSync: async () => null },\n  tailscale: s.tailscale, hub: { bun: process.execPath, cli: ${JSON.stringify(CLI)} },\n  say: (...lines) => lines.forEach(note), ask: async q => q.includes("main machine of a new household") ? ${JSON.stringify(x ? "added" : "main")} : q.startsWith("install: the ${line("settingAddressDefault")}") ? ${JSON.stringify(x ? `127.0.0.1:${x.board.port}` : null)} : q.startsWith("install: install OpenCode") ? "yes" : q.startsWith("install: voice notes are transcribed") ? ${JSON.stringify(stage === "voice" ? "parakeet" : null)} : q.includes("run these commands now") ? "yes" : null,\n}, ${JSON.stringify(stage === "join" ? undefined : stage)}));\n`);
  const parent = Bun.spawn([process.execPath, entry], {
    cwd: t.root, env: { HOME: t.fakeHome, PATH: t.bin, TMPDIR: t.root, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! },
    stdin: "ignore", stdout: "ignore", stderr: "pipe",
  });
  const ids = () => existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : [];
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  onDone(async () => {
    // Exact fixture PIDs only, including after a deliberately broken cancellation mutation.
    for (const pid of ids()) try { process.kill(pid, "SIGKILL"); } catch { /* already stopped */ }
    parent.kill("SIGKILL"); await parent.exited;
  });
  for (let i = 0; i < 500 && ids().length !== 2; i++) await Bun.sleep(10);
  expect(ids()).toHaveLength(2);
  expect(ids().every(alive)).toBe(true);
  parent.kill(signal);
  const code = await Promise.race([parent.exited, Bun.sleep(3000).then(() => null)]);
  expect(code).toBe(signal === "SIGINT" ? 130 : 143);
  for (let i = 0; i < 100 && ids().some(alive); i++) await Bun.sleep(10);
  expect(ids().some(alive)).toBe(false);
  const said = existsSync(effects) ? readFileSync(effects, "utf8") : "";
  expect(said).not.toContain(line("installDone"));
  expect(said).not.toContain(line("installNothingChanged"));
  if (stage === "join") {
    expect(said).not.toContain("start:");
    expect(said).not.toContain("joined the household");
  }
  expect(existsSync(programRecord(t.home, "opencode"))).toBe(false);
  if (!stage) expect(readdirSync(programFolder(t.home))).toEqual([]);
  expect(readSettings(t.home.settings).settings.recognizer).toBe("none");
  expect(await new Response(parent.stderr).text()).toBe("");
}, SLOW);

for (const signal of ["SIGINT", "SIGTERM"] as const) test(`[IH16] Board CLI ${signal} reaps a hanging Settings probe and its child`, async () => {
  const t = testHome();
  await t.install();
  const port = freePort();
  expect(saveSettings(t.home.settings, { port: String(port) }, readSettings(t.home.settings).version).ok).toBe(true);
  const pids = join(t.root, "probe-pids");
  const child = join(t.root, "probe-child.ts");
  writeFileSync(child, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
setInterval(() => {}, 1000);
`);
  writeFileSync(join(t.bin, "opencode"), `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
Bun.spawn([process.execPath, ${JSON.stringify(child)}], { env: { HOME: process.env.HOME!, PATH: process.env.PATH! }, stdout: "inherit", stderr: "inherit" });
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const parent = t.cliRunning(["board"]);
  const ids = () => existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : [];
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  onDone(async () => {
    for (const pid of ids()) try { process.kill(pid, "SIGKILL"); } catch { /* already stopped */ }
  });
  // Wait for this CLI's readiness line before contacting its chosen port.
  const ready = await Promise.race([(parent.stdout as ReadableStream<Uint8Array>).getReader().read(), Bun.sleep(5000).then(() => null)]);
  expect(ready && new TextDecoder().decode(ready.value)).toMatch(lineLike("boardListening"));
  const page = await fetch(`http://127.0.0.1:${port}/settings`);
  expect(page.status).toBe(200);
  await page.text();
  for (let i = 0; i < 200 && ids().length !== 2; i++) await Bun.sleep(10);
  expect(ids()).toHaveLength(2);
  expect(ids().every(alive)).toBe(true);
  parent.kill(signal);
  expect(await Promise.race([parent.exited, Bun.sleep(3000).then(() => null)])).toBe(signal === "SIGINT" ? 130 : 143);
  for (let i = 0; i < 100 && ids().some(alive); i++) await Bun.sleep(10);
  expect(ids().some(alive)).toBe(false);
}, SLOW);

test("[IH16] an added machine periodically detects removed and restored programs without a settings change", async () => {
  const x = await twoMachines();
  expect((await x.board.post("/settings", { checkEvery: "1", version: readSettings(x.h.t.home.settings).version })).status).toBe(200);
  await x.joined();
  await x.run(1);
  const t = x.a, sql = x.attic.sql!;
  const settings = readSettings(t.home.settings).version;
  const program = join(t.bin, "claude");
  const original = readFileSync(program, "utf8");
  const problem = async () => (await sql`select problem from engine_programs where machine = 'attic' and engine = 'claude-code'`)[0].problem;
  expect(await problem()).toBeNull();
  rmSync(program);
  // Ordinary ticks do not repeatedly probe; the existing Check every setting controls the interval.
  t.clock.advance(30_000); await x.attic.runtime!.idle();
  expect(await problem()).toBeNull();
  t.clock.advance(30_000); await x.attic.runtime!.idle();
  expect(await problem()).toBe("engine-missing");
  const page = await x.board.settings();
  expect(page.text).toContain(`${line("restoreReasonTool", { tool: "Claude Code" })} on Attic`);
  expect(page.html).toContain('action="/engine-install"');
  expect((await x.board.post("/engine-install", { machine: "attic", engine: "claude-code", answer: "no" })).text).toContain(`${line("restoreReasonTool", { tool: "Claude Code" })} on Attic`);
  expect(x.ran.attic).toHaveLength(0);
  writeFileSync(program, original, { mode: 0o755 });
  t.clock.advance(60_000); await x.attic.runtime!.idle();
  expect(await problem()).toBeNull();
  expect((await x.board.settings()).text).not.toContain(`${line("restoreReasonTool", { tool: "Claude Code" })} on Attic`);
  expect(readSettings(t.home.settings).version).toBe(settings);
}, SLOW);

test("[IH16] OpenCode reinstall bypasses a hung PATH copy during the vendor version probe", async () => {
  const t = testHome();
  await t.install();
  const b = await testBoard(t);
  const calls = join(t.root, "old-probes");
  writeFileSync(join(t.bin, "opencode"), `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, "probe\\n");
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  await b.settings();
  for (let i = 0; i < 200 && !existsSync(calls); i++) await Bun.sleep(10);
  expect(existsSync(calls)).toBe(true);
  t.clock.advance(15_000); await b.settle();
  expect((await b.settings()).text).toMatch(lineLike("engineUnreadWhat"));
  // The fake download preserves the official installer's command lookup and failed-version fallback
  // (https://opencode.ai/v2/install, check_version), then places a fake replacement locally.
  const replacement = join(t.root, "replacement.ts");
  writeFileSync(replacement, `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = join(process.env.HOME!, ".opencode/bin");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "opencode"), ${JSON.stringify(`#!${process.execPath}\nconsole.log("2.1.4");\n`)}, { mode: 0o755 });
`);
  const vendor = `#!/bin/bash
${OPENCODE_VERSION_PROBE}
exec bun '${replacement.replaceAll("'", "'\\''")}'
`;
  writeFileSync(join(t.bin, "curl"), `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[process.argv.indexOf("-o") + 1]!, ${JSON.stringify(vendor)});
`, { mode: 0o755 });
  symlinkSync("/bin/bash", join(t.bin, "bash"));
  expect(Bun.which("which", { PATH: t.bin })).toBeNull();
  const stop = new AbortController();
  onDone(async () => { stop.abort(); });
  const installing = installEngine({ ...t, runner: realRunner, platform: process.platform }, "opencode", stop.signal);
  let result: boolean | null;
  try { result = await Promise.race([installing, Bun.sleep(3000).then(() => null)]); }
  finally { stop.abort(); await installing; }
  expect(result).toBe(true);
  expect(readFileSync(calls, "utf8")).toBe("probe\n");
  expect(await engineVersion(t.programs, t.clock, "opencode", t.home)).toBe("2.1.4");
  expect(engineProgram(t.home, t.programs, "opencode")).toStartWith(programFolder(t.home));
  expect(existsSync(join(dirname(dirname(dirname(engineProgram(t.home, t.programs, "opencode")!))), "installer-bin"))).toBe(false);
}, SLOW);

test("[IH30][IH16] retirement stops and awaits an admitted engine probe and refuses further probes", async () => {
  const x = await twoMachines();
  await x.joined();
  await x.atticServices.stop("chats");
  const t = x.a, sql = x.h.sql;
  const runtime = startMachine({ ...t, sql });
  onDone(() => runtime.stop());
  const pids = join(t.root, "retire-probe-pids");
  const child = join(t.root, "retire-probe-child.ts");
  writeFileSync(child, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
setInterval(() => {}, 1000);
`);
  writeFileSync(join(t.bin, "claude"), `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
Bun.spawn([process.execPath, ${JSON.stringify(child)}], { env: { HOME: process.env.HOME!, PATH: process.env.PATH! }, stdout: "inherit", stderr: "inherit" });
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const ids = () => existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : [];
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  onDone(async () => { for (const pid of ids()) try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } });
  t.clock.advance(1000);
  for (let i = 0; i < 300 && ids().length !== 2; i++) await Bun.sleep(10);
  expect(ids()).toHaveLength(2);
  expect(await sql`select 1 from jobs where machine = 'attic' and kind = 'engine-check' and stopped_at is null`).toHaveLength(1);
  let counted = false;
  x.copies.unsynced = async () => {
    expect(ids().some(alive)).toBe(false);
    expect(await sql`select 1 from jobs where machine = 'attic' and stopped_at is null`).toHaveLength(0);
    t.clock.advance(1000);
    await runtime.idle();
    expect(ids()).toHaveLength(2);
    counted = true;
    return 0;
  };
  let answer: { text: string } | null = null;
  const retiring = x.board.post("/machines/retire", { machine: "attic" }).then(r => { answer = r; });
  for (let i = 0; i < 300 && !(await sql`select 1 from machines where machine = 'attic' and closed`).length; i++) await Bun.sleep(10);
  expect(counted).toBe(false);
  const stopping: Promise<unknown>[] = [];
  await stopAsked(sql, "attic", () => t.clock.now(), async () => {}, work => { stopping.push(work); });
  await Promise.all(stopping);
  t.clock.advance(1000);
  await retiring;
  expect(answer!.text).toContain("Attic has been removed");
  expect(counted).toBe(true);
  expect(ids().some(alive)).toBe(false);
  expect(await sql`select 1 from jobs where machine = 'attic' and stopped_at is null`).toHaveLength(0);
}, SLOW);

test("[IH16] a missing OpenCode installs with the vendor shell probe when PATH has no which", async () => {
  const t = testHome({ engines: [] });
  await t.install();
  expect(Bun.which("which", { PATH: t.bin })).toBeNull();
  expect(Bun.which("opencode", { PATH: t.bin })).toBeNull();
  expect(await installEngine({ ...t, runner: installer(t, "opencode"), platform: "linux" }, "opencode")).toBe(true);
  expect(await engineVersion(t.programs, t.clock, "opencode", t.home)).toBe("2.1.4");
}, SLOW);

for (const source of ["probe", "check"] as const) test(`[IH16] an older ${source} cannot overwrite a successful engine installation`, async () => {
  const h = await chatHome({ preset: DEFAULT_PRESET, telegram: false });
  const t = h.t;
  rmSync(join(t.bin, "opencode"));
  const b = await testBoard(t);
  await b.settings(); await b.settle();
  expect((await b.settings()).text).toContain(line("restoreReasonTool", { tool: "OpenCode" }));
  const started = join(t.root, "old-probe-started");
  writeFileSync(join(t.bin, "opencode"), `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(started)}, "started");
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const stop = new AbortController();
  const older = source === "probe" ? inspectEngines({ ...t, sql: h.sql, signal: stop.signal }) : runCheck({ ...t, signal: stop.signal });
  onDone(async () => { stop.abort(); await older; });
  for (let i = 0; i < 200 && !existsSync(started); i++) await Bun.sleep(10);
  expect(existsSync(started)).toBe(true);
  await b.post("/engine-install", { machine: t.machine, engine: "opencode", answer: "yes" });
  expect(await runEngineInstalls({ ...t, sql: h.sql, runner: installer(t, "opencode"), platform: "linux" })).toBe(true);
  const state = async () => (await h.sql`select problem, installing from engine_programs where machine = ${t.machine} and engine = 'opencode'`)[0];
  expect(await state()).toEqual({ problem: null, installing: "done" });
  t.clock.advance(15_000);
  await older;
  expect(await state()).toEqual({ problem: null, installing: "done" });
  expect(await h.sql`select 1 from warnings where machine = ${t.machine} and kind = 'engine-unread'`).toHaveLength(0);
  expect((await b.get("/")).text).not.toMatch(lineLike("engineUnreadWhat"));
  expect((await b.settings()).html).not.toContain('action="/engine-install"');
  expect(await engineVersion(t.programs, t.clock, "opencode", t.home)).toBe("2.1.4");
}, SLOW);

test("[IH16][VN04] a foreground voice command stops at its deadline before later commands or settings run", async () => {
  const t = testHome();
  // ffmpeg is there, so the commands are Parakeet's own, none of which needs the terminal this test has not got.
  symlinkSync(realpathSync(Bun.which("ffmpeg")!), join(t.bin, "ffmpeg"));
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const calls: string[][] = [];
  let ended = false;
  const runner: Runner = { async run(command, opts) {
    calls.push(command);
    started();
    await new Promise<void>(resolve => opts!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    ended = true;
    return -1;
  } };
  const stop = new AbortController();
  const work = install({ ...t, runner, signal: stop.signal, platform: "linux", hub: { bun: process.execPath, cli: CLI },
    say: () => {}, ask: async q => q.includes("main machine") ? "main" : q.startsWith("install: voice notes") ? "parakeet" : "yes",
  }, "voice");
  onDone(async () => { stop.abort(); await work; });
  await ready;
  t.clock.advance(10 * 60_000);
  expect(await Promise.race([work, Bun.sleep(2000).then(() => null)])).not.toBeNull();
  expect(ended).toBe(true);
  expect(calls).toHaveLength(1);
  expect(readSettings(t.home.settings).settings.recognizer).toBe("none");
}, SLOW);

for (const effect of ["raise", "clear"] as const) test(`[IH16] a superseded check cannot ${effect} engine warnings on Status`, async () => {
  const t = testHome({ machine: "pantry" });
  const program = join(t.bin, "opencode");
  const original = readFileSync(program, "utf8");
  if (effect === "clear") writeFileSync(program, `#!${process.execPath}\nconsole.log("1.0.0");\n`, { mode: 0o755 });
  await t.install();
  const b = await testBoard(t);
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const warnings = () => sql`select kind, what, checked_at from warnings where machine = ${t.machine} and kind like 'engine-%' order by key`;
  const before = await warnings();
  expect(before.map((w: { kind: string }) => w.kind)).toEqual(effect === "clear" ? ["engine-old"] : []);
  const started = join(t.root, "stale-check-started");
  const release = join(t.root, "stale-check-release");
  writeFileSync(program, `#!${process.execPath}
import { existsSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(started)}, "started");
while (!existsSync(${JSON.stringify(release)})) await Bun.sleep(10);
${effect === "clear" ? 'console.log("2.1.4");' : 'process.exit(1);'}
`, { mode: 0o755 });
  const stop = new AbortController();
  const older = runCheck({ ...t, signal: stop.signal });
  onDone(async () => { stop.abort(); await older; });
  for (let i = 0; i < 200 && !existsSync(started); i++) await Bun.sleep(10);
  expect(existsSync(started)).toBe(true);
  if (effect === "raise") writeFileSync(program, original, { mode: 0o755 });
  else rmSync(program);
  await inspectEngines({ ...t, sql });
  writeFileSync(release, "released");
  const result = await older;
  expect(result.recorded).toBe(true);
  expect(result.findings.filter(f => f.kind.startsWith("engine-"))).toEqual([]);
  expect(await warnings()).toEqual(before);
  expect((await sql`select problem from engine_programs where machine = ${t.machine} and engine = 'opencode'`)[0].problem).toBe(effect === "raise" ? null : "engine-missing");
  const status = (await b.get("/")).text;
  expect(status).not.toMatch(lineLike("engineUnreadWhat"));
  if (effect === "clear") expect(status).toContain("OpenCode 1.0.0");
  // A fresh full check still reconciles warnings normally.
  expect((await runCheck(t)).recorded).toBe(true);
  expect((await warnings()).map((w: { kind: string }) => w.kind)).toEqual(effect === "clear" ? ["engine-missing"] : []);
}, SLOW);

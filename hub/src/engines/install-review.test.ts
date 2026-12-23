import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { install } from "../install.ts";
import { chatHome } from "../chat/test-chats.ts";
import { accountCore } from "../prerequisites.ts";
import { vaultPath } from "../home.ts";
import { CLI, doneAll, onDone, testHome, type TestHome } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);
const SLOW = 90_000;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) { if (await check()) return; await Bun.sleep(10); }
  throw new Error("fixture did not become ready");
}
function hanging(t: TestHome) {
  const file = join(t.root, "hanging-pids");
  const child = join(t.root, "hanging-child.ts");
  writeFileSync(child, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(file)}, process.pid + "\\n");
setInterval(() => {}, 1000);`);
  const source = `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(file)}, process.pid + "\\n");
Bun.spawn([process.execPath, ${JSON.stringify(child)}], { env: { HOME: process.env.HOME, PATH: process.env.PATH }, stdout: "inherit", stderr: "inherit" });
setInterval(() => {}, 1000);`;
  const ids = () => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(Number) : [];
  onDone(async () => { for (const pid of ids()) try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } });
  return { source, ids };
}

test("[IH16] cancelling the household question starts no later stage or service and reports no success", async () => {
  const t = testHome();
  const stop = new AbortController();
  const said: string[] = [], after: string[] = [];
  const result = await install({ ...t, signal: stop.signal, platform: process.platform, hub: { bun: process.execPath, cli: CLI },
    services: { ...t.services, start: async part => { if (stop.signal.aborted) after.push(part); return t.services.start(part); } },
    say: (...lines) => said.push(...lines), ask: async q => {
      if (q.includes(line("installAsk"))) return "main";
      if (q.includes(line("installApps"))) stop.abort();
      return null;
    },
  });
  expect(after).toEqual([]);
  expect(result).toBe(2);
  expect(said.join("\n")).not.toContain(line("installDone"));
  expect(said.join("\n")).not.toContain("no recognizer");
});

for (const stage of ["prerequisites", "vaults", "zone", "person-vault", "person-zone"] as const)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
test(`[IH16] foreground ${stage} ${signal} reaps commands before exiting without later people or success`, async () => {
  const h = await chatHome({ telegram: false });
  const t = h.t;
  if (stage === "vaults" || stage === "zone") {
    for (const [name, account] of [["Mara Lind", "9001"], ["Dr Rossi", "9002"]]) {
      const p = await h.person(name!, { discord: account! });
      if (stage === "zone") mkdirSync(vaultPath(t.home, p.id), { recursive: true });
    }
  } else h.discord.person("9001", "Mara Lind");
  const probe = hanging(t);
  if (stage === "prerequisites") writeFileSync(join(t.bin, "git"), `#!${process.execPath}\n${probe.source}`, { mode: 0o755 });
  else if (stage === "vaults" || stage === "person-vault") writeFileSync(accountCore(t.programs), probe.source);
  else {
    // Only zone creation hangs. Program checks and the person's vault setup still finish.
    const git = readFileSync(join(t.bin, "git"), "utf8");
    const real = join(t.bin, "git-real");
    writeFileSync(real, git, { mode: 0o755 });
    writeFileSync(join(t.bin, "git"), `#!${process.execPath}
if (process.argv[2] === "init") { ${probe.source.replace('import { appendFileSync } from "node:fs";', 'const { appendFileSync } = await import("node:fs");')} }
else { const p = Bun.spawn([${JSON.stringify(real)}, ...process.argv.slice(2)], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }); process.exit(await p.exited); }`, { mode: 0o755 });
    writeFileSync(accountCore(t.programs), `import { mkdirSync } from "node:fs";
if (process.argv[2] === "setup") mkdirSync(process.argv[4] + "/.git", { recursive: true });`);
  }
  const effects = join(t.root, "effects");
  const entry = join(t.root, "foreground.ts");
  writeFileSync(entry, `
import { appendFileSync } from "node:fs";
import { install } from ${JSON.stringify(join(import.meta.dir, "../install.ts"))};
import { seams } from ${JSON.stringify(CLI)};
import { homeAt } from ${JSON.stringify(join(import.meta.dir, "../home.ts"))};
import { systemClock } from ${JSON.stringify(join(import.meta.dir, "../clock.ts"))};
import { fileLog } from ${JSON.stringify(join(import.meta.dir, "../log.ts"))};
import { realRunner } from ${JSON.stringify(join(import.meta.dir, "../runner.ts"))};
const home = homeAt(${JSON.stringify(t.home.root)}), programs = ${JSON.stringify(t.programs)};
const s = seams(programs), services = s.services(home);
const note = (s: string) => appendFileSync(${JSON.stringify(effects)}, s + "\\n");
process.exit(await install({ home, programs, machine: ${JSON.stringify(t.machine)}, clock: systemClock, platform: process.platform,
  log: fileLog(home, systemClock), runner: realRunner, tailscale: s.tailscale, hub: { bun: process.execPath, cli: ${JSON.stringify(CLI)} },
  services: { ...services, start: async p => { note("start:" + p); return services.start(p); } },
  say: (...lines) => lines.forEach(note), ask: async q => q.includes("main machine of a new household") ? "main" : q.includes("who runs this install") ? ${JSON.stringify(`discord 9001 ${h.discord.guild.id}`)} : q.includes("what name should the Hub use") || q.includes("or press Enter for") ? "" : null,
}, ${JSON.stringify((stage.startsWith("person-") || stage === "prerequisites") ? undefined : stage)}));`);
  const parent = Bun.spawn([process.execPath, entry], { cwd: t.root,
    env: { HOME: t.fakeHome, PATH: t.bin, TMPDIR: t.root, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! },
    stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  onDone(async () => { parent.kill("SIGKILL"); await parent.exited; });
  await until(() => { if (parent.exitCode !== null) throw new Error("foreground exited: " + (existsSync(effects) ? readFileSync(effects, "utf8") : "")); return probe.ids().length === 2; });
  writeFileSync(effects, "");
  parent.kill(signal);
  expect(await Promise.race([parent.exited, Bun.sleep(3000).then(() => null)])).toBe(signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143);
  await until(() => !probe.ids().some(alive));
  expect(probe.ids()).toHaveLength(2);
  const said = readFileSync(effects, "utf8");
  expect(said).not.toContain("start:");
  expect(said).not.toContain(line("installDone"));
  expect(said).not.toContain(line("installNothingChanged"));
  expect(said).not.toContain("was not made");
  expect(said).not.toContain("failed");
  expect(said).not.toContain("still missing");
  expect(await new Response(parent.stderr).text()).toBe("");
}, SLOW);

test("[IH16] the join engine offer survives the runtime's first clock tick during onboarding", async () => {
  const { twoMachines } = await import("../machines/test-machines.ts");
  const { DEFAULT_PRESET } = await import("./presets.ts");
  const x = await twoMachines();
  const settings = JSON.parse(readFileSync(x.h.t.home.settings, "utf8"));
  writeFileSync(x.h.t.home.settings, JSON.stringify({ ...settings, presets: [...settings.presets, DEFAULT_PRESET] }));
  rmSync(join(x.a.bin, "claude"));
  const started = join(x.a.root, "version-started"), release = join(x.a.root, "version-release");
  writeFileSync(join(x.a.bin, "opencode"), `#!${process.execPath}
import { appendFileSync, existsSync } from "node:fs";
appendFileSync(${JSON.stringify(started)}, "probe\\n");
while (!existsSync(${JSON.stringify(release)})) await Bun.sleep(10);
console.log("2.1.4");`, { mode: 0o755 });
  const joining = x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Loft"); return ""; }, "no"]);
  onDone(async () => { writeFileSync(release, "released"); await joining; });
  await until(() => !!x.attic.runtime && existsSync(started));
  const before = (await x.h.sql`select observation from engine_programs where machine = 'attic' and engine = 'claude-code'`)[0].observation;
  x.h.t.clock.advance(1000);
  // Wait for the runtime's independent probe, not just for the clock callback to be scheduled.
  await until(() => readFileSync(started, "utf8").trim().split("\n").length >= 2);
  expect((await x.h.sql`select observation from engine_programs where machine = 'attic' and engine = 'claude-code'`)[0].observation).not.toBe(before);
  writeFileSync(release, "released");
  const result = await joining;
  await x.attic.runtime!.idle();
  expect(result.code).toBe(0);
  expect(result.said.join("\n")).toContain("install: install Claude Code for the Hub account on attic?");
}, SLOW);

test("[IH16] cancelling the initial address lookup reaps its command before installation exits", async () => {
  const { runProgram } = await import("../runner.ts");
  const t = testHome(), probe = hanging(t), stop = new AbortController();
  const program = join(t.root, "address.ts");
  writeFileSync(program, probe.source);
  const work = install({ ...t, signal: stop.signal, platform: "linux", hub: { bun: process.execPath, cli: CLI },
    tailscale: {
      address: async signal => {
        await runProgram([process.execPath, program], { env: { HOME: t.fakeHome, PATH: t.bin }, clock: t.clock, withinMs: 15_000, signal });
        return null;
      },
      setOperator: d => t.tailscale.setOperator(d), certificate: d => t.tailscale.certificate(d),
    },
    ask: async () => "main", say: () => {},
  });
  onDone(async () => { stop.abort(); for (const pid of probe.ids()) try { process.kill(pid, "SIGKILL"); } catch { /* ended */ } await work; });
  await until(() => probe.ids().length === 2);
  stop.abort();
  expect(await Promise.race([work, Bun.sleep(3000).then(() => null)])).toBe(2);
  expect(probe.ids().some(alive)).toBe(false);
}, SLOW);

for (const cancel of ["value", "registration", "token"] as const) test(`[IH16] cancelling ${cancel} leaves settings intact and starts no further registrations or false failures`, async () => {
  const { readSettings, saveSettings } = await import("../settings/settings.ts");
  const t = testHome();
  await t.install();
  saveSettings(t.home.settings, { dashboards: "http://grafana.local:3000" }, readSettings(t.home.settings).version);
  const stop = new AbortController(), said: string[] = [], registered: string[] = [];
  const code = await install({ ...t, signal: stop.signal, platform: "linux", hub: { bun: process.execPath, cli: CLI },
    services: { ...t.services, register: async part => { registered.push(part); if (cancel === "registration") stop.abort(); } },
    say: (...lines) => said.push(...lines), ask: async q => {
      if (q.includes(line("installAsk"))) return "main";
      if (cancel === "value" && q.includes(line("installSettingAsk"))) return line("settingDashboards");
      if (cancel === "value" && q.includes("new value")) { stop.abort(); return null; }
      if (cancel === "token" && q.includes(line("installApps"))) return "discord";
      if (cancel === "token" && q.includes("token")) { stop.abort(); return null; }
      return null;
    },
  }, cancel === "registration" ? "services" : undefined);
  expect(code).toBe(2);
  expect(readSettings(t.home.settings).settings.dashboards).toBe("http://grafana.local:3000");
  if (cancel === "registration") expect(registered).toHaveLength(1);
  expect(said.join("\n")).not.toContain("is now none");
  expect(said.join("\n")).not.toMatch(lineLike("installTokenRefused"));
  expect(said.join("\n")).not.toContain(line("installDone"));
}, SLOW);

test("[IH16] database readiness polling ends immediately when cancelled", async () => {
  const { untilAnswers } = await import("../install.ts");
  const t = testHome(), stop = new AbortController();
  await t.install(["main"], "database");
  await t.services.stop("database");
  let settled = false;
  const waiting = untilAnswers(t.home, stop.signal).then(() => "ready", error => error.name).finally(() => { settled = true; });
  await Bun.sleep(50);
  expect(settled).toBe(false);
  stop.abort();
  expect(await Promise.race([waiting, Bun.sleep(200).then(() => "waiting")])).toBe("AbortError");
}, SLOW);

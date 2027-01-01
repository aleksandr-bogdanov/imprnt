import { afterEach, expect, test } from "bun:test";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testBoard } from "./board/test-board.ts";
import { install } from "./install.ts";
import { realRunner } from "./runner.ts";
import { FakeTailscale } from "./tailscale.ts";
import { CLI, doneAll, testHome } from "./test-home.ts";
import { refreshGrafana } from "./machines/test-refresh.ts";
import { line } from "./text/catalog.ts";
import { lineLike } from "./test-lines.ts";

afterEach(doneAll);

for (const stage of ["database", "grafana"] as const)
test(`[IH24][GF01] a refresh's ${stage} manual command reaches the Board and clears after repair`, async () => {
  const t = testHome();
  await t.install();
  const annex = readFileSync(join(t.bin, "git-annex"));
  if (stage === "database") rmSync(join(t.bin, "git-annex"));
  else { await refreshGrafana(t); renameSync(join(t.bin, "docker"), join(t.bin, "docker-off")); }
  const run = () => install({ ...t, platform: "linux", hub: { bun: process.execPath, cli: CLI }, say: () => {}, ask: async () => null }, stage, false, true);
  // An Update never fails on Grafana or Docker (IH37 GF01); Docker's command to run by hand still reaches the Board (IH24).
  expect(await run()).toBe(stage === "grafana" ? 0 : 2);
  const b = await testBoard(t);
  const command = stage === "database" ? "sudo apt-get install --yes git-annex" : "sudo apt-get install --yes docker.io";
  expect((await b.get("/")).text).toContain(`Run ${command} in Terminal on this machine, then try again.`);
  if (stage === "database") writeFileSync(join(t.bin, "git-annex"), annex, { mode: 0o755 });
  else renameSync(join(t.bin, "docker-off"), join(t.bin, "docker"));
  expect(await run()).toBe(0);
  expect((await b.get("/")).text.split(line("historyHeading"))[0]).not.toContain(`Run ${command} in Terminal`);
}, 90_000);

for (const stage of ["database", "grafana"] as const) for (const how of ["by hand", "by the install"] as const)
test(`[IH24][GF01] a refresh's ${stage} manual command clears when an install at the terminal finds the program ${how}`, async () => {
  const t = testHome();
  await t.install();
  const annex = readFileSync(join(t.bin, "git-annex"));
  if (stage === "database") rmSync(join(t.bin, "git-annex"));
  else { await refreshGrafana(t); renameSync(join(t.bin, "docker"), join(t.bin, "docker-off")); }
  expect(await install({ ...t, platform: "linux", hub: { bun: process.execPath, cli: CLI }, say: () => {}, ask: async () => null }, stage, false, true)).toBe(stage === "grafana" ? 0 : 2);
  const b = await testBoard(t);
  const command = stage === "database" ? "sudo apt-get install --yes git-annex" : "sudo apt-get install --yes docker.io";
  expect((await b.get("/")).text).toContain(`Run ${command} in Terminal on this machine, then try again.`);
  const found = () => stage === "database" ? writeFileSync(join(t.bin, "git-annex"), annex, { mode: 0o755 }) : renameSync(join(t.bin, "docker-off"), join(t.bin, "docker"));
  if (how === "by hand") found();
  // The install's own command on a Mac needs no administrator, so it runs here without a terminal.
  const ran: string[][] = [];
  const runner = { run: async (c: string[]) => { ran.push(c); if (c[0] === "brew") found(); return 0; } };
  expect(await install({ ...t, runner, platform: how === "by hand" ? "linux" : "darwin", hub: { bun: process.execPath, cli: CLI }, say: () => {},
    ask: async q => q.includes("main machine") ? "main" : "yes" }, stage)).toBe(0);
  expect(ran.some(c => c[0] === "brew")).toBe(how === "by the install");
  expect((await b.get("/")).text.split(line("historyHeading"))[0]).not.toContain(`Run ${command} in Terminal`);
}, 90_000);

test("[GF01][IH24] a failed Docker install warns and continues to repair and the model key question, then ends saying that part failed", async () => {
  const t = testHome({ runs: () => 7 });
  const said: string[] = [], started: string[] = [], asked: string[] = [];
  const code = await install({ ...t, platform: "darwin", hub: { bun: process.execPath, cli: CLI },
    services: { ...t.services, start: async part => { started.push(part); return t.services.start(part); } },
    say: (...lines) => said.push(...lines), ask: async q => { asked.push(q); return q.includes("main machine") ? "main" : q === line("installAiAsk") ? "openrouter" : lineLike("grafanaNoDockerCli").test(q) ? "yes" : null; },
  });
  expect(code).toBe(2);
  expect(said.join(" ")).toContain("brew install --cask docker failed");
  expect(said).toContain(line("installPartly"));
  expect(said.join(" ")).not.toMatch(/nothing changed|the Hub is installed on this machine/);
  expect(started).toContain("repair");
  expect(asked.some(q => q.includes("OpenRouter"))).toBe(true);
}, 90_000);

test("[IH25] an unattended Tailscale operator refusal names the command without a password prompt", async () => {
  const t = testHome(), tailscale = new FakeTailscale();
  tailscale.operator = null;
  const said: string[] = [];
  // Unattended is handed, so a run from an interactive terminal tests the same thing.
  expect(await tailscale.setOperator({ ...t, runner: realRunner, terminal: () => false, say: (...lines) => said.push(...lines) })).toBe(false);
  expect(said.join(" ")).toContain("Run sudo -- tailscale set --operator=hub-user in Terminal");
});

test("[IH24][IH25] an update's refresh never runs the operator grant's sudo, even from a process with a terminal", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  t.tailscale.operator = null;
  t.runner.ran = [];
  const said: string[] = [];
  const code = await install({ ...t, terminal: () => true, platform: "linux", hub: { bun: process.execPath, cli: CLI }, say: (...l) => said.push(...l), ask: async () => null }, undefined, false, true);
  expect(code).toBe(2);
  expect(t.runner.ran).toEqual([]);
  expect(said.join(" ")).toContain("Run sudo -- tailscale set --operator=hub-user in Terminal");
}, 90_000);

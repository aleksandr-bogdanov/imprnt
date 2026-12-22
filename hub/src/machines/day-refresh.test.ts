import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "../test-gate.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, onDone, testHome } from "../test-home.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { apiOf, dashboardFiles, installGrafana, syncDashboards } from "../grafana/grafana.ts";
import { installFakeDocker, whileHanging } from "../grafana/test-docker.ts";
import { FakeGrafana } from "../grafana/test-grafana.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { refreshGrafana } from "./test-refresh.ts";
import { twoMachines } from "./test-machines.ts";
import { askUpdate, runUpdate } from "./update.ts";
import { GRAFANA_REFRESH_MS, install } from "../install.ts";
import { CLI } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

// A refresh that leaves Grafana for the Board's check says why in one line and closes with the done line, never with
// "nothing changed" (X35 IH37).
const WAITS = "was not updated, so its dashboards wait";
const DONE = line("installDone");

test("[IH37] the updater's emitted install command completes through the real CLI with no stdin", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  await sql`insert into hub_release (singleton, checked_at, version) values (true, ${t.clock.now()}, '1.2.0')`;
  await askUpdate(sql, t.clock.now());
  await refreshGrafana(t);
  const installs: Awaited<ReturnType<typeof t.cliBeside>>[] = [];
  const packages: string[][] = [];
  await runUpdate({ ...t, sql, version: () => "1.2.0", runner: { async run(command) {
    if (command[0] === "npm") { packages.push(command); return 0; }
    expect(command[0]).toBe("imprnt-hub");
    const result = await t.cliBeside(command.slice(1));
    installs.push(result);
    return result.code;
  } } });
  expect(installs).toHaveLength(1);
  expect(installs[0]!.code).toBe(0);
  expect(installs[0]!.out).toContain(line("installDatabaseReady"));
  expect((await sql`select state from updates`)[0].state).toBe("done");
  expect(packages).toEqual([["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"]]);
}, 120_000);

test("[IH10][IH19][IH37] added-machine refresh keeps only chats and repair service definitions", async () => {
  const x = await twoMachines();
  expect(saveSettings(x.h.t.home.settings, { ownPrograms: "off" }, readSettings(x.h.t.home.settings).version).ok).toBe(true);
  await x.joined();
  expect(readSettings(x.a.home.settings).settings.ownPrograms).toBe("off");
  const definitions = () => Object.fromEntries(readdirSync(x.a.home.services).filter(f => /\.(plist|service)$/.test(f)).sort().map(f => [f, readFileSync(join(x.a.home.services, f), "utf8")]));
  const before = definitions();
  expect(Object.keys(before)).toHaveLength(2);
  for (const text of Object.values(before)) expect(text).toContain(join(x.a.bin, "bun"));
  for (let i = 0; i < 2; i++) {
    const result = await x.a.cliBeside(["install", "--refresh"]);
    expect(result.code).toBe(0);
    expect(definitions()).toEqual(before);
  }
  expect(existsSync(x.a.home.data)).toBe(false);
}, 120_000);

releaseTest("[IH37][GF22] requested refresh installs untouched dashboards and asks once about personal edits with automatic install steps off", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const fake = new FakeGrafana();
  onDone(async () => fake.stop());
  const docker = installFakeDocker(t.bin, join(t.root, "docker"));
  expect(saveSettings(t.home.settings, { grafanaPort: new URL(fake.url).port, installSteps: "off" }, readSettings(t.home.settings).version).ok).toBe(true);
  // The fake Docker front stands for this HTTP server, which is already listening on its own random port.
  const d = { ...t, sql, portFree: () => true };
  const installed = await installGrafana(d);
  if (!installed.ok) throw new Error(installed.said.join("\n"));
  const api = (await apiOf(d, installed.at))!;
  const files = dashboardFiles();
  await syncDashboards(d, api, files.map(f => ({ ...f, hash: `old-${f.hash}`, json: { ...f.json, description: "Previous release" } })));
  const changed = files[0]!;
  fake.edit(changed.uid, dashboard => { dashboard.description = "My own charts"; });
  const personal = structuredClone(fake.dashboards.get(changed.uid));
  const before = await sql`select uid, file_hash, asked from grafana_dashboards order by uid`;
  const writesBefore = fake.writes.length;
  // Docker downtime warns and leaves dashboards pending, even with automatic repair disabled.
  for (const denied of [false, true]) {
    docker.change(s => { s.running = false; s.denied = denied; });
    const failed = await t.cliBeside(["install", "--refresh"]);
    expect(failed.code).toBe(0);
    expect(failed.out).toContain(denied ? "cannot use Docker" : "Docker");
    expect(await sql`select uid, file_hash, asked from grafana_dashboards order by uid`).toEqual(before);
    expect(fake.writes).toHaveLength(writesBefore);
  }
  docker.change(s => { s.running = true; s.denied = false; });
  expect((await t.cliBeside(["install", "--refresh"])).code).toBe(0);
  expect(fake.dashboards.get(changed.uid)).toEqual(personal);
  const rows = await sql`select uid, file_hash, asked, asked_at from grafana_dashboards order by uid` as { uid: string; file_hash: string; asked: string | null; asked_at: Date | null }[];
  expect(rows.find(r => r.uid === changed.uid)!.asked).toBe(changed.hash);
  for (const f of files.slice(1)) expect(rows.find(r => r.uid === f.uid)!.file_hash).toBe(f.hash);
  // Re-running the same release keeps the question's timestamp, then respects No as well.
  expect((await t.cliBeside(["install", "--refresh"])).code).toBe(0);
  expect(await sql`select uid, file_hash, asked, asked_at from grafana_dashboards order by uid`).toEqual(rows);
  await sql`update grafana_dashboards set asked = ${`no:${changed.hash}`} where uid = ${changed.uid}`;
  const writes = fake.writes.length;
  expect((await t.cliBeside(["install", "--refresh"])).code).toBe(0);
  expect((await sql`select asked from grafana_dashboards where uid = ${changed.uid}`)[0].asked).toBe(`no:${changed.hash}`);
  expect(fake.writes).toHaveLength(writes);
  expect(fake.dashboards.get(changed.uid)).toEqual(personal);
  let firstUnreadyProbe: number | undefined;
  fake.healthReady = () => { firstUnreadyProbe ??= Date.now(); return false; };
  // Grafana not answering in time warns and finishes the refresh, its dashboards left for the Board's check (GF23).
  const unready = await t.cliBeside(["install", "--refresh"]);
  expect(unready.code).toBe(0);
  expect(unready.out).toMatch(lineLike("grafanaUpdateWaits"));
  expect(firstUnreadyProbe).toBeDefined();
  // The 30-second readiness deadline starts after CLI startup and the install stages.
  expect(Date.now() - firstUnreadyProbe!).toBeLessThan(45_000);
  expect(fake.writes).toHaveLength(writes);
}, 180_000);


for (const platform of ["darwin", "linux"] as const) for (const refused of [false, true]) test(`[IH29][IH37][GF01] Update completes without Docker on ${platform} after ${refused ? "a refused install" : "declining the offer"}`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake } = await refreshGrafana(t);
  renameSync(join(t.bin, "docker"), join(t.bin, "docker-off"));
  const said: string[] = [];
  const answers = ["main", refused ? "yes" : "no"];
  const installation = { ...t, platform, terminal: () => true, hub: { bun: process.execPath, cli: CLI }, say: (...s: string[]) => said.push(...s),
    ask: async () => answers.shift() ?? null, runner: { run: async () => 1 } };
  // A person's first install at a terminal: a no to Docker is a plain decline, an installer that fails leaves the chosen
  // Grafana not set up, a part that failed (IH24). Either way the Update after it completes without Docker.
  const first = await install(installation, "grafana");
  expect(first, said.join("\n")).toBe(refused ? 2 : 0);
  expect(said.join(" ")).toContain(refused ? "failed" : "Docker was not installed");
  said.length = 0;
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  let version = "1.0.0";
  const packages: string[][] = [];
  const asked: string[] = [];
  await askUpdate(sql, t.clock.now(), undefined, "1.2.0");
  await runUpdate({ ...t, sql, version: () => version, runner: { async run(c) {
    if (c[0] === "npm") { packages.push(c); version = c.at(-1)!.split("@")[1]!; return 0; }
    return install({ ...installation, ask: async q => { asked.push(q); return null; } }, undefined, false, true);
  } } });
  expect((await sql`select state from updates`)[0].state).toBe("done");
  expect(version).toBe("1.2.0");
  expect(packages).toHaveLength(1);
  expect(fake.writes).toHaveLength(0);
  expect(said.filter(l => lineLike("grafanaNoDocker").test(l))).toHaveLength(1);
  expect(said.join(" ")).not.toContain(WAITS);
  expect(said.at(-1)).toBe(DONE);
  expect(asked.some(q => q.includes("Install it?"))).toBe(false);
  const { grafanaObserver } = await import("../grafana/observe.ts");
  const looked = await grafanaObserver({ tailscale: t.tailscale, platform }).look({ ...t, sql, since: t.clock.now() });
  if (Array.isArray(looked)) throw new Error("expected Grafana findings");
  expect(looked.findings?.map(f => f.kind)).toContain("grafana-no-docker");
  expect(looked.repairs).toEqual([]);
}, 120_000);


test("[IH37][GF04] refresh waits for Grafana startup before writing the release dashboards", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake, docker } = await refreshGrafana(t);
  docker.change(s => { s.containers.find(c => c.name === "imprnt.hub.grafana")!.image = "grafana/grafana-oss:old"; });
  let firstProbe: number | undefined;
  let probes = 0;
  fake.healthReady = () => {
    firstProbe ??= Date.now();
    probes++;
    return Date.now() - firstProbe >= 1_000;
  };
  expect((await t.cliBeside(["install", "--refresh"])).code).toBe(0);
  expect(probes).toBeGreaterThan(1);
  expect(fake.writes.map(w => w.uid).sort()).toEqual(dashboardFiles().map(f => f.uid).sort());
}, 120_000);

for (const platform of ["darwin", "linux"] as const) test(`[IH29][IH34][GF23] Update completes with Docker stopped on ${platform} and leaves dashboard repair guidance`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake, docker } = await refreshGrafana(t);
  docker.change(s => { s.running = false; });
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const said: string[] = [];
  let version = "1.0.0";
  const packages: string[][] = [];
  await askUpdate(sql, t.clock.now(), undefined, "1.2.0");
  await runUpdate({ ...t, sql, version: () => version, runner: { async run(c) {
    if (c[0] === "npm") { packages.push(c); version = c.at(-1)!.split("@")[1]!; return 0; }
    return await install({ ...t, platform, hub: { bun: process.execPath, cli: CLI }, say: (...s) => said.push(...s), ask: async () => null }, undefined, false, true);
  } } });
  expect((await sql`select state from updates`)[0].state).toBe("done");
  expect(version).toBe("1.2.0");
  expect(packages).toHaveLength(1);
  expect(fake.writes).toHaveLength(0);
  expect(docker.state().running).toBe(false);
  expect(said.filter(l => l.includes(platform === "darwin" ? "Charts will return once someone signs in" : "Start Docker"))).toHaveLength(1);
  expect(said.join(" ")).not.toContain(WAITS);
  expect(said.at(-1)).toBe(DONE);
  const { grafanaObserver } = await import("../grafana/observe.ts");
  const looked = await grafanaObserver({ tailscale: t.tailscale, platform }).look({ ...t, sql, since: t.clock.now() });
  if (Array.isArray(looked)) throw new Error("expected Grafana findings");
  expect(looked.findings?.map(f => f.kind)).toContain("grafana-docker-stopped");
  expect(looked.repairs).toEqual([]);
}, 120_000);

for (const enabled of [true, false]) test(`[IH19][IH37] a healthy Linux refresh with system Docker enabled=${enabled} needs no fresh sudo authorization`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake, docker } = await refreshGrafana(t);
  docker.change(s => { s.bootEnabled = enabled; });
  const privileged: string[][] = [];
  const code = await install({ ...t, platform: "linux", hub: { bun: process.execPath, cli: CLI }, say: () => {}, ask: async () => null,
    runner: { async run(c, opts) { if (c[0] === "sudo") { privileged.push(c); opts?.errors?.("sudo: a password is required\n"); return 1; } return 0; } },
  }, undefined, false, true);
  expect(code).toBe(0);
  expect(privileged).toEqual([]);
  expect(docker.state().bootEnabled).toBe(enabled);
  expect(fake.writes).toHaveLength(4);
}, 120_000);

for (const phase of ["readiness", "dashboard", "saved"] as const) test(`[IH16][IH37] interruption during Grafana ${phase} stops further dashboard writes`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake } = await refreshGrafana(t);
  if (phase === "saved") {
    const sql = connect(t.home, machineLogin(t.machine));
    try {
      await sql`update grafana_state set import_saved = true`;
      for (const f of dashboardFiles()) await sql`insert into grafana_saved (uid, json) values (${f.uid}, ${f.json})`;
    } finally { await sql.close(); }
  }
  let interrupted = false;
  let interruptedAt = 0;
  const interrupt = () => { if (!interrupted) { interrupted = true; interruptedAt = Date.now(); process.emit("SIGINT"); } };
  if (phase === "readiness") fake.healthReady = () => { interrupt(); return false; };
  else fake.afterWrite = interrupt;
  const code = await install({ ...t, platform: process.platform, hub: { bun: process.execPath, cli: CLI }, say: () => {}, ask: async () => null }, "grafana", false, true);
  expect(code).toBe(130);
  expect(interrupted).toBe(true);
  expect(Date.now() - interruptedAt).toBeLessThan(5_000);
  expect(fake.writes).toHaveLength(phase === "readiness" ? 0 : 1);
}, 60_000);

test("[IH29][GF23] Docker stopping during dashboard synchronization leaves the Update successful", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake, docker } = await refreshGrafana(t);
  fake.afterWrite = () => { docker.change(s => { s.running = false; }); fake.up = false; };
  const said: string[] = [];
  const code = await install({ ...t, platform: "darwin", hub: { bun: process.execPath, cli: CLI }, say: (...s) => said.push(...s), ask: async () => null }, "grafana", false, true);
  expect(code).toBe(0);
  expect(fake.writes).toHaveLength(1);
  expect(said.join(" ")).toMatch(lineLike("grafanaDockerSignIn"));
}, 60_000);

// Every Grafana or Docker state short of an interruption leaves an Update successful, with one line for its cause and
// the Board's check carrying the warning or repair (IH29 IH37 GF23 X35). Docker answers in each of these. A login item
// the Hub did not make is said once, and Grafana's step goes on: nothing waits.
const grafanaStates = {
  taken: { platform: "linux", said: "the Hub did not make it, so Grafana was not started", kind: "grafana-taken" },
  "taken on macOS": { platform: "darwin", said: "the Hub did not make it, so Grafana was not started", kind: "grafana-taken" },
  address: { platform: "linux", said: "is not this machine's Tailscale address, so Grafana was not started", kind: "grafana-address" },
  "login item": { platform: "darwin", said: "Docker Desktop login item the Hub did not make", kind: null },
  "not answering": { platform: "linux", said: WAITS, kind: "repairGrafanaHealth" },
  "failed run": { platform: "linux", said: "Docker could not start Grafana's containers", kind: "repairGrafanaGone" },
  "API error": { platform: "linux", said: WAITS, kind: "repairGrafanaDashboards" },
  "no API connection": { platform: "linux", said: WAITS, kind: "repairGrafanaGone" },
} as const;
for (const [state, c] of Object.entries(grafanaStates)) releaseTest(`[IH29][IH37][GF23] Update completes on the new version when Grafana is ${state}`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake, docker } = await refreshGrafana(t);
  const own = (name: string) => docker.state().containers.find(x => x.name === name)!;
  if (state.startsWith("taken")) docker.change(s => { s.containers.find(x => x.name === "imprnt.hub.grafana")!.labels = {}; });
  if (state === "address") expect(saveSettings(t.home.settings, { grafanaAddress: "100.64.0.99" }, readSettings(t.home.settings).version).ok).toBe(true);
  if (state === "login item") {
    const agents = join(t.programs.home, "Library", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "imprnt.hub.docker-desktop.plist"), "<plist>an earlier release's agent</plist>\n");
  }
  if (state === "not answering") fake.up = false;
  // A release with a new Grafana program replaces the container, which then cannot be pulled or stops at once.
  if (state === "failed run" || state === "no API connection") docker.change(s => {
    s.containers.find(x => x.name === "imprnt.hub.grafana")!.image = "grafana/grafana-oss:old";
    if (state === "failed run") s.runFails = true; else s.exitsOnRun = true;
  });
  if (state === "API error") fake.writesFail = true;
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const said: string[] = [];
  let version = "1.0.0";
  const packages: string[][] = [];
  const codes: number[] = [];
  await askUpdate(sql, t.clock.now(), undefined, "1.2.0");
  await runUpdate({ ...t, sql, version: () => version, runner: { async run(cmd) {
    if (cmd[0] === "npm") { packages.push(cmd); version = cmd.at(-1)!.split("@")[1]!; return 0; }
    const code = await install({ ...t, platform: c.platform, hub: { bun: process.execPath, cli: CLI }, say: (...s) => said.push(...s), ask: async () => null }, undefined, false, true);
    codes.push(code);
    return code;
  } } });
  expect(codes).toEqual([0]);
  expect((await sql`select state from updates`)[0].state).toBe("done");
  expect(version).toBe("1.2.0");
  expect(packages).toHaveLength(1);
  // One line for the cause, never a second "not updated" line after it, and a closing line that never says all was
  // already in place while Grafana waits (X35).
  expect(said.filter(l => l.includes(c.said))).toHaveLength(1);
  if (c.said !== WAITS) expect(said.join(" ")).not.toContain(WAITS);
  expect(said.at(-1)).toBe(DONE);
  expect(said.join(" ")).not.toMatch(lineLike("repairDockerFailed"));
  if (state === "no API connection") expect(own("imprnt.hub.grafana").running).toBe(false);
  if (c.kind === null) { expect(fake.writes.map(w => w.uid).sort()).toEqual(dashboardFiles().map(f => f.uid).sort()); return; }
  const { grafanaObserver } = await import("../grafana/observe.ts");
  const looked = await grafanaObserver({ tailscale: t.tailscale, platform: c.platform }).look({ ...t, sql, since: t.clock.now() });
  if (Array.isArray(looked)) throw new Error("expected Grafana findings");
  const found = [...(looked.findings ?? []).map(f => f.kind), ...looked.repairs.map(r => JSON.stringify(r.problem))].join(" ");
  expect(found).toContain(c.kind);
}, 120_000);

// A Docker that answers but then never answers a command cannot use up the Update's ten minutes: each command has its
// own time and Grafana's step its own, so the hang ends as Grafana waiting and the Update finishes (IH37 GF23). The
// Update's own deadline reaches the refresh, as the updater hands it.
// Each hang ends on its own command's time and is said once by its cause, never followed by the waits line (X35).
const hungCause: Record<string, string> = { run: "Docker could not start Grafana's containers", ps: "Docker did not answer when the install listed its containers" };
for (const hangs of [["network create", "rm", "run"], ["ps"]]) releaseTest(`[IH29][IH37][GF23][X35] an Update finishes when Docker answers but hangs on ${hangs.join(", ")}: Grafana waits, within its own time`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const { fake, docker } = await refreshGrafana(t);
  // A release with a new Grafana program replaces its container, and its network is gone as well.
  docker.change(s => {
    s.containers.find(x => x.name === "imprnt.hub.grafana")!.image = "grafana/grafana-oss:old";
    s.networks = []; s.networkLabels = {}; s.hangs = hangs;
  });
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const said: string[] = [];
  let version = "1.0.0";
  const codes: number[] = [];
  await askUpdate(sql, t.clock.now(), undefined, "1.2.0");
  const start = t.clock.now().getTime();
  const update = runUpdate({ ...t, sql, version: () => version, runner: { async run(cmd, opts) {
    if (cmd[0] === "npm") { version = cmd.at(-1)!.split("@")[1]!; return 0; }
    const code = await install({ ...t, platform: "linux", ...(opts?.signal ? { signal: opts.signal } : {}), hub: { bun: process.execPath, cli: CLI }, say: (...s) => said.push(...s), ask: async () => null }, undefined, false, true);
    codes.push(code);
    return code;
  } } });
  await whileHanging(docker, t.clock, update);
  await update;
  expect(codes).toEqual([0]);
  expect((await sql`select state from updates`)[0].state).toBe("done");
  expect(version).toBe("1.2.0");
  expect(said.filter(l => l.includes(hungCause[hangs.at(-1)!]!))).toHaveLength(1);
  expect(said.join(" ")).not.toContain(WAITS);
  expect(said.join(" ")).not.toMatch(lineLike("grafanaTakenCli"));
  expect(said.at(-1)).toBe(DONE);
  expect(fake.writes).toHaveLength(0);
  // Grafana's own time, well inside the ten minutes the Update gives the whole refresh.
  expect(t.clock.now().getTime() - start).toBeLessThanOrEqual(GRAFANA_REFRESH_MS + 60_000);
}, 120_000);

test("[IH34][IH37][X35] a Linux Update whose Docker answers once and then stops runs no sudo and says the one Docker line", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  await refreshGrafana(t);
  // Docker answers the refresh's first command and then stops: every later one fails, as a daemon going down does. The
  // fake answers by its program's name, so the real one moves to a folder of its own, still called docker.
  const realBin = join(t.root, "real-docker");
  mkdirSync(realBin);
  renameSync(join(t.bin, "docker"), join(realBin, "docker"));
  writeFileSync(join(realBin, ".fake-docker"), readFileSync(join(t.bin, ".fake-docker")));
  // The Hub's Docker commands run side by side, so the first is told by an atomic mkdir; the test's PATH holds no cat.
  const first = join(t.root, "docker-answered"), refused = join(t.root, "docker-refused");
  writeFileSync(join(t.bin, "docker"), `#!/bin/sh\nif /bin/mkdir '${first}' 2>/dev/null; then exec '${join(realBin, "docker")}' "$@"; fi\necho "$*" >> '${refused}'\necho "Cannot connect to the Docker daemon. Is the docker daemon running?" >&2\nexit 1\n`, { mode: 0o755 });
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const said: string[] = [];
  let version = "1.0.0";
  const codes: number[] = [];
  await askUpdate(sql, t.clock.now(), undefined, "1.2.0");
  await runUpdate({ ...t, sql, version: () => version, runner: { async run(cmd) {
    if (cmd[0] === "npm") { version = cmd.at(-1)!.split("@")[1]!; return 0; }
    const code = await install({ ...t, platform: "linux", hub: { bun: process.execPath, cli: CLI }, say: (...s) => said.push(...s), ask: async () => null }, undefined, false, true);
    codes.push(code);
    return code;
  } } });
  expect(codes).toEqual([0]);
  expect((await sql`select state from updates`)[0].state).toBe("done");
  expect(readFileSync(refused, "utf8").trim().split("\n").length).toBeGreaterThanOrEqual(1);
  expect(t.runner.ran.filter(c => c[0] === "sudo")).toEqual([]);
  expect(said.join(" ")).not.toMatch(lineLike("repairDockerFailed"));
  expect(said.filter(l => l.includes(line("chartsDockerStoppedValue")))).toHaveLength(1);
  expect(said.join(" ")).not.toContain(WAITS);
  expect(said.at(-1)).toBe(DONE);
}, 120_000);

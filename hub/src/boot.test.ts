import { macHelperName } from "./mac-service-helper.ts";
import { afterEach, expect, test } from "bun:test";
import { releaseTest } from "./test-gate.ts";
import { chmodSync, mkdtempSync, statSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { install, startParts, uninstallServices } from "./install.ts";
import { MAC_PROVISION, managerServices, PROVISION_FAILED } from "./service-manager.ts";
import { PARTS, labelOf, renderServices } from "./services.ts";
import { installFakeManager } from "./test-manager.ts";
import { CLI, doneAll, freePort, onDone, testHome } from "./test-home.ts";
import { readSettings, saveSettings } from "./settings/settings.ts";
import { twoMachines } from "./machines/test-machines.ts";
import { partsObserver } from "./repair/observe.ts";
import { connect } from "./store/postgres.ts";
import { homeAt, machineLogin } from "./home.ts";
import { addressesUp } from "./database-wait.ts";
import { readValue } from "./secrets/store.ts";
import { lineLike } from "./test-lines.ts";
import { line } from "./text/catalog.ts";

afterEach(doneAll, 60_000);

async function until(check: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 200; i++) { if (await check()) return true; await Bun.sleep(25); }
  return false;
}
function rig(platform: "darwin" | "linux", t = testHome()) {
  if (!existsSync(t.home.settings)) saveSettings(t.home.settings, { port: String(freePort()), ownPrograms: "off", installSteps: "off" }, readSettings(t.home.settings).version);
  const hub = { bun: process.execPath, cli: CLI };
  const fake = installFakeManager(t.bin, join(t.root, "manager"), {
    loaded: {},
    env: { IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT!, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", TMPDIR: t.root },
  });
  const services = managerServices({ platform, home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  onDone(() => fake.powerOff());
  return { t, hub, fake, services };
}

releaseTest("[IH04][IH19] a Mac install rerun from a different shell PATH repairs every registration and reaches the model key", async () => {
  const { t, hub, fake, services } = rig("darwin");
  const run = (current: typeof services, programs: typeof t.programs, key: string) => install({
    ...t, hub, platform: "darwin", services: current, programs, say() {},
    ask: async (q) => q.includes("main machine") ? "main" : q === line("installAiAsk") ? "openrouter" : lineLike("installModelKeyAsk").test(q) ? key : null,
  });
  expect(await run(services, t.programs, "")).toBe(0);
  // Automatic repairs are off in this rig; start these parts explicitly to check their loaded environments too.
  for (const part of ["board", "chats"] as const) await services.start(part);
  const programs = { ...t.programs, path: `${t.bin}:${join(t.root, "another-shell-bin")}` };
  fake.set({ ...fake.state(), noTerminal: true });
  const rerun = managerServices({ platform: "darwin", home: t.home, hub, programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  expect(await rerun.registered!("chats")).toBe(false);
  expect(await run(rerun, programs, "invented-rerun-model-key")).toBe(0);
  expect(readValue(t.home, "keys/openrouter")).toBe("invented-rerun-model-key");
  for (const part of PARTS) {
    expect(await rerun.registered!(part)).toBe(true);
    expect(fake.state().loaded[labelOf(part)]!.env!.PATH).toBe(programs.path);
  }
  expect(fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(1);
}, 60_000);

for (const platform of ["darwin", "linux"] as const) {
  test(`[IH04][IH34] ${platform}: the installed Hub answers after all processes are lost and only the manager's boot set starts`, async () => {
    const { t, hub, fake, services } = rig(platform);
    const port = freePort();
    saveSettings(t.home.settings, { port: String(port), ownPrograms: "off" }, readSettings(t.home.settings).version);
    const queue = ["main", "openrouter", ""];
    // On Linux, with no terminal for sudo, Docker's install is refused and only Grafana is left unset: the install sets
    // up everything else and ends saying a part failed (IH24). The terminal is handed, so where the test runs from
    // does not change it.
    const said: string[] = [];
    expect(await install({ home: t.home, platform, hub, programs: t.programs, machine: t.machine, tailscale: t.tailscale, terminal: () => false,
      services, clock: t.clock, log: t.log, runner: t.runner, say: (...l) => said.push(...l), ask: async () => queue.shift() ?? null })).toBe(platform === "linux" ? 2 : 0);
    if (platform === "linux") expect(said.join(" ")).toContain("Run sudo apt-get install --yes docker.io in Terminal");

    for (const part of PARTS) expect(await services.registered!(part)).toBe(true);
    await services.start("board");
    const answers = async () => {
      try { const r = await fetch(`http://127.0.0.1:${port}/settings`, { signal: AbortSignal.timeout(200) }); return r.ok && (await r.text()).includes("Settings"); }
      catch { return false; }
    };
    expect(await until(answers)).toBe(true);
    await fake.powerOff();
    expect(fake.state().loaded).toEqual({});
    expect(await answers()).toBe(false);
    // No install, repair pass or Services.start is called after power is restored.
    await fake.boot(platform);
    expect(Object.keys(fake.state().loaded).sort()).toEqual(PARTS.map(labelOf).sort());
    expect(await until(async () => { await fake.restartExited(); return answers(); })).toBe(true);
    await fake.crash(labelOf("board"));
    expect(await until(answers)).toBe(true);
    await uninstallServices(services);
    if (platform === "linux") expect(fake.state().enabled ?? {}).toEqual({});
    await fake.powerOff();
    await fake.boot(platform);
    expect(fake.state().loaded).toEqual({});
    expect(await answers()).toBe(false);
    expect(existsSync(t.home.settings)).toBe(true);
  }, 60_000);

  test(`[IH04][IH34] ${platform}: an added machine registers only chats and repair and returns without a login`, async () => {
    const x = await twoMachines({ start: new Date().toISOString() });
    await x.board.post("/settings", { version: readSettings(x.h.t.home.settings).version, ownPrograms: "off", installSteps: "off" });
    await x.joined();
    await x.atticServices.stop("chats");
    const { fake, services } = rig(platform, x.a);
    // The real CLI resolves the machine identity from its installed home.
    const chat = await x.h.chat(x.mara.id, "discord", "Upstairs");
    await x.h.sql`update chats set machine = 'attic' where id = ${chat.id}`;
    x.a.engines.script({ steps: [{ text: "Back after the reboot." }] });
    await startParts(services, x.a.home);
    await fake.reboot(platform);
    expect(Object.keys(fake.state().loaded).sort()).toEqual([labelOf("chats"), labelOf("repair")]);
    const message = x.h.discord.say(chat.place, "111", "Are you back?");
    const answered = await until(async () => { await x.run(1); await Bun.sleep(50); return (await x.h.message(message.id))?.delivered_at != null; });
    expect(answered).toBe(true);
    expect(x.h.discord.messages.some((m) => m.channel_id === chat.place && m.content.includes("Back after the reboot."))).toBe(true);
    for (const part of ["chats", "repair"] as const) {
      expect(await services.running(part)).toBe(true);
      expect(fake.state().loaded[labelOf(part)]?.pid).toBeGreaterThan(0);
    }
    for (const part of ["database", "board"] as const) expect(await services.registered!(part)).toBe(false);
    await uninstallServices(services);
    await fake.reboot(platform);
    expect(fake.state().loaded).toEqual({});
  }, 120_000);

  test(`[SR04][IH04] ${platform}: repair detects lost boot registration even while the service is running`, async () => {
    const { t, fake, services } = rig(platform);
    expect((await t.install()).code).toBe(0);
    // The test's database stays under its original fake; manager parts here are just processes in its state.
    fake.set({ ...fake.state(), loaded: {} });
    await services.start("chats");
    if (platform === "darwin") rmSync(join(fake.daemons, `${labelOf("chats")}.plist`));
    else fake.set({ ...fake.state(), enabled: {} });
    expect(await services.running("chats")).toBe(true);
    expect(await services.registered!("chats")).toBe(false);
    const sql = connect(t.home, machineLogin(t.machine));
    try {
      const found = await partsObserver.look({ home: t.home, sql, services, programs: t.programs, machine: t.machine, clock: t.clock, since: t.clock.now() });
      const repair = (Array.isArray(found) ? found : found.repairs).find((r) => r.part === "chats")!;
      expect(repair).toBeDefined();
      expect(await repair.run()).toEqual({ ok: true });
      expect(await services.registered!("chats")).toBe(true);
    } finally { await sql.close(); }
  }, 60_000);

  test(`[IH04][IH17] ${platform}: replacing a definition updates the same boot registration; removal leaves unrelated services`, async () => {
    const { t, hub, fake, services } = rig(platform);
    hub.cli = join(t.root, "old-cli.ts");
    writeFileSync(hub.cli, "setInterval(() => {}, 1000);");
    fake.set({ loaded: { "com.other.app": { running: true, file: "/unrelated" } } });
    await services.start("chats");
    await services.stop("chats");
    const next = { ...hub, cli: join(t.root, "next-cli.ts") };
    writeFileSync(next.cli, `import ${JSON.stringify(CLI)}; setInterval(() => {}, 1000);`);
    const updated = managerServices({ platform, home: t.home, hub: next, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
    await updated.start("chats");
    const file = platform === "darwin" ? join(fake.daemons, `${labelOf("chats")}.plist`) : join(t.home.services, `${labelOf("chats")}.service`);
    expect(readFileSync(file, "utf8")).toContain(next.cli);
    await updated.removeProgram(labelOf("chats"));
    expect(fake.state().loaded["com.other.app"]?.running).toBe(true);
    expect(await updated.registered!("chats")).toBe(false);
    expect(existsSync(file)).toBe(false);
  }, 60_000);
}

test("[IH04][IH34] boot definitions require automatic restart and retain the installing account", () => {
  const t = testHome();
  for (const r of renderServices("darwin", t.home, { bun: process.execPath, cli: CLI }, t.programs, "hub-user")) {
    expect(r.text).toContain("<key>UserName</key><string>hub-user</string>");
    expect(r.text).toContain("<key>RunAtLoad</key><true/>");
    expect(r.text).toContain("<key>KeepAlive</key><true/>");
  }
  for (const r of renderServices("linux", t.home, { bun: process.execPath, cli: CLI })) {
    expect(r.text).toContain("Restart=always");
    expect(r.text).toContain("StartLimitIntervalSec=0");
    expect(r.text).toContain("RestartSec=5s");
    expect(r.text).toContain("WantedBy=default.target");
  }
}, 60_000);

test("[IH04][IH17][SR04] macOS repair and uninstall use only the system domain when nobody is logged in", async () => {
  const { t, fake, services } = rig("darwin");
  const probe = Bun.spawn([join(t.bin, "launchctl"), "print", "gui/501/imprnt.hub.chats"], { env: { HOME: t.fakeHome, PATH: t.bin }, stdout: "pipe", stderr: "pipe" });
  expect(await probe.exited).toBe(112);
  const before = fake.calls().length;
  expect((await t.install()).code).toBe(0);
  await services.start("chats");
  await fake.reboot("darwin");
  fake.set({ ...fake.state(), noTerminal: true });
  expect(await services.start("chats")).toBe("running");
  await services.stop("chats");
  expect(await services.start("chats")).toBe("started");
  await uninstallServices(services);
  expect(fake.calls().slice(before).flat().some((a) => a.startsWith("gui/"))).toBe(false);
}, 60_000);

for (const platform of ["darwin", "linux"] as const) test(`[IH04] ${platform}: an install or uninstall cannot replace another home's registration with the same label`, async () => {
  const { t, fake, services } = rig(platform);
  const foreign = join(t.root, "foreign-service");
  writeFileSync(foreign, "a different installation");
  fake.set({ loaded: { [labelOf("chats")]: { running: true, file: foreign } } });
  await expect(services.start("chats")).rejects.toThrow();
  await expect(services.removeProgram(labelOf("chats"))).rejects.toThrow();
  expect(fake.state().loaded[labelOf("chats")]?.running).toBe(true);
  expect(readFileSync(foreign, "utf8")).toBe("a different installation");
  expect(fake.calls().some((c) => c.includes("bootout") || c.includes("disable") || c.includes("stop"))).toBe(false);
}, 60_000);

for (const platform of ["darwin", "linux"] as const) test(`[IH34] ${platform}: a nonexistent startup command never counts as a running service`, async () => {
  const { t, fake, hub } = rig(platform);
  const broken = managerServices({ platform, home: t.home, hub: { ...hub, cli: join(t.root, "missing.ts") }, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  await broken.start("chats");
  expect(await until(async () => !(await broken.running("chats")))).toBe(true);
  await fake.reboot(platform);
  expect(await until(async () => !(await broken.running("chats")))).toBe(true);
}, 60_000);

test("[IH04][IH17][SR04] macOS asks once, validates a narrow grant, and controls services after reboot without cached credentials", async () => {
  const { t, fake, services, hub } = rig("darwin");
  await services.register!("chats");
  for (const part of PARTS) await services.register!(part);
  const prompts = () => fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n");
  expect(prompts()).toHaveLength(1);
  const rule = join(fake.sudoers, macHelperName(t.home, process.getuid!()));
  expect(statSync(rule).mode & 0o777).toBe(0o440);
  const grant = readFileSync(rule, "utf8");
  expect(grant.split("\n").filter(Boolean)).toHaveLength(17);
  expect(grant).not.toMatch(/\*|\/bin\/sh|\/bin\/rm|\/usr\/bin\/install/);
  expect(fake.calls().some((c) => c[0] === "visudo" && c[1] === "-c")).toBe(true);
  // Model root:wheel 0440 for an account outside wheel: the account cannot read it, sudo can.
  chmodSync(rule, 0o000);
  expect(() => readFileSync(rule, "utf8")).toThrow();
  // A fresh manager object models the post-reboot process; no password cache exists in the fake.
  const fresh = managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  await fake.reboot("darwin");
  await fresh.stop("chats");
  await fresh.start("chats");
  expect(prompts()).toHaveLength(1);
  fake.set({ ...fake.state(), loaded: { ...fake.state().loaded, "imprnt.hub.foreign": { running: true, file: "/unrelated" } } });
  await expect(fresh.stopProgram("imprnt.hub.foreign")).rejects.toThrow();
  expect(fake.state().loaded["imprnt.hub.foreign"]?.running).toBe(true);
  await uninstallServices(fresh);
  expect(existsSync(rule)).toBe(false);
}, 60_000);

test("[IH04] macOS refuses a failed sudoers validation before publishing any privileged file", async () => {
  const { fake, services } = rig("darwin");
  fake.set({ ...fake.state(), invalidSudoers: true });
  await expect(services.register!("chats")).rejects.toThrow();
  expect((await import("node:fs")).readdirSync(fake.sudoers)).toEqual([]);
  expect((await import("node:fs")).readdirSync(fake.daemons)).toEqual([]);
}, 60_000);

for (const loaded of [true, false]) test(`[IH04] macOS uninstall removes ${loaded ? "loaded" : "unloaded"} daemons after their local definitions disappear`, async () => {
  const { t, fake, services } = rig("darwin");
  await services.start("chats");
  if (!loaded) await fake.powerOff();
  rmSync(t.home.services, { recursive: true });
  await uninstallServices(services);
  await fake.reboot("darwin");
  expect(fake.state().loaded).toEqual({});
  expect((await import("node:fs")).readdirSync(fake.daemons)).toEqual([]);
}, 60_000);

test("[IH04][IH17] install services reloads Linux's cached command after replacing definitions", async () => {
  const { t, hub, fake, services } = rig("linux");
  for (const part of PARTS) await services.register!(part);
  const next = { ...hub, cli: join(t.root, "new-cli.ts") };
  const marker = join(t.root, "new-command-ran");
  writeFileSync(next.cli, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "yes"); setInterval(() => {}, 1000);`);
  const updated = managerServices({ platform: "linux", home: t.home, hub: next, programs: t.programs, clock: t.clock });
  expect(await install({ home: t.home, platform: "linux", hub: next, programs: t.programs, machine: t.machine,
    tailscale: t.tailscale, services: updated, clock: t.clock, log: t.log, runner: t.runner, say() {}, ask: async () => "main" }, "services")).toBe(0);
  // Inspect the manager's loaded copy before start can perform another registration/reload.
  expect(fake.state().loaded[labelOf("chats")]!.definition).toContain(next.cli);
  const p = Bun.spawn([join(t.bin, "systemctl"), "--user", "start", `${labelOf("chats")}.service`], { env: { HOME: t.fakeHome, PATH: t.bin }, stdout: "pipe", stderr: "pipe" });
  expect(await p.exited).toBe(0);
  expect(await until(async () => existsSync(marker))).toBe(true);
}, 60_000);

test("[IH04][IH34] fake sudo executes the supplied provisioning script, including omitted copies and failed commands", async () => {
  const { t, fake, services } = rig("darwin");
  await services.register!("chats");
  const source = join(t.home.services, "service-helper");
  const target = join(fake.dir, "PrivilegedHelperTools", macHelperName(t.home, process.getuid!()));
  rmSync(target);
  const withoutCopy = MAC_PROVISION.replace('/usr/bin/install -o root -g wheel -m 0755 "$source" "$helper"', ":");
  const run = async (script: string) => {
    const child = Bun.spawn([join(t.bin, "sudo"), "/bin/sh", "-c", script, "imprnt-hub", join(t.home.services, "sudoers"), join(fake.sudoers, macHelperName(t.home, process.getuid!())), source, target], { env: { HOME: t.fakeHome, PATH: t.bin }, stdout: "pipe", stderr: "pipe" });
    return await child.exited;
  };
  expect(await run(withoutCopy)).toBe(0);
  expect(existsSync(target)).toBe(false);
  // Any failed step ends the script with its own status, which sudo's refusal never is.
  expect(await run(MAC_PROVISION.replace("source=$3", "exit 37"))).toBe(PROVISION_FAILED);
  expect(existsSync(target)).toBe(false);
  expect(await run(MAC_PROVISION)).toBe(0);
  expect(readFileSync(target, "utf8")).toBe(readFileSync(source, "utf8"));
}, 60_000);

test("[IH20][IH34] after a reboot the database waits for the machine's Tailscale address, and starts without it when it does not come", async () => {
  const data = mkdtempSync(join(tmpdir(), "hub-wait-"));
  writeFileSync(join(data, "postgresql.conf"), "listen_addresses = '100.64.0.7,127.0.0.1'\n");
  let asked = 0;
  expect(await addressesUp(data, 1_000, () => (++asked < 3 ? ["127.0.0.1"] : ["127.0.0.1", "100.64.0.7"]), 1)).toBe(true);
  expect(asked).toBe(3);
  expect(await addressesUp(data, 5, () => ["127.0.0.1"], 1)).toBe(false);
  const unit = (part: string) => renderServices("linux", homeAt(data), { bun: process.execPath, cli: CLI }).find((r) => r.part === part)!.text;
  expect(unit("database")).toContain("database-wait.ts");
  expect(unit("board")).not.toContain("ExecStartPre");
  rmSync(data, { recursive: true });
});

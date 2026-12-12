import { serviceBun } from "./service-bun.ts";
import { macHelperName } from "./mac-service-helper.ts";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAC_PROVISION, managerServices } from "./service-manager.ts";
import { labelOf, PARTS, ServiceError } from "./services.ts";
import { installFakeManager } from "./test-manager.ts";
import { doneAll, onDone, testHome } from "./test-home.ts";
import { connect } from "./store/postgres.ts";
import { homeAt, machineLogin } from "./home.ts";
import { runUpdate } from "./machines/update.ts";
import { uninstallHub } from "./uninstall.ts";
import { restoreWhole } from "./backup/restore.ts";
import { recoveryText } from "./backup/keys.ts";
import { isGap, line } from "./text/catalog.ts";
import { HubError } from "./errors.ts";
import { installFakeDocker } from "./grafana/test-docker.ts";
import { OWN, OWN_LABEL } from "./grafana/docker.ts";
import { dockerStartup } from "./grafana/startup.ts";

afterEach(doneAll, 60_000);

function rig() {
  const t = testHome();
  const hub = { bun: process.execPath, cli: join(t.root, "cli.ts") };
  const marker = join(t.root, "ran");
  const script = (version: string) => `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(version)} + process.argv[2] + "\\n"); setInterval(() => {}, 1000);`;
  writeFileSync(hub.cli, script("old-"));
  const next = join(t.root, "next-cli.ts");
  writeFileSync(next, script("new-"));
  const fake = installFakeManager(t.bin, join(t.root, "manager"));
  onDone(() => fake.powerOff());
  const services = managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  const helper = join(fake.dir, "PrivilegedHelperTools", macHelperName(t.home, process.getuid!()));
  const control = async (...args: string[]) => {
    const child = Bun.spawn([join(t.bin, "sudo"), "-n", helper, ...args], { env: { HOME: t.fakeHome, PATH: t.bin }, stdout: "pipe", stderr: "pipe" });
    return await child.exited;
  };
  return { t, hub, marker, next, fake, services, helper, control };
}
async function ran(marker: string, value: string) {
  for (let i = 0; i < 100; i++) {
    if (existsSync(marker) && readFileSync(marker, "utf8").includes(value)) return true;
    await Bun.sleep(20);
  }
  return false;
}

test("[IH04][SR04] daemon definitions stay readable after install, replacement and repair under a restrictive umask", async () => {
  const { t, hub, next, fake, services, helper } = rig();
  const target = join(fake.daemons, `${labelOf("chats")}.plist`);
  const mask = process.umask(0o077);
  try {
    const check = async () => {
      const installed = statSync(target);
      expect(installed.mode & 0o7777).toBe(0o644);
      // The fake privilege boundary uses this account in place of root; the actual helper creates the file.
      expect(installed.uid).toBe(statSync(helper).uid);
      expect(readFileSync(target, "utf8")).toBe(readFileSync(join(t.home.services, `${labelOf("chats")}.plist`), "utf8"));
      expect(await services.registered!("chats")).toBe(true);
    };
    await services.register!("chats");
    await check();
    await services.start("chats");
    fake.set({ ...fake.state(), noTerminal: true });
    hub.cli = next;
    await services.register!("chats");
    await check();
    rmSync(target);
    expect(await services.registered!("chats")).toBe(false);
    await services.register!("chats");
    await check();
    expect(await services.running("chats")).toBe(true);
    process.umask(0);
    rmSync(target);
    await services.register!("chats");
    await check();
  } finally { process.umask(mask); }
}, 60_000);

test("[IH04] Mac uninstall retains its helper through Docker downtime and retries without a password", async () => {
  const { t, fake, services, helper } = rig();
  await services.start("repair");
  await services.start("chats");
  const data = join(t.home.root, "grafana/data");
  mkdirSync(data, { recursive: true });
  const docker = installFakeDocker(t.bin, join(t.root, "docker"), { containers: [
    { name: OWN.grafana, image: "grafana/grafana-oss", labels: { [OWN_LABEL]: "grafana" }, running: true, memory: 0, binding: null,
      mounts: [data + ":/var/lib/grafana"], restart: "unless-stopped" },
    { name: OWN.front, image: "caddy", labels: { [OWN_LABEL]: "front" }, running: true, memory: 0, binding: null,
      mounts: [join(t.home.root, "grafana/front") + ":/etc/caddy"], restart: "unless-stopped" },
  ], networks: [OWN.network], networkLabels: { [OWN.network]: { [OWN_LABEL]: "network" } } });
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" as const };
  expect(await dockerStartup(at)).toBeNull();
  const login = join(t.fakeHome, "Library/LaunchAgents/imprnt.hub.docker-desktop.plist");
  const grant = join(fake.sudoers, macHelperName(t.home, process.getuid!()));
  docker.change((s) => { s.running = false; });
  fake.set({ ...fake.state(), noTerminal: true });
  await expect(uninstallHub(services, at)).rejects.toThrow("Start Docker and run uninstall again.");
  expect(await services.running("repair")).toBe(true);
  expect(existsSync(helper)).toBe(true);
  expect(existsSync(grant)).toBe(true);
  expect(existsSync(login)).toBe(true);
  expect(docker.state().containers).toHaveLength(2);
  docker.start();
  await uninstallHub(services, at);
  expect(docker.state().containers).toEqual([]);
  expect(docker.state().networks).toEqual([]);
  expect(existsSync(login)).toBe(false);
  expect(existsSync(helper)).toBe(false);
  expect(existsSync(grant)).toBe(false);
  expect(fake.state().loaded).toEqual({});
  for (const part of ["repair", "chats"]) expect(existsSync(join(fake.daemons, `imprnt.hub.${part}.plist`))).toBe(false);
  expect(existsSync(data)).toBe(true);
  expect(fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(1);
}, 60_000);

test("[IH04][X42] full uninstall of another home never invokes this home's helper or removes its services", async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.start("chats");
  const before = fake.state();
  const definition = readFileSync(join(fake.daemons, `${labelOf("chats")}.plist`), "utf8");
  const other = homeAt(join(t.root, "other-hub"));
  const otherServices = managerServices({ platform: "darwin", home: other, hub, programs: t.programs, clock: t.clock,
    daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  const calls = fake.calls().length;
  await expect(uninstallHub(otherServices, { home: other, programs: t.programs, clock: t.clock, platform: "darwin" })).rejects.toThrow();
  expect(fake.calls().slice(calls).filter((c) => c[0] === "sudo")).toEqual([]);
  expect(fake.state()).toEqual(before);
  expect(readFileSync(join(fake.daemons, `${labelOf("chats")}.plist`), "utf8")).toBe(definition);
  expect(existsSync(helper)).toBe(true);
  await uninstallHub(services, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" });
  expect(fake.state().loaded).toEqual({});
  expect(existsSync(helper)).toBe(false);
}, 60_000);

test("[BK16][SR33] fresh Mac whole restore reaches its archives without a helper or setup", async () => {
  const { t, fake, services, helper } = rig();
  // An empty backup destination: recovery must reach archive selection before setup is needed.
  writeFileSync(join(t.bin, "rclone"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  const recovery = recoveryText({ main: t.machine, board: null, keys: { notes: "TESTNOTES", chats: "TESTCHATS" },
    destinations: ["testdest:"], config: "[testdest]\ntype = local\n" });
  const result = await restoreWhole({ home: t.home, programs: t.programs, clock: t.clock, machine: null,
    services, recovery, address: "127.0.0.1" });
  expect(result).toEqual({ ok: false, step: line("restoreStepCopies"), reason: line("restoreReasonNone") });
  for (const part of ["database", "board", "chats", "repair"] as const) await services.stop(part);
  expect(existsSync(helper)).toBe(false);
  expect(fake.calls().every((c) => c[0] === "launchctl" && c[1] === "print")).toBe(true);
  expect(fake.state().loaded).toEqual({});
  // A state lookup failure must never masquerade as an absent service.
  fake.set({ ...fake.state(), failures: { print: { code: 1, err: "Access denied" } } });
  await expect(services.stop("chats")).rejects.toThrow("Access denied");
}, 60_000);

test("[IH04][SR04] full uninstall with a missing helper refuses in one actionable line and keeps definitions", async () => {
  const { t, fake, services, helper } = rig();
  await services.start("repair");
  await services.start("chats");
  rmSync(helper);
  const before = fake.state();
  const local = join(t.home.services, `${labelOf("chats")}.plist`);
  const installed = join(fake.daemons, `${labelOf("chats")}.plist`);
  const text = readFileSync(local, "utf8");
  let error: unknown;
  try { await uninstallHub(services, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" }); }
  catch (e) { error = e; }
  expect(error).toBeInstanceOf(HubError);
  expect((error as HubError).code).toBe("SERVICE_HELPER_MISSING");
  expect((error as HubError).message).toBe("Uninstall stopped: the Mac service helper is missing. Run imprnt hub install services with an administrator, then retry uninstall.");
  expect((error as HubError).message.split("\n")).toHaveLength(1);
  expect(fake.state()).toEqual(before);
  expect(readFileSync(local, "utf8")).toBe(text);
  expect(readFileSync(installed, "utf8")).toBe(text);
}, 60_000);

test("[IH04][IH17] a running macOS job loads a changed definition immediately without a terminal", async () => {
  const { hub, next, marker, services, fake } = rig();
  await services.start("chats");
  expect(await ran(marker, "old-chats")).toBe(true);
  const pid = fake.state().loaded[labelOf("chats")]!.pid;
  fake.set({ ...fake.state(), noTerminal: true });
  hub.cli = next;
  await services.register!("chats");
  expect(fake.state().loaded[labelOf("chats")]!.definition).toContain(next);
  expect(fake.state().loaded[labelOf("chats")]!.pid).not.toBe(pid);
  expect(await ran(marker, "new-chats")).toBe(true);
  expect(await services.registered!("chats")).toBe(true);
  const changes = fake.calls().filter((c) => c[0] === "launchctl" && ["bootstrap", "bootout"].includes(c[1]!));
  expect(changes.map((c) => c.slice(1, 3))).toEqual([["bootstrap", "system"], ["bootout", "system/imprnt.hub.chats"], ["bootstrap", "system"]]);
}, 60_000);

test("[IH04][IH17] runUpdate replaces macOS startup commands without a password and leaves Board and chats running", async () => {
  const { t, hub, next, marker, services, fake } = rig();
  expect((await t.install()).code).toBe(0);
  for (const part of ["board", "chats", "repair"] as const) await services.start(part);
  fake.set({ ...fake.state(), noTerminal: true });
  const sql = connect(t.home, machineLogin(t.machine));
  try {
    await sql`insert into updates (machine, asked_at, state, target_version) values (${t.machine}, ${t.clock.now()}, 'asked', '2.0.0')`;
    await runUpdate({ home: t.home, sql, machine: t.machine, services, clock: t.clock, log: t.log,
      runner: { run: async () => { hub.cli = next; return 0; } }, version: () => hub.cli === next ? "2.0.0" : "1.0.0" });
    expect((await sql`select state, version, cause from updates`)[0]).toEqual({ state: "done", version: "2.0.0", cause: null });
    for (const part of ["board", "chats", "repair"] as const) {
      expect(await services.running(part)).toBe(true);
      expect(await ran(marker, `new-${part}`)).toBe(true);
    }
    expect(fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(1);
    expect(fake.calls().flat().some((a) => a.startsWith("gui/"))).toBe(false);
  } finally { await sql.close(); }
}, 60_000);

test("[IH04][SR04] the installed helper validates the label, install path, account and complete definition before any service change", async () => {
  const { t, fake, services, helper, control } = rig();
  await services.register!("chats");
  const label = labelOf("chats");
  const source = join(t.home.services, `${label}.plist`);
  const target = join(fake.daemons, `${label}.plist`);
  const good = readFileSync(source, "utf8");
  expect(helper.startsWith(t.home.root + "/")).toBe(false);
  expect(statSync(helper).mode & 0o777).toBe(0o755);
  expect(fake.calls()).toContainEqual(["install", "-o", "root", "-g", "wheel", "-m", "0755", join(t.home.services, "service-helper"), helper]);
  const grant = readFileSync(join(fake.sudoers, macHelperName(t.home, process.getuid!())), "utf8");
  expect(grant.split("\n").filter(Boolean).every((l) => l.includes(`NOPASSWD: ${helper} `))).toBe(true);
  const attempt = async (text: string) => {
    writeFileSync(source, text);
    const before = fake.calls().length;
    expect(await control("register", label)).not.toBe(0);
    expect(readFileSync(target, "utf8")).toBe(good);
    expect(fake.calls().slice(before).filter((c) => c[0] === "launchctl" && c[1] !== "print")).toEqual([]);
  };
  await attempt(good.replace(label, "com.other.app"));
  await attempt(good.replace(join(import.meta.dir, "service-run.ts"), join(t.root, "other-launcher.ts")));
  await attempt(good.replace("<string>chats</string>", "<string>board</string>"));
  await attempt(good.replace(`<string>${t.home.root}</string>`, `<string>${t.root}</string>`));
  await attempt(good.replace(/<key>UserName<\/key><string>[^<]+/, "<key>UserName</key><string>root"));
  await attempt(good.replace("</dict>\n</plist>", "<key>GroupName</key><string>wheel</string></dict>\n</plist>"));
  await attempt(good.replace("</dict>\n</plist>", "<key>Program</key><string>/bin/sh</string></dict>\n</plist>"));
  await attempt(good.replace(join(t.root, "cli.ts"), "/outside/cli.ts"));
  await attempt(good.replaceAll(serviceBun("", process.execPath), "/bin/sh"));
  const outside = join(t.root, "outside.plist");
  writeFileSync(outside, good);
  rmSync(source);
  symlinkSync(outside, source);
  expect(await control("register", label)).not.toBe(0);
  rmSync(source);
  writeFileSync(source, good);
  chmodSync(helper, 0o777);
  expect(await control("register", label)).not.toBe(0);
  chmodSync(helper, 0o755);
  expect(await control("register", label)).toBe(0);
  // The helper itself, independently of sudoers, rejects arbitrary operations and labels.
  for (const args of [["register", "com.other.app"], ["register", "imprnt.hub.unknown"], ["bootstrap", label], ["register", label, "/outside"]]) {
    const child = Bun.spawn([helper, ...args], { env: { HOME: t.fakeHome, PATH: "" }, stdout: "pipe", stderr: "pipe" });
    expect(await child.exited).not.toBe(0);
  }
  const direct = Bun.spawn([join(t.bin, "sudo"), "-n", join(t.bin, "launchctl"), "bootout", `system/${label}`], { env: { HOME: t.fakeHome, PATH: t.bin }, stdout: "pipe", stderr: "pipe" });
  expect(await direct.exited).not.toBe(0);
}, 60_000);

test("[IH04][X42] macOS daemons name no manager-opened files and the helper refuses every file-opening key", async () => {
  const { t, fake, services, control } = rig();
  for (const part of PARTS) {
    await services.register!(part);
    const label = labelOf(part);
    const source = join(t.home.services, `${label}.plist`);
    const target = join(fake.daemons, `${label}.plist`);
    const good = readFileSync(target, "utf8");
    expect([...good.matchAll(/<key>([^<]*)<\/key>/g)].map((m) => m[1])).toEqual([
      "Label", "UserName", "ProgramArguments", "EnvironmentVariables", "PATH", "HOME", "RunAtLoad", "KeepAlive",
    ]);
    for (const key of ["StandardOutPath", "StandardErrorPath", "StandardInPath", "WorkingDirectory", "RootDirectory", "WatchPaths", "QueueDirectories"]) {
      const path = join(t.home.logs, `${part}.log`);
      const value = ["WatchPaths", "QueueDirectories"].includes(key) ? `<array><string>${path}</string></array>` : `<string>${path}</string>`;
      writeFileSync(source, good.replace("</dict>\n</plist>", `<key>${key}</key>${value}</dict>\n</plist>`));
      const before = fake.calls().length;
      expect(await control("register", label)).not.toBe(0);
      expect(await control("start", label)).not.toBe(0);
      expect(readFileSync(target, "utf8")).toBe(good);
      expect(fake.calls().slice(before).filter((c) => c[0] === "launchctl" && c[1] !== "print")).toEqual([]);
    }
    writeFileSync(source, good);
  }
}, 60_000);

test("[IH04] fake launchd kickstart and KeepAlive retain the loaded definition until bootout and bootstrap", async () => {
  const { t, fake, services, hub, next, marker } = rig();
  await services.start("chats");
  const old = fake.state().loaded[labelOf("chats")]!;
  await fake.powerOff();
  rmSync(marker, { force: true });
  writeFileSync(old.file, old.definition!.replace(hub.cli, next));
  fake.set({ ...fake.state(), loaded: { [labelOf("chats")]: { ...old, pid: undefined, running: false } } });
  const child = Bun.spawn([join(t.bin, "launchctl"), "kickstart", `system/${labelOf("chats")}`], { env: { HOME: t.fakeHome, PATH: t.bin }, stdout: "pipe", stderr: "pipe" });
  expect(await child.exited).toBe(0);
  expect(await ran(marker, "old-chats")).toBe(true);
  expect(readFileSync(marker, "utf8")).not.toContain("new-chats");
  await fake.crash(labelOf("chats"));
  expect(fake.state().loaded[labelOf("chats")]!.definition).toBe(old.definition);
}, 60_000);

for (const disabledFormat of ["disabled", "true"] as const) test(`[SR04][IH34] macOS repairs a running service disabled for boot (${disabledFormat})`, async () => {
  const { fake, services } = rig();
  await services.start("chats");
  fake.set({ ...fake.state(), disabled: [labelOf("chats")], disabledFormat });
  expect(await services.running("chats")).toBe(true);
  expect(await services.registered!("chats")).toBe(false);
  await services.register!("chats");
  expect(await services.registered!("chats")).toBe(true);
  await fake.reboot("darwin");
  expect(await services.running("chats")).toBe(true);
}, 60_000);

test("[IH04][X42] Mac provisioning preserves the shared helper directory's sticky bit", async () => {
  const { fake, services, helper } = rig();
  const directory = join(fake.dir, "PrivilegedHelperTools");
  mkdirSync(directory, { mode: 0o1755 });
  // Older Bun chmodSync masks the sticky bit; use the OS on this scratch directory.
  expect(Bun.spawnSync(["/bin/chmod", "1755", directory], { env: { HOME: directory, PATH: "" } }).exitCode).toBe(0);
  expect(statSync(directory).mode & 0o7777).toBe(0o1755);
  const neighbor = join(directory, "another-app");
  writeFileSync(neighbor, "another helper");
  await services.register!("chats");
  expect(existsSync(helper)).toBe(true);
  expect(fake.calls().filter((c) => c[0] === "install" && c.includes("-d"))).toEqual([]);
  expect(statSync(directory).mode & 0o7777).toBe(0o1755);
  expect(readFileSync(neighbor, "utf8")).toBe("another helper");
}, 60_000);

test("[IH04][IH17] a refused bootout is retried before a replacement can succeed", async () => {
  const { hub, next, marker, services, fake } = rig();
  await services.start("chats");
  expect(await ran(marker, "old-chats")).toBe(true);
  const label = labelOf("chats");
  const previous = fake.state().loaded[label]!;
  fake.set({ ...fake.state(), failures: { bootout: { code: 1, err: "Access denied" } } });
  hub.cli = next;
  await expect(services.register!("chats")).rejects.toThrow();
  expect(readFileSync(previous.file, "utf8")).toBe(previous.definition!);
  expect(fake.state().loaded[label]!.pid).toBe(previous.pid);
  fake.set({ ...fake.state(), failures: {} });
  await services.register!("chats");
  expect(fake.calls().filter((c) => c[0] === "launchctl" && c[1] === "bootout")).toHaveLength(2);
  expect(fake.state().loaded[label]!.definition).toContain(next);
  expect(fake.state().loaded[label]!.pid).not.toBe(previous.pid);
  expect(await ran(marker, "new-chats")).toBe(true);
  expect(await services.registered!("chats")).toBe(true);
}, 60_000);

for (const freshHelper of [false, true]) test(`[IH04][IH34][SR04] repair discovers replacement Bun on its unchanged PATH with ${freshHelper ? "a new" : "the existing"} helper`, async () => {
  const { t, hub, fake, services, helper, marker } = rig();
  const old = join(t.root, "old/bun");
  const next = join(t.root, "next/bun");
  for (const file of [old, next]) { mkdirSync(join(file, "..")); symlinkSync(process.execPath, file); }
  hub.bun = old;
  t.programs.path = join(old, "..") + ":" + join(next, "..") + ":" + t.programs.path;
  await services.start("chats");
  expect(await ran(marker, "old-chats")).toBe(true);
  await fake.powerOff();
  rmSync(old);
  if (freshHelper) rmSync(helper);
  else fake.set({ ...fake.state(), noTerminal: true });
  expect(await services.registered!("chats")).toBe(false);
  await services.register!("chats");
  expect(await services.registered!("chats")).toBe(true);
  await fake.boot("darwin");
  expect(await services.running("chats")).toBe(true);
  expect(fake.state().loaded[labelOf("chats")]!.definition).toContain(next);
  expect(fake.state().loaded[labelOf("chats")]!.env!.PATH).toBe(t.programs.path);
  expect(fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(freshHelper ? 2 : 1);
}, 60_000);

test("[IH04] a new helper removes its home's earlier definition even when its Bun is gone", async () => {
  const { t, hub, fake, services, helper } = rig();
  const old = join(t.root, "old/bun");
  mkdirSync(join(old, "..")); symlinkSync(process.execPath, old);
  hub.bun = old;
  await services.register!("chats");
  rmSync(old);
  rmSync(helper);
  hub.bun = process.execPath;
  t.programs.path += ":" + join(t.root, "extra-bin");
  await services.register!("board");
  await uninstallHub(services, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" });
  expect(existsSync(join(fake.daemons, `${labelOf("chats")}.plist`))).toBe(false);
  expect(existsSync(helper)).toBe(false);
}, 60_000);

test("[IH04][SR04][X35] helper refusals name the cause and next step in one catalog line", async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.register!("chats");
  const expectRefusal = async (cause: string, action: string) => {
    let error: unknown;
    try { await services.register!("chats"); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(HubError);
    const e = error as HubError;
    expect(e.code).toBe("SERVICE_REFUSED");
    expect(e.message).toContain(cause);
    expect(e.message).toContain(action);
    expect(e.message).not.toContain("SERVICE_");
    expect(e.message.trim().split("\n")).toHaveLength(1);
  };
  const bun = hub.bun;
  hub.bun = join(t.root, "gone/bun");
  const runtime = join(t.bin, "bun");
  rmSync(runtime);
  await expectRefusal("Bun command", "Install Bun again");
  symlinkSync(bun, runtime);
  hub.bun = bun;
  const cli = hub.cli;
  hub.cli = join(t.root, "../outside/cli.ts");
  await expectRefusal("outside this Hub's install", "uninstall the Hub and install it again with an administrator");
  hub.cli = cli;
  chmodSync(helper, 0o777);
  await expectRefusal("unsafe ownership or permissions", "restore safe ownership and permissions, then retry");
  chmodSync(helper, 0o755);
  const target = join(fake.daemons, `${labelOf("chats")}.plist`);
  const good = readFileSync(target, "utf8");
  writeFileSync(target, good.replace("</dict>\n</plist>", "<key>GroupName</key><string>wheel</string></dict>\n</plist>"));
  await expectRefusal("permitted settings", "uninstall the Hub, then install it again with an administrator");
  writeFileSync(target, good);
  fake.set({ ...fake.state(), failures: { enable: { code: 1, err: "Access denied" } } });
  await expectRefusal("service manager refused", "with an administrator, then retry");
  await expect(services.removeProgram("imprnt.hub.foreign")).rejects.toThrow("outside the Mac helper's permitted Hub services. Ask an administrator to remove it.");
}, 60_000);

test("[IH34] a registered Mac service boots through its stable Bun link after Homebrew cleanup", async () => {
  const { t, hub, services, fake } = rig();
  const brew = join(t.root, "brew");
  const old = join(brew, "Cellar/bun/1/bin/bun");
  const next = join(brew, "Cellar/bun/2/bin/bun");
  const stable = join(brew, "bin/bun");
  for (const file of [old, next, stable]) mkdirSync(join(file, ".."), { recursive: true });
  for (const file of [old, next]) symlinkSync(process.execPath, file);
  symlinkSync(old, stable);
  hub.bun = serviceBun(join(old, ".."), old);
  await services.start("chats");
  await fake.powerOff();
  rmSync(stable);
  symlinkSync(next, stable);
  rmSync(old);
  // Reboot alone: no reinstallation, helper call or repair rewrites the command.
  await fake.boot("darwin");
  expect(await services.running("chats")).toBe(true);
  expect(fake.state().loaded[labelOf("chats")]!.definition).toContain(stable);
}, 60_000);

test("[IH04][X35] a missing helper during stop names the service change, not uninstall", async () => {
  const { fake, services, helper } = rig();
  await services.start("chats");
  rmSync(helper);
  const before = fake.state();
  let error: unknown;
  try { await services.stop("chats"); } catch (e) { error = e; }
  expect(error).toBeInstanceOf(HubError);
  expect((error as HubError).code).toBe("SERVICE_HELPER_MISSING");
  expect((error as HubError).message).toContain("Run the Hub's services install with an administrator, then retry the service change");
  expect((error as HubError).message.toLowerCase()).not.toContain("uninstall");
  expect(fake.state()).toEqual(before);
}, 60_000);

test("[IH04][X35] a moved npm install names uninstall then install and that recovery succeeds", async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.start("chats");
  const moved = join(testHome().root, "new-npm");
  mkdirSync(moved);
  hub.cli = join(moved, "cli.ts");
  writeFileSync(hub.cli, "setInterval(() => {}, 1000);");
  await expect(services.register!("chats")).rejects.toThrow("uninstall the Hub and install it again with an administrator");
  // In production the package's launcher moves too, producing SERVICE_DEFINITION rather than SERVICE_PATH.
  const definitionFailure = managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock,
    daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  const target = join(fake.daemons, `${labelOf("chats")}.plist`);
  const old = readFileSync(target, "utf8");
  writeFileSync(target, old.replace(join(import.meta.dir, "service-run.ts"), join(moved, "service-run.ts")));
  await expect(definitionFailure.register!("chats")).rejects.toThrow("uninstall the Hub, then install it again with an administrator");
  writeFileSync(target, old);
  await uninstallHub(services, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" });
  expect(existsSync(helper)).toBe(false);
  await services.start("chats");
  expect(await services.running("chats")).toBe(true);
  expect(readFileSync(target, "utf8")).toContain(hub.cli);
}, 60_000);

test("[IH04][SR11][X35] a Mac sudo refusal names the administrator install, and that install restores the grant", async () => {
  const { fake, services } = rig();
  await services.start("chats");
  for (const f of readdirSync(fake.sudoers)) rmSync(join(fake.sudoers, f));
  fake.set({ ...fake.state(), noTerminal: true });
  const refused = async (change: Promise<unknown>) => {
    const error = await change.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceError);
    const e = error as ServiceError;
    expect(e.said.key).toBe("repairCauseHelperRefused");
    expect(isGap(e.said.key)).toBe(true);
    expect(e.message).toContain("Run the Hub's services install with an administrator, then retry.");
    expect(e.message).not.toContain("sudo");
  };
  await refused(services.stop("chats"));
  // Without an administrator at the terminal the install's registration gives the same line.
  await refused(services.register!("chats"));
  expect(await services.running("chats")).toBe(true);
  fake.set({ ...fake.state(), noTerminal: false });
  await services.register!("chats");
  await services.stop("chats");
  expect(await services.running("chats")).toBe(false);
}, 60_000);

test("[IH04][X35] uninstall refuses a Mac sudo refusal before anything stops, and runs after the administrator install", async () => {
  const { t, fake, services, helper } = rig();
  await services.start("repair");
  await services.start("chats");
  for (const f of readdirSync(fake.sudoers)) rmSync(join(fake.sudoers, f));
  fake.set({ ...fake.state(), noTerminal: true });
  const data = join(t.home.root, "grafana/data");
  mkdirSync(data, { recursive: true });
  const docker = installFakeDocker(t.bin, join(t.root, "docker"), { containers: [
    { name: OWN.grafana, image: "grafana/grafana-oss", labels: { [OWN_LABEL]: "grafana" }, running: true, memory: 0, binding: null,
      mounts: [data + ":/var/lib/grafana"], restart: "unless-stopped" },
  ], networks: [OWN.network], networkLabels: { [OWN.network]: { [OWN_LABEL]: "network" } } });
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" as const };
  const before = fake.state();
  const error = await uninstallHub(services, at).then(() => null, (e: unknown) => e as HubError);
  expect(error).toBeInstanceOf(HubError);
  expect(error!.message).toBe(line("uninstallHelperRefused"));
  expect(fake.state()).toEqual(before);
  expect(docker.state().containers).toHaveLength(1);
  expect(existsSync(helper)).toBe(true);
  fake.set({ ...fake.state(), noTerminal: false });
  for (const part of ["repair", "chats"] as const) await services.register!(part);
  fake.set({ ...fake.state(), noTerminal: true });
  await uninstallHub(services, at);
  expect(fake.state().loaded).toEqual({});
  expect(docker.state().containers).toEqual([]);
  expect(existsSync(helper)).toBe(false);
}, 60_000);

/** A copy of this Hub's entry point in another npm folder, outside the first install's folder. */
function movedInstall(hub: { cli: string }) {
  const moved = join(testHome().root, "new-npm");
  mkdirSync(moved);
  const cli = join(moved, "cli.ts");
  writeFileSync(cli, readFileSync(hub.cli, "utf8"));
  return cli;
}

test("[IH04][X35] a sudo refusal puts back only the rule, keeping the helper and the install folder it pins", async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.start("repair");
  await services.start("chats");
  const pinned = readFileSync(helper, "utf8");
  for (const f of readdirSync(fake.sudoers)) rmSync(join(fake.sudoers, f));
  // The administrator's services install runs from a shell whose npm put the Hub in another folder.
  const moved = managerServices({ platform: "darwin", home: t.home, hub: { ...hub, cli: movedInstall(hub) }, programs: t.programs, clock: t.clock,
    daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  await expect(moved.register!("chats")).rejects.toThrow("uninstall the Hub and install it again with an administrator");
  expect(readFileSync(helper, "utf8")).toBe(pinned);
  expect(readdirSync(fake.sudoers)).toEqual([macHelperName(t.home, process.getuid!())]);
  // The step that line names works: uninstall without a password, then install from the new folder.
  fake.set({ ...fake.state(), noTerminal: true });
  await uninstallHub(moved, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" });
  expect(fake.state().loaded).toEqual({});
  expect(existsSync(helper)).toBe(false);
  fake.set({ ...fake.state(), noTerminal: false });
  await moved.start("chats");
  expect(await moved.running("chats")).toBe(true);
}, 60_000);

test("[IH04][X42] the rule alone comes back only for a helper that root alone can change", async () => {
  const { t, fake, services, helper } = rig();
  await services.start("chats");
  for (const f of readdirSync(fake.sudoers)) rmSync(join(fake.sudoers, f));
  chmodSync(helper, 0o775);
  // The install names the permissions to restore instead of asking for a password it would only be refused with.
  const prompts = fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n").length;
  await expect(services.register!("chats")).rejects.toThrow("unsafe ownership or permissions");
  expect(fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(prompts);
  expect(readdirSync(fake.sudoers)).toEqual([]);
  // The root script refuses it on its own, whatever the account's side checked.
  const rule = join(t.home.services, "sudoers");
  const child = Bun.spawn([join(t.bin, "sudo"), "/bin/sh", "-c", MAC_PROVISION, "imprnt-hub", rule, join(fake.sudoers, macHelperName(t.home, process.getuid!())), "", helper],
    { env: { HOME: t.fakeHome, PATH: t.bin }, stdout: "pipe", stderr: "pipe" });
  expect(await child.exited).not.toBe(0);
  expect(readdirSync(fake.sudoers)).toEqual([]);
}, 60_000);

for (const unsafe of ["owned by another account", "under a folder others can write"] as const) test(`[IH04][X35] a kept helper ${unsafe} is named as unsafe before any password is asked`, async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.start("chats");
  for (const f of readdirSync(fake.sudoers)) rmSync(join(fake.sudoers, f));
  // The fake's root is this account; seen from an install whose root is uid 0, the helper is this account's own file.
  const install = unsafe === "owned by another account"
    ? managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers, rootUid: 0 })
    : services;
  if (unsafe === "under a folder others can write") chmodSync(join(fake.dir, "PrivilegedHelperTools"), 0o775);
  const prompts = fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n").length;
  await expect(install.register!("chats")).rejects.toThrow("unsafe ownership or permissions");
  expect(fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(prompts);
  expect(readdirSync(fake.sudoers)).toEqual([]);
}, 60_000);

// A hard link to a file root owns gives the fake's helper root's owner, so the helper's own check and the folders' check
// can each be the only one that fails: either missing lets that case through.
const ROOT_FILE = "/private/etc/hosts";
const rootLink = (helper: string) => { try { rmSync(helper); linkSync(ROOT_FILE, helper); return statSync(helper).uid === 0; } catch { return false; } };
for (const only of ["the helper's owner", "its folder's owner"] as const) test(`[IH04][X42] a kept helper whose only fault is ${only} is named as unsafe before any password is asked`, async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.start("chats");
  for (const f of readdirSync(fake.sudoers)) rmSync(join(fake.sudoers, f));
  if (!rootLink(helper)) { console.warn(`skipped: no hard link to ${ROOT_FILE} on this volume`); return; }
  onDone(async () => rmSync(helper, { force: true }));
  // The fake's root is this account: the helper alone is root's. Seen from an install whose root is uid 0, the helper
  // is right and only the folders above it, this account's, are wrong.
  const install = only === "its folder's owner"
    ? managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers, rootUid: 0 })
    : services;
  const prompts = fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n").length;
  await expect(install.register!("chats")).rejects.toThrow("unsafe ownership or permissions");
  expect(fake.calls().filter((c) => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(prompts);
  expect(readdirSync(fake.sudoers)).toEqual([]);
}, 60_000);

test("[IH04][X42] stop, remove and uninstall refuse a definition in the system folder that is not this home's", async () => {
  const { t, fake, services, control } = rig();
  await services.start("chats");
  await services.register!("database");
  const other = homeAt(join(t.root, "other-hub")).root;
  const refused = async (label: string, bad: string) => {
    const target = join(fake.daemons, `${label}.plist`);
    const good = readFileSync(target, "utf8");
    writeFileSync(target, bad);
    const before = fake.state();
    const calls = fake.calls().length;
    for (const args of [["stop", label], ["remove", label], ["uninstall"]]) expect(await control(...args)).not.toBe(0);
    expect(readFileSync(target, "utf8")).toBe(bad);
    expect(fake.state()).toEqual(before);
    expect(fake.calls().slice(calls).filter((c) => c[0] === "launchctl" && c[1] !== "print")).toEqual([]);
    writeFileSync(target, good);
  };
  const label = labelOf("chats");
  const good = readFileSync(join(fake.daemons, `${label}.plist`), "utf8");
  for (const bad of [
    good.replaceAll(t.home.root, other),
    good.replace(/<key>UserName<\/key><string>[^<]+/, "<key>UserName</key><string>root"),
    good.replace("</dict>\n</plist>", "<key>GroupName</key><string>wheel</string></dict>\n</plist>"),
  ]) await refused(label, bad);
  // Another home of this account shares the database's label and template; only its home and data folder differ.
  const database = labelOf("database");
  const ours = readFileSync(join(fake.daemons, `${database}.plist`), "utf8");
  const theirs = ours.replaceAll(t.home.root, other);
  expect(theirs).toContain(`<string>${other}/database/data</string>`);
  await refused(database, theirs);
  expect(await control("stop", label)).toBe(0);
  expect(await services.running("chats")).toBe(false);
}, 60_000);

for (const moved of ["install folder", "launcher"] as const) test(`[IH04][X35] a helper pinned to a new folder still stops and removes this home's definitions naming the old ${moved}`, async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.start("repair");
  await services.start("chats");
  // The stuck state: a newly provisioned helper pins the new folder, while repair's and chats' definitions name the old.
  rmSync(helper);
  const next = { ...hub, cli: movedInstall(hub) };
  const fresh = managerServices({ platform: "darwin", home: t.home, hub: next, programs: t.programs, clock: t.clock,
    daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  await fresh.register!("board");
  if (moved === "launcher") for (const part of ["repair", "chats"] as const) {
    // In a real npm move the log launcher moves with the entry point.
    const file = join(fake.daemons, `${labelOf(part)}.plist`);
    writeFileSync(file, readFileSync(file, "utf8").replace(join(import.meta.dir, "service-run.ts"), join(t.root, "old-npm/service-run.ts")));
  }
  fake.set({ ...fake.state(), noTerminal: true });
  // Replacing an old definition still needs the whole of it, so install says to uninstall first.
  await expect(fresh.register!("chats")).rejects.toThrow(moved === "launcher" ? "uninstall the Hub, then install it again" : "uninstall the Hub and install it again");
  for (const s of [fresh, services]) await s.stop("chats");
  expect(await services.running("chats")).toBe(false);
  await uninstallHub(fresh, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" });
  expect(fake.state().loaded).toEqual({});
  expect(readdirSync(fake.daemons)).toEqual([]);
  expect(existsSync(helper)).toBe(false);
  fake.set({ ...fake.state(), noTerminal: false });
  await fresh.start("chats");
  expect(fake.state().loaded[labelOf("chats")]!.definition).toContain(next.cli);
}, 60_000);

test("[IH04][X35] uninstall runs the helper before Docker is touched, even with repair stopped, so a password-only grant changes nothing", async () => {
  const { t, hub, fake, services, helper } = rig();
  await services.start("chats");
  // Another home of this administrator account keeps its rule, so sudo -l would answer yes for this one too.
  fake.set({ ...fake.state(), admin: true });
  const other = homeAt(join(t.root, "other-hub"));
  const otherServices = managerServices({ platform: "darwin", home: other, hub, programs: t.programs, clock: t.clock,
    daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers });
  // Its helper and rule stay; its daemon goes, since both homes' daemons share the system labels.
  await otherServices.register!("board");
  await otherServices.removeProgram(labelOf("board"));
  rmSync(join(fake.sudoers, macHelperName(t.home, process.getuid!())));
  fake.set({ ...fake.state(), noTerminal: true });
  const data = join(t.home.root, "grafana/data");
  mkdirSync(data, { recursive: true });
  const docker = installFakeDocker(t.bin, join(t.root, "docker"), { containers: [
    { name: OWN.grafana, image: "grafana/grafana-oss", labels: { [OWN_LABEL]: "grafana" }, running: true, memory: 0, binding: null,
      mounts: [data + ":/var/lib/grafana"], restart: "unless-stopped" },
  ], networks: [OWN.network], networkLabels: { [OWN.network]: { [OWN_LABEL]: "network" } } });
  const before = fake.state();
  const error = await uninstallHub(services, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" }).then(() => null, (e: unknown) => e as HubError);
  expect(error?.message).toBe(line("uninstallHelperRefused"));
  expect(fake.state()).toEqual(before);
  expect(docker.state().containers).toHaveLength(1);
  expect(docker.state().networks).toEqual([OWN.network]);
  expect(docker.calls().some((c) => c.includes("rm"))).toBe(false);
  expect(existsSync(helper)).toBe(true);
}, 60_000);

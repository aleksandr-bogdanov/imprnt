import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { managerServices } from "./service-manager.ts";
import { isGap } from "./text/catalog.ts";
import { renderServices, writeServices, ServiceError } from "./services.ts";
import { doneAll, testHome, onDone } from "./test-home.ts";
import { installFakeManager } from "./test-manager.ts";

afterEach(doneAll);

let hub = { bun: process.execPath, cli: import.meta.path };
function managerFake(t: ReturnType<typeof testHome>) {
  hub = { bun: process.execPath, cli: join(t.root, "service.ts") };
  writeFileSync(hub.cli, "setInterval(() => {}, 1000);\n");
  const fake = installFakeManager(t.bin, join(t.root, "manager"));
  onDone(() => fake.powerOff());
  return fake;
}

/** A test machine whose own PATH holds the fake service managers and nothing else of the machine's. */
function machine(platform: "darwin" | "linux") {
  const t = testHome();
  const fake = managerFake(t);
  writeServices(t.home, renderServices(platform, t.home, hub));
  const services = managerServices({ platform, home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers, uid: 501 });
  return { t, fake, services };
}

test("[SR04][SR34] on macOS the Hub's parts are loaded from the home's own definitions and run through launchctl", async () => {
  const { t, fake, services } = machine("darwin");
  expect(services.starts).toBe(true);
  expect(await services.running("chats")).toBe(false);
  expect(await services.start("chats")).toBe("started");
  expect(await services.running("chats")).toBe(true);
  expect(await services.start("chats")).toBe("running");
  await services.stop("chats");
  expect(await services.running("chats")).toBe(false);
  const file = join(fake.daemons, "imprnt.hub.chats.plist");
  expect(fake.calls().filter((c) => c[0] === "launchctl" && ["bootstrap", "bootout"].includes(c[1]!))).toEqual([
    ["launchctl", "bootstrap", "system", file],
    ["launchctl", "bootout", "system/imprnt.hub.chats"],
  ]);
}, 60_000);

test("[SR04][SR32] on macOS programs are listed; an ungranted stray is refused and an owned leftover is removed", async () => {
  const { t, fake, services } = machine("darwin");
  await services.register!("chats");
  const stray = join(t.root, "elsewhere", "imprnt.hub.voice.plist");
  fake.set({ loaded: { "imprnt.hub.voice": { running: true, file: stray }, "imprnt.hub.board": { running: false, file: join(t.home.services, "imprnt.hub.board.plist") }, "com.other.thing": { running: true, file: "/x" } } });
  expect((await services.programs()).filter((p) => ["imprnt.hub.voice", "imprnt.hub.board"].includes(p.label))).toEqual([
    { label: "imprnt.hub.voice", running: true, file: null },
    { label: "imprnt.hub.board", running: false, file: join(t.home.services, "imprnt.hub.board.plist") },
  ]);
  mkdirSync(join(t.root, "elsewhere"));
  writeFileSync(stray, "x");
  await expect(services.stopProgram("imprnt.hub.voice")).rejects.toThrow();
  expect(existsSync(stray)).toBe(true);
  await services.removeProgram("imprnt.hub.board");
  expect(existsSync(join(t.home.services, "imprnt.hub.board.plist"))).toBe(false);
  expect(fake.calls().filter((c) => c[1] === "bootout")).toEqual([["launchctl", "bootout", "system/imprnt.hub.board"]]);
}, 60_000);

test("[SR04][IH04] on Linux the parts are persistent enabled user units with lingering, and run through systemctl", async () => {
  const { t, fake, services } = machine("linux");
  expect(await services.start("chats")).toBe("started");
  expect(await services.running("chats")).toBe(true);
  await services.stop("chats");
  expect(await services.running("chats")).toBe(false);
  const calls = fake.calls().filter((c) => c[0] === "systemctl" && !["is-active", "is-enabled", "show"].includes(c[2]!));
  expect(calls).toEqual([
    ["systemctl", "--user", "enable", join(t.home.services, "imprnt.hub.chats.service")],
    ["systemctl", "--user", "daemon-reload"],
    ["systemctl", "--user", "start", "imprnt.hub.chats.service"],
    ["systemctl", "--user", "stop", "imprnt.hub.chats.service"],
  ]);
  // Enabled units and a lingering user manager survive logout and reboot.
  expect(fake.calls().some((c) => c.includes("enable"))).toBe(true);
  fake.set({ loaded: { "imprnt.hub.old": { running: true, file: "/x" }, "imprnt.hub.update-1": { running: true, file: "/y" } } });
  // The update's own transient unit is no stray: it ends by itself.
  expect((await services.programs()).filter((p) => p.label === "imprnt.hub.old" || p.label.startsWith("imprnt.hub.update"))).toEqual([{ label: "imprnt.hub.old", running: true, file: null }]);
}, 60_000);

test("[SR04] a machine whose PATH has no service manager starts nothing, and no other program is looked for", async () => {
  const t = testHome();
  const services = managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock });
  expect(services.starts).toBe(false);
  expect(await services.running("chats")).toBe(false);
  expect(await services.programs()).toEqual([]);
});

test("[SR04][SR08][SR03] a fresh main install through the real seam: each definition is written before the manager loads it, the database runs, and self-repair is started", async () => {
  const t = testHome();
  const fake = managerFake(t);
  const services = managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers, uid: 501 });
  const real = await import("./install.ts");
  const said: string[] = [];
  const queue = ["main", ""];
  const code = await real.install({ home: t.home, tailscale: t.tailscale, services, platform: "darwin", machine: t.machine, hub, log: t.log, programs: t.programs, clock: t.clock, runner: t.runner,
    say: (...l) => said.push(...l), ask: async (q) => { said.push(q); return queue.length ? queue.shift()! : null; } });
  expect(code).toBe(0);
  const boots = fake.calls().filter((c) => c[1] === "bootstrap").map((c) => c[3]!.split("/").pop());
  expect(boots).toEqual(["imprnt.hub.database.plist", "imprnt.hub.repair.plist"]);
  expect(await services.running("database")).toBe(true);
  expect(await services.running("repair")).toBe(true);
  // Its database answers: the install made it through the manager's own start.
  expect(existsSync(join(t.home.data, "postmaster.pid"))).toBe(true);
}, 120_000);

test("[SR13] a Linux part writes its output and errors to its own log in the home, the file a repair's warning quotes", async () => {
  const t = testHome();
  const chats = renderServices("linux", t.home, hub).find((r) => r.part === "chats")!;
  expect(chats.text).toContain(`StandardOutput=append:${join(t.home.logs, "chats.log")}`);
  expect(chats.text).toContain(`StandardError=append:${join(t.home.logs, "chats.log")}`);
  // The part stops right after its start, with its error in that log: the repair quotes it.
  const { startPart } = await import("./repair/observe.ts");
  mkdirSync(t.home.logs, { recursive: true });
  writeFileSync(join(t.home.logs, "chats.log"), "starting\nError: the bot token is refused\n");
  const fake = managerFake(t);
  const services = managerServices({ platform: "linux", home: t.home, hub, programs: t.programs, clock: t.clock });
  const stops = { ...services, running: async () => false };
  const tried = await startPart({ home: t.home, services: stops }, "chats", t.machine).run();
  expect(tried).toEqual({ ok: false, cause: { key: "repairCauseStoppedAgain" }, lastError: "Error: the bot token is refused" });
  expect(fake.calls().some((c) => c.includes("enable"))).toBe(true);
});

test("[SR04] a left-over definition the manager has not loaded is still found, and a stop the manager refuses is said, never taken as done", async () => {
  const { t, fake, services } = machine("linux");
  writeFileSync(join(t.home.services, "imprnt.hub.old.service"), "[Unit]\n");
  expect((await services.programs()).map((p) => [p.label, p.running, !!p.file])).toContainEqual(["imprnt.hub.old", false, true]);
  fake.set({ loaded: { "imprnt.hub.chats": { running: true, file: "/x" } } });
  // A manager that refuses the stop: the program still runs, so the stop fails.
  const refusing = managerServices({ platform: "linux", home: t.home, hub, programs: t.programs, clock: t.clock, run: async (a) => (a[1] === "stop" ? { code: 1, out: "", err: "Access denied" } : a[1] === "is-active" ? { code: 0, out: "active\n", err: "" } : { code: 0, out: a.includes("FragmentPath") ? join(t.home.services, "imprnt.hub.chats.service") : "loaded\n", err: "" }) });
  await expect(refusing.stop("chats")).rejects.toThrow("Access denied");
  await expect(refusing.removeProgram("imprnt.hub.old")).rejects.toThrow();
  expect(existsSync(join(t.home.services, "imprnt.hub.old.service"))).toBe(true);
});

test("[SR08][IH04] on a fresh Linux home the definition and the log folder it names are made before the manager loads it; a definition behind a link is refused", async () => {
  const t = testHome();
  const fake = managerFake(t);
  const services = managerServices({ platform: "linux", home: t.home, hub, programs: t.programs, clock: t.clock });
  expect(existsSync(t.home.logs)).toBe(false);
  expect(await services.start("chats")).toBe("started");
  expect(existsSync(t.home.logs)).toBe(true);
  expect(existsSync(join(t.home.services, "imprnt.hub.chats.service"))).toBe(true);
  expect(fake.calls().some((c) => c[2] === "enable")).toBe(true);
  // A definition that is a link, to anywhere, is never followed or loaded.
  const outside = join(t.root, "elsewhere.service");
  writeFileSync(outside, "[Unit]\n");
  symlinkSync(outside, join(t.home.services, "imprnt.hub.repair.service"));
  await expect(services.start("repair")).rejects.toThrow();
  expect(fake.calls().filter((c) => c[2] === "enable").length).toBe(1);
});

test("[SR04][X42] a part whose log, log folder or definition is a link, a dangling one included, is refused before the service manager is asked anything", async () => {
  for (const platform of ["darwin", "linux"] as const) {
    const { t, fake, services } = machine(platform);
    const outside = join(t.root, "outside");
    mkdirSync(outside);
    // The chats' log a link to a file outside the home: their output would be written there.
    symlinkSync(join(outside, "chats.log"), join(t.home.logs, "chats.log"));
    await expect(services.start("chats")).rejects.toThrow();
    // The log folder itself a link.
    rmSync(t.home.logs, { recursive: true });
    symlinkSync(outside, t.home.logs);
    await expect(services.start("board")).rejects.toThrow();
    rmSync(t.home.logs);
    mkdirSync(t.home.logs);
    // A definition that is a link to nothing.
    const definition = renderServices(platform, t.home, hub).find((r) => r.part === "repair")!.file;
    rmSync(definition);
    symlinkSync(join(outside, "gone"), definition);
    await expect(services.start("repair")).rejects.toThrow();
    expect(fake.calls()).toEqual([]);
    expect(readdirSync(outside)).toEqual([]);
  }
}, 60_000);

test("[IH01][IH16][IH24] service definitions preserve the installation program path and account home", async () => {
  const t = testHome();
  const fake = managerFake(t);
  const services = managerServices({ platform: "darwin", home: t.home, hub, programs: t.programs, clock: t.clock, daemonDirectory: fake.daemons, sudoersDirectory: fake.sudoers, uid: 501 });
  await services.start("chats");
  const env = fake.state().loaded["imprnt.hub.chats"]!.env!;
  expect(env).toEqual({ PATH: t.programs.path, HOME: t.programs.home });
  const probe = Bun.spawnSync([process.execPath, "-e", 'console.log(Bun.which("claude")); console.log(process.env.HOME)'], { env });
  expect(probe.exitCode).toBe(0);
  expect(probe.stdout.toString().trim().split("\n")).toEqual([join(t.bin, "claude"), t.fakeHome]);
  const linux = renderServices("linux", t.home, hub, t.programs).find((s) => s.part === "chats")!;
  expect(linux.text).toContain(`Environment="PATH=${t.bin}"`);
  expect(linux.text).toContain(`Environment="HOME=${t.fakeHome}"`);
});

test("[IH04] a service definition names the installing account even when the install runs without USER, as an update runs it", () => {
  const t = testHome();
  const driver = join(t.root, "render.ts");
  writeFileSync(driver, `import { renderServices } from ${JSON.stringify(join(import.meta.dir, "services.ts"))};
import { homeAt } from ${JSON.stringify(join(import.meta.dir, "home.ts"))};
const [chats] = renderServices("darwin", homeAt(${JSON.stringify(t.home.root)}), { bun: process.execPath, cli: "/hub/cli.ts" }).filter(r => r.part === "chats");
console.log(/<key>UserName<\\/key><string>([^<]*)<\\/string>/.exec(chats!.text)![1]);
`);
  const p = Bun.spawnSync([process.execPath, driver], { env: { PATH: "/usr/bin:/bin", HOME: t.fakeHome }, stdout: "pipe", stderr: "pipe" });
  expect(p.stderr.toString()).toBe("");
  const named = p.stdout.toString().trim();
  expect(named).not.toBe("unknown");
  expect(named).toBe(userInfo().username);
});

for (const foreignPart of ["repair", "chats"] as const) test(`[IH04][X42] Linux uninstall checks every owner before stopping anything (${foreignPart})`, async () => {
  const { t, fake, services } = machine("linux");
  await services.start("repair");
  await services.start("chats");
  const other = (await import("./home.ts")).homeAt(join(t.root, "other-hub"));
  const otherServices = managerServices({ platform: "linux", home: other, hub, programs: t.programs, clock: t.clock });
  // In the mixed case this home owns repair but another home owns chats.
  const target = foreignPart === "repair" ? otherServices : services;
  if (foreignPart === "chats") {
    writeServices(other, renderServices("linux", other, hub, t.programs));
    const state = fake.state();
    state.loaded["imprnt.hub.chats"]!.file = join(other.services, "imprnt.hub.chats.service");
    fake.set(state);
  }
  const before = fake.state();
  const calls = fake.calls().length;
  const { uninstallHub } = await import("./uninstall.ts");
  await expect(uninstallHub(target, { home: foreignPart === "repair" ? other : t.home, programs: t.programs, clock: t.clock, platform: "linux" })).rejects.toThrow("Uninstall stopped: a service, container or network with the Hub's name belongs to another Hub home");
  expect(fake.state()).toEqual(before);
  expect(fake.calls().slice(calls).some((c) => c.includes("stop") || c.includes("disable"))).toBe(false);
  await expect(target.stop(foreignPart)).rejects.toThrow("another Hub installation owns this item");
  expect(fake.state()).toEqual(before);
}, 60_000);

test("[IH04][SR04][SR32][X35] Linux stops an owned loaded unit after its definition disappears", async () => {
  const { t, fake, services } = machine("linux");
  await services.start("chats");
  const file = join(t.home.services, "imprnt.hub.chats.service");
  rmSync(file);
  expect(fake.state().loaded["imprnt.hub.chats"]!.file).toBe(file);
  expect(await services.registered!("chats")).toBe(false);
  await services.stop("chats");
  expect(await services.running("chats")).toBe(false);
  expect(existsSync(file)).toBe(false);
  // Removing that known registration must also disable boot, even though no local file remains to delete.
  await services.removeProgram("imprnt.hub.chats");
  expect(fake.state().enabled?.["imprnt.hub.chats"]).toBeUndefined();
}, 60_000);

for (const answer of [null, { code: 17, out: "", err: "" }, { code: 3, out: "", err: "Access denied" }, { code: 4, out: "", err: "sudo: a password is required" }]) test(`[SR04][X03][X35] generic Linux manager failures remain Board causes (${answer?.code ?? "silent"})`, async () => {
  const t = testHome();
  const services = managerServices({ platform: "linux", home: t.home, hub, programs: t.programs, clock: t.clock, run: async () => answer });
  let error: unknown;
  try { await services.stop("chats"); } catch (e) { error = e; }
  expect(error).toBeInstanceOf(ServiceError);
  const e = error as ServiceError;
  expect(isGap(e.said.key)).toBe(false);
  expect(e.message).not.toContain("administrator");
  expect(e.message).not.toContain("Board cannot");
  expect(e.message).toContain(answer === null ? "did not respond" : answer.err || "exit code 17");
});

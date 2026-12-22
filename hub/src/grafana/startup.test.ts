import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { doneAll, testHome } from "../test-home.ts";
import { dockerStartup, removeDockerStartup } from "./startup.ts";
import { installFakeDocker } from "./test-docker.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

for (const platform of ["darwin", "linux"] as const) test(`[IH34] ${platform}: Docker startup is absent until installed and stopped containers stay stopped`, async () => {
  const t = testHome();
  mkdirSync(t.home.root, { recursive: true });
  const fake = installFakeDocker(t.bin, join(t.root, "docker"), { containers: [
    { name: "running", image: "example", labels: {}, running: true, memory: 0, binding: null, restart: "unless-stopped" },
    { name: "stopped", image: "example", labels: {}, running: false, memory: 0, binding: null, restart: "unless-stopped" },
  ] });
  fake.reboot(platform);
  fake.signIn(t.fakeHome);
  expect(fake.state().running).toBe(false);
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform };
  expect(await dockerStartup(at)).toBeNull();
  expect(fake.state().running).toBe(true);
  fake.reboot(platform);
  if (platform === "darwin") {
    expect(fake.state().running).toBe(false);
    fake.signIn(t.fakeHome);
  }
  expect(fake.container("running")?.running).toBe(true);
  expect(fake.container("stopped")?.running).toBe(false);
  removeDockerStartup(at);
  if (platform === "darwin") {
    fake.reboot(platform); fake.signIn(t.fakeHome);
    expect(fake.state().running).toBe(false);
  }
});

test("[IH04][X42] Docker's login registration refuses links and other installations", async () => {
  const t = testHome();
  installFakeDocker(t.bin, join(t.root, "docker"));
  const file = join(t.fakeHome, "Library/LaunchAgents/imprnt.hub.docker-desktop.plist");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "another installation");
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" as const };
  expect(await dockerStartup(at)).toBe("agent");
  expect(() => removeDockerStartup(at)).toThrow();
  expect(readFileSync(file, "utf8")).toBe("another installation");
  const other = testHome();
  mkdirSync(join(other.fakeHome, "Library"));
  symlinkSync(dirname(file), join(other.fakeHome, "Library/LaunchAgents"));
  expect(await dockerStartup({ ...at, programs: other.programs })).toBe("agent");
  expect(existsSync(file)).toBe(true);
});

for (const [enabled, running] of [[true, true], [false, true], [true, false], [false, false]]) test(`[IH19][IH34] Linux Docker enabled=${enabled} running=${running} needs privilege only for a change`, async () => {
  const t = testHome();
  const fake = installFakeDocker(t.bin, join(t.root, "docker"), { bootEnabled: enabled, running });
  const calls: string[][] = [];
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: "linux" as const };
  const result = await dockerStartup(at, { async run(c, opts) { calls.push(c); opts?.errors?.("sudo: a password is required\n"); return 1; } });
  expect(result).toBe(running ? null : "admin");
  expect(calls).toEqual(running ? [] : [["sudo", "--non-interactive", "systemctl", "enable", "--now", "docker.service"]]);
  expect(fake.state()).toMatchObject({ bootEnabled: enabled, running });
});

for (const refresh of [false, true]) test(`[IH34][X35] Linux Docker that answers but refuses this account needs no privilege and says so on ${refresh ? "a refresh" : "an install or rerun"}`, async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const fake = installFakeDocker(t.bin, join(t.root, "docker"), { bootEnabled: true, running: true, denied: true });
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: "linux" as const };
  const privileged: string[][] = [];
  const runner = { async run(c: string[], opts?: { errors?: (s: string) => void }) {
    if (c[0] === "sudo") { privileged.push(c); opts?.errors?.("sudo: a password is required\n"); return 1; }
    return 0;
  } };
  expect(await dockerStartup(at, runner)).toBeNull();
  const said: string[] = [];
  const { install } = await import("../install.ts");
  const { CLI } = await import("../test-home.ts");
  const code = await install({ ...t, platform: "linux", hub: { bun: process.execPath, cli: CLI }, say: (...s: string[]) => said.push(...s),
    ask: async () => refresh ? null : "main", runner }, "grafana", false, refresh);
  // A person's chosen Grafana not set up is a part that failed (IH24); an Update never fails on Docker (IH37).
  expect(code).toBe(refresh ? 0 : 2);
  expect(privileged).toEqual([]);
  expect(said.join(" ")).toMatch(lineLike("grafanaDockerDenied"));
  expect(said.join(" ")).not.toMatch(lineLike("repairDockerFailed"));
  expect(fake.state()).toMatchObject({ bootEnabled: true, running: true });
}, 120_000);

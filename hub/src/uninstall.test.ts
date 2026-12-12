import { afterEach, expect, test } from "bun:test";
import { constants, existsSync, readFileSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OWN, OWN_LABEL } from "./grafana/docker.ts";
import { installFakeDocker } from "./grafana/test-docker.ts";
import { CLI, doneAll, testHome } from "./test-home.ts";
import { dockerStartup } from "./grafana/startup.ts";
import { homeAt } from "./home.ts";
import { uninstallHub } from "./uninstall.ts";

afterEach(doneAll);

test("[IH04] uninstall cannot report removed restart registrations while Docker is unavailable, even without the address file", async () => {
  const t = testHome();
  mkdirSync(join(t.home.root, "grafana/data"), { recursive: true });
  const fake = installFakeDocker(t.bin, join(t.root, "docker"), { running: false, containers: [
    { name: OWN.grafana, image: "grafana/grafana-oss", labels: { [OWN_LABEL]: "grafana" }, running: false, memory: 0, binding: null,
      mounts: [join(t.home.root, "grafana/data") + ":/var/lib/grafana"], restart: "unless-stopped" },
  ] });
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: process.platform };
  await expect(uninstallHub(t.services, at)).rejects.toThrow("Start Docker and run uninstall again.");
  expect(fake.container(OWN.grafana)).toBeDefined();
  fake.start();
  await uninstallHub(t.services, at);
  expect(fake.container(OWN.grafana)).toBeUndefined();
  // A missing executable cannot prove deregistration either; retained Grafana data identifies this install.
  rmSync(join(t.bin, "docker"));
  await expect(uninstallHub(t.services, at)).rejects.toThrow("Install and start Docker, then run uninstall again.");
});

test("[IH04][IH10] uninstall ignores stopped Docker when this home never installed Grafana", async () => {
  const t = testHome();
  const fake = installFakeDocker(t.bin, join(t.root, "docker"), { running: false, containers: [] });
  await t.services.start("repair");
  await t.services.register!("chats");
  await uninstallHub(t.services, { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" });
  expect(await t.services.programs()).toEqual([]);
  expect(fake.state().running).toBe(false);
  expect(fake.calls()).toEqual([]);
});

test("[IH04][X35] the CLI prints a refused uninstall as one actionable line", () => {
  const t = testHome();
  mkdirSync(join(t.home.root, "grafana/data"), { recursive: true });
  installFakeDocker(t.bin, join(t.root, "docker"), { running: false, containers: [] });
  const result = t.cli(["uninstall"]);
  expect(result.code).toBe(2);
  expect(result.err.trim().split("\n")).toHaveLength(1);
  expect(result.err).toContain("Start Docker and run uninstall again.");
  expect(result.err).not.toContain("at uninstallHub");
});

test("[IH04] uninstall and preview need no stable Bun link because they register no command", async () => {
  const t = testHome();
  const runtime = join(t.root, "brew/Cellar/bun/1/bin/bun");
  mkdirSync(join(runtime, ".."), { recursive: true });
  copyFileSync(process.execPath, runtime, constants.COPYFILE_FICLONE);
  rmSync(join(t.bin, "bun"));
  await t.services.register!("chats");
  const env = { HOME: t.fakeHome, PATH: t.bin, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! };
  for (const args of [["install", "services", "--dry"], ["uninstall"]]) {
    const result = Bun.spawnSync([runtime, CLI, ...args, "--home", t.home.root], { env, stdout: "pipe", stderr: "pipe" });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  }
  expect(await t.services.programs()).toEqual([]);
}, 60_000);

const FOREIGN = "Uninstall stopped: a service, container or network with the Hub's name belongs to another Hub home or another program";

/**
 * This home with Grafana installed: both containers running on its data and its network, and repair and chats on.
 * `other` puts the Grafana container on another home's data; `unlabelled` makes it another program's.
 */
async function grafanaHome(opts: { foreign?: "other" | "unlabelled" | "network" } = {}) {
  const t = testHome();
  const other = homeAt(join(t.root, "other-hub"));
  mkdirSync(join(t.home.root, "grafana/data"), { recursive: true });
  const fake = installFakeDocker(t.bin, join(t.root, "docker"), { containers: [
    ...[OWN.front, OWN.grafana].map(name => ({ name, image: "grafana/grafana-oss", running: true, memory: 0, binding: null, network: OWN.network, restart: "unless-stopped",
      labels: (opts.foreign === "unlabelled" && name === OWN.grafana ? {} : { [OWN_LABEL]: "grafana" }) as Record<string, string>,
      mounts: [join(opts.foreign === "other" && name === OWN.grafana ? other.root : t.home.root, "grafana/data") + ":/var/lib/grafana"] })),
  ], networks: [OWN.network], networkLabels: { [OWN.network]: opts.foreign === "network" ? {} : { [OWN_LABEL]: "network" } } });
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" as const };
  await t.services.start("repair");
  await t.services.register!("chats");
  const login = join(t.fakeHome, "Library/LaunchAgents/imprnt.hub.docker-desktop.plist");
  return { t, other, fake, at, login };
}

for (const foreign of ["unlabelled", "network"] as const) test(`[IH04][X35] uninstall checks every Docker owner before stopping repair and says so as uninstall (${foreign})`, async () => {
  const { t, fake, at, login } = await grafanaHome({ foreign });
  expect(await dockerStartup(at)).toBeNull();
  const before = readFileSync(login, "utf8");
  const error = await uninstallHub(t.services, at).then(() => null, (e: unknown) => e as Error);
  expect(error?.message).toStartWith(FOREIGN);
  expect(error?.message).not.toContain("installing");
  expect(await t.services.running("repair")).toBe(true);
  expect(await t.services.registered!("chats")).toBe(true);
  expect(readFileSync(login, "utf8")).toBe(before);
  expect(fake.calls().some(c => c.includes("rm"))).toBe(false);
});

test("[IH04][X35] another home's Grafana container is left with the network it uses, and uninstall goes on", async () => {
  const { t, fake, at, login } = await grafanaHome({ foreign: "other" });
  expect(await dockerStartup(at)).toBeNull();
  expect(await uninstallHub(t.services, at)).toEqual({ keptLogin: null, keptDocker: [`container ${OWN.grafana}`, `network ${OWN.network}`] });
  expect(fake.state().containers.map((c) => c.name)).toEqual([OWN.grafana]);
  expect(fake.state().networks).toEqual([OWN.network]);
  expect(existsSync(login)).toBe(false);
  expect(await t.services.programs()).toEqual([]);
});

test.skipIf(process.platform !== "darwin")("[IH04][X35] the CLI names another home's Grafana it left in Docker in one line", async () => {
  const { t, at } = await grafanaHome({ foreign: "other" });
  expect(await dockerStartup(at)).toBeNull();
  const result = t.cli(["uninstall"]);
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  expect(result.out.trim().split("\n")).toEqual([
    `uninstall: left the Grafana Docker parts container ${OWN.grafana}, network ${OWN.network} in place, because they do not use this Hub home's data; another Hub home may still use them.`,
    "uninstall: this machine’s Hub services were removed. Its data is kept.",
  ]);
}, 60_000);

test("[IH04] another home's Docker login agent never blocks an uninstall of a home that never installed Grafana", async () => {
  const t = testHome();
  const fake = installFakeDocker(t.bin, join(t.root, "docker"), { containers: [] });
  const at = { home: t.home, programs: t.programs, clock: t.clock, platform: "darwin" as const };
  expect(await dockerStartup({ ...at, home: homeAt(join(t.root, "other-hub")) })).toBeNull();
  const login = join(t.fakeHome, "Library/LaunchAgents/imprnt.hub.docker-desktop.plist");
  const before = readFileSync(login, "utf8");
  const calls = fake.calls().length;
  await t.services.start("repair");
  await t.services.register!("chats");
  expect(await uninstallHub(t.services, at)).toEqual({ keptLogin: null, keptDocker: [] });
  expect(await t.services.programs()).toEqual([]);
  expect(readFileSync(login, "utf8")).toBe(before);
  expect(fake.calls().slice(calls)).toEqual([]);
});

test("[IH04][X35] uninstall removes its own Grafana but leaves another home's Docker login agent and says so", async () => {
  const { t, other, fake, at, login } = await grafanaHome();
  expect(await dockerStartup({ ...at, home: other })).toBeNull();
  const before = readFileSync(login, "utf8");
  expect(await uninstallHub(t.services, at)).toEqual({ keptLogin: login, keptDocker: [] });
  expect(fake.state().containers).toEqual([]);
  expect(fake.state().networks).toEqual([]);
  expect(await t.services.programs()).toEqual([]);
  expect(readFileSync(login, "utf8")).toBe(before);
});

test.skipIf(process.platform !== "darwin")("[IH04][X35] the CLI names the Docker login agent it left for another home", async () => {
  const { t, other, at, login } = await grafanaHome();
  expect(await dockerStartup({ ...at, home: other })).toBeNull();
  const result = t.cli(["uninstall"]);
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  expect(result.out.trim().split("\n")).toEqual([
    `uninstall: left the Docker Desktop login agent ${login} in place, because it was not written for this Hub home; another Hub home may still use it.`,
    "uninstall: this machine’s Hub services were removed. Its data is kept.",
  ]);
}, 60_000);

test("[IH04] uninstall removes this home's own Docker login agent exactly as Grafana's install wrote it", async () => {
  const { t, at, login } = await grafanaHome();
  expect(await dockerStartup(at)).toBeNull();
  expect(await uninstallHub(t.services, at)).toEqual({ keptLogin: null, keptDocker: [] });
  expect(existsSync(login)).toBe(false);
});

test("[IH04][X35] an edited login agent naming this home is refused before repair stops or anything is removed", async () => {
  const { t, fake, at, login } = await grafanaHome();
  expect(await dockerStartup(at)).toBeNull();
  const edited = readFileSync(login, "utf8").replace("<key>RunAtLoad</key>", "<key>KeepAlive</key><true/>\n<key>RunAtLoad</key>");
  writeFileSync(login, edited);
  await expect(uninstallHub(t.services, at)).rejects.toThrow(`Uninstall stopped: the Docker Desktop login agent ${login} was changed after this Hub wrote it.`);
  expect(await t.services.running("repair")).toBe(true);
  expect(await t.services.registered!("chats")).toBe(true);
  expect(fake.state().containers).toHaveLength(2);
  expect(fake.calls().some(c => c.includes("rm"))).toBe(false);
  expect(readFileSync(login, "utf8")).toBe(edited);
});

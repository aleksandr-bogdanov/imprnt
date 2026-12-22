import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PinnedClock } from "../clock.ts";
import { install } from "../install.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { CLI, doneAll, testHome } from "../test-home.ts";
import { checkRelease, FakeRegistry } from "./releases.ts";
import { refreshGrafana } from "./test-refresh.ts";
import { twoMachines } from "./test-machines.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

test("[IH35][IH36][BD50] daily main-machine check only offers a release; the Board press pins both products on every machine, including Retry", async () => {
  const x = await twoMachines({ release: "1.0.0" });
  await x.joined();
  expect(x.h.t.cli(["help"]).out).not.toContain("imprnt hub update");
  await x.run(2);
  expect(x.registry.calls).toBe(1);
  expect((await x.board.settings()).html).not.toContain('action="/machines/update"');
  await x.board.post("/machines/update", {});
  expect(await x.h.sql`select * from updates`).toHaveLength(0);
  x.registry.version = "1.2.0";
  const [checked] = await x.h.sql`select checked_at from hub_release`;
  x.h.t.clock.advance(new Date(checked.checked_at).getTime() + 86_400_000 - x.h.t.clock.now().getTime());
  await x.run(2);
  expect(x.registry.calls).toBe(2);
  expect((await x.board.settings()).text).toContain(`${line("updateAvailable", { version: "1.2.0" })} ${line("updateButton")}`);
  expect(Object.values(x.ran).flat()).toHaveLength(0);
  expect(Object.values(x.installed).map(v => v.version)).toEqual(["1.0.0", "1.0.0"]);
  await x.board.post("/machines/update", { version: "1.2.0" });
  // The registry changes before either machine runs. Their requests must still install the version pressed.
  const later = new PinnedClock(new Date(x.h.t.clock.now().getTime() + 86_400_000));
  await checkRelease({ sql: x.h.sql, clock: later, machine: x.h.t.machine, registry: new FakeRegistry("1.3.0"), stop: new AbortController() });
  const play = x.runners.attic!;
  x.runners.attic = { run: c => c[0] === "npm" && c.includes("imprnt-hub@1.2.0") ? Promise.resolve(1) : play.run(c) };
  await x.run(4);
  expect(x.ran[x.h.t.machine]).toEqual([
    ["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"],
    ["imprnt-hub", "install", "--home", x.h.t.home.root, "--refresh"],
  ]);
  expect(x.installed.attic!.version).toBe("1.0.0");
  x.runners.attic = play;
  await x.board.post("/machines/update", { machine: "attic" });
  await x.run(4);
  expect(Object.values(x.installed).map(v => v.version)).toEqual(["1.2.0", "1.2.0"]);
  expect(x.ran.attic!.at(-2)).toEqual(["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"]);
}, 180_000);

test("[IH36][BD50] Update remains available when only a machine ahead of the household release differs", async () => {
  const x = await twoMachines({ release: "1.2.0" });
  await x.joined();
  await x.board.post("/machines/update", { version: "1.2.0" });
  await x.run(4);
  // An existing machine with version drift still needs the household release, even if it is ahead.
  await x.atticServices.stop("chats");
  x.installed.attic!.version = "1.3.0";
  await x.atticServices.start("chats");
  await x.run(2);
  x.ran.attic = [];
  expect((await x.board.settings()).text).toContain(`${line("updateAvailable", { version: "1.2.0" })} ${line("updateButton")}`);
  // An older cached offer must not pull the household back to that older version.
  await x.h.sql`update hub_release set version = '1.1.0'`;
  expect((await x.board.settings()).text).toContain(`${line("updateAvailable", { version: "1.2.0" })} ${line("updateButton")}`);
  await x.board.post("/machines/update", { version: "1.2.0" });
  await x.run(4);
  expect(Object.values(x.installed).map(v => v.version)).toEqual(["1.2.0", "1.2.0"]);
  expect(x.ran.attic![0]).toEqual(["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"]);
  await x.board.post("/machines/update", { version: "1.2.0" });
  expect(await x.h.sql`select * from updates`).toHaveLength(3);
}, 180_000);

test("[BD50][IH35] an open Board page submits its displayed version even after the daily check changes", async () => {
  const x = await twoMachines({ release: "1.2.0" });
  await x.joined();
  await x.run(2);
  const page = await x.board.settings();
  expect(page.text).toContain(line("updateAvailable", { version: "1.2.0" }));
  const form = page.html.match(/<form[^>]*action="\/machines\/update"[^>]*>([\s\S]*?)<\/form>/)![1]!;
  const fields = Object.fromEntries([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(m => [m[1]!, m[2]!]));
  const later = new PinnedClock(new Date(x.h.t.clock.now().getTime() + 86_400_000));
  await checkRelease({ sql: x.h.sql, clock: later, machine: x.h.t.machine, registry: new FakeRegistry("1.3.0"), stop: new AbortController() });
  await x.board.post("/machines/update", fields);
  expect((await x.h.sql`select target_version from updates order by machine` as { target_version: string }[]).map(r => r.target_version)).toEqual(["1.2.0", "1.2.0"]);
  expect(fields).toEqual({ version: "1.2.0" });
  await x.run(4);
  expect(Object.values(x.installed).map(v => v.version)).toEqual(["1.2.0", "1.2.0"]);
  for (const version of ["", "latest", "1.3.0 --flag"]) await x.board.post("/machines/update", { version });
  expect(await x.h.sql`select * from updates`).toHaveLength(2);
}, 180_000);

test("[IH37][IH19] update runs the install again without onboarding, preserves a changed setting and lets an untouched setting take the new default", async () => {
  const t = testHome();
  await t.install();
  await refreshGrafana(t);
  expect(saveSettings(t.home.settings, { checkEvery: "37" }, readSettings(t.home.settings).version).ok).toBe(true);
  const before = readFileSync(t.home.settings, "utf8");
  const said: string[] = [];
  const code = await install({ ...t, platform: process.platform, hub: { bun: process.execPath, cli: CLI }, say: (...s) => said.push(...s), ask: async () => null }, undefined, false, true);
  expect(code).toBe(0);
  expect(said).toContain(line("installDatabaseReady"));
  expect(readFileSync(t.home.settings, "utf8")).toBe(before);
  // Build a next release of the real settings reader with two new defaults. No runtime mock or repo edit.
  const entry = join(import.meta.dir, "../settings/settings.ts");
  const built = await Bun.build({ entrypoints: [entry], outdir: join(t.root, "new-release"), target: "bun", plugins: [{ name: "release-defaults", setup(build) {
    build.onLoad({ filter: /settings\/settings\.ts$/ }, args => ({ contents: readFileSync(args.path, "utf8").replace("  checkEvery: 60,", "  checkEvery: 90,").replace("  freshCheckAfter: 10,", "  freshCheckAfter: 20,"), loader: "ts" }));
  } }] });
  expect(built.success).toBe(true);
  const reader = join(t.root, "new-release", "read.ts");
  writeFileSync(reader, `import { DEFAULTS, readSettings } from "./settings.js";
    console.log(JSON.stringify({ defaults: DEFAULTS(), settings: readSettings(process.argv[2]).settings }));`);
  const child = Bun.spawnSync([process.execPath, reader, t.home.settings], {
    env: { HOME: t.fakeHome, PATH: t.programs.path, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT ?? "" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  expect(child.exitCode).toBe(0);
  const next = JSON.parse(child.stdout.toString());
  expect(next.defaults.checkEvery).toBe(90);
  expect(next.settings.checkEvery).toBe(37);
  expect(next.settings.freshCheckAfter).toBe(20);
}, 60_000);


test("[IH24] the two-command install needs no hand-written home setting, and its dry preview writes nothing", () => {
  const t = testHome();
  const p = Bun.spawnSync([process.execPath, CLI, "install", "--dry"], {
    env: { HOME: t.fakeHome, PATH: t.programs.path, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT ?? "" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  expect(p.exitCode).toBe(0);
  expect(p.stderr.toString()).toBe("");
  expect(existsSync(join(t.fakeHome, ".local", "share", "imprnt-hub"))).toBe(false);
});


test("[IH29][BD50] Retry completes a failed update even when failed rollback left the target installed", async () => {
  const x = await twoMachines({ release: "1.2.0" });
  await x.joined();
  const play = x.runners.attic!;
  x.runners.attic = { run: c => c.includes("imprnt-hub@1.0.0") ? Promise.resolve(1) : play.run(c) };
  const start = x.atticServices.start;
  x.atticServices.start = async p => {
    if (p === "repair") throw new Error("repair cannot start");
    return await start(p);
  };
  await x.board.post("/machines/update", { version: "1.2.0" });
  await x.run(4);
  expect(x.installed.attic!.version).toBe("1.2.0");
  expect((await x.h.sql`select version from machines where machine = 'attic'`)[0].version).toBe("1.2.0");
  expect((await x.h.sql`select state, cause from updates where machine = 'attic'`)[0]).toMatchObject({ state: "failed", cause: { key: "updateCauseNotRecovered" } });
  expect((await x.board.settings()).text).toContain(line("updateRetry"));
  x.runners.attic = play;
  x.atticServices.start = start;
  x.ran.attic = [];
  const pressed = await x.board.post("/machines/update", { machine: "attic" });
  expect(pressed.text).toContain(line("updateRetryAsked", { machine: "Attic" }));
  await x.run(4);
  expect(x.ran.attic).toEqual([
    ["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"],
    ["imprnt-hub", "install", "--home", x.a.home.root, "--refresh"],
  ]);
  expect((await x.h.sql`select state from updates where machine = 'attic' order by id`).map((r: { state: string }) => r.state)).toEqual(["failed", "done"]);
  expect(await x.atticServices.running("repair")).toBe(true);
  expect((await x.board.settings()).text).toContain(line("updateLanded", { machine: "Attic", version: "1.2.0" }));
}, 180_000);


test("[IH36][IH29][BD50] a successful installer on the wrong installation fails and Retry verifies the selected version", async () => {
  const x = await twoMachines({ release: "1.2.0" });
  await x.joined();
  const play = x.runners.attic!;
  // npm and refresh succeed, but the installation used by the services has not changed.
  x.runners.attic = { run: async () => 0 };
  await x.board.post("/machines/update", { version: "1.2.0" });
  await x.run(4);
  expect(x.installed.attic!.version).toBe("1.0.0");
  expect((await x.h.sql`select state, cause from updates where machine = 'attic'`)[0]).toMatchObject({ state: "failed", cause: { key: "updateCauseInstall" } });
  expect((await x.h.sql`select version from machines where machine = 'attic'`)[0].version).toBe("1.0.0");
  expect((await x.board.settings()).text).toContain(line("updateRetry"));
  expect(x.ran.attic!.at(-1)).toEqual(["npm", "i", "-g", "imprnt@1.0.0", "imprnt-hub@1.0.0"]);
  x.runners.attic = play;
  await x.board.post("/machines/update", { machine: "attic" });
  await x.run(4);
  expect((await x.h.sql`select state, version from updates where machine = 'attic' order by id desc limit 1`)[0]).toMatchObject({ state: "done", version: "1.2.0" });
  expect((await x.h.sql`select version from machines where machine = 'attic'`)[0].version).toBe("1.2.0");
}, 180_000);

for (const [page, ids] of [
  ["100-set-up-a-vault.md", ["SU02"]],
  ["200-install-hub.md", ["IH35", "IH36", "IH37"]],
  ["218-the-board.md", ["BD50"]],
] as const) test(`[IH24][IH35][BD50] ${page} reports the implemented install and update rules consistently`, () => {
  const spec = readFileSync(join(import.meta.dir, "../../../specs", page), "utf8");
  const pending = spec.match(/> \[!warning\] Not true yet\n(?:>[^\n]*\n)*/)?.[0] ?? "";
  for (const id of ids) {
    expect(pending).not.toContain(`\`${id}\``);
    expect(spec).toContain(`✅ \`${id}\``);
  }
});

test("[IH29][BD50] Update while an added machine is off: the press is never Not found, the main machine updates, and the absent machine takes the newest pressed version when it comes back", async () => {
  const x = await twoMachines();
  await x.joined();
  await x.run(1);
  // The attic is a laptop that is closed now: its chats and runtime do not run.
  await x.atticServices.stop("chats");
  expect((await x.board.post("/machines/update", { version: "1.1.0" })).text).toContain(line("updateAsked"));
  await x.run(5);
  expect(x.installed[x.h.t.machine]!.version).toBe("1.1.0");
  // A week later a newer release is out; the attic is still closed.
  x.registry.version = "1.2.0";
  x.next[x.h.t.machine] = { version: "1.2.0", runs: true };
  x.next.attic = { version: "1.2.0", runs: true };
  x.h.t.clock.advance(7 * 86_400_000);
  await checkRelease({ sql: x.h.sql, clock: x.h.t.clock, machine: x.h.t.machine, registry: x.registry, stop: new AbortController() });
  expect((await x.board.settings()).text).toContain(`${line("updateAvailable", { version: "1.2.0" })} ${line("updateButton")}`);
  const pressed = await x.board.post("/machines/update", { version: "1.2.0" });
  expect(pressed.status).toBe(200);
  expect(pressed.text).toContain(line("updateAsked"));
  await x.run(5);
  expect(x.installed[x.h.t.machine]!.version).toBe("1.2.0");
  // The attic's card says what waits on it, and its one request is for the newest pressed version.
  expect((await x.board.settings()).text).toContain(`Attic: updating, ${line("updateStepAsked")}`);
  expect(await x.h.sql`select target_version from updates where machine = 'attic'`).toEqual([{ target_version: "1.2.0" }]);
  // A press that asks nothing new is answered on the page too.
  const again = await x.board.post("/machines/update", { version: "1.2.0" });
  expect(again.status).toBe(200);
  expect(again.text).toContain(line("updateNothingAsked"));
  // The laptop opens: it installs 1.2.0, never the 1.1.0 the later press replaced.
  await x.atticServices.start("chats");
  await x.run(5);
  expect(x.ran.attic).toEqual([["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"], expect.arrayContaining(["imprnt-hub", "install"])]);
  expect(Object.values(x.installed).map((v) => v.version)).toEqual(["1.2.0", "1.2.0"]);
}, 240_000);

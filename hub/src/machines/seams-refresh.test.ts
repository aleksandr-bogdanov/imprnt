import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { install } from "../install.ts";
import { doneAll, onDone, testHome } from "../test-home.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { askUpdate, runUpdate } from "./update.ts";
import { twoMachines } from "./test-machines.ts";
import { nativeRefresh } from "./test-native-refresh.ts";
import { managerServices } from "../service-manager.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll, 60_000);

for (const added of [false, true]) test(`[IH04][IH37] Linux ${added ? "added" : "main"} update refresh reaches the user manager through its leased child`, async () => {
  const x = added ? await twoMachines() : null;
  if (x) await x.joined();
  const t = x?.a ?? testHome();
  if (!x) expect((await t.install()).code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  const n = nativeRefresh(t, "linux");
  const userBus = { runtime: join(t.root, "runtime"), address: `unix:path=${join(t.root, "runtime/bus")}` };
  n.fake.set({ loaded: {}, userBus });
  n.environment({ XDG_RUNTIME_DIR: userBus.runtime, DBUS_SESSION_BUS_ADDRESS: userBus.address });
  // The fake refuses either missing variable, so merely invoking systemctl cannot pass this regression.
  for (const key of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    const saved = process.env[key];
    delete process.env[key];
    try { await expect(n.services.register!("chats")).rejects.toThrow("Failed to connect to user bus"); }
    finally { process.env[key] = saved; }
  }
  await askUpdate(sql, t.clock.now(), t.machine, "1.2.0");
  await runUpdate({ ...t, sql, runner: n.runner, version: n.version });
  expect((await sql`select state from updates where machine = ${t.machine} order by id desc limit 1`)[0].state).toBe("done");
  expect(n.version()).toBe("1.2.0");
  expect(Object.keys(n.fake.state().enabled ?? {}).sort()).toEqual(added
    ? ["imprnt.hub.chats", "imprnt.hub.repair"]
    : ["imprnt.hub.board", "imprnt.hub.chats", "imprnt.hub.database", "imprnt.hub.repair"]);
  expect(n.fake.state().linger).toBe(true);
}, 120_000);


test("[IH04][IH36] a Mac version-aligning join provisions its helper only in the foreground after refresh", async () => {
  const x = await twoMachines();
  const t = x.a;
  const n = nativeRefresh(t, "darwin");
  let refreshed = false;
  const queue = ["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }];
  const said: string[] = [];
  const code = await install({ ...t, platform: "darwin", hub: n.hub, services: n.services, vaultCopies: x.copies,
    version: n.version, say: (...s) => said.push(...s), ask: async () => {
      const answer = queue.shift();
      return typeof answer === "function" ? await answer() : answer ?? null;
    },
    runner: { async run(c, opts) {
      if (c[0] === "npm") return await n.runner.run(c, opts);
      // A detached refresh has no terminal. It must not try first-time sudo authorization there.
      n.fake.set({ ...n.fake.state(), noTerminal: true });
      try {
        const result = await n.runner.run(c, opts);
        expect(result).toBe(0);
        expect(n.fake.calls().filter(c => c[0] === "sudo")).toEqual([]);
        expect(readdirSync(n.fake.daemons)).toEqual([]);
        expect(readdirSync(n.fake.sudoers)).toEqual([]);
        refreshed = true;
        return result;
      } finally { n.fake.set({ ...n.fake.state(), noTerminal: false }); }
    } },
  });
  expect(code).toBe(0);
  expect(refreshed).toBe(true);
  expect(n.version()).toBe("1.0.0");
  expect(said.join(" ")).toMatch(lineLike("installJoined"));
  expect(n.fake.calls().filter(c => c[0] === "sudo" && c[1] !== "-n")).toHaveLength(1);
  expect(readdirSync(n.fake.sudoers)).toHaveLength(1);
  expect(readdirSync(n.fake.daemons).sort()).toEqual(["imprnt.hub.chats.plist", "imprnt.hub.repair.plist"]);
  for (const part of ["chats", "repair"] as const) {
    expect(await n.services.registered!(part)).toBe(true);
    expect(await n.services.running(part)).toBe(true);
  }
}, 120_000);

test("[IH19][IH36] a Linux rerun whose chats start fails keeps the chats registration it found stopped under an older definition", async () => {
  const x = await twoMachines();
  const t = x.a;
  const n = nativeRefresh(t, "linux");
  const userBus = { runtime: join(t.root, "runtime"), address: `unix:path=${join(t.root, "runtime/bus")}` };
  n.fake.set({ loaded: {}, userBus });
  n.environment({ XDG_RUNTIME_DIR: userBus.runtime, DBUS_SESSION_BUS_ADDRESS: userBus.address });
  const queue: unknown[] = ["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }];
  const ask = async () => { const a = queue.shift(); return typeof a === "function" ? await (a as () => Promise<string>)() : (a as string) ?? null; };
  expect(await install({ ...t, platform: "linux", hub: n.hub, services: n.services, vaultCopies: x.copies, version: () => "1.0.0", say() {}, ask, runner: n.runner })).toBe(0);
  await n.services.stop("chats");
  expect(Object.keys(n.fake.state().enabled ?? {}).sort()).toEqual(["imprnt.hub.chats", "imprnt.hub.repair"]);
  // The Hub's program moved, so the rerun renders a changed definition for a registration made before it.
  const moved = { bun: process.execPath, cli: join(t.root, "service-moved.ts") };
  writeFileSync(moved.cli, "setInterval(() => {}, 1000);\n");
  const services = managerServices({ home: t.home, platform: "linux", programs: t.programs, hub: moved, daemonDirectory: n.fake.daemons, sudoersDirectory: n.fake.sudoers, clock: t.clock });
  const failure = new Error("chats start failed");
  const start = services.start;
  services.start = async part => { if (part === "chats") throw failure; return await start(part); };
  queue.push("added");
  await expect(install({ ...t, platform: "linux", hub: moved, services, vaultCopies: x.copies, version: () => "1.0.0", say() {}, ask, runner: n.runner })).rejects.toBe(failure);
  expect(Object.keys(n.fake.state().enabled ?? {}).sort()).toEqual(["imprnt.hub.chats", "imprnt.hub.repair"]);
  expect(existsSync(join(t.home.services, "imprnt.hub.chats.service"))).toBe(true);
}, 120_000);

test("[IH19][IH36] a Mac rerun whose chats start fails keeps the chats registration it found stopped under an older definition", async () => {
  const x = await twoMachines();
  const t = x.a;
  const n = nativeRefresh(t, "darwin");
  const queue: unknown[] = ["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }];
  const ask = async () => { const a = queue.shift(); return typeof a === "function" ? await (a as () => Promise<string>)() : (a as string) ?? null; };
  expect(await install({ ...t, platform: "darwin", hub: n.hub, services: n.services, vaultCopies: x.copies, version: () => "1.0.0", say() {}, ask, runner: n.runner })).toBe(0);
  await n.services.stop("chats");
  expect(readdirSync(n.fake.daemons).sort()).toEqual(["imprnt.hub.chats.plist", "imprnt.hub.repair.plist"]);
  // The Hub's program moved, so the rerun renders a changed definition for a registration made before it: the system's
  // copy still names the old one.
  const moved = { bun: process.execPath, cli: join(t.root, "service-moved.ts") };
  writeFileSync(moved.cli, "setInterval(() => {}, 1000);\n");
  const services = managerServices({ home: t.home, platform: "darwin", programs: t.programs, hub: moved, daemonDirectory: n.fake.daemons, sudoersDirectory: n.fake.sudoers, clock: t.clock });
  expect(await services.registered!("chats")).toBe(false);
  const failure = new Error("chats start failed");
  const start = services.start;
  services.start = async (part, signal) => { if (part === "chats") throw failure; return await start(part, signal); };
  queue.push("added");
  await expect(install({ ...t, platform: "darwin", hub: moved, services, vaultCopies: x.copies, version: () => "1.0.0", say() {}, ask, runner: n.runner })).rejects.toBe(failure);
  expect(readdirSync(n.fake.daemons).sort()).toEqual(["imprnt.hub.chats.plist", "imprnt.hub.repair.plist"]);
}, 120_000);

test("[IH36] a Mac first join whose repair start fails keeps no registration it made", async () => {
  const x = await twoMachines();
  const t = x.a;
  const n = nativeRefresh(t, "darwin");
  const queue: unknown[] = ["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }];
  const ask = async () => { const a = queue.shift(); return typeof a === "function" ? await (a as () => Promise<string>)() : (a as string) ?? null; };
  const failure = new Error("repair start failed");
  const start = n.services.start;
  n.services.start = async (part, signal) => { if (part === "repair") throw failure; return await start(part, signal); };
  await expect(install({ ...t, platform: "darwin", hub: n.hub, services: n.services, vaultCopies: x.copies, version: () => "1.0.0", say() {}, ask, runner: n.runner })).rejects.toBe(failure);
  expect(readdirSync(n.fake.daemons)).toEqual([]);
}, 120_000);

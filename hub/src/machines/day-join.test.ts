import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { doneAll, onDone, testHome } from "../test-home.ts";
import { machineLogin } from "../home.ts";
import { connect } from "../store/postgres.ts";
import { hubVersion } from "./machines.ts";
import { runUpdate } from "./update.ts";
import { twoMachines } from "./test-machines.ts";
import { line } from "../text/catalog.ts";
import { lineLike } from "../test-lines.ts";

afterEach(doneAll);

for (const version of ["1.1.0", "1.3.0", "1.2.0"]) {
  test(`[IH22][IH36][IH37] joining from ${version} starts only on the household version, through the update install`, async () => {
    const x = await twoMachines({ release: "1.2.0" });
    await x.board.post("/machines/update", { version: "1.2.0" });
    await x.run(4);
    // A newer daily offer is not the household's installed release.
    if (version === "1.1.0") await x.h.sql`update hub_release set version = '1.4.0'`;
    x.installed.attic!.version = version;
    const play = x.runners.attic!;
    x.runners.attic = { run: async c => {
      expect(await x.atticServices.running("chats")).toBe(false);
      expect(await x.atticServices.running("repair")).toBe(false);
      if (c[0] === "imprnt-hub") {
        // Execute the emitted refresh command through the real added-machine CLI, with no stdin.
        const result = await x.a.cliBeside(c.slice(1));
        expect(result.code).toBe(0);
        return result.code;
      }
      return await play.run(c);
    } };
    const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }]);
    expect(r.code).toBe(0);
    expect(x.installed.attic!.version).toBe("1.2.0");
    expect(await x.atticServices.running("chats")).toBe(true);
    expect(x.ran.attic).toEqual(version === "1.2.0" ? [] : [
      ["npm", "i", "-g", "imprnt@1.2.0", "imprnt-hub@1.2.0"],
      ["imprnt-hub", "install", "--home", x.a.home.root, "--refresh", "--defer-start"],
    ]);
    expect(r.said.filter(s => lineLike("installJoinVersion").test(s))).toEqual(version === "1.2.0" ? [] : [
      line("installJoinVersion", { machine: "attic", version: "1.2.0" }),
    ]);
    await x.run(2);
    expect((await x.h.sql`select version from machines where machine = 'attic'`)[0].version).toBe("1.2.0");
    const page = await x.board.settings();
    if (version === "1.1.0") expect(page.text).toContain(line("updateAvailable", { version: "1.4.0" }));
    else expect(page.html).not.toContain('action="/machines/update"');
  }, 120_000);
}

for (const failure of ["packages", "refresh"]) {
  test(`[IH36] a failed join ${failure} install leaves services stopped and a rerun finishes the household version`, async () => {
    const x = await twoMachines();
    await x.run(1);
    x.installed.attic!.version = "1.3.0";
    const play = x.runners.attic!;
    x.runners.attic = { run: async c => {
      if ((failure === "packages" && c[0] === "npm") || (failure === "refresh" && c[0] === "imprnt-hub")) return 1;
      // A failed rollback can leave the target package installed; it still needs its refresh on retry.
      if (c.includes("imprnt-hub@1.3.0")) return 1;
      return await play.run(c);
    } };
    const failed = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }]);
    expect(failed.code).toBe(2);
    expect(await x.atticServices.running("chats")).toBe(false);
    expect(await x.atticServices.running("repair")).toBe(false);
    expect(failed.said.join(" ")).not.toMatch(lineLike("installJoined"));
    x.runners.attic = play;
    x.ran.attic = [];
    expect((await x.join(["added"])).code).toBe(0);
    expect(x.ran.attic).toEqual([
      ["npm", "i", "-g", "imprnt@1.0.0", "imprnt-hub@1.0.0"],
      ["imprnt-hub", "install", "--home", x.a.home.root, "--refresh", "--defer-start"],
    ]);
    expect(x.installed.attic!.version).toBe("1.0.0");
    expect(await x.atticServices.running("chats")).toBe(true);
  }, 120_000);
}


test("[IH36] a machine on the household's pre-release joins it", async () => {
  const x = await twoMachines();
  const beta = "1.2.0-beta.4";
  x.installed[x.h.t.machine]!.version = beta;
  x.installed.attic!.version = beta;
  await x.h.sql`update machines set version = ${beta} where kind = 'main'`;
  const r = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }]);
  expect(r.code).toBe(0);
  expect(r.said.join(" ")).not.toMatch(lineLike("installJoinNoVersion"));
  expect(x.ran.attic).toEqual([]);
  expect(await x.atticServices.running("chats")).toBe(true);
}, 120_000);

test("[IH36] joining refuses an unknown household version or a package install that did not install it", async () => {
  const x = await twoMachines();
  await x.h.sql`update machines set version = null where kind = 'main'`;
  const unknown = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }]);
  expect(unknown.code).toBe(2);
  expect(unknown.said.join(" ")).toMatch(lineLike("installJoinNoVersion"));
  expect(await x.atticServices.running("chats")).toBe(false);
  expect(x.ran.attic).toEqual([]);
  await x.run(1);
  x.installed.attic!.version = "1.3.0";
  x.runners.attic = { run: async () => 0 };
  const wrong = await x.join(["added"]);
  expect(wrong.code).toBe(2);
  expect((await x.h.sql`select state from updates where machine = 'attic' order by id desc limit 1`)[0].state).toBe("failed");
  expect(wrong.said.join(" ")).toContain("did not finish installing the household's version 1.0.0");
  expect(await x.atticServices.running("chats")).toBe(false);
  expect(await x.atticServices.running("repair")).toBe(false);
}, 120_000);


test("[IH36] the main install records the household version before its first runtime tick", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  const sql = connect(t.home, machineLogin(t.machine));
  onDone(() => sql.close());
  expect((await sql`select version from machines where kind = 'main'`)[0].version).toBe(hubVersion());
}, 120_000);

test("[IH36] joining waits for an in-flight household update and then uses its completed version before the next report", async () => {
  const x = await twoMachines({ release: "1.2.0" });
  await x.board.post("/machines/update", { version: "1.2.0" });
  const waiting = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes("Attic"); return ""; }]);
  expect(waiting.code).toBe(2);
  expect(waiting.said.join(" ")).toMatch(lineLike("installJoinUpdating"));
  expect(await x.atticServices.running("chats")).toBe(false);
  expect(x.ran.attic).toEqual([]);
  // Finish the actual updater without advancing the clock to the restarted runtime's next report.
  await runUpdate({ ...x.h.t, sql: x.h.sql, services: x.services, runner: x.runners[x.h.t.machine]!,
    version: () => x.installed[x.h.t.machine]!.version });
  expect((await x.h.sql`select version from machines where kind = 'main'`)[0].version).toBe("1.2.0");
  expect((await x.join(["added"])).code).toBe(0);
  expect(x.installed.attic!.version).toBe("1.2.0");
  expect((await x.h.sql`select version from machines where machine = 'attic'`)[0].version).toBe("1.2.0");
}, 120_000);

test("[IH36] a Board update pressed during join includes the newly aligned machine", async () => {
  const x = await twoMachines({ release: "1.2.0" });
  await x.board.post("/machines/update", { version: "1.2.0" });
  await x.run(4);
  x.installed.attic!.version = "1.3.0";
  const play = x.runners.attic!;
  let press: Promise<unknown> | undefined;
  x.runners.attic = { run: async c => {
    if (!press) {
      press = x.board.post("/machines/update", { version: "1.3.0" });
      // Let the Board handler reach the selection lock while the join's install is still in progress.
      await Bun.sleep(50);
    }
    return await play.run(c);
  } };
  await x.joined();
  await press;
  expect((await x.h.sql`select machine from updates where target_version = '1.3.0' order by machine`).map((r: { machine: string }) => r.machine).sort()).toEqual([x.h.t.machine, "attic"].sort());
  await x.run(4);
  expect(Object.values(x.installed).map(v => v.version)).toEqual(["1.3.0", "1.3.0"]);
}, 120_000);

for (const failure of ["version", "vaults", "interrupt"] as const) test(`[IH16][IH36] a join failing at ${failure} leaves no boot registrations after a real refresh`, async () => {
  const x = await twoMachines();
  x.installed.attic!.version = "1.3.0";
  const play = x.runners.attic!;
  x.runners.attic = { async run(c) {
    if (c[0] === "imprnt-hub") return (await x.a.cliBeside(c.slice(1))).code;
    return failure === "version" ? 0 : play.run(c);
  } };
  if (failure !== "version") x.copies.fetchAll = async () => {
    if (failure === "vaults") throw new Error("vault fetch failed");
    process.emit("SIGINT");
    return { copied: [], failed: [] };
  };
  let result;
  try { result = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes(); return ""; }]); }
  catch (e) { if (failure !== "vaults") throw e; }
  if (failure !== "vaults") expect(result?.code).toBe(failure === "interrupt" ? 130 : 2);
  expect(await x.atticServices.running("chats")).toBe(false);
  expect(await x.atticServices.running("repair")).toBe(false);
  expect(existsSync(x.a.home.services)).toBe(true);
  expect(readdirSync(x.a.home.services).filter(f => f.endsWith(".boot"))).toEqual([]);
}, 120_000);

for (const interrupt of [false, true]) test(`[IH16][IH36] an incomplete service start removes join boot registrations${interrupt ? " after interruption" : " after failure"}`, async () => {
  const x = await twoMachines();
  const start = x.atticServices.start;
  x.atticServices.removeProgram = label => x.a.services.removeProgram(label);
  x.atticServices.start = async part => {
    await x.a.services.register?.(part);
    if (part === "repair") {
      if (interrupt) process.emit("SIGINT");
      else throw new Error("repair cannot start");
    }
    return start(part);
  };
  let result;
  try { result = await x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes(); return ""; }]); }
  catch (e) { if (interrupt) throw e; }
  if (interrupt) expect(result?.code).toBe(130);
  expect(await x.atticServices.running("chats")).toBe(false);
  expect(await x.atticServices.running("repair")).toBe(false);
  expect(readdirSync(x.a.home.services).filter(f => f.endsWith(".boot"))).toEqual([]);
}, 120_000);

for (const failing of ["stop", "remove"] as const) test(`[IH16][IH36] join attempts all cleanup after ${failing} fails and keeps the original start error`, async () => {
  const x = await twoMachines();
  const start = x.atticServices.start;
  const stop = x.atticServices.stop;
  const calls: string[] = [];
  const original = new Error("repair authorization failed");
  x.atticServices.start = async part => {
    await x.a.services.register?.(part);
    if (part === "repair") throw original;
    return start(part);
  };
  x.atticServices.stop = part => {
    calls.push(`stop:${part}`);
    if (part === "repair" && failing === "stop") throw new Error("cleanup stop failed");
    return stop(part);
  };
  x.atticServices.removeProgram = label => {
    calls.push(`remove:${label}`);
    if (label === "imprnt.hub.repair" && failing === "remove") throw new Error("cleanup remove failed");
    return x.a.services.removeProgram(label);
  };
  try {
    await expect(x.join(["added", `127.0.0.1:${x.board.port}`, async () => { await x.yes(); return ""; }])).rejects.toBe(original);
    expect(calls).toEqual(["stop:repair", "remove:imprnt.hub.repair", "stop:chats", "remove:imprnt.hub.chats"]);
    expect(await x.atticServices.running("chats")).toBe(false);
    expect(await x.a.services.registered?.("chats")).toBe(false);
  } finally { x.atticServices.stop = stop; }
}, 120_000);

for (const failing of ["chats", "repair"] as const) test(`[IH19][IH36] a joined machine keeps its running services and registrations when ${failing} start fails on rerun`, async () => {
  const x = await twoMachines();
  const start = x.atticServices.start;
  x.atticServices.start = async part => { await x.a.services.register?.(part); return start(part); };
  x.atticServices.registered = part => x.a.services.registered!(part);
  x.atticServices.removeProgram = label => x.a.services.removeProgram(label);
  await x.joined();
  const original = new Error(`${failing} start failed`);
  x.atticServices.start = async part => { if (part === failing) throw original; return start(part); };
  await expect(x.join(["added"])).rejects.toBe(original);
  for (const part of ["chats", "repair"] as const) {
    expect(await x.atticServices.running(part)).toBe(true);
    expect(await x.atticServices.registered(part)).toBe(true);
  }
}, 120_000);

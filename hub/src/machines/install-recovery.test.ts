import { afterEach, expect, test } from "bun:test";
import { install } from "../install.ts";
import { CLI, doneAll, onDone } from "../test-home.ts";
import type { Runner } from "../runner.ts";
import { twoMachines } from "./test-machines.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

for (const end of ["success", "deadline", "SIGINT", "SIGTERM"] as const) test(`[IH16][IH29] an interrupted join restores once and awaits recovery ${end}`, async () => {
  const hangs = end !== "success";
  const x = await twoMachines();
  await x.join(["added", `127.0.0.1:${x.board.port}`]);
  await x.yes("Loft");
  const t = x.a, stop = new AbortController();
  const commands: string[][] = [], events: string[] = [], said: string[] = [];
  let version = "1.3.0";
  let started!: () => void, recovering!: () => void;
  const ready = new Promise<void>(r => { started = r; });
  const rollback = new Promise<void>(r => { recovering = r; });
  const runner: Runner = { async run(command, opts) {
    commands.push(command);
    if (opts?.signal?.aborted) return -1;
    if (commands.length === 1) {
      events.push("install started");
      version = "1.0.0";
      started();
      await new Promise<void>(resolve => opts!.signal!.addEventListener("abort", () => resolve(), { once: true }));
      events.push("install ended");
      return -1;
    }
    expect(events.at(-1)).toBe("install ended");
    events.push("recovery started");
    recovering();
    if (hangs) {
      await new Promise<void>(resolve => opts!.signal!.addEventListener("abort", () => resolve(), { once: true }));
      events.push("recovery ended");
      return -1;
    }
    version = "1.3.0";
    events.push("recovery ended");
    return 0;
  } };
  const work = install({ ...t, signal: stop.signal, services: x.atticServices, clock: x.h.t.clock, runner,
    version: () => version, platform: "linux", hub: { bun: process.execPath, cli: CLI }, vaultCopies: x.copies,
    say: (...lines) => said.push(...lines), ask: async q => q.includes(line("installAsk")) ? "added" : q.startsWith(`install: the ${line("settingAddressDefault")}`) ? `127.0.0.1:${x.board.port}` : null,
  });
  onDone(async () => { stop.abort(); x.h.t.clock.advance(10 * 60_000); await work; });
  expect(await Promise.race([ready.then(() => true), work.then(() => false)])).toBe(true);
  stop.abort();
  expect(await Promise.race([rollback.then(() => true), work.then(() => false)])).toBe(true);
  if (end === "deadline") x.h.t.clock.advance(10 * 60_000);
  if (end === "SIGINT" || end === "SIGTERM") process.emit(end);
  expect(await Promise.race([work, Bun.sleep(3000).then(() => null)])).toBe(end === "SIGINT" ? 130 : end === "SIGTERM" ? 143 : 2);
  expect(events).toEqual(["install started", "install ended", "recovery started", "recovery ended"]);
  expect(commands).toEqual([
    ["npm", "i", "-g", "imprnt@1.0.0", "imprnt-hub@1.0.0"],
    ["npm", "i", "-g", "imprnt@1.3.0", "imprnt-hub@1.3.0"],
  ]);
  if (!hangs) expect(version).toBe("1.3.0");
  const [update] = await x.h.sql`select state, cause from updates where machine = 'attic' order by id desc limit 1`;
  expect(update.state).toBe("failed");
  expect(update.cause.key).toBe(hangs ? "updateCauseNotRecovered" : "updateCauseInstall");
  expect(await x.atticServices.running("chats")).toBe(false);
  expect(await x.atticServices.running("repair")).toBe(false);
  expect(said.join("\n")).not.toContain("joined the household");
  expect(said.join("\n")).not.toContain(line("installDone"));
}, 90_000);

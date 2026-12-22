import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serviceBun } from "./service-bun.ts";
import { doneAll, testHome } from "./test-home.ts";

afterEach(doneAll);

test("[IH04][IH34] boot uses Homebrew's version-free Bun link even when PATH starts with the Cellar", () => {
  const t = testHome();
  const brew = join(t.root, "brew");
  const old = join(brew, "Cellar/bun/1/bin/bun");
  const next = join(brew, "Cellar/bun/2/bin/bun");
  const stable = join(brew, "bin/bun");
  for (const file of [old, next, stable]) mkdirSync(join(file, ".."), { recursive: true });
  for (const file of [old, next]) writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  symlinkSync(old, stable);
  const selected = serviceBun(join(old, ".."), old);
  expect(selected).toBe(stable);
  rmSync(stable);
  symlinkSync(next, stable);
  rmSync(old);
  expect(Bun.spawnSync([selected], { env: { HOME: t.fakeHome, PATH: "" } }).exitCode).toBe(0);
  expect(serviceBun("", next)).toBe(stable);
  rmSync(stable);
  symlinkSync(old, stable);
  expect(() => serviceBun(join(next, ".."), next)).toThrow("Reinstall it, then set up the Hub services again");
});

test("[IH04][IH34] boot keeps a checked absolute Bun command from the installing PATH", () => {
  const t = testHome();
  expect(serviceBun(t.programs.path)).toBe(join(t.bin, "bun"));
  const missing = join(t.root, "missing/bun");
  expect(() => serviceBun("", missing)).toThrow("Reinstall it, then set up the Hub services again");
  const notExecutable = join(t.root, "bun");
  writeFileSync(notExecutable, "", { mode: 0o600 });
  expect(() => serviceBun("", notExecutable)).toThrow("Reinstall it, then set up the Hub services again");
});

test("[IH04][IH34] the CLI services install records the checked Bun link", () => {
  const t = testHome();
  const result = t.cli(["install", "services", "--refresh"]);
  expect(result.code).toBe(0);
  const suffix = process.platform === "darwin" ? "plist" : "service";
  const text = readFileSync(join(t.home.services, `imprnt.hub.chats.${suffix}`), "utf8");
  expect(text).toContain(join(t.bin, "bun"));
  expect(text).not.toContain(process.execPath);
}, 60_000);

for (const suffix of ["/", "//", "/../bin"]) test(`[IH04] Bun PATH entries are normalized without resolving the executable link (${suffix})`, () => {
  const t = testHome();
  expect(serviceBun(t.bin + suffix)).toBe(join(t.bin, "bun"));
});

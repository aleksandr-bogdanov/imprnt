import { afterEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doneAll, testHome, type TestHome } from "./test-home.ts";
import { runCheck } from "./check.ts";
import { said } from "./text/said.ts";
import { FakeRunner } from "./runner.ts";
import { backupRig } from "./backup/test-backup.ts";
import { setUp } from "./backup/destinations.ts";
import { line } from "./text/catalog.ts";

afterEach(doneAll);

function version(t: TestHome, program: string, value: string) {
  const file = join(t.bin, program);
  rmSync(file, { force: true });
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${program} version ${value}'\n`, { mode: 0o755 });
}

test("[IH24][SY04] install refuses old Git, rechecks an attempted upgrade, and the check names the required version until fixed", async () => {
  const t = testHome();
  expect((await t.install()).code).toBe(0);
  version(t, "git", "2.39.0");
  const refused = await t.install(["main", "yes"], "database");
  expect(refused.code).not.toBe(0);
  expect(refused.said.join("\n")).toContain(line("programOldWhat", { program: "git", version: "2.39.0", minimum: "2.43.0" }));
  expect(t.runner.ran.some((c) => c.includes("git"))).toBe(true);
  const check = () => runCheck({ ...t, programs: t.programs });
  const old = await check();
  expect(old.findings.filter((f) => f.kind === "program-version").map((f) => String(said(f.what)))).toEqual([line("programOldWhat", { program: "git", version: "2.39.0", minimum: "2.43.0" })]);
  version(t, "git", "2.43.0");
  expect((await t.install(["main"], "database")).code).toBe(0);
  expect((await check()).findings.filter((f) => f.kind === "program-version")).toEqual([]);
}, 60_000);

test("[BK16][BK20][BK26] backup setup rejects old restic after installation and the check tells the person which version its restore needs", async () => {
  const r = await backupRig({ setUp: false });
  version(r.h.t, "restic", "0.17.3");
  const runner = new FakeRunner(() => 0);
  const result = await setUp({ ...r.deps, runner }, "testdest");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(String(result.line)).toContain(line("programOldWhat", { program: "restic", version: "0.17.3", minimum: "0.19.1" }));
  expect(runner.ran.some((c) => c.includes("restic"))).toBe(true);
  const check = () => runCheck({ ...r.h.t, programs: r.h.t.programs });
  expect((await check()).findings.filter((f) => f.subject === "restic").map((f) => String(said(f.what)))).toEqual([line("programOldWhat", { program: "restic", version: "0.17.3", minimum: "0.19.1" })]);
  version(r.h.t, "restic", "0.19.1");
  expect((await check()).findings.filter((f) => f.kind === "program-version")).toEqual([]);
  version(r.h.t, "restic", "unknown");
  expect((await check()).findings.filter((f) => f.subject === "restic").map((f) => String(said(f.what)))).toEqual([line("programUnreadWhat", { program: "restic", minimum: "0.19.1" })]);
  rmSync(join(r.h.t.bin, "restic"));
  await r.h.sql`insert into backup_destinations (remote, name, state, picked_at) values ('testdest:imprnt-hub-backup', 'Test destination', 'trial', ${r.h.t.clock.now()})`;
  expect((await check()).findings.filter((f) => f.subject === "restic").map((f) => String(said(f.what)))).toEqual([line("programMissingWhat", { program: "restic", minimum: "0.19.1" })]);
}, 60_000);

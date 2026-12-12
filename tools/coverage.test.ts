// The coverage counter, driven on a scratch repository layout: real test files, run by bun, through the real CLI.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { casesOf, coverage, idsOfTitle } from "./coverage.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function scratch(rules: Record<string, unknown>, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "imprnt-coverage-"));
  dirs.push(root);
  mkdirSync(join(root, "specs"), { recursive: true });
  writeFileSync(join(root, "specs", "rules.json"), JSON.stringify(rules));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), `import { describe, expect, test } from "bun:test";\n${text}`);
  }
  return root;
}

const RULES = {
  RC09: { page: "102-find-a-note.md", unit: 3, test: "auto" },
  RC10: { page: "102-find-a-note.md", unit: 3, test: "auto" },
  RC21: { page: "102-find-a-note.md", unit: 8, test: "auto" },
  RC04: { page: "102-find-a-note.md", unit: "hub", test: "auto" },
  RL25: { page: "107-rules.md", unit: 3, test: "manual", reason: "a principle" },
  HV23: { page: "104-harvest.md", unit: "later", test: "manual", retired: true },
};

function run(root: string, ...args: string[]) {
  const out = Bun.spawnSync(["bun", join(import.meta.dir, "coverage.ts"), "--root", root, ...args]);
  return { code: out.exitCode, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
}

test("only tests bun ran and passed cover a rule: skipped, todo, if(false), describe.skip, commented and failing ones do not", () => {
  const root = scratch(RULES, {
    "src/a.test.ts": [
      'test.skip("[RC09] skipped", () => {});',
      'test.todo("[RC09] todo");',
      'test.if(false)("[RC09] if false", () => {});',
      'describe.skip("group", () => { test("[RC09] inside a skipped group", () => {}); });',
      '// test("[RC09] commented out", () => {});',
      'const fixture = \'test("[RC09] a string that looks like a test", () => {})\';',
      'test("[RC09] fails", () => { expect(1).toBe(2); });',
      'test.skipIf(false)("[RC10] skipIf(false) runs", () => {});',
    ].join("\n"),
  });
  const out = run(root, "--unit", "3");
  expect(out.stdout).toContain("unit 3: 1/2 auto rules covered, 1 passing tests");
  expect(out.stdout).toContain("uncovered: RC09");
  expect(out.code).toBe(1);
});

test("a test titled with two IDs is one test, and each case of test.each counts", () => {
  const xml = [
    '<testcase name="[RC09][RC10] both" file="src/a.test.ts" />',
    '<testcase name="[RC09] each 1" file="src/a.test.ts" />',
    '<testcase name="[RC09] each 2" file="src/a.test.ts" />',
    '<testcase name="[RC10] skipped" file="src/a.test.ts"><skipped /></testcase>',
  ].join("\n");
  const unit3 = coverage(RULES as never, casesOf(xml)).units.find((u) => u.unit === 3)!;
  expect(unit3.covered).toEqual(["RC09", "RC10"]);
  expect(unit3.tests).toBe(3);
  expect(idsOfTitle("mentions [RC21] later")).toEqual([]);
});

test("a unit with every auto rule covered passes; manual, hub and retired rules are not counted", () => {
  const root = scratch(RULES, {
    "src/search/rank.test.ts": 'test("[RC09] a", () => {});\ntest("[RC10] b", () => {});\ntest("[RC04] a hub rule tested early", () => {});\n',
  });
  const out = run(root, "--unit", "3");
  expect(out.stdout).toContain("unit 3: 2/2 auto rules covered, 2 passing tests");
  expect(out.code).toBe(0);
  // Another unit's gap does not fail a run without --unit, which only reports.
  expect(run(root).code).toBe(0);
});

test("tests under guards/ count too", () => {
  const root = scratch(RULES, { "guards/g.test.ts": 'test("[RC09] a", () => {});\ntest("[RC10] b", () => {});\n' });
  expect(run(root, "--unit", "3").code).toBe(0);
});

test("an ID in a test title that is no rule fails the run, so a typo cannot pass for coverage", () => {
  const root = scratch(RULES, { "src/a.test.ts": 'test("[RC09] a", () => {});\ntest("[RC99] typo", () => {});\n' });
  const out = run(root);
  expect(out.code).toBe(1);
  expect(out.stderr).toContain("[RC99] is not a rule ID");
});

test("--unit refuses a unit that does not exist", () => {
  expect(run(scratch(RULES, {}), "--unit", "9").code).toBe(2);
});

test("a Hub unit's rules are counted from tests under hub/", () => {
  const rules = { ...RULES, MS04: { page: "201-message.md", unit: "H3", test: "auto" }, MS08: { page: "201-message.md", unit: "H3", test: "auto" } };
  const root = scratch(rules, { "hub/src/message.test.ts": 'test("[MS04] stored first", () => {});\n' });
  const out = run(root, "--unit", "H3");
  expect(out.stdout).toContain("unit H3: 1/2 auto rules covered, 1 passing tests");
  expect(out.stdout).toContain("uncovered: MS08");
  expect(out.code).toBe(1);
});

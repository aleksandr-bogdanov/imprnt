// Rule coverage: which automatic rules of each build unit have a passing test, counted from the tests bun actually ran.
// A test covers a rule when its title starts with the rule's ID in brackets: test("[IG12] a namesake gets its own note", ...).
// Several IDs: "[IG12][IG47] ...". Coverage comes from bun's JUnit report, never from reading source text, so a skipped,
// todo, `test.if(false)`, commented-out or failing test covers nothing, and a parameterized test counts once per case.
//
//   bun tools/coverage.ts             every unit: covered / total auto rules, the passing tests, and the uncovered IDs
//   bun tools/coverage.ts --unit 3    the same for unit 3 (or a Hub unit: --unit H2), exit 1 when any of its auto rules is uncovered
//   --root <dir>      run the tests of <dir>/src, <dir>/guards and <dir>/hub and read <dir>/specs/rules.json (for tests)
//   --junit <file>    read an existing `bun test --reporter=junit` report instead of running the tests
// Exit 1 also when a test title names an ID that is not in rules.json, so a typo cannot pass for coverage.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HUB_UNITS } from "./rule-units.ts";

/** The units coverage counts, in build order: Core's 1 to 8, then the Hub's. */
export const UNITS_BUILT: (number | string)[] = [1, 2, 3, 4, 5, 6, 7, 8, ...HUB_UNITS];

export interface RuleEntry { unit: number | string; test: "auto" | "manual"; retired?: boolean; page: string }

/** One test case bun ran, from its JUnit report. */
export interface TestCase { file: string; name: string; passed: boolean }

const XML_ENTITIES: Record<string, string> = { "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
const unescape = (s: string) => s.replace(/&(quot|apos|lt|gt|amp);/g, (e) => XML_ENTITIES[e]!);

/** The test cases of a JUnit report: passed means it ran and neither failed nor was skipped. */
export function casesOf(xml: string): TestCase[] {
  const out: TestCase[] = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = m[1]!;
    const name = unescape(attrs.match(/\bname="([^"]*)"/)?.[1] ?? "");
    const file = unescape(attrs.match(/\bfile="([^"]*)"/)?.[1] ?? "");
    const inner = m[3] ?? "";
    out.push({ file, name, passed: !/<(skipped|failure|error)\b/.test(inner) });
  }
  return out;
}

/** The rule IDs a test title starts with. */
export function idsOfTitle(name: string): string[] {
  const head = name.match(/^((?:\[[A-Z]{1,2}\d{2}\])+)/)?.[1] ?? "";
  return [...head.matchAll(/\[([A-Z]{1,2}\d{2})\]/g)].map((m) => m[1]!);
}

export interface UnitCoverage { unit: number | string; auto: string[]; covered: string[]; uncovered: string[]; tests: number }

export interface Coverage { units: UnitCoverage[]; unknown: { id: string; file: string }[] }

/** Coverage of Core's units 1 to 8 and the Hub's units from a rules index and the cases bun ran. Manual, retired, hub and later rules are never counted. */
export function coverage(rules: Record<string, RuleEntry>, cases: TestCase[]): Coverage {
  const unknown: { id: string; file: string }[] = [];
  const covering = new Map<string, Set<string>>();
  for (const c of cases) {
    for (const id of idsOfTitle(c.name)) {
      if (!(id in rules)) { unknown.push({ id, file: c.file }); continue; }
      if (!c.passed) continue;
      const set = covering.get(id) ?? new Set<string>();
      set.add(`${c.file}\u0000${c.name}`);
      covering.set(id, set);
    }
  }
  const units: UnitCoverage[] = [];
  for (const unit of UNITS_BUILT) {
    const auto = Object.keys(rules).filter((id) => {
      const e = rules[id]!;
      return e.unit === unit && e.test === "auto" && !e.retired;
    });
    const covered = auto.filter((id) => covering.has(id));
    const uncovered = auto.filter((id) => !covering.has(id));
    // Distinct test cases: one test titled with two IDs of the unit counts once.
    const tests = new Set<string>();
    for (const id of covered) for (const t of covering.get(id)!) tests.add(t);
    units.push({ unit, auto, covered, uncovered, tests: tests.size });
  }
  return { units, unknown };
}

/** Runs the tests of `<root>/src`, `<root>/guards` and `<root>/hub` with bun's JUnit reporter and returns its report. */
export function runTests(root: string): string {
  const dirs = ["src", "guards", "hub"].filter((d) => existsSync(join(root, d))).map((d) => `./${d}`);
  if (!dirs.length) return "";
  const tmp = mkdtempSync(join(tmpdir(), "imprnt-junit-"));
  try {
    const out = join(tmp, "report.xml");
    Bun.spawnSync([process.execPath, "test", "--reporter=junit", `--reporter-outfile=${out}`, ...dirs], { cwd: root, stdout: "ignore", stderr: "ignore" });
    return existsSync(out) ? readFileSync(out, "utf8") : "";
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function main(args: string[]): number {
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const root = flag("--root") ?? join(import.meta.dir, "..");
  const unitArg = flag("--unit");
  const only = unitArg === undefined ? null : UNITS_BUILT.find((u) => String(u) === unitArg) ?? NaN;
  if (Number.isNaN(only)) {
    console.error(`--unit takes one of ${UNITS_BUILT.join(" ")}`);
    return 2;
  }
  let rules: Record<string, RuleEntry>;
  try { rules = JSON.parse(readFileSync(join(root, "specs", "rules.json"), "utf8")); } catch {
    console.error("specs/rules.json is missing or does not parse: run bun tools/rule-index.ts --write");
    return 2;
  }
  const junit = flag("--junit");
  const xml = junit ? readFileSync(junit, "utf8") : runTests(root);
  const result = coverage(rules, casesOf(xml));
  for (const one of result.unknown) console.error(`${one.file}: [${one.id}] is not a rule ID in specs/rules.json`);
  let failed = result.unknown.length > 0;
  for (const unit of result.units) {
    if (only !== null && unit.unit !== only) continue;
    console.log(`unit ${unit.unit}: ${unit.covered.length}/${unit.auto.length} auto rules covered, ${unit.tests} passing tests`);
    if (unit.uncovered.length) console.log(`  uncovered: ${unit.uncovered.join(" ")}`);
    if (only !== null && unit.uncovered.length) failed = true;
  }
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

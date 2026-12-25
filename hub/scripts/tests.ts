// Runs the Hub's test files several at a time, each worker on its own database lane, and says how long each took.
//
//   bun scripts/tests.ts                    every test file, slowest first
//   bun scripts/tests.ts src/chat           the test files under these paths, or these files
//   --jobs 4         how many files run at once (default: half the processor cores, at most 4)
//   --junit <dir>    keep each file's JUnit report there, for tools/coverage.ts and per-test times
//   --gate           also run the slow tests marked releaseTest (src/test-gate.ts): the release gate, run before a
//                    release that is not a beta; every other run skips them
//
// Every test file starts its own Postgres clusters, and a Mac allows only 32 shared-memory segments in all, so the
// number of workers stays small. Each worker owns one port in the lane range home.ts accepts (5435 to 5499); the
// first worker's port is IMPRNT_HUB_TEST_PORT when it is set, so two runs at once can be kept apart.
// The last run's times are kept in .test-times.json beside this script's folder, so the next run starts the slowest
// files first and the workers finish together.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative, resolve } from "node:path";

const HUB = resolve(import.meta.dir, "..");
const TIMES = join(HUB, ".test-times.json");

const args = process.argv.slice(2);
let jobs = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
let junit: string | null = null;
let gate = false;
const paths: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--jobs") jobs = Math.max(1, Number(args[++i]));
  else if (args[i] === "--junit") junit = resolve(args[++i]!);
  else if (args[i] === "--gate") gate = true;
  else paths.push(resolve(args[i]!));
}
const firstPort = Number(process.env.IMPRNT_HUB_TEST_PORT ?? 5470);
if (!Number.isInteger(firstPort) || firstPort < 5435 || firstPort + jobs - 1 > 5499) {
  process.stderr.write(`lane ports ${firstPort} to ${firstPort + jobs - 1} are outside 5435 to 5499\n`);
  process.exit(2);
}

function testFiles(at: string): string[] {
  if (statSync(at).isFile()) return at.endsWith(".test.ts") ? [at] : [];
  return readdirSync(at, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" ? [] : e.isDirectory() ? testFiles(join(at, e.name)) : e.name.endsWith(".test.ts") ? [join(at, e.name)] : []);
}
const files = [...new Set((paths.length ? paths : [join(HUB, "src"), join(HUB, "plugins")]).flatMap(testFiles))].map((f) => relative(HUB, f));
const before: Record<string, number> = existsSync(TIMES) ? JSON.parse(readFileSync(TIMES, "utf8")) : {};
// Unknown files first, as they may be slow, then the slowest known ones.
files.sort((a, b) => (before[b] ?? Infinity) - (before[a] ?? Infinity) || a.localeCompare(b));
if (junit) mkdirSync(junit, { recursive: true });

interface Result { file: string; seconds: number; pass: number; fail: number; skip: number; code: number; output: string }
const results: Result[] = [];
const queue = [...files];
const started = Date.now();

async function worker(port: number): Promise<void> {
  for (let file = queue.shift(); file; file = queue.shift()) {
    const t0 = Date.now();
    const report = junit ? ["--reporter=junit", `--reporter-outfile=${join(junit, file.replaceAll("/", "_") + ".xml")}`] : [];
    const p = Bun.spawn(["bun", "test", "--timeout", "120000", ...report, file], {
      cwd: HUB, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: String(port), IMPRNT_HUB_GATE: gate ? "1" : "0" },
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const output = out + err;
    const count = (word: string) => Number(output.match(new RegExp(`^\\s*(\\d+) ${word}$`, "m"))?.[1] ?? 0);
    const r: Result = { file, seconds: (Date.now() - t0) / 1000, pass: count("pass"), fail: count("fail"), skip: count("skip"), code, output };
    results.push(r);
    const bad = r.code !== 0 || r.fail > 0;
    process.stdout.write(`${bad ? "FAIL" : "ok  "} ${r.seconds.toFixed(0).padStart(4)}s ${String(r.pass).padStart(3)} pass ${r.fail ? `${r.fail} fail ` : ""}${file}\n`);
  }
}

await Promise.all(Array.from({ length: jobs }, (_, i) => worker(firstPort + i)));

const failed = results.filter((r) => r.code !== 0 || r.fail > 0);
for (const r of failed) process.stdout.write(`\n---- ${r.file}\n${r.output.split("\n").filter((l) => !/^\(pass\)/.test(l)).join("\n").trim()}\n`);
const times = { ...before };
for (const r of results) times[r.file] = Math.round(r.seconds);
writeFileSync(TIMES, JSON.stringify(times, null, 1) + "\n");
const total = results.reduce((s, r) => s + r.seconds, 0);
const tests = results.reduce((s, r) => s + r.pass + r.fail, 0);
const skipped = results.reduce((s, r) => s + r.skip, 0);
process.stdout.write(`\n${files.length} files, ${tests} tests${skipped ? ` (${skipped} release-gate tests skipped; --gate runs them)` : ""}, ${failed.length} failing files; ${Math.round((Date.now() - started) / 1000)}s on ${jobs} workers (${Math.round(total)}s of test files)\n`);
process.exit(failed.length ? 1 : 0);

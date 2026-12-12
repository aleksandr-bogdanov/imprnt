import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderServices, writeServices, type Part } from "./services.ts";
import { doneAll, testHome } from "./test-home.ts";

afterEach(doneAll);

function rig(part: Part) {
  const t = testHome();
  const cli = join(t.root, "program.ts");
  writeFileSync(cli, `console.log(JSON.stringify({ pid: process.pid, uid: process.getuid(), args: process.argv.slice(2) })); console.error("service error");`);
  const rendered = renderServices("darwin", t.home, { bun: process.execPath, cli }, t.programs);
  writeServices(t.home, rendered);
  const definition = rendered.find((r) => r.part === part)!;
  const args = [...definition.text.match(/<array>([\s\S]*?)<\/array>/)![1]!.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  const run = async () => {
    const child = Bun.spawn(args, { env: { HOME: t.fakeHome, PATH: t.bin, IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! }, stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, out, err, pid: child.pid };
  };
  return { t, run, log: join(t.home.logs, `${part}.log`) };
}

for (const part of ["board", "chats", "repair"] as const) test(`[IH04][SR13] ${part} opens its own log as the account and keeps its service PID`, async () => {
  const { t, run, log } = rig(part);
  writeFileSync(log, "earlier error\n");
  const result = await run();
  expect(result.code).toBe(0);
  expect(result.out).toBe("");
  expect(result.err).toBe("");
  const lines = readFileSync(log, "utf8").trim().split("\n");
  expect(lines[0]).toBe("earlier error");
  expect(JSON.parse(lines[1]!)).toEqual({ pid: result.pid, uid: process.getuid!(), args: [part, "--home", t.home.root] });
  expect(lines[2]).toBe("service error");
  expect(statSync(log).uid).toBe(process.getuid!());
});

test("[IH04][SR13] Postgres writes even its early startup failure into its own account log", async () => {
  const { run, log } = rig("database");
  // No cluster exists: the real Postgres must report its failure before it can read any logging configuration.
  const result = await run();
  expect(result.code).not.toBe(0);
  expect(result.err).toBe("");
  expect(readFileSync(log, "utf8")).toContain("could not access directory");
  expect(statSync(log).uid).toBe(process.getuid!());
  expect(statSync(log).mode & 0o777).toBe(0o600);
});

for (const folder of [false, true]) test(`[IH04][X42] the account launcher refuses a ${folder ? "log folder" : "log file"} replaced by a link after registration`, async () => {
  const { t, run, log } = rig("chats");
  const outside = join(t.root, "outside");
  mkdirSync(outside);
  const target = join(outside, "chats.log");
  writeFileSync(target, "untouched\n");
  if (folder) { rmSync(t.home.logs, { recursive: true }); symlinkSync(outside, t.home.logs); }
  else symlinkSync(target, log);
  expect((await run()).code).not.toBe(0);
  expect(readFileSync(target, "utf8")).toBe("untouched\n");
  rmSync(folder ? t.home.logs : log);
  if (!folder) {
    symlinkSync(join(outside, "missing.log"), log);
    expect((await run()).code).not.toBe(0);
    expect(existsSync(join(outside, "missing.log"))).toBe(false);
  }
});

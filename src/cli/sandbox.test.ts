import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { sandbox, server } from "./test-cli.ts";

test("[SU25] a sandboxed engine sees only scratch homes and application settings folders", () => {
  const box = sandbox();
  try {
    box.stub("claude");
    const r = box.cli(["setup", "claude-code"]);
    expect(r.code).toBe(0);
    const env = JSON.parse(readFileSync(join(box.s.root, "calls/claude.env"), "utf8"));
    for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "homedir"]) {
      expect(typeof env[key]).toBe("string");
      if (key !== "homedir") expect(process.env[key]).toBe(env[key]);
      const rel = relative(box.s.home, env[key]);
      expect(isAbsolute(rel) || rel.startsWith("..")).toBe(false);
    }
  } finally { box.done(); }
});

test("[X05] a dead MCP server rejects every pending and later request with its exit code and stderr", async () => {
  const box = sandbox();
  box.env.PATH = join(box.s.root, "no-programs");
  const srv = server(box);
  try {
    const answers = await Promise.allSettled([srv.request("initialize"), srv.request("tools/list")]);
    for (const answer of answers) {
      expect(answer.status).toBe("rejected");
      if (answer.status === "rejected") {
        expect(answer.reason.message).toContain("code 2");
        expect(answer.reason.message).toContain("GIT_FAILED");
      }
    }
    await expect(srv.request("tools/list")).rejects.toThrow("GIT_FAILED");
    expect((await srv.close()).code).toBe(2);
  } finally { await srv.close(); box.done(); }
}, 15000);

test("[SU01] the cached Node build outlives a sandbox's temporary directory", () => {
  const script = `import { sandbox, bundle } from ${JSON.stringify(join(import.meta.dir, "test-cli.ts"))};
const first = sandbox();
// Make tmpdir follow the scratch directory on Unix too, as TEMP already does on Windows.
process.env.TMPDIR = first.env.TEMP;
const built = bundle();
first.done();
if (!require("node:fs").existsSync(built)) throw new Error("cached build was deleted with the first sandbox");
delete process.env.TMPDIR;
const second = sandbox();
try { const result = second.cli(["--version"]); if (result.code !== 0) throw new Error(result.err); }
finally { second.done(); }`;
  const r = Bun.spawnSync([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
  expect(r.stderr.toString()).toBe("");
  expect(r.exitCode).toBe(0);
});

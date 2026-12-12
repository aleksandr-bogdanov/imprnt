import { spawnSync } from "node:child_process";

/** A process whose parent exits immediately, so synchronous lock tests do not have to reap their own child. */
export function background(script: string): string {
  const launcher = `const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", ${JSON.stringify(script)}], { detached: true, stdio: "ignore", env: process.env });
child.on("error", e => { console.error(e); process.exit(1); });
console.log(child.pid); child.unref();`;
  const r = spawnSync(process.execPath, ["-e", launcher], { encoding: "utf8", env: { ...process.env } });
  if (r.status !== 0 || !/^\d+$/.test(r.stdout.trim())) throw new Error(`background process failed: ${r.stderr}`);
  return r.stdout.trim();
}

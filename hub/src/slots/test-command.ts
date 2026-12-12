import { renameSync, writeFileSync } from "node:fs";

// A stand-in for a system command in the probe's tests, started by an argument array. `fail` writes an answer and
// fails. `stuck <file>` leaves a child of its own in its process group, writes its own pid and the child's to the file,
// and never ends by itself while the test runs.

const [mode, file] = process.argv.slice(2);
if (mode === "fail") {
  process.stdout.write("4\n");
  process.exit(1);
}
const child = Bun.spawn(["/bin/sleep", "300"], { stdio: ["ignore", "ignore", "ignore"] });
// Written whole, then named, so a reader never sees half of it.
writeFileSync(`${file}.part`, `${process.pid} ${child.pid}`);
renameSync(`${file}.part`, file!);
await child.exited;

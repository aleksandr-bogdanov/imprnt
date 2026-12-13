// Test-only: a household with a backup. The main machine is an installed Hub with its store, its people and their
// vaults, and its Board; each added machine a Hub home of its own in the same temp root. The destination is a local
// folder inside the test's temp root, reached by rclone's local backend through the Hub's own rclone config, and
// restic, rclone, openssl and tar are the real programs, put in each machine's own folder of programs.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { onDone, type TestHome } from "../test-home.ts";
import { syncRig, type Added, type Rig } from "../sync/test-sync.ts";
import type { BackupDeps, Dest } from "./copy.ts";
import { addSections, inUse, keyFile, type Archive } from "./keys.ts";
import { setUp } from "./destinations.ts";
import { toolEnv } from "./programs.ts";
import { connect } from "../store/postgres.ts";
import { machineLogin } from "../home.ts";
import { FakeRunner } from "../runner.ts";

const REAL_PATH = process.env.PATH ?? "/usr/bin:/bin";

/** Puts the real backup tools in a machine's own folder of programs. */
export function withTools(t: TestHome, tools: string[] = ["restic", "rclone", "openssl", "tar"]): void {
  for (const tool of tools) {
    const real = Bun.which(tool, { PATH: REAL_PATH });
    if (!real) throw new Error(`${tool} is needed by the backup tests`);
    if (existsSync(join(t.bin, tool))) continue;
    // restic's own init costs seconds of measuring and leaves a key that costs half a second on every later command;
    // the stand-in makes the same repository in milliseconds with a cheap key (test-restic.ts). Every other command
    // is the real restic. IMPRNT_HUB_TEST_FRESH=1 keeps the real init.
    if (tool === "restic" && process.env.IMPRNT_HUB_TEST_FRESH !== "1") {
      const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
      writeFileSync(join(t.bin, tool), `#!/bin/sh\nfor last; do :; done\n[ "$last" = init ] && exec ${q(process.execPath)} ${q(join(import.meta.dir, "test-restic.ts"))} ${q(real)} "$@"\nexec ${q(real)} "$@"\n`, { mode: 0o755 });
    } else symlinkSync(real, join(t.bin, tool));
  }
}

/** A local folder of the test as a remote of a home's rclone config: an alias of the local backend (rclone docs, "alias"). */
export function localRemote(t: TestHome, name: string, folder: string): void {
  mkdirSync(folder, { recursive: true });
  addSections(t.home, new Map([[name, `[${name}]\ntype = alias\nremote = ${folder}\n`]]));
}

export interface BackupRig extends Rig {
  main: Rig["main"];
  deps: BackupDeps;
  /** The destination's folder. */
  dest: string;
  addedBackup(name: string, o?: { tools?: boolean }): Promise<Added & { deps: BackupDeps }>;
  /** The destination in use as the store has it. */
  active(): Promise<Dest>;
}

/**
 * A household with a person, Mara, set up for the backup at the local destination `testdest`; `listen`, an address of
 * the machine itself where the main machine's database listens besides its socket.
 */
export async function backupRig(o: { setUp?: boolean; listen?: string; inside?: string } = {}): Promise<BackupRig> {
  const r = await syncRig(o);
  // A test that failed with a folder made unwritable still leaves nothing behind.
  onDone(async () => { Bun.spawnSync(["chmod", "-R", "u+rwx", r.h.t.root]); });
  withTools(r.h.t);
  const dest = join(r.h.t.root, "dest");
  localRemote(r.h.t, "testdest", dest);
  const deps: BackupDeps = { home: r.h.t.home, sql: r.h.sql, clock: r.h.t.clock, machine: r.h.t.machine, programs: r.h.t.programs };
  if (o.setUp !== false) {
    const done = await setUp(deps, "testdest");
    if (!done.ok) throw new Error(done.line);
  }
  return {
    ...r, deps, dest,
    async addedBackup(name, o = {}) {
      const a = await r.added(name);
      if (o.tools !== false) withTools(a.t);
      // A test's added machine reaches the store through the main machine's own connection, its restore lock too.
      return { ...a, deps: { home: a.t.home, sql: r.h.sql, clock: r.h.t.clock, machine: name, programs: a.t.programs, own: () => connect(r.h.t.home, machineLogin(r.h.t.machine), undefined, 1) } };
    },
    active: async () => (await inUse(r.h.sql)).find((x) => x.state === "active")!,
  };
}

/**
 * What installs the backup's tools on a test machine: the install command recorded, and each tool it names put in the
 * machine's own folder of programs as the real one. Never a real install.
 */
export function toolInstaller(t: TestHome): FakeRunner {
  return new FakeRunner((command) => {
    for (const tool of ["restic", "rclone", "openssl", "tar"]) if (command.includes(tool) && !existsSync(join(t.bin, tool))) symlinkSync(Bun.which(tool, { PATH: REAL_PATH })!, join(t.bin, tool));
    return 0;
  });
}

/** Runs restic on an archive at a destination folder as a person would with the key, in an environment of nothing. */
export function resticAt(d: BackupDeps, folder: string, archive: Archive, ...args: string[]): string {
  const r = Bun.spawnSync([Bun.which("restic", { PATH: d.programs.path })!, "-r", join(folder, "imprnt-hub-backup", archive), "--password-file", keyFile(d.home, archive), "--no-cache", ...args],
    { env: toolEnv(d.home, d.programs), stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`restic ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

/** A machine's snapshots in an archive, newest last. */
export function snapshotsAt(d: BackupDeps, folder: string, archive: Archive, machine?: string): { id: string; tags: string[]; paths: string[] }[] {
  return (JSON.parse(resticAt(d, folder, archive, "snapshots", "--json", ...(machine ? ["--tag", `machine=${machine}`] : []))) as { id: string; tags: string[]; paths: string[] }[]);
}

/** Restores a snapshot into a new folder of the test; that folder. */
export function restoreInto(d: BackupDeps, folder: string, archive: Archive, snapshot: string, root: string): string {
  const into = mkdtempSync(join(root, "restored-"));
  resticAt(d, folder, archive, "restore", snapshot, "--target", into);
  return into;
}

/** Every file under a folder, as paths relative to it. */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) walk(p); else out.push(relative(dir, p));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

/** Every byte of every file under a folder, as text, for a search for a secret. */
export function bytesUnder(dir: string): string {
  return filesUnder(dir).map((f) => { const p = join(dir, f); return statSync(p).isFile() ? readFileSync(p, "latin1") : ""; }).join("\n");
}

/**
 * Opens a sealed full copy as a person would with openssl and tar alone, each started with an argument array, the
 * openssl's output into tar; `tarArgs` say what tar does with it. Both programs end before this returns, the first
 * too when the second cannot start. Their exit codes and tar's output.
 */
export async function openSealedFile(password: string, file: string, tarArgs: string[]): Promise<{ codes: number[]; out: string }> {
  const env = { PATH: "/usr/bin:/bin" };
  const open = Bun.spawn(["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-pass", `pass:${password}`, "-in", file], { env, stdout: "pipe", stderr: "pipe" });
  try {
    const tar = Bun.spawn(["tar", ...tarArgs], { env, stdin: open.stdout, stdout: "pipe", stderr: "pipe" });
    const [out, a, b] = await Promise.all([new Response(tar.stdout).text(), open.exited, tar.exited]);
    return { codes: [a, b], out };
  } catch (e) { open.kill(); await open.exited; throw e; }
}

/**
 * A program of a machine that stops once an argument of a start of it is `word`: it marks that it got there in the file
 * `<program>.reading` beside itself and waits for `<program>.go` there, then is the real program. What lets it go on.
 */
export function pausing(t: TestHome, tool: string, word: string): { reached(): boolean; go(): void } {
  const real = Bun.which(tool, { PATH: REAL_PATH })!;
  const file = join(t.bin, tool);
  rmSync(file, { force: true });
  writeFileSync(file, `#!/bin/sh
for a in "$@"; do if [ "$a" = "${word}" ]; then : > "$0.reading"; while [ ! -e "$0.go" ]; do /bin/sleep 0.1; done; fi; done
exec '${real}' "$@"
`, { mode: 0o755 });
  return { reached: () => existsSync(`${file}.reading`), go: () => writeFileSync(`${file}.go`, "") };
}

/**
 * A program of a machine that fails a start of it with `word` among its arguments while the file `<program>.fail` is
 * beside it, and is the real program otherwise: a refusal restic keeps retrying for minutes, stood in for at once.
 */
export function failingOn(t: TestHome, tool: string, word: string): { fail(): void; work(): void } {
  const real = Bun.which(tool, { PATH: REAL_PATH })!;
  const file = join(t.bin, tool);
  rmSync(file, { force: true });
  writeFileSync(file, `#!/bin/sh\nfor a in "$@"; do if [ "$a" = "${word}" ] && [ -e "$0.fail" ]; then exit 1; fi; done\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return { fail: () => writeFileSync(`${file}.fail`, ""), work: () => rmSync(`${file}.fail`, { force: true }) };
}

/** Makes a folder or file unwritable, or unreadable with `mode` 0, and gives back what undoes it: a refusal with no fake. */
export function refusing(path: string, mode = 0o500): () => void {
  const was = statSync(path).mode & 0o777;
  chmodSync(path, mode);
  return () => chmodSync(path, was);
}

/**
 * The one step a local folder cannot show, a destination that does not answer: the machine's rclone becomes a stand-in
 * that fails at once while `marker` exists, and is the real rclone otherwise. Returns what makes it unreachable.
 */
export function unreachableWhile(t: TestHome): { off(): void; on(): void } {
  const real = Bun.which("rclone", { PATH: REAL_PATH })!;
  const marker = join(t.root, "unreachable");
  const file = join(t.bin, "rclone");
  rmSync(file, { force: true });
  writeFileSync(file, `#!/bin/sh\n[ -e '${marker}' ] && exit 1\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return { off: () => writeFileSync(marker, ""), on: () => rmSync(marker, { force: true }) };
}

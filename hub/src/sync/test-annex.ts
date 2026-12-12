// Test program: the part of git-annex the Hub uses for a vault's files (SY21), real bytes on disk with the behaviour
// the real program showed where the command's page is silent
// (https://git-annex.branchable.com/git-annex-<command>/). It runs in the bare repository the Hub names with GIT_DIR:
// - init writes annex.uuid and annex.version, makes the store and writes a pre-push hook; it runs a pre-init-annex
//   hook first.
// - setkey checks the bytes against the key and deletes a file that does not match; else it moves the file into the
//   store at hashdirlower/<key>/<key>, makes it and its folder read-only and runs a freezecontent-annex hook there,
//   whatever core.hooksPath says.
// - contentlocation names a stored file relative to the folder it runs in; with --batch an empty line for a key not
//   stored.
// - dropkey refuses without --force, and with it removes the stored file.
// - fsck --key moves a stored file whose bytes are not its key's to annex/bad and fails; it fails on a key not stored.
// Not here: the git-annex branch and its location logs, remotes, work trees, and any command the Hub does not run.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const args = process.argv.slice(2), command = args.shift();
const env = process.env;
const git = (a: string[]): string => {
  const r = Bun.spawnSync(["git", ...a], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (r.exitCode) throw new Error(r.stderr.toString());
  return r.stdout.toString();
};
const config = (k: string): string | null => { try { return git(["config", "--get", k]).trim(); } catch { return null; } };
const gitDir = resolve(env.GIT_DIR ?? git(["rev-parse", "--git-dir"]).trim());
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const objectOf = (key: string) => { const h = md5(key); return join(gitDir, "annex", "objects", h.slice(0, 3), h.slice(3, 6), key, key); };
const keyOf = (bytes: Uint8Array) => `SHA256-s${bytes.length}--${createHash("sha256").update(bytes).digest("hex")}`;
const hook = (name: string, ...a: string[]) => {
  const at = join(gitDir, "hooks", name);
  if (existsSync(at)) Bun.spawnSync([at, ...a], { env, stdout: "ignore", stderr: "ignore" });
};
const stdinLines = async () => (await Bun.stdin.text()).split("\n").filter(Boolean);
const where = (key: string) => existsSync(objectOf(key)) ? relative(process.cwd(), objectOf(key)) : null;

function drop(key: string): void {
  const object = objectOf(key);
  if (!existsSync(object)) return;
  chmodSync(dirname(object), 0o755);
  rmSync(dirname(object), { recursive: true, force: true });
}

try {
  if (command === "version") { console.log("git-annex version: 10.20261113"); process.exit(0); }
  if (command === "init") {
    if (!existsSync(join(gitDir, "annex"))) hook("pre-init-annex");
    if (!config("annex.uuid")) git(["config", "annex.uuid", crypto.randomUUID()]);
    git(["config", "annex.version", "10"]);
    mkdirSync(join(gitDir, "annex", "objects"), { recursive: true });
    mkdirSync(join(gitDir, "hooks"), { recursive: true });
    writeFileSync(join(gitDir, "hooks", "pre-push"), "#!/bin/sh\n# automatically configured by git-annex\ngit annex pre-push \"$@\"\n", { mode: 0o755 });
    process.exit(0);
  }
  if (!existsSync(join(gitDir, "annex"))) throw new Error("First run: git-annex init");
  if (command === "setkey") {
    const [key, file] = args as [string, string];
    const bytes = readFileSync(file);
    if (keyOf(bytes) !== key) { rmSync(file); console.error("  Verification of content failed"); process.exit(1); }
    const object = objectOf(key);
    if (existsSync(object)) rmSync(file);
    else {
      mkdirSync(dirname(object), { recursive: true });
      renameSync(file, object);
      chmodSync(object, 0o444); chmodSync(dirname(object), 0o555);
      hook("freezecontent-annex", object);
    }
  } else if (command === "contentlocation") {
    if (args.includes("--batch")) for (const key of await stdinLines()) console.log(where(key) ?? "");
    else { const at = where(args[0]!); if (!at) process.exit(1); console.log(at); }
  } else if (command === "dropkey") {
    if (!args.includes("--force")) { console.error("dropkey can cause data loss; use --force"); process.exit(1); }
    for (const key of args.includes("--batch") ? await stdinLines() : args.filter((a) => !a.startsWith("--"))) drop(key);
  } else if (command === "fsck") {
    const key = args.find((a) => a.startsWith("--key="))!.slice(6), object = objectOf(key);
    if (!existsSync(object)) process.exit(1);
    if (keyOf(readFileSync(object)) !== key) {
      mkdirSync(join(gitDir, "annex", "bad"), { recursive: true });
      chmodSync(dirname(object), 0o755);
      renameSync(object, join(gitDir, "annex", "bad", key));
      rmSync(dirname(object), { recursive: true, force: true });
      process.exit(1);
    }
  } else throw new Error(`unsupported fake annex command: ${command}`);
} catch (e) { console.error(String(e)); process.exit(1); }

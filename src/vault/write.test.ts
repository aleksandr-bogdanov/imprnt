import { background } from "../test-process.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup } from "../setup/setup.ts";
import { undo } from "../undo/undo.ts";
import { gitOut, refusal, scratch, type Scratch } from "../test-scratch.ts";
import { locked } from "./lock.ts";
import { writeVault } from "./write.ts";

let s: Scratch;
let vault: string;
beforeEach(() => { s = scratch(); vault = setup({ fullName: "Mara Lind" }).vault; });
afterEach(() => s.done());

const head = () => gitOut(vault, "rev-parse", "HEAD").trim();
const subjects = () => gitOut(vault, "log", "--format=%s").trim().split("\n");

test("[X31] every write is a commit, and a change or deletion made around core is committed first, as its own commit", () => {
  const first = writeVault(vault, [{ path: "wiki/boiler.md", bytes: "# Boiler\n" }], "Saved the boiler note");
  expect(first.commit).toBe(head());
  expect(subjects()[0]).toBe("Saved the boiler note");
  writeFileSync(join(vault, "wiki", "boiler.md"), "# Boiler\n\nEdited by a script.\n");
  rmSync(join(vault, "README.md"));
  const second = writeVault(vault, [{ path: "wiki/car.md", bytes: "# Car\n" }], "Saved the car note");
  expect(second.outside).not.toBeNull();
  expect(subjects().slice(0, 2)).toEqual(["Saved the car note", "Written outside the Save tool"]);
  expect(gitOut(vault, "show", "--name-status", "--format=", second.outside!).trim().split("\n").sort()).toEqual(["D\tREADME.md", "M\twiki/boiler.md"]);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
  // The same bytes again change nothing and make no commit.
  const before = head();
  expect(writeVault(vault, [{ path: "wiki/car.md", bytes: "# Car\n" }], "again").commit).toBeNull();
  expect(head()).toBe(before);
});

test("[X31] a binary in files/ is never committed, even when the ignore file is gone", () => {
  rmSync(join(vault, ".gitignore"));
  mkdirSync(join(vault, "files", "2026", "11"), { recursive: true });
  writeFileSync(join(vault, "files", "2026", "11", "photo-aaaaaa.jpg"), Buffer.from([0xff, 0xd8, 0, 1]));
  writeVault(vault, [{ path: "wiki/a.md", bytes: "# A\n" }], "Saved a");
  expect(gitOut(vault, "ls-files").split("\n").some((p) => p.startsWith("files/"))).toBe(false);
});

test("[SU24] a path that leads outside the vault is refused before anything is written", () => {
  const outsideDir = join(s.root, "elsewhere");
  mkdirSync(outsideDir);
  symlinkSync(outsideDir, join(vault, "wiki", "link"));
  gitOut(vault, "add", "-A");
  gitOut(vault, "commit", "-q", "-m", "a link made by hand");
  const before = head();
  for (const bad of ["../escape.md", "wiki/../../escape.md", join(s.root, "abs.md"), "wiki/link/escape.md", ".git/hooks/pre-commit", "notes/a.md", "wiki", "wiki//a.md", "Wiki/a.md"]) {
    const e = refusal(() => writeVault(vault, [{ path: "wiki/fine.md", bytes: "# Fine\n" }, { path: bad, bytes: "x" }], "bad"));
    expect(e.code).toBe("OUTSIDE_VAULT");
  }
  expect(existsSync(join(vault, "wiki", "fine.md"))).toBe(false);
  expect(existsSync(join(s.root, "escape.md")) || existsSync(join(outsideDir, "escape.md")) || existsSync(join(s.root, "abs.md"))).toBe(false);
  expect(head()).toBe(before);
});

test("[SU24][X31] a write of several files checks every destination before it writes the first", () => {
  mkdirSync(join(vault, "wiki", "taken.md"));
  writeFileSync(join(vault, "wiki", "taken.md", "inside.md"), "x");
  gitOut(vault, "add", "-A");
  gitOut(vault, "commit", "-q", "-m", "a folder with a note's name");
  const before = head();
  const e = refusal(() => writeVault(vault, [{ path: "wiki/first.md", bytes: "# First\n" }, { path: "wiki/taken.md", bytes: "# Taken\n" }], "two notes"));
  expect(e.code).toBe("NAME_TAKEN");
  expect(e.message).toContain("wiki/taken.md");
  expect(existsSync(join(vault, "wiki", "first.md"))).toBe(false);
  expect(head()).toBe(before);
});

test("[X31][SU08] a note in a folder named files deeper in the vault is kept in git like any other", () => {
  mkdirSync(join(vault, "wiki", "projects", "files"), { recursive: true });
  mkdirSync(join(vault, "raw", "files"), { recursive: true });
  writeFileSync(join(vault, "wiki", "projects", "files", "note.md"), "# Files project\n\nWritten by hand.\n");
  writeFileSync(join(vault, "raw", "files", "source.md"), "a source");
  const r = writeVault(vault, [{ path: "wiki/projects/files/note.md", bytes: "# Files project\n\nSaved.\n" }], "Saved the files project");
  expect(gitOut(vault, "show", `${r.outside}:wiki/projects/files/note.md`)).toBe("# Files project\n\nWritten by hand.\n");
  expect(gitOut(vault, "show", `${r.commit}:wiki/projects/files/note.md`)).toBe("# Files project\n\nSaved.\n");
  expect(gitOut(vault, "show", "HEAD:raw/files/source.md")).toBe("a source");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

/** Runs a call and returns what it wrote to stderr, where a waiting person reads why. */
function stderrOf(fn: () => unknown): string {
  const write = process.stderr.write;
  let out = "";
  process.stderr.write = ((chunk: string | Uint8Array) => { out += String(chunk); return true; }) as typeof process.stderr.write;
  try { fn(); } finally { process.stderr.write = write; }
  return out;
}

const lockFile = () => join(vault, ".git", "imprnt.lock");
const waitSeconds = (n: number) => writeVault(vault, [{ path: ".imprnt/settings.json", bytes: JSON.stringify({ person: "Mara Lind", lockWaitSeconds: n }) + "\n" }], `Wait ${n} seconds`);

test("[X04][X31] while another session holds the vault, a call waits and says why, then refuses with the reason, and writes nothing", () => {
  waitSeconds(1);
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
  try {
    writeFileSync(lockFile(), String(other.pid));
    const before = head();
    let e: unknown;
    const said = stderrOf(() => { try { writeVault(vault, [{ path: "wiki/new.md", bytes: "# New\n" }], "new"); } catch (err) { e = err; } });
    expect(said).toContain(`another session (process ${other.pid}) is writing the vault`);
    expect((e as { code?: string }).code).toBe("VAULT_BUSY");
    expect((e as Error).message).toContain(`process ${other.pid}`);
    expect((e as Error).message).toContain(lockFile());
    expect(existsSync(join(vault, "wiki", "new.md"))).toBe(false);
    expect(head()).toBe(before);
    // Undo holds the same lock, so it waits and refuses the same way.
    expect(refusal(() => stderrOf(() => undo(vault, before))).code).toBe("VAULT_BUSY");
    expect(head()).toBe(before);
    expect(readFileSync(lockFile(), "utf8")).toBe(String(other.pid));
  } finally {
    other.kill();
  }
});

test("[X04] a call that waited goes on when the other session ends, and a lock whose process is gone is taken over at once", () => {
  waitSeconds(20);
  // Another session that ends in a second: a process of its own, not this test's child, so it is gone once it ends.
  const other = background("setTimeout(() => {}, 1000)");
  writeFileSync(lockFile(), other);
  const started = Date.now();
  const said = stderrOf(() => writeVault(vault, [{ path: "wiki/after.md", bytes: "# After\n" }], "after"));
  expect(said).toContain(`waiting: another session (process ${other})`);
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(readFileSync(join(vault, "wiki", "after.md"), "utf8")).toBe("# After\n");
  expect(existsSync(lockFile())).toBe(false);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  expect(gone).toBeGreaterThan(0);
  writeFileSync(lockFile(), String(gone));
  expect(stderrOf(() => writeVault(vault, [{ path: "wiki/taken.md", bytes: "# Taken\n" }], "taken over"))).toBe("");
  expect(gitOut(vault, "log", "-1", "--format=%s").trim()).toBe("taken over");
  expect(existsSync(lockFile())).toBe(false);
});

test("[X04][X31] one call holds the lock from its plan to its last commit, and lets it go after a refusal too", () => {
  locked(vault, () => {
    expect(readFileSync(lockFile(), "utf8")).toBe(String(process.pid));
    writeVault(vault, [{ path: "wiki/one.md", bytes: "# One\n" }], "one");
    // The write inside the call keeps the call's lock: it is still there for the commit that follows.
    expect(readFileSync(lockFile(), "utf8")).toBe(String(process.pid));
    writeVault(vault, [{ path: "wiki/two.md", bytes: "# Two\n" }], "two");
  });
  expect(existsSync(lockFile())).toBe(false);
  refusal(() => writeVault(vault, [{ path: "../out.md", bytes: "x" }], "bad"));
  expect(existsSync(lockFile())).toBe(false);
});

test("[X31] a note whose path the person's own git ignores is still committed", () => {
  writeFileSync(join(s.home, "excludes"), "secret*\n");
  writeFileSync(process.env.GIT_CONFIG_GLOBAL!, `[core]\n\texcludesFile = ${JSON.stringify(join(s.home, "excludes"))}\n`);
  const r = writeVault(vault, [{ path: "wiki/life/secret-santa.md", bytes: "# Secret Santa\n" }], "Saved the secret santa note");
  expect(r.commit).toBe(head());
  expect(gitOut(vault, "ls-files", "--", "wiki/life/secret-santa.md").trim()).toBe("wiki/life/secret-santa.md");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[X01] commit signing in the person's git config never stops setup or a write", () => {
  writeFileSync(process.env.GIT_CONFIG_GLOBAL!, "[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n");
  const other = setup({ vault: join(s.root, "signed"), unsafeMultipleVaults: true, fullName: "Mara Lind" }).vault;
  expect(gitOut(other, "status", "--porcelain")).toBe("");
  const r = writeVault(vault, [{ path: "wiki/boiler.md", bytes: "# Boiler\n" }], "Saved the boiler note");
  expect(r.commit).toBe(head());
});

for (const ignore of [".gitignore", ".git/info/exclude"]) test(`[X39] ${ignore} cannot hide raw records or new Core notes, while excluded files stay out`, () => {
  writeFileSync(join(vault, ignore), "secret*\n");
  mkdirSync(join(vault, "raw"), { recursive: true });
  writeFileSync(join(vault, "raw/secret-original.md"), "Original raw bytes.\n");
  writeFileSync(join(vault, "wiki/.DS_Store"), "system file");
  mkdirSync(join(vault, "wiki/secret-repo"));
  gitOut(join(vault, "wiki/secret-repo"), "init", "-q");
  writeFileSync(join(vault, "wiki/secret-repo/note.md"), "nested note");
  const r = writeVault(vault, [
    { path: "wiki/secret-new.md", bytes: "# New note\n" },
    { path: "raw/secret-new.md", bytes: "New raw bytes.\n" },
    { path: "files/secret.bin", bytes: "binary" },
  ], "Saved ignored paths");
  expect(gitOut(vault, "show", `${r.outside}:raw/secret-original.md`)).toBe("Original raw bytes.\n");
  expect(gitOut(vault, "show", `${r.commit}:wiki/secret-new.md`)).toBe("# New note\n");
  expect(gitOut(vault, "show", `${r.commit}:raw/secret-new.md`)).toBe("New raw bytes.\n");
  const tracked = gitOut(vault, "ls-files");
  for (const path of ["files/secret.bin", "wiki/.DS_Store", "wiki/secret-repo"]) expect(tracked).not.toContain(path);
});

test("[IG07] excluded nested destinations refuse the whole write batch, including creations and removals", () => {
  const nested = join(vault, "wiki/life");
  mkdirSync(nested, { recursive: true });
  gitOut(nested, "init", "-q");
  writeFileSync(join(nested, "kept.md"), "Agreement RM-883, paid 912 EUR.");
  for (const [path, bytes] of [["wiki/life/kept.md", null], ["wiki/life/deeper/new.md", "New note."]] as const) {
    expect(refusal(() => writeVault(vault, [{ path: "wiki/first.md", bytes: "First." }, { path, bytes }], "refuse batch")).code).toBe("OUTSIDE_VAULT");
    expect(existsSync(join(vault, "wiki/first.md"))).toBe(false);
    expect(existsSync(join(nested, "deeper"))).toBe(false);
    expect(readFileSync(join(nested, "kept.md"), "utf8")).toBe("Agreement RM-883, paid 912 EUR.");
  }
});

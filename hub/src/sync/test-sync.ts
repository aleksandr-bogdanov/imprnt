// Test-only: a household whose machines sync their vaults. The main machine is an installed Hub with its store, its
// people and their vaults as real git repositories, and its Board on the machine itself, which serves the git endpoint.
// Each added machine is a Hub home of its own in the same temp root, joined in the store with its own key, so it proves
// itself to the Board as a joined machine does; its runs use the one store, as a joined machine reaches it.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CLI, testHome, type TestHome } from "../test-home.ts";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { fakeLogin } from "../engines/test-engine.ts";
import { keyOf, writeJoined } from "../machines/joined.ts";
import { keyHash } from "../machines/machines.ts";
import { realRunner } from "../runner.ts";
import { vaultPath } from "../home.ts";
import { syncedCopies } from "./copies.ts";
import type { SyncDeps } from "./run.ts";

const ID = { GIT_AUTHOR_NAME: "Mara Lind", GIT_AUTHOR_EMAIL: "mara@example.invalid", GIT_COMMITTER_NAME: "Mara Lind", GIT_COMMITTER_EMAIL: "mara@example.invalid" };

/**
 * Runs git as a person would in a folder of a test's own; its output, or a throw when it fails. Its environment is
 * built from nothing, the folder its home, so no variable of the process running the tests, such as one naming
 * another repository (git, ENVIRONMENT VARIABLES), reaches it.
 */
export function sh(dir: string, ...args: string[]): string {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, LC_ALL: "C", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...ID };
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

/** Writes a file in a repository, its folders made. */
export function put(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

export const read = (dir: string, path: string) => existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null;

/** Writes and commits, as Core commits each write (X31). */
export function commit(dir: string, path: string, text: string): void {
  put(dir, path, text);
  sh(dir, "add", "--", path);
  sh(dir, "commit", "-q", "-m", `Changed ${path}`);
}

export interface Added { t: TestHome; deps: SyncDeps }

export interface Rig {
  h: ChatHome;
  board: TestBoard;
  main: SyncDeps;
  /** Adds a person with a General on Discord and a vault on the main machine; `zone` gives it the shared folder. */
  person(name: string, discord: string, zone?: boolean): Promise<number>;
  /** Joins one more machine. */
  added(name: string): Promise<Added>;
  /** The main machine's copy of a person's vault. */
  vault(person: number): string;
}

/** The shared folder every vault of the test declares. */
export const ZONE = "wiki/household";

/** `listen` is where the main machine's database listens besides its socket, for an added machine to reach it there. */
export async function syncRig(o: { listen?: string; inside?: string } = {}): Promise<Rig> {
  const h = await chatHome(o);
  const board = await testBoard(h.t);
  const turnOf = (t: TestHome) => ({ home: t.home, programs: t.programs, sql: h.sql, clock: h.t.clock, hub: { bun: process.execPath, cli: CLI }, work: t.work });
  const main: SyncDeps = { home: h.t.home, sql: h.sql, clock: h.t.clock, machine: h.t.machine, programs: h.t.programs, runner: realRunner, turn: turnOf(h.t) };
  let zoneMade: string | null = null;
  const rig: Rig = {
    h, board, main,
    async person(name, discord, zone = false) {
      const { id } = await h.person(name, { discord });
      const v = vaultPath(h.t.home, id);
      mkdirSync(v, { recursive: true });
      sh(v, "init", "-q", "-b", "main");
      put(v, ".gitattributes", "* -text\n");
      put(v, ".gitignore", "/files/\n");
      put(v, ".imprnt/settings.json", JSON.stringify(zone ? { sharedFolders: [ZONE] } : {}) + "\n");
      put(v, ".imprnt/index.md", "# Index\n\n- people/mara-lind\n");
      put(v, `wiki/people/${name.toLowerCase().replace(/\s+/g, "-")}.md`, `# ${name}\n`);
      sh(v, "add", "-A");
      sh(v, "commit", "-q", "-m", "Set up the vault");
      if (zone) {
        // The zone is one repository: its first copy is made, every other one is a clone of it, as the zone's install does.
        const z = join(v, ZONE);
        if (!zoneMade) {
          mkdirSync(z, { recursive: true });
          sh(z, "init", "-q", "-b", "main");
          put(z, "house/boiler.md", "# Boiler\n\nServiced in 2025.\n");
          sh(z, "add", "-A");
          sh(z, "commit", "-q", "-m", "Set up the zone");
          zoneMade = z;
        } else {
          sh(dirname(z), "clone", "-q", zoneMade, z);
          // The Hub names its own reference in each copy; a remote of the clone's own is none of the sync's.
          sh(z, "remote", "remove", "origin");
        }
      }
      return id;
    },
    async added(name) {
      const t = testHome({ machine: name, inside: h.t.root });
      t.clock = h.t.clock;
      writeJoined(t.home, { machine: name, main: "127.0.0.1", board: board.port });
      const key = keyOf(t.home);
      const at = h.t.clock.now();
      await h.sql`insert into machines (machine, name, kind, state, key_hash, asked_at, joined_at) values (${name}, ${name[0]!.toUpperCase() + name.slice(1)}, 'added', 'joined', ${keyHash(key)}, ${at}, ${at})`;
      cpSync(h.t.home.settings, t.home.settings);
      fakeLogin(engineHome(t.home, "claude-code", HOUSEHOLD_LOGIN), "claude-code");
      return { t, deps: { home: t.home, sql: h.sql, clock: h.t.clock, machine: name, programs: t.programs, runner: realRunner, turn: turnOf(t) } };
    },
    vault: (person) => vaultPath(h.t.home, person),
  };
  return rig;
}

/**
 * Puts a git in a machine's bin that writes each start's arguments to `log`, after the real folder it starts in when
 * `dirs`, and then runs the real git; `before` runs first, with that folder in `$here`.
 */
export function loggedGit(t: TestHome, log: string, before = "", dirs = false): void {
  const real = Bun.which("git")!;
  const file = join(t.bin, "git");
  writeFileSync(file + ".sh", `#!/bin/sh\nhere="$(pwd -P)"\nprintf '%s\\n' "${dirs ? "$here " : ""}$*" >> '${log}'\n${before}\nexec '${real}' "$@"\n`);
  chmodSync(file + ".sh", 0o755);
  Bun.spawnSync(["rm", "-f", file]);
  Bun.spawnSync(["ln", "-s", file + ".sh", file]);
}

/** Puts a git-annex in a machine's bin that records each start: its folder and its arguments. */
export function recordingAnnex(t: TestHome, log: string, code = 0): void {
  const file = join(t.bin, "git-annex"), inner = join(t.bin, "git-annex.inner");
  // The machine's own git-annex, the fake or the real one, runs after the record.
  if (!existsSync(inner)) renameSync(file, inner);
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  writeFileSync(file, `#!/bin/sh\nprintf '%s %s\\n' "$PWD" "$*" >> ${q(log)}\n${code ? `exit ${code}` : `exec ${q(inner)} "$@"`}\n`);
  chmodSync(file, 0o755);
}

/** Mara and any other people in the household, with their vaults fetched on the attic. */
export async function withAttic(names = ["Mara Lind"]) {
  const r = await syncRig();
  const ids: number[] = [];
  for (const [i, n] of names.entries()) ids.push(await r.person(n, String(111 * (i + 1))));
  const attic = await r.added("attic");
  await syncedCopies(attic.t.home, attic.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mara = ids[0]!;
  return { r, ids, attic, mara, mine: vaultPath(attic.t.home, mara) };
}

/** The same line of Mara's car note changed on the main machine and on the attic, between two runs. */
export async function clashed(base = "# Car\n\nPlate KA-123.\n", main = "# Car\n\nPlate KA-124.\n", attic = "# Car\n\nPlate KA-125.\n") {
  const r = await syncRig();
  const mara = await r.person("Mara Lind", "111");
  commit(r.vault(mara), "wiki/life/car.md", base);
  const added = await r.added("attic");
  await syncedCopies(added.t.home, added.t.programs, r.h.t.clock, r.h.sql).fetchAll("attic");
  const mine = vaultPath(added.t.home, mara);
  commit(r.vault(mara), "wiki/life/car.md", main);
  commit(mine, "wiki/life/car.md", attic);
  return { r, mara, attic: added, mine };
}

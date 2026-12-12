import { existsSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import { bunScript } from "./bun-run.ts";
import { versionProblem } from "./program-versions.ts";
import { pgProgram } from "./store/postgres.ts";

// What the Hub's install needs on a machine before it makes anything (IH01 IH24): Bun, PostgreSQL's programs, git,
// and git-annex. Core already runs this command (IH24). Each missing prerequisite is offered after a yes.

export const PROGRAMS = ["bun", "postgres", "git", "git-annex"] as const;
export type Program = (typeof PROGRAMS)[number];

/** Where a machine's programs are looked for: its PATH and the account's home folder, always given, never read from the environment here. */
export interface Machine { path: string; home: string }

/** Where Core's own install puts Core for the account. */
export const accountCore = (m: Machine) => join(m.home, ".local", "share", "imprnt", "imprnt.mjs");

const onPath = (m: Machine, name: string) => Bun.which(name, { PATH: m.path }) !== null;

/**
 * How imprnt Core is started on this machine: the program `imprnt` on its PATH leads to, else the copy Core's own
 * install keeps for the account, either run by Bun, the runtime the Hub's install brings, so a machine with Bun and no
 * Node runs Core too; null when it is neither. The install, its check and every engine's MCP list ask this one function.
 */
export function coreCommand(m: Machine, bun: string): string[] | null {
  // Bun runs the file, so it is found on the PATH whether or not it may run by itself.
  const found = m.path.split(delimiter).filter(Boolean).map((d) => join(d, "imprnt")).find((f) => existsSync(f));
  if (found) return bunScript(bun, realpathSync(found));
  return existsSync(accountCore(m)) ? bunScript(bun, accountCore(m)) : null;
}

export async function missingPrograms(m: Machine, signal?: AbortSignal): Promise<Program[]> {
  const has: Record<Program, () => boolean> = {
    // The Hub's program starts with `#!/usr/bin/env bun`, so Bun has to be on the PATH, not only running this install.
    bun: () => onPath(m, "bun"),
    postgres: () => { try { (["initdb", "postgres", "pg_ctl"] as const).forEach(pgProgram); return true; } catch { return false; } },
    git: () => onPath(m, "git"),
    "git-annex": () => onPath(m, "git-annex"),
  };
  const missing = PROGRAMS.filter((p) => !has[p]());
  if (!missing.includes("git") && await versionProblem(m, "git", signal)) missing.push("git");
  return missing;
}

/** The name a person installs each program by. */
export const PROGRAM_NAMES: Record<Program, string> = { bun: "Bun", postgres: "PostgreSQL 17", git: "git", "git-annex": "git-annex" };

/**
 * The commands that install each prerequisite, by platform: Homebrew on macOS, apt on Debian.
 */
export const INSTALL_COMMANDS: Partial<Record<NodeJS.Platform, Record<Program, string[][]>>> = {
  // Homebrew's postgresql@17 makes a cluster in Homebrew's own folder in its post-install steps; `--skip-post-install`
  // ("Install but skip any post-install steps", brew(1), install options) leaves them out, so only the Hub's own
  // cluster in its home exists.
  darwin: {
    bun: [["brew", "install", "oven-sh/bun/bun"]],
    postgres: [["brew", "install", "--skip-post-install", "postgresql@17"]],
    git: [["brew", "install", "git"]],
    "git-annex": [["brew", "install", "git-annex"]],
  },
  // postgresql-common makes a cluster named main with every new server package unless createcluster.conf says
  // create_main_cluster = false (pg_createcluster(1), "createcluster.conf"), so that line is set before the server
  // comes: the Hub's own cluster in its home is the only one.
  linux: {
    bun: [["bash", "-c", "curl -fsSL https://bun.sh/install | bash"]],
    postgres: [
      ["sudo", "apt-get", "install", "--yes", "postgresql-common"],
      ["sudo", "sed", "-i", "-E", "s/^#?[[:space:]]*create_main_cluster[[:space:]]*=.*/create_main_cluster = false/", "/etc/postgresql-common/createcluster.conf"],
      ["sudo", "apt-get", "install", "--yes", "postgresql-17"],
    ],
    git: [["sudo", "apt-get", "install", "--yes", "git"]],
    "git-annex": [["sudo", "apt-get", "install", "--yes", "git-annex"]],
  },
};

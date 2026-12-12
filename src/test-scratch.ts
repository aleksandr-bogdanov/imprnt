// Test-only: a scratch folder with a fake HOME, so no test can reach the real home, its git config or its vault.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restorePermissions } from "./test-permissions.ts";
import { CoreError } from "./errors.ts";

// An engine's own home, such as CODEX_HOME, would lead a test out of the fake HOME, so it is cleared too.
const KEYS = ["HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "CODEX_HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"] as const;

export interface Scratch { root: string; home: string; done: () => void }

/** A real temp folder (links resolved) with HOME pointed inside it and git's global and system config switched off. */
export function scratch(): Scratch {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const root = realpathSync(mkdtempSync(join(tmpdir(), "imprnt-test-")));
  const home = join(root, "home");
  mkdirSync(home);
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.CODEX_HOME;
  process.env.USERPROFILE = home;
  process.env.APPDATA = join(home, "AppData", "Roaming");
  process.env.LOCALAPPDATA = join(home, "AppData", "Local");
  process.env.TEMP = process.env.TMP = join(root, "temp");
  for (const dir of [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.TEMP]) mkdirSync(dir, { recursive: true });
  process.env.GIT_CONFIG_GLOBAL = join(home, ".gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  return {
    root,
    home,
    done: () => {
      for (const k of KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      restorePermissions(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Runs git in a folder with the test's environment and returns its output. */
export function gitOut(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The CoreError a call refuses with; any other outcome fails the test. */
export function refusal(fn: () => unknown): CoreError {
  try { fn(); } catch (e) { if (e instanceof CoreError) return e; throw e; }
  throw new Error("expected a refusal");
}

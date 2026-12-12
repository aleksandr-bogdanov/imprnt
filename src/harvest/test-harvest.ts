// Test-only: a scratch vault with a scripted harvester, whose saves are plain calls, and short ways to read the result.
import { afterEach, beforeEach } from "bun:test";
import type { SaveRequest } from "../save/save.ts";
import { NOW, testVault, type TestVault } from "../save/test-vault.ts";
import { gitOut } from "../test-scratch.ts";
import { harvestSave } from "./calls.ts";
import { finish, type FinishAnswer } from "./finish.ts";
import { start, type StartAnswer, type StartRequest } from "./start.ts";

export type Started = Extract<StartAnswer, { status: "started" }>;
export type Kit = ReturnType<typeof kit>;

/** A fresh scratch vault for each test, and the harvest helpers on it. */
export function useHarvest(): Kit {
  const k = {} as Kit;
  beforeEach(() => { Object.assign(k, kit(testVault())); });
  afterEach(() => k.t.s.done());
  return k;
}

function kit(t: TestVault) {
  const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
  return {
    t,
    begin: (req: StartRequest = {}): Started => {
      const a = start(t.vault, { now: NOW, ...req });
      if (a.status !== "started") throw new Error(`expected started, got ${JSON.stringify(a)}`);
      return a;
    },
    /** A scripted harvester's save: a session that read the rules the start gave. */
    put: (h: Started, req: Omit<SaveRequest, "rulesRead" | "now"> & { said?: string }) => harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, ...req }),
    done: (h: Started, unsaved: string[] = [], minutes = 5): FinishAnswer => finish(h.harvest, { now: later(minutes), unsaved }),
    ok: (a: FinishAnswer) => { if (a.status !== "saved") throw new Error(`expected saved, got ${JSON.stringify(a)}`); return a; },
    bad: (a: FinishAnswer) => { if (a.status !== "failed") throw new Error(`expected failed, got ${JSON.stringify(a)}`); return a; },
    branches: () => gitOut(t.vault, "branch", "--list", "imprnt-harvest/*").trim(),
    worktrees: () => gitOut(t.vault, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length,
    /** What the vault holds: its commits and every tracked and untracked file, to tell it is exactly as it was. */
    state: () => [t.head(), t.status(), gitOut(t.vault, "ls-files", "-s")].join("\n"),
  };
}

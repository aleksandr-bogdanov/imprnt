// Test-only: a scratch vault, notes written straight into it as a person or a program would, and a scripted model
// whose judgements and the person's answers are plain arguments.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { NOW, testVault, type TestVault } from "../save/test-vault.ts";
import { gitOut } from "../test-scratch.ts";
import { answerRun, endRun, startRun, type Answer, type EndAnswer, type Failed, type RunState } from "./run.ts";
import type { Judgement } from "./types.ts";

type Kit = ReturnType<typeof kit>;

/** A fresh scratch vault with a fake HOME for each test, and the run helpers on it. */
export function useMaintenance(): Kit {
  const k = {} as Kit;
  beforeEach(() => { Object.assign(k, kit(testVault())); });
  afterEach(() => k.t.s.done());
  return k;
}

/** A summary over the longest one the settings allow. */
export const LONG = "The boiler, its service, its parts and its bills. ".repeat(7).trim();

export const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

function kit(t: TestVault) {
  const running = (a: RunState | Failed): RunState => {
    if (a.status !== "running") throw new Error(`expected running, got ${JSON.stringify(a, null, 1)}`);
    return a;
  };
  return {
    t,
    /** Writes a file into the vault as a person or a program would, around core's tools. */
    put: (path: string, text: string | Uint8Array) => {
      mkdirSync(dirname(join(t.vault, path)), { recursive: true });
      writeFileSync(join(t.vault, path), text);
    },
    start: (now: Date = NOW) => startRun(t.vault, { now }),
    judge: (s: RunState, judgements: Judgement[], minutes = 1) => running(answerRun(s.run, { judgements, now: later(minutes) })),
    answer: (s: RunState, answers: Answer[], minutes = 2) => running(answerRun(s.run, { answers, now: later(minutes) })),
    end: (s: RunState, minutes = 3, extra: { modelRefused?: string } = {}): EndAnswer => endRun(s.run, { now: later(minutes), ...extra }),
    done: (a: EndAnswer) => { if (a.status !== "done") throw new Error(`expected done, got ${JSON.stringify(a, null, 1)}`); return a; },
    /** The candidate of a kind about a note or item, by the start of its ID. */
    cand: (s: RunState, id: string) => {
      const c = s.candidates.find((x) => x.id === id);
      if (!c) throw new Error(`no candidate ${id}; there are ${s.candidates.map((x) => x.id).join(", ")}`);
      return c;
    },
    proposal: (s: RunState, kind: string) => {
      const p = s.proposals.find((x) => x.id.endsWith(`-${kind}`));
      if (!p) throw new Error(`no ${kind} proposal; there are ${JSON.stringify(s.proposals.map((x) => x.id))}, refused ${JSON.stringify(s.refused)}`);
      return p;
    },
    branches: () => gitOut(t.vault, "branch", "--list", "imprnt-maintenance/*").trim(),
  };
}

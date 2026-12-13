// Test-only: an installed Hub home with a faked services seam that records every call and answers from what a test
// sets: which parts run, which stop right after their start, and which other programs with the Hub's name there are.
import type { SQL } from "bun";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { machineLogin } from "../home.ts";
import { fileLog } from "../log.ts";
import { PARTS, type Part, type Program, type Services } from "../services.ts";
import { connect } from "../store/postgres.ts";
import { history, warnings } from "../store/store.ts";
import { onDone, testHome, type TestHome } from "../test-home.ts";
import { said } from "../text/said.ts";
import type { ChatApp, Platform } from "../chat/app.ts";
import { keepCards } from "../chat/cards.ts";
import { chatPass, superPass, type ChatRepairDeps, type ChatState, type RepairRuntimeDeps, type SuperState } from "./runtime.ts";

/** The services seam as a test sets it: nothing here starts or stops a real program. */
export class FakeParts implements Services {
  readonly starts = true;
  up = new Set<Part>(PARTS);
  /** Parts that stop right after each start, with the error each one writes to its log. */
  failing = new Map<Part, string>();
  others: Program[] = [];
  calls: string[] = [];
  constructor(private logs: string) {}
  async start(p: Part) {
    this.calls.push(`start ${p}`);
    const err = this.failing.get(p);
    if (err !== undefined) {
      if (err) { mkdirSync(this.logs, { recursive: true }); writeFileSync(join(this.logs, `${p}.log`), `starting\n${err}\n`); }
      return "started" as const;
    }
    this.up.add(p);
    return "started" as const;
  }
  async stop(p: Part) { this.calls.push(`stop ${p}`); this.up.delete(p); }
  async running(p: Part) { return this.up.has(p); }
  async startUpdate() { this.calls.push("update"); }
  async programs() { return this.others.map((o) => ({ ...o })); }
  async stopProgram(label: string) { this.calls.push(`stop ${label}`); for (const o of this.others) if (o.label === label) o.running = false; }
  async removeProgram(label: string) { this.calls.push(`remove ${label}`); this.others = this.others.filter((o) => o.label !== label); }
}

export interface RepairRig {
  t: TestHome;
  sql: SQL;
  parts: FakeParts;
  deps: RepairRuntimeDeps;
  /** The supervisor's state; its `since` is the chats' too. */
  state: SuperState;
  /** The chats' repairs, when a test gives the chats' adapters. */
  chat: ChatRepairDeps | null;
  /** The platforms the chats' repairs reconnected, in order. */
  reconnected: Platform[];
  /** One pass of each host, as each runs every minute, its background work waited for. */
  pass(): Promise<{ checked: boolean }>;
  /** Moves the Hub's clock by whole minutes. */
  minutes(n: number): void;
  history(): Promise<string[]>;
  warnings(): Promise<{ kind: string; text: string; facts: string[] }[]>;
}

export async function repairRig(opts: { start?: string; listen?: string } = {}): Promise<RepairRig> {
  const t = testHome(opts);
  const r = await t.installed();
  if (r.code !== 0) throw new Error(r.said.join("\n"));
  const sql = connect(t.home, machineLogin(t.machine), undefined, 2);
  onDone(() => sql.close({ timeout: 0 }));
  return rigOf(t, sql);
}

export type RigMore = Partial<RepairRuntimeDeps> & { apps?: Partial<Record<Platform, ChatApp>>; reconnect?: (p: Platform) => void };

/** The same over a home a test made already, such as one with chats or vault copies: `more` adds to its deps. */
export function rigOf(t: TestHome, sql: SQL, more: RigMore = {}): RepairRig {
  const parts = new FakeParts(t.home.logs);
  const log = fileLog(t.home, t.clock);
  const { apps, reconnect, ...rest } = more;
  const deps: RepairRuntimeDeps = { home: t.home, db: async () => sql, clock: t.clock, machine: t.machine, log, services: parts, tailscale: t.tailscale, programs: t.programs, ...rest };
  const state: SuperState = { since: t.clock.now(), checkedAt: null, dbTries: [], slow: null };
  const reconnected: Platform[] = [];
  const chat: ChatRepairDeps | null = apps || reconnect ? {
    home: t.home, sql, clock: t.clock, machine: t.machine, log, services: parts, programs: t.programs,
    reconnect: (p) => { reconnected.push(p); reconnect?.(p); },
    keepCards: (id) => keepCards({ sql, clock: t.clock, log, settingsFile: t.home.settings, machine: t.machine, apps: apps ?? {} }, id),
  } : null;
  const chatState: ChatState = { since: state.since, checkedAt: null, slow: null };
  return {
    t, sql, parts, deps, state, chat, reconnected,
    async pass() {
      const r = await superPass(deps, state);
      await state.slow?.done;
      if (chat) {
        chatState.since = state.since;
        await chatPass(chat, chatState);
        await chatState.slow?.done;
      }
      return r;
    },
    minutes: (n) => t.clock.advance(n * 60_000),
    history: async () => (await history(sql)).filter((h) => h.level !== "debug").map((h) => said(h.what)),
    warnings: async () => (await warnings(sql)).map((w) => ({ kind: w.kind, text: said(w.what), facts: w.facts.map((f) => said(f)) })),
  };
}

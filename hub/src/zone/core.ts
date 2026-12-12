import type { SQL } from "bun";
import { join } from "node:path";
import { asJob } from "../chat/jobs.ts";
import type { Clock } from "../clock.ts";
import { linkFree, personFolder, type Home } from "../home.ts";
import { coreCommand, type Machine } from "../prerequisites.ts";
import { runProgram } from "../runner.ts";
import { referenceOf, sharedFolder, vaultPath } from "../sync/copies.ts";
import { openRepo } from "../sync/git.ts";
import { line, type Line } from "../text/catalog.ts";

// Core as the shared zone's Hub code runs it (SZ14 SZ17 SZ20): on one person's vault, as their vault's setup ran, their
// folder its home and git, Bun and Node its only programs, with git's settings the Hub's own protected ones, so no
// hook, filter or setting a repository holds runs (H11b). Both repositories Core may write, the vault and its copy of
// the zone, are checked through the Hub's one way into a repository before it starts: for a run of its CLI, and for
// its MCP server, which saves shared notes in a turn.

export interface CoreDeps { home: Home; programs: Machine; bun: string; clock: Clock }
export interface CoreOut { code: number; out: string; err: string }

/** How long one piece of zone work may take on the Hub's clock, its lookups included, before it is ended. */
export const CORE_MS = 120_000;

/**
 * The environment Core runs in on a person's vault, once both of its repositories are ones the Hub goes into: their
 * folder its home, Bun, Node and git its programs, git's settings the Hub's protected ones. The reason when either is
 * not one the Hub goes into; with `zoneClosed`, a copy of the zone that is not is closed to Core's writes instead, as a
 * zone without its rules is (SZ21), so a turn still reads it and says it may be out of date (SY20).
 */
export async function coreEnv(d: Pick<CoreDeps, "home" | "programs">, person: number, signal?: AbortSignal, zoneClosed = false): Promise<Record<string, string> | { refused: Line }> {
  const vault = vaultPath(d.home, person);
  const folder = sharedFolder(d.home, vault);
  const repos = [{ dir: vault, remote: referenceOf(d.home, "vault", person), zone: false }, ...(folder ? [{ dir: join(vault, folder), remote: referenceOf(d.home, "zone", person), zone: true }] : [])];
  let git: Record<string, string> = {};
  let closed = false;
  for (const r of repos) {
    const opened = await openRepo({ home: d.home, programs: d.programs, dir: r.dir, remote: r.remote, signal });
    if ("refused" in opened) {
      if (zoneClosed && r.zone) { closed = true; continue; }
      return { refused: line(opened.refused) };
    }
    git = protectedGit(opened.env);
  }
  // Its programs only from the home's own folder of them, never one behind a link (X42).
  const bin = join(d.home.people, ".bin");
  if (linkFree(d.home.root, bin) === "refused") return { refused: line("turnNoCore") };
  return { PATH: bin, HOME: personFolder(d.home, person), LANG: "C.UTF-8", ...git, ...(closed ? { [ZONE_CLOSED]: "1" } : {}) };
}

/** What tells Core that the vault's copy of the zone is closed to its writes (SZ21). */
const ZONE_CLOSED = "IMPRNT_ZONE_CLOSED";

/**
 * Runs Core on a person's vault to its end or `signal`; code 2 with the reason when either repository is one the Hub
 * does not go into, Core is not there, or it did not finish. With `zoneClosed`, a copy of the zone the Hub does not go
 * into is closed to Core's writes instead, as in a turn (SZ21).
 */
export async function runCore(d: CoreDeps, person: number, args: string[], signal?: AbortSignal, zoneClosed = false): Promise<CoreOut> {
  const core = coreCommand(d.programs, d.bun);
  if (!core) return { code: 2, out: "", err: line("turnNoCore") };
  const env = await coreEnv(d, person, signal, zoneClosed);
  if ("refused" in env) return { code: 2, out: "", err: env.refused };
  const r = await runProgram([...core, ...args], { env, cwd: personFolder(d.home, person), clock: d.clock, withinMs: CORE_MS, signal });
  return r ?? { code: 2, out: "", err: line("zoneReasonFailed") };
}

/**
 * The Hub's git settings for Core's commands, from the environment the Hub's own commands run in: all but the Hub as
 * the author, since Core's commits carry the vault's person.
 */
function protectedGit(env: Record<string, string>): Record<string, string> {
  const keep = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("GIT_") && !k.startsWith("GIT_CONFIG_KEY_") && !k.startsWith("GIT_CONFIG_VALUE_")));
  const pairs: [string, string][] = [];
  for (let i = 0; i < Number(env.GIT_CONFIG_COUNT ?? 0); i++) {
    const key = env[`GIT_CONFIG_KEY_${i}`]!;
    if (!/^user\./.test(key)) pairs.push([key, env[`GIT_CONFIG_VALUE_${i}`]!]);
  }
  keep.GIT_CONFIG_COUNT = String(pairs.length);
  pairs.forEach(([k, v], i) => { keep[`GIT_CONFIG_KEY_${i}`] = k; keep[`GIT_CONFIG_VALUE_${i}`] = v; });
  return keep;
}

/**
 * Runs zone work for a chat as a job of the chat (CH17): admitted through the job seam, stopped with it, ended at one
 * deadline on the Hub's clock, its lookups and its Core runs given the one signal, and every process group ended and
 * waited for before the job ends. Null, with nothing run, when the chat admits no job.
 */
export async function zoneJob<T>(d: { sql: SQL; clock: Clock; machine?: string }, chat: number, label: string, work: (signal: AbortSignal) => Promise<T>): Promise<{ done: T } | null> {
  const machine = d.machine ?? (await d.sql`select machine from machines where kind = 'main'` as { machine: string }[])[0]?.machine ?? "";
  const stop = new AbortController();
  const late = d.clock.every(CORE_MS, () => stop.abort());
  try {
    const r = await asJob(d.sql, { chat, kind: "zone", label, machine, at: d.clock.now() }, stop, () => work(stop.signal), () => d.clock.now());
    return r && "done" in r ? { done: r.done as T } : null;
  } finally { late(); }
}

import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import { asJob } from "../chat/jobs.ts";
import { line } from "../text/catalog.ts";

/** Core and Hub share a release number (IH24 IH36). Only the latest stable channel is offered. */
export interface Registry { latest(signal: AbortSignal): Promise<string | null> }
export const releaseVersion = (v: unknown): v is string => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v);
/**
 * A version a household may run: a release, or a pre-release such as 1.2.0-beta.4 from the beta tag. Core and the Hub
 * number their pre-releases apart, so an update offers and installs only releases.
 */
export const installableVersion = (v: unknown): v is string => typeof v === "string" && /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/.test(v);
export function newer(a: string, b: string): boolean {
  if (!releaseVersion(a) || !releaseVersion(b)) return false;
  const left = a.split(".").map(Number), right = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i]! > right[i]!;
  return false;
}
export class FakeRegistry implements Registry {
  calls = 0;
  constructor(public version: string | null = null) {}
  async latest(): Promise<string | null> { this.calls++; return this.version; }
}
export function registry(): Registry {
  if (process.env.IMPRNT_HUB_FAKES === "1") return new FakeRegistry();
  return { async latest(signal) {
    const r = await fetch("https://registry.npmjs.org/imprnt-hub/latest", { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    if (!r.ok) return null;
    const body = await r.json() as { version?: unknown };
    return releaseVersion(body.version) ? body.version : null;
  } };
}

/** The last successful daily check; a failed check never replaces the last known release. */
export async function availableRelease(sql: SQL): Promise<string | null> {
  return (await sql`select version from hub_release where singleton`)[0]?.version ?? null;
}

export async function checkRelease(d: { sql: SQL; clock: Clock; machine: string; registry: Registry; stop: AbortController }): Promise<void> {
  const now = d.clock.now();
  const [last] = await d.sql`select checked_at from hub_release where singleton`;
  if (last && now.getTime() - new Date(last.checked_at).getTime() < 86_400_000) return;
  await asJob(d.sql, { chat: null, kind: "release-check", label: line("jobReleaseCheck"), machine: d.machine, at: now }, d.stop, async () => {
    // Persist the attempt too: an unreachable registry is tried tomorrow, never on every runtime tick.
    const claimed = await d.sql`insert into hub_release (singleton, checked_at) values (true, ${now})
      on conflict (singleton) do update set checked_at = excluded.checked_at
      where hub_release.checked_at <= ${new Date(now.getTime() - 86_400_000)} returning singleton`;
    if (!claimed.length || d.stop.signal.aborted) return;
    const version = await d.registry.latest(d.stop.signal);
    if (releaseVersion(version)) await d.sql`update hub_release set version = ${version} where singleton`;
  }, () => d.clock.now());
}

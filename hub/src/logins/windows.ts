import type { SQL } from "bun";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { engineHome, type Window } from "../engines/driver.ts";
import type { Home } from "../home.ts";
import { readSettings } from "../settings/settings.ts";
import type { ChatRow } from "../chat/posts.ts";
import { ENGINE_JOBS } from "../chat/jobs.ts";
import { effectiveSetup, saveWindow } from "./state.ts";

// The ChatGPT plan's windows (LG27), read every hour, between replies, on a machine that runs a Codex chat on
// the plan, from what Codex itself wrote in the login's own engine home: no call, no turn. Codex keeps each session as
// a rollout file, `sessions/<year>/<month>/<day>/rollout-<time>-<thread>.jsonl` (codex-rs/rollout, recorder.rs), one
// JSON line per item, `{ timestamp, type, payload }` (codex-rs/history, RolloutLine and rollout_payload.rs), and keeps
// every `token_count` event in it (codex-rs/rollout/src/policy.rs, persisted_event_msg), whose `rate_limits` hold the
// plan's windows: `primary` and `secondary`, each `{ used_percent, window_minutes, resets_at }` in Unix seconds
// (codex-rs/protocol/src/protocol.rs, RateLimitSnapshot and RateLimitWindow; rust-v0.163.0).

/** A window by its length: five hours, or a week. Any other length is no window the Board shows. */
const BY_MINUTES: Record<number, string> = { 300: "five_hour", 10080: "seven_day" };

/** The newest rollout file in an engine home, or null; a compressed one is passed over. */
function newestRollout(home: string): string | null {
  let best: { path: string; at: number } | null = null;
  const walk = (dir: string, depth: number) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const e = lstatSync(p);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory() && depth > 0) walk(p, depth - 1);
      else if (e.isFile() && name.startsWith("rollout-") && name.endsWith(".jsonl") && (!best || e.mtimeMs > best.at)) best = { path: p, at: e.mtimeMs };
    }
  };
  walk(join(home, "sessions"), 3);
  return best === null ? null : (best as { path: string }).path;
}

/**
 * The windows of the last `token_count` with rate limits in the newest rollout of a Codex home, as of the time its line
 * says; none when it has none. A snapshot with a weekly window and no 5-hour one says the plan has no 5-hour limit.
 */
export function codexWindows(home: string): Window[] {
  const file = newestRollout(home);
  if (!file) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let row: { timestamp?: unknown; type?: unknown; payload?: { type?: unknown; rate_limits?: Record<string, unknown> } };
    try { row = JSON.parse(lines[i]!); } catch { continue; }
    const limits = row.type === "event_msg" && row.payload?.type === "token_count" ? row.payload.rate_limits : undefined;
    if (!limits) continue;
    const at = typeof row.timestamp === "string" && !Number.isNaN(Date.parse(row.timestamp)) ? new Date(row.timestamp) : undefined;
    const out: Window[] = [];
    for (const w of [limits.primary, limits.secondary] as ({ used_percent?: unknown; window_minutes?: unknown; resets_at?: unknown } | null | undefined)[]) {
      const name = typeof w?.window_minutes === "number" ? BY_MINUTES[w.window_minutes] : undefined;
      if (!name || typeof w?.used_percent !== "number") continue;
      out.push({ name, used: w.used_percent, resets: typeof w.resets_at === "number" ? new Date(w.resets_at * 1000) : null, rejected: false, ...(at ? { at } : {}) });
    }
    if (out.some((w) => w.name === "seven_day") && !out.some((w) => w.name === "five_hour")) out.push({ name: "five_hour", used: null, resets: null, rejected: false, absent: true, ...(at ? { at } : {}) });
    return out;
  }
  return [];
}

export interface ReadingDeps { sql: SQL; clock: Clock; machine: string; home: Home }

/**
 * How often the windows are read. Codex keeps them in its own files, while Claude reports its with each reply, so this
 * timer is how the Hub learns them and no choice of a household's.
 */
const EVERY_MS = 60 * 60_000;

/** When each login was last read in this process, by login. */
const LAST = new Map<string, number>();

/**
 * Reads the ChatGPT plan windows of each login a Codex chat on this machine runs on now, once an hour, and
 * only while no job here runs Codex on that login, a turn, a harvest or a handover, by the engine and login it really
 * runs on, a move's to its fallback too: between replies (LG27).
 */
export async function chatgptReading(d: ReadingDeps): Promise<void> {
  const read = readSettings(d.home.settings);
  if (!read.agents.presets.some((p) => p.engine === "codex" && p.pays === "plan")) return;
  const now = d.clock.now().getTime();
  const chats = await d.sql`select * from chats where machine = ${d.machine} and state = 'open' and gone_at is null` as ChatRow[];
  const logins = new Set<string>();
  for (const c of chats) {
    const s = effectiveSetup(read.agents, c);
    if (s?.preset.engine === "codex" && s.preset.pays === "plan") logins.add(s.login!);
  }
  for (const login of logins) {
    const last = LAST.get(`${d.home.root}/${d.machine}/${login}`);
    if (last !== undefined && now - last < EVERY_MS) continue;
    if ((await d.sql`select 1 from jobs where machine = ${d.machine} and engine = 'codex' and login = ${login} and kind in ${d.sql(ENGINE_JOBS)} and stopped_at is null limit 1`).length) continue;
    LAST.set(`${d.home.root}/${d.machine}/${login}`, now);
    for (const w of codexWindows(engineHome(d.home, "codex", login))) await saveWindow(d.sql, "codex", login, w, d.clock.now());
  }
}

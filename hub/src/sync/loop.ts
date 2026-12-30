import type { SQL } from "bun";
import { joinedTo } from "../machines/joined.ts";
import type { Log } from "../log.ts";
import { readSettings } from "../settings/settings.ts";
import { settleWarnings } from "../store/store.ts";
import { copyName, machineShown } from "./copies.ts";
import { said, syncRun, type RunResult, type SyncDeps } from "./run.ts";
import type { Told } from "./requests.ts";

// When a machine syncs (SY10 SY22 SY23, decision 3): every second it reads the store for requests made for it, which a
// turn's end, a nudge, Sync now and the Sync tool each write; the main machine turns each run that sent changes into a
// nudge for every other machine; and once Extra sync every has passed since its last full run, it runs over every copy.
// While the Vault sync permission is off no run happens and the Board says so (SY19).

export function startSync(d: SyncDeps & { log?: Log }): { idle(): Promise<void>; stop(): Promise<void> } {
  let running: Promise<void> | null = null;
  let stopped = false;
  const state: { lastFull: number | null; off?: boolean } = { lastFull: null };
  const stopTick = d.clock.every(1000, () => {
    if (running || stopped) return;
    running = syncTick(d, state).catch((e) => { d.log?.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }).finally(() => { running = null; });
  });
  return {
    idle: async () => { await running; },
    async stop() { stopped = true; stopTick(); await running; },
  };
}

/** One tick of a machine's sync: the nudges on the main machine, then the requests made for it and the timer. */
export async function syncTick(d: SyncDeps, state: { lastFull: number | null; off?: boolean; started?: boolean }): Promise<void> {
  const now = d.clock.now();
  if (!joinedTo(d.home)) await nudge(d.sql);
  const s = readSettings(d.home.settings).settings;
  const off = s.vaultSync === "off";
  if (state.off !== off) {
    const machine = await machineShown(d.sql, d.machine);
    await settleWarnings(d.sql, d.machine, ["sync-off"], off ? [{ kind: "sync-off", subject: "", what: { key: "syncOffWhat", slots: { machine } }, todo: { key: "syncOffTodo" }, facts: [] }] : [], now);
    state.off = off;
  }
  // On startup this machine also owns the requests its previous process never answered (SY23).
  const claimed = await d.sql`update sync_requests set started_at = ${now}
    where machine = ${d.machine} and done_at is null and (started_at is null or ${!state.started})
    returning id, copy` as { id: number; copy: string | null }[];
  state.started = true;
  if (off) {
    for (const q of claimed) await d.sql`update sync_requests set done_at = ${now}, result = ${{ off: true, sent: 0, taken: 0, failed: [], unsynced: null } satisfies Told} where id = ${q.id}`;
    return;
  }
  const due = state.lastFull === null || now.getTime() - state.lastFull >= s.syncInterval * 60_000;
  if (!claimed.length && !due) return;
  const all = due || claimed.some((q) => q.copy === null);
  const asked = claimed.map((q) => q.copy!);
  let r: RunResult;
  try {
    r = await syncRun(d, all ? undefined : (c) => asked.some((a) => covers(a, c.id)));
  } catch (e) {
    // A run that broke still answers every request it took, so nothing waits on it for ever (SY23).
    for (const q of claimed) await d.sql`update sync_requests set done_at = ${d.clock.now()}, result = ${{ broke: true, sent: 0, taken: 0, failed: [], unsynced: null } satisfies Told} where id = ${q.id}`;
    throw e;
  }
  if (all) state.lastFull = now.getTime();
  for (const q of claimed) await d.sql`update sync_requests set done_at = ${d.clock.now()}, result = ${await told(d.sql, r, q.copy)} where id = ${q.id}`;
}

/** Whether a request for `asked` (a copy, `zone` for every zone copy, null for all) covers the copy `id`. */
const covers = (asked: string | null, id: string) => asked === null || asked === id || (asked === "zone" && id.startsWith("zone:"));

async function told(sql: SQL, r: RunResult, asked: string | null): Promise<Told> {
  const mine = r.copies.filter((c) => covers(asked, c.copy));
  const failed: string[] = [];
  for (const c of mine.filter((c) => c.state === "failed")) failed.push(said(await copyName(sql, c.copy)));
  return { sent: mine.reduce((n, c) => n + c.sent, 0), taken: mine.reduce((n, c) => n + c.taken, 0), failed, unsynced: mine.filter((c) => c.unsent !== undefined && c.unsent !== false).length };
}

/**
 * The main machine's nudges: each run that sent changes asks every other machine the Hub expects to take them now
 * (SY22), marked nudged in the transaction that writes its requests.
 */
async function nudge(sql: SQL): Promise<void> {
  await sql.begin(async (tx) => {
    const sent = await tx`update sync_sent set nudged = true where not nudged returning machine, copy` as { machine: string; copy: string }[];
    for (const s of sent) {
      const copy = s.copy.startsWith("zone:") ? "zone" : s.copy;
      await tx`insert into sync_requests (machine, copy) select machine, ${copy} from machines where state = 'joined' and machine <> ${s.machine}`;
    }
  });
}

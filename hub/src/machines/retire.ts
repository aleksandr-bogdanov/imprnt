import type { SQL } from "bun";
import { closeMachine, jobsOn } from "../chat/jobs.ts";
import type { Clock } from "../clock.ts";
import { ADMIN_LOGIN, DATABASE_NAME, type Home } from "../home.ts";
import { quiet } from "../install.ts";
import { connect } from "../store/postgres.ts";
import type { Said } from "../store/store.ts";
import { line, type Line } from "../text/catalog.ts";
import { forgetPassword, setAccess } from "./join.ts";
import type { MachineRow } from "./machines.ts";
import type { VaultCopies } from "./vault-copies.ts";
import { goneWarning, heldOn } from "../secrets/retire.ts";
import { dropOutbox } from "../secrets/store.ts";
import { listed } from "../chat/posts.ts";

// Retiring an added machine (IH30 IH31 IH33): Retire machine waits until its vault copies have synced; Retire as lost
// is offered once it has not been seen for Gone after, or a person said it is gone, and loses what it had not synced.
// Either way the Hub stops expecting it: its login, its access line and its key go, no warning names it, and its mark
// in the store has its chats archived with their history (CT23). The main machine is never retired (IH32).

const DAY_MS = 86_400_000;

/**
 * How long Retire machine waits in all, for the machine's jobs to stop and then for its fresh count of what it has not
 * synced: under the 10 seconds a Board request may stay idle (Bun.serve's idleTimeout), so the press is always answered.
 */
const WAIT_MS = 9_000;

/** Resolves at the clock's next second. */
const nextSecond = (clock: Clock) => new Promise<void>((resolve) => { const stop = clock.every(1000, () => { stop(); resolve(); }); });

/** When a machine was last seen: its chats' last beat, or its joining when it never beat. */
export async function lastSeen(sql: SQL, row: MachineRow): Promise<Date> {
  const r = (await sql`select at from in_touch where machine = ${row.machine}` as { at: Date }[])[0];
  return new Date(r?.at ?? row.joined_at ?? row.asked_at);
}

/** Whether an added machine's card offers Retire as lost: a person said it is gone, or it was not seen for Gone after days. */
export function goneOffered(row: MachineRow, seen: Date, now: Date, goneAfterDays: number): boolean {
  return row.kind === "added" && row.state === "joined" && (row.gone_said || now.getTime() - seen.getTime() >= goneAfterDays * DAY_MS);
}

export async function sayGone(sql: SQL, machine: string): Promise<Line | null> {
  const done = await sql`update machines set gone_said = true where machine = ${machine} and kind = 'added' and state = 'joined' returning name` as { name: string }[];
  return done[0] ? line("goneSaid", { machine: done[0].name }) : null;
}

export type Retired = { ok: true; line: Line } | { ok: false; line: Line };

/**
 * Retires a joined added machine; null when there is none of that name to retire this way. `as` is "retired" for Retire
 * machine, refused while its vault copies have unsynced changes, and "gone" for Retire as lost, which needs its offer.
 */
export async function retire(d: RetireDeps, machine: string, as: "retired" | "gone", at: Date): Promise<Retired | null> {
  // One retire of a machine at a time, its refusal and reopening included, on the caller's own connection: a second
  // press waits, then reads the machine again, so it never reopens admission while another one counts (IH30).
  const lock = `machine-retire:${machine}`;
  await d.sql`select pg_advisory_lock(hashtext(${lock}))`;
  try { return await retireHeld(d, machine, as, at); } finally { await d.sql`select pg_advisory_unlock(hashtext(${lock}))`; }
}

type RetireDeps = { home: Home; sql: SQL; clock: Clock; vaultCopies: VaultCopies; goneAfterDays: number };

async function retireHeld(d: RetireDeps, machine: string, as: "retired" | "gone", at: Date): Promise<Retired | null> {
  const { sql } = d;
  const row = (await sql`select * from machines where machine = ${machine} and kind = 'added' and state = 'joined'` as MachineRow[])[0];
  if (!row) return null;
  if (as === "gone" && !goneOffered(row, await lastSeen(sql, row), at, d.goneAfterDays)) return null;
  if (as === "retired") {
    // The machine stops writing first: no job is admitted there and each running one is asked to stop, which its own
    // chats do at their next tick. Only then is what it has not synced counted, so nothing is written after the count.
    // Admission stays closed for that wait alone: a count not in by then is refused as unsynced, and admission reopens.
    const until = d.clock.now().getTime() + WAIT_MS;
    await closeMachine(sql, machine, true);
    while (d.clock.now().getTime() < until - 1000 && (await jobsOn(sql, machine)) > 0) await nextSecond(d.clock);
    const jobs = await jobsOn(sql, machine);
    const left = jobs > 0 ? 0 : await d.vaultCopies.unsynced(machine, Math.max(0, until - d.clock.now().getTime()));
    if (jobs > 0 || left > 0) {
      await closeMachine(sql, machine, false);
      const what = jobs > 0 ? line(jobs === 1 ? "leftJob" : "leftJobs", { count: jobs }) : line(left === 1 ? "leftCopy" : "leftCopies", { count: left });
      return { ok: false, line: line("retireRefused", { machine: row.name, left: what }) };
    }
  }
  // What it held, named before its rows go: what only a provider can end, and for a gone machine all of it (SE16 SE20).
  const held = await heldOn(sql, d.home, row.machine);
  if (row.login) {
    const admin = connect(d.home, ADMIN_LOGIN, DATABASE_NAME, 1);
    try {
      await quiet(admin);
      // Its sessions end first, so nothing of the machine keeps writing once it is retired.
      await admin`select pg_terminate_backend(pid) from pg_stat_activity where usename = ${row.login}`;
      await admin.unsafe(`drop owned by ${row.login}`);
      await admin.unsafe(`drop role if exists ${row.login}`);
      // Only its login goes, with the verifier the store kept of it; every other machine's stays (SR26).
      await admin`delete from login_verifiers where login = ${row.login}`;
      await setAccess(d.home, admin, row.login, row.address, false);
    } finally { await admin.close(); }
    forgetPassword(d.home, row.login);
  }
  await sql.begin(async (tx) => {
    await retiredRows(tx, row, as, at);
    // Retired as gone: one warning, kept until Seen, and one line in each person's General (SE20), after the sweep above.
    if (as === "gone") await goneWarning(tx, row, held, at);
  });
  dropOutbox(d.home, machine);
  if (as === "retired" && held.provider.length) {
    return { ok: true, line: line("retiredAndAfter", { retired: line("retired", { machine: row.name }), after: line("secretAfterRetire", { machine: row.name, secrets: listed(held.provider) }) }) };
  }
  return { ok: true, line: line("retired", { machine: row.name }) };
}

/**
 * The store's side of a retire, in the caller's transaction (IH31 CT23): the machine's row marked retired with the key
 * it answers to, the mark its chats are archived by, every warning naming it gone to the history, and what it was asked
 * to do ended. A restore of an older store applies it again, so a retired machine never comes back (`keyHash` is the
 * key it had when it was retired).
 */
export async function retiredRows(tx: SQL, row: { machine: string; name: string; login: string | null }, as: "retired" | "gone", at: Date, keyHash?: string | null): Promise<void> {
  const { machine } = row;
  await tx`update machines set state = 'retired', retired_at = ${at}, retired_as = ${as}, retired_key_hash = coalesce(${keyHash ?? null}, key_hash), key_hash = null, login = null where machine = ${machine}`;
  // The mark the chats archive its chats by, with their history (CT23); a machine that never beat gets its row now.
  await tx`insert into in_touch (machine, at, retired_gone_at) values (${machine}, ${at}, ${at})
           on conflict (machine) do update set retired_gone_at = excluded.retired_gone_at`;
  // No warning names it any more: its own, and any other whose words name it, by its own name or the Board's.
  const gone = await tx`delete from warnings where machine = ${machine}
                          or jsonb_path_exists(jsonb_build_array(what, todo, facts), '$.** ? (@ == $m || @.machine == $n)', jsonb_build_object('m', ${machine}::text, 'n', ${row.name}::text))
                        returning what` as { what: Said }[];
  for (const g of gone) await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "historyGone", slots: { what: g.what } }})`;
  await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "retired", slots: { machine: row.name } }})`;
  await tx`delete from machine_reports where machine = ${machine}`;
  await tx`delete from updates where machine = ${machine} and state in ('asked', 'running')`;
  // What it was asked to back up or restore ends unanswered: no one is left to make it (BK05 BK15).
  await tx`update backup_requests set done_at = ${at}, ok = false where machine = ${machine} and done_at is null`;
  await tx`update backup_restores set done_at = ${at}, said = ${{ text: line("backupRestoreRetired", { machine: row.name }) }} where machine = ${machine} and done_at is null`;
  // Its copies of files went with it, so they hold up no delete on the main machine (VN33).
  await tx`update files set copy_path = null where copy_path is not null and message in (select m.id from messages m join chats c on c.id = m.chat where c.machine = ${machine})`;
  // Every secret listed for it goes from the list, and the main machine's copy of its password with its file; the
  // machine ends its own values when it next asks (SE16).
  await tx`delete from secrets where holder = ${machine} or name = ${`passwords/${row.login}`}`;
}

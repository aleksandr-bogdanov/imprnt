import type { SQL } from "bun";
import { dayIn } from "./backup/copy.ts";

// Work the Hub runs once a day at a time of day in a zone, such as the 3:00 harvest (HV01) and the backup (BK05): each
// day it ran is a row in the store, so a Hub that was down when the time passed runs it at its first tick after
// (HV04 BK38), and a second machine or a second tick never runs it twice for the same day.

/** The offset of `zone` from UTC at an instant, in milliseconds. */
function offsetAt(t: number, zone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - t;
}

/** The instant a time of day, as HH:MM, falls on a date, as YYYY-MM-DD, in `zone`. */
export function timeOn(day: string, time: string, zone: string): Date {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const [y, mo, da] = day.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, mo - 1, da, h, m);
  let t = wall - offsetAt(wall, zone);
  t = wall - offsetAt(t, zone);
  return new Date(t);
}

/** The instant the daily time last passed, and its date, in `zone` (BK36 HV01). */
export function lastDailyTime(now: Date, time: string, zone: string): { day: string; at: Date } {
  let day = dayIn(now, zone);
  let at = timeOn(day, time, zone);
  if (at > now) { day = dayIn(new Date(at.getTime() - 86_400_000), zone); at = timeOn(day, time, zone); }
  return { day, at };
}

/** The instant the daily time next passes after `now`, in `zone`. */
export function nextDailyTime(now: Date, time: string, zone: string): Date {
  const last = lastDailyTime(now, time, zone).at;
  // A day and a half on always lands past the next time, whatever a clock change does to that day's length.
  return lastDailyTime(new Date(last.getTime() + 36 * 3_600_000), time, zone).at;
}

/**
 * Runs `run` once for the day whose daily time last passed, in the same transaction as the mark that it ran, when no
 * earlier call ran it for that day. The first call for a kind of work only marks the day: a Hub that never ran the
 * work missed nothing. Whether `run` ran.
 */
export async function onceADay(sql: SQL, work: string, now: Date, time: string, zone: string, run: (tx: SQL, day: string) => Promise<void>): Promise<boolean> {
  const { day } = lastDailyTime(now, time, zone);
  return await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`imprnt-daily:${work}`}))`;
    const before = (await tx`select 1 from daily_runs where work = ${work} limit 1`).length > 0;
    if (!(await tx`insert into daily_runs (work, day, at) values (${work}, ${day}, ${now}) on conflict do nothing returning day`).length) return false;
    if (!before) return false;
    await run(tx, day);
    return true;
  });
}

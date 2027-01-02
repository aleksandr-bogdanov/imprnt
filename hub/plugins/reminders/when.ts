import { dayIn, timeOn } from "imprnt-hub/plugin";

// When a reminder comes: plain code over days as YYYY-MM-DD and times as HH:MM in the household's zone, never a model (RM03).

export const UNITS = ["once", "day", "week", "month", "year"] as const;
export type Unit = (typeof UNITS)[number];
export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** A reminder's first day, its time, and how it repeats; `weekdays` is for weeks alone, and empty means the first day's own. */
export interface Rule { first_day: string; at_time: string; unit: Unit; every: number; weekdays: string[] }

const DAY = 86_400_000;
const numbered = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY;
const dayOf = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => dayOf(numbered(day) + n);
/** 0 is Monday; day 0 of the count, 1 January 1970, was a Thursday. */
const weekdayNumber = (day: string): number => (((numbered(day) + 3) % 7) + 7) % 7;
export const weekdayOf = (day: string): string => WEEKDAYS[weekdayNumber(day)]!;

/** A day as YYYY-MM-DD that is in the calendar, or null. */
export function readDay(v: unknown): string | null {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(numbered(v)) && dayOf(numbered(v)) === v ? v : null;
}
/** A time as HH:MM, or null. */
export const readTime = (v: unknown): string | null => typeof v === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(v) ? v.padStart(5, "0") : null;

/** `n` months on, where a month without that day gives its last one. */
function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + n, 0));
  return dayOf(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(d, last.getUTCDate())) / DAY);
}

/** The first round on `from` or later, counted from the first day, so a 31st is one again after a shorter month. Null when none is left. */
export function roundFrom(r: Rule, from: string): string | null {
  if (from <= r.first_day) return r.first_day;
  if (r.unit === "once") return null;
  const past = numbered(from) - numbered(r.first_day);
  if (r.unit === "day") return addDays(r.first_day, Math.ceil(past / r.every) * r.every);
  if (r.unit === "week") {
    const monday = numbered(r.first_day) - weekdayNumber(r.first_day), on = r.weekdays.length ? r.weekdays : [weekdayOf(r.first_day)];
    for (let n = numbered(from); ; n++) if (Math.floor((n - monday) / 7) % r.every === 0 && on.includes(weekdayOf(dayOf(n)))) return dayOf(n);
  }
  const step = r.every * (r.unit === "year" ? 12 : 1);
  const months = (Number(from.slice(0, 4)) - Number(r.first_day.slice(0, 4))) * 12 + Number(from.slice(5, 7)) - Number(r.first_day.slice(5, 7));
  for (let n = Math.floor(months / step); ; n++) { const day = addMonths(r.first_day, n * step); if (day >= from) return day; }
}

/** The day of the first round after `now`, or null for a single reminder whose time is past. */
export function nextAfter(r: Rule, now: Date, zone: string): string | null {
  const day = roundFrom(r, dayIn(now, zone));
  return day && timeOn(day, r.at_time, zone) <= now ? roundFrom(r, addDays(day, 1)) : day;
}

/** The last round that is due by `now`, from one that is: several that were missed are one. */
export function lastDue(r: Rule, day: string, now: Date, zone: string): Date {
  for (;;) {
    const next = roundFrom(r, addDays(day, 1));
    if (!next || timeOn(next, r.at_time, zone) > now) return timeOn(day, r.at_time, zone);
    day = next;
  }
}

/** A day as a person reads it, with its year only when that is not this one. */
export function dayWords(day: string, today: string): string {
  const [y, m, d] = day.split("-") as [string, string, string], name = weekdayOf(day);
  return `${name[0]!.toUpperCase()}${name.slice(1)} ${Number(d)} ${MONTHS[Number(m) - 1]}${y === today.slice(0, 4) ? "" : ` ${y}`}`;
}
export const dayTimeWords = (day: string, time: string, today: string): string => `${dayWords(day, today)}, ${time.replace(/^0/, "")}`;
const timeIn = (at: Date, zone: string): string => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
/** An instant as a person reads it in their zone. */
export const instantWords = (at: Date, now: Date, zone: string): string => dayTimeWords(dayIn(at, zone), timeIn(at, zone), dayIn(now, zone));
/** What day and time it is, for an agent: with the year, and the day as it must give one back. */
export const nowWords = (now: Date, zone: string): string => `${weekdayOf(dayIn(now, zone))} ${dayIn(now, zone)}, ${timeIn(now, zone)}`;

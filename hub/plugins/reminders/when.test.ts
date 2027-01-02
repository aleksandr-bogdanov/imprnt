import { expect, test } from "bun:test";
import { loadPlugins } from "../../src/plugins/registry.ts";

// The plugin's files import from the Hub's one door, which is there once plugins are loaded.
await loadPlugins(null);
const { dayTimeWords, dayWords, lastDue, nextAfter, readDay, roundFrom } = await import("./when.ts");
type Rule = Parameters<typeof roundFrom>[0];

const rule = (first_day: string, unit: Rule["unit"], every = 1, weekdays: string[] = []): Rule => ({ first_day, at_time: "09:00", unit, every, weekdays });
/** The first `n` rounds from a day on. */
function rounds(r: Rule, from: string, n: number): string[] {
  const out: string[] = [];
  for (let day = roundFrom(r, from); day && out.length < n; day = roundFrom(r, new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10))) out.push(day);
  return out;
}

test("[RM03] each round is counted from the first day, and a month without that day uses its last one", () => {
  expect(rounds(rule("2027-01-31", "month"), "2027-02-01", 3)).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
  expect(rounds(rule("2027-01-31", "month", 3), "2027-02-01", 2)).toEqual(["2027-04-30", "2027-07-31"]);
  expect(rounds(rule("2028-02-29", "year"), "2028-03-01", 4)).toEqual(["2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
  expect(rounds(rule("2027-01-01", "day", 10), "2027-01-02", 2)).toEqual(["2027-01-11", "2027-01-21"]);
  // Monday and Thursday of every second week, over a new year.
  expect(rounds(rule("2026-12-28", "week", 2, ["monday", "thursday"]), "2026-12-28", 4)).toEqual(["2026-12-28", "2026-12-31", "2027-01-11", "2027-01-14"]);
  expect(rounds(rule("2027-01-06", "once"), "2027-01-07", 1)).toEqual([]);
  expect([readDay("2027-02-29"), readDay("2028-02-29")]).toEqual([null, "2028-02-29"]);
});

test("[RM03][RM05] the next round is the first one still to come, and of several missed ones the last is due", () => {
  const daily = rule("2027-03-20", "day"), zone = "Europe/Berlin";
  // The clocks go forward on 28 March: nine in the morning is eight, and then seven, in UTC.
  expect(nextAfter(daily, new Date("2027-03-27T07:59:00Z"), zone)).toBe("2027-03-27");
  expect(nextAfter(daily, new Date("2027-03-27T08:00:00Z"), zone)).toBe("2027-03-28");
  expect(nextAfter(daily, new Date("2027-03-28T07:00:00Z"), zone)).toBe("2027-03-29");
  expect(lastDue(daily, "2027-03-25", new Date("2027-03-28T10:00:00Z"), zone).toISOString()).toBe("2027-03-28T07:00:00.000Z");
  expect(nextAfter(rule("2027-03-27", "once"), new Date("2027-03-27T08:00:00Z"), zone)).toBeNull();
  expect([dayWords("2027-01-29", "2027-01-02"), dayTimeWords("2028-01-29", "09:00", "2027-01-02")]).toEqual(["Friday 29 January", "Saturday 29 January 2028, 9:00"]);
});

const SAID = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Interpret written calendar components in the machine's timezone. */
function local(time: number): number {
  const d = new Date(time);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime();
}

/**
 * The span of time a moment names: a day, a minute or a second, in UTC milliseconds, or null when it is no real moment.
 * A moment without a zone uses the machine's local time (IG45 HV40).
 */
export function spanOf(said: string): { start: number; end: number } | null {
  const m = said.trim().match(SAID);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => (m[i] === undefined ? undefined : Number(m[i])));
  const day = new Date(Date.UTC(y!, mo! - 1, d!));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo! - 1 || day.getUTCDate() !== d) return null;
  if (h === undefined) return { start: local(day.getTime()), end: local(day.getTime() + 86_400_000) };
  if (h > 23 || mi! > 59 || (s ?? 0) > 59) return null;
  const zone = m[7];
  const offset = !zone || zone === "Z" ? 0 : (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) * 60_000;
  const start = day.getTime() + ((h * 60 + mi!) * 60 + (s ?? 0)) * 1000 - offset;
  const end = start + (s === undefined ? 60_000 : 1000);
  return zone ? { start, end } : { start: local(start), end: local(end) };
}

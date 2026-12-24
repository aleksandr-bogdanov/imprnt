import { dayIn } from "../backup/copy.ts";
import { timeOn } from "../daily.ts";
export { dayIn } from "../backup/copy.ts";

// What code decides from the reader's answers (ML01): where a mail rests, how long it stays in the inbox, where it is
// told and how loudly, and when the person is reminded. Each is a function of the answers and the calendar alone, so the
// same answers always end the same way. What a mail means is the reader's, never this file's.

export type Asks = "nothing" | "know" | "hold" | "act";
/** The one step a mail wants of its person. */
export type Needs = "reply" | "pay" | "send" | "decide" | "check";
export type Kind = "letter" | "receipt" | "reading" | "advert" | "junk" | "notice";
export type Place = "junk" | "seen" | "newsletters" | "receipts" | "archive" | "matter";
/** Why a mail stays in the inbox: it needs its person, waits to be seen by them, asks "was this you?", waits with the mail it joins, or is there by its person's own hand. */
export type Live = "act" | "read" | "alarm" | "with" | "hand";

export interface Judged {
  asks: Asks;
  /** The day it bites (YYYY-MM-DD), "now", or null for none. */
  by: string | null;
  kind: Kind;
  /** Whether both the host found the sender false and the reader calls it junk. */
  fake: boolean;
  /** The chat of its matter, if it has one, and whether that matter has a folder. A matter may have either or both. */
  chat: number | null; folder: boolean;
  /** Whether it carries a key such as a code; reports a new way into an account; is about an account that opens others. */
  key: boolean; alarm: boolean; root: boolean;
  /** Whether its point is that bank details changed. */
  bank: boolean;
  /** False when the reader doubts what the mail is or what it asks. */
  sure: boolean;
}
/** The open mail this one adds to, as it was judged. */
export interface Lead extends Judged { arrived: string; live: Live | null; place: Place }

const DAY = 86_400_000;
export const addDays = (day: string, n: number): string => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
const between = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** Where a mail rests once it leaves the inbox: the first test that fits. Seen is what was read and is not worth finding again. `kept` is its person's own word and beats them all. */
export function placeOf(j: Judged, lead: Lead | null, kept = false): Place {
  if (kept) return j.folder ? "matter" : "archive";
  // Every host empties its own junk by itself, so what the reader alone calls junk rests where nothing is deleted.
  if (j.kind === "junk") return j.fake ? "junk" : "seen";
  if (j.kind === "advert") return "seen";
  if (j.kind === "reading") return "newsletters";
  const routine = j.kind === "notice" && j.asks === "nothing";
  if (routine && !lead) return "seen";
  if (j.folder && !routine) return "matter";
  if (j.kind === "receipt") return "receipts";
  if (j.kind === "letter") return "archive";
  if (lead) return lead.place;
  return j.chat !== null ? "archive" : "seen";
}

/** The day a mail bites: the day it came for "now", never for no date. */
const bites = (j: Judged, arrived: string): string => j.by === "now" ? arrived : j.by ?? "9999-12-31";

/** Whether a mail that adds to an open one speaks for itself all the same: it brings a nearer day to act. */
export const nearer = (j: Judged, arrived: string, lead: Lead): boolean => j.asks === "act" && bites(j, arrived) < bites(lead, lead.arrived);

/** Why a mail stays. Every one does until its person ends it (ML31): a day that passed settles nothing. */
export function staysOf(j: Judged, lead: Lead | null): Live {
  // One device is 1 question: what adds to it waits with it.
  if (j.alarm) return lead?.live === "alarm" ? "with" : "alarm";
  if (j.asks === "act") return "act";
  // What only informs about an account that opens others speaks for itself, since it makes a sound.
  if (j.asks === "hold" || (j.root && j.asks === "know")) return "read";
  return lead?.live && (j.kind === "notice" || j.kind === "letter") ? "with" : "read";
}

/** The days a mail may ping, at most 2: the first, and one more only while it is still open. `own` is false for one told as part of another. */
export function pingsOf(j: Judged, arrived: string, own: boolean): string[] {
  if (!own) return [];
  if (j.alarm) return [arrived, addDays(arrived, 1)];
  if (j.asks !== "act") return j.root && j.asks !== "nothing" ? [arrived] : [];
  if (j.by === "now") return [arrived, addDays(arrived, 3)];
  if (j.by === null) return j.root ? [arrived, addDays(arrived, 7)] : [addDays(arrived, 7)];
  const eve = addDays(j.by, -1);
  if (between(arrived, j.by) <= 7) return eve > arrived ? [arrived, eve] : [arrived];
  // An account that opens others is never told quietly, however far its day is.
  return j.root ? [arrived, addDays(j.by, -7)] : [addDays(j.by, -7), eve];
}

/** The hour a dated ping goes out, in the household's time. */
const HOUR = "09:00";
/** When a ping of a day goes out: one for the day a mail came goes at once, any other in the morning. */
export const pingAt = (day: string, arrived: string, now: Date, zone: string): Date => day <= arrived ? now : timeOn(day, HOUR, zone);
/** Whether the chat of its matter hears of a mail: nothing routine, and never a bare key. */
export const toldInChat = (j: Judged): boolean => j.chat !== null && j.asks !== "nothing" && !(j.key && j.asks !== "act") && !j.alarm;

export const dayWords = (at: Date, zone: string): string => new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "short", year: "numeric" }).format(at);
/** A day, with its year only when that is not this one. */
export const shortDay = (at: Date, zone: string, now: Date): string => { const day = dayWords(at, zone), year = ` ${dayIn(now, zone).slice(0, 4)}`; return day.endsWith(year) ? day.slice(0, -year.length) : day; };

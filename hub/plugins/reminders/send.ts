import type { SQL } from "bun";
import { buttons, dayIn, entryChat, line, readSettings, timeOn, type ChatRow, type PluginDeps, type QuestionRow, type RunDeps } from "imprnt-hub/plugin";
import { REMINDER_LINES } from "./lines.ts";
import { addDays, instantWords, lastDue, nextAfter, type Rule, type Unit } from "./when.ts";

// A reminder when its time has come (RM04 to RM08): one message with its buttons, sent by code alone, so it needs no AI.

export interface Reminder extends Rule { id: number; person: number; chat: number; text: string; next_day: string | null; again_at: Date | null }
export const reminderOf = (row: Record<string, unknown>): Reminder => ({
  id: Number(row.id), person: Number(row.person), chat: Number(row.chat), text: String(row.text),
  first_day: String(row.first_day), at_time: String(row.at_time), unit: row.unit as Unit, every: Number(row.every), weekdays: String(row.weekdays).split(",").filter(Boolean),
  next_day: row.next_day as string | null, again_at: row.again_at ? new Date(row.again_at as Date) : null,
});

export const zoneOf = (d: Pick<PluginDeps, "home">): string => readSettings(d.home.settings).settings.timeZone;

/** When it comes next, or null for one that came and waits for its press. */
export function comesNext(r: Reminder, zone: string): Date | null {
  const round = r.next_day ? timeOn(r.next_day, r.at_time, zone) : null;
  return round && r.again_at ? (round < r.again_at ? round : r.again_at) : round ?? r.again_at;
}

/** Later than this it says when it was due: a restart of the Hub takes less. */
const LATE = 5 * 60_000;

/** The reminder a pressed message is about, unless it was removed meanwhile. */
async function pressedOn(d: PluginDeps, q: QuestionRow): Promise<Reminder | null> {
  const [row] = await d.sql`select * from reminders where id = ${Number(q.subject!.reminder)} and person = ${q.person}` as Record<string, unknown>[];
  return row ? reminderOf(row) : null;
}
const textOf = (q: QuestionRow): string => String(q.subject!.text);

async function again(d: PluginDeps, q: QuestionRow, when: (r: Reminder, now: Date, zone: string) => Date): Promise<string> {
  const r = await pressedOn(d, q);
  if (!r) return line("reminderGone", { text: textOf(q) });
  const now = d.clock.now(), zone = zoneOf(d), at = when(r, now, zone);
  await d.sql`update reminders set again_at = ${at} where id = ${r.id}`;
  return line("reminderAgain", { text: textOf(q), time: instantWords(at, now, zone) });
}

/** The kind of its message. */
export const DUE = "reminders-due";
// Its buttons are declared as this file is read, before the catalog holds the plugin's lines.
const comes = buttons("reminders", "due", [
  { label: REMINDER_LINES.buttonReminderDone.en, async pressed(d, q) {
    const r = await pressedOn(d, q);
    if (!r || r.unit === "once") {
      if (r) await d.sql`delete from reminders where id = ${r.id}`;
      return line("reminderDone", { text: textOf(q) });
    }
    await d.sql`update reminders set again_at = null where id = ${r.id}`;
    const now = d.clock.now(), zone = zoneOf(d);
    return line("reminderDoneNext", { text: textOf(q), time: instantWords(comesNext({ ...r, again_at: null }, zone)!, now, zone) });
  } },
  { label: REMINDER_LINES.buttonReminderHour.en, pressed: (d, q) => again(d, q, (_r, now) => new Date(now.getTime() + 3_600_000)) },
  { label: REMINDER_LINES.buttonReminderTomorrow.en, pressed: (d, q) => again(d, q, (r, now, zone) => timeOn(addDays(dayIn(now, zone), 1), r.at_time, zone)) },
]);

/** Where it goes: the chat it was asked in, or else its person's General (RM07). */
async function chatFor(tx: SQL, r: Reminder): Promise<ChatRow | null> {
  const [chat] = await tx`select * from chats where id = ${r.chat} and state = 'open' and gone_at is null` as ChatRow[];
  return chat ?? await entryChat(tx, r.person);
}

/** Sends what is due. The message and the next time are written in one step, so a stop between them neither loses nor doubles one (RM05). */
export async function sendDue(d: RunDeps): Promise<void> {
  const now = d.clock.now(), zone = zoneOf(d);
  const rows = await d.sql`select id from reminders where next_day <= ${dayIn(now, zone)} or again_at <= ${now} order by id` as { id: number }[];
  for (const { id } of rows) await d.sql.begin(async (tx) => {
    const [row] = await tx`select * from reminders where id = ${id} for update` as Record<string, unknown>[];
    if (!row) return;
    const r = reminderOf(row), round = r.next_day !== null && timeOn(r.next_day, r.at_time, zone) <= now, put = r.again_at !== null && r.again_at <= now;
    const chat = round || put ? await chatFor(tx, r) : null;
    if (!chat) return;
    // A round and one put off that are due together are one message.
    const due = new Date(Math.max(round ? lastDue(r, r.next_day!, now, zone).getTime() : 0, put ? r.again_at!.getTime() : 0));
    const words = line("reminderComes", { text: r.text });
    await comes({ ...d, sql: tx }, { ...chat, person: r.person }, now.getTime() - due.getTime() > LATE ? `${words}\n${line("reminderLate", { time: instantWords(due, now, zone) })}` : words, { reminder: r.id, text: r.text });
    await tx`update reminders set next_day = ${round ? nextAfter(r, now, zone) : r.next_day}, again_at = ${put ? null : r.again_at} where id = ${id}`;
  });
}

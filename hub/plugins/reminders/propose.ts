import { dayIn, line, QUESTION_LIFE_MS, readSettings, registerKind, type Choice, type QuestionRow, type Subject } from "imprnt-hub/plugin";
import { dayTimeWords, dayWords } from "./when.ts";

// Dates from a letter (RM10 to RM14): one message that lists the reminders, which only a press adds, and a second press takes away again.

export const PROPOSAL = "reminders-proposal";
/** One date of the paper, in the words that lead up to it, and when to remind of it. */
export interface Dated { what: string; date: string; day: string; time: string }
interface Proposed extends Subject { items: Dated[]; lines: string; /** Their numbers, once they are added. */ added?: number[] }

const addLabel = (n: number): string => n === 1 ? line("buttonRemindersAdd") : n === 2 ? line("buttonRemindersBoth") : line("buttonRemindersAll", { all: n });

registerKind(PROPOSAL, {
  // The added ones keep their Undo for good, so the day it waits for its press is its own limit, which the press lifts.
  ownTool: true, stays: true,
  build(deps, p) {
    const now = deps.clock.now(), today = dayIn(now, readSettings(deps.settingsFile).settings.timeZone), items = p.items as Dated[];
    const lines = items.map((i) => line("remindersLine", { what: i.what, date: dayWords(i.date, today), time: dayTimeWords(i.day, i.time, today) })).join("\n");
    const subject: Proposed = { what: line("remindersWhat"), items, lines };
    const buttons: Choice[] = [{ label: addLabel(items.length), role: "approve" }, { label: line("buttonRemindersNo"), role: "withdraw" }];
    return { shows: line(items.length === 1 ? "remindersAskOne" : "remindersAsk", { lines }), subject, snapshot: "", buttons, expiresAt: new Date(now.getTime() + QUESTION_LIFE_MS) };
  },
  /** Add keeps the message open with Undo in place of its buttons, as a newer version, so a second tap on Add undoes nothing; Undo closes it. */
  async yes({ sql, clock, settingsFile }, q) {
    const s = q.subject as Proposed, now = clock.now();
    if (s.added) { await sql`delete from reminders where id = any(${sql.array(s.added, "bigint")}) and person = ${q.person}`; return true; }
    const today = dayIn(now, readSettings(settingsFile).settings.timeZone), added: number[] = [];
    for (const i of s.items) {
      const [row] = await sql`insert into reminders (person, chat, text, first_day, at_time, unit, every, weekdays, next_day, made_at)
                              values (${q.person}, ${q.chat}, ${`${i.what} ${dayWords(i.date, today)}`}, ${i.day}, ${i.time}, 'once', 1, '', ${i.day}, ${now}) returning id` as { id: number }[];
      added.push(Number(row!.id));
    }
    const undo: Choice[] = [{ label: line("buttonRemindersUndo"), role: "approve", plain: true }];
    await sql`update questions set shows = ${line("remindersAdded", { lines: s.lines })}, buttons = ${JSON.stringify(undo)}::text::jsonb, subject = ${{ ...s, added }}, expires_at = null, version = version + 1 where id = ${q.id}`;
    return false;
  },
  settled(q: QuestionRow) {
    const lines = (q.subject as Proposed | null)?.lines ?? "";
    return q.state === "approved" ? line("remindersUndone", { lines }) : q.state === "withdrawn" ? line("remindersNo", { lines }) : q.state === "expired" ? line("remindersExpired", { lines }) : null;
  },
});

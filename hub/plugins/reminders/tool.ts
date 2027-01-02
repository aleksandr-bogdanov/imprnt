import type { SQL } from "bun";
import { ask, connect, correct, dayIn, line, machineLogin, QuestionRefused, readSettings, systemClock, thisMachine, turnIn, type HubTool, type Line, type McpContext } from "imprnt-hub/plugin";
import { PROPOSAL, type Dated } from "./propose.ts";
import { comesNext, reminderOf, type Reminder } from "./send.ts";
import { addDays, dayTimeWords, dayWords, instantWords, nextAfter, nowWords, readDay, readTime, UNITS, WEEKDAYS, weekdayOf, type Rule, type Unit } from "./when.ts";

// The Hub's reminders tool (RM01 RM09 RM10): the agent turns a person's words into a date, a time and a repeat, and code does
// the rest. Whose reminders they are comes from the turn the call belongs to, never from the agent.

const ACTIONS = ["add", "list", "change", "remove", "propose"];
const MOST_TEXT = 500, MOST_WHAT = 100, MOST_ITEMS = 10, MOST_EVERY = 1000;
const text = (about: string) => ({ type: "string", description: about });
const number = (about: string) => ({ type: "integer", description: about });

export const reminderToolSpec = (): HubTool => ({
  name: "reminders",
  description: line("mcpRemindersAbout"),
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ACTIONS, description: line("mcpRemindersAction") },
      reminder: number(line("mcpRemindersId")),
      text: text(line("mcpRemindersText")), date: text(line("mcpRemindersDate")), time: text(line("mcpRemindersTime")),
      unit: { type: "string", enum: [...UNITS], description: line("mcpRemindersUnit") }, every: number(line("mcpRemindersEvery")),
      weekdays: { type: "array", items: { type: "string", enum: WEEKDAYS }, description: line("mcpRemindersWeekdays") },
      items: { type: "array", description: line("mcpRemindersItems"), items: {
        type: "object",
        properties: {
          what: text(line("mcpRemindersWhat")), date: text(line("mcpRemindersPaperDate")), weekday: { type: "string", enum: WEEKDAYS, description: line("mcpRemindersWeekday") },
          remind_on: text(line("mcpRemindersRemindOn")), remind_at: text(line("mcpRemindersRemindAt")),
        },
        required: ["what", "date", "remind_on"],
        additionalProperties: false,
      } },
      proposal: number(line("mcpRemindersProposal")),
    },
    required: ["action"],
    additionalProperties: false,
  },
});

/** Why a call did nothing, for the agent. */
class Refused extends Error { constructor(said: Line) { super(said); } }
const said = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });

interface Call { sql: SQL; settingsFile: string; now: Date; zone: string; today: string; person: number; chat: number; args: Record<string, unknown> }

export async function reminderTool(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!ctx || ctx.chat === null) return said(line("mcpNoChat"), true);
  const clock = ctx.clock ?? systemClock, now = clock.now(), zone = readSettings(ctx.home.settings).settings.timeZone;
  const sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
  try {
    const turn = await turnIn(sql, ctx.chat, ctx.folder);
    // A proposal adds nothing, so it may also come from work that carries the person's request on.
    const person = args.action === "propose" ? turn.asker ?? turn.continues : turn.message !== null && turn.asker === Number(ctx.person) ? turn.asker : null;
    if (person === null) return said(line("remindersNotTheirs"), true);
    const c: Call = { sql, settingsFile: ctx.home.settings, now, zone, today: dayIn(now, zone), person, chat: ctx.chat, args };
    if (["add", "change", "remove"].includes(String(args.action)) && await bringsOutside(sql, turn.message!)) return said(line("remindersOutside"), true);
    switch (args.action) {
      case "add": return said(await add(c));
      case "list": return said(await list(c));
      case "change": return said(await change(c));
      case "remove": {
        const r = await theirs(c);
        await sql`delete from reminders where id = ${r.id}`;
        return said(line("remindersRemoved", { text: r.text }));
      }
      case "propose": return said(await propose(c, clock));
    }
    return said(line("remindersBadAction"), true);
  } catch (e) {
    if (e instanceof Refused || e instanceof QuestionRefused) return said(e.message, true);
    throw e;
  } finally { await sql.close().catch(() => {}); }
}

/** Whether a message is one the Hub put there with a text from outside in it, such as a whole mail: it stands as the person's own, yet asks for nothing (RM11). */
const bringsOutside = async (sql: SQL, message: number): Promise<boolean> =>
  (await sql`select 1 from messages m join files f on f.message = coalesce(m.carry_of, m.id) where m.id = ${message} and f.whole limit 1`).length > 0;

async function theirs(c: Call): Promise<Reminder> {
  const [row] = await c.sql`select * from reminders where id = ${Number(c.args.reminder) || 0} and person = ${c.person}` as Record<string, unknown>[];
  if (!row) throw new Refused(line("remindersNoSuch"));
  return reminderOf(row);
}

/** One line of at most `most` characters. */
function words(v: unknown, most: number): string {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!t || t.length > most) throw new Refused(line("remindersBadText", { most }));
  return t;
}

/** The rule the call gives, with what it leaves out as it was, and the day of its next round. */
function ruleOf(c: Call, was?: Rule): Rule & { next_day: string } {
  const { args: a } = c, first = readDay(a.date ?? was?.first_day), at_time = readTime(a.time ?? was?.at_time);
  if (!first || !at_time) throw new Refused(line("remindersBadWhen"));
  const unit = (a.unit ?? was?.unit ?? "once") as Unit, every = Number(a.every ?? was?.every ?? 1);
  const weekdays = unit === "week" ? (a.weekdays ?? was?.weekdays ?? []) as string[] : [];
  const bad = !UNITS.includes(unit) || !Number.isInteger(every) || every < 1 || every > MOST_EVERY || !Array.isArray(weekdays) || weekdays.some((w) => !WEEKDAYS.includes(w));
  if (bad || (unit !== "week" && Array.isArray(a.weekdays) && a.weekdays.length)) throw new Refused(line("remindersBadRepeat", { most: MOST_EVERY }));
  // The first round is on one of its weekdays, and the weeks are counted from there.
  let first_day = first;
  while (weekdays.length && !weekdays.includes(weekdayOf(first_day))) first_day = addDays(first_day, 1);
  const rule: Rule = { first_day, at_time, unit, every, weekdays }, next_day = nextAfter(rule, c.now, c.zone);
  if (!next_day) throw new Refused(past(c, first_day, at_time));
  return { ...rule, next_day };
}
const nowLine = (c: Call): Line => line("remindersNow", { time: nowWords(c.now, c.zone), zone: c.zone });
const past = (c: Call, day: string, time: string): Line => `${line("remindersPast", { time: dayTimeWords(day, time, c.today) })} ${nowLine(c)}` as Line;

function repeatWords(r: Rule): string {
  if (r.unit === "once") return "";
  return line("remindersRepeat", { unit: r.unit, every: r.every, day: r.first_day }) + (r.weekdays.length ? line("remindersRepeatOn", { weekdays: r.weekdays.join(", ") }) : "");
}
const stored = (c: Call, r: Reminder): Line => line("remindersSet", { id: r.id, time: instantWords(comesNext(r, c.zone)!, c.now, c.zone), repeat: repeatWords(r) });

async function add(c: Call): Promise<Line> {
  const about = words(c.args.text, MOST_TEXT), r = ruleOf(c);
  const [row] = await c.sql`insert into reminders (person, chat, text, first_day, at_time, unit, every, weekdays, next_day, made_at)
                            values (${c.person}, ${c.chat}, ${about}, ${r.first_day}, ${r.at_time}, ${r.unit}, ${r.every}, ${r.weekdays.join(",")}, ${r.next_day}, ${c.now}) returning *` as Record<string, unknown>[];
  return stored(c, reminderOf(row!));
}

async function change(c: Call): Promise<string> {
  const was = await theirs(c), about = c.args.text === undefined ? was.text : words(c.args.text, MOST_TEXT);
  // Another time takes the place of a time it was put off to; another text alone moves nothing.
  const timed = ["date", "time", "unit", "every", "weekdays"].some((k) => c.args[k] !== undefined), r = timed ? { ...was, ...ruleOf(c, was), again_at: null } : was;
  await c.sql`update reminders set text = ${about}, first_day = ${r.first_day}, at_time = ${r.at_time}, unit = ${r.unit}, every = ${r.every}, weekdays = ${r.weekdays.join(",")}, next_day = ${r.next_day}, again_at = ${r.again_at} where id = ${was.id}`;
  return listed(c, { ...r, text: about });
}

function listed(c: Call, r: Reminder): string {
  const next = comesNext(r, c.zone);
  return next ? line("remindersListed", { id: r.id, text: r.text, time: instantWords(next, c.now, c.zone), repeat: repeatWords(r) }) : line("remindersWaits", { id: r.id, text: r.text });
}

async function list(c: Call): Promise<string> {
  const all = (await c.sql`select * from reminders where person = ${c.person}` as Record<string, unknown>[]).map(reminderOf);
  all.sort((a, b) => (comesNext(a, c.zone)?.getTime() ?? 0) - (comesNext(b, c.zone)?.getTime() ?? 0));
  return [nowLine(c), ...(all.length ? all.map((r) => listed(c, r)) : [line("remindersNone")])].join("\n");
}

/** Posts the reminders for a paper's dates, or puts them in the place of those a proposal still shows (RM10 RM11 RM13). */
async function propose(c: Call, clock: { now(): Date } & NonNullable<McpContext["clock"]>): Promise<string> {
  const given = c.args.items;
  if (!Array.isArray(given) || !given.length || given.length > MOST_ITEMS) throw new Refused(line("remindersBadItems", { most: MOST_ITEMS }));
  const items: Dated[] = [], wrong: string[] = [];
  for (const g of given as Record<string, unknown>[]) {
    const what = words(g.what, MOST_WHAT), date = readDay(g.date), day = readDay(g.remind_on), time = readTime(g.remind_at ?? "09:00");
    if (!date || !day || !time) throw new Refused(line("remindersBadWhen"));
    const printed = g.weekday == null ? null : String(g.weekday).toLowerCase();
    // A name this does not know, such as another language's, says nothing about the date.
    if (printed !== null && !WEEKDAYS.includes(printed)) throw new Refused(line("remindersBadWeekday"));
    if (printed !== null && printed !== weekdayOf(date)) {
      wrong.push(line("remindersWrongDay", { what, date, printed, weekday: weekdayOf(date) }));
      continue;
    }
    if (date < c.today) throw new Refused(line("remindersPaperPast", { what, date: dayWords(date, c.today) }));
    if (!nextAfter({ first_day: day, at_time: time, unit: "once", every: 1, weekdays: [] }, c.now, c.zone)) throw new Refused(past(c, day, time));
    items.push({ what, date, day, time });
  }
  if (!items.length) throw new Refused(wrong.join("\n") as Line);
  const open = c.args.proposal === undefined ? null : Number(c.args.proposal) || 0;
  const id = await c.sql.begin(async (tx) => {
    const deps = { sql: tx, settingsFile: c.settingsFile, clock };
    if (open === null) return await ask(deps, { chat: c.chat, person: c.person, kind: PROPOSAL, proposal: { items } }, c.now);
    // Held, so a press on Add comes wholly before the change or after it.
    const waits = await tx`select 1 from questions where id = ${open} and kind = ${PROPOSAL} and person = ${c.person} and chat = ${c.chat} and state = 'open' and not subject ? 'added' for update`;
    if (!waits.length || !(await correct(deps, open, { proposal: { items } }))) throw new Refused(line("remindersProposalShut"));
    return open;
  });
  return [line("remindersProposed", { id }), ...wrong].join("\n");
}

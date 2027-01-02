import type { SQL } from "bun";
import { afterEach, expect, test } from "bun:test";
import { chatHome, setting, type ChatHome } from "../../src/chat/test-chats.ts";
import { makeFolders, ownTurn, press, questionPost, tool } from "../../src/chat/test-lifecycle.ts";
import type { ChatRow } from "../../src/chat/posts.ts";
import type { RunDeps } from "../../src/plugins/plugin.ts";
import { loadPlugins } from "../../src/plugins/registry.ts";
import { catalogProblems, line } from "../../src/text/catalog.ts";
import { doneAll } from "../../src/test-home.ts";

// Before any store is made, which holds the plugin's table too.
await loadPlugins(null);
const { REMINDER_LINES } = await import("./lines.ts"), { sendDue } = await import("./send.ts"), { bringNow } = await import("./bring.ts");

afterEach(doneAll);

const SIGN = "Sign the school form";

/** A Hub in Berlin's time with the plugin on and Sam in it. */
async function sams(start: string) {
  const h = await chatHome({ start });
  setting(h, { plugins: ["reminders"], timeZone: "Europe/Berlin" });
  await makeFolders(h);
  const { id: sam, discord } = await h.person("Sam", { discord: "111" });
  const general = discord!, school = await h.chat(sam, "discord", "School");
  /** The agent's call in a turn of its own, which then ends. */
  const call = async (args: Record<string, unknown>, chat: ChatRow = school, person = sam) => {
    const got = await tool(await ownTurn(h, Number(chat.id), person), "reminders", args);
    await h.sql`delete from turn_records where machine = 'elsewhere'`;
    await h.sql`delete from messages where platform_id like 'own-%'`;
    return got;
  };
  /** What the bot says in a chat, without the Hub's own small lines. */
  const bot = (chat: ChatRow) => h.discord.messages.filter((m) => m.author.bot && m.channel_id === chat.place && !m.content.startsWith("-# ")).map((m) => m.content);
  /** Moves the clock to a moment with the chats stopped, as a Hub that is off. */
  const off = async (until: string) => { await h.stop(); h.t.clock.advance(Date.parse(until) - h.t.clock.now().getTime()); };
  const on = async () => { await h.start(); await h.run(4); };
  const jump = async (until: string) => { h.t.clock.advance(Date.parse(until) - h.t.clock.now().getTime()); await h.run(4); };
  return { h, sam, general, school, call, bot, off, on, jump };
}
const comes = (text: string) => line("reminderComes", { text });
const all = async (h: ChatHome) => await h.sql`select * from reminders order by id`;

test("[RM01][RM03][RM04][RM05] a reminder comes once at its time on the wall over a clock change, in quiet hours too and with no AI, and a step that fails between sends nothing twice", async () => {
  const { h, sam, school, call, bot, on, off, jump } = await sams("2027-03-26T12:00:00Z");
  await h.sql`update people set quiet = '17:00-23:00' where id = ${sam}`;
  expect(await call({ action: "add", text: SIGN, date: "2027-03-28", time: "18:00" })).toEqual({ text: line("remindersSet", { id: 1, time: "Sunday 28 March, 18:00", repeat: "" }), refused: false });
  await on();
  // Summer time began that morning: 18:00 is 16:00 in UTC.
  await jump("2027-03-28T15:59:00Z");
  expect(bot(school)).toEqual([]);
  await off("2027-03-28T16:00:00Z");
  // A stop after the message was made and before the reminder was marked: neither is kept.
  const cut = (tx: SQL) => new Proxy(tx, { apply(to, self, args) { if (String(args[0]).startsWith("update reminders")) throw new Error("cut off"); return Reflect.apply(to as never, self, args); } });
  const sql = new Proxy(h.sql, { get: (to, key) => key === "begin" ? (work: (tx: SQL) => Promise<unknown>) => to.begin((tx) => work(cut(tx))) : Reflect.get(to, key) });
  await expect(sendDue({ id: "reminders", sql, home: h.t.home, clock: h.t.clock } as unknown as RunDeps)).rejects.toThrow("cut off");
  expect(await h.sql`select 1 from questions`).toHaveLength(0);
  await on();
  await h.stop();
  await on();
  expect(bot(school)).toEqual([comes(SIGN)]);
  const [m] = h.discord.messages.filter((x) => x.content === comes(SIGN));
  expect(questionPost(h, m!.id).buttons.map((b) => b.label)).toEqual([line("buttonReminderDone"), line("buttonReminderHour"), line("buttonReminderTomorrow")]);
  expect(h.t.engines.calls()).toEqual([]);
  // Days on its buttons still work, and no second message came.
  await jump("2027-04-02T10:00:00Z");
  await press(h, "reminders-due", line("buttonReminderDone"));
  expect([bot(school), await all(h)]).toEqual([[line("reminderDone", { text: SIGN })], []]);
}, 60_000);

test("[RM05] a Hub that was off sends it once it is up and says when it was due, and several missed rounds are one", async () => {
  const { h, school, call, bot, on, off } = await sams("2027-01-04T12:00:00Z");
  await call({ action: "add", text: SIGN, date: "2027-01-05", time: "18:00" });
  await call({ action: "add", text: "Water the plants", date: "2027-01-05", time: "9:00", unit: "day" });
  await off("2027-01-08T10:00:00Z");
  await on();
  expect(bot(school).sort()).toEqual([`${comes(SIGN)}\n${line("reminderLate", { time: "Tuesday 5 January, 18:00" })}`, `${comes("Water the plants")}\n${line("reminderLate", { time: "Friday 8 January, 9:00" })}`].sort());
  expect((await all(h)).map((r: { next_day: string | null }) => r.next_day)).toEqual([null, "2027-01-09"]);
}, 60_000);

test("[RM06][RM08] In an hour and Tomorrow bring it again then, and Done lets a repeating one wait for its next round", async () => {
  const { h, school, call, bot, on, jump } = await sams("2027-01-31T12:00:00Z");
  await on();
  await call({ action: "add", text: "Send the meter reading", date: "2027-02-01", time: "18:00", unit: "month" });
  await jump("2027-02-01T17:00:00Z");
  await jump("2027-02-01T17:30:00Z");
  await press(h, "reminders-due", line("buttonReminderHour"));
  const text = "Send the meter reading";
  expect(bot(school)).toEqual([line("reminderAgain", { text, time: "Monday 1 February, 19:30" })]);
  await jump("2027-02-01T18:31:00Z");
  expect(bot(school).at(-1)).toBe(comes(text));
  await press(h, "reminders-due", line("buttonReminderTomorrow"));
  expect(bot(school).at(-1)).toBe(line("reminderAgain", { text, time: "Tuesday 2 February, 18:00" }));
  await jump("2027-02-02T17:00:05Z");
  await press(h, "reminders-due", line("buttonReminderDone"));
  expect(bot(school).slice(2)).toEqual([line("reminderDoneNext", { text, time: "Monday 1 March, 18:00" })]);
}, 60_000);

test("[RM07][RM09] each person sees and changes only their own, from any chat of theirs, and one whose chat was archived comes in General", async () => {
  const { h, general, school, call, bot, on, jump } = await sams("2027-01-04T12:00:00Z");
  const { id: kim, discord: kims } = await h.person("Kim", { discord: "222" });
  await call({ action: "add", text: SIGN, date: "2027-01-05", time: "18:00" });
  for (const action of ["change", "remove"]) expect(await call({ action, reminder: 1, text: "Mine now" }, kims!, kim)).toEqual({ text: line("remindersNoSuch"), refused: true });
  expect((await call({ action: "list" }, kims!, kim)).text).toContain(line("remindersNone"));
  expect((await call({ action: "change", reminder: 1, time: "19:00" }, general)).refused).toBe(false);
  expect((await call({ action: "list" }, general)).text).toContain(line("remindersListed", { id: 1, text: SIGN, time: "Tuesday 5 January, 19:00", repeat: "" }));
  // Archived, its channel lies in the Archive folder.
  await h.sql`update chats set state = 'archived', place = ${h.discord.channel("School", 0, h.folders!.archive).id} where id = ${school.id}`;
  await on();
  await jump("2027-01-05T18:00:00Z");
  expect([bot(general), bot(kims!), h.discord.messages.filter((m) => m.content === comes(SIGN)).length]).toEqual([[comes(SIGN)], [], 1]);
  // A time that is past is refused, and so is a turn that answers nobody.
  expect((await call({ action: "add", text: SIGN, date: "2027-01-05", time: "18:00" })).refused).toBe(true);
  const turn = await ownTurn(h, Number(general.id), kim);
  expect(await tool({ ...turn, folder: `${turn.folder}-other` }, "reminders", { action: "list" })).toEqual({ text: line("remindersNotTheirs"), refused: true });
}, 60_000);

const objection = { what: "Objection possible until", date: "2027-01-29", weekday: "friday", remind_on: "2027-01-26" };
const form = { what: "Form due", date: "2027-02-05", remind_on: "2027-02-02", remind_at: "9:00" };
const row = (what: string, date: string, time: string) => line("remindersLine", { what, date, time });
const first = row("Objection possible until", "Friday 29 January", "Tuesday 26 January, 9:00");

test("[RM10][RM11][RM13] the dates of a letter become reminders with one press, which a correction in words changes in place, and Undo takes all of them away", async () => {
  const { h, school, call, bot, on, jump } = await sams("2027-01-11T12:00:00Z");
  await on();
  expect((await call({ action: "propose", items: [objection, form] })).text).toBe(line("remindersProposed", { id: 1 }));
  await h.run(2);
  const second = row("Form due", "Friday 5 February", "Tuesday 2 February, 9:00");
  const labels = () => questionPost(h, h.discord.messages.find((m) => m.author.bot && m.channel_id === school.place)!.id).buttons;
  expect(bot(school)).toEqual([line("remindersAsk", { lines: `${first}\n${second}` })]);
  expect(labels().map((b) => b.label)).toEqual([line("buttonRemindersBoth"), line("buttonRemindersNo")]);
  expect(await all(h)).toEqual([]);
  const older = labels()[0]!;
  await call({ action: "propose", proposal: 1, items: [objection] });
  await h.run(2);
  expect([bot(school), labels().map((b) => b.label)]).toEqual([[line("remindersAskOne", { lines: first })], [line("buttonRemindersAdd"), line("buttonRemindersNo")]]);
  const message = h.discord.messages.find((m) => m.content === line("remindersAskOne", { lines: first }))!.id;
  // A press on what it said before adds nothing, and a second tap on Add does not undo.
  await h.discord.press(message, "111", older.id);
  await h.run(2);
  expect(await all(h)).toEqual([]);
  const add = labels()[0]!;
  await h.discord.press(message, "111", add.id);
  await h.discord.press(message, "111", add.id);
  await h.run(3);
  expect((await all(h)).map((r: { text: string; next_day: string }) => [r.text, r.next_day])).toEqual([["Objection possible until Friday 29 January", "2027-01-26"]]);
  expect([bot(school), labels().map((b) => b.label)]).toEqual([[line("remindersAdded", { lines: first })], [line("buttonRemindersUndo")]]);
  expect((await call({ action: "propose", proposal: 1, items: [form] })).text).toBe(line("remindersProposalShut"));
  // Undo stays past the day an unanswered proposal has.
  await jump("2027-01-14T12:00:00Z");
  await press(h, "reminders-proposal", line("buttonRemindersUndo"));
  expect([await all(h), bot(school)]).toEqual([[], [line("remindersUndone", { lines: first })]]);
}, 60_000);

test("[RM11][RM14] a proposal nobody presses adds nothing and closes after a day, and so does one answered with no", async () => {
  const { h, school, call, bot, on, jump } = await sams("2027-01-11T12:00:00Z");
  await on();
  await call({ action: "propose", items: [objection] });
  await press(h, "reminders-proposal", line("buttonRemindersNo"));
  await call({ action: "propose", items: [objection] });
  await h.run(2);
  await jump("2027-01-12T12:01:00Z");
  expect([bot(school), await all(h)]).toEqual([[line("remindersNo", { lines: first }), line("remindersExpired", { lines: first })], []]);
}, 60_000);

test("[RM11][RM12] a date whose printed weekday does not fit is not proposed, one already past posts nothing, and a message that brings a mail adds nothing by itself", async () => {
  const { h, school, sam, call } = await sams("2027-01-11T12:00:00Z");
  const wrong = { ...form, weekday: "thursday" }, said = line("remindersWrongDay", { what: "Form due", date: "2027-02-05", printed: "thursday", weekday: "friday" });
  expect(await call({ action: "propose", items: [wrong] })).toEqual({ text: said, refused: true });
  expect(await call({ action: "propose", items: [{ ...form, weekday: "Freitag" }] })).toEqual({ text: line("remindersBadWeekday"), refused: true });
  expect((await call({ action: "propose", items: [{ ...form, remind_on: "2027-01-10" }] })).refused).toBe(true);
  expect(await h.sql`select 1 from questions`).toHaveLength(0);
  expect((await call({ action: "propose", items: [objection, wrong] })).text).toBe(`${line("remindersProposed", { id: 1 })}\n${said}`);
  expect((await h.sql`select shows from questions`)[0].shows).toBe(line("remindersAskOne", { lines: first }));
  const ctx = await ownTurn(h, Number(school.id), sam);
  await h.sql`insert into files (message, ref, kind, name, size, whole) select max(id), 'mail-1', 'file', 'mail-1.txt', 1, true from messages`;
  expect(await tool(ctx, "reminders", { action: "add", text: SIGN, date: "2027-01-20", time: "9:00" })).toEqual({ text: line("remindersOutside"), refused: true });
}, 60_000);

test("[RM02][RM09] an agent is told the day, the time and the zone with each message, and which reminder a reply is about, and one that was removed does not come again", async () => {
  const { h, sam, school, call, bot, on, jump } = await sams("2027-01-04T12:00:00Z");
  await on();
  await call({ action: "add", text: SIGN, date: "2027-01-05", time: "18:00" });
  await jump("2027-01-05T17:00:00Z");
  const m = h.discord.messages.find((x) => x.content === comes(SIGN))!;
  h.discord.say(school.place, "111", "make it weekly", { replyTo: m.id });
  await h.run(6);
  const read = h.t.engines.calls().map((c) => c.stdin || c.args.join(" ")).join("\n");
  expect(read).toContain("[It is tuesday 2027-01-05, 18:00");
  // A paper that comes says what to do with its dates; words alone do not (RM15).
  expect(read).not.toContain(line("agentRemindersPaper"));
  const [paper] = await h.sql`insert into messages (chat, platform_id, person, kind, text, received_at) values (${school.id}, 'paper', ${sam}, 'person', '', ${h.t.clock.now()}) returning id`;
  await h.sql`insert into files (message, ref, kind, name) values (${paper.id}, 'f', 'photo', 'letter.jpg')`;
  const brought = await bringNow({ sql: h.sql, clock: h.t.clock, zone: "Europe/Berlin", most: 1000 }, school, { id: Number(paper.id), person: sam }, null, new AbortController().signal);
  expect(brought.lines).toContain(line("agentRemindersPaper"));
  expect(read).toContain("Europe/Berlin");
  expect(read).toContain(line("agentRemindersReply", { id: 1 }));
  // Removed in words meanwhile, its message brings nothing again.
  await call({ action: "remove", reminder: 1 });
  await press(h, "reminders-due", line("buttonReminderHour"));
  expect([bot(school).includes(line("reminderGone", { text: SIGN })), await all(h)]).toEqual([true, []]);
}, 60_000);

test("[RM01] the plugin's lines keep the catalog's rules", () => {
  expect(catalogProblems({ en: Object.fromEntries(Object.entries(REMINDER_LINES).map(([k, e]) => [k, e.en])) }, () => false)).toEqual([]);
});

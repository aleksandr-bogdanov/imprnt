import { afterEach, expect, test } from "bun:test";
import { saveWindow } from "../logins/state.ts";
import type { ChatRow } from "../chat/posts.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { said } from "../text/said.ts";
import type { Mailbox } from "./boxes.ts";
import { mailStatus } from "./check.ts";
import { mailHome, reads, verdict, type MailHome } from "./test-mail.ts";
import { mail, type FakeImap } from "./test-imap.ts";

afterEach(doneAll);

interface Set { h: MailHome; f: FakeImap; box: Mailbox; person: number; general: ChatRow; log: ChatRow; /** Moves the clock and lets the Hub do what is due. */ after(minutes: number): Promise<void>; warned(): Promise<string[]> }
async function set(answered = true): Promise<Set> {
  const h = await mailHome();
  const { id: person, discord } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  const { f, box } = await h.connect(person, "icloud", (f) => { f.folder("Flat"); f.put("INBOX", mail({ subject: "Old", id: "old" })); });
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  if (answered) await h.sql`update mailboxes set read_state = 'answered', saves = 'no'`;
  await h.start();
  await h.run(2);
  return { h, f, box, person, general: discord!, log,
    after: async (minutes) => { h.t.clock.advance(minutes * 60_000); await h.run(4); h.t.clock.advance(60_000); await h.run(1); },
    warned: async () => (await h.sql`select what from warnings where kind like 'mail-%' order by key` as { what: Parameters<typeof said>[0] }[]).map((w) => said(w.what)) };
}
/** The clock's own time, since the host's mails arrive on it here. */
const now = (h: MailHome) => h.t.clock.now();
const me = "me@example.org";

test("[ML43] once a day every mail the host received since is counted afresh against those reported, and one with no record is warned of by name and then reported", async () => {
  const { h, f, log, after, warned } = await set();
  reads(h, { One: verdict({ folder: 2 }), Two: verdict({ folder: 2 }) });
  await after(1);
  for (const s of ["One", "Two"]) f.put("INBOX", mail({ subject: s, id: s }), now(h));
  await after(6);
  expect((await mailStatus(h.sql))[0]).toMatchObject({ mailbox: me, received: 0, reported: 0, waiting: 0 });
  await after(6);
  // Its record is lost, and nothing in the folder changes at the host.
  await h.sql`delete from mails where subject = 'Two'`;
  await h.sql`update mailboxes set tried_at = ${now(h)}`;
  await after(24 * 60);
  expect((await mailStatus(h.sql))[0]).toMatchObject({ received: 2, reported: 1, waiting: 0 });
  expect(await warned()).toEqual([line("mailMissedWhat", { mailbox: me, n: 1, mails: "Office: Two" })]);
  await after(6);
  expect((await h.said("discord", log.place)).filter((t) => t.includes("Two")).length).toBe(2);
  await after(24 * 60);
  expect((await mailStatus(h.sql))[0]).toMatchObject({ received: 2, reported: 2, waiting: 0 });
  expect(await warned()).toEqual([]);
});

test("[ML44] a mail in the inbox for more than 2 hours is warned of with why, quiet hours aside, until it leaves", async () => {
  const { h, f, person, after, warned } = await set();
  reads(h, { Asks: verdict({ unsure: "folder" }), Odd: "no", Full: verdict({ folder: 2 }) });
  f.faults.push(...Array.from({ length: 40 }, () => ({ when: /^UID COPY/, how: "NO [OVERQUOTA] full" })));
  for (const s of ["Asks", "Odd", "Full"]) f.put("INBOX", mail({ subject: s, id: s }), now(h));
  await after(6);
  await after(100);
  expect(await warned()).toEqual([]);
  await after(30);
  const said2 = (reason: string) => line("mailInboxWhat", { mailbox: me, n: 1, time: line("mailHours", { n: 2 }), reason });
  expect((await warned()).sort()).toEqual([said2(line("mailWhyAsks")), said2(line("mailWhyNoVerdict")), said2(line("mailWhyHost", { reason: "NO [OVERQUOTA] full" }))].sort());
  f.faults.length = 0;
  await h.sql`update mails set asks = false, folder = 'Flat' where subject in ('Asks', 'Odd')`;
  await h.sql`update mails set state = 'reported', verdict = (select verdict from mails where subject = 'Asks') where subject = 'Odd'`;
  await after(6); await after(6);
  expect([f.in("INBOX"), await warned()]).toEqual([["Old"], []]);
  // A night of quiet hours is no lateness.
  await h.sql`update people set quiet = '00:00-23:59' where id = ${person}`;
  f.put("INBOX", mail({ subject: "Full", id: "night" }), now(h));
  await after(6); await after(600);
  expect(await warned()).toEqual([]);
});

test("[ML10] nothing warns of new mail that waits for the first proposal's answer", async () => {
  const { h, f, after, warned } = await set(false);
  reads(h, { One: verdict({ folder: 2 }) });
  f.put("INBOX", mail({ subject: "One" }), now(h));
  await after(6); await after(300);
  expect([f.in("INBOX"), await warned()]).toEqual([["Old", "One"], []]);
});

test("[ML45] a mailbox out of reach for an hour is warned of, a refused password is told once in General, and its mail is read once it is back", async () => {
  const { h, f, general, log, after, warned } = await set();
  reads(h, { One: verdict({ folder: 2 }) });
  const password = f.password;
  f.password = "another";
  f.put("INBOX", mail({ subject: "One" }), now(h));
  await after(6); await after(30);
  expect(await warned()).toEqual([]);
  await after(40); await after(10);
  expect((await warned())[0]).toStartWith(`${me} cannot be reached since `);
  const told = (await h.said("discord", general.place)).filter((t) => t.includes(line("mailRefusedLine", { host: "imap.mail.me.com", mailbox: me })));
  expect(told.length).toBe(1);
  f.password = password;
  await after(6);
  expect([await warned(), f.in("Flat"), (await h.said("discord", log.place)).length]).toEqual([[], ["One"], 1]);
});

test("[ML46] with its Mail chat gone, mail stays in the inbox and Status says why", async () => {
  const { h, f, log, after, warned } = await set();
  reads(h, { One: verdict({ folder: 2 }) });
  await h.sql`update mail_people set chat = null`;
  f.put("INBOX", mail({ subject: "One" }), now(h));
  await after(6);
  expect([f.in("INBOX"), await warned()]).toEqual([["Old", "One"], [line("mailNoChatWhat", { mailbox: me })]]);
  await h.sql`update mail_people set chat = ${log.id}`;
  await after(6);
  expect([f.in("Flat"), await warned()]).toEqual([["One"], []]);
});

test("[ML47] at the plan's background work threshold reading waits and the Mail chat names the mails once, while moves decided before go on", async () => {
  const { h, f, log, after } = await set();
  reads(h, { One: verdict({ folder: 2 }), Two: verdict({ folder: 2 }) });
  await h.sql`update people set quiet = '00:00-23:59'`;
  f.put("INBOX", mail({ subject: "One", id: "1" }), now(h));
  await after(6);
  await saveWindow(h.sql, "claude-code", "household", { name: "five_hour", used: 99, resets: new Date(now(h).getTime() + 3 * 3_600_000) } as never, now(h));
  await h.sql`update people set quiet = null`;
  f.put("INBOX", mail({ subject: "Two", id: "2" }), now(h));
  await after(6); await after(6);
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Old", "Two"], ["One"]]);
  const waits = (await h.said("discord", log.place)).filter((t) => t.startsWith(line("mailWaiting", { n: 1, mails: line("mailWaitingOne", { sender: "Office", subject: "Two" }), reason: "" }).trim()));
  expect(waits.length).toBe(1);
  await after(200);
  expect(f.in("Flat")).toEqual(["One", "Two"]);
});

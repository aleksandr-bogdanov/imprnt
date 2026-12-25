import { afterEach, expect, test } from "bun:test";
import { saveWindow } from "../../src/logins/state.ts";
import type { ChatRow } from "../../src/chat/posts.ts";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { said } from "../../src/text/said.ts";
import type { Mailbox } from "./boxes.ts";
import { mailStatus } from "./check.ts";
import { mailHome, reads, seen, verdict, type MailHome } from "./test-mail.ts";
import { mail, type FakeImap } from "./test-imap.ts";

afterEach(doneAll);

interface Set { h: MailHome; f: FakeImap; box: Mailbox; person: number; general: ChatRow; log: ChatRow; /** Moves the clock and lets the Hub do what is due. */ after(minutes: number): Promise<void>; warned(): Promise<string[]> }
async function set(answered = true): Promise<Set> {
  const h = await mailHome();
  const { id: person, discord } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  const { f, box } = await h.connect(person, "icloud", (f) => { f.folder("Flat"); f.put("INBOX", mail({ subject: "Old", id: "old" })); });
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  if (answered) await h.sql`update mailboxes set approved_at = connected_at - interval '1 second'`;
  await h.start();
  await h.run(2);
  return { h, f, box, person, general: discord!, log,
    after: async (minutes) => { h.t.clock.advance(minutes * 60_000); await h.run(4); h.t.clock.advance(60_000); await h.run(1); await seen(h); await h.run(1); },
    warned: async () => (await h.sql`select what from warnings where kind like 'mail-%' order by key` as { what: Parameters<typeof said>[0] }[]).map((w) => said(w.what)) };
}
/** The clock's own time, since the host's mails arrive on it here. */
const now = (h: MailHome) => h.t.clock.now();
const me = "me@example.org";

test("[ML43] once a day every mail the host received since is counted afresh against those told, and one with no record is warned of by its sender and then told", async () => {
  const { h, f, log, after, warned } = await set();
  reads(h, { One: verdict(), Two: verdict() });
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
  expect(await warned()).toEqual([line("mailMissedWhat", { mailbox: me, n: 1, mails: "office@example.com" })]);
  await after(6);
  // One, Two, and Two once more.
  expect((await h.said("discord", log.place)).filter((t) => t.includes("The office says hello.")).length).toBe(3);
  await after(24 * 60);
  expect((await mailStatus(h.sql))[0]).toMatchObject({ received: 2, reported: 2, waiting: 0 });
  expect(await warned()).toEqual([]);
});

test("[ML44] a mail not told for 2 hours is warned of with why, quiet hours aside; one that waits in the inbox is not", async () => {
  const { h, f, person, log, after, warned } = await set();
  reads(h, { Open: verdict({ asks: "act", by: null, say: "Do this." }), Late: verdict({ say: "Late one." }) });
  f.put("INBOX", mail({ subject: "Open", id: "1" }), now(h));
  await after(6); await after(180);
  expect(await warned()).toEqual([]);
  h.discord.failing = { status: 500, times: 100_000, channel: log.place! };
  f.put("INBOX", mail({ subject: "Late", id: "2" }), now(h));
  await after(6); await after(100);
  expect(await warned()).toEqual([]);
  await after(30);
  expect(await warned()).toEqual([line("mailUntoldWhat", { mailbox: me, n: 1, time: line("mailHours", { n: 2 }), reason: line("mailWhyUnposted") })]);
  h.discord.failing = null;
  await after(60);
  expect(await warned()).toEqual([]);
  // A night of quiet hours is no lateness.
  await h.sql`update people set quiet = '00:00-23:59' where id = ${person}`;
  await h.sql`update mails set reported_at = null, found_at = ${now(h)} where subject = 'Late'`;
  await h.sql`delete from mail_posts where mail = (select id from mails where subject = 'Late')`;
  await h.sql`update mails set state = 'told', answer = null where subject = 'Late'`;
  await after(600);
  expect(await warned()).toEqual([]);
});

test("[ML44] a mail its host will not move stays where it is, is warned of with the host's words, and goes once it can", async () => {
  const { h, f, after, warned } = await set();
  reads(h, { Full: verdict() });
  f.faults.push({ when: /^UID COPY/, how: "NO [OVERQUOTA] full", always: true });
  f.put("INBOX", mail({ subject: "Full", id: "3" }), now(h));
  await after(6); await after(6);
  expect([f.in("INBOX"), await warned()]).toEqual([["Old", "Full"], [line("mailUnfiledWhat", { mailbox: me, n: 1, reason: "NO [OVERQUOTA] full" })]]);
  f.faults.length = 0;
  await after(6); await after(6);
  expect([f.in("INBOX"), await warned()]).toEqual([["Old"], []]);
});

test("[ML45] a mailbox out of reach for an hour is warned of, a refused password is told once in General, and its mail is read once it is back", async () => {
  const { h, f, general, log, after, warned } = await set();
  reads(h, { One: verdict() });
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
  expect([await warned(), f.in("Archive"), (await h.said("discord", log.place)).filter((t) => t.includes("says hello")).length]).toEqual([[], ["One"], 1]);
});

test("[ML46] with its Mail chat gone, no mail is told or moved and Status says why", async () => {
  const { h, f, log, after, warned } = await set();
  reads(h, { One: verdict() });
  await h.sql`update mail_people set chat = null`;
  f.put("INBOX", mail({ subject: "One" }), now(h));
  await after(6);
  expect([f.in("INBOX"), await warned()]).toEqual([["Old", "One"], [line("mailNoChatWhat", { mailbox: me })]]);
  await h.sql`update mail_people set chat = ${log.id}`;
  await after(6);
  expect([f.in("Archive"), await warned()]).toEqual([["One"], []]);
});

test("[ML47] at the plan's background work threshold reading waits and the Mail chat names the mails once, while moves decided before go on", async () => {
  const { h, f, log, after } = await set();
  reads(h, { One: verdict(), Two: verdict() });
  await h.sql`update people set quiet = '00:00-23:59'`;
  f.put("INBOX", mail({ subject: "One", id: "1" }), now(h));
  await after(6);
  await saveWindow(h.sql, "claude-code", "household", { name: "five_hour", used: 99, resets: new Date(now(h).getTime() + 3 * 3_600_000) } as never, now(h));
  await h.sql`update people set quiet = null`;
  f.put("INBOX", mail({ subject: "Two", id: "2" }), now(h));
  await after(6); await after(6);
  expect([f.in("INBOX"), f.in("Archive")]).toEqual([["Old", "Two"], ["One"]]);
  const waits = (await h.said("discord", log.place)).filter((t) => t.startsWith(line("mailWaiting", { n: 1, senders: "office@example.com", reason: "" }).trim()));
  expect(waits.length).toBe(1);
  await after(200);
  expect(f.in("Archive")).toEqual(["One", "Two"]);
});

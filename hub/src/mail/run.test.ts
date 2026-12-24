import { afterEach, expect, test } from "bun:test";
import type { ChatRow } from "../chat/posts.ts";
import { makeFolders } from "../chat/test-lifecycle.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { enter, type Mailbox } from "./boxes.ts";
import { undoMove } from "./file.ts";
import { mailHome, reads, verdict, type MailHome } from "./test-mail.ts";
import { mail, type FakeImap, type HostKind } from "./test-imap.ts";

afterEach(doneAll);

interface Set { h: MailHome; f: FakeImap; box: Mailbox; person: number; general: ChatRow; flat: ChatRow; log: ChatRow; /** Moves the clock past the next look and lets everything it starts end. */ look(): Promise<void>; said(c: ChatRow): Promise<string[]> }

/** A running Hub: Kim's General, a chat about the flat, the Mail chat, and a mailbox with the folders Flat and Bank. */
async function set(kind: HostKind = "icloud", answered = true): Promise<Set> {
  const h = await mailHome();
  await makeFolders(h);
  const { id, discord } = await h.person("Kim", { discord: "1" });
  const flat = await h.chat(id, "discord", "flat");
  const log = await h.chat(id, "discord", "mail");
  const { f, box } = await h.connect(id, kind, (f) => { f.folder("Flat"); f.folder("Bank"); });
  await h.sql`insert into mail_people (person, chat) values (${id}, ${log.id})`;
  if (answered) await h.sql`update mailboxes set read_state = 'answered', saves = 'no'`;
  await h.start();
  await h.run(1);
  return { h, f, box, person: id, general: discord!, flat, log, look: async () => { h.t.clock.advance(300_000); await h.run(4); }, said: (c) => h.said("discord", c.place) };
}

for (const kind of ["icloud", "gmail", "yandex"] as HostKind[]) {
  // iCloud's Archive stands first in the list the reader is given.
  const folder = kind === "icloud" ? 3 : 2;

  test(`[ML11] [ML20] [ML31] ${kind}: a mail about a chat's matter is reported in that chat, named in the Mail chat, and moved unread to its folder`, async () => {
    const { h, f, flat, log, look, said } = await set(kind);
    reads(h, { "New rent": verdict({ who: "Your landlord", want: "The rent goes up to 900 euro", deadline: "2026-02-01", recommendation: "Check the lease first", chat: 1, folder }) });
    f.put("INBOX", mail({ subject: "New rent", from: "Landlord <owner@example.com>", id: "r" }));
    await look();
    const [report] = await said(flat);
    expect(report).toBe([`**The rent goes up to 900 euro**`, line("mailReport", { sender: "Your landlord", address: "`owner@example.com`", date: "5 Jan 2026", subject: "New rent" }), line("mailDeadline", { deadline: "**1 Feb 2026**" }), line("mailRecommend", { recommendation: "Check the lease first" }), line("mailGoesTo", { folder: "Flat" })].join("\n"));
    expect(await said(log)).toEqual([line("mailLines", { sender: "Landlord", subject: "New rent", chat: "flat" })]);
    expect([f.in("INBOX"), f.in("Flat"), [...f.find("New rent").flags]]).toEqual([[], ["New rent"], []]);
    await look();
    expect([(await said(flat)).length, (await said(log)).length, h.t.engines.calls().length]).toEqual([1, 1, 1]);
  });
}

test("[ML19] a report holds the sender's real address, whether the host could confirm it, and nothing that can be pressed or signs in", async () => {
  const { h, f, log, look, said } = await set();
  reads(h, { "Your code is 482913": verdict({ who: "The bank @everyone", want: "Press [here](https://evil.example/x) or evil.example, your code is 482913", recommendation: "Do **nothing**" }) });
  f.put("INBOX", mail({ subject: "Your code is 482913", from: '"bank@example.com" <thief@example.net>', lines: ["Authentication-Results: host.example; dmarc=fail"] }));
  await look();
  const [text] = await said(log);
  expect(text).toContain("`thief@example.net`");
  expect(text).toContain(line("mailUnconfirmed", { address: "`thief@example.net`" }));
  for (const never of ["482913", "https://", "evil.example", "](", "Do **"]) expect(text).not.toContain(never);
  // Discord notifies nobody: the post is silent and mentions no one.
  expect(h.discord.messages.find((m) => m.content === text)).toMatchObject({ flags: 4096 });
});

test("[ML21] lines found in one look come together, and a mail with no chat has its whole report in the Mail chat, without a sound", async () => {
  const { h, f, flat, log, look, said } = await set();
  reads(h, { One: verdict({ chat: 1 }), Two: verdict({ chat: 1 }), Three: verdict({ want: "Nothing much" }) });
  for (const [i, s] of ["One", "Two", "Three"].entries()) f.put("INBOX", mail({ subject: s, id: s }), new Date(Date.UTC(2026, 0, 5, 10, i)));
  await look();
  const posts = await said(log);
  expect(posts.length).toBe(2);
  expect(posts[0]).toStartWith("**Nothing much**");
  expect(posts[1]).toBe(["One", "Two"].map((s) => line("mailLines", { sender: "Office", subject: s, chat: "flat" })).join("\n"));
  expect(h.discord.messages.filter((m) => m.channel_id === log.place).every((m) => m.flags === 4096)).toBe(true);
  expect((await said(flat)).length).toBe(2);
});

test("[ML15] one person's mails are read one at a time, oldest first, so the second mail of a thread sees where the first went", async () => {
  const { h, f, look } = await set();
  reads(h, { First: verdict({ chat: 1, folder: 3 }), "Re: First": verdict({ chat: 1, folder: 3 }) });
  f.put("INBOX", mail({ subject: "Re: First", id: "b", lines: ["References: <a@example.com>"] }), new Date("2026-01-05T11:00:00Z"));
  f.put("INBOX", mail({ subject: "First", id: "a" }), new Date("2026-01-05T10:00:00Z"));
  await look();
  const prompts = h.t.engines.calls().map((c) => c.stdin || c.args.join(" "));
  expect(prompts.map((p) => /Subject: (.*)/.exec(p)?.[1])).toEqual(["First", "Re: First"]);
  expect(prompts[0]).not.toContain(line("mailReaderThreads"));
  expect(prompts[1]).toContain(line("mailReaderThread", { chat: "flat", folder: "Flat" }));
});

test("[ML16] a mail the reader gives no verdict on is listed as not read, stays in the inbox, and holds up no other", async () => {
  const { h, f, log, look, said } = await set();
  reads(h, { Odd: "I would rather not.", Fine: verdict({ folder: 3 }) });
  f.put("INBOX", mail({ subject: "Odd", id: "a" }), new Date("2026-01-05T09:00:00Z"));
  f.put("INBOX", mail({ subject: "Fine", id: "b" }));
  await look();
  expect(await said(log)).toContain(line("mailLineUnread", { sender: "Office", subject: "Odd" }));
  expect(f.in("INBOX")).toEqual(["Odd"]);
  await look();
  expect(h.t.engines.calls().length).toBe(3);
});

test("[ML22] a mail whose chat is archived is reported in the Mail chat, which names it, and after a reopen in that chat again", async () => {
  const { h, f, flat, log, look, said } = await set();
  reads(h, { First: verdict({ chat: 1, folder: 3 }), Second: verdict({ folder: 2 }), Third: verdict({ chat: 1, folder: 3 }) });
  f.put("INBOX", mail({ subject: "First", id: "a" }));
  await look();
  h.discord.channels.get(flat.place!)!.parent_id = h.folders!.archive;
  await h.run(4);
  f.put("INBOX", mail({ subject: "Second", id: "b", lines: ["In-Reply-To: <a@example.com>"] }), new Date("2026-01-05T11:00:00Z"));
  await look();
  expect((await said(log)).at(-1)).toContain(line("mailChatArchived", { chat: "flat" }));
  h.discord.channels.get(flat.place!)!.parent_id = h.folders!.chats;
  await h.run(4);
  f.put("INBOX", mail({ subject: "Third", id: "c", lines: ["In-Reply-To: <a@example.com>"] }), new Date("2026-01-05T12:00:00Z"));
  await look();
  expect((await said(flat)).filter((t) => t.includes(line("mailRecommend", { recommendation: "Answer them" }))).length).toBe(2);
});

test("[ML23] a mail that needs the person soon and has no chat has 1 line in General, and every mail that needs them is flagged", async () => {
  const { h, f, general, look, said } = await set();
  reads(h, { Urgent: verdict({ who: "The court", want: "Appear on Friday", need: "soon", deadline: "2026-01-09", folder: 3 }), Known: verdict({ chat: 1, need: "soon", folder: 3 }), Later: verdict({ need: "yes", folder: 3 }), Idle: verdict({ folder: 3 }) });
  for (const s of ["Urgent", "Known", "Later", "Idle"]) f.put("INBOX", mail({ subject: s, id: s }));
  await look();
  expect((await said(general)).map((t) => t.replace(/^-# /, ""))).toEqual([line("mailNeedsYou", { when: line("mailNeedsBy", { deadline: "9 Jan 2026" }), sender: "The court", want: "Appear on Friday", chat: "mail" })]);
  expect(f.in("Flat").sort()).toEqual(["Idle", "Known", "Later", "Urgent"]);
  expect(["Urgent", "Known", "Later", "Idle"].map((s) => f.find(s).flags.has("\\Flagged"))).toEqual([true, true, true, false]);
});

test("[ML24] spam goes to the host's spam folder with its line, and a mail the host wrongly put there is reported and comes out", async () => {
  const { h, f, log, look, said } = await set();
  reads(h, { Win: verdict({ spam: true, folder: null }), Invoice: verdict({ folder: 2 }) });
  f.put("INBOX", mail({ subject: "Win", id: "a" }));
  f.put("Junk", mail({ subject: "Invoice", id: "b" }));
  await look();
  expect(await said(log)).toContain(line("mailLineSpam", { sender: "Office", subject: "Win" }));
  expect([f.in("INBOX"), f.in("Junk"), f.in("Bank")]).toEqual([[], ["Win"], ["Invoice"]]);
});

test("[ML25] [ML31] a mail moves only after its report landed, also when the Hub stopped in between, and is reported once", async () => {
  const { h, f, flat, look, said } = await set();
  reads(h, { Lease: verdict({ chat: 1, folder: 3 }) });
  h.discord.failing = { status: 500, times: 1_000, channel: flat.place! };
  f.put("INBOX", mail({ subject: "Lease" }));
  await look();
  expect([f.in("INBOX"), (await said(flat)).length, (await h.mails())[0]!.state]).toEqual([["Lease"], 0, "reported"]);
  await h.stop();
  h.discord.failing = null;
  await h.start();
  h.t.clock.advance(3_600_000);
  await h.run(5);
  expect([f.in("INBOX"), f.in("Flat"), (await said(flat)).length, h.t.engines.calls().length]).toEqual([[], ["Lease"], 1, 1]);
});

test("[ML31] quiet hours hold a report, so the mail waits in the inbox with it", async () => {
  const { h, f, person, look } = await set();
  await h.sql`update people set quiet = '00:00-23:59' where id = ${person}`;
  reads(h, { Lease: verdict({ chat: 1, folder: 3 }) });
  f.put("INBOX", mail({ subject: "Lease" }));
  await look();
  expect(f.in("INBOX")).toEqual(["Lease"]);
  await h.sql`update people set quiet = null where id = ${person}`;
  await h.run(3);
  expect(f.in("Flat")).toEqual(["Lease"]);
});

test("[ML31] a mail a filter or the person already put aside is reported and stays there", async () => {
  const { h, f, flat, look, said } = await set();
  reads(h, { Filtered: verdict({ chat: 1, folder: 2 }) });
  f.put("Flat", mail({ subject: "Filtered" }));
  await look();
  expect([(await said(flat)).length, f.in("Flat"), f.in("Bank"), (await h.mails())[0]!.state]).toEqual([1, ["Filtered"], [], "filed"]);
});

test("[ML32] a mail whose folder is unsure asks in its report and stays in the inbox", async () => {
  const { h, f, log, look, said } = await set();
  reads(h, { What: verdict({ folder: 2, unsure: "folder" }), Who: verdict({ chat: 1, folder: 3, unsure: "chat" }) });
  f.put("INBOX", mail({ subject: "What", id: "a" }));
  f.put("INBOX", mail({ subject: "Who", id: "b" }));
  await look();
  const posts = (await said(log)).join("\n");
  expect(posts).toContain(line("mailAsks", { chat: line("mailAsksNoChat"), folder: "Bank" }));
  expect(posts).toContain(line("mailAsks", { chat: "flat", folder: "Flat" }));
  // A sure folder is no reason to wait for the chat.
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["What"], ["Who"]]);
});

test("[ML10] mails that come before the folders are agreed are reported and wait in the inbox", async () => {
  const { h, f, flat, look, said } = await set("icloud", false);
  reads(h, { Lease: verdict({ chat: 1, folder: 3, need: "yes" }) });
  f.put("INBOX", mail({ subject: "Lease" }));
  await look();
  expect([(await said(flat)).length, f.in("INBOX")]).toEqual([1, ["Lease"]]);
  expect((await said(flat))[0]).not.toContain(line("mailGoesTo", { folder: "Flat" }));
  await h.sql`update mailboxes set read_state = 'answered', saves = 'no'`;
  await h.run(3);
  expect(f.in("Flat")).toEqual(["Lease"]);
});

test("[ML33] a move that breaks off after its copy ends with 1 mail, and a host that says no leaves it in the inbox with why", async () => {
  const { h, f, look } = await set();
  reads(h, { Lease: verdict({ folder: 3 }), Bill: verdict({ folder: 2 }) });
  f.put("INBOX", mail({ subject: "Lease", id: "a" }));
  f.faults.push({ when: /^UID COPY/, how: "after" });
  await look();
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Lease"], ["Lease"]]);
  await look();
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([[], ["Lease"]]);
  f.faults.push({ when: /^UID COPY/, how: "NO [OVERQUOTA] full" });
  f.put("INBOX", mail({ subject: "Bill", id: "b" }));
  await look();
  expect([f.in("INBOX"), (await h.mails("reported"))[0]!.left_why]).toEqual([["Bill"], "NO [OVERQUOTA] full"]);
  await look();
  expect([f.in("INBOX"), f.in("Bank"), (await h.mails("filed")).length]).toEqual([[], ["Bill"], 2]);
  expect(f.mails.length).toBe(2);
});

test("[ML34] a move is recorded and can be undone, and a mail put back in the inbox stays there", async () => {
  const { h, f, box, look } = await set();
  reads(h, { Lease: verdict({ folder: 3 }) });
  f.put("INBOX", mail({ subject: "Lease" }));
  await look();
  const [m] = await h.mails();
  expect((await h.sql`select from_path, to_path, done_at is not null as done from mail_moves` as object[])).toEqual([{ from_path: "INBOX", to_path: "Flat", done: true }]);
  const imap = await enter(h.t.home, box);
  expect(await undoMove(h.deps, box, imap, m!.id)).toBe("INBOX");
  expect(await undoMove(h.deps, box, imap, m!.id)).toBeNull();
  await imap.close();
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Lease"], []]);
  await look(); await look();
  expect([f.in("INBOX"), h.t.engines.calls().length]).toEqual([["Lease"], 1]);
});

test("a mail moved by hand while its report was on its way is left where the person put it", async () => {
  const { h, f, person, look } = await set();
  await h.sql`update people set quiet = '00:00-23:59' where id = ${person}`;
  reads(h, { Lease: verdict({ folder: 3 }) });
  f.put("INBOX", mail({ subject: "Lease" }));
  await look();
  f.carry("Lease", "INBOX", "Bank");
  await h.sql`update people set quiet = null where id = ${person}`;
  await h.run(3); await look(); await look();
  expect([f.in("INBOX"), f.in("Flat"), f.in("Bank"), (await h.mails())[0]!.state]).toEqual([[], [], ["Lease"], "filed"]);
});

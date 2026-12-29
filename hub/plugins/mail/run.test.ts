import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { dayIn, addDays } from "./rules.ts";
import { lists, mailSet, reads, verdict, over } from "./test-mail.ts";
import { mail, type HostKind } from "./test-imap.ts";

afterEach(doneAll);

for (const kind of ["icloud", "gmail", "yandex"] as HostKind[]) test(`[ML11] [ML20] [ML31] ${kind}: a mail of a chat's matter is told in that chat alone, and rests unread in that chat's folder`, async () => {
  const { h, f, box, person, flat, log, look, comes, said, posted } = await mailSet(kind);
  await lists(h, box, flat, "Lease");
  reads(h, { "New rent": verdict({ matter: 1, say: "The landlord raised the rent to 900 euro." }) });
  comes("New rent");
  await look();
  expect(await said(flat)).toEqual(["The landlord raised the rent to 900 euro."]);
  expect(await said(log)).toEqual([]);
  await look();
  expect([f.in("INBOX"), f.in("Lease"), [...f.find("New rent").flags]]).toEqual([[], ["New rent"], []]);
  expect([(await said(flat)).length, h.t.engines.calls().length]).toEqual([1, 1]);
});

test("[ML21] every mail has 1 line, each in a message of its own", async () => {
  const { h, log, look, comes, said, posted } = await mailSet();
  const ad = (say: string) => verdict({ asks: "nothing", kind: "advert", say });
  reads(h, { One: verdict({ say: "First thing." }), Two: verdict({ say: "Second thing." }), Shoes: ad("Shoes are cheap."), Hats: ad("Hats are cheap.") });
  comes("One"); comes("Two"); comes("Shoes", { from: "Shoe Shop <news@example.com>" });
  await look();
  expect(await said(log)).toEqual(["First thing.", "Second thing.", "Shoes are cheap."]);
  comes("Hats", { from: "Hat Shop <hats@example.com>" });
  await look();
  expect((await said(log)).at(-1)).toBe("Hats are cheap.");
  // A message that comes without a sound carries a flag for it: whoever wants quiet mutes the chat.
  expect(h.discord.messages.filter((m) => m.flags === 4096)).toEqual([]);
});

test("[ML23] a mail to act on now pings in General after 1 more look, once more after 3 days, and then never again; it stays flagged until Done", async () => {
  const { h, f, general, log, look, days, comes, said, posted, presses } = await mailSet();
  reads(h, { Pay: verdict({ asks: "act", by: "now", kind: "receipt", say: "The power firm wants 80 euro, overdue." }) });
  comes("Pay");
  await look();
  expect(posted(general)).toEqual([]);
  await look();
  expect(posted(general)).toEqual(["The power firm wants 80 euro, overdue."]);
  // The Mail chat is its home, and keeps its own buttons.
  expect(await said(log)).toEqual(["The power firm wants 80 euro, overdue."]);
  expect([f.in("INBOX"), [...f.find("Pay").flags]]).toEqual([["Pay"], ["\\Flagged"]]);
  await days(3);
  expect(posted(general)).toEqual([over(line("mailQAgain", { line: "The power firm wants 80 euro, overdue." })), line("mailStill", { line: "The power firm wants 80 euro, overdue." })]);
  await days(6);
  expect(posted(general).length).toBe(2);
  await presses(general, "Still open", line("buttonMailSkip"));
  expect(posted(general).at(-1)).toBe(over(line("mailQSkipped", { line: `Reply\n${line("mailStill", { line: "The power firm wants 80 euro, overdue." })}` })));
  expect(await said(log)).toEqual([over(line("mailQSkipped", { line: "Reply\nThe power firm wants 80 euro, overdue." }))]);
  expect([f.in("INBOX"), f.in("Receipts"), [...f.find("Pay").flags]]).toEqual([[], ["Pay"], []]);
});

test("[ML23] a later day pings a week before and on its eve, in the matter's chat, at 9 in the morning; and the mail stays after its day until its person is done", async () => {
  const { h, f, flat, general, look, days, comes, said, posted, presses } = await mailSet();
  const by = addDays(dayIn(h.t.clock.now(), "UTC"), 20);
  reads(h, { Lease: verdict({ asks: "act", by, matter: 1, say: "Sign the lease." }) });
  comes("Lease");
  await look(2);
  expect(await said(flat)).toEqual(["Sign the lease."]);
  await days(12);
  expect(posted(flat)).toEqual(["Sign the lease."]);
  await days(1);
  expect(posted(flat)).toEqual([over(line("mailQAgain", { line: "Sign the lease." })), "Sign the lease."]);
  await days(6);
  expect(posted(flat).length).toBe(3);
  await days(7);
  expect([f.in("INBOX"), posted(flat).length]).toEqual([["Lease"], 3]);
  await days(35);
  expect([f.in("INBOX"), posted(flat).length]).toEqual([["Lease"], 3]);
  await presses(flat, "Sign the lease.", line("buttonMailSkip"));
  await look();
  expect([f.in("INBOX"), f.in("Seen"), posted(general)]).toEqual([[], ["Lease"], []]);
});

test("[ML21] a mail whose sound comes first in its matter's chat is told there once with what adds to it, and nowhere else", async () => {
  const { h, person, flat, log, look, comes, said, posted } = await mailSet();
  await h.sql`update people set quiet = '00:00-23:59' where id = ${person}`;
  reads(h, { Pay: verdict({ asks: "act", by: "now", matter: 1, say: "Pay now." }), More: verdict({ asks: "know", kind: "notice", matter: 1, joins: 1, effect: "adds", say: "More on it." }) });
  comes("Pay"); comes("More");
  await look(4);
  expect([await said(flat), await said(log)]).toEqual([[], []]);
  await h.sql`update people set quiet = null where id = ${person}`;
  await look(3);
  expect([await said(flat), posted(flat), await said(log)]).toEqual([["Pay now.\nMore on it."], ["Pay now.\nMore on it."], []]);
  expect((await h.sql`select 1 from mails where reported_at is null`).length).toBe(0);
});

test("[ML23] pings wait out quiet hours", async () => {
  const { h, person, general, look, comes, posted } = await mailSet();
  await h.sql`update people set quiet = '00:00-23:59' where id = ${person}`;
  reads(h, { Pay: verdict({ asks: "act", by: "now", say: "Pay now." }) });
  comes("Pay");
  await look(3);
  expect(posted(general)).toEqual([]);
  await h.sql`update people set quiet = null where id = ${person}`;
  await look();
  expect(posted(general)).toEqual(["Pay now."]);
});

test("[ML22] mails of one matter are told as one: what adds waits with it, what settles it ends it before it ever pings", async () => {
  const { h, f, general, log, look, comes, said, posted } = await mailSet();
  reads(h, { Bounced: verdict({ asks: "act", by: "now", kind: "notice", say: "A debit of 30 euro bounced." }), Again: verdict({ asks: "know", kind: "notice", joins: 1, effect: "adds", say: "The second try bounced too." }), Paid: verdict({ asks: "nothing", kind: "receipt", joins: 1, effect: "closes", say: "The 30 euro are paid." }) });
  comes("Bounced"); comes("Again");
  await look(2);
  expect(posted(general)).toEqual(["A debit of 30 euro bounced.\nThe second try bounced too."]);
  expect(f.in("INBOX")).toEqual(["Bounced", "Again"]);
  comes("Paid");
  await look();
  expect(posted(general)).toEqual([over(line("mailQClosed", { line: "A debit of 30 euro bounced.\nThe second try bounced too." }))]);
  await look();
  expect([f.in("INBOX"), f.in("Receipts"), f.in("Seen").sort()]).toEqual([[], ["Paid"], ["Again", "Bounced"]]);

  reads(h, { Request: verdict({ asks: "act", by: "now", say: "Send 5 euro." }), Settled: verdict({ asks: "nothing", kind: "receipt", joins: 1, effect: "closes", say: "The 5 euro came." }) });
  comes("Request");
  await look();
  comes("Settled");
  await look(3);
  expect(posted(general).length).toBe(1);
  expect((await said(log)).join("\n")).toContain("The 5 euro came.");
});

test("[ML22] a sender nobody proved closes nothing", async () => {
  const { h, f, look, comes } = await mailSet();
  reads(h, { Bill: verdict({ asks: "act", by: "now", say: "Pay 80 euro." }), Paid: verdict({ kind: "receipt", joins: 1, effect: "closes", say: "It is paid." }) });
  comes("Bill");
  await look();
  comes("Paid", { lines: [] });
  await look();
  expect(f.in("INBOX")).toEqual(["Bill"]);
});

test("[ML23] an answer the person sent, and their own hand, end a stay; a mail they put back stays", async () => {
  const { h, f, log, look, comes, said } = await mailSet();
  const ask = (say: string) => verdict({ asks: "act", by: null, say });
  reads(h, { Asks: ask("Ann asks for an answer."), Moved: ask("Bob asks too."), Back: verdict({ say: "Nothing much." }) });
  comes("Asks"); comes("Moved"); comes("Back");
  await look(2);
  expect([f.in("INBOX"), f.in("Seen")]).toEqual([["Asks", "Moved"], ["Back"]]);
  f.put("Sent Messages", mail({ subject: "Re: Asks", id: "re", from: "me@example.org", lines: ["In-Reply-To: <Asks@example.com>"] }), h.t.clock.now(), { sent: true });
  f.carry("Moved", "INBOX", "Junk");
  f.carry("Back", "Seen", "INBOX");
  await look(3);
  expect(await said(log)).toContain(over(line("mailQAnswered", { line: "Ann asks for an answer." })));
  expect([f.in("INBOX"), f.in("Junk"), f.in("Seen")]).toEqual([["Back"], ["Moved"], ["Asks"]]);
});

test("[ML32] a mail in the wrong chat goes to the one picked in its menu, and the reader learns; unsure of the mail it says so first", async () => {
  const { h, flat, bank, log, look, comes, said, presses, prompts, use } = await mailSet("icloud", { waits: true });
  reads(h, { Keys: verdict({ say: "The keys are ready." }), Odd: verdict({ sure: "mail", say: "Something about a course." }), "Keys again": verdict({ matter: 1, say: "Again." }) });
  comes("Keys"); comes("Odd");
  await look(2);
  expect(await said(log)).toEqual(expect.arrayContaining(["The keys are ready.", `${line("mailDoubt")} Something about a course.`]));
  const menu = h.discord.messages.find((x) => x.channel_id === log.place && x.content.startsWith("The keys are ready."))!.components!.flatMap((r: any) => r.components).find((c: any) => c.type === 3);
  expect([menu.placeholder, menu.options.map((o: any) => o.label)]).toEqual([line("menuMailChat"), ["#bank", "#flat", "Newsletters", "Receipts", "Seen"]]);
  await presses(log, "The keys are ready.", "#bank");
  expect([await said(bank), (await said(log)).some((t) => t === over(line("mailQElsewhere", { chat: "#bank", line: "The keys are ready." })))]).toEqual([["The keys are ready."], true]);
  // Wrong once more, from there on.
  await presses(bank, "The keys are ready.", "#flat");
  expect(await said(flat)).toEqual(["The keys are ready."]);
  comes("Keys again");
  await look();
  const says = line("mailCaseMatter", { matter: "flat" });
  expect(prompts().filter((p) => p.includes("Subject: Keys again")).at(-1)).toContain(says);
  expect((await use({ action: "words" })).text).toContain(says);
});

test("[ML32] a mail with no chat goes to the folder picked in its menu once it is done with, in the message it has, and one told in a chat leaves that chat", async () => {
  const { h, f, flat, log, look, comes, said, presses, prompts } = await mailSet("icloud", { waits: true });
  reads(h, { Letter: verdict({ asks: "nothing", kind: "advert", say: "A letter about soil." }), Wrong: verdict({ matter: 1, say: "Wrongly here." }), "Letter two": verdict({ say: "Another." }) });
  comes("Letter"); comes("Wrong"); await look(2);
  await presses(log, "A letter about soil.", "Newsletters"); await look();
  const own = h.discord.messages.filter((x) => x.channel_id === log.place && x.content.startsWith("A letter about soil.")), menu = own.at(-1)!.components!.flatMap((r: any) => r.components).find((c: any) => c.type === 3);
  expect([own.length, menu.placeholder, f.in("INBOX").length]).toEqual([1, line("menuMailMoves", { folder: "Newsletters" }), 2]);
  await presses(log, "A letter about soil.", line("buttonMailDone"));
  await presses(flat, "Wrongly here.", "Receipts"); await look();
  expect([f.in("Newsletters"), f.in("INBOX")]).toEqual([["Letter"], ["Wrong"]]);
  expect((await said(flat)).at(-1)).toBe(over(line("mailQElsewhere", { chat: "Receipts", line: "Wrongly here." })));
  await presses(log, "Wrongly here.", line("buttonMailDone")); await look();
  expect(f.in("Receipts")).toEqual(["Wrong"]);
  comes("Letter two"); await look();
  expect(prompts().at(-1)).toContain(line("mailCaseNewsletters"));
}, 60_000);

test("[ML16] an answer in no form is asked for once more, read again after the next look, then the mail is told as not read, with its sender and title, and stays", async () => {
  const { h, f, log, look, comes, said, prompts } = await mailSet();
  reads(h, { "Your code 482913": "I would rather not.", Fine: verdict({ say: "All fine." }) });
  comes("Your code 482913"); comes("Fine");
  await look(3);
  await look(3);
  const told = (await said(log)).join("\n");
  expect(told).toContain(line("mailUnread", { address: "office@example.com", date: "" }).split(",")[0]!);
  expect(told).toContain("All fine.");
  expect(told).toContain("**Title:** Your code 482913");
  expect([f.in("INBOX"), prompts().length]).toEqual([["Your code 482913"], 5]);
  expect(prompts().filter((p) => p.includes(line("mailReaderAgain", { fields: "JSON" }))).length).toBe(2);
});

test("[ML25] [ML31] a mail leaves only after its line landed, also when the Hub stopped in between, and is told once", async () => {
  const { h, f, log, look, comes, said } = await mailSet();
  reads(h, { Lease: verdict({ say: "The lease is signed." }) });
  h.discord.failing = { status: 500, times: 1_000, channel: log.place! };
  comes("Lease");
  await look(2);
  expect([f.in("INBOX"), await said(log)]).toEqual([["Lease"], []]);
  await h.stop();
  h.discord.failing = null;
  await h.start();
  h.t.clock.advance(3_600_000);
  await h.run(6);
  await look();
  expect([f.in("INBOX"), f.in("Seen"), await said(log), h.t.engines.calls().length]).toEqual([[], ["Lease"], ["The lease is signed."], 1]);
});

test("[ML08] while filing is off mail is told and nothing moves", async () => {
  const { h, f, log, look, comes, said } = await mailSet("icloud", { files: false });
  reads(h, { Lease: verdict({ say: "The lease is signed." }) });
  comes("Lease");
  await look(2);
  expect([f.in("INBOX"), await said(log)]).toEqual([["Lease"], ["The lease is signed."]]);
  expect(f.commands.some((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c))).toBe(false);
});

test("[ML58] 1 pinned message lists what is open, the soonest first, and is edited in place", async () => {
  const { h, log, look, comes, said, posted, presses, general } = await mailSet();
  const by = addDays(dayIn(h.t.clock.now(), "UTC"), 30);
  reads(h, { Later: verdict({ asks: "act", by, say: "Renew the pass." }), Now: verdict({ asks: "act", by: "now", say: "Call the office." }) });
  comes("Later"); comes("Now");
  await look(2);
  const board = async () => h.discord.messages.filter((m) => m.channel_id === log.place && m.content.startsWith("Open now:")).map((m) => m.content.split("\n").slice(0, -1));
  const shown = await board();
  expect(shown.at(-1)![1]).toBe(line("mailBoardNow", { line: "Call the office." }));
  expect(shown.at(-1)![2]).toContain("Renew the pass.");
  await presses(general, "Call the office.", line("buttonMailSkip"));
  await look();
  expect((await board()).at(-1)!.length).toBe(2);
  expect((await board()).length).toBe(shown.length);
  expect(h.discord.pins.length).toBe(1);
  void said;
});

test("[ML48] [ML28] a folder the mailbox has already, also one inside another, is a matter's or takes 1 mail by its whole name", async () => {
  const { h, f, look, comes, use, id } = await mailSet("other", { setUp: (f) => { f.folder("Home.Bills & co"); f.folder("Home.Car"); } });
  expect((await use({ action: "matter", folder: "Home.Bills", says: "the power firm" })).text).toBe(line("mailBadFolder"));
  expect((await use({ action: "matter", folder: "Home.Bills & co", says: "the power firm" })).refused).toBe(false);
  reads(h, { Power: verdict({ matter: 3, say: "The power bill." }), Tyres: verdict({ say: "New tyres." }) });
  comes("Power"); comes("Tyres");
  await look(3);
  expect(f.in("INBOX.Home.Bills &- co")).toEqual(["Power"]);
  expect((await use({ action: "move", mail: await id("Tyres"), folder: "Nowhere" })).text).toContain("Home.Car");
  expect((await use({ action: "move", mail: await id("Tyres"), folder: "home.car" })).refused).toBe(false);
  await look();
  expect(f.in("INBOX.Home.Car")).toEqual(["Tyres"]);
});

test("[ML22] [ML19] [ML66] at a host whose check the Hub cannot read no line doubts a sender, the very same address settles an open mail, but never a warning, and there is no Reply where the Hub cannot send", async () => {
  const { h, log, look, comes, said, presses, prompts } = await mailSet("other");
  const closes = (joins: number, say: string) => verdict({ kind: "receipt", joins, effect: "closes", say });
  reads(h, {
    Bill: verdict({ asks: "act", by: "2027-06-01", needs: "reply", kind: "receipt", say: "Pay the bill." }), Bank: verdict({ asks: "act", by: "2027-07-01", kind: "receipt", bank: true, say: "New account." }),
    Stranger: closes(2, "Paid, says a stranger."), Same: closes(2, "Paid."), Settled: closes(1, "The account is fine."),
  });
  const open = async () => (await h.mails()).filter((m) => m.live === "act").map((m) => m.subject);
  comes("Bill"); await look(); comes("Bank"); await look();
  await expect(presses(log, "Pay the bill.", line("buttonMailReply"))).rejects.toThrow("no button");
  comes("Stranger", { from: "Other <other@example.com>" }); await look();
  expect(await open()).toEqual(["Bill", "Bank"]);
  comes("Same"); await look();
  expect(await open()).toEqual(["Bank"]);
  comes("Settled"); await look();
  expect(await open()).toEqual(["Bank"]);
  expect((await said(log)).join("\n") + prompts().join("\n")).not.toMatch(/Nobody proved|could not confirm/);
});

test("[ML48] [ML49] a folder needs no chat: its mail is told like mail with none, bills rest there too, and forgetting it moves nothing", async () => {
  const { h, f, flat, general, log, look, comes, said, posted, use, prompts, presses } = await mailSet("icloud", { unlisted: true });
  // Its name alone says enough.
  expect((await use({ action: "matter", folder: "Garden" })).refused).toBe(false);
  const set = await use({ action: "matter", folder: "Garden", says: "the allotment and its club, no seed shops" }, flat);
  expect(set.text).toContain("Garden: ");
  reads(h, { Fee: verdict({ asks: "act", by: "now", kind: "receipt", matter: 1, say: "The club wants its yearly fee." }), Minutes: verdict({ matter: 1, say: "The club's minutes." }), Where: verdict({ say: "A key for the shed." }) });
  comes("Fee"); comes("Minutes"); comes("Where");
  await look(2);
  expect(prompts()[0]).toContain("| 1: Garden Takes only: the allotment and its club, no seed shops");
  expect([await said(flat), posted(general)]).toEqual([[], ["The club wants its yearly fee."]]);
  expect((await said(log)).join("\n")).toContain("The club's minutes.");
  await presses(general, "yearly fee", line("buttonMailSkip"));
  await presses(log, "A key for the shed.", "Garden");
  await look();
  expect([f.in("INBOX"), f.in("Garden").sort()]).toEqual([[], ["Fee", "Minutes", "Where"]]);
  expect((await use({ action: "matters" })).text).toContain("Garden");
  expect(await use({ action: "unmatter", folder: "garden" })).toEqual({ text: line("mailTakesDropped"), refused: false });
  await look(2);
  expect(f.in("Garden").length).toBe(3);
  expect((await use({ action: "matters" })).text).toBe(line("mailTakesNone"));
});

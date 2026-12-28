import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../../src/test-home.ts";
import { ADMIN_LOGIN } from "../../src/home.ts";
import { connect } from "../../src/store/postgres.ts";
import { line } from "../../src/text/catalog.ts";
import { mailView } from "./board.ts";
import { accountOf, connectMailbox, HOSTS, setFiling, setMarkRead } from "./boxes.ts";
import { MAIL_SCHEMA } from "./schema.ts";
import { mail, multipart } from "./test-imap.ts";
import { mailSet, PROVEN, reads, verdict, type MailHome, type MailSet } from "./test-mail.ts";

// What a mailbox's host may do wrong, and what a person may do meanwhile, with nothing lost, told twice or moved wrongly.

afterEach(doneAll);

const warned = async (h: MailHome): Promise<string[]> => (await h.sql`select kind from warnings where kind like 'mail-%' order by kind` as { kind: string }[]).map((w) => w.kind);
const row = async (h: MailHome, s: string) => (await h.sql`select state, live, ended, reported_at is not null as told from mails where subject = ${s}` as { state: string; live: string | null; ended: string | null; told: boolean }[])[0]!;
const writes = (s: MailSet) => s.f.commands.filter((c) => /^(SELECT|CREATE|UID (STORE|COPY|MOVE|EXPUNGE))/.test(c));

test("[ML16] a mail that breaks the line, or whose structure never comes, is told as not read, and the rest go on", async () => {
  for (const how of ["before", "OK done"]) {
    const { h, f, look, comes, said, log } = await mailSet();
    reads(h, { Good: verdict({ say: "Good one." }) });
    f.faults.push({ when: /^UID FETCH 1 \(UID BODYSTRUCTURE/, how, always: true });
    comes("Bad"); h.t.clock.advance(1_000); comes("Good");
    await look(3);
    expect((await said(log)).filter((t) => t === "Good one.").length).toBe(1);
    expect((await said(log)).filter((t) => t.startsWith("I could not read a mail from office@example.com")).length).toBe(1);
    expect([await row(h, "Bad"), f.in("Seen"), await warned(h)]).toMatchObject([{ state: "unread", told: true }, ["Good"], []]);
  }
}, 60_000);

test("[ML63] a header refused for a moment is asked for again, and the mail is read and told", async () => {
  const { h, f, look, comes, said, log } = await mailSet();
  reads(h, { Bill: verdict({ say: "Pay the bill." }) });
  for (let i = 0; i < 2; i++) f.faults.push({ when: /^UID FETCH 1 \(UID FLAGS INTERNALDATE/, how: "NO try later" });
  comes("Bill");
  await look();
  expect(await said(log)).toEqual([]);
  await look(3);
  expect([await said(log), f.in("Seen")]).toEqual([["Pay the bill."], ["Bill"]]);
});

test("[ML63] an answer with folders or mails left out changes no record, and the mail is told once it is whole", async () => {
  const { h, f, look, comes, said, log } = await mailSet();
  reads(h, { Open: verdict({ asks: "act", by: null, say: "Do this." }), Missed: verdict({ say: "Missed." }) });
  comes("Open"); await look(2);
  f.faults.push({ when: /^LIST/, how: "OK done" }); await look();
  f.unkind = { hides: ["Seen"] }; await look();
  f.unkind = { short: true }; comes("Missed"); await look(2);
  expect(await row(h, "Open")).toMatchObject({ live: "act", ended: null });
  f.unkind = {}; await look(3);
  expect([await row(h, "Open"), (await said(log)).filter((t) => t === "Missed.").length]).toMatchObject([{ live: "act", ended: null }, 1]);
});

test("[ML43] a mail its host names and never gives is counted as received", async () => {
  const { h, f, look, days, comes } = await mailSet();
  reads(h, { Other: verdict() });
  f.unkind = { omits: ["Bill"] };
  comes("Bill"); comes("Other");
  await look(); await days(1);
  expect((await h.sql`select received from mailboxes` as { received: number }[])[0]!.received).toBe(2);
});

test("[ML63] a folder that does not open is named in a warning and holds up no other", async () => {
  const { h, f, look, comes, said, log } = await mailSet("icloud", { setUp: (f) => f.folder("Shared") });
  reads(h, { Bill: verdict({ say: "Pay the bill." }) });
  f.faults.push({ when: /^STATUS "Shared"/, how: "NO cannot open", always: true });
  comes("Bill"); await look(3);
  expect([await said(log), f.in("Seen"), await warned(h)]).toEqual([["Pay the bill."], ["Bill"], ["mail-folder"]]);
  f.faults.length = 0;
  await look(2);
  expect(await warned(h)).toEqual([]);
});

test("[ML33] a copy its host changed or shows late is 1 copy and 1 line, also after the folder is numbered afresh", async () => {
  for (const unkind of [{ stamps: true }, { stamps: true, mute: true }, { stamps: true, late: 40 }, { late: 40, mute: true }]) {
    const { h, f, look, comes, said, log } = await mailSet();
    f.unkind = unkind;
    reads(h, { Rent: verdict({ say: "Rent is paid." }) });
    comes("Rent"); await look(6);
    f.renumber("Seen"); await look(2);
    expect([f.in("INBOX"), f.in("Seen"), (await said(log)).filter((t) => t === "Rent is paid.").length, f.commands.filter((c) => c.startsWith("UID COPY")).length]).toEqual([[], ["Rent"], 1, 1]);
  }
}, 60_000);

test("[ML33] a move that broke off, and then its person moved the mail: 1 is left, where they put it", async () => {
  for (const mute of [false, true]) {
    const { h, f, look, comes } = await mailSet("icloud", { setUp: (f) => f.folder("Taxes") });
    f.unkind = { mute };
    reads(h, { Rent: verdict() });
    f.faults.push({ when: /^UID STORE/, how: "before" });
    comes("Rent"); await look();
    expect([f.in("INBOX"), f.in("Seen")]).toEqual([["Rent"], ["Rent"]]);
    f.carry("Rent", "INBOX", "Taxes"); await look(3);
    expect([f.in("INBOX"), f.in("Seen"), f.in("Taxes")]).toEqual([[], [], ["Rent"]]);
  }
}, 30_000);

test("[ML08] while filing is off nothing is written in the mailbox; switched on, it files mail found since and all its person is done with, and off again nothing", async () => {
  const s = await mailSet("icloud", { files: false });
  const { h, f, look, comes, days } = s;
  reads(h, { Before: verdict(), Pay: verdict({ asks: "act", by: "now", say: "Pay." }), After: verdict() });
  comes("Before"); comes("Pay"); await look(3); await days(3);
  expect(writes(s)).toEqual([]);
  await setFiling(h.deps, s.person, true);
  h.t.clock.advance(1_000);
  comes("After"); await look(3);
  expect([f.in("INBOX"), f.in("Seen"), [...f.find("Pay").flags]]).toEqual([["Pay"], ["Before", "After"], []]);
  // Told before the switch and done with after it.
  await s.presses(s.general, "Pay.", line("buttonMailSkip")); await look();
  expect([f.in("INBOX"), f.in("Seen")]).toEqual([[], ["Before", "After", "Pay"]]);
  await setFiling(h.deps, s.person, false);
  const n = writes(s).length;
  comes("After"); await look(3);
  expect(writes(s).length).toBe(n);
});

test("[ML77] mail that is done is marked as read once, also what was done before, with or without moving it, and no other mail is", async () => {
  for (const kind of ["icloud", "gmail"] as const) {
    const { h, f, person, general, look, comes, presses } = await mailSet(kind, { files: false });
    reads(h, { Before: verdict({ say: "Before." }), Pay: verdict({ asks: "act", by: "now", say: "Pay." }), Waits: verdict({ asks: "act", by: "now", say: "Waits." }) });
    const read = () => ["Before", "Pay", "Waits"].filter((s) => f.find(s).flags.has("\\Seen"));
    comes("Before"); comes("Pay"); comes("Waits"); await look(3);
    expect(read()).toEqual([]);
    await setMarkRead(h.deps, person, true); await look();
    expect(read()).toEqual(["Before"]);
    await presses(general, "Pay.", line("buttonMailSkip")); await look();
    expect([read(), f.in("INBOX").length]).toEqual([["Before", "Pay"], 3]);
    // One its person marked as unread again stays so, also when it is moved.
    f.find("Before").flags.delete("\\Seen");
    await setFiling(h.deps, person, true); await look(2);
    expect([read(), f.in("INBOX")]).toEqual([["Pay"], ["Waits"]]);
  }
}, 60_000);

test("[ML31] a mail its person took out of the inbox stays where they put it, junk or not", async () => {
  const { h, f, log, look, comes } = await mailSet();
  reads(h, { Mine: verdict(), Real: verdict() });
  // It leaves only once its line landed, which leaves its person time to move it.
  h.discord.failing = { status: 500, times: 1_000, channel: log.place! };
  comes("Mine"); await look(2);
  f.carry("Mine", "INBOX", "Junk");
  f.put("Junk", mail({ subject: "Real", id: "real" }));
  await look();
  h.discord.failing = null;
  await look(3);
  expect([f.in("Junk"), f.in("Seen")]).toEqual([["Mine"], ["Real"]]);
});

test("[ML23] the Hub takes off only a flag it set", async () => {
  const { h, f, look, comes, use, id } = await mailSet();
  const act = verdict({ asks: "act", by: null, say: "Do it." });
  reads(h, { Theirs: act, Ours: act });
  comes("Theirs"); f.find("Theirs").flags.add("\\Flagged");
  comes("Ours"); await look(2);
  expect([...f.find("Ours").flags]).toEqual(["\\Flagged"]);
  for (const s of ["Theirs", "Ours"]) await use({ action: "done", mail: await id(s) });
  await look(2);
  expect([[...f.find("Theirs").flags], [...f.find("Ours").flags], f.in("Seen")]).toEqual([["\\Flagged"], [], ["Theirs", "Ours"]]);
});

test("[ML28] an old mail goes where its person says, and one nobody read yet goes there too and is still told", async () => {
  const { h, f, look, comes, use, id, said, log } = await mailSet("icloud", { setUp: (f) => f.put("INBOX", mail({ subject: "Deposit", id: "dep" })) });
  await look();
  expect((await use({ action: "move", mail: await id("Deposit"), folder: "Receipts" })).refused).toBe(false);
  reads(h, { Fresh: verdict({ say: "Fresh one." }) });
  // Found, and its reader waits.
  await h.sql`update mail_people set chat = null`;
  comes("Fresh"); await look();
  expect((await use({ action: "move", mail: await id("Fresh"), folder: "Receipts" })).refused).toBe(false);
  await look();
  expect([f.in("INBOX"), f.in("Receipts")]).toEqual([[], ["Deposit", "Fresh"]]);
  await h.sql`update mail_people set chat = ${log.id}`;
  await look(3);
  expect([await said(log), f.in("Receipts")]).toEqual([["Fresh one."], ["Deposit", "Fresh"]]);
});

test("[ML24] [ML53] a sender is called false only when its host's check failed and the reader calls it junk, and even that mail rests in Seen", async () => {
  const { h, f, log, look, said } = await mailSet();
  const junk = verdict({ kind: "junk", say: "A prize." }), failed = PROVEN.replace("dmarc=pass", "dmarc=fail");
  reads(h, { Both: junk, Advert: verdict({ kind: "advert", say: "An offer." }), Asks: verdict({ asks: "act", by: "now", say: "Pay it." }) });
  for (const subject of ["Both", "Advert", "Asks"]) f.put("INBOX", mail({ subject, id: subject, lines: [failed] }));
  await look(3);
  const address = "office@example.com", all = await said(log);
  expect([line("mailFalse", { address }), "An offer."].map((x) => all.includes(x))).toEqual([true, true]);
  expect(all.some((x) => x.startsWith(line("mailUnconfirmed", { address })))).toBe(true);
  expect([f.in("INBOX"), f.in("Junk"), f.in("Seen").sort()]).toEqual([["Asks"], [], ["Advert", "Both"]]);
});

test("[ML48] no matter takes a folder its host uses itself", async () => {
  const { use } = await mailSet("yandex");
  for (const folder of ["Trash", "sent", "Drafts", "Spam", "Papierkorb", "All Mail"]) expect(await use({ action: "matter", folder, says: "the flat" })).toEqual({ text: line("mailBadFolder"), refused: true });
  expect((await use({ action: "matter", folder: "Flat", says: "the flat" })).refused).toBe(false);
});

test("[ML02] an account is connected once, whichever way its name is typed and whoever types it", async () => {
  expect(["Kim@iCloud.com", "kim", "kim@me.com"].map((n) => accountOf(HOSTS.icloud, n))).toEqual(["kim", "kim", "kim"]);
  expect(["k.im@gmail.com", "kim+a@googlemail.com", "k.im@example.com"].map((n) => accountOf(HOSTS.gmail, n))).toEqual(["kim", "kim", "k.im@example.com"]);
  expect(["k.im@yandex.com", "k-im", "k.im@ya.ru"].map((n) => accountOf(HOSTS.yandex, n))).toEqual(["k-im", "k-im", "k-im"]);
  const { h, f } = await mailSet();
  const { id } = await h.person("Sam", { discord: "2" });
  expect(await connectMailbox(h.deps, id, { host: HOSTS.icloud, signIn: f.name.toUpperCase(), addresses: ["me@example.org"], password: f.password })).toEqual({ why: line("mailAlready", { mailbox: "me@example.org" }) });
});

test("[ML02] Gmail that hides All Mail or offers no MOVE is not connected, and the page says what to change", async () => {
  const { h, person } = await mailSet();
  const f = await h.host("gmail");
  const connect = () => connectMailbox(h.deps, person, { host: HOSTS.gmail, signIn: f.name, addresses: ["me@example.com"], password: f.password });
  f.unkind = { hides: ["[Gmail]/All Mail"] };
  expect(await connect()).toEqual({ why: line("mailGmailNoAll") });
  f.unkind = { noMove: true };
  expect(await connect()).toEqual({ why: line("mailGmailNoMove") });
  f.unkind = {};
  expect(await connect()).toHaveProperty("id");
});

test("[ML10] a mail from long before the connection that turns up in the inbox is not new", async () => {
  const { h, f, look, said, log } = await mailSet();
  f.put("INBOX", mail({ subject: "Old", id: "old" }), new Date("2019-03-01T10:00:00Z"));
  await look(2);
  expect([await said(log), (await row(h, "Old")).state, f.in("INBOX")]).toEqual([[], "old", ["Old"]]);
});

test("[ML02] before Remove the page says what is still open and untold", async () => {
  const { h, person, look, comes } = await mailSet();
  reads(h, { Open: verdict({ asks: "act", by: null, say: "Do it." }) });
  comes("Open"); await look(2);
  const v = await mailView(h.deps, { zone: "UTC" } as never, person);
  expect(JSON.stringify(v.items![0]!.controls)).toContain("1 mails are still open");
});

test("[ML16] a mail with ids of any length is recorded, and 1 the store will not take is told as not read while the rest go on", async () => {
  const { h, look, comes, said, log } = await mailSet();
  reads(h, { Long: verdict({ say: "Long one." }), Good: verdict({ say: "Good one." }) });
  const admin = connect(h.t.home, ADMIN_LOGIN);
  try { await admin.unsafe("alter table mails add constraint no_bad check (subject <> 'Bad')"); } finally { await admin.close(); }
  comes("Bad"); comes("Long", { id: Array.from({ length: 200 }, (_, i) => Bun.hash(String(i)).toString(36)).join("") }); comes("Good");
  await look(4);
  const told = (await said(log)).join("\n");
  for (const words of ["Long one.", "Good one.", `I could not read a mail from ${line("mailNoSender")}`]) expect(told).toContain(words);
});

test("[ML23] a mail its person put away before its sound makes none, and a day already past counts as now", async () => {
  const { h, f, look, comes, posted, general } = await mailSet();
  reads(h, { Filed: verdict({ asks: "act", by: "now", say: "Filed one." }), Overdue: verdict({ asks: "act", by: "2020-01-01", say: "Overdue one." }) });
  comes("Filed"); comes("Overdue"); await look();
  f.folder("Seen");
  f.carry("Filed", "INBOX", "Seen");
  await look(2);
  expect(posted(general)).toEqual(["Overdue one."]);
  expect(await row(h, "Overdue")).toMatchObject({ live: "act", ended: null });
});

test("[ML56] an agent finds a mail by any word in it, also a code, and one nobody read yet is given whole", async () => {
  const { h, look, use, id, comes } = await mailSet("icloud", { setUp: (f) => { f.put("INBOX", mail({ subject: "Your code is 777123", id: "o1", from: "Bank <no-reply@bank.example>", body: "Recovery code 777123." })); } });
  const files = multipart("mixed", ["Content-Type: text/plain\r\n\r\nReset: https://a.example/r?t=Zk83", 'Content-Type: text/plain; name="link.txt"\r\nContent-Disposition: attachment; filename="link.txt"\r\n\r\nhttps://a.example/r?t=Zk83']);
  reads(h, { Code: verdict({ asks: "hold", kind: "notice", say: "A code." }), Link: verdict({ asks: "hold", kind: "notice", say: "A reset link." }), "Your code is 777123": verdict({ say: "A code, 777123." }) });
  comes("Code", { body: "Your code: 482913" }); comes("Link", files);
  await look(2);
  expect((await use({ action: "find", words: "482913" })).text).toContain("A code.");
  expect((await use({ action: "find", words: "777123" })).text).toContain("bank.example");
  const old = Number((await h.sql`select id from mails where sender = 'no-reply@bank.example'` as { id: number }[])[0]!.id);
  expect((await use({ action: "open", mail: old })).text).toContain("Recovery code 777123.");
  expect((await use({ action: "attachment", mail: await id("Link"), name: "link.txt" })).refused).toBe(false);
}, 30_000);

test("[ML08] a store whose mailboxes had a copy made opens with its filing and its mail as they were", async () => {
  const { h, f, person, look, comes } = await mailSet("icloud", { files: false });
  await setFiling(h.deps, person, true);
  h.t.clock.advance(1_000);
  const admin = connect(h.t.home, ADMIN_LOGIN);
  await admin.unsafe(`alter table mailboxes add column saves text not null default 'no', add column wait_until timestamptz; alter table mails drop column place_folder, add column seen boolean not null default false;
    create table mail_saves (id bigserial primary key, mailbox bigint references mailboxes(id) on delete set null); update mailboxes set saves = 'done'; insert into mail_saves (mailbox) select id from mailboxes`);
  // Every install runs the schema, also over one it brought up to date already.
  for (let i = 0; i < 2; i++) for (const s of MAIL_SCHEMA) await admin.unsafe(s);
  expect((await admin`select to_regclass('mail_saves') as t` as { t: string | null }[])[0]!.t).toBeNull();
  await admin.close();
  reads(h, { Rent: verdict() });
  comes("Rent"); await look(3);
  expect(f.in("Seen")).toEqual(["Rent"]);
});

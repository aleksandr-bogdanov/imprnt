import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { mailView } from "./board.ts";
import { accountOf, connectMailbox, HOSTS } from "./boxes.ts";
import { mail } from "./test-imap.ts";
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
    expect([await row(h, ""), f.in("Archive"), await warned(h)]).toMatchObject([{ state: "unread", told: true }, ["Good"], []]);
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
  expect([await said(log), f.in("Archive")]).toEqual([["Pay the bill."], ["Bill"]]);
});

test("[ML63] an answer with folders or mails left out changes no record, and the mail is told once it is whole", async () => {
  const { h, f, look, comes, said, log } = await mailSet();
  reads(h, { Open: verdict({ asks: "act", by: null, say: "Do this." }), Missed: verdict({ say: "Missed." }) });
  comes("Open"); await look(2);
  f.faults.push({ when: /^LIST/, how: "OK done" }); await look();
  f.unkind = { hides: ["Archive"] }; await look();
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
  expect([await said(log), f.in("Archive"), await warned(h)]).toEqual([["Pay the bill."], ["Bill"], ["mail-folder"]]);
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
    f.renumber("Archive"); await look(2);
    expect([f.in("INBOX"), f.in("Archive"), (await said(log)).filter((t) => t === "Rent is paid.").length, f.commands.filter((c) => c.startsWith("UID COPY")).length]).toEqual([[], ["Rent"], 1, 1]);
  }
}, 60_000);

test("[ML33] a move that broke off, and then its person moved the mail: 1 is left, where they put it", async () => {
  for (const mute of [false, true]) {
    const { h, f, look, comes } = await mailSet("icloud", { setUp: (f) => f.folder("Taxes") });
    f.unkind = { mute };
    reads(h, { Rent: verdict() });
    f.faults.push({ when: /^UID STORE/, how: "before" });
    comes("Rent"); await look();
    expect([f.in("INBOX"), f.in("Archive")]).toEqual([["Rent"], ["Rent"]]);
    f.carry("Rent", "INBOX", "Taxes"); await look(3);
    expect([f.in("INBOX"), f.in("Archive"), f.in("Taxes")]).toEqual([[], [], ["Rent"]]);
  }
}, 30_000);

test("[ML08] before Approve nothing is written in the mailbox, and after it only mail found since is filed", async () => {
  const s = await mailSet("icloud", { answered: false });
  const { h, f, look, comes, days } = s;
  await h.sql`update mailboxes set trial = 'withdrawn'`;
  reads(h, { Before: verdict(), Pay: verdict({ asks: "act", by: "now", say: "Pay." }), After: verdict() });
  comes("Before"); comes("Pay"); await look(3); await days(3);
  expect(writes(s)).toEqual([]);
  await h.sql`update mailboxes set trial = 'answered', saves = 'no', approved_at = ${h.t.clock.now()}`;
  h.t.clock.advance(1_000);
  comes("After"); await look(3);
  expect([f.in("INBOX"), f.in("Archive"), [...f.find("Pay").flags]]).toEqual([["Before", "Pay"], ["After"], []]);
});

test("[ML31] a mail its person took out of the inbox stays where they put it, junk or not", async () => {
  const { h, f, look, comes } = await mailSet();
  reads(h, { Mine: verdict(), Real: verdict() });
  await h.sql`update people set quiet = '00:00-23:59'`;
  comes("Mine"); await look(2);
  f.carry("Mine", "INBOX", "Junk");
  f.put("Junk", mail({ subject: "Real", id: "real" }));
  await look();
  await h.sql`update people set quiet = null`;
  await look(3);
  expect([f.in("Junk"), f.in("Archive")]).toEqual([["Mine"], ["Real"]]);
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
  expect([[...f.find("Theirs").flags], [...f.find("Ours").flags], f.in("Archive")]).toEqual([["\\Flagged"], [], ["Theirs", "Ours"]]);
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

test("[ML24] the host's junk, which it empties, gets a mail only when the host and the reader both call it false", async () => {
  const { h, f, look } = await mailSet();
  const junk = verdict({ kind: "junk", say: "A prize." });
  reads(h, { Both: junk, Host: verdict({ say: "A letter from a list." }), Reader: junk });
  const failed = PROVEN.replace("dmarc=pass", "dmarc=fail");
  f.put("INBOX", mail({ subject: "Both", id: "1", lines: [failed] }));
  f.put("INBOX", mail({ subject: "Host", id: "2", lines: [failed] }));
  f.put("INBOX", mail({ subject: "Reader", id: "3", lines: [PROVEN] }));
  await look(3);
  expect([f.in("INBOX"), f.in("Junk"), f.in("Rubbish")]).toEqual([[], ["Both"], ["Host", "Reader"]]);
  f.empties();
  expect(f.mails.length).toBe(2);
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
  expect(JSON.stringify(v.boxes[0]!.controls)).toContain("1 mails are still open");
});

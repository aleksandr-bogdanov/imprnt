import { afterEach, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { wordsOf } from "./apart.ts";
import { enter, look as once, setOldFolders } from "./boxes.ts";
import { mailSet, PROVEN, reads, verdict } from "./test-mail.ts";
import { mail, multipart } from "./test-imap.ts";

// What goes wrong with one mail, one folder or one connection, and what must go on all the same.

afterEach(doneAll);

const unread = (address: string): string => line("mailUnread", { address, date: "" }).split(",")[0]!;
const joined = async (all: Promise<string[]>): Promise<string> => (await all).join("\n");

/** A PDF whose font table names its characters over and over: a few hundred bytes that take seconds to read. */
function slowPdf(rows: number): Buffer {
  const z = (s: string) => { const b = deflateSync(Buffer.from(s, "latin1")); return `<< /Filter /FlateDecode /Length ${b.length} >>\nstream\n${b.toString("latin1")}\nendstream`; };
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Resources << /Font << /F1 5 0 R >> >> >>", "<< /Type /Page /Contents 4 0 R >>", z("BT /F1 12 Tf <0001> Tj ET"), "<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>", z(`1 beginbfrange ${"<0000> <ffff> <0020> ".repeat(rows)} endbfrange`)];
  return Buffer.from(`%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("")}`, "latin1");
}

test("[ML17] a small PDF built to be slow holds up nothing while it is read, and is named as not read at the time limit", async () => {
  const { h, f, log, look, said } = await mailSet();
  const { type, body } = multipart("mixed", ["Content-Type: text/plain\r\n\r\nSee attached.", `Content-Type: application/pdf; name="slow.pdf"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="slow.pdf"\r\n\r\n${slowPdf(400).toString("base64")}`]);
  reads(h, { Slow: verdict({ say: "Slow one." }) });
  f.put("INBOX", mail({ subject: "Slow", type, body }), h.t.clock.now());
  let longest = 0, last = performance.now();
  const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 20);
  await look();
  clearInterval(beat);
  expect(longest).toBeLessThan(1500);
  expect((await said(log)).some((t) => t.includes("Slow one."))).toBe(true);
  const from = performance.now();
  expect(await wordsOf({ kind: "file", name: "a.pdf", encoding: "", most: 1000, sees: null }, slowPdf(20_000), 400)).toBeNull();
  expect(performance.now() - from).toBeLessThan(2000);
}, 60_000);

test("[ML17] a header built to be slow is read in no time", async () => {
  const { envelope } = await import("./parse.ts");
  const from = performance.now();
  for (const l of [`${"X: a\r\n".repeat(80_000)}`, `Subject: =?utf-8?q?${" ".repeat(400_000)}x?=\r\n`, `Date: ${"(".repeat(400_000)}\r\n`, `From: ${"=?".repeat(200_000)}\r\n`]) envelope(Buffer.from(`Received: a\r\n${l}\r\n`), [], "");
  expect(performance.now() - from).toBeLessThan(1500);
});

test("[ML16] a mail its host will not serve, or whose run fails, holds up no other, is tried twice and then told as not read", async () => {
  const { h, f, log, look, comes, said, prompts } = await mailSet();
  h.script({ cases: [{ when: "Subject: Fails\n", steps: [{ fail: "I will not go on with this" }] }, { when: "Subject: Good\n", steps: [{ text: verdict({ say: "The good one." }) }] }], steps: [{ text: "Fine." }] });
  f.faults.push({ when: /^UID FETCH 1 \(UID BODYSTRUCTURE/, how: "NO cannot parse it", always: true });
  comes("Broken", { from: "Ann <ann@example.com>" }); comes("Fails", { from: "Bob <bob@example.com>" }); comes("Good");
  await look();
  expect(await joined(said(log))).toBe("The good one.");
  await look(3);
  const told = await joined(said(log));
  expect([told.includes(unread("ann@example.com")), told.includes(unread("bob@example.com"))]).toEqual([true, true]);
  expect([f.in("INBOX"), prompts().filter((p) => p.includes("Subject: Fails\n")).length]).toEqual([["Broken", "Fails"], 2]);
});

test("[ML16] a mail whose very header its host will not serve is told as not read, and the others are found", async () => {
  const { h, f, log, look, comes, said } = await mailSet();
  reads(h, { Good: verdict({ say: "The good one." }) });
  f.faults.push({ when: /^UID FETCH (?:\d+,)*1(?:,\d+)* \(UID FLAGS INTERNALDATE/, how: "NO cannot parse it", always: true });
  comes("Bad"); comes("Good");
  await look(3);
  const told = await joined(said(log));
  expect([told.includes("The good one."), told.includes(unread(line("mailNoSender")))]).toEqual([true, true]);
});

test("[ML16] [ML25] an answer cut in the middle of a character is stored, and read once", async () => {
  const { h, log, look, comes, said, prompts } = await mailSet();
  reads(h, { Party: verdict({ say: `${"a".repeat(299)}\u{1F389}\u0000 come` }) });
  comes("Party");
  await look(2);
  expect([(await said(log)).filter((t) => t.includes("aaa")).length, prompts().length]).toEqual([1, 1]);
});

test("[ML33] a copy that is refused after it was made is found again also when its folder was numbered afresh, and nothing is there twice", async () => {
  const { h, f, look, comes } = await mailSet();
  f.folder("Seen");
  for (let i = 0; i < 6; i++) f.put("Seen", mail({ subject: `Old ${i}`, id: `old${i}` }));
  reads(h, { Rent: verdict() });
  comes("Rent");
  f.faults.push({ when: /^UID COPY/, how: "after" });
  await look();
  expect([f.in("INBOX"), f.in("Seen").filter((s) => s === "Rent").length]).toEqual([["Rent"], 1]);
  f.mails = f.mails.filter((m) => !m.raw.includes("Subject: Old"));
  f.renumber("Seen");
  await look(4);
  expect([f.in("INBOX"), f.in("Seen")]).toEqual([[], ["Rent"]]);
});

test("[ML33] [ML51] on Gmail a mail keeps its other labels, and nothing is ever marked deleted or expunged, also in an Undo", async () => {
  const { h, f, look, comes, use, id } = await mailSet("gmail");
  reads(h, { Letter: verdict(), Bill: verdict({ kind: "receipt" }) });
  f.folder("Club");
  comes("Letter"); comes("Bill");
  f.find("Letter").in.set("Club", f.boxes.get("Club")!.next++);
  await look(2);
  expect([f.in("INBOX"), f.in("Club"), f.in("Receipts"), f.in("[Gmail]/All Mail").sort()]).toEqual([[], ["Letter"], ["Bill"], ["Bill", "Letter"]]);
  expect((await use({ action: "undo", mail: await id("Bill") })).refused).toBe(false);
  expect([f.in("INBOX"), f.in("Receipts"), f.in("[Gmail]/Trash")]).toEqual([["Bill"], [], []]);
  expect(f.commands.filter((c) => /Deleted|EXPUNGE/.test(c))).toEqual([]);
});

test("[ML10] mail from before the mailbox was connected is no new mail, also in a folder that shows up later", async () => {
  const { h, f, look, comes, prompts } = await mailSet();
  f.folder("Import");
  for (let i = 0; i < 5; i++) f.put("Import", mail({ subject: `Letter ${i}`, id: `letter${i}` }), new Date("2019-03-01T10:00:00Z"));
  reads(h, { Fresh: verdict() });
  h.t.clock.advance(1000);
  comes("Fresh");
  await look();
  expect(prompts().length).toBe(1);
});

test("[ML12] a folder numbered afresh since the last look never gives another mail's text under this one's name", async () => {
  const { h, f, look, comes, use, id } = await mailSet();
  reads(h, { Lease: verdict(), Secret: verdict() });
  comes("Lease", { body: "The lease." });
  await look(2);
  f.mails.length = 0;
  f.put("Seen", mail({ subject: "Secret", id: "secret", body: "The bank secret." }), h.t.clock.now());
  f.renumber("Seen");
  expect((await use({ action: "open", mail: await id("Lease") })).text).not.toContain("bank secret");
});

test("[ML34] a move whose answer was lost can be undone", async () => {
  const { h, f, look, comes, use, id } = await mailSet("yandex");
  reads(h, { Rent: verdict() });
  f.faults.push({ when: /^UID MOVE/, how: "after" });
  comes("Rent");
  await look(3);
  expect([f.in("INBOX"), f.in("Seen")]).toEqual([[], ["Rent"]]);
  expect((await use({ action: "undo", mail: await id("Rent") })).refused).toBe(false);
  expect([f.in("INBOX"), f.in("Seen")]).toEqual([["Rent"], []]);
});

test("[ML43] a line that landed counts for good, also once its post has gone from the chat", async () => {
  const { h, look, comes } = await mailSet();
  reads(h, { Rent: verdict() });
  comes("Rent");
  await look(2);
  await h.sql`delete from posts`;
  await h.sql`update mailboxes set counted_at = null`;
  await look();
  expect((await h.sql`select received, reported from mailboxes` as object[])[0]).toEqual({ received: 1, reported: 1 });
  expect((await h.sql`select 1 from warnings where kind = 'mail-missed'`).length).toBe(0);
});

test("[ML31] [ML46] a line lost with its chat before it landed is told again in the next one, and the mail waits for it", async () => {
  const { h, f, person, log, look, comes, said } = await mailSet();
  reads(h, { Rent: verdict({ say: "The rent is due." }) });
  h.discord.failing = { status: 500, times: 1_000, channel: log.place! };
  comes("Rent");
  await look();
  expect(f.in("INBOX")).toEqual(["Rent"]);
  const next = await h.chat(person, "discord", "post");
  await h.sql`update mail_people set chat = ${next.id}`;
  await h.sql`delete from posts where chat = ${log.id}`;
  await h.sql`delete from questions where chat = ${log.id}`;
  await look(2);
  expect([await said(next), f.in("INBOX"), f.in("Seen")]).toEqual([["The rent is due."], [], ["Rent"]]);
});

test("[ML11] a mail that comes while its folder is open is found by the next look, also at a host that shows an open folder as it was", async () => {
  const { h, f, box, comes } = await mailSet();
  f.freezes = true;
  const imap = await enter(h.t.home, box);
  comes("One");
  expect(await once(h.deps, box, imap)).toBe(1);
  comes("Two");
  expect(await once(h.deps, box, imap)).toBe(1);
  await imap.close();
});

test("[ML31] a mail a filter or its person already put aside is told and stays there", async () => {
  const { h, f, flat, look, said } = await mailSet("icloud", { setUp: (f) => f.folder("Aside") });
  reads(h, { Filtered: verdict({ matter: 1, say: "Filtered one." }) });
  f.put("Aside", mail({ subject: "Filtered", lines: [PROVEN] }), h.t.clock.now());
  await look(2);
  expect([await said(flat), f.in("Aside")]).toEqual([["Filtered one."], ["Filtered"]]);
});

for (const [kind, archive, stays] of [["icloud", "Archive", []], ["gmail", "[Gmail]/All Mail", ["Old"]]] as const) test(`[ML31] ${kind}: archived mail goes to its folder once it is done, and back in an Undo`, async () => {
  const { h, f, look, use, id } = await mailSet(kind);
  reads(h, { Old: verdict({ kind: "receipt", say: "An old bill." }) });
  f.put(archive, mail({ subject: "Old", id: "old", lines: [PROVEN] }), h.t.clock.now());
  await look(3);
  expect([f.in("Receipts"), f.in(archive)]).toEqual([["Old"], [...stays]]);
  expect((await use({ action: "undo", mail: await id("Old") })).refused).toBe(false);
  await look(3);
  expect([f.in("Receipts"), f.in(archive)]).toEqual([[], ["Old"]]);
});

test("[ML72] with the switch on, mail leaves the folders its person made, also what they were done with before, but not what they moved out of the inbox by hand", async () => {
  const { h, f, person, look, comes } = await mailSet("icloud", { setUp: (f) => f.folder("Aside") });
  const about = verdict({ matter: 1, say: "About the flat." });
  reads(h, { Before: about, Later: about, Mine: verdict({ asks: "act", say: "Sign it." }) });
  f.put("Aside", mail({ subject: "Before", id: "before", lines: [PROVEN] }), h.t.clock.now());
  comes("Mine");
  await look(2);
  f.carry("Mine", "INBOX", "Aside");
  await look(2);
  expect(f.in("Aside").sort()).toEqual(["Before", "Mine"]);
  await setOldFolders(h.deps, person, true);
  f.put("Aside", mail({ subject: "Later", id: "later", lines: [PROVEN] }), h.t.clock.now());
  await look(3);
  expect([f.in("Aside"), f.in("Seen").sort()]).toEqual([["Mine"], ["Before", "Later"]]);
});

test("[ML24] what the reader alone calls junk rests in Seen with its line, and real mail the host put in its junk comes out", async () => {
  const { h, f, log, look, comes, said } = await mailSet();
  reads(h, { Win: verdict({ asks: "nothing", kind: "junk", say: "You won, it says." }), Invoice: verdict({ kind: "receipt" }) });
  comes("Win");
  f.put("Junk", mail({ subject: "Win", id: "c" }), h.t.clock.now());
  f.put("Junk", mail({ subject: "Invoice", id: "b" }), h.t.clock.now());
  await look(2);
  expect(await joined(said(log))).toContain("You won, it says.");
  expect([f.in("INBOX"), f.in("Seen"), f.in("Junk"), f.in("Receipts")]).toEqual([[], ["Win"], ["Win"], ["Invoice"]]);
});

test("[ML18] what a chat asks of a mailbox is in no backup", async () => {
  const { h } = await mailSet();
  const { MAIL_PASSING } = await import("./schema.ts");
  expect((await h.sql`select name from plugin_tables where part = 'never' order by name`).map((r: { name: string }) => r.name)).toEqual([...MAIL_PASSING].sort());
});


test("a press on a mail whose mailbox was removed does nothing, and holds up no other press", async () => {
  const { h, box, general, look, comes, presses, person } = await mailSet();
  const { removeMailbox, mailbox } = await import("./boxes.ts");
  reads(h, { Gone: verdict({ asks: "act", by: "now", kind: "notice", say: "A sign-in." }) });
  comes("Gone");
  await look(2);
  await removeMailbox(h.deps, (await mailbox(h.sql, box.id))!);
  await presses(general, "A sign-in.", line("buttonMailSkip"));
  await h.run(3);
  expect((await h.sql`select 1 from questions where person = ${person} and state = 'approved' and done_at is null`).length).toBe(0);
});

import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { contentsOf } from "../backup/contents.ts";
import type { ChatRow } from "../chat/posts.ts";
import { ownTurn, tool } from "../chat/test-lifecycle.ts";
import { personFolder } from "../home.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { mailbox, removeMailbox, type Mailbox } from "./boxes.ts";
import { mailView, pressMail } from "./board.ts";
import { startFirstRead } from "./first.ts";
import { savesOf } from "./save.ts";
import { mailHome, reads, verdict, type MailHome } from "./test-mail.ts";
import { mail, multipart, type FakeImap, type HostKind } from "./test-imap.ts";

afterEach(doneAll);

interface Set { h: MailHome; f: FakeImap; box: Mailbox; person: number; log: ChatRow; folder: string; look(): Promise<void>; question(): { id: string; content: string; labels: string[] }; presses(label: string): Promise<void>; list(): Record<string, unknown>[]; moved(): boolean }
/** A person with a mailbox whose folder proposal has just been asked. */
async function set(kind: HostKind, setUp: (f: FakeImap) => void, sorted: Record<string, string | null>): Promise<Set> {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  const { f, box } = await h.connect(person, kind, (f) => { f.folder("Bank"); setUp(f); });
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  h.script({ cases: [{ when: line("mailSortTask").slice(0, 50), steps: [{ text: JSON.stringify(sorted) }] }, { when: "Subject: New\n", steps: [{ text: verdict({ folder: 2 }) }] }], steps: [{ text: "{}" }] });
  await h.start();
  await h.run(2);
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  const message = () => h.discord.messages.filter((m) => m.channel_id === log.place && (m.components ?? []).length).at(-1)!;
  const buttons = () => message().components!.flatMap((r: any) => r.components) as { label: string; custom_id: string }[];
  const folder = join(personFolder(h.t.home, person), "mail", `me@example.org-${box.id}`);
  return {
    h, f, box, person, log, folder,
    look: async () => { h.t.clock.advance(301_000); await h.run(4); },
    question: () => ({ id: message().id, content: message().content, labels: buttons().map((b) => b.label) }),
    async presses(label) { void h.discord.press(message().id, "1", buttons().find((b) => b.label === label)!.custom_id); await Bun.sleep(100); await h.run(8); },
    list: () => readFileSync(join(folder, "list.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)),
    moved: () => f.commands.some((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c)),
  };
}
const letter = () => { const { type, body } = multipart("mixed", ["Content-Type: text/plain\r\n\r\nSee attached.", `Content-Type: application/pdf; name="a.pdf"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\n${"QUJD".repeat(500)}`]); return mail({ subject: "Bill", id: "bill", type, body }); };

test("[ML52] before the first move the whole mailbox is saved: every mail byte for byte, with its folder and marks, in the person's private folder, and only then do mails move", async () => {
  const { h, f, person, folder, question, presses, list, look, moved } = await set("icloud", (f) => {
    f.put("INBOX", letter(), undefined, { flags: ["\\Seen", "\\Flagged"] });
    f.put("Bank", mail({ subject: "Kept", id: "kept" }));
    f.put("Sent Messages", mail({ subject: "Mine", id: "mine", from: "me@example.org" }), undefined, { sent: true });
    f.put("Junk", mail({ subject: "Win", id: "win" }));
    f.put("Deleted Messages", mail({ subject: "Gone", id: "gone" }));
  }, { 1: null, 2: "Money" });
  const bytes = f.mails.reduce((n, m) => n + m.raw.length, 0);
  expect(question().content).toContain(line("mailSaveOn", { n: 5, size: line("mailSizeKb", { size: Math.max(1, Math.round(bytes / 1024)) }) }));
  expect(question().labels).toEqual([line("buttonApprove"), line("buttonMailSave"), line("buttonWithdraw")]);
  expect([moved(), existsSync(folder)]).toEqual([false, false]);
  const raws = new Map(f.mails.map((m) => [m.raw.toString("latin1"), [...m.flags]]));
  await presses(line("buttonApprove"));
  expect(list().map((m) => [m.folder, m.read, m.flagged]).sort()).toEqual([["Bank", false, false], ["Deleted Messages", false, false], ["INBOX", true, true], ["Junk", false, false], ["Sent Messages", false, false]]);
  for (const m of list()) expect(raws.has(readFileSync(join(folder, String(m.file)), "latin1"))).toBe(true);
  expect(readdirSync(join(folder, "mails")).length).toBe(5);
  expect([statSync(folder).mode & 0o777, statSync(join(folder, "mails", "000001.eml")).mode & 0o777]).toEqual([0o700, 0o600]);
  // Everything was fetched before the first command that changes anything.
  const first = f.commands.findIndex((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c));
  expect(Math.max(...f.commands.map((c, i) => c.includes("BODY.PEEK[])") ? i : 0))).toBeLessThan(first);
  expect([f.in("INBOX"), f.in("Money")]).toEqual([[], ["Bill"]]);
  // It is made once, and lies in no backup and no vault.
  await startFirstRead(h.sql, (await mailbox(h.sql, 1))!);
  await h.run(8);
  await look();
  expect((await savesOf(h.sql, person)).length).toBe(1);
  const ticks = { notes: true, chats: true, settings: true };
  const all = [await contentsOf(h.t.home, h.sql, "notes", ticks, {}, [], false), await contentsOf(h.t.home, h.sql, "chats", ticks, {}, [], false)].flatMap((c) => c?.paths ?? []);
  expect(all.some((p) => folder.startsWith(p) || p.startsWith(folder))).toBe(false);
});

test("[ML52] on Gmail each mail is saved once, with its labels", async () => {
  const { presses, list, f } = await set("gmail", (f) => {
    f.folder("Küche");
    f.put("INBOX", mail({ subject: "Shop", id: "shop" }));
    f.mails[0]!.in.set("K&APw-che", f.boxes.get("K&APw-che")!.next++);
    f.put("[Gmail]/Spam", mail({ subject: "Win", id: "win" }));
  }, { 1: "Bank" });
  await presses(line("buttonApprove"));
  expect(list().map((m) => [m.folder, m.labels])).toEqual([["[Gmail]/All Mail", ["\\Inbox", "Küche"]], ["[Gmail]/Spam", []]]);
  expect(f.in("Bank")).toEqual(["Shop"]);
});

test("[ML52] a copy that is not whole says why and moves nothing, neither old mail nor new, and Approve goes on from what is saved", async () => {
  const { f, h, folder, question, presses, look, moved, list, log } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); f.put("INBOX", mail({ subject: "Two", id: "2" })); }, { 1: "Bank", 2: "Bank" });
  f.faults.push({ when: /^UID FETCH 2 \(UID FLAGS/, how: "NO broken mail", always: true });
  const before = question();
  await presses(line("buttonApprove"));
  expect(question().id).not.toBe(before.id);
  expect(question().content).toContain(line("mailSaveFailed", { reason: line("mailSaveHost", { reason: "NO broken mail" }) }));
  f.put("INBOX", mail({ subject: "New", id: "new" }), h.t.clock.now());
  await look();
  expect([moved(), f.in("INBOX"), readdirSync(join(folder, "mails")).length]).toEqual([false, ["One", "Two", "New"], 1]);
  f.faults.length = 0;
  await presses(line("buttonApprove"));
  await look();
  expect(list().map((m) => m.file)).toEqual(["mails/000001.eml", "mails/000002.eml", "mails/000003.eml"]);
  expect([f.in("INBOX"), f.in("Bank").sort()]).toEqual([[], ["New", "One", "Two"]]);
  expect(f.commands.filter((c) => /^UID FETCH 1 \(UID FLAGS/.test(c)).length).toBe(1);
  void log;
});

test("[ML52] a mail its host counts and does not give, or a file cut on the disk, is no whole copy", async () => {
  const { f, question, presses, moved } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); f.put("INBOX", mail({ subject: "Two", id: "2" })); }, { 1: "Bank", 2: "Bank" });
  f.faults.push({ when: /^UID FETCH 2 \(UID FLAGS/, how: "OK done", always: true });
  await presses(line("buttonApprove"));
  expect(question().content).toContain(line("mailSaveCounts", { n: 2, saved: 1 }));
  expect(moved()).toBe(false);
});

test("[ML52] the copy goes on after the connection or the Hub stopped in it", async () => {
  const { f, folder, presses, look, list } = await set("icloud", (f) => { for (let i = 1; i <= 3; i++) f.put("INBOX", mail({ subject: `M${i}`, id: `m${i}` })); }, { 1: "Bank", 2: "Bank", 3: "Bank" });
  f.faults.push({ when: /^UID FETCH 2 \(UID FLAGS/, how: "before" });
  await presses(line("buttonApprove"));
  expect(list().length).toBe(1);
  // The Hub stopped in the middle of a line.
  await Bun.write(join(folder, "list.jsonl"), `${readFileSync(join(folder, "list.jsonl"), "utf8")}{"file":"mails/0000`);
  await look();
  await look();
  expect(f.in("Bank")).toEqual(expect.arrayContaining(["M1", "M2", "M3"]));
  const lines = readFileSync(join(folder, "list.jsonl"), "utf8").trim().split("\n").flatMap((l) => { try { return [JSON.parse(l).file as string]; } catch { return []; } });
  expect(lines).toEqual(["mails/000001.eml", "mails/000002.eml", "mails/000003.eml"]);
});

test("[ML52] a person may turn the copy off, and Withdraw keeps the folders but still saves before new mail is filed", async () => {
  const off = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); }, { 1: "Bank" });
  await off.presses(line("buttonMailSave"));
  expect(off.question().content).toContain(line("mailSaveOff"));
  await off.presses(line("buttonApprove"));
  expect([existsSync(off.folder), off.f.in("Bank")]).toEqual([false, ["One"]]);

  const no = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); }, { 1: "Bank" });
  await no.presses(line("buttonWithdraw"));
  no.f.put("INBOX", mail({ subject: "New", id: "new" }), no.h.t.clock.now());
  await no.look();
  expect([no.list().length >= 1, no.f.in("INBOX"), no.f.in("Bank")]).toEqual([true, ["One"], ["New"]]);
});

test("[ML52] a move a person asks for waits for the copy too", async () => {
  const { h, f, person, log, look } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); }, { 1: null });
  reads(h, { New: verdict({ folder: null }) });
  f.put("INBOX", mail({ subject: "New", id: "new" }), h.t.clock.now());
  await look();
  const id = Number((await h.sql`select id from mails where subject = 'New'` as { id: number }[])[0]!.id);
  let got: { text: string } | null = null;
  void tool(await ownTurn(h, log.id, person), "mail", { action: "move", mail: id, folder: "Bank" }).then((r) => { got = r; });
  for (let i = 0; i < 60 && !got; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  expect(got!.text).toBe(line("mailAskUnsaved", { folder: "Bank" }));
  await look();
  expect(f.in("Bank")).toEqual([]);
});

test("[ML52] the person's page says where the copy is and deletes it, also once the mailbox is removed", async () => {
  const { h, box, person, folder, presses } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); }, { 1: "Bank" });
  await presses(line("buttonApprove"));
  await removeMailbox(h.deps, (await mailbox(h.sql, box.id))!);
  const page = { zone: "UTC" } as never;
  const [save] = (await mailView(h.deps, page, person)).saves!;
  expect(save!.lines).toContain(line("mailSaveWhere", { folder }));
  const fields = save!.controls![0] as unknown as { path: string; fields: Record<string, string[]> };
  expect((await pressMail(h.deps, fields.path, (n) => fields.fields[n]?.[0] ?? ""))?.notice).toBe(line("mailUnsaved", { mailbox: "me@example.org" }));
  expect([existsSync(folder), (await mailView(h.deps, page, person)).saves]).toEqual([false, undefined]);
});

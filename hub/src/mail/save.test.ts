import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentsOf } from "../backup/contents.ts";
import type { ChatRow } from "../chat/posts.ts";
import { ownTurn, tool } from "../chat/test-lifecycle.ts";
import { personFolder } from "../home.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { mailbox, removeMailbox, type Mailbox } from "./boxes.ts";
import { mailView, pressMail } from "./board.ts";
import { savesOf, setFiling } from "./save.ts";
import { mailHome, reads, verdict, type MailHome } from "./test-mail.ts";
import { mail, multipart, type FakeImap, type HostKind } from "./test-imap.ts";

afterEach(doneAll);

interface Set { h: MailHome; f: FakeImap; box: Mailbox; person: number; log: ChatRow; folder: string; look(): Promise<void>; /** What the Mail chat was last told. */ last(): string; /** Switches filing on, with a copy first unless told. */ files(copy?: boolean): Promise<void>; list(): Record<string, unknown>[]; moved(): boolean }
/** A person with a mailbox that was looked at once. */
async function set(kind: HostKind, setUp: (f: FakeImap) => void): Promise<Set> {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  const { f, box } = await h.connect(person, kind, (f) => { f.folder("Bank"); setUp(f); });
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  h.script({ steps: [{ text: verdict() }] });
  await h.start();
  await h.run(2);
  const folder = join(personFolder(h.t.home, person), "mail", `me@example.org-${box.id}`);
  return {
    h, f, box, person, log, folder,
    look: async () => { h.t.clock.advance(301_000); await h.run(4); },
    last: () => h.discord.messages.filter((m) => m.channel_id === log.place).at(-1)?.content ?? "",
    async files(copy = true) { await setFiling(h.deps, person, true, copy); await h.run(8); },
    list: () => readFileSync(join(folder, "list.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)),
    moved: () => f.commands.some((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c)),
  };
}
const letter = () => { const { type, body } = multipart("mixed", ["Content-Type: text/plain\r\n\r\nSee attached.", `Content-Type: application/pdf; name="a.pdf"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\n${"QUJD".repeat(500)}`]); return mail({ subject: "Bill", id: "bill", type, body }); };

test("[ML52] before the first move the whole mailbox is saved: every mail byte for byte, with its folder and marks, in the person's private folder, and only then is anything changed in it", async () => {
  const { h, f, person, folder, last, files, list, look, moved } = await set("icloud", (f) => {
    f.put("INBOX", letter(), undefined, { flags: ["\\Seen", "\\Flagged"] });
    f.put("Bank", mail({ subject: "Kept", id: "kept" }));
    f.put("Sent Messages", mail({ subject: "Mine", id: "mine", from: "me@example.org" }), undefined, { sent: true });
    f.put("Junk", mail({ subject: "Win", id: "win" }));
    f.put("Deleted Messages", mail({ subject: "Gone", id: "gone" }));
  });
  expect([moved(), existsSync(folder)]).toEqual([false, false]);
  const raws = new Map(f.mails.map((m) => [m.raw.toString("latin1"), [...m.flags]]));
  await files();
  expect(list().map((m) => [m.folder, m.read, m.flagged]).sort()).toEqual([["Bank", false, false], ["Deleted Messages", false, false], ["INBOX", true, true], ["Junk", false, false], ["Sent Messages", false, false]]);
  for (const m of list()) expect(raws.has(readFileSync(join(folder, String(m.file)), "latin1"))).toBe(true);
  expect(readdirSync(join(folder, "mails")).length).toBe(5);
  expect([statSync(folder).mode & 0o777, statSync(join(folder, "mails", "000001.eml")).mode & 0o777]).toEqual([0o700, 0o600]);
  // Everything was fetched before the first command that changes anything.
  f.put("INBOX", mail({ subject: "New", id: "new" }), h.t.clock.now());
  await look(); await look();
  const first = f.commands.findIndex((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c));
  expect(Math.max(...f.commands.map((c, i) => c.includes("BODY.PEEK[])") ? i : 0))).toBeLessThan(first);
  // What was there before stays where it is.
  expect([f.in("INBOX"), f.in("Bank")]).toEqual([["Bill"], ["Kept"]]);
  // It is made once, and lies in no backup and no vault.
  await h.run(8);
  await look();
  expect((await savesOf(h.sql, person)).length).toBe(1);
  const ticks = { notes: true, chats: true, settings: true };
  const all = [await contentsOf(h.t.home, h.sql, "notes", ticks, {}, [], false), await contentsOf(h.t.home, h.sql, "chats", ticks, {}, [], false)].flatMap((c) => c?.paths ?? []);
  expect(all.some((p) => folder.startsWith(p) || p.startsWith(folder))).toBe(false);
});

test("[ML52] on Gmail each mail is saved once, with its labels", async () => {
  const { files, list } = await set("gmail", (f) => {
    f.folder("Küche");
    f.put("INBOX", mail({ subject: "Shop", id: "shop" }));
    f.mails[0]!.in.set("K&APw-che", f.boxes.get("K&APw-che")!.next++);
    f.put("[Gmail]/Spam", mail({ subject: "Win", id: "win" }));
  });
  await files();
  expect(list().map((m) => [m.folder, m.labels])).toEqual([["[Gmail]/All Mail", ["\\Inbox", "Küche"]], ["[Gmail]/Spam", []]]);
});

test("[ML52] a copy that is not whole says why and moves nothing, and switched on again it goes on from what is saved", async () => {
  const { f, h, folder, last, files, look, moved, list, log } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); f.put("INBOX", mail({ subject: "Two", id: "2" })); });
  f.faults.push({ when: /^UID FETCH 2 \(UID FLAGS (?!INTERNALDATE (?:X-GM-LABELS )?BODY\.PEEK\[HEADER)/, how: "NO broken mail", always: true });
  await files();
  expect(last()).toContain(line("mailSaveFailed", { reason: line("mailSaveHost", { reason: "NO broken mail" }) }));
  f.put("INBOX", mail({ subject: "New", id: "new" }), h.t.clock.now());
  await look();
  expect([moved(), f.in("INBOX"), readdirSync(join(folder, "mails")).length]).toEqual([false, ["One", "Two", "New"], 1]);
  f.faults.length = 0;
  await files();
  await look();
  expect(list().map((m) => m.file)).toEqual(["mails/000001.eml", "mails/000002.eml", "mails/000003.eml"]);
  f.put("INBOX", mail({ subject: "Next", id: "next" }), h.t.clock.now());
  await look(); await look();
  expect([f.in("INBOX"), f.in("Archive")]).toEqual([["One", "Two", "New"], ["Next"]]);
  expect(f.commands.filter((c) => /^UID FETCH 1 \(UID FLAGS (?!INTERNALDATE (?:X-GM-LABELS )?BODY\.PEEK\[HEADER)/.test(c)).length).toBe(1);
  void log;
});

test("[ML52] a mail its host counts and does not give, or a file cut on the disk, is no whole copy", async () => {
  const { f, last, files, moved } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); f.put("INBOX", mail({ subject: "Two", id: "2" })); });
  f.faults.push({ when: /^UID FETCH 2 \(UID FLAGS (?!INTERNALDATE (?:X-GM-LABELS )?BODY\.PEEK\[HEADER)/, how: "OK done", always: true });
  await files();
  expect(last()).toContain(line("mailSaveHost", { reason: "the host holds the mail and does not give it" }));
  expect(moved()).toBe(false);
});

test("[ML52] the copy goes on after the connection or the Hub stopped in it", async () => {
  const { f, folder, files, look, list } = await set("icloud", (f) => { for (let i = 1; i <= 3; i++) f.put("INBOX", mail({ subject: `M${i}`, id: `m${i}` })); });
  f.faults.push({ when: /^UID FETCH 2 \(UID FLAGS (?!INTERNALDATE (?:X-GM-LABELS )?BODY\.PEEK\[HEADER)/, how: "before" });
  await files();
  expect(list().length).toBe(1);
  // The Hub stopped in the middle of a line.
  await Bun.write(join(folder, "list.jsonl"), `${readFileSync(join(folder, "list.jsonl"), "utf8")}{"file":"mails/0000`);
  await look();
  await look();
  expect(f.in("INBOX")).toEqual(["M1", "M2", "M3"]);
  const lines = readFileSync(join(folder, "list.jsonl"), "utf8").trim().split("\n").flatMap((l) => { try { return [JSON.parse(l).file as string]; } catch { return []; } });
  expect(lines).toEqual(["mails/000001.eml", "mails/000002.eml", "mails/000003.eml"]);
});

test("[ML52] the copy is made only when asked for, and one that was begun goes with the wish for it", async () => {
  const { h, box, person, folder, files, moved, f, look } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); });
  await files(false);
  f.put("INBOX", mail({ subject: "New", id: "new" }), h.t.clock.now());
  await look(); await look();
  expect([existsSync(folder), moved(), f.in("INBOX")]).toEqual([false, true, ["One"]]);
  await h.sql`insert into mail_saves (person, mailbox, name, folder, started_at) values (${person}, ${box.id}, 'me', ${folder}, ${h.t.clock.now()})`;
  await setFiling(h.deps, person, true, true);
  await setFiling(h.deps, person, true, false);
  expect([(await mailbox(h.sql, box.id))!.saves, await savesOf(h.sql, person)]).toEqual(["no", []]);
});

test("[ML52] a move a person asks for waits for the copy too", async () => {
  const { h, f, person, log, look } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); });
  reads(h, { New: verdict() });
  await h.sql`update mailboxes set approved_at = ${h.t.clock.now()}, saves = 'first', wait_until = ${new Date(h.t.clock.now().getTime() + 86_400_000)}`;
  f.put("INBOX", mail({ subject: "New", id: "new" }), h.t.clock.now());
  await look();
  const id = Number((await h.sql`select id from mails where subject = 'New'` as { id: number }[])[0]!.id);
  let got: { text: string } | null = null;
  void tool(await ownTurn(h, log.id, person), "mail", { action: "move", mail: id, folder: "Receipts" }).then((r) => { got = r; });
  for (let i = 0; i < 60 && !got; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
  expect(got!.text).toBe(line("mailAskUnsaved", { folder: "Receipts" }));
  await look();
  expect(f.in("INBOX")).toEqual(["One", "New"]);
});

test("[ML52] the person's page says where the copy is and deletes it, also once the mailbox is removed", async () => {
  const { h, box, person, folder, files } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); });
  await files();
  await removeMailbox(h.deps, (await mailbox(h.sql, box.id))!);
  const page = { zone: "UTC" } as never;
  const [save] = (await mailView(h.deps, page, person)).saves!;
  expect(save!.lines).toContain(line("mailSaveWhere", { folder }));
  const fields = save!.controls![0] as unknown as { path: string; fields: Record<string, string[]> };
  expect((await pressMail(h.deps, fields.path, (n) => fields.fields[n]?.[0] ?? ""))?.notice).toBe(line("mailUnsaved", { mailbox: "me@example.org" }));
  expect([existsSync(folder), (await mailView(h.deps, page, person)).saves]).toEqual([false, undefined]);
});

const WHOLE = /BODY\.PEEK\[\]/;

test("[ML52] a saved file that does not hold any more, by its size or its hash, is fetched again", async () => {
  const { h, f, box, folder, files, look, list } = await set("icloud", (f) => { for (const i of [1, 2, 3]) f.put("INBOX", mail({ subject: `M${i}`, id: `${i}` })); });
  f.faults.push({ when: /^UID FETCH 3 .*BODY\.PEEK\[\]/, how: "NO busy" });
  await files();
  const file = (n: number) => join(folder, "mails", `00000${n}.eml`), was = readFileSync(file(2));
  writeFileSync(file(1), "");
  writeFileSync(file(2), Buffer.concat([Buffer.from("x"), was.subarray(1)]));
  await files(); await look();
  expect((await mailbox(h.sql, box.id))!.saves).toBe("done");
  const raws = f.mails.map((m) => m.raw.toString("latin1")).sort();
  expect(list().map((m) => readFileSync(join(folder, String(m.file)), "latin1")).sort()).toEqual(raws);
});

test("[ML52] a host that will not say how large the mailbox is still has it saved", async () => {
  const { h, f, box, files, look, last } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); f.faults.push({ when: /RFC822\.SIZE/, how: "NO too much", always: true }); });
  await files(); await look();
  expect((await mailbox(h.sql, box.id))!.saves).toBe("done");
});

test("[ML52] a mail the line always breaks on is named after a few looks, and the sign-ins stay one a look", async () => {
  const { h, f, box, files, look, last } = await set("icloud", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); });
  f.faults.push({ when: WHOLE, how: "before", always: true });
  await files();
  const before = f.commands.filter((c) => c.startsWith("LOGIN")).length;
  await look(); await look();
  expect(f.commands.filter((c) => c.startsWith("LOGIN")).length - before).toBeLessThan(8);
  expect(last()).toContain("The copy is not whole");
  expect((await mailbox(h.sql, box.id))!).toMatchObject({ saves: "no", approved_at: null });
});

test("[ML52] from Gmail the copy takes no more in a day than Google gives, and goes on the day after", async () => {
  const { h, f, box, files, look } = await set("gmail", (f) => { f.put("INBOX", mail({ subject: "One", id: "1" })); });
  f.faults.push({ when: WHOLE, how: "before" });
  await files();
  await h.sql`update mail_saves set day_bytes = ${2 * 1024 ** 3}`;
  await look(); await look();
  const fetched = () => f.commands.filter((c) => WHOLE.test(c)).length, was = fetched();
  expect([(await mailbox(h.sql, box.id))!.saves, was]).toEqual(["first", 1]);
  h.t.clock.advance(86_400_000);
  await look(); await look();
  expect([(await mailbox(h.sql, box.id))!.saves, fetched()]).toEqual(["done", 2]);
});

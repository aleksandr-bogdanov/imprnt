import { afterEach, expect, test } from "bun:test";
import { folderName, folderPath, Imap, type Head } from "./imap.ts";
import { headersOf, partsOf, printOf } from "./parse.ts";
import { FakeImap, mail, multipart, type HostKind } from "./test-imap.ts";

const open: { stop(): void }[] = [];
afterEach(() => { for (const o of open.splice(0)) o.stop(); });

async function host(kind: HostKind): Promise<{ f: FakeImap; imap: Imap }> {
  const f = await FakeImap.start(kind);
  open.push(f);
  const imap = await Imap.signIn(f.at, f.name, f.password);
  open.push({ stop: () => void imap.close().catch(() => {}) });
  return { f, imap };
}
async function heads(imap: Imap, folder: string): Promise<Head[]> {
  const out: Head[] = [];
  await imap.heads(folder, await imap.uids(folder), (h) => { out.push(...h); });
  return out;
}

const KINDS: HostKind[] = ["icloud", "gmail", "yandex"];

test("a refused password, a busy host and a host that is not there are told apart", async () => {
  const f = await FakeImap.start("icloud");
  open.push(f);
  await expect(Imap.signIn(f.at, f.name, "wrong")).rejects.toMatchObject({ trouble: "refused" });
  f.faults.push({ when: /^LOGIN/, how: "NO [UNAVAILABLE] try later" });
  await expect(Imap.signIn(f.at, f.name, f.password)).rejects.toMatchObject({ trouble: "away" });
  f.faults.push({ when: /^LOGIN/, how: "before" });
  await expect(Imap.signIn(f.at, f.name, f.password)).rejects.toMatchObject({ trouble: "away" });
  const { at } = f;
  f.stop();
  await expect(Imap.signIn(at, f.name, f.password)).rejects.toMatchObject({ trouble: "away" });
});

test("each host's own folders are known, by their flag or by the name the host gives them", async () => {
  const roles = async (kind: HostKind) => Object.fromEntries((await (await host(kind)).imap.folders()).filter((f) => f.role).map((f) => [f.path, f.role]));
  expect(await roles("icloud")).toEqual({ "INBOX": "inbox", "Sent Messages": "sent", "Deleted Messages": "trash", "Drafts": "drafts", "Junk": "spam", "Archive": "archive" });
  expect(await roles("gmail")).toEqual({ "INBOX": "inbox", "[Gmail]/All Mail": "all", "[Gmail]/Drafts": "drafts", "[Gmail]/Important": "view", "[Gmail]/Sent Mail": "sent", "[Gmail]/Spam": "spam", "[Gmail]/Starred": "view", "[Gmail]/Trash": "trash" });
  expect(await roles("yandex")).toEqual({ "INBOX": "inbox", "Drafts": "drafts", "Sent": "sent", "Spam": "spam", "Trash": "trash" });
});

test("a folder's name in any script reaches the host and comes back as written", async () => {
  for (const n of ["Verträge & Post", "Квартира", "日本語", "A/B", 'say "hi"', "~peter"]) expect(folderName(folderPath(n))).toBe(n);
  expect(folderPath("Entwürfe & Co")).toBe("Entw&APw-rfe &- Co");
  const { imap } = await host("icloud");
  await imap.create("Verträge");
  expect((await imap.folders()).find((f) => f.name === "Verträge")).toMatchObject({ path: "Vertr&AOQ-ge", role: null, opens: true });
});

for (const kind of KINDS) {
  test(`${kind}: a mail's header, structure and text are read, and it stays unread`, async () => {
    const { f, imap } = await host(kind);
    const { type, body } = multipart("mixed", [
      "Content-Type: text/plain; charset=utf-8\r\n\r\nThe letter is attached.",
      "Content-Type: application/pdf; name=\"letter.pdf\"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"letter.pdf\"\r\n\r\nJVBERi0=",
    ]);
    f.put("INBOX", mail({ subject: "Grüße (1) \"two\"", type, body }));
    const [h] = await heads(imap, "INBOX");
    expect(headersOf(h!.head).get("message-id")).toEqual(["<one@example.com>"]);
    expect(h!.at.toISOString()).toBe("2026-01-05T10:00:00.000Z");
    expect(partsOf((await imap.structure("INBOX", h!.uid))!).map(({ part }) => [part.section, part.type, part.name, part.attached])).toEqual([["1", "text/plain", null, false], ["2", "application/pdf", "letter.pdf", true]]);
    expect((await imap.part("INBOX", h!.uid, "1", 10)).toString()).toBe("The letter");
    expect((await imap.part("INBOX", h!.uid, "2", 100)).toString()).toBe("JVBERi0=");
    expect([...f.mails[0]!.flags]).toEqual([]);
    expect(f.commands.some((c) => c.startsWith("SELECT"))).toBe(false);
  });

  test(`${kind}: a mail moves to a folder, unread and once, and nothing else leaves the inbox`, async () => {
    const { f, imap } = await host(kind);
    f.folder("Flat");
    f.put("INBOX", mail({ subject: "Other", id: "o" }), undefined, { flags: ["\\Deleted"] });
    f.put("INBOX", mail({ subject: "Lease", id: "l" }));
    const lease = (await heads(imap, "INBOX"))[1]!;
    const since = (await imap.state("Flat")).next;
    const is = (h: Buffer) => printOf(h) === printOf(lease.head);
    expect(await imap.move("INBOX", lease.uid, "Flat", since, is)).toBe(1);
    expect(f.in("INBOX")).toEqual(["Other"]);
    expect(f.in("Flat")).toEqual(["Lease"]);
    expect([...f.find("Lease").flags]).toEqual([]);
    expect(f.commands.some((c) => c.startsWith("UID MOVE"))).toBe(kind !== "icloud");
    // Asked again, as after a restart that lost the answer, it finds the mail there and changes nothing.
    expect(await imap.move("INBOX", lease.uid, "Flat", since, is)).toBe(1);
    expect(f.in("Flat")).toEqual(["Lease"]);
  });
}

test("a move that broke off after its copy is finished without a second copy", async () => {
  const { f, imap } = await host("icloud");
  f.folder("Flat");
  f.put("INBOX", mail({ subject: "Lease" }));
  const [lease] = await heads(imap, "INBOX");
  const is = (h: Buffer) => printOf(h) === printOf(lease!.head);
  f.faults.push({ when: /^UID COPY/, how: "after" });
  await expect(imap.move("INBOX", lease!.uid, "Flat", 1, is)).rejects.toMatchObject({ trouble: "away" });
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Lease"], ["Lease"]]);
  const again = await Imap.signIn(f.at, f.name, f.password);
  expect(await again.move("INBOX", lease!.uid, "Flat", 1, is)).toBe(1);
  await again.close();
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([[], ["Lease"]]);
});

test("a mail whose copy is not there stays in the inbox", async () => {
  const { f, imap } = await host("icloud");
  f.folder("Flat");
  f.put("INBOX", mail({ subject: "Lease" }));
  const [lease] = await heads(imap, "INBOX");
  f.faults.push({ when: /^UID COPY/, how: "OK done" });
  await expect(imap.move("INBOX", lease!.uid, "Flat", 1, () => false)).resolves.toBeNull();
  await expect(imap.move("INBOX", lease!.uid, "Flat", 1, (h) => printOf(h) === printOf(lease!.head))).rejects.toMatchObject({ trouble: "no" });
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Lease"], []]);
});

test("a flag is set and taken, and a long mail comes whole in one answer", async () => {
  const { f, imap } = await host("yandex");
  f.put("INBOX", mail({ subject: "Long", body: "x".repeat(3_000_000) }));
  await imap.flag("INBOX", 1, true);
  expect([...f.mails[0]!.flags]).toEqual(["\\Flagged"]);
  await imap.flag("INBOX", 1, false);
  expect([...f.mails[0]!.flags]).toEqual([]);
  expect((await imap.part("INBOX", 1, "1", 5_000_000)).length).toBe(3_000_002);
});

import { afterEach, expect, test } from "bun:test";
import { folderName, folderPath, Imap, type Head, type Spot } from "./imap.ts";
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
type Whole = Spot & { head: Buffer; at: Date };
const under = async (imap: Imap, path: string) => ({ path, validity: (await imap.state(path)).validity });
async function heads(imap: Imap, path: string): Promise<Whole[]> {
  const out: Head[] = [];
  const at = await under(imap, path);
  await imap.heads(at, (await imap.uids(at))!, (h) => { out.push(...h); });
  return out.map((h) => ({ ...h, ...at }) as Whole);
}
const next = async (imap: Imap, path: string) => ({ path, ...await imap.state(path) });
const by = (m: Whole) => (h: Buffer) => printOf(h) === printOf(m.head);

const KINDS: HostKind[] = ["icloud", "gmail", "yandex", "other"];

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
  expect(await roles("other")).toEqual({ "INBOX": "inbox", "INBOX.Drafts": "drafts", "INBOX.Sent": "sent", "INBOX.Junk": "spam", "INBOX.Trash": "trash" });
});

test("a folder's name in any script reaches the host and comes back as written", async () => {
  for (const n of ["Verträge & Post", "Квартира", "日本語", "A/B", 'say "hi"', "~peter"]) expect(folderName(folderPath(n))).toBe(n);
  expect(folderPath("Entwürfe & Co")).toBe("Entw&APw-rfe &- Co");
  const { imap } = await host("icloud");
  await imap.create(folderPath("Verträge"));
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
    expect(partsOf((await imap.structure(h!))!).map(({ part }) => [part.section, part.type, part.name, part.attached])).toEqual([["1", "text/plain", null, false], ["2", "application/pdf", "letter.pdf", true]]);
    expect((await imap.part(h!, "1", 10)).toString()).toBe("The letter");
    expect((await imap.part(h!, "2", 100)).toString()).toBe("JVBERi0=");
    expect([...f.mails[0]!.flags]).toEqual([]);
    expect(f.commands.some((c) => c.startsWith("SELECT"))).toBe(false);
  });

  test(`${kind}: a mail moves to a folder, unread and once, and nothing else leaves the inbox`, async () => {
    const { f, imap } = await host(kind);
    f.folder("Flat");
    f.put("INBOX", mail({ subject: "Other", id: "o" }), undefined, { flags: ["\\Deleted"] });
    f.put("INBOX", mail({ subject: "Lease", id: "l" }));
    const lease = (await heads(imap, "INBOX"))[1]!;
    const flat = await next(imap, kind === "other" ? "INBOX.Flat" : "Flat");
    expect(await imap.move(lease, flat, null, by(lease))).toMatchObject({ path: flat.path, uid: 1 });
    expect(f.in("INBOX")).toEqual(["Other"]);
    expect(f.in(flat.path)).toEqual(["Lease"]);
    expect([...f.find("Lease").flags]).toEqual([]);
    expect(f.commands.some((c) => c.startsWith("UID MOVE"))).toBe(kind !== "icloud");
    // Asked again, as after a restart that lost the answer, it finds the mail there and changes nothing.
    expect(await imap.move(lease, flat, null, by(lease))).toMatchObject({ path: flat.path, uid: 1 });
    expect(f.in(flat.path)).toEqual(["Lease"]);
  });
}

test("a move that broke off after its copy is finished without a second copy", async () => {
  const { f, imap } = await host("icloud");
  f.folder("Flat");
  f.put("INBOX", mail({ subject: "Lease" }));
  const [lease] = await heads(imap, "INBOX");
  const flat = await next(imap, "Flat"), is = by(lease!);
  f.faults.push({ when: /^UID COPY/, how: "after" });
  await expect(imap.move(lease!, flat, null, is)).rejects.toMatchObject({ trouble: "away" });
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Lease"], ["Lease"]]);
  const again = await Imap.signIn(f.at, f.name, f.password);
  expect(await again.move(lease!, flat, null, is)).toMatchObject({ uid: 1 });
  await again.close();
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([[], ["Lease"]]);
});

test("a mail whose copy is not there stays in the inbox", async () => {
  const { f, imap } = await host("icloud");
  f.folder("Flat");
  f.put("INBOX", mail({ subject: "Lease" }));
  const [lease] = await heads(imap, "INBOX");
  const flat = await next(imap, "Flat");
  f.faults.push({ when: /^UID COPY/, how: "OK done" });
  await expect(imap.move(lease!, flat, null, () => false)).resolves.toBeNull();
  await expect(imap.move(lease!, flat, null, by(lease!))).rejects.toMatchObject({ trouble: "no" });
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Lease"], []]);
});

test("a flag is set and taken, and a long mail comes whole in one answer", async () => {
  const { f, imap } = await host("yandex");
  f.put("INBOX", mail({ subject: "Long", body: "x".repeat(3_000_000) }));
  const long = { ...await under(imap, "INBOX"), uid: 1 };
  await imap.flag(long, true);
  expect([...f.mails[0]!.flags]).toEqual(["\\Flagged"]);
  await imap.flag(long, false);
  expect([...f.mails[0]!.flags]).toEqual([]);
  expect((await imap.part(long, "1", 5_000_000)).length).toBe(3_000_002);
});

test("a number under another validity names no mail: it is not read, flagged or moved", async () => {
  const { f, imap } = await host("icloud");
  f.folder("Flat");
  f.put("INBOX", mail({ subject: "Lease", id: "l" }));
  const [lease] = await heads(imap, "INBOX");
  f.mails.length = 0;
  f.put("INBOX", mail({ subject: "Bank", id: "b" }));
  f.renumber("INBOX");
  const flat = await next(imap, "Flat");
  const later = await Imap.signIn(f.at, f.name, f.password);
  open.push({ stop: () => void later.close().catch(() => {}) });
  expect(await later.structure(lease!)).toBeNull();
  expect((await later.part(lease!, "1", 100)).length).toBe(0);
  await later.flag(lease!, true);
  expect(await later.move(lease!, flat, null, () => true)).toBeNull();
  expect([f.in("INBOX"), f.in("Flat"), [...f.mails[0]!.flags]]).toEqual([["Bank"], [], []]);
});

test("a host may be silent between 2 commands, and not while one waits", async () => {
  const { f, imap } = await host("yandex");
  const socket = (imap as unknown as { socket: { timeout?: number } }).socket;
  expect(socket.timeout ?? 0).toBe(0);
  await imap.state("INBOX");
  expect(socket.timeout ?? 0).toBe(0);
  expect(imap.over).toBe(false);
  f.stop();
  await Bun.sleep(50);
  expect(imap.over).toBe(true);
});

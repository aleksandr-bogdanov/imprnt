import { afterEach, expect, test } from "bun:test";
import { folderName, folderPath, type Head, type Imap, type Made, type Numbered, type Spot } from "./imap.ts";
import { headersOf, partsOf, printOf } from "./parse.ts";
import { FakeImap, mail, multipart, signedIn, type HostKind } from "./test-imap.ts";

const open: { stop(): void }[] = [];
afterEach(() => { for (const o of open.splice(0)) o.stop(); });

async function host(kind: HostKind): Promise<{ f: FakeImap; imap: Imap }> {
  const f = await FakeImap.start(kind);
  open.push(f);
  const imap = await signedIn(f);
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

const FRESH: Made = { step: null, made: null };
/** A move whose steps are written down in `notes`, as the store keeps them, so a later try goes on from there. */
const moves = (imap: Imap, from: Spot, to: Numbered & { next: number }, known: Spot | null, is: (h: Buffer) => boolean, notes: Made = { ...FRESH }) => imap.move(from, { ...to, ...notes }, known, is, async (m) => { Object.assign(notes, m); });

const KINDS: HostKind[] = ["icloud", "gmail", "yandex", "other"];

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
    expect(await moves(imap, lease, flat, null, by(lease))).toMatchObject({ at: { path: flat.path, uid: 1 } });
    expect(f.in("INBOX")).toEqual(["Other"]);
    expect(f.in(flat.path)).toEqual(["Lease"]);
    expect([...f.find("Lease").flags]).toEqual([]);
    expect(f.commands.some((c) => c.startsWith("UID MOVE"))).toBe(kind !== "icloud");
    // Asked again, as after a restart that lost the answer, it finds the mail there and changes nothing.
    expect(await moves(imap, lease, flat, null, by(lease))).toMatchObject({ at: { path: flat.path, uid: 1 } });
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
  await expect(moves(imap, lease!, flat, null, is)).rejects.toMatchObject({ trouble: "away" });
  expect([f.in("INBOX"), f.in("Flat")]).toEqual([["Lease"], ["Lease"]]);
  const again = await signedIn(f);
  expect(await moves(again, lease!, flat, null, is)).toMatchObject({ at: { uid: 1 } });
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
  await expect(moves(imap, lease!, flat, null, () => false)).resolves.toBeNull();
  await expect(moves(imap, lease!, flat, null, by(lease!))).rejects.toMatchObject({ trouble: "no" });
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

test("[ML63] [ML69] a stale location gives no file, while an empty attachment is still a file", async () => {
  const { f, imap } = await host("icloud");
  f.folder("Flat");
  f.put("INBOX", mail({ subject: "Lease", id: "l", ...multipart("mixed", ['Content-Type: text/csv; name="empty.csv"\r\n\r\n']) }));
  const [lease] = await heads(imap, "INBOX");
  expect(await imap.part(lease!, "1", 100)).toEqual(Buffer.alloc(0));
  await expect(imap.part(lease!, "1", 100, 1)).rejects.toMatchObject({ trouble: "no" });
  f.carry("Lease", "INBOX", "Archive");
  await expect(imap.part(lease!, "1", 100)).rejects.toMatchObject({ trouble: "no" });
  f.put("INBOX", mail({ subject: "Bank", id: "b" }));
  f.renumber("INBOX");
  const flat = await next(imap, "Flat");
  const later = await signedIn(f);
  open.push({ stop: () => void later.close().catch(() => {}) });
  expect(await later.structure(lease!)).toBeNull();
  await expect(later.part(lease!, "1", 100)).rejects.toMatchObject({ trouble: "no" });
  await expect(later.flag(lease!, true)).rejects.toMatchObject({ trouble: "no" });
  expect(await moves(later, lease!, flat, null, () => true)).toBeNull();
  expect([f.in("INBOX"), f.in("Flat"), [...f.mails[0]!.flags]]).toEqual([["Bank"], [], []]);
});

test("a connection that ends is known at once", async () => {
  const { f, imap } = await host("yandex");
  await imap.state("INBOX");
  expect(imap.over).toBe(false);
  f.stop();
  await expect(imap.state("INBOX")).rejects.toMatchObject({ trouble: "away" });
  expect(imap.over).toBe(true);
});

test("[ML33] a line that breaks at any step of a move leaves the mail once, in the right folder", async () => {
  const bad: unknown[] = [];
  for (const kind of ["icloud", "yandex", "gmail"] as HostKind[]) for (const how of ["before", "after"]) for (const mute of [false, true]) for (let k = 0; k < 14; k++) {
    const f = await FakeImap.start(kind);
    open.push(f);
    f.unkind = { mute, stamps: true };
    f.folder("Flat");
    f.put("INBOX", mail({ subject: "L" }));
    let imap = await signedIn(f);
    const [m] = await heads(imap, "INBOX"), flat = await next(imap, "Flat"), notes = { ...FRESH };
    let n = 0, least = 9, got: unknown = null;
    f.faults.push({ when: { test: () => n++ === k } as unknown as RegExp, how });
    for (let t = 0; t < 3 && !got; t++) {
      try { got = await moves(imap, m!, flat, null, by(m!), notes); } catch { imap = await signedIn(f).catch(() => signedIn(f)); }
      least = Math.min(least, f.in("INBOX").length + f.in("Flat").length);
    }
    if (f.in("INBOX").length || f.in("Flat").length !== 1 || least < 1) bad.push([kind, how, mute, k, f.in("INBOX"), f.in("Flat")]);
  }
  expect(bad).toEqual([]);
}, 60_000);

test("[ML33] a copy that shows late or with a line added is known, and never made twice", async () => {
  for (const unkind of [{ late: 12 }, { late: 12, mute: true }, { stamps: true }, { stamps: true, mute: true }]) {
    const { f, imap } = await host("icloud");
    f.unkind = unkind;
    f.folder("Flat");
    f.put("INBOX", mail({ subject: "Lease" }));
    const [m] = await heads(imap, "INBOX"), flat = await next(imap, "Flat"), notes = { ...FRESH };
    for (let t = 0; t < 6; t++) if (await moves(imap, m!, flat, null, by(m!), notes).catch(() => null)) break;
    expect([f.in("INBOX"), f.in("Flat"), f.commands.filter((c) => c.startsWith("UID COPY")).length]).toEqual([[], ["Lease"], 1]);
  }
});

test("[ML33] a mail another program marked as deleted is left alone, and Gmail without MOVE moves nothing", async () => {
  const { f, imap } = await host("icloud");
  f.folder("Flat");
  f.put("INBOX", mail({ subject: "Lease" }), undefined, { flags: ["\\Deleted"] });
  const [m] = await heads(imap, "INBOX");
  await expect(moves(imap, m!, await next(imap, "Flat"), null, by(m!))).rejects.toMatchObject({ trouble: "no" });
  const g = await FakeImap.start("gmail");
  open.push(g);
  g.unkind = { noMove: true };
  g.folder("Flat");
  g.put("INBOX", mail({ subject: "Lease" }));
  const at = await signedIn(g);
  const [l] = await heads(at, "INBOX");
  expect(at.canMove).toBe(false);
  await expect(moves(at, l!, await next(at, "Flat"), null, by(l!))).rejects.toMatchObject({ trouble: "no" });
  expect([f.in("INBOX"), f.in("Flat"), g.in("INBOX"), g.in("[Gmail]/Trash")]).toEqual([["Lease"], [], ["Lease"], []]);
});

test("[ML63] an answer that leaves something out is not taken for a whole one", async () => {
  const { f, imap } = await host("icloud");
  for (const s of ["A", "B", "C"]) f.put("INBOX", mail({ subject: s, id: s }));
  f.unkind = { omits: ["B"], batches: true };
  expect((await heads(imap, "INBOX")).length).toBe(3);
  f.unkind = { omits: ["B"] };
  expect((await heads(imap, "INBOX")).map((h) => h.head === null)).toEqual([false, true, false]);
  f.unkind = { short: true };
  await expect(heads(imap, "INBOX")).rejects.toMatchObject({ trouble: "no" });
  f.unkind = { hides: ["INBOX"] };
  await expect(imap.folders()).rejects.toMatchObject({ trouble: "away" });
  f.unkind = { stale: true };
  const at = await under(imap, "INBOX");
  await imap.uids(at);
  f.put("INBOX", mail({ subject: "D", id: "D" }));
  expect((await imap.state("INBOX")).messages).toBe(4);
  f.faults.push({ when: /BODYSTRUCTURE/, how: "OK done", always: true });
  await expect(imap.structure({ ...at, uid: 1 })).rejects.toMatchObject({ trouble: "no" });
  expect(await imap.structure({ ...at, uid: 9 })).toBeNull();
});

test("[ML16] only silence ends a wait: a mail that comes slowly comes whole", async () => {
  const { f } = await host("icloud");
  f.put("INBOX", mail({ subject: "Slow", body: "x".repeat(5_000) }));
  const patient = await signedIn(f, 400);
  const at = { ...await under(patient, "INBOX"), uid: 1 };
  f.unkind = { slow: { pieces: 6, ms: 150 } };
  expect((await patient.part(at, "", 100_000)).length).toBeGreaterThanOrEqual(5_000);
  f.unkind = { slow: { pieces: 2, ms: 900 } };
  await expect(patient.part(at, "", 100_000)).rejects.toMatchObject({ trouble: "away" });
}, 20_000);

test("[ML51] a folder the Hub makes is one a mail program shows", async () => {
  const { f, imap } = await host("yandex");
  await imap.create("Receipts");
  expect([...f.subscribed]).toEqual(["Receipts"]);
});

import { afterEach, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { entries } from "../../src/secrets/list.ts";
import { showable } from "../../src/secrets/board.ts";
import { secretOf } from "../../src/plugins/store.ts";
import { valuePath } from "../../src/secrets/store.ts";
import { readSettings } from "../../src/settings/settings.ts";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { changePassword, connectMailbox, HOSTS, mailbox, passwordOf, removeMailbox } from "./boxes.ts";
import { mailHome } from "./test-mail.ts";
import { mail, signedIn, type HostKind } from "./test-imap.ts";

afterEach(doneAll);

test("connecting signs in once, keeps nothing that did not work, and changes nothing in the mailbox", async () => {
  const h = await mailHome();
  const { id } = await h.person("Kim", { discord: "1" });
  const { f, box } = await h.connect(id, "icloud", (f) => f.put("INBOX", mail({ subject: "Old" })));
  expect(box).toMatchObject({ host: "imap.mail.me.com", sign_in: "me@example.org", state: "on", approved_at: null });
  expect(f.commands.every((c) => /^(LOGIN|CAPABILITY|LIST|STATUS|LOGOUT)/.test(c))).toBe(true);
  const again = (more: object) => connectMailbox(h.deps, id, { host: HOSTS.icloud, signIn: "other", addresses: ["me@example.org"], password: "app-password", ...more });
  expect(await again({ signIn: "me@example.org" })).toEqual({ why: line("mailAlready", { mailbox: "me@example.org" }) });
  expect(await again({})).toEqual({ why: line("mailRefused", { host: HOSTS.icloud }) });
  expect(await again({ host: "imap.example" + "\r\n.com" })).toEqual({ why: line("mailBadHost") });
  expect(await again({ addresses: [] })).toEqual({ why: line("mailBadAddress") });
  expect(await again({ password: "p\r\nx" })).toEqual({ why: line("mailBadPassword") });
  expect((await h.sql`select 1 from mailboxes`).length).toBe(1);
});

test("[ML03] the app password is a file of the main machine alone, in no row and never shown, and it goes with the mailbox", async () => {
  const h = await mailHome();
  const { id } = await h.person("Kim", { discord: "1" });
  const { f, box } = await h.connect(id, "yandex");
  const name = secretOf("mail", box.person, box.id), file = valuePath(h.t.home, name)!, kept = () => passwordOf(h.t.home, box);
  expect([kept(), statSync(file).mode & 0o777]).toEqual([f.password, 0o600]);
  const listed = (await entries(h.sql, h.t.home, readSettings(h.t.home.settings), h.t.machine)).find((e) => e.name === name);
  expect(listed).toMatchObject({ holder: h.t.machine, title: line("secretMailboxOf", { mailbox: "me@example.org" }) });
  expect(showable(name)).toBe(false);
  expect(JSON.stringify([await h.sql`select * from mailboxes`, await h.sql`select * from secrets`])).not.toContain(f.password);
  f.password = "changed";
  expect(await changePassword(h.deps, box, "wrong")).toBe(line("mailRefused", { host: HOSTS.yandex }));
  expect(kept()).toBe("app-password");
  expect(await changePassword(h.deps, box, "changed")).toBeNull();
  expect(kept()).toBe("changed");
  // A host that says the sign-in back puts no password in a message.
  f.faults.push({ when: /^LOGIN/, how: "NO bad: changed" });
  expect(await changePassword(h.deps, box, "changed")).toBe(line("mailRefused", { host: HOSTS.yandex }));
  await expect(signedIn(Object.assign(f, { faults: [{ when: /^LOGIN/, how: "NO bad: changed" }] }))).rejects.toMatchObject({ message: "NO bad: ***" });
  await removeMailbox(h.deps, (await mailbox(h.sql, box.id))!);
  expect([existsSync(file), (await h.sql`select 1 from mailboxes`).length, (await h.sql`select 1 from secrets where name = ${name}`).length]).toEqual([false, 0, 0]);
});

for (const kind of ["icloud", "gmail", "yandex"] as HostKind[]) {
  const spam = { icloud: "Junk", gmail: "[Gmail]/Spam", yandex: "Spam", other: "INBOX.Junk" }[kind];
  const sent = { icloud: "Sent Messages", gmail: "[Gmail]/Sent Mail", yandex: "Sent", other: "INBOX.Sent" }[kind];

  test(`${kind}: a look finds each new mail once, wherever the host put it, and no old, sent or draft one`, async () => {
    const h = await mailHome();
    const { id } = await h.person("Kim", { discord: "1" });
    const { f, box } = await h.connect(id, kind, (f) => { f.folder("Flat"); f.put("INBOX", mail({ subject: "Old in the inbox", id: "o1" })); f.put("Flat", mail({ subject: "Old in a folder", id: "o2" })); });
    f.put("INBOX", mail({ subject: "In the inbox", id: "n1" }));
    f.put("Flat", mail({ subject: "Put aside by a filter", id: "n2" }));
    f.put(spam, mail({ subject: "In spam", id: "n3" }));
    f.put(sent, mail({ subject: "Sent", id: "s1", from: "me@example.org" }), undefined, { sent: true });
    if (kind === "gmail") f.put("[Gmail]/Drafts", mail({ subject: "Draft", id: "d1", from: "me@example.org" }), undefined, { draft: true });
    // A sent mail a person's program keeps itself has no delivery line, wherever they put it.
    f.put("Flat", "From: me@example.org\r\nSubject: Own copy\r\nMessage-ID: <c@example.org>\r\n\r\nHi\r\n");
    expect(await h.look(box)).toBe(3);
    expect((await h.mails("new")).map((m) => m.subject).sort()).toEqual(["In spam", "In the inbox", "Put aside by a filter"]);
    expect((await h.mails("old")).map((m) => m.subject).sort()).toEqual(["Old in a folder", "Old in the inbox"]);
    const before = f.commands.length;
    expect(await h.look(box)).toBe(0);
    // Nothing changed, so no folder is opened.
    expect(f.commands.slice(before).some((c) => /^(EXAMINE|SELECT|UID)/.test(c))).toBe(false);
  });

  test(`[ML12] ${kind}: a mail moved by hand or numbered afresh is never new again, and a copied id hides nothing`, async () => {
    const h = await mailHome();
    const { id } = await h.person("Kim", { discord: "1" });
    const { f, box } = await h.connect(id, kind, (f) => { f.folder("Flat"); f.put("INBOX", mail({ subject: "Old", id: "o1" })); });
    f.put("INBOX", mail({ subject: "Lease", id: "n1" }));
    expect(await h.look(box)).toBe(1);
    f.carry("Lease", "INBOX", "Flat");
    f.carry("Old", "INBOX", "Flat");
    expect(await h.look(box)).toBe(0);
    f.renumber("Flat");
    expect(await h.look(box)).toBe(0);
    const places = await h.sql`select p.path, p.uid::int as uid, m.subject from mail_places p join mails m on m.id = p.mail where p.path <> '[Gmail]/All Mail' order by uid` as { path: string; subject: string }[];
    expect(places.map((p) => [p.path, p.subject])).toEqual([["Flat", "Lease"], ["Flat", "Old"]]);
    f.put("INBOX", mail({ subject: "Not the lease", id: "n1", route: "a stranger" }));
    expect(await h.look(box)).toBe(1);
    expect((await h.mails("new")).map((m) => m.subject)).toEqual(["Lease", "Not the lease"]);
  });
}

test("[ML12] the same mail in 2 mailboxes is 2 mails, and in 2 labels of one is 1", async () => {
  const h = await mailHome();
  const { id } = await h.person("Kim", { discord: "1" });
  const a = await h.connect(id, "gmail", (f) => f.folder("Home"));
  const b = await h.connect(id, "icloud");
  const raw = mail({ subject: "Both", id: "b" });
  a.f.put("INBOX", raw); a.f.find("Both").in.set("Home", a.f.boxes.get("Home")!.next++);
  b.f.put("INBOX", raw);
  expect([await h.look(a.box), await h.look(b.box)]).toEqual([1, 1]);
  expect((await h.sql`select path from mail_places p join mails m on m.id = p.mail where m.mailbox = ${a.box.id} order by path` as { path: string }[]).map((p) => p.path).sort()).toEqual(["Home", "INBOX", "[Gmail]/All Mail"]);
});

test("a look that breaks off loses nothing: the next one records what is left, once", async () => {
  const h = await mailHome();
  const { id } = await h.person("Kim", { discord: "1" });
  const { f, box } = await h.connect(id, "icloud");
  for (let i = 0; i < 60; i++) f.put("INBOX", mail({ subject: `Mail ${i}`, id: `m${i}` }));
  f.faults.push({ when: /^UID FETCH 26,/, how: "before" });
  await expect(h.look(box)).rejects.toMatchObject({ trouble: "away" });
  expect((await h.mails("new")).length).toBe(25);
  expect(await h.look(box)).toBe(35);
  expect(new Set((await h.mails("new")).map((m) => m.subject)).size).toBe(60);
});

test("a mail that is gone leaves its record for a while, and one that comes back is not new", async () => {
  const h = await mailHome();
  const { id } = await h.person("Kim", { discord: "1" });
  const { f, box } = await h.connect(id, "icloud");
  const raw = mail({ subject: "Lease" });
  f.put("INBOX", raw);
  await h.look(box);
  f.mails = [];
  await h.look(box);
  expect((await h.mails())[0]!.gone_at).not.toBeNull();
  f.put("Archive", raw);
  expect(await h.look(box)).toBe(0);
  expect((await h.mails())[0]!.gone_at).toBeNull();
  f.mails = [];
  await h.look(box);
  h.t.clock.advance(31 * 86_400_000);
  f.put("INBOX", mail({ subject: "Next", id: "x" }));
  await h.look(box);
  expect((await h.mails()).map((m) => m.subject)).toEqual(["Next"]);
});

test("after a restore without the chats' records, what is in the mailbox is not new, and what comes then is", async () => {
  const h = await mailHome();
  const { id } = await h.person("Kim", { discord: "1" });
  const { f, box } = await h.connect(id, "icloud");
  f.put("INBOX", mail({ subject: "Before", id: "a" }));
  await h.look(box);
  await h.sql`delete from mails`; await h.sql`delete from mail_folders`;
  expect(await h.look(box)).toBe(0);
  f.put("INBOX", mail({ subject: "After", id: "b" }));
  expect(await h.look(box)).toBe(1);
});

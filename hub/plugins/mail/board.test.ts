import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginsView } from "../../src/board/api/types-accounts.ts";
import type { StatusView } from "../../src/board/api/types.ts";
import { testBoard, type TestBoard } from "../../src/board/test-board.ts";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { mailboxes } from "./boxes.ts";
import { mailHome, reads, settingsIn } from "./test-mail.ts";
import { mail } from "./test-imap.ts";

afterEach(doneAll);

const page = async <T>(b: TestBoard, path: string): Promise<T> => ((await (await fetch(`http://127.0.0.1:${b.port}/api/v1${path}`)).json()) as { page: T }).page;

test("[ML02] a person's page connects a mailbox by host, sign-in name, addresses and app password, keeps what was typed but the password when the host refuses, and pauses, resumes and removes it", async () => {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const f = await h.host("yandex", (f) => f.put("INBOX", mail({ subject: "Old" })), "imap.example.net");
  const b = await testBoard(h.t);
  const at = "/settings/plugins/mail";
  expect((await b.get(at)).text).toContain(line("mailNoneYet"));
  const typed = { person: String(person), host: "other", server: "imap.example.net", "signIn-other": f.name, addresses: "me@example.org, too@example.org", chat: "new" };
  const no = await b.post("/plugins/mail/connect", { ...typed, "password-other": "wrong-pass" });
  expect(no.text).toContain(line("mailNotConnected", { reason: line("mailRefused", { host: "imap.example.net" }) }));
  expect(no.html).toContain(`value="me@example.org, too@example.org"`);
  expect([no.html.includes("wrong-pass"), (await mailboxes(h.sql)).length]).toEqual([false, 0]);
  expect((await b.post("/plugins/mail/connect", { ...typed, server: "nowhere", "password-other": f.password })).text).toContain(line("mailBadHost"));

  const yes = await b.post("/plugins/mail/connect", { ...typed, "password-other": f.password });
  expect(yes.text).toContain(line("mailConnected", { mailbox: "me@example.org" }));
  const [box] = await mailboxes(h.sql, person);
  expect(box).toMatchObject({ host: "imap.example.net", addresses: ["me@example.org", "too@example.org"], state: "on" });
  expect(yes.html.includes(f.password)).toBe(false);
  // The same in the API, and no secret in it.
  const v = settingsIn(await page<PluginsView>(b, at));
  expect(v.items.map((x) => [x.title, x.controls.map((c) => c.id)])).toEqual([["me@example.org", ["pause", "remove"]]]);
  expect(JSON.stringify(v).includes(f.password)).toBe(false);
  expect((await page<StatusView>(b, "/")).plugins![0]!.items.map((x) => x.lines)).toEqual([[line("mailStatusLine", { mailbox: "me@example.org", received: 0, reported: 0, waiting: 0, time: line("mailNever") })]]);

  const fields = { person: String(person), box: String(box!.id) };
  expect((await b.post("/plugins/mail/pause", fields)).text).toContain(line("mailPaused", { mailbox: "me@example.org" }));
  expect((await mailboxes(h.sql))[0]!.state).toBe("paused");
  await b.post("/plugins/mail/resume", fields);
  expect((await mailboxes(h.sql))[0]!.state).toBe("on");
  expect((await b.post("/plugins/mail/password", { ...fields, password: "another-one" })).text).toContain(line("mailRefused", { host: "imap.example.net" }));
  // Nobody reaches a mailbox by naming another person.
  const { id: other } = await h.person("Robin", { discord: "2" });
  expect((await b.post("/plugins/mail/remove", { person: String(other), box: String(box!.id) })).status).toBe(404);
  await b.post("/plugins/mail/remove", fields);
  expect([(await mailboxes(h.sql)).length, f.in("INBOX")]).toEqual([0, ["Old"]]);
  expect(readFileSync(join(h.t.home.logs, "hub.log"), "utf8").includes(f.password)).toBe(false);
}, 60_000);

test("[ML02] the form starts at the first host with no mailbox yet, and Gmail needs only its address and app password, as Google shows it", async () => {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  await h.connect(person, "icloud");
  const g = await h.host("gmail");
  const b = await testBoard(h.t);
  const form = settingsIn(await page<PluginsView>(b, "/settings/plugins/mail")).add[0]!;
  expect(form.inputs[0]!.value).toEqual(["gmail"]);
  expect(form.inputs.find((i) => i.name === "password-gmail")!.link!.url).toBe("https://myaccount.google.com/apppasswords");
  const grouped = g.password.replace(/(.{4})/g, "$1 ");
  await b.post("/plugins/mail/connect", { person: String(person), host: "gmail", "signIn-gmail": g.name, addresses: g.name.includes("@") ? "" : "kim@gmail.com", "password-gmail": grouped, chat: "new" });
  expect((await mailboxes(h.sql, person)).at(-1)).toMatchObject({ host: "imap.gmail.com", addresses: [g.name.includes("@") ? g.name : "kim@gmail.com"] });
}, 60_000);

test("[ML05] the first mailbox makes the person's Mail chat, or uses the one they pick, and on Telegram they must pick one", async () => {
  const h = await mailHome();
  reads(h, {});
  const { id: kim } = await h.person("Kim", { discord: "1" });
  const f = await h.host("icloud");
  const b = await testBoard(h.t);
  await h.start();
  await b.post("/plugins/mail/connect", { person: String(kim), host: "icloud", "signIn-icloud": f.name, addresses: "me@example.org", "password-icloud": f.password, chat: "new" });
  await h.run(8);
  const [chat] = await h.sql`select c.name, c.state, c.place, c.id from mail_people p join chats c on c.id = p.chat where p.person = ${kim}` as { name: string; state: string; place: string; id: string }[];
  expect(chat).toMatchObject({ name: line("mailChatName"), state: "open" });
  expect((await h.said("discord", chat!.place)).join("\n")).toContain(line("mailChatBrief"));

  const { id: ann } = await h.person("Ann", { telegram: 3 });
  const g = await h.host("gmail");
  const form = { person: String(ann), host: "gmail", "signIn-gmail": g.name, addresses: "ann@example.org", "password-gmail": g.password };
  expect((await b.post("/plugins/mail/connect", { ...form, chat: "" })).text).toContain(line("mailPickChat"));
  expect((await b.post("/plugins/mail/connect", { ...form, chat: "new" })).text).toContain(line("mailPickChat"));
  // Another person's chat is none of theirs.
  expect((await b.post("/plugins/mail/choose", { person: String(ann), chat: chat!.id, preset: "" })).text).toContain(line("mailPickChat"));
  const own = await h.chat(ann, "telegram", "post");
  expect((await b.post("/plugins/mail/choose", { person: String(ann), chat: String(own.id), preset: "" })).text).toContain(line("settingsSaved"));
  expect(Number((await h.sql`select chat from mail_people where person = ${ann}` as { chat: string }[])[0]!.chat)).toBe(Number(own.id));
}, 60_000);

test("[ML08] [ML72] [ML77] what is done to mail that is done is 3 switches among the mail settings, off at first, and the same for all of a person's mailboxes", async () => {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  await h.connect(person, "icloud");
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  const b = await testBoard(h.t), at = "/settings/plugins/mail", form = { person: String(person), chat: String(log.id), preset: "" };
  const shown = async () => { const m = settingsIn(await page<PluginsView>(b, at)); return [...["read", "move", "old"].map((id) => m.forms[0]!.inputs.find((i) => i.id === id)!.value.length), m.items[0]!.lines!.at(-1)]; };
  expect(await shown()).toEqual([0, 0, 0, line("mailBoxLeft")]);
  await b.post("/plugins/mail/choose", { ...form, read: "on" });
  expect(await shown()).toEqual([1, 0, 0, line("mailBoxRead")]);
  await b.post("/plugins/mail/choose", { ...form, move: "on" });
  expect(await shown()).toEqual([0, 1, 0, line("mailBoxMoves")]);
  // Saved again for something else, it is on since the same time.
  const since = (await mailboxes(h.sql))[0]!.approved_at;
  h.t.clock.advance(60_000);
  await b.post("/plugins/mail/choose", { ...form, read: "on", move: "on", old: "on", debug: "on" });
  expect((await mailboxes(h.sql))[0]!.approved_at).toEqual(since);
  expect(await shown()).toEqual([1, 1, 1, line("mailBoxBoth")]);
  await b.post("/plugins/mail/choose", form);
  expect((await mailboxes(h.sql))[0]).toMatchObject({ approved_at: null });
  // The Mac app presses what the page offers it by the API, each with the fields it was given.
  const m = settingsIn(await page<PluginsView>(b, at));
  const press = async (p: { path: string; fields: Record<string, string[]> }, more: Record<string, string[]> = {}) => {
    const r = await fetch(`http://127.0.0.1:${b.port}/api/v1${p.path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: { ...p.fields, ...more } }) });
    return { status: r.status, said: ((await r.json()) as { page?: { notice?: { said: string } } }).page?.notice?.said };
  };
  expect(await press(m.forms[0]!.submit, { chat: [String(log.id)], preset: [""], move: ["on"] })).toEqual({ status: 200, said: line("settingsSaved") });
  expect((await mailboxes(h.sql))[0]!.approved_at).not.toBeNull();
  for (const p of [m.add[0]!!.submit, ...m.items.flatMap((x) => [x.forms![0]!.submit, ...x.controls.filter((c) => c.type === "press")])]) expect([p.path, (await press(p)).status]).toEqual([p.path, 200]);
}, 60_000);

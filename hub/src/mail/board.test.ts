import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PersonView } from "../board/api/types-accounts.ts";
import type { StatusView } from "../board/api/types.ts";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { mailboxes } from "./boxes.ts";
import { mailHome, reads, verdict } from "./test-mail.ts";
import { mail } from "./test-imap.ts";

afterEach(doneAll);

const page = async <T>(b: TestBoard, path: string): Promise<T> => ((await (await fetch(`http://127.0.0.1:${b.port}/api/v1${path}`)).json()) as { page: T }).page;

test("[ML02] a person's page connects a mailbox by host, sign-in name, addresses and app password, keeps what was typed but the password when the host refuses, and pauses, resumes and removes it", async () => {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const f = await h.host("yandex", (f) => f.put("INBOX", mail({ subject: "Old" })), "imap.example.net");
  const b = await testBoard(h.t);
  const at = `/settings/people/${person}`;
  expect((await b.get(at)).text).toContain(line("mailNoneYet"));
  const typed = { person: String(person), host: "other", server: "imap.example.net", signIn: f.name, addresses: "me@example.org, too@example.org", chat: "new" };
  const no = await b.post("/mail/connect", { ...typed, password: "wrong-pass" });
  expect(no.text).toContain(line("mailNotConnected", { reason: line("mailRefused", { host: "imap.example.net" }) }));
  expect(no.html).toContain(`value="me@example.org, too@example.org"`);
  expect([no.html.includes("wrong-pass"), (await mailboxes(h.sql)).length]).toEqual([false, 0]);
  expect((await b.post("/mail/connect", { ...typed, server: "nowhere", password: f.password })).text).toContain(line("mailBadHost"));

  const yes = await b.post("/mail/connect", { ...typed, password: f.password });
  expect(yes.text).toContain(line("mailConnected", { mailbox: "me@example.org" }));
  const [box] = await mailboxes(h.sql, person);
  expect(box).toMatchObject({ host: "imap.example.net", addresses: ["me@example.org", "too@example.org"], state: "on" });
  expect(yes.html.includes(f.password)).toBe(false);
  // The same in the API, and no secret in it.
  const v = (await page<PersonView>(b, at)).mail!;
  expect(v.boxes.map((x) => [x.title, x.controls.map((c) => c.id)])).toEqual([["me@example.org", ["pause", "remove"]]]);
  expect(JSON.stringify(v).includes(f.password)).toBe(false);
  expect((await page<StatusView>(b, "/")).mail!.items.map((x) => x.lines)).toEqual([[line("mailStatusLine", { mailbox: "me@example.org", received: 0, reported: 0, waiting: 0, time: line("mailNever") })]]);

  const fields = { person: String(person), box: String(box!.id) };
  expect((await b.post("/mail/pause", fields)).text).toContain(line("mailPaused", { mailbox: "me@example.org" }));
  expect((await mailboxes(h.sql))[0]!.state).toBe("paused");
  await b.post("/mail/resume", fields);
  expect((await mailboxes(h.sql))[0]!.state).toBe("on");
  expect((await b.post("/mail/password", { ...fields, password: "another-one" })).text).toContain(line("mailRefused", { host: "imap.example.net" }));
  // Nobody reaches a mailbox by naming another person.
  const { id: other } = await h.person("Robin", { discord: "2" });
  expect((await b.post("/mail/remove", { person: String(other), box: String(box!.id) })).status).toBe(404);
  await b.post("/mail/remove", fields);
  expect([(await mailboxes(h.sql)).length, f.in("INBOX")]).toEqual([0, ["Old"]]);
  expect(readFileSync(join(h.t.home.logs, "hub.log"), "utf8").includes(f.password)).toBe(false);
}, 60_000);

test("[ML05] the first mailbox makes the person's Mail chat, or uses the one they pick, and on Telegram they must pick one", async () => {
  const h = await mailHome();
  reads(h, {});
  const { id: kim } = await h.person("Kim", { discord: "1" });
  const f = await h.host("icloud");
  const b = await testBoard(h.t);
  await h.start();
  await b.post("/mail/connect", { person: String(kim), host: "icloud", signIn: f.name, addresses: "me@example.org", password: f.password, chat: "new" });
  await h.run(8);
  const [chat] = await h.sql`select c.name, c.state, c.place, c.id from mail_people p join chats c on c.id = p.chat where p.person = ${kim}` as { name: string; state: string; place: string; id: string }[];
  expect(chat).toMatchObject({ name: line("mailChatName"), state: "open" });
  expect((await h.said("discord", chat!.place)).join("\n")).toContain(line("mailChatBrief"));

  const { id: ann } = await h.person("Ann", { telegram: 3 });
  const g = await h.host("gmail");
  const form = { person: String(ann), host: "gmail", signIn: g.name, addresses: "ann@example.org", password: g.password };
  expect((await b.post("/mail/connect", { ...form, chat: "" })).text).toContain(line("mailPickChat"));
  expect((await b.post("/mail/connect", { ...form, chat: "new" })).text).toContain(line("mailPickChat"));
  // Another person's chat is none of theirs.
  expect((await b.post("/mail/choose", { person: String(ann), chat: chat!.id, preset: "" })).text).toContain(line("mailPickChat"));
  const own = await h.chat(ann, "telegram", "post");
  expect((await b.post("/mail/choose", { person: String(ann), chat: String(own.id), preset: "" })).text).toContain(line("settingsSaved"));
  expect(Number((await h.sql`select chat from mail_people where person = ${ann}` as { chat: string }[])[0]!.chat)).toBe(Number(own.id));
}, 60_000);

test("[ML08] [ML52] File my mail is a switch among the mail settings, off at first, and one for all of a person's mailboxes", async () => {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  await h.connect(person, "icloud");
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  const b = await testBoard(h.t), at = `/settings/people/${person}`, form = { person: String(person), chat: String(log.id), preset: "" };
  const shown = async () => { const m = (await page<PersonView>(b, at)).mail!; return [m.choose!.inputs.filter((i) => ["file", "copy"].includes(i.id)).map((i) => [i.label, i.value]), m.boxes[0]!.lines!.at(-1)]; };
  expect(await shown()).toEqual([[[line("mailFileLabel"), []], [line("mailCopyLabel"), []]], line("mailFilingOff")]);
  await b.post("/mail/choose", { ...form, file: "on" });
  expect(await shown()).toEqual([[[line("mailFileLabel"), ["on"]], [line("mailCopyLabel"), []]], line("mailFilingOn")]);
  // Saved again for something else, it is on since the same time.
  const since = (await mailboxes(h.sql))[0]!.approved_at;
  h.t.clock.advance(60_000);
  await b.post("/mail/choose", { ...form, file: "on", debug: "on" });
  expect((await mailboxes(h.sql))[0]!.approved_at).toEqual(since);
  await b.post("/mail/choose", { ...form, file: "on", copy: "on" });
  expect((await shown())[1]).toBe(line("mailSaveGoing"));
  await b.post("/mail/choose", form);
  expect((await mailboxes(h.sql))[0]).toMatchObject({ approved_at: null, saves: "no" });
  // The Mac app presses what the page offers it by the API, each with the fields it was given.
  const m = (await page<PersonView>(b, at)).mail!;
  const press = async (p: { path: string; fields: Record<string, string[]> }, more: Record<string, string[]> = {}) => {
    const r = await fetch(`http://127.0.0.1:${b.port}/api/v1${p.path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: { ...p.fields, ...more } }) });
    return { status: r.status, said: ((await r.json()) as { page?: { notice?: { said: string } } }).page?.notice?.said };
  };
  expect(await press(m.choose!.submit, { chat: [String(log.id)], preset: [""], file: ["on"] })).toEqual({ status: 200, said: line("settingsSaved") });
  expect((await mailboxes(h.sql))[0]!.approved_at).not.toBeNull();
  for (const p of [m.connect!.submit, ...m.boxes.flatMap((x) => [x.password!.submit, ...x.controls.filter((c) => c.type === "press")])]) expect([p.path, (await press(p)).status]).toEqual([p.path, 200]);
}, 60_000);

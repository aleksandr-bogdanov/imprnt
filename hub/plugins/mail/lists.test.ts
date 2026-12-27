import { afterEach, expect, test } from "bun:test";
import type { PluginsView } from "../../src/board/api/types-accounts.ts";
import { testBoard } from "../../src/board/test-board.ts";
import { ADMIN_LOGIN, DATABASE_NAME } from "../../src/home.ts";
import { upgradeStore } from "../../src/install.ts";
import { doneAll } from "../../src/test-home.ts";
import { connect } from "../../src/store/postgres.ts";
import { line } from "../../src/text/catalog.ts";
import { connectMailbox, removeMailbox } from "./boxes.ts";
import { changeLists } from "./lists.ts";
import { filingOf, listOf, placeWords } from "./takes.ts";
import { mail } from "./test-imap.ts";
import { lists, mailHome, mailSet, reads, settingsIn, verdict, type MailHome } from "./test-mail.ts";

afterEach(doneAll);

/** A mailbox's list as [folder, what goes in]: a chat by its name, a kind, or nothing. */
async function rows(h: MailHome, box: number): Promise<[string, string][]> {
  const names = new Map((await h.sql`select t.id, coalesce(c.name, t.takes) as name from mail_matters t left join chats c on c.id = t.chat` as { id: number; name: string }[]).map((m) => [Number(m.id), m.name]));
  return (await listOf(h.sql, box)).map((r) => [r.folder, r.matter !== null ? names.get(r.matter)! : r.kind ?? ""]);
}
const DEFAULTS: [string, string][] = [["Newsletters", "newsletters"], ["Receipts", "receipts"], ["Seen", "seen"]];

test("[ML73] [ML75] a store from before there were lists gives each mailbox one with every folder said, once, and the mail that waits goes where it went before", async () => {
  const s = await mailSet("icloud", { unlisted: true, waits: true });
  const { h, f, box, person, bank, look, comes, presses } = s;
  const chats = [];
  for (const name of ["car", "health", "school", "trip", "garden", "music", "tax"]) chats.push(await h.chat(person, "discord", name));
  // The store as it was: each folder with its matter, for all mailboxes, and no list.
  const admin = connect(h.t.home, ADMIN_LOGIN, DATABASE_NAME, 1);
  try { await admin`drop table mail_lists`; } finally { await admin.close(); }
  for (const [i, c] of chats.entries()) await h.sql`insert into mail_matters (person, chat, folder, takes) values (${person}, ${c.id}, ${`Folder ${i}`}, ${i ? "" : "only the garage"})`;
  await h.sql`insert into mail_matters (person, chat, takes) values (${person}, ${bank.id}, 'no adverts')`;
  await h.sql`insert into mail_matters (person, folder, takes) values (${person}, 'Club', 'the club')`;
  const before = await h.sql`select id, chat, takes, folder from mail_matters order by id` as { id: number; chat: number | null; takes: string; folder: string | null }[];
  await upgradeStore(h.t.home, h.t.machine);
  const all: [string, string][] = [["Club", "the club"], ...chats.map((c, i): [string, string] => [`Folder ${i}`, c.name]), ...DEFAULTS];
  expect(await rows(h, box.id)).toEqual(all);
  expect(await h.sql`select id, chat, takes from mail_matters order by id`).toEqual(before.map(({ folder: _, ...m }) => m));
  // A second start, also after its person took a folder off, puts nothing back.
  await h.sql`delete from mail_lists where folder in ('Receipts', 'Folder 6')`;
  await upgradeStore(h.t.home, h.t.machine);
  expect(await rows(h, box.id)).toEqual(all.filter(([folder]) => folder !== "Receipts" && folder !== "Folder 6"));

  // A mail judged by the older store names its matter's row, which kept its number.
  reads(h, { Repair: verdict({ matter: 1, say: "The car is ready." }) });
  comes("Repair"); await look();
  const [m] = await h.mails();
  expect(m).toMatchObject({ place: "matter", live: "read" });
  expect([Number(m!.place_matter), placeWords(await filingOf(h.sql, box), m!)]).toEqual([Number(before[0]!.id), "Folder 0"]);
  await presses(chats[0]!, "The car is ready.", line("buttonMailDone"));
  await look();
  expect([f.in("INBOX"), f.in("Folder 0")]).toEqual([[], ["Repair"]]);
}, 60_000);

test("[ML73] each mailbox has a list of its own: one chat has a folder in each, and a new mailbox starts with the 3 common ones", async () => {
  const { h, box, person, flat, f, look, comes } = await mailSet("icloud", { unlisted: true, setUp: (f) => f.folder("Flat") });
  await lists(h, box, flat, "Flat");
  const { f: g, box: second } = await h.connect(person, "gmail", undefined, "too@example.org");
  expect(await rows(h, second.id)).toEqual(DEFAULTS);
  await h.sql`update mailboxes set approved_at = connected_at - interval '1 second'`;
  await lists(h, second, flat, "Home");
  expect([await rows(h, box.id), await rows(h, second.id)]).toEqual([[["Flat", "flat"], ...DEFAULTS], [["Home", "flat"], ...DEFAULTS]]);
  reads(h, { Lease: verdict({ matter: 1, say: "The lease." }), Keys: verdict({ matter: 1, say: "The keys." }) });
  comes("Lease"); g.put("INBOX", mail({ subject: "Keys", id: "keys" }), h.t.clock.now());
  await look(3);
  expect([f.in("Flat"), g.in("Home")]).toEqual([["Lease"], ["Keys"]]);
}, 60_000);

test("[ML74] a new mailbox is offered the list of another, ticked, and a press copies it once with the same chats and moves no mail", async () => {
  const { h, box, person, flat, bank, use } = await mailSet("icloud", { unlisted: true });
  await lists(h, box, flat, "Flat"); await lists(h, box, bank, "Money");
  await use({ action: "matter", folder: "Club", says: "the club", mailbox: box.addresses[0] });
  const { f: g, box: second } = await h.connect(person, "gmail", (f) => { f.folder("Flat"); f.folder("Bank"); f.folder("Old"); }, "too@example.org");
  await h.run(3);
  const b = await testBoard(h.t), url = `http://127.0.0.1:${b.port}/api/v1`;
  const list = async (n = 1) => settingsIn(((await (await fetch(`${url}/settings/plugins/mail`)).json()) as { page: PluginsView }).page).tables![0]!.lists[n]!;
  const add = async (folders: string[]) => (await fetch(`${url}/plugins/mail/folder-pick`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: { person: [String(person)], box: [String(second.id)], folders } }) })).status;
  const l = await list(), pick = l.pick!.inputs[0]!, from = (what: string) => line("mailListFrom", { what, mailbox: box.addresses[0]! });
  expect(l.lead).toBe(line("mailListLike", { mailbox: box.addresses[0]! }));
  expect(pick.choices!.map((c) => [c.label, c.line, pick.value.includes(c.value)])).toEqual([["Club", from(line("mailGoesAlone")), true], ["Flat", from("flat"), true], ["Money", from("bank"), true], ["Bank", line("mailGoesNothing"), false], ["Old", line("mailGoesNothing"), false]]);
  expect(await add(pick.value)).toBe(200);
  expect(await rows(h, second.id)).toEqual(await rows(h, box.id));
  expect(g.in("Flat")).toEqual([]);
  // Off one list, it stays on the other, and is offered again with no tick.
  await changeLists(h.sql, [second], async (tx) => { await tx`delete from mail_lists where mailbox = ${second.id} and folder = 'Money'`; return null; });
  const again = (await list()).pick!.inputs[0]!;
  expect([again.choices![0]!.label, again.value, (await rows(h, box.id)).some(([folder]) => folder === "Money")]).toEqual(["Money", [], true]);
}, 60_000);

test("[ML75] the folders of a person's last mailbox are kept for the next one, and a folder with no chat goes with its last row", async () => {
  const { h, box, person, flat, use } = await mailSet("icloud", { unlisted: true });
  await lists(h, box, flat, "Flat");
  const { f: g, box: second } = await h.connect(person, "gmail", undefined, "too@example.org");
  expect((await use({ action: "matter", folder: "Club", says: "the club", mailbox: second.addresses[0] })).refused).toBe(false);
  await removeMailbox(h.deps, second);
  expect((await h.sql`select folder from mail_matters`)).toEqual([{ folder: null }]);
  await removeMailbox(h.deps, box);
  expect((await h.sql`select folder from mail_matters`)).toEqual([{ folder: "Flat" }]);
  const again = await connectMailbox(h.deps, person, { host: "imap.gmail.com", signIn: g.name, addresses: ["me@example.org"], password: g.password }) as { id: number };
  expect(await rows(h, again.id)).toEqual([["Flat", "flat"], ...DEFAULTS]);
}, 60_000);

test("[ML74] [PG12] on the page a chat is given a folder from its row's menu, which moves it, a kind of mail moves the same way, and a folder may have no chat", async () => {
  const { h, box, person, flat, bank } = await mailSet("icloud", { unlisted: true, setUp: (f) => { f.folder("Flat"); f.folder("Old"); } });
  const b = await testBoard(h.t), at = "/settings/plugins/mail", fields = { person: String(person), box: String(box.id) };
  const list = async () => settingsIn(((await (await fetch(`http://127.0.0.1:${b.port}/api/v1${at}`)).json()) as { page: PluginsView }).page).tables![0]!.lists[0]!;
  const save = async (picks: Record<string, string>, more: Record<string, string> = {}) => {
    const l = await list(), form: Record<string, string> = Object.fromEntries(Object.entries(l.form!.submit.fields).map(([k, v]) => [k, v[0]!]));
    for (const i of l.form!.inputs) form[i.name] = i.value[0]!;
    for (const [folder, value] of Object.entries(picks)) form[l.rows.find((r) => r.name === folder)!.input!] = value;
    return await b.post("/plugins/mail/folders", { ...form, ...more });
  };
  // A new list offers what the mailbox has, and ticks the folder that is called as a chat.
  const first = await list();
  expect([first.lead, first.pick!.inputs[0]!.value]).toEqual([line("mailListOffer", { n: 2 }), ["Flat"]]);
  expect(first.pick!.inputs[0]!.choices!.map((c) => [c.label, c.line])).toEqual([["Flat", "flat"], ["Old", line("mailGoesNothing")]]);
  const ticked = await fetch(`http://127.0.0.1:${b.port}/api/v1/plugins/mail/folder-pick`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: { person: [fields.person], box: [fields.box], folders: ["Flat", "Old"] } }) });
  expect(ticked.status).toBe(200);
  expect(await rows(h, box.id)).toEqual([["Flat", "flat"], ["Old", ""], ...DEFAULTS]);
  const menu = (await list()).form!.inputs.find((i) => i.kind === "choice" && i.value[0] === "")!.choices!;
  expect(menu.map((c) => c.label)).toContain(line("mailGoesNow", { what: "flat", folder: "Flat" }));
  expect(menu[0]!.label).toBe(line("mailGoesNothing"));

  // A press changes only what its person changed, whatever the form says of the rest.
  await save({ Old: `chat:${flat.id}` });
  expect(await rows(h, box.id)).toEqual([["Flat", ""], ["Old", "flat"], ...DEFAULTS]);
  await save({ Flat: `chat:${bank.id}`, Old: "kind:seen" });
  expect(await rows(h, box.id)).toEqual([["Flat", "bank"], ["Seen", ""], ["Newsletters", "newsletters"], ["Receipts", "receipts"], ["Old", "seen"]]);
  expect((await list()).rows.at(-1)).toEqual({ id: expect.any(String), name: "Old", words: line("mailGoesRest") } as never);

  await save({ Seen: "alone" });
  await save({}, { [(await list()).rows.find((r) => r.name === "Seen")!.text!]: "the allotment" });
  expect((await rows(h, box.id))[1]).toEqual(["Seen", "the allotment"]);
  await save({ Seen: "" });
  expect((await h.sql`select 1 from mail_matters where chat is null`)).toHaveLength(0);

  expect((await b.post("/plugins/mail/folder-add", { ...fields, folder: "Trash", goes: "" })).text).toContain(line("mailBadFolder"));
  expect((await b.post("/plugins/mail/folder-add", { ...fields, folder: "Trip", goes: "" })).text).toContain(line("mailListAdded", { folder: "Trip" }));
  const trip = (await list()).rows.find((r) => r.name === "Trip")!.remove!;
  const off = await b.post(trip.path, Object.fromEntries(Object.entries(trip.fields).map(([k, v]) => [k, v[0]!])));
  expect(off.text).toContain(line("mailListTaken", { folder: "Trip" }));
  expect((await rows(h, box.id)).map(([folder]) => folder)).not.toContain("Trip");
}, 60_000);

test("[ML49] [ML74] [PG12] the text beside a chat's folder is the one its agent sets, and one changed meanwhile is refused with what was typed", async () => {
  const { h, box, person, flat, use } = await mailSet("icloud", { unlisted: true });
  await lists(h, box, flat, "Flat");
  const b = await testBoard(h.t), url = `http://127.0.0.1:${b.port}/api/v1`;
  const pageOf = async (r: Response) => ((await r.json()) as { page: PluginsView }).page;
  const read = async () => pageOf(await fetch(`${url}/settings/plugins/mail`));
  const save = async (page: PluginsView, says: string) => {
    const { form, rows } = settingsIn(page).tables![0]!.lists[0]!, fields = { ...form!.submit.fields, ...Object.fromEntries(form!.inputs.map((i) => [i.name, i.value])), [rows[0]!.text!]: [says] };
    return pageOf(await fetch(`${url}/plugins/mail/folders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields }) }));
  };
  const text = (page: PluginsView) => { const { form, rows } = settingsIn(page).tables![0]!.lists[0]!; return form!.inputs.find((i) => i.name === rows[0]!.text)!; };
  const kept = async () => (await h.sql`select takes from mail_matters where person = ${person}` as { takes: string }[])[0]!.takes;
  const page = await read();
  expect(text(page)).toMatchObject({ value: [""], placeholder: line("mailWhichChat") });
  await use({ action: "matter", chat: "flat", says: "the landlord" });
  const refused = await save(page, "only repairs");
  // A program gets what is stored and keeps what was typed itself; the Board's page holds it.
  expect([refused.notice!.code, text(refused).value, await kept()]).toEqual(["stale", ["the landlord"], "the landlord"]);
  const { form } = settingsIn(page).tables![0]!.lists[0]!, one = (f: Record<string, string[]>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v[0]!]));
  expect((await b.post("/plugins/mail/folders", { ...one(form!.submit.fields), ...one(Object.fromEntries(form!.inputs.map((i) => [i.name, i.value]))), [text(page).name]: "only repairs" })).html).toMatch(/data-unsaved>[^]*only repairs<\/textarea>/);
  // Pressed again, now that they were told.
  await save(refused, "only repairs");
  expect([await kept(), (await use({ action: "matters" })).text.includes("only repairs")]).toEqual(["only repairs", true]);
  const long = await save(await read(), "x".repeat(501));
  expect([long.notice!.code, await kept()]).toEqual(["invalid", "only repairs"]);
}, 60_000);

test("[ML75] mail that waits for Done follows a change of the list, and what its person put somewhere themselves does not", async () => {
  const s = await mailSet("icloud", { waits: true });
  const { h, f, box, flat, look, comes, presses, said, id, use } = s;
  await h.sql`update mail_people set debug = true`;
  reads(h, { Lease: verdict({ matter: 1, say: "The lease." }), Rent: verdict({ matter: 1, kind: "receipt", say: "The rent." }), Notes: verdict({ matter: 1, say: "The notes." }) });
  comes("Lease"); comes("Rent"); comes("Notes"); await look();
  await use({ action: "move", mail: await id("Notes"), folder: "Newsletters" });
  const goes = async (subject: string) => { const m = (await h.mails()).find((m) => m.subject === subject)!; return placeWords(await filingOf(h.sql, box), m); };
  expect([await goes("Lease"), await goes("Rent"), await goes("Notes")]).toEqual(["Seen", "Seen", "Newsletters"]);
  await lists(h, box, flat, "Flat");
  await h.run(3);
  expect([await goes("Lease"), await goes("Rent"), await goes("Notes")]).toEqual(["Flat", "Flat", "Newsletters"]);
  expect((await said(flat)).find((t) => t.includes("The lease."))).toContain(`**Will move to:** Flat`);
  await presses(flat, "The lease.", line("buttonMailDone"));
  await look();
  expect(f.in("Flat")).toEqual(["Lease"]);
  // Its folder goes off the list, and Receipts too: the rest goes with everything else.
  await changeLists(h.sql, [box], async (tx) => { await tx`delete from mail_lists where folder in ('Flat', 'Receipts')`; return null; });
  expect([await goes("Rent"), f.in("Flat")]).toEqual(["Seen", ["Lease"]]);
}, 60_000);

test("[ML72] [ML73] a folder on the list with nothing is left alone when mail is moved out of existing folders, and only that one", async () => {
  const old = mail({ subject: "Kept", id: "kept" }), other = mail({ subject: "Loose", id: "loose" }), third = mail({ subject: "Listed", id: "listed" });
  const { h, f, box, person, bank, look, use, id } = await mailSet("icloud", { unlisted: true, setUp: (f) => { f.folder("Mine"); f.folder("Free"); f.folder("Bank"); f.put("Mine", old, new Date("2026-09-01T10:00:00Z")); f.put("Free", other, new Date("2026-09-01T10:00:00Z")); f.put("Bank", third, new Date("2026-09-01T10:00:00Z")); } });
  await h.sql`update mail_people set old_folders = true where person = ${person}`;
  await lists(h, box, bank, "Bank");
  await h.sql`insert into mail_lists (mailbox, folder) values (${box.id}, 'mine')`;
  reads(h, { Kept: verdict({ say: "Kept." }), Loose: verdict({ say: "Loose." }), Listed: verdict({ say: "Listed." }) });
  await look();
  expect((await use({ action: "old", number: 5 })).refused).toBe(false);
  await look(4);
  expect([f.in("Mine"), f.in("Free"), f.in("Bank"), f.in("Seen").sort()]).toEqual([["Kept"], [], [], ["Listed", "Loose"]]);
  // Its person's own word about one mail still moves that one.
  await use({ action: "move", mail: await id("Kept"), folder: "Free" });
  await look();
  expect([f.in("Mine"), f.in("Free")]).toEqual([[], ["Kept"]]);
}, 60_000);

test("[ML48] [ML73] said in words, a folder needs its mailbox named when there are several, and what a chat takes needs none", async () => {
  const { h, box, person, use } = await mailSet("icloud", { unlisted: true });
  const { box: second } = await h.connect(person, "gmail", undefined, "too@example.org");
  const [one, two] = [box.addresses[0]!, second.addresses[0]!];
  expect(await use({ action: "matter", chat: "flat", folder: "Flat" })).toEqual({ text: line("mailAskWhichBox", { mailboxes: `${one}, ${two}` }), refused: true });
  expect(await rows(h, box.id)).toEqual(DEFAULTS);
  expect((await use({ action: "matter", chat: "flat", says: "the landlord" })).refused).toBe(false);
  await use({ action: "matter", chat: "flat", folder: "Flat", mailbox: "all" });
  await use({ action: "matter", chat: "flat", folder: "Home", mailbox: two });
  const said = (await use({ action: "matters" })).text;
  for (const words of [line("mailTakes", { takes: "the landlord" }), line("mailTakesFolderIn", { mailbox: one, folder: "Flat" }), line("mailTakesFolderIn", { mailbox: two, folder: "Home" })]) expect(said).toContain(words);
  expect(await rows(h, second.id)).toEqual([["Home", "flat"], ...DEFAULTS]);
  await use({ action: "unmatter", chat: "flat", mailbox: two });
  expect([await rows(h, box.id), await rows(h, second.id)]).toEqual([[["Flat", "flat"], ...DEFAULTS], DEFAULTS]);
  await use({ action: "unmatter", chat: "flat" });
  expect([await rows(h, box.id), (await h.sql`select 1 from mail_matters`).length]).toEqual([DEFAULTS, 0]);
}, 60_000);

test("[ML73] only a chat on the mailbox's list gets its mail by itself: any other chat is not even named to the reader, and its mail is told in the Mail chat", async () => {
  const { h, box, flat, log, look, comes, said, prompts } = await mailSet("icloud", { unlisted: true });
  await lists(h, box, flat, "Lease");
  reads(h, { Rent: verdict({ matter: 1, say: "The rent goes up." }), Card: verdict({ matter: null, say: "The card was charged." }) });
  comes("Rent"); comes("Card");
  await look(2);
  expect([await said(flat), (await said(log)).filter((t) => t.startsWith("The card"))]).toEqual([["The rent goes up."], ["The card was charged."]]);
  const read = prompts().filter((p) => p.includes("Subject: Card"));
  expect([read.length > 0, read.some((p) => p.includes(line("mailReaderMatterBare", { number: 2, matter: "bank" })))]).toEqual([true, false]);
}, 60_000);

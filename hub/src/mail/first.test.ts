import { afterEach, expect, test } from "bun:test";
import { ownTurn, tool } from "../chat/test-lifecycle.ts";
import type { ChatRow } from "../chat/posts.ts";
import type { Preset } from "../engines/presets.ts";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { mailbox, type Mailbox } from "./boxes.ts";
import { firstReadCost, startFirstRead } from "./first.ts";
import { mailHome, verdict, type MailHome } from "./test-mail.ts";
import { mail, type FakeImap, type HostKind } from "./test-imap.ts";

afterEach(doneAll);

const SORT = line("mailSortTask").slice(0, 60), EVEN = line("mailEvenTask").slice(0, 60), WHOLE = "as a string, or null for a mail";

interface Set { h: MailHome; f: FakeImap; box: Mailbox; person: number; log: ChatRow; /** Presses a button of the last question in the Mail chat. */ press(label: string): Promise<void>; shown(): string; use(args: Record<string, unknown>): Promise<{ text: string; refused: boolean }>; where(): Record<string, string[]> }

/** A mailbox with old mail: 3 in the inbox, 2 in Misc and 1 in Bank. */
async function set(kind: HostKind = "icloud"): Promise<Set> {
  const h = await mailHome();
  const { id: person } = await h.person("Kim", { discord: "1" });
  const log = await h.chat(person, "discord", "mail");
  const { f, box } = await h.connect(person, kind, (f) => {
    f.folder("Misc"); f.folder("Bank");
    let day = 1;
    for (const [folder, subject] of [["INBOX", "Lease"], ["INBOX", "Deposit"], ["INBOX", "Hello"], ["Misc", "Rent 1"], ["Misc", "Statement"], ["Bank", "Card"]] as const) f.put(folder, mail({ subject, id: subject.replace(" ", ""), body: `About ${subject}` }), new Date(Date.UTC(2025, 0, day++)));
  });
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  await h.start();
  await h.run(3);
  const posts = () => h.discord.messages.filter((m) => m.channel_id === log.place && (m.components ?? []).length);
  return {
    h, f, box, person, log,
    async press(label) {
      const m = posts().at(-1)!;
      const b = m.components!.flatMap((r: any) => r.components).find((c: any) => c.label === label);
      void h.discord.press(m.id, "1", b.custom_id);
      await Bun.sleep(100);
      await h.run(8);
    },
    shown: () => posts().at(-1)?.content ?? "",
    async use(args) {
      let got: { text: string; refused: boolean } | null = null;
      const asked = tool(await ownTurn(h, log.id, person), "mail", args).then((r) => { got = r; });
      for (let i = 0; i < 60 && !got; i++) await h.run(1);
      await asked;
      return got!;
    },
    where: () => Object.fromEntries([...f.boxes.keys()].map((b) => [b, f.in(b)]).filter(([, m]) => m!.length)) as Record<string, string[]>,
  };
}
/** The newest mail comes first in a part: Card, Statement, Rent 1, Hello, Deposit, Lease. */
const sorted = (h: MailHome, first: unknown, whole: unknown = {}, even: unknown = {}) => h.script({ cases: [
  { when: WHOLE, steps: [{ text: JSON.stringify(whole) }] }, { when: SORT, steps: [{ text: JSON.stringify(first) }] }, { when: EVEN, steps: [{ text: JSON.stringify(even) }] },
], steps: [{ text: verdict({ folder: 3 }) }] });
const FIRST = { 1: null, 2: "Bank", 3: "Home", 4: "?", 5: "Flat", 6: "Flat" };

test("[ML06] [ML07] the first read starts on a press, reads every old mail once, whole only where its first lines do not say, and changes nothing", async () => {
  const { h, f, box, log, shown, where } = await set();
  const before = where();
  expect(await firstReadCost(h.deps, box, null)).toEqual({ mails: 6, cost: line("mailCostTokens", { tokens: 2 }) });
  const priced = { pays: "key", model: "test/model" } as Preset;
  expect((await firstReadCost(h.deps, box, priced)).mails).toBe(6);
  await h.run(3);
  expect(h.t.engines.calls().length).toBe(0);
  sorted(h, FIRST, { 1: null }, { Home: "Flat" });
  expect(await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!)).toBe(true);
  await h.run(8);
  const prompts = h.t.engines.calls().map((c) => c.stdin || c.args.join(" "));
  expect(prompts.length).toBe(3);
  expect(prompts[0]!.split("\n").filter((l) => l.includes("About ")).every((l) => l.startsWith("| "))).toBe(true);
  expect([prompts[0]!.match(/\| Mail \d+, /g)!.length, prompts[1]!.match(/\| Mail \d+, /g)!.length]).toEqual([6, 1]);
  expect(prompts[1]).toContain("About Hello");
  expect(shown()).toStartWith([line("mailFolders", { mailbox: "me@example.org" }), line("mailFoldersLine", { now: "INBOX", suggested: "Flat", mails: 2, example: "Deposit" }), line("mailFoldersLine", { now: "Misc", suggested: "Bank", mails: 1, example: "Statement" }),
    line("mailFoldersLine", { now: "Misc", suggested: "Flat", mails: 1, example: "Rent 1" }), line("mailFoldersStay", { n: 2 })].join("\n"));
  // Not one of them was reported, moved or marked read.
  expect([(await h.said("discord", log.place)).length, where(), f.mails.some((m) => m.flags.size > 0), f.boxes.has("Flat")]).toEqual([1, before, false, false]);
});

test("[ML07] a first read goes on where it stopped", async () => {
  const { h, box } = await set();
  sorted(h, FIRST);
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.sql`update mails set plan = 'Flat', plan_from = 'INBOX', plan_state = 'read' where subject in ('Lease', 'Deposit', 'Hello')`;
  h.script({ cases: [{ when: EVEN, steps: [{ text: "{}" }] }], steps: [{ text: JSON.stringify({ 1: null, 2: "Bank", 3: "Flat" }) }] });
  await h.run(8);
  expect((h.t.engines.calls()[0]!.stdin || h.t.engines.calls()[0]!.args.join(" ")).match(/\| Mail \d+, /g)!.length).toBe(3);
});

for (const kind of ["icloud", "gmail", "yandex"] as HostKind[]) test(`[ML08] [ML09] [ML34] ${kind}: Approve makes the folders and moves the old mails, names what is empty, and Undo puts every mail back`, async () => {
  const { h, f, box, press, shown, where } = await set(kind);
  const before = where();
  sorted(h, FIRST, { 1: null }, { Home: "Flat" });
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  await press(line("buttonApprove"));
  expect([f.in("INBOX"), f.in("Flat").sort(), f.in("Bank").sort(), f.in("Misc")]).toEqual([["Hello"], ["Deposit", "Lease", "Rent 1"], ["Card", "Statement"], []]);
  expect(f.mails.length).toBe(6);
  // The emptied folder is named and stays.
  expect(shown()).toBe(`${line("mailFoldersDone", { n: 4, mailbox: "me@example.org" })} ${line("mailFoldersEmpty", { folders: "Misc" })}`);
  expect(f.boxes.has("Misc")).toBe(true);
  await press(line("buttonUndo"));
  const sort = (w: Record<string, string[]>) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, [...v].sort()]));
  expect(sort(where())).toEqual(sort(before));
  expect((await h.sql`select 1 from mails where state in ('new', 'reported')`).length).toBe(0);
});

test("[ML08] words correct the open proposal: its message changes, and a press on the older one moves nothing", async () => {
  const { h, f, box, press, shown, use, log } = await set();
  sorted(h, FIRST, { 1: null }, { Home: "Flat" });
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  const old = h.discord.messages.filter((m) => m.channel_id === log.place).at(-1)!;
  const oldId = (old.components as any)[0].components[0].custom_id as string;
  expect((await use({ action: "plan" })).text).toContain("Flat");
  expect(await use({ action: "replan", suggested: "Flat", folder: "Home" })).toEqual({ text: line("mailReplanned"), refused: false });
  expect((await use({ action: "replan", now: "Misc", suggested: "Bank", folder: line("mailStays") })).refused).toBe(false);
  expect((await use({ action: "replan", now: "Misc", folder: "a/b" })).refused).toBe(true);
  expect((await use({ action: "replan", now: "Misc", folder: "junk" })).refused).toBe(true);
  await h.run(2);
  expect(h.discord.messages.filter((m) => m.channel_id === log.place).length).toBe(1);
  expect(shown()).toContain(line("mailFoldersLine", { now: "INBOX", suggested: "Home", mails: 2, example: "Deposit" }));
  expect(shown()).toContain(line("mailFoldersStay", { n: 3 }));
  void h.discord.press(old.id, "1", oldId);
  await Bun.sleep(100);
  await h.run(5);
  expect(f.in("INBOX").length).toBe(3);
  await press(line("buttonApprove"));
  expect([f.in("Home").sort(), f.in("Misc")]).toEqual([["Deposit", "Lease", "Rent 1"], ["Statement"]]);
});

test("[ML08] [ML10] withdrawn, the folders stay as they are; new mail was reported meanwhile and is filed once the proposal is answered", async () => {
  const { h, f, box, press, log, where } = await set();
  sorted(h, FIRST, { 1: null }, { Home: "Flat" });
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  const before = where();
  f.put("INBOX", mail({ subject: "Fresh", id: "new" }));
  h.t.clock.advance(300_000);
  await h.run(4);
  expect((await h.said("discord", log.place)).some((t) => t.includes("Fresh"))).toBe(true);
  expect(f.in("INBOX")).toContain("Fresh");
  await press(line("buttonWithdraw"));
  expect(where()).toEqual({ ...before, Misc: [...before.Misc!, "Fresh"] });
});

test("[ML09] a mail that is no longer where the proposal saw it stays where it is, and a new mail meant for an emptied folder follows the others", async () => {
  const { h, f, box, press } = await set();
  sorted(h, { ...FIRST, 2: "Flat" }, { 1: null }, { Home: "Flat" });
  await startFirstRead(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  // The reader gives it Misc, which the proposal empties.
  f.put("INBOX", mail({ subject: "Fresh", id: "new" }));
  h.t.clock.advance(300_000);
  await h.run(4);
  f.carry("Lease", "INBOX", "Bank");
  h.t.clock.advance(300_000);
  await h.run(4);
  await press(line("buttonApprove"));
  expect([f.in("Bank").sort(), f.in("Flat").sort(), f.in("Misc")]).toEqual([["Card", "Lease"], ["Deposit", "Fresh", "Rent 1", "Statement"], []]);
});

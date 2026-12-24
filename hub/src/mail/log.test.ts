import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import type { ChatRow } from "../chat/posts.ts";
import { mailSet, reads, verdict, type MailSet } from "./test-mail.ts";
import { mail, type FakeImap } from "./test-imap.ts";

afterEach(doneAll);

const logOf = async (s: MailSet): Promise<ChatRow> => (await s.h.sql`select c.* from chats c join mail_people p on p.log = c.id` as ChatRow[])[0]!;
const old = (n: number, setUp?: (f: FakeImap) => void) => (f: FakeImap) => {
  for (let i = 1; i <= n; i++) f.put("INBOX", mail({ subject: `Old ${i}`, id: `o${i}` }), new Date(`2026-10-0${i}T10:00:00Z`));
  setUp?.(f);
};

test("[ML64] the log is a chat of its own with 1 silent entry for every mail, that says where it goes, how long it stays, its sound and why", async () => {
  const s = await mailSet();
  const { h, f, person, flat, log, look, comes, said, loud, use } = s;
  await h.sql`insert into mail_matters (person, chat, folder) values (${person}, ${flat.id}, 'Lease')`;
  reads(h, { Rent: verdict({ matter: 1, say: "The rent goes up." }), Shoes: verdict({ asks: "nothing", kind: "advert", say: "Shoes are cheap." }), Fee: verdict({ asks: "act", by: "now", kind: "receipt", say: "Pay the fee." }), Orders: verdict({ orders: true, say: "Secret words." }) });
  expect(await use({ action: "log" })).toEqual({ text: line("mailLogOn"), refused: false });
  await h.run(4);
  const at = await logOf(s);
  expect(at).toMatchObject({ name: line("mailLogName"), state: "open" });
  comes("Rent"); comes("Shoes"); comes("Fee"); comes("Orders");
  await look();
  const all = await said(at), of = (words: string) => all.filter((t) => t.includes(words));
  for (const [words, ...has] of [
    ["The rent goes up.", ": Rent\n", line("mailLogGoes", { place: "Lease" }), line("mailLogLeaves"), line("mailLogSilent"), line("mailLogChat", { chat: "flat" }), line("mailLogKnow"), line("mailLogProven")],
    ["Shoes are cheap.", line("mailLogGoes", { place: "Rubbish" }), line("mailLogNothing"), line("mailLogAdvert")],
    ["Pay the fee.", line("mailLogGoes", { place: "Receipts" }), "Stays in the inbox until", "Sound on", `${line("mailLogAct")} ${line("mailLogNow")}`],
  ] as string[][]) { expect(of(words!).length).toBe(1); for (const x of has) expect(of(words!)[0]).toContain(x); }
  // What gives orders shows none of its sender's words.
  expect(all.join("\n")).not.toContain("Secret words");
  expect(all.join("\n")).not.toContain(": Orders");
  expect(loud(at)).toEqual([]);
  // It is no matter mail could belong to, and the Mail chat is as it was.
  expect((await said(log)).join("\n")).not.toContain("Why:");
  await look();
  expect(f.in("Lease")).toEqual(["Rent"]);
});

test("[ML64] a log whose chat is gone holds up no mail", async () => {
  const s = await mailSet();
  const { h, f, look, comes, use } = s;
  reads(h, { Letter: verdict() });
  await use({ action: "log" });
  await h.run(4);
  comes("Letter");
  await h.sql`update chats set place = null where id = ${(await logOf(s)).id}`;
  await look(2);
  expect(f.in("Archive")).toEqual(["Letter"]);
});

test("[ML65] the next old mails are judged into the log, the newest batch first, and nothing is moved, told or judged twice", async () => {
  const s = await mailSet("icloud", { answered: false, setUp: old(5, (f) => { f.put("Junk", mail({ subject: "Win", id: "w" })); }) });
  const { h, f, flat, general, log, look, comes, said, prompts, use, id } = s;
  const act = (n: number) => verdict({ asks: "act", by: "2026-12-30", say: `Old thing ${n}.` });
  reads(h, { "Old 1": act(1), "Old 2": act(2), "Old 3": act(3), "Old 4": act(4), "Old 5": act(5), New: verdict({ say: "A new one." }) });
  expect(await use({ action: "old", number: 2 })).toEqual({ text: line("mailOldStarted", { n: 2 }), refused: false });
  await h.run(12);
  const at = await logOf(s), subjects = () => prompts().flatMap((p) => /Subject: (.*)/.exec(p)?.[1] ?? []);
  expect(subjects()).toEqual(["Old 4", "Old 5"]);
  expect(prompts().find((p) => p.includes("Subject: Old 4"))).toContain("Today is 2026-10-04");
  // Its agent's answer to what the chat is for may land between the entries.
  const entries = async () => (await said(at)).filter((t) => t !== "Fine.");
  let all = await entries();
  expect(all.filter((t) => t.includes("Would go to")).length).toBe(2);
  expect(all.at(-1)).toContain("Done: 2 old mails, 4 Oct 2026 to 5 Oct 2026.");
  expect(all.at(-1)).toContain("Older mails left: 3.");
  // The next batch goes on further back, and sees none of the later mail as open.
  await use({ action: "old" });
  await h.run(16);
  expect(subjects()).toEqual(["Old 4", "Old 5", "Old 1", "Old 2", "Old 3"]);
  expect(prompts().find((p) => p.includes("Subject: Old 1"))).not.toContain("Old thing");
  expect(await use({ action: "old" })).toEqual({ text: line("mailOldNone"), refused: true });
  // A correction is kept with the mail it is about.
  await use({ action: "remember", mail: await id("Old 1"), says: "This belongs in Receipts." }, at);
  expect((await use({ action: "words" })).text).toContain("Old thing 1.");
  expect([await said(flat), await said(general), await said(log)]).toEqual([[], [], []]);
  expect(f.in("INBOX").length).toBe(5);
  expect(f.commands.some((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c))).toBe(false);
  comes("New");
  await look();
  all = await entries();
  expect(all.at(-1)).toContain("A new one.");
  expect(all.at(-1)).toContain("Would go to");
});

test("[ML65] an old mail that cannot be read is named in the log and the batch ends", async () => {
  const s = await mailSet("icloud", { answered: false, setUp: old(2) });
  reads(s.h, { "Old 1": "no form", "Old 2": verdict() });
  await s.use({ action: "old" });
  await s.h.run(12);
  const all = (await s.said(await logOf(s))).join("\n");
  expect(all).toContain("Could not be read.");
  expect(all).toContain("not read 1");
  expect(await s.use({ action: "old" })).toEqual({ text: line("mailOldNone"), refused: true });
});

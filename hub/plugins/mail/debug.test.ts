import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../../src/test-home.ts";
import type { ChatRow } from "../../src/chat/posts.ts";
import { line } from "../../src/text/catalog.ts";
import type { PluginsView } from "../../src/board/api/types-accounts.ts";
import { testBoard, type TestBoard } from "../../src/board/test-board.ts";
import { lists, mailSet, PROVEN, reads, settingsIn, verdict, type MailSet } from "./test-mail.ts";
import { setFiling } from "./boxes.ts";
import { mail, type FakeImap } from "./test-imap.ts";

afterEach(doneAll);

const page = async <T>(b: TestBoard, path: string): Promise<T> => ((await (await fetch(`http://127.0.0.1:${b.port}/api/v1${path}`)).json()) as { page: T }).page;
const old = (n: number, setUp?: (f: FakeImap) => void) => (f: FakeImap) => {
  for (let i = 1; i <= n; i++) f.put("INBOX", mail({ subject: `Old ${i}`, id: `o${i}`, lines: [PROVEN] }), new Date(`2026-10-0${i}T10:00:00Z`));
  setUp?.(f);
};

test("[ML64] with debug information on, each mail in the Mail chat says what it needs, who sent it, where it belongs and what is off, in every chat but General", async () => {
  const s = await mailSet();
  const { h, f, box, person, flat, general, log, look, comes, said, posted, presses } = s;
  await lists(h, box, flat, "Lease");
  const act = (say: string) => verdict({ asks: "act", by: "2027-06-01", needs: "send", say });
  reads(h, { Early: verdict({ say: "An early one." }), Club: verdict({ say: "The club meets." }), Rent: verdict({ matter: 1, say: "The rent goes up." }), Shoes: verdict({ asks: "nothing", kind: "advert", say: "Shoes are cheap." }), Fee: verdict({ asks: "act", by: "now", needs: "pay", step: "Pay the 20 euro fee.", kind: "receipt", say: "The club wants its fee." }), Form: act("Send the form."), Odd: verdict({ sure: "mail", say: "Odd." }), Orders: verdict({ orders: true, say: "Secret words." }) });
  comes("Early");
  await look();
  expect((await said(log)).join("\n")).not.toContain("Will move to");
  // The checkbox on the Board, beside the chat it is about.
  const b = await testBoard(h.t), form = { person: String(person), chat: String(log.id), preset: "" };
  const shown = async () => settingsIn(await page<PluginsView>(b, "/settings/plugins/mail")).forms[0]!.inputs.find((i) => i.id === "debug");
  expect(await shown()).toMatchObject({ kind: "switch", value: [], label: line("mailDebugLabel") });
  await b.post("/plugins/mail/choose", { ...form, move: "on", debug: "on" });
  expect(await shown()).toMatchObject({ value: ["on"] });
  // One its person's own rule at the host put in a folder stays there, so nothing says that it was moved.
  f.folder("Clubs"); f.put("Clubs", mail({ subject: "Club", id: "club", lines: [PROVEN] }), h.t.clock.now());
  comes("Rent"); comes("Shoes"); comes("Fee"); comes("Form"); comes("Odd"); comes("Orders");
  await look();
  const all = await said(log), of = (words: string) => all.filter((t) => t.includes(words));
  // The mail that needs its person says what it needs. Only what is off has a warning.
  expect(of("The rent goes up.")).toEqual(["The rent goes up.\n-# **Title:** Rent\n-# **Will move to:** Lease\n-# **Told in:** #flat"]);
  expect(of("The club meets.")).toEqual(["The club meets.\n-# **Title:** Club\n-# **Stays in:** Clubs"]);
  expect(of("Shoes are cheap.")).toEqual(["Shoes are cheap.\n-# **Title:** Shoes\n-# **Will move to:** Seen"]);
  expect(of("The club wants its fee.")).toEqual(["The club wants its fee.\n-# **Title:** Fee\n-# **Will move to:** Receipts"]);
  expect(of("Send the form.").length).toBe(1);
  expect(of("Send the form.")[0]).toContain("Send the form.\n-# **Title:** Form\n");
  expect(of("Odd.")[0]).toContain("Odd.\n");
  expect(of("Odd.")[0]).toEndWith("\n-# **Not sure:** What this mail wants from you");
  // What gives orders shows none of its sender's words.
  expect(all.join("\n")).not.toContain("Secret words");
  expect(all.join("\n")).not.toContain(": Orders");
  expect(await said(flat)).toEqual(["The rent goes up.\n-# **Title:** Rent\n-# **Will move to:** Lease\n-# **Will be read by:** #flat"]);
  expect((await said(general)).join("\n")).not.toContain("Will move to");
  await presses(log, "Send the form.", line("buttonMailSkip"));
  await look();
  expect(f.in("Lease")).toEqual(["Rent"]);
  // Off again, a mail has its line alone.
  await b.post("/plugins/mail/choose", { ...form, move: "on" });
  reads(h, { Late: verdict({ say: "A late one." }) });
  comes("Late");
  await look();
  expect((await said(log)).at(-1)).toBe("A late one.");
}, 60_000);

test("[ML64] once a mail is moved and its chat's agent has read it, its message says so", async () => {
  const { h, f, box, person, flat, look, comes, said, presses, use, id } = await mailSet("icloud", { waits: true });
  await lists(h, box, flat, "Lease");
  await h.sql`update mail_people set debug = true`;
  reads(h, { Rent: verdict({ matter: 1, say: "The rent goes up." }) });
  comes("Rent"); await look();
  expect(await said(flat)).toEqual(["The rent goes up.\n-# **Title:** Rent\n-# **Will move to:** Lease\n-# **Will be read by:** #flat"]);
  await presses(flat, "The rent goes up.", line("buttonMailDone")); await look(3);
  expect(f.in("Lease")).toEqual(["Rent"]);
  expect((await said(flat))[0]).toEndWith("-# **Moved to:** Lease\n-# **Read by:** #flat");
  // Moved once more, it says where it is now.
  await use({ action: "move", mail: await id("Rent"), folder: "Receipts" }); await look(2);
  expect((await said(flat))[0]).toContain("-# **Moved to:** Receipts\n");
}, 60_000);

const NOTHING = verdict({ asks: "nothing" });
const kinds = {
  "Old 1": verdict({ asks: "act", by: "now", needs: "reply", say: "Old one waits for an answer." }), "Old 2": verdict({ asks: "nothing", kind: "reading", say: "Old garden news." }), "Old 3": verdict({ kind: "receipt", say: "Old shop receipt." }),
  "Old 4": verdict({ asks: "nothing", kind: "advert", say: "Old shoes." }), "Old 5": verdict({ matter: 1, say: "Old lease letter." }), "Older": verdict({ say: "Never asked for." }),
};

test("[ML09] [ML65] a batch of old mail goes the way of new mail: each told once in its chat and filed once, what needs its person stays until Done, and the rest of the old mail does not move", async () => {
  const s = await mailSet("icloud", { files: false, setUp: old(5, (f) => { f.put("INBOX", mail({ subject: "Older", id: "older" }), new Date("2026-09-01T10:00:00Z")); f.put("Junk", mail({ subject: "Win", id: "w" })); }) });
  const { h, f, box, person, flat, general, log, look, days, said, posted, prompts, use, presses } = s;
  await lists(h, box, flat, "Lease");
  reads(h, kinds);
  await setFiling(h.deps, person, true);
  h.t.clock.advance(1_000);
  await look();
  expect([f.in("INBOX").length, prompts().length]).toEqual([6, 0]);
  expect(await use({ action: "old", number: 5 })).toEqual({ text: line("mailOldStarted", { n: 5 }), refused: false });
  expect((await use({ action: "old" })).refused).toBe(true);
  await look(3);
  expect(f.in("INBOX").sort()).toEqual(["Old 1", "Older"]);
  expect(["Newsletters", "Receipts", "Seen", "Lease"].map((p) => f.in(p))).toEqual([["Old 2"], ["Old 3"], ["Old 4"], ["Old 5"]]);
  expect(await said(flat)).toEqual(["Old lease letter."]);
  const all = (await said(log)).join("\n");
  for (const words of ["Old one waits for an answer.", "Old garden news.", "Old shop receipt.", "Old shoes."]) expect(all.split(words).length).toBe(2);
  expect(all).not.toContain("Old lease letter.");
  expect((await said(log)).at(-1)).toStartWith(`${line("mailOldDone", { n: 5 })}\n-# **Arrived:** 1 Oct to 5 Oct\n-# **Told here:** 4\n-# **Told in #flat:** 1\n-# **Still to do:** 1\n-# **Old mails left:** 1\n-# **For more:** ${line("mailOldSay", { n: 5 })}`);
  // Its day was over long before anybody asked: no reminder, then or later.
  const before = [log, flat, general].map((c) => posted(c).length);
  await days(8);
  expect([log, flat, general].map((c) => posted(c).length)).toEqual(before);
  expect(f.in("INBOX").sort()).toEqual(["Old 1", "Older"]);
  await presses(log, "Old one waits", line("buttonMailSkip"));
  await look();
  expect([f.in("INBOX"), f.in("Seen")]).toEqual([["Older"], ["Old 4", "Old 1"]]);
  expect(f.commands.filter((c) => /^UID (COPY|MOVE)/.test(c)).length).toBe(5);
  await use({ action: "old" });
  await look(2);
  expect(await use({ action: "old" })).toEqual({ text: line("mailOldNone"), refused: true });
}, 60_000);

test("[ML65] new mail goes before a batch, a day still to come sounds, and with filing off nothing is moved", async () => {
  const s = await mailSet("icloud", { files: false, setUp: old(3, (f) => f.put("INBOX", mail({ subject: "Question", id: "question" }), new Date("2026-11-01T10:00:00Z"), { flags: ["\\Answered"] })) });
  const { h, f, log, general, look, days, comes, said, posted, prompts, use } = s;
  const day = (n: number) => new Date(h.t.clock.now().getTime() + n * 86_400_000).toISOString().slice(0, 10);
  reads(h, { "Old 1": verdict({ asks: "hold", by: day(-3), say: "Over." }), "Old 2": verdict({ asks: "act", by: day(20), say: "Pay in time." }), "Old 3": NOTHING, Question: verdict({ asks: "act", needs: "reply", say: "Answered long ago." }), New: verdict({ say: "A new one." }) });
  comes("New");
  h.t.clock.advance(301_000);
  await use({ action: "old" });
  // The clock moves on only once what was begun has ended.
  await h.run(12);
  await look(3);
  const order = prompts().flatMap((p) => /Subject: (.*)/.exec(p)?.[1] ?? []);
  // Three at a time, side by side.
  expect([order[0], order.slice(1, 4).sort(), order[4]]).toEqual(["New", ["Old 2", "Old 3", "Question"], "Old 1"]);
  const rows = Object.fromEntries((await h.mails()).map((m) => [m.subject, m.live]));
  expect(rows).toMatchObject({ "Old 1": null, "Old 2": "act", "Old 3": null, Question: null });
  expect((await said(log)).at(-1)).toContain(line("mailOldDoneOff", { n: 4 }));
  expect(posted(general)).toEqual([]);
  await days(14);
  expect(posted(general)).toEqual(["Pay in time."]);
  expect([f.in("INBOX").length, f.commands.some((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c))]).toEqual([5, false]);
}, 60_000);

test("[ML65] an old mail that cannot be read is told so like a new one, and the batch ends", async () => {
  const s = await mailSet("icloud", { files: false, setUp: old(2) });
  reads(s.h, { "Old 1": "no form", "Old 2": verdict() });
  await s.use({ action: "old" });
  await s.look(4);
  const all = (await s.said(s.log)).join("\n");
  expect(all).toContain("I could not read a mail from office@example.com");
  expect(all).toContain("**Not read:** 1");
  expect(await s.use({ action: "old" })).toEqual({ text: line("mailOldNone"), refused: true });
});

test("[ML65] a batch takes any old mail in any order: the oldest, by words, days or folder, single ones, and those sorted before", async () => {
  const s = await mailSet("icloud", { files: false, setUp: old(5, (f) => { f.folder("Jobs"); f.put("Jobs", mail({ subject: "Offer", id: "offer", lines: [PROVEN] }), new Date("2026-09-01T10:00:00Z")); f.put("Deleted Messages", mail({ subject: "Gone", id: "gone" })); }) });
  const { h, f, person, log, look, said, prompts, use, id } = s;
  reads(h, Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`Old ${n}`, verdict({ kind: "receipt", asks: "nothing", say: `Number ${n}.` })]).concat([["Offer", verdict({ say: "An offer." })]])));
  await setFiling(h.deps, person, true);
  h.t.clock.advance(1_000);
  const taken = async (args: Record<string, unknown>) => {
    const before = prompts().length, got = await use({ action: "old", ...args });
    // The clock moves on only once what was begun has ended.
    await h.run(12);
    await look(3);
    return got.refused ? got.text : prompts().slice(before).map((p) => /Subject: (.*)/.exec(p)![1]!);
  };
  expect(await taken({ number: 1, order: "oldest", from: "2026-10-01" })).toEqual(["Old 1"]);
  expect(await taken({ words: "Old 3" })).toEqual(["Old 3"]);
  expect(await taken({ from: "2026-10-04", to: "2026-10-04" })).toEqual(["Old 4"]);
  expect(await taken({ folder: "jobs" })).toEqual(["Offer"]);
  expect(await taken({ folder: "Nowhere" })).toBe(line("mailOldNoFolder", { folder: "Nowhere" }));
  expect(await taken({ words: "Old 3" })).toBe(line("mailOldNoSuch"));
  expect([f.in("INBOX").sort(), f.in("Receipts").sort()]).toEqual([["Old 2", "Old 5"], ["Old 1", "Old 3", "Old 4"]]);
  // Sorted afresh, a mail is told again and leaves the folder the Hub put it in.
  reads(h, { "Old 3": verdict({ kind: "advert", asks: "nothing", say: "An advert after all." }), "Old 1": verdict({ kind: "receipt", asks: "nothing", say: "Number 1." }) });
  expect(await taken({ mails: [await id("Old 3")] })).toEqual(["Old 3"]);
  expect([f.in("Receipts").sort(), f.in("Seen"), f.in("Deleted Messages")]).toEqual([["Old 1", "Old 4"], ["Old 3"], ["Gone"]]);
  expect(await taken({ number: 1, again: true, order: "oldest", from: "2026-10-01" })).toEqual(["Old 1"]);
  expect((await said(log)).filter((t) => t.includes("Number 1.")).length).toBe(1);
}, 90_000);

test("[ML65] a batch is told in the order asked for, an old mail its person answered says so and asks for no answer, and its reader knows what came after it", async () => {
  const s = await mailSet("icloud", { files: false, setUp: (f) => {
    f.put("INBOX", mail({ subject: "Question", id: "q1", lines: [PROVEN] }), new Date("2026-10-01T10:00:00Z"), { flags: ["\\Answered"] });
    f.put("INBOX", mail({ subject: "Again", id: "q2", lines: [PROVEN, "References: <q1@example.com>"] }), new Date("2026-10-02T10:00:00Z"));
    f.put("INBOX", mail({ subject: "Other", id: "q3", lines: [PROVEN] }), new Date("2026-10-03T10:00:00Z"));
  } });
  const { h, log, look, said, prompts, use, id } = s;
  reads(h, { Question: verdict({ asks: "act", needs: "reply", say: "Kim, do you come?" }), Again: verdict({ asks: "act", needs: "reply", say: "Bring a cake?" }), Other: verdict({ say: "Something else." }) });
  const told = async (args: Record<string, unknown>) => { await use({ action: "old", ...args }); await h.run(12); await look(2); return (await said(log)).slice(0, -1); };
  expect(await told({ number: 3 })).toEqual(["Something else.", "Bring a cake?", "You replied. Kim, do you come?"]);
  expect((await told({ number: 3, order: "oldest", again: true })).at(-1)).toBe("Something else.");
  await told({ mails: [await id("Question")] });
  const last = prompts().at(-1)!;
  expect([last.includes(line("mailFactAnswered")), last.includes(line("mailReaderLater", { line: "Bring a cake?" }))]).toEqual([true, true]);
}, 60_000);

test("[ML31] [ML65] nothing leaves the inbox before Done: 1 press ends a mail, and 1 under a batch ends all of it that does not need its person", async () => {
  const s = await mailSet("icloud", { waits: true, setUp: old(5) });
  const { h, f, log, look, days, said, use, presses } = s;
  reads(h, { ...kinds, "Old 5": verdict({ say: "Old club letter." }) });
  await use({ action: "old", number: 5 });
  await look(3); await days(40);
  expect(f.in("INBOX").length).toBe(5);
  await presses(log, "Old shoes.", line("buttonMailDone")); await look();
  expect([f.in("INBOX").length, f.in("Seen")]).toEqual([4, ["Old 4"]]);
  await presses(log, "Old garden news.", line("buttonMailAll", { n: 3 })); await look();
  expect([f.in("INBOX"), f.in("Newsletters"), f.in("Receipts")]).toEqual([["Old 1"], ["Old 2"], ["Old 3"]]);
  expect((await said(log)).filter((t) => t.startsWith("-# Done: ")).length).toBe(4);
  expect((await said(log)).at(-1)).toStartWith(`${line("mailChatDone", { n: 3 })}\n${line("mailChatLeft", { left: 1 })}`);
}, 60_000);

test("[ML22] [ML65] a mail that needs its person has a Done of its own, also when it adds to another that came with it", async () => {
  const s = await mailSet("icloud", { waits: true });
  const { h, f, log, look, comes, presses } = s, act = (say: string, more = {}) => verdict({ asks: "act", by: null, needs: "pay", say, ...more });
  reads(h, { Declined: act("The bank declined 500 euro."), Owed: act("500 euro are owed.", { joins: 1, effect: "adds" }) });
  comes("Declined"); comes("Owed"); await look(2);
  for (const words of ["declined 500", "are owed"]) await presses(log, words, line("buttonMailSkip"));
  await look();
  expect(f.in("INBOX")).toEqual([]);
});

test("[ML68] [ML70] each mail of a large batch, read many at a time, has its own message, an advert too, nothing is filed before a press, and 1 press in each chat ends what only waits to be seen", async () => {
  const from = ["shop@example.com", "club@example.com", "bank@example.com", "news@example.com"];
  const s = await mailSet("icloud", { waits: true, setUp: (f) => { for (let i = 1; i <= 24; i++) f.put("INBOX", mail({ subject: `Old ${i}`, id: `o${i}`, from: `Someone <${from[i % 4]}>`, lines: [PROVEN] }), new Date(Date.UTC(2026, 8, i))); } });
  const { h, f, flat, log, look, said, use, presses, prompts } = s;
  // Each run's mails, by their numbers: 1 needs its person, 2 is about the flat, 3 is worth knowing, 4 is a receipt, and the others are adverts.
  const answers = Array.from({ length: 10 }, (_, i) => ({ mail: i + 1, ...JSON.parse(i === 0 ? verdict({ asks: "act", by: null, needs: "pay", step: "Pay it", say: "A fee is due." }) : i === 1 ? verdict({ matter: 1, say: "The landlord writes." }) : i === 2 ? verdict({ kind: "notice", say: "Your data leaked." }) : i === 3 ? verdict({ kind: "receipt", say: "Paid." }) : verdict({ asks: i % 2 ? "nothing" : "hold", kind: "advert", say: "Cheap." })) }));
  h.script({ steps: [{ text: JSON.stringify(answers) }] });
  await use({ action: "old", number: 24 });
  await look(3);
  expect(prompts().filter((p) => p.includes("Subject: Old")).length).toBe(3);
  expect(await said(flat)).toEqual(Array(3).fill("The landlord writes."));
  const all = await said(log), last = all.at(-1)!;
  expect(["A fee is due.", "Your data leaked.", "Cheap.", "Paid."].map((w) => all.filter((t) => t.startsWith(w)).length)).toEqual([3, 3, 12, 3]);
  for (const words of ["**Told in #flat:** 3", "**Told here:** 21"]) expect(last).toContain(words);
  expect([f.in("INBOX").length, f.in("Seen").length, f.in("Receipts").length]).toEqual([24, 0, 0]);
  // It stands under the newest one that only waits to be seen, and nowhere else.
  const newest = all.filter((t) => /^(Your data|Cheap|Paid)/.test(t)).at(-1)!.split("\n")[0]!;
  // The platform takes no edit of the mails' messages for a while.
  await h.sql`update questions set next_try_at = ${new Date(h.t.clock.now().getTime() + 86_400_000)} where kind = 'mail-open' and chat = ${log.id}`;
  await presses(log, newest, line("buttonMailAll", { n: 18 })); await look();
  expect([f.in("INBOX").length, f.in("Seen").length, f.in("Receipts").length]).toEqual([6, 15, 3]);
  // It says so until the last button above is gone.
  const under = async () => (await said(log)).at(-1);
  expect(await under()).toStartWith(`${line("mailChatDone", { n: 18 })}\n${line("mailChatSlow", { minutes: 2 })}\n${line("mailChatLeft", { left: 3 })}`);
  await h.sql`update questions set next_try_at = null`;
  await look(2);
  expect(await under()).toStartWith(`${line("mailChatDone", { n: 18 })}\n${line("mailChatLeft", { left: 3 })}`);
  // In the chat of a matter 1 press is for all its old mails but the marked one, which stays with its buttons.
  await presses(flat, "The landlord writes.", line("buttonMailNot"));
  await presses(flat, "The landlord writes.", line("buttonMailAll", { n: 2 })); await look();
  expect((await said(flat)).filter((t) => t.startsWith("-# Done: ")).length).toBe(2);
  // What is left is named, leads to its message, and is counted out once it is done.
  const sums = async () => (await said(flat)).filter((t) => / done\./.test(t));
  expect((await sums())[0]).toMatch(/^2 done\.\n\*\*1 still to do:\*\*\n- \[The landlord writes\.\]\(https:\/\/discord\.com\/channels\/\d+\/\d+\/\d+\) \(\d+ Sept?\)$/);
  await presses(flat, "The landlord writes.", line("buttonMailNotMarked"));
  await presses(flat, "The landlord writes.", line("buttonMailDone")); await look();
  expect(await sums()).toEqual([line("mailChatOver", { n: 3 })]);
}, 60_000);

test("[ML65] what the person is not done with is sorted again on 1 word: only that, and all that was said of it before is taken off the platform", async () => {
  const s = await mailSet("icloud", { waits: true, setUp: (f) => { for (let i = 1; i <= 24; i++) f.put("INBOX", mail({ subject: `Old ${i}`, id: `o${i}`, lines: [PROVEN] }), new Date(Date.UTC(2026, 8, i))); } });
  const { h, f, flat, log, look, said, use, presses } = s;
  const answers = (say: string) => JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ mail: i + 1, ...JSON.parse(i < 2 ? verdict({ matter: 1, say }) : verdict({ kind: "notice", say: "Worth knowing." })) })));
  h.script({ steps: [{ text: answers("The landlord writes.") }] });
  await use({ action: "old", number: 24 }); await look(3);
  expect([(await said(flat)).length, (await said(log)).length]).toEqual([6, 19]);
  await presses(flat, "The landlord writes.", line("buttonMailDone")); await look();
  expect(await use({ action: "old", open: true })).toEqual({ text: line("mailOldStarted", { n: 23 }), refused: false });
  h.script({ steps: [{ text: answers("The landlord wrote.") }] });
  await look(3); await h.run(8);
  // The one that was done stays as it was, and every other stands there once.
  const now = await said(flat);
  expect([now.filter((t) => t.startsWith("-# Done: ")).length, now.filter((t) => t === "The landlord writes.").length, now.filter((t) => t === "The landlord wrote.").length]).toEqual([1, 0, 6]);
  expect((await h.sql`select 1 from mail_gone`).length).toBe(0);
  expect(f.in("INBOX").length).toBe(23);
  expect(await use({ action: "old", open: true, words: "Nothing like it" })).toEqual({ text: line("mailOldNoSuch"), refused: true });
}, 60_000);

/** Every button in a chat, from its first message to its last. */
const buttons = (s: MailSet, c: ChatRow): string[] => s.h.discord.messages.filter((m) => m.channel_id === c.place).flatMap((m) => (m.components ?? []).flatMap((r: any) => r.components).filter((b: any) => b.label).map((b: any) => b.label));

test("[ML59] [ML70] new mail has the press for all under the newest one that only waits to be seen, it passes over what is to do and what is left out, and what it ended can still be unsubscribed from", async () => {
  const s = await mailSet("icloud", { waits: true });
  const { h, f, log, look, comes, presses, said } = s;
  reads(h, { Hats: verdict({ asks: "nothing", kind: "advert", say: "Cheap hats." }), News: verdict({ say: "Some news." }), Kept: verdict({ say: "Kept for later." }), Fee: verdict({ asks: "act", by: null, needs: "pay", say: "A fee." }) });
  comes("Hats", { from: "Hats <hats@example.com>", lines: [PROVEN, "List-Unsubscribe: <https://one.example.com/off?u=1>", "List-Unsubscribe-Post: List-Unsubscribe=One-Click"] });
  await look();
  // 1 mail has its own Done.
  expect(buttons(s, log).filter((b) => b.startsWith("Mark all"))).toEqual([]);
  for (const m of ["News", "Kept", "Fee"]) { comes(m); await look(); }
  expect(buttons(s, log).filter((b) => b.startsWith("Mark all"))).toEqual([line("buttonMailAll", { n: 3 })]);
  await presses(log, "Kept for later.", line("buttonMailNot")); await look();
  await presses(log, "Some news.", line("buttonMailAll", { n: 2 })); await look();
  expect(f.in("INBOX").sort()).toEqual(["Fee", "Kept"]);
  expect((await said(log)).at(-1)).toStartWith(line("mailChatDone", { n: 2 }));
  await presses(log, "2 done.", line("buttonMailLeaveOne", { sender: "Hats" }));
  for (let i = 0; i < 20 && !(await said(log)).at(-1)!.includes(line("mailNotLeft", { sender: "Hats" })); i++) { await h.run(1); await Bun.sleep(50); }
  expect((await said(log)).at(-1)).toContain(line("mailNotLeft", { sender: "Hats" }));
}, 60_000);

test("[ML70] after a few old mails their chat gets the press for all too, under them, and after a next few it stands under those, for both", async () => {
  const s = await mailSet("icloud", { waits: true, setUp: (f) => { for (let i = 1; i <= 4; i++) f.put("INBOX", mail({ subject: `Old ${i}`, id: `o${i}`, lines: [PROVEN] }), new Date(Date.UTC(2026, 8, i))); } });
  const { h, flat, look, use } = s;
  reads(h, Object.fromEntries([1, 2, 3, 4].map((i) => [`Old ${i}`, verdict({ matter: 1, say: `Letter ${i}.` })])));
  for (const n of [2, 4]) {
    await use({ action: "old", number: 2 }); await look(3);
    expect(buttons(s, flat).filter((b) => b.includes("Mark all"))).toEqual([line("buttonMailAll", { n })]);
  }
  expect(buttons(s, flat).at(-1)).toBe(line("buttonMailAll", { n: 4 }));
}, 60_000);

test("[ML32] [ML70] old mails moved to another chat get the press for all there, and the chat they left keeps none for mails that are gone", async () => {
  const s = await mailSet("icloud", { waits: true, setUp: (f) => { for (let i = 1; i <= 2; i++) f.put("INBOX", mail({ subject: `Old ${i}`, id: `o${i}`, lines: [PROVEN] }), new Date(Date.UTC(2026, 8, i))); } });
  const { h, f, flat, log, look, use, presses } = s;
  reads(h, { "Old 1": verdict({ say: "Letter 1." }), "Old 2": verdict({ say: "Letter 2." }) });
  await use({ action: "old", number: 2 }); await look(3);
  for (const n of [1, 2]) await presses(log, `Letter ${n}.`, "#flat");
  await look();
  expect(buttons(s, log).filter((b) => b.includes("Mark all"))).toEqual([]);
  await presses(flat, "Letter 2.", line("buttonMailAll", { n: 2 })); await look();
  expect(f.in("INBOX")).toEqual([]);
}, 60_000);

test("[ML65] old mail and a search are of the mailbox the person names, and one that is not theirs is answered with those that are", async () => {
  const { h, box, person, use } = await mailSet("icloud", { waits: true, setUp: (f) => { for (let i = 1; i <= 3; i++) f.put("INBOX", mail({ subject: `Here ${i}`, id: `h${i}` }), new Date(Date.UTC(2026, 8, 10 + i))); } });
  const { box: second } = await h.connect(person, "gmail", (g) => { for (let i = 1; i <= 2; i++) g.put("INBOX", mail({ subject: `There ${i}`, id: `t${i}` }), new Date(Date.UTC(2026, 8, i))); }, "too@example.org");
  await h.run(3);
  const [one, two] = [box.addresses[0]!, second.addresses[0]!];
  expect(await use({ action: "old", number: 5, mailbox: "Gmail" })).toEqual({ text: line("mailAskWhichBox", { mailboxes: `${one}, ${two}` }), refused: true });
  const found = (await use({ action: "find", from: "2026-09-01", mailbox: two })).text;
  expect([found.includes("There 1"), found.includes("Here 1")]).toEqual([true, false]);
  expect(await use({ action: "old", number: 5, mailbox: two })).toEqual({ text: line("mailOldStarted", { n: 2 }), refused: false });
  expect((await h.sql`select distinct mailbox from mails where backlog_at is not null`).map((m: { mailbox: number }) => Number(m.mailbox))).toEqual([second.id]);
}, 60_000);

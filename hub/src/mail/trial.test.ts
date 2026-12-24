import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { mailbox } from "./boxes.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";
import { mail } from "./test-imap.ts";
import { startTrial } from "./trial.ts";

afterEach(doneAll);

test("[ML06] [ML08] [ML09] a trial run judges the old mail, moves and tells nothing, shows what it came to in 1 question, and after Approve only new mail is put away", async () => {
  const { h, f, box, flat, general, log, look, comes, said, presses, prompts, use } = await mailSet("icloud", { answered: false, setUp: (f) => {
    f.folder("My own");
    f.put("INBOX", mail({ subject: "Rent", id: "a" }), new Date("2026-10-01T10:00:00Z"));
    f.put("INBOX", mail({ subject: "Fee", id: "b" }), new Date("2026-10-02T10:00:00Z"));
    f.put("My own", mail({ subject: "Odd", id: "c" }), new Date("2026-10-03T10:00:00Z"));
    for (const n of [1, 2, 3]) f.put("INBOX", mail({ subject: `News ${n}`, id: `n${n}`, from: "Weekly Garden <weekly@example.net>" }), new Date(`2026-10-1${n}T10:00:00Z`), { flags: ["\\Seen"] });
    f.put("Junk", mail({ subject: "Win", id: "w" }));
  } });
  const news = verdict({ asks: "nothing", kind: "advert", say: "Garden news." });
  reads(h, { Rent: verdict({ matter: 1, say: "The rent goes up." }), Fee: verdict({ asks: "act", by: "now", say: "Pay the fee." }), Odd: verdict({ sure: "mail", say: "Hard to say." }), "News 1": news, "News 2": news, "News 3": news, New: verdict({ say: "A new one." }) });
  await startTrial(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(12);
  const [q] = await said(log);
  for (const l of [line("mailTrial", { mailbox: "me@example.org", n: 6 }), line("mailTrialChat", { chat: "flat", n: 1 }), line("mailTrialPings", { n: 1 }), line("mailTrialSuch", { line: "Pay the fee." }), line("mailTrialDoubt", { n: 1 }), line("mailTrialReads", { names: "Weekly Garden" })]) expect(q).toContain(l);
  // Each was judged on its own day, the oldest first, and mail in the host's junk was left alone.
  expect(prompts().map((p) => /Subject: (.*)/.exec(p)![1])).toEqual(["Rent", "Fee", "Odd", "News 1", "News 2", "News 3"]);
  expect(prompts()[0]).toContain("Today is 2026-10-01");
  expect([await said(flat), await said(general)]).toEqual([[], []]);
  expect(f.commands.some((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c))).toBe(false);
  await presses(log, "Trial run", line("buttonMailSave"));
  await presses(log, "Trial run", line("buttonApprove"));
  expect((await use({ action: "words" })).text).toContain(line("mailWishReads", { name: "Weekly Garden" }));
  comes("New");
  await look(2);
  expect([f.in("INBOX").length, f.in("My own"), f.in("Archive")]).toEqual([5, ["Odd"], ["New"]]);
  for (const name of ["Receipts", "Newsletters", "Rubbish"]) expect([...f.boxes.keys()]).toContain(name);
});

test("[ML07] a trial run goes on after a stop where it was, and waits behind new mail", async () => {
  const { h, box, log, look, comes, said, prompts } = await mailSet("icloud", { answered: false, setUp: (f) => { for (const n of [1, 2, 3]) f.put("INBOX", mail({ subject: `Old ${n}`, id: `o${n}` })); } });
  reads(h, { "Old 1": verdict(), "Old 2": verdict(), "Old 3": verdict(), New: verdict({ say: "A new one." }) });
  await h.sql`update mails set trial = ${{ answer: null, line: "", place: null, live: false, until: null, pings: 0, item: null }} where subject = 'Old 1'`;
  await h.sql`update mailboxes set trial = 'asked'`;
  comes("New");
  await look();
  await h.run(8);
  expect(prompts().map((p) => /Subject: (.*)/.exec(p)![1])).toEqual(["New", "Old 2", "Old 3"]);
  expect((await said(log)).join("\n")).toContain(line("mailTrial", { mailbox: "me@example.org", n: 2 }));
  void box;
});

test("[ML08] a place its host will not make holds up no other", async () => {
  const { h, f, box, log, look, comes, presses } = await mailSet("other", { answered: false });
  reads(h, { Bill: verdict({ kind: "receipt" }), Letter: verdict() });
  f.faults.push({ when: /^CREATE "INBOX.Receipts"/, how: "NO not here", always: true });
  await startTrial(h.sql, (await mailbox(h.sql, box.id))!);
  await h.run(8);
  await presses(log, "Trial run", line("buttonMailSave"));
  await presses(log, "Trial run", line("buttonApprove"));
  comes("Bill"); comes("Letter");
  await look(2);
  expect([f.in("INBOX"), f.in("INBOX.Archive")]).toEqual([["Bill"], ["Letter"]]);
  expect(f.commands.some((c) => /Deleted|EXPUNGE/.test(c))).toBe(false);
});

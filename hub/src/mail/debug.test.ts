import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import type { PersonView } from "../board/api/types-accounts.ts";
import { testBoard, type TestBoard } from "../board/test-board.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";
import { mail, type FakeImap } from "./test-imap.ts";

afterEach(doneAll);

const page = async <T>(b: TestBoard, path: string): Promise<T> => ((await (await fetch(`http://127.0.0.1:${b.port}/api/v1${path}`)).json()) as { page: T }).page;
const old = (n: number, setUp?: (f: FakeImap) => void) => (f: FakeImap) => {
  for (let i = 1; i <= n; i++) f.put("INBOX", mail({ subject: `Old ${i}`, id: `o${i}` }), new Date(`2026-10-0${i}T10:00:00Z`));
  setUp?.(f);
};

test("[ML64] with debug information on, each mail in the Mail chat says what it needs, who sent it, where it belongs and what is off, and other chats do not", async () => {
  const s = await mailSet();
  const { h, f, person, flat, general, log, look, comes, said, loud, presses } = s;
  await h.sql`insert into mail_matters (person, chat, folder) values (${person}, ${flat.id}, 'Lease')`;
  const act = (say: string) => verdict({ asks: "act", by: "2027-06-01", needs: "send", say });
  reads(h, { Early: verdict({ say: "An early one." }), Rent: verdict({ matter: 1, say: "The rent goes up." }), Shoes: verdict({ asks: "nothing", kind: "advert", say: "Shoes are cheap." }), Fee: verdict({ asks: "act", by: "now", needs: "pay", kind: "receipt", say: "Pay the fee." }), Form: act("Send the form."), Odd: verdict({ sure: "mail", say: "Odd." }), Orders: verdict({ orders: true, say: "Secret words." }) });
  comes("Early");
  await look();
  expect((await said(log)).join("\n")).not.toContain("Belongs in");
  // The checkbox on the Board, beside the chat it is about.
  const b = await testBoard(h.t), form = { person: String(person), chat: String(log.id), preset: "" };
  const shown = async () => (await page<PersonView>(b, `/settings/people/${person}`)).mail!.choose!.inputs.find((i) => i.id === "debug");
  expect(await shown()).toMatchObject({ kind: "switch", value: [], label: line("mailDebugLabel") });
  await b.post("/mail/choose", { ...form, debug: "on" });
  expect(await shown()).toMatchObject({ value: ["on"] });
  comes("Rent"); comes("Shoes"); comes("Fee"); comes("Form"); comes("Odd"); comes("Orders");
  await look();
  const all = await said(log), of = (words: string) => all.filter((t) => t.includes(words));
  // The mail that needs its person has its line in bold and what it needs in full size. All else is small, and only what is off has a warning.
  expect(of("The rent goes up.")).toEqual(["The rent goes up.\n-# **From:** Office\n-# **Belongs in:** Lease\n-# **Told in:** flat"]);
  expect(of("Shoes are cheap.")).toEqual(["Shoes are cheap.\n-# **From:** Office\n-# **Belongs in:** Rubbish"]);
  expect(of("Pay the fee.")).toEqual(["**Pay the fee.**\n**Needs you:** Pay\n-# **From:** Office\n-# **Belongs in:** Receipts, once you're done"]);
  expect(of("Send the form.").length).toBe(1);
  expect(of("Send the form.")[0]).toContain("**Send the form.**\n**Needs you by 1 Jun 2027:** Send documents\n");
  expect(of("Odd.")[0]).toContain("Odd.\n-# **From:** Office\n");
  expect(of("Odd.")[0]).toEndWith("\n-# **Not sure:** What this mail wants from you");
  // What gives orders shows none of its sender's words.
  expect(all.join("\n")).not.toContain("Secret words");
  expect(all.join("\n")).not.toContain(": Orders");
  expect(loud(log)).toEqual([]);
  expect([...await said(flat), ...await said(general)].join("\n")).not.toContain("Belongs in");
  await presses(log, "Send the form.", line("buttonMailGotIt"));
  await look();
  expect(f.in("Lease")).toEqual(["Rent"]);
  // Off again, a mail has its line alone.
  await b.post("/mail/choose", { ...form, debug: "off" });
  reads(h, { Late: verdict({ say: "A late one." }) });
  comes("Late");
  await look();
  expect((await said(log)).at(-1)).toBe("A late one.");
}, 60_000);

test("[ML65] the next old mails are judged into the Mail chat, the newest batch first, and nothing is moved, told or judged twice", async () => {
  const s = await mailSet("icloud", { answered: false, setUp: old(5, (f) => { f.put("Junk", mail({ subject: "Win", id: "w" })); }) });
  const { h, f, flat, general, log, look, comes, said, prompts, use, id } = s;
  const act = (n: number) => verdict({ asks: "act", by: "2026-12-30", say: `Old thing ${n}.` });
  reads(h, { "Old 1": act(1), "Old 2": act(2), "Old 3": act(3), "Old 4": act(4), "Old 5": act(5), New: verdict({ say: "A new one." }) });
  expect(await use({ action: "old", number: 2 })).toEqual({ text: line("mailOldStarted", { n: 2 }), refused: false });
  await h.run(12);
  const subjects = () => prompts().flatMap((p) => /Subject: (.*)/.exec(p)?.[1] ?? []);
  expect(subjects()).toEqual(["Old 4", "Old 5"]);
  expect(prompts().find((p) => p.includes("Subject: Old 4"))).toContain("Today is 2026-10-04");
  const entries = async () => await said(log);
  let all = await entries();
  expect(all.filter((t) => t.includes("**Belongs in:**")).length).toBe(2);
  expect(all.at(-1)).toBe(`${line("mailOldDone", { n: 2 })}\n-# **Arrived:** 4 Oct to 5 Oct\n-# **Archive:** 2\n-# **Need you:** 2\n-# **Old mails left:** 3\n-# **For more:** ${line("mailOldSay")}`);
  // The next batch goes on further back, and sees none of the later mail as open.
  await use({ action: "old" });
  await h.run(16);
  expect(subjects()).toEqual(["Old 4", "Old 5", "Old 1", "Old 2", "Old 3"]);
  expect(prompts().find((p) => p.includes("Subject: Old 1"))).not.toContain("Old thing");
  expect(await use({ action: "old" })).toEqual({ text: line("mailOldNone"), refused: true });
  // A correction is kept with the mail it is about.
  await use({ action: "remember", mail: await id("Old 1"), says: "This belongs in Receipts." }, log);
  expect((await use({ action: "words" })).text).toContain("Old thing 1.");
  expect([await said(flat), await said(general)]).toEqual([[], []]);
  expect(f.in("INBOX").length).toBe(5);
  expect(f.commands.some((c) => /^UID (COPY|MOVE|STORE)|^CREATE/.test(c))).toBe(false);
  comes("New");
  await look();
  all = await entries();
  // New mail shows its line alone while debug information is off.
  expect(all.at(-1)).toBe("A new one.");
});

test("[ML65] an old mail that cannot be read is named and the batch ends", async () => {
  const s = await mailSet("icloud", { answered: false, setUp: old(2) });
  reads(s.h, { "Old 1": "no form", "Old 2": verdict() });
  await s.use({ action: "old" });
  await s.h.run(12);
  const all = (await s.said(s.log)).join("\n");
  expect(all).toContain(`**${line("mailDebugUnread")}**\n-# **From:** office@example.com, 1 Oct\n-# **Not read:** ${line("mailDebugOpen")}`);
  expect(all).toContain("**Not read:** 1");
  expect(await s.use({ action: "old" })).toEqual({ text: line("mailOldNone"), refused: true });
});

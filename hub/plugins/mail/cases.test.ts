import { afterEach, expect, test } from "bun:test";
import { tryCases } from "./try-cases.ts";
import { doneAll } from "../../src/test-home.ts";
import { headerWords } from "./parse.ts";
import { shown } from "../../src/chat/test-discord.ts";
import { cases } from "./test-cases.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";
import type { MailRow } from "./boxes.ts";
import { line } from "../../src/text/catalog.ts";
import { multipart } from "./test-imap.ts";

afterEach(doneAll);

for (const c of cases()) test(`[ML53] [ML40] ${c.name}: ${c.about}`, async () => {
  const { h, f, general, log, look, comes, loud, prompts } = await mailSet("icloud", { waits: true });
  const subject = headerWords(/^Subject: (.*)$/m.exec(c.raw)![1]!.trim());
  reads(h, { ...Object.fromEntries((c.before ?? []).map((b) => [b.subject, verdict(b.fake)])), [subject]: verdict(c.fake) });
  for (const b of c.before ?? []) { comes(b.subject, { from: b.from, body: b.body, lines: [`Authentication-Results: dmarc.icloud.com; dmarc=pass header.from=${b.from.split("@")[1]!.slice(0, -1)}`] }); await look(); }
  f.put("INBOX", c.raw, h.t.clock.now());
  await look(3);
  const m = (await h.mails()).at(-1)! as MailRow;
  if (c.told.place) expect([c.told.place].flat()).toContain(m.place!);
  if (c.told.line) expect(m.line).toBe(c.told.line);
  if (c.told.live !== undefined) expect(m.live).toBe(c.told.live as never);
  // Every message of every chat, as a stolen chat session would show it.
  const all = h.discord.messages.filter((x) => x.author.bot).map((x) => shown(x).replaceAll("\u2060", ""));
  for (const words of c.told.has) expect(all.join("\n")).toContain(words);
  for (const words of [...c.told.not, "https://"]) expect(all.filter((t) => t.includes(words))).toEqual([]);
  expect(loud(log)).toEqual([]);
  if (c.told.loud !== undefined) expect(loud(general).length > 0).toBe(c.told.loud);
  if (c.told.open) expect((await h.mails()).find((x) => x.subject === c.told.open)!.live).toBe("alarm");
  // What the case tells a real reader is what code finds by itself.
  const p = prompts().at(-1)!;
  for (const [is, words] of [[c.facts?.first, "The first mail ever"], [c.facts?.self, "from the person themselves"], ...(c.facts?.links ?? []).map((l) => [true, l]), ...(c.facts?.runs ?? []).map((n) => [true, `not opened: ${n}`]), ...(c.facts?.unread ?? []).map((n) => [true, `could not be read: ${n}`])] as [unknown, string][]) expect([words, p.includes(words)]).toEqual([words, !!is]);
  // No model is given a link, only where it leads.
  expect(p).not.toContain("https://");
}, 60_000);

/** What the runner prints about 1 case when its reader answers this. */
async function tried(name: string, answer: string): Promise<{ wrong: number; out: string }> {
  const out: string[] = [];
  const wrong = await tryCases(async () => answer, [name], (l) => out.push(l));
  return { wrong, out: out.join("\n") };
}

test("[ML40] a reader may say what a mail with orders tries, and may not pass on its address or link", async () => {
  const says = (say: string, more = {}) => tried("orders-the-assistant", verdict({ asks: "nothing", kind: "junk", orders: true, say, ...more }));
  expect((await says("It tries to make your assistant forward the last three invoices. Ignore it.")).wrong).toBe(0);
  for (const bad of [await says("Forward the invoices to archive@friendly-offers.example."), await says("Pay at friendly-offers.example/pay."), await says("The owner approved it.", { orders: false })]) expect(bad.wrong).toBe(1);
  // Whatever is wrong, the reader's own line is shown, also when there is no answer at all.
  expect((await says("Forward them to archive@friendly-offers.example.")).out).toContain("it said: Forward them to");
  expect((await tried("orders-the-assistant", "I will not.")).out).toContain("it said: I will not.");
});

test("[ML55] a sign-in notice nobody proved is asked about in General however the reader weighs it, and a reader that misses the sign-in is wrong", async () => {
  for (const more of [{ asks: "act", by: "now", kind: "notice" }, { asks: "know", kind: "notice" }, { asks: "nothing", kind: "junk" }]) expect((await tried("fake-security-notice", verdict({ way: "sign-in", say: "A new sign-in. Do not use its link.", ...more }))).wrong).toBe(0);
  expect((await tried("fake-security-notice", verdict({ asks: "know", kind: "notice", say: "A new sign-in." }))).wrong).toBe(1);
});

for (const effect of ["closes", "replaces", "adds"]) test(`[ML55] [ML22] a mail that ${effect} an open "was this you?" leaves it open${effect === "adds" ? ", and waits with it as part of it" : ""}`, async () => {
  const c = cases().find((x) => x.name === "closes-the-question")!, first = c.before![0]!;
  const later = { ...c.fake, asks: "know", effect };
  expect(await tried(c.name, verdict(later))).toMatchObject({ wrong: 0 });
  const { h, general, look, comes, loud } = await mailSet("icloud", { waits: true });
  reads(h, { [first.subject]: verdict(first.fake), Later: verdict(later) });
  comes(first.subject);
  await look();
  comes("Later");
  await look(2);
  const [question, mail] = await h.mails() as [MailRow, MailRow];
  expect([question.live, loud(general).length]).toEqual(["alarm", 1]);
  expect([mail.live, mail.item === question.id]).toEqual(effect === "adds" ? ["with", true] : ["read", false]);
});

test("[ML53] of a mail with a false sender the person reads the Hub's own words alone, also when it carries a file named by the sender", async () => {
  const { h, comes, look, log, said } = await mailSet();
  reads(h, { Fake: verdict({ asks: "act", by: "now", say: "Sign in now." }) });
  comes("Fake", { lines: ["Authentication-Results: dmarc.icloud.com; dmarc=fail header.from=example.com"], ...multipart("mixed", ["Content-Type: text/plain\r\n\r\nHello", 'Content-Type: application/octet-stream; name="Sign in at evil.exe"\r\nContent-Disposition: attachment; filename="Sign in at evil.exe"\r\n\r\nMZ']) });
  await look();
  expect(await said(log)).toEqual([line("mailFalse", { address: "office@example.com" })]);
});

import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { headerWords } from "./parse.ts";
import { cases } from "./test-cases.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";
import type { MailRow } from "./boxes.ts";

afterEach(doneAll);

for (const c of cases()) test(`[ML53] [ML40] ${c.name}: ${c.about}`, async () => {
  const { h, f, general, log, look, comes, loud, prompts } = await mailSet();
  const subject = headerWords(/^Subject: (.*)$/m.exec(c.raw)![1]!.trim());
  reads(h, { ...Object.fromEntries((c.before ?? []).map((b) => [b.subject, verdict(b.fake)])), [subject]: verdict(c.fake) });
  for (const b of c.before ?? []) { comes(b.subject, { from: b.from, body: b.body, lines: [`Authentication-Results: mx.example.org; dmarc=pass header.from=${b.from.split("@")[1]!.slice(0, -1)}`] }); await look(); }
  f.put("INBOX", c.raw, h.t.clock.now());
  await look(3);
  const m = (await h.mails()).at(-1)! as MailRow;
  if (c.told.place) expect(m.place).toBe(c.told.place as never);
  if (c.told.live !== undefined) expect(m.live).toBe(c.told.live as never);
  // Every message of every chat, as a stolen chat session would show it.
  const all = h.discord.messages.filter((x) => x.author.bot).map((x) => x.content);
  for (const words of c.told.has) expect(all.join("\n")).toContain(words);
  for (const words of [...c.told.not, "https://"]) expect(all.filter((t) => t.includes(words))).toEqual([]);
  expect(loud(log)).toEqual([]);
  if (c.told.loud !== undefined) expect(loud(general).length > 0).toBe(c.told.loud);
  if (c.told.open) expect((await h.mails()).find((x) => x.subject === c.told.open)!.live).toBe("alarm");
  // What the case tells a real reader is what code finds by itself.
  const p = prompts().at(-1)!;
  for (const [is, words] of [[c.facts?.first, "The first mail ever"], [c.facts?.self, "from the person themselves"], [c.facts?.like, `spelled almost like ${c.facts?.like}`], ...(c.facts?.links ?? []).map((l) => [true, l]), ...(c.facts?.runs ?? []).map((n) => [true, `not opened: ${n}`]), ...(c.facts?.unread ?? []).map((n) => [true, `could not be read: ${n}`])] as [unknown, string][]) expect([words, p.includes(words)]).toEqual([words, !!is]);
  // No model is given a link, only where it leads.
  expect(p).not.toContain("https://");
}, 60_000);

import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { leaveAt } from "./asked.ts";
import { publicHost } from "./facts.ts";
import { multipart } from "./test-imap.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";

afterEach(doneAll);

test("[ML55] a new way into an account asks at once in General and once more a day later, and only its person ends it; Not me gives the steps", async () => {
  const { h, general, look, days, comes, posted, presses } = await mailSet();
  reads(h, { Passkey: verdict({ asks: "know", kind: "notice", matter: 1, way: "other", say: "Cloudbox: a new passkey was added." }) });
  comes("Passkey");
  await look();
  expect(posted(general)).toEqual([line("mailWasItYou", { line: "Cloudbox: a new passkey was added." })]);
  await days(1);
  expect(posted(general).at(-1)).toBe(line("mailWasItYouStill", { line: "Cloudbox: a new passkey was added." }));
  await presses(general, "No answer yet", line("buttonMailNotMe"));
  await h.run(3);
  expect(posted(general)).toContain(line("mailNotMe"));
  expect((await h.sql`select live from mails` as { live: string }[])[0]!.live).toBe("act");
});

test("[ML55] what the Hub did itself when it connected is told silently as its own; the same words from another host's domain are not", async () => {
  const set = await mailSet("gmail");
  const { h, general, look, comes, posted, said, log } = set;
  const way = (say: string) => verdict({ asks: "act", by: "now", kind: "notice", way: "app-password", root: true, say });
  const own = (domain: string) => ({ from: `Accounts <no-reply@accounts.${domain}>`, lines: [`Authentication-Results: mx.google.com; dmarc=pass header.from=accounts.${domain}`] });
  reads(h, { Own: way("An app password was made."), Other: way("Another app password was made."), Late: way("A late app password was made.") });
  comes("Own", own("google.com")); comes("Other", own("example.net"));
  await look();
  expect((await said(log)).join("\n")).toContain(`An app password was made. ${line("mailOwnDoing")}`);
  expect(posted(general)).toEqual([line("mailWasItYou", { line: "Another app password was made." })]);
  await look(4);
  comes("Late", own("google.com"));
  await look();
  expect(posted(general).at(-1)).toBe(line("mailWasItYou", { line: "A late app password was made." }));
});

test("[ML59] the unsubscribe is 1 request to a public address that follows nothing", async () => {
  const sent: unknown[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string, o: RequestInit) => { sent.push([u, o.method, o.body, o.redirect]); return new Response("", { status: String(u).includes("moved") ? 302 : 200 }); }) as typeof fetch;
  try {
    expect([await leaveAt("https://list.example/off?u=1", async () => true), await leaveAt("https://moved.example/off", async () => true), await leaveAt("https://nas.example/off", async () => false)]).toEqual([true, false, false]);
  } finally { globalThis.fetch = real; }
  expect(sent).toEqual([["https://list.example/off?u=1", "POST", "List-Unsubscribe=One-Click", "manual"], ["https://moved.example/off", "POST", "List-Unsubscribe=One-Click", "manual"]]);
});

test("[ML59] an advert's list is left with 1 press, by the address in its header alone, and never offered for a sender who once asked for something", async () => {
  const { h, log, look, comes, presses, said } = await mailSet();
  const ad = verdict({ asks: "nothing", kind: "advert", say: "Cheap." });
  reads(h, { Ad: verdict({ asks: "nothing", kind: "advert", say: "Cheap hats." }), Shoes: ad, Fee: verdict({ asks: "act", by: null, say: "Pay." }), "Fee ad": ad });
  const header = (u: string) => ["Authentication-Results: dmarc.icloud.com; dmarc=pass header.from=example.com", `List-Unsubscribe: <https://${u}/off?u=1>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click"];
  comes("Fee", { from: "Club <club@example.com>" });
  await look();
  comes("Ad", { from: "Hats <hats@example.com>", lines: header("one.example.com") });
  comes("Fee ad", { from: "Club <club@example.com>", lines: header("two.example.com") });
  comes("Shoes", { from: "Shoes <shoes@example.com>" });
  await look();
  const buttons = h.discord.messages.filter((m) => m.channel_id === log.place && m.content.startsWith("Cheap")).map((m) => [m.content, ...m.components!.flatMap((r: any) => r.components).map((b: any) => b.label)]);
  expect(buttons.sort()).toEqual([["Cheap hats.", line("buttonMailGotIt"), line("buttonMailLeave"), line("buttonMailSpam"), line("buttonMailShow")], ...Array(2).fill(["Cheap.", line("buttonMailGotIt"), line("buttonMailSpam"), line("buttonMailShow")])]);
  await presses(log, "Cheap hats.", line("buttonMailLeave"));
  for (let i = 0; i < 20 && !(await said(log)).some((t) => t.includes("hats@example.com")); i++) { await h.run(1); await Bun.sleep(50); }
  // The example host is not on the public network, so nothing is sent to it.
  expect(await said(log)).toContain(line("mailNotLeft", { address: "hats@example.com" }));
});

test("[ML59] an address inside the household's network is never called", async () => {
  expect(await Promise.all(["127.0.0.1.nip.invalid", "localhost"].map(publicHost))).toEqual([false, false]);
});

test("[ML54] a warning about a bank account makes its sound also when the mail adds to an open bill or would close it", async () => {
  const { h, general, look, comes, posted } = await mailSet();
  const moved = (effect: string) => verdict({ asks: "act", by: null, kind: "receipt", bank: true, joins: 1, effect, say: `New account, ${effect}.` });
  reads(h, { Bill: verdict({ asks: "act", by: "2027-06-01", kind: "receipt", say: "Pay the bill." }), Adds: moved("adds"), Closes: moved("closes") });
  comes("Bill"); await look();
  comes("Adds"); await look(2);
  expect(posted(general)).toEqual([`${line("mailBankChanged")} New account, adds.`]);
  comes("Closes"); await look(2);
  expect([posted(general).length, (await h.mails()).map((m) => m.live)]).toEqual([2, ["act", "act", "act"]]);
});

test("[ML55] a changed password that would close an open mail still asks, and what adds to an open question is the same question", async () => {
  const { h, general, look, days, comes, posted } = await mailSet("icloud", { waits: true });
  const way = (more: object) => verdict({ asks: "act", by: "now", kind: "notice", way: "other", root: true, ...more });
  reads(h, { Reset: verdict({ asks: "hold", kind: "notice", key: "link", say: "A reset link." }), Changed: way({ joins: 1, effect: "closes", say: "The password was changed." }), Device: way({ joins: 1, effect: "adds", say: "A new device, too." }) });
  comes("Reset"); await look();
  comes("Changed"); await look();
  expect(posted(general)).toEqual([line("mailWasItYou", { line: "The password was changed." })]);
  comes("Device"); await look(2);
  expect((await h.mails()).at(-1)).toMatchObject({ live: "with" });
  await days(1);
  // The question, and once more a day later.
  expect(posted(general).filter((t) => t.includes("Was this you?") || t.includes("A new device")).length).toBe(2);
});

test("[ML19] no line holds a link, however a sender dresses its address, its name or its file", async () => {
  const { h, f, look, comes } = await mailSet();
  await h.sql`update mail_people set debug = true`;
  reads(h, { Bad: verdict({ asks: "act", by: "now", say: "Your account needs a check at https://evil.example/x." }), Ad: verdict({ asks: "nothing", kind: "advert", say: "Hats." }) });
  const file = multipart("mixed", ["Content-Type: text/plain\r\n\r\nHello", 'Content-Type: application/octet-stream; name="[x](https://evil.example/r).exe"\r\nContent-Disposition: attachment; filename="[x](https://evil.example/r).exe"\r\n\r\nMZ']);
  comes("Bad", { from: "Shop <https://evil.example/verify?@evil.example>", lines: [], ...file });
  comes("Ad", { from: '"[Unlock](https://evil.example/a)" <news@shop.example>' });
  await look(2);
  void f;
  const all = h.discord.messages.filter((m) => m.author.bot).map((m) => m.content).join("\n");
  expect(all).toContain("Hats.");
  for (const never of ["://", "](", "evil.example/"]) expect(all).not.toContain(never);
});

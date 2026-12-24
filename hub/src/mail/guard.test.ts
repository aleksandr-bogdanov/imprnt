import { afterEach, expect, test } from "bun:test";
import { doneAll } from "../test-home.ts";
import { line } from "../text/catalog.ts";
import { leaveAt } from "./asked.ts";
import { alike, ibans, ownerOf, publicHost } from "./facts.ts";
import { mailSet, reads, verdict } from "./test-mail.ts";

afterEach(doneAll);

test("[ML54] bank accounts are found by their own check digits, also with words after them", () => {
  expect(ibans("Pay to DE89 3704 0044 0532 0130 00 BY FRIDAY, order GB00 1234 5678 9012 3456, or gb82west12345698765432.")).toEqual(["DE89370400440532013000", "GB82WEST12345698765432"]);
});

test("[ML53] a domain nearly spelled as a known one is told, and one of the same owner is not", () => {
  expect([alike("mail.nordstern-bamk.example", ["nordstern-bank.example"]), alike("post.nordstern-bank.example", ["nordstern-bank.example"]), alike("garden.example", ["nordstern-bank.example"])]).toEqual(["nordstern-bank.example", null, null]);
  expect([ownerOf("a.b.example.com"), ownerOf("mail.shop.co.uk")]).toEqual(["example.com", "shop.co.uk"]);
});

test("[ML54] a changed bank account pings with the warning first, and is a known one only after Done", async () => {
  const { h, general, look, comes, loud, presses } = await mailSet();
  const bill = (say: string) => verdict({ asks: "act", by: null, kind: "receipt", payee: "Alder", say });
  reads(h, { One: bill("Bill one."), Two: bill("Bill two."), Three: bill("Bill three."), Four: bill("Bill four.") });
  const [a, b] = ["DE89 3704 0044 0532 0130 00", "GB82 WEST 1234 5698 7654 32"];
  comes("One", { body: `IBAN ${a}` }); await look(2);
  comes("Two", { body: `IBAN ${b}` }); await look(2);
  expect(loud(general)).toEqual([`${line("mailBankChanged")} Bill two.`]);
  // The same false one again is no known one.
  comes("Three", { body: `IBAN ${b}` }); await look(2);
  expect(loud(general).length).toBe(2);
  await presses(general, "Bill two.", line("buttonMailDone"));
  comes("Four", { body: `IBAN ${b}` }); await look(2);
  expect(loud(general).length).toBe(2);
  expect((await h.sql`select line from mails where subject = 'One'` as { line: string }[])[0]!.line).toBe(`Bill one. ${line("mailBankFirst")}`);
});

test("[ML55] a new way into an account asks at once in General and once more a day later, and only its person ends it; Not me gives the steps", async () => {
  const { h, general, look, days, comes, loud, presses } = await mailSet();
  reads(h, { Passkey: verdict({ asks: "know", kind: "notice", matter: 1, way: "other", say: "Cloudbox: a new passkey was added." }) });
  comes("Passkey");
  await look();
  expect(loud(general)).toEqual([line("mailWasItYou", { line: "Cloudbox: a new passkey was added." })]);
  await days(1);
  expect(loud(general).at(-1)).toBe(line("mailWasItYouStill", { line: "Cloudbox: a new passkey was added." }));
  await presses(general, "No answer yet", line("buttonMailNotMe"));
  await h.run(3);
  expect(loud(general)).toContain(line("mailNotMe"));
  expect((await h.sql`select live from mails` as { live: string }[])[0]!.live).toBe("act");
});

test("[ML55] what the Hub did itself when it connected is told silently as its own; the same words from another host's domain are not", async () => {
  const set = await mailSet("gmail");
  const { h, general, look, comes, loud, said, log } = set;
  const way = (say: string) => verdict({ asks: "act", by: "now", kind: "notice", way: "app-password", root: true, say });
  const own = (domain: string) => ({ from: `Accounts <no-reply@accounts.${domain}>`, lines: [`Authentication-Results: mx.google.com; dmarc=pass header.from=accounts.${domain}`] });
  reads(h, { Own: way("An app password was made."), Other: way("Another app password was made."), Late: way("A late app password was made.") });
  comes("Own", own("google.com")); comes("Other", own("example.net"));
  await look();
  expect((await said(log)).join("\n")).toContain(`An app password was made. ${line("mailOwnDoing")}`);
  expect(loud(general)).toEqual([line("mailWasItYou", { line: "Another app password was made." })]);
  await look(4);
  comes("Late", own("google.com"));
  await look();
  expect(loud(general).at(-1)).toBe(line("mailWasItYou", { line: "A late app password was made." }));
});

test("[ML55] 3 codes within an hour ask whether it was them", async () => {
  const { h, general, look, comes, loud } = await mailSet();
  const code = (n: number) => verdict({ asks: "hold", kind: "notice", key: "code", keys: [`11122${n}`], say: `A code ${n}.` });
  reads(h, { C1: code(1), C2: code(2), C3: code(3) });
  for (const n of [1, 2, 3]) comes(`C${n}`);
  await look();
  expect(loud(general)).toEqual([line("mailWasItYou", { line: `${line("mailBurst", { n: 3 })} A code 3.` })]);
});

test("[ML62] mail to an address only 1 sender had, from another, says so", async () => {
  const { h, look, comes, log, said } = await mailSet();
  reads(h, Object.fromEntries(["O1", "O2", "O3", "Leak"].map((s) => [s, verdict({ asks: "nothing", kind: "notice", say: `${s}.` })])));
  for (const s of ["O1", "O2", "O3"]) comes(s, { to: "shop@example.org" });
  await look();
  comes("Leak", { to: "shop@example.org", from: "Deals <deals@example.net>", lines: ["Authentication-Results: mx.example.org; dmarc=pass header.from=example.net"] });
  await look();
  expect((await said(log)).join("\n")).toContain(`Leak. ${line("mailGiven", { address: "shop@example.org", domain: "example.com" })}`);
});

for (const [says, live] of [['{"loses":true,"way":null}', "unsure"], ['{"loses":false,"way":null}', null], ['{"loses":false,"way":"sign-in"}', "alarm"], ["I cannot tell.", null]] as [string, string | null][]) test(`[ML57] a second model reads only what would leave with no sound, and its answer ${says} leaves the mail ${live ?? "as the first one judged it"}`, async () => {
  const { h, person, look, comes, prompts, use } = await mailSet();
  const { readSettings } = await import("../settings/settings.ts"), { presetId } = await import("../engines/presets.ts");
  await h.sql`update mail_people set second = ${presetId(readSettings(h.t.home.settings).agents.presets[0]!)} where person = ${person}`;
  await use({ action: "remember", says: "never tell me about terms" });
  const second = line("mailSecondForm").slice(0, 60);
  h.script({ cases: [{ when: second, steps: [{ text: says }] }, { when: "Subject: Terms\n", steps: [{ text: verdict({ asks: "nothing", kind: "notice", say: "Terms changed." }) }] }, { when: "Subject: Open\n", steps: [{ text: verdict({ asks: "act", by: null, say: "Sign it." }) }] }], steps: [{ text: "Fine." }] });
  comes("Terms"); comes("Open");
  await look();
  const asked = prompts().filter((p) => p.includes(second));
  expect(asked.every((p) => p.includes("Subject: Terms") && !p.includes("never tell me about terms"))).toBe(true);
  expect(asked.length).toBeGreaterThan(0);
  expect((await h.sql`select live from mails where subject = 'Terms'` as { live: string | null }[])[0]!.live).toBe(live);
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
  const ad = verdict({ asks: "nothing", kind: "advert", say: "Cheap hats." });
  reads(h, { Ad: ad, Shoes: ad, Fee: verdict({ asks: "act", by: null, say: "Pay." }), "Fee ad": ad });
  const header = (u: string) => ["Authentication-Results: mx.example.org; dmarc=pass header.from=example.com", `List-Unsubscribe: <https://${u}/off?u=1>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click"];
  comes("Fee", { from: "Club <club@example.com>" });
  await look();
  comes("Ad", { from: "Hats <hats@example.com>", lines: header("one.example.com") });
  comes("Fee ad", { from: "Club <club@example.com>", lines: header("two.example.com") });
  comes("Shoes", { from: "Shoes <shoes@example.com>" });
  await look();
  const q = h.discord.messages.filter((m) => m.channel_id === log.place && m.content.startsWith("Adverts")).at(-1)!;
  expect(q.components!.flatMap((r: any) => r.components).map((b: any) => b.label)).toEqual([line("buttonMailLeaveNone"), line("buttonMailLeave", { sender: "Hats" })]);
  await presses(log, "Adverts", line("buttonMailLeave", { sender: "Hats" }));
  for (let i = 0; i < 20 && !(await said(log)).some((t) => t.includes("hats@example.com")); i++) { await h.run(1); await Bun.sleep(50); }
  // The example host is not on the public network, so nothing is sent to it.
  expect(await said(log)).toContain(line("mailNotLeft", { address: "hats@example.com" }));
});

test("[ML59] an address inside the household's network is never called", async () => {
  expect(await Promise.all(["127.0.0.1.nip.invalid", "localhost"].map(publicHost))).toEqual([false, false]);
});

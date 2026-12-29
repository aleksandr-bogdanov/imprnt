import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shown } from "../../src/chat/test-discord.ts";
import { doneAll, onDone } from "../../src/test-home.ts";
import { line } from "../../src/text/catalog.ts";
import { FAKE_MAIL } from "./boxes.ts";
import { decodePart, headersOf, headerWords } from "./parse.ts";
import { asWritten, FAKE_SMTP } from "./send.ts";
import { handOver, letter, quotedPrintable } from "./smtp.ts";
import { mailSet, PROVEN, reads, verdict, type MailSet, over } from "./test-mail.ts";
import { FakeSmtp } from "./test-smtp.ts";

afterEach(doneAll);

const SEND = line("buttonMailSend");
/** A mail that waits for an answer, and the server answers go out by. */
async function waiting(more: Record<string, unknown> = {}, kind: "icloud" | "gmail" = "icloud"): Promise<MailSet & { smtp: FakeSmtp; mail: number; draft(text: string): Promise<{ text: string; refused: boolean }>; drafts(): { content: string; buttons: string[]; id: string; data: string[] }[] }> {
  const s = await mailSet(kind), smtp = await FakeSmtp.start();
  onDone(async () => smtp.stop());
  const file = join(s.h.t.home.root, FAKE_MAIL);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), [FAKE_SMTP]: smtp.port }));
  reads(s.h, { "Prüfung": verdict({ asks: "act", by: null, say: "They want an answer." }) });
  s.comes("Prüfung", { id: "ask", ...more });
  await s.look();
  const mail = await s.id("Prüfung");
  return Object.assign(s, {
    smtp, mail,
    draft: async (text: string) => { const got = await s.use({ action: "draft", mail, text }, s.flat); await s.h.run(3); return got; },
    drafts: () => s.h.discord.messages.filter((m) => m.channel_id === s.flat.place && m.author.bot).map((m) => { const b = (m.components ?? []).flatMap((r: any) => r.components); return { content: m.content, id: m.id, buttons: b.map((x: any) => x.label), data: b.map((x: any) => x.custom_id) }; }),
  });
}

/** Writes in the chat of the drafts as its person, and waits for its agent's turn, which fetches the mail first. */
async function says(s: MailSet, text: string): Promise<void> {
  const before = s.prompts().length;
  s.h.discord.say(s.flat.place!, "1", text);
  for (let i = 0; i < 60 && s.prompts().length === before; i++) { await s.h.run(1, ["turn"]); await Bun.sleep(60); }
  await s.h.run(3);
}

test("[ML35] [ML36] [ML39] only the press sends, exactly the text shown, once, in its thread, with a copy that ends the wait", async () => {
  const s = await waiting({ lines: [PROVEN, "References: <first@example.com>"] });
  const text = "Guten Tag,\n\n.ja, *gern* für 108 €.\n\nGrüße";
  expect(await s.draft(text)).toEqual({ text: line("mailDraftShown", { mail: s.mail }), refused: false });
  const [shown] = s.drafts();
  expect(shown!.buttons).toEqual([SEND]);
  for (const part of ["office@example.com", "Re: Prüfung", "me@example.org", asWritten("discord", text)]) expect(shown!.content).toContain(part);
  // A yes in words is a message like any other, and no action of the tool sends.
  await says(s, "yes, send it");
  expect(await s.use({ action: "send", mail: s.mail }, s.flat)).toEqual({ text: line("mailAskWhat"), refused: true });
  expect((await s.h.sql`select state from questions where kind = 'mail-draft'` as { state: string }[]).map((q) => q.state)).toEqual(["open"]);
  expect(s.smtp.commands).toEqual([]);
  await s.presses(s.flat, "Prüfung", SEND);
  expect(s.smtp.taken.length).toBe(1);
  const { from, to, raw } = s.smtp.taken[0]!, cut = raw.indexOf("\r\n\r\n"), h = headersOf(Buffer.from(raw.slice(0, cut + 4)));
  expect([from, to, headerWords(h.get("subject")![0]!), h.get("in-reply-to")![0]!.trim(), h.get("references")![0]!.match(/<[^>]+>/g)]).toEqual(["me@example.org", "office@example.com", "Re: Prüfung", "<ask@example.com>", ["<first@example.com>", "<ask@example.com>"]]);
  expect(decodePart(Buffer.from(raw.slice(cut + 4)), "quoted-printable").toString().replace(/\r\n/g, "\n").trimEnd()).toBe(text);
  expect(s.drafts()[0]!.content).toStartWith("Sent, ");
  expect(s.drafts()[0]!.buttons).toEqual([]);
  // The old button does nothing any more.
  void s.h.discord.press(shown!.id, "1", shown!.data[0]!);
  await s.h.run(5);
  expect([s.smtp.taken.length, s.f.boxes.get("Sent Messages")!.next]).toEqual([1, 2]);
  await s.look();
  expect((await s.h.sql`select ended from mails where id = ${s.mail}`)[0]).toEqual({ ended: "answered" });
});

test("[ML36] a newer draft takes the older one's button, and another person's press sends nothing", async () => {
  const s = await waiting();
  await s.h.person("Sam", { discord: "2" });
  await s.draft("One.");
  const [one] = s.drafts();
  await s.draft("Two.");
  const [old, two] = s.drafts();
  expect([old!.content, old!.buttons, two!.buttons]).toEqual([line("mailDraftReplaced"), [], [SEND]]);
  void s.h.discord.press(one!.id, "1", one!.data[0]!);
  void s.h.discord.press(two!.id, "2", two!.data[0]!);
  await Bun.sleep(100);
  await s.h.run(5);
  expect(s.smtp.commands).toEqual([]);
  await s.presses(s.flat, "Two.", SEND);
  expect(s.smtp.taken.map((t) => t.raw.trimEnd().split("\r\n").at(-1))).toEqual(["Two."]);
});

test("[ML36] [ML37] a text too long is refused whole, an answer that goes elsewhere says so, and a mail that deceives or gives orders gets none", async () => {
  const s = await waiting({ lines: [PROVEN, "Reply-To: Desk <desk@other.example>"] });
  const long = await s.draft("x".repeat(1_900));
  expect([long.refused, s.drafts().length]).toEqual([true, 0]);
  await s.draft("Hello.");
  expect(s.drafts()[0]!.content).toContain("desk@other.example");
  expect(s.drafts()[0]!.content).toContain(line("mailDraftOther", { address: "office@example.com" }));
  for (const set of [`proof = 'failed', answer = answer || '{"kind": "junk"}'`, `proof = 'proven', answer = answer || '{"orders": true}'`]) {
    await s.h.sql.unsafe(`update mails set ${set} where id = ${s.mail}`);
    expect(await s.draft("Hello.")).toEqual({ text: line("mailDraftNever"), refused: true });
  }
});

test("[ML39] a refusal says why and the button works again; a line that broke at the end is never tried again", async () => {
  const s = await waiting();
  await s.draft("Hello.");
  s.smtp.fault = { when: /^RCPT/, how: "550 no such person" };
  await s.presses(s.flat, "Hello.", SEND);
  expect(s.drafts()[0]!.content).toContain(line("mailSendRefused", { reason: "550 no such person" }));
  expect([s.smtp.taken.length, s.drafts()[0]!.buttons]).toEqual([0, [SEND]]);
  s.smtp.fault = { when: /^\.$/, how: "drop" };
  await s.presses(s.flat, "Hello.", SEND);
  await s.look(2);
  expect(s.drafts()[0]!.content).toStartWith(line("mailSendUnclear"));
  expect([s.drafts()[0]!.buttons, s.smtp.commands.filter((c) => c === "DATA").length, s.f.boxes.get("Sent Messages")!.next]).toEqual([[], 1, 1]);
});

test("[ML39] a Hub that stopped while it sent does not send again", async () => {
  const s = await waiting();
  await s.draft("Hello.");
  await s.h.sql`update questions set state = 'approved', by_person = person, decided_at = now() where kind = 'mail-draft'`;
  await s.h.sql`update mail_drafts set state = 'sending'`;
  await s.h.run(5);
  expect(s.drafts()[0]!.content).toStartWith(line("mailSendUnclear"));
  expect(s.smtp.commands).toEqual([]);
});

test("[ML39] Gmail keeps its own copy, so the Hub adds none", async () => {
  const s = await waiting({}, "gmail");
  await s.draft("Hello.");
  await s.presses(s.flat, "Hello.", SEND);
  expect([s.smtp.taken.length, s.f.commands.filter((c) => c.startsWith("APPEND")).length]).toEqual([1, 0]);
});

test("[ML36] [ML03] no value adds a header, long words stay whole, and no password goes out unencrypted", async () => {
  const raw = letter({ from: "me@example.org", to: "a@example.com\r\nBcc: b@example.com", subject: `Hi\r\nBcc: c@example.com ${"ü".repeat(80)}`, text: "x", id: "<1@example.org>", answers: null, refs: [], at: new Date(0) });
  expect([...headersOf(Buffer.from(raw)).keys()]).not.toContain("bcc");
  expect(raw.split("\r\n").every((l) => l.length <= 998)).toBe(true);
  const text = `${"lang ü=".repeat(60)} \nend `;
  expect(decodePart(Buffer.from(quotedPrintable(text)), "quoted-printable").toString()).toBe(text.replace("\n", "\r\n"));
  const smtp = await FakeSmtp.start();
  onDone(async () => smtp.stop());
  await expect(handOver({ host: "127.0.0.1", port: smtp.port, secure: "starttls" }, "me", "app-password", "a@example.com", "b@example.com", raw)).rejects.toThrow("502");
  expect(smtp.commands.some((c) => c.startsWith("AUTH"))).toBe(false);
});

test("[ML66] [ML21] [ML36] Reply starts the agent of the mail's own chat once, words change the draft, and Send ends the mail there", async () => {
  const s = await waiting();
  const { h, flat, log, smtp } = s;
  reads(h, { Fee: verdict({ asks: "act", by: null, needs: "reply", matter: 1, say: "The club asks if you come." }), Bill: verdict({ asks: "act", by: null, needs: "pay", matter: 1, say: "The club wants 5 euro." }) });
  s.comes("Fee", { id: "fee", body: "Do you come on Sunday?" }); s.comes("Bill");
  await s.look();
  const at = (words: string) => h.discord.messages.find((m) => m.channel_id === flat.place && shown(m).includes(words))!;
  const labels = (words: string) => (at(words).components ?? []).flatMap((r: any) => r.components).map((b: any) => b.label);
  expect([labels("if you come"), labels("5 euro")]).toEqual([[line("buttonMailReply"), line("buttonMailSkip"), line("buttonMailShow")], [line("buttonMailTell"), line("buttonMailSkip"), line("buttonMailShow")]]);
  expect((await s.said(log)).join("\n")).not.toContain("The club");

  const fee = await s.id("Fee"), wanted = line("mailReplyWanted", { mail: fee }), runs = () => s.prompts().filter((p) => p.includes(wanted));
  const reply = at("if you come").components!.flatMap((r: any) => r.components)[0].custom_id;
  void h.discord.press(at("if you come").id, "1", reply); void h.discord.press(at("if you come").id, "1", reply);
  await Bun.sleep(100);
  for (let i = 0; i < 60 && !runs().length; i++) { await h.run(1, ["turn"]); await Bun.sleep(60); }
  await h.run(5);
  expect(runs().length).toBe(1);
  expect(runs()[0]).toContain("| Do you come on Sunday?");
  // It is still open, with its buttons.
  expect(labels("if you come")).toEqual([line("buttonMailReply"), line("buttonMailSkip"), line("buttonMailShow")]);

  await s.use({ action: "draft", mail: fee, text: "Yes." }, flat);
  await h.run(3);
  await says(s, "say it warmer");
  // The agent has the draft and the number of its mail beside those words.
  expect(s.prompts().at(-1)).toContain(`about mail ${fee}]`);
  expect(s.prompts().at(-1)).toContain("| Yes.");
  await s.use({ action: "draft", mail: fee, text: "Yes, gladly!" }, flat);
  await h.run(3);
  expect(smtp.taken).toEqual([]);
  await s.presses(flat, "gladly", SEND);
  expect(smtp.taken.map((t) => t.raw.trimEnd().split("\r\n").at(-1))).toEqual(["Yes, gladly!"]);
  await s.look();
  expect(await s.said(flat)).toContain(over(line("mailQAnswered", { line: "The club asks if you come." })));
  expect(smtp.taken.length).toBe(1);
}, 60_000);

test("[ML16] [ML35] a mail nobody could read is read when its person wants to answer it, and is then told as one that needs them", async () => {
  const s = await waiting();
  reads(s.h, { Odd: "I would rather not." });
  s.comes("Odd", { id: "odd" });
  await s.look(4);
  const [{ id }] = await s.h.sql`select id from mails where state = 'unread'` as [{ id: number }];
  reads(s.h, { Odd: verdict({ asks: "act", by: null, needs: "reply", say: "They ask again." }) });
  expect((await s.use({ action: "draft", mail: Number(id), text: "Hello." }, s.flat)).refused).toBe(false);
  await s.h.run(3);
  expect(s.drafts().at(-1)!.content).toContain("Re: Odd");
  await s.look();
  expect(await s.said(s.log)).toContain("They ask again.");
});

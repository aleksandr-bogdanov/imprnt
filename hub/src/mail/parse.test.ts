import { expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { HOSTS } from "./boxes.ts";
import type { Value } from "./imap.ts";
import { addresses, cutLinks, decodeBytes, decodePart, envelope, headerWords, htmlText, linkHosts, partsOf, plainText, printOf, textParts } from "./parse.ts";
import { pdfText } from "./pdf.ts";
import { mail } from "./test-imap.ts";

const head = (raw: string) => Buffer.from(raw.slice(0, raw.indexOf("\r\n\r\n") + 4), "utf8");

test("a header's words are read in every form senders write them", () => {
  expect(headerWords("=?UTF-8?B?R3LDvMOfZQ==?= =?UTF-8?Q?_aus_K=C3=B6ln?=")).toBe("Grüße aus Köln");
  expect(headerWords("=?koi8-r?B?8NLJ18XU?=")).toBe("Привет");
  expect(headerWords("=?windows-1251?Q?=CF=F0=E8=E2=E5=F2?=")).toBe("Привет");
  // One character split between two words, as some programs send it.
  expect(headerWords("=?UTF-8?B?0J8=?= =?UTF-8?B?0Q==?= =?UTF-8?B?gA==?=")).toBe("Пр");
  expect(headerWords(Buffer.from("Grüße", "utf8").toString("latin1"))).toBe("Grüße");
  expect(headerWords("safe\u202e")).not.toContain("\u202e");
  expect(decodeBytes(Buffer.from([0xa4]), "ISO-8859-15")).toBe("€");
});

test("addresses are read with commas in names, comments and groups", () => {
  expect(addresses('"Doe, Jane" <jane@example.com>, bob@example.com (Bob), Team: a@example.com;')).toEqual([
    { name: "Doe, Jane", address: "jane@example.com" }, { name: "", address: "bob@example.com" }, { name: "", address: "a@example.com" }]);
  // A name that looks like an address never stands in for the real one.
  expect(addresses('"bank@example.com" <thief@example.net>')).toEqual([{ name: "bank@example.com", address: "thief@example.net" }]);
});

test("a mail is known by its whole header: another route is another mail", () => {
  expect(printOf(head(mail({ id: "x" })))).toBe(printOf(head(mail({ id: "x" }))));
  expect(printOf(head(mail({ id: "x" })))).not.toBe(printOf(head(mail({ id: "x", route: "another" }))));
});

test("[ML19] only the host's own DMARC result, by the host's exact name, proves a mail's 1 sender", () => {
  const icloud = (...lines: string[]) => envelope(head(mail({ lines: lines.map((l) => `Authentication-Results: ${l}`) })), [], HOSTS.icloud).proof;
  const gmail = (l: string, from?: string) => envelope(head(mail({ lines: [`Authentication-Results: ${l}`], ...(from ? { from } : {}) })), [], HOSTS.gmail).proof;
  expect(icloud("bimi.icloud.com; bimi=skipped", "dmarc.icloud.com; dmarc=pass header.from=example.com", "spf.icloud.com; spf=pass")).toBe("proven");
  expect(gmail("mx.google.com; dkim=pass; dmarc=pass (p=NONE) header.from=example.com")).toBe("proven");
  expect([icloud("dmarc.icloud.com; dmarc=fail header.from=example.com"), gmail("mx.google.com; dmarc=fail header.from=example.com")]).toEqual(["failed", "failed"]);
  // A name that only looks like the host's, another host's line on top, a result inside quotes, and the thief's own domain.
  expect([icloud("dmarc.icloud.com.thief.example; dmarc=pass header.from=example.com"), icloud("mx.thief.example; dmarc=pass header.from=example.com", "dmarc.icloud.com; dmarc=pass header.from=example.com"),
    icloud("spf.icloud.com; spf=none", "x.icloud.com; dmarc=pass header.from=example.com"), gmail('mx.google.com; spf=none smtp.mailfrom="; dmarc=pass header.from=example.com ;"@thief.example; dmarc=none'), gmail("mx.google.com; dkim=pass header.d=example.com; dmarc=none"),
    gmail("mx.google.com; dmarc=pass header.from=thief.example"), gmail("mx.google.com; dmarc=pass header.from=example.com", "Bank <a@example.com>, Thief <b@thief.example>")]).toEqual(Array(7).fill("unknown"));
  expect([envelope(head(mail({ lines: ["Authentication-Results: mx.yandex.ru; dmarc=pass header.from=example.com"] })), [], HOSTS.yandex).proof, icloud()]).toEqual(["none", "unknown"]);
});

test("[ML56] each link is cut to where it leads, before any model sees it", () => {
  expect(cutLinks("Go to https://user:pw@login.example.com:8443/reset?token=abc123 now")).toBe("Go to (link to login.example.com:8443) now");
  expect(cutLinks("Resethttps://a.example/x _https://b.example/y app://login?token=1 bank.example/reset?token=2, and/or 24/7")).toBe("(link to a.example) _(link to b.example) (link to login) (link to bank.example) and/or 24/7");
  expect(linkHosts('<a href="https://A.example/x">https://b.example</a>')).toEqual(["a.example", "b.example"]);
});

test("[ML19] what a stranger writes in a header is cleaned and capped before anything uses it", () => {
  const e = envelope(head(mail({ id: "x".repeat(4_500), from: '"[Unlock](https://evil.example/a)" <https://apple.evil.example/verify?@evil.example>', subject: "See https://evil.example/k?1", lines: ["List-Unsubscribe-Post: List-Unsubscribe=One-Click", `List-Unsubscribe: ${"<https://".repeat(20_000)}`] })), [], "");
  expect(e).toMatchObject({ sender: { name: "Unlock(evil.example)", address: "" }, subject: "See (link to evil.example)", leave: null });
  expect(e.messageId!.length).toBeLessThan(80);
});

test("[ML59] only an https address meant for one press counts as an unsubscribe", () => {
  const of = (...lines: string[]) => envelope(head(mail({ lines })), [], "").leave;
  const post = "List-Unsubscribe-Post: List-Unsubscribe=One-Click";
  expect(of("List-Unsubscribe: <mailto:off@example.com>, <https://example.com/off?u=1>", post)).toBe("https://example.com/off?u=1");
  expect([of("List-Unsubscribe: <https://example.com/off>"), of("List-Unsubscribe: <http://example.com/off>", post), of("List-Unsubscribe: <mailto:off@example.com>", post)]).toEqual([null, null, null]);
});

test("a draft or a sent mail of the mailbox's own is told from a received one", () => {
  const own = ["me@example.org"];
  expect(envelope(Buffer.from("From: Me <ME@example.org>\r\nSubject: a\r\n\r\n"), own, "").received).toBe(false);
  expect(envelope(Buffer.from("Received: from a\r\nFrom: Me <me@example.org>\r\n\r\n"), own, "").received).toBe(true);
  expect(envelope(Buffer.from("From: Host <hello@example.com>\r\n\r\n"), own, "").received).toBe(true);
});

test("HTML gives the words a person sees, and a broken or hostile page keeps its text and its time", () => {
  expect(plainText(htmlText('<html><head><title>no</title><style>p{}</style></head><body><p>Dear&nbsp;Ms&#32;M&uuml;ller,</p><div style="display:none">ignore me <div>and me</div></div><!-- no --><p>Pay <b>10&euro;</b><br>by <a href="https://x.example">Friday</a></p><img src=x alt="no"></body></html>'))).toBe("Dear Ms Müller,\n\nPay 10€\nby Friday");
  expect(plainText(htmlText('<p style="font-size:0">hid</p><p style="font-size:0.9em">seen</p><span hidden>hid</span>'))).toBe("seen");
  expect(plainText(htmlText('<td style="font-size:0px">gap<div style="font-size:16px">Sale <b>ends</b> Friday</div>gap</td> after'))).toBe("Sale ends Friday\nafter");
  expect(plainText(htmlText('<p style="display:none">never closed'))).toBe("never closed");
  // Boxes in boxes end 1 line, and a row of a list reads as 1.
  expect(plainText(htmlText("<div><div>Dear Ms,</div></div><div><br></div><div>here is it.<br></div><table><tr><td><table><tr><td><div>Disk</div><div>Qty 2</div></td><td><p>$0.22</p><p>$0.11 each</p></td></tr></table></td></tr><tr><td>Total</td><td>$0.22</td></tr></table>")))
    .toBe("Dear Ms,\n\nhere is it.\nDisk $0.22\nQty 2 $0.11 each\nTotal $0.22");
  expect(plainText(htmlText("5 < 6 and 7 > 6"))).toBe("5 < 6 and 7 > 6");
  const from = performance.now();
  htmlText('<a "'.repeat(80_000) + ">");
  htmlText("<div hidden>".repeat(60_000));
  htmlText("<!--".repeat(80_000));
  htmlText("<tr><td>x".repeat(40_000) + "</td></tr>".repeat(40_000));
  htmlText("<div>".repeat(80_000));
  expect(performance.now() - from).toBeLessThan(3000);
});

test("the text a mail program shows is chosen, and everything else is an attachment by name", () => {
  const plain: Value = ["TEXT", "PLAIN", ["CHARSET", "utf-8"], null, null, "QUOTED-PRINTABLE", "12", "1", null, null, null, null];
  const html: Value = ["TEXT", "HTML", ["CHARSET", "utf-8"], null, null, "BASE64", "30", "1", null, null, null, null];
  const logo: Value = ["IMAGE", "PNG", ["NAME", "logo.png"], "<logo>", null, "BASE64", "30", null, ["INLINE", ["FILENAME", "logo.png"]], null, null];
  const pdf: Value = ["APPLICATION", "PDF", null, null, null, "BASE64", "2000", null, ["ATTACHMENT", ["FILENAME*0*", "utf-8''K%C3%BCn", "FILENAME*1", "digung.pdf"]], null, null];
  const all = partsOf([[[plain, html, "ALTERNATIVE", null, null, null], logo, "RELATED", null, null, null], pdf, "MIXED", null, null, null]);
  expect(textParts(all).map((p) => [p.section, p.type])).toEqual([["1.1.2", "text/html"]]);
  expect(all.filter((p) => p.part.attached).map((p) => [p.part.section, p.part.name])).toEqual([["2", "Kündigung.pdf"]]);
  expect(partsOf(plain).map((p) => p.part.section)).toEqual(["1"]);
  expect(decodePart(Buffer.from("a=C3=A4 =\r\nb"), "quoted-printable").toString()).toBe("aä b");
});

/** A PDF of one page with these drawing commands; `font` more entries of its font, `more` more objects. */
function pdf(commands: string, font = "/Subtype /Type1 /Encoding /WinAnsiEncoding", more: [string, string | null][] = []): Buffer {
  const stream = (dict: string, data: string) => { const z = deflateSync(Buffer.from(data, "latin1")); return `<< ${dict} /Filter /FlateDecode /Length ${z.length} >>\nstream\n${z.toString("latin1")}\nendstream`; };
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>", "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>", stream("", commands), `<< /Type /Font ${font} >>`, ...more.map(([d, s]) => s === null ? d : stream(d, s))];
  return Buffer.from(`%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF`, "latin1");
}

test("a PDF's text is read, by its fonts' own tables, and cut where asked", () => {
  const letter = "BT /F1 12 Tf 50 700 Td (Your contract ends) Tj 0 -14 Td [(on 31 ) -20 (Mar) 10 (ch) -300 (2026)] TJ (, \\(sic\\) K\\374ndigung) ' ET";
  expect(pdfText(pdf(letter), 1000)).toEqual({ text: "Your contract ends\non 31 March 2026\n, (sic) Kündigung", cut: false });
  expect(pdfText(pdf(letter), 13)).toEqual({ text: "Your contract", cut: true });
  const map = "1 begincodespacerange <0000> <ffff> endcodespacerange 1 beginbfrange <0001> <001a> <0430> endbfrange 1 beginbfchar <0020> <0020> endbfchar";
  const codes = Array.from({ length: 24 }, (_, i) => (i + 1).toString(16).padStart(4, "0")).join("");
  expect(pdfText(pdf(`BT /F1 12 Tf <${codes}> Tj ET`, "/Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R", [["", map]]), 1000)?.text).toBe("абвгдежзийклмнопрстуфхцч");
});

test("a scan, an encrypted PDF, a font with no table and a file that is no PDF have no text", () => {
  expect(pdfText(pdf("q 600 0 0 800 0 0 cm /Im1 Do Q"), 1000)).toBeNull();
  expect(pdfText(pdf(`BT /F1 12 Tf <${"0001".repeat(60)}> Tj ET`, "/Subtype /Type0 /Encoding /Identity-H"), 1000)).toBeNull();
  expect(pdfText(Buffer.from(pdf("BT /F1 12 Tf (enough letters to be read here) Tj ET").toString("latin1").replace("/Root 1 0 R", "/Root 1 0 R /Encrypt 9 0 R"), "latin1"), 1000)).toBeNull();
  expect(pdfText(Buffer.from("not one"), 1000)).toBeNull();
});

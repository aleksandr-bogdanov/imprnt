import { expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { wordsOf } from "./apart.ts";
import { canRun, fileText } from "./files.ts";

/** A ZIP of these files. */
function zip(files: Record<string, string | Buffer>, o: { size?: number } = {}): Buffer {
  const parts: Buffer[] = [], list: Buffer[] = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const z = deflateRawSync(Buffer.from(data as string)), n = Buffer.from(name);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(z.length, 18); head.writeUInt32LE(o.size ?? Buffer.byteLength(data as string), 22); head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(z.length, 20); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, n, z); list.push(entry, n); at += 30 + n.length + z.length;
  }
  const end = Buffer.alloc(22), l = Buffer.concat(list); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(l.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, l, end]);
}
const text = (b: Buffer, name = "a.bin", most = 10_000) => fileText(b, name, most, null)?.text ?? null;

test("[ML17] the text of office files is read, and no macro is", () => {
  expect(text(zip({ "word/document.xml": "<w:p><w:r><w:t>Dear Kim</w:t></w:r></w:p><w:p><w:t>Pay 5 &amp; go</w:t></w:p>", "word/vbaProject.bin": "Sub AutoOpen()" }))).toBe("Dear Kim\nPay 5 & go");
  expect(text(zip({ "xl/sharedStrings.xml": "<sst><si><t>Rent</t></si></sst>", "xl/worksheets/sheet1.xml": '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>900</v></c></row>' }))).toBe("Rent | 900");
  expect(text(zip({ "ppt/slides/slide1.xml": "<a:p><a:t>Plan</a:t></a:p>" }))).toBe("Plan");
  expect(text(zip({ mimetype: "application/vnd.oasis.opendocument.text", "content.xml": "<text:p>Hello</text:p>" }))).toBe("Hello");
});

test("[ML17] an archive is listed and its text files read, one that unpacks to a huge one is stopped, and what can only be run is not opened", () => {
  const got = text(zip({ "notes.txt": "The key is under the mat", "run.exe": "MZ bad", "deep.zip": zip({ "x.txt": "inner" }) }))!;
  for (const words of ["notes.txt", "run.exe", "under the mat"]) expect(got).toContain(words);
  for (const never of ["MZ bad", "inner"]) expect(got).not.toContain(never);
  expect(() => text(zip({ "big.txt": Buffer.alloc(80 * 1024 * 1024) }))).toThrow();
  expect(["a.pdf.exe", "a.scr", "b.lnk", "c.dmg ", "x.ps1"].every(canRun)).toBe(true);
  expect(["a.pdf", "page.html", "b.docx", "c.jpg", "command.txt"].some(canRun)).toBe(false);
});

test("[ML17] a web page's words are read, and a file that opens only with a password says so", () => {
  expect(text(Buffer.from("<p>Dear Kim</p><script>run()</script>"), "letter.html")).toBe("Dear Kim");
  const office = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.from("EncryptedPackage", "utf16le")]);
  expect(fileText(office, "a.docx", 100, null)).toEqual({ text: "", cut: false, locked: true });
});

test("[ML17] a broken file has no text, and a picture's is read by the program for it alone", () => {
  for (const b of [Buffer.from("PK\x03\x04 broken"), Buffer.from("%PDF-1.4 nothing"), Buffer.from([0, 1, 2, 3])]) expect(fileText(b, "a.pdf", 100, null)).toBeNull();
  const png = Buffer.from("\x89PNG\r\n\x1a\n rest", "latin1");
  expect([fileText(png, "a.png", 100, null), fileText(png, "a.png", 100, () => "Final notice")?.text]).toEqual([null, "Final notice"]);
});

test("[ML17] the process that opens files is given nothing of the Hub's, and on a Mac cannot reach the network or write a file", async () => {
  const read = await wordsOf({ kind: "text", encoding: "", type: "text/plain", charset: "utf-8" }, Buffer.from("See https://a.example/x?k=1"), 20_000);
  expect(read).toMatchObject({ text: "See (link to a.example)", links: ["a.example"] });
  if (process.platform !== "darwin") return;
  const { NO_NETWORK } = await import("./apart.ts");
  const says = (code: string) => Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", NO_NETWORK, process.execPath, "-e", code], { cwd: "/", stdout: "pipe", stderr: "ignore" }).stdout.toString().trim();
  const here = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  try { expect([says('console.log("runs")'), says(`await fetch("http://127.0.0.1:${here.port}").then(() => console.log("got out"), () => console.log("kept in"))`), says('try { require("fs").writeFileSync("/private/tmp/mail-apart-test", "x"); console.log("wrote"); } catch { console.log("kept in"); }')]).toEqual(["runs", "kept in", "kept in"]); } finally { await here.stop(true); }
});

test("[ML17] a small file that takes much memory is stopped, by its text and by the process's own limit", async () => {
  // Each form draws the next one 60 times, so 500 bytes ask for 60^4 lines of text.
  const forms = [1, 2, 3, 4].map((n) => `${n + 3} 0 obj << /Subtype /Form /Resources << /XObject << /X ${n + 4} 0 R >> /Font << /F 9 0 R >> >> /Length 600 >> stream\n${(n < 4 ? "/X Do " : "/F 1 Tf (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) Tj ").repeat(60)}\nendstream endobj\n`).join("");
  const bomb = Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] >> endobj\n3 0 obj << /Type /Page /Contents 4 0 R /Resources << /XObject << /X 5 0 R >> >> >> endobj\n${forms}9 0 obj << /Type /Font /Subtype /Type1 >> endobj\ntrailer << /Root 1 0 R >>`, "latin1");
  const got = await wordsOf({ kind: "file", name: "a.pdf", encoding: "", most: 1_000, sees: null }, bomb, 20_000);
  expect([got?.text.length, got?.cut]).toEqual([1_000, true]);
  // A process over its limit is ended, whatever it is reading.
  const from = performance.now();
  expect(await wordsOf({ kind: "text", encoding: "", type: "text/html", charset: "utf-8" }, Buffer.from("<div>".repeat(4_000_000)), 20_000, 100 * 1024 * 1024)).toBeNull();
  expect(performance.now() - from).toBeLessThan(10_000);
}, 40_000);

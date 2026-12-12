import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup } from "../setup/setup.ts";
import { gitOut, refusal, scratch, type Scratch } from "../test-scratch.ts";
import { locked } from "./lock.ts";
import { planSource, type Source } from "./records.ts";
import { writeVault } from "./write.ts";

let s: Scratch;
let vault: string;
beforeEach(() => { s = scratch(); vault = setup({ fullName: "Mara Lind" }).vault; });
afterEach(() => s.done());

// Built from local calendar parts, as the code reads them, so the date is the same in every time zone.
const NOV5 = new Date(2026, 10, 5, 12);
const DEC9 = new Date(2026, 11, 9, 12);
const fp = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");
const PHOTO = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13, 0xff, 0xfe]);

const plan = (source: Source, now: Date) => locked(vault, () => planSource(vault, source, now));

/** Saves one note made from a source the way a save does: the plan, the record and the note under one lock, in one write. */
function saveWith(note: string, source: Source, now: Date): string {
  return locked(vault, () => {
    const kept = planSource(vault, source, now);
    const body = `---\ntype: note\nsource: "[[${kept.path}]]"\n---\n\n# ${note}\n`;
    writeVault(vault, [...(kept.write ? [kept.write] : []), { path: `wiki/${note}.md`, bytes: body }], `Saved ${note}`);
    return kept.path;
  });
}

test("[IG27] text is kept in raw/ in git and a binary in files/ outside git, each byte for byte", () => {
  // A machine whose git rewrites line endings must still keep the mail's own.
  writeFileSync(process.env.GIT_CONFIG_GLOBAL!, "[core]\n\tautocrlf = true\n");
  const mail = "From: Dr Rossi\r\nSubject: rent\r\n\r\nThe rent rises by 4.5%.\r\n";
  const text = saveWith("rent", { bytes: Buffer.from(mail, "utf8"), kind: "text", what: "mail from the landlord", folder: "mail", ext: ".eml" }, NOV5);
  expect(text.startsWith("raw/mail/")).toBe(true);
  expect(readFileSync(join(vault, text), "utf8")).toBe(mail);
  expect(gitOut(vault, "show", `HEAD:${text}`)).toBe(mail);
  const bin = saveWith("chat", { bytes: PHOTO, kind: "binary", what: "screenshot of a chat", ext: ".png" }, NOV5);
  expect(bin.startsWith("files/")).toBe(true);
  expect(readFileSync(join(vault, bin)).equals(Buffer.from(PHOTO))).toBe(true);
  expect(gitOut(vault, "ls-files", "--", bin)).toBe("");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
  // The note that names the binary keeps its path, which carries the fingerprint, in git.
  expect(gitOut(vault, "show", "HEAD:wiki/chat.md")).toContain(bin);
  // A kept text is never written over, so it stays the source byte for byte.
  expect(refusal(() => writeVault(vault, [{ path: text, bytes: "an edited mail" }], "edit")).code).toBe("NAME_TAKEN");
  expect(readFileSync(join(vault, text), "utf8")).toBe(mail);
});

test("[IG27] a raw record stays byte for byte when the person's git rewrites line endings or filters text", () => {
  // The person's own git: every text file normalized to LF and passed through a filter that would change it.
  const attributes = join(s.home, "attributes");
  writeFileSync(attributes, "* text eol=lf filter=upper\n");
  const filter = join(s.root, "upper.cjs");
  writeFileSync(filter, 'process.stdout.write(require("node:fs").readFileSync(0, "utf8").toUpperCase());');
  const command = `node "${filter.replaceAll("\\", "/")}"`;
  writeFileSync(process.env.GIT_CONFIG_GLOBAL!, `[core]\n\tattributesFile = ${JSON.stringify(attributes)}\n[filter "upper"]\n\tclean = ${JSON.stringify(command)}\n\trequired = true\n`);
  const mail = "From: Dr Rossi\r\nSubject: rent\r\n\r\nThe rent rises by 4.5%.\r\n";
  const text = saveWith("rent", { bytes: mail, kind: "text", what: "mail from the landlord", folder: "mail", ext: ".eml" }, NOV5);
  expect(gitOut(vault, "cat-file", "blob", `HEAD:${text}`)).toBe(mail);
  expect(readFileSync(join(vault, text), "utf8")).toBe(mail);
});

test("[IG34][DC26] a kept file is named by its date, what it is and a short fingerprint", () => {
  const text = saveWith("talk", { bytes: "Mara: the boiler is fixed.", kind: "text", what: "Call transcript", folder: "transcripts" }, NOV5);
  expect(text).toBe(`raw/transcripts/2026-11-05-call-transcript-${fp("Mara: the boiler is fixed.").slice(0, 6)}.md`);
  // A PDF of plain ASCII bytes still goes to files/, because the caller says it is a binary.
  const pdf = "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n";
  const bin = saveWith("contract", { bytes: Buffer.from(pdf), kind: "binary", what: "Rental contract", ext: ".pdf" }, NOV5);
  expect(bin).toBe(`files/2026/11/rental-contract-${fp(pdf).slice(0, 6)}.pdf`);
});

test("[IG30] a kept file with the same short fingerprint and size but other bytes is not taken for the same source", () => {
  const source: Source = { bytes: "one text", kind: "text", what: "pasted text", folder: "texts" };
  // A file kept by hand under a name that carries this source's short fingerprint, as long as it, with other bytes.
  const planted = `raw/texts/2026-11-05-pasted-text-${fp("one text").slice(0, 6)}.md`;
  mkdirSync(join(vault, "raw", "texts"), { recursive: true });
  writeFileSync(join(vault, planted), "one TEXT");
  const kept = plan(source, DEC9);
  expect(kept.path).not.toBe(planted);
  expect(kept.write?.path).toBe(kept.path);
});

test("[DC26] a binary in files/ is written once and never replaced", () => {
  const bin = saveWith("photo", { bytes: PHOTO, kind: "binary", what: "photo of a letter", ext: ".jpg" }, NOV5);
  const full = join(vault, bin);
  expect(refusal(() => writeVault(vault, [{ path: bin, bytes: new Uint8Array([1, 2, 3, 0]) }], "replace")).code).toBe("NAME_TAKEN");
  expect(readFileSync(full).equals(Buffer.from(PHOTO))).toBe(true);
});

test("[X02] the fingerprint length in a kept file's name is a setting, with a default", () => {
  const first = saveWith("one", { bytes: "first text", kind: "text", what: "pasted text", folder: "texts" }, NOV5);
  expect(first.endsWith(`-${fp("first text").slice(0, 6)}.md`)).toBe(true);
  writeVault(vault, [{ path: ".imprnt/settings.json", bytes: JSON.stringify({ person: "Mara Lind", fingerprintLength: 10 }) }], "Longer fingerprints");
  const second = saveWith("two", { bytes: "second text", kind: "text", what: "pasted text", folder: "texts" }, NOV5);
  expect(second.endsWith(`-${fp("second text").slice(0, 10)}.md`)).toBe(true);
  // A record named under the old length is still found.
  expect(plan({ bytes: "first text", kind: "text", what: "x", folder: "texts" }, NOV5).path).toBe(first);
});

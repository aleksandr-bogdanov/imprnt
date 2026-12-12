import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check } from "../check/check.ts";
import { parseNote, valuesOf } from "../notes/note.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { MARA, note, NOW, plain, refused, saved, testVault, type TestVault } from "../save/test-vault.ts";
import { settingsWith, SETTINGS_FILE } from "../settings/settings.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { walk } from "../vault/records.ts";
import { add, type AddRequest, type DocumentPart, type DocumentsAnswer } from "./add.ts";
import { find, openDocument, remove, sent } from "./use.ts";
import { search } from "../search/search.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const bytes = (s: string) => new TextEncoder().encode(s);
const fp = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex").slice(0, 6);
const stamp = () => rulesStamp(readRules(t.vault));
const addAs = (parts: DocumentPart[], extra: Partial<AddRequest> = {}) => add(t.vault, { parts, rulesRead: stamp(), now: NOW, ...extra });
const files = () => walk(t.vault, "files");
const raws = () => walk(t.vault, "raw");

/** A card as a model writes it: whose, who issued it, its dates, and the data copied exactly. */
const card = (title: string, body: string, extra: Record<string, string | string[]> = {}) =>
  note({ type: "document", summary: `${title}.`, tags: ["papers"], owner: MARA, issuer: "City of Lindau", issued: "2024-03-01", ...extra }, title, body);

const PASSPORT_BODY = "Passport of [[people/mara-lind]].\n\n| Field | Value |\n|---|---|\n| Number | C4X9-81273 |\n| Valid until | 2034-02-28 |\n| Issuer | City of Lindau |\n\nThe signature is hard to read {ambiguous}.";
/** A photo as a camera writes it: bytes that are no text, so nothing reads it as text unnoticed. */
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x0d, 0x0a, 0x1a, 0x80, 0xfe, 0x00, 0xc3, 0x28, 0xff, 0xd9]);
/** A passport is a current paper someone may ask to see: evergreen, its photo next to its card (DC27). */
const passport = (): DocumentPart => ({ file: PHOTO, ext: ".jpg", document: "yes", evergreen: true, card: card("Passport", PASSPORT_BODY, { valid_until: "2034-02-28" }), area: "life" });
const PASS_FILE = "wiki/documents/life/passport.jpg";
/** Where the archive keeps the cards of documents issued in 2024, as `card` issues them (DC28). */
const ARCH = "documents/archive/2024";
const lease = (extra: Partial<DocumentPart> = {}): DocumentPart => ({ file: bytes("lease"), ext: ".pdf", document: "yes", card: card("Lease", `Lease of ${MARA}.`), area: "life", ...extra });

function savedDocs(a: DocumentsAnswer): Extract<DocumentsAnswer, { status: "saved"; kept: unknown }> {
  if (a.status !== "saved" || !("kept" in a)) throw new Error(`expected saved, got ${JSON.stringify(a, null, 1)}`);
  return a;
}
const put = (path: string, data: string | Uint8Array) => { mkdirSync(dirname(join(t.vault, path)), { recursive: true }); writeFileSync(join(t.vault, path), data); };

const codes = (a: { status: string; reasons?: { code: string }[] }) => (a.status === "refused" ? a.reasons!.map((r) => r.code) : []);

test("[DC01][IG49][DC26][DC10] a passport photo: its card in its area with the number, dates and issuer, the photo next to it under the same name, both in git, read-only, stored once", () => {
  const a = savedDocs(addAs([passport()]));
  expect(a.kept).toEqual([{ part: 0, card: "documents/life/passport", file: PASS_FILE }]);
  expect(readdirSync(join(t.vault, "wiki/documents/life")).sort()).toEqual(["passport.jpg", "passport.md"]);
  expect(new Uint8Array(readFileSync(join(t.vault, PASS_FILE)))).toEqual(PHOTO);
  expect(statSync(join(t.vault, PASS_FILE)).mode & 0o222).toBe(0);
  const text = t.read("wiki/documents/life/passport.md");
  for (const data of ["C4X9-81273", "2034-02-28", "City of Lindau"]) expect(text).toContain(data);
  // The card keeps the path and the fingerprint, in git (DC26).
  expect(t.field("wiki/documents/life/passport.md", "file")).toEqual([`[[documents/life/passport.jpg]] (${fp(PHOTO)})`]);
  const tracked = gitOut(t.vault, "ls-files").split("\n");
  expect(tracked).toContain("wiki/documents/life/passport.md");
  expect(tracked).toContain(PASS_FILE);
  // Stored once: not in files/, not in the raw records (DC10).
  expect(files()).toEqual([]);
  expect(raws()).toEqual([]);
  expect(t.status()).toBe("");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC28][DC27][IG49][IG34] a payslip: its card in the archive by the year it was issued, its file in files/ outside git; no issued year, the year it is added; no area needed", () => {
  const payslip = { file: bytes("payslip october"), ext: ".pdf", document: "yes" as const, card: card("Payslip October", `Payslip of ${MARA}. Net 2,412.50 EUR.`, { issued: "2026-10-31" }) };
  const a = savedDocs(addAs([payslip]));
  const file = `files/2026/11/payslip-october-${fp("payslip october")}.pdf`;
  expect(a.kept).toEqual([{ part: 0, card: "documents/archive/2026/payslip-october", file }]);
  expect(files()).toEqual([file]);
  expect(t.field("wiki/documents/archive/2026/payslip-october.md", "file")).toEqual([`[[${file}]]`]);
  expect(gitOut(t.vault, "ls-files")).not.toContain("files/");
  // An explicit no is archive too, and an issued date that names no year puts the card in the year it is added.
  const b = savedDocs(addAs([{ file: bytes("bill"), ext: ".pdf", document: "yes", evergreen: false, card: card("Water bill", `Bill of ${MARA}.`, { issued: "end of 2019" }) }]));
  expect(b.kept[0]!.card).toBe("documents/archive/2026/water-bill");
  const c = savedDocs(addAs([{ file: bytes("letter"), ext: ".pdf", document: "yes", card: card("Tax letter", `Letter to ${MARA}.`, { issued: "2025-02-03" }), area: "finances" }]));
  expect(c.kept[0]!.card).toBe("documents/archive/2025/tax-letter");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC26][DC07] an evergreen file needs its own extension, never the card's .md, and a name that looks like a fingerprint is read from the card", () => {
  const before = t.commits();
  expect(codes(addAs([{ ...passport(), ext: ".md" }]))).toEqual(["BAD_SOURCE"]);
  expect(codes(addAs([{ ...passport(), ext: undefined }]))).toEqual(["BAD_SOURCE"]);
  expect(t.commits()).toBe(before);
  // passport-2034.jpg ends in four hex digits, which are no fingerprint: the card's bracket is.
  const a = savedDocs(addAs([{ ...passport(), card: card("Passport 2034", PASSPORT_BODY) }]));
  expect(a.kept[0]!.file).toBe("wiki/documents/life/passport-2034.jpg");
  expect(savedDocs(addAs([{ ...passport(), card: card("Passport 2034", PASSPORT_BODY) }])).already.map((k) => k.card)).toEqual(["documents/life/passport-2034"]);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC02][IG29] a card holds the data exactly as the model gave it, its marks too; code sets its one file, and the file never changes; no note turns into a card", () => {
  savedDocs(addAs([{ ...passport(), card: card("Passport", PASSPORT_BODY, { file: "files/elsewhere.jpg" }) }]));
  const n = parseNote(t.read("wiki/documents/life/passport.md"));
  expect(n.body).toBe(parseNote(passport().card!).body);
  expect(n.body).toContain("{ambiguous}");
  expect(valuesOf(n.fields.file)).toEqual([`[[documents/life/passport.jpg]] (${fp(PHOTO)})`]);
  // A card links the people it is about, and its owner is a link.
  expect(valuesOf(n.fields.owner)).toEqual([MARA]);
  // A card lacking whose it is, who issued it or when is refused, and nothing is written.
  const before = t.commits();
  const lacking = note({ type: "document", summary: "A letter.", tags: ["papers"], owner: MARA }, "Letter", `To ${MARA}.`);
  expect(codes(addAs([{ file: bytes("letter"), ext: ".pdf", document: "yes", card: lacking, area: "life" }]))).toEqual(["MISSING_FIELDS"]);
  // A card is a note of type document.
  expect(codes(addAs([{ file: bytes("letter"), ext: ".pdf", document: "yes", card: plain("Letter"), area: "life" }]))).toEqual(["BAD_TYPE"]);
  expect(t.commits()).toBe(before);
  expect(files()).toHaveLength(0);
  // A save that points the card at another kept original is refused, and the card stays as it was.
  const leaseFile = savedDocs(addAs([lease()])).kept[0]!.file;
  const held = t.read("wiki/documents/life/passport.md");
  const swapped = held.replace(/file: .*/, `file: "[[${leaseFile}]]"`);
  expect([...new Set(refused(t.saveAs({ notes: [t.upd("documents/life/passport", swapped)] })).reasons.map((r) => `${r.code} ${r.rule}`))]).toEqual(["CARD_FILE DC02"]);
  expect(t.read("wiki/documents/life/passport.md")).toBe(held);
  // A note never turns into a card through the Save tool.
  const turned = note({ type: "document", summary: "A note.", tags: ["papers"], owner: MARA, issuer: "City of Lindau", issued: "2024-03-01", file: `[[${leaseFile}]]` }, "Notes on papers", `About ${MARA}.`);
  saved(t.saveAs({ notes: [{ text: plain("Notes on papers"), area: "life" }] }));
  expect(refused(t.saveAs({ notes: [t.upd("life/notes-on-papers", turned)] })).reasons.map((r) => [r.code, r.rule])).toContainEqual(["DOCUMENT", "IG29"]);
  // Two parts of one call that are the same file are refused: one card per document.
  expect(codes(addAs([{ ...passport(), file: bytes("twin") }, { ...passport(), file: bytes("twin"), card: card("Passport copy", PASSPORT_BODY) }]))).toEqual(["SAME_FILE"]);
});

test("[DC07] the same file again is not copied: the agent hears it is kept already, and with the card's fingerprint its card is updated", () => {
  savedDocs(addAs([passport()]));
  const commits = t.commits();
  const again = savedDocs(addAs([passport()]));
  expect(again.kept).toEqual([]);
  expect(again.already).toEqual([{ part: 0, card: "documents/life/passport", file: PASS_FILE, fingerprint: openDocument(t.vault, "documents/life/passport").card.fingerprint! }]);
  expect(again.commit).toBeNull();
  expect(readdirSync(join(t.vault, "wiki/documents/life")).sort()).toEqual(["passport.jpg", "passport.md"]);
  expect(files()).toEqual([]);
  expect(t.commits()).toBe(commits);
  // With the fingerprint of the card it opened, the new card text updates the one card; the file is still the one.
  const fingerprint = again.already[0]!.fingerprint;
  const updated = savedDocs(addAs([{ ...passport(), card: card("Passport", `${PASSPORT_BODY}\n\nPlace of issue: Lindau.`, { valid_until: "2034-02-28" }), read: fingerprint }]));
  expect(updated.updated).toEqual([{ part: 0, card: "documents/life/passport", file: PASS_FILE }]);
  expect(t.read("wiki/documents/life/passport.md")).toContain("Place of issue: Lindau.");
  expect(files()).toEqual([]);
  // An archive document is kept once in files/ the same way.
  const archived = savedDocs(addAs([lease()])).kept[0]!.file;
  expect(savedDocs(addAs([lease()])).already.map((k) => [k.card, k.file])).toEqual([[`${ARCH}/lease`, archived]]);
  expect(files()).toEqual([archived]);
  // A scan is stored as received, byte for byte.
  const scan = new Uint8Array([0xff, 0xd8, 0x00, 0x0d, 0x0a, 0x1a, 0xff, 0xd9]);
  savedDocs(addAs([{ file: scan, ext: ".jpg", document: "yes", card: card("Lease scan", `Lease of ${MARA}.`), area: "life" }]));
  expect(new Uint8Array(readFileSync(join(t.vault, `files/2026/11/lease-scan-${createHash("sha256").update(scan).digest("hex").slice(0, 6)}.jpg`)))).toEqual(scan);
});

test("[DC07][IG29] a kept document is found by its fingerprint, whichever copy of its bytes the planner meets first, and an evergreen one by the fingerprint its card keeps", () => {
  savedDocs(addAs([lease()]));
  const held = files()[0]!;
  put(`files/2026/01/aaa-${fp("lease")}.pdf`, "lease");
  const again = savedDocs(addAs([lease()]));
  expect(again.kept).toEqual([]);
  expect(again.already.map((k) => [k.card, k.file])).toEqual([[`${ARCH}/lease`, held]]);
  const same = refused(t.saveAs({ notes: [{ text: plain("Lease note", `For ${MARA}.`), area: "life" }], source: { what: "scan", file: bytes("lease"), ext: ".pdf" } }));
  expect(same.reasons.map((r) => [r.code, r.rule])).toEqual([["DOCUMENT", "IG29"]]);
  savedDocs(addAs([passport()]));
  const photo = refused(t.saveAs({ notes: [{ text: plain("Passport note", `For ${MARA}.`), area: "life" }], source: { what: "photo", file: PHOTO, ext: ".jpg" } }));
  expect(photo.reasons.map((r) => [r.code, r.words.includes("documents/life/passport")])).toEqual([["DOCUMENT", true]]);
});

test("[DC07] a card updated through Documents with frontmatter that does not parse is refused, never repaired", () => {
  savedDocs(addAs([passport()]));
  const held = t.read("wiki/documents/life/passport.md");
  const twice = card("Passport", PASSPORT_BODY).replace("issuer:", 'issuer: "Town of Lindau"\nissuer:');
  const a = addAs([{ ...passport(), card: twice, read: openDocument(t.vault, "documents/life/passport").card.fingerprint }]);
  expect(codes(a)).toContain("UNPARSED");
  expect(t.read("wiki/documents/life/passport.md")).toBe(held);
});

test("[DC07][IG47] a namesake card is kept when the model says it is a different one and tells the old one apart in the same call", () => {
  savedDocs(addAs([lease({ file: bytes("home lease"), card: card("Lease", `Home lease of ${MARA}.`) })]));
  const carLease = lease({ file: bytes("car lease"), card: card("Lease (car)", `Car lease of ${MARA}.`) });
  expect(codes(addAs([carLease]))).toEqual(["COVERED"]);
  const home = t.read(`wiki/${ARCH}/lease.md`).replace("# Lease", "# Lease (home)");
  const a = savedDocs(addAs([{ ...carLease, different: [`${ARCH}/lease`] }], { updates: [t.upd(`${ARCH}/lease`, home)] }));
  expect(a.kept.map((k) => k.card)).toEqual([`${ARCH}/lease-car`]);
  expect(t.field(`wiki/${ARCH}/lease-car.md`, "aliases")).toEqual(["Lease"]);
  expect(t.field(`wiki/${ARCH}/lease.md`, "aliases")).toEqual(["Lease"]);
  expect(t.field(`wiki/${ARCH}/lease.md`, "file")).toEqual([`[[files/2026/11/lease-${fp("home lease")}.pdf]]`]);
});

test("[DC08] a scan of three letters given as three parts: three documents, three cards, three files, one commit", () => {
  const before = t.commits();
  const letter = (n: number): DocumentPart => ({ file: bytes(`letter ${n}`), ext: ".pdf", document: "yes", card: card(`Letter ${n}`, `Letter ${n} to ${MARA}. Ref L-${n}00.`), area: "finances" });
  const a = savedDocs(addAs([letter(1), letter(2), letter(3)]));
  expect(a.split).toBe(3);
  expect(a.kept.map((k) => k.card)).toEqual([`${ARCH}/letter-1`, `${ARCH}/letter-2`, `${ARCH}/letter-3`]);
  expect(files()).toHaveLength(3);
  expect(t.commits()).toBe(before + 1);
  // The parts that are not documents are named, and only the documents are kept.
  const mixed = savedDocs(addAs([letter(4), { file: bytes("an advert"), ext: ".jpg", document: "no" }]));
  expect(mixed.kept.map((k) => k.card)).toEqual([`${ARCH}/letter-4`]);
  expect(mixed.notKept.map((n) => n.part)).toEqual([1]);
  expect(files()).toHaveLength(4);
});

test("[DC09][DC03] an agent finds a document by its card's data, never by what only its file holds, even the file next to its card, and opens its file", () => {
  savedDocs(addAs([{ ...passport(), file: bytes("zebracode inside the photo only") }]));
  expect(find(t.vault, "C4X9-81273").hits.map((h) => h.id)).toEqual(["documents/life/passport"]);
  expect(find(t.vault, "zebracode").total).toBe(0);
  expect(search(t.vault, "zebracode").total).toBe(0);
  saved(t.saveAs({ notes: [{ text: plain("Passport renewal", `${MARA} renews the passport in 2034.`), area: "life" }] }));
  // Find returns cards only, though the note matches too.
  expect(find(t.vault, "passport").hits.map((h) => h.id)).toEqual(["documents/life/passport"]);
  const d = openDocument(t.vault, "documents/life/passport");
  expect(d.file).toBe(PASS_FILE);
  expect(readFileSync(d.at, "utf8")).toBe("zebracode inside the photo only");
  expect(d.present).toBe(true);
  expect(d.card.text).toContain("C4X9-81273");
  expect(refusal(() => openDocument(t.vault, "life/passport-renewal")).code).toBe("NOT_FOUND");
});

test("[DC09] find knows a card by its type, wherever it was moved, and no other note in documents/", () => {
  savedDocs(addAs([passport()]));
  const moved = t.read("wiki/documents/life/passport.md").replace("# Passport", "# Old passport");
  put("wiki/life/old-passport.md", moved);
  put("wiki/documents/life/passport-howto.md", plain("Passport howto", `How ${MARA} renews a passport.`));
  expect(find(t.vault, "passport").hits.map((h) => h.id).sort()).toEqual(["documents/life/passport", "life/old-passport"]);
});

test("[DC09] find keeps cards ranked below other notes: the filter runs before the batch is cut", () => {
  for (let i = 1; i <= 3; i++) saved(t.saveAs({ notes: [{ text: plain(`Lease talk ${i}`, `Lease lease lease, says ${MARA}.`), area: "life" }] }));
  savedDocs(addAs([lease({ card: card("Rental contract", `Lease of ${MARA}.`) })]));
  expect(find(t.vault, "lease", { hits: 1 }).hits.map((h) => h.id)).toEqual([`${ARCH}/rental-contract`]);
});

test("[DC10][IG29] a document is stored once, next to its card or in files/, never in the raw records, and the Save tool never takes it", () => {
  savedDocs(addAs([passport()]));
  expect(raws()).toEqual([]);
  const before = t.commits();
  // A new card through the Save tool is refused, pointing at Documents.
  expect(refused(t.saveAs({ notes: [{ text: card("Visa", `Visa of ${MARA}.`) }] })).reasons.map((r) => [r.code, r.rule])).toEqual([["DOCUMENT", "IG29"]]);
  // A file the model judged a document, given to the Save tool as a source, is refused.
  const judged = refused(t.saveAs({ notes: [{ text: plain("Tax letter", `For ${MARA}.`), area: "finances" }], source: { what: "tax assessment", file: bytes("assessment"), ext: ".pdf", document: true } }));
  expect(judged.reasons.map((r) => [r.code, r.rule])).toEqual([["DOCUMENT", "IG29"]]);
  // The same bytes as a kept document are that document: the note links its card instead.
  const same = refused(t.saveAs({ notes: [{ text: plain("Passport note", `For ${MARA}.`), area: "life" }], source: { what: "photo", file: PHOTO, ext: ".jpg" } }));
  expect(same.reasons.map((r) => r.code)).toEqual(["DOCUMENT"]);
  expect(same.reasons[0]!.words).toContain("documents/life/passport");
  expect(t.commits()).toBe(before);
  expect(raws()).toEqual([]);
  expect(files()).toEqual([]);
  // An archive document is stored once in files/.
  savedDocs(addAs([lease()]));
  expect(files()).toHaveLength(1);
  expect(raws()).toEqual([]);
  // A note that links the card is saved.
  saved(t.saveAs({ notes: [{ text: plain("Passport note", `For ${MARA}, see [[documents/life/passport]].`), area: "life" }] }));
});

test("[DC11] a card sits in its document's area from the vault's own list, a bundle's with the bundles; an unknown area is refused", () => {
  writeFileSync(join(t.vault, SETTINGS_FILE), settingsWith(t.vault, { areaFolders: ["home", "car"] }));
  const a = savedDocs(addAs([{ ...passport(), area: "car", card: card("Registration", `Car of ${MARA}.`) }]));
  expect(a.kept[0]!.card).toBe("documents/car/registration");
  expect(t.has("wiki/documents/car/registration.md")).toBe(true);
  const before = t.commits();
  expect(codes(addAs([{ ...passport(), file: bytes("x"), area: "life", card: card("Other", `Of ${MARA}.`) }]))).toEqual(["NO_AREA"]);
  expect(codes(addAs([{ ...passport(), file: bytes("y"), area: undefined, card: card("Other", `Of ${MARA}.`) }]))).toEqual(["NO_AREA"]);
  expect(t.commits()).toBe(before);
  // An archive document needs no area: its card goes in the archive.
  expect(savedDocs(addAs([{ ...passport(), evergreen: undefined, file: bytes("y"), area: undefined, card: card("Other", `Of ${MARA}.`) }])).kept[0]!.card).toBe(`${ARCH}/other`);
  // No area may be named bundles or archive, the documents' own folders.
  const good = settingsWith(t.vault, {});
  for (const own of ["bundles", "archive"]) {
    writeFileSync(join(t.vault, SETTINGS_FILE), good.replace('"home"', `"home", "${own}"`));
    expect(refusal(() => addAs([passport()])).code).toBe("BAD_SETTINGS");
  }
});

test("[DC12][DC26][IG34] a new passport takes the old one's name: the old card is in the archive and says it was replaced, its file in files/ unchanged; Undo brings all back as before", () => {
  writeFileSync(join(t.vault, SETTINGS_FILE), settingsWith(t.vault, { areaFolders: ["identity", "life"] }));
  savedDocs(addAs([{ ...passport(), area: "identity" }]));
  const place = "wiki/documents/identity/passport";
  // A bundle that holds the old passport, and a note that links the passport's place.
  savedDocs(addAs([{ file: bytes("visa pack"), ext: ".pdf", document: "yes", card: card("Visa pack", `Pack of ${MARA}.`), madeFrom: ["documents/identity/passport"] }]));
  saved(t.saveAs({ notes: [{ text: plain("Travel", `${MARA} travels with [[documents/identity/passport]].`), area: "life" }] }));
  const before = { head: t.head(), card: t.read(`${place}.md`), commits: t.commits() };
  const NEW = new Uint8Array([0xff, 0xd8, 0x01, 0x02, 0xfe, 0x00, 0x0d, 0x0a, 0x99]);
  const a = savedDocs(addAs([{ file: NEW, ext: ".jpg", document: "yes", evergreen: true, card: card("Passport (2034)", `New passport of ${MARA}. Number D7Y2-11111.`, { issued: "2026-11-01" }), replaces: "documents/identity/passport" }]));
  expect(t.commits()).toBe(before.commits + 1);
  expect(a.kept).toEqual([{ part: 0, card: "documents/identity/passport", file: `${place}.jpg` }]);
  expect(new Uint8Array(readFileSync(join(t.vault, `${place}.jpg`)))).toEqual(NEW);
  expect(t.read(`${place}.md`)).toContain("D7Y2-11111");
  expect(t.field(`${place}.md`, "file")).toEqual([`[[documents/identity/passport.jpg]] (${fp(NEW)})`]);
  // The old card, word for word, in the archive by the year it was issued, naming what replaced it and its file in files/.
  const archived = `wiki/${ARCH}/passport.md`;
  const kept = `files/2026/11/passport-${fp(PHOTO)}.jpg`;
  expect(parseNote(t.read(archived)).body).toBe(parseNote(before.card).body);
  expect(t.field(archived, "replaced_by")).toEqual(["[[documents/identity/passport]]"]);
  expect(t.field(archived, "file")).toEqual([`[[${kept}]]`]);
  expect(files()).toEqual([kept, `files/2026/11/visa-pack-${fp("visa pack")}.pdf`].sort());
  expect(new Uint8Array(readFileSync(join(t.vault, kept)))).toEqual(PHOTO);
  expect(gitOut(t.vault, "ls-files")).not.toContain(kept);
  // The bundle's proof of what was sent follows the old passport; the note's link keeps the place, now the new passport.
  expect(t.field(`wiki/documents/bundles/visa-pack.md`, "parts")).toEqual([`[[${ARCH}/passport]]`]);
  expect(t.read("wiki/life/travel.md")).toContain("[[documents/identity/passport]]");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  undo(t.vault, a.commit!);
  expect(t.read(`${place}.md`)).toBe(before.card);
  expect(new Uint8Array(readFileSync(join(t.vault, `${place}.jpg`)))).toEqual(PHOTO);
  expect(t.has(archived)).toBe(false);
  expect(t.field(`wiki/documents/bundles/visa-pack.md`, "parts")).toEqual(["[[documents/identity/passport]]"]);
  expect(gitOut(t.vault, "diff", before.head, "HEAD", "--stat", "--", "wiki")).toBe("");
  expect(codes(addAs([{ ...passport(), file: bytes("z"), card: card("Passport 3", `Of ${MARA}.`), replaces: "documents/identity/nothing" }]))).toEqual(["NOT_A_CARD"]);
});

test("[DC12] a replaced evergreen document whose successor is archive leaves for the archive too, and every link follows it; a save of the old card keeps what code recorded", () => {
  savedDocs(addAs([passport()]));
  saved(t.saveAs({ notes: [{ text: plain("Travel", `${MARA} travels with [[documents/life/passport]].`), area: "life" }] }));
  const a = savedDocs(addAs([lease({ file: bytes("new passport"), ext: ".jpg", card: card("Passport 2034", `New passport of ${MARA}. Number D7Y2-11111.`), replaces: "documents/life/passport" })]));
  expect(a.kept[0]!.card).toBe(`${ARCH}/passport-2034`);
  expect(t.has("wiki/documents/life/passport.md")).toBe(false);
  expect(t.has(PASS_FILE)).toBe(false);
  expect(t.field(`wiki/${ARCH}/passport.md`, "replaced_by")).toEqual([`[[${ARCH}/passport-2034]]`]);
  expect(t.read(`wiki/${ARCH}/passport.md`)).toContain("C4X9-81273");
  expect(t.read("wiki/life/travel.md")).toContain(`[[${ARCH}/passport]]`);
  expect(files()).toHaveLength(2);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  // A save of the old card that leaves replaced_by out keeps it; one that changes it is refused.
  const old = t.read(`wiki/${ARCH}/passport.md`);
  const without = old.replace(/^replaced_by: .*\n/m, "").replace("{ambiguous}.", "{ambiguous}. Checked.");
  saved(t.saveAs({ notes: [t.upd(`${ARCH}/passport`, without)] }));
  expect(t.field(`wiki/${ARCH}/passport.md`, "replaced_by")).toEqual([`[[${ARCH}/passport-2034]]`]);
  const changed = t.read(`wiki/${ARCH}/passport.md`).replace(`[[${ARCH}/passport-2034]]`, "[[people/mara-lind]]");
  expect(refused(t.saveAs({ notes: [t.upd(`${ARCH}/passport`, changed)] })).reasons.map((r) => r.code)).toEqual(["CARD_FILE"]);
});

test("[DC12][DC02] one call replacing two evergreen documents that one bundle lists: the bundle's parts follow both old cards into the archive", () => {
  const licence = (): DocumentPart => ({ file: bytes("licence photo"), ext: ".jpg", document: "yes", evergreen: true, card: card("Licence", `Licence of ${MARA}.`), area: "life" });
  savedDocs(addAs([passport(), licence()]));
  savedDocs(addAs([{ file: bytes("visa pack"), ext: ".pdf", document: "yes", card: card("Visa pack", `Pack of ${MARA}.`), madeFrom: ["documents/life/passport", "documents/life/licence"] }]));
  const before = t.commits();
  const a = savedDocs(addAs([
    { ...passport(), file: bytes("new passport"), card: card("Passport (2034)", `New passport of ${MARA}.`, { issued: "2026-11-01" }), replaces: "documents/life/passport" },
    { ...licence(), file: bytes("new licence"), card: card("Licence (2036)", `New licence of ${MARA}.`, { issued: "2026-11-01" }), replaces: "documents/life/licence" },
  ]));
  expect(t.commits()).toBe(before + 1);
  expect(a.kept.map((k) => k.card)).toEqual(["documents/life/passport", "documents/life/licence"]);
  expect(t.field("wiki/documents/bundles/visa-pack.md", "parts")).toEqual([`[[${ARCH}/passport]]`, `[[${ARCH}/licence]]`]);
  expect(t.field(`wiki/${ARCH}/passport.md`, "replaced_by")).toEqual(["[[documents/life/passport]]"]);
  expect(t.field(`wiki/${ARCH}/licence.md`, "replaced_by")).toEqual(["[[documents/life/licence]]"]);
  expect(readFileSync(join(t.vault, "wiki/documents/life/licence.jpg"), "utf8")).toBe("new licence");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC12] an evergreen successor kept already, added again with replaces, takes the old card's path and file name; links to its own old path follow it", () => {
  savedDocs(addAs([passport()]));
  const NEW = bytes("new passport photo");
  const next = { ...passport(), file: NEW, card: card("Second passport", `New passport of ${MARA}. Number D7Y2-11111.`, { issued: "2026-11-01" }) };
  savedDocs(addAs([next]));
  saved(t.saveAs({ notes: [{ text: plain("Travel", `${MARA} travels with [[documents/life/second-passport]].`), area: "life" }] }));
  const a = savedDocs(addAs([{ ...next, evergreen: undefined, replaces: "documents/life/passport" }]));
  expect(a.updated).toEqual([{ part: 0, card: "documents/life/passport", file: PASS_FILE }]);
  expect(readFileSync(join(t.vault, PASS_FILE), "utf8")).toBe("new passport photo");
  expect(t.read("wiki/documents/life/passport.md")).toContain("D7Y2-11111");
  expect(t.has("wiki/documents/life/second-passport.md")).toBe(false);
  expect(t.has("wiki/documents/life/second-passport.jpg")).toBe(false);
  expect(t.field(`wiki/${ARCH}/passport.md`, "replaced_by")).toEqual(["[[documents/life/passport]]"]);
  expect(t.field(`wiki/${ARCH}/passport.md`, "file")).toEqual([`[[files/2026/11/passport-${fp(PHOTO)}.jpg]]`]);
  expect(t.read("wiki/life/travel.md")).toContain("[[documents/life/passport]]");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  undo(t.vault, a.commit!);
  expect(new Uint8Array(readFileSync(join(t.vault, PASS_FILE)))).toEqual(PHOTO);
  expect(t.has("wiki/documents/life/second-passport.md")).toBe(true);
  expect(t.read("wiki/life/travel.md")).toContain("[[documents/life/second-passport]]");
});

test("[DC27] two switches in one call that one note links both: the note follows both cards", () => {
  const payslip = (): DocumentPart => lease({ file: bytes("payslip"), card: card("Payslip", `Payslip of ${MARA}.`) });
  savedDocs(addAs([lease(), payslip()]));
  saved(t.saveAs({ notes: [{ text: plain("Rent", `${MARA} pays rent, see [[${ARCH}/lease]] and [[${ARCH}/payslip]].`), area: "life" }] }));
  savedDocs(addAs([lease({ evergreen: true }), { ...payslip(), evergreen: true }]));
  expect(t.read("wiki/life/rent.md")).toContain("see [[documents/life/lease]] and [[documents/life/payslip]].");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC12] a replaced card whose name is taken in its archive year is refused, naming both, and nothing is written", () => {
  savedDocs(addAs([passport()]));
  savedDocs(addAs([{ ...passport(), file: bytes("second"), card: card("Passport (2024b)", `Second passport of ${MARA}.`), replaces: "documents/life/passport" }]));
  const before = t.commits();
  const third = addAs([{ ...passport(), file: bytes("third"), card: card("Passport (2034)", `Third passport of ${MARA}.`, { issued: "2026-01-01" }), replaces: "documents/life/passport" }]);
  expect(third.status === "refused" && third.reasons.map((r) => [r.code, r.rule, r.words.includes(`${ARCH}/passport`)])).toEqual([["NAME_TAKEN", "IG07", true]]);
  expect(t.commits()).toBe(before);
  expect(t.read("wiki/documents/life/passport.md")).toContain("Second passport");
});

test("[DC12] a replacement kept already still marks the card it replaces", () => {
  savedDocs(addAs([lease()]));
  const next = lease({ file: bytes("new lease"), card: card("Lease 2034", `New lease of ${MARA}.`) });
  savedDocs(addAs([next]));
  const a = savedDocs(addAs([{ ...next, replaces: `${ARCH}/lease` }]));
  expect(a.already.map((k) => k.card)).toEqual([`${ARCH}/lease-2034`]);
  expect(t.field(`wiki/${ARCH}/lease.md`, "replaced_by")).toEqual([`[[${ARCH}/lease-2034]]`]);
});

test("[DC12][DC22] an archive document is deleted only on the person's yes, never through the Save tool; its file stays, and Undo brings back the card that opens the same file", () => {
  savedDocs(addAs([lease()]));
  const id = `${ARCH}/lease`;
  const file = files()[0]!;
  const before = t.commits();
  // The Save tool, which a harvest uses, never deletes a card.
  expect(refused(t.saveAs({ notes: [{ id, remove: true, yes: true }] })).reasons.map((r) => [r.code, r.rule])).toEqual([["DOCUMENT", "DC12"]]);
  const ask = remove(t.vault, { id, rulesRead: stamp(), now: NOW });
  expect(ask.status).toBe("ask");
  expect(t.commits()).toBe(before);
  const gone = saved(remove(t.vault, { id, yes: true, rulesRead: stamp(), now: NOW }));
  expect(t.has(`wiki/${id}.md`)).toBe(false);
  expect(files()).toEqual([file]);
  expect(t.commits()).toBe(before + 1);
  undo(t.vault, gone.commit!);
  const back = openDocument(t.vault, id);
  expect(back.file).toBe(file);
  expect(readFileSync(back.at, "utf8")).toBe("lease");
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind.startsWith("file-"))).toEqual([]);
  // A card another note links stays until that link is changed.
  saved(t.saveAs({ notes: [{ text: plain("Rent plans", `${MARA} rents, see [[${id}]].`), area: "life" }] }));
  const linked = remove(t.vault, { id, yes: true, rulesRead: stamp(), now: NOW });
  expect(linked.status === "refused" && linked.reasons.map((r) => [r.code, r.note])).toEqual([["BROKEN_LINK", "life/rent-plans"]]);
  expect(t.has(`wiki/${id}.md`)).toBe(true);
  // Only a card is deleted here.
  expect(codes(remove(t.vault, { id: "people/mara-lind", yes: true, rulesRead: stamp(), now: NOW }))).toEqual(["NOT_A_CARD"]);
});

test("[DC22][DC26] deleting an evergreen document takes its file in the same commit, and Undo brings back card and file", () => {
  savedDocs(addAs([passport()]));
  const before = t.commits();
  const gone = saved(remove(t.vault, { id: "documents/life/passport", yes: true, rulesRead: stamp(), now: NOW }));
  expect(t.commits()).toBe(before + 1);
  expect(t.has("wiki/documents/life/passport.md")).toBe(false);
  expect(t.has(PASS_FILE)).toBe(false);
  expect(gitOut(t.vault, "show", "--name-only", "--format=", gone.commit!).trim().split("\n").sort()).toEqual([PASS_FILE, "wiki/documents/life/passport.md"]);
  expect(t.status()).toBe("");
  undo(t.vault, gone.commit!);
  const back = openDocument(t.vault, "documents/life/passport");
  expect(back.file).toBe(PASS_FILE);
  expect(back.present).toBe(true);
  expect(new Uint8Array(readFileSync(back.at))).toEqual(PHOTO);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC27][DC26] switching a kept document between archive and evergreen moves its card and file in one commit that Undo reverts; only an explicit word switches", () => {
  savedDocs(addAs([lease()]));
  saved(t.saveAs({ notes: [{ text: plain("Rent", `${MARA} pays rent, see [[${ARCH}/lease]].`), area: "life" }] }));
  const archived = files()[0]!;
  // No word on a kept document changes nothing: it is kept already.
  const same = savedDocs(addAs([lease()]));
  expect([same.commit, same.already.map((k) => k.card)]).toEqual([null, [`${ARCH}/lease`]]);
  // Archive to evergreen needs its area.
  expect(codes(addAs([lease({ evergreen: true, area: undefined })]))).toEqual(["NO_AREA"]);
  const before = t.commits();
  const up = savedDocs(addAs([lease({ evergreen: true })]));
  expect(t.commits()).toBe(before + 1);
  expect(up.updated).toEqual([{ part: 0, card: "documents/life/lease", file: "wiki/documents/life/lease.pdf" }]);
  expect(t.has(`wiki/${ARCH}/lease.md`)).toBe(false);
  expect(readFileSync(join(t.vault, "wiki/documents/life/lease.pdf"), "utf8")).toBe("lease");
  expect(t.field("wiki/documents/life/lease.md", "file")).toEqual([`[[documents/life/lease.pdf]] (${fp("lease")})`]);
  expect(t.read("wiki/life/rent.md")).toContain("[[documents/life/lease]]");
  // The archive copy stays in files/, which is written once.
  expect(files()).toEqual([archived]);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  // And back to the archive, with a new card text in the same call.
  const down = savedDocs(addAs([lease({ evergreen: false, card: card("Lease", `Lease of ${MARA}. Ended.`), read: openDocument(t.vault, "documents/life/lease").card.fingerprint })]));
  expect(down.updated).toEqual([{ part: 0, card: `${ARCH}/lease`, file: archived }]);
  expect(t.has("wiki/documents/life/lease.pdf")).toBe(false);
  expect(t.read(`wiki/${ARCH}/lease.md`)).toContain("Ended.");
  expect(t.read("wiki/life/rent.md")).toContain(`[[${ARCH}/lease]]`);
  undo(t.vault, down.commit!);
  undo(t.vault, up.commit!);
  expect(t.has(`wiki/${ARCH}/lease.md`)).toBe(true);
  expect(t.has("wiki/documents/life/lease.md")).toBe(false);
  expect(t.read("wiki/life/rent.md")).toContain(`[[${ARCH}/lease]]`);
  expect(openDocument(t.vault, `${ARCH}/lease`).file).toBe(archived);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC12][DC22] a document that replaced another, or is a bundle's part, is deleted on a yes: the card that pointed at it drops the pointer in the same commit", () => {
  savedDocs(addAs([lease()]));
  savedDocs(addAs([lease({ file: bytes("new lease"), card: card("Lease 2034", `New lease of ${MARA}.`), replaces: `${ARCH}/lease` })]));
  const before = t.commits();
  const gone = saved(remove(t.vault, { id: `${ARCH}/lease-2034`, yes: true, rulesRead: stamp(), now: NOW }));
  expect(t.commits()).toBe(before + 1);
  expect(t.has(`wiki/${ARCH}/lease-2034.md`)).toBe(false);
  expect(t.field(`wiki/${ARCH}/lease.md`, "replaced_by")).toEqual([]);
  undo(t.vault, gone.commit!);
  expect(t.field(`wiki/${ARCH}/lease.md`, "replaced_by")).toEqual([`[[${ARCH}/lease-2034]]`]);
  savedDocs(addAs([lease({ file: bytes("letter one"), card: card("Letter one", `For ${MARA}.`) })]));
  savedDocs(addAs([lease({ file: bytes("letter two"), card: card("Letter two", `For ${MARA}.`) })]));
  savedDocs(addAs([lease({ file: bytes("the pack"), card: card("Pack", `For ${MARA}.`), madeFrom: [`${ARCH}/letter-one`, `${ARCH}/letter-two`] })]));
  saved(remove(t.vault, { id: `${ARCH}/letter-one`, yes: true, rulesRead: stamp(), now: NOW }));
  expect(t.field("wiki/documents/bundles/pack.md", "parts")).toEqual([`[[${ARCH}/letter-two]]`]);
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[DC20][IG49] a received file put together from other documents is a bundle by the model's or the person's word; otherwise it is not", () => {
  const a = savedDocs(addAs([
    { file: bytes("received pack"), ext: ".pdf", document: "yes", bundle: true, card: card("Pack from the agency", `For ${MARA}.`), area: "life" },
    { file: bytes("plain letter"), ext: ".pdf", document: "yes", card: card("Agency letter", `For ${MARA}.`), area: "life" },
  ]));
  expect(a.kept.map((k) => k.card)).toEqual(["documents/bundles/pack-from-the-agency", `${ARCH}/agency-letter`]);
  expect(t.field("wiki/documents/bundles/pack-from-the-agency.md", "bundle")).toEqual(["yes"]);
  expect(t.field(`wiki/${ARCH}/agency-letter.md`, "bundle")).toEqual([]);
  // What code records, the model cannot write: a card text claiming to be a bundle lands as a plain card.
  const claim = card("Claimed pack", `For ${MARA}.`, { bundle: "yes", parts: [`[[${ARCH}/agency-letter]]`] });
  const c = savedDocs(addAs([{ file: bytes("claimed"), ext: ".pdf", document: "yes", card: claim, area: "life" }]));
  expect(c.kept[0]!.card).toBe(`${ARCH}/claimed-pack`);
  expect(t.field(`wiki/${ARCH}/claimed-pack.md`, "bundle")).toEqual([]);
  expect(t.field(`wiki/${ARCH}/claimed-pack.md`, "parts")).toEqual([]);
  // An explicit word on a kept document is applied; none keeps what it was.
  const letter = { file: bytes("plain letter"), ext: ".pdf", document: "yes" as const, area: "life" };
  const upd = (text: string, bundle?: boolean) => savedDocs(addAs([{ ...letter, card: card("Agency letter", text), bundle, read: openDocument(t.vault, `${ARCH}/agency-letter`).card.fingerprint }]));
  upd(`For ${MARA}. Two parts.`, true);
  expect(t.field(`wiki/${ARCH}/agency-letter.md`, "bundle")).toEqual(["yes"]);
  upd(`For ${MARA}. Two parts, stapled.`);
  expect(t.field(`wiki/${ARCH}/agency-letter.md`, "bundle")).toEqual(["yes"]);
  upd(`For ${MARA}. One letter after all.`, false);
  expect(t.field(`wiki/${ARCH}/agency-letter.md`, "bundle")).toEqual([]);
  // Naming the documents it was made from makes it a bundle, whose card code gives them as its parts.
  savedDocs(addAs([{ ...letter, card: card("Agency letter", `For ${MARA}. Made from the pack.`), madeFrom: [`${ARCH}/claimed-pack`], read: openDocument(t.vault, `${ARCH}/agency-letter`).card.fingerprint }]));
  expect([t.field(`wiki/${ARCH}/agency-letter.md`, "bundle"), t.field(`wiki/${ARCH}/agency-letter.md`, "parts")]).toEqual([["yes"], [`[[${ARCH}/claimed-pack]]`]]);
});

test("[DC14][DC24] each sending adds one line to the bundle's card, to whom, when and through which chat, and the bundle stays", () => {
  savedDocs(addAs([{ file: bytes("pack"), ext: ".pdf", document: "yes", bundle: true, card: card("Visa pack", `Pack of ${MARA}.`), area: "life" }]));
  const id = "documents/bundles/visa-pack";
  const first = saved(sent(t.vault, { id, to: "the consulate", chat: "Visa chat", at: new Date(2026, 10, 12, 9, 5), rulesRead: stamp() }));
  saved(sent(t.vault, { id, to: "Dr Rossi", chat: "Family chat", at: new Date(2026, 10, 13, 18, 30), rulesRead: stamp() }));
  const text = t.read(`wiki/${id}.md`);
  expect(text.endsWith("Sent to the consulate on 2026-11-12 at 09:05, through Visa chat.\n\nSent to Dr Rossi on 2026-11-13 at 18:30, through Family chat.\n")).toBe(true);
  expect(text).toContain(`Pack of ${MARA}.`);
  expect(first.commit).not.toBeNull();
  // The bundle stays: giving it again keeps its card with the sendings, and its one file.
  const again = savedDocs(addAs([{ file: bytes("pack"), ext: ".pdf", document: "yes", bundle: true, card: card("Visa pack", `Pack of ${MARA}.`), area: "life" }]));
  expect(again.already.map((k) => k.card)).toEqual([id]);
  expect(t.read(`wiki/${id}.md`)).toBe(text);
  expect(files()).toHaveLength(1);
  expect(codes(sent(t.vault, { id: "people/mara-lind", to: "x", chat: "y", rulesRead: stamp() }))).toEqual(["NOT_A_CARD"]);
  // A sending names whom and which chat, each on one line.
  for (const [to, chat] of [["  ", "Visa chat"], ["the consulate", ""], ["the consulate\nand Dr Rossi", "Visa chat"], ["Dr Rossi", "Visa\rchat"]]) {
    expect(codes(sent(t.vault, { id, to: to!, chat: chat!, at: NOW, rulesRead: stamp() }))).toEqual(["BAD_SENDING"]);
  }
  expect(t.read(`wiki/${id}.md`)).toBe(text);
});

test("[DC19] a screenshot of a chat is not kept unless the person says keep this, and pasted text never is", () => {
  const shot = { file: bytes("chat screenshot"), ext: ".png", card: card("Chat screenshot", `Chat of ${MARA}.`), area: "life" };
  const no = savedDocs(addAs([{ ...shot, document: "no" }]));
  expect(no.kept).toEqual([]);
  expect(no.notKept).toEqual([{ part: 0, why: expect.stringContaining("keep this") }]);
  expect(files()).toEqual([]);
  expect(no.commit).toBeNull();
  const keep = savedDocs(addAs([{ ...shot, document: "no", keep: true }]));
  expect(keep.kept.map((k) => k.card)).toEqual([`${ARCH}/chat-screenshot`]);
  expect(files()).toHaveLength(1);
  // When unsure, it is a document.
  expect(savedDocs(addAs([{ ...shot, file: bytes("unclear scan"), card: card("Unclear scan", `Of ${MARA}.`), document: "unsure" }])).kept).toHaveLength(1);
  // Pasted text is never a document, whatever the model or the person says.
  const pasted = savedDocs(addAs([{ text: "Dear Ms Lind, your rent rises.", document: "yes", keep: true, card: card("Letter", `To ${MARA}.`), area: "life" }]));
  expect(pasted.kept).toEqual([]);
  expect(pasted.notKept[0]!.why).toContain("Pasted text is never a document");
  expect(files()).toHaveLength(2);
});

test("[DC19] a screenshot saved as a raw record and then kept as a document stays where it is, now with a card", () => {
  const a = saved(t.saveAs({ notes: [{ text: plain("Chat about rent", `With ${MARA}.`), area: "life" }], source: { what: "chat screenshot", file: bytes("chat png"), ext: ".png" } }));
  const keep = savedDocs(addAs([{ file: bytes("chat png"), ext: ".png", document: "no", keep: true, card: card("Rent chat", `Chat of ${MARA}.`), area: "life" }]));
  expect(keep.kept[0]!.file).toBe(a.kept[0]!);
  expect(files()).toEqual([a.kept[0]!]);
});

test("[DC21] a file copied into files/ and a card written around the Documents tool are named at its next call, with the Undo commit", () => {
  savedDocs(addAs([passport()]));
  const copied = "files/2026/11/copied-123456.pdf";
  const src = join(t.s.root, "scan.pdf");
  writeFileSync(src, "copied by a model");
  mkdirSync(dirname(join(t.vault, copied)), { recursive: true });
  copyFileSync(src, join(t.vault, copied));
  writeFileSync(join(t.vault, "wiki/documents/life/visa.md"), card("Visa", "A visa, linking nobody.", { owner: "Mara" }));
  const a = savedDocs(addAs([{ file: bytes("lease"), ext: ".pdf", document: "yes", card: card("Lease", `Lease of ${MARA}.`), area: "life" }]));
  expect(a.around.files.map((r) => [r.code, r.note])).toEqual([["PROBLEM", copied]]);
  expect(a.around.commit).not.toBeNull();
  const broken = a.around.broken.find((b) => b.note === "documents/life/visa")!;
  expect(broken.reasons.map((r) => r.code)).toContain("NOT_A_LINK");
  // The Undo commit reverts what was written around the tool, and the tool's own write stays.
  undo(t.vault, a.around.commit!);
  expect(t.has("wiki/documents/life/visa.md")).toBe(false);
  expect(t.has(`wiki/${ARCH}/lease.md`)).toBe(true);
});

test("[DC21][DC02] a hand-written card with two originals, or naming another card's original, is named at the next writing call", () => {
  const [pass, leased] = savedDocs(addAs([{ ...passport(), evergreen: false }, lease()])).kept.map((k) => k.file);
  put(`wiki/${ARCH}/both.md`, card("Both papers", `Of ${MARA}.`, { file: [`[[${pass}]]`, `[[${leased}]]`] }));
  put(`wiki/${ARCH}/passport-copy.md`, card("Passport copy", `Of ${MARA}.`, { file: `[[${pass}]]` }));
  const a = savedDocs(addAs([{ file: bytes("visa"), ext: ".pdf", document: "yes", card: card("Visa", `Visa of ${MARA}.`), area: "life" }]));
  const of = (id: string) => a.around.broken.find((b) => b.note === id)?.reasons.map((r) => [r.code, r.rule]);
  expect(of(`${ARCH}/both`)).toContainEqual(["CARD_FILE", "DC02"]);
  expect(of(`${ARCH}/passport-copy`)).toContainEqual(["CARD_FILE", "DC02"]);
});

test("[DC02] a card whose original is not in files/, such as one written by hand naming a raw record, is named as breaking a check", () => {
  mkdirSync(join(t.vault, "raw", "texts"), { recursive: true });
  writeFileSync(join(t.vault, "raw", "texts", "2026-11-01-scan-abc123.md"), "A scan's text.");
  mkdirSync(join(t.vault, "wiki", "documents", "life"), { recursive: true });
  writeFileSync(join(t.vault, "wiki", "documents", "life", "scan.md"), card("Scan", `Of ${MARA}.`).replace("\n---\n", '\nfile: "[[raw/texts/2026-11-01-scan-abc123]]"\n---\n'));
  const around = check(t.vault, { now: NOW }).around;
  const reasons = around.broken.flatMap((b) => b.reasons);
  expect(reasons.map((r) => [r.code, r.note])).toContainEqual(["CARD_FILE", "documents/life/scan"]);
});

test("[DC26][X39] git keeps an evergreen file even when the person's global ignore and the vault's ignore file leave out PDFs and images, and Undo restores it", () => {
  const excludes = join(t.s.home, "ignore");
  writeFileSync(excludes, "*.pdf\n*.jpg\n");
  gitOut(t.vault, "config", "--global", "core.excludesFile", excludes);
  writeFileSync(join(t.vault, ".gitignore"), `${t.read(".gitignore")}*.jpg\n*.pdf\n`);
  const a = savedDocs(addAs([passport()]));
  expect(gitOut(t.vault, "ls-files", "--", PASS_FILE).trim()).toBe(PASS_FILE);
  // A program that changes the file around the tools: the next writing call commits it, and Undo brings the photo back.
  chmodSync(join(t.vault, PASS_FILE), 0o644);
  writeFileSync(join(t.vault, PASS_FILE), "edited by a program");
  const b = savedDocs(addAs([lease()]));
  expect(b.around.commit).not.toBeNull();
  expect(b.around.files).toEqual([]);
  expect(b.around.broken.flatMap((x) => x.reasons.map((r) => [x.note, r.words]))).toEqual([[PASS_FILE, expect.stringContaining("passport.jpg is not the file Passport kept.")]]);
  undo(t.vault, b.around.commit!);
  expect(new Uint8Array(readFileSync(join(t.vault, PASS_FILE)))).toEqual(PHOTO);
  expect(a.commit).not.toBeNull();
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC27][DC12][DC26] a card in an area that names its file in files/, as an older vault keeps it, moves to the archive on a switch or a replacement, and its file stays in files/", () => {
  const old = (name: string) => {
    const file = `files/2025/01/${name}-${fp(name)}.pdf`;
    put(file, name);
    put(`wiki/documents/life/${name}.md`, card(name[0]!.toUpperCase() + name.slice(1), `${name} of ${MARA}.`, { file: `[[${file}]]` }));
    return file;
  };
  const contractFile = old("contract");
  const policyFile = old("policy");
  savedDocs(addAs([{ file: bytes("contract"), ext: ".pdf", document: "yes", evergreen: false, card: card("Contract", `contract of ${MARA}.`) }]));
  expect(t.has("wiki/documents/life/contract.md")).toBe(false);
  expect(t.field(`wiki/${ARCH}/contract.md`, "file")).toEqual([`[[${contractFile}]]`]);
  savedDocs(addAs([lease({ file: bytes("new policy"), card: card("Policy 2026", `New policy of ${MARA}.`), replaces: "documents/life/policy" })]));
  expect(t.has("wiki/documents/life/policy.md")).toBe(false);
  expect(t.field(`wiki/${ARCH}/policy.md`, "file")).toEqual([`[[${policyFile}]]`]);
  expect(files()).toEqual(expect.arrayContaining([contractFile, policyFile]));
  expect(readFileSync(join(t.vault, contractFile), "utf8")).toBe("contract");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC12][DC26] a new passport whose file name differs from the old one's only by case keeps the old spelling: git holds one file, under the name its card names, with the new bytes", () => {
  savedDocs(addAs([{ ...passport(), ext: ".JPG" }]));
  const spelled = "wiki/documents/life/passport.JPG";
  const NEW = bytes("new passport photo");
  const a = savedDocs(addAs([{ ...passport(), file: NEW, card: card("Passport 2034", `New passport of ${MARA}.`, { issued: "2026-11-01" }), replaces: "documents/life/passport" }]));
  expect(a.kept).toEqual([{ part: 0, card: "documents/life/passport", file: spelled }]);
  expect(t.field("wiki/documents/life/passport.md", "file")).toEqual([`[[documents/life/passport.JPG]] (${fp(NEW)})`]);
  expect(gitOut(t.vault, "ls-files", "wiki/documents/life").split("\n").filter(Boolean)).toEqual([spelled, "wiki/documents/life/passport.md"]);
  expect(gitOut(t.vault, "show", `HEAD:${spelled}`)).toBe("new passport photo");
  expect(new Uint8Array(readFileSync(join(t.vault, `files/2026/11/passport-${fp(PHOTO)}.JPG`)))).toEqual(PHOTO);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC22][DC12] a hand copy of an evergreen card naming the same file: deleting the copy leaves the original card and its file", () => {
  savedDocs(addAs([passport()]));
  put("wiki/documents/life/passport-copy.md", t.read("wiki/documents/life/passport.md").replace("# Passport", "# Passport copy"));
  saved(remove(t.vault, { id: "documents/life/passport-copy", yes: true, rulesRead: stamp(), now: NOW }));
  expect(t.has("wiki/documents/life/passport-copy.md")).toBe(false);
  expect(t.has("wiki/documents/life/passport.md")).toBe(true);
  expect(new Uint8Array(readFileSync(join(t.vault, PASS_FILE)))).toEqual(PHOTO);
  expect(gitOut(t.vault, "ls-files")).toContain(PASS_FILE);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[DC22][DC12] a hand copy naming the same file in another letter case: deleting the copy leaves the original card and its file", () => {
  savedDocs(addAs([passport()]));
  const ext = PASS_FILE.slice(PASS_FILE.lastIndexOf("."));
  put("wiki/documents/life/passport-copy.md", t.read("wiki/documents/life/passport.md").replace("# Passport", "# Passport copy").replace(`${ext}]]`, `${ext.toUpperCase()}]]`));
  saved(remove(t.vault, { id: "documents/life/passport-copy", yes: true, rulesRead: stamp(), now: NOW }));
  expect(t.has("wiki/documents/life/passport.md")).toBe(true);
  expect(new Uint8Array(readFileSync(join(t.vault, PASS_FILE)))).toEqual(PHOTO);
  expect(gitOut(t.vault, "ls-files")).toContain(PASS_FILE);
});

test("[DC28] a kept archive card re-added with its issued year corrected moves to that year's folder, links follow, and Undo restores; an issued date naming no year moves nothing", () => {
  savedDocs(addAs([lease()]));
  const file = files()[0]!;
  saved(t.saveAs({ notes: [{ text: plain("Rent", `${MARA} pays rent, see [[${ARCH}/lease]].`), area: "life" }] }));
  const corrected = card("Lease", `Lease of ${MARA}.`, { issued: "2025-03-01" });
  const a = savedDocs(addAs([lease({ card: corrected, read: openDocument(t.vault, `${ARCH}/lease`).card.fingerprint })]));
  expect(a.updated).toEqual([{ part: 0, card: "documents/archive/2025/lease", file }]);
  expect(t.has(`wiki/${ARCH}/lease.md`)).toBe(false);
  expect(t.field("wiki/documents/archive/2025/lease.md", "issued")).toEqual(["2025-03-01"]);
  expect(t.field("wiki/documents/archive/2025/lease.md", "file")).toEqual([`[[${file}]]`]);
  expect(t.read("wiki/life/rent.md")).toContain("[[documents/archive/2025/lease]]");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  undo(t.vault, a.commit!);
  expect(t.has(`wiki/${ARCH}/lease.md`)).toBe(true);
  expect(t.has("wiki/documents/archive/2025/lease.md")).toBe(false);
  expect(t.read("wiki/life/rent.md")).toContain(`[[${ARCH}/lease]]`);
  // A card whose issued date names no year stays in its folder, whenever it is added again.
  const vague = card("Lease", `Lease of ${MARA}. Signed.`, { issued: "early spring" });
  const b = savedDocs(add(t.vault, { parts: [lease({ card: vague, read: openDocument(t.vault, `${ARCH}/lease`).card.fingerprint })], rulesRead: stamp(), now: new Date("2027-06-01T10:00:00Z") }));
  expect(b.updated.map((d) => d.card)).toEqual([`${ARCH}/lease`]);
  expect(t.read(`wiki/${ARCH}/lease.md`)).toContain("Signed.");
});

test("[SZ37][IG45] a revision's card keeps a stamped line the vault already holds word for word; a stamp on other words, or one no note holds, is refused", () => {
  const a = savedDocs(addAs([lease({ card: card("Agenda", `Agenda of ${MARA}.\n\n- Room: 12`) })]));
  const id = a.notes[0]!.id;
  // The vault writes the stamp: a changed fact the person settled.
  saved(t.saveAs({ notes: [{ id, facts: [{ replaces: "Room: 12", line: "Room: 14", said: "2026-11-10", by: "Mara Lind", current: "new" }] }] }));
  const held = t.read(a.notes[0]!.path).split("\n").find((l) => l.includes("Room: 14"))!;
  expect(held).toMatch(/^- Room: 14 \(said 2026-11-10 by Mara Lind\) \^f[0-9a-f]{6}$/);
  const revise = (body: string, n: string) => addAs([lease({ file: bytes(`revised ${n}`), card: card("Revised agenda", `Agenda of ${MARA}.\n\n${body}`), replaces: id })]);
  // The same stamp on other words, or a stamp no note holds: refused, nothing written.
  const before = t.commits();
  expect(codes(revise("- Room: 15 (said 2026-11-10 by Mara Lind)", "a"))).toEqual(["BAD_STAMP"]);
  expect(codes(revise("- Room: 14 (said 2026-11-11 by Mara Lind)", "b"))).toEqual(["BAD_STAMP"]);
  expect(t.commits()).toBe(before);
  // The held line copied word for word keeps its stamp on the new card.
  const r = savedDocs(revise(held, "c"));
  const kept = r.notes.find((n) => n.id !== id && n.id.endsWith("revised-agenda"))!;
  expect(t.read(kept.path)).toContain(`\n${held}\n`);
});

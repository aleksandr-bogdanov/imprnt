import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { see } from "../check/findings.ts";
import { parseNote, valuesOf } from "../notes/note.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { walk } from "../vault/records.ts";
import { gitOut } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { fileSource } from "./source-file.ts";
import { MARA, plain, refused, saved, testVault, type TestVault } from "./test-vault.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const sourcesOf = (path: string) => valuesOf(parseNote(t.read(path)).fields.source);
const kept = () => [...walk(t.vault, "raw"), ...walk(t.vault, "files")];

test("[IG28] a source is kept only with a note made from it in the same save, and an empty or oversized one is refused", () => {
  const before = t.commits();
  expect(refused(t.saveAs({ notes: [], source: { what: "pasted text", text: "Rent goes up in May." } })).reasons.map((r) => r.code)).toEqual(["NO_NOTE"]);
  expect(refused(t.saveAs({ notes: [{ text: plain("Rent", `Paid by ${MARA}.`), area: "finances" }], source: { what: "pasted text", text: "  " } })).reasons.map((r) => r.code)).toEqual(["BAD_SOURCE"]);
  expect(kept()).toEqual([]);
  expect(t.commits()).toBe(before);
  const a = saved(t.saveAs({ notes: [{ text: plain("Rent", `Paid by ${MARA}. Goes up in May.`), area: "finances" }], source: { what: "pasted text", text: "Rent goes up in May." } }));
  expect(kept()).toEqual(a.kept);
});

test("[IG31][IG30] every note made from a raw record names it in its source field, and the same source is one record", () => {
  const a = saved(t.saveAs({
    notes: [
      { text: plain("Rent", `Paid by ${MARA}.`, { source: "chat with Mara Lind, 2026-11-12 10:00" }), area: "finances" },
      { text: plain("Landlord letter", `Sent to ${MARA}. See [[finances/rent]].`), area: "finances" },
    ],
    source: { what: "forwarded letter", text: "Dear tenant, the rent rises to 950 EUR." },
  }));
  const record = a.kept[0]!;
  expect(sourcesOf("wiki/finances/rent.md")).toEqual(["chat with Mara Lind, 2026-11-12 10:00", `[[${record}]]`]);
  expect(sourcesOf("wiki/finances/landlord-letter.md")).toEqual([`[[${record}]]`]);
  saved(t.saveAs({ notes: [{ text: plain("Deposit", `Of ${MARA}.`), area: "finances" }], source: { what: "letter", text: "Dear tenant, the rent rises to 950 EUR." } }));
  expect(sourcesOf("wiki/finances/deposit.md")).toEqual([`[[${record}]]`]);
  expect(walk(t.vault, "raw")).toEqual([record]);
  expect(see(t.vault).findings.filter((f) => f.kind === "unused-record")).toEqual([]);
});

test("[IG30][IG31][IG39] an update keeps every source the note named, a chat and time too, unless its source field only leaves some out, and Undo takes it back whole", () => {
  const chat = "chat with Mara Lind, 2026-11-12 10:00";
  const rent = "wiki/finances/rent.md";
  const a = saved(t.saveAs({ notes: [{ text: plain("Rent", `Paid by ${MARA}.`, { source: chat }), area: "finances" }], source: { what: "pasted text", text: "Rent 900." } }));
  const first = `[[${a.kept[0]!}]]`;
  const before = t.read(rent);
  // The model's text names only the new chat, and the save keeps a new record.
  const later = "chat with Mara Lind, 2026-12-01 09:00";
  const update = () => saved(t.saveAs({ notes: [t.upd("finances/rent", plain("Rent", `Paid by ${MARA}, monthly.`, { source: later }))], source: { what: "letter", text: "Rent 950." } }));
  const undone = update();
  undo(t.vault, undone.commit!);
  expect([t.read(rent), t.has(undone.kept[0]!)]).toEqual([before, false]);
  const b = update();
  const all = [chat, first, later, `[[${b.kept[0]!}]]`];
  expect(sourcesOf(rent)).toEqual(all);
  // A text with no source field says nothing about the sources.
  saved(t.saveAs({ notes: [t.upd("finances/rent", plain("Rent", `Paid by ${MARA}, yearly.`))] }));
  expect(sourcesOf(rent)).toEqual(all);
  expect(see(t.vault).findings.filter((f) => f.kind === "unused-record")).toEqual([]);
  // A source field that only leaves some out removes them on purpose.
  saved(t.saveAs({ notes: [t.upd("finances/rent", plain("Rent", `Paid by ${MARA}, yearly.`, { source: [chat, all[3]!] }))] }));
  expect(sourcesOf(rent)).toEqual([chat, all[3]!]);
  expect(see(t.vault).findings.filter((f) => f.kind === "unused-record").map((f) => f.about)).toEqual([[a.kept[0]!]]);
});

test("[IG36][IG37] code writes no note from a source's shape: a mail's header lines are never people, and only the model's note is saved", () => {
  const mail = "From: Lars Berg <lars@example.invalid>\nTo: Mara Lind <mara@example.invalid>\nReceived: from mx.example.invalid\nMessage-ID: <1@example.invalid>\nSubject: Rent increase\n\nDear tenant,\nLars: the rent rises to 950 EUR from May.\nMara: noted.\n";
  saved(t.saveAs({ notes: [{ text: plain("Rent", `Paid by ${MARA}: 900 EUR.`), area: "finances" }] }));
  const given = plain("Rent", `Paid by ${MARA}: 900 EUR, rising to 950 EUR from May.`);
  const a = saved(t.saveAs({ notes: [t.upd("finances/rent", given)], source: { what: "mail", text: mail, folder: "mail" } }));
  expect(a.notes.map((n) => n.id)).toEqual(["finances/rent"]);
  // The note is the model's, word for word: only its source is added.
  const stored = parseNote(t.read("wiki/finances/rent.md"));
  const mine = parseNote(given);
  expect(stored.body).toBe(mine.body);
  expect(stored.fields).toEqual({ ...mine.fields, source: [`[[${a.kept[0]}]]`] });
  expect(readdirSync(join(t.vault, "wiki")).sort()).toEqual(["finances", "people"]);
  expect(readdirSync(join(t.vault, "wiki", "people"))).toEqual(["mara-lind.md"]);
  expect(t.read(a.kept[0]!)).toBe(mail);
  expect(CORE_RULES).toContain("A mail is read as mail: its header lines, such as the sender, the recipients, the date and the subject, are fields of the mail, never people. Link a sender or a recipient only when you know who they are.");
});

test("[IG41] a typed fact keeps nothing, a forwarded letter is kept in raw/, and a voice note keeps its audio in files/ and its transcript in raw/", () => {
  saved(t.saveAs({ notes: [{ text: plain("Bike", `${MARA} bought a bike.`, { source: "chat with Mara Lind, 2026-11-12 10:00" }), area: "life" }] }));
  expect(kept()).toEqual([]);
  const letter = saved(t.saveAs({ notes: [{ text: plain("Insurance letter", `For ${MARA}.`), area: "finances" }], source: { what: "forwarded letter", text: "Your policy renews in June." } }));
  const audio = new Uint8Array([79, 103, 103, 83, 0, 1, 2]);
  const voice = saved(t.saveAs({ notes: [{ text: plain("Dentist", `${MARA} has the dentist on Friday.`), area: "health" }], source: { what: "voice note", text: "Dentist on Friday.", folder: "transcripts", file: audio, ext: ".ogg" } }));
  expect(voice.kept[0]).toMatch(/^raw\/transcripts\//);
  expect(voice.kept[1]).toMatch(/^files\/2026\/11\/voice-note-[0-9a-f]{6}\.ogg$/);
  expect(kept().sort()).toEqual([...letter.kept, ...voice.kept].sort());
  expect(sourcesOf("wiki/health/dentist.md")).toEqual(voice.kept.map((p) => `[[${p}]]`));
  // Git keeps the transcript and never the audio.
  expect(t.status()).toBe("");
  expect(see(t.vault).findings).toEqual([]);
  expect(CORE_RULES).toContain("A person's own typed messages are kept as nothing: the note's source names the chat and the time. Text the person gives but did not write in the chat, such as a forwarded message, a letter or a meeting transcript, is kept as it came");
});

test("[IG46] a record named second of two links in one source value is still named, and stays through an Undo", () => {
  const first = saved(t.saveAs({ notes: [{ text: plain("Gym", `${MARA} joined a gym.`), area: "health" }], source: { what: "pasted text", text: "Joined the gym." } }));
  const record = first.kept[0]!;
  writeFileSync(join(t.vault, "wiki/health/plan.md"), plain("Plan", `${MARA} trains.`, { source: `[[raw/texts/other]] and [[${record}]]` }));
  undo(t.vault, first.commit!);
  expect(t.has(record)).toBe(true);
});

test("[IG06] the same screenshot sent again with nothing new writes nothing", () => {
  const shot = new Uint8Array([137, 80, 78, 71, 1, 2]);
  const text = plain("Chat about rent", `${MARA} discussed the rent.`);
  saved(t.saveAs({ notes: [{ text, area: "finances" }], source: { what: "chat screenshot", file: shot, ext: ".png" } }));
  const before = t.commits();
  const again = saved(t.saveAs({ notes: [{ text, area: "finances" }], source: { what: "chat screenshot", file: shot, ext: ".png" } }));
  expect(again.commit).toBeNull();
  // Sent as the note now reads, with its source already named, it is unchanged too.
  const stored = saved(t.saveAs({ notes: [t.upd("finances/chat-about-rent", t.read("wiki/finances/chat-about-rent.md"))], source: { what: "chat screenshot", file: shot, ext: ".png" } }));
  expect(stored.commit).toBeNull();
  expect(t.commits()).toBe(before);
  expect(walk(t.vault, "files").length).toBe(1);
});

test("[VC39][IG05] a files/ path in a note's prose is no missing file unless it carries a fingerprint as core names a kept file; one in a source's text never is", () => {
  saved(t.saveAs({ notes: [{ text: plain("Build notes", `${MARA} keeps fixtures in files/fixtures and the entry is files/index.ts.`), area: "work" }] }));
  saved(t.saveAs({ notes: [{ text: plain("Upload", `${MARA} wants the upload moved.`), area: "work" }], source: { what: "chat export", text: "put the upload under files/uploads/a.png please" } }));
  // A kept chat names a file only in its talk, such as an example of how core names one: the save goes through.
  saved(t.saveAs({ notes: [{ text: plain("Naming", `${MARA} asked how kept files are named.`), area: "work" }], source: { what: "chat export", text: "A kept scan is named like files/2026/11/lease-abc123.pdf, with its fingerprint." } }));
  expect(see(t.vault).findings.filter((f) => f.kind === "file-missing")).toEqual([]);
  const r = refused(t.saveAs({ notes: [{ text: plain("Scan", `${MARA} scanned it: files/2026/11/scan-abc123.pdf.`), area: "work" }] }));
  expect(r.reasons.map((x) => x.words).join(" ")).toContain("scan-abc123.pdf, which is not there");
});

test("[IG46] Undo keeps a raw record a note links anywhere in its text, not only in its source", () => {
  const first = saved(t.saveAs({ notes: [{ text: plain("Gym", `${MARA} joined a gym.`), area: "health" }], source: { what: "pasted text", text: "Joined the gym on Monday." } }));
  const record = first.kept[0]!;
  writeFileSync(join(t.vault, "wiki/health/proof.md"), plain("Proof", `${MARA} paid. Proof: [[${record}]]`));
  undo(t.vault, first.commit!);
  expect(t.has("wiki/health/gym.md")).toBe(false);
  expect(t.has(record)).toBe(true);
});

test("[IG39][IG46] Undo leaves a shared raw record for a yes after both saves are undone", () => {
  const text = "Sam: the party is on Saturday.";
  const shot = new Uint8Array([137, 80, 78, 71, 7, 7]);
  const first = saved(t.saveAs({ notes: [{ text: plain("Party", `${MARA} goes to the party.`), area: "life" }], source: { what: "voice note", text, file: shot, ext: ".png" } }));
  const second = saved(t.saveAs({ notes: [{ text: plain("Saturday plans", `${MARA} is busy on Saturday.`), area: "life" }], source: { what: "voice note", text, file: shot, ext: ".png" } }));
  const record = first.kept.find((p) => p.startsWith("raw/"))!;
  undo(t.vault, first.commit!);
  expect(t.has("wiki/life/party.md")).toBe(false);
  for (const p of first.kept) expect(t.has(p)).toBe(true);
  expect(sourcesOf("wiki/life/saturday-plans.md")).toEqual(first.kept.map((p) => `[[${p}]]`));
  expect(t.status()).toBe("");
  undo(t.vault, second.commit!);
  expect(t.has("wiki/life/saturday-plans.md")).toBe(false);
  expect(t.has(record)).toBe(true);
  // A file in files/ stays until the sweep.
  for (const p of first.kept.filter((p) => p.startsWith("files/"))) expect(t.has(p)).toBe(true);
  expect(t.status()).toBe("");
  expect(see(t.vault).findings.filter((f) => f.kind === "unused-record")).toEqual([expect.objectContaining({ about: [record] })]);
});

test("[IG27] a text file that starts with a byte order mark is kept byte for byte, the mark and all", () => {
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Meeting: boiler inspection booked.\n")]);
  const path = join(t.s.root, "transcript.txt");
  writeFileSync(path, bytes);
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler inspection", `${MARA} booked it.`), area: "life" }], source: fileSource(path, { what: "meeting transcript" }) }));
  const record = a.kept.find((p) => p.startsWith("raw/"))!;
  expect([...readFileSync(join(t.vault, record)).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(readFileSync(join(t.vault, record)).equals(bytes)).toBe(true);
});

test("[IG05][X08][IG40] a note made from a text source can be removed: the record it leaves unnamed is no new problem of that save", () => {
  saved(t.saveAs({ notes: [{ text: plain("Letter from bank", `${MARA} got a letter.`), area: "finances" }], source: { what: "forwarded letter", text: "Dear customer, your card expires." } }));
  const r = saved(t.saveAs({ notes: [{ id: "finances/letter-from-bank", remove: true, yes: true }] }));
  expect(r.notes.map((n) => n.change)).toEqual(["removed"]);
  expect(gitOut(t.vault, "log", "-1", "--format=%s").trim()).toBe("Deleted Letter from bank");
  expect(t.has("wiki/finances/letter-from-bank.md")).toBe(false);
});

test("[IG38] an empty file is no source: a binary of no bytes, or a file of no text, is refused and nothing is kept", () => {
  const before = t.commits();
  const empty = refused(t.saveAs({ notes: [{ text: plain("Scan", `${MARA} scanned it.`), area: "life" }], source: { what: "a scan", file: new Uint8Array(), ext: ".png" } }));
  expect(empty.reasons.map((r) => r.code)).toEqual(["BAD_SOURCE"]);
  const path = join(t.s.root, "empty.txt");
  writeFileSync(path, "");
  const blank = refused(t.saveAs({ notes: [{ text: plain("Scan", `${MARA} scanned it.`), area: "life" }], source: fileSource(path, { what: "a text file" }) }));
  expect(blank.reasons.map((r) => r.code)).toEqual(["BAD_SOURCE"]);
  expect([t.commits(), kept()]).toEqual([before, []]);
});

test("[IG05][VC39] a link to a kept file whose name holds a space is read whole, so the save names no missing file", () => {
  const dir = join(t.vault, "files", "2026", "11");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Scan-abcdef notes.pdf"), "a scan put in by hand");
  saved(t.saveAs({ notes: [{ text: plain("Scans", `${MARA} keeps [[files/2026/11/Scan-abcdef notes.pdf]].`), area: "life" }] }));
  expect(see(t.vault).findings.filter((f) => f.kind.startsWith("file-"))).toEqual([]);
});

test.each(["reuse", "undo removal twice"])("[IG39][IG46] Undo keeps a record whose adding save still stands: %s", (mode) => {
  const first = saved(t.saveAs({ notes: [{ text: plain("Home wifi"), area: "life" }], source: { what: "router label", text: "Router setup instructions." } }));
  const record = first.kept[0]!;
  const removal = saved(t.saveAs({ notes: [{ id: "life/home-wifi", remove: true, yes: true }] }));
  const change = mode === "reuse"
    ? saved(t.saveAs({ notes: [{ text: plain("Router", undefined, { source: `[[${record}]]` }), area: "life" }] })).commit!
    : undo(t.vault, removal.commit!).commit;
  undo(t.vault, change);
  expect(t.has(record)).toBe(true);
  expect(t.read(record)).toBe("Router setup instructions.");
  expect(t.has(mode === "reuse" ? "wiki/life/router.md" : "wiki/life/home-wifi.md")).toBe(false);
  expect(t.status()).toBe("");
});

test.each(["restored adding save", "reused after removal"])("[IG35][IG39][IG46] only the adding save owns a raw record: %s", (mode) => {
  const source = { what: "router label", text: "Router serial RT-3388; recovery instructions." };
  const first = saved(t.saveAs({ notes: [{ text: plain("Wifi settings"), area: "life" }], source }));
  const second = saved(t.saveAs({ notes: [{ text: plain("Router warranty"), area: "life" }], source }));
  const record = first.kept[0]!;
  const reverted = undo(t.vault, first.commit!);
  let target = second.commit!;
  if (mode === "restored adding save") {
    undo(t.vault, reverted.commit);
    saved(t.saveAs({ notes: [{ id: "life/wifi-settings", remove: true, yes: true }] }));
  } else {
    saved(t.saveAs({ notes: [{ id: "life/router-warranty", remove: true, yes: true }] }));
    target = saved(t.saveAs({ notes: [{ text: plain("Router visit", undefined, { source: `[[${record}]]` }), area: "life" }] })).commit!;
  }
  undo(t.vault, target);
  expect(t.read(record)).toBe(source.text);
  expect(t.status()).toBe("");
  expect(see(t.vault).findings.filter((f) => f.kind === "unused-record")).toEqual([expect.objectContaining({ about: [record] })]);
});

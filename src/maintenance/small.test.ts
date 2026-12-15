import { readRecord } from "./record.ts";
import { expect, test } from "bun:test";
import { see } from "../check/findings.ts";
import { makeSmall } from "./change.ts";
import { NOW } from "../save/test-vault.ts";
import { createHash } from "node:crypto";
import { linksIn, parseNote } from "../notes/note.ts";
import { MARA, note, plain } from "../save/test-vault.ts";
import { undo } from "../undo/undo.ts";
import { later, useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

const NO_SUMMARY = note({ type: "note", tags: ["home"] }, "Boiler", `The boiler of ${MARA} is serviced each May.\n\nService code: BX-4471.`);

test("[VU13][VU23] a note with no summary gets one written as a small fix, the body unchanged byte for byte, and the Undo tool restores the note", () => {
  k.put("wiki/life/boiler.md", NO_SUMMARY);
  const s = k.start();
  const c = k.cand(s, "note:life/boiler");
  expect(c.notes.map((n) => n.id)).toEqual(["life/boiler"]);
  const after = k.judge(s, [{ candidate: c.id, fields: { summary: "The boiler and its yearly service." } }]);
  expect(after.fixed.map((f) => f.key)).toContain("fields:life/boiler:summary");
  expect(after.proposals).toEqual([]);
  // Nothing reaches the vault before the run ends (VU09).
  expect(parseNote(k.t.read("wiki/life/boiler.md")).fields.summary).toBeUndefined();
  const end = k.done(k.end(after));
  const text = k.t.read("wiki/life/boiler.md");
  expect(parseNote(text).fields.summary).toBe("The boiler and its yearly service.");
  expect(parseNote(text).body).toBe(parseNote(NO_SUMMARY).body);
  const commit = end.changes.find((d) => d.key === "fields:life/boiler:summary")!.commit!;
  undo(k.t.vault, commit);
  expect(k.t.read("wiki/life/boiler.md")).toBe(NO_SUMMARY);
});

test("[VU13][VU22] a repair that writes over a type, tags or summary a note holds is a proposal that waits for the person's yes, and a no leaves the note as it is", () => {
  // A note with no summary, and one with no tags, so each has a question; every other field each holds is valid.
  const heater = note({ type: "note", tags: [], summary: "The heater." }, "Heater", `The heater of ${MARA} is serviced each May.`);
  k.put("wiki/life/boiler.md", NO_SUMMARY);
  k.put("wiki/life/heater.md", heater);
  const s = k.judge(k.start(), [
    { candidate: "note:life/boiler", fields: { summary: "The boiler and its yearly service.", tags: ["kitchen"] } },
    { candidate: "note:life/heater", fields: { tags: ["home"], summary: "Another summary." } },
  ]);
  expect(s.refused).toEqual([]);
  expect(s.fixed.map((f) => f.key)).not.toContain("fields:life/boiler:summary,tags");
  expect(s.proposals.map((p) => p.what).sort()).toEqual(["Boiler: summary, tags written", "Heater: tags, summary written"]);
  const boiler = s.proposals.find((p) => p.what.startsWith("Boiler"))!, other = s.proposals.find((p) => p.what.startsWith("Heater"))!;
  k.done(k.end(k.answer(s, [{ proposal: boiler.id, answer: "no" }, { proposal: other.id, answer: "yes" }])));
  expect(k.t.read("wiki/life/boiler.md")).toBe(NO_SUMMARY);
  expect(k.t.field("wiki/life/heater.md", "summary")).toEqual(["Another summary."]);
  expect(k.t.field("wiki/life/heater.md", "tags")).toEqual(["home"]);
});

const person = (title: string, role = "friend", extra: Record<string, string | string[]> = {}) =>
  note({ type: "person", role, summary: `${title}, a ${role}.`, tags: ["people"], ...extra }, title, `Knows ${MARA}.`);

for (const border of [true, false]) test(`[VU14][IG16] confirmed table name links keep two cells and the time in column two (${border ? "bordered" : "borderless"})`, () => {
  const row = (cells: string) => border ? `| ${cells} |` : cells;
  k.put("wiki/people/bo.md", person("Bo"));
  k.put("wiki/life/schedule.md", plain("Schedule", `${row("Person | Time")}\n${row("--- | ---")}\n${row("Bo | 17:30")}`));
  const judged = k.judge(k.start(), [{ candidate: "name:life/schedule|people/bo", means: true }]);
  expect(judged.refused).toEqual([]);
  k.done(k.end(judged));
  const text = k.t.read("wiki/life/schedule.md");
  const linked = text.split("\n").find((line) => line.includes("17:30"))!;
  const cells = linked.replace(/^\|\s*|\s*\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
  expect(cells).toEqual(["[[people/bo\\|Bo]]", "17:30"]);
  expect(linksIn(linked)).toEqual(["people/bo"]);
  expect(see(k.t.vault, NOW).findings.filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[VU41][IG16] broken table links read escaped aliases and preserve headings and cells when repaired", () => {
  k.put("wiki/people/bo.md", person("Bo"));
  k.put("wiki/life/schedule.md", plain("Schedule", "| Person | Time |\n| --- | --- |\n| [[../people/bo\\|Bo]] | 17:30 |\n| [[../people/bo#Visits\\|Bo]] | 18:30 |\n| [[../people/bo|Bo]] | 19:30 |"));
  k.done(k.end(k.start()));
  const text = k.t.read("wiki/life/schedule.md");
  expect(text).toContain("| [[people/bo\\|Bo]] | 17:30 |\n| [[people/bo#Visits\\|Bo]] | 18:30 |\n| [[people/bo\\|Bo]] | 19:30 |");
  expect(linksIn(text)).toEqual(["people/bo", "people/bo", "people/bo"]);
  expect(see(k.t.vault, NOW).findings.filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[VU41][VU35] a broken link that names a file name exactly one note has, as a relative path, a folder path or with its extension, is pointed at that note, its own note too; a link Vault Check opens stays, and any other broken link stays a finding", () => {
  k.put("wiki/people/sam-miller.md", person("Sam Miller"));
  k.put("wiki/people/ann-ross.md", person("Ann Ross"));
  k.put("wiki/life/ann-ross.md", plain("Ann Ross notes"));
  const body = `Met [[sam-miller]], [[../people/sam-miller|Sam]], [[friends/sam-miller]] and [[wiki/people/sam-miller.md]]. Also [[ann-ross]], [[nobody-here]] and [[old/party#Top]]. ${MARA}`;
  k.put("wiki/life/party.md", note({ type: "note", summary: "The party.", tags: ["home"] }, "Party", body));
  const s = k.start();
  const end = k.done(k.end(s));
  const text = k.t.read("wiki/life/party.md");
  expect(text).toContain("Met [[sam-miller]], [[people/sam-miller|Sam]], [[people/sam-miller]] and [[people/sam-miller]].");
  expect(text).toContain("[[ann-ross]], [[nobody-here]] and [[life/party#Top]]");
  expect(end.changes.filter((c) => c.key.startsWith("link:life/party")).length).toBe(4);
  expect(end.listed.some((l) => l.what === "Party links nobody-here, which has no note.")).toBe(true);
  const repaired = end.changes.filter((c) => c.key.startsWith("link:life/party:")).at(-1)!;
  undo(k.t.vault, repaired.commit!);
  const again = k.start(later(10));
  expect(again.fixed).toEqual([]);
  expect(again.answeredBefore).toContain(repaired.what);
  k.done(k.end(again, 11));
  expect(k.t.read("wiki/life/party.md")).toContain(repaired.key.slice("link:life/party:".length));
});

test("[VU41] two notes with the same broken link both get it pointed at the note, the other note's link being no new problem", () => {
  k.put("wiki/people/sam-miller.md", person("Sam Miller"));
  k.put("wiki/orgs/nordbank.md", note({ type: "org", kind: "bank", summary: "A bank.", tags: ["banking"] }, "Nordbank", `Owner: [[../people/sam-miller]]. ${MARA}`));
  k.put("wiki/orgs/nord-bank-ag.md", note({ type: "org", kind: "bank", summary: "Sends the statements.", tags: ["banking"] }, "Nord Bank AG", `Owner: [[../people/sam-miller]]. ${MARA}`));
  const s = k.start();
  expect(s.fixed.map((f) => f.key).sort()).toEqual(["link:orgs/nord-bank-ag:../people/sam-miller", "link:orgs/nordbank:../people/sam-miller"]);
  k.done(k.end(s));
  for (const p of ["wiki/orgs/nordbank.md", "wiki/orgs/nord-bank-ag.md"]) expect(k.t.read(p)).toContain("Owner: [[people/sam-miller]].");
});

test("[VU45] an absolute path into the vault becomes a link, and a path elsewhere on the machine or to a raw record is listed for the person", () => {
  k.put("wiki/people/sam-miller.md", person("Sam Miller"));
  const photo = `files/2026/11/photo-${createHash("sha256").update("photo bytes").digest("hex").slice(0, 6)}.jpg`;
  k.put(photo, "photo bytes");
  const v = k.t.vault;
  k.put("wiki/life/call.md", plain("Call", `See ${v}/wiki/people/sam-miller.md and ${v}/${photo}. Draft in /Users/someone/Desktop/draft.txt. Notes in ${v}/raw/texts/2026-11-01-call-abc123.md. ${MARA}`));
  const end = k.done(k.end(k.start()));
  const text = k.t.read("wiki/life/call.md");
  expect(text).toContain(`See [[people/sam-miller]] and [[${photo}]].`);
  expect(text).toContain("/Users/someone/Desktop/draft.txt");
  expect(end.listed.map((l) => l.what)).toContain("Call names /Users/someone/Desktop/draft.txt, a path on one machine outside the vault.");
  // A path to a raw record is listed, never linked, since a note links a record only in its Archive section.
  expect(end.listed.map((l) => l.what)).toContain(`Call names the raw record ${v}/raw/texts/2026-11-01-call-abc123.md by its path on one machine.`);
});

test("[VU14] a name written as plain text becomes a link at its first mention once the model confirms it; a note in a shared folder never gets a link to a private note", () => {
  const settings = JSON.parse(k.t.read(".imprnt/settings.json"));
  k.put(".imprnt/settings.json", JSON.stringify({ ...settings, sharedFolders: ["wiki/household"] }));
  k.put("wiki/people/sam-miller.md", person("Sam Miller"));
  k.put("wiki/household/people/dora-lind.md", person("Dora Lind"));
  k.put("wiki/life/dinner.md", plain("Dinner", `Sam Miller came. Later Sam Miller left. ${MARA}`));
  k.put("wiki/household/life/rota.md", note({ type: "note", summary: "The rota.", tags: ["home"] }, "Rota", "Sam Miller cooks on Fridays. [[household/people/dora-lind]]"));
  const s = k.start();
  expect(s.candidates.map((c) => c.id)).not.toContain("name:household/life/rota|people/sam-miller");
  const s2 = k.judge(s, [{ candidate: "name:life/dinner|people/sam-miller", means: true }]);
  k.done(k.end(s2));
  expect(k.t.read("wiki/life/dinner.md")).toContain("[[people/sam-miller|Sam Miller]] came. Later Sam Miller left.");
  expect(k.t.read("wiki/household/life/rota.md")).not.toContain("[[people/sam-miller");
});

test("[VU13][VU23] small fixes to a note's frontmatter, links and headings: repaired frontmatter, a type and tags written, a field renamed, a plain name in a field made a link, a second title made a heading, a link added", () => {
  k.put("wiki/life/broken.md", `---\ntype: note\nsummary: The van: blue\ntags: [home]\n---\n\n# Van\n\nThe van of ${MARA}.\n`);
  k.put("wiki/life/untyped.md", `---\nsummary: Untyped note.\n---\n\n# Untyped\n\nAbout ${MARA}.\n`);
  k.put("wiki/things/bike.md", note({ type: "thing", kind: "asset", owner: "Mara Lind", status: "in the shed", summary: "The bike.", tags: ["home"], sources: "[[raw/texts/bike]]" }, "Bike", "A bike.\n\n# Second title\n\n## Its part\n\nMore."));
  k.put("raw/texts/bike.md", "Bike receipt 2026-01-02.");
  k.put("wiki/life/lonely.md", note({ type: "note", summary: "A lonely note.", tags: ["home"] }, "Lonely", "Nothing links from here."));
  const s = k.start();
  expect(s.fixed.map((f) => f.key)).toContain("heading:things/bike");
  const s2 = k.judge(s, [
    { candidate: "note:life/broken", frontmatter: 'type: note\nsummary: "The van: blue"\ntags: [home]' },
    { candidate: "note:life/untyped", fields: { type: "note", tags: ["home"] } },
    { candidate: "note:things/bike", rename: { sources: "source" }, fields: { owner: MARA } },
    { candidate: "note:life/lonely", link: "people/mara-lind" },
  ]);
  expect(s2.refused).toEqual([]);
  expect(s2.proposals).toEqual([]);
  k.done(k.end(s2));
  expect(parseNote(k.t.read("wiki/life/broken.md")).problem).toBeNull();
  expect(parseNote(k.t.read("wiki/life/broken.md")).body).toBe(`\n# Van\n\nThe van of ${MARA}.\n`);
  expect(k.t.field("wiki/life/untyped.md", "type")).toEqual(["note"]);
  const bike = parseNote(k.t.read("wiki/things/bike.md"));
  expect(bike.fields.source).toBe("[[raw/texts/bike]]");
  expect(bike.fields.sources).toBeUndefined();
  expect(bike.fields.owner).toBe(MARA);
  // The section under the second title goes down with it, so it stays that title's own.
  expect(bike.body).toContain("## Second title\n\n### Its part\n\nMore.");
  expect(bike.body).toContain("\n# Bike\n\nA bike.\n\n");
  expect(k.t.read("wiki/life/lonely.md")).toContain("Nothing links from here.\n\n[[people/mara-lind]]\n");
});

test("[VU13] a type that puts the note in another folder is a move that waits for a yes, and a field a declared note shape needs is filled", () => {
  const rules = k.t.read(".imprnt/rules.md");
  k.put(".imprnt/rules.md", `${rules}\n## Note shapes\n\n- A note tagged receipt needs an amount.\n`);
  k.put("wiki/life/receipt.md", note({ type: "note", summary: "A receipt.", tags: ["receipt"] }, "Receipt", `Paid 40 EUR. ${MARA}`));
  k.put("wiki/life/sam.md", note({ summary: "Sam.", tags: ["people"] }, "Sam Ross", `Friend of ${MARA}.`));
  const s = k.start();
  expect(k.cand(s, "note:life/receipt").about!.join(" ")).toContain("amount");
  const s2 = k.judge(s, [
    { candidate: "note:life/receipt", fields: { amount: "40 EUR" } },
    { candidate: "note:life/sam", fields: { type: "person", role: "friend" } },
  ]);
  expect(s2.fixed.map((f) => f.key)).toContain("fields:life/receipt:amount");
  const move = k.proposal(s2, "move");
  expect(move.preview.map((p) => p.path).sort()).toEqual(["wiki/life/sam.md", "wiki/people/sam-ross.md"]);
  k.done(k.end(k.answer(s2, [{ proposal: move.id, answer: "yes" }])));
  expect(k.t.field("wiki/life/receipt.md", "amount")).toEqual(["40 EUR"]);
  expect(k.t.has("wiki/people/sam-ross.md")).toBe(true);
  expect(k.t.has("wiki/life/sam.md")).toBe(false);
});

test("[VU35][VU26] a small fix the person undid is not made again while the text it rests on is unchanged; a change to that text lets the next run make it", () => {
  k.put("wiki/life/boiler.md", NO_SUMMARY);
  const first = k.done(k.end(k.judge(k.start(), [{ candidate: "note:life/boiler", fields: { summary: "The boiler." } }])));
  undo(k.t.vault, first.changes.find((c) => c.key === "fields:life/boiler:summary")!.commit!);
  const again = k.judge(k.start(later(10)), [{ candidate: "note:life/boiler", fields: { summary: "Another summary." } }], 11);
  expect(again.fixed).toEqual([]);
  expect(again.answeredBefore).toEqual(["Boiler: summary written"]);
  k.done(k.end(again, 12));
  expect(parseNote(k.t.read("wiki/life/boiler.md")).fields.summary).toBeUndefined();
  k.put("wiki/life/boiler.md", NO_SUMMARY.replace("each May", "each June"));
  const third = k.judge(k.start(later(20)), [{ candidate: "note:life/boiler", fields: { summary: "The boiler." } }], 21);
  expect(third.fixed.map((f) => f.key)).toEqual(["fields:life/boiler:summary"]);
});

test("[VU13][VU22][RL26] a repair that changes a value a field holds, a status, a field the type has renamed, or a field removed is a proposal that waits for a yes; a rename onto a field the note has is refused", () => {
  k.put("wiki/people/sam-miller.md", note({ type: "person", role: "dentist", aliases: [MARA], tags: [] }, "Sam Miller", `Treats ${MARA}.`));
  k.put("wiki/things/meds.md", note({ type: "thing", kind: "med", owner: MARA, status: "75 mg", tags: [] }, "Meds", "- Dose: 75 mg"));
  k.put("wiki/life/van.md", note({ type: "note", summary: "The van.", tags: [], colour: "blue" }, "Van", `The van of ${MARA}.`));
  k.put("wiki/life/letter.md", plain("Letter", `From ${MARA}.`, { tags: [], sources: "Call", source: "Letter" }));
  const s = k.judge(k.start(), [
    { candidate: "note:people/sam-miller", fields: { role: "neighbour", tags: ["people"] } },
    { candidate: "note:things/meds", status: "50 mg", fields: { tags: ["health"] } },
    { candidate: "note:life/van", fields: { tags: ["car"], colour: null } },
    { candidate: "note:life/letter", rename: { sources: "source" } },
  ]);
  expect(s.fixed).toEqual([]);
  expect(s.refused.map((r) => r.why[0])).toEqual(["sources is not a field this note's type or shape has, or a field it has already"]);
  expect(s.proposals.map((p) => p.what).sort()).toEqual(["Meds: tags, status written", "Sam Miller: role, tags written", "Van: tags, colour written"]);
  expect(k.t.field("wiki/people/sam-miller.md", "role")).toEqual(["dentist"]);
  k.done(k.end(k.answer(s, s.proposals.map((p) => ({ proposal: p.id, answer: "yes" as const })))));
  expect(k.t.field("wiki/people/sam-miller.md", "role")).toEqual(["neighbour"]);
  expect(k.t.field("wiki/things/meds.md", "status")).toEqual(["50 mg"]);
  expect(parseNote(k.t.read("wiki/life/van.md")).fields.colour).toBeUndefined();
});

test("[VU14] a note written with CRLF line endings gets its link and keeps every other byte", () => {
  k.put("wiki/people/sam-miller.md", person("Sam Miller"));
  const crlf = `---\r\ntype: "note"\r\nsummary: "The party."\r\ntags: ["home"]\r\n---\r\n\r\n# Party\r\n\r\nSam Miller came. ${MARA}\r\n`;
  k.put("wiki/life/party.md", crlf);
  k.done(k.end(k.judge(k.start(), [{ candidate: "name:life/party|people/sam-miller", means: true }])));
  expect(k.t.read("wiki/life/party.md")).toBe(crlf.replace("Sam Miller came.", "[[people/sam-miller|Sam Miller]] came."));
});

test("[VU14] the first mention is the earliest of any of the note's names", () => {
  k.put("wiki/people/sam-miller.md", person("Sam Miller", "friend", { aliases: ["Sammy"] }));
  k.put("wiki/life/dinner.md", plain("Dinner", `Sammy came first. Later Sam Miller left. ${MARA}`));
  const s = k.start();
  expect(k.cand(s, "name:life/dinner|people/sam-miller").about![0]).toBe("Sammy");
  k.done(k.end(k.judge(s, [{ candidate: "name:life/dinner|people/sam-miller", means: true }])));
  expect(k.t.read("wiki/life/dinner.md")).toContain("[[people/sam-miller|Sammy]] came first. Later Sam Miller left.");
});

test("[VU13] a status field that holds dated history is a question of its own, and making it current waits for a yes", () => {
  k.put("wiki/things/van.md", note({ type: "thing", kind: "asset", owner: MARA, status: "2025-04-01 bought; 2026-02-01 serviced; in use", summary: "The van.", tags: ["car"] }, "Van", "A van."));
  const s = k.start();
  expect(k.cand(s, "note:things/van").about).toEqual(["its status field holds dated history"]);
  const s2 = k.judge(s, [{ candidate: "note:things/van", status: "in use" }]);
  k.done(k.end(k.answer(s2, [{ proposal: k.proposal(s2, "fields").id, answer: "yes" }])));
  const van = parseNote(k.t.read("wiki/things/van.md"));
  expect(van.fields.status).toBe("in use");
  expect(van.body).not.toContain("2025-04-01 bought");
});

test("[VU13][VU01] a repair that cannot be placed, or that names no fix, is refused and its question stays open", () => {
  k.put("wiki/orgs/acme.md", `---\nsummary: "Acme."\ntags: ["home"]\n---\n\n# Acme\n\nSupplier of ${MARA}.\n`);
  const s = k.judge(k.start(), [{ candidate: "note:orgs/acme", fields: { type: "note" } }]);
  expect(s.fixed).toEqual([]);
  expect(s.proposals).toEqual([]);
  expect(s.refused[0]!.why.join(" ")).toContain("area");
  expect(s.candidates.map((c) => c.id)).toContain("note:orgs/acme");
  const s2 = k.judge(s, [{ candidate: "note:orgs/acme" }]);
  expect(s2.refused[0]!.why[0]).toContain("names no choice");
  expect(s2.candidates.map((c) => c.id)).toContain("note:orgs/acme");
  // The area the model names puts it there, as a move that waits for a yes.
  const s3 = k.judge(s2, [{ candidate: "note:orgs/acme", fields: { type: "note" }, place: { "orgs/acme": { area: "work" } } }]);
  expect(k.proposal(s3, "move").preview.map((p) => p.path).sort()).toEqual(["wiki/orgs/acme.md", "wiki/work/acme.md"]);
});

test("[VU13][VU22] a whole frontmatter written for one that parses waits for a yes, a link is added to a note that links one already, and a missing title is listed", () => {
  k.put("wiki/life/van.md", note({ type: "note", tags: [] }, "Van", `The van of ${MARA}.`));
  k.put("wiki/life/car.md", note({ type: "note", tags: [] }, "Car", `The car of ${MARA}.`));
  k.put("wiki/life/untitled.md", `---\ntype: "note"\nsummary: "No title."\ntags: ["home"]\n---\n\nAbout ${MARA}.\n`);
  const s = k.start();
  expect(s.listed.map((l) => l.what)).toContain("life/untitled has no title, and only its own words can give it one.");
  expect(s.candidates.map((c) => c.id)).not.toContain("note:life/untitled");
  const whole = k.judge(s, [{ candidate: "note:life/van", frontmatter: 'type: note\nsummary: "A van."\ntags: [car]' }]);
  expect(whole.refused).toEqual([]);
  expect(whole.fixed.map((f) => f.key)).not.toContain("fields:life/van:frontmatter");
  expect(k.proposal(whole, "fields").what).toBe("Van: frontmatter written");
  const s2 = k.judge(whole, [{ candidate: "note:life/car", fields: { tags: ["car"], summary: "A car." }, link: "people/mara-lind" }], 2);
  expect(s2.refused).toEqual([]);
  expect(s2.fixed.map((f) => f.key)).toContain("fields:life/car:link,summary,tags");
});

test("[VU35][VU26] a field's fix rests on the field's own line: an unrelated paragraph does not bring an undone fix back, a change to the field does", () => {
  k.put("wiki/things/bike.md", note({ type: "thing", kind: "asset", owner: "Mara Lind", status: "in the shed", summary: "The bike.", tags: ["home"] }, "Bike", `A bike of ${MARA}.`));
  const first = k.done(k.end(k.judge(k.start(), [{ candidate: "note:things/bike", fields: { owner: MARA } }])));
  undo(k.t.vault, first.changes.find((c) => c.key === "fields:things/bike:owner")!.commit!);
  k.put("wiki/things/bike.md", k.t.read("wiki/things/bike.md").replace("A bike of", "A blue bike of"));
  const again = k.judge(k.start(later(10)), [{ candidate: "note:things/bike", fields: { owner: MARA } }], 11);
  expect(again.fixed).toEqual([]);
  expect(again.answeredBefore).toEqual(["Bike: owner written"]);
  k.end(again, 12);
  k.put("wiki/things/bike.md", k.t.read("wiki/things/bike.md").replace('owner: "Mara Lind"', 'owner: "mara lind"'));
  const third = k.judge(k.start(later(20)), [{ candidate: "note:things/bike", fields: { owner: MARA } }], 21);
  expect(third.fixed.map((f) => f.key)).toEqual(["fields:things/bike:owner"]);
});

test("[VU14] a note that links the person or company already, by ID or by bare name, is not asked about its plain mentions", () => {
  k.put("wiki/people/sam-miller.md", person("Sam Miller"));
  k.put("wiki/life/dinner.md", plain("Dinner", `Sam Miller came. ${MARA} [[people/sam-miller]]`));
  k.put("wiki/life/lunch.md", plain("Lunch", `Sam Miller left early. ${MARA} [[sam-miller]]`));
  k.put("wiki/life/car.md", plain("Car"));
  k.put("wiki/life/tea.md", plain("Tea", `Sam Miller stayed. Car is parked outside. ${MARA}`));
  const asked = k.start().candidates.filter((c) => c.kind === "plain-name").map((c) => c.id);
  expect(asked).toEqual(["name:life/tea|people/sam-miller"]);
});

test("[VU45] absolute paths under any root are listed while URLs and code stay excluded", () => {
  const paths = ["/etc/hosts", "/usr/local/bin", "/var/log/app.log", "/custom-root/records", "C:\\Records\\letter.pdf", "\\\\machine\\share\\letter.pdf"];
  k.put("wiki/life/paths.md", plain("Paths", `${paths.join("\n")}\n\nhttps://example.invalid/etc/url\n\n\`/etc/inline\`\n\n\`\`\`text\n/etc/fenced\n\`\`\`\n\n${MARA}`));
  const end = k.done(k.end(k.start()));
  expect(end.listed.filter((l) => l.about[0] === "life/paths" && l.about.length === 2).map((l) => l.about[1]).sort()).toEqual(paths.sort());
});

test("[VU14] short names and aliases require model confirmation and match whole words only", () => {
  k.put("wiki/people/bo.md", person("Bo", "friend", { aliases: ["B", "Li", ""] }));
  k.put("wiki/life/visit.md", plain("Visit", `Bo came. Bo left. ${MARA}`));
  k.put("wiki/life/call.md", plain("Call", `Li called. ${MARA}`));
  k.put("wiki/life/letter.md", plain("Letter", `B wrote. ${MARA}`));
  k.put("wiki/life/boundary.md", plain("Boundary", `Boat and Little and Bubble. ${MARA}`));
  const s = k.start();
  for (const id of ["visit", "call", "letter"]) expect(k.cand(s, `name:life/${id}|people/bo`).kind).toBe("plain-name");
  expect(s.candidates.some((c) => c.id === "name:life/boundary|people/bo")).toBe(false);
  const judged = k.judge(s, [{ candidate: "name:life/visit|people/bo", means: true }, { candidate: "name:life/call|people/bo", means: false }]);
  expect(judged.candidates.some((c) => c.id === "name:life/call|people/bo")).toBe(false);
  expect(judged.refused).toEqual([]);
  expect(judged.fixed.map((f) => f.key)).toEqual(["plain:life/visit|people/bo"]);
  k.done(k.end(judged));
  expect(k.t.read("wiki/life/visit.md")).toContain("[[people/bo|Bo]] came. Bo left.");
  for (const id of ["call", "letter", "boundary"]) expect(k.t.read(`wiki/life/${id}.md`)).not.toContain("[[people/bo");
});

for (const table of ["> | Person | Time |\n> | --- | --- |\n> | Bo | 17:30 |", "| Person |\n| --- |\nBo", "> | Person |\n> | --- |\n> Bo"])
test(`[IG14][IG16][VU14] table aliases remain escaped in quoted and single-column rows: ${JSON.stringify(table)}`, () => {
  k.put("wiki/people/bo.md", person("Bo"));
  k.put("wiki/life/schedule.md", plain("Schedule", table));
  const s = k.judge(k.start(), [{ candidate: "name:life/schedule|people/bo", means: true }]);
  expect(s.refused).toEqual([]);
  k.done(k.end(s));
  expect(k.t.read("wiki/life/schedule.md")).toContain(table.replace("Bo", "[[people/bo\\|Bo]]"));
  expect(see(k.t.vault, NOW).findings.filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[VU45] a complete path becomes a link while its backup path stays whole", () => {
  k.put("wiki/life/boiler-history.md", plain("Boiler history"));
  k.put("wiki/life/boiler-history.md.bak", "Backup bytes.");
  const path = `${k.t.vault}/wiki/life/boiler-history.md`;
  const before = plain("Service", `Main note: ${path}\n\nBackup copy: ${path}.bak`);
  k.put("wiki/life/service.md", before);
  const s = k.start();
  const end = k.done(k.end(s));
  expect(k.t.read("wiki/life/service.md")).toBe(plain("Service", `Main note: [[life/boiler-history]]\n\nBackup copy: ${path}.bak`));
  expect(end.listed.some((l) => l.what.includes(`${path}.bak`))).toBe(true);
});

test("[VU21][RL28] a change cannot write fields outside the note's declared shape", () => {
  k.put(".imprnt/rules.md", k.t.read(".imprnt/rules.md") + "\n## Note shapes\n\n- A note tagged receipt needs an amount.\n");
  const text = plain("Receipt", undefined, { tags: ["receipt"], amount: "25 EUR", category: "food" });
  const s = k.start();
  const tree = readRecord(s.run).tree;
  const a = makeSmall(tree, NOW, { key: "shape", what: "write receipt", small: true, writes: [{ path: "wiki/life/receipt.md", text }], reads: [], rests: [] }, see(tree, NOW));
  expect("refused" in a && a.refused.join(" ")).toContain("category");
  k.done(k.end(s));
  expect(k.t.has("wiki/life/receipt.md")).toBe(false);
});

test("[IG04] a change cannot write into a shared folder", () => {
  const settings = JSON.parse(k.t.read(".imprnt/settings.json"));
  k.put(".imprnt/settings.json", JSON.stringify({ ...settings, sharedFolders: ["wiki/household"] }));
  const s = k.start();
  const tree = readRecord(s.run).tree;
  const a = makeSmall(tree, NOW, { key: "shared", what: "write shared note", small: true, writes: [{ path: "wiki/household/boiler.md", text: plain("Boiler") }], reads: [], rests: [] }, see(tree, NOW));
  expect("refused" in a && a.refused).toContain("boiler.md is in a shared folder, which only the shared zone writes");
  k.done(k.end(s));
  expect(k.t.has("wiki/household/boiler.md")).toBe(false);
});

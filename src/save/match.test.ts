import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { see } from "../check/findings.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { search } from "../search/search.ts";
import { MARA, note, NOW, plain, refused, saved, testVault, type TestVault } from "./test-vault.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const person = (title: string, extra: Record<string, string | string[]> = {}, body = `Knows ${MARA}.`) =>
  note({ type: "person", summary: `${title}.`, tags: ["people"], role: "friend", ...extra }, title, body);
const org = (title: string) => note({ type: "org", summary: "A clinic.", tags: ["health"], kind: "vendor" }, title, MARA);

test("[IG09] a new note that a note covers by its title, file name or other names is refused, naming the note and what matched", () => {
  saved(t.saveAs({ notes: [{ text: person("Dr Rossi", { aliases: ["Vera Rossi"] }) }] }));
  saved(t.saveAs({ notes: [t.upd("people/dr-rossi", person("Vera Rossi (dentist)", { aliases: ["Vera Rossi"] }))] }));
  const byTitle = refused(t.saveAs({ notes: [{ text: org("Vera Rossi (dentist)") }] }));
  expect(byTitle.reasons.map((r) => [r.code, r.rule])).toEqual([["COVERED", "IG12"]]);
  expect(byTitle.reasons[0]!.words).toContain("people/dr-rossi");
  expect(byTitle.reasons[0]!.words).toContain("found by title");
  expect(refused(t.saveAs({ notes: [{ text: org("Dr Rossi") }] })).reasons[0]!.words).toContain("found by file name");
  expect(refused(t.saveAs({ notes: [{ text: person("Vera Rossi") }] })).reasons[0]!.words).toContain("found by other name");
  expect(t.has("wiki/people/vera-rossi.md")).toBe(false);
});

test("[IG09] two new notes of one save are compared with each other too", () => {
  const r = refused(t.saveAs({ notes: [{ text: person("Mila Novak") }, { text: org("Мила Новак") }] }));
  expect(r.reasons.map((x) => [x.code, x.note])).toEqual([["COVERED", "orgs/мила-новак"]]);
  expect(r.reasons[0]!.words).toContain("people/mila-novak");
});

test("[IG10] names match without case or accents, across alphabets, and a one-word name only as a word of one note's own name", () => {
  saved(t.saveAs({ notes: [{ text: person("Mila Novak") }] }));
  expect(refused(t.saveAs({ notes: [{ text: person("Мила Новак") }] })).reasons[0]!.words).toContain("people/mila-novak");
  expect(refused(t.saveAs({ notes: [{ text: person("Μίλα Νόβακ") }] })).reasons[0]!.words).toContain("people/mila-novak");
  expect(refused(t.saveAs({ notes: [{ text: org("MÍLA NOVÁK") }] })).reasons[0]!.words).toContain("people/mila-novak");
  // A letter with a stroke, or two joined, folds as search folds it: Soren Lukasz is Søren Łukasz.
  saved(t.saveAs({ notes: [{ text: person("Søren Łukasz") }] }));
  expect(refused(t.saveAs({ notes: [{ text: person("Soren Lukasz") }] })).reasons[0]!.words).toContain("Søren Łukasz");
  saved(t.saveAs({ notes: [{ text: person("Dr Weber (dentist)") }] }));
  // "Weber" is a word of that note's own name; "Dentist" only of the words in brackets, so it finds nothing.
  expect(refused(t.saveAs({ notes: [{ text: person("Weber") }] })).reasons[0]!.words).toContain("people/dr-weber-dentist");
  saved(t.saveAs({ notes: [{ text: org("Dentist") }] }));
  saved(t.saveAs({ notes: [{ text: person("Sam Miller") }] }));
  expect(refused(t.saveAs({ notes: [{ text: person("Sam") }] })).reasons[0]!.words).toContain("people/sam-miller");
  saved(t.saveAs({ notes: [{ text: person("Sam Rossi") }] }));
  // Now two notes have it, so the model must choose.
  expect(refused(t.saveAs({ notes: [{ text: person("Sam") }] })).reasons.map((r) => r.covering).sort())
    .toEqual(["people/sam-miller", "people/sam-rossi"]);
});

test.each(["orgs/berliner-sparkasse", "things/sparkasse-card"])("[IG10] an ambiguous Sparkasse save writes nothing, then the model can update %s", (chosen) => {
  const bank = note({ type: "org", summary: "A bank.", tags: ["finances"], kind: "bank", aliases: ["Sparkasse"] }, "Berliner Sparkasse", MARA);
  const card = note({ type: "thing", summary: "A card.", tags: ["finances"], kind: "card", owner: MARA, status: "active" }, "Sparkasse Card", MARA);
  saved(t.saveAs({ notes: [{ text: bank }, { text: card }] }));
  const head = t.head();
  const r = refused(t.saveAs({ notes: [{ text: org("Sparkasse") }], source: { text: "A bank letter.", what: "letter" } }));
  expect(r.reasons.map((x) => x.code)).toEqual(["COVERED", "COVERED"]);
  expect(r.reasons.map((x) => x.covering).sort()).toEqual(["orgs/berliner-sparkasse", "things/sparkasse-card"]);
  expect(r.reasons.map((x) => x.words).join("\n")).toContain("Berliner Sparkasse (orgs/berliner-sparkasse)");
  expect(r.reasons.map((x) => x.words).join("\n")).toContain("Sparkasse Card (things/sparkasse-card)");
  expect(t.head()).toBe(head);
  expect(t.status()).toBe("");
  expect(t.has("wiki/orgs/sparkasse.md")).toBe(false);
  expect(t.read("wiki/orgs/berliner-sparkasse.md")).toBe(bank);
  expect(t.read("wiki/things/sparkasse-card.md")).toBe(card);
  const text = t.read(`wiki/${chosen}.md`) + "\nA bank letter arrived.\n";
  saved(t.saveAs({ notes: [t.upd(chosen, text)] }));
  expect(t.read(`wiki/${chosen}.md`)).toBe(text);
  expect(t.has("wiki/orgs/sparkasse.md")).toBe(false);
  saved(t.saveAs({ notes: [{ text: org("Sparkasse Savings") }] }));
  expect(t.read("wiki/orgs/sparkasse-savings.md")).toContain("# Sparkasse Savings");
});

test("[IG12][IG47] a namesake called a different one gets a title that tells it apart, the old note its own words, and both the shared name", () => {
  expect(CORE_RULES).toContain("When save says a note already covers a new one, update that note. If it is a different one with the same name, such as two people called Sam Miller, say so to save and give each a title that tells them apart");
  saved(t.saveAs({ notes: [{ text: person("Sam Miller", { role: "neighbour" }) }] }));
  const second = person("Sam Miller (dentist)", { role: "dentist" });
  expect(refused(t.saveAs({ notes: [{ text: second }] })).reasons.map((r) => [r.code, r.rule])).toEqual([["COVERED", "IG12"]]);
  // Different, but the old note still has no words of its own.
  const apart = refused(t.saveAs({ notes: [{ text: second, different: ["people/sam-miller"] }] }));
  expect(apart.reasons.map((r) => [r.code, r.note])).toEqual([["APART", "people/sam-miller"]]);
  const both = [{ text: second, different: ["people/sam-miller"] }, t.upd("people/sam-miller", person("Sam Miller (neighbour)", { role: "neighbour" }))];
  const a = saved(t.saveAs({ notes: both }));
  expect(a.notes.map((n) => n.path)).toEqual(["wiki/people/sam-miller-dentist.md", "wiki/people/sam-miller.md"]);
  expect(t.read("wiki/people/sam-miller.md")).toContain("# Sam Miller (neighbour)");
  expect(t.field("wiki/people/sam-miller.md", "aliases")).toEqual(["Sam Miller"]);
  expect(t.field("wiki/people/sam-miller-dentist.md", "aliases")).toEqual(["Sam Miller"]);
  expect(see(t.vault, NOW).findings.filter((f) => f.kind === "duplicate")).toEqual([]);
  expect(search(t.vault, "Sam Miller").hits.map((h) => h.id).sort()).toEqual(["people/sam-miller", "people/sam-miller-dentist"]);
  // Sent again, it writes nothing (IG06).
  const again = saved(t.saveAs({ notes: [both[0]!] }));
  expect([again.commit, again.notes[0]!.change]).toEqual([null, "unchanged"]);
  // A third one with no words of its own is refused, even as a different one.
  const bare = refused(t.saveAs({ notes: [{ text: person("Sam Miller", { aliases: ["Sam Miller"] }), different: ["people/sam-miller", "people/sam-miller-dentist"] }] }));
  expect(bare.reasons.map((r) => r.code)).toContain("APART");
});

test("[IG47] a new note is never saved with the title of another note, even as a different one", () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler", `Of ${MARA}.`), area: "life" }] }));
  const r = refused(t.saveAs({ notes: [{ text: plain("BOILER", `The office one, near ${MARA}.`), area: "work", different: ["life/boiler"] }] }));
  expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["COVERED", "IG47"]]);
  expect(r.reasons[0]!.words).toContain("life/boiler");
});

test("[IG15] a renamed person keeps the file name, and the old name moves to the other names", () => {
  saved(t.saveAs({ notes: [{ text: person("Lena Park", { aliases: ['Lena "the boss", Park'] }) }] }));
  const a = saved(t.saveAs({ notes: [t.upd("people/lena-park", person("Lena Stone", { aliases: ['Lena "the boss", Park'] }))] }));
  expect(a.notes[0]!.path).toBe("wiki/people/lena-park.md");
  expect(t.read("wiki/people/lena-park.md")).toContain("# Lena Stone");
  expect(t.field("wiki/people/lena-park.md", "aliases")).toEqual(['Lena "the boss", Park', "Lena Park"]);
  expect(t.has("wiki/people/lena-stone.md")).toBe(false);
});

test("[IG47] a different one saved beside a note that tells itself apart already: the note that was there gets the shared name too, in the same save", () => {
  // Written by hand: its file name is the shared name, its title already tells it apart.
  writeFileSync(join(t.vault, "wiki", "people", "sam-miller.md"), person("Sam Miller (neighbour)", { role: "neighbour" }));
  saved(t.saveAs({ notes: [{ text: plain("Street", `Neighbours of ${MARA}, see [[people/sam-miller]].`), area: "life" }] }));
  expect(t.field("wiki/people/sam-miller.md", "aliases")).toEqual([]);
  const before = t.commits();
  saved(t.saveAs({ notes: [{ text: person("Sam Miller (dentist)", { role: "dentist" }), different: ["people/sam-miller"] }] }));
  expect(t.field("wiki/people/sam-miller.md", "aliases")).toEqual(["Sam Miller"]);
  expect(t.field("wiki/people/sam-miller-dentist.md", "aliases")).toEqual(["Sam Miller"]);
  expect(t.commits()).toBe(before + 1);
});

test("[IG09] an exact one-word file name finds the Boiler after its title changed", () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler"), area: "life" }] }));
  writeFileSync(join(t.vault, "wiki/life/boiler.md"), plain("Heating system"));
  const a = refused(t.saveAs({ notes: [{ text: plain("Boiler"), area: "finances" }] }));
  expect(a.reasons[0]!.words).toContain("found by file name");
  expect(a.reasons[0]!.words).toContain("life/boiler");
  expect(t.has("wiki/finances/boiler.md")).toBe(false);
});

test("[X41][IG10] a reserved one-word title still matches a word in a person's full name", () => {
  saved(t.saveAs({ notes: [{ text: person("Con Adler") }] }));
  const r = refused(t.saveAs({ notes: [{ text: person("CON") }] }));
  expect(r.reasons[0]!.words).toContain("people/con-adler");
  expect(t.has("wiki/people/file-con.md")).toBe(false);
});

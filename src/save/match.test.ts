import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { see } from "../check/findings.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import type { SaveAnswer } from "./save.ts";
import { MARA, note, NOW, plain, saved, testVault, type TestVault } from "./test-vault.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const person = (title: string, extra: Record<string, string | string[]> = {}, body = `Knows ${MARA}.`) =>
  note({ type: "person", summary: `${title}.`, tags: ["people"], role: "friend", ...extra }, title, body);
const org = (title: string) => note({ type: "org", summary: "A clinic.", tags: ["health"], kind: "vendor" }, title, MARA);

/** The notes a saved answer lists as similar, each by what matched. */
const similar = (a: SaveAnswer) => (saved(a).similar ?? []).map((x) => [x.note, x.other, x.by]);

test("[IG09] a new note whose title, file name or other names another note carries saves, and the answer lists that note and what matched", () => {
  expect(CORE_RULES).toContain("A saved answer lists in similar the notes whose name a new note matched.");
  saved(t.saveAs({ notes: [{ text: person("Dr Rossi", { aliases: ["Vera Rossi"] }) }] }));
  saved(t.saveAs({ notes: [t.upd("people/dr-rossi", person("Vera Rossi (dentist)", { aliases: ["Vera Rossi"] }))] }));
  expect(similar(t.saveAs({ notes: [{ text: org("Vera Rossi (dentist)") }] }))).toEqual([["orgs/vera-rossi-dentist", "people/dr-rossi", "title"]]);
  expect(similar(t.saveAs({ notes: [{ text: org("Dr Rossi") }] }))).toContainEqual(["orgs/dr-rossi", "people/dr-rossi", "file name"]);
  expect(similar(t.saveAs({ notes: [{ text: person("Vera Rossi") }] }))).toContainEqual(["people/vera-rossi", "people/dr-rossi", "other name"]);
  expect(t.has("wiki/people/vera-rossi.md")).toBe(true);
});

test("[IG09] two new notes of one save are compared with each other too", () => {
  expect(similar(t.saveAs({ notes: [{ text: person("Mila Novak") }, { text: org("Мила Новак") }] }))).toEqual([["orgs/мила-новак", "people/mila-novak", "title"]]);
});

test("[IG10] names match without case or accents, across alphabets, and a one-word name only as a word of one note's own name", () => {
  saved(t.saveAs({ notes: [{ text: person("Mila Novak") }] }));
  const others = (text: string) => similar(t.saveAs({ notes: [{ text }] })).map((x) => x[1]);
  expect(others(person("Мила Новак"))).toContain("people/mila-novak");
  expect(others(person("Μίλα Νόβακ"))).toContain("people/mila-novak");
  expect(others(org("MÍLA NOVÁK"))).toContain("people/mila-novak");
  // A letter with a stroke, or two joined, folds as search folds it: Soren Lukasz is Søren Łukasz.
  saved(t.saveAs({ notes: [{ text: person("Søren Łukasz") }] }));
  expect(others(person("Soren Lukasz"))).toContain("people/søren-łukasz");
  saved(t.saveAs({ notes: [{ text: person("Dr Weber (dentist)") }] }));
  // "Weber" is a word of that note's own name; "Dentist" only of the words in brackets, so it finds nothing.
  expect(others(person("Weber"))).toContain("people/dr-weber-dentist");
  expect(others(org("Dentist"))).not.toContain("people/dr-weber-dentist");
  saved(t.saveAs({ notes: [{ text: person("Sam Miller") }] }));
  saved(t.saveAs({ notes: [{ text: person("Sam Rossi") }] }));
  expect(others(person("Sam")).sort()).toEqual(["people/sam-miller", "people/sam-rossi"]);
});

test("[IG09][VC24] a new note with another note's title saves: whether it is a duplicate is the model's call, and Vault Check reports the same title", () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler", `Of ${MARA}.`), area: "life" }] }));
  expect(similar(t.saveAs({ notes: [{ text: plain("BOILER", `The office one, near ${MARA}.`), area: "work" }] }))).toEqual([["work/boiler", "life/boiler", "title"]]);
  expect(see(t.vault, NOW).findings.filter((f) => f.kind === "duplicate").map((f) => f.about)).toEqual([["life/boiler", "work/boiler"]]);
});

test("[IG15] a renamed person keeps the file name, and the old name moves to the other names", () => {
  saved(t.saveAs({ notes: [{ text: person("Lena Park", { aliases: ['Lena "the boss", Park'] }) }] }));
  const a = saved(t.saveAs({ notes: [t.upd("people/lena-park", person("Lena Stone", { aliases: ['Lena "the boss", Park'] }))] }));
  expect(a.notes[0]!.path).toBe("wiki/people/lena-park.md");
  expect(t.read("wiki/people/lena-park.md")).toContain("# Lena Stone");
  expect(t.field("wiki/people/lena-park.md", "aliases")).toEqual(['Lena "the boss", Park', "Lena Park"]);
  expect(t.has("wiki/people/lena-stone.md")).toBe(false);
});

test("[IG09] an exact one-word file name finds the Boiler after its title changed", () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler"), area: "life" }] }));
  writeFileSync(join(t.vault, "wiki/life/boiler.md"), plain("Heating system"));
  expect(similar(t.saveAs({ notes: [{ text: plain("Boiler"), area: "finances" }] }))).toEqual([["finances/boiler", "life/boiler", "file name"]]);
});

test("[X41][IG10] a reserved one-word title still matches a word in a person's full name", () => {
  saved(t.saveAs({ notes: [{ text: person("Con Adler") }] }));
  expect(similar(t.saveAs({ notes: [{ text: person("CON") }] })).map((x) => x[1])).toEqual(["people/con-adler"]);
});

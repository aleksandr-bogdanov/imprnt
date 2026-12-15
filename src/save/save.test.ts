import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { see } from "../check/findings.ts";
import { readTagList, TAGS_FILE } from "../check/tags.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { RULES_FILE } from "../rules/change.ts";
import { search } from "../search/search.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { MARA, note, NOW, plain, refused, saved, testVault, type TestVault } from "./test-vault.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const codes = (a: ReturnType<TestVault["saveAs"]>) => refused(a).reasons.map((r) => r.code);

test("[IG02][IG40] one call writes a note that the next search finds, as one commit in the model's words, and no log file", () => {
  const before = t.commits();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler", `The boiler of ${MARA} is serviced by Rossi Heating.`), area: "life" }], message: "Saved the boiler" }));
  expect(a.notes).toEqual([{ id: "life/boiler", path: "wiki/life/boiler.md", change: "new" }]);
  expect(t.commits()).toBe(before + 1);
  expect(gitOut(t.vault, "log", "-1", "--format=%B").trim()).toBe("Saved the boiler");
  expect(a.commit).toBe(t.head());
  expect(search(t.vault, "Rossi Heating").hits.map((h) => h.id)).toEqual(["life/boiler"]);
  expect(t.status()).toBe("");
  const all = gitOut(t.vault, "ls-files").split("\n");
  expect(all.filter((p) => /(^|\/)log\.md$/i.test(p))).toEqual([]);
});

test("[IG39] every save is a commit, and Undo reverts its notes, its change and its raw record together", () => {
  saved(t.saveAs({ notes: [{ text: plain("Car", `The car of ${MARA}.`), area: "life" }] }));
  const a = saved(t.saveAs({
    notes: [
      t.upd("life/car", plain("Car", `The car of ${MARA}. Service booked for March.`)),
      { text: plain("Garage visit", `The car of ${MARA} went to the garage. See [[life/car]].`), area: "life" },
    ],
    source: { what: "pasted text", text: "The car goes to the garage in March." },
  }));
  expect(a.kept.length).toBe(1);
  expect(t.has(a.kept[0]!)).toBe(true);
  undo(t.vault, a.commit!);
  expect(t.has("wiki/life/garage-visit.md")).toBe(false);
  expect(t.has(a.kept[0]!)).toBe(false);
  expect(t.read("wiki/life/car.md")).toBe(plain("Car", `The car of ${MARA}.`));
});

test("[IG03] several notes and their source are saved in one commit, or none of them", () => {
  const person = note({ type: "person", summary: "The plumber.", tags: ["home"], role: "plumber" }, "Sam Miller", `Fixes the pipes of ${MARA}.`);
  const job = plain("Kitchen pipe", "Fixed by [[people/sam-miller]].");
  const before = t.commits();
  const bad = t.saveAs({ notes: [{ text: person }, { text: plain("No tags", "Links [[people/sam-miller]].", { tags: [] }), area: "life" }, { text: job, area: "life" }], source: { what: "pasted text", text: "Sam fixed the kitchen pipe." } });
  expect(codes(bad)).toContain("NO_TAGS_OR_TITLE");
  expect(t.commits()).toBe(before);
  expect(t.has("wiki/people/sam-miller.md")).toBe(false);
  expect(readdirSync(t.vault)).not.toContain("raw");
  const a = saved(t.saveAs({ notes: [{ text: person }, { text: job, area: "life" }], source: { what: "pasted text", text: "Sam fixed the kitchen pipe." } }));
  expect(t.commits()).toBe(before + 1);
  expect(gitOut(t.vault, "show", "--name-only", "--format=", a.commit!).trim().split("\n").sort()).toEqual([a.kept[0]!, "wiki/life/kitchen-pipe.md", "wiki/people/sam-miller.md"].sort());
});

test("[IG02][IG03] a note that cannot be placed, such as one titled with no letter, refuses the whole save and is never left out", () => {
  const before = t.commits();
  const r = refused(t.saveAs({ notes: [{ text: plain("Fine", `For ${MARA}.`), area: "life" }, { text: plain("!!!", `For ${MARA}.`), area: "life" }] }));
  expect(r.reasons.map((x) => [x.code, x.note])).toEqual([["NO_TAGS_OR_TITLE", "note 2"]]);
  expect(t.commits()).toBe(before);
  expect(t.has("wiki/life/fine.md")).toBe(false);
});

test("[IG04] a note without tags, type, summary, title or its type's fields is refused with the reason, and nothing is written", () => {
  const before = t.commits();
  expect(codes(t.saveAs({ notes: [{ text: plain("Untagged", `For ${MARA}.`, { tags: [] }), area: "life" }] }))).toEqual(["NO_TAGS_OR_TITLE"]);
  expect(codes(t.saveAs({ notes: [{ text: note({ type: "recipe", summary: "S.", tags: ["x"] }, "Soup", MARA), area: "life" }] }))).toEqual(["BAD_TYPE"]);
  expect(codes(t.saveAs({ notes: [{ text: note({ summary: "S.", tags: ["x"] }, "Soup", MARA), area: "life" }] }))).toEqual(["BAD_TYPE"]);
  expect(codes(t.saveAs({ notes: [{ text: note({ type: "constructor", summary: "S.", tags: ["x"] }, "Soup", MARA), area: "life" }] }))).toEqual(["BAD_TYPE"]);
  expect(codes(t.saveAs({ notes: [{ text: note({ type: "note", tags: ["x"] }, "Soup", MARA), area: "life" }] }))).toEqual(["BAD_SUMMARY"]);
  expect(codes(t.saveAs({ notes: [{ text: note({ type: "note", summary: "Two\nlines", tags: ["x"] }, "Soup", MARA), area: "life" }] }))).toEqual(["BAD_SUMMARY"]);
  expect(codes(t.saveAs({ notes: [{ text: `---\ntype: note\nsummary: S.\ntags: [x]\n---\n\nNo heading, ${MARA}.\n`, area: "life" }] }))).toEqual(["NO_TAGS_OR_TITLE"]);
  const thing = refused(t.saveAs({ notes: [{ text: note({ type: "thing", summary: "A car.", tags: ["car"], kind: "asset" }, "Car", MARA) }] }));
  expect(thing.reasons.map((r) => [r.code, r.rule])).toEqual([["MISSING_FIELDS", "IG04"]]);
  expect(thing.reasons[0]!.words).toContain("owner, status");
  expect(t.commits()).toBe(before);
  // The model saves it again with tags in the same turn, and it goes through.
  saved(t.saveAs({ notes: [{ text: plain("Untagged", `For ${MARA}.`), area: "life" }] }));
});

test("[IG48] a note that does not parse, has a field its type lacks, a plain name for a note, a long summary or a long name is refused, never cut", () => {
  const before = t.commits();
  const broken = refused(t.saveAs({ notes: [{ text: `---\ntype: note\nsummary: [unclosed\ntags: [x]\n---\n\n# Bad\n\n${MARA}\n`, area: "life" }] }));
  expect(broken.reasons.map((r) => r.code)).toEqual(["UNPARSED"]);
  const kind = refused(t.saveAs({ notes: [{ text: plain("Coffee", `Liked by ${MARA}.`, { kind: "preference" }), area: "life" }] }));
  expect(kind.reasons.map((r) => r.code)).toEqual(["UNKNOWN_FIELD"]);
  expect(kind.reasons[0]!.words).toContain("kind");
  const owner = note({ type: "thing", summary: "A car.", tags: ["car"], kind: "asset", owner: "Mara Lind", status: "insured" }, "Car", MARA);
  expect(codes(t.saveAs({ notes: [{ text: owner }] }))).toEqual(["NOT_A_LINK"]);
  const ev = (date: string) => note({ type: "event", summary: "A visit.", tags: ["home"], date, participants: [MARA] }, "Visit", "Done.");
  expect(codes(t.saveAs({ notes: [{ text: ev("next Friday") }] }))).toEqual(["MISSING_FIELDS"]);
  expect(codes(t.saveAs({ notes: [{ text: ev("2026-02-30") }] }))).toEqual(["MISSING_FIELDS"]);
  expect(t.commits()).toBe(before);
  expect(readdirSync(join(t.vault, "wiki"))).toEqual(["people"]);
  // A field that names notes may hold several links in one value.
  const two = note({ type: "event", summary: "A visit.", tags: ["home"], date: "2026-03-04", participants: `${MARA} and [[people/mara-lind]]` }, "Visit", "Done.");
  saved(t.saveAs({ notes: [{ text: two }] }));
});

test("[IG04] a note in a shared folder, its own repository, is refused before anything is written", () => {
  mkdirSync(join(t.vault, "wiki", "household"), { recursive: true });
  gitOut(join(t.vault, "wiki", "household"), "init", "-q");
  writeFileSync(join(t.vault, ".imprnt/settings.json"), JSON.stringify({ ...JSON.parse(t.read(".imprnt/settings.json")), sharedFolders: ["wiki/household"], areaFolders: ["household", "life"] }));
  const before = t.commits();
  expect(codes(t.saveAs({ notes: [{ text: plain("Shared", `Of ${MARA}.`), area: "household" }] }))).toContain("SHARED_FOLDER");
  expect(t.has("wiki/household/shared.md")).toBe(false);
  expect(t.commits()).toBe(before + 1);
  expect(gitOut(t.vault, "log", "-1", "--format=%s").trim()).toBe("Written outside the Save tool");
});

test("[IG48] an event's file is named from its date, and a title that starts with the date keeps it once", () => {
  const ev = (title: string) => note({ type: "event", summary: "The boiler was serviced.", tags: ["boiler"], date: "2026-03-04", participants: [MARA] }, title, "Done.");
  expect(saved(t.saveAs({ notes: [{ text: ev("2026-03-04 Boiler service") }] })).notes[0]!.path).toBe("wiki/events/2026-03-04-boiler-service.md");
  expect(saved(t.saveAs({ notes: [{ text: ev("Chimney sweep") }] })).notes[0]!.path).toBe("wiki/events/2026-03-04-chimney-sweep.md");
});

test("[IG48] a note that breaks a note shape the Vault Rules declare is refused, naming the shape", () => {
  writeFileSync(join(t.vault, RULES_FILE), `${t.read(RULES_FILE)}\n## Note shapes\n\n- A note tagged transaction needs an amount.\n`);
  const tx = (extra: Record<string, string>) => plain("Rent payment", `Paid by ${MARA}.`, { tags: ["transaction"], ...extra });
  const r = refused(t.saveAs({ notes: [{ text: tx({}), area: "finances" }] }));
  expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["SHAPE", "RL28"]]);
  expect(r.reasons[0]!.words).toContain("A note tagged transaction needs an amount");
  // The field the shape asks for is one the note may carry.
  saved(t.saveAs({ notes: [{ text: tx({ amount: "950 EUR" }), area: "finances" }] }));
});

test("[IG05] a save that would leave a new problem is refused with the list; with the missing note in the same save it passes", () => {
  const job = plain("Kitchen pipe", "Fixed by [[people/sam-miller]] and [[orgs/rossi-heating]].");
  const r = refused(t.saveAs({ notes: [{ text: job, area: "life" }] }));
  expect(r.reasons.map((x) => [x.code, x.words])).toEqual([
    ["BROKEN_LINK", expect.stringContaining("orgs/rossi-heating")],
    ["BROKEN_LINK", expect.stringContaining("people/sam-miller")],
  ]);
  const person = note({ type: "person", summary: "The plumber.", tags: ["home"], role: "plumber" }, "Sam Miller", `Works for ${MARA}.`);
  const org = note({ type: "org", summary: "A heating firm.", tags: ["home"], kind: "vendor" }, "Rossi Heating", "Employs [[people/sam-miller]].");
  const a = saved(t.saveAs({ notes: [{ text: job, area: "life" }, { text: person }, { text: org }] }));
  expect(a.notes.map((n) => n.change)).toEqual(["new", "new", "new"]);
});

test("[IG48] a note that still carries a review_by date saves and is reported nowhere", () => {
  saved(t.saveAs({ notes: [{ text: plain("Passport", `Of ${MARA}.`, { review_by: "2026-01-01" }), area: "life" }] }));
  const a = saved(t.saveAs({ notes: [t.upd("life/passport", plain("Passport", `The passport of ${MARA}.`, { review_by: "2026-01-01" }))] }));
  expect(a.around.broken).toEqual([]);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[IG05] a reminder never refuses a save: a tag that looks like another", () => {
  saved(t.saveAs({ notes: [{ text: plain("Passport", `Of ${MARA}.`, { tags: ["finance"] }), area: "life" }] }));
  saved(t.saveAs({ notes: [{ text: plain("Budget", `Of ${MARA}.`, { tags: ["finances"] }), area: "finances" }] }));
  expect(t.has("wiki/life/passport.md") && t.has("wiki/finances/budget.md")).toBe(true);
});

test("[IG06] saving a note unchanged writes nothing and makes no commit", () => {
  const text = plain("Boiler", `Of ${MARA}.`);
  saved(t.saveAs({ notes: [{ text, area: "life" }] }));
  const before = t.commits();
  const again = saved(t.saveAs({ notes: [{ text, area: "life" }] }));
  const update = saved(t.saveAs({ notes: [t.upd("life/boiler", text)] }));
  expect([again.commit, update.commit]).toEqual([null, null]);
  expect([again.notes[0]!.change, update.notes[0]!.change]).toEqual(["unchanged", "unchanged"]);
  expect(t.commits()).toBe(before);
});

test("[IG06] an update with the text the note holds writes nothing: its frontmatter keeps its own quoting and comments", () => {
  const text = `---\ntype: note\ntags: [home]\nsummary: The boiler, a note. # checked\n---\n\n# Boiler\n\nOf ${MARA}.\n`;
  saved(t.saveAs({ notes: [{ text, area: "life" }] }));
  const before = t.commits();
  const update = saved(t.saveAs({ notes: [t.upd("life/boiler", text)] }));
  expect([update.commit, update.notes[0]!.change]).toEqual([null, "unchanged"]);
  expect(t.read("wiki/life/boiler.md")).toBe(text);
  expect(t.commits()).toBe(before);
});

test("[IG07] a new note under a name a note with other content has is refused, naming both, and nothing is overwritten", () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler", `Of ${MARA}.`), area: "life" }] }));
  const other = plain("Boiler", `Bought by ${MARA} in 2020.`);
  const r = refused(t.saveAs({ notes: [{ text: other, area: "life" }] }));
  expect(r.reasons.map((x) => x.code)).toContain("NAME_TAKEN");
  const taken = r.reasons.find((x) => x.code === "NAME_TAKEN")!;
  expect(taken.words).toContain("life/boiler");
  expect(taken.words).toContain("Boiler");
  expect(t.read("wiki/life/boiler.md")).toBe(plain("Boiler", `Of ${MARA}.`));
});

/** Whether this machine's temp disk puts two names that differ only in case on one file, as macOS does. */
const ignoresCase = (() => {
  const dir = mkdtempSync(join(tmpdir(), "imprnt-case-"));
  writeFileSync(join(dir, "A"), "");
  const same = existsSync(join(dir, "a"));
  rmSync(dir, { recursive: true, force: true });
  return same;
})();

test.skipIf(!ignoresCase)("[IG07] a new note whose path a note already holds under another case, on a disk that ignores case, is refused, naming both, and nothing is written", () => {
  mkdirSync(join(t.vault, "wiki", "life"), { recursive: true });
  const hand = plain("Heating", `Serial 778899. Installed 2019. ${MARA}`);
  writeFileSync(join(t.vault, "wiki", "life", "Boiler.md"), hand);
  const before = t.commits();
  const r = refused(t.saveAs({ notes: [{ text: plain("Boiler", `Of ${MARA}.`), area: "life" }] }));
  const taken = r.reasons.find((x) => x.code === "NAME_TAKEN")!;
  expect(taken.words).toContain("Heating (life/Boiler)");
  expect(t.read("wiki/life/Boiler.md")).toBe(hand);
  expect(t.commits()).toBe(before + 1);
  expect(t.status()).toBe("");
});

test("[IG04][IG48] the longest summary and the largest source are settings, by default 300 and 2000000; a file name is cut only by the file system, 250 bytes", () => {
  const title = (n: number) => "a".repeat(n);
  saved(t.saveAs({ notes: [{ text: plain(title(247), MARA, { summary: "s".repeat(300) }), area: "life" }] }));
  expect(codes(t.saveAs({ notes: [{ text: plain(title(248), MARA), area: "life" }] }))).toEqual(["NAME_TOO_LONG"]);
  // The ceiling counts bytes, so a name in another alphabet is shorter in letters.
  expect(codes(t.saveAs({ notes: [{ text: plain("я".repeat(124), MARA), area: "life" }] }))).toEqual(["NAME_TOO_LONG"]);
  expect(codes(t.saveAs({ notes: [{ text: plain("Short", MARA, { summary: "s".repeat(301) }), area: "life" }] }))).toEqual(["BAD_SUMMARY"]);
  expect(codes(t.saveAs({ notes: [{ text: plain("Big", MARA), area: "life" }], source: { what: "pasted text", text: "x".repeat(2000001) } }))).toEqual(["BAD_SOURCE"]);
  writeFileSync(join(t.vault, ".imprnt/settings.json"), JSON.stringify({ ...JSON.parse(t.read(".imprnt/settings.json")), longestSummary: 10, largestSource: 20 }));
  expect(codes(t.saveAs({ notes: [{ text: plain("Tea", MARA, { summary: "Eleven char" }), area: "life" }] }))).toEqual(["BAD_SUMMARY"]);
  const cup = { text: plain("Cup", MARA, { summary: "Short." }), area: "life" };
  expect(codes(t.saveAs({ notes: [cup], source: { what: "pasted text", text: "x".repeat(21) } }))).toEqual(["BAD_SOURCE"]);
  saved(t.saveAs({ notes: [cup], source: { what: "pasted text", text: "x".repeat(20) } }));
  // A note that exists keeps its path, so its name is never refused on an update.
  saved(t.saveAs({ notes: [t.upd(`life/${title(247)}`, plain(title(300), MARA, { summary: "Short." }))] }));
});

test("[IG20] code picks the path from the type, the area or the project, and an update keeps it", () => {
  const project = note({ type: "project", summary: "Renovating the kitchen.", tags: ["kitchen"], status: "active", owner: MARA, updated: "2026-11-12" }, "Kitchen", "Run by [[people/mara-lind]].");
  expect(saved(t.saveAs({ notes: [{ text: project }] })).notes[0]!.path).toBe("wiki/projects/kitchen.md");
  const tiles = plain("Tiles", "Chosen for [[projects/kitchen]].", { project: "[[projects/kitchen]]" });
  expect(saved(t.saveAs({ notes: [{ text: tiles, area: "health" }] })).notes[0]!.path).toBe("wiki/projects/kitchen/tiles.md");
  const moved = saved(t.saveAs({ notes: [t.upd("projects/kitchen/tiles", plain("Tiles", "Chosen for [[projects/kitchen]]. Grey ones.", { project: "[[projects/kitchen]]" }))] }));
  expect(moved.notes[0]!.path).toBe("wiki/projects/kitchen/tiles.md");
  expect(saved(t.saveAs({ notes: [{ text: plain("Dentist", `Of ${MARA}.`), area: "health" }] })).notes[0]!.path).toBe("wiki/health/dentist.md");
  expect(codes(t.saveAs({ notes: [{ text: plain("Garden", `Of ${MARA}.`), area: "hobbies" }] }))).toEqual(["NO_AREA"]);
  expect(codes(t.saveAs({ notes: [{ text: plain("Garden", `Of ${MARA}.`) }] }))).toEqual(["NO_AREA"]);
  // The project a note names is a project note, never just any note.
  expect(codes(t.saveAs({ notes: [{ text: plain("Hair", `Of ${MARA}.`, { project: MARA }), area: "life" }] }))).toEqual(["NO_AREA"]);
  // Only an org and a thing carry kind; a thing goes to things.
  const car = note({ type: "thing", summary: "A car.", tags: ["car"], kind: "asset", owner: MARA, status: "insured" }, "Car", "Owned.");
  expect(saved(t.saveAs({ notes: [{ text: car }] })).notes[0]!.path).toBe("wiki/things/car.md");
  // No shape gives a plain note kind or domain.
  writeFileSync(join(t.vault, RULES_FILE), `${t.read(RULES_FILE)}\n## Note shapes\n\n- A note tagged transaction needs a kind.\n`);
  expect(codes(t.saveAs({ notes: [{ text: plain("Rent", `Of ${MARA}.`, { tags: ["transaction"], kind: "rent" }), area: "life" }] }))).toEqual(["UNKNOWN_FIELD"]);
  // The vault names its own areas, in any plain folder name.
  writeFileSync(join(t.vault, ".imprnt/settings.json"), JSON.stringify({ ...JSON.parse(t.read(".imprnt/settings.json")), areaFolders: ["Hobbies", "家"] }));
  expect(saved(t.saveAs({ notes: [{ text: plain("Garden", `Of ${MARA}.`), area: "Hobbies" }] })).notes[0]!.path).toBe("wiki/Hobbies/garden.md");
});

test("[IG23] a new tag needs no approval, Vault Check adds it to the tag list, and the rules give the tag's form", () => {
  saved(t.saveAs({ notes: [{ text: plain("Bike", `Of ${MARA}.`, { tags: ["bike-repair"] }), area: "life" }] }));
  check(t.vault, { now: NOW });
  expect(readTagList(t.read(TAGS_FILE)).known).toContain("bike-repair");
  expect(CORE_RULES).toContain("Give each note the best-fitting tags from the tag list. If none fits, make a new one: lowercase words joined by hyphens, one idea per tag.");
});

test("[IG26][VC12] a note that links no other note saves, and Vault Check reminds; a link by the display name is broken", () => {
  expect(CORE_RULES).toContain("Link the notes a note is about, such as the person or its project.");
  saved(t.saveAs({ notes: [{ text: plain("Lonely", "Links nothing."), area: "life" }] }));
  expect(see(t.vault, NOW).findings.filter((f) => f.kind === "unlinked").map((f) => f.about)).toEqual([["life/lonely"]]);
  expect(codes(t.saveAs({ notes: [{ text: plain("Named", "About [[Mara Lind]]."), area: "life" }] }))).toEqual(["BROKEN_LINK"]);
});

test("[RL30] the rules say core's rules win over a skill's", () => {
  expect(CORE_RULES).toContain("When the instructions of a skill clash with these rules, these rules win.");
});

test("[IG20] no note carries a domain field, even when a declared note shape asks for one: its place is its folder", () => {
  writeFileSync(join(t.vault, RULES_FILE), t.read(RULES_FILE) + "\n## Note shapes\n\n- A note tagged home needs a domain.\n");
  const r = refused(t.saveAs({ notes: [{ text: plain("Boiler", `Of ${MARA}.`, { domain: "life" }), area: "life" }] }));
  expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["UNKNOWN_FIELD", "IG48"]]);
  expect(r.reasons[0]!.words).toContain("domain");
});

for (const marker of ["directory", "gitfile"]) test(`[IG07] Save refuses an excluded nested repository with a ${marker} before overwriting its untracked note`, () => {
  const nested = join(t.vault, "wiki/life");
  mkdirSync(nested, { recursive: true });
  gitOut(nested, "init", "-q", ...(marker === "gitfile" ? ["--separate-git-dir", join(t.s.root, "nested-git")] : []));
  const original = plain("Repair log", `Agreement RM-883, paid 912 EUR. ${MARA}`);
  writeFileSync(join(nested, "repair-log.md"), original);
  const before = t.head();
  const e = refusal(() => t.saveAs({ notes: [{ text: plain("Repair log", `Appointment next Thursday. ${MARA}`), area: "life" }] }));
  expect(e.code).toBe("OUTSIDE_VAULT");
  expect(e.message).toContain("wiki/life/repair-log.md");
  expect(t.read("wiki/life/repair-log.md")).toBe(original);
  expect(t.head()).toBe(before);
  expect(gitOut(nested, "ls-files")).toBe("");
});

test("[IG07][IG03] two updates of one note in one save are refused without changing its bytes or HEAD", () => {
  saved(t.saveAs({ notes: [{ text: plain("Car"), area: "life" }] }));
  const before = t.read("wiki/life/car.md"), head = t.head();
  const r = refused(t.saveAs({ notes: [t.upd("life/car", plain("Car", `Service in March. ${MARA}`)), t.upd("life/car", plain("Car", `Tyres in April. ${MARA}`))] }));
  expect(r.reasons.map((r) => r.code)).toContain("NAME_TAKEN");
  expect(t.read("wiki/life/car.md")).toBe(before);
  expect(t.head()).toBe(head);
});

test("[RL27][IG03] one save with a fault of every kind names them all in one refusal, each once, and writes nothing", () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler", `Of ${MARA}.`), area: "life" }, { text: plain("Car", `Of ${MARA}.`), area: "life" }] }));
  const stale = t.upd("life/car", plain("Car", `Serviced. ${MARA}`));
  saved(t.saveAs({ notes: [t.upd("life/car", plain("Car", `Sold. ${MARA}`))] }));
  writeFileSync(join(t.vault, ".imprnt/settings.json"), JSON.stringify({ ...JSON.parse(t.read(".imprnt/settings.json")), largestSource: 5 }));
  const car = t.read("wiki/life/car.md");
  const r = refused(t.saveAs({
    notes: [
      // Its own checks: no tags; and Vault Check's: a link to no note.
      { text: plain("Kettle", "Bought with [[people/nobody]].", { tags: [] }), area: "life" },
      // A path a note with other content holds.
      { text: plain("Boiler", `Bought by ${MARA} in 2020.`), area: "life" },
      stale,
    ],
    source: { what: "pasted text", text: "Too long for the setting." },
  }));
  expect(r.reasons.map((x) => [x.code, x.note]).sort()).toEqual([
    ["BAD_SOURCE", ""], ["BROKEN_LINK", "life/kettle"], ["NAME_TAKEN", "life/boiler"], ["NO_TAGS_OR_TITLE", "life/kettle"], ["STALE", "life/car"],
  ]);
  // The only commit is the settings edit made around the Save tool.
  expect(gitOut(t.vault, "log", "-1", "--format=%s").trim()).toBe("Written outside the Save tool");
  expect(t.read("wiki/life/car.md")).toBe(car);
  expect(t.has("wiki/life/kettle.md")).toBe(false);
});

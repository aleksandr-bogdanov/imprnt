import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { TAGS_FILE } from "../check/tags.ts";
import { parseNote } from "../notes/note.ts";
import { MARA, note, plain } from "../save/test-vault.ts";
import { SETTINGS_FILE } from "../settings/settings.ts";
import { walk } from "../vault/records.ts";
import type { Candidate, Judgement } from "./types.ts";
import { later, useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

const org = (title: string, body: string) => note({ type: "org", kind: "vendor", summary: "The bakery on Elm Street.", tags: ["food"] }, title, body);
const person = (title: string, role: string) => note({ type: "person", role, summary: `${title}.`, tags: ["people"] }, title, `Knows ${MARA}.`);
const LOG = Array.from({ length: 60 }, (_, i) => `- 2025-03-${String((i % 28) + 1).padStart(2, "0")} sanded board ${i} of the shed walls`);

/** Every mess of page 109's table that this build tidies, the legacy pass's rows left out. */
function messyVault(): void {
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  k.put(SETTINGS_FILE, JSON.stringify({ ...settings, oversizedNoteWords: 300 }));
  // Unknown items at the top, and files inside wiki/ that are not notes (VU40).
  k.put("prompt.md", "Be brief with Mara. Answer in English.\n");
  k.put("chat-log.txt", "old chat\n");
  k.put("scratch/tmp.txt", "draft\n");
  k.put("wiki/draft.tmp", "\u0000junk");
  // A system's folder file is no item: nothing asks about it, and it stays where the system put it.
  k.put("wiki/.DS_Store", "\u0000junk");
  // A folder made by hand (VU11).
  k.put("wiki/misc/budget.md", plain("Budget", `Kept by ${MARA}. Rent 900 EUR.`));
  // Frontmatter that does not parse, no type or summary, a summary that is a paragraph (VU13).
  k.put("wiki/life/van.md", `---\ntype: note\nsummary: The van: blue\ntags: [home]\n---\n\n# Van\n\nThe van of ${MARA}.\n`);
  k.put("wiki/life/untyped.md", `---\ntags: [home]\n---\n\n# Untyped\n\nAbout ${MARA}.\n`);
  k.put("wiki/life/long.md", plain("Long", `About ${MARA}.`, { summary: "A summary that is a whole paragraph. ".repeat(10).trim() }));
  // Fields in several forms, dated history in a status field, a note named as plain text in a field, two titles (VU13).
  k.put("raw/texts/bike.md", "Bike receipt 2026-01-02.");
  k.put("wiki/things/bike.md", note({ type: "thing", kind: "asset", owner: "Mara Lind", status: "2026-01-02 bought; 2026-05-01 serviced; now in the shed", summary: "The bike.", tags: ["home"], sources: "[[raw/texts/bike]]" }, "Bike", "A bike.\n\n# Second title\n\nMore."));
  // A note that links nothing (VU13).
  k.put("wiki/life/lonely.md", plain("Lonely", "Nothing links from here."));
  // Broken links: a relative path, a folder path, a name with its extension (VU41); names that should be links (VU14).
  k.put("wiki/people/sam-miller.md", person("Sam Miller", "neighbour"));
  k.put("wiki/life/party.md", plain("Party", `Met [[sam-miller]], [[../people/sam-miller|Sam]] and [[friends/sam-miller]]. ${MARA}`));
  k.put("wiki/life/dinner.md", plain("Dinner", `Sam Miller came. ${MARA}`));
  // Notes with the same title, and notes about the same thing under different titles (VU12 VU39).
  k.put("wiki/people/ann-ross.md", person("Ann Ross", "dentist"));
  k.put("wiki/people/ann-ross-2.md", person("Ann Ross", "teacher"));
  k.put("wiki/orgs/lindqvist-bakery.md", org("Lindqvist Bakery", `Bread for ${MARA}.\n\n- Rye loaf: 4.20 EUR`));
  k.put("wiki/orgs/lindkvist-bakery.md", org("Lindkvist Bakery", `Cakes for ${MARA}.\n\n- Phone: 030 5550 1234`));
  // Tags that look like one (VU17).
  k.put("wiki/life/roses.md", plain("Roses", `Of ${MARA}.`, { tags: ["garden"] }));
  k.put("wiki/life/tulips.md", plain("Tulips", `Of ${MARA}.`, { tags: ["gardens"] }));
  // A note that points into a raw record (VU42), an absolute machine path (VU45).
  k.put("raw/texts/2026-11-01-prices-abcdef.md", "| Item | Price |\n|---|---|\n| Saw | 20 EUR |\n");
  k.put("wiki/life/tools.md", plain("Tools", `Prices: [[raw/texts/2026-11-01-prices-abcdef]]\n\nDraft in /Users/someone/Desktop/tools.txt. ${MARA}`));
  // An oversized note, most of it a log (VU43), a note that mixes subjects (VU44), a stub (VU46).
  k.put("wiki/projects/shed.md", note({ type: "project", status: "active", owner: MARA, updated: "2026-11-01", summary: "The shed.", tags: ["home"] }, "Shed", `Built by ${MARA}. Budget 4,000 EUR.\n\n## Log\n\n${LOG.join("\n")}`));
  k.put("wiki/life/home.md", plain("Home", `The flat of ${MARA} has two rooms.\n\nThe car is a blue van, plate B-XY 1234.`));
  k.put("wiki/life/stub.md", plain("Stub", `${MARA}.`));
  // A raw record no note names (VU48), a fact due for review and a quiet active project (VU47).
  k.put("raw/texts/2026-10-01-memo-bbbbbb.md", "A memo nobody kept a note of.");
  k.put("wiki/life/passport.md", plain("Passport", `Of ${MARA}.`, { review_by: "2026-01-01" }));
}

/** A scripted model: its answer to each question, by the question's kind and what it is about. */
function answerOf(c: Candidate): Judgement {
  const id = c.id;
  const by: Record<string, Judgement> = {
    "item:prompt.md": { candidate: id, becomes: "control" },
    "item:chat-log.txt": { candidate: id, becomes: "scratch" },
    "item:scratch/tmp.txt": { candidate: id, becomes: "scratch" },
    "item:wiki/draft.tmp": { candidate: id, becomes: "scratch" },
    "folder:wiki/misc": { candidate: id, place: { "misc/budget": { area: "finances" } } },
    "note:life/van": { candidate: id, frontmatter: 'type: note\nsummary: "The van: blue"\ntags: [home]' },
    "note:life/untyped": { candidate: id, fields: { type: "note", summary: "An untyped note." } },
    "note:life/long": { candidate: id, fields: { summary: "A long summary, shortened." } },
    "note:things/bike": { candidate: id, rename: { sources: "source" }, fields: { owner: MARA }, status: "now in the shed" },
    "note:life/lonely": { candidate: id, link: "people/mara-lind" },
    "name:life/dinner|people/sam-miller": { candidate: id, means: true },
    "pair:people/ann-ross|people/ann-ross-2": { candidate: id, different: true, titles: { "people/ann-ross": "Ann Ross (dentist)", "people/ann-ross-2": "Ann Ross (teacher)" } },
    "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery": { candidate: id, same: true, keep: "orgs/lindqvist-bakery" },
    "tags:garden|gardens": { candidate: id, same: true, keep: "garden" },
    "raw:life/tools|raw/texts/2026-11-01-prices-abcdef": { candidate: id, copy: "| Item | Price |\n|---|---|\n| Saw | 20 EUR |" },
    "big:projects/shed": { candidate: id, compact: LOG },
    "read:life/home": { candidate: id, split: [{ title: "Van plate", fields: { type: "note", summary: "The van's plate.", tags: ["car"] }, area: "life", blocks: [2] }] },
    "read:life/stub": { candidate: id, stub: true },
  };
  // Any other question gets the plain answer a model gives when it finds nothing: uncertain counts as listed.
  return by[id] ?? (c.kind === "read" ? { candidate: id, fine: true } : { candidate: id, uncertain: true });
}

test("[VU01][VU03] one run leaves no mess silently: each one is fixed, proposed and answered, or listed for the person", () => {
  messyVault();
  const s = k.start();
  const asked = s.candidates.map((c) => c.id);
  // A judgement of a question code never asked changes nothing: no change comes from the model unasked.
  const unasked = k.judge(s, [{ candidate: "note:life/party", fields: { summary: "Another." } }]);
  expect(unasked.refused).toEqual([{ what: "note:life/party", why: ["there is no question note:life/party in this run"] }]);
  expect(unasked.fixed).toEqual(s.fixed);
  const judged = k.judge(s, s.candidates.map(answerOf));
  expect(judged.refused).toEqual([]);
  // The person says yes to every proposal, and no to keeping the folder made by hand, whose notes move instead.
  const answered = k.answer(judged, judged.proposals.map((p) => ({ proposal: p.id, answer: p.id.endsWith("-keep") ? "no" as const : "yes" as const })));
  expect(answered.refused).toEqual([]);
  expect(answered.proposals).toEqual([]);
  const end = k.done(k.end(answered));
  const listed = end.listed.map((l) => l.what);
  // Every question was judged and every proposal answered: nothing is left without one of the three endings.
  expect(listed.filter((l) => l.startsWith("Not judged") || l.startsWith("Proposed, and not answered") || l.startsWith("Refused"))).toEqual([]);
  expect(asked.length).toBeGreaterThan(15);

  const has = (p: string) => existsSync(join(k.t.vault, p));
  const read = (p: string) => k.t.read(p);
  // Unknown items, and files in wiki/ that are not notes.
  expect(read(".imprnt/prompt.md")).toBe("Be brief with Mara. Answer in English.\n");
  for (const p of ["prompt.md", "chat-log.txt", "scratch", "wiki/draft.tmp"]) expect(has(p)).toBe(false);
  expect(has("wiki/.DS_Store")).toBe(true);
  // The folder made by hand.
  expect(has("wiki/finances/budget.md") && !has("wiki/misc")).toBe(true);
  // Rules broken in the frontmatter, and a second title.
  expect(parseNote(read("wiki/life/van.md")).problem).toBeNull();
  expect(k.t.field("wiki/life/untyped.md", "type")).toEqual(["note"]);
  expect(k.t.field("wiki/life/long.md", "summary")).toEqual(["A long summary, shortened."]);
  const bike = parseNote(read("wiki/things/bike.md"));
  expect([bike.fields.source, bike.fields.owner, bike.fields.status]).toEqual(["[[raw/texts/bike]]", MARA, "now in the shed"]);
  expect(bike.body).toContain("## Second title");
  expect(read("wiki/life/lonely.md")).toContain("[[people/mara-lind]]");
  // Broken links and plain names.
  expect(read("wiki/life/party.md")).toContain("Met [[sam-miller]], [[people/sam-miller|Sam]] and [[people/sam-miller]].");
  expect(read("wiki/life/dinner.md")).toContain("[[people/sam-miller|Sam Miller]] came.");
  // Duplicates and namesakes.
  expect(parseNote(read("wiki/people/ann-ross-2.md")).title).toBe("Ann Ross (teacher)");
  expect(has("wiki/orgs/lindkvist-bakery.md")).toBe(false);
  expect(read("wiki/orgs/lindqvist-bakery.md")).toContain("- Phone: 030 5550 1234");
  // Tags, raw data, paths, sizes and subjects.
  expect(read(TAGS_FILE)).toContain("- garden = gardens");
  expect(read("wiki/life/tools.md")).toContain("| Saw | 20 EUR |");
  expect(listed).toContain("Tools names /Users/someone/Desktop/tools.txt, a path on one machine outside the vault.");
  expect(read("wiki/projects/shed.md")).not.toContain("sanded board");
  expect(walk(k.t.vault, "raw").some((p) => p.startsWith("raw/archive/"))).toBe(true);
  expect(read("wiki/life/van-plate.md")).toContain("plate B-XY 1234");
  expect(listed.some((l) => l.startsWith("Stub holds almost nothing."))).toBe(true);
  // What only the person can settle is listed.
  expect(listed).toContain("2026-10-01-memo-bbbbbb.md has no note. Make a note from it with the Save tool, or remove it with a yes.");
  expect(listed).toContain("Passport was due for review on 2026-01-01.");
  // Vault Check finds none of the messes the run fixed.
  const left = check(k.t.vault, { now: later(30) }).findings.map((f) => f.kind);
  for (const kind of ["broken-link", "unparsed", "unknown-top", "not-a-note", "points-to-raw", "duplicate", "alike-tags"]) expect(left).not.toContain(kind);
}, 60_000);

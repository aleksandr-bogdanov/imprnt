import { permissions } from "../test-permissions.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { see } from "../check/findings.ts";
import { parseNote } from "../notes/note.ts";
import { settingsWith } from "../settings/settings.ts";
import { setup } from "../setup/setup.ts";
import { gitOut, refusal, scratch, type Scratch } from "../test-scratch.ts";
import { openNamed, openNote, openRecord } from "./open.ts";
import { search, type SearchOptions, type SearchResult } from "./search.ts";

let s: Scratch;
let vault: string;
beforeEach(() => { s = scratch(); vault = setup({ fullName: "Mara Lind" }).vault; });
afterEach(() => s.done());

const put = (path: string, text: string | Buffer) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const note = (title: string, body: string, fm: string[] = []) =>
  ["---", "type: note", "summary: A short note.", "tags: [home]", ...fm, "---", "", `# ${title}`, "", body, ""].join("\n");
const tagged = (tags: string, body: string) => ["---", "type: note", "summary: A note.", `tags: [${tags}]`, "---", "", "# Shelf", "", body, ""].join("\n");
const settings = (change: object) => put(".imprnt/settings.json", settingsWith(vault, change));
const ids = (r: SearchResult) => r.hits.map((h) => h.id);
const find = (q: string, o: SearchOptions = {}) => ids(search(vault, q, o));
const scoreOf = (q: string, id: string) => search(vault, q, { hits: 50 }).hits.find((h) => h.id === id)?.score ?? 0;
const FILLER = "The shed holds the garden chairs, a ladder and two old bicycles that wait for spring.";

test("[RC03] every note under wiki/ is searched, at any depth, read again from disk on each search", () => {
  put("wiki/life/kitchen.md", note("Kitchen", "The pantry holds a jar of saffron."));
  put("wiki/projects/garden/beds/north.md", note("North bed", "The saffron crocus grows here."));
  expect(find("saffron").sort()).toEqual(["life/kitchen", "projects/garden/beds/north"]);
  put("wiki/life/kitchen.md", note("Kitchen", "The pantry holds a jar of cumin."));
  expect(find("saffron")).toEqual(["projects/garden/beds/north"]);
  expect(find("cumin")).toEqual(["life/kitchen"]);
});

test("[RC15] a note written a moment ago is found by the next search, and a search writes and keeps nothing", () => {
  const head = gitOut(vault, "rev-parse", "HEAD");
  const status = gitOut(vault, "status", "--porcelain", "--ignored");
  expect(find("quokka")).toEqual([]);
  expect(gitOut(vault, "status", "--porcelain", "--ignored")).toBe(status);
  put("wiki/life/zoo.md", note("Zoo visit", "We saw a quokka."));
  expect(find("quokka")).toEqual(["life/zoo"]);
  expect(gitOut(vault, "rev-parse", "HEAD")).toBe(head);
});

test("[RC05] a document is found by its card, and its original file is never read", () => {
  put("files/2026/11/blood-test-3fa9c1.pdf", "%PDF-1.4 ferritin 41 ng/ml haemoglobin");
  permissions(join(vault, "files/2026/11/blood-test-3fa9c1.pdf"), 0o000);
  put("wiki/documents/health/blood-test.md", ["---", "type: document", "summary: Blood test from the clinic.", "tags: [health]",
    "file: files/2026/11/blood-test-3fa9c1.pdf", "---", "", "# Blood test", "", "A blood panel from Dr Rossi's clinic. [[people/mara-lind]]", ""].join("\n"));
  expect(find("blood panel")).toEqual(["documents/health/blood-test"]);
  // The original cannot be read, and the search never tried: nothing is named as unread.
  expect(search(vault, "ferritin haemoglobin")).toEqual({ hits: [], total: 0, more: 0, next: null, unread: [], partial: false });
});

test("[RC06][IG32] raw records, files, control files, hidden names and links are never read, under every option", () => {
  const word = "X7Q4402981";
  const excluded = ["raw/texts/2026-11-01-passport-scan-a1b2c3.md", "files/2026/11/passport-a1b2c3.jpg", ".imprnt/review.md", "README.md",
    "wiki/.hidden/a.md", "wiki/_drafts/b.md", "wiki/life/_c.md", "wiki/life/.d.md"];
  for (const p of excluded) put(p, note("Excluded", word));
  writeFileSync(join(s.root, "outside.md"), note("Outside", word));
  mkdirSync(join(s.root, "elsewhere"));
  writeFileSync(join(s.root, "elsewhere", "e.md"), note("Elsewhere", word));
  symlinkSync(join(s.root, "outside.md"), join(vault, "wiki/life/linked.md"));
  symlinkSync(join(s.root, "elsewhere"), join(vault, "wiki/linked-folder"));
  // None of them can be read, so a search that tried would name them as unread.
  for (const p of [...excluded.map((e) => join(vault, e)), join(s.root, "outside.md"), join(s.root, "elsewhere", "e.md")]) permissions(p, 0o000);
  put("wiki/life/plain.md", note("Plain", FILLER));
  for (const o of [{}, { hits: 50 }, { paragraphs: 5 }, { gapCut: 0.1 }, { offset: 0 }, { hits: 1, paragraphs: 1, gapCut: 0.9, offset: 0 }]) {
    expect(search(vault, word, o)).toEqual({ hits: [], total: 0, more: 0, next: null, unread: [], partial: false });
  }
  // The same word in a note is found, so the word itself is searchable.
  put("wiki/life/passport.md", note("Passport", `Number ${word}.`));
  expect(find(word)).toEqual(["life/passport"]);
  // wiki/ itself as a link, here to the raw records, is never followed: it is named, and nothing is found.
  for (const p of excluded) permissions(join(vault, p), 0o644);
  renameSync(join(vault, "wiki"), join(vault, "wiki-moved"));
  put("raw/texts/note.md", note("Raw", word));
  symlinkSync(join(vault, "raw/texts"), join(vault, "wiki"));
  expect(search(vault, word)).toEqual({ hits: [], total: 0, more: 0, next: null, unread: ["wiki"], partial: true });
});

test("[RC07] a folder name is never searched, and a note's file name is searched with its title", () => {
  put("wiki/zoology/plot.md", note("Plot", FILLER));
  expect(find("zoology")).toEqual([]);
  put("wiki/life/quokka-diary.md", note("Diary", FILLER));
  expect(find("quokka")).toEqual(["life/quokka-diary"]);
});

test("[RC08] a file or folder that cannot be read is skipped and named, and the answer says it may be partial", () => {
  put("wiki/life/ok.md", note("Okay", "The harbour ferry leaves at nine."));
  put("wiki/life/locked.md", note("Locked", "The harbour is closed."));
  put("wiki/sealed/inner.md", note("Inner", "The harbour wall."));
  permissions(join(vault, "wiki/life/locked.md"), 0o000);
  put("wiki/shut/inner.md", note("Shut", "The harbour gate."));
  permissions(join(vault, "wiki/sealed"), 0o000);
  // A folder that lists its names but cannot be entered.
  permissions(join(vault, "wiki/shut"), 0o444);
  try {
    const r = search(vault, "harbour");
    expect(ids(r)).toEqual(["life/ok"]);
    expect(r.unread.sort()).toEqual(["wiki/life/locked.md", "wiki/sealed", "wiki/shut/inner.md"]);
    expect(r.partial).toBe(true);
  } finally {
    permissions(join(vault, "wiki/life/locked.md"), 0o644);
    permissions(join(vault, "wiki/sealed"), 0o755);
    permissions(join(vault, "wiki/shut"), 0o755);
  }
  const whole = search(vault, "harbour");
  expect(whole.unread).toEqual([]);
  expect(whole.partial).toBe(false);
});

test("[RC09] a rare word counts more than a common one, a word many times more than once, ties sort by path; k1 and b are settings", () => {
  for (const n of ["a", "b", "c", "d"]) put(`wiki/life/lantern-${n}.md`, note(`Room ${n}`, `A lantern hangs here. ${FILLER}`));
  put("wiki/life/only-lantern.md", note("Porch", `A lantern by the door. ${FILLER}`));
  put("wiki/life/only-quince.md", note("Orchard", `A quince by the door. ${FILLER}`));
  expect(find("lantern quince")[0]).toBe("life/only-quince");

  // Equal lengths, and the path order against the repeats: only the count can put the second note first.
  put("wiki/work/a-once.md", note("Shelf", "The kettle and a lamp."));
  put("wiki/work/b-twice.md", note("Shelf", "The kettle and a kettle."));
  expect(find("kettle")).toEqual(["work/b-twice", "work/a-once"]);

  put("wiki/work/twin-b.md", note("Twin", "The tambourine sits on a shelf."));
  put("wiki/work/twin-a.md", note("Twin", "The tambourine sits on a shelf."));
  const r = search(vault, "tambourine");
  expect(ids(r)).toEqual(["work/twin-a", "work/twin-b"]);
  expect(r.hits[0]!.score).toBe(r.hits[1]!.score);

  // With no repeat limit, any count scores the same, so the tie falls to the path.
  settings({ repeatLimit: 0 });
  expect(find("kettle")).toEqual(["work/a-once", "work/b-twice"]);
  put("wiki/work/a-once.md", note("Shelf", "The kettle."));
  put("wiki/work/b-twice.md", note("Shelf", `The kettle and the kettle. ${FILLER} ${FILLER} ${FILLER} ${FILLER}`));
  settings({ repeatLimit: 1.5, lengthFactor: 0 });
  expect(find("kettle")).toEqual(["work/b-twice", "work/a-once"]);
  settings({ lengthFactor: 1 });
  expect(find("kettle")).toEqual(["work/a-once", "work/b-twice"]);
});

test("[RC10] the titled note comes first: a word in the title, file name or other names counts 3, in the tags 2, in the text 1", () => {
  put("wiki/finances/car-insurance.md", note("Car insurance", `The policy renews in March. ${FILLER}`));
  put("wiki/life/errands.md", note("Errands", `${FILLER}\n\nAlso call about the car insurance.`));
  expect(find("car insurance")).toEqual(["finances/car-insurance", "life/errands"]);

  // With length held equal, a word once in a place scores as the same word that many times in the text.
  settings({ lengthFactor: 0 });
  put("wiki/life/titled.md", note("Wombat", FILLER));
  put("wiki/life/alias.md", note("Neighbour", FILLER, ["aliases: [Wombat]"]));
  put("wiki/life/wombat-notes.md", note("Notes", FILLER));
  put("wiki/life/tag.md", tagged("wombat", FILLER));
  put("wiki/life/thrice.md", note("Box", `Wombat, wombat, wombat. ${FILLER}`));
  put("wiki/life/twice.md", note("Box", `Wombat, wombat. ${FILLER}`));
  put("wiki/life/once.md", note("Box", `A wombat. ${FILLER}`));
  put("wiki/life/summary.md", ["---", "type: note", "summary: About a wombat.", "tags: [home]", "---", "", "# Crate", "", FILLER, ""].join("\n"));
  const at = (id: string) => scoreOf("wombat", `life/${id}`);
  for (const id of ["titled", "alias", "wombat-notes"]) expect(at(id)).toBeCloseTo(at("thrice"), 9);
  expect(at("tag")).toBeCloseTo(at("twice"), 9);
  expect(at("summary")).toBeCloseTo(at("once"), 9);
  expect(at("twice")).toBeGreaterThan(at("once"));

  // The weights are core settings.
  settings({ titleWeight: 1, tagWeight: 0, textWeight: 1 });
  expect(at("titled")).toBeCloseTo(at("once"), 9);
  expect(find("wombat")).not.toContain("life/tag");
  settings({ tagWeight: 2, textWeight: 0 });
  expect(find("wombat")).not.toContain("life/once");

  // A field that is not the title, other names, tags or summary is never searched, also behind a byte order mark.
  put("wiki/life/owned.md", note("Lamp", FILLER, ["owner: platypus", "status: platypus"]));
  put("wiki/life/marked.md", "﻿" + note("Torch", FILLER, ["owner: platypus"]));
  expect(find("platypus")).toEqual([]);
  // Bun's file reading drops the mark itself, Node's keeps it, so the shared parser is held to it directly.
  expect(parseNote("\uFEFF" + note("Torch", FILLER, ["owner: platypus"])).body).not.toContain("platypus");
});

test("[RC11] glue words are dropped before word forms fold, every subject word counts, and an all-glue question keeps every word", () => {
  put("wiki/projects/move.md", note("Flat", "Status: the move is booked for the first of the month."));
  put("wiki/projects/status.md", note("Board", "Status: green."));
  put("wiki/projects/moving.md", note("Van", "The move needs a van."));
  for (const n of ["a", "b"]) put(`wiki/life/glue-${n}.md`, note(`Glue ${n}`, "What is the use of this? It is what it is, and that is the thing about it, of all of them."));
  // Only the subject words score: the glue notes hold every glue word and none of them.
  const moving = find("what is the status of the move");
  expect(moving[0]).toBe("projects/move");
  expect(moving.slice(1).sort()).toEqual(["projects/moving", "projects/status"]);
  put("wiki/projects/plan.md", note("Plan", "The plan is ready."));
  expect(find("the plan")).toEqual(["projects/plan"]);
  // "does" is glue, never folded into "doe" first.
  put("wiki/life/deer.md", note("Forest", "A doe in the forest."));
  expect(find("does the quokka")).toEqual([]);
  // A question of glue words only is searched with all of them.
  put("wiki/life/whom.md", note("Letter", "To whom."));
  put("wiki/life/nor.md", note("Coat", "Nor the coat."));
  expect(find("whom nor").sort()).toEqual(["life/nor", "life/whom"]);
});

test("[RC11] a word that can name a subject is no glue word: IT and who are searched", () => {
  put("wiki/work/it.md", note("IT", "Laptop requests go to Dana Holt."));
  put("wiki/work/front-desk.md", note("Front desk", "The contact for parcels is Ben."));
  put("wiki/life/who.md", note("WHO", "The health agency's travel advice."));
  expect(find("IT contact")[0]).toBe("work/it");
  expect(find("who travel advice")[0]).toBe("life/who");
});

test("[RC08][RC03] a folder among the notes with its own git repository that is no shared folder is named as unread, and the answer may be partial", () => {
  put("wiki/life/zoo.md", note("Zoo", "A quokka lives here."));
  put("wiki/household/pets.md", note("Pets", "The quokka of the house."));
  gitOut(join(vault, "wiki", "household"), "init", "-q");
  const r = search(vault, "quokka");
  expect([ids(r), r.unread, r.partial]).toEqual([["life/zoo"], ["wiki/household"], true]);
});

test("[RC12] a word matches its whole synonym group, in the question and in the tags, and counts once with its synonym", () => {
  put(".imprnt/tags.md", "# Tags\n\n## Tags\n\n- finances\n- home\n\n## Synonyms\n\n- finances = money\n- finances = net worth\n");
  put("wiki/finances/budget.md", tagged("finances", FILLER));
  put("wiki/finances/piggy.md", tagged("money", FILLER));
  put("wiki/finances/wallet.md", tagged("finances", `Money in the wallet, my net worth. ${FILLER}`));
  put("wiki/life/other.md", note("Other", FILLER));
  put("wiki/life/fishing.md", note("Fishing", "A fishing net and its worth."));
  expect(find("money").sort()).toEqual(["finances/budget", "finances/piggy", "finances/wallet"]);
  // A note tagged with the synonym is found by the tag: adding a synonym finds both spellings.
  expect(find("finances").sort()).toEqual(["finances/budget", "finances/piggy", "finances/wallet"]);
  // The phrase adds its group while net and worth remain word terms (RC12).
  expect(find("what is my net worth").sort()).toEqual(["finances/budget", "finances/piggy", "finances/wallet", "life/fishing"]);

});

for (const partialMatchShare of [0, 0.01, 0.35, 1]) test(`[RC12] generated synonym lines only add hits with partial share ${partialMatchShare}`, () => {
  settings({ partialMatchShare });
  const groups = [["insurance", "coverage"], ["warranty", "protection"], ["café", "bistro"]];
  for (const [word, other] of groups) {
    for (const [i, text] of [`Coverage for the car`, `${word} for the car`, `${other} renewal`, `Motor cover renewal`, `A fishing net and its worth`, `Net worth`, `Assets`, `${word} ${other}.`, "Cedar plank."].entries())
      put(`wiki/life/fixture-${i}.md`, note(`Fixture ${i}`, text));
    const lines = [`${word} = ${other}`, `${word}-${other} = policy`, `${word}-policy = ${other}`, `car-${word} = motor-cover`, "net-worth = assets"];
    const queries = [`car ${word} ${other}`, `car ${word}`, `car ${word} policy`, "net worth", `${word} ${other}`, `${other} car ${word}`, `${word} car ${word}`];
    let previous = queries.map((q) => find(q, { hits: 50 }));
    for (let n = 1; n <= lines.length; n++) {
      put(".imprnt/tags.md", `# Tags\n\n## Synonyms\n\n${lines.slice(0, n).map((l) => `- ${l}`).join("\n")}\n`);
      queries.forEach((q, i) => {
        const after = find(q, { hits: 50 });
        expect(after).not.toContain("life/fixture-8");
        for (const id of previous[i]!) expect(after).toContain(id);
        previous[i] = after;
      });

    }
    // Remove the tag list before the next generated vocabulary.
    put(".imprnt/tags.md", "# Tags\n");
  }
});

test("[RC12] the worked examples keep the separate words and add phrase matches without diluting word-only scores", () => {
  put("wiki/life/car.md", note("Coverage", "Coverage for the car."));
  put("wiki/life/motor.md", note("Motor", "Motor cover renewal."));
  put("wiki/life/fishing.md", note("Fishing", "A fishing net and its worth."));
  put("wiki/life/assets.md", note("Assets", "Assets."));
  const tags = "# Tags\n\n## Synonyms\n\n- insurance = coverage\n";
  put(".imprnt/tags.md", tags);
  const before = scoreOf("car insurance", "life/car");
  put(".imprnt/tags.md", tags + "- car-insurance = motor-cover\n- net-worth = assets\n");
  expect(scoreOf("car insurance", "life/car")).toBe(before);
  expect(find("car insurance")).toContain("life/motor");
  const worth = find("net worth");
  expect(worth).toContain("life/fishing");
  expect(worth.indexOf("life/assets")).toBeLessThan(worth.indexOf("life/fishing"));
});

test("[RC13] English word forms fold together, numbers and other alphabets stay, accents and apostrophes match", () => {
  put("wiki/finances/policy.md", note("Cover", "The policy covers water damage."));
  put("wiki/work/meeting.md", note("Weekly", "One meeting each week."));
  put("wiki/finances/tax.md", note("Return", "The tax is due."));
  put("wiki/life/flat.md", note("Flat", "We move in spring."));
  expect(find("policies")).toEqual(["finances/policy"]);
  expect(find("meetings")).toEqual(["work/meeting"]);
  expect(find("taxed")).toEqual(["finances/tax"]);
  expect(find("moved")).toEqual(["life/flat"]);
  put("wiki/life/ads.md", note("Flyers", "Ads on the board."));
  expect(find("ad")).toEqual(["life/ads"]);
  put("wiki/life/years.md", note("Years", "Born 1990s."));
  expect(find("1990")).toEqual([]);
  put("wiki/life/taxes.md", note("Taxes", "налоги за год"));
  expect(find("налог")).toEqual([]);
  expect(find("налоги")).toEqual(["life/taxes"]);
  put("wiki/life/cafe.md", note("Corner", "The café on the corner."));
  expect(find("café")).toEqual(["life/cafe"]);
  put("wiki/life/rule.md", note("Rule", "Don't feed the gulls."));
  expect(find("dont")).toEqual(["life/rule"]);
  settings({ wordForms: false });
  expect(find("policies")).toEqual([]);
});

test("[RC14] a note matching more of the question ranks above one repeating a single word, and nearby words lift a note", () => {
  put("wiki/life/both.md", note("Trip", `A ferry to the island. ${FILLER}`));
  put("wiki/life/one.md", note("Boats", `Ferry, ferry, ferry and ferry again. ${FILLER}`));
  expect(find("ferry island")[0]).toBe("life/both");
  // One word of two matched keeps the least share of its score.
  const half = scoreOf("ferry island", "life/one");
  settings({ partialMatchShare: 1 });
  expect(scoreOf("ferry island", "life/one")).toBeCloseTo(half * 2, 9);
  settings({ partialMatchShare: 0.5 });

  put("wiki/work/near.md", note("Near", `The boiler valve leaks. ${FILLER} ${FILLER} ${FILLER}`));
  put("wiki/work/apart.md", note("Apart", `The boiler. ${FILLER} ${FILLER} ${FILLER} The valve.`));
  expect(find("boiler valve")).toEqual(["work/near", "work/apart"]);
  settings({ nearnessWindow: 1 });
  expect(scoreOf("boiler valve", "work/near")).toBe(scoreOf("boiler valve", "work/apart"));
  settings({ nearnessWindow: 25, nearnessWeight: 0 });
  expect(scoreOf("boiler valve", "work/near")).toBe(scoreOf("boiler valve", "work/apart"));
});

test("[RC17] the gap cut stops the list at the first note scoring under its share of the one above, keeps the best, is off unless asked", () => {
  put("wiki/life/top.md", note("Walnut", "Walnut walnut walnut."));
  put("wiki/life/mid.md", note("Shelf", "A walnut shelf."));
  put("wiki/life/low.md", note("Store", `A walnut. ${FILLER} ${FILLER} ${FILLER} ${FILLER} ${FILLER}`));
  const all = search(vault, "walnut");
  expect(ids(all)).toEqual(["life/top", "life/mid", "life/low"]);
  const [a, b, c] = all.hits.map((h) => h.score) as [number, number, number];
  // Just over the drop from the best note to the next, only the best is kept; just under every drop, all are.
  expect(ids(search(vault, "walnut", { gapCut: b / a + 0.0001 }))).toEqual(["life/top"]);
  expect(ids(search(vault, "walnut", { gapCut: Math.min(b / a, c / b) - 0.0001 }))).toEqual(["life/top", "life/mid", "life/low"]);
  expect(refusal(() => search(vault, "walnut", { gapCut: 1 })).code).toBe("BAD_SEARCH");
});

test("[RC17] a gap after the first pair stops the list there: two equal walnut notes stay, the weak mention goes", () => {
  put("wiki/life/one.md", note("Walnut", "Walnut walnut walnut."));
  put("wiki/life/two.md", note("Walnut", "Walnut walnut walnut."));
  put("wiki/life/weak.md", note("Store", `A walnut. ${FILLER} ${FILLER} ${FILLER} ${FILLER} ${FILLER}`));
  expect(find("walnut")).toEqual(["life/one", "life/two", "life/weak"]);
  expect(find("walnut", { gapCut: 0.5 })).toEqual(["life/one", "life/two"]);
});

test("[RC17][RC25] with the gap cut, a batch's first hit is compared with the hit above it, and once the cut stops the list no next batch is offered", () => {
  for (let i = 1; i <= 6; i++) put(`wiki/life/strong-${i}.md`, note("Walnut", "Walnut walnut walnut."));
  for (let i = 1; i <= 6; i++) put(`wiki/life/weak-${i}.md`, note("Store", `A walnut. ${FILLER} ${FILLER} ${FILLER} ${FILLER} ${FILLER}`));
  const first = search(vault, "walnut", { hits: 4, gapCut: 0.8 });
  expect([first.hits.length, first.next]).toEqual([4, 4]);
  const second = search(vault, "walnut", { hits: 4, gapCut: 0.8, offset: 4 });
  expect([ids(second), second.next, second.more]).toEqual([["life/strong-5", "life/strong-6"], null, 6]);
  const third = search(vault, "walnut", { hits: 4, gapCut: 0.8, offset: 6 });
  expect([ids(third), third.next]).toEqual([[], null]);
});

test("[RC18] a heading carries the block under it: a hit's paragraphs hold the data, not the section headings", () => {
  const body = ["## Car insurance", "Allsure, policy 4471-22, premium 412 euros a year.", "## Home insurance", "Homesafe covers the flat.", "## Health insurance", "The public fund.", "## Liability insurance", "Covered through the bank."].join("\n\n");
  put("wiki/finances/insurance.md", note("Insurance", body));
  for (let i = 1; i <= 20; i++) put(`wiki/life/filler-${i}.md`, note(`Filler ${i}`, FILLER));
  const hit = search(vault, "car insurance premium").hits[0]!;
  expect(hit.id).toBe("finances/insurance");
  expect(hit.paragraphs[0]!.text).toBe("## Car insurance\n\nAllsure, policy 4471-22, premium 412 euros a year.");
  expect(hit.paragraphs.every((p) => !/^#+ [^\n]*$/.test(p.text))).toBe(true);
});

test("[RC18] each hit carries its 2 best paragraphs in the note's order, and a table of 30 rows comes back whole", () => {
  const rows = Array.from({ length: 30 }, (_, i) => `| ${i + 1} | item ${i + 1} | code${i + 1}x |`);
  const table = ["| Row | Item | Code |", "|---|---|---|", ...rows].join("\n");
  put("wiki/life/inventory.md", note("Inventory", `Opening words.\n\n${table}\n\nClosing words.`));
  const hit = search(vault, "code20x").hits[0]!;
  expect(hit.paragraphs.map((p) => p.text)).toContain(table);

  put("wiki/life/river.md", note("River", "An otter swims."));
  put("wiki/life/story.md", note("Story", "First the otter.\n\nThen nothing at all.\n\nLater the badger.\n\nFinally the otter and the badger."));
  expect(search(vault, "otter badger").hits[0]!.paragraphs.map((p) => p.text)).toEqual(["Later the badger.", "Finally the otter and the badger."]);
  expect(search(vault, "otter badger", { paragraphs: 1 }).hits[0]!.paragraphs.map((p) => p.text)).toEqual(["Finally the otter and the badger."]);
  expect(search(vault, "otter badger", { paragraphs: 5 }).hits[0]!.paragraphs.length).toBe(4);
  expect(refusal(() => search(vault, "otter", { paragraphs: 6 })).code).toBe("BAD_SEARCH");

  const list = "- the first stoat\n- the second\n\n- the third stoat\n  continued\n\n  ```\n  a fenced line\n\n  another\n  ```\n\n- the last stoat";
  put("wiki/life/list.md", note("List", `Before.\n\n${list}\n\nAfter.`));
  expect(search(vault, "stoat").hits[0]!.paragraphs.map((p) => p.text)).toContain(list);
  const code = "```\nline one\n\nline two\n```";
  put("wiki/life/code.md", note("Code", `${code}\n\nAfter the snippet.`));
  expect(search(vault, "line").hits.find((h) => h.id === "life/code")!.paragraphs.map((p) => p.text)).toContain(code);
});

test("[RC19][RC24] a paragraph over 1200 characters is cut and says so; a note opens whole by its ID, a raw record by its path", () => {
  const rows = Array.from({ length: 30 }, (_, i) => `| ${String(i + 1).padStart(2, "0")} | ${`serial-${i + 1}-`.padEnd(91, "x")} |`);
  const table = rows.join("\n");
  const text = note("Serials", table);
  put("wiki/work/serials.md", text);
  const hit = search(vault, "serial-25-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx").hits[0]!;
  expect(hit.id).toBe("work/serials");
  const p = hit.paragraphs[0]!;
  expect(p.cut).toBe(true);
  expect([...p.text].length).toBe(1200);
  expect(table.startsWith(p.text)).toBe(true);
  expect(openNote(vault, hit.id)).toEqual({ path: "wiki/work/serials.md", text, fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/) });

  put("wiki/work/brief.md", note("Brief", "A short serial line."));
  expect(search(vault, "short serial").hits.find((h) => h.id === "work/brief")!.paragraphs[0]!.cut).toBe(false);
  settings({ longestParagraph: 10 });
  const short = search(vault, "short serial").hits.find((h) => h.id === "work/brief")!.paragraphs[0]!;
  expect(short).toEqual({ text: "A short se", cut: true });

  // A note in a folder named raw is a note, opened by its ID; a raw record is opened by its path.
  put("wiki/raw/materials.md", note("Materials", "Timber and nails."));
  put("raw/materials.md", "Speaker 1: timber.\n");
  expect(openNote(vault, "raw/materials")).toMatchObject({ path: "wiki/raw/materials.md", text: note("Materials", "Timber and nails.") });
  expect(openRecord(vault, "raw/materials.md")).toEqual({ path: "raw/materials.md", text: "Speaker 1: timber.\n" });
  expect(refusal(() => openNote(vault, "life/nothing")).code).toBe("NOT_FOUND");
  // A read creates nothing, so a name no system could create is simply not there.
  expect(refusal(() => openNote(vault, "life/con")).code).toBe("NOT_FOUND");
  expect(refusal(() => openNote(vault, "life/what: next?")).code).toBe("NOT_FOUND");
  expect(refusal(() => openRecord(vault, "raw/texts/nothing")).code).toBe("NOT_FOUND");
  expect(refusal(() => openRecord(vault, "wiki/work/serials.md")).code).toBe("NOT_FOUND");
  expect(refusal(() => openNote(vault, "../../outside")).code).toBe("OUTSIDE_VAULT");
  writeFileSync(join(s.root, "secret.md"), "secret");
  symlinkSync(join(s.root, "secret.md"), join(vault, "wiki/work/link.md"));
  expect(refusal(() => openNote(vault, "work/link")).code).toBe("OUTSIDE_VAULT");
  // A record named without its extension is looked for in its own folder only, so a sealed folder beside it is no matter.
  mkdirSync(join(vault, "raw/sealed"));
  permissions(join(vault, "raw/sealed"), 0o000);
  try {
    expect(openRecord(vault, "raw/materials")).toEqual({ path: "raw/materials.md", text: "Speaker 1: timber.\n" });
  } finally {
    permissions(join(vault, "raw/sealed"), 0o755);
  }
});

test("[RC20] no matching note is an answer that says so, a question with no word or over the longest question is refused", () => {
  put("wiki/life/a.md", note("Attic", FILLER));
  const r = search(vault, "zeppelin");
  expect(r).toEqual({ hits: [], total: 0, more: 0, next: null, unread: [], partial: false });
  for (const q of [" ?! -- ", "❤️", "́"]) {
    const none = refusal(() => search(vault, q));
    expect(none.code).toBe("NO_WORD");
    expect(none.message).toContain("no word");
  }
  expect(refusal(() => search(vault, "a".repeat(2001))).code).toBe("BAD_SEARCH");
  expect(search(vault, "attic ".repeat(333)).total).toBe(1);
  settings({ longestQuestion: 5 });
  expect(refusal(() => search(vault, "attics")).code).toBe("BAD_SEARCH");
});

test("[RC16][RC25] 60 notes match: 15 return, or as many as asked up to 50, the answer says 45 more, and the next batch gives the next 15", () => {
  for (let i = 0; i < 60; i++) put(`wiki/finances/r-${String(i).padStart(2, "0")}.md`, note(`Receipt ${i}`, `${"receipt ".repeat(1 + (i % 4))}${FILLER}`));
  const first = search(vault, "receipt");
  expect(first.hits.length).toBe(15);
  expect(first.total).toBe(60);
  expect(first.more).toBe(45);
  expect(first.next).toBe(15);
  expect(search(vault, "receipt", { hits: 3 }).hits.length).toBe(3);
  expect(refusal(() => search(vault, "receipt", { hits: 51 })).code).toBe("BAD_SEARCH");
  expect(refusal(() => search(vault, "receipt", { hits: 0 })).code).toBe("BAD_SEARCH");
  const second = search(vault, "receipt", { offset: first.next! });
  expect(second.hits.length).toBe(15);
  expect(second.more).toBe(30);
  const whole = ids(search(vault, "receipt", { hits: 50 }));
  expect(whole.length).toBe(50);
  expect([...ids(first), ...ids(second)]).toEqual(whole.slice(0, 30));
  expect(new Set([...ids(first), ...ids(second)]).size).toBe(30);
  const last = search(vault, "receipt", { offset: 45 });
  expect(last.hits.length).toBe(15);
  expect(last.more).toBe(0);
  expect(last.next).toBeNull();
  expect(refusal(() => search(vault, "receipt", { offset: -1 })).code).toBe("BAD_SEARCH");
});

test("[RC24] a note in an area folder named raw opens by its ID, since no raw record has that path", () => {
  settings({ areaFolders: ["work", "health", "finances", "life", "raw"] });
  put("wiki/raw/materials.md", note("Materials", "Timber and nails."));
  expect(find("timber")).toEqual(["raw/materials"]);
  expect(openNamed(vault, "raw/materials").text).toBe(note("Materials", "Timber and nails."));
  put("raw/texts/2026-11-01-call-abc123.md", "A call.");
  expect(openNamed(vault, "raw/texts/2026-11-01-call-abc123").text).toBe("A call.");
  expect(refusal(() => openNamed(vault, "raw/nothing")).message).toStartWith("there is no raw record raw/nothing.");
});

test("[IG50][RC24] an Archive section's records are no finding and never searched, and each opens whole by its link", () => {
  const records = { "raw/transcripts/2026-10-01-build-log-a1b2c3.md": "Day one: the trellis went up.\n", "raw/texts/2026-10-05-meeting-d4e5f6.txt": "We chose cedar for the trellis.\n" };
  for (const [path, text] of Object.entries(records)) put(path, text);
  put("wiki/projects/garden-shed.md", ["---", "type: project", "summary: Building the garden shed.", "tags: [home]", "status: active",
    "owner: \"[[people/mara-lind]]\"", "updated: 2026-11-01", "---", "", "# Garden shed", "", "The shed is half built. [[people/mara-lind]]", "",
    "## Archive", "", "- [[raw/transcripts/2026-10-01-build-log-a1b2c3]]", "- [[raw/texts/2026-10-05-meeting-d4e5f6]]", ""].join("\n"));
  expect(see(vault, new Date(2026, 10, 12)).findings.filter((f) => f.about[0] === "projects/garden-shed")).toEqual([]);
  for (const o of [{}, { hits: 50, paragraphs: 5 }]) expect(search(vault, "trellis cedar", o).total).toBe(0);
  const links = ["raw/transcripts/2026-10-01-build-log-a1b2c3", "raw/texts/2026-10-05-meeting-d4e5f6"];
  expect(links.map((l) => openRecord(vault, l))).toEqual(Object.entries(records).map(([path, text]) => ({ path, text })));
});

test("[RC12] a shorter synonym inside a longer one still counts for its own group", () => {
  put(".imprnt/tags.md", "# Tags\n\n## Synonyms\n\n- insurance = coverage\n- car-insurance = motor-cover\n");
  put("wiki/life/a.md", note("Car insurance", "Annual premium 400 euros."));
  put("wiki/life/b.md", note("Coverage", "Placeholder."));
  put("wiki/life/c.md", note("Orchard", "Apple harvest."));
  expect(find("insurance")).toEqual(["life/a", "life/b"]);
});

test("[RC12] a synonym of two words is found only inside one title, name, tag or paragraph, never across their joins", () => {
  put(".imprnt/tags.md", "# Tags\n\n## Synonyms\n\n- wealth = net-worth\n");
  put("wiki/life/worth.md", note("Net", "Fishing tackle."));
  put("wiki/life/b.md", note("Balance", "wealth ledger"));
  put("wiki/life/c.md", ["---", "type: note", "summary: A note.", "tags: [net, worth]", "aliases: [Net, Worth]", "---", "", "# Crate", "", "Net\n\nworth", ""].join("\n"));
  expect(find("wealth")).toEqual(["life/b"]);
});

test("[RC12] synonym groups that share a folded tag are one group, whatever their order in the tag list", () => {
  for (const lines of [["- tax = levy", "- taxes = duty", "- café = coffee", "- cafe = espresso"], ["- cafe = espresso", "- café = coffee", "- taxes = duty", "- tax = levy"]]) {
    put(".imprnt/tags.md", `# Tags\n\n## Synonyms\n\n${lines.join("\n")}\n`);
    put("wiki/life/a.md", note("Memo", "taxes"));
    put("wiki/life/b.md", note("Memo", "orchard"));
    put("wiki/life/c.md", note("Memo", "A cup of coffee."));
    expect(find("duty")).toEqual(["life/a"]);
    expect(find("espresso")).toEqual(["life/c"]);
  }
});

test("[RC14] nearness lifts a note by at most its share of the score, so close words never outrank the better match", () => {
  const q = ["berlin", "apartment", "lease", "deposit", "landlord", "invoice", "refund", "deadline"];
  put("wiki/life/a.md", note(q.join(" "), q.map((w) => `${w} ${"detail ".repeat(25)}`).join("")));
  put("wiki/life/b.md", note("Scratchpad", `${q.join(" ")} ${"detail ".repeat(221)}`));
  expect(find(q.join(" "))).toEqual(["life/a", "life/b"]);
  // The lift of b is capped: never more than the nearness weight times its score without it.
  settings({ nearnessWeight: 0 });
  const plain = scoreOf(q.join(" "), "life/b");
  settings({ nearnessWeight: 0.35 });
  expect(scoreOf(q.join(" "), "life/b")).toBeLessThanOrEqual(plain * 1.35 + 1e-9);
});

test("[RC10] a word in the title is never held back by a long text, so the titled reference note beats a stub", () => {
  put("wiki/life/a.md", note("Memo", "Orion"));
  put("wiki/life/b.md", note("Orion", `The full account follows. ${"detail ".repeat(1000)}`));
  put("wiki/life/c.md", note("Misc", "background ".repeat(100)));
  expect(find("orion")).toEqual(["life/b", "life/a"]);
  for (let i = 0; i < 15; i++) put(`wiki/stubs/s${String(i).padStart(2, "0")}.md`, note("Memo", "Orion"));
  for (let i = 0; i < 20; i++) put(`wiki/misc/m${String(i).padStart(2, "0")}.md`, note("Misc", "background ".repeat(100)));
  expect(find("orion")[0]).toBe("life/b");
});

test("[RC10][RC09] tags are never held back by how many there are, a summary is held back by its length, and a word's count saturates once across the fields", () => {
  const with_ = (title: string, summary: string, tags: string) => ["---", "type: note", `summary: ${summary}`, `tags: [${tags}]`, "---", "", `# ${title}`, "", FILLER, ""].join("\n");
  put("wiki/life/t1.md", with_("Shed one", "A shed.", "garden"));
  put("wiki/life/t2.md", with_("Shed two", "A shed.", "garden, ladder, bicycles, chairs, spring, boards"));
  expect(scoreOf("garden", "life/t1")).toBeCloseTo(scoreOf("garden", "life/t2"), 9);
  put("wiki/life/s1.md", with_("Box one", "Quokka.", "home"));
  put("wiki/life/s2.md", with_("Box two", "Quokka, kept with the boards, the paint, the nails and the spare tiles of the roof.", "home"));
  expect(scoreOf("quokka", "life/s1")).toBeGreaterThan(scoreOf("quokka", "life/s2"));
  // A word in the title (3) and in the tags (2), nowhere else: one saturation of their sum, 5.
  put("wiki/life/w1.md", with_("Walnut", "A box.", "walnut"));
  const notes = 1 + 5; // the person's own note and the five above
  const rare = Math.log(1 + (notes - 1 + 0.5) / (1 + 0.5));
  expect(scoreOf("walnut", "life/w1")).toBeCloseTo((rare * 5 * 2.5) / (5 + 1.5), 9);
});

test("[RC13] a Hebrew or Arabic word keeps its marks: only the same written word finds it", () => {
  put("wiki/life/greeting.md", note("Greeting", "שָׁלוֹם and كَتَبَ"));
  expect(find("שָׁלוֹם")).toEqual(["life/greeting"]);
  expect(find("كَتَبَ")).toEqual(["life/greeting"]);
  expect(find("שלום")).toEqual([]);
  expect(find("كتب")).toEqual([]);
});

test("[RC13] English word forms fold by Porter2's first steps: exception words stay, ordinary inflections meet", () => {
  put("wiki/life/memo.md", note("Memo", "her ".repeat(8)));
  put("wiki/life/recipe.md", note("Recipe", `herring ${"detail ".repeat(30)}`));
  expect(find("herring")).toEqual(["life/recipe"]);
  put("wiki/life/cuisine.md", note("Cuisine", "Reis"));
  put("wiki/life/journey.md", note("Journey", `Reise ${"detail ".repeat(15)}`));
  expect(find("Reise")).toEqual(["life/journey"]);
});

test("[RC13] accents are ignored in Latin, Cyrillic and Greek letters, and ß matches ss", () => {
  put("wiki/life/a.md", note("Memo", "café Straße ёлка κόσμος йод"));
  put("wiki/life/b.md", note("Memo", "cafe Strasse елка κοσμος иод"));
  for (const q of ["café", "cafe", "Straße", "STRAẞE", "STRASSE", "ёлка", "елка", "κόσμος", "ΚΟΣΜΟΣ", "йод", "иод"]) expect(find(q)).toEqual(["life/a", "life/b"]);
});

test("[RC13] letters with a stroke and joined letters fold too: Lodz finds Łódź, Soren finds Søren", () => {
  put("wiki/life/a.md", note("Memo", "Łódź Søren Đorđe Ħamrun Ærø Œuvre"));
  put("wiki/life/b.md", note("Memo", "Lodz Soren Dorde Hamrun Aero Oeuvre"));
  for (const q of ["Lodz", "ŁÓDŹ", "Soren", "SØREN", "dorde", "Đorđe", "hamrun", "ħamrun", "aero", "ÆRØ", "oeuvre", "Œuvre"]) expect(find(q)).toEqual(["life/a", "life/b"]);
});

test("[RC12] phrases use the typed order and every same-group term scores only once", () => {
  for (const [word, other] of [["insurance", "coverage"], ["warranty", "protection"]]) {
    put(".imprnt/tags.md", `# Tags\n\n## Synonyms\n\n- ${word} = ${other}\n- ${word}-${other} = policy\n- car-${word} = motor-cover\n`);
    for (const [i, body] of ["Policy renewal.", "Motor cover renewal.", `${other} for the car.`].entries()) put(`wiki/life/unit-${i}.md`, note(`Unit ${i}`, body));
    for (const q of [`car ${word}`, `${other} car ${word}`, `${word} car ${word}`, `car ${word} ${other}`, `car ${other} ${word}`]) {
      const hits = find(q, { hits: 50 });
      expect(hits).toContain("life/unit-2");
      expect(hits.includes("life/unit-1")).toBe(q.includes(`car ${word}`));
      expect(hits.includes("life/unit-0")).toBe(q.includes(`${word} ${other}`));
    }
  }
});

for (const partialMatchShare of [0, 0.35, 1]) test(`[RC12] word-derived groups stay in the denominator at share ${partialMatchShare}`, () => {
  settings({ partialMatchShare });
  put(".imprnt/tags.md", "# Tags\n\n## Synonyms\n\n- insurance = coverage = insurance-coverage\n");
  put("wiki/life/car.md", note("Service", "Car maintenance."));
  put("wiki/life/policy.md", note("Policy", "Insurance renewal."));
  for (const id of ["life/car", "life/policy"]) {
    const base = scoreOf("car insurance", id);
    expect(find("car insurance coverage")).toContain(id);
    expect(scoreOf("car insurance coverage", id)).toBe(base);
    expect(scoreOf("car coverage insurance", id)).toBe(base);
  }
});

test("[RC12] a word-derived group remains required when its phrase uses other words", () => {
  put("wiki/life/car.md", note("Service", "Car maintenance."));
  put(".imprnt/tags.md", "# Tags\n\n## Synonyms\n\n- insurance = coverage\n");
  const before = scoreOf("car maintenance insurance motor protection", "life/car");
  put(".imprnt/tags.md", "# Tags\n\n## Synonyms\n\n- insurance = coverage = motor-protection\n");
  expect(scoreOf("car maintenance insurance motor protection", "life/car")).toBe(before);
});

for (const partialMatchShare of [0, 0.35, 1]) test(`[RC12] a same-group phrase adds no constituent coverage at share ${partialMatchShare}`, () => {
  settings({ partialMatchShare });
  put(".imprnt/tags.md", "# Tags\n\n## Synonyms\n\n- insurance = coverage = car-insurance\n");
  put("wiki/life/policy.md", note("Policy", "Insurance renewal."));
  put("wiki/life/car.md", note("Service", "Car maintenance."));
  for (const id of ["life/policy", "life/car"]) {
    expect(find("coverage car insurance")).toContain(id);
    expect(scoreOf("coverage car insurance", id)).toBe(scoreOf("coverage car", id));
  }
});

test("[RC12] a body-only phrase synonym and separate question words are both found and count once", () => {
  put(".imprnt/tags.md", "# Tags\n\n## Synonyms\n\n- net-worth = assets\n");
  put("wiki/life/fishing.md", note("Fishing equipment", "A fishing net and its worth.\n\n[[people/mara-lind]]"));
  put("wiki/life/finance.md", note("Annual finances", "Total assets in our household accounts.\n\n[[people/mara-lind]]"));
  expect(find("net worth").sort()).toEqual(["life/finance", "life/fishing"]);
  expect(scoreOf("net worth net worth", "life/finance")).toBe(scoreOf("net worth", "life/finance"));
});

for (const [label, groups] of Object.entries({
  ordinary: [["constructor", "constructors"], ["used", "use"], ["stringing", "string"], ["tied", "tie"], ["speeding", "speed"]],
  final: [["replaced", "replace"], ["purchased", "purchase"], ["received", "receive"], ["cancelled", "cancel"], ["headaches", "headache"], ["taxes", "tax"], ["matches", "match"]],
  undoubling: [["add", "added", "adding"], ["egg", "egged", "egging"], ["off", "offed", "offing"], ["hop", "hopped", "hopping"]],
  short: [["paste", "pasted", "pasting"], ["hope", "hoped", "hoping"], ["file", "filed", "filing"], ["emerge", "emerged", "emerging"], ["universe", "universes"]],
  exceptions: [["evening", "evenings"], ["vie", "vying", "vyings"], ["die", "dying", "dyings"], ["hie", "hying"], ["lie", "lying", "lyings"], ["tie", "tying", "tyings"], ["proceed", "proceeds", "proceeded", "proceeding"], ["exceed", "exceeded"], ["succeed", "succeeded"]],
})) test(`[RC13] published Porter2 ${label} word forms find every member of each pair`, () => {
  groups.forEach((group, i) => group.forEach((word, j) => put(`wiki/life/pair${i}-${j}.md`, note("Memo", word))));
  groups.forEach((group, i) => {
    const expected = group.map((_, j) => `life/pair${i}-${j}`).sort();
    for (const word of group) expect(find(word, { hits: 50 }).sort()).toEqual(expected);
  });
});

test("[RC13] published Porter2 keeps evening, past and guarded doubles apart from different words", () => {
  for (const [a, b] of [["news", "new"], ["care", "car"], ["plane", "plan"], ["hope", "hop"], ["add", "ad"], ["egg", "eg"], ["off", "of"], ["evening", "even"], ["paste", "past"], ["relational", "relation"], ["hopeful", "hope"], ["adoption", "adopt"]]) {
    put("wiki/life/a.md", note("Memo", a!));
    put("wiki/life/b.md", note("Memo", b!));
    expect(find(a!)).toEqual(["life/a"]);
    expect(find(b!)).toEqual(["life/b"]);
  }
});

test("[RC11] contractions of glue words drop out while a real word possessive still searches its stem", () => {
  put("wiki/life/plan.md", note("Plan", "The plan is ready."));
  for (const q of ["what's the plan", "it’s the plan"]) expect(scoreOf(q, "life/plan")).toBe(scoreOf("plan", "life/plan"));
  put("wiki/people/tom.md", note("Tom", "Tom builds furniture."));
  expect(find("Tom's")).toEqual(["people/tom"]);
});

test("[RC13][RC11] A'ja joins its apostrophe instead of becoming a glue word", () => {
  put("wiki/people/aja.md", note("Aja", "A'ja plays basketball."));
  put("wiki/life/plan.md", note("Plan", "A plan for Tuesday."));
  expect(find("A'ja")).toEqual(["people/aja"]);
});

test.skipIf(process.getuid?.() === 0)("[RC24][X05] an unreadable raw record is named with advice to restore permissions", () => {
  const path = "raw/texts/receipt-ab771a.md";
  put(path, "Receipt AB-771.");
  permissions(join(vault, path), 0);
  try {
    for (const name of [path, path.slice(0, -3)]) {
      const e = refusal(() => openRecord(vault, name));
      expect(e.code).toBe("VAULT_UNREADABLE");
      expect(e.message).toBe(`${path} cannot be read. Restore read permissions and try again.`);
    }
  } finally { permissions(join(vault, path), 0o644); }
});

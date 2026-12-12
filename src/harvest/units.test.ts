import { expect, test } from "bun:test";
import { plain, saved } from "../save/test-vault.ts";
import { openNote } from "../search/open.ts";
import { gitOut } from "../test-scratch.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRun, answerRun, endRun } from "../maintenance/run.ts";
import { undo } from "../undo/undo.ts";
import { useHarvest } from "./test-harvest.ts";

const k = useHarvest();
const base = plain("Boat");
const table = "\nWho | When\n--- | ---\n";
const cases = [
  ["line in another area and differently named note", base + "\nCanopy is canvas.\n", plain("Shelter") + "\nCanopy is canvas.\n", base],
  ["table with optional outer pipes", base + table + "| Plumber | Friday |\n", plain("Shelter") + table + "Plumber|Friday\n", base + table],
  ["individual list entry", plain("Boat", undefined, { aliases: ["Skiff", "Dinghy"] }), plain("Shelter", undefined, { aliases: ["Dinghy", "Tender"] }), base],
  ["whole field value moved to prose", plain("Boat", undefined, { summary: "Canvas canopy folds neatly." }), plain("Shelter") + "\nCanvas canopy folds neatly.\n", base],
] as const;

test.each(cases)("[HV40] removed units only block writes to the same note: %s", (_, changed, restored, before) => {
  saved(k.t.saveAs({ notes: [{ text: before, area: "life" }] }));
  const change = saved(k.t.saveAs({ notes: [k.t.upd("life/boat", changed)] }));
  undo(k.t.vault, change.commit!, new Date("2026-11-12T10:00:00Z"));
  const h = k.begin({ from: "2026-11-01" });
  const a = k.put(h, { notes: [{ text: restored, area: "health" }] });
  expect(a.leftOut.map((r) => r.code)).toEqual([]);
  k.ok(k.done(h));
  expect(k.t.has("wiki/health/shelter.md")).toBe(true);
  const later = k.begin({ from: "2026-11-01" });
  saved(k.put(later, { said: "2099-01-01T10:00:01Z", notes: [{ text: restored, area: "health" }] }));
  k.ok(k.done(later));
  expect(k.t.read("wiki/health/shelter.md")).toContain(restored.trim().split("\n").at(-1)!);
});

test("[HV40] added units count list entries and start never lists a retained entry", () => {
  const before = plain("Boat", undefined, { aliases: ["Skiff"], source: "Dinghy" });
  saved(k.t.saveAs({ notes: [{ text: before, area: "life" }] }));
  const change = saved(k.t.saveAs({ notes: [k.t.upd("life/boat", before.replace('["Skiff"]', '["Skiff","Dinghy"]'))] }));
  undo(k.t.vault, change.commit!);
  const h = k.begin();
  const listing = h.text.split("## What the person undid")[1]!.split("## The Vault Rules")[0]!;
  expect(listing).toContain('aliases: "Dinghy"');
  expect(listing).not.toContain('source: "Dinghy"');
  expect(listing).not.toContain("Skiff");
  expect(k.put(h, { notes: [k.t.upd("life/boat", before.replace('["Skiff"]', '["Skiff","Dinghy","Tender"]'))] }).leftOut).toHaveLength(1);
  saved(k.put(h, { notes: [k.t.upd("life/boat", before.replace('summary: "Boat, a note."', 'summary: "Dinghy"'))] }));
  k.ok(k.done(h));
  expect(k.t.field("wiki/life/boat.md", "aliases")).toEqual(["Skiff"]);
  expect(k.t.field("wiki/life/boat.md", "source")).toEqual(["Dinghy"]);
});

test.each([false, true])("[HV40][HV37] only added units are checked, including duplicate occurrences: %s", (duplicate) => {
  const before = base + (duplicate ? "\nCanopy is canvas.\n" : "") + "\nColour: blue (said 2026-11-01 by Mara Lind)\n";
  k.t.saveHeld({ notes: [{ text: before, area: "life" }] });
  const change = saved(k.t.saveAs({ notes: [k.t.upd("life/boat", before + "\nCanopy is canvas.\n")] }));
  undo(k.t.vault, change.commit!, new Date("2026-11-12T10:00:00Z"));
  const h = k.begin({ from: "2026-11-01" });
  expect(k.put(h, { notes: [k.t.upd("life/boat", before + "\nCanopy is canvas.\n")] }).leftOut).toHaveLength(1);
  saved(k.put(h, { said: "2099-01-01T10:00:01Z", notes: [k.t.upd("life/boat", before + "\nCanopy is canvas.\n")] }));
  k.ok(k.done(h));
  const next = k.begin({ from: "2026-11-01" });
  const a = k.put(next, { notes: [{ id: "life/boat", facts: [{ replaces: "Colour: blue", line: "Colour: green", said: "2099-01-01T10:00:02Z", by: "Mara Lind" }] }] });
  expect(a.leftOut).toEqual([]);
  saved(a);
  k.ok(k.done(next));
  expect(k.t.read("wiki/life/boat.md")).toContain("Colour: green");
});

test("[HV40] exact checks and start use the same Undo range", () => {
  saved(k.t.saveAs({ notes: [{ text: base, area: "life" }] }));
  const change = saved(k.t.saveAs({ notes: [k.t.upd("life/boat", base + "\nCanopy is canvas.\n")] }));
  undo(k.t.vault, change.commit!, new Date("2026-11-12T10:00:00Z"));
  const at = gitOut(k.t.vault, "log", "-1", "--format=%cI").trim();
  const h = k.begin({ from: new Date(Date.parse(at) + 1000).toISOString() });
  expect(h.text).not.toContain("Canopy is canvas.");
  saved(k.put(h, { notes: [{ id: "life/boat", text: base + "\nCanopy is canvas.\n", read: openNote(h.tree, "life/boat").fingerprint }] }));
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/boat.md")).toContain("Canopy is canvas.");
});

test("[HV40] units are whole values and lines, never matching words or number fragments", () => {
  saved(k.t.saveAs({ notes: [{ text: base, area: "life" }] }));
  const change = saved(k.t.saveAs({ notes: [k.t.upd("life/boat", base + "\nMast: 12 feet.\n")] }));
  undo(k.t.vault, change.commit!);
  const h = k.begin();
  const a = k.put(h, { notes: [{ text: plain("Shelter") + "\nHeight: 12 feet.\n", area: "health" }] });
  expect(a.leftOut).toEqual([]);
  saved(a);
  k.ok(k.done(h));
  expect(k.t.read("wiki/health/shelter.md")).toContain("Height: 12 feet.");
});

test.each([false, true])("[HV40] publication checks joined new-note units and keeps request restatements: %s", (restated) => {
  const h = k.begin({ from: "2026-11-01" });
  const notes = [{ text: plain("Shelter", "Canopy is canvas. [[people/mara-lind]]"), area: "life" }];
  const live = saved(k.t.saveAs({ notes, message: "Live shelter" }));
  if (restated) undo(k.t.vault, live.commit!, new Date("2026-11-12T10:00:00Z"));
  saved(k.put(h, { notes, message: "Harvest shelter", said: restated ? "2099-01-01" : "2026-11-12 09:00" }));
  if (!restated) undo(k.t.vault, live.commit!, new Date("2026-11-12T10:00:00Z"));
  const result = k.done(h);
  if (restated) k.ok(result); else expect(k.bad(result).reasons.join(" ")).toContain("A person undid");
  expect(k.t.has("wiki/life/shelter.md")).toBe(restated);
});

test("[HV40] an undone person and headings do not block an unrelated person with the same type and tag", () => {
  const first = saved(k.t.saveAs({ notes: [{ text: plain("Tom Berg", "## History\n\nTom repairs bicycles for [[people/mara-lind]].", { type: "person", role: "mechanic", tags: ["person"] }), area: "people" }] }));
  undo(k.t.vault, first.commit!);
  const h = k.begin();
  const listing = h.text.split("## What the person undid")[1]!.split("## The Vault Rules")[0]!;
  expect(listing).not.toContain(": History");
  saved(k.put(h, { said: "2020-01-01", notes: [{ text: plain("Lena Voss", "## History\n\nLena teaches painting for [[people/mara-lind]].", { type: "person", role: "teacher", tags: ["person"] }), area: "people" }] }));
  k.ok(k.done(h));
  expect(k.t.read("wiki/people/lena-voss.md")).toContain("Lena teaches painting for [[people/mara-lind]].");
});

test.each(["2026-11-12 10:00", "2026-11-12"])("[HV40] zoneless said and start points use local time: %s", (local) => {
  const at = new Date(local.length === 10 ? local + "T00:00:00" : local.replace(" ", "T") + ":00").getTime();
  const first = saved(k.t.saveAs({ notes: [{ text: base + "\nCanopy is canvas.\n", area: "life" }] }));
  undo(k.t.vault, first.commit!);
  const prior = process.env.GIT_COMMITTER_DATE;
  try {
    process.env.GIT_COMMITTER_DATE = new Date(at + 60_000).toISOString();
    gitOut(k.t.vault, "commit", "--amend", "--no-edit");
  } finally { if (prior === undefined) delete process.env.GIT_COMMITTER_DATE; else process.env.GIT_COMMITTER_DATE = prior; }
  const h = k.begin({ from: local });
  expect(h.text).toContain("Canopy is canvas.");
  expect(k.put(h, { said: local, notes: [{ text: base + "\nCanopy is canvas.\n", area: "life" }] }).leftOut).toHaveLength(1);
  const later = new Date(at + 120_000);
  const zoneless = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, "0")}-${String(later.getDate()).padStart(2, "0")} ${String(later.getHours()).padStart(2, "0")}:${String(later.getMinutes()).padStart(2, "0")}`;
  saved(k.put(h, { said: zoneless, notes: [{ text: base + "\nCanopy is canvas.\n", area: "life" }] }));
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/boat.md")).toContain("Canopy is canvas.");
});

test("[HV40] undoing a Maintenance move with a rewritten self-link allows retained body lines in another note", () => {
  mkdirSync(join(k.t.vault, "wiki/misc"));
  writeFileSync(join(k.t.vault, "wiki/misc/pancakes.md"), plain("Pancakes", "Mix flour and milk. See [[misc/pancakes]].\n\nServes four."));
  const r = startRun(k.t.vault);
  const judged = answerRun(r.run, { judgements: [{ candidate: "folder:wiki/misc", place: { "misc/pancakes": { area: "life" } } }] });
  if (judged.status !== "running") throw new Error(judged.text);
  const proposal = judged.proposals.find((p) => p.id.endsWith("-folder"))!;
  const answered = answerRun(r.run, { answers: [{ proposal: proposal.id, answer: "yes" }] });
  expect(answered.status).toBe("running");
  const moved = k.t.head();
  expect(endRun(r.run).status).toBe("done");
  expect(k.t.read("wiki/life/pancakes.md")).toContain("[[life/pancakes]]");
  undo(k.t.vault, moved);
  expect(k.t.read("wiki/misc/pancakes.md")).toContain("[[misc/pancakes]]");
  expect(k.t.read("wiki/misc/pancakes.md")).toContain("Serves four.");
  const h = k.begin();
  const listing = h.text.split("## What the person undid")[1]!.split("## The Vault Rules")[0]!;
  expect(listing).toContain("No note lines or field values removed.");
  const result = k.put(h, { notes: [{ text: plain("Breakfast", "Serve oatmeal for [[people/mara-lind]].\n\nServes four."), area: "life" }] });
  expect(result.leftOut).toEqual([]);
  saved(result);
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/breakfast.md")).toContain("Serves four.");
});

test("[HV40] a heading-shaped frontmatter value is still matched in its own field", () => {
  saved(k.t.saveAs({ notes: [{ text: base, area: "life" }] }));
  const changed = base.replace('summary: "Boat, a note."', "summary: |\n  # Canvas canopy");
  const first = saved(k.t.saveAs({ notes: [k.t.upd("life/boat", changed)] }));
  undo(k.t.vault, first.commit!);
  const h = k.begin();
  expect(k.put(h, { notes: [k.t.upd("life/boat", changed)] }).leftOut.map((r) => r.code)).toEqual(["HARVEST_UNDONE"]);
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/boat.md")).toBe(base);
});

 test.each(["| Item | Cost |\n| --- | --- |\n| Hotel | 300 EUR |", "---", "Owner: [[people/mara-lind]]"])("[HV40] unrelated notes may share table separators, rule lines and owners: %s", (line) => {
  const first = saved(k.t.saveAs({ notes: [{ text: plain("Booking") + "\n" + line + "\n", area: "life" }] }));
  undo(k.t.vault, first.commit!);
  const h = k.begin();
  const next = line.startsWith("| Item") ? "| Date | Animal |\n| --- | --- |\n| 3 May | Cat |" : line;
  const a = k.put(h, { said: "2020-01-01", notes: [{ text: plain("Vet") + "\n" + next + "\n", area: "health" }] });
  expect(a.leftOut).toEqual([]);
  saved(a);
  k.ok(k.done(h));
  expect(k.t.read("wiki/health/vet.md")).toContain(next);
});

test.each(["body", "field"])("[HV40] an unchanged shared unit in another changed note cannot take the removed unit's identity: %s", (kind) => {
  const boat = plain("Boat");
  const line = "Canopy is canvas.";
  const shelter = kind === "body" ? plain("Shelter") + `\n${line}\n` : plain("Shelter", undefined, { tags: ["home", "canvas"] });
  const changed = kind === "body" ? boat + `\n${line}\n` : boat.replace('["home"]', '["home","canvas"]');
  saved(k.t.saveAs({ notes: [{ text: boat, area: "life" }, { text: shelter, area: "life" }] }));
  const first = saved(k.t.saveAs({ notes: [k.t.upd("life/boat", changed), k.t.upd("life/shelter", shelter + "\nDoor faces north.\n")] }));
  undo(k.t.vault, first.commit!);
  const h = k.begin();
  const label = kind === "body" ? line : 'tags: "canvas"';
  const listing = h.text.split("## What the person undid")[1]!.split("## The Vault Rules")[0]!;
  expect(listing).toContain(`wiki/life/boat.md: ${label}`);
  expect(listing).not.toContain(`wiki/life/shelter.md: ${label}`);
  expect(k.put(h, { notes: [k.t.upd("life/boat", changed)] }).leftOut).toHaveLength(1);
  k.ok(k.done(h));
  expect(k.t.read("wiki/life/boat.md")).toBe(boat);
});

import { readRecord } from "./record.ts";
import { expect, test } from "bun:test";
import { see } from "../check/findings.ts";
import { makeSmall } from "./change.ts";
import { linksIn, parseNote } from "../notes/note.ts";
import { MARA, note, NOW, plain } from "../save/test-vault.ts";
import { undo } from "../undo/undo.ts";
import { linkFirst } from "./links.ts";
import { later, LONG, useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

const person = (title: string, role = "friend", extra: Record<string, string | string[]> = {}) =>
  note({ type: "person", role, summary: `${title}, a ${role}.`, tags: ["people"], ...extra }, title, `Knows ${MARA}.`);

test("[VU50][VU04][VU23] a summary over the limit is asked about with no body, its new one goes in as a small fix, and the Undo tool restores the note", () => {
  const before = plain("Boiler", `Service code: BX-4471. ${MARA}`, { summary: LONG });
  k.put("wiki/life/boiler.md", before);
  const s = k.start();
  expect(k.cand(s, "summary:life/boiler")).toEqual({
    id: "summary:life/boiler", kind: "summary", question: "The summary of Boiler is too long. Write one of at most 300 characters on one line.",
    notes: [{ id: "life/boiler", title: "Boiler", summary: LONG }],
  });
  const after = k.judge(s, [{ candidate: "summary:life/boiler", summary: "The boiler and its yearly service." }]);
  expect([after.fixed.map((f) => f.key), after.proposals, after.candidates]).toEqual([["summary:life/boiler"], [], []]);
  // Nothing reaches the vault before the run ends (VU09).
  expect(k.t.read("wiki/life/boiler.md")).toBe(before);
  const end = k.done(k.end(after));
  const note = parseNote(k.t.read("wiki/life/boiler.md"));
  expect([note.fields.summary, note.body]).toEqual(["The boiler and its yearly service.", parseNote(before).body]);
  undo(k.t.vault, end.changes[0]!.commit!);
  expect(k.t.read("wiki/life/boiler.md")).toBe(before);
});

test("[VU50] a new summary that is empty, too long or on two lines is refused, and its question stays open", () => {
  k.put("wiki/life/boiler.md", plain("Boiler", undefined, { summary: LONG }));
  let s = k.start();
  for (const summary of ["  ", "two\nlines", LONG]) {
    s = k.judge(s, [{ candidate: "summary:life/boiler", summary }]);
    expect(s.refused.map((r) => r.why)).toEqual([["The note has no summary, or a summary longer than the longest summary, 300 characters on one line."]]);
    expect([s.fixed, s.candidates.map((c) => c.id)]).toEqual([[], ["summary:life/boiler"]]);
  }
});

test("[VU35][VU26] a small fix the person undid is not asked for again while the summary is unchanged; a change to it brings the question back", () => {
  k.put("wiki/life/boiler.md", plain("Boiler", undefined, { summary: LONG }));
  const first = k.done(k.end(k.judge(k.start(), [{ candidate: "summary:life/boiler", summary: "The boiler." }])));
  undo(k.t.vault, first.changes[0]!.commit!);
  const again = k.start(later(10));
  expect(again.candidates).toEqual([]);
  k.done(k.end(again, 11));
  k.put("wiki/life/boiler.md", plain("Boiler", undefined, { summary: `${LONG} more` }));
  expect(k.start(later(20)).candidates.map((c) => c.id)).toEqual(["summary:life/boiler"]);
});

test("[VU13] a second title becomes a heading, and the sections under it go one level down with it", () => {
  k.put("wiki/life/bike.md", plain("Bike", `Of ${MARA}.\n\n# Repairs\n\n## Brakes\n\nNew pads.`));
  const s = k.start();
  expect(s.fixed.map((f) => f.key)).toEqual(["heading:life/bike"]);
  k.done(k.end(s));
  expect(k.t.read("wiki/life/bike.md")).toContain(`# Bike\n\nOf ${MARA}.\n\n## Repairs\n\n### Brakes\n\nNew pads.`);
});

for (const table of ["| Person | Time |\n| --- | --- |\n| Bo | 17:30 |", "Person | Time\n--- | ---\nBo | 17:30", "> | Person |\n> | --- |\n> Bo"])
test(`[IG16] a name linked inside a table keeps its cells: ${JSON.stringify(table)}`, () => {
  expect(linkFirst(table, "Bo", "people/bo")).toBe(table.replace("Bo", "[[people/bo\\|Bo]]"));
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
  const repaired = end.changes.filter((c) => c.key.startsWith("link:life/party:")).at(-1)!;
  undo(k.t.vault, repaired.commit!);
  const again = k.start(later(10));
  expect(again.fixed).toEqual([]);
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

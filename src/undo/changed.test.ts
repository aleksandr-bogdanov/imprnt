import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MARA, note, saved, testVault, withZone, type TestVault } from "../save/test-vault.ts";
import { gitOut } from "../test-scratch.ts";
import { changedBy } from "./changed.ts";
import { RULES_FILE } from "../rules/change.ts";
import { readUnits } from "../maintenance/loss.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const med = (status: string, body: string) =>
  note({ type: "thing", summary: "A daily medicine.", tags: ["medicine"], kind: "med", owner: MARA, status }, "Ramipril", body);
const CLI = join(import.meta.dir, "..", "cli", "main.ts");
const cli = (...args: string[]) => Bun.spawnSync([process.execPath, CLI, ...args, "--vault", t.vault], { env: { PATH: process.env.PATH ?? "", HOME: t.s.root }, stdout: "pipe", stderr: "pipe" });
const byHand = (path: string, text: string, message = "Written outside the Save tool") => {
  writeFileSync(join(t.vault, path), text);
  gitOut(t.vault, "add", "-A");
  gitOut(t.vault, "commit", "-qm", message);
  return t.head();
};
const dose = (from: string, to: string, said: string) => ({ id: "things/ramipril", facts: [{ replaces: `Dose: ${from}`, line: `Dose: ${to}`, said, by: "Dr Rossi" }] });

test("[X32] what a turn's commits changed: each note new, changed or removed, the words a change took out, and each fact with its old value next to the new", () => {
  t.saveHeld({ notes: [{ text: med("50 mg daily", `For ${MARA}.\n\n- Dose: 50 mg daily (said 2026-10-01 by Dr Rossi)\n- Pharmacy: Corner Street\n\nTaken in the morning with water, never with grapefruit juice.`) }] });
  saved(t.saveAs({ notes: [{ text: note({ type: "note", summary: "A note.", tags: ["home"] }, "Old list", `Of ${MARA}.`), area: "life" }] }));
  const start = t.head();
  const one = saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "Dose: 50 mg daily", line: "Dose: 75 mg daily", said: "2026-11-12 09:30", by: "Dr Rossi", field: "status", value: "75 mg daily" }] }] })).commit!;
  const two = saved(t.saveAs({ notes: [{ text: note({ type: "note", summary: "The rent.", tags: ["home"] }, "Rent", `Of ${MARA}.\n\n- Amount: 900 euro\n- Due: the 3rd\n- Paid by: ${MARA}`), area: "life" }] })).commit!;
  // Prose cut down around the Save tool.
  const three = byHand("wiki/things/ramipril.md", t.read("wiki/things/ramipril.md").replace("Taken in the morning with water, never with grapefruit juice.", "Taken in the morning."));
  gitOut(t.vault, "rm", "-q", "wiki/life/old-list.md");
  gitOut(t.vault, "commit", "-qm", "removed");
  const four = t.head();
  const r = changedBy(t.vault, [two, four, one, three]);
  expect(r.notes.map((n) => [n.title, n.change, n.shared]).sort()).toEqual([["Old list", "removed", false], ["Ramipril", "changed", false], ["Rent", "new", false]]);
  // Six words of prose went ("with water, never with grapefruit juice"); the replaced dose is struck through, not gone.
  expect(r.notes.find((n) => n.title === "Ramipril")!.removed).toBe(6);
  expect(r.facts).toContainEqual({ note: "Ramipril", fact: "status", was: "50 mg daily", now: "75 mg daily" });
  expect(r.facts).toContainEqual({ note: "Ramipril", fact: "Dose", was: "50 mg daily", now: "75 mg daily" });
  expect(r.facts).toContainEqual({ note: "Rent", fact: "Amount", was: null, now: "900 euro" });
  // A link is read as the note it names, never as its ID.
  expect(r.facts).toContainEqual({ note: "Rent", fact: "Paid by", was: null, now: "Mara Lind" });
  // The pharmacy did not change, and nothing about the note's shape is a fact.
  expect(r.facts.some((f) => f.now.includes("Corner Street") || f.fact === "summary" || f.fact === "tags")).toBe(false);
  expect(changedBy(t.vault, [start]).notes.map((n) => n.title)).not.toContain("Rent");
  // The CLI answers the same, as JSON; a commit not of the vault is refused.
  const out = cli("changes", one, two, "--json");
  expect(out.exitCode).toBe(0);
  expect(JSON.parse(out.stdout.toString()).facts).toContainEqual({ note: "Rent", fact: "Amount", was: null, now: "900 euro" });
  const bad = cli("changes", "abcdef1");
  expect(bad.exitCode).not.toBe(0);
  expect(bad.stderr.toString()).toContain("UNKNOWN_COMMIT");
});

test("[X32] a fact a turn changed twice is one change from the value before the turn to the last; a note made and changed in one turn is new", () => {
  t.saveHeld({ notes: [{ text: med("50 mg daily", `For ${MARA}.\n\n- Dose: 50 mg (said 2026-10-01 by Dr Rossi)`) }] });
  const a = saved(t.saveAs({ notes: [dose("50 mg", "75 mg", "2026-11-01")] })).commit!;
  const b = saved(t.saveAs({ notes: [dose("75 mg", "100 mg", "2026-11-05")] })).commit!;
  expect(changedBy(t.vault, [a, b]).facts).toEqual([{ note: "Ramipril", fact: "Dose", was: "50 mg", now: "100 mg" }]);
  // Both replacements in one save, one commit.
  t.saveHeld({ notes: [{ text: med("1", `For ${MARA}.\n\n- Pills: 1 (said 2026-10-01 by Dr Rossi)`).replace("Ramipril", "Aspirin") }] });
  const both = saved(t.saveAs({ notes: [{ id: "things/aspirin", facts: [
    { replaces: "Pills: 1", line: "Pills: 2", said: "2026-11-01", by: "Dr Rossi" },
    { replaces: "Pills: 2", line: "Pills: 3", said: "2026-11-02", by: "Dr Rossi" },
  ] }] })).commit!;
  expect(changedBy(t.vault, [both]).facts).toEqual([{ note: "Aspirin", fact: "Pills", was: "1", now: "3" }]);
  // Made, then changed in the same turn: new, with its last value.
  const made = t.saveHeld({ notes: [{ text: note({ type: "note", summary: "x", tags: ["home"] }, "Bike", `Of ${MARA}.\n\n- Gears: 7 (said 2026-11-01 by Mara Lind)`), area: "life" }] }).commit!;
  const again = saved(t.saveAs({ notes: [{ id: "life/bike", facts: [{ replaces: "Gears: 7", line: "Gears: 21", said: "2026-11-02", by: "Mara Lind" }] }] })).commit!;
  const r = changedBy(t.vault, [made, again]);
  expect(r.notes.map((n) => [n.title, n.change])).toEqual([["Bike", "new"]]);
  // A new note's every line of words is new, its heading not.
  expect(r.facts).toEqual([{ note: "Bike", fact: null, was: null, now: "Of Mara Lind." }, { note: "Bike", fact: "Gears", was: null, now: "21" }]);
});

test("[X32] a fact in a plain line, with no list mark, and a table's only row are facts; the header and its separator are none", () => {
  t.saveHeld({ notes: [{ text: med("50 mg", `For ${MARA}.\n\nDose: 50 mg (said 2026-10-01 by Dr Rossi)`) }] });
  const prose = saved(t.saveAs({ notes: [dose("50 mg", "75 mg", "2026-11-01")] })).commit!;
  expect(changedBy(t.vault, [prose]).facts).toEqual([{ note: "Ramipril", fact: "Dose", was: "50 mg", now: "75 mg" }]);
  const table = t.saveHeld({ notes: [{ text: note({ type: "note", summary: "x", tags: ["home"] }, "Meters", `Of ${MARA}.\n\n| Meter | Reading |\n|---|---|\n| Water | 120 (said 2026-10-01 by Mara Lind) |`), area: "life" }] }).commit!;
  expect(changedBy(t.vault, [table]).facts).toEqual([{ note: "Meters", fact: null, was: null, now: "Of Mara Lind." }, { note: "Meters", fact: null, was: null, now: "Water | 120" }]);
  const row = saved(t.saveAs({ notes: [{ id: "life/meters", facts: [{ replaces: "| Water | 120 |", line: "| Water | 135 |", said: "2026-11-02", by: "Mara Lind" }] }] })).commit!;
  expect(changedBy(t.vault, [row]).facts).toEqual([{ note: "Meters", fact: null, was: "Water | 120", now: "Water | 135" }]);
});

test("[X32] a row the same as one the note holds already is a fact of its own: a second payment the same day shows as added, and one of two taken out again is no fact of the turn's", () => {
  saved(t.saveAs({ notes: [{ text: note({ type: "note", summary: "x", tags: ["home"] }, "Cash", `Of ${MARA}.\n\n| Date | Euro | How |\n|---|---|---|\n| 2026-12-12 | 10 | cash |`), area: "life" }] }));
  const again = byHand("wiki/life/cash.md", `${t.read("wiki/life/cash.md").replace(/\n$/, "")}\n| 2026-12-12 | 10 | cash |\n`);
  expect(changedBy(t.vault, [again]).facts).toEqual([{ note: "Cash", fact: null, was: null, now: "2026-12-12 | 10 | cash" }]);
  // The same turn takes one of the two out again, and writes a line: the payment it added and took out is none of its facts.
  const gone = byHand("wiki/life/cash.md", t.read("wiki/life/cash.md").replace("| 2026-12-12 | 10 | cash |\n", "").replace(`Of ${MARA}.`, `Of ${MARA}.\n\nKept in the kitchen tin.`));
  expect(changedBy(t.vault, [again, gone]).facts).toEqual([{ note: "Cash", fact: null, was: null, now: "Kept in the kitchen tin." }]);
});

test("[X32] a struck line with the same words as a current one stays the old line it was: a step that only writes a new line shows only that line", () => {
  saved(t.saveAs({ notes: [{ text: note({ type: "note", summary: "x", tags: ["home"] }, "Cash", `Of ${MARA}.\n\n| Date | Euro | How |\n|---|---|---|\n| 2026-12-12 | 10 | cash |`), area: "life" }] }));
  saved(t.saveAs({ notes: [{ id: "life/cash", facts: [{ replaces: "| 2026-12-12 | 10 | cash |", line: "| 2026-12-12 | 12 | cash |", said: "2026-12-12", by: "Mara Lind", current: "new" }] }] }));
  // Another payment of 10 the same day, written as the struck one read.
  byHand("wiki/life/cash.md", `${t.read("wiki/life/cash.md").replace(/\n$/, "")}\n| 2026-12-12 | 10 | cash |\n`);
  const body = t.read("wiki/life/cash.md");
  expect(body).toContain("| ~~2026-12-12~~ | ~~10~~ | ~~cash~~ (replaced by [[");
  const step = byHand("wiki/life/cash.md", body.replace(`Of ${MARA}.`, `Of ${MARA}.\n\nKept in the kitchen tin.`));
  expect(changedBy(t.vault, [step]).facts).toEqual([{ note: "Cash", fact: null, was: null, now: "Kept in the kitchen tin." }]);
});

test("[X32] a commit between two of the turn's that is not the turn's, such as another chat's, is never counted; a line changed by hand is new, since only Save's mark says which line replaced which", () => {
  saved(t.saveAs({ notes: [{ text: note({ type: "note", summary: "x", tags: ["home"] }, "Car", `Of ${MARA}.\n\n- Tyres: summer\n- Oil: 5W-30`), area: "life" }] }));
  const a = byHand("wiki/life/car.md", t.read("wiki/life/car.md").replace("- Tyres: summer", "- Tyres: winter"));
  byHand("wiki/life/car.md", t.read("wiki/life/car.md").replace("- Oil: 5W-30", "- Oil: 0W-20"), "another chat");
  const c = byHand("wiki/life/car.md", `${t.read("wiki/life/car.md")}- Wipers: new\n`);
  expect(changedBy(t.vault, [a, c]).facts).toEqual([{ note: "Car", fact: "Tyres", was: null, now: "winter" }, { note: "Car", fact: "Wipers", was: null, now: "new" }]);
});

test("[X32] any line Save replaced shows its old value, a sentence with no name or stamp included, and the line that took its place is the one Save's mark names, never a link inside the fact", () => {
  saved(t.saveAs({ notes: [{ text: med("daily", `For ${MARA}.\n\nTake one tablet daily.\n\n- Follow [[things/ramipril#^morning]] first\n- Morning: with water ^morning`) }] }));
  const prose = saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "Take one tablet daily.", line: "Take two tablets daily.", said: "2026-11-02", by: "Dr Rossi", current: "new" }] }] })).commit!;
  expect(changedBy(t.vault, [prose]).facts).toEqual([{ note: "Ramipril", fact: null, was: "Take one tablet daily.", now: "Take two tablets daily." }]);
  const linked = saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "Follow [[things/ramipril#^morning]] first", line: "Follow the leaflet first", said: "2026-11-03", by: "Dr Rossi", current: "new" }] }] })).commit!;
  expect(t.read("wiki/things/ramipril.md")).toMatch(/~~Follow \[\[things\/ramipril#\^morning\]\] first~~ \(replaced by \[\[#\^/);
  expect(changedBy(t.vault, [linked]).facts).toEqual([{ note: "Ramipril", fact: null, was: "Follow Ramipril first", now: "Follow the leaflet first" }]);
});

test("[X32] Save's marks decide whatever the line's form: a heading Save replaced shows its old value, and a fact Save added already struck beneath the one the note holds shows as added, with that status", () => {
  saved(t.saveAs({ notes: [{ text: med("50 mg", `For ${MARA}.\n\n## Dose: 50 mg\n\nTaken daily.`) }] }));
  const heading = saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "## Dose: 50 mg", line: "## Dose: 75 mg", said: "2026-11-01", by: "Dr Rossi", current: "new" }] }] })).commit!;
  expect(t.read("wiki/things/ramipril.md")).toContain("~~## Dose: 50 mg~~ (replaced by [[#^");
  expect(changedBy(t.vault, [heading]).facts).toEqual([{ note: "Ramipril", fact: "Dose", was: "50 mg", now: "75 mg" }]);
  t.saveHeld({ notes: [{ text: med("75 mg", `For ${MARA}.\n\n- Pills: 2 (said 2026-11-01 by Dr Rossi)`).replace("Ramipril", "Aspirin") }] });
  const older = saved(t.saveAs({ notes: [{ id: "things/aspirin", facts: [{ replaces: "Pills: 2", line: "Pills: 1", said: "2026-10-01", by: "Dr Rossi" }] }] })).commit!;
  expect(t.read("wiki/things/aspirin.md")).toContain("- ~~Pills: 1 (said 2026-10-01 by Dr Rossi)~~ (replaced by [[#^");
  expect(changedBy(t.vault, [older]).facts).toEqual([{ note: "Aspirin", fact: "Pills", was: null, now: "1", older: true }]);
  // Read again by a later turn, the line already struck before it is no change of that turn.
  const later = byHand("wiki/things/aspirin.md", `${t.read("wiki/things/aspirin.md")}\n- Box: 30\n`);
  expect(changedBy(t.vault, [later]).facts).toEqual([{ note: "Aspirin", fact: "Box", was: null, now: "30" }]);
});

test("[X32][SZ37] a struck line that starts with a tilde reads as the line it replaced: its old value next to the new, never the escape Save wrote", () => {
  saved(t.saveAs({ notes: [{ text: note({ type: "note", summary: "The boiler.", tags: ["home"] }, "Boiler", `Of ${MARA}.\n\n~2 hours per service\n\n- Service: 3 hours`), area: "life" }] }));
  const changed = saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [{ replaces: "~2 hours per service", line: "3 hours per service", said: "2026-11-12", by: "Mara Lind", current: "new" }] }] })).commit!;
  expect(t.read("wiki/life/boiler.md")).toContain("~~\\~2 hours per service~~ (replaced by");
  expect(changedBy(t.vault, [changed]).facts).toEqual([{ note: "Boiler", fact: null, was: "~2 hours per service", now: "3 hours per service" }]);
  const older = saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [{ replaces: "Service: 3 hours", line: "- ~2 hours", said: "2026-10-01", by: "Mara Lind", current: "old" }] }] })).commit!;
  expect(JSON.stringify(changedBy(t.vault, [older]).facts)).not.toContain("\\\\~");
  // Maintenance and a harvest's Undo list read the same text.
  const units = readUnits(t.read("wiki/life/boiler.md"), true).map((u) => u.text);
  expect(units).toContain("~2 hours per service");
  expect(units.join("\n")).not.toContain("\\~");
});

test("[X32] a fact a turn added and then took out again is no fact of the turn's", () => {
  saved(t.saveAs({ notes: [{ text: note({ type: "note", summary: "x", tags: ["home"] }, "Shed", `Of ${MARA}.\n\n- Lock: red`), area: "life" }] }));
  const added = byHand("wiki/life/shed.md", `${t.read("wiki/life/shed.md")}- Access: open\n`);
  const out = byHand("wiki/life/shed.md", t.read("wiki/life/shed.md").replace("- Access: open\n", "- Count: 1\n"));
  expect(changedBy(t.vault, [added, out]).facts).toEqual([{ note: "Shed", fact: "Count", was: null, now: "1" }]);
});

test("[X32] the words a change took out are counted with Save's marks and stamps gone first: a mark's own words never stand in for a word taken out", () => {
  t.saveHeld({ notes: [{ text: med("50 mg", `For ${MARA}.\n\n- Dose: 50 mg (said 2026-10-01 by Dr Rossi)\n\nTaken by mouth.`) }] });
  const text = t.read("wiki/things/ramipril.md")
    .replace("- Dose: 50 mg (said 2026-10-01 by Dr Rossi)", "- ~~Dose: 50 mg (said 2026-10-01 by Dr Rossi)~~ (replaced by [[#^f1a2b3c]])\n- Dose: 75 mg (said 2026-11-01 by Dr Rossi) ^f1a2b3c")
    .replace("Taken by mouth.", "Taken mouth.");
  const r = changedBy(t.vault, [byHand("wiki/things/ramipril.md", text)]);
  expect(r.notes.map((n) => [n.title, n.removed])).toEqual([["Ramipril", 1]]);
  expect(r.facts).toContainEqual({ note: "Ramipril", fact: "Dose", was: "50 mg", now: "75 mg" });
});

test("[X32] the zone's rules, raw records and files are no notes of a turn's change", () => {
  const zone = withZone(t);
  mkdirSync(join(zone, "_raw"));
  writeFileSync(join(zone, "_raw", "letter.md"), "- Account: 12345\n");
  writeFileSync(join(zone, "_rules.md"), "Changed rules.\n");
  writeFileSync(join(zone, "boiler.md"), note({ type: "note", summary: "x", tags: ["home"] }, "Boiler", "- Pressure: 1.4 bar"));
  gitOut(zone, "add", "-A");
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "commit", "-qm", "by hand");
  const r = changedBy(t.vault, [gitOut(zone, "rev-parse", "HEAD").trim()]);
  expect(r.notes.map((n) => [n.id, n.change, n.shared])).toEqual([["household/boiler", "new", true]]);
  expect(r.facts.map((f) => f.now)).toEqual(["1.4 bar"]);
});

test("[X32] Vault Check with --json commits what was written around Core's tools in the vault and in the zone's copy, and names each finding's kind and what it is about in a reader's words, with its details", () => {
  const zone = withZone(t);
  writeFileSync(join(t.vault, "wiki", "around.md"), note({ type: "note", summary: "x", tags: ["home"] }, "Around", "Links [[people/nobody]]."));
  writeFileSync(join(zone, "shed.md"), note({ type: "note", summary: "x", tags: ["home"] }, "Shed", "No links."));
  writeFileSync(join(zone, "_rules.md"), "Rules changed by hand.\n");
  // Details a reader needs: why frontmatter does not read, what a shape misses, and a rule's own words, a "/" in them too.
  writeFileSync(join(t.vault, "wiki", "broken.md"), "---\ntype: [unclosed\n---\n\n# Broken\n");
  writeFileSync(join(t.vault, "wiki", "bill.md"), note({ type: "note", summary: "x", tags: ["transaction"] }, "Bill", `Of ${MARA}.`));
  writeFileSync(join(t.vault, RULES_FILE), `${t.read(RULES_FILE)}\n## Note shapes\n\n- A note tagged transaction needs an amount.\n- Every note/record is kind.\n`);
  const memory = join(t.s.root, ".claude", "projects", "scratch", "memory");
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, "one.md"), "Invented test memory.");
  const out = cli("check", "--json");
  const c = JSON.parse(out.stdout.toString());
  expect(c.around).toHaveLength(2);
  expect(c.findings).toContainEqual(expect.objectContaining({ kind: "model-memory", details: { engine: "Claude Code", count: 1 } }));
  expect(changedBy(t.vault, c.around).notes.map((n) => [n.title, n.change, n.shared]).sort()).toEqual([["Around", "new", false], ["Bill", "new", false], ["Broken", "new", false], ["Shed", "new", true]]);
  // The zone's rules, which change only on the Board, are never committed by it.
  expect(gitOut(zone, "status", "--porcelain")).toContain("_rules.md");
  expect(gitOut(zone, "log", "-1", "--format=%an")).toBe("Mara Lind\n");
  expect(c.findings).toContainEqual({ kind: "broken-link", key: "broken-link\naround\npeople/nobody", names: ["Around", "nobody"] });
  expect(c.findings).toContainEqual({ kind: "unlinked", key: "unlinked\nhousehold/shed", names: ["Shed"] });
  expect(c.findings.find((f: { kind: string }) => f.kind === "unparsed").details.reason).toBeString();
  expect(c.findings).toContainEqual({ kind: "shape", key: "shape\nbill\nA note tagged transaction needs an amount.", names: ["Bill", "A note tagged transaction needs an amount."], details: { missing: ["amount"] } });
  expect(c.findings).toContainEqual(expect.objectContaining({ kind: "shape-unread", names: ["rules", "Every note/record is kind."] }));
  // Nothing more to commit: a second check commits nothing around Core.
  expect(JSON.parse(cli("check", "--json").stdout.toString()).around).toEqual([]);
});

test("[X32][SZ07] the zone's audit stages as the vault's does: a note its ignore rules hide is committed, and its rules never, staged before or not", () => {
  const zone = withZone(t);
  writeFileSync(join(zone, ".gitignore"), "hidden-*.md\n");
  gitOut(zone, "add", ".gitignore");
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "commit", "-qm", "ignore");
  writeFileSync(join(zone, "hidden-shed.md"), note({ type: "note", summary: "x", tags: ["home"] }, "Hidden shed", "No links."));
  writeFileSync(join(zone, "_rules.md"), "Rules staged by hand.\n");
  gitOut(zone, "add", "_rules.md");
  const c = JSON.parse(cli("check", "--json").stdout.toString());
  expect(changedBy(t.vault, c.around).notes.map((n) => n.title)).toEqual(["Hidden shed"]);
  expect(gitOut(zone, "show", "--name-only", "--format=", "HEAD").trim()).toBe("hidden-shed.md");
  expect(gitOut(zone, "diff", "--cached", "--name-only")).toBe("_rules.md\n");
});

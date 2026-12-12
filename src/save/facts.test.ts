import { afterEach, beforeEach, expect, test } from "bun:test";
import { markdownLines, parseNote } from "../notes/note.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { applyFacts, dropped, isReplaced, lineFact, markTold } from "./facts.ts";
import { MARA, note, plain, refused, saved, testVault, type TestVault } from "./test-vault.ts";
import { REASONS } from "./reasons.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const med = (status: string, body: string) =>
  note({ type: "thing", summary: "A daily medicine.", tags: ["medicine"], kind: "med", owner: MARA, status }, "Ramipril", body);
const plumber = (line: string) => note({ type: "note", summary: "The plumber's visit.", tags: ["home"] }, "Plumber", `For ${MARA}.\n\n- ${line}`);

test("[IG13][X17] a new dose: the frontmatter holds it, and the old line stays in the body, marked as replaced, with a link to the new", () => {
  t.saveHeld({ notes: [{ text: med("50 mg daily", "- Dose: 50 mg daily (said 2026-10-01 by Dr Rossi)") }] });
  const a = saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "Dose: 50 mg daily", line: "Dose: 75 mg daily", said: "2026-11-12 09:30", by: "Dr Rossi", field: "status", value: "75 mg daily" }] }] }));
  expect(a.facts.map((f) => f.is)).toEqual(["current"]);
  const n = parseNote(t.read("wiki/things/ramipril.md"));
  expect(n.fields.status).toBe("75 mg daily");
  const lines = n.body.split("\n").filter((l) => l.startsWith("- "));
  expect(lines[0]).toMatch(/^- ~~Dose: 50 mg daily \(said 2026-10-01 by Dr Rossi\)~~ \(replaced by \[\[#\^(f[0-9a-f]{6})\]\]\)$/);
  const ref = lines[0]!.match(/\^(f[0-9a-f]{6})/)![1];
  expect(lines[1]).toBe(`- Dose: 75 mg daily (said 2026-11-12 09:30 by Dr Rossi) ^${ref}`);
  // Changed again, both old lines stay, each linking on to the line that replaced it.
  saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "Dose: 75 mg daily", line: "Dose: 100 mg daily", said: "2026-11-13", by: "Dr Rossi" }] }] }));
  const three = t.read("wiki/things/ramipril.md").split("\n").filter((l) => l.startsWith("- "));
  const marks = three.map((l) => l.match(/ \^(f[0-9a-f]{6})$/)?.[1]);
  const links = three.map((l) => l.match(/\[\[#\^(f[0-9a-f]{6})\]\]/)?.[1]);
  expect(three[2]).toStartWith("- Dose: 100 mg daily (said 2026-11-13 by Dr Rossi)");
  expect([links[0], links[1], links[2]]).toEqual([marks[1], marks[2], undefined]);
});

test("[X17] a whole text rewrites the frontmatter freely, names the note it was read from, and never drops a number from the body", () => {
  saved(t.saveAs({ notes: [{ text: med("50 mg daily", "Dose: 50 mg daily.") }] }));
  const read = t.upd("things/ramipril", med("75 mg daily", "Dose: 50 mg daily."));
  saved(t.saveAs({ notes: [read] }));
  expect(t.field("wiki/things/ramipril.md", "status")).toEqual(["75 mg daily"]);
  // The same fingerprint again: the note changed since, so the text is refused.
  expect(refused(t.saveAs({ notes: [{ ...read, text: med("90 mg daily", "Dose: 50 mg daily.") }] })).reasons.map((r) => [r.code, r.rule])).toEqual([["STALE", "X17"]]);
  expect(refused(t.saveAs({ notes: [{ id: "things/ramipril", text: med("90 mg daily", "Dose: 50 mg daily.") }] })).reasons[0]!.code).toBe("STALE");
  expect(refused(t.saveAs({ notes: [t.upd("things/ramipril", med("75 mg daily", "Dose: 75 mg daily."))] })).reasons.map((r) => r.code)).toEqual(["DROPS"]);
  expect(t.field("wiki/things/ramipril.md", "status")).toEqual(["75 mg daily"]);
});

test("[IG45] the fact said later wins whatever order the saves come in, and the earlier one is kept as replaced", () => {
  expect(CORE_RULES).toContain("Give save each changed fact with the line it replaces, when it was said and who said it: the time and the writer of the message, or the date of the source. The fact said later wins, whatever order the saves come in. When save answers that the order is unclear, ask the person which is current and save again with the answer.");
  t.saveHeld({ notes: [{ text: plumber("Plumber on Monday (said 2026-11-10 by Mara Lind)"), area: "life" }] });
  saved(t.saveAs({ notes: [{ id: "life/plumber", facts: [{ replaces: "Plumber on Monday", line: "Plumber on Thursday", said: "2026-11-12 15:00", by: "Mara Lind" }] }] }));
  // Then the morning one arrives, said earlier, with a field it would set: neither the line nor the field changes.
  const late = saved(t.saveAs({ notes: [{ id: "life/plumber", facts: [{ replaces: "Plumber on Thursday", line: "Plumber on Friday", said: "2026-11-12T09:00:00+00:00", by: "Mara Lind", field: "summary", value: "Friday." }] }] }));
  expect(late.facts.map((f) => f.is)).toEqual(["older"]);
  const body = t.read("wiki/life/plumber.md");
  const current = body.split("\n").filter((l) => l.startsWith("- ") && !l.startsWith("- ~~"));
  expect(current).toEqual([expect.stringMatching(/^- Plumber on Thursday \(said 2026-11-12 15:00 by Mara Lind\) \^f[0-9a-f]{6}$/)]);
  expect(body).toMatch(/- ~~Plumber on Friday \(said 2026-11-12T09:00:00\+00:00 by Mara Lind\)~~ \(replaced by \[\[#\^f[0-9a-f]{6}\]\]\)/);
  expect(body).toContain("- ~~Plumber on Monday (said 2026-11-10 by Mara Lind)~~");
  expect(t.field("wiki/life/plumber.md", "summary")).toEqual(["The plumber's visit."]);
});

test("[IG45][X10] when the order cannot be told nothing changes and it is unclear, until the person's answer is passed", () => {
  const cases: [string, string][] = [["Plumber on Monday", "2026-11-12 09:00"], ["Plumber on Monday (said 2026-11-12 by Mara Lind)", "2026-11-12 09:00"], ["Plumber on Monday (said 2026-11-12 09:00 by Mara Lind)", "2026-11-12 09:00:30"]];
  for (const [line, said] of cases) {
    t.saveHeld({ notes: [{ text: plumber(line), area: "life" }] });
    const before = t.commits();
    const a = t.saveAs({ notes: [{ id: "life/plumber", facts: [{ replaces: "Plumber on Monday", line: "Plumber on Friday", said, by: "Mara Lind", field: "summary", value: "Friday." }] }] });
    // The tool answers that the order is unclear, never that it saved (IG45).
    expect([a.status, a.status === "unclear" ? a.unclear.length : 0, t.commits() - before]).toEqual(["unclear", 1, 0]);
    expect(t.read("wiki/life/plumber.md")).toBe(plumber(line));
    saved(t.saveAs({ notes: [{ id: "life/plumber", remove: true, yes: true }] }));
  }
  saved(t.saveAs({ notes: [{ text: plumber("Plumber on Monday"), area: "life" }] }));
  saved(t.saveAs({ notes: [{ id: "life/plumber", facts: [{ replaces: "Plumber on Monday", line: "Plumber on Friday", said: "2026-11-12 09:00", by: "Mara Lind", current: "new" }] }] }));
  expect(t.read("wiki/life/plumber.md")).toContain("- ~~Plumber on Monday~~ (replaced by");
  expect(t.read("wiki/life/plumber.md")).toContain("- Plumber on Friday (said 2026-11-12 09:00 by Mara Lind) ^");
});

test("[IG45] a fact with no real time, an odd field name, a value that is not text, or text sent with it is refused, and nothing changes", () => {
  saved(t.saveAs({ notes: [{ text: med("50 mg daily", "- Dose: 50 mg daily") }] }));
  const fact = { replaces: "Dose: 50 mg daily", line: "Dose: 75 mg daily", said: "2026-11-12", by: "Dr Rossi" };
  const before = t.read("wiki/things/ramipril.md");
  for (const bad of [{ ...fact, said: "yesterday" }, { ...fact, said: "2026-99-99 99:99" }, { ...fact, field: "my field", value: "75 mg" }, { ...fact, field: "status", value: 75 as unknown as string }, { ...fact, replaces: "Dose: 20 mg" }]) {
    const r = refused(t.saveAs({ notes: [{ id: "things/ramipril", facts: [bad] }] }));
    expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["BAD_FACT", "IG45"]]);
  }
  expect(refused(t.saveAs({ notes: [{ ...t.upd("things/ramipril", med("90 mg", "- Dose: 50 mg daily")), facts: [fact] }] })).reasons[0]!.code).toBe("BAD_FACT");
  expect(t.read("wiki/things/ramipril.md")).toBe(before);
});

test("[IG14][X11] an update that drops a table row is refused, unless the person asked to remove that row", () => {
  const rows = Array.from({ length: 12 }, (_, i) => `| Item ${i + 1} | ${(i + 1) * 3}.50 EUR |`);
  const table = (r: string[]) => note({ type: "note", summary: "A price list.", tags: ["prices"] }, "Price list", `For ${MARA}.\n\n| Item | Price |\n|---|---|\n${r.join("\n")}`);
  saved(t.saveAs({ notes: [{ text: table(rows), area: "life" }] }));
  const fewer = rows.filter((_, i) => i !== 4);
  const r = refused(t.saveAs({ notes: [t.upd("life/price-list", table(fewer))] }));
  expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["DROPS", "IG14"]]);
  expect(r.reasons[0]!.words).toContain("row Item 5 | 15.50 EUR");
  // A row the person did not name is not covered.
  expect(refused(t.saveAs({ notes: [t.upd("life/price-list", table(fewer), ["| Item 6 | 18.50 EUR |"])] })).reasons[0]!.code).toBe("DROPS");
  saved(t.saveAs({ notes: [t.upd("life/price-list", table(fewer), ["| Item 5 | 15.50 EUR |"])] }));
  expect(t.read("wiki/life/price-list.md")).not.toContain("Item 5 |");
});

test("[IG14][X11] signs, whole IDs and both table spellings count, and a permission takes only what it names", () => {
  expect(dropped("Balance -10 EUR.", "Balance 10 EUR.")).toEqual(["-10"]);
  expect(dropped("Policy AB_123.", "Policy ZZ_123.")).toEqual(["AB_123"]);
  expect(dropped("Item | Price\n--- | ---\nTea | 3\nCake | 4", "Item | Price\n--- | ---\nTea | 3")).toEqual(["4", "row Cake | 4"]);
  expect(dropped("| Tea | 3 |\n|---|---|\n\nDose: 3 mg", "", ["| Tea | 3 |"])).toEqual(["3"]);
});

for (const person of ["Bo", "Bo 17:30"]) test(`[IG14][X11] a pipe-free one-column row removal permits exactly one row and its data: ${person}`, () => {
  const table = (rows: string[], extra = "Outside: 17:30.") => note({ type: "note", summary: "A guest list.", tags: ["home"] }, "Guests", `For ${MARA}. ${extra}\n\n| Person |\n| --- |\n${rows.join("\n")}`);
  const original = table([person, person, "Kay"]);
  saved(t.saveAs({ notes: [{ text: original, area: "life" }] }));
  const head = t.head();
  const permits = [`row ${person}`];
  for (const [text, removes] of [
    [table([person, "Kay"]), []],
    [table([person, "Kay"]), ["row Kay"]],
    [table(["Kay"]), permits],
    [table([person, "Kay"], ""), permits],
  ] as [string, string[]][]) {
    expect(refused(t.saveAs({ notes: [t.upd("life/guests", text, removes)] })).reasons.map((r) => r.code)).toContain("DROPS");
    expect(t.read("wiki/life/guests.md")).toBe(original);
    expect(t.head()).toBe(head);
  }
  const remaining = table([person, "Kay"]);
  saved(t.saveAs({ notes: [t.upd("life/guests", remaining, permits)] }));
  expect(t.read("wiki/life/guests.md")).toBe(remaining);
});

for (const quote of ["> ", "  > >\t"]) test(`[IG13][IG14][IG16] quoted table fact updates preserve every row prefix and replay unchanged: ${JSON.stringify(quote)}`, () => {
  const header = `${quote}| Person | Time |\n${quote}| --- | --- |`;
  const row = (time: string) => `${quote}| Bo | ${time} |`;
  const text = note({ type: "note", summary: "Meeting times.", tags: ["home"] }, "Meetings", `For ${MARA}.\n\n${header}\n${row("17:30")}`);
  saved(t.saveAs({ notes: [{ text, area: "life" }] }));
  const update = { notes: [{ id: "life/meetings", facts: [{ replaces: row("17:30"), line: row("18:30"), said: "2026-11-12", by: "Mara Lind", current: "new" as const }] }] };
  expect(saved(t.saveAs(update)).facts[0]!.is).toBe("current");
  const expected = text.replace(row("17:30"), `${quote}| ~~Bo~~ | ~~17:30~~ (replaced by [[life/meetings]]) |\n${row("18:30 (said 2026-11-12 by Mara Lind)")}`);
  expect(t.read("wiki/life/meetings.md")).toBe(expected);
  const head = t.head();
  const replay = saved(t.saveAs(update));
  expect(replay.facts[0]).toMatchObject({ is: "current", held: true });
  expect(replay.commit).toBeNull();
  expect(t.read("wiki/life/meetings.md")).toBe(expected);
  expect(t.head()).toBe(head);
});

for (const name of [String.raw`Basic \| annual`, String.raw`Basic \\\| annual`, String.raw`Basic \\`]) for (const outer of [true, false]) test(`[IG14][IG16] table fact replacement preserves escaped pipes and cell bytes: ${name}, outer pipes: ${outer}`, () => {
  const row = (dose: string) => `${outer ? "|" : ""}  ${name}\t | ${dose} ${outer ? "|" : ""}`;
  const body = `| Medicine | Dose |\n|---|---|\n${row("50 mg (said 2026-10-01 by Dr Rossi)")}`;
  t.saveHeld({ notes: [{ text: med("50 mg", body) }] });
  saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: `| ${name} | 50 mg |`, line: row("75 mg"), said: "2026-11-12", by: "Dr Rossi" }] }] }));
  const text = t.read("wiki/things/ramipril.md");
  expect(text).toContain(`|  ~~${name}~~\t | ~~50 mg (said 2026-10-01 by Dr Rossi)~~`);
  expect(text).toContain(`|  ${name}\t | 75 mg (said 2026-11-12 by Dr Rossi)`);
});

test("[IG14][IG16] preservation refuses splitting an escaped cell into two cells", () => {
  const before = med("50 mg", String.raw`| Medicine | Dose |
|---|---|
| Basic \| annual | 50 mg |`);
  saved(t.saveAs({ notes: [{ text: before }] }));
  const corrupt = before.replace(String.raw`Basic \| annual`, String.raw`Basic \ | annual`);
  expect(refused(t.saveAs({ notes: [t.upd("things/ramipril", corrupt)] })).reasons.map((r) => r.code)).toContain("DROPS");
  expect(t.read("wiki/things/ramipril.md")).toBe(before);
});

for (const outer of [true, false]) test(`[IG13][IG45] table successors keep links and targets through later replacements, older arrivals and replays (outer pipes: ${outer})`, () => {
  const row = (dose: string) => outer ? `| Ramipril | ${dose} |` : `Ramipril | ${dose}`;
  t.saveHeld({ notes: [{ text: med("50 mg", `${row("Dose")}\n${outer ? "|---|---|" : "---|---"}\n${row("50 mg (said 2026-10-01 by Dr Rossi)")}`) }] });
  const change = (from: string, dose: string, said: string) => t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: row(from), line: row(dose), said, by: "Dr Rossi" }] }] });
  saved(change("50 mg", "75 mg", "2026-11-01"));
  expect(t.read("wiki/things/ramipril.md")).toMatch(/\|\s*~~Ramipril~~ \| ~~50 mg \(said 2026-10-01 by Dr Rossi\)~~ \(replaced by \[\[things\/ramipril\]\]\)/);
  expect(t.read("wiki/things/ramipril.md")).toMatch(/\|\s*Ramipril \| 75 mg \(said 2026-11-01 by Dr Rossi\)\s*\|/);
  saved(change("75 mg", "100 mg", "2026-11-12"));
  expect(saved(change("100 mg", "60 mg", "2026-10-15")).facts[0]!.is).toBe("older");
  const text = t.read("wiki/things/ramipril.md");
  const rows = text.split("\n").filter((l) => l.includes("mg (said"));
  expect(rows).toHaveLength(4);
  expect(rows.slice(0, 3).every((l) => l.includes("(replaced by [[things/ramipril]])"))).toBe(true);
  expect(rows.every((l) => !/ \^[A-Za-z0-9-]+/.test(l))).toBe(true);
  for (const l of rows) expect(l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|")).toHaveLength(2);
  expect(rows.map(isReplaced)).toEqual([true, true, true, false]);
  expect(lineFact(rows[3]!, true)).toEqual({ text: "Ramipril | 100 mg", said: "2026-11-12" });
  for (const [dose, said] of [["75 mg", "2026-11-01"], ["60 mg", "2026-10-15"], ["100 mg", "2026-11-12"]]) {
    const outcome = saved(change("100 mg", dose!, said!)).facts[0]!;
    if (outcome.is === "older") expect(outcome.currentLine).toContain("100 mg");
  }
  expect(t.read("wiki/things/ramipril.md")).toBe(text);
});

test("[IG45][HV38] replaying a prose fact with a link alias keeps the current fact unchanged", () => {
  t.saveHeld({ notes: [{ text: plumber("Visit on Monday (said 2026-10-01 by Mara Lind)"), area: "life" }] });
  const update = { notes: [{ id: "life/plumber", facts: [{ replaces: "Visit on Monday", line: "Visit [[people/mara-lind|Mara]] on Thursday", said: "2026-11-12", by: "Mara Lind" }] }] };
  saved(t.saveAs(update));
  const text = t.read("wiki/life/plumber.md");
  expect(saved(t.saveAs(update)).facts[0]).toMatchObject({ is: "current", held: true });
  expect(t.read("wiki/life/plumber.md")).toBe(text);
});

test("[IG45] a zoneless local time compares with a zoned fact", () => {
  const prior = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  try {
    t.saveHeld({ notes: [{ text: med("75 mg", "Dose: 75 mg (said 2026-11-15T10:30:00+01:00 by Dr Rossi)") }] });
    const a = saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "Dose: 75 mg", line: "Dose: 50 mg", said: "2026-11-15 10:00", by: "Dr Rossi", field: "status", value: "50 mg" }] }] }));
    expect(a.facts.map((f) => f.is)).toEqual(["older"]);
    expect(t.field("wiki/things/ramipril.md", "status")).toEqual(["75 mg"]);
    expect(t.read("wiki/things/ramipril.md")).toContain("~~Dose: 50 mg");
  } finally { if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; }
});

test("[IG45][SZ37] the order of facts, a harvest's Undo check and the typed-stamp check read a stamp the same way, in every shape", () => {
  const T = " (said 2099-01-01 09:00 by Sam Okafor)";
  const head = "---\ntype: note\nsummary: s\ntags: [home]\n---\n\n# T\n\n";
  const shapes: [string, string, boolean][] = [
    [`- Dose: 75 mg${T}\r`, "- Dose: 100 mg", false],
    [`- Dose: 75 mg${T} (replaced by [[#^abc]])`, "- Dose: 100 mg", false],
    [`| Dose | 75 mg${T} (replaced by [[#^abc]]) |`, "| Dose | 100 mg |", true],
    [`| Dose | ~~75 mg${T}~~ |`, "| Dose | 100 mg |", true],
  ];
  for (const [line, next, row] of shapes) {
    const body = row ? `| Fact | Value |\n| --- | --- |\n${line}\n` : `${line}\n`;
    expect(lineFact(line.replace(/~~/g, ""), row)?.said).toBe("2099-01-01 09:00");
    // A later fact said in 2026 is older than the 2099 the line carries: the stamp is read, so the check refuses it.
    expect(applyFacts("n", body, [{ replaces: line.replace(/\r$/, ""), line: next, said: "2026-11-12", by: "Dr Rossi" }]).outcomes.map((o) => o.is)).toEqual(["older"]);
    expect(markTold(head + body, [], "2026-11-12 10:00", "Mara Lind", "", true)).toMatchObject({ stamped: [line.trim()] });
  }
});

test("[IG45][SZ37] a changed fact named without its stamp finds the line whose stamp the vault reads before trailing space, in a struck cell, or before an empty last cell", () => {
  const S = " (said 2026-10-01 by Dr Rossi)";
  const fact = (replaces: string, line: string) => ({ replaces, line, said: "2026-11-12", by: "Dr Rossi" });
  const spaced = applyFacts("n", `- Dose: 75 mg${S}  \n`, [fact("Dose: 75 mg", "Dose: 100 mg")]);
  expect(spaced.missing).toEqual([]);
  expect(spaced.body).toMatch(/^- ~~Dose: 75 mg \(said 2026-10-01 by Dr Rossi\) {2}~~ \(replaced by \[\[#\^f[0-9a-f]{6}\]\]\)\n- Dose: 100 mg \(said 2026-11-12 by Dr Rossi\) \^f[0-9a-f]{6}\n$/);
  const struck = applyFacts("n", `| Fact | Value |\n| --- | --- |\n| Dose | ~~75 mg${S}~~ |\n`, [fact("| Dose | 75 mg |", "| Dose | 100 mg |")]);
  expect(struck.missing).toEqual([]);
  const rows = struck.body.split("\n");
  expect(isReplaced(rows[2]!) && rows[2]!.includes(`75 mg${S}`)).toBe(true);
  expect(rows.slice(3)).toEqual(["| Dose | 100 mg (said 2026-11-12 by Dr Rossi) |", ""]);
  const empty = applyFacts("n", `| Fact | Value | Note |\n| --- | --- | --- |\n| Dose | 75 mg${S} |  |\n`, [fact("| Dose | 75 mg |  |", "| Dose | 100 mg |  |")]);
  expect(empty.missing).toEqual([]);
  expect(empty.outcomes.map((o) => o.is)).toEqual(["current"]);
  expect(empty.body.split("\n")[3]).toStartWith("| Dose | 100 mg |");
  // Only the stamp struck, on a line and in a row: the stamp comes off the text `stampOf` read it from, strike marks taken off.
  const line = applyFacts("n", `- Dose: 75 mg ~~${S.trim()}~~\n`, [fact("Dose: 75 mg", "Dose: 100 mg")]);
  expect([line.missing, line.outcomes.map((o) => o.is)]).toEqual([[], ["current"]]);
  const cell = applyFacts("n", `| Fact | Value |\n| --- | --- |\n| Dose | 75 mg ~~${S.trim()}~~ |\n`, [fact("| Dose | 75 mg |", "| Dose | 100 mg |")]);
  expect([cell.missing, cell.outcomes.map((o) => o.is)]).toEqual([[], ["current"]]);
  // A strike inside the words, named as the note shows it, is the same line.
  expect(applyFacts("n", `- Dose: ~~50~~ 75 mg${S}\n`, [fact("Dose: ~~50~~ 75 mg", "Dose: 100 mg")]).missing).toEqual([]);
});

test("[SZ37][SZ30] the typed-stamp check reads the vault's stamped lines at most once, however many stamped lines its note lacks", () => {
  const head = "---\ntype: note\nsummary: s\ntags: [home]\n---\n\n# T\n\n";
  const body = Array.from({ length: 10 }, (_, i) => `- Fact ${i} (said 2099-01-01 09:00 by Sam Okafor)`).join("\n");
  let reads = 0;
  const vault = () => { reads++; return new Set<string>(); };
  expect(markTold(head + body, [], "2026-11-12 10:00", "Mara Lind", "", true, vault)).toMatchObject({ stamped: body.split("\n") });
  expect(reads).toBe(1);
  // A note that holds every line already never reads the vault.
  reads = 0;
  expect(markTold(head + body, [], "2026-11-12 10:00", "Mara Lind", head + body, true, vault)).toBe(head + body);
  expect(reads).toBe(0);
});

test("[IG45][SZ37] a changed fact's new line is never a code block's fence, which would read a stamp shown in a code block as a fact", () => {
  const shown = "- Dose: 75 mg (said 2099-01-01 09:00 by Dr Rossi)";
  saved(t.saveAs({ notes: [{ text: plain("Fact format", `For ${MARA}.\n\nPharmacy: Lindau\n\n\`\`\`\n${shown}\n\`\`\`\n`), area: "life" }] }));
  const before = t.read("wiki/life/fact-format.md");
  // Read on the line Save writes, after it takes the list mark off.
  for (const line of ["```", "- ```", "1. ~~~"]) {
    const r = refused(t.saveAs({ notes: [{ id: "life/fact-format", facts: [{ replaces: "Pharmacy: Lindau", line, said: "2026-11-12", by: "Dr Rossi", current: "new" }] }] }));
    expect(r.reasons.map((x) => x.words).join(" ")).toContain("never a code block's fence");
  }
  expect(t.read("wiki/life/fact-format.md")).toBe(before);
});

test("[IG45][SZ37] a struck line that starts with a tilde never opens a code block: the facts after it stay facts and later facts find their lines", () => {
  const boiler = (body: string) => t.read("wiki/life/boiler.md").includes(body);
  saved(t.saveAs({ notes: [{ text: plain("Boiler", `The boiler of ${MARA}.\n\n~2 hours per service\n\n- Pressure: 1.5 bar`), area: "life" }] }));
  saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [{ replaces: "Pressure: 1.5 bar", line: "Pressure: 1.8 bar", said: "2026-11-01", by: "Mara Lind", current: "new" }] }] }));
  saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [{ replaces: "~2 hours per service", line: "3 hours per service", said: "2026-11-12", by: "Mara Lind", current: "new" }] }] }));
  expect(t.read("wiki/life/boiler.md")).toMatch(/\n~~\\~2 hours per service~~ \(replaced by \[\[#\^f[0-9a-f]{6}\]\]\)\n3 hours per service \(said 2026-11-12 by Mara Lind\) \^f[0-9a-f]{6}\n/);
  expect(markdownLines(parseNote(t.read("wiki/life/boiler.md")).body).some((l) => l.code)).toBe(false);
  expect(saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [{ replaces: "Pressure: 1.8 bar", line: "Pressure: 2.0 bar", said: "2026-11-20", by: "Mara Lind" }] }] })).facts.map((f) => f.is)).toEqual(["current"]);
  expect(saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [{ replaces: "3 hours per service", line: "4 hours per service", said: "2026-11-20", by: "Mara Lind" }] }] })).facts.map((f) => f.is)).toEqual(["current"]);
  // An older fact whose line starts with a tilde is struck the same way, after a list mark too, and read again it is held, never written twice.
  const older = { replaces: "Pressure: 2.0 bar", line: "- ~1.9 bar", said: "2026-11-15", by: "Mara Lind" };
  expect(saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [older] }] })).facts.map((f) => f.is)).toEqual(["older"]);
  expect(boiler("\n- ~~\\~1.9 bar (said 2026-11-15 by Mara Lind)~~ (replaced by")).toBe(true);
  const after = t.read("wiki/life/boiler.md");
  expect(markdownLines(parseNote(after).body).some((l) => l.code)).toBe(false);
  expect(saved(t.saveAs({ notes: [{ id: "life/boiler", facts: [older] }] })).facts.map((f) => f.is)).toEqual(["older"]);
  expect(t.read("wiki/life/boiler.md")).toBe(after);
});

test("[IG45] a changed fact named exactly replaces that line, never an earlier one that matches only once a hand-written strike is off", () => {
  t.saveHeld({ notes: [{ text: plain("Dose", `For ${MARA}.\n\n- Dose: 75 mg ~~daily~~ (said 2026-10-01 by Dr Rossi)\n- Dose: 75 mg daily (said 2026-10-01 by Dr Rossi)`), area: "life" }] });
  expect(saved(t.saveAs({ notes: [{ id: "life/dose", facts: [{ replaces: "Dose: 75 mg daily", line: "Dose: 100 mg daily", said: "2026-11-12", by: "Dr Rossi" }] }] })).facts.map((f) => f.is)).toEqual(["current"]);
  const text = t.read("wiki/life/dose.md");
  expect(text).toContain("\n- Dose: 75 mg ~~daily~~ (said 2026-10-01 by Dr Rossi)\n");
  expect(text).toContain("\n- ~~Dose: 75 mg daily (said 2026-10-01 by Dr Rossi)~~ (replaced by");
});

test("[IG45][SZ37] Save checks the body a changed fact puts together: a new line that takes a stamped example out of its code block is refused", () => {
  const shown = "    - Dose: 75 mg (said 2099-01-01 09:00 by Dr Rossi)";
  saved(t.saveAs({ notes: [{ text: plain("Fact format", `For ${MARA}.\n\nPharmacy: Lindau\n\n${shown}\n`), area: "life" }] }));
  const before = t.read("wiki/life/fact-format.md");
  // One list mark comes off, the other makes the line a list item, and the indented example after it reads as a fact.
  const r = refused(t.saveAs({ notes: [{ id: "life/fact-format", facts: [{ replaces: "Pharmacy: Lindau", line: "- - Pharmacy: Hof", said: "2026-11-12", by: "Dr Rossi", current: "new" }] }] }));
  expect(r.reasons.map((x) => [x.code, x.rule, x.words])).toEqual([["BAD_STAMP", "SZ37", REASONS.stampTyped(shown.trim())]]);
  expect(t.read("wiki/life/fact-format.md")).toBe(before);
  // The same line where nothing turns into a fact saves.
  saved(t.saveAs({ notes: [{ text: plain("Pharmacy", `For ${MARA}.\n\nPharmacy: Lindau`), area: "life" }] }));
  expect(saved(t.saveAs({ notes: [{ id: "life/pharmacy", facts: [{ replaces: "Pharmacy: Lindau", line: "- - Pharmacy: Hof", said: "2026-11-12", by: "Dr Rossi", current: "new" }] }] })).facts.map((f) => f.is)).toEqual(["current"]);
});

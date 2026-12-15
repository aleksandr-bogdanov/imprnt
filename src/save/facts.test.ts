import { afterEach, beforeEach, expect, test } from "bun:test";
import { parseNote } from "../notes/note.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { applyFacts, markTold } from "./facts.ts";
import { MARA, note, plain, refused, saved, testVault, type TestVault } from "./test-vault.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const med = (status: string, body: string) =>
  note({ type: "thing", summary: "A daily medicine.", tags: ["medicine"], kind: "med", owner: MARA, status }, "Ramipril", body);

test("[IG45][X17] a changed fact replaces its line in place and sets its field; git keeps the old line", () => {
  expect(CORE_RULES).toContain("Update a changed fact in the note that holds it: give save the line it replaces and the new line.");
  saved(t.saveAs({ notes: [{ text: med("50 mg daily", "- Dose: 50 mg daily\n- Pharmacy: Lindau") }] }));
  const a = saved(t.saveAs({ notes: [{ id: "things/ramipril", facts: [{ replaces: "Dose: 50 mg daily", line: "Dose: 75 mg daily", field: "status", value: "75 mg daily" }] }] }));
  expect(a.notes.map((n) => n.change)).toEqual(["changed"]);
  const n = parseNote(t.read("wiki/things/ramipril.md"));
  expect(n.fields.status).toBe("75 mg daily");
  expect(n.body).toContain("\n- Dose: 75 mg daily\n- Pharmacy: Lindau");
  expect(n.body).not.toContain("50 mg");
});

test("[X17] a whole text names the fingerprint of the note it was read from, and a stale one is refused", () => {
  saved(t.saveAs({ notes: [{ text: med("50 mg daily", "Dose: 50 mg daily.") }] }));
  const read = t.upd("things/ramipril", med("75 mg daily", "Dose: 75 mg daily."));
  saved(t.saveAs({ notes: [read] }));
  expect(t.field("wiki/things/ramipril.md", "status")).toEqual(["75 mg daily"]);
  // The same fingerprint again: the note changed since, so the text is refused.
  expect(refused(t.saveAs({ notes: [{ ...read, text: med("90 mg daily", "Dose: 90 mg daily.") }] })).reasons.map((r) => [r.code, r.rule])).toEqual([["STALE", "X17"]]);
  expect(refused(t.saveAs({ notes: [{ id: "things/ramipril", text: med("90 mg daily", "Dose: 90 mg daily.") }] })).reasons[0]!.code).toBe("STALE");
  expect(t.field("wiki/things/ramipril.md", "status")).toEqual(["75 mg daily"]);
});

test("[IG45] a fact with an odd field name, a value that is not text, a line the note lacks, or text sent with it is refused, and nothing changes", () => {
  saved(t.saveAs({ notes: [{ text: med("50 mg daily", "- Dose: 50 mg daily") }] }));
  const fact = { replaces: "Dose: 50 mg daily", line: "Dose: 75 mg daily" };
  const before = t.read("wiki/things/ramipril.md");
  for (const bad of [{ ...fact, field: "my field", value: "75 mg" }, { ...fact, field: "status", value: 75 as unknown as string }, { ...fact, replaces: "Dose: 20 mg" }, { ...fact, line: "```" }]) {
    const r = refused(t.saveAs({ notes: [{ id: "things/ramipril", facts: [bad] }] }));
    expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["BAD_FACT", "IG45"]]);
  }
  expect(refused(t.saveAs({ notes: [{ ...t.upd("things/ramipril", med("90 mg", "- Dose: 50 mg daily")), facts: [fact] }] })).reasons[0]!.code).toBe("BAD_FACT");
  expect(t.read("wiki/things/ramipril.md")).toBe(before);
});

test("[IG16][IG45] a table row is replaced as a row: its quote prefix, escaped pipes and both table spellings stay", () => {
  for (const [quote, outer] of [["", true], ["> ", true], ["", false]] as const) {
    const row = (name: string, dose: string) => `${quote}${outer ? "| " : ""}${name} | ${dose}${outer ? " |" : ""}`;
    const body = `${quote}| Medicine | Dose |\n${quote}|---|---|\n${row(String.raw`Basic \| annual`, "50 mg")}\n${row("Other", "10 mg")}`;
    expect(applyFacts(body, [{ replaces: String.raw`| Basic \| annual | 50 mg |`, line: String.raw`| Basic \| annual | 75 mg |` }], null)).toEqual({
      body: body.replace(row(String.raw`Basic \| annual`, "50 mg"), `${quote}${String.raw`| Basic \| annual | 75 mg |`}`), fields: {}, missing: [],
    });
  }
});

test("[IG45] a fact's line is never found in a code block, and a missing line is named", () => {
  const body = "```\n- Dose: 50 mg\n```\n\n- Dose: 50 mg";
  expect(applyFacts(body, [{ replaces: "Dose: 50 mg", line: "Dose: 75 mg" }], null).body).toBe("```\n- Dose: 50 mg\n```\n\n- Dose: 75 mg");
  expect(applyFacts("Text.", [{ replaces: "Dose: 50 mg", line: "Dose: 75 mg" }], null).missing).toEqual(["Dose: 50 mg"]);
});

test("[SZ37] a told fact carries who said it and when, written by Save, inside a table row's last cell", () => {
  expect(applyFacts("- Dose: 50 mg", [{ replaces: "Dose: 50 mg", line: "Dose: 75 mg", told: true }], { person: "Mara Lind", at: "2026-11-12 10:00" }).body)
    .toBe("- Dose: 75 mg (said 2026-11-12 10:00 by Mara Lind)");
  const text = note({ type: "note", summary: "Times.", tags: ["home"] }, "Times", "| Who | When |\n|---|---|\n| Bo | 17:30 |\n\n- Plumber on Monday");
  const out = markTold(text, ["| Bo | 17:30 |", "Plumber on Monday"], "2026-11-12 10:00", "Mara Lind");
  expect(out).toBe(text.replace("| Bo | 17:30 |", "| Bo | 17:30 (said 2026-11-12 10:00 by Mara Lind) |").replace("- Plumber on Monday", "- Plumber on Monday (said 2026-11-12 10:00 by Mara Lind)"));
  expect(markTold(text, ["Plumber on Tuesday"], "2026-11-12 10:00", "Mara Lind")).toEqual({ missing: ["Plumber on Tuesday"] });
});

test("[IG45] a whole text may carry lines with who said them and when: only a told fact's mark is Save's to write, and nothing refuses one typed", () => {
  saved(t.saveAs({ notes: [{ text: plain("Plumber", `For ${MARA}.\n\n- Plumber on Monday (said 2026-11-10 by Mara Lind)`), area: "life" }] }));
  expect(t.read("wiki/life/plumber.md")).toContain("- Plumber on Monday (said 2026-11-10 by Mara Lind)");
});

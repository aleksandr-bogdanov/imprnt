import { expect, test } from "bun:test";
import { parseNote } from "../notes/note.ts";
import { note, MARA, plain } from "../save/test-vault.ts";
import { useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

// The scratch seed's five notes, with an invented plumber and network name.
function seed(): void {
  k.put("wiki/people/sam-reed.md", note({ type: "person", role: "plumber", summary: "Sam Reed, the plumber who services the boiler.", tags: ["home", "plumber"] }, "Sam Reed", "- Plumber, phone 0171 555 0199\n- Works on: [[life/boiler]]"));
  k.put("wiki/life/boiler.md", note({ type: "thing", summary: "The gas boiler at home: model, last service, next service.", tags: ["home", "boiler"] }, "Boiler", "- Model: Vaillant ecoTEC plus 832\n- Last service: 2026-03-14, by [[people/sam-reed]]\n- Next service due: 2027-03"));
  k.put("wiki/misc/boiler-service-notes.md", note({ type: "note", summary: "Boiler service notes.", tags: ["home", "boiler"] }, "Boiler service notes", "Sam Reed serviced the boiler on 2026-03-14 and said the pressure valve should be checked next time.\nThe manual is at /Users/someone/Documents/boiler-manual.pdf on the old laptop.\nModel: Vaillant ecoTEC plus 832."));
  k.put("wiki/misc/boiler-copy.md", note({ type: "note", summary: "Boiler: model and last service.", tags: ["home", "boiler"] }, "Boiler", "- Model: Vaillant ecoTEC plus 832\n- Last service: 2026-03-14\n- Next service due: 2027-03"));
  k.put("wiki/misc/wifi.md", note({ type: "note", tags: ["home", "network"] }, "Home wifi", "- Network: Kestrel-5G\n- Router: FRITZ!Box 7590, in the hallway cupboard\n- Linked to [[life/boiler]] only because both are in the hallway."));
}

test("[VU12][VU19][VU20] the seeded boiler merge keeps the kept type and summary without body field lines", () => {
  seed();
  const other = parseNote(k.t.read("wiki/misc/boiler-copy.md"));
  const s = k.judge(k.start(), [{ candidate: "pair:life/boiler|misc/boiler-copy", same: true, keep: "life/boiler" }]);
  expect(s.refused).toEqual([]);
  const p = k.proposal(s, "merge");
  const merged = p.preview.find((w) => w.path === "wiki/life/boiler.md")!.now!;
  expect(parseNote(merged).body).not.toMatch(/^(type|summary):/m);
  expect(parseNote(merged).fields.type).toBe("thing");
  expect(parseNote(merged).fields.summary).toBe("The gas boiler at home: model, last service, next service.");
  expect(parseNote(merged).body).toContain(other.body.trim().replace("# Boiler", "## Boiler"));
  expect(merged.match(/- Model: Vaillant ecoTEC plus 832/g)).toHaveLength(2);
  k.done(k.end(k.answer(s, [{ proposal: p.id, answer: "yes" }])));
  expect(k.t.read("wiki/life/boiler.md")).toBe(merged);
});

test("[VU11][VU20][VU21] the seeded folder move follows old problems and still asks about them after yes", () => {
  seed();
  const place = {
    "misc/boiler-copy": { type: "note", area: "life" },
    "misc/boiler-service-notes": { type: "note", area: "life" },
    "misc/wifi": { type: "note", area: "life" },
  };
  const s = k.start();
  const bad = k.judge(s, [{ candidate: "folder:wiki/misc", place: { ...place, "misc/boiler-copy": { type: "thing", area: "life" } } }]);
  expect(bad.refused.flatMap((r) => r.why).join(" ")).toContain("kind");
  const moved = k.judge(bad, [{ candidate: "folder:wiki/misc", place }]);
  const p = k.proposal(moved, "folder");
  const after = k.answer(moved, [{ proposal: p.id, answer: "yes" }]);
  expect(after.candidates.some((c) => c.kind === "same-title" && c.notes.some((n) => n.id === "life/boiler-copy") && c.notes.some((n) => n.id === "life/boiler"))).toBe(true);
  expect(after.candidates.some((c) => c.kind === "rule-break" && c.notes.some((n) => n.id === "life/wifi") && c.about?.some((a) => a.includes("summary")))).toBe(true);
  expect(k.t.has("wiki/misc/wifi.md")).toBe(false);
  expect(parseNote(k.t.read("wiki/life/wifi.md")).fields.summary).toBeUndefined();
  k.done(k.end(after));
});

test("[VU13] a bracketed link judgement links the seeded boiler copy", () => {
  seed();
  const s = k.judge(k.start(), [{ candidate: "note:misc/boiler-copy", link: "[[life/boiler]]" }]);
  expect(s.refused).toEqual([]);
  expect(s.fixed.map((f) => f.key)).toContain("fields:misc/boiler-copy:link");
  k.done(k.end(s));
  expect(parseNote(k.t.read("wiki/misc/boiler-copy.md")).body).toContain("\n[[life/boiler]]\n");
});

test.each([
  ["number", "94731"],
  ["ID", "ZX-4826"],
  ["date", "2028-09-23"],
  ["link", "[[misc/wifi]]"],
])("[VU12][VU19][VU20] a merge refuses to lose a %s held only in the other summary", (_kind, fact) => {
  seed();
  const path = "wiki/misc/boiler-copy.md";
  k.put(path, k.t.read(path).replace("Boiler: model and last service.", `Boiler: service reference ${fact}.`));
  const before = k.t.read(path);
  const s = k.judge(k.start(), [{ candidate: "pair:life/boiler|misc/boiler-copy", same: true, keep: "life/boiler" }]);
  expect(s.refused.flatMap((r) => r.why).join(" ")).toContain(fact.replaceAll("[", "").replaceAll("]", ""));
  expect(s.proposals.some((p) => p.id.endsWith("-merge"))).toBe(false);
  k.done(k.end(s));
  expect(k.t.read(path)).toBe(before);
});

test("[VU11][IG48] moving misc/inspection retains the event date in its destination and rewritten links", () => {
  k.put("wiki/misc/inspection.md", note({ type: "event", date: "2026-11-12", participants: [MARA], summary: "An inspection.", tags: ["home"] }, "Inspection", `Attended by ${MARA}.`));
  k.put("wiki/life/visit.md", plain("Visit", "See [[misc/inspection]] and [[inspection]]."));
  const s = k.judge(k.start(), [{ candidate: "folder:wiki/misc", place: { "misc/inspection": { type: "event" } } }]);
  const p = k.proposal(s, "folder");
  expect(p.preview.some((w) => w.path === "wiki/events/2026-11-12-inspection.md" && w.now)).toBe(true);
  k.done(k.end(k.answer(s, [{ proposal: p.id, answer: "yes" }])));
  expect(k.t.has("wiki/misc/inspection.md")).toBe(false);
  expect(k.t.has("wiki/events/inspection.md")).toBe(false);
  expect(k.t.read("wiki/events/2026-11-12-inspection.md")).toContain("# Inspection");
  expect(parseNote(k.t.read("wiki/life/visit.md")).body).toContain("See [[events/2026-11-12-inspection]] and [[events/2026-11-12-inspection]].");
});

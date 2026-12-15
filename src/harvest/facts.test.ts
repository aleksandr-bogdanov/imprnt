import { expect, test } from "bun:test";
import { MARA, plain, saved } from "../save/test-vault.ts";
import { useHarvest } from "./test-harvest.ts";

const k = useHarvest();
const plumber = () => k.t.saveHeld({ notes: [{ text: plain("Plumber", `The plumber of ${MARA}.\n\n- Plumber: not booked`), area: "life" }] });

test("[HV19][HV34] only what a harvest leaves out is left out: the rest of the same save is saved", () => {
  plumber();
  saved(k.t.saveAs({ notes: [{ text: plain("Boiler", `The boiler of ${MARA}.`), area: "life" }] }));
  const h = k.begin();
  const a = k.put(h, { notes: [{ id: "life/boiler", remove: true, yes: true }, { id: "life/plumber", facts: [{ replaces: "Plumber: not booked", line: "Plumber: 14 November" }] }, { text: plain("Car", `The car of ${MARA}.`), area: "life" }] });
  expect(a.leftOut.map((x) => x.rule)).toEqual(["HV34"]);
  expect(saved(a).notes.map((n) => n.id).sort()).toEqual(["life/car", "life/plumber"]);
  expect(k.ok(k.done(h)).notes.map((n) => n.id).sort()).toEqual(["life/car", "life/plumber"]);
  expect(k.t.has("wiki/life/boiler.md")).toBe(true);
  expect(k.t.read("wiki/life/plumber.md")).toContain("Plumber: 14 November");
});

test("[HV11] a fact a harvest changes is a plain replaced line: the old line goes and the new one takes its place", () => {
  plumber();
  const h = k.begin();
  saved(k.put(h, { notes: [{ id: "life/plumber", facts: [{ replaces: "Plumber: not booked", line: "Plumber: Thursday" }] }] }));
  k.ok(k.done(h));
  const body = k.t.read("wiki/life/plumber.md");
  expect(body).toContain("- Plumber: Thursday");
  expect(body).not.toContain("not booked");
});

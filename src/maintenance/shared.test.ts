import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { note, plain, saved, withZone } from "../save/test-vault.ts";
import { gitOut } from "../test-scratch.ts";
import { later, useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

test("[VU09][VU31] a run in a vault with shared notes reads them: a private note's link to one is no broken link, the run joins, and no shared note changes", () => {
  const zone = withZone(k.t);
  saved(k.t.saveAs({ notes: [
    { text: plain("Car insurance", "Insured by [[household/orgs/allsure]]."), area: "life", where: "shared" },
    { text: note({ type: "org", kind: "insurer", summary: "The household's insurer.", tags: ["insurance"] }, "Allsure", "Insures [[household/life/car-insurance]].") },
  ] }));
  // A private note with the shared one's file name: without the shared notes, code would point the link at it.
  k.put("wiki/work/car-insurance.md", plain("Company car"));
  k.put("wiki/life/van.md", plain("Van", "Covered by [[household/life/car-insurance]].\n\n# Costs\n\n320 EUR."));
  const before = gitOut(zone, "rev-parse", "HEAD");
  const s = k.start();
  expect(s.fixed.map((f) => f.key)).toEqual(["heading:life/van"]);
  // A shared note saved while the run goes on, linked by a private one, is no broken link at the end either.
  saved(k.t.saveAs({ notes: [{ text: plain("Garage", "Near [[household/orgs/allsure]]."), area: "life", where: "shared" }] }));
  saved(k.t.saveAs({ notes: [{ text: plain("Parking", "In [[household/life/garage]]."), area: "life" }] }));
  const zoneHead = gitOut(zone, "rev-parse", "HEAD");
  expect(zoneHead).not.toBe(before);
  k.done(k.end(s));
  const van = k.t.read("wiki/life/van.md");
  expect(van).toContain("Covered by [[household/life/car-insurance]].\n\n## Costs");
  expect(gitOut(zone, "rev-parse", "HEAD")).toBe(zoneHead);
  expect(gitOut(zone, "status", "--porcelain")).toBe("");
  expect(check(k.t.vault, { now: later(30) }).findings.filter((f) => f.kind === "broken-link")).toEqual([]);
});

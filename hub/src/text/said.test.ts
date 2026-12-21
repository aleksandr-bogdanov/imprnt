import { expect, test } from "bun:test";
import type { Said } from "../store/store.ts";
import { CATALOG, line, type LineKey } from "./catalog.ts";
import { said, sentence } from "./said.ts";
import { WARNING_NAMES } from "./warning-names.ts";

const slotsOf = (key: LineKey) => new Set([...CATALOG.en[key].matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));

test("[BD21] every line a warning is raised with has a title and a state worded from its own slots", () => {
  for (const [what, names] of Object.entries(WARNING_NAMES) as [LineKey, readonly [LineKey, LineKey]][]) {
    const stored = slotsOf(what);
    for (const name of names) expect({ what, name, missing: [...slotsOf(name)].filter((s) => !stored.has(s)) }).toEqual({ what, name, missing: [] });
  }
});

test("[BD21] a title keeps a name as written, and starts with a capital where the catalog's words start it", () => {
  expect(sentence({ key: "harvestFailedTitle", slots: { chat: "reading-list" } })).toBe("reading-list harvest");
  expect(sentence({ key: "backupFailedTitle", slots: { action: { key: "backupActionDaily" }, machine: "pi" } })).toBe(
    line("backupActionDaily").charAt(0).toUpperCase() + line("backupActionDaily").slice(1) + " on pi");
  expect(sentence({ key: "repairVaultOf", slots: { person: "robin" } })).toBe("robin's vault");
  expect(sentence({ key: "syncZoneName" })).toBe("The shared notes");
});

test("[BD25] a stored line this catalog cannot word as stored shows as from another Hub version, never as an empty slot", () => {
  const other = line("storedLineOther");
  expect(said({ key: "harvestBehindWarning", slots: { age: "3 days" } })).toBe(other);
  expect(said({ key: "lineFromANewerHub" } as unknown as Said)).toBe(other);
  expect(said({ key: "historyGone", slots: { what: { key: "lineFromANewerHub" } as unknown as Said } })).toBe(other);
  expect(said({ key: "harvestBehindWarning", slots: { chat: "kitchen", age: "3 days" } })).toBe(line("harvestBehindWarning", { chat: "kitchen", age: "3 days" }));
});

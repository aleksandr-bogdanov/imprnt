import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { doneAll, testHome } from "../test-home.ts";
import { readSettings, saveSettings } from "./settings.ts";
import { line } from "../text/catalog.ts";

afterEach(doneAll);

test("[X03][X27] a refused time zone never repeats arbitrary input in its explanation", () => {
  const t = testHome();
  for (const value of ["/invented/private/settings", "invented-secret-token"]) {
    const r = saveSettings(t.home.settings, { timeZone: value }, readSettings(t.home.settings).version);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.line).not.toContain(value);
      expect(r.line).toContain(line("badZone"));
    }
  }
});

test("[X03][X27] rejected host names and unknown setting names never repeat arbitrary input", () => {
  const t = testHome();
  const value = "/invented/private/settings";
  const saved = saveSettings(t.home.settings, { otherNames: value }, readSettings(t.home.settings).version);
  expect(saved.ok).toBe(false);
  if (!saved.ok) expect(saved.line).not.toContain(value);
  mkdirSync(t.home.root, { recursive: true });
  for (const settings of [{ otherNames: [value] }, { [value]: true }, { machines: { attic: { [value]: 1 } } }]) {
    writeFileSync(t.home.settings, JSON.stringify(settings));
    const read = readSettings(t.home.settings);
    expect(read.problem).toBeDefined();
    expect(read.problem).not.toContain(value);
  }
});

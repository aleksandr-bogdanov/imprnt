import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const spec = (file: string) => readFileSync(new URL(`../../../specs/${file}`, import.meta.url), "utf8");

test("[IH01][IH26][WK30] shipped install, app refusal and archive stopping have current spec marks", () => {
  const install = spec("200-install-hub.md");
  expect(install).not.toContain("> - `IH01`");
  expect(install).toMatch(/normal Mac or Linux machine[^\n]+✅ `IH01`/);
  expect(install).toContain("Board, a second chat app refused ✅");
  const workers = spec("209-workers.md");
  expect(workers).not.toContain("> - `WK30`");
  expect(workers).toMatch(/its chat is archived[^\n]+✅ `WK30`/);
});

// The rule index, driven on copies of the real spec pages: real files, the real CLI.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definedIds, ROOT, scanPage } from "./rule-index.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function copyOfRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "imprnt-rules-"));
  dirs.push(root);
  cpSync(join(ROOT, "specs"), join(root, "specs"), { recursive: true });
  return root;
}

function check(root: string) {
  const out = Bun.spawnSync(["bun", join(import.meta.dir, "rule-index.ts"), "--root", root]);
  return { code: out.exitCode, stderr: out.stderr.toString(), stdout: out.stdout.toString() };
}

test("the committed index matches the pages", () => {
  const out = check(ROOT);
  expect(out.stderr).toBe("");
  expect(out.code).toBe(0);
});

test("a page with an ID missing from rules.json fails the check", () => {
  const root = copyOfRepo();
  const file = join(root, "specs", "rules.json");
  const rules = JSON.parse(readFileSync(file, "utf8"));
  delete rules.IG12;
  writeFileSync(file, JSON.stringify(rules, null, 2));
  const out = check(root);
  expect(out.code).toBe(1);
  expect(out.stderr).toContain("IG12 (101-save-a-note.md) is on a page but missing from specs/rules.json");
});

test("a new rule on a page with no unit fails the check, naming it", () => {
  const root = copyOfRepo();
  const page = join(root, "specs", "102-find-a-note.md");
  writeFileSync(page, readFileSync(page, "utf8").replace("## What does a search return?\n", "## What does a search return?\n\n- A new rule. 🔲 `RC88`\n"));
  const out = check(root);
  expect(out.code).toBe(1);
  expect(out.stderr).toContain("RC88 (102-find-a-note.md, \"What does a search return?\") has no unit in tools/rule-units.ts");
});

test("own IDs are sorted into zones: rule, hub, retired, warning; other pages' IDs are ignored", () => {
  const page = [
    "## In one minute", "- Summary `RC01`",
    "> [!warning] Not true yet", "> - `RC02` not built",
    "## What does it search?", "- Every note. ✅ `RC03`", "- Cites [`IG12`](101-save-a-note.md) and `RC03`.",
    "<details><summary>Retired rules</summary>", "- `RC77` an old rule → `RC03` (1 Nov)", "</details>",
    "## With the hub", "- Shared notes too. ⚠️ `RC04`",
    "## Settings", "- A hub setting. 🔲 `RC05`",
  ].join("\n");
  const found = scanPage(page, "RC");
  expect([...found.keys()].sort()).toEqual(["RC01", "RC02", "RC03", "RC04", "RC05", "RC77"]);
  // A level-2 section after "With the hub" is still the hub's.
  expect([...found.get("RC05")!.zones]).toEqual(["hub"]);
  expect([...found.get("RC03")!.zones].sort()).toEqual(["retired", "rule"]);
  expect(found.get("RC03")!.defined.rule).toBe("What does it search?");
  expect([...found.get("RC04")!.zones]).toEqual(["hub"]);
  expect([...found.get("RC77")!.zones]).toEqual(["retired"]);
  expect(found.has("IG12")).toBe(false);
});

test("only the trailing IDs of a rule line, or a table's last cell, state the rule", () => {
  expect(definedIds("- Every note, see `RC01`. ✅ `RC03` `RC04`")).toEqual(["RC03", "RC04"]);
  expect(definedIds("| A broken link | {note} links {name}. | `VC11` |")).toEqual(["VC11"]);
  expect(definedIds("- cites `RC01` in the middle.")).toEqual([]);
  expect(definedIds("| A line | words that cite `VC11` in the last cell |")).toEqual([]);
});

test("a Hub page's rule takes its section's unit, and an ID the unit map names keeps that unit", () => {
  const rules = JSON.parse(readFileSync(join(ROOT, "specs", "rules.json"), "utf8"));
  // 218's Chats section is H5 while the page is H1; IH16 sits in a section of H1 and is mapped to H2.
  const chats = Object.values(rules).find((e: any) => e.page === "218-the-board.md" && e.heading === "What do Chats and a chat's page show?") as any;
  expect(chats.unit).toBe("H5");
  expect(rules.BD01.unit).toBe("H1");
  expect(rules.IH16.unit).toBe("H2");
  expect(rules.MV01.unit).toBe("later");
});

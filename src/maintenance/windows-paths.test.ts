import { filesNamedIn } from "../notes/references.ts";
import { expect, test } from "bun:test";
import { see } from "../check/findings.ts";
import { NOW, plain, testVault } from "../save/test-vault.ts";
import { writeVault } from "../vault/write.ts";
import { pathFixes } from "./fixes.ts";

test("[VU45] Windows paths inside the vault become links; neighboring vaults and traversal stay listed", () => {
  const t = testVault();
  try {
    const vault = "C:\\Users\\mara\\memory";
    const own = vault + "\\wiki\\life\\boiler.md";
    const neighbor = vault + "-old\\wiki\\life\\boiler.md";
    const escape = vault + "\\..\\other\\wiki\\life\\boiler.md";
    const original = plain("Guide", `See ${own}.\nKeep ${neighbor}.\nKeep ${escape}.`);
    writeVault(t.vault, [{ path: "wiki/life/boiler.md", bytes: plain("Boiler") }, { path: "wiki/life/guide.md", bytes: original }], "Paths");
    const fixes = pathFixes(t.vault, vault, see(t.vault, NOW));
    expect(fixes.changes).toHaveLength(1);
    const writes = fixes.changes[0]!.writes;
    expect(writes).toEqual([{ path: "wiki/life/guide.md", text: original.replace(own, "[[life/boiler]]") }]);
    expect(fixes.listed.map((l) => l.about[1]).sort()).toEqual([neighbor, escape].sort());
    writeVault(t.vault, writes.map((w) => ({ path: w.path, bytes: w.text! })), "Link path");
    expect(t.read("wiki/life/guide.md")).toContain("See [[life/boiler]].");
  } finally { t.s.done(); }
});

test("[VC39] a raw record's Windows or JSON-escaped file path still names its original", () => {
  const t = testVault();
  try {
    const root = "C:\\Users\\mara\\memory";
    const file = "files/2026/11/scan-ab12cd.pdf";
    writeVault(t.vault, [{ path: "raw/texts/scan.md", bytes: `Original at ${root}\\${file.replaceAll("/", "\\")}.` }], "Keep path");
    expect(filesNamedIn(t.read("raw/texts/scan.md"), [root])).toEqual([file]);
    expect(filesNamedIn(JSON.stringify({ path: file }).replaceAll("/", "\\/"), [])).toEqual([file]);
  } finally { t.s.done(); }
});

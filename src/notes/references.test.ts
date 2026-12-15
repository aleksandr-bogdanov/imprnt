import { filesNamedIn } from "./references.ts";
import { expect, test } from "bun:test";
import { testVault } from "../save/test-vault.ts";
import { writeVault } from "../vault/write.ts";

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

import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { plain, saved, testVault } from "../save/test-vault.ts";
import { gitOut } from "../test-scratch.ts";
import { writeVault } from "../vault/write.ts";
import { see } from "../check/findings.ts";
import { git } from "./git.ts";

test("[VU37][X39] parsed Git patches ignore color and external diff configuration", () => {
  const t = testVault();
  try {
    writeVault(t.vault, [{ path: "wiki/life/context.md", bytes: "Old context.\n" }], "First context");
    writeVault(t.vault, [{ path: "wiki/life/context.md", bytes: "New context.\n" }], "Next context");
    const external = join(t.s.root, "external-diff.cjs");
    writeFileSync(external, 'console.log("external diff replaced the patch");');
    gitOut(t.vault, "config", "diff.external", `node "${external.replaceAll("\\", "/")}"`);
    expect(gitOut(t.vault, "diff", "HEAD~1", "HEAD")).toContain("external diff replaced the patch");
    gitOut(t.vault, "config", "color.ui", "always");
    gitOut(t.vault, "config", "color.diff", "always");
    for (const args of [["diff", "HEAD~1", "HEAD"], ["diff-tree", "-p", "HEAD"], ["show", "HEAD"], ["log", "-1", "-p"]]) {
      const patch = git(t.vault, args);
      expect(patch).toContain("+New context.");
      expect(patch).toContain("-Old context.");
      expect(patch).not.toContain("\u001b[");
      expect(patch).not.toContain("external diff replaced");
    }
  } finally { t.s.done(); }
});

test("[X39][VC37] replacing a tracked note folder with a file stages its deletion and permits a save", () => {
  const t = testVault();
  try {
    writeVault(t.vault, [{ path: "wiki/life/trip/packing.md", bytes: plain("Packing") }], "Packing");
    rmSync(join(t.vault, "wiki/life/trip"), { recursive: true });
    writeFileSync(join(t.vault, "wiki/life/trip"), "Travel checklist");
    const r = saved(t.saveAs({ notes: [{ text: plain("Garden"), area: "life" }] }));
    expect(r.around.commit).not.toBeNull();
    expect(see(t.vault, new Date()).findings.map((f) => f.words).join(" ")).toContain("not a note");
    expect(gitOut(t.vault, "show", `${r.around.commit}:wiki/life/trip`)).toBe("Travel checklist");
    expect(t.has("wiki/life/garden.md")).toBe(true);
    expect(t.status()).toBe("");
  } finally { t.s.done(); }
});

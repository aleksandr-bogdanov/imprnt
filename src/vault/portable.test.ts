import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOW, plain, saved, testVault } from "../save/test-vault.ts";
import { portableName } from "../notes/portable.ts";
import { planSource } from "./records.ts";
import { writeVault } from "./write.ts";

// The device names Microsoft's file-naming rules reserve, with or without an extension.
const RESERVED = ["CON", "PRN", "AUX", "NUL",
  "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "COM¹", "COM²", "COM³",
  "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "LPT¹", "LPT²", "LPT³"];
const bad = (part: string) => /[<>:"/\\|?*\x00-\x1f\x7f]|[. ]$/.test(part) || RESERVED.includes(part.split(".")[0]!.toUpperCase());

test("[X41] every reserved device name becomes a name Windows can hold", () => {
  for (const name of RESERVED) {
    for (const given of [name, name.toLowerCase(), `${name.toLowerCase()}.txt`]) expect(bad(portableName(given))).toBe(false);
  }
  expect(portableName("console")).toBe("console");
});

test("[X41] titles, raw folders and originals get portable names on every machine", () => {
  const t = testVault();
  try {
    for (const title of ["CON", "NUL", "COM1", "LPT9", 'Meeting "final": <draft>? * | \\ /', "Report. "]) {
      const r = saved(t.saveAs({ notes: [{ text: plain(title), area: "life" }] }));
      expect(r.notes[0]!.path.split("/").every((p) => !bad(p))).toBe(true);
      expect(readFileSync(join(t.vault, r.notes[0]!.path), "utf8")).toContain(`# ${title}`);
      for (const kind of ["text", "binary"] as const) {
        const source = planSource(t.vault, { kind, bytes: title, what: title, folder: "CON", ext: ".txt" }, NOW);
        expect(source.path.split("/").every((p) => !bad(p))).toBe(true);
        writeVault(t.vault, [source.write!], "Keep original");
        expect(readFileSync(join(t.vault, source.path), "utf8")).toBe(title);
      }
    }
  } finally { t.s.done(); }
});

test("[X41] a hand-named file stays at its own path, including on filesystems that permit these names", () => {
  const t = testVault();
  try {
    const name = process.platform === "win32" ? "Hand Named.md" : 'Hand "Named".md';
    mkdirSync(join(t.vault, "wiki/life"), { recursive: true });
    writeFileSync(join(t.vault, "wiki/life", name), "Before");
    writeVault(t.vault, [{ path: `wiki/life/${name}`, bytes: "After" }], "Edit hand-named note");
    expect(readFileSync(join(t.vault, "wiki/life", name), "utf8")).toBe("After");
  } finally { t.s.done(); }
});

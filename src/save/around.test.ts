import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { RULES_FILE } from "../rules/change.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { start } from "../harvest/start.ts";
import { harvestSave } from "../harvest/calls.ts";
import { finish } from "../harvest/finish.ts";
import { openNote } from "../search/open.ts";
import { undo } from "../undo/undo.ts";
import { check } from "../check/check.ts";
import { changeSetting } from "../settings/change.ts";
import { setup } from "../setup/setup.ts";
import { commitAround, type Around } from "./around.ts";
import { MARA, NOW, plain, refused, saved, testVault, type TestVault } from "./test-vault.ts";

let t: TestVault;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const write = (path: string, text: string) => {
  mkdirSync(join(t.vault, path, ".."), { recursive: true });
  writeFileSync(join(t.vault, path), text);
};

test("[X39][RL27] a broken write around the Save tool is committed too and listed with the reason, and Undo reverts that commit", () => {
  write("wiki/life/untagged.md", plain("Untagged", `About ${MARA}.`, { tags: [] }));
  write("wiki/life/kind.md", plain("Kind", "Links [[people/nobody]].", { kind: "preference" }));
  const a = commitAround(t.vault, NOW);
  expect(a.commit).toBe(t.head());
  const listed = Object.fromEntries(a.broken.map((b) => [b.note, b.reasons.map((r) => [r.code, r.rule])]));
  expect(listed).toEqual({
    "life/untagged": [["NO_TAGS_OR_TITLE", "IG04"]],
    "life/kind": [["BROKEN_LINK", "IG05"], ["UNLINKED", "IG26"], ["UNKNOWN_FIELD", "IG48"]],
  });
  undo(t.vault, a.commit!);
  expect(t.has("wiki/life/untagged.md")).toBe(false);
  expect(t.has("wiki/life/kind.md")).toBe(false);
});

test("[X39][IG09] a note a script adds that another note already covers by its names is listed, as the Save tool would refuse it", () => {
  saved(t.saveAs({ notes: [{ text: plain("Mila Novak", `Knows ${MARA}.`, { aliases: ["Mila"] }), area: "life" }] }));
  write("wiki/work/mila.md", plain("Мила Новак", `Works with ${MARA}.`));
  const a = commitAround(t.vault, NOW);
  expect(a.broken).toEqual([{ note: "work/mila", reasons: [expect.objectContaining({ code: "COVERED", words: expect.stringContaining("life/mila-novak") })] }]);
});

test("[X39] a script that drops a table row from a note is listed, and a changed file in files/ is seen by its fingerprint", () => {
  const a = saved(t.saveAs({ notes: [{ text: plain("Prices", `For ${MARA}.\n\n| Item | Price |\n|---|---|\n| Tea | 3 EUR |\n| Cake | 4 EUR |`), area: "life" }], source: { what: "photo", file: new Uint8Array([1, 2, 3]), ext: ".jpg" } }));
  // A second note, before it in git's order and with letters of more than one byte, read in the same batch.
  saved(t.saveAs({ notes: [{ text: plain("Café menu", `For ${MARA}.\n\n- Crème brûlée: 6 EUR\n- Thé: 2 EUR`), area: "life" }] }));
  write("wiki/life/prices.md", t.read("wiki/life/prices.md").replace("| Cake | 4 EUR |\n", ""));
  write("wiki/life/cafe-menu.md", t.read("wiki/life/cafe-menu.md").replace("- Thé: 2 EUR\n", ""));
  chmodSync(join(t.vault, a.kept[0]!), 0o644); // Deliberate tampering bypasses the original's protection.
  writeFileSync(join(t.vault, a.kept[0]!), "changed");
  const around = commitAround(t.vault, NOW);
  expect(around.broken).toEqual(["life/cafe-menu", "life/prices"].map((note) => ({ note, reasons: [expect.objectContaining({ code: "DROPS", rule: "IG14" })] })));
  expect(around.files.map((r) => r.words)).toEqual([expect.stringContaining("is not the file")]);
});

/** A saved note whose serial number a hand edit drops: the change the Save tool's checks catch (IG14). */
const dropSerial = () => {
  saved(t.saveAs({ notes: [{ text: plain("Router", `Serial 12345, at home of ${MARA}.`), area: "life" }] }));
  write("wiki/life/router.md", plain("Router", `Serial unknown, at home of ${MARA}.`));
};
const dropped = (a: Around | undefined) => ({ commit: a?.commit, broken: a?.broken.map((b) => [b.note, b.reasons.map((r): string => r.code)]) });
/** The answer's part about the hand edit: the commit marked as written outside the Save tool, and the number it dropped. */
const audited = () => ({ commit: gitOut(t.vault, "log", "-1", "--format=%H", "--fixed-strings", "--grep=Written outside the Save tool").trim(), broken: [["life/router", ["DROPS"]]] });

test("[X39] Vault Check first commits what was written around core, runs the Save tool's checks on it, and answers with it", () => {
  dropSerial();
  expect(dropped(check(t.vault, { now: NOW }).around)).toEqual(audited());
});

test("[X39] a setting changed with the CLI's code first commits what was written around core, with what it breaks", () => {
  dropSerial();
  expect(dropped(changeSetting(t.vault, "lockWaitSeconds", "3", NOW).around)).toEqual(audited());
});

test("[X39] setup run on an existing vault first commits what was written around core, with what it breaks", () => {
  dropSerial();
  expect(dropped(setup({ vault: t.vault, fullName: "Mara Lind", now: NOW }).around)).toEqual(audited());
});

test("[X39] a call that writes, on settings that do not parse, refuses before it commits anything: the hand edits wait, unaudited, for Undo or a fix", () => {
  dropSerial();
  write(".imprnt/settings.json", "{");
  const head = t.head();
  for (const call of [() => check(t.vault, { now: NOW }), () => t.saveAs({ notes: [{ text: plain("Kettle", `Of ${MARA}.`), area: "life" }] }), () => changeSetting(t.vault, "lockWaitSeconds", "3", NOW)]) {
    expect(refusal(call).code).toBe("BAD_SETTINGS");
  }
  expect(t.head()).toBe(head);
});

test("[IG43] whatever is still uncommitted is committed before a save, and the save makes its own commit", () => {
  write("wiki/life/by-hand.md", plain("By hand", `About ${MARA}.`));
  const before = t.commits();
  const a = saved(t.saveAs({ notes: [{ text: plain("Saved", `About ${MARA}.`), area: "life" }], message: "Saved one note" }));
  expect(t.commits()).toBe(before + 2);
  expect(a.around.commit).toBe(gitOut(t.vault, "rev-parse", "HEAD~1").trim());
  expect(gitOut(t.vault, "log", "-2", "--format=%s").trim().split("\n")).toEqual(["Saved one note", "Written outside the Save tool"]);
  expect(gitOut(t.vault, "show", "--name-only", "--format=", "HEAD").trim()).toBe("wiki/life/saved.md");
});

test("[RL06] a save before the rules tool is refused; after the rules changed it is refused with the new rules, then goes through", () => {
  const text = plain("Boiler", `Of ${MARA}.`);
  const first = refused(t.saveAs({ notes: [{ text, area: "life" }], rulesRead: null }));
  expect(first.reasons.map((r) => [r.code, r.rule])).toEqual([["RULES_FIRST", "RL06"]]);
  const old = rulesStamp(readRules(t.vault));
  write(RULES_FILE, `${t.read(RULES_FILE)}\n- Write dates as 2026-11-12.\n`);
  const changed = refused(t.saveAs({ notes: [{ text, area: "life" }], rulesRead: old }));
  expect(changed.reasons.map((r) => r.code)).toEqual(["RULES_CHANGED"]);
  expect(changed.rules!.text).toContain("Write dates as 2026-11-12.");
  expect(t.has("wiki/life/boiler.md")).toBe(false);
  saved(t.saveAs({ notes: [{ text, area: "life" }], rulesRead: changed.rules!.stamp }));
});

test("[X11][X10] removing a note shows a preview and waits for the person's yes, even when they asked; with it the note goes, and Undo brings it back", () => {
  saved(t.saveAs({ notes: [{ text: plain("Old plan", `Of ${MARA}.`), area: "life" }] }));
  const before = t.commits();
  const ask = t.saveAs({ notes: [{ id: "life/old-plan", remove: true }] });
  expect(ask).toEqual({ status: "ask", remove: [{ id: "life/old-plan", title: "Old plan", summary: "Old plan, a note." }], around: expect.anything() });
  expect(t.has("wiki/life/old-plan.md")).toBe(true);
  expect(t.commits()).toBe(before);
  const a = saved(t.saveAs({ notes: [{ id: "life/old-plan", remove: true, yes: true }], message: "Removed the old plan" }));
  expect(a.notes).toEqual([{ id: "life/old-plan", path: "wiki/life/old-plan.md", change: "removed" }]);
  expect(t.has("wiki/life/old-plan.md")).toBe(false);
  expect(t.status()).toBe("");
  undo(t.vault, a.commit!);
  expect(t.has("wiki/life/old-plan.md")).toBe(true);
});

test("[X11] a note other notes link cannot be removed, since the save would leave broken links", () => {
  saved(t.saveAs({ notes: [{ text: plain("Car", `Of ${MARA}.`), area: "life" }, { text: plain("Service", "Of [[life/car]]."), area: "life" }] }));
  // No preview is asked for a removal the save would refuse.
  const r = refused(t.saveAs({ notes: [{ id: "life/car", remove: true }] }));
  expect(r.reasons.map((x) => [x.code, x.note])).toEqual([["BROKEN_LINK", "life/service"], ["UNLINKED", "life/service"]]);
  expect(t.has("wiki/life/car.md")).toBe(true);
});

for (const ignore of ["global", ".gitignore", ".git/info/exclude"])
for (const action of ["save", "harvest", "remove"]) test(`[X39] ${ignore} ignores cannot hide hand-written notes before ${action} and Undo restores them`, () => {
  const excludes = ignore === "global" ? join(t.s.home, "ignore") : join(t.vault, ignore);
  writeFileSync(excludes, "secret*\n");
  if (ignore === "global") gitOut(t.vault, "config", "--global", "core.excludesFile", excludes);
  const path = "wiki/life/secret-letter.md";
  const original = plain("Secret Letter", `The appointment is Thursday. ${MARA}`);
  write(path, original);
  let commit: string;
  let outside: string | null;
  if (action === "harvest") {
    const h = start(t.vault, { now: NOW });
    if (h.status !== "started") throw new Error(JSON.stringify(h));
    expect(openNote(h.tree, "life/secret-letter").text).toBe(original);
    outside = h.around.commit;
    const a = saved(harvestSave(h.harvest, { notes: [{ id: "life/secret-letter", text: original + "\nBring the letter.\n", read: openNote(h.tree, "life/secret-letter").fingerprint }], rulesRead: h.rulesStamp, now: NOW }));
    expect(finish(h.harvest, { now: NOW }).status).toBe("saved");
    commit = a.commit!;
  } else {
    const a = saved(t.saveAs({ notes: [action === "remove" ? { id: "life/secret-letter", remove: true, yes: true } : t.upd("life/secret-letter", original + "\nBring the letter.\n")] }));
    outside = a.around.commit;
    commit = a.commit!;
  }
  expect(outside).not.toBeNull();
  expect(gitOut(t.vault, "show", `${outside}:${path}`)).toBe(original);
  undo(t.vault, commit);
  expect(t.read(path)).toBe(original);
});

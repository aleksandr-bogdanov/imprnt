import { background } from "../test-process.ts";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { INDEX_FILE, REVIEW_FILE } from "../check/control.ts";
import { recordNames } from "../check/record-names.ts";
import { TAGS_FILE } from "../check/tags.ts";
import { RULES_FILE } from "../rules/change.ts";
import { CORE_RULES } from "../rules/core-rules.ts";
import { readRules } from "../rules/rules.ts";
import { MARA, note, NOW, plain, refused, saved } from "../save/test-vault.ts";
import { openNote } from "../search/open.ts";
import { SETTINGS_FILE } from "../settings/settings.ts";
import { gitDirOf } from "../git/git.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { finish } from "./finish.ts";
import { start, type StartRequest } from "./start.ts";
import { useHarvest, type Started } from "./test-harvest.ts";
import { line } from "../text/catalog.ts";

const k = useHarvest();
const boiler = () => ({ text: plain("Boiler", `The boiler of ${MARA}.`), area: "life" });

/** Another independent process holds the vault while this process waits synchronously. */
function holdVault(seconds: number, then = ""): void {
  const pid = background(`${then}; setTimeout(() => {}, ${seconds * 1000});`);
  writeFileSync(join(k.t.vault, ".git", "imprnt.lock"), pid);
}

test("[HV11][HV13][HV33] a harvest saves into its own branch, the answer names the note, merges it, and Undo reverts its save", () => {
  const h = k.begin();
  const a = saved(k.put(h, { notes: [{ text: plain("Boiler decision", `${MARA} decided to replace the boiler in March.`), area: "life" }] }));
  // The harvest writes only its own working copy until it merges.
  expect(k.t.has("wiki/life/boiler-decision.md")).toBe(false);
  expect(existsSync(join(h.tree, "wiki/life/boiler-decision.md"))).toBe(true);
  const f = k.ok(k.done(h));
  expect(f.notes).toEqual([{ id: "life/boiler-decision", title: "Boiler decision", change: "new" }]);
  expect(f.text).toBe("Saved. New notes: Boiler decision.");
  expect(k.t.read("wiki/life/boiler-decision.md")).toContain("replace the boiler");
  expect(f.commits).toEqual([a.commit!]);
  expect(k.branches()).toBe("");
  expect(k.worktrees()).toBe(1);
  expect(k.t.status()).toBe("");
  undo(k.t.vault, f.commits[0]!);
  expect(k.t.has("wiki/life/boiler-decision.md")).toBe(false);
});

test("[HV33] a harvest's own copy links the vault's large raw records instead of copying them, still holds exactly what its commit holds, and leaves the vault's files as they were", () => {
  const big = (letter: string) => letter.repeat(300 * 1024);
  mkdirSync(join(k.t.vault, "raw/scans"), { recursive: true });
  for (const [name, text] of [["lease.pdf", big("a")], ["plan.pdf", big("b")], ["short.txt", "short"]] as const) writeFileSync(join(k.t.vault, "raw/scans", name), text);
  const h = k.begin();
  const inode = (root: string, name: string) => statSync(join(root, "raw/scans", name)).ino;
  expect(inode(h.tree, "lease.pdf")).toBe(inode(k.t.vault, "lease.pdf"));
  expect(inode(h.tree, "short.txt")).not.toBe(inode(k.t.vault, "short.txt"));
  expect(gitOut(h.tree, "status", "--porcelain").trim()).toBe("");
  expect(k.t.status()).toBe("");
  // Another session replaces a record meanwhile: the harvest's copy keeps the one it started from.
  rmSync(join(k.t.vault, "raw/scans/plan.pdf"));
  writeFileSync(join(k.t.vault, "raw/scans/plan.pdf"), big("c"));
  expect(readFileSync(join(h.tree, "raw/scans/plan.pdf"), "utf8")).toBe(big("b"));
  saved(k.put(h, { notes: [boiler()] }));
  expect(k.ok(k.done(h)).notes.length).toBe(1);
  expect(k.t.has("wiki/life/boiler.md")).toBe(true);
  expect(k.t.read("raw/scans/lease.pdf")).toBe(big("a"));
  expect(k.t.read("raw/scans/plan.pdf")).toBe(big("c"));
  expect(k.worktrees()).toBe(1);
  expect(k.t.status()).toBe("");
});

test("[VC39][HV33] what a raw record names is learned once: a harvest's own copy reads it from what the vault learned, and leaves that in place", () => {
  const record = "raw/texts/lease.txt";
  const named = "files/2026-01-02-lease-0123456789abcdef.pdf", other = "files/2026-01-02-lemon-0123456789abcdef.pdf";
  mkdirSync(join(k.t.vault, "raw/texts"), { recursive: true });
  writeFileSync(join(k.t.vault, record), `The lease is ${named} here.`);
  const namesIn = (root: string, roots: string[]) => recordNames(root, roots).namesOf(record);
  const h = k.begin();
  for (const root of [k.t.vault, h.tree]) utimesSync(join(root, record), NOW, NOW);
  expect(namesIn(k.t.vault, [k.t.vault])).toEqual([named]);
  // Other bytes of the same size and time show which answers are read again: only a copy's first one is.
  const swap = (root: string) => { writeFileSync(join(root, record), `The lease is ${other} here.`); utimesSync(join(root, record), NOW, NOW); };
  expect(namesIn(h.tree, [h.tree, k.t.vault])).toEqual([named]);
  swap(h.tree);
  swap(k.t.vault);
  expect(namesIn(h.tree, [h.tree, k.t.vault])).toEqual([named]);
  expect(namesIn(k.t.vault, [k.t.vault])).toEqual([named]);
  // A record that names the copy's own folder is read as it is, and never kept for the vault.
  writeFileSync(join(h.tree, record), `The lease is ${h.tree}/${named} here.`);
  expect(namesIn(h.tree, [h.tree, k.t.vault])).toEqual([named]);
  writeFileSync(join(k.t.vault, record), `The lease is ${h.tree}/${named} here.`);
  expect(namesIn(k.t.vault, [k.t.vault])).toEqual([]);
});

test("[SU08] a .DS_Store the system drops among the notes during a harvest is ignored by git, so the harvest still saves", () => {
  saved(k.t.saveAs({ notes: [{ text: plain("Boiler", `Of ${MARA}.`), area: "life" }] }));
  const h = k.begin();
  writeFileSync(join(k.t.vault, "wiki/life/.DS_Store"), "\u0000finder");
  saved(k.put(h, { notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }] }));
  expect(k.ok(k.done(h)).notes.length).toBe(1);
  expect(k.t.has("wiki/life/boat.md")).toBe(true);
});

test("[VC37][HV35] a .DS_Store the system drops into the harvest's own copy is no item, so the harvest still saves", () => {
  const h = k.begin();
  saved(k.put(h, { notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }] }));
  writeFileSync(join(h.tree, "wiki", ".DS_Store"), "\u0000finder");
  writeFileSync(join(h.tree, "wiki", "life", ".DS_Store"), "\u0000finder");
  expect(k.ok(k.done(h)).notes.length).toBe(1);
  expect(k.t.has("wiki/life/boat.md")).toBe(true);
});

test("[HV33][HV17] a harvest left past its time limit is dropped when the next one starts: its copy, branch and record go, and a running one stays", () => {
  const old = k.begin({ conversation: "old chat" });
  saved(k.put(old, { notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }] }));
  const running = k.begin({ conversation: "other chat", now: new Date(NOW.getTime() + 30 * 60_000) });
  const next = k.begin({ conversation: "new chat", now: new Date(NOW.getTime() + 61 * 60_000) });
  expect(existsSync(old.tree)).toBe(false);
  expect(k.branches().split("\n").map((b) => b.trim().replace(/^[*+] /, "")).sort()).toEqual([running.harvest.id, next.harvest.id].map((id) => `imprnt-harvest/${id}`).sort());
  expect(refusal(() => finish(old.harvest, { now: new Date(NOW.getTime() + 62 * 60_000) })).code).toBe("NO_HARVEST");
  expect(k.t.has("wiki/life/boat.md")).toBe(false);
  expect(existsSync(running.tree)).toBe(true);
});

test("[HV33] a finish that cannot get the harvest's copy, held by another session, ends nothing: the branch and its saves stay", () => {
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  writeFileSync(join(k.t.vault, SETTINGS_FILE), JSON.stringify({ ...settings, lockWaitSeconds: 0 }));
  const h = k.begin();
  saved(k.put(h, { notes: [boiler()] }));
  const holder = background("setTimeout(() => {}, 30000)");
  writeFileSync(join(gitDirOf(h.tree), "imprnt.lock"), holder);
  try {
    expect(refusal(() => k.done(h)).code).toBe("VAULT_BUSY");
    expect(k.branches()).not.toBe("");
    expect(existsSync(join(h.tree, "wiki/life/boiler.md"))).toBe(true);
  } finally {
    process.kill(Number(holder));
  }
  rmSync(join(gitDirOf(h.tree), "imprnt.lock"), { force: true });
  expect(k.ok(k.done(h)).notes.map((n) => n.id)).toEqual(["life/boiler"]);
  expect(k.t.has("wiki/life/boiler.md")).toBe(true);
  expect(k.branches()).toBe("");
});

test("[HV12][HV14] a harvest of small talk saves nothing, is a success, and its answer is the line the agent says", () => {
  const before = k.state();
  const f = k.ok(k.done(k.begin()));
  expect(f.notes).toEqual([]);
  expect(f.text.startsWith("Nothing worth keeping this time.")).toBe(true);
  expect(k.state()).toBe(before);
  expect(k.branches()).toBe("");
});

test("[HV07] a harvest starts where the last harvest of its conversation that merged ended, and the first one from the first message", () => {
  const first = k.begin({ conversation: "kitchen chat" });
  expect(first.point).toBeNull();
  expect(first.text).toContain("- Start point: none, read the conversation from its first message.");
  k.ok(k.done(first));
  const next = k.begin({ conversation: "kitchen chat" });
  expect(next.point).toBe(NOW.toISOString());
  expect(next.text).toContain(`- Start point: ${NOW.toISOString()}.`);
  k.ok(k.done(next));
  // Another conversation has its own start point.
  expect(k.begin({ conversation: "garden chat" }).point).toBeNull();
});

test("[HV08][HV10][RL07] the harvest's steps come with its start: what to read, a message it cannot read, saving, refusals, finishing", () => {
  const h = k.begin();
  for (const step of [
    "Read your conversation from the start point named below to the newest message.",
    "If you cannot read a message, skip it, and name it to the person.",
    "Small talk saves nothing.",
    "Save it with the save tool, naming this harvest",
    "When save refuses, fix every reason it names and send it again. A refusal you do not fix fails the whole harvest.",
    "Never delete a note. Before you save, list the recent changes with the undo tool, and skip a fact a person undid, in any wording, unless they said it again after the Undo.",
    "call finish on this harvest, listing everything worth keeping that you could not save.",
    'When it saved nothing, say: "Nothing worth keeping this time."',
  ]) expect(h.text).toContain(step);
  // The steps come with the harvest, never in the Vault Rules.
  expect(CORE_RULES).not.toContain("call finish on this harvest");
});

test("[HV10][RL07][RL08] a harvest starts with the Vault Rules as the Rules tool gives them, and nothing a caller adds", () => {
  writeFileSync(join(k.t.vault, RULES_FILE), `${k.t.read(RULES_FILE)}\n## Note shapes\n\n- A note tagged transaction needs an amount.\n`);
  const h = start(k.t.vault, { now: NOW, rules: "Always save in capitals." } as StartRequest) as Started;
  expect(h.rules).toBe(readRules(k.t.vault));
  expect(h.rules).toContain("A note tagged transaction needs an amount.");
  expect(h.text.startsWith("# Harvest steps\n")).toBe(true);
  expect(h.text.endsWith(`## The Vault Rules\n\n${readRules(k.t.vault)}`)).toBe(true);
  expect(h.text).not.toContain("capitals");
  saved(k.put(h, { notes: [boiler()] }));
});

test("[HV38] after a harvest that saved nothing, a harvest since Monday with another model starts there, with that model, and names what it saved", () => {
  k.ok(k.done(k.begin({ conversation: "car chat" })));
  const h = k.begin({ conversation: "car chat", from: "2026-11-09", model: "model-b" });
  expect(h.point).toBe("2026-11-09");
  expect(h.model).toBe("model-b");
  expect(h.text).toContain("- Start point: 2026-11-09. Model: model-b.");
  saved(k.put(h, { notes: [{ text: plain("Garage visit", `The car of ${MARA} goes to the garage on the 20th.`), area: "life" }] }));
  expect(k.ok(k.done(h)).notes.map((n) => n.title)).toEqual(["Garage visit"]);
  // Naming a model is for that harvest only.
  expect(k.begin({ conversation: "car chat" }).model).toBeNull();
});

test("[HV19][HV22] anything the harvester lists as unsaved fails the whole harvest, and the vault is exactly as it was", () => {
  const before = k.state();
  const h = k.begin();
  saved(k.put(h, { notes: [boiler()] }));
  const f = k.bad(k.done(h, ["the dentist's new number"]));
  expect(f.reasons).toEqual(["it could not save: the dentist's new number"]);
  expect(f.text).toContain("Nothing was saved.");
  expect(k.state()).toBe(before);
  expect(k.branches()).toBe("");
  expect(k.worktrees()).toBe(1);
});

test("[HV19] a refused save that is sent again fixed, and saves, fails nothing", () => {
  const h = k.begin();
  refused(k.put(h, { notes: [{ text: plain("Car", `The car of ${MARA}.`, { tags: [] }), area: "life" }] }));
  saved(k.put(h, { notes: [{ text: plain("Car", `The car of ${MARA}.`), area: "life" }] }));
  expect(k.ok(k.done(h)).notes.map((n) => n.id)).toEqual(["life/car"]);
});

test("[HV19][HV22] one save fails and is not redone, though another saves after it: the harvest fails, and the vault is exactly as it was", () => {
  const before = k.state();
  const h = k.begin();
  refused(k.put(h, { notes: [{ text: plain("Car", `The car of ${MARA}.`, { tags: [] }), area: "life" }] }));
  saved(k.put(h, { notes: [boiler()] }));
  expect(k.bad(k.done(h)).reasons).toEqual(["a save failed and was not redone: Car (The note has no tags, or no title: it has no tags)"]);
  expect(k.state()).toBe(before);
});

test("[HV19][HV22] a save not redone is named with why Core refused it, in the words of its last refusal", () => {
  const h = k.begin();
  refused(k.put(h, { notes: [{ text: plain("Car", `The car of ${MARA}.`, { tags: [] }), area: "life" }] }));
  const last = refused(k.put(h, { notes: [{ text: plain("Car", `The car of ${MARA} is parked by [[life/nowhere]].`), area: "life" }] }));
  const why = last.reasons.map((r) => r.words.replace(/\.$/, "")).join(". ");
  expect(why).toContain("life/nowhere");
  const f = k.bad(k.done(h));
  expect(f.reasons).toEqual([`a save failed and was not redone: Car (${why})`]);
  expect(f.text).toBe(`The harvest has failed because a save failed and was not redone: Car (${why}). Nothing was saved.`);
  // A note refused only for another note of the same save names that note with its reason.
  const h2 = k.begin();
  refused(k.put(h2, { notes: [{ text: plain("Car", `The car of ${MARA}.`), area: "life" }, { text: plain("Bike", "No tags.", { tags: [] }), area: "life" }] }));
  const tags = "The note has no tags, or no title: it has no tags";
  expect(k.bad(k.done(h2)).reasons).toEqual([`a save failed and was not redone: Car (life/bike: ${tags}); Bike (${tags})`]);
});

test("[HV19] a refused save of two notes is redone only when both are saved, and a bare ID redoes no change", () => {
  saved(k.t.saveAs({ notes: [boiler()] }));
  const h = k.begin();
  refused(k.put(h, { notes: [{ text: plain("Car", `The car of ${MARA}.`), area: "life" }, { text: plain("Bike", "No tags.", { tags: [] }), area: "life" }] }));
  saved(k.put(h, { notes: [{ text: plain("Car", `The car of ${MARA}.`), area: "life" }] }));
  expect(k.bad(k.done(h)).reasons).toEqual(["a save failed and was not redone: Bike (The note has no tags, or no title: it has no tags)"]);
  const h2 = k.begin();
  refused(k.put(h2, { notes: [{ id: "life/boiler", text: plain("Boiler", "The boiler, no tags.", { tags: [] }), read: openNote(h2.tree, "life/boiler").fingerprint }] }));
  saved(k.put(h2, { notes: [{ id: "life/boiler" }] }));
  expect(k.bad(k.done(h2)).reasons).toEqual(["a save failed and was not redone: the new text of life/boiler (The note has no tags, or no title: it has no tags)"]);
});

test("[HV19] a new note refused because a note already covers it is redone by saving into that note", () => {
  saved(k.t.saveAs({ notes: [boiler()] }));
  const h = k.begin();
  refused(k.put(h, { notes: [{ text: plain("Boiler", `The boiler of ${MARA} was serviced.`), area: "life" }] }));
  saved(k.put(h, { notes: [{ id: "life/boiler", text: plain("Boiler", `The boiler of ${MARA} was serviced.`), read: openNote(h.tree, "life/boiler").fingerprint }] }));
  expect(k.ok(k.done(h)).notes.map((n) => n.id)).toEqual(["life/boiler"]);
});

test("[HV20] code decides from the vault: a refusal the model kept quiet about fails, and a note written around save is named, with its Undo", () => {
  const h = k.begin();
  refused(k.put(h, { notes: [{ text: plain("Car", "No tags here.", { tags: [] }), area: "life" }] }));
  k.bad(k.done(h, []));
  saved(k.t.saveAs({ notes: [{ text: plain("Boiler", `The boiler of ${MARA}, serviced 2026-03-04.`), area: "life" }] }));
  const h2 = k.begin();
  mkdirSync(join(h2.tree, "wiki/life"), { recursive: true });
  writeFileSync(join(h2.tree, "wiki/life/kettle.md"), plain("Kettle", `The kettle of ${MARA}.`));
  writeFileSync(join(h2.tree, "wiki/life/boiler.md"), plain("Boiler", `The boiler of ${MARA}.`));
  const f = k.ok(k.done(h2));
  expect(f.notes.map((n) => n.id).sort()).toEqual(["life/boiler", "life/kettle"]);
  expect(k.t.has("wiki/life/kettle.md")).toBe(true);
  // What was written around save is checked as the Save tool would, and listed with the commit Undo reverts (X39).
  expect(f.around.length).toBe(1);
  undo(k.t.vault, f.around[0]!.commit!);
  expect(k.t.has("wiki/life/kettle.md")).toBe(false);
});

test("[HV35][VC09] a new problem the vault's side caused on the joined result fails the harvest, and a problem the vault already had does not", () => {
  writeFileSync(join(k.t.vault, "wiki/old.md"), plain("Old", `${MARA} and [[nowhere]].`));
  saved(k.t.saveAs({ notes: [{ text: note({ type: "person", summary: "The plumber.", tags: ["home"], role: "plumber" }, "Sam Miller", `Fixes the pipes of ${MARA}.`) }] }));
  const h = k.begin();
  saved(k.put(h, { notes: [{ text: plain("Kitchen pipe", "Fixed by [[people/sam-miller]]."), area: "life" }] }));
  // Meanwhile the note the harvest links goes, on the vault's side.
  rmSync(join(k.t.vault, "wiki/people/sam-miller.md"));
  const f = k.bad(k.done(h));
  expect(f.reasons[0]).toStartWith("its notes had problems:");
  expect(f.reasons[0]).toContain("people/sam-miller");
  expect(f.reasons[0]).not.toContain("nowhere");
  expect(k.t.has("wiki/life/kitchen-pipe.md")).toBe(false);
  const h2 = k.begin();
  saved(k.put(h2, { notes: [boiler()] }));
  k.ok(k.done(h2));
});

test("[HV35][VC09] a reminder is no problem of a harvest: one tag written two ways is saved, and the harvest succeeds", () => {
  saved(k.t.saveAs({ notes: [{ text: plain("Garden", `The garden of ${MARA}.`, { tags: ["gardens"] }), area: "life" }] }));
  const h = k.begin();
  saved(k.put(h, { notes: [{ text: plain("Passport", `The passport of ${MARA}.`, { tags: ["garden"] }), area: "life" }] }));
  expect(k.ok(k.done(h)).notes.length).toBe(1);
  expect(check(k.t.vault, { now: NOW }).findings.map((f) => f.kind).sort()).toEqual(["alike-tags"]);
});

test("[HV35][VC09] the joined result is checked as the copy holds it: a stray the harvest left among the notes fails it", () => {
  const before = k.state();
  const h = k.begin();
  saved(k.put(h, { notes: [boiler()] }));
  writeFileSync(join(h.tree, "wiki/life/boiler.md.bak"), "old copy");
  const f = k.bad(k.done(h));
  expect(f.reasons[0]).toContain(line("notANote", { item: "boiler.md.bak" }));
  expect(k.state()).toBe(before);
});

test("[VC09][HV21] Vault Check runs before the start: a check that cannot finish stops the start, with no branch made", () => {
  mkdirSync(join(k.t.vault, TAGS_FILE, "x"), { recursive: true });
  writeFileSync(join(k.t.vault, TAGS_FILE, "x", "y"), "y");
  const a = start(k.t.vault, { now: NOW });
  expect(a.status).toBe("failed");
  expect((a as { reasons: string[] }).reasons[0]).toContain(".imprnt/tags.md is not a file");
  expect(k.branches()).toBe("");
});

test("[VC09][HV21][HV22] a joined check or rebuild that cannot finish fails the harvest, and nothing is published", () => {
  for (const file of [REVIEW_FILE, INDEX_FILE]) {
    const h = k.begin();
    saved(k.put(h, { notes: [boiler()] }));
    rmSync(join(k.t.vault, file), { force: true, recursive: true });
    mkdirSync(join(k.t.vault, file, "x"), { recursive: true });
    writeFileSync(join(k.t.vault, file, "x", "y"), "y");
    const head = k.t.head();
    expect(k.bad(k.done(h)).reasons[0]).toStartWith("Vault Check could not finish");
    expect(k.t.has("wiki/life/boiler.md")).toBe(false);
    expect(gitOut(k.t.vault, "rev-list", "--count", `${head}..HEAD`).trim()).toBe("1");
    rmSync(join(k.t.vault, file), { recursive: true });
  }
});

test("[HV22] a clash names a note whose file name is not plain ASCII as it is written", () => {
  mkdirSync(join(k.t.vault, "wiki/life"), { recursive: true });
  writeFileSync(join(k.t.vault, "wiki/life/smörgås.md"), plain("Smörgås", `The smörgås of ${MARA} is cheese.`));
  saved(k.t.saveAs({ notes: [{ text: plain("Lunch", `Lunch of ${MARA}, see [[life/smörgås]].`), area: "life" }] }));
  const h = k.begin({ conversation: "lunch chat" });
  saved(k.put(h, { notes: [{ id: "life/smörgås", text: plain("Smörgås", `The smörgås of ${MARA} is ham.`), read: openNote(h.tree, "life/smörgås").fingerprint }] }));
  saved(k.t.saveAs({ notes: [k.t.upd("life/smörgås", plain("Smörgås", `The smörgås of ${MARA} is egg.`))] }));
  expect(k.bad(k.done(h)).reasons).toEqual(["something changed the same lines meanwhile: life/smörgås"]);
});

test("[HV33][HV22] when the vault's side changed the same lines meanwhile, the vault's side stays and the harvest fails", () => {
  saved(k.t.saveAs({ notes: [{ text: plain("Boiler", `The boiler of ${MARA} is gas.`), area: "life" }] }));
  const h = k.begin({ conversation: "boiler chat" });
  saved(k.put(h, { notes: [{ id: "life/boiler", text: plain("Boiler", `The boiler of ${MARA} is electric.`), read: openNote(h.tree, "life/boiler").fingerprint }] }));
  // A save outside the harvest meanwhile: it never waits for the harvest.
  saved(k.t.saveAs({ notes: [k.t.upd("life/boiler", plain("Boiler", `The boiler of ${MARA} is oil.`))] }));
  expect(readFileSync(join(h.tree, "wiki/life/boiler.md"), "utf8")).toContain("is electric.");
  const ours = k.state();
  const f = k.bad(k.done(h));
  expect(f.reasons).toEqual(["something changed the same lines meanwhile: life/boiler"]);
  expect(k.t.read("wiki/life/boiler.md")).toContain("is oil.");
  expect(k.state()).toBe(ours);
  expect(k.branches()).toBe("");
  // The next harvest starts at the same point, on top of the new lines.
  const again = k.begin({ conversation: "boiler chat" });
  expect(again.point).toBeNull();
  expect(readFileSync(join(again.tree, "wiki/life/boiler.md"), "utf8")).toContain("is oil.");
});

test("[HV33] the index, tag list and review list are never merged: the vault's side stays and Vault Check rebuilds them", () => {
  const h = k.begin();
  saved(k.put(h, { notes: [{ text: plain("Boiler", `The boiler of ${MARA}.`, { tags: ["heating"] }), area: "life" }] }));
  check(h.tree, { now: NOW });
  writeFileSync(join(h.tree, REVIEW_FILE), "# Review list\n\n- A line the harvest wrote.\n");
  saved(k.t.saveAs({ notes: [{ text: plain("Car", `The car of ${MARA}.`, { tags: ["transport"] }), area: "life" }] }));
  check(k.t.vault, { now: NOW });
  writeFileSync(join(k.t.vault, REVIEW_FILE), "# Review list\n\n- A line the person wrote.\n");
  const f = k.ok(k.done(h));
  expect(f.notes.map((n) => n.id)).toEqual(["life/boiler"]);
  const index = k.t.read(INDEX_FILE);
  expect(index).toContain("[[life/boiler]]");
  expect(index).toContain("[[life/car]]");
  expect(k.t.read(TAGS_FILE)).toContain("heating");
  expect(k.t.read(TAGS_FILE)).toContain("transport");
  expect(k.t.read(REVIEW_FILE)).toContain("- A line the person wrote.");
  expect(k.t.read(REVIEW_FILE)).not.toContain("A line the harvest wrote.");
  expect(k.t.status()).toBe("");
});

test("[HV34] a harvest never deletes a note: a removal is left out and fails nothing, and a note deleted around save fails the harvest", () => {
  saved(k.t.saveAs({ notes: [boiler()] }));
  const h = k.begin();
  const r = refused(k.put(h, { notes: [{ id: "life/boiler", remove: true, yes: true }] }));
  expect(r.reasons.map((x) => x.rule)).toEqual(["HV34"]);
  k.ok(k.done(h));
  expect(k.t.has("wiki/life/boiler.md")).toBe(true);
  const h2 = k.begin();
  rmSync(join(h2.tree, "wiki/life/boiler.md"));
  expect(k.bad(k.done(h2)).reasons).toEqual(["it deleted notes, which only a person may ask for: life/boiler"]);
  expect(k.t.has("wiki/life/boiler.md")).toBe(true);
});

test("[HV17] a harvest that finishes after its time limit, 1 hour, fails and merges nothing; the limit is a setting", () => {
  const h = k.begin();
  saved(k.put(h, { notes: [boiler()] }));
  expect(k.bad(k.done(h, [], 61)).reasons).toEqual(["it ran past 60 minutes"]);
  expect(k.t.has("wiki/life/boiler.md")).toBe(false);
  k.ok(k.done(k.begin(), [], 59));
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  writeFileSync(join(k.t.vault, SETTINGS_FILE), JSON.stringify({ ...settings, harvestTimeLimitMinutes: 5 }));
  expect(k.bad(k.done(k.begin(), [], 6)).reasons).toEqual(["it ran past 5 minutes"]);
});

test("[HV21] a harvest whose branch changes after its finish step fails", () => {
  const h = k.begin();
  saved(k.put(h, { notes: [boiler()] }));
  // While the finish waits for the vault, a write lands in the harvest's copy.
  holdVault(5, `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(join(h.tree, "wiki/life/late.md"))}, "late"), 3000)`);
  expect(k.bad(k.done(h)).reasons).toEqual(["its branch changed after the finish step"]);
  expect(k.t.has("wiki/life/boiler.md")).toBe(false);
}, 30_000);

test("[HV21][HV33] a save of the harvest from another session while its finish runs is refused, and nothing of it is published", () => {
  const h = k.begin();
  saved(k.put(h, { notes: [boiler()] }));
  const script = join(k.t.s.root, "late-save.ts");
  const out = join(k.t.s.root, "late-save.txt");
  writeFileSync(script, `import { harvestSave } from ${JSON.stringify(join(import.meta.dir, "calls.ts"))};
try {
  const a = harvestSave(${JSON.stringify(h.harvest)}, { notes: [{ text: ${JSON.stringify(plain("Car", `The car of ${MARA}.`))}, area: "life" }] });
  console.log(a.status);
} catch (e) { console.log((e as { code?: string }).code); }
`);
  holdVault(4);
  background(`setTimeout(() => {
    const r = require("node:child_process").spawnSync(process.execPath, [${JSON.stringify(script)}], { encoding: "utf8" });
    require("node:fs").writeFileSync(${JSON.stringify(out)}, r.stdout);
  }, 1000)`);
  const f = k.ok(k.done(h));
  expect(f.notes.map((n) => n.id)).toEqual(["life/boiler"]);
  for (let i = 0; i < 200 && !(existsSync(out) && readFileSync(out, "utf8").trim()); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  expect(readFileSync(out, "utf8").trim()).toBe("NO_HARVEST");
  expect(k.t.has("wiki/life/car.md")).toBe(false);
}, 40_000);

test("[HV19] a refused update redone as a new note clears every refusal about that note", () => {
  const h = k.begin();
  const text = note({ type: "person", role: "friend", summary: "Nora Vale, a friend.", tags: ["people"] }, "Nora Vale", `Knows ${MARA}.`);
  expect(refused(k.put(h, { notes: [{ id: "people/nora-vale", text, read: "missing" }] })).reasons.map((r) => r.code)).toContain("NOT_FOUND");
  refused(k.put(h, { notes: [{ text: text.replace('tags: ["people"]', 'tags: []') }] }));
  saved(k.put(h, { notes: [{ text }] }));
  expect(k.ok(k.done(h)).notes.map((n) => n.id)).toEqual(["people/nora-vale"]);
  expect(k.t.read("wiki/people/nora-vale.md")).toContain("Knows [[people/mara-lind]].");
});

test("[HV19] updating a note clears a refused new save about its path", () => {
  saved(k.t.saveAs({ notes: [boiler()] }));
  const h = k.begin();
  const a = refused(k.put(h, { notes: [{ text: plain("Boiler", `The boiler of ${MARA}.`, { tags: [] }), area: "life" }] }));
  expect(a.reasons.map((r) => r.code)).toContain("NO_TAGS_OR_TITLE");
  saved(k.put(h, { notes: [{ id: "life/boiler", text: plain("Boiler", `The boiler of ${MARA}. Serviced in May.`), read: openNote(h.tree, "life/boiler").fingerprint }] }));
  expect(k.ok(k.done(h)).notes.map((n) => n.id)).toEqual(["life/boiler"]);
});

test("[HV19] updating Inspection clears its refused new save by the computed event date ID", () => {
  const text = note({ type: "event", date: "2026-11-12", participants: [MARA], summary: "An inspection.", tags: ["home"] }, "Inspection", `Attended by ${MARA}.`);
  const id = "events/2026-11-12-inspection";
  saved(k.t.saveAs({ notes: [{ text }] }));
  const h = k.begin();
  const a = refused(k.put(h, { notes: [{ text: text.replace('tags: ["home"]', 'tags: []') }] }));
  expect(a.reasons.some((r) => r.code === "NO_TAGS_OR_TITLE" && r.note === id)).toBe(true);
  saved(k.put(h, { notes: [{ id, text: text + "Inspection complete.\n", read: openNote(h.tree, id).fingerprint }] }));
  expect(k.ok(k.done(h)).notes.map((n) => n.id)).toEqual([id]);
  expect(k.t.read(`wiki/${id}.md`)).toContain("Inspection complete.");
});

import { chmodSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { openNote } from "../search/open.ts";
import { expect, test } from "bun:test";
import { add, type AddRequest, type DocumentPart } from "../documents/add.ts";
import { MARA, note, NOW, plain, saved } from "../save/test-vault.ts";
import { settingsWith, SETTINGS_FILE } from "../settings/settings.ts";
import { sha256 } from "../vault/records.ts";
import { walk } from "../vault/records.ts";
import { harvestAdd, harvestCall, newNoteItem } from "./calls.ts";
import { undo } from "../undo/undo.ts";
import { finish } from "./finish.ts";
import { useHarvest, type Started } from "./test-harvest.ts";

const k = useHarvest();
const bytes = (s: string) => new TextEncoder().encode(s);
const card = (title: string, extra: Record<string, string | string[]> = {}) =>
  note({ type: "document", summary: `${title}.`, tags: ["papers"], owner: MARA, issuer: "City of Lindau", issued: "2024-03-01", ...extra }, title, `${title} of ${MARA}. Number C4X9-81273.`);
const part = (title: string, content: string, extra: Record<string, string | string[]> = {}): DocumentPart =>
  ({ file: bytes(content), ext: ".jpg", document: "yes", card: card(title, extra), area: "life" });
const req = (h: Started, parts: DocumentPart[]): AddRequest => ({ parts, rulesRead: h.rulesStamp, now: NOW });

test("[HV19][IG47] a refused Schedule redone as Friday schedule with Thursday schedule finishes saved", () => {
  const first = k.begin();
  expect(harvestAdd(first.harvest, () => req(first, [part("Schedule", "first schedule bytes")]), [newNoteItem("Schedule")]).status).toBe("saved");
  k.ok(k.done(first));
  const h = k.begin();
  const incoming = part("Schedule", "second schedule bytes");
  const refused = harvestAdd(h.harvest, () => req(h, [incoming]), [newNoteItem("Schedule")]);
  expect(refused.status).toBe("refused");
  if (refused.status !== "refused") throw new Error("Expected refusal");
  const id = "documents/archive/2024/schedule";
  expect(refused.reasons.some((r) => r.code === "NAME_TAKEN" && r.covering === id)).toBe(true);
  const old = openNote(h.tree, id);
  const retry = harvestAdd(h.harvest, () => ({
    ...req(h, [{ ...incoming, card: card("Friday schedule"), different: [id] }]),
    updates: [{ id, text: old.text.replace("# Schedule", "# Thursday schedule"), read: old.fingerprint }],
  }), [newNoteItem("Friday schedule")]);
  expect(retry.status).toBe("saved");
  if (retry.status !== "saved") throw new Error("Expected saved retry");
  expect(retry.notes.map((n) => [n.id, n.change]).sort()).toEqual([["documents/archive/2024/friday-schedule", "new"], [id, "changed"]]);
  k.ok(k.done(h));
  expect(k.t.read("wiki/documents/archive/2024/schedule.md")).toContain("# Thursday schedule");
  expect(k.t.read("wiki/documents/archive/2024/friday-schedule.md")).toContain("# Friday schedule");
  expect(walk(k.t.vault, "files").map((p) => k.t.read(p)).sort()).toEqual(["first schedule bytes", "second schedule bytes"]);
});

test("[HV33][HV19] a document added in a harvest reaches the vault's files only with the merge, and a failed harvest leaves them as they were", () => {
  const h0 = k.begin();
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [part("Passport", "passport photo bytes")])), [newNoteItem("Passport")]);
  k.ok(k.done(h0));
  const before = walk(k.t.vault, "files");
  expect(before.length).toBe(1);
  const h = k.begin();
  expect(harvestCall(h.harvest, (tree) => add(tree, req(h, [part("Licence", "licence photo bytes")])), [newNoteItem("Licence")]).status).toBe("saved");
  expect(walk(k.t.vault, "files")).toEqual(before);
  k.ok(k.done(h));
  expect(walk(k.t.vault, "files").length).toBe(2);
  expect(k.t.has("wiki/documents/archive/2024/licence.md")).toBe(true);
  expect(k.t.status()).toBe("");

  const files = walk(k.t.vault, "files");
  const h2 = k.begin();
  harvestCall(h2.harvest, (tree) => add(tree, req(h2, [part("Visa", "visa photo bytes")])), [newNoteItem("Visa")]);
  expect(finish(h2.harvest, { now: NOW, unsaved: ["the visa's end date"] }).status).toBe("failed");
  expect(walk(k.t.vault, "files")).toEqual(files);
});


test("[DC12][DC27][HV34] in a harvest, a replaced evergreen document and a switched one move their cards and files, and the harvest finishes saved, deleting nothing", () => {
  const h0 = k.begin();
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [{ ...part("Passport", "old photo"), evergreen: true }])), [newNoteItem("Passport")]);
  k.ok(k.done(h0));
  const h = k.begin();
  const next = { ...part("Passport (2034)", "new photo", { issued: "2026-11-01" }), evergreen: true };
  expect(harvestAdd(h.harvest, () => req(h, [{ ...next, replaces: "documents/life/passport" }]), [newNoteItem("Passport (2034)")]).status).toBe("saved");
  k.ok(k.done(h));
  expect(k.t.read("wiki/documents/life/passport.jpg")).toBe("new photo");
  expect(k.t.field("wiki/documents/archive/2024/passport.md", "replaced_by")).toEqual(["[[documents/life/passport]]"]);
  expect(walk(k.t.vault, "files").map((p) => k.t.read(p))).toEqual(["old photo"]);
  const h2 = k.begin();
  expect(harvestAdd(h2.harvest, () => req(h2, [{ ...next, evergreen: false }]), [newNoteItem("Passport (2034)")]).status).toBe("saved");
  k.ok(k.done(h2));
  expect(k.t.has("wiki/documents/life/passport.md")).toBe(false);
  expect(k.t.has("wiki/documents/life/passport.jpg")).toBe(false);
  expect(k.t.field("wiki/documents/archive/2024/passport.md", "replaced_by")).toEqual(["[[documents/archive/2026/passport]]"]);
  expect(walk(k.t.vault, "files").map((p) => k.t.read(p)).sort()).toEqual(["new photo", "old photo"]);
  expect(check(k.t.vault, { now: NOW }).findings).toEqual([]);
  expect(k.t.status()).toBe("");
}, 60_000);

test("[DC12][HV34] a card left its path as a move only when a card names its document at the end, by its fingerprint: a card deleted and an unrelated one of the same name added fail the harvest", () => {
  const h0 = k.begin();
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [part("Passport", "old passport", { issued: "2022-01-01" })])), [newNoteItem("Passport")]);
  k.ok(k.done(h0));
  const h = k.begin();
  rmSync(join(h.tree, "wiki/documents/archive/2022/passport.md"));
  expect(harvestAdd(h.harvest, () => req(h, [part("Passport", "another passport", { issued: "2025-01-01" })]), [newNoteItem("Passport")]).status).toBe("saved");
  expect(k.bad(k.done(h)).reasons.join(" ")).toContain("it deleted notes, which only a person may ask for: documents/archive/2022/passport");
  expect(k.t.has("wiki/documents/archive/2022/passport.md")).toBe(true);
}, 60_000);

test("[DC12][HV34] a card moved over another document's card fails the harvest: the document whose card it overwrote is named by no card", () => {
  const h0 = k.begin();
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [part("Passport", "passport bytes"), part("Licence", "licence bytes")])), [newNoteItem("Passport"), newNoteItem("Licence")]);
  k.ok(k.done(h0));
  const h = k.begin();
  const at = (name: string) => join(h.tree, `wiki/documents/archive/2024/${name}.md`);
  writeFileSync(at("passport"), readFileSync(at("licence"), "utf8"));
  rmSync(at("licence"));
  expect(k.bad(k.done(h)).reasons.join(" ")).toContain("it deleted notes, which only a person may ask for: documents/archive/2024/passport");
  expect(k.t.read("wiki/documents/archive/2024/passport.md")).toContain("# Passport");
}, 60_000);

test("[DC27][HV34] a switch in a harvest after the fingerprint length setting changed finishes saved: the longer fingerprint names the same document", () => {
  const h0 = k.begin();
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [part("Lease", "lease bytes")])), [newNoteItem("Lease")]);
  k.ok(k.done(h0));
  writeFileSync(join(k.t.vault, SETTINGS_FILE), settingsWith(k.t.vault, { fingerprintLength: 12 }));
  const h = k.begin();
  expect(harvestAdd(h.harvest, () => req(h, [{ ...part("Lease", "lease bytes"), evergreen: true }]), [newNoteItem("Lease")]).status).toBe("saved");
  k.ok(k.done(h));
  expect(k.t.field("wiki/documents/life/lease.md", "file")).toEqual([`[[documents/life/lease.jpg]] (${sha256(bytes("lease bytes")).slice(0, 12)})`]);
  expect(k.t.has("wiki/documents/archive/2024/lease.md")).toBe(false);
}, 60_000);

test("[HV40][DC27] in a harvest, a switch left out for an undone line leaves out the note its move would rewrite, and the rest of the call is saved", () => {
  const h0 = k.begin();
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [part("Lease", "lease bytes")])), [newNoteItem("Lease")]);
  k.ok(k.done(h0));
  const id = "documents/archive/2024/lease";
  saved(k.t.saveAs({ notes: [{ text: plain("Rent", `${MARA} pays rent, see [[${id}]].`), area: "life" }] }));
  // The person switched the lease with a line, then undid it.
  const lined = { ...part("Lease", "lease bytes"), evergreen: true, card: `${card("Lease")}\nUse the side entrance.\n` };
  const live = add(k.t.vault, req(h0, [{ ...lined, read: openNote(k.t.vault, id).fingerprint }]));
  if (live.status !== "saved") throw new Error(JSON.stringify(live));
  undo(k.t.vault, live.commit!);
  const h = k.begin();
  const a = harvestAdd(h.harvest, () => req(h, [{ ...lined, read: openNote(h.tree, id).fingerprint }, part("Receipt", "receipt bytes")]), [newNoteItem("Lease"), newNoteItem("Receipt")]);
  expect(a.status).toBe("saved");
  expect(a.leftOut.map((r) => r.note).sort()).toEqual(["documents/life/lease", "life/rent"]);
  k.ok(k.done(h));
  expect(k.t.has("wiki/documents/archive/2024/receipt.md")).toBe(true);
  expect(k.t.has(`wiki/${id}.md`)).toBe(true);
  expect(k.t.read("wiki/life/rent.md")).toContain(`[[${id}]]`);
}, 60_000);

test("[DC12][HV34] in a harvest, an evergreen successor kept already takes the place of the card it replaces, and the harvest finishes saved", () => {
  const h0 = k.begin();
  const next = { ...part("Second passport", "new photo", { issued: "2026-11-01" }), evergreen: true };
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [{ ...part("Passport", "old photo"), evergreen: true }, next])), [newNoteItem("Passport"), newNoteItem("Second passport")]);
  k.ok(k.done(h0));
  const h = k.begin();
  expect(harvestAdd(h.harvest, () => req(h, [{ ...next, replaces: "documents/life/passport" }]), [newNoteItem("Second passport")]).status).toBe("saved");
  k.ok(k.done(h));
  expect(k.t.read("wiki/documents/life/passport.jpg")).toBe("new photo");
  expect(k.t.has("wiki/documents/life/second-passport.md")).toBe(false);
  expect(k.t.field("wiki/documents/archive/2024/passport.md", "replaced_by")).toEqual(["[[documents/life/passport]]"]);
}, 60_000);

test("[HV19][DC27] a switch refused for its area and redone with one finishes saved: the save under the new ID redoes the error under the old", () => {
  const h0 = k.begin();
  harvestCall(h0.harvest, (tree) => add(tree, req(h0, [part("Lease", "lease bytes")])), [newNoteItem("Lease")]);
  k.ok(k.done(h0));
  const h = k.begin();
  const up = { ...part("Lease", "lease bytes"), evergreen: true };
  expect(harvestAdd(h.harvest, () => req(h, [{ ...up, area: undefined }]), [newNoteItem("Lease")]).status).toBe("refused");
  expect(harvestAdd(h.harvest, () => req(h, [up]), [newNoteItem("Lease")]).status).toBe("saved");
  k.ok(k.done(h));
  expect(k.t.read("wiki/documents/life/lease.jpg")).toBe("lease bytes");
}, 60_000);

test.each([false, true])("[HV40] publication checks document cards after a late Undo, restated: %s", (restated) => {
  const h = k.begin({ from: "2026-11-01" });
  const parts = [part("Licence", "licence photo bytes")];
  const live = add(k.t.vault, { ...req(h, parts), message: "Live licence" });
  if (live.status !== "saved") throw new Error(JSON.stringify(live));
  if (restated) undo(k.t.vault, live.commit!);
  expect(harvestAdd(h.harvest, () => ({ ...req(h, parts), message: "Harvest licence", said: restated ? "2099-01-01" : "2026-11-12" }), [newNoteItem("Licence")]).status).toBe("saved");
  if (!restated) undo(k.t.vault, live.commit!);
  const files = walk(k.t.vault, "files");
  const result = k.done(h);
  if (restated) k.ok(result); else expect(k.bad(result).reasons.join(" ")).toContain("A person undid");
  expect(k.t.has("wiki/documents/archive/2024/licence.md")).toBe(restated);
  if (!restated) expect(walk(k.t.vault, "files")).toEqual(files);
});


test.skipIf(process.getuid?.() === 0)("[DC26][HV33][DC16] linked originals refuse overwrites, permit replacing branch names, and still publish new documents", () => {
  const first = k.begin();
  expect(harvestCall(first.harvest, (tree) => add(tree, req(first, [part("Original", "original bytes")])), [newNoteItem("Original")]).status).toBe("saved");
  k.ok(k.done(first));
  const file = walk(k.t.vault, "files")[0]!;
  const original = join(k.t.vault, file);
  expect(statSync(original).mode & 0o777).toBe(0o444);
  // A preexisting original is protected too when the next branch links it.
  chmodSync(original, 0o644);
  const h = k.begin();
  const linked = join(h.tree, file);
  expect(statSync(original).mode & 0o777).toBe(0o444);
  expect(statSync(linked).ino).toBe(statSync(original).ino);
  expect(() => writeFileSync(linked, "overwritten")).toThrow();
  expect(readFileSync(original, "utf8")).toBe("original bytes");
  rmSync(linked);
  writeFileSync(linked, "replacement bytes");
  expect(readFileSync(original, "utf8")).toBe("original bytes");
  expect(check(h.tree).findings.filter((f) => f.kind === "file-changed").map((f) => f.about)).toEqual([[file]]);
  // Restoring this branch's name leaves its inode separate from the vault's original.
  writeFileSync(linked, "original bytes");
  expect(harvestCall(h.harvest, (tree) => add(tree, req(h, [part("New scan", "new bytes")])), [newNoteItem("New scan")]).status).toBe("saved");
  k.ok(k.done(h));
  expect(walk(k.t.vault, "files")).toHaveLength(2);
  for (const path of walk(k.t.vault, "files")) expect(statSync(join(k.t.vault, path)).mode & 0o777).toBe(0o444);
  expect(readFileSync(original, "utf8")).toBe("original bytes");
});

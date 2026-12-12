import { permissions } from "../test-permissions.ts";
import { check } from "../check/check.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { save } from "../save/save.ts";
import { NOW, plain, saved } from "../save/test-vault.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup } from "../setup/setup.ts";
import { gitOut, refusal, scratch, type Scratch } from "../test-scratch.ts";
import { locked } from "../vault/lock.ts";
import { planSource } from "../vault/records.ts";
import { writeVault } from "../vault/write.ts";
import { changes, undo, undoAll } from "./undo.ts";

let s: Scratch;
let vault: string;
beforeEach(() => { s = scratch(); vault = setup({ fullName: "Mara Lind" }).vault; });
afterEach(() => s.done());

const read = (p: string) => readFileSync(join(vault, p), "utf8");
const head = () => gitOut(vault, "rev-parse", "HEAD").trim();

test("[X37] Undo reverts any earlier commit, not only the last, as a new commit", () => {
  const dentist = writeVault(vault, [{ path: "wiki/dentist.md", bytes: "# Dentist\n\nFriday at 9.\n" }], "Saved the dentist").commit!;
  writeVault(vault, [{ path: "wiki/car.md", bytes: "# Car\n\nService in March.\n" }], "Saved the car");
  const count = Number(gitOut(vault, "rev-list", "--count", "HEAD").trim());
  const r = undo(vault, dentist);
  expect(r.commit).toBe(head());
  expect(existsSync(join(vault, "wiki", "dentist.md"))).toBe(false);
  expect(read("wiki/car.md")).toBe("# Car\n\nService in March.\n");
  expect(Number(gitOut(vault, "rev-list", "--count", "HEAD").trim())).toBe(count + 1);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[X37] Undo of a change brings back the old text, and a file in files/ stays", () => {
  writeVault(vault, [{ path: "wiki/med.md", bytes: "# Med\n\nDose: 50 mg\n" }], "Saved the dose");
  const { photo, change } = locked(vault, () => {
    const photo = planSource(vault, { bytes: new Uint8Array([1, 0, 2]), kind: "binary", what: "pill box", ext: ".jpg" }, new Date(2026, 10, 5, 12));
    return { photo, change: writeVault(vault, [photo.write!, { path: "wiki/med.md", bytes: `# Med\n\nDose: 75 mg\n\nSource: ${photo.path}\n` }], "New dose").commit! };
  });
  undo(vault, change);
  expect(read("wiki/med.md")).toBe("# Med\n\nDose: 50 mg\n");
  expect(existsSync(join(vault, photo.path))).toBe(true);
});

test("[X37] a revert that conflicts is refused and changes nothing", () => {
  const first = writeVault(vault, [{ path: "wiki/med.md", bytes: "# Med\n\nDose: 50 mg\n" }], "Dose 50").commit!;
  writeVault(vault, [{ path: "wiki/med.md", bytes: "# Med\n\nDose: 75 mg\n" }], "Dose 75");
  const before = head();
  expect(refusal(() => undo(vault, first)).code).toBe("UNDO_CONFLICT");
  expect(head()).toBe(before);
  expect(read("wiki/med.md")).toBe("# Med\n\nDose: 75 mg\n");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
  expect(existsSync(join(vault, ".git", "REVERT_HEAD"))).toBe(false);
});

test("[X37] a turn's Undo whose older change would clash is refused whole: the newer change it would revert first stays too", () => {
  const a = writeVault(vault, [{ path: "wiki/med.md", bytes: "# Med\n\nDose: 50 mg\n" }], "Saved the dose").commit!;
  const b = writeVault(vault, [{ path: "wiki/rent.md", bytes: "# Rent\n\nAmount: 900 euro\n" }], "Saved the rent").commit!;
  writeVault(vault, [{ path: "wiki/med.md", bytes: "# Med\n\nDose: 75 mg\n" }], "A later turn's dose");
  const before = head();
  expect(refusal(() => undoAll(vault, [b, a])).code).toBe("UNDO_CONFLICT");
  expect(head()).toBe(before);
  expect(read("wiki/rent.md")).toBe("# Rent\n\nAmount: 900 euro\n");
  expect(read("wiki/med.md")).toBe("# Med\n\nDose: 75 mg\n");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
  // The same changes with nothing in the way are undone, newest first, one revert each.
  undo(vault, head());
  const done = undoAll(vault, [b, a]);
  expect(done.map((d) => d.undone)).toEqual([b, a]);
  expect(existsSync(join(vault, "wiki", "rent.md"))).toBe(false);
  expect(existsSync(join(vault, "wiki", "med.md"))).toBe(false);
});

test("[X37] Undo commits what was written around core first, and refuses a commit that is not the vault's", () => {
  const saved = writeVault(vault, [{ path: "wiki/a.md", bytes: "# A\n" }], "Saved a").commit!;
  writeFileSync(join(vault, "wiki", "by-hand.md"), "# By hand\n");
  const r = undo(vault, saved);
  expect(r.around.commit).not.toBeNull();
  expect(read("wiki/by-hand.md")).toBe("# By hand\n");
  expect(refusal(() => undo(vault, "0123456789abcdef0123456789abcdef01234567")).code).toBe("UNKNOWN_COMMIT");
});

test("[X37] the change list leaves out the vault's first commit and the joins of branches, and the first commit is never undone", () => {
  const root = gitOut(vault, "rev-list", "--max-parents=0", "HEAD").trim();
  gitOut(vault, "checkout", "-q", "-b", "side");
  const side = writeVault(vault, [{ path: "wiki/side.md", bytes: "# Side\n" }], "Saved the side").commit!;
  gitOut(vault, "checkout", "-q", "-");
  writeVault(vault, [{ path: "wiki/main.md", bytes: "# Main\n" }], "Saved the main");
  gitOut(vault, "merge", "-q", "--no-ff", "-m", "Join the side", "side");
  const joined = head();
  const listed = changes(vault, { limit: 100 }).map((c) => c.commit);
  expect(listed).toContain(side);
  expect(listed).not.toContain(joined);
  expect(listed).not.toContain(root);
  const before = head();
  expect(refusal(() => undo(vault, root)).code).toBe("FIRST_COMMIT");
  expect(head()).toBe(before);
  expect(existsSync(join(vault, ".imprnt", "settings.json"))).toBe(true);
});

test("[X37] on a folder that held files before setup, the commit that made the vault is still never undone nor listed", () => {
  const folder = join(s.root, "notes-before");
  mkdirSync(join(folder, "wiki"), { recursive: true });
  writeFileSync(join(folder, "wiki", "old.md"), "# Old\n");
  const v = setup({ vault: folder, unsafeMultipleVaults: true, fullName: "Mara Lind" }).vault;
  const made = gitOut(v, "log", "--format=%H", "--diff-filter=A", "--", ".imprnt/settings.json").trim();
  expect(gitOut(v, "rev-parse", `${made}^`).trim()).not.toBe("");
  expect(changes(v, { limit: 100 }).map((c) => c.commit)).not.toContain(made);
  const e = refusal(() => undo(v, made));
  expect(e.code).toBe("FIRST_COMMIT");
  const root = gitOut(v, "rev-list", "--max-parents=0", "HEAD").trim();
  expect(root).not.toBe(made);
  expect(refusal(() => undo(v, root)).code).toBe("FIRST_COMMIT");
  expect(existsSync(join(v, "wiki", "old.md"))).toBe(true);
  expect(existsSync(join(v, ".imprnt", "settings.json"))).toBe(true);
});

test("[X37][X39] Undo runs when the settings file does not parse: the hand edit is committed and named, and its own Undo mends it", () => {
  const saved = writeVault(vault, [{ path: "wiki/a.md", bytes: "# A\n" }], "Saved a").commit!;
  const good = read(".imprnt/settings.json");
  writeFileSync(join(vault, ".imprnt", "settings.json"), "{");
  const r = undo(vault, saved);
  expect(existsSync(join(vault, "wiki", "a.md"))).toBe(false);
  expect(r.around.commit).not.toBeNull();
  expect(r.around.broken).toEqual([{ note: ".imprnt/settings.json", reasons: [expect.objectContaining({ code: "BAD_SETTINGS", words: expect.stringContaining("does not parse") })] }]);
  undo(vault, r.around.commit!);
  expect(read(".imprnt/settings.json")).toBe(good);
});

test("[X37] with the settings file broken by hand, the change list first commits that edit and lists it first, so its Undo mends the file", () => {
  writeVault(vault, [{ path: "wiki/a.md", bytes: "# A\n" }], "Saved a");
  const good = read(".imprnt/settings.json");
  writeFileSync(join(vault, ".imprnt", "settings.json"), "{");
  const list = changes(vault);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
  expect(gitOut(vault, "show", "--name-only", "--format=", list[0]!.commit).trim()).toBe(".imprnt/settings.json");
  expect(list[1]!.words).toBe("Saved a");
  undo(vault, list[0]!.commit);
  expect(read(".imprnt/settings.json")).toBe(good);
  expect(existsSync(join(vault, "wiki", "a.md"))).toBe(true);
});

test("[X05][X37] Undo says plainly why it refuses: a commit already undone, a join of a branch, and a revision that is no commit ID", () => {
  const saved = writeVault(vault, [{ path: "wiki/a.md", bytes: "# A\n" }], "Saved a").commit!;
  undo(vault, saved);
  const before = head();
  const again = refusal(() => undo(vault, saved));
  expect([again.code, again.message]).toEqual(["ALREADY_UNDONE", `${saved.slice(0, 7)} is undone already: undoing it again changes nothing. Nothing was changed.`]);
  gitOut(vault, "checkout", "-q", "-b", "side");
  writeVault(vault, [{ path: "wiki/b.md", bytes: "# B\n" }], "Saved b");
  gitOut(vault, "checkout", "-q", "-");
  gitOut(vault, "merge", "-q", "--no-ff", "-m", "Join side", "side");
  const join = head();
  const joined = refusal(() => undo(vault, join));
  expect([joined.code, joined.message]).toEqual(["JOIN_COMMIT", `${join.slice(0, 7)} joins a harvest or a Vault Maintenance run into the vault, which is undone by its own changes. Nothing was changed. Undo those, as the list of changes names them.`]);
  const relative = refusal(() => undo(vault, "HEAD~1"));
  expect([relative.code, relative.message]).toEqual(["UNKNOWN_COMMIT", "HEAD~1 is not a commit of this vault's history. Give the commit a save answered with."]);
  expect(head()).toBe(join);
  expect(gitOut(vault, "rev-list", "--count", `${before}..HEAD`).trim()).toBe("2");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

/** Names a raw record may have: spaces, commas, parentheses, accents, a name another starts with, core's own naming. */
const RECORDS = ["Meeting ‘final’", "Meeting notes", "Call (2), Ana", "Café plan é", "Scan", "Scan old", "2026-11-01-chat-export-ab12cd", "Rechnung März"];

/** The ways another note, card or raw record holds a record's name: its path, a link, plain words, any case. */
const HOLDS: ((path: string, name: string) => { path: string; text: string })[] = [
  ...[encodeURI, encodeURIComponent].map((spell, i) =>
    (p: string) => ({ path: `wiki/life/encoded-${i}`, text: `[record](${spell(p + ".md").toUpperCase()})` })),
  (p) => ({ path: "wiki/life/escaped", text: `---\nsummary: ${JSON.stringify(`Made from ${p}.md`)}\n---\n\n# Record\n` }),
  (p) => ({ path: "wiki/life/plain-path", text: `Original at ${p}.md.` }),
  (p) => ({ path: "wiki/life/link", text: `From [[${p}]].` }),
  (p) => ({ path: "wiki/life/display", text: `From [[${p}.md|the call]].` }),
  (_, n) => ({ path: "wiki/life/words", text: `The ${n.toUpperCase()} record is the one.` }),
  (p) => ({ path: "wiki/life/absolute", text: `Kept at ${vault}/${p}.md` }),
  (_, n) => ({ path: "raw/texts/other", text: `Transcript: see ${n} for the rest.` }),
  (p) => ({ path: "wiki/documents/life/card", text: `---\ntype: document\nsummary: Made from ${p}.\n---\n\n# Card\n` }),
  (p) => ({ path: "wiki/life/fenced", text: "```\n[[" + p + "]]\n```" }),
];

test("[IG46][IG39] Undo keeps every raw record the save added whose name another note, card or raw record holds anywhere in its text, and removes the rest", () => {
  const held = [
    ...RECORDS.flatMap((n, i) => HOLDS.map((hold, j) => ({ path: `raw/texts/${j} ${n}-${(0xd00000 + i * HOLDS.length + j).toString(16)}`, hold, at: `${i}-${j}` }))),
  ];
  const lone = RECORDS.map((n, i) => ({ path: `raw/texts/lone ${n}-${(0xe00000 + i).toString(16)}`, at: `lone-${i}` }));
  // One save keeps every record with the note made from it.
  const saved = writeVault(vault, [...held, ...lone].flatMap((r) => [
    { path: `${r.path}.md`, bytes: `Transcript ${r.at}.\n` },
    { path: `wiki/life/from-${r.at}.md`, bytes: `---\nsource: "[[${r.path}]]"\n---\n\n# From ${r.at}\n` },
  ]), "Saved the transcripts").commit!;
  // Later, other records hold the names of all but the lone ones.
  writeVault(vault, held.map(({ path, hold, at }) => {
    const h = hold(path, path.slice("raw/texts/".length));
    return { path: `${h.path}-${at}.md`, bytes: h.text };
  }), "Saved what holds them");
  undo(vault, saved);
  for (const { at } of [...held, ...lone]) expect(existsSync(join(vault, `wiki/life/from-${at}.md`))).toBe(false);
  for (const { path } of held) expect(existsSync(join(vault, `${path}.md`))).toBe(true);
  for (const { path } of lone) expect(existsSync(join(vault, `${path}.md`))).toBe(false);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[IG46] Undo retains fingerprint-only references and unmarked records, and removes an unreferenced fingerprinted record", () => {
  writeVault(vault, [{ path: "raw/texts/earlier.md", bytes: "Earlier transcript.\n" }], "Keep earlier record");
  const records = ["shared-ab12cd", "alone-def456", "unmarked"];
  const saved = writeVault(vault, [...records.map((name) => ({ path: `raw/texts/${name}.md`, bytes: "Transcript.\n" })), { path: "wiki/life/from-earlier.md", bytes: "# Earlier\n\n[[raw/texts/earlier.md]]\n" }], "Keep records").commit!;
  writeVault(vault, [{ path: "wiki/life/reference.md", bytes: "# Reference\n\nToken AB12CD.\n" }], "Keep reference");
  undo(vault, saved);
  expect(existsSync(join(vault, "raw/texts/shared-ab12cd.md"))).toBe(true);
  expect(existsSync(join(vault, "raw/texts/unmarked.md"))).toBe(true);
  expect(existsSync(join(vault, "raw/texts/earlier.md"))).toBe(true);
  expect(existsSync(join(vault, "raw/texts/alone-def456.md"))).toBe(false);
});

test.skipIf(process.getuid?.() === 0)("[IG46] unreadable referring notes refuse Undo before any vault change", () => {
  const record = "raw/texts/receipt-ab771a.md";
  const first = writeVault(vault, [{ path: record, bytes: "Receipt AB-771, total 918 EUR." }, { path: "wiki/life/receipt.md", bytes: `# Receipt\n\n[[${record}]]` }], "Save receipt").commit!;
  writeVault(vault, [{ path: "wiki/life/holder.md", bytes: `# Holder\n\n[[${record}]]` }], "Save reference");
  const before = head();
  const path = join(vault, "wiki/life/holder.md");
  permissions(path, 0);
  try {
    const e = refusal(() => undo(vault, first));
    expect(e.code).toBe("VAULT_UNREADABLE");
    expect(e.message).toContain("wiki/life/holder.md cannot be read");
    expect(head()).toBe(before);
    expect(read(record)).toBe("Receipt AB-771, total 918 EUR.");
    expect(existsSync(join(vault, "wiki/life/receipt.md"))).toBe(true);
  } finally { permissions(path, 0o644); }
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test.each(["handmade", "restored"])("[IG35][IG46] Undo refuses when only protected records would change: %s", (mode) => {
  const path = `raw/texts/${mode === "handmade" ? "handmade" : "receipt-ab771a"}.md`;
  let target = writeVault(vault, [{ path, bytes: "Receipt AB-771." }], "Keep receipt").commit!;
  if (mode === "restored") {
    const removal = writeVault(vault, [{ path, bytes: null }], "Remove receipt with yes").commit!;
    target = undo(vault, removal).commit;
    writeVault(vault, [{ path: "wiki/life/holder.md", bytes: `# Holder\n\n[[${path}]]` }], "Save reference");
  }
  const before = head();
  const e = refusal(() => undo(vault, target));
  expect(e.code).toBe("UNDO_RECORDS_STAY");
  expect(e.message).toContain("only raw records that must stay");
  expect(head()).toBe(before);
  expect(read(path)).toBe("Receipt AB-771.");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[IG39][IG46] a record kept again after its removal belongs to the save that added it again", () => {
  const path = "raw/texts/receipt-ab771a.md";
  const first = writeVault(vault, [{ path, bytes: "Receipt AB-771." }], "Keep receipt").commit!;
  undo(vault, first);
  expect(existsSync(join(vault, path))).toBe(false);
  const second = writeVault(vault, [{ path, bytes: "Receipt AB-771." }], "Keep receipt again").commit!;
  undo(vault, second);
  expect(existsSync(join(vault, path))).toBe(false);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[IG46] a raw record that stays protects the other record it names", () => {
  const path = "raw/texts/receipt-ab771a.md";
  const first = writeVault(vault, [{ path, bytes: "Receipt AB-771." }, { path: "raw/texts/handmade.md", bytes: `See ${path}.` }], "Keep receipts").commit!;
  const before = head();
  expect(refusal(() => undo(vault, first)).code).toBe("UNDO_RECORDS_STAY");
  expect(head()).toBe(before);
  expect(read(path)).toBe("Receipt AB-771.");
  expect(read("raw/texts/handmade.md")).toBe(`See ${path}.`);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[IG46] notes in a shared repository still protect a private raw record by its name", () => {
  const path = "raw/texts/receipt-ab771a.md";
  const shared = join(vault, "wiki/household");
  mkdirSync(shared, { recursive: true });
  gitOut(shared, "init", "-q");
  writeVault(vault, [{ path: ".imprnt/settings.json", bytes: JSON.stringify({ ...JSON.parse(read(".imprnt/settings.json")), sharedFolders: ["wiki/household"] }) }], "Name shared folder");
  const first = writeVault(vault, [{ path, bytes: "Receipt AB-771." }, { path: "wiki/life/receipt.md", bytes: `# Receipt\n\n[[${path}]]` }], "Keep receipt").commit!;
  writeFileSync(join(shared, "holder.md"), "# Holder\n\nToken AB771A.");
  const status = gitOut(vault, "status", "--porcelain");
  undo(vault, first);
  expect(existsSync(join(vault, "wiki/life/receipt.md"))).toBe(false);
  expect(read(path)).toBe("Receipt AB-771.");
  expect(readFileSync(join(shared, "holder.md"), "utf8")).toBe("# Holder\n\nToken AB771A.");
  expect(gitOut(vault, "status", "--porcelain")).toBe(status);
});

test("[X37] the last change skips Vault Check files and names the save", () => {
  const a = saved(save(vault, { notes: [{ text: plain("Boiler"), area: "life" }], rulesRead: rulesStamp(readRules(vault)), now: NOW }));
  const c = check(vault, { now: NOW });
  expect(c.commit).not.toBeNull();
  expect(changes(vault, { limit: 1 }).map((x) => x.commit)).toEqual([a.commit!]);
  expect(changes(vault, { limit: 1 })[0]!.notes).toEqual(["life/boiler"]);
  // Listing does not change the ability to undo a check by its commit.
  expect(undo(vault, c.commit!, NOW).commit).toBe(head());
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { TOOLS } from "../mcp/tools.ts";
import { MARA, note, NOW, otherVault, plain, saved, testVault, withZone, type TestVault } from "../save/test-vault.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { move } from "./move.ts";
import { add } from "../documents/add.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { PAIR_TRAILER } from "./write.ts";
import { openNamed } from "../search/open.ts";

let t: TestVault;
let zone: string;
beforeEach(() => { t = testVault(); zone = withZone(t); });
afterEach(() => t.s.done());

const Z = "wiki/household";
const zread = (p: string) => readFileSync(join(t.vault, Z, p), "utf8");
const zhas = (p: string) => existsSync(join(t.vault, Z, p));
const CLI = join(import.meta.dir, "..", "cli", "main.ts");
const cli = (...args: string[]) => {
  const r = Bun.spawnSync([process.execPath, CLI, ...args, "--vault", t.vault, "--json"], { env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, json: JSON.parse(r.stdout.toString() || "null"), err: r.stderr.toString() };
};
const insurer = note({ type: "org", summary: "The household's insurer.", tags: ["insurance"], kind: "insurer" }, "Allsure", "Insures the household.");

/** The zone's insurer, which shared notes link. */
const seedZone = () => {
  saved(t.saveAs({ notes: [{ text: plain("Car insurance", "Insured by [[household/orgs/allsure]]."), area: "life", where: "shared" }, { text: insurer.replace("Insures the household.", "Insures [[household/life/car-insurance]].") }] }));
  return [t.commits(), Number(gitOut(zone, "rev-list", "--count", "HEAD").trim())];
};

test("[SZ14][SZ12][SZ22][SZ17] Core's move command shares a note with its raw record: links in the vault follow it, one commit in each repository, no copy left", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  saved(t.saveAs({ notes: [{ text: plain("Heating", `Like [[life/boiler]], for ${MARA}.`), area: "life", where: "own" }] }));
  const r = cli("move", "life/boiler", "shared");
  expect(r.code).toBe(0);
  expect(r.json).toMatchObject({ status: "moved", from: "life/boiler", to: "household/life/boiler", kind: "share" });
  expect([t.has("wiki/life/boiler.md"), zhas("life/boiler.md")]).toEqual([false, true]);
  // Its record moved into the zone's _raw/, and the note names it there.
  const kept = a.kept[0]!.slice("raw/".length);
  expect([t.has(a.kept[0]!), zhas(`_raw/${kept}`)]).toEqual([false, true]);
  expect(r.json.records).toEqual([`household/_raw/${kept}`]);
  expect(zread("life/boiler.md")).toContain(`[[household/_raw/${kept.replace(/\.md$/, "")}`);
  // Every link to it in the vault now points to its new place.
  expect(t.read("wiki/life/heating.md")).toContain("[[household/life/boiler]]");
  const mark = (dir: string) => gitOut(dir, "log", "-1", "--format=%B").match(new RegExp(`^${PAIR_TRAILER}: (\\w+)/2$`, "m"))?.[1];
  expect(mark(t.vault)).toBe(mark(zone)!);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  // Undo of the share brings both back.
  undo(t.vault, r.json.commit);
  expect([t.has("wiki/life/boiler.md"), zhas("life/boiler.md"), t.read("wiki/life/heating.md").includes("[[life/boiler]]")]).toEqual([true, false, true]);
});

test("[SZ14] a model has no move tool: Core's MCP tools stay the 8", () => {
  expect(TOOLS.map((x) => x.name)).toEqual(["save", "search", "rules", "check", "harvest", "documents", "undo", "maintenance"]);
});

test("[SZ12] an audio transcript or a chat export moves only after the person's yes", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Roof", "Fixed by [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "voice note", text: "The roof is fixed.", folder: "transcripts" } }));
  expect(cli("move", "life/roof", "shared", "--dry-run").json.needsYes).toEqual([a.kept[0]]);
  const no = cli("move", "life/roof", "shared");
  expect([no.code, no.json.code, no.json.why]).toEqual([2, "MOVE_REFUSED", "needs-yes"]);
  expect(t.has("wiki/life/roof.md")).toBe(true);
  expect(cli("move", "life/roof", "shared", "--yes").json.records).toEqual([`household/_raw/${a.kept[0]!.slice(4)}`]);
});

test("[SZ34] a raw record that also feeds private notes stays private: a dated excerpt the model chose goes to the zone, word for word", () => {
  seedZone();
  const dump = "Diary.\nThe garage door was replaced by Allsure.\nMy own worries.\n";
  const a = saved(t.saveAs({ notes: [{ text: plain("Garage", "Door replaced by [[household/orgs/allsure]]."), area: "life", where: "own" }, { text: plain("Worries"), area: "health", where: "own" }], source: { what: "diary dump", text: dump } }));
  const rec = a.kept[0]!;
  expect(cli("move", "life/garage", "shared", "--dry-run").json.needsExcerpt).toEqual([rec]);
  const bad = join(t.s.root, "bad.txt");
  writeFileSync(bad, "The garage door was fixed.");
  expect([cli("move", "life/garage", "shared").json.why, cli("move", "life/garage", "shared", "--excerpt", `${rec}=${bad}`).json.why]).toEqual(["needs-excerpt", "excerpt"]);
  const good = join(t.s.root, "good.txt");
  writeFileSync(good, "The garage door was replaced by Allsure.");
  const r = cli("move", "life/garage", "shared", "--excerpt", `${rec}=${good}`);
  expect(r.json.records).toEqual([expect.stringMatching(/^household\/_raw\/excerpts\/\d{4}-\d{2}-\d{2}-2026-11-12-diary-dump-[0-9a-f]+-[0-9a-f]{8}\.md$/)]);
  expect(zread(r.json.records[0].slice("household/".length))).toBe("The garage door was replaced by Allsure.");
  expect(t.read(rec)).toBe(dump);
  expect(zread("life/garage.md")).toContain(r.json.records[0].replace(/\.md$/, ""));
});

test("[SZ16][SZ38][X36] a shared note taken back: shared notes that linked it name it in plain words, own links follow it, and another person's own notes are never edited", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Car notes", `My view of [[household/life/car-insurance]], for ${MARA}.`), area: "life", where: "own" }] }));
  // Sam's vault holds the same zone and an own note that links the shared note.
  const sam = otherVault(t);
  withZone(sam, null, zone);
  saved(sam.saveAs({ notes: [{ text: plain("Sam's car", "Uses [[household/life/car-insurance]] and [[people/sam-okafor]]."), area: "life", where: "own" }] }));
  const samNote = sam.read("wiki/life/sam-s-car.md");
  const samHead = sam.head();
  const r = move(t.vault, { note: "household/life/car-insurance", to: "own", now: NOW });
  expect([r.kind, r.to]).toEqual(["back", "life/car-insurance"]);
  expect([zhas("life/car-insurance.md"), t.has("wiki/life/car-insurance.md")]).toEqual([false, true]);
  expect(zread("orgs/allsure.md")).toContain("Insures Car insurance.");
  expect(t.read("wiki/life/car-notes.md")).toContain("[[life/car-insurance]]");
  // Sam takes the zone's change: his own note is as it was, its link now dead for his own Vault Maintenance to fix.
  gitOut(join(sam.vault, Z), "pull", "-q", "--no-rebase", "origin", "main");
  expect([sam.read("wiki/life/sam-s-car.md"), sam.head()]).toEqual([samNote, samHead]);
  expect(existsSync(join(sam.vault, Z, "life/car-insurance.md"))).toBe(false);
});

test("[SZ38] removing a shared note is never refused for the links to it: they become plain words in the same save", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Car notes", `My view of [[household/life/car-insurance]], for ${MARA}.`), area: "life", where: "own" }] }));
  const a = saved(t.saveAs({ notes: [{ id: "household/life/car-insurance", remove: true, yes: true }] }));
  expect(a.notes.map((n) => [n.id, n.change])).toEqual([["household/life/car-insurance", "removed"], ["household/orgs/allsure", "changed"], ["life/car-notes", "changed"]]);
  expect(t.read("wiki/life/car-notes.md")).toContain("My view of Car insurance,");
  expect(zread("orgs/allsure.md")).toContain("Insures Car insurance.");
});

test("[SZ36] a private note a shared note names in plain words, shared later: the plain name becomes a link again, from the link the private note kept", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", "Covered by [[household/orgs/allsure]]."), area: "health", where: "own" }] }));
  saved(t.saveAs({ notes: [{ text: plain("Dentist plan", "Covered by [[household/life/car-insurance]]; see the teeth note."), area: "life", where: "shared", names: ["health/teeth"] }] }));
  expect(t.read("wiki/health/teeth.md")).toContain("[[household/life/dentist-plan]]");
  move(t.vault, { note: "health/teeth", to: "shared", now: NOW });
  expect(zread("life/dentist-plan.md")).toContain("see the [[household/health/teeth|teeth]] note.");
});

test("[SZ32] a shared note renamed by the move command: every link to it in the vault and the zone is fixed in the same commits", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Car notes", `My view of [[household/life/car-insurance]], for ${MARA}.`), area: "life", where: "own" }] }));
  const r = move(t.vault, { note: "household/life/car-insurance", to: "household/life/motor-insurance", now: NOW });
  expect(r.kind).toBe("rename");
  expect(zread("orgs/allsure.md")).toContain("[[household/life/motor-insurance]]");
  expect(t.read("wiki/life/car-notes.md")).toContain("[[household/life/motor-insurance]]");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[SZ30] a note that mixes household and personal facts is split once: no number or ID is lost or added, and each table lands in one half", () => {
  seedZone();
  const body = `Policy 4471-A, premium 320 EUR.\n\n| Month | Paid |\n|---|---|\n| Jan | 320 |\n\nMy own note: claim 88 was mine, for ${MARA}.`;
  saved(t.saveAs({ notes: [{ text: plain("Car policy", body), area: "finances", where: "own" }] }));
  const shared = plain("Car policy", "Policy 4471-A, premium 320 EUR, with [[household/orgs/allsure]].\n\n| Month | Paid |\n|---|---|\n| Jan | 320 |");
  const own = (claim: string) => plain("Car policy", `My own note: claim ${claim} was mine, for ${MARA}. The policy: [[household/finances/car-policy]].`);
  const wrong = refusal(() => move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared, own: own("89") }, now: NOW }));
  expect(wrong.message).toContain("88");
  expect(wrong.message).toContain("89");
  const r = move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared, own: own("88") }, now: NOW });
  expect(r.kind).toBe("split");
  expect(zread("finances/car-policy.md")).toBe(shared);
  expect(t.read("wiki/finances/car-policy.md")).toBe(own("88"));
});

test("[SZ12][SZ22] sharing an archive document's card: the card is in the zone, its file in the zone's _files/ under the same name, outside git", () => {
  seedZone();
  const card = note({ type: "document", summary: "The car lease.", tags: ["papers"], owner: "[[household/orgs/allsure]]", issuer: "Allsure", issued: "2024-03-01" }, "Lease", "Lease with [[household/orgs/allsure]], number 7731.");
  const a = add(t.vault, { parts: [{ file: new TextEncoder().encode("lease"), ext: ".pdf", document: "yes", card, where: "own" }], rulesRead: rulesStamp(readRules(t.vault)), now: NOW });
  if (a.status !== "saved" || !("kept" in a)) throw new Error(JSON.stringify(a));
  const { card: id, file } = a.kept[0]!;
  const r = move(t.vault, { note: id, to: "shared", now: NOW });
  const name = file.split("/").pop()!;
  expect(r.to).toBe(`household/${id}`);
  expect([t.has(file), zhas(`_files/${name}`), zhas(`${id}.md`)]).toEqual([false, true, true]);
  expect(readFileSync(join(zone, "_files", name), "utf8")).toBe("lease");
  expect(zread(`${id}.md`)).toContain(`[[household/_files/${name}]]`);
  expect(gitOut(zone, "ls-files")).not.toContain("_files/");
});

test("[SZ34][SZ14] two excerpts of one record shared the same day each keep their own name: both notes move, nothing is lost", () => {
  seedZone();
  const dump = "Diary.\nThe garage door was replaced by Allsure.\nThe roof was fixed by Allsure.\nMy own worries.\n";
  const a = saved(t.saveAs({ notes: [{ text: plain("Garage", "Door replaced by [[household/orgs/allsure]]."), area: "life", where: "own" }, { text: plain("Roof", "Fixed by [[household/orgs/allsure]]."), area: "life", where: "own" }, { text: plain("Worries"), area: "health", where: "own" }], source: { what: "diary dump", text: dump } }));
  const rec = a.kept[0]!;
  const one = move(t.vault, { note: "life/garage", to: "shared", excerpts: { [rec]: "The garage door was replaced by Allsure." }, now: NOW });
  const two = move(t.vault, { note: "life/roof", to: "shared", excerpts: { [rec]: "The roof was fixed by Allsure." }, now: NOW });
  expect(one.records[0]).not.toBe(two.records[0]);
  expect([zhas("life/garage.md"), zhas("life/roof.md"), t.has("wiki/life/roof.md"), t.read(rec)]).toEqual([true, true, false, dump]);
});

test("[SZ14][SZ07] a move never takes a place that is taken: a note in another case, or what the zone keeps for itself", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }] }));
  const heads = [t.head(), gitOut(zone, "rev-parse", "HEAD")];
  for (const to of ["household/_rules", "household/_RULES", "household/_raw/x", "household/Life/Car-Insurance"]) {
    expect(refusal(() => move(t.vault, { note: "life/boiler", to, now: NOW })).code).toBe("MOVE_REFUSED");
  }
  expect([t.head(), gitOut(zone, "rev-parse", "HEAD"), t.has("wiki/life/boiler.md")]).toEqual([...heads, true]);
  expect(zread("_rules.md")).not.toContain("Boiler");
});

test("[SZ12][SZ34] a note's record does not move while a private note that may use it cannot be read", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  saved(t.saveAs({ notes: [{ text: plain("Diary", `Notes of ${MARA}.`), area: "health", where: "own" }] }));
  chmodSync(join(t.vault, "wiki/health/diary.md"), 0o000);
  try {
    expect(refusal(() => move(t.vault, { note: "life/boiler", to: "shared", now: NOW })).code).toBe("MOVE_REFUSED");
  } finally { chmodSync(join(t.vault, "wiki/health/diary.md"), 0o644); }
  expect([t.has("wiki/life/boiler.md"), zhas("life/boiler.md")]).toEqual([true, false]);
});

test("[SZ30] the split refuses halves that lose an ID, a frontmatter number or a table row, or divide a table, and plans the records like any move", () => {
  seedZone();
  const body = `Policy 4471-A, premium 320 EUR. Claim line ^c4471\n\n| Month | Paid |\n|---|---|\n| Jan | 320 |\n| Feb | 320 |\n\nMy own note: claim 88 was mine, for ${MARA}.`;
  const extra = { summary: "Car policy, renewal 2027." };
  const a = saved(t.saveAs({ notes: [{ text: plain("Car policy", body, extra), area: "finances", where: "own" }], source: { what: "policy letter", text: "Policy 4471-A." } }));
  const src = { source: [`[[${a.kept[0]!.replace(/\.md$/, "")}]]`] };
  const table = "| Month | Paid |\n|---|---|\n| Jan | 320 |\n| Feb | 320 |";
  const shared = (b = `Policy 4471-A, premium 320 EUR, with [[household/orgs/allsure]]. Claim line ^c4471\n\n${table}`, x: Record<string, string | string[]> = extra) => plain("Car policy", b, { ...x, ...src });
  const own = plain("Car policy", `My own note: claim 88 was mine, for ${MARA}. The policy: [[household/finances/car-policy]].`, { summary: "My view of the car policy.", ...src });
  const tries = [
    shared(`Policy 4471-A, premium 320 EUR, with [[household/orgs/allsure]]. Claim line\n\n${table}`),
    shared(undefined, { summary: "Car policy." }),
    shared(`Policy 4471-A, premium 320 EUR, with [[household/orgs/allsure]]. Claim line ^c4471\n\n| Month | Paid |\n|---|---|\n| Jan | 320 |`),
    shared(`Policy 4471-A, premium 320 EUR, with [[household/orgs/allsure]]. Claim line ^c4471\n\n| Month | Paid |\n|---|---|\n| Jan | 320 |\n\n| Month | Paid |\n|---|---|\n| Feb | 320 |`),
  ];
  // Each refused by the split's own check, with the record's excerpt given, so nothing else refuses it.
  for (const s of tries) expect(refusal(() => move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: s, own }, excerpts: { [a.kept[0]!]: "Policy 4471-A." }, now: NOW })).code).toBe("SPLIT_REFUSED");
  expect(zhas("finances/car-policy.md")).toBe(false);
  // Its own half keeps the record, so the shared half needs an excerpt of it.
  const plan = move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: shared(), own }, dryRun: true, now: NOW });
  expect(plan.needsExcerpt).toEqual([a.kept[0]!]);
  const r = move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: shared(), own }, excerpts: { [a.kept[0]!]: "Policy 4471-A." }, now: NOW });
  expect(r.kind).toBe("split");
  expect(zread("finances/car-policy.md")).toContain(r.records[0]!.replace(/\.md$/, ""));
  expect(t.has(a.kept[0]!)).toBe(true);
});

test("[SZ16] taking a note back is never refused because another shared note uses its record: the record stays shared, and the note keeps naming it", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }, { text: plain("Heating", "Heated by [[household/life/boiler]]."), area: "life", where: "shared" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  const r = move(t.vault, { note: "household/life/boiler", to: "own", now: NOW });
  expect([r.kind, r.records]).toEqual(["back", []]);
  expect(t.read("wiki/life/boiler.md")).toContain(`[[${a.kept[0]}]]`);
  expect(zread("life/heating.md")).toContain("Heated by Boiler.");
  expect(check(t.vault, { now: NOW }).findings.filter((f) => ["source-gone", "broken-link", "shared-links-private"].includes(f.kind))).toEqual([]);
});

test("[SZ12] a record named by a bare path in source moves back with its note, and the source names its new place", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  writeFileSync(join(zone, "life/boiler.md"), zread("life/boiler.md").replace(`"[[${a.kept[0]}]]"`, `"${a.kept[0]}"`));
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "commit", "-q", "-am", "a bare source");
  const r = move(t.vault, { note: "household/life/boiler", to: "own", now: NOW });
  expect(r.records).toEqual([`raw/${a.kept[0]!.slice("household/_raw/".length)}`]);
  expect(t.field("wiki/life/boiler.md", "source")).toEqual([r.records[0]!]);
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "source-gone")).toEqual([]);
});

test("[SZ22] the zone's _files/ as the sync's git-annex repository is where a shared card's file goes", () => {
  seedZone();
  mkdirSync(join(zone, "_files", ".git"), { recursive: true });
  const card = note({ type: "document", summary: "The car lease.", tags: ["papers"], owner: "[[household/orgs/allsure]]", issuer: "Allsure", issued: "2024-03-01" }, "Lease", "Lease with [[household/orgs/allsure]], number 7731.");
  const a = add(t.vault, { parts: [{ file: new TextEncoder().encode("lease"), ext: ".pdf", document: "yes", card, where: "own" }], rulesRead: rulesStamp(readRules(t.vault)), now: NOW });
  if (a.status !== "saved" || !("kept" in a)) throw new Error(JSON.stringify(a));
  const { card: id, file } = a.kept[0]!;
  move(t.vault, { note: id, to: "shared", now: NOW });
  expect(zhas(`_files/${file.split("/").pop()}`)).toBe(true);
});

test("[SZ22] Search opens a shared note's record by the link Save gave it", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  expect(openNamed(t.vault, a.kept[0]!).text).toBe("The boiler was serviced.");
  expect(openNamed(t.vault, a.kept[0]!.replace(/\.md$/, "")).text).toBe("The boiler was serviced.");
});

test("[SZ22][DC26] a household document's new card follows the zone's decision, and a shared evergreen card renamed takes its file along", () => {
  seedZone();
  const card = note({ type: "document", summary: "The car registration.", tags: ["papers"], owner: "[[household/orgs/allsure]]", issuer: "Allsure", issued: "2024-03-01" }, "Car registration", "Registration with [[household/orgs/allsure]], plate B 7731.");
  const a = add(t.vault, { parts: [{ file: new TextEncoder().encode("scan"), ext: ".pdf", document: "yes", card, evergreen: true, area: "life", where: "shared" }], rulesRead: rulesStamp(readRules(t.vault)), now: NOW });
  if (a.status !== "saved" || !("kept" in a)) throw new Error(JSON.stringify(a));
  expect(a.kept[0]).toMatchObject({ card: "household/documents/life/car-registration", file: `${Z}/documents/life/car-registration.pdf` });
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  const r = move(t.vault, { note: "household/documents/life/car-registration", to: "household/documents/life/car-papers", now: NOW });
  expect(r.records).toEqual(["household/documents/life/car-papers.pdf"]);
  expect([zhas("documents/life/car-papers.pdf"), zhas("documents/life/car-registration.pdf")]).toEqual([true, false]);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

test("[SZ06] the zone's folder, the way to it and its git folder are the vault's own: a zone behind a link is never written", () => {
  const outside = join(t.s.root, "elsewhere");
  renameSync(zone, outside);
  symlinkSync(outside, zone);
  const before = gitOut(outside, "rev-parse", "HEAD");
  // Core takes no lock and writes nothing there: the folder counts as one without the zone's rules (SZ21).
  const r = t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] });
  expect(r.status === "refused" && r.reasons.map((x) => x.code)).toContain("SHARED_FOLDER");
  expect([gitOut(outside, "rev-parse", "HEAD"), existsSync(join(outside, "life", "boiler.md"))]).toEqual([before, false]);
  expect(refusal(() => move(t.vault, { note: "household/life/car-insurance", to: "own", now: NOW })).code).toBe("MOVE_REFUSED");
});

test("[SZ12][SZ38] Undo of sharing an archive card brings its file back from the zone's _files/ to files/", () => {
  seedZone();
  const card = note({ type: "document", summary: "The car lease.", tags: ["papers"], owner: "[[household/orgs/allsure]]", issuer: "Allsure", issued: "2024-03-01" }, "Lease", "Lease with [[household/orgs/allsure]], number 7731.");
  const a = add(t.vault, { parts: [{ file: new TextEncoder().encode("lease"), ext: ".pdf", document: "yes", card, where: "own" }], rulesRead: rulesStamp(readRules(t.vault)), now: NOW });
  if (a.status !== "saved" || !("kept" in a)) throw new Error(JSON.stringify(a));
  const { card: id, file } = a.kept[0]!;
  const r = move(t.vault, { note: id, to: "shared", now: NOW });
  undo(t.vault, r.commit!);
  expect([t.has(file), zhas(`_files/${file.split("/").pop()}`), t.has(`wiki/${id}.md`)]).toEqual([true, false, true]);
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
});

import { findAll } from "./candidates.ts";
import { see } from "../check/findings.ts";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { start as startHarvest } from "../harvest/start.ts";
import { harvestSave } from "../harvest/calls.ts";
import { finish } from "../harvest/finish.ts";
import { check } from "../check/check.ts";
import { TAGS_FILE } from "../check/tags.ts";
import { gitRun } from "../git/git.ts";
import { linksIn, parseNote, wordCount } from "../notes/note.ts";
import { RULES_FILE } from "../rules/change.ts";
import { MARA, note, NOW, plain, saved } from "../save/test-vault.ts";
import { readSettings, SETTINGS_FILE, settingsWith } from "../settings/settings.ts";
import { walk } from "../vault/records.ts";
import { changes, undo } from "../undo/undo.ts";
import { REFUSED_FILE } from "./refused.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { later, useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

const org = (title: string, body: string, extra: Record<string, string | string[]> = {}) =>
  note({ type: "org", kind: "vendor", summary: "The bakery on Elm Street.", tags: ["food"], ...extra }, title, body);
const findings = () => check(k.t.vault, { now: later(30) }).findings;

test("[VU11][VU05] a stray folder's notes move to the folders their type or area gives once the person says yes: code picks the path, every link follows, and the folder goes", () => {
  k.put("wiki/misc/sam-ross.md", note({ type: "note", summary: "Sam.", tags: ["people"] }, "Sam Ross", `Friend of ${MARA}.`));
  k.put("wiki/misc/budget.md", plain("Budget", `Kept by ${MARA}. See [[misc/sam-ross]].`));
  k.put("wiki/life/party.md", plain("Party", `With [[misc/sam-ross]] and [[misc/budget|the budget]].`));
  const s = k.start();
  const c = k.cand(s, "folder:wiki/misc");
  expect(c.notes.map((n) => n.id).sort()).toEqual(["misc/budget", "misc/sam-ross"]);
  const s2 = k.judge(s, [{ candidate: c.id, place: { "misc/sam-ross": { type: "person" }, "misc/budget": { area: "finances" } } }]);
  // A person needs a role: code refuses the move rather than add a problem.
  expect(s2.refused[0]!.why.join(" ")).toContain("role");
  k.put("wiki/misc/sam-ross.md", note({ type: "note", summary: "Sam.", tags: ["people"], role: "friend" }, "Sam Ross", `Friend of ${MARA}.`));
  k.end(s2);
  const s3 = k.start(later(10));
  const s4 = k.judge(s3, [{ candidate: "folder:wiki/misc", place: { "misc/sam-ross": { type: "person" }, "misc/budget": { area: "finances" } } }], 11);
  const move = k.proposal(s4, "folder");
  expect(s4.proposals.some((p) => p.id.endsWith("-keep"))).toBe(true);
  // A folder moved is no folder to keep.
  const s5 = k.answer(s4, [{ proposal: move.id, answer: "yes" }], 12);
  expect(s5.proposals).toEqual([]);
  k.done(k.end(s5, 13));
  expect(k.t.field("wiki/people/sam-ross.md", "type")).toEqual(["person"]);
  expect(k.t.has("wiki/finances/budget.md")).toBe(true);
  expect(existsSync(join(k.t.vault, "wiki/misc"))).toBe(false);
  expect(k.t.read("wiki/life/party.md")).toContain("With [[people/sam-ross]] and [[finances/budget|the budget]].");
  expect(k.t.read("wiki/finances/budget.md")).toContain("See [[people/sam-ross]].");
  expect(findings().filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[VU11][VU24] Keep this folder is the person's own answer, with the area list was and now: it adds the folder to the areas, and the next run does not propose it", () => {
  k.put("wiki/garden/roses.md", plain("Roses"));
  const s = k.start();
  const keep = k.proposal(s, "keep");
  const was = k.t.read(SETTINGS_FILE);
  expect(keep.preview).toEqual([{ path: SETTINGS_FILE, was, now: expect.stringContaining('"garden"') }]);
  k.done(k.end(k.answer(s, [{ proposal: keep.id, answer: "yes" }])));
  expect(readSettings(k.t.vault).areaFolders).toContain("garden");
  expect(k.t.has("wiki/garden/roses.md")).toBe(true);
  expect(k.start(later(10)).candidates.map((c) => c.id)).not.toContain("folder:wiki/garden");
});

test("[VU01][VU11] at the end, a proposal not answered and a question not judged are listed for the person; a project's own folder beside its note is no stray folder", () => {
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.`));
  k.put("wiki/projects/shed/supplies.md", plain("Supplies", `For the shed of ${MARA}.`));
  k.put("wiki/projects/barn/plan.md", plain("Plan", `For the barn of ${MARA}.`));
  k.put("wiki/garden/roses.md", plain("Roses"));
  k.put("wiki/documents/bundles/pack.md", plain("Pack"));
  k.put("wiki/private/inside.md", plain("Inside"));
  const beforeNested = see(k.t.vault, NOW);
  gitOut(join(k.t.vault, "wiki/private"), "init", "-q");
  const s = k.start();
  // Discovery rechecks folders even when a repository was initialized after Check read its notes.
  const local = findAll(k.t.vault, beforeNested, [], NOW);
  expect(local.candidates.filter((c) => c.kind === "stray-folder").map((c) => c.id)).not.toContain("folder:wiki/private");
  const folders = s.candidates.filter((c) => c.kind === "stray-folder").map((c) => c.id);
  expect(folders.sort()).toEqual(["folder:wiki/garden", "folder:wiki/projects/barn"]);
  const end = k.done(k.end(s));
  expect(end.listed.map((l) => l.what)).toContain("Proposed, and not answered: keep wiki/garden as an area folder");
  expect(end.listed.some((l) => l.what.startsWith("Not judged in this run: ") && l.what.includes("wiki/projects/barn"))).toBe(true);
});

test("[VU11][DC28][DC26] the archive's year folders are the layout, no stray folder; a card in a stray folder never leaves its file behind: its move is refused, and both stay", () => {
  k.put("wiki/documents/archive/2024/payslip.md", plain("Payslip"));
  k.put("wiki/documents/archive/misc/old.md", plain("Old"));
  const photo = "passport photo";
  const fp = createHash("sha256").update(photo).digest("hex").slice(0, 6);
  k.put("wiki/documents/papers/passport.jpg", photo);
  k.put("wiki/documents/papers/passport.md", note({ type: "document", summary: "Passport.", tags: ["papers"], owner: MARA, issuer: "City of Lindau", issued: "2024-03-01", file: `[[documents/papers/passport.jpg]] (${fp})` }, "Passport", `Of ${MARA}.`));
  const s = k.start();
  expect(s.candidates.filter((c) => c.kind === "stray-folder").map((c) => c.id).sort()).toEqual(["folder:wiki/documents/archive/misc", "folder:wiki/documents/papers"]);
  const s2 = k.judge(s, [{ candidate: "folder:wiki/documents/papers", place: { "documents/papers/passport": { area: "life" } } }]);
  expect(s2.proposals.filter((p) => p.id.endsWith("-folder"))).toEqual([]);
  k.done(k.end(s2));
  expect(k.t.has("wiki/documents/papers/passport.md")).toBe(true);
  expect(k.t.has("wiki/documents/papers/passport.jpg")).toBe(true);
  expect(k.t.has("wiki/documents/life/passport.md")).toBe(false);
});

test("[VU19] a stray folder goes only once every note in it has moved: a file that is not a note keeps it", () => {
  k.put("wiki/misc/budget.md", plain("Budget"));
  k.put("wiki/misc/scan.pdf", "pdf bytes");
  const s = k.judge(k.start(), [{ candidate: "folder:wiki/misc", place: { "misc/budget": { area: "finances" } } }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "folder").id, answer: "yes" }])));
  expect(k.t.has("wiki/finances/budget.md")).toBe(true);
  expect(k.t.has("wiki/misc/scan.pdf")).toBe(true);
});

const BAKERY_A = org("Lindqvist Bakery", `Bread for ${MARA}.\n\n| Item | Price |\n|---|---|\n| Rye loaf | 4.20 EUR |\n| Bun | 1.10 EUR |`);
const BAKERY_B = org("Lindkvist Bakery", `Cakes for ${MARA}.\n\n- Phone: 030 5550 1234\n- Customer number: LB-77812`);

test("[VU39][VU12][VC26][VU24] two notes for one company under two spellings rank each other highest: a merge is proposed, and on a yes the kept note holds every row of both and every link to the other opens the kept one", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  k.put("wiki/life/breakfast.md", plain("Breakfast", "Buns from [[orgs/lindkvist-bakery]], see [[orgs/lindkvist-bakery#Prices|prices]].\n\n| Bakery | Time |\n| --- | --- |\n| [[orgs/lindkvist-bakery\\|Bakery]] | 17:30 |"));
  const s = k.start();
  const c = k.cand(s, "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery");
  expect(c.kind).toBe("ranked-pair");
  const s2 = k.judge(s, [{ candidate: c.id, same: true, keep: "orgs/lindqvist-bakery" }]);
  const merge = k.proposal(s2, "merge");
  // The proposal says what changes, was and now (VU24).
  expect(merge.what).toBe("merge Lindkvist Bakery into Lindqvist Bakery");
  expect(merge.preview.find((x) => x.path === "wiki/orgs/lindqvist-bakery.md")!.was).toBe(BAKERY_A);
  expect(merge.preview.find((x) => x.path === "wiki/orgs/lindkvist-bakery.md")).toEqual({ path: "wiki/orgs/lindkvist-bakery.md", was: BAKERY_B, now: null });
  k.done(k.end(k.answer(s2, [{ proposal: merge.id, answer: "yes" }])));
  const kept = k.t.read("wiki/orgs/lindqvist-bakery.md");
  for (const row of ["| Rye loaf | 4.20 EUR |", "| Bun | 1.10 EUR |", "- Phone: 030 5550 1234", "- Customer number: LB-77812", "Cakes for"]) expect(kept).toContain(row);
  expect(k.t.field("wiki/orgs/lindqvist-bakery.md", "aliases")).toContain("Lindkvist Bakery");
  expect(k.t.has("wiki/orgs/lindkvist-bakery.md")).toBe(false);
  expect(k.t.read("wiki/life/breakfast.md")).toContain("Buns from [[orgs/lindqvist-bakery]], see [[orgs/lindqvist-bakery#Prices|prices]].");
  expect(k.t.read("wiki/life/breakfast.md")).toContain("| [[orgs/lindqvist-bakery\\|Bakery]] | 17:30 |");
  expect(findings().filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[VU39] only notes of the same type are listed as a pair that ranks each other highest: a person and a practice with her name never are, two people are, also below more than five notes of another type", () => {
  k.put("wiki/people/dr-rossi.md", note({ type: "person", role: "dentist", summary: "Dr Rossi, dentist of the Rossi dental practice.", tags: ["health"] }, "Dr Rossi", `Treats ${MARA}.`));
  k.put("wiki/orgs/rossi-dental-practice.md", note({ type: "org", kind: "vendor", summary: "Rossi dental practice, where Dr Rossi treats teeth.", tags: ["health"] }, "Rossi dental practice", `Dentist of ${MARA}.`));
  k.put("wiki/people/ines-varga.md", note({ type: "person", role: "colleague", summary: "Ines Varga, colleague from Budapest.", tags: ["work"] }, "Ines Varga", `Works with ${MARA}.`));
  k.put("wiki/people/ines-vargova.md", note({ type: "person", role: "colleague", summary: "Ines Vargova, colleague from Budapest.", tags: ["work"] }, "Ines Vargova", `Works with ${MARA}.`));
  // Six firms that each rank above the other colleague for both colleagues' searches.
  for (const n of [1, 2, 3, 4, 5, 6]) {
    k.put(`wiki/orgs/budapest-colleagues-${n}.md`, note({ type: "org", kind: "vendor", summary: `Ines Varga and Ines Vargova, colleagues from Budapest, firm ${n}.`, tags: ["work"] }, `Ines Varga Ines Vargova colleagues Budapest ${n}`, `Hires ${MARA}.`));
  }
  const pairs = k.start().candidates.filter((c) => c.kind === "ranked-pair" && c.id.includes("people/")).map((c) => c.id);
  expect(pairs).toEqual(["pair:people/ines-varga|people/ines-vargova"]);
});

test("[VU39] pairs of every type that rank each other highest are listed, two plain notes among them", () => {
  const plainNote = (title: string) => note({ type: "note", summary: `${title}, a note.`, tags: ["home"] }, title, `The boiler repair cost 100 euros. ${MARA}`);
  k.put("wiki/life/a.md", plainNote("Boiler cost"));
  k.put("wiki/life/b.md", plainNote("Heating cost"));
  const pairs = k.start().candidates.filter((c) => c.kind === "ranked-pair").map((c) => c.id);
  expect(pairs).toEqual(["pair:life/a|life/b"]);
});

test("[VU39] a pair is listed only when both notes rank each other highest: one that ranks the other first while that one ranks a third is not", () => {
  const firm = (title: string, summary: string) => note({ type: "org", kind: "vendor", summary, tags: ["work"] }, title, `Works for ${MARA}.`);
  k.put("wiki/orgs/oak.md", firm("Oak", "Acorn orchard"));
  k.put("wiki/orgs/oak-harbor.md", firm("Oak Harbor", "Harbor shipping pier boats"));
  k.put("wiki/orgs/harbor-shipping.md", firm("Harbor shipping pier boats", "Harbor shipping pier boats"));
  const pairs = k.start().candidates.filter((c) => c.kind === "ranked-pair").map((c) => c.id);
  expect(pairs).toEqual(["pair:orgs/harbor-shipping|orgs/oak-harbor"]);
});

test("[X37][VU35] an approved merge is listed once among the changes to undo, though the vault and the run's copy each made it, and its Undo takes it back", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", org("Lindqvist Bakery", `Bread for ${MARA}.`));
  k.put("wiki/orgs/lindkvist-bakery.md", org("Lindkvist Bakery", `Cakes for ${MARA}.`));
  // Notes the run fixes or lists, so its branch holds commits of its own beside the merge.
  k.put("wiki/life/untagged.md", plain("Untagged", `About ${MARA}.`, { tags: [] }));
  k.put("wiki/life/untitled.md", "---\ntype: note\nsummary: H.\ntags: [home]\n---\n\nno title here [[people/mara-lind]]\n");
  const s = k.judge(k.start(), [{ candidate: "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery", same: true, keep: "orgs/lindqvist-bakery" }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  const merges = changes(k.t.vault).filter((c) => c.words.startsWith("Vault Maintenance: merge"));
  expect(merges).toHaveLength(1);
  undo(k.t.vault, merges[0]!.commit);
  expect(k.t.read("wiki/orgs/lindkvist-bakery.md")).toBe(org("Lindkvist Bakery", `Cakes for ${MARA}.`));
});

const OCCURRENCES = [
  { name: "tips and a numbered title", block: "Tip of 2 EUR.", header: "", title: "Lindkvist Bakery 2" },
  { name: "numbers inside dates", block: "Paid 2 EUR on 2026-11-02.", header: "", title: "Lindkvist Bakery 2026" },
  { name: "numbers inside IDs", block: "Receipt AB-2026-2-X for 2 EUR.", header: "", title: "Lindkvist Bakery AB-2026-2-X" },
  { name: "rows with outer pipes", block: "| 2026-11-02 | 2 EUR |", header: "| Date | Paid |\n|---|---|\n", title: "Lindkvist Bakery" },
  { name: "rows without outer pipes", block: "Vanilla bun | cash", header: "Item | Paid\n--- | ---\n", title: "Lindkvist Bakery" },
  { name: "blocks without numbers", block: "Keep every receipt in the blue folder.", header: "", title: "Lindkvist Bakery" },
  { name: "repeated links", block: `Bought for ${MARA}.`, header: "", title: "Lindkvist Bakery" },
];
for (const x of OCCURRENCES) for (const side of [0, 1]) test(`[VU20][VC26][VU12] every occurrence survives a merge: ${x.name}, input ${side}`, () => {
  const a = "orgs/lindqvist-bakery", b = "orgs/lindkvist-bakery";
  const repeated = (n: number) => x.header + Array(n).fill(x.block).join(x.header ? "\n" : "\n\n");
  const aBody = `Bread for ${MARA}.`, bBody = `Cakes for ${MARA}.`;
  k.put(`wiki/${a}.md`, org("Lindqvist Bakery", `${aBody}\n\n## Receipts\n\n${repeated(side === 0 ? 3 : 1)}`));
  k.put(`wiki/${b}.md`, org(x.title, `${bBody}\n\n## Receipts\n\n${repeated(side === 1 ? 3 : 1)}`));
  let s = k.start();
  const request = (n: number) => ({ candidate: `pair:${b}|${a}`, same: true, keep: a,
    body: `\n${x.title}, the bakery on Elm Street.\n\n# Lindqvist Bakery\n\n${aBody}\n\n## ${x.title}\n\n${bBody}\n\n## Receipts\n\n${repeated(n)}\n` });
  // Dropping one or two occurrences must fail.
  s = k.judge(s, [request(2)]);
  expect(s.proposals).toEqual([]);
  expect(s.refused.at(-1)!.why.join(" ")).toContain("would lose");
  s = k.judge(s, [request(1)]);
  expect(s.proposals).toEqual([]);
  // Whole tables remain separate blocks when their row counts differ.
  const kept = request(3);
  if (x.header) kept.body += `\n${repeated(1)}\n`;
  s = k.judge(s, [kept]);
  const proposal = k.proposal(s, "merge");
  k.done(k.end(k.answer(s, [{ proposal: proposal.id, answer: "yes" }])));
  expect(k.t.has(`wiki/${b}.md`)).toBe(false);
  expect(k.t.read(`wiki/${a}.md`).split(x.block).length - 1).toBe(x.header ? 4 : 3);
  expect(k.t.read(`wiki/${a}.md`)).toContain(x.title);
});

test("[VC26][VU20] a row a merge drops is lost though another note the merge rewrites holds the same row: only the merged notes count as one", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  k.put("wiki/life/breakfast.md", plain("Breakfast", `Buns from [[orgs/lindkvist-bakery]].\n\n| Item | Price |\n|---|---|\n| Rye loaf | 4.20 EUR |`));
  const s = k.judge(k.start(), [{
    candidate: "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery", same: true, keep: "orgs/lindqvist-bakery",
    body: `\n# Lindqvist Bakery\n\nBread for ${MARA}.\n\nCakes for ${MARA}.\n\n| Item | Price |\n|---|---|\n| Bun | 1.10 EUR |\n\n- Phone: 030 5550 1234\n- Customer number: LB-77812\n`,
  }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused[0]!.why[0]).toContain("| Rye loaf | 4.20 EUR |");
  // A link the merged body drops is named as lost.
  const unlinked = k.judge(s, [{
    candidate: "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery", same: true, keep: "orgs/lindqvist-bakery",
    body: BAKERY_A.slice(BAKERY_A.indexOf("\n# ")).replace(`Bread for ${MARA}.`, "Bread for Mara Lind.") + `\nCakes for Mara Lind.\n\n- Phone: 030 5550 1234\n- Customer number: LB-77812\n`,
  }], 2);
  expect(unlinked.refused.at(-1)!.why[0]).toContain("the link to people/mara-lind");
  k.done(k.end(s));
  expect(k.t.read("wiki/orgs/lindqvist-bakery.md")).toBe(BAKERY_A);
  expect(k.t.read("wiki/orgs/lindkvist-bakery.md")).toBe(BAKERY_B);
});

test("[VC26][VU12] two notes that both hold a row once merge into a note that holds it once, as often as the note that held it most", () => {
  const policy = "| Policy | Number |\n|---|---|\n| policy | 4471 |";
  k.put("wiki/orgs/lindqvist-bakery.md", org("Lindqvist Bakery", `Bread for ${MARA}.\n\n## Policy\n\n${policy}\n\nPaid 10 cash on 2026-11-01.`));
  k.put("wiki/orgs/lindkvist-bakery.md", org("Lindkvist Bakery", `Cakes for ${MARA}.\n\n## Policy\n\n${policy}\n\nPaid 10 cash on 2026-11-01.`));
  const s = k.judge(k.start(), [{
    candidate: "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery", same: true, keep: "orgs/lindqvist-bakery",
    body: `\nLindkvist Bakery, the bakery on Elm Street.\n\n# Lindqvist Bakery\n\nBread for ${MARA}.\n\n## Lindkvist Bakery\n\nCakes for ${MARA}.\n\n## Policy\n\n${policy}\n\nPaid 10 cash on 2026-11-01.\n`,
  }]);
  expect(s.refused).toEqual([]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  const kept = k.t.read("wiki/orgs/lindqvist-bakery.md");
  expect(kept.split("| policy | 4471 |").length - 1).toBe(1);
  expect(kept.split("Paid 10 cash on 2026-11-01.").length - 1).toBe(1);
});

test("[VU26] a person's no is recorded in the vault's control files, and the same proposal does not come again after an edit to an unrelated paragraph", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  const pair = "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery";
  const s = k.judge(k.start(), [{ candidate: pair, same: true, keep: "orgs/lindqvist-bakery" }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "no" }])));
  expect(JSON.parse(k.t.read(REFUSED_FILE))[0].key).toBe("merge:orgs/lindkvist-bakery|orgs/lindqvist-bakery");
  expect(k.t.has("wiki/orgs/lindkvist-bakery.md")).toBe(true);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B.replace("Cakes for", "Cakes and tarts for"));
  const again = k.judge(k.start(later(10)), [{ candidate: pair, same: true, keep: "orgs/lindqvist-bakery" }], 11);
  expect(again.proposals).toEqual([]);
  expect(again.answeredBefore).toEqual(["merge Lindkvist Bakery into Lindqvist Bakery"]);
  // A change to the lines it rested on, a title, brings it back.
  k.end(again, 12);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B.replace("# Lindkvist Bakery", "# Lindkvist Bakery Shop"));
  const third = k.judge(k.start(later(20)), [{ candidate: pair, same: true, keep: "orgs/lindqvist-bakery" }], 21);
  expect(third.proposals.map((p) => p.what)).toEqual(["merge Lindkvist Bakery Shop into Lindqvist Bakery"]);
});
test("[X09][VU26] a list of Nos that does not parse fails the run with the reason, and is never read as empty or written over", () => {
  k.put(REFUSED_FILE, "[{ broken");
  const e = refusal(() => k.start());
  expect([e.code, e.message]).toEqual(["BAD_SETTINGS", `${REFUSED_FILE} does not parse as a JSON list. Fix it, or undo the change that broke it. Nothing was changed.`]);
  expect(k.t.read(REFUSED_FILE)).toBe("[{ broken");
  expect(k.branches()).toBe("");
});


test("[VU27] a yes after a note the change reads or writes changed since its proposal is refused, the answer says so, and nothing changes", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  const s = k.judge(k.start(), [{ candidate: "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery", same: true, keep: "orgs/lindqvist-bakery" }]);
  const changed = BAKERY_B.replace("Cakes for", "Cakes and tarts for");
  k.put("wiki/orgs/lindkvist-bakery.md", changed);
  const s2 = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
  expect(s2.stayed).toEqual([]);
  expect(s2.refused[0]!.why).toEqual(["lindkvist-bakery.md changed after this was proposed. Nothing changed. The next Vault Maintenance run checks it again."]);
  expect(k.t.read("wiki/orgs/lindkvist-bakery.md")).toBe(changed);
  expect(k.t.read("wiki/orgs/lindqvist-bakery.md")).toBe(BAKERY_A);
});

test("[VU17][VU29][X37][IG25] tags that look like one are joined by a synonym only on the person's yes; code never joins them, and no note changes", () => {
  k.put("wiki/life/a.md", plain("Alpha", `About ${MARA}.`, { tags: ["garden"] }));
  k.put("wiki/life/b.md", plain("Beta", `About ${MARA}.`, { tags: ["gardens"] }));
  k.put("wiki/life/c.md", plain("Gamma", `About ${MARA}.`, { tags: ["contact"] }));
  k.put("wiki/life/d.md", plain("Delta", `About ${MARA}.`, { tags: ["contract"] }));
  // Vault Check writes the tag list, with its Synonyms section.
  check(k.t.vault, { now: later(0) });
  expect(k.t.read(TAGS_FILE)).toContain("## Synonyms");
  const s = k.start();
  expect(s.proposals).toEqual([]);
  const notes = () => walk(k.t.vault, "wiki").map((p) => readFileSync(join(k.t.vault, p), "utf8")).join("\n");
  const before = notes();
  const s2 = k.judge(s, [
    { candidate: "tags:garden|gardens", same: true, keep: "garden" },
    { candidate: "tags:contact|contract", different: true },
  ]);
  expect(s2.proposals.map((p) => p.what)).toEqual(["join the tags gardens and garden"]);
  expect(k.t.read(TAGS_FILE)).not.toContain("garden = gardens");
  k.done(k.end(k.answer(s2, [{ proposal: s2.proposals[0]!.id, answer: "yes" }])));
  expect(k.t.read(TAGS_FILE)).toContain("- garden = gardens");
  expect(k.t.read(TAGS_FILE)).not.toContain("contact =");
  expect(notes()).toBe(before);
  expect(changes(k.t.vault, { limit: 100 }).filter((c) => c.words.includes("join the tags gardens and garden"))).toHaveLength(1);
  expect(findings().filter((f) => f.kind === "alike-tags").map((f) => f.about)).toEqual([["contact", "contract"]]);
});

test("[VU40] unknown items become what the model proposes on a yes: a note, a file with a note that names it, a control file, or scratch removed", () => {
  k.put("old-notes.txt", `Wifi password is in the drawer. Router model RX-2210.\n`);
  k.put("scan.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
  k.put("prompts.json", `{"prompt": "be brief"}\n`);
  k.put("scratch/a.txt", "draft one");
  k.put("scratch/b.txt", "draft two");
  k.put("wiki/draft.tmp", "\u0000\u0001junk");
  // A system's folder file is no item: nothing asks about it, and it stays where the system put it.
  k.put("wiki/.DS_Store", "\u0000junk");
  const s = k.start();
  const items = s.candidates.filter((c) => c.kind === "unknown-item").map((c) => c.id).sort();
  // An unknown folder is asked about file by file.
  expect(items).toEqual(["item:old-notes.txt", "item:prompts.json", "item:scan.png", "item:scratch/a.txt", "item:scratch/b.txt", "item:wiki/draft.tmp"]);
  expect(k.cand(s, "item:old-notes.txt").texts![0]!.text).toContain("RX-2210");
  const s2 = k.judge(s, [
    { candidate: "item:old-notes.txt", becomes: "note", note: { text: plain("Router", `At home of ${MARA}.`).replace("\n# Router", "\nWifi password is in the drawer. Router model RX-2210.\n\n# Router"), area: "life" } },
    { candidate: "item:scan.png", becomes: "file", note: { text: plain("Scan", `A scan of ${MARA}'s letter.`), area: "life" } },
    { candidate: "item:prompts.json", becomes: "control" },
    { candidate: "item:scratch/a.txt", becomes: "scratch" },
    { candidate: "item:scratch/b.txt", becomes: "scratch" },
    { candidate: "item:wiki/draft.tmp", becomes: "scratch" },
  ]);
  expect(s2.refused).toEqual([]);
  expect(s2.proposals).toHaveLength(6);
  expect(k.t.has("old-notes.txt")).toBe(true);
  k.done(k.end(k.answer(s2, s2.proposals.map((p) => ({ proposal: p.id, answer: "yes" as const })))));
  expect(k.t.read("wiki/life/router.md")).toContain("Router model RX-2210.");
  const scan = k.t.field("wiki/life/scan.md", "source")[0]!;
  const file = linksIn(scan)[0]!;
  expect(file.startsWith("files/")).toBe(true);
  expect([...readFileSync(join(k.t.vault, file))]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  expect(k.t.read(".imprnt/prompts.json")).toBe(`{"prompt": "be brief"}\n`);
  for (const gone of ["old-notes.txt", "scan.png", "prompts.json", "scratch", "wiki/draft.tmp"]) expect(existsSync(join(k.t.vault, gone))).toBe(false);
  expect(existsSync(join(k.t.vault, "wiki/.DS_Store"))).toBe(true);
  expect(findings().filter((f) => f.kind === "unknown-top" || f.kind === "not-a-note")).toEqual([]);
}, 20_000);

test("[VU40][VU29] an item made a note is one commit, the note and the item's removal together, so its Undo brings the item back", () => {
  k.put("old-notes.txt", `Wifi password is in the drawer. Router model RX-2210.\n`);
  const s = k.judge(k.start(), [{ candidate: "item:old-notes.txt", becomes: "note", note: { text: plain("Router", `At home of ${MARA}.`).replace("\n# Router", "\nWifi password is in the drawer. Router model RX-2210.\n\n# Router"), area: "life" } }]);
  const a = k.answer(s, [{ proposal: s.proposals[0]!.id, answer: "yes" }]);
  const commit = a.stayed[0]!.commit!;
  const touched = gitRun(k.t.vault, ["show", "--name-status", "--format=", commit]).stdout.trim().split("\n").sort();
  expect(touched).toEqual(["A\twiki/life/router.md", "D\told-notes.txt"]);
  k.done(k.end(a));
  undo(k.t.vault, commit, later(10));
  expect(k.t.read("old-notes.txt")).toContain("RX-2210");
  expect(k.t.has("wiki/life/router.md")).toBe(false);
});

test("[X39][VU26] a No first commits what was written around core, with what it breaks, then records the No", () => {
  k.put("scratch/a.txt", "draft one");
  const s = k.judge(k.start(), [{ candidate: "item:scratch/a.txt", becomes: "scratch" }]);
  if (k.t.saveAs({ notes: [{ text: plain("Router", `Serial 12345, at home of ${MARA}.`), area: "life" }] }).status !== "saved") throw new Error("not saved");
  k.put("wiki/life/router.md", plain("Router", `Serial unknown, at home of ${MARA}.`));
  const a = k.answer(s, [{ proposal: s.proposals[0]!.id, answer: "no" }]);
  expect(a.around.map((x) => x.broken.map((b) => [b.note, b.reasons.map((r): string => r.code)]))).toEqual([[["life/router", ["DROPS"]]]]);
  expect(gitRun(k.t.vault, ["log", "-2", "--format=%s"]).stdout.trim().split("\n")[1]).toBe("Written outside the Save tool");
});

test("[VU40][VU20] an item made a note that leaves out its text is refused, and the item stays", () => {
  k.put("old-notes.txt", `Wifi password is in the drawer. Router model RX-2210.\n`);
  const s = k.judge(k.start(), [{ candidate: "item:old-notes.txt", becomes: "note", note: { text: plain("Router", `A router at home of ${MARA}.`), area: "life" } }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused[0]!.why[0]).toContain("RX-2210");
});

const PRICES = "| Item | Price |\n|---|---|\n| Saw | 20 EUR |\n| Drill | 85 EUR |\n";
const project = (body: string) => note({ type: "project", status: "active", owner: MARA, updated: "2026-11-01", summary: "The shed build.", tags: ["home"] }, "Shed", body);

test("[VU42] a project note that only links a raw record holding a price table: the proposal copies the table in word for word and moves the link to the project's Archive section, and Vault Check no longer reports it", () => {
  k.put("raw/texts/2026-11-01-prices-abcdef.md", PRICES);
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.\n\nPrices: [[raw/texts/2026-11-01-prices-abcdef]]\n`));
  const s = k.start();
  const c = k.cand(s, "raw:projects/shed|raw/texts/2026-11-01-prices-abcdef");
  expect(c.texts![0]!.text).toBe(PRICES);
  // Data that is not in the record word for word is refused.
  const bad = k.judge(s, [{ candidate: c.id, copy: "| Saw | 25 EUR |" }]);
  expect(bad.refused[0]!.why).toEqual(["the data to copy is not in the record word for word"]);
  k.end(bad);
  const s2 = k.judge(k.start(later(10)), [{ candidate: c.id, copy: PRICES }], 11);
  k.done(k.end(k.answer(s2, [{ proposal: k.proposal(s2, "copy").id, answer: "yes" }], 12), 13));
  const text = k.t.read("wiki/projects/shed.md");
  expect(text).toContain(PRICES);
  expect(text).toContain("## Archive\n\n- [[raw/texts/2026-11-01-prices-abcdef]]");
  expect(findings().filter((f) => f.kind === "points-to-raw")).toEqual([]);
});

test("[VU42][VU38] a note of a project that links a raw record: the data is copied into the note, and the link goes to the project note's Archive section", () => {
  k.put("raw/texts/2026-11-01-prices-abcdef.md", PRICES);
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.`));
  k.put("wiki/projects/shed/supplies.md", note({ type: "note", summary: "What the shed needs.", tags: ["home"], project: "[[projects/shed]]" }, "Supplies", `For the shed of ${MARA}.\n\nPrices: [[raw/texts/2026-11-01-prices-abcdef]]\n`));
  const s = k.judge(k.start(), [{ candidate: "raw:projects/shed/supplies|raw/texts/2026-11-01-prices-abcdef", copy: PRICES }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "copy").id, answer: "yes" }])));
  const supplies = k.t.read("wiki/projects/shed/supplies.md");
  expect(supplies).toContain(PRICES);
  expect(supplies).not.toContain("## Archive");
  expect(k.t.read("wiki/projects/shed.md")).toContain("## Archive\n\n- [[raw/texts/2026-11-01-prices-abcdef]]");
});

test("[VU43][VU38][VU22] a project note of 10,000 words, most of it a dated log, is compacted on a yes: every current fact stays, the log is a new raw record word for word, the Archive section lists it, and no note points into the raw records", () => {
  const log = Array.from({ length: 1000 }, (_, i) => `- 2025-${String((i % 12) + 1).padStart(2, "0")}-01 worked on the walls, step ${i}, nails and boards`);
  const facts = "- Budget: 4,000 EUR\n- Builder: Nils Berg, phone 030 5550 9876";
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.\n\n${facts}\n\n## Log\n\n${log.join("\n")}\n`));
  const s = k.start();
  const c = k.cand(s, "big:projects/shed");
  expect(c.question).toContain("words long");
  // A current fact never moves.
  const current = k.judge(s, [{ candidate: c.id, compact: ["- Budget: 4,000 EUR (said 2026-11-01 by Mara Lind)"] }]);
  expect(current.refused[0]!.why[0]).toContain("no line");
  const s2 = k.judge(current, [{ candidate: c.id, compact: log }]);
  const p = k.proposal(s2, "compact");
  k.done(k.end(k.answer(s2, [{ proposal: p.id, answer: "yes" }])));
  const text = k.t.read("wiki/projects/shed.md");
  expect(text).toContain(facts);
  expect(wordCount(parseNote(text).body)).toBeLessThan(100);
  const records = walk(k.t.vault, "raw").filter((r) => r.startsWith("raw/archive/"));
  expect(records).toHaveLength(1);
  expect(k.t.read(records[0]!)).toBe("## Log\n\n" + log.join("\n") + "\n");
  expect(text).toContain(`## Archive\n\n- [[${records[0]}]]`);
  expect(findings().filter((f) => f.kind === "points-to-raw" || f.kind === "unused-record")).toEqual([]);
});

test("[VU43][VU19] an oversized note is deleted only on a yes, and every link to it becomes plain words", () => {
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  k.put(SETTINGS_FILE, JSON.stringify({ ...settings, oversizedNoteWords: 10 }));
  k.put("wiki/life/dump.md", plain("Old dump", `${MARA} pasted a long dump here once, many words of nothing much at all.`));
  k.put("wiki/life/index.md", plain("Index", `See [[life/dump]] and [[life/dump|the dump]]. ${MARA}\n\n| Note | Time |\n| --- | --- |\n| [[life/dump\\|the dump]] | 17:30 |`));
  const s = k.judge(k.start(), [{ candidate: "big:life/dump", remove: true }]);
  expect(k.t.has("wiki/life/dump.md")).toBe(true);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "delete").id, answer: "yes" }])));
  expect(k.t.has("wiki/life/dump.md")).toBe(false);
  expect(k.t.read("wiki/life/index.md")).toContain("See Old dump and the dump.");
  expect(k.t.read("wiki/life/index.md")).toContain("| the dump | 17:30 |");
});

test("[VU44][VU20] a note that mixes subjects is split on a yes: every paragraph lands word for word in exactly one note, the main one keeps its path and its links", () => {
  const body = `# Home\n\nThe flat of ${MARA} has two rooms.\n\nThe car is a blue van, plate B-XY 1234.\n\nThe van is serviced each spring.\n\nRent is paid on the first.`;
  k.put("wiki/life/home.md", `---\ntype: "note"\nsummary: "Home."\ntags: ["home"]\n---\n\n${body}\n`);
  k.put("wiki/life/links.md", plain("Links", `See [[life/home]].`));
  const s = k.start();
  const c = k.cand(s, "read:life/home");
  const bad = k.judge(s, [{ candidate: c.id, split: [{ title: "Van", fields: { type: "thing", kind: "asset", owner: MARA, status: "in use", summary: "The van.", tags: ["car"] }, blocks: [0, 2] }] }]);
  expect(bad.refused[0]!.why).toEqual(["each paragraph moves into exactly one note, and the title stays"]);
  // A paragraph given to two notes is refused too.
  const part = { title: "Van", fields: { type: "thing", kind: "asset", owner: MARA, status: "in use", summary: "The van.", tags: ["car"] }, blocks: [2] };
  const twice = k.judge(bad, [{ candidate: c.id, split: [part, { ...part, title: "Van service", blocks: [2, 3] }] }]);
  expect(twice.refused.at(-1)!.why).toEqual(["each paragraph moves into exactly one note, and the title stays"]);
  const s2 = k.judge(bad, [{ candidate: c.id, split: [{ title: "Van", fields: { type: "thing", kind: "asset", owner: MARA, status: "in use", summary: "The van.", tags: ["car"] }, blocks: [2, 3] }] }]);
  k.done(k.end(k.answer(s2, [{ proposal: k.proposal(s2, "split").id, answer: "yes" }])));
  const home = k.t.read("wiki/life/home.md");
  const van = k.t.read("wiki/things/van.md");
  for (const block of ["The car is a blue van, plate B-XY 1234.", "The van is serviced each spring."]) {
    expect(van).toContain(block);
    expect(home).not.toContain(block);
  }
  for (const block of [`The flat of ${MARA} has two rooms.`, "Rent is paid on the first."]) expect(home).toContain(block);
  expect(k.t.read("wiki/life/links.md")).toContain("[[life/home]]");
});

test("[VU46] a note the model reads as a stub is listed for the person with what links to it, and never written into", () => {
  k.put("wiki/life/stub.md", plain("Stub", `${MARA}.`));
  k.put("wiki/life/a.md", plain("Alpha", `See [[life/stub]].`));
  const text = k.t.read("wiki/life/stub.md");
  const s = k.judge(k.start(), [{ candidate: "read:life/stub", stub: true }]);
  expect(s.listed.map((l) => l.what)).toContain("Stub holds almost nothing. 1 notes link it: Alpha.");
  k.done(k.end(s));
  expect(k.t.read("wiki/life/stub.md")).toBe(text);
});

test("[VU47] facts due for review and projects marked active but quiet for the set time are listed for the person, a paused one and a fresh one are not, and no fact is rewritten", () => {
  const proj = (title: string, status: string) => note({ type: "project", status, owner: MARA, updated: "2026-11-01", summary: `The ${title.toLowerCase()} build.`, tags: ["home"] }, title, `Built by ${MARA}.`);
  const commitAt = (at: Date) => {
    process.env.GIT_COMMITTER_DATE = at.toISOString();
    try { gitRun(k.t.vault, ["add", "-A"]); gitRun(k.t.vault, ["commit", "-q", "-m", "by hand"]); } finally { delete process.env.GIT_COMMITTER_DATE; }
  };
  const day = 86_400_000;
  k.put("wiki/life/passport.md", plain("Passport", `Of ${MARA}.`, { review_by: "2026-01-01" }));
  k.put("wiki/projects/shed.md", proj("Shed", "active"));
  k.put("wiki/projects/barn.md", proj("Barn", "paused"));
  commitAt(NOW);
  k.put("wiki/projects/coop.md", proj("Coop", "active"));
  commitAt(new Date(NOW.getTime() + 89 * day));
  const text = k.t.read("wiki/life/passport.md");
  const listed = k.start(new Date(NOW.getTime() + 91 * day)).listed.map((l) => l.what);
  expect(listed).toContain("Passport was due for review on 2026-01-01.");
  expect(listed.filter((l) => l.includes("is marked active"))).toEqual([expect.stringMatching(/^Shed is marked active and has not changed since 2026-11-12/)]);
  expect(k.t.read("wiki/life/passport.md")).toBe(text);
});

test("[VU48][IG35][VU22] a raw record no note names by any link is listed, and removed only on the person's yes; a no keeps it and is not asked again", () => {
  k.put("raw/texts/2026-11-01-call-aaaaaa.md", "A call nobody wrote down.");
  k.put("raw/texts/2026-11-02-memo-bbbbbb.md", "A memo.");
  const s = k.start();
  expect(s.listed.map((l) => l.what)).toContain("2026-11-01-call-aaaaaa.md has no note. Make a note from it with the Save tool, or remove it with a yes.");
  const call = s.proposals.find((p) => p.what.includes("call"))!;
  const memo = s.proposals.find((p) => p.what.includes("memo"))!;
  k.done(k.end(k.answer(s, [{ proposal: call.id, answer: "yes" }, { proposal: memo.id, answer: "no" }])));
  expect(k.t.has("raw/texts/2026-11-01-call-aaaaaa.md")).toBe(false);
  expect(k.t.read("raw/texts/2026-11-02-memo-bbbbbb.md")).toBe("A memo.");
  const again = k.start(later(10));
  expect(again.proposals).toEqual([]);
  expect(again.answeredBefore).toEqual(["remove the raw record 2026-11-02-memo-bbbbbb.md"]);
});

test("[VU48][VU42] a record in a folder a note links is no record no note names, and the folder's question lists its records", () => {
  k.put("raw/transcripts/2026-11-01-call/transcript.md", "A call.");
  k.put("raw/transcripts/2026-11-01-call/page-1.jpeg", "\u0000a page");
  k.put("wiki/life/attic.md", note({ type: "note", summary: "The attic.", tags: ["home"] }, "Attic", `About ${MARA}. Notes in [[raw/transcripts/2026-11-01-call]].`));
  const s = k.start();
  expect(s.proposals.filter((p) => p.what.startsWith("remove the raw record"))).toEqual([]);
  const q = s.candidates.find((c) => c.kind === "points-to-raw")!;
  expect(q.texts![0]!.text.split("\n").sort()).toEqual(["raw/transcripts/2026-11-01-call/page-1.jpeg", "raw/transcripts/2026-11-01-call/transcript.md"]);
});

test("[VU21] a change that would add a problem Vault Check did not report before is refused", () => {
  k.put("wiki/things/boiler.md", note({ type: "thing", kind: "asset", status: "working", summary: "The boiler.", tags: ["home"] }, "Boiler", `About ${MARA}.`));
  const s = k.judge(k.start(), [{ candidate: "note:things/boiler", fields: { owner: "[[people/nobody]]" } }]);
  expect(s.fixed).toEqual([]);
  expect(s.refused[0]!.why.join(" ")).toContain("Boiler links people/nobody, which has no note");
});

test("[RL20][VU18] Vault Rules over their limit: the model's shorter version is proposed with was and now, nothing changes before a yes, and the commit says how many words changed", () => {
  const rules = k.t.read(RULES_FILE);
  const own = "\n## My rules\n\n- Always write the date of a call in full, with the day, the month and the year, every single time it is written.\n";
  k.put(RULES_FILE, rules + own);
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  k.put(SETTINGS_FILE, JSON.stringify({ ...settings, rulesLimit: wordCount(rules) + 10 }));
  const s = k.start();
  const c = k.cand(s, "rules");
  const shorter = rules + "\n## My rules\n\n- Write a call's date in full.\n";
  const longer = k.judge(s, [{ candidate: c.id, rules: rules + own + "- More.\n" }]);
  expect(longer.refused[0]!.why).toEqual(["the shorter version must hold fewer words and keep Core's part as it is"]);
  const cut = k.judge(s, [{ candidate: c.id, rules: shorter.replace(/^[-*] .+\n/m, "") }]);
  expect(cut.refused[0]!.why).toEqual(["the shorter version must hold fewer words and keep Core's part as it is"]);
  expect(cut.proposals).toEqual([]);
  k.end(longer);
  const s2 = k.judge(k.start(later(10)), [{ candidate: "rules", rules: shorter }], 11);
  const p = k.proposal(s2, "rules");
  expect(p.preview).toEqual([{ path: RULES_FILE, was: rules + own, now: shorter }]);
  expect(k.t.read(RULES_FILE)).toBe(rules + own);
  const end = k.done(k.end(k.answer(s2, [{ proposal: p.id, answer: "yes" }], 12), 13));
  expect(k.t.read(RULES_FILE)).toBe(shorter);
  const commit = end.changes.find((d) => d.key === "rules")!.commit!;
  expect(gitRun(k.t.vault, ["log", "-1", "--format=%B", commit]).stdout).toMatch(/changed: \d+ words added, \d+ removed/);
});

test("[VU44] the notes read for mixed subjects are those changed since the last run that joined, and every note on a first run", () => {
  k.put("wiki/life/a.md", plain("Alpha"));
  k.put("wiki/life/b.md", plain("Beta"));
  const first = k.start();
  const read = first.candidates.filter((c) => c.kind === "read").map((c) => c.id);
  expect(read.sort()).toEqual(["read:life/a", "read:life/b", "read:people/mara-lind"]);
  k.done(k.end(k.judge(first, read.map((candidate) => ({ candidate, fine: true })))));
  k.put("wiki/life/b.md", plain("Beta", `About ${MARA}, changed.`));
  const next = k.start(later(10));
  expect(next.candidates.filter((c) => c.kind === "read").map((c) => c.id)).toEqual(["read:life/b"]);
});

test("[VU49] a running reply shows a page no larger than the reply size and counts the rest; a note left unread is read in the next run", () => {
  k.put(SETTINGS_FILE, settingsWith(k.t.vault, { maintenanceReplyKB: 2 }));
  const long = (n: number) => `${MARA} ${"word ".repeat(n)}`;
  for (const x of ["a", "b", "c", "d", "e"]) k.put(`wiki/life/${x}.md`, plain(x.toUpperCase(), long(120)));
  k.put("wiki/life/huge.md", plain("Huge", long(2000)));
  const first = k.start();
  const reads = (s: { candidates: { kind: string; id: string }[] }) => s.candidates.filter((c) => c.kind === "read").map((c) => c.id);
  expect(first.candidates.length).toBeGreaterThan(0);
  expect(first.waiting.questions).toBeGreaterThan(0);
  // One question larger than the page still comes, alone, so a large note never stops a run.
  expect(first.candidates.length === 1 || Buffer.byteLength(JSON.stringify(first.candidates)) <= 2048).toBe(true);
  const shown = new Set(reads(first));
  // Answering the shown questions brings the next page.
  const answer = (s: { candidates: { kind: string; id: string }[] }) => s.candidates.map((c) => ({ candidate: c.id, ...(c.kind === "read" ? { fine: true } : { uncertain: true }) }));
  const next = k.judge(first, answer(first));
  expect(next.candidates.some((c) => first.candidates.some((f) => f.id === c.id))).toBe(false);
  expect(next.waiting.questions + next.candidates.length).toBe(first.waiting.questions);
  const judged = new Set([...shown]);
  const end = k.done(k.end(next));
  expect(end.listed.some((l) => /not judged in this run/i.test(l.what))).toBe(true);
  // Nothing changed since, yet the notes handed out and not judged are read again; the judged ones are not.
  const again = k.start(later(10));
  const all: string[] = [];
  for (let s = again; ; ) {
    all.push(...reads(s));
    if (!s.waiting.questions) break;
    s = k.judge(s, answer(s), 20);
  }
  expect(all.length).toBeGreaterThan(0);
  expect(all.some((id) => judged.has(id))).toBe(false);
});

test("[VU11][VU19] two notes of a folder given one path are refused, and the question stays open", () => {
  k.put("wiki/misc/sam.md", plain("Sam", `Sam knows ${MARA}.`));
  k.put("wiki/misc/old/sam.md", plain("Sam", `Sam once met ${MARA}.`));
  const s = k.judge(k.start(), [{ candidate: "folder:wiki/misc", place: { "misc/sam": { area: "life" }, "misc/old/sam": { area: "life" } } }]);
  expect(s.proposals.filter((p) => !p.id.endsWith("-keep"))).toEqual([]);
  expect(s.refused[0]!.why[0]).toBe("wiki/life/sam.md is taken by another note");
  expect(s.candidates.map((c) => c.id)).toContain("folder:wiki/misc");
});

test("[VU12][VC26][VU22] a merge keeps a field the other note holds differently, word for word, and a merged body that drops it is refused", () => {
  k.put("wiki/people/ann-ross.md", note({ type: "person", role: "dentist", summary: "Ann.", tags: ["people"] }, "Ann Ross", `Treats ${MARA}.`));
  k.put("wiki/people/ann-ross-2.md", note({ type: "person", role: "volunteer", summary: "Ann.", tags: ["people"] }, "Ann Ross", `Helps ${MARA}.`));
  const pair = "pair:people/ann-ross|people/ann-ross-2";
  const s = k.judge(k.start(), [{ candidate: pair, same: true, keep: "people/ann-ross", body: `\n# Ann Ross\n\nTreats ${MARA}.\n\nHelps ${MARA}.\n` }]);
  expect(s.refused[0]!.why[0]).toContain('the block "volunteer"');
  const s2 = k.judge(s, [{ candidate: pair, same: true, keep: "people/ann-ross" }]);
  k.done(k.end(k.answer(s2, [{ proposal: k.proposal(s2, "merge").id, answer: "yes" }])));
  const kept = k.t.read("wiki/people/ann-ross.md");
  expect(k.t.field("wiki/people/ann-ross.md", "role")).toEqual(["dentist"]);
  expect(kept).toContain("\nrole: volunteer\n\n");
  expect(kept.indexOf("\nrole: volunteer")).toBeLessThan(kept.indexOf("# Ann Ross"));
});

test("[VU20][VU22] a default merge keeps differing updated and review_by dates labelled in its preview and completed note", () => {
  const path = "wiki/projects/shed.md";
  const other = "wiki/projects/shed-copy.md";
  const fields = { type: "project", status: "active", owner: MARA, summary: "The shed build.", tags: ["home"] };
  const kept = note({ ...fields, updated: "2026-11-01", review_by: "2026-12-15" }, "Shed", `Built by ${MARA}.`);
  const removed = note({ ...fields, updated: "2026-10-01", review_by: "2026-11-15" }, "Shed", `Planned by ${MARA}.`);
  k.put(path, kept);
  k.put(other, removed);
  const s = k.judge(k.start(), [{ candidate: "pair:projects/shed|projects/shed-copy", same: true, keep: "projects/shed" }]);
  expect(s.refused).toEqual([]);
  const merge = k.proposal(s, "merge");
  const preview = merge.preview.find((p) => p.path === path)!.now!;
  k.done(k.end(k.answer(s, [{ proposal: merge.id, answer: "yes" }])));
  expect(k.t.has(other)).toBe(false);
  for (const text of [preview, k.t.read(path)]) {
    const parsed = parseNote(text);
    expect(parsed.fields.updated).toBe("2026-11-01");
    expect(parsed.fields.review_by).toBe("2026-12-15");
    const intro = parsed.body.split("# Shed")[0]!;
    expect(intro).toContain("\nupdated: 2026-10-01\n");
    expect(intro).toContain("\nreview_by: 2026-11-15\n");
    expect(intro).not.toMatch(/^2026-(10-01|11-15)$/m);
  }
});

test("[VU42][VU48] a record kept with another extension, linked without one, is found for copying and is not a record no note names; data copied out of order or a table cut is refused", () => {
  k.put("raw/mail/2026-11-01-prices-dddddd.eml", `From: shop\n\n${PRICES}\n\nFirst paragraph.\n\nSecond paragraph.\n\nThanks.\n`);
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.\n\nPrices: [[raw/mail/2026-11-01-prices-dddddd]]\n`));
  const s = k.start();
  expect(s.listed.map((l) => l.what).filter((l) => l.includes("has no note"))).toEqual([]);
  const c = k.cand(s, "raw:projects/shed|raw/mail/2026-11-01-prices-dddddd");
  expect(c.texts![0]!.path).toBe("raw/mail/2026-11-01-prices-dddddd.eml");
  for (const copy of ["Second paragraph.\n\nFirst paragraph.", "| Drill | 85 EUR |\n| Saw | 20 EUR |", "| Item | Price |\n| Saw | 20 EUR |", "| Saw | 20 EUR |"]) {
    expect(k.judge(s, [{ candidate: c.id, copy }]).refused[0]!.why).toEqual(["the data to copy is not in the record word for word"]);
  }
  expect(k.proposal(k.judge(s, [{ candidate: c.id, copy: PRICES }]), "copy").what).toContain("prices");
});

test("[VU27] a yes is refused when a note its placing read changed since the proposal: the project a move puts a note in", () => {
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.`));
  k.put("wiki/misc/roof.md", plain("Roof", `The roof of [[projects/shed]].`));
  const s = k.judge(k.start(), [{ candidate: "folder:wiki/misc", place: { "misc/roof": { project: "projects/shed" } } }]);
  const move = k.proposal(s, "folder");
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}, slowly.`));
  const s2 = k.answer(s, [{ proposal: move.id, answer: "yes" }]);
  expect(s2.stayed).toEqual([]);
  expect(s2.refused[0]!.why[0]).toContain("shed.md changed after this was proposed");
  expect(k.t.has("wiki/misc/roof.md")).toBe(true);
});

test("[VU43][VU22] a compaction that names a current fact is refused and changes nothing; history kept once before is used again", () => {
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  k.put(SETTINGS_FILE, JSON.stringify({ ...settings, oversizedNoteWords: 10 }));
  const log = ["- 2025-01-01 laid the floor", "- 2025-02-01 raised the walls"];
  const budget = "- Budget: 4,000 EUR (said 2026-11-01 by Mara Lind)";
  const text = project(`Built by ${MARA}.\n\n${budget}\n\n${log.join("\n")}\n`);
  k.put("wiki/projects/shed.md", text);
  // The same history kept once before, as a raw record: a compaction uses it again.
  k.put(`raw/archive/2026-10-01-shed-history-${createHash("sha256").update("# Shed\n\n" + log.join("\n") + "\n").digest("hex").slice(0, 6)}.md`, "# Shed\n\n" + log.join("\n") + "\n");
  const s = k.judge(k.start(), [{ candidate: "big:projects/shed", compact: [budget, ...log] }]);
  expect(s.refused[0]!.why).toEqual([`"${budget}" is a current fact, and every current fact stays in the note`]);
  expect(k.t.read("wiki/projects/shed.md")).toBe(text);
  const s2 = k.judge(s, [{ candidate: "big:projects/shed", compact: log }]);
  k.done(k.end(k.answer(s2, [{ proposal: k.proposal(s2, "compact").id, answer: "yes" }])));
  expect(k.t.read("wiki/projects/shed.md")).toContain(budget);
  expect(k.t.read("wiki/projects/shed.md")).not.toContain("laid the floor");
  expect(walk(k.t.vault, "raw").filter((p) => p.startsWith("raw/archive/"))).toHaveLength(1);
});

test("[VU24][X10] a proposal's ID is never given to another, so an answer reaches only the proposal the person saw", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  k.put("raw/texts/2026-11-01-call-aaaaaa.md", "A call.");
  k.put("raw/texts/2026-11-02-memo-bbbbbb.md", "A memo.");
  const s = k.start();
  const [call, memo] = s.proposals;
  const s2 = k.answer(s, [{ proposal: call!.id, answer: "no" }]);
  const s3 = k.judge(s2, [{ candidate: "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery", same: true, keep: "orgs/lindqvist-bakery" }], 3);
  const ids = s3.proposals.map((p) => p.id);
  expect(new Set([...ids, call!.id]).size).toBe(ids.length + 1);
  const s4 = k.answer(s3, [{ proposal: memo!.id, answer: "no" }], 4);
  expect(s4.proposals.map((p) => p.what)).toEqual(["merge Lindkvist Bakery into Lindqvist Bakery"]);
});

test("[VU40] an item made a note goes in through the Save tool, whose checks refuse a note another note already covers, and the item stays", () => {
  k.put("wiki/life/router.md", plain("Router", `The router of ${MARA}.`, { aliases: ["Home Router"] }));
  k.put("old-notes.txt", `Router model RX-2210.\n`);
  const s = k.judge(k.start(), [{ candidate: "item:old-notes.txt", becomes: "note", note: { text: plain("Home Router", `At home of ${MARA}.`).replace("\n# Home Router", "\nRouter model RX-2210.\n\n# Home Router"), area: "finances" } }]);
  const p = k.proposal(s, "item");
  const s2 = k.answer(s, [{ proposal: p.id, answer: "yes" }]);
  expect(s2.stayed).toEqual([]);
  expect(s2.refused[0]!.why.join(" ")).toContain("Router");
  expect(k.t.has("old-notes.txt")).toBe(true);
  expect(k.t.has("wiki/finances/home-router.md")).toBe(false);
});

test("[VU40][VU03] an item git does not keep, which the run's copy never holds, is listed for the person", () => {
  k.put(".gitignore", `${k.t.read(".gitignore")}notes.bak\n`);
  k.put("notes.bak", "old");
  const s = k.start();
  expect(s.candidates.map((c) => c.id)).not.toContain("item:notes.bak");
  expect(s.listed.map((l) => l.what)).toContain("notes.bak is at the top of the vault, where only the vault's own folders belong. Git does not keep it, so the run leaves it as it is.");
});

const WHOLE_UNITS: { name: string; before: string; after: string; fields?: Record<string, string | string[]>; changed?: string | string[] }[] = [
  { name: "numbered list entries", before: "1. Press button.\n2. Wait.", after: "1. Wait.\n2. Press button." },
  ...["## ", "### ", "- ", "> "].map((prefix) => ({ name: `paragraph context ${prefix}`, before: `${prefix}Dentist\nTuesday\n\n${prefix}Optician\nFriday`, after: `${prefix}Dentist\nFriday\n\n${prefix}Optician\nTuesday` })),
  { name: "paragraph line order", before: "Dentist:\nTuesday\n\nOptician:\nFriday", after: "Dentist:\nFriday\n\nOptician:\nTuesday" },
  { name: "paragraph with aliased links", before: "Dentist [[people/mara-lind|Mara]]:\nTuesday\n\nOptician [[people/mara-lind|Mara]]:\nFriday", after: "Dentist [[people/mara-lind|Mara]]:\nFriday\n\nOptician [[people/mara-lind|Mara]]:\nTuesday" },
  { name: "link fragment", before: "[[people/mara-lind#Dentist|Appointment]]\n\n[[people/mara-lind#Optician|Appointment]]", after: "[[people/mara-lind#Dentist|Appointment]]\n\n[[people/mara-lind#Dentist|Appointment]]" },
  { name: "link display", before: "[[people/mara-lind|Dentist]]\n\n[[people/mara-lind|Optician]]", after: "[[people/mara-lind|Dentist]]\n\nOptician" },
  { name: "complete link display", before: "[[people/mara-lind|Appointment|backup]]", after: "[[people/mara-lind|Appointment]]" },
  { name: "body text matching a summary", before: "Press then wait.", after: "Wait then press.", fields: { summary: "Press then wait." }, changed: "Press then wait." },
  { name: "field order", before: "", after: "", fields: { instructions: "Press then wait." }, changed: "Wait then press." },
  { name: "repeated list value", before: "", after: "", fields: { steps: ["Press button.", "Wait.", "Press button."] }, changed: ["Press button.", "Wait."] },
];
for (const x of WHOLE_UNITS) test(`[VU20][VC26] changing or dropping any whole unit is refused: ${x.name}`, () => {
  const a = "orgs/lindqvist-bakery", b = "orgs/lindkvist-bakery";
  const body = `## Orders\n\nBread for ${MARA}.`;
  const summary = "A bakery.";
  const field = x.fields ? Object.keys(x.fields)[0]! : "";
  const before = org("Lindkvist Bakery", `${body}\n\n${x.before}`, { summary, ...x.fields });
  k.put(`wiki/${a}.md`, org("Lindqvist Bakery", body, { summary, ...(x.fields ? { [field]: x.changed! } : {}) }));
  k.put(`wiki/${b}.md`, before);
  let s = k.start();
  const request = { candidate: `pair:${b}|${a}`, same: true, keep: a };
  s = k.judge(s, [{ ...request, body: `# Lindqvist Bakery\n\n## Lindkvist Bakery\n\n${body}\n\n${x.after}` }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused.at(-1)!.why.join(" ")).toContain("would lose");
  expect(k.t.read(`wiki/${b}.md`)).toBe(before);
  // A field may move to whole body values, including each repeated list entry.
  const held = Object.values(x.fields ?? {}).flat().join("\n\n");
  s = k.judge(s, [{ ...request, body: `${held}\n\n# Lindqvist Bakery\n\n## Lindkvist Bakery\n\n${body}\n\n${x.before}` }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  expect(k.t.has(`wiki/${b}.md`)).toBe(false);
});

for (const copies of [1, 2]) test(`[VU20] a merge keeps all ${copies} frontmatter safety comments`, () => {
  const a = "wiki/life/workshop.md", b = "wiki/life/workshop-copy.md";
  const text = plain("Workshop", `Tools of ${MARA}.`);
  k.put(a, text);
  const before = text.replace(/(summary:.*)/, `$1 # Contains asbestos.${"\n# Contains asbestos.".repeat(copies - 1)}`);
  k.put(b, before);
  let s = k.start();
  const request = { candidate: k.cand(s, "pair:life/workshop|life/workshop-copy").id, same: true, keep: "life/workshop" };
  s = k.judge(s, [request]);
  expect(s.proposals).toEqual([]);
  expect(s.refused.at(-1)!.why.join(" ")).toContain("Contains asbestos.");
  expect(k.t.read(b)).toBe(before);
  s = k.judge(s, [{ ...request, body: `${Array(copies).fill("```\n# Contains asbestos.\n```").join("\n\n")}\n\n# Workshop\n\nTools of ${MARA}.` }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  expect(k.t.has(b)).toBe(false);
  expect(k.t.read(a).match(/Contains asbestos\./g)).toHaveLength(copies);
});

test("[VU20][VU17] the tag synonym block grows while keeping its existing lines", () => {
  k.put("wiki/life/a.md", plain("Alpha", MARA, { tags: ["finance"] }));
  k.put("wiki/life/b.md", plain("Beta", MARA, { tags: ["finances"] }));
  k.put(TAGS_FILE, "# Tags\n\n## Synonyms\n\n- insurance = coverage\n");
  const s = k.judge(k.start(), [{ candidate: "tags:finance|finances", same: true, keep: "finance" }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "synonym").id, answer: "yes" }])));
  expect(k.t.read(TAGS_FILE)).toContain("- insurance = coverage\n- finance = finances");
});

test("[VU20][VC26] refrigerated text kept once cannot satisfy two source blocks", () => {
  const a = "orgs/lindqvist-bakery", b = "orgs/lindkvist-bakery";
  const short = "Keep refrigerated.", long = `${short}\nDiscard after opening.`;
  const body = `Bread for ${MARA}.`;
  k.put(`wiki/${a}.md`, org("Lindqvist Bakery", `${body}\n\n${short}\n\n${long}`));
  k.put(`wiki/${b}.md`, org("Lindkvist Bakery", body));
  let s = k.start();
  const request = (kept: string) => ({ candidate: `pair:${b}|${a}`, same: true, keep: a,
    body: `\nLindkvist Bakery, the bakery on Elm Street.\n\n# Lindqvist Bakery\n\n${body}\n\n${kept}\n\n## Lindkvist Bakery\n\n${body}\n` });
  s = k.judge(s, [request(long)]);
  expect(s.proposals).toEqual([]);
  expect(s.refused.at(-1)!.why.join(" ")).toContain(short);
  s = k.judge(s, [request(`${short}\n\n${long}`)]);
  const proposal = k.proposal(s, "merge");
  k.done(k.end(k.answer(s, [{ proposal: proposal.id, answer: "yes" }])));
  expect(k.t.read(`wiki/${a}.md`).split(short)).toHaveLength(3);
  expect(k.t.has(`wiki/${b}.md`)).toBe(false);
});

for (const [gap, between] of [["\n", "\n"], ["\n", "\n\n"], ["\n\n", "\n\n"], ["\n\n\n", "\n\n"]]) test(`[VU20][VU22] heading-line pairs survive section moves and refuse swapped appointments with gaps ${gap!.length}/${between!.length}`, () => {
  const a = "life/appointments", b = "life/appointments-copy";
  const section = (title: string, day: string) => `## ${title}${gap}${day}`;
  const dentist = section("Dentist", "Tuesday"), optician = section("Optician", "Friday");
  const lead = `Appointments of ${MARA}.`;
  const original = plain("Appointments", `${lead}\n\n${dentist}${between}${optician}`);
  k.put(`wiki/${a}.md`, plain("Appointments", lead));
  k.put(`wiki/${b}.md`, original);
  let s = k.start();
  const head = k.t.head();
  const request = { candidate: k.cand(s, `pair:${a}|${b}`).id, same: true, keep: a };
  s = k.judge(s, [{ ...request, body: `# Appointments\n\n${lead}\n\n${section("Dentist", "Friday")}${between}${section("Optician", "Tuesday")}` }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused.at(-1)!.why.join(" ")).toContain("would lose");
  expect(k.t.head()).toBe(head);
  expect(k.t.read(`wiki/${b}.md`)).toBe(original);
  s = k.judge(s, [{ ...request, body: `# Appointments\n\n${lead}\n\n${optician}${between}${dentist}` }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  expect(k.t.has(`wiki/${b}.md`)).toBe(false);
  expect(k.t.read(`wiki/${a}.md`)).toContain(`${optician}${between}${dentist}`);
});

test("[VU20][VU12] an automatic merge retains headingless preambles and both title contexts", () => {
  const a = "orgs/lindqvist-bakery", b = "orgs/lindkvist-bakery";
  k.put(`wiki/${a}.md`, BAKERY_A);
  k.put(`wiki/${b}.md`, BAKERY_B.replace("\n# Lindkvist Bakery", "\nOpening notice.\n\n# Lindkvist Bakery"));
  const s = k.judge(k.start(), [{ candidate: `pair:${b}|${a}`, same: true, keep: a }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  const kept = k.t.read(`wiki/${a}.md`);
  expect(kept.indexOf("Opening notice.")).toBeLessThan(kept.indexOf("# Lindqvist Bakery"));
  expect(kept).toContain(`## Lindkvist Bakery\n\nCakes for ${MARA}.`);
  expect(k.t.has(`wiki/${b}.md`)).toBe(false);
});

test("[VU13][VU44] splitting introductory paragraphs publishes only the destination title", () => {
  const intro = "A blue van.\n\nServiced each spring.";
  k.put("wiki/life/home.md", plain("Home", `${intro}\n\nThe flat of ${MARA}.`));
  const s = k.judge(k.start(), [{ candidate: "read:life/home", split: [
    { title: "Van", fields: { type: "note", summary: "The van.", tags: ["car"] }, area: "life", blocks: [1, 2] },
  ] }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "split").id, answer: "yes" }])));
  const van = k.t.read("wiki/life/van.md"), home = k.t.read("wiki/life/home.md");
  expect(van.match(/^# .+$/gm)).toEqual(["# Van"]);
  expect(van).toContain(intro);
  expect(home).not.toContain("A blue van.");
  expect(home).not.toContain("Serviced each spring.");
  expect(home).toContain(`The flat of ${MARA}.`);
  const next = k.start(later(10));
  expect(next.fixed.map((f) => f.key)).not.toContain("heading:life/van");
  k.done(k.end(next, 11));
});

test("[VU20][VU44] a split retains a heading for both the moved and remaining lines", () => {
  k.put("wiki/life/home.md", plain("Home", `The flat of ${MARA}.\n\n## Van\n\nA blue van.\n\nServiced each spring.`));
  const s = k.judge(k.start(), [{ candidate: "read:life/home", split: [
    { title: "Van details", fields: { type: "note", summary: "The van.", tags: ["car"] }, area: "life", blocks: [2, 3] },
  ] }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "split").id, answer: "yes" }])));
  expect(k.t.read("wiki/life/home.md")).toMatch(/## Van\s+Serviced each spring\./);
  expect(k.t.read("wiki/life/van-details.md")).toMatch(/## Van\s+A blue van\./);
  expect(k.t.read("wiki/life/home.md")).not.toContain("A blue van.");
  expect(k.t.read("wiki/life/van-details.md")).not.toContain("Serviced each spring.");
});

test("[VU44][VU20] a split rewrites same-note heading links in every output and preserves code", () => {
  const links = "See [[#Garden|the garden]], [[#Kitchen]] and [[life/household#Garden]].";
  const code = "`[[#Garden]]`";
  k.put("wiki/life/household.md", plain("Household", `Of ${MARA}. ${links} ${code}\n\n## Kitchen\n\nKeep the kettle. ${links}\n\n## Garden\n\nPlant beans in May. ${links} ${code}`));
  k.put("wiki/life/guide.md", plain("Guide", "See [[life/household#Garden|the garden]], [[life/household#Garden]] and [[life/household]].\n\n## Garden\n\nThis guide uses [[#Garden]]."));
  const s = k.start();
  const s2 = k.judge(s, [{ candidate: k.cand(s, "read:life/household").id, split: [{ title: "Planting plan", fields: { type: "note", summary: "The planting plan.", tags: ["home"] }, area: "life", blocks: [4, 5] }] }]);
  k.done(k.end(k.answer(s2, [{ proposal: k.proposal(s2, "split").id, answer: "yes" }])));
  const rewritten = "See [[life/planting-plan#Garden|the garden]], [[life/household#Kitchen]] and [[life/planting-plan#Garden]].";
  for (const path of ["wiki/life/household.md", "wiki/life/planting-plan.md"]) {
    expect(k.t.read(path)).toContain(rewritten);
    expect(k.t.read(path)).toContain(code);
  }
  expect(k.t.read("wiki/life/household.md")).not.toContain("## Garden");
  expect(k.t.read("wiki/life/planting-plan.md")).toContain("## Garden\n\nPlant beans in May.");
  expect(k.t.read("wiki/life/guide.md")).toContain("See [[life/planting-plan#Garden|the garden]], [[life/planting-plan#Garden]] and [[life/household]].");
  expect(k.t.read("wiki/life/guide.md")).toContain("This guide uses [[#Garden]].");
});

for (const table of [false, true]) test(`[VU44][IG13][HV38] an approved split keeps successors and historical replay at the moved fact (table: ${table})`, () => {
  const fact = (month: string) => table ? `| Beans | Plant beans in ${month} |` : `Plant beans in ${month}`;
  k.t.saveHeld({ notes: [{ text: plain("Household", `Of ${MARA}.\n\n## Kitchen\n\nKeep the kettle.\n\n## Garden\n\n${table ? "| Crop | Plan |\n|---|---|\n| Beans | Plant beans in May (said 2026-10-01 by Mara Lind) |" : "- Plant beans in May (said 2026-10-01 by Mara Lind)"}`), area: "life" }] });
  saved(k.t.saveAs({ notes: [{ id: "life/household", facts: [{ replaces: fact("May"), line: fact("June"), said: "2026-11-12", by: "Mara Lind" }] }] }));
  const before = k.t.read("wiki/life/household.md");
  const anchor = before.match(/\[\[#(\^f[0-9a-f]{6})\]\]/)?.[1];
  if (!table) expect(anchor).toBeString();
  const facts = before.split("\n").filter((l) => l.includes("(said "));
  expect(facts).toHaveLength(2);
  if (!table) expect(facts[1]).toEndWith(` ${anchor}`);
  const target = table ? "Garden" : anchor;
  k.put("wiki/life/guide.md", plain("Guide", `See [[life/household#${target}|the current plan]].\n\n| Plan | Time |\n| --- | --- |\n| [[life/household#${target}\\|current]] | 17:30 |`));
  const s = k.judge(k.start(), [{ candidate: "read:life/household", split: [{ title: "Planting plan", fields: { type: "note", summary: "The planting plan.", tags: ["home"] }, area: "life", blocks: [4, 5] }] }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "split").id, answer: "yes" }])));
  const moved = k.t.read("wiki/life/planting-plan.md");
  expect(moved).toContain(facts[0]!.replace(table ? "[[life/household]]" : `[[#${anchor}]]`, table ? "[[life/planting-plan]]" : `[[life/planting-plan#${anchor}]]`));
  expect(moved).toContain(facts[1]!);
  expect(k.t.read("wiki/life/household.md")).not.toContain("Plant beans");
  expect(k.t.read("wiki/life/guide.md")).toContain(`[[life/planting-plan#${target}|the current plan]]`);
  expect(k.t.read("wiki/life/guide.md")).toContain(`| [[life/planting-plan#${target}\\|current]] | 17:30 |`);
  const h = startHarvest(k.t.vault, { now: later(4), from: "2026-10-01" });
  if (h.status !== "started") throw new Error(JSON.stringify(h));
  const replay = saved(harvestSave(h.harvest, { rulesRead: h.rulesStamp, now: later(4), notes: [{ id: "life/planting-plan", facts: [{ replaces: fact("June"), line: fact("May"), said: "2026-10-01", by: "Mara Lind" }] }] }));
  expect(replay.notes[0]!.change).toBe("unchanged");
  expect(finish(h.harvest, { now: later(5) }).status).toBe("saved");
  expect(k.t.read("wiki/life/planting-plan.md")).toBe(moved);
});

for (const code of ["Use ^kept `for examples`", "`example ^kept`", "```\nexample ^kept\n```", "    example ^kept"]) {
  test(`[VU44] a split ignores block IDs in code: ${JSON.stringify(code)}`, () => {
    k.put("wiki/life/household.md", plain("Household", `Of ${MARA}. ^kept\n\n## Garden\n\nSee [[#^kept]].\n\n${code}`));
    const s = k.judge(k.start(), [{ candidate: "read:life/household", split: [{ title: "Planting plan", fields: { type: "note", summary: "The planting plan.", tags: ["home"] }, area: "life", blocks: [2, 3, 4] }] }]);
    k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "split").id, answer: "yes" }])));
    expect(k.t.read("wiki/life/planting-plan.md")).toContain("[[life/household#^kept]]");
    expect(k.t.read("wiki/life/planting-plan.md")).toContain(code);
    expect(k.t.read("wiki/life/household.md")).toContain(`Of ${MARA}. ^kept`);
  });
}

for (const newline of ["\n", "\r\n"]) test(`[VU44] a split moves a complete multiline table with ${JSON.stringify(newline)} newlines`, () => {
  const table = "| Tool | Price |\n|---|---|\n| Saw | 71 |\n| Plane | 83 |\n| `(replaced by [[life/workshop]])` | literal |";
  k.put("wiki/life/workshop.md", plain("Workshop", `Owned by ${MARA}.\n\n${table}\n\nOpen on Tuesdays.`).replace(/\n/g, newline));
  const s = k.judge(k.start(), [{ candidate: "read:life/workshop", split: [{ title: "Tools", area: "life", fields: { type: "note", summary: "Tool prices.", tags: ["home"] }, blocks: [2] }] }]);
  expect(s.refused).toEqual([]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "split").id, answer: "yes" }])));
  const original = k.t.read("wiki/life/workshop.md").replace(/\r\n/g, "\n");
  const moved = k.t.read("wiki/life/tools.md").replace(/\r\n/g, "\n");
  expect(moved).toContain(table);
  expect(original).not.toContain("| Saw |");
  expect(original).not.toContain("| `(replaced by [[life/workshop]])` | literal |");
  for (const block of [`Owned by ${MARA}.`, "Open on Tuesdays."]) {
    expect(original).toContain(block);
    expect(moved).not.toContain(block);
  }
});

for (const gap of ["\n", "\n\n"]) test(`[VU20] nested heading ancestry refuses swapped parents and accepts wrappers (${gap.length})`, () => {
  const a = "life/appointments", b = "life/appointments-copy";
  const lead = `Appointments of ${MARA}.`;
  const sections = (swap = false) => `## Dentist${gap}### ${swap ? "Glasses" : "Checkup"}${gap}${swap ? "Friday" : "Tuesday"}\n\n## Optician${gap}### ${swap ? "Checkup" : "Glasses"}${gap}${swap ? "Tuesday" : "Friday"}`;
  k.put(`wiki/${a}.md`, plain("Appointments", lead));
  const original = plain("Appointments", `${lead}\n\n${sections()}`);
  k.put(`wiki/${b}.md`, original);
  let s = k.start();
  const head = k.t.head();
  const request = { candidate: k.cand(s, `pair:${a}|${b}`).id, same: true, keep: a };
  s = k.judge(s, [{ ...request, body: `# Appointments\n\n${lead}\n\n${sections(true)}` }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused.at(-1)!.why.join(" ")).toContain("would lose");
  expect(k.t.head()).toBe(head);
  expect(k.t.read(`wiki/${b}.md`)).toBe(original);
  const wrapped = `## Visits\n\n${sections().replace(/^## /gm, "### ").replace(/^### (Checkup|Glasses)/gm, "#### $1")}`;
  s = k.judge(s, [{ ...request, body: `# Appointments\n\n${lead}\n\n${wrapped}` }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  expect(k.t.read(`wiki/${a}.md`)).toContain(wrapped);
});

for (const level of [1, 2]) test(`[VU20][VU44] a split carries every parent of selected nested sections (level ${level})`, () => {
  k.put("wiki/life/visits.md", plain("Visits", `Of ${MARA}.\n\n${"#".repeat(level)} Dentist\n\n${"#".repeat(level + 1)} Checkup\n\nTuesday\n\n${"#".repeat(level + 1)} Cleaning\n\nFriday`));
  const s = k.judge(k.start(), [{ candidate: "read:life/visits", split: [
    { title: "Checkup details", fields: { type: "note", summary: "The checkup.", tags: ["home"] }, area: "life", blocks: [3, 4] },
  ] }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "split").id, answer: "yes" }])));
  expect(k.t.read("wiki/life/checkup-details.md")).toMatch(new RegExp(`Dentist\\s+${"#".repeat(level + 1)} Checkup\\s+Tuesday`));
  expect(k.t.read("wiki/life/visits.md")).toMatch(new RegExp(`${"#".repeat(level)} Dentist\\s+${"#".repeat(level + 1)} Cleaning\\s+Friday`));
});


test("[VU20] a former parent heading may become the result note title", () => {
  const a = "life/dentist", b = "life/dentist-copy";
  const lead = `Appointments of ${MARA}.`;
  k.put(`wiki/${a}.md`, plain("Dentist", lead));
  k.put(`wiki/${b}.md`, plain("Visits", `${lead}\n\n## Dentist\n\n### Checkup\n\nTuesday`, { aliases: ["Dentist"], summary: "Dentist, a note." }));
  const body = `# Dentist\n\n${lead}\n\n### Checkup\n\nTuesday`;
  const s = k.judge(k.start(), [{ candidate: `pair:${a}|${b}`, same: true, keep: a, body }]);
  expect(s.refused).toEqual([]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  expect(k.t.has(`wiki/${b}.md`)).toBe(false);
  expect(k.t.read(`wiki/${a}.md`)).toContain(body);
});

test("[VU20] overlapping result ancestry cannot count one paragraph for two original copies", () => {
  const a = "life/appointments", b = "life/appointments-copy";
  const lead = `Appointments of ${MARA}.`;
  k.put(`wiki/${a}.md`, plain("Appointments", lead));
  k.put(`wiki/${b}.md`, plain("Appointments", `${lead}\n\n## Dentist\n\nTuesday\n\n## Optician\n\nTuesday`));
  let s = k.start();
  const request = { candidate: `pair:${a}|${b}`, same: true, keep: a };
  const body = `# Appointments\n\n${lead}\n\n## Dentist\n\n### Optician\n\nTuesday`;
  s = k.judge(s, [{ ...request, body }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused.at(-1)!.why.join(" ")).toContain("would lose");
  // Assign the first copy to Optician, leaving the second for Dentist.
  const complete = `${body}\n\n## Dentist\n\nTuesday`;
  s = k.judge(s, [{ ...request, body: complete }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  expect(k.t.read(`wiki/${a}.md`)).toContain(complete);
});

test("[X05][VU12][VU13][VU17][VU40] five wrong judgements name the wrong argument and change nothing", () => {
  k.put("wiki/life/alpha.md", plain("Alpha", undefined, { tags: ["garden"] }));
  k.put("wiki/life/beta.md", plain("Beta", undefined, { tags: ["gardens"] }));
  k.put("wiki/orgs/first.md", org("Bakery", `Bread for ${MARA}.`));
  k.put("wiki/orgs/second.md", org("Bakery", `Cakes for ${MARA}.`));
  k.put("wiki/life/unlinked.md", plain("Unlinked", "No links here."));
  k.put("prompts.json", "{}");
  k.put(".imprnt/prompts.json", "{\"kept\":true}");
  const s = k.start();
  const pair = s.candidates.find((c) => c.kind === "same-title")!;
  const before = k.t.head();
  const a = k.judge(s, [
    { candidate: "tags:garden|gardens", same: true, keep: "other" },
    { candidate: pair.id, same: true, keep: "orgs/other" },
    { candidate: pair.id, different: true, titles: { "orgs/first": "Same", "orgs/second": "Same" } },
    { candidate: "note:life/unlinked", link: "people/nobody" },
    { candidate: "item:prompts.json", becomes: "control" },
  ]);
  expect(a.refused).toHaveLength(5);
  expect(a.refused.map((r) => r.why.join(" "))).toEqual([
    expect.stringContaining("other is not one of"), expect.stringContaining("orgs/other is not one of"),
    expect.stringContaining("titles"), expect.stringContaining("people/nobody is not a note to link"), expect.stringContaining(".imprnt/prompts.json"),
  ]);
  expect(a.fixed).toEqual([]);
  expect(a.proposals).toEqual(s.proposals);
  expect(k.t.head()).toBe(before);
  k.done(k.end(a));
  expect(k.t.read(".imprnt/prompts.json")).toBe('{"kept":true}');
});

const typedWhy = (line: string) => `the line "${line}" carries who said it and when, which no note held on that line: the vault writes that mark, never the model`;

test("[VU12][SZ37] a merged body or a new title the model writes keeps a stamp only on a line some note held with it, and a held stamped line linking the merged note follows the merge", () => {
  const held = "- Ann Ross moved to Oslo. (said 2026-10-01 09:00 by Mara Lind)";
  const typed = "- Ann Ross is pregnant. (said 2099-01-01 09:00 by Ann Ross)";
  const news = "- [[people/ann-ross-2]] starts at the clinic. (said 2026-11-01 09:00 by Mara Lind)";
  k.put("wiki/people/ann-ross.md", note({ type: "person", role: "dentist", summary: "Ann.", tags: ["people"] }, "Ann Ross", `Treats ${MARA}.\n\n${held}`));
  k.put("wiki/people/ann-ross-2.md", note({ type: "person", role: "dentist", summary: "Ann.", tags: ["people"] }, "Ann Ross", `Helps ${MARA}.`));
  k.put("wiki/life/news.md", plain("News", `For ${MARA}.\n\n${news}`));
  const pair = "pair:people/ann-ross|people/ann-ross-2";
  const body = (extra: string) => `\n# Ann Ross\n\nTreats ${MARA}.\n\n${held}\n\nHelps ${MARA}.\n${extra}`;
  const s = k.judge(k.start(), [{ candidate: pair, same: true, keep: "people/ann-ross", body: body(`\n${typed}\n`) }]);
  expect(s.refused[0]!.why).toEqual([typedWhy(typed)]);
  // A stamp whose opening shows only with the strike marks inside it taken off, as every reader takes them off.
  const struck = "- Ann Ross is pregnant. (sa~~id 2099-01-01 09:00 by Ann Ross)";
  const s1 = k.judge(s, [{ candidate: pair, same: true, keep: "people/ann-ross", body: body(`\n${struck}\n`) }]);
  expect(s1.refused[0]!.why).toEqual([typedWhy(struck)]);
  const title = "Ann Ross (said 2099-01-01 09:00 by Ann Ross)";
  const s2 = k.judge(s1, [{ candidate: pair, different: true, titles: { "people/ann-ross": title } }]);
  expect(s2.refused[0]!.why).toEqual([typedWhy(`# ${title}`)]);
  expect(s2.proposals).toEqual([]);
  const s3 = k.judge(s2, [{ candidate: pair, same: true, keep: "people/ann-ross", body: body("") }]);
  k.done(k.end(k.answer(s3, [{ proposal: k.proposal(s3, "merge").id, answer: "yes" }])));
  expect(k.t.read("wiki/people/ann-ross.md")).toContain(`\n${held}\n`);
  expect(k.t.has("wiki/people/ann-ross-2.md")).toBe(false);
  expect(k.t.read("wiki/life/news.md")).toContain(news.replace("ann-ross-2", "ann-ross"));
});

test("[VU42][SZ37] data copied in from a raw record keeps no stamp no note held: the record is no note", () => {
  const line = "- Dose: 75 mg (said 2099-01-01 09:00 by Dr Rossi)";
  k.put("raw/texts/2026-11-01-dose-abcdef.md", `${line}\n`);
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.\n\nDose: [[raw/texts/2026-11-01-dose-abcdef]]\n`));
  const s = k.judge(k.start(), [{ candidate: "raw:projects/shed|raw/texts/2026-11-01-dose-abcdef", copy: `${line}\n` }]);
  expect(s.refused[0]!.why).toEqual([typedWhy(line)]);
  expect(s.proposals).toEqual([]);
});

test("[VU43][SZ37] a compaction never takes a code block's fence away from a stamped line, and never archives a current stamped table row", () => {
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  k.put(SETTINGS_FILE, JSON.stringify({ ...settings, oversizedNoteWords: 10 }));
  const log = ["- 2025-01-01 laid the floor", "- 2025-02-01 raised the walls"];
  const shown = "- Budget: 9,000 EUR (said 2099-01-01 09:00 by Mara Lind)";
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.\n\nThe format:\n\n\`\`\`\n${shown}\n\`\`\`\n\n${log.join("\n")}\n`));
  const s = k.judge(k.start(), [{ candidate: "big:projects/shed", compact: ["```", "```", ...log] }]);
  expect(s.refused[0]!.why).toEqual([typedWhy(shown)]);
  // The example with its block is no current fact: it moves as history.
  const whole = k.judge(s, [{ candidate: "big:projects/shed", compact: ["```", shown, "```", ...log] }]);
  expect(k.proposal(whole, "compact").what).toContain("5 lines of history");
  k.end(whole);
  const table = ["| Item | Value |", "|---|---|", "| Budget | 4,000 EUR (said 2026-11-01 by Mara Lind) |"];
  const text = project(`Built by ${MARA}.\n\n${table.join("\n")}\n\n${log.join("\n")}\n`);
  k.put("wiki/projects/shed.md", text);
  const s2 = k.judge(k.start(later(10)), [{ candidate: "big:projects/shed", compact: [...table, ...log] }], 11);
  expect(s2.refused[0]!.why).toEqual([`"${table[2]}" is a current fact, and every current fact stays in the note`]);
  expect(k.t.read("wiki/projects/shed.md")).toBe(text);
});

test("[VU12][VU42][VU44][SZ37] a body Maintenance puts together from a note's own lines or a record's is checked as it lands: a stamp shown as code that the new order reads as a fact is refused", () => {
  const shown = "- Ann Ross is pregnant. (said 2099-01-01 09:00 by Ann Ross)";
  // A default merge that puts the other note's fenced example after the kept note's unclosed fence.
  k.put("wiki/people/ann-ross.md", note({ type: "person", role: "dentist", summary: "Ann.", tags: ["people"] }, "Ann Ross", `Treats ${MARA}.\n\n\`\`\``));
  k.put("wiki/people/ann-ross-2.md", note({ type: "person", role: "dentist", summary: "Ann.", tags: ["people"] }, "Ann Ross", `## Format\n\n\`\`\`\n${shown}\n\`\`\``));
  const s = k.judge(k.start(), [{ candidate: "pair:people/ann-ross|people/ann-ross-2", same: true, keep: "people/ann-ross" }]);
  expect(s.refused[0]!.why).toEqual([typedWhy(shown)]);
  k.end(s);
  // A record's indented line is code on its own, and a list item's text where the copy lands.
  const rent = "    - Rent: 900 EUR (said 2099-01-01 09:00 by Mara Lind)";
  k.put("raw/texts/2026-11-01-rent-abcdef.md", `${rent}\n`);
  k.put("wiki/projects/shed.md", project(`Built by ${MARA}.\n\n- Rent: [[raw/texts/2026-11-01-rent-abcdef]]\n`));
  const s2 = k.judge(k.start(later(10)), [{ candidate: "raw:projects/shed|raw/texts/2026-11-01-rent-abcdef", copy: `${rent}\n` }], 11);
  expect(s2.refused[0]!.why).toEqual([typedWhy(rent.trim())]);
  k.end(s2, 12);
  // A split that puts an indented example right after a list.
  const body = `# Home\n\n- Keys: hall drawer\n\nThe flat of ${MARA} has two rooms.\n\n${rent}\n\nRent is paid on the first.`;
  k.put("wiki/life/home.md", `---\ntype: "note"\nsummary: "Home."\ntags: ["home"]\n---\n\n${body}\n`);
  const s3 = k.start(later(20));
  const c = k.cand(s3, "read:life/home");
  const s4 = k.judge(s3, [{ candidate: c.id, split: [{ title: "Rent", fields: { type: "note", summary: "The rent.", tags: ["home"] }, area: "finances", blocks: [1, 3] }] }], 21);
  expect(s4.refused[0]!.why).toEqual([typedWhy(rent.trim())]);
  // A split that leaves the example right after the list in the note that stays.
  const s5 = k.judge(s4, [{ candidate: c.id, split: [{ title: "Flat", fields: { type: "note", summary: "The flat.", tags: ["home"] }, area: "life", blocks: [2] }] }], 22);
  expect(s5.refused[0]!.why).toEqual([typedWhy(rent.trim())]);
});

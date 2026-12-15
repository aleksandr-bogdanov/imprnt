import { expect, test } from "bun:test";
import { check } from "../check/check.ts";
import { gitRun } from "../git/git.ts";
import { MARA, note, plain } from "../save/test-vault.ts";
import { SETTINGS_FILE, settingsWith, type Settings } from "../settings/settings.ts";
import { changes, undo } from "../undo/undo.ts";
import { REFUSED_FILE } from "./refused.ts";
import { refusal } from "../test-scratch.ts";
import { later, LONG, useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

const org = (title: string, body: string, extra: Record<string, string | string[]> = {}) =>
  note({ type: "org", kind: "vendor", summary: "The bakery on Elm Street.", tags: ["food"], ...extra }, title, body);
const findings = () => check(k.t.vault, { now: later(30) }).findings;
const set = (changed: Partial<Settings>) => k.put(SETTINGS_FILE, settingsWith(k.t.vault, changed));
const PAIR = "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery";

const BAKERY_A = org("Lindqvist Bakery", `Bread for ${MARA}.\n\n| Item | Price |\n|---|---|\n| Rye loaf | 4.20 EUR |\n| Bun | 1.10 EUR |`);
const BAKERY_B = org("Lindkvist Bakery", `Cakes for ${MARA}.\n\n- Phone: 030 5550 1234\n- Customer number: LB-77812`);

test("[VU39][VU12][VC26][VU24] two notes for one company under two spellings rank each other highest: a merge is proposed, and on a yes the kept note holds every row of both and every link to the other opens the kept one", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  k.put("wiki/life/breakfast.md", plain("Breakfast", "Buns from [[orgs/lindkvist-bakery]], see [[orgs/lindkvist-bakery#Prices|prices]].\n\n| Bakery | Time |\n| --- | --- |\n| [[orgs/lindkvist-bakery\\|Bakery]] | 17:30 |"));
  const s = k.start();
  const c = k.cand(s, "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery");
  expect(c).toMatchObject({ kind: "duplicate", notes: [
    { id: "orgs/lindkvist-bakery", title: "Lindkvist Bakery", summary: "The bakery on Elm Street." },
    { id: "orgs/lindqvist-bakery", title: "Lindqvist Bakery", summary: "The bakery on Elm Street." },
  ] });
  // A question carries no body: the agent opens a note with the search tool (VU04).
  expect(JSON.stringify(s.candidates)).not.toContain("Cakes for");
  const s2 = k.judge(s, [{ candidate: c.id, same: true, keep: "orgs/lindqvist-bakery" }]);
  const merge = k.proposal(s2, "merge");
  // The proposal says what changes, was and now (VU24).
  expect(merge.what).toBe("merge Lindkvist Bakery into Lindqvist Bakery");
  const [kept0, gone, link] = merge.preview;
  expect(kept0!.path).toBe("wiki/orgs/lindqvist-bakery.md");
  // Only the lines each side alone has, under the note's title: the rows both hold are not repeated.
  expect(kept0!.was).toStartWith("# Lindqvist Bakery");
  expect(kept0!.now).toContain("- Phone: 030 5550 1234");
  expect(kept0!.now).not.toContain("| Rye loaf | 4.20 EUR |");
  expect(gone).toEqual({ path: "wiki/orgs/lindkvist-bakery.md", was: "# Lindkvist Bakery", now: null });
  expect(link!.path).toBe("wiki/life/breakfast.md");
  expect(link!.now).not.toContain("| Bakery | Time |");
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
  const pairs = k.start().candidates.filter((c) => c.id.includes("people/")).map((c) => c.id);
  expect(pairs).toEqual(["pair:people/ines-varga|people/ines-vargova"]);
});

test("[VU39] pairs of every type that rank each other highest are listed, two plain notes among them", () => {
  const plainNote = (title: string) => note({ type: "note", summary: `${title}, a note.`, tags: ["home"] }, title, `The boiler repair cost 100 euros. ${MARA}`);
  k.put("wiki/life/a.md", plainNote("Boiler cost"));
  k.put("wiki/life/b.md", plainNote("Heating cost"));
  const pairs = k.start().candidates.map((c) => c.id);
  expect(pairs).toEqual(["pair:life/a|life/b"]);
});

test("[VU39] a pair is listed only when both notes rank each other highest: one that ranks the other first while that one ranks a third is not", () => {
  const firm = (title: string, summary: string) => note({ type: "org", kind: "vendor", summary, tags: ["work"] }, title, `Works for ${MARA}.`);
  k.put("wiki/orgs/oak.md", firm("Oak", "Acorn orchard"));
  k.put("wiki/orgs/oak-harbor.md", firm("Oak Harbor", "Harbor shipping pier boats"));
  k.put("wiki/orgs/harbor-shipping.md", firm("Harbor shipping pier boats", "Harbor shipping pier boats"));
  const pairs = k.start().candidates.map((c) => c.id);
  expect(pairs).toEqual(["pair:orgs/harbor-shipping|orgs/oak-harbor"]);
});

test("[X37][VU35] an approved merge is listed once among the changes to undo, though the vault and the run's copy each made it, and its Undo takes it back", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", org("Lindqvist Bakery", `Bread for ${MARA}.`));
  k.put("wiki/orgs/lindkvist-bakery.md", org("Lindkvist Bakery", `Cakes for ${MARA}.`));
  // A note the run fixes, so its branch holds a commit of its own beside the merge.
  k.put("wiki/life/bike.md", plain("Bike", `Of ${MARA}.

# Repairs`));
  const s = k.judge(k.start(), [{ candidate: "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery", same: true, keep: "orgs/lindqvist-bakery" }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }])));
  const merges = changes(k.t.vault).filter((c) => c.words.startsWith("Vault Maintenance: merge"));
  expect(merges).toHaveLength(1);
  undo(k.t.vault, merges[0]!.commit);
  expect(k.t.read("wiki/orgs/lindkvist-bakery.md")).toBe(org("Lindkvist Bakery", `Cakes for ${MARA}.`));
});

test("[VU12] a merge takes the merged body the model writes: two notes that both hold a row once merge into a note that holds it once", () => {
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

test("[VU12] an automatic merge retains headingless preambles and both title contexts", () => {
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

test("[VU26] a person's no is recorded in the vault's control files, and the same proposal does not come again after an edit to an unrelated paragraph", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  const pair = "pair:orgs/lindkvist-bakery|orgs/lindqvist-bakery";
  const s = k.judge(k.start(), [{ candidate: pair, same: true, keep: "orgs/lindqvist-bakery" }]);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "no" }])));
  expect(JSON.parse(k.t.read(REFUSED_FILE))[0].key).toBe("merge:orgs/lindkvist-bakery|orgs/lindqvist-bakery");
  expect(k.t.has("wiki/orgs/lindkvist-bakery.md")).toBe(true);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B.replace("Cakes for", "Cakes and tarts for"));
  const again = k.start(later(10));
  expect(again.candidates).toEqual([]);
  // A change to the lines it rested on, a title, brings it back.
  k.end(again, 12);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B.replace("# Lindkvist Bakery", "# Lindkvist Bakery Shop"));
  expect(k.start(later(20)).candidates.map((c) => c.id)).toEqual([pair]);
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

test("[X39][VU26] a No first commits what was written around core, with what it breaks, then records the No", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  const s = k.judge(k.start(), [{ candidate: PAIR, same: true, keep: "orgs/lindqvist-bakery" }]);
  k.put("wiki/life/router.md", plain("Router", `Serial unknown, at home of ${MARA}.`, { summary: "" }));
  const a = k.answer(s, [{ proposal: s.proposals[0]!.id, answer: "no" }]);
  expect(a.around.map((x) => x.broken.map((b) => b.note))).toEqual([["life/router"]]);
  expect(a.around[0]!.broken[0]!.reasons.map((r) => r.words).join(" ")).toContain("summary");
  expect(gitRun(k.t.vault, ["log", "-2", "--format=%s"]).stdout.trim().split("\n")[1]).toBe("Written outside the Save tool");
});

test("[VU43][VU19] an oversized note is deleted only on a yes, and every link to it becomes plain words", () => {
  set({ oversizedNoteWords: 15 });
  k.put("wiki/life/dump.md", plain("Old dump", `${MARA} pasted a long dump here once, many words of nothing much at all, and then some more.`));
  k.put("wiki/life/index.md", plain("Index", `See [[life/dump]] and [[life/dump|the dump]]. ${MARA}\n\n| Note | Time |\n| --- | --- |\n| [[life/dump\\|the dump]] | 17:30 |`));
  const s = k.judge(k.start(), [{ candidate: "length:life/dump", remove: true }]);
  expect(k.t.has("wiki/life/dump.md")).toBe(true);
  k.done(k.end(k.answer(s, [{ proposal: k.proposal(s, "delete").id, answer: "yes" }])));
  expect(k.t.has("wiki/life/dump.md")).toBe(false);
  expect(k.t.read("wiki/life/index.md")).toContain("See Old dump and the dump.");
  expect(k.t.read("wiki/life/index.md")).toContain("| the dump | 17:30 |");
});

test("[VU49][VU03] a run asks one batch, the worst first and the kinds in turn, and counts the rest for the next run", () => {
  set({ maintenanceQuestions: 4, oversizedNoteWords: 20 });
  // Three types, so no two of them make a pair.
  const types = { a: { type: "note" }, b: { type: "thing", kind: "asset" }, c: { type: "org", kind: "vendor" } };
  for (const [f, n] of [["a", 30], ["b", 50], ["c", 40]] as const) k.put(`wiki/life/${f}.md`, note({ ...types[f], summary: `${f} log.`, tags: ["home"] }, `Log ${f}`, `${MARA} ${`${f}word `.repeat(n)}`));
  k.put("wiki/people/ann-ross.md", note({ type: "person", role: "dentist", summary: "Treats teeth.", tags: ["people"] }, "Ann Ross", `Knows ${MARA}.`));
  k.put("wiki/people/ann-ross-2.md", note({ type: "person", role: "teacher", summary: LONG, tags: ["people"] }, "Ann Ross", `Teaches ${MARA}.`));
  const s = k.start();
  expect(s.candidates.map((c) => c.id)).toEqual(["pair:people/ann-ross|people/ann-ross-2", "length:life/b", "summary:people/ann-ross-2", "length:life/c"]);
  expect(s.candidates[1]!.notes).toEqual([{ id: "life/b", title: "Log b", summary: "b log.", words: 53 }]);
  expect(s.more).toBe(1);
  const end = k.done(k.end(k.judge(s, [{ candidate: "length:life/b", fine: true }])));
  expect(end.more).toBe(4);
  expect(end.text).toEndWith("4 more questions next time.");
});

test("[VU26][VU43] different, uncertain and fine are remembered: the question comes again only once one of its notes changes", () => {
  set({ oversizedNoteWords: 10 });
  const log = plain("Log", `${MARA} ${"word ".repeat(20)}`);
  k.put("wiki/life/log.md", log);
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A.replace("| Bun | 1.10 EUR |", "| Bun | 1.10 EUR |\n\n# Second title"));
  k.put("wiki/orgs/lindkvist-bakery.md", org("Lindkvist Bakery", `Cakes for ${MARA}.`));
  set({ oversizedNoteWords: 20 });
  const s = k.start();
  // The run's own small fix of one of the two does not bring the question back.
  expect(s.fixed.map((f) => f.key)).toEqual(["heading:orgs/lindqvist-bakery"]);
  const s2 = k.judge(s, [{ candidate: PAIR, different: true }, { candidate: "length:life/log", fine: true }]);
  expect([s2.refused, s2.proposals, s2.candidates.filter((c) => c.id === PAIR || c.id === "length:life/log")]).toEqual([[], [], []]);
  k.done(k.end(s2));
  const again = k.start(later(10));
  expect(again.candidates.map((c) => c.id)).not.toContain(PAIR);
  expect(again.candidates.map((c) => c.id)).not.toContain("length:life/log");
  k.end(again, 11);
  k.put("wiki/orgs/lindkvist-bakery.md", org("Lindkvist Bakery", `Cakes and tarts for ${MARA}.`));
  k.put("wiki/life/log.md", `${log}\nOne more line.\n`);
  expect(k.start(later(20)).candidates.map((c) => c.id)).toEqual(expect.arrayContaining([PAIR, "length:life/log"]));
});

test("[VU43][VU05] a long note is split on a yes: it keeps its path and links with the body the model gives it, and code places each new note", () => {
  set({ oversizedNoteWords: 20 });
  k.put("wiki/life/home.md", plain("Home", `${MARA} lives here. ${"The boiler was serviced. ".repeat(8)}`));
  k.put("wiki/life/index.md", plain("Index", `See [[life/home]]. ${MARA}`));
  const text = plain("Boiler history", `Serviced each May. From [[life/home]]. ${MARA}`);
  const bad = k.judge(k.start(), [{ candidate: "length:life/home", split: { body: "# Home", notes: [{ text, area: "nowhere" }, { text: plain("Index", "Taken."), area: "life" }] } }]);
  expect(bad.proposals).toEqual([]);
  expect(bad.refused[0]!.why).toEqual([expect.stringContaining("area"), "wiki/life/index.md is taken by another note"]);
  const s = k.judge(bad, [{ candidate: "length:life/home", split: { body: `# Home\n\n${MARA} lives here. See [[life/boiler-history]].`, notes: [{ text, area: "life" }] } }]);
  const p = k.proposal(s, "split");
  expect(p.what).toBe("split Home into 2 notes");
  expect(p.preview[1]).toEqual({ path: "wiki/life/boiler-history.md", was: null, now: expect.stringMatching(/^# Boiler history\n\(\d+ words\)$/) });
  expect(k.t.has("wiki/life/boiler-history.md")).toBe(false);
  k.done(k.end(k.answer(s, [{ proposal: p.id, answer: "yes" }])));
  expect(k.t.read("wiki/life/boiler-history.md")).toBe(text);
  expect(k.t.read("wiki/life/home.md")).toContain("lives here. See [[life/boiler-history]].\n");
  expect(k.t.field("wiki/life/home.md", "summary")).not.toEqual([]);
  expect(k.t.read("wiki/life/index.md")).toContain("[[life/home]]");
  expect(findings().filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[VU43][VU22][VU24][RL26] a long note is replaced by the shorter body on a yes, and the proposal shows no more than a set size of it", () => {
  set({ oversizedNoteWords: 20 });
  const before = plain("Log", `${MARA}\n\n${Array.from({ length: 300 }, (_, i) => `- Day ${i}: nothing happened.`).join("\n")}`);
  k.put("wiki/life/log.md", before);
  const s = k.judge(k.start(), [{ candidate: "length:life/log", trim: `# Log\n\n${MARA}\n\nNothing happened for 300 days.` }]);
  const p = s.proposals[0]!;
  expect(p.what).toBe("shorten Log");
  expect(p.preview[0]!.was!.length).toBeLessThan(1100);
  expect(p.preview[0]!.was).toEndWith("more characters)");
  expect(p.preview[0]!.now).toBe("# Log\nNothing happened for 300 days.");
  expect(k.t.read("wiki/life/log.md")).toBe(before);
  k.done(k.end(k.answer(s, [{ proposal: p.id, answer: "yes" }])));
  expect(k.t.read("wiki/life/log.md")).toEndWith(`---\n\n# Log\n\n${MARA}\n\nNothing happened for 300 days.\n`);
});

test("[VU21] a change that would add a problem Vault Check did not report before is refused, and its question stays open", () => {
  set({ oversizedNoteWords: 10 });
  k.put("wiki/life/log.md", plain("Log", `${MARA} ${"word ".repeat(20)}`));
  const s = k.judge(k.start(), [{ candidate: "length:life/log", trim: "# Log\n\nOf [[people/nobody]]." }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused[0]!.why.join(" ")).toContain("Log links people/nobody, which has no note");
  expect(s.candidates.map((c) => c.id)).toContain("length:life/log");
});

test("[VU24][X10] a proposal's ID is never given to another, so an answer reaches only the proposal the person saw", () => {
  set({ oversizedNoteWords: 20 });
  for (const f of ["a", "b"]) k.put(`wiki/life/${f}.md`, plain(`Log ${f}`, `${MARA} ${`${f}word `.repeat(30)}`));
  const s = k.judge(k.start(), [{ candidate: "length:life/a", remove: true }]);
  const first = s.proposals[0]!;
  const s2 = k.judge(k.answer(s, [{ proposal: first.id, answer: "no" }]), [{ candidate: "length:life/b", remove: true }], 3);
  expect(s2.proposals.map((p) => p.what)).toEqual(["delete Log b"]);
  expect(s2.proposals[0]!.id).not.toBe(first.id);
});

test("[VU12] a question about a note an approved merge removed is dropped", () => {
  for (const id of ["a", "b", "c"]) k.put(`wiki/life/${id}.md`, plain("Recipe", `Recipe ${id.toUpperCase()} for ${MARA}.`));
  const s = k.judge(k.start(), [{ candidate: "pair:life/a|life/b", same: true, keep: "life/a" }]);
  expect(s.candidates.map((c) => c.id).sort()).toEqual(["pair:life/a|life/c", "pair:life/b|life/c"]);
  const s2 = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
  expect(s2.candidates.map((c) => c.id)).toEqual(["pair:life/a|life/c"]);
  k.done(k.end(s2));
});

test("[X05][VU12][VU04] a judgement with no choice its question takes, or of no question of the run, is refused and changes nothing", () => {
  k.put("wiki/orgs/lindqvist-bakery.md", BAKERY_A);
  k.put("wiki/orgs/lindkvist-bakery.md", BAKERY_B);
  const s = k.start();
  const before = k.t.head();
  const a = k.judge(s, [{ candidate: PAIR, same: true, keep: "orgs/other" }, { candidate: PAIR, summary: "A bakery." }, { candidate: "pair:a|b", different: true }]);
  expect(a.refused.map((r) => r.why.join(" "))).toEqual([
    "orgs/other is not one of the two notes", expect.stringContaining("names no choice this question takes"), "there is no question pair:a|b in this run",
  ]);
  expect([a.fixed, a.proposals, a.candidates, k.t.head()]).toEqual([[], [], s.candidates, before]);
});

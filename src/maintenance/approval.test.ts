import { expect, test } from "bun:test";
import { MARA, note, plain, saved } from "../save/test-vault.ts";
import { gitOut } from "../test-scratch.ts";
import { readRecord } from "./record.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

test("[VU11][VU21] a move's yes refuses a broken link in Breakfast saved after the proposal", () => {
  const pancakes = plain("Pancakes");
  k.put("wiki/misc/pancakes.md", pancakes);
  let s = k.judge(k.start(), [{ candidate: "folder:wiki/misc", place: { "misc/pancakes": { area: "life" } } }]);
  const proposal = k.proposal(s, "folder");
  const tree = readRecord(s.run).tree;
  saved(k.t.saveAs({ notes: [{ text: plain("Breakfast", "Make [[misc/pancakes]]."), area: "life" }] }));
  const breakfast = k.t.read("wiki/life/breakfast.md");
  const head = k.t.head();
  const branchHead = gitOut(tree, "rev-parse", "HEAD");
  s = k.answer(s, [{ proposal: proposal.id, answer: "yes" }]);
  expect(s.stayed).toEqual([]);
  const why = s.refused.flatMap((r) => r.why).join(" ");
  expect(why).toContain("Breakfast");
  expect(why).toContain("misc/pancakes");
  expect(why).toContain("link");
  expect(k.t.head()).toBe(head);
  expect(gitOut(tree, "rev-parse", "HEAD")).toBe(branchHead);
  expect(k.t.status()).toBe("");
  expect(gitOut(tree, "status", "--porcelain")).toBe("");
  expect(k.t.read("wiki/misc/pancakes.md")).toBe(pancakes);
  expect(readFileSync(join(tree, "wiki/misc/pancakes.md"), "utf8")).toBe(pancakes);
  expect(k.t.has("wiki/life/pancakes.md")).toBe(false);
  expect(k.t.read("wiki/life/breakfast.md")).toBe(breakfast);
});

test.each(["broken link", "name first", "folder before name", "summary first", "folder before summary"])("[VU27][VU11][VU24] a run's own small fix does not cost a move approval: %s", (mode) => {
  k.put("wiki/people/sam-reed.md", note({ type: "person", role: "friend", summary: "Sam, a friend.", tags: ["people"] }, "Sam Reed", `Knows ${MARA}.`));
  const summary = mode.includes("summary");
  const body = `Mix for ${MARA}. ` + (mode === "broken link" ? "See [[../people/sam-reed]]." : summary ? "Stir gently." : "Sam Reed likes them.");
  const text = plain("Pancakes", body).replace(summary ? 'summary: "Pancakes, a note."\n' : "not present", "");
  k.put("wiki/misc/pancakes.md", text);
  let s = k.start();
  const move = { candidate: "folder:wiki/misc", place: { "misc/pancakes": { area: "life" } } };
  const fix = summary ? { candidate: "note:misc/pancakes", fields: { summary: "Pancakes for Mara." } } : { candidate: "name:misc/pancakes|people/sam-reed", means: true };
  const waits = mode.startsWith("folder before");
  if (mode === "broken link") s = k.judge(s, [move]);
  else s = k.judge(s, waits ? [move, fix] : [fix, move]);
  const proposal = k.proposal(s, "folder");
  if (waits) {
    expect(s.candidates.some((c) => c.id === fix.candidate)).toBe(true);
    expect(s.refused[0]!.why.join(" ")).toContain("waiting for");
    expect(readFileSync(join(readRecord(s.run).tree, "wiki/misc/pancakes.md"), "utf8")).toBe(text);
  }
  s = k.answer(s, [{ proposal: proposal.id, answer: "yes" }]);
  expect(s.refused).toEqual([]);
  expect(k.t.has("wiki/misc/pancakes.md")).toBe(false);
  const after = k.t.read("wiki/life/pancakes.md");
  if (mode === "broken link") expect(after).toContain("[[people/sam-reed]]");
  if (mode === "name first") expect(after).toContain("[[people/sam-reed|Sam Reed]]");
  if (mode === "summary first") expect(after).toContain("Pancakes for Mara.");
  if (waits) {
    s = k.judge(s, [fix]);
    expect(s.refused).toEqual([]);
    expect(s.candidates.some((c) => c.id === fix.candidate)).toBe(false);
  }
  k.done(k.end(s));
  const final = k.t.read("wiki/life/pancakes.md");
  if (mode === "folder before name") expect(final).toContain("[[people/sam-reed|Sam Reed]]");
  else if (mode === "folder before summary") expect(final).toContain("Pancakes for Mara.");
  else expect(final).toBe(after);
});

test("[VU27][VU12][VU24] a merge includes the run's earlier plain-name repair", () => {
  k.put("wiki/people/sam-reed.md", note({ type: "person", role: "friend", summary: "Sam, a friend.", tags: ["people"] }, "Sam Reed", `Knows ${MARA}.`));
  const org = (title: string, body: string) => note({ type: "org", kind: "vendor", summary: "Tool supplier.", tags: ["tools"], aliases: ["Acme"] }, title, body);
  k.put("wiki/orgs/acme.md", org("Acme", `Supplier of ${MARA}. Sam Reed works there.`));
  k.put("wiki/orgs/acme-tools.md", org("Acme Tools", `Tools for ${MARA}.`));
  let s = k.judge(k.start(), [{ candidate: "name:orgs/acme|people/sam-reed", means: true }]);
  const pair = s.candidates.find((c) => c.notes.length === 2 && c.notes.every((n) => n.id.startsWith("orgs/")))!;
  s = k.judge(s, [{ candidate: pair.id, same: true, keep: "orgs/acme" }]);
  s = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
  expect(s.refused).toEqual([]);
  expect(k.t.read("wiki/orgs/acme.md")).toContain("[[people/sam-reed|Sam Reed]]");
  expect(k.t.has("wiki/orgs/acme-tools.md")).toBe(false);
  k.done(k.end(s));
});

// Windows cannot hold these names, so only a Mac or Linux vault can carry them.
test.if(process.platform !== "win32").each(["Report: final", "aux"])("[X41][VU11] a hand-named note keeps its own name when a yes moves it to its folder: %s", (name) => {
  const text = plain("Report", `Written by ${MARA}.`);
  k.put(`wiki/misc/${name}.md`, text);
  let s = k.judge(k.start(), [{ candidate: "folder:wiki/misc", place: { [`misc/${name}`]: { area: "life" } } }]);
  s = k.answer(s, [{ proposal: k.proposal(s, "folder").id, answer: "yes" }]);
  expect(s.refused).toEqual([]);
  k.done(k.end(s));
  expect(k.t.read(`wiki/life/${name}.md`)).toBe(text);
  expect(k.t.has(`wiki/misc/${name}.md`)).toBe(false);
});

test("[VU27] a branch note edited after a proposal refuses its yes", () => {
  k.put("wiki/misc/pancakes.md", plain("Pancakes"));
  let s = k.judge(k.start(), [{ candidate: "folder:wiki/misc", place: { "misc/pancakes": { area: "life" } } }]);
  const tree = readRecord(s.run).tree;
  writeFileSync(join(tree, "wiki/misc/pancakes.md"), plain("Pancakes") + "\nAdded on the branch.\n");
  s = k.answer(s, [{ proposal: k.proposal(s, "folder").id, answer: "yes" }]);
  expect(s.stayed).toEqual([]);
  expect(s.refused[0]!.why.join(" ")).toContain("changed after this was proposed");
  expect(k.t.has("wiki/misc/pancakes.md")).toBe(true);
});

test("[VU11] a folder question after an internal merge moves the surviving boiler once", () => {
  k.put("wiki/misc/boiler.md", plain("Boiler", `Service code: BX-4471. Owned by ${MARA}.`));
  k.put("wiki/misc/boiler-copy.md", plain("Boiler", `Serviced each May for ${MARA}.`));
  let s = k.start();
  const folder = k.cand(s, "folder:wiki/misc");
  const pair = s.candidates.find((c) => c.kind === "same-title")!;
  s = k.judge(s, [{ candidate: pair.id, same: true, keep: "misc/boiler" }]);
  s = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
  expect(s.refused).toEqual([]);
  const merged = k.t.read("wiki/misc/boiler.md");
  expect(merged).toContain("Service code: BX-4471.");
  expect(merged).toContain("Serviced each May");
  expect(k.t.has("wiki/misc/boiler-copy.md")).toBe(false);
  s = k.judge(s, [{ candidate: folder.id, place: { "misc/boiler": { area: "life" } } }]);
  expect(s.refused).toEqual([]);
  expect(s.candidates.some((c) => c.id === folder.id)).toBe(false);
  const proposal = k.proposal(s, "folder");
  s = k.answer(s, [{ proposal: proposal.id, answer: "yes" }]);
  expect(s.refused).toEqual([]);
  expect(s.proposals.some((p) => p.id === proposal.id)).toBe(false);
  expect(s.stayed.filter((c) => c.key === folder.id)).toHaveLength(1);
  expect(k.t.read("wiki/life/boiler.md")).toBe(merged);
  expect(k.t.has("wiki/misc")).toBe(false);
  const done = k.done(k.end(s));
  expect(done.listed.some((item) => item.what.includes(folder.question))).toBe(false);
  expect(k.t.read("wiki/life/boiler.md")).toBe(merged);
});

test.each([false, true])("[VU11][VU20] a folder question after a merge keeps the merged boiler; another note to move: %s", (another) => {
  k.put("wiki/misc/boiler.md", plain("Boiler", `Service code: BX-4471. Owned by ${MARA}.`));
  k.put("wiki/life/boiler.md", plain("Boiler", `Serviced each May for ${MARA}.`));
  if (another) k.put("wiki/misc/pancakes.md", plain("Pancakes"));
  let s = k.start();
  const pair = s.candidates.find((c) => c.kind === "same-title")!;
  s = k.judge(s, [{ candidate: pair.id, same: true, keep: "life/boiler" }]);
  s = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
  expect(s.refused).toEqual([]);
  const merged = k.t.read("wiki/life/boiler.md");
  expect(merged).toContain("Service code: BX-4471.");
  expect(merged).toContain("Serviced each May");
  const folder = k.cand(s, "folder:wiki/misc");
  expect(folder.notes.some((n) => n.id === "life/boiler")).toBe(true);
  const head = k.t.head();
  const tree = readRecord(s.run).tree;
  const branchHead = gitOut(tree, "rev-parse", "HEAD");
  s = k.judge(s, [{ candidate: folder.id, place: Object.fromEntries(folder.notes.map((n) => [n.id, { area: "life" }])) }]);
  expect(s.refused).toEqual([]);
  expect(s.candidates.some((c) => c.id === folder.id)).toBe(false);
  if (another) {
    const proposal = k.proposal(s, "folder");
    expect(proposal.preview.filter((w) => w.path === "wiki/life/boiler.md")).toEqual([{ path: "wiki/life/boiler.md", was: merged, now: merged }]);
    s = k.answer(s, [{ proposal: proposal.id, answer: "yes" }]);
    expect(s.refused).toEqual([]);
    expect(k.t.read("wiki/life/pancakes.md")).toBe(plain("Pancakes"));
    expect(k.t.has("wiki/misc/pancakes.md")).toBe(false);
  } else {
    expect(s.proposals.some((p) => p.id.endsWith("-folder"))).toBe(false);
    expect(s.stayed).toHaveLength(1);
    expect(k.t.head()).toBe(head);
    expect(gitOut(tree, "rev-parse", "HEAD")).toBe(branchHead);
  }
  expect(k.t.has("wiki/misc/boiler.md")).toBe(false);
  expect(k.t.read("wiki/life/boiler.md")).toBe(merged);
  expect(readFileSync(join(tree, "wiki/life/boiler.md"), "utf8")).toBe(merged);
  k.done(k.end(s));
  expect(k.t.read("wiki/life/boiler.md")).toBe(merged);
});

test("[VU12][VU20] a pair already merged into one note closes without another merge", () => {
  for (const id of ["a", "b", "c"]) k.put(`wiki/life/${id}.md`, plain("Recipe", `Recipe ${id.toUpperCase()} for ${MARA}.`));
  let s = k.start();
  const pair = (a: string, b: string) => s.candidates.find((c) => c.kind === "same-title" && c.notes.some((n) => n.id === `life/${a}`) && c.notes.some((n) => n.id === `life/${b}`))!;
  const ab = pair("a", "b").id;
  const ac = pair("a", "c").id;
  const bc = pair("b", "c").id;
  for (const candidate of [ab, ac]) {
    s = k.judge(s, [{ candidate, same: true, keep: "life/a" }]);
    s = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
    expect(s.refused).toEqual([]);
  }
  expect(k.cand(s, bc).notes.map((n) => n.id)).toEqual(["life/a", "life/a"]);
  const merged = k.t.read("wiki/life/a.md");
  for (const id of ["A", "B", "C"]) expect(merged).toContain(`Recipe ${id} for ${MARA}.`);
  expect(k.t.has("wiki/life/b.md")).toBe(false);
  expect(k.t.has("wiki/life/c.md")).toBe(false);
  const head = k.t.head();
  const tree = readRecord(s.run).tree;
  const branchHead = gitOut(tree, "rev-parse", "HEAD");
  s = k.judge(s, [{ candidate: bc, same: true, keep: "life/a" }]);
  expect(s.proposals).toEqual([]);
  expect(s.refused).toEqual([]);
  expect(s.candidates.some((c) => c.id === bc)).toBe(false);
  expect(s.stayed).toHaveLength(2);
  expect(k.t.head()).toBe(head);
  expect(gitOut(tree, "rev-parse", "HEAD")).toBe(branchHead);
  expect(k.t.read("wiki/life/a.md")).toBe(merged);
  expect(readFileSync(join(tree, "wiki/life/a.md"), "utf8")).toBe(merged);
  k.done(k.end(s));
  expect(k.t.read("wiki/life/a.md")).toBe(merged);
});

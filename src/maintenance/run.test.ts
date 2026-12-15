import { permissions } from "../test-permissions.ts";
import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseNote } from "../notes/note.ts";
import { MARA, note, plain, saved } from "../save/test-vault.ts";
import { SETTINGS_FILE } from "../settings/settings.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { vaultBytes } from "../vault/test-bytes.ts";
import { branchesDir } from "../vault/branch.ts";
import { readRecord } from "./record.ts";
import { answerRun, endRun, startRun } from "./run.ts";
import { later, LONG, useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

const org = (title: string, body: string, extra: Record<string, string | string[]> = {}) =>
  note({ type: "org", kind: "vendor", summary: "Acme, a vendor.", tags: ["home"], ...extra }, title, body);
const long = (title: string, body = `About ${MARA}.`) => plain(title, body, { summary: LONG });
const summaryOf = (id: string) => parseNote(k.t.read(`wiki/${id}.md`)).fields.summary;

test("[VU09] one run per vault at a time, on its own branch: saves go on meanwhile, its small fixes reach the vault only when it ends, and its branch goes", () => {
  k.put("wiki/life/boiler.md", long("Boiler"));
  const s = k.start();
  expect(k.branches()).toContain(`imprnt-maintenance/${s.run.id}`);
  expect(refusal(() => startRun(k.t.vault, { now: later(1) })).code).toBe("MAINTENANCE_RUNNING");
  // A save while the run goes on does not wait for it.
  saved(k.t.saveAs({ notes: [{ text: plain("Garden"), area: "life" }] }));
  const s2 = k.judge(s, [{ candidate: "summary:life/boiler", summary: "The boiler." }]);
  expect(summaryOf("life/boiler")).toBe(LONG);
  k.done(k.end(s2));
  expect(parseNote(k.t.read("wiki/life/boiler.md")).fields.summary).toBe("The boiler.");
  expect(k.t.has("wiki/life/garden.md")).toBe(true);
  expect(k.branches()).toBe("");
  expect(existsSync(join(branchesDir(k.t.vault), s.run.id))).toBe(false);
  // The next run starts.
  expect(k.start(later(10)).status).toBe("running");
});

test("[VU09][VU21] the branch joins only when the joined copy has no new problem: a small fix whose note the vault deleted meanwhile fails the run, and none of its small fixes merge", () => {
  k.put("wiki/people/sam-miller.md", note({ type: "person", role: "friend", summary: "A friend.", tags: ["people"] }, "Sam Miller", `Knows ${MARA}.`));
  k.put("wiki/life/party.md", plain("Party", `Met [[friends/sam-miller]]. ${MARA}`));
  const s = k.start();
  expect(s.fixed.map((f) => f.key)).toEqual(["link:life/party:friends/sam-miller"]);
  saved(k.t.saveAs({ notes: [{ id: "people/sam-miller", remove: true, yes: true }] }));
  const end = k.end(s);
  expect(end.status).toBe("failed");
  if (end.status !== "failed") return;
  expect(end.reasons.join(" ")).toContain("Party links people/sam-miller, which has no note");
  expect(end.text).toContain("Nothing changed.");
  expect(k.t.read("wiki/life/party.md")).toContain("[[friends/sam-miller]]");
  expect(k.branches()).toBe("");
});

test("[VU09] a small fix on the branch and an approved merge of the same note join with no clash", () => {
  k.put("wiki/orgs/acme.md", org("Acme", `Supplier of ${MARA}.\n\n- Account: AC-1001`, { summary: LONG }));
  k.put("wiki/orgs/acme-tools.md", org("Acme Tools", `Tools for ${MARA}.\n\n- Phone: 030 5550 1234`, { aliases: ["Acme"] }));
  const s = k.start();
  const s2 = k.judge(s, [
    { candidate: "summary:orgs/acme", summary: "Acme, a vendor." },
    { candidate: "pair:orgs/acme|orgs/acme-tools", same: true, keep: "orgs/acme" },
  ]);
  expect(s2.fixed.map((f) => f.key)).toContain("summary:orgs/acme");
  const s3 = k.answer(s2, [{ proposal: k.proposal(s2, "merge").id, answer: "yes" }]);
  expect(s3.stayed.map((d) => d.key)).toEqual(["merge:orgs/acme|orgs/acme-tools"]);
  k.done(k.end(s3));
  const kept = k.t.read("wiki/orgs/acme.md");
  expect(parseNote(kept).fields.summary).toBe("Acme, a vendor.");
  expect(kept).toContain("AC-1001");
  expect(kept).toContain("030 5550 1234");
  expect(k.t.has("wiki/orgs/acme-tools.md")).toBe(false);
});

test("[VU09][VU30] a run whose branch clashes with the vault on the same lines fails, says why, and merges none of its small fixes", () => {
  k.put("wiki/life/boiler.md", long("Boiler"));
  const s = k.start();
  const s2 = k.judge(s, [{ candidate: "summary:life/boiler", summary: "The boiler." }]);
  k.put("wiki/life/boiler.md", plain("Boiler", `About ${MARA}.`, { summary: LONG, tags: ["house"] }));
  const end = k.end(s2);
  expect(end.status).toBe("failed");
  if (end.status !== "failed") return;
  expect(end.reasons.join(" ")).toContain("same lines");
  expect(k.t.field("wiki/life/boiler.md", "tags")).toEqual(["house"]);
  expect(summaryOf("life/boiler")).toBe(LONG);
});

test("[VU10][VU30] a run past its time limit stops and fails: none of its small fixes merge, and the answer names exactly each approved change that stayed", () => {
  k.put("wiki/life/boiler.md", long("Boiler"));
  k.put("wiki/orgs/acme.md", org("Acme", `Supplier of ${MARA}.\n\n- Account: AC-1001`));
  k.put("wiki/orgs/acme-2.md", org("ACME", `Tools for ${MARA}.\n\n- Phone: 030 5550 1234`));
  const s = k.start();
  const s2 = k.judge(s, [
    { candidate: "summary:life/boiler", summary: "The boiler." },
    { candidate: "pair:orgs/acme|orgs/acme-2", same: true, keep: "orgs/acme" },
  ]);
  const s3 = k.answer(s2, [{ proposal: k.proposal(s2, "merge").id, answer: "yes" }]);
  const late = answerRun(s3.run, { judgements: [], now: later(61) });
  expect(late.status).toBe("failed");
  if (late.status !== "failed") return;
  expect(late.reasons).toEqual(["it went past its time limit of 60 minutes"]);
  expect(late.stayed.map((d) => d.what)).toEqual(["merge ACME into Acme"]);
  expect(late.text).toContain("These changes you approved stayed: merge ACME into Acme");
  expect(late.text).not.toContain("Nothing changed");
  expect(k.t.has("wiki/orgs/acme-2.md")).toBe(false);
  expect(summaryOf("life/boiler")).toBe(LONG);
  expect(k.branches()).toBe("");
  // The next run starts fresh.
  expect(k.start(later(62)).fixed).toEqual([]);
});

test.skipIf(process.getuid?.() === 0)("[VU30] unreadability refuses small fixes and names each approved change that stayed", () => {
  k.put("wiki/life/boiler.md", long("Boiler"));
  k.put("wiki/orgs/acme.md", org("Acme", `Supplier of ${MARA}.\n\n- Account: AC-1001`));
  k.put("wiki/orgs/acme-2.md", org("ACME", `Tools for ${MARA}.\n\n- Phone: 030 5550 1234`));
  const s = k.start();
  const s2 = k.judge(s, [
    { candidate: "summary:life/boiler", summary: "The boiler." },
    { candidate: "pair:orgs/acme|orgs/acme-2", same: true, keep: "orgs/acme" },
  ]);
  const s3 = k.answer(s2, [{ proposal: k.proposal(s2, "merge").id, answer: "yes" }]);
  const before = vaultBytes(k.t.vault), head = k.t.head();
  const path = "wiki/life/boiler.md";
  permissions(join(k.t.vault, path), 0o000);
  let late;
  try { late = k.end(s3); } finally { permissions(join(k.t.vault, path), 0o644); }
  expect(vaultBytes(k.t.vault)).toEqual(before);
  expect(k.t.head()).toBe(head);
  expect(late.status).toBe("failed");
  if (late.status !== "failed") return;
  expect(late.reasons).toEqual(["wiki/life/boiler.md cannot be read. Restore read permissions and try again"]);
  expect(late.stayed.map((d) => d.what)).toEqual(["merge ACME into Acme"]);
  expect(late.text).toContain("These changes you approved stayed: merge ACME into Acme");
  expect(late.text).not.toContain("Nothing changed");
  expect(k.t.has("wiki/orgs/acme-2.md")).toBe(false);
  expect(summaryOf("life/boiler")).toBe(LONG);
  expect(k.branches()).toBe("");
  // The next run starts fresh.
  k.done(k.end(k.start()));
});

test("[VU10] the time limit is a setting, and a run left past it does not block the next one", () => {
  const settings = JSON.parse(k.t.read(SETTINGS_FILE));
  k.put(SETTINGS_FILE, JSON.stringify({ ...settings, maintenanceTimeLimitMinutes: 5 }));
  const s = k.start();
  expect(endRun(s.run, { now: later(6) }).status).toBe("failed");
  k.start(later(7));
  expect(refusal(() => startRun(k.t.vault, { now: later(8) })).code).toBe("MAINTENANCE_RUNNING");
  expect(startRun(k.t.vault, { now: later(13) }).status).toBe("running");
});

test("[VU30] a run fails when the model refuses the work or Vault Check cannot finish, and says nothing changed when nothing stayed", () => {
  k.put("wiki/life/boiler.md", long("Boiler"));
  const s = k.start();
  const refused = k.end(k.judge(s, [{ candidate: "summary:life/boiler", summary: "The boiler." }]), 3, { modelRefused: "too many notes" });
  expect(refused.status === "failed" && refused.text).toBe(`Vault Maintenance of vault failed: the model refused the work (too many notes). Nothing changed.`.replace("vault", basename(k.t.vault)));
  expect(summaryOf("life/boiler")).toBe(LONG);
  const s2 = k.start(later(5));
  // A control file that is a folder stops Vault Check.
  k.put(".imprnt/tags.md/in-the-way.md", "x");
  const broken = endRun(s2.run, { now: later(6) });
  expect(broken.status === "failed" && broken.reasons[0]).toContain("Vault Check did not finish");
});

test("[VU29] every change is its own commit, which the Undo tool reverts alone", () => {
  k.put("wiki/life/boiler.md", long("Boiler"));
  k.put("wiki/life/garden.md", long("Garden"));
  const s = k.start();
  const end = k.done(k.end(k.judge(s, [
    { candidate: "summary:life/boiler", summary: "The boiler." },
    { candidate: "summary:life/garden", summary: "The garden." },
  ])));
  const commits = end.changes.map((c) => c.commit!);
  expect(new Set(commits).size).toBe(2);
  for (const c of commits) expect(gitOut(k.t.vault, "show", "--name-only", "--format=", c).trim().split("\n")).toHaveLength(1);
  undo(k.t.vault, commits[0]!);
  expect(summaryOf("life/boiler")).toBe(LONG);
  expect(parseNote(k.t.read("wiki/life/garden.md")).fields.summary).toBe("The garden.");
});

test("[VU04] the model gets only the notes a question is about, and an uncertain answer proposes nothing and is listed", () => {
  k.put("wiki/people/sam-miller.md", note({ type: "person", role: "neighbour", summary: "Sam Miller.", tags: ["people"] }, "Sam Miller", `Knows ${MARA}.`));
  k.put("wiki/people/sam-miller-2.md", note({ type: "person", role: "dentist", summary: "Sam Miller.", tags: ["people"] }, "Sam Miller", `Treats ${MARA}.`));
  k.put("wiki/life/other.md", plain("Other"));
  const s = k.start();
  const c = k.cand(s, "pair:people/sam-miller|people/sam-miller-2");
  expect(c.notes.map((n) => n.id)).toEqual(["people/sam-miller", "people/sam-miller-2"]);
  const s2 = k.judge(s, [{ candidate: c.id, uncertain: true }]);
  expect(s2.proposals).toEqual([]);
  expect(s2.fixed).toEqual([]);
  const end = k.done(k.end(s2));
  expect(end.listed).toEqual([{ what: expect.stringMatching(/^Uncertain, so nothing was proposed/), about: ["people/sam-miller", "people/sam-miller-2"] }]);
  expect(k.t.has("wiki/people/sam-miller-2.md")).toBe(true);
});

test("[VU09][VU23] a small fix of a note an approved change already changed goes in, and the run joins", () => {
  k.put("wiki/orgs/acme.md", org("Acme", `Supplier of ${MARA}.\n\n- Account: AC-1001`, { summary: LONG }));
  k.put("wiki/orgs/acme-2.md", org("ACME", `Tools for ${MARA}.\n\n- Phone: 030 5550 1234`));
  const s = k.judge(k.start(), [{ candidate: "pair:orgs/acme|orgs/acme-2", same: true, keep: "orgs/acme" }]);
  const s2 = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
  const s3 = k.judge(s2, [{ candidate: "summary:orgs/acme", summary: "Acme, a vendor." }], 3);
  expect(s3.refused).toEqual([]);
  expect(s3.fixed.map((f) => f.key)).toEqual(["summary:orgs/acme"]);
  const end = k.done(k.end(s3, 4));
  expect(end.changes.map((c) => c.key).sort()).toEqual(["merge:orgs/acme|orgs/acme-2", "summary:orgs/acme"]);
  expect(k.t.field("wiki/orgs/acme.md", "summary")).toEqual(["Acme, a vendor."]);
});

test("[VU27] a save after start refuses both a judged small fix and a proposal on the changed note", () => {
  k.put(SETTINGS_FILE, JSON.stringify({ ...JSON.parse(k.t.read(SETTINGS_FILE)), oversizedNoteWords: 5 }));
  k.put("wiki/life/boiler.md", long("Boiler", `About ${MARA}.\n\nKeep the service manual in the hall.`));
  const s = k.start();
  saved(k.t.saveAs({ notes: [k.t.upd("life/boiler", plain("Boiler", `New service instructions. ${MARA}`))] }));
  const before = k.t.read("wiki/life/boiler.md"), head = k.t.head();
  const judged = k.judge(s, [{ candidate: "summary:life/boiler", summary: "The boiler." }, { candidate: "length:life/boiler", remove: true }]);
  expect(judged.refused).toHaveLength(2);
  for (const r of judged.refused) expect(r.why.join(" ")).toContain("changed in the vault after this run started");
  expect(judged.proposals).toEqual([]);
  expect(judged.candidates.map((c) => c.id)).not.toContain("summary:life/boiler");
  expect(k.t.head()).toBe(head);
  k.done(k.end(judged));
  expect(k.t.read("wiki/life/boiler.md")).toBe(before);
});

test("[VU01] at the end, a proposal not answered is listed for the person, and the run's questions left open are only counted", () => {
  k.put("wiki/orgs/acme.md", org("Acme", `Supplier of ${MARA}.`));
  k.put("wiki/orgs/acme-2.md", org("ACME", `Tools for ${MARA}.`));
  k.put("wiki/life/boiler.md", long("Boiler"));
  const end = k.done(k.end(k.judge(k.start(), [{ candidate: "pair:orgs/acme|orgs/acme-2", same: true, keep: "orgs/acme" }])));
  expect(end.listed).toEqual([{ what: "Proposed, and not answered: merge ACME into Acme", about: ["wiki/orgs/acme.md", "wiki/orgs/acme-2.md"] }]);
  expect([end.changes, end.more]).toEqual([[], 1]);
  expect(end.text).toBe(`Nothing changed in ${basename(k.t.vault)}. 1 more question next time.`);
});

test("[VU27] a branch note edited after a proposal refuses its yes", () => {
  k.put("wiki/orgs/acme.md", org("Acme", `Supplier of ${MARA}.`));
  k.put("wiki/orgs/acme-2.md", org("ACME", `Tools for ${MARA}.`));
  const s = k.judge(k.start(), [{ candidate: "pair:orgs/acme|orgs/acme-2", same: true, keep: "orgs/acme" }]);
  writeFileSync(join(readRecord(s.run).tree, "wiki/orgs/acme.md"), org("Acme", "Added on the branch."));
  const s2 = k.answer(s, [{ proposal: k.proposal(s, "merge").id, answer: "yes" }]);
  expect(s2.stayed).toEqual([]);
  expect(s2.refused[0]!.why.join(" ")).toContain("changed after this was proposed");
  expect(k.t.has("wiki/orgs/acme-2.md")).toBe(true);
});

import { permissions } from "../test-permissions.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseNote } from "../notes/note.ts";
import { gitOut } from "../test-scratch.ts";
import { MARA, note, NOW, plain, saved, testVault, type TestVault } from "../save/test-vault.ts";
import { undo } from "../undo/undo.ts";
import { Session } from "./session.ts";

// Each argument a tool takes reaches the code behind it: one assertion per argument, through the tool's own entry.

let t: TestVault;
let s: Session;
// Any answer, read loosely as the model reads it.
const call = async (name: string, args: object): Promise<any> => s.call(name, args);
beforeEach(async () => { t = testVault(); s = new Session(t.vault, () => NOW); await call("rules", {}); });
afterEach(() => t.s.done());

const card = (title: string) =>
  note({ type: "document", summary: `${title}.`, tags: ["papers"], owner: MARA, issuer: "City of Lindau", issued: "2024-03-01" }, title, `Of ${MARA}.`);
const file = (name: string, bytes: string) => { const p = join(t.s.root, name); writeFileSync(p, bytes); return p; };
const person = (title: string, role: string) => note({ type: "person", role, summary: `${title}.`, tags: ["people"] }, title, `Knows ${MARA}.`);

test.each([false, true])("[X39] harvest finish reports a between-call binary change without an outside commit, clash %s", async (clash) => {
  const added = await call("documents", { action: "add", parts: [{ file: file("appointment.pdf", "appointment bytes"), document: "yes", card: card("Appointment"), area: "life" }] });
  expect(added.status).toBe("saved");
  const h = await call("harvest", { action: "start" });
  expect((await call("save", { harvest: h.harvest, notes: [{ text: plain("Clinic parking"), area: "life" }] })).status).toBe("saved");
  if (clash) expect((await call("save", { notes: [{ text: plain("Clinic parking", `Use the west entrance. ${MARA}`), area: "life" }] })).status).toBe("saved");
  const stored = added.kept[0].file;
  permissions(join(t.vault, stored), 0o644); // Deliberate tampering clears the original's read-only attribute.
  renameSync(file("replacement.pdf", "changed appointment bytes"), join(t.vault, stored));
  const result = await call("harvest", { action: "finish", harvest: h.harvest });
  expect(result.status).toBe(clash ? "failed" : "saved");
  expect(t.has("wiki/life/clinic-parking.md")).toBe(true);
  expect(result.around).toContainEqual({ commit: null, broken: [], files: [expect.objectContaining({ code: "PROBLEM", rule: "X39", note: stored, words: expect.stringContaining("is not the file Appointment kept") })] });
});

test("[X39] Maintenance No and end report a between-call binary change without an outside commit", async () => {
  const added = await call("documents", { action: "add", parts: [{ file: file("appointment.pdf", "appointment bytes"), document: "yes", card: card("Appointment"), area: "life" }] });
  expect(added.status).toBe("saved");
  saved(t.saveAs({ notes: [
    { text: plain("Roses", undefined, { tags: ["garden"] }), area: "life" },
    { text: plain("Tulips", undefined, { tags: ["gardens"] }), area: "life" },
  ] }));
  const m = await call("maintenance", { action: "start" });
  const judged = await call("maintenance", { action: "answer", run: m.run, judgements: [{ candidate: "tags:garden|gardens", same: true, keep: "garden" }] });
  expect(judged.proposals).toHaveLength(1);
  const stored = added.kept[0].file;
  permissions(join(t.vault, stored), 0o644); // Deliberate tampering clears the original's read-only attribute.
  renameSync(file("replacement.pdf", "changed appointment bytes"), join(t.vault, stored));
  const answer = await call("maintenance", { action: "answer", run: m.run, answers: [{ proposal: judged.proposals[0].id, answer: "no" }] });
  const end = await call("maintenance", { action: "end", run: m.run });
  expect(end.status).toBe("done");
  for (const result of [answer, end]) expect(result.around).toContainEqual({ commit: null, broken: [], files: [expect.objectContaining({ code: "PROBLEM", rule: "X39", note: stored, words: expect.stringContaining("is not the file Appointment kept") })] });
});

test("[X39] failed Maintenance end returns the audit of a conflicting hand edit and changed binary", async () => {
  const added = await call("documents", { action: "add", parts: [{ file: file("appointment.pdf", "appointment bytes"), document: "yes", card: card("Appointment"), area: "life" }] });
  expect(added.status).toBe("saved");
  const before = plain("Boiler", `Of ${MARA}.\n\n# Service\n\nVisits every 12 months.`);
  mkdirSync(join(t.vault, "wiki/life"), { recursive: true });
  writeFileSync(join(t.vault, "wiki/life/boiler.md"), before);
  const m = await call("maintenance", { action: "start" });
  expect(m.fixed.length).toBeGreaterThan(0);
  const edited = before.replace("# Service", "# Schedule").replace("Visits every 12 months.", "Visits when needed.");
  writeFileSync(join(t.vault, "wiki/life/boiler.md"), edited);
  const stored = added.kept[0].file;
  permissions(join(t.vault, stored), 0o644); // Deliberate tampering clears the original's read-only attribute.
  renameSync(file("replacement.pdf", "changed appointment bytes"), join(t.vault, stored));
  const end = await call("maintenance", { action: "end", run: m.run });
  expect(end.status).toBe("failed");
  expect(end.reasons.join(" ")).toContain("same lines");
  expect(end.around).toEqual([{ commit: t.head(), broken: [], files: [expect.objectContaining({ note: stored, words: expect.stringContaining("is not the file Appointment kept") })] }]);
  expect(gitOut(t.vault, "log", "-1", "--format=%s").trim()).toBe("Written outside the Save tool");
  expect(t.read("wiki/life/boiler.md")).toBe(edited);
  undo(t.vault, end.around[0].commit);
  expect(t.read("wiki/life/boiler.md")).toBe(before);
});

test.each([false, true])("[VU27][VU48] raw removal refuses a new Archive reference from another session, new note %s", async (newNote) => {
  const record = "raw/texts/estimate-abcdef.md";
  mkdirSync(join(t.vault, "raw/texts"), { recursive: true });
  writeFileSync(join(t.vault, record), "Estimate: 85 EUR.\n");
  if (!newNote) saved(t.saveAs({ notes: [{ text: plain("Estimate"), area: "life" }] }));
  const m = await call("maintenance", { action: "start" });
  const proposal = m.proposals.find((p: { id: string }) => p.id.endsWith("-unrecord"));
  expect(proposal).toBeDefined();
  const other = new Session(t.vault, () => NOW);
  await other.call("rules", {});
  const text = plain("Estimate") + "\n## Archive\n\n[[raw/texts/estimate-abcdef|Estimate]]\n";
  const result = await other.call("save", { notes: [newNote ? { text, area: "life" } : t.upd("life/estimate", text)] }) as { status: string };
  expect(result.status).toBe("saved");
  const before = t.head();
  const answer = await call("maintenance", { action: "answer", run: m.run, answers: [{ proposal: proposal.id, answer: "yes" }] });
  expect(answer.refused).toEqual([{ what: proposal.what, why: [expect.stringContaining("changed after this was proposed")] }]);
  expect(answer.stayed).toEqual([]);
  expect(t.head()).toBe(before);
  expect((await call("maintenance", { action: "end", run: m.run })).status).toBe("done");
  expect(t.read(record)).toBe("Estimate: 85 EUR.\n");
  expect(t.read("wiki/life/estimate.md")).toBe(text);
});

test("[X11][DC12] save removes a note the person asked to remove; documents removes a document only with the person's yes", async () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler"), area: "life" }] }));
  await call("documents", { action: "add", parts: [{ file: file("p.jpg", "passport"), document: "yes", card: card("Passport"), area: "life" }] });
  expect((await call("save", { notes: [{ id: "life/boiler", remove: true }] })).status).toBe("saved");
  expect(t.has("wiki/life/boiler.md")).toBe(false);
  const before = t.commits();
  expect((await call("documents", { action: "remove", id: "documents/archive/2024/passport" })).status).toBe("ask");
  expect([t.commits(), t.has("wiki/documents/archive/2024/passport.md")]).toEqual([before, true]);
  expect((await call("documents", { action: "remove", id: "documents/archive/2024/passport", yes: true })).status).toBe("saved");
  expect(t.has("wiki/documents/archive/2024/passport.md")).toBe(false);
});

test("[IG45][IG09] save passes a note's changed facts, a told fact's mark, and lists a new note's namesakes as similar", async () => {
  saved(t.saveAs({ notes: [{ text: plain("Plumber", `- Plumber on Monday\n\n${MARA}`), area: "life" }] }));
  const f = await call("save", { notes: [{ id: "life/plumber", facts: [{ replaces: "Plumber on Monday", line: "Plumber on Friday", told: true }] }] });
  expect(f.status).toBe("saved");
  expect(t.read("wiki/life/plumber.md")).toContain("- Plumber on Friday (said 2026-11-12 10:00 by Mara Lind)");
  saved(t.saveAs({ notes: [{ text: person("Sam Miller", "neighbour") }] }));
  const a = await call("save", { notes: [{ text: person("Sam Miller (dentist)", "dentist") }] });
  expect(a.status).toBe("saved");
  expect(a.similar).toEqual([{ note: "people/sam-miller-dentist", other: "people/sam-miller", by: "title" }]);
});

test("[HV19] harvest passes its conversation, start point and model, a save's time, and finish's unsaved list", async () => {
  const h = await call("harvest", { action: "start", conversation: "boiler chat", from: "2026-11-09", model: "a small model" });
  expect([h.point, h.model]).toEqual(["2026-11-09", "a small model"]);
  expect((await call("save", { harvest: h.harvest, notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }] })).status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
  // The conversation's next harvest starts where this one ended.
  const next = await call("harvest", { action: "start", conversation: "boiler chat" });
  expect(next.point).toBe(NOW.toISOString());
  const failed = await call("harvest", { action: "finish", harvest: next.harvest, unsaved: ["the boat's colour"] });
  expect(failed.status).toBe("failed");
});

test("[RC24][RC16][RC17][RC18][RC25] search passes open, hits, paragraphs, the gap cut and next", async () => {
  const a = saved(t.saveAs({ notes: [{ text: plain("Walnut", `Walnut walnut walnut.\n\nA second walnut paragraph.\n\n${MARA}`), area: "life" }], source: { what: "pasted text", text: "The walnut list." } }));
  saved(t.saveAs({ notes: [{ text: plain("Walnut shelf", `Walnut walnut walnut. ${MARA}`), area: "life" }] }));
  saved(t.saveAs({ notes: [{ text: plain("Store", `A walnut, among ${"many other words in a long note ".repeat(12)}${MARA}`), area: "life" }] }));
  expect((await call("search", { open: a.kept[0] })).text).toBe("The walnut list.");
  const one = await call("search", { question: "walnut", hits: 1, paragraphs: 1 });
  expect([one.hits.length, one.hits[0].paragraphs.length, one.next]).toEqual([1, 1, 1]);
  const rest = await call("search", { question: "walnut", next: 1 });
  expect(rest.hits.length).toBe(2);
  expect((await call("search", { question: "walnut", gapCut: 0.6 })).hits.length).toBe(2);
});

test("[DC24][DC07][DC09] documents passes sent's person and chat, add's updates, and find's hits", async () => {
  await call("documents", { action: "add", parts: [{ file: file("visa.pdf", "visa pack"), document: "yes", card: card("Visa pack"), area: "life" }] });
  expect((await call("documents", { action: "sent", id: "documents/archive/2024/visa-pack", to: "Dr Rossi", chat: "Family chat" })).status).toBe("saved");
  expect(t.read("wiki/documents/archive/2024/visa-pack.md")).toContain("Sent to Dr Rossi on 2026-11-12 at 10:00, through Family chat.");
  await call("documents", { action: "add", parts: [{ file: file("lease.pdf", "home lease"), document: "yes", card: card("Lease"), area: "life" }] });
  const home = t.read("wiki/documents/archive/2024/lease.md").replace("# Lease", "# Lease (home)");
  const car = await call("documents", { action: "add", parts: [{ file: file("car.pdf", "car lease"), document: "yes", card: card("Lease (car)"), area: "life" }], updates: [t.upd("documents/archive/2024/lease", home)] });
  expect(car.status).toBe("saved");
  expect(t.read("wiki/documents/archive/2024/lease.md")).toContain("# Lease (home)");
  expect((await call("documents", { action: "find", question: "lease", hits: 1 })).hits.length).toBe(1);
});

test("[VU30] maintenance end passes the model's refusal, and the run fails with its reason", async () => {
  const m = await call("maintenance", { action: "start" });
  const end = await call("maintenance", { action: "end", run: m.run, modelRefused: "the notes are private" });
  expect([end.status, end.reasons]).toEqual(["failed", ["the model refused the work (the notes are private)"]]);
});

test("[HV19] a harvest's call refused that names nothing it was to save still fails the finish, with its reason", async () => {
  const h = await call("harvest", { action: "start", conversation: "papers chat" });
  const r = await call("documents", { harvest: h.harvest, action: "add", parts: [{ file: file("x.pdf", "a letter"), document: "yes", area: "life" }] });
  expect(r.status ?? r.error?.code).not.toBe("saved");
  const f = await call("harvest", { action: "finish", harvest: h.harvest });
  expect(f.status).toBe("failed");
});

test.each(["\nAppointment on Friday.\n", ""])("[HV19][HV33] a document retry with a corrected source and read clears its failure: %j", async (extra) => {
  const original = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  expect((await call("documents", { action: "add", parts: [original] })).status).toBe("saved");
  const h = await call("harvest", { action: "start" });
  const update = { ...original, card: original.card + extra, read: t.upd("documents/archive/2024/schedule", "").read };
  await expect(call("documents", { action: "add", harvest: h.harvest, parts: [{ ...update, file: join(t.s.root, "missing.pdf") }] })).rejects.toThrow();
  const retry = await call("documents", { action: "add", harvest: h.harvest, parts: [update] });
  expect([retry.status, retry.updated.length]).toEqual(["saved", 1]);
  expect(retry.commit === null).toBe(!extra);
  const finished = await call("harvest", { action: "finish", harvest: h.harvest });
  expect(finished.status, JSON.stringify(finished.reasons)).toBe("saved");
  expect(parseNote(t.read("wiki/documents/archive/2024/schedule.md")).body).toBe(parseNote(update.card).body);
});

test("[HV19][HV33] a document retry that writes no card update cannot publish companion saves or advance the cursor", async () => {
  const original = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  expect((await call("documents", { action: "add", parts: [original] })).status).toBe("saved");
  const h = await call("harvest", { action: "start", conversation: "schedule chat" });
  const update = { ...original, card: original.card + "\nAppointment on Friday.\n" };
  await expect(call("documents", { action: "add", harvest: h.harvest, parts: [{ ...update, file: join(t.s.root, "missing.pdf") }] })).rejects.toThrow();
  const retry = await call("documents", { action: "add", harvest: h.harvest, parts: [update] });
  expect([retry.status, retry.commit, retry.already.length]).toEqual(["saved", null, 1]);
  expect((await call("save", { harvest: h.harvest, notes: [{ text: plain("Agenda"), area: "life" }] })).status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("failed");
  expect(t.has("wiki/life/agenda.md")).toBe(false);
  expect(t.read("wiki/documents/archive/2024/schedule.md")).not.toContain("Appointment on Friday.");
  const next = await call("harvest", { action: "start", conversation: "schedule chat" });
  expect(next.point).toBe(h.point);
  await call("harvest", { action: "finish", harvest: next.harvest });
});

test.each(["Schedule", "Friday schedule"])("[HV19][HV33] a refused existing card update redone with title %s clears the failure", async (title) => {
  const original = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  expect((await call("documents", { action: "add", parts: [original] })).status).toBe("saved");
  const h = await call("harvest", { action: "start" });
  const update = { ...original, card: original.card + "\nAppointment on Friday.\n", read: t.upd("documents/archive/2024/schedule", "").read };
  expect((await call("documents", { action: "add", harvest: h.harvest, parts: [{ ...update, card: update.card.replace("# Schedule", "") }] })).status).toBe("refused");
  expect((await call("documents", { action: "add", harvest: h.harvest, parts: [{ ...update, card: update.card.replace("# Schedule", `# ${title}`) }] })).status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
  expect(t.read("wiki/documents/archive/2024/schedule.md")).toContain("Appointment on Friday.");
  expect(parseNote(t.read("wiki/documents/archive/2024/schedule.md")).title).toBe(title);
});

test.each([[false, false, false, false], [false, false, true, false], [true, false, false, false], [true, true, false, false], [false, false, false, true]])("[HV19][HV33][DC12] replaces is a failed and verified target: repair %s, already %s, source failure %s, no write %s", async (repair, already, sourceFailure, noWrite) => {
  const id = "documents/archive/2024/schedule";
  const original = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  expect((await call("documents", { action: "add", parts: [original] })).status).toBe("saved");
  const revised = { ...original, file: file("revision.pdf", "revised bytes"), card: card("Revised schedule") };
  if (already) expect((await call("documents", { action: "add", parts: [revised] })).status).toBe("saved");
  const h = await call("harvest", { action: "start", conversation: "schedule chat" });
  const bad = repair || noWrite ? { ...original, read: t.upd(id, "").read } : { ...revised, replaces: id };
  if (sourceFailure) await expect(call("documents", { action: "add", harvest: h.harvest, parts: [{ ...bad, file: join(t.s.root, "missing.pdf") }] })).rejects.toThrow();
  else expect((await call("documents", { action: "add", harvest: h.harvest, parts: [{ ...bad, card: bad.card.replace('["papers"]', '[]') }] })).status).toBe("refused");
  expect((await call("documents", { action: "add", harvest: h.harvest, parts: [{ ...revised, ...(repair || noWrite ? { replaces: id } : {}), ...(noWrite ? { document: "no" } : {}) }] })).status).toBe("saved");
  expect((await call("save", { harvest: h.harvest, notes: [{ text: plain("Agenda"), area: "life" }] })).status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe(repair ? "saved" : "failed");
  expect(t.field(`wiki/${id}.md`, "replaced_by")).toEqual(repair ? ["[[documents/archive/2024/revised-schedule]]"] : []);
  expect(t.has("wiki/documents/archive/2024/revised-schedule.md")).toBe(repair);
  expect(t.has("wiki/life/agenda.md")).toBe(repair);
  const next = await call("harvest", { action: "start", conversation: "schedule chat" });
  expect(next.point).toBe(repair ? NOW.toISOString() : h.point);
  await call("harvest", { action: "finish", harvest: next.harvest });
});

test.skipIf(process.getuid?.() === 0)("[X05] save name lookup and search open name an unreadable note without recycling older findings", async () => {
  const text = plain("Router");
  saved(t.saveAs({ notes: [{ text, area: "life" }] }));
  writeFileSync(join(t.vault, "wiki/life/older.md"), plain("Older", "An old broken [[life/missing]] link."));
  await call("check", {});
  const path = join(t.vault, "wiki/life/router.md"), head = t.head();
  permissions(path, 0o000);
  try {
    for (const [tool, args] of [["save", { notes: [{ text, area: "life" }] }], ["search", { open: "life/router" }]] as const) {
      let answer: unknown;
      try { answer = await call(tool, args); } catch (e) { answer = { code: (e as any).code, words: (e as Error).message }; }
      const words = JSON.stringify(answer);
      expect(words).toContain("wiki/life/router.md");
      expect(words).toContain("cannot be read");
      expect(words).not.toContain("FAULT");
      expect(words).not.toContain("EACCES");
      expect(words).not.toContain("life/missing");
    }
    expect(t.head()).toBe(head);
  } finally { permissions(path, 0o644); }
  expect(t.read("wiki/life/router.md")).toBe(text);
});

test("[X05][IG38] source.file must be an absolute path even when a relative file exists", async () => {
  const head = t.head();
  let answer: unknown;
  try { answer = await call("save", { notes: [{ text: plain("Contract"), area: "life" }], source: { what: "contract", file: "package.json" } }); }
  catch (e) { answer = { code: (e as any).code, words: (e as Error).message }; }
  expect(JSON.stringify(answer)).toContain("absolute path");
  expect(t.head()).toBe(head);
  expect(t.has("wiki/life/contract.md")).toBe(false);
});

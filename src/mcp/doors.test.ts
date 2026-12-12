import { permissions } from "../test-permissions.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseNote } from "../notes/note.ts";
import { gitOut } from "../test-scratch.ts";
import { MARA, note, NOW, plain, saved, testVault, type TestVault } from "../save/test-vault.ts";
import { undo } from "../undo/undo.ts";
import { Session } from "./session.ts";
import { TOOLS } from "./tools.ts";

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
  expect(end.around).toEqual([{ commit: t.head(), broken: [{ note: "life/boiler", reasons: [expect.objectContaining({ code: "DROPS", words: expect.stringContaining("12") })] }], files: [expect.objectContaining({ note: stored, words: expect.stringContaining("is not the file Appointment kept") })] }]);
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

test("[HV40] harvest start lists Undo commits with when, note, removed lines and field values", async () => {
  const booking = saved(t.saveAs({ notes: [{ text: plain("Booking", `Plumber on Friday.\n\n${MARA}`), area: "life" }] }));
  const removed = undo(t.vault, booking.commit!).commit;
  saved(t.saveAs({ notes: [{ text: plain("Boat", `Blue boat.\n\n${MARA}`), area: "life" }] }));
  const change = saved(t.saveAs({ notes: [t.upd("life/boat", plain("Boat", `Green boat.\n\n${MARA}`, { summary: "Green hull." }), ["Blue boat."])] }));
  const changed = undo(t.vault, change.commit!).commit;
  const at = gitOut(t.vault, "log", "-1", "--format=%cI", removed).trim();
  const changedAt = gitOut(t.vault, "log", "-1", "--format=%cI", changed).trim();
  const h = await call("harvest", { action: "start", from: "2000-01-01" });
  expect(h.status).toBe("started");
  expect(h.text).toContain(`- Undo ${removed.slice(0, 7)} at ${at}`);
  expect(h.text).toContain("wiki/life/booking.md: Plumber on Friday.");
  expect(h.text).toContain(`- Undo ${changed.slice(0, 7)} at ${changedAt}`);
  expect(h.text).toContain("wiki/life/boat.md: Green boat.");
  expect(h.text).toContain('wiki/life/boat.md: summary: "Green hull."');
  expect(h.text).not.toContain("Blue boat.");
  expect(h.text).not.toContain(`wiki/life/boat.md: ${MARA}`);
});

test("[HV40] harvest start bounds Undo history by time and includes it for an unresolved message point", async () => {
  const a = saved(t.saveAs({ notes: [{ text: plain("Booking", `Plumber on Friday.\n\n${MARA}`), area: "life" }] }));
  const removed = undo(t.vault, a.commit!).commit;
  const at = gitOut(t.vault, "log", "-1", "--format=%cI", removed).trim();
  for (const from of [at, undefined, "the message about the plumber"]) {
    const h = await call("harvest", { action: "start", from });
    expect(h.text).toContain(`- Undo ${removed.slice(0, 7)} at ${at}`);
    expect(h.text).toContain("wiki/life/booking.md: Plumber on Friday.");
  }
  const h = await call("harvest", { action: "start", from: new Date(Date.parse(at) + 1000).toISOString() });
  expect(h.text).not.toContain(removed.slice(0, 7));
  expect(h.text).not.toContain("Plumber on Friday.");
});

test("[HV40] harvest description and start steps tell the model to skip undone facts in any wording", async () => {
  const h = await call("harvest", { action: "start" });
  for (const text of [h.text, TOOLS.find((t) => t.name === "harvest")!.description]) {
    expect(text).toContain("Undo");
    expect(text).toContain("Skip those facts in any wording unless the person said them again after the Undo.");
  }
});

test("[X10][X11][DC12] a removal through save or documents without the person's yes asks, and changes nothing", async () => {
  saved(t.saveAs({ notes: [{ text: plain("Boiler"), area: "life" }] }));
  await call("documents", { action: "add", parts: [{ file: file("p.jpg", "passport"), document: "yes", card: card("Passport"), area: "life" }] });
  const before = t.commits();
  expect((await call("save", { notes: [{ id: "life/boiler", remove: true }] })).status).toBe("ask");
  expect((await call("documents", { action: "remove", id: "documents/archive/2024/passport" })).status).toBe("ask");
  expect([t.commits(), t.has("wiki/life/boiler.md"), t.has("wiki/documents/archive/2024/passport.md")]).toEqual([before, true, true]);
});

test("[IG13][IG14][IG47] save passes a note's changed facts, what the person asked to remove, and that a new note is a different one", async () => {
  t.saveHeld({ notes: [{ text: plain("Plumber", `- Plumber on Monday (said 2026-11-10 by Mara Lind)\n\n${MARA}`), area: "life" }] });
  const f = await call("save", { notes: [{ id: "life/plumber", facts: [{ replaces: "Plumber on Monday", line: "Plumber on Friday", said: "2026-11-12 09:00", by: "Mara Lind" }] }] });
  expect(f.status).toBe("saved");
  expect(t.read("wiki/life/plumber.md")).toContain("- Plumber on Friday (said 2026-11-12 09:00 by Mara Lind)");
  saved(t.saveAs({ notes: [{ text: plain("Meter", `Reading 4471. ${MARA}`), area: "life" }] }));
  const drop = { id: "life/meter", text: plain("Meter", `Reading gone. ${MARA}`), read: t.upd("life/meter", "").read };
  expect((await call("save", { notes: [drop] })).status).toBe("refused");
  expect((await call("save", { notes: [{ ...drop, removes: ["4471"] }] })).status).toBe("saved");
  saved(t.saveAs({ notes: [{ text: person("Sam Miller", "neighbour") }] }));
  const both = [{ text: person("Sam Miller (dentist)", "dentist"), different: ["people/sam-miller"] }, { ...t.upd("people/sam-miller", person("Sam Miller (neighbour)", "neighbour")) }];
  expect((await call("save", { notes: both })).status).toBe("saved");
  expect(t.has("wiki/people/sam-miller-dentist.md")).toBe(true);
});

test("[HV19][HV38][HV40] harvest passes its conversation, start point and model, a save's time, and finish's unsaved list", async () => {
  const h = await call("harvest", { action: "start", conversation: "boiler chat", from: "2026-11-09", model: "a small model" });
  expect([h.point, h.model]).toEqual(["2026-11-09", "a small model"]);
  expect((await call("save", { harvest: h.harvest, notes: [{ text: plain("Boat", `The boat of ${MARA}.`), area: "life" }] })).status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
  // The conversation's next harvest starts where this one ended.
  const next = await call("harvest", { action: "start", conversation: "boiler chat" });
  expect(next.point).toBe(NOW.toISOString());
  const failed = await call("harvest", { action: "finish", harvest: next.harvest, unsaved: ["the boat's colour"] });
  expect(failed.status).toBe("failed");
  // A line the person undid is saved again only when said after the Undo, which the save's time tells.
  const first = saved(t.saveAs({ notes: [{ text: plain("Kite", `The kite of ${MARA} is red.`), area: "life" }] }));
  undo(t.vault, first.commit!);
  const again = await call("harvest", { action: "start", conversation: "kite chat" });
  const kite = { text: plain("Kite", `The kite of ${MARA} is red.`), area: "life" };
  expect((await call("save", { harvest: again.harvest, notes: [kite] })).status).toBe("refused");
  expect((await call("save", { harvest: again.harvest, notes: [kite], said: "2099-01-01 10:00" })).status).toBe("saved");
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
  const car = await call("documents", { action: "add", parts: [{ file: file("car.pdf", "car lease"), document: "yes", card: card("Lease (car)"), area: "life", different: ["documents/archive/2024/lease"] }], updates: [t.upd("documents/archive/2024/lease", home)] });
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

test("[HV40] documents in a harvest leave undone cards out until the person says them again", async () => {
  const part = { file: file("booking.pdf", "booking bytes"), document: "yes", card: card("Booking letter") + "\nAppointment on 2026-11-20 at 10:00.\n", area: "life" };
  const first = await call("harvest", { action: "start", conversation: "booking chat", from: "2026-11-01" });
  const added = await call("documents", { action: "add", harvest: first.harvest, parts: [part] });
  expect(added.status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: first.harvest })).status).toBe("saved");
  undo(t.vault, added.commit);
  const second = await call("harvest", { action: "start", conversation: "booking chat", from: "2026-11-01" });
  const blocked = await call("documents", { action: "add", harvest: second.harvest, parts: [part] });
  expect(blocked.leftOut?.map((r: { code: string }) => r.code)).toEqual(["HARVEST_UNDONE"]);
  expect((await call("harvest", { action: "finish", harvest: second.harvest })).status).toBe("saved");
  expect(t.has("wiki/documents/archive/2024/booking-letter.md")).toBe(false);
  const third = await call("harvest", { action: "start", conversation: "booking chat" });
  const repeated = await call("documents", { action: "add", harvest: third.harvest, parts: [part], said: "2099-01-01 10:00" });
  expect(repeated.status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: third.harvest })).status).toBe("saved");
  expect(t.read("wiki/documents/archive/2024/booking-letter.md")).toContain("Appointment on 2026-11-20 at 10:00.");
}, 20_000);

test("[HV40] harvest filters renamed card updates and companion note facts while keeping fresh documents", async () => {
  const original = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  expect((await call("documents", { action: "add", parts: [original] })).status).toBe("saved");
  saved(t.saveAs({ notes: [{ text: plain("Agenda"), area: "life" }] }));
  const changedCard = original.card + "\nAppointment at 10:00.\n";
  const changedNote = plain("Agenda") + "\nBring the booking letter.\n";
  const change = await call("documents", { action: "add", parts: [{ ...original, card: changedCard, read: t.upd("documents/archive/2024/schedule", "").read }], updates: [t.upd("life/agenda", changedNote)] });
  expect(change.status).toBe("saved");
  undo(t.vault, change.commit);
  const h = await call("harvest", { action: "start" });
  const result = await call("documents", { action: "add", harvest: h.harvest, parts: [
    { ...original, card: changedCard.replace("# Schedule", "# Revised schedule"), read: t.upd("documents/archive/2024/schedule", "").read },
    { file: file("receipt.pdf", "receipt bytes"), document: "yes", card: card("Receipt"), area: "life" },
  ], updates: [t.upd("life/agenda", changedNote)] });
  expect(result.status).toBe("saved");
  expect(result.leftOut.map((r: { code: string }) => r.code)).toEqual(["HARVEST_UNDONE", "HARVEST_UNDONE"]);
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
  expect(t.read("wiki/documents/archive/2024/schedule.md")).not.toContain("Appointment");
  expect(t.read("wiki/life/agenda.md")).not.toContain("Bring the booking letter");
  expect(t.has("wiki/documents/archive/2024/receipt.md")).toBe(true);
});

test.each(['"County office"', 'County office', "'County office'", '>-\n  County office', '[" County office " ]', '>\n  County office'])("[HV40] no harvest result restores an undone issuer %s unless said again", async (issuer) => {
  const original = { file: file("booking.pdf", "booking bytes"), document: "yes", card: card("Booking letter").replace("City of Lindau", "City office"), area: "life" };
  expect((await call("documents", { action: "add", parts: [original] })).status).toBe("saved");
  const id = "documents/archive/2024/booking-letter";
  const changed = original.card.replace('"City office"', issuer);
  const update = await call("documents", { action: "add", parts: [{ ...original, card: original.card.replace('"City office"', '"County office"'), read: t.upd(id, "").read }] });
  expect(update.status).toBe("saved");
  undo(t.vault, update.commit, NOW);
  for (const said of [undefined, "2099-01-01 10:00"]) {
    const h = await call("harvest", { action: "start", conversation: "booking chat", from: "2026-11-01" });
    const result = await call("documents", { action: "add", harvest: h.harvest, parts: [{ ...original, card: changed, read: t.upd(id, "").read }], ...(said ? { said } : {}) });
    expect(result.leftOut.map((r: { code: string }) => r.code)).toEqual(said ? [] : ["HARVEST_UNDONE"]);
    expect(result.status).toBe(said ? "saved" : "refused");
    expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
    expect(t.field(`wiki/${id}.md`, "issuer").map((v) => v.trim())).toEqual([said ? "County office" : "City office"]);
  }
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

test.each([["source", false], ["source", true], ["card", true]] as const)("[HV19][HV33] a document retry that writes no card update cannot publish companion saves or advance the cursor: %s, unclear %s", async (failure, unclear) => {
  const original = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  expect((await call("documents", { action: "add", parts: [original] })).status).toBe("saved");
  t.saveHeld({ notes: [{ text: plain("Plumber", `- Plumber: Thursday (said 2026-11-12 15:00 by Mara Lind)\n\n${MARA}`), area: "life" }] });
  const h = await call("harvest", { action: "start", conversation: "schedule chat" });
  const update = { ...original, card: original.card + "\nAppointment on Friday.\n" };
  if (failure === "source") await expect(call("documents", { action: "add", harvest: h.harvest, parts: [{ ...update, file: join(t.s.root, "missing.pdf") }] })).rejects.toThrow();
  else expect((await call("documents", { action: "add", harvest: h.harvest, parts: [{ ...update, card: update.card.replace("# Schedule", ""), read: t.upd("documents/archive/2024/schedule", "").read }] })).status).toBe("refused");
  const updates = unclear ? [{ id: "life/plumber", facts: [{ replaces: "Plumber: Thursday", line: "Plumber: Friday", said: "2026-11-12", by: "Mara Lind" }] }] : [];
  const retry = await call("documents", { action: "add", harvest: h.harvest, parts: [update], updates });
  if (unclear) expect([retry.status, retry.unclear.length]).toEqual(["unclear", 1]);
  else expect([retry.status, retry.commit, retry.already.length]).toEqual(["saved", null, 1]);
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

test.each(["save", "documents"])("[HV19][HV33] %s credits only companion notes with applied facts, by note ID", async (tool) => {
  t.saveHeld({ notes: [{ text: plain("Plumber", `- Plumber: Thursday (said 2026-11-12 15:00 by Mara Lind)\n\n${MARA}`), area: "life" }, { text: plain("Agenda"), area: "life" }] });
  const update = { id: "life/plumber", facts: [{ replaces: "Plumber: Thursday", line: "Plumber: Friday", said: "2026-11-12", by: "Mara Lind" }] };
  for (const repair of [false, true]) {
    const h = await call("harvest", { action: "start", conversation: "plumber chat" });
    expect((await call("save", { harvest: h.harvest, notes: [{ ...update, facts: [{ ...update.facts[0], said: "invalid" }] }] })).status).toBe("refused");
    const notes = [update, t.upd("life/agenda", plain("Agenda") + "\nBring a letter.\n")];
    const retry = await call(tool, tool === "save" ? { harvest: h.harvest, notes } : { action: "add", harvest: h.harvest, parts: [], updates: notes });
    expect(retry.status).toBe("saved");
    expect(retry.unclear).toHaveLength(1);
    if (repair) {
      const corrected = { ...update, facts: [{ ...update.facts[0], line: "Plumber: Saturday", said: "2026-11-13" }] };
      expect((await call(tool, tool === "save" ? { harvest: h.harvest, notes: [corrected] } : { action: "add", harvest: h.harvest, parts: [], updates: [corrected] })).status).toBe("saved");
    }
    expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe(repair ? "saved" : "failed");
    expect(t.read("wiki/life/plumber.md").includes("Plumber: Saturday")).toBe(repair);
    expect(t.read("wiki/life/agenda.md").includes("Bring a letter.")).toBe(repair);
  }
});




for (const tool of ["save", "documents"]) test.each([false, true])("[HV40] held-only facts cannot lend their time to a " + tool + " field restoration, table %s", async (table) => {
  const id = "documents/archive/2024/agenda";
  const pending = table ? "| Issuer | pending |" : "Issuer: pending";
  const city = table ? "| Issuer | city |" : "Issuer: city";
  const confirmed = table ? "| Issuer | confirmed by phone |" : "Issuer confirmed by phone";
  const body = table
    ? "\n| Field | Value |\n| --- | --- |\n| Issuer | pending (said 2026-11-01 by Mara Lind) |\n| Issuer | city (said 2026-11-11 by Mara Lind) |\n"
    : "\n- Issuer: pending (said 2026-11-01 by Mara Lind)\n- Issuer: city (said 2026-11-11 by Mara Lind)\n";
  const text = card("Agenda").replace("City of Lindau", "City office") + body;
  // The card's stamped lines are the vault's own, from earlier changed facts: the model never writes that mark (SZ37).
  const unstamped = (x: string) => x.replace(/ \(said [^()]* by [^()]*\)/g, "");
  expect((await call("documents", { action: "add", parts: [{ file: file("agenda.pdf", "agenda bytes"), document: "yes", card: unstamped(text), area: "life" }] })).status).toBe("saved");
  const kept = t.read(`wiki/${id}.md`);
  expect(kept).toContain(unstamped(body));
  writeFileSync(join(t.vault, `wiki/${id}.md`), kept.replace(unstamped(body), body));
  gitOut(t.vault, "commit", "-q", "-am", "Earlier changed facts");
  const changed = saved(t.saveAs({ notes: [t.upd(id, text.replace('"City office"', '"County office"'))] }));
  const previousDate = process.env.GIT_COMMITTER_DATE;
  try {
    process.env.GIT_COMMITTER_DATE = "2026-11-10T10:00:00Z";
    undo(t.vault, changed.commit!, NOW);
  } finally {
    if (previousDate === undefined) delete process.env.GIT_COMMITTER_DATE;
    else process.env.GIT_COMMITTER_DATE = previousDate;
  }
  for (const [again, held] of [[false, false], [false, true], [true, true]]) {
    const before = t.read(`wiki/${id}.md`);
    const h = await call("harvest", { action: "start", from: "2026-11-01" });
    const facts = [{ replaces: pending, line: confirmed, field: "issuer", value: "County office", said: again ? "2026-11-12" : "2026-11-09", by: "Mara Lind" }];
    if (held) facts.push({ replaces: city, line: city, field: "issuer", value: "City office", said: "2026-11-11", by: "Mara Lind" });
    const notes = [{ id, facts }];
    const args = { harvest: h.harvest, said: again ? "2026-11-09" : "2099-01-01" };
    const result = await call(tool, tool === "save" ? { ...args, notes } : { ...args, action: "add", parts: [], updates: notes });
    expect(result.leftOut.map((r: { code: string }) => r.code)).toEqual(again ? [] : ["HARVEST_UNDONE"]);
    expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
    expect(t.field(`wiki/${id}.md`, "issuer")).toEqual([again ? "County office" : "City office"]);
    if (!again) expect(t.read(`wiki/${id}.md`)).toBe(before);
    else expect(t.read(`wiki/${id}.md`)).toContain("confirmed by phone");
  }
});

test("[HV40] no generated replacement field restores Undo content unless said again", async () => {
  const id = "documents/archive/2024/schedule";
  const original = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  const revision = { ...original, file: file("revision.pdf", "revised bytes"), card: card("Revised schedule") };
  expect((await call("documents", { action: "add", parts: [original, revision] })).status).toBe("saved");
  const changed = await call("documents", { action: "add", parts: [{ ...revision, replaces: id }] });
  expect(changed.status).toBe("saved");
  undo(t.vault, changed.commit, NOW);
  for (const again of [false, true]) {
    const h = await call("harvest", { action: "start", from: "2026-11-01" });
    const result = await call("documents", { action: "add", harvest: h.harvest, parts: [{ ...revision, replaces: id }], ...(again ? { said: "2099-01-01 10:00" } : {}) });
    expect(result.leftOut.map((r: { code: string }) => r.code)).toEqual(again ? [] : ["HARVEST_UNDONE"]);
    expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
    expect(t.field(`wiki/${id}.md`, "replaced_by")).toEqual(again ? ["[[documents/archive/2024/revised-schedule]]"] : []);
  }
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

test("[HV40] a generated sending line is absent from the harvest result unless said again", async () => {
  const part = { file: file("letter.pdf", "letter bytes"), document: "yes", card: card("Letter"), area: "life" };
  const added = await call("documents", { action: "add", parts: [part] });
  expect(added.status).toBe("saved");
  const sending = { action: "sent", id: added.kept[0].card, to: "Dr Rossi", chat: "Family chat" };
  const first = await call("documents", sending);
  expect(first.status).toBe("saved");
  undo(t.vault, first.commit, NOW);
  for (const again of [false, true]) {
    const h = await call("harvest", { action: "start" });
    const result = await call("documents", { ...sending, harvest: h.harvest, ...(again ? { said: "2099-01-01 10:00" } : {}) });
    expect(result.leftOut?.map((r: { code: string }) => r.code)).toEqual(again ? [] : ["HARVEST_UNDONE"]);
    expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
    expect(t.read(`wiki/${sending.id}.md`).includes("Sent to Dr Rossi")).toBe(again);
  }
});

test.each([false, true])("[HV19][HV33][HV40] omitted replacement targets resolve earlier failures, unrelated failure %s", async (unrelated) => {
  const id = "documents/archive/2024/schedule", revisionId = "documents/archive/2024/revision";
  const schedule = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  const revision = { ...schedule, file: file("revision.pdf", "revision bytes"), card: card("Revision") };
  expect((await call("documents", { action: "add", parts: [schedule, revision] })).status).toBe("saved");
  const changed = await call("documents", { action: "add", parts: [{ ...revision, replaces: id }] });
  expect(changed.status).toBe("saved");
  undo(t.vault, changed.commit);
  const before = [t.read(`wiki/${id}.md`), t.read(`wiki/${revisionId}.md`)];
  const h = await call("harvest", { action: "start", conversation: "retry chat" });
  if (unrelated) expect((await call("save", { harvest: h.harvest, notes: [{ text: plain("Unrelated") }] })).status).toBe("refused");
  const receipt = { ...schedule, file: file("receipt.pdf", "receipt bytes"), card: card("Receipt") };
  const retry = { ...revision, replaces: id, read: t.upd(revisionId, "").read, card: revision.card + "\nUse the side entrance.\n" };
  const failed = await call("documents", { action: "add", harvest: h.harvest, parts: [retry, { ...receipt, evergreen: true, area: undefined }] });
  expect(failed.status).toBe("refused");
  expect(failed.leftOut).toEqual([]);
  const result = await call("documents", { action: "add", harvest: h.harvest, parts: [retry, receipt] });
  expect(result.status).toBe("saved");
  expect(result.leftOut.map((r: { note: string }) => r.note).sort()).toEqual([id, revisionId].sort());
  const done = await call("harvest", { action: "finish", harvest: h.harvest });
  expect(done.status).toBe(unrelated ? "failed" : "saved");
  if (unrelated) expect(done.reasons).toEqual(["a save failed and was not redone: Unrelated"]);
  expect([t.read(`wiki/${id}.md`), t.read(`wiki/${revisionId}.md`)]).toEqual(before);
  expect(t.has("wiki/documents/archive/2024/receipt.md")).toBe(!unrelated);
  const next = await call("harvest", { action: "start", conversation: "retry chat" });
  expect(next.point).toBe(unrelated ? h.point : NOW.toISOString());
  await call("harvest", { action: "finish", harvest: next.harvest });
});

test.each(["save", "sent"])("[HV19][HV33][HV40] an entirely omitted retry resolves its earlier failure through %s", async (route) => {
  const part = { file: file("letter.pdf", "letter bytes"), document: "yes", card: card("Letter"), area: "life" };
  expect((await call("documents", { action: "add", parts: [part] })).status).toBe("saved");
  const id = "documents/archive/2024/letter";
  const sending = { action: "sent", id, to: "Dr Rossi", chat: "Family chat" };
  const changed = route === "save"
    ? await call("save", { notes: [t.upd(id, t.read(`wiki/${id}.md`) + "\nUse the side entrance.\n")] })
    : await call("documents", sending);
  expect(changed.status).toBe("saved");
  undo(t.vault, changed.commit);
  const before = t.read(`wiki/${id}.md`);
  const h = await call("harvest", { action: "start" });
  expect((await call("save", { harvest: h.harvest, notes: [{ ...t.upd(id, before + "\nUse the side entrance.\n"), read: "stale" }] })).status).toBe("refused");
  const result = route === "save"
    ? await call("save", { harvest: h.harvest, notes: [t.upd(id, before + "\nUse the side entrance.\n")] })
    : await call("documents", { ...sending, harvest: h.harvest });
  expect(result.leftOut.map((r: { note: string }) => r.note)).toEqual([id]);
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
  expect(t.read(`wiki/${id}.md`)).toBe(before);
});

test.each(["card", "replacement", "new card", "stale read", "unplanned new card"])("[HV19][HV33][HV40] every grouped omission is left out, even with another failure: %s", async (blocked) => {
  const id = "documents/archive/2024/schedule", revisionId = "documents/archive/2024/revision";
  const newCard = blocked.includes("new card");
  const schedule = { file: file("schedule.pdf", "schedule bytes"), document: "yes", card: card("Schedule"), area: "life" };
  const revision = { ...schedule, file: file("revision.pdf", "revision bytes"), card: card("Revision") };
  expect((await call("documents", { action: "add", parts: [schedule, revision] })).status).toBe("saved");
  const changed = blocked === "card"
    ? await call("documents", { action: "add", parts: [{ ...revision, card: revision.card + "\nUse the side entrance.\n", read: t.upd(revisionId, "").read }] })
    : await call("documents", { action: "add", parts: [{ ...revision, replaces: id }] });
  expect(changed.status).toBe("saved");
  undo(t.vault, changed.commit);
  if (newCard) expect((await call("documents", { action: "remove", id: revisionId, yes: true })).status).toBe("saved");
  const before = t.read(`wiki/${id}.md`), revisionBefore = newCard ? null : t.read(`wiki/${revisionId}.md`);
  const receipt = { ...schedule, file: file("receipt.pdf", "receipt bytes"), card: card("Receipt") };
  const h = await call("harvest", { action: "start", conversation: "omissions chat" });
  const a = await call("documents", { action: "add", harvest: h.harvest, parts: [
    { ...revision, replaces: id, ...(newCard ? {} : { read: blocked === "stale read" ? "stale" : t.upd(revisionId, "").read }), card: blocked === "unplanned new card" ? revision.card.replace('type: "document"', 'type: "invalid"') : revision.card + (blocked === "card" ? "\nUse the side entrance.\n" : "") },
    { ...receipt, card: receipt.card.replace('["papers"]', '[]') },
  ] });
  expect(a.status).toBe("refused");
  expect(a.leftOut.map((r: { note: string }) => r.note).sort()).toEqual([blocked === "unplanned new card" ? "Revision" : revisionId, id].sort());
  expect((await call("documents", { action: "add", harvest: h.harvest, parts: [receipt] })).status).toBe("saved");
  expect((await call("harvest", { action: "finish", harvest: h.harvest })).status).toBe("saved");
  expect(t.read(`wiki/${id}.md`)).toBe(before);
  if (revisionBefore === null) expect(t.has(`wiki/${revisionId}.md`)).toBe(false);
  else expect(t.read(`wiki/${revisionId}.md`)).toBe(revisionBefore);
  expect(t.has("wiki/documents/archive/2024/receipt.md")).toBe(true);
  const next = await call("harvest", { action: "start", conversation: "omissions chat" });
  expect(next.point).toBe(NOW.toISOString());
  await call("harvest", { action: "finish", harvest: next.harvest });
}, 20_000);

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

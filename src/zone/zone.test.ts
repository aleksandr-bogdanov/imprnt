import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { ChangedSince } from "../errors.ts";
import { start } from "../harvest/start.ts";
import { harvestSave } from "../harvest/calls.ts";
import { finish } from "../harvest/finish.ts";
import { fingerprintOf } from "../notes/note.ts";
import { background } from "../test-process.ts";
import { move } from "./move.ts";
import { search } from "../search/search.ts";
import { changeSetting } from "../settings/change.ts";
import { MARA, note, NOW, otherVault, plain, refused, saved, testVault, withZone, ZONE_RULES_TEXT, type TestVault } from "../save/test-vault.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { undo, undoAll } from "../undo/undo.ts";
import { PAIR_TRAILER } from "./write.ts";

let t: TestVault;
let zone: string;
beforeEach(() => { t = testVault(); });
afterEach(() => t.s.done());

const Z = "wiki/household";
const zread = (p: string) => readFileSync(join(t.vault, Z, p), "utf8");
const zhas = (p: string) => existsSync(join(t.vault, Z, p));
const zcommits = () => Number(gitOut(join(t.vault, Z), "rev-list", "--count", "HEAD").trim());
const codes = (a: ReturnType<TestVault["saveAs"]>) => refused(a).reasons.map((r) => r.code);

/** A household note in the zone that links the zone's insurer. */
const insurance = (body = "Insured by [[household/orgs/allsure]].") => plain("Car insurance", body);
const insurer = note({ type: "org", summary: "The household's insurer.", tags: ["insurance"], kind: "insurer" }, "Allsure", "Insures [[household/life/car-insurance]].");

/** The zone with a car insurance note and its insurer, saved by Mara. */
function sharedPair() {
  zone = withZone(t);
  return saved(t.saveAs({ notes: [{ text: insurance(), area: "life", where: "shared" }, { text: insurer }] }));
}

test("[SZ08][SZ26][RL22] a new note that does not say shared or own is refused with the zone's rule text as the file holds it; code settles the rest", () => {
  zone = withZone(t);
  const before = [t.commits(), zcommits()];
  // Code never guesses from what the note says: a household matter without where is still the model's call.
  const r = refused(t.saveAs({ notes: [{ text: plain("Rent", `The rent of ${MARA} is 950 EUR.`), area: "finances" }] }));
  expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["NO_WHERE", "SZ08"]]);
  expect(r.zoneRules).toBe(ZONE_RULES_TEXT);
  // The zone's rules reach the model only with this refusal: never copied into the Vault Rules, which a chat reads at its start (RL22).
  expect(readFileSync(join(t.vault, ".imprnt", "rules.md"), "utf8")).not.toContain("You decide where one note");
  expect([t.commits(), zcommits()]).toEqual(before);
  // The model's answer decides: shared goes to the zone, own to the writer's own notes.
  const a = saved(t.saveAs({ notes: [{ text: insurance(), area: "life", where: "shared" }, { text: insurer }, { text: plain("Work laptop"), area: "work", where: "own" }] }));
  // A new company a shared note links is put in the zone by code, with no where.
  expect(a.notes.map((n) => n.path)).toEqual([`${Z}/life/car-insurance.md`, `${Z}/orgs/allsure.md`, "wiki/work/work-laptop.md"]);
  expect(zread("orgs/allsure.md")).toBe(insurer);
  // A note that exists is updated where it is, with no where.
  const u = saved(t.saveAs({ notes: [t.upd("household/life/car-insurance", insurance("Insured by [[household/orgs/allsure]] until 2027."))] }));
  expect(u.notes.map((n) => n.path)).toEqual([`${Z}/life/car-insurance.md`]);
  // A wrong call costs one Undo (SZ26).
  const wrong = saved(t.saveAs({ notes: [{ text: plain("Bike", "Like [[household/orgs/allsure]]."), area: "life", where: "shared" }] }));
  expect(zhas("life/bike.md")).toBe(true);
  undo(t.vault, wrong.commit!);
  expect([zhas("life/bike.md"), zhas("orgs/allsure.md"), t.has("wiki/work/work-laptop.md")]).toEqual([false, true, true]);
});

test("[SZ21] with no zone's rules in the shared folder, Core writes nothing there and saves as it always did", () => {
  zone = withZone(t, null);
  expect(codes(t.saveAs({ notes: [{ text: insurance(), area: "life", where: "shared" }, { text: insurer }] }))).toContain("SHARED_FOLDER");
  expect(zhas("life/car-insurance.md")).toBe(false);
  // No where is asked: the note is the writer's own.
  expect(saved(t.saveAs({ notes: [{ text: plain("Boiler"), area: "life" }] })).notes[0]!.path).toBe("wiki/life/boiler.md");
});

test("[SZ10] a shared save that links a private note is refused whole: nothing is written in either repository", () => {
  zone = withZone(t);
  const before = [t.commits(), zcommits()];
  const r = refused(t.saveAs({ notes: [{ text: plain("Car insurance", `Insured by [[household/orgs/allsure]], paid by ${MARA}.`), area: "life", where: "shared" }, { text: insurer }, { text: plain("Work laptop"), area: "work", where: "own" }] }));
  expect(r.reasons.map((x) => x.code)).toEqual(["SHARED_LINKS_PRIVATE"]);
  expect([t.commits(), zcommits()]).toEqual(before);
  expect([zhas("life/car-insurance.md"), t.has("wiki/work/work-laptop.md")]).toEqual([false, false]);
});

test("[SZ13][SZ17] a shared note names a private note in plain words; the private note gets the link in the same save, one commit in each repository, both marked the same", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  const before = [t.commits(), zcommits()];
  const a = saved(t.saveAs({ notes: [{ text: plain("Dentist plan", "Covered by [[household/life/car-insurance]]; see my teeth note."), area: "life", where: "shared", names: ["health/teeth"] }] }));
  expect([t.commits(), zcommits()]).toEqual([before[0]! + 1, before[1]! + 1]);
  expect(t.read("wiki/health/teeth.md")).toContain("Named in [[household/life/dentist-plan]].");
  expect(zread("life/dentist-plan.md")).not.toContain("health/teeth");
  const mark = (dir: string) => gitOut(dir, "log", "-1", "--format=%B").match(new RegExp(`^${PAIR_TRAILER}: (\\w+)/2$`, "m"))?.[1];
  expect(mark(t.vault)).toBeTruthy();
  expect(mark(join(t.vault, Z))).toBe(mark(t.vault));
  expect(a.zoneCommit).toBe(gitOut(join(t.vault, Z), "rev-parse", "HEAD").trim());
  // Naming a shared note, or a note that is not there, is refused.
  expect(codes(t.saveAs({ notes: [{ text: plain("Gym plan", "Paid like [[household/life/car-insurance]]."), area: "life", where: "shared", names: ["household/orgs/allsure"] }] }))).toEqual(["BAD_NAMES"]);
});

test("[SZ17] Undo of either commit reverts both or neither; when someone changed the shared note since, it is refused and names who", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  const a = saved(t.saveAs({ notes: [{ text: plain("Dentist plan", "Covered by [[household/life/car-insurance]]."), area: "life", where: "shared", names: ["health/teeth"] }] }));
  // Undo by the zone's commit reverts the vault's too.
  const r = undo(t.vault, a.zoneCommit!);
  expect(r.zone).toBeTruthy();
  expect([zhas("life/dentist-plan.md"), t.read("wiki/health/teeth.md").includes("dentist-plan")]).toEqual([false, false]);
  // Again, and Sam changes the shared note after: Undo is refused, names Sam and the note, and nothing is undone.
  const b = saved(t.saveAs({ notes: [{ text: plain("Dentist plan", "Covered by [[household/life/car-insurance]]."), area: "life", where: "shared", names: ["health/teeth"] }] }));
  writeFileSync(join(zone, "life/dentist-plan.md"), zread("life/dentist-plan.md") + "\nSam booked it.\n");
  gitOut(zone, "-c", "user.name=Sam Okafor", "-c", "user.email=sam@example.invalid", "commit", "-q", "-am", "Sam's change");
  const heads = [t.head(), gitOut(zone, "rev-parse", "HEAD")];
  const e = refusal(() => undoAll(t.vault, [b.commit!])) as ChangedSince;
  expect([e.code, e.person, e.note]).toEqual(["UNDO_CHANGED", "Sam Okafor", "Dentist plan"]);
  expect([t.head(), gitOut(zone, "rev-parse", "HEAD")]).toEqual(heads);
  expect(t.read("wiki/health/teeth.md")).toContain("dentist-plan");
});

test("[SZ37] a fact one member tells about another records who said it and when, next to the fact", () => {
  sharedPair();
  const told = "- Dose of Sam's medicine: 75 mg";
  const a = saved(t.saveAs({ notes: [{ text: plain("Sam's medicine", `Paid via [[household/life/car-insurance]].\n\n${told}\n`), area: "health", where: "shared", told: [told] }] }));
  const path = a.notes[0]!.path.slice(Z.length + 1);
  expect(zread(path)).toContain(`${told} (said 2026-11-12 10:00 by Mara Lind)`);
  // A changed fact marked told gets the same stamp, from the vault's person and the clock.
  const later = { notes: [{ id: a.notes[0]!.id, facts: [{ replaces: told.slice(2), line: "- Dose of Sam's medicine: 100 mg", said: "", by: "", told: true }] }], now: new Date(2026, 10, 13, 9, 5) };
  saved(t.saveAs(later as Parameters<TestVault["saveAs"]>[0]));
  expect(zread(path)).toContain("Dose of Sam's medicine: 100 mg (said 2026-11-13 09:05 by Mara Lind)");
  expect(codes(t.saveAs({ notes: [{ text: plain("Sam's job", "At [[household/orgs/allsure]]."), area: "work", where: "shared", told: ["a line it lacks"] }] }))).toEqual(["BAD_TOLD"]);
});

test("[SZ37][IG45] a shared note's line keeps a stamp only where the note held it on that line: one the model typed, told or not, or a stamped line reworded, is refused, and a kept stamp is never stamped again", () => {
  sharedPair();
  const before = [t.commits(), zcommits()];
  // The model copies the stamp's form from a neighbouring line: who said it and when would be its guess.
  const typed = "- Sam's dose: 75 mg (said 2025-01-01 09:00 by Sam Okafor)";
  const r = refused(t.saveAs({ notes: [{ text: plain("Sam's dose", `Paid via [[household/life/car-insurance]].\n\n${typed}\n`), area: "health", where: "shared", told: [typed] }] }));
  const words = (line: string) => `The line ${JSON.stringify(line)} carries who said it and when, which no note held on that line: the vault writes that mark, never the model. Give the line without it, or keep the line the note held word for word.`;
  expect(r.reasons.map((x) => [x.code, x.rule, x.words])).toEqual([["BAD_STAMP", "SZ37", words(typed)]]);
  // Not named as told, the typed stamp is refused all the same.
  const quiet = refused(t.saveAs({ notes: [{ text: plain("Sam's dose", `Paid via [[household/life/car-insurance]].\n\n${typed}\n`), area: "health", where: "shared" }] }));
  expect(quiet.reasons.map((x) => [x.code, x.rule, x.words])).toEqual([["BAD_STAMP", "SZ37", words(typed)]]);
  expect([t.commits(), zcommits(), zhas("health/sam-s-dose.md")]).toEqual([...before, false]);
  // The same fact told without the mark: the vault's person and clock.
  const told = "- Sam's dose: 75 mg";
  const a = saved(t.saveAs({ notes: [{ text: plain("Sam's dose", `Paid via [[household/life/car-insurance]].\n\n${told}\n`), area: "health", where: "shared", told: [told] }] }));
  const path = a.notes[0]!.path.slice(Z.length + 1);
  const stamped = `${told} (said 2026-11-12 10:00 by Mara Lind)`;
  expect(zread(path)).toContain(`\n${stamped}\n`);
  // An update that keeps the stamped line and names it told again: kept as the note held it, one stamp.
  const kept = zread(path).replace(stamped, `${stamped}\n- Next check in spring`);
  saved(t.saveAs({ notes: [{ ...t.upd(`household/${path.replace(/\.md$/, "")}`, kept), told: [told] }], now: new Date(2026, 10, 13, 9, 5) } as Parameters<TestVault["saveAs"]>[0]));
  expect(zread(path)).toBe(kept);
  // The stamped line reworded keeps no stamp: refused, so the model sees it and keeps the line word for word.
  const reworded = zread(path).replace(stamped, "- Sam's dose: 75 mg a day (said 2026-11-12 10:00 by Mara Lind)");
  const w = refused(t.saveAs({ notes: [{ ...t.upd(`household/${path.replace(/\.md$/, "")}`, reworded), told: ["- Sam's dose: 75 mg a day"] }] }));
  expect(w.reasons.map((x) => x.code)).toEqual(["BAD_STAMP"]);
  // A whole new text that keeps the held line and adds a typed stamp on a line it does not name as told: refused.
  const added = refused(t.saveAs({ notes: [t.upd(`household/${path.replace(/\.md$/, "")}`, `${kept}- Next visit booked (said 2026-11-14 by Dr Rossi)\n`)] }));
  expect(added.reasons.map((x) => [x.code, x.words])).toEqual([["BAD_STAMP", words("- Next visit booked (said 2026-11-14 by Dr Rossi)")]]);
  expect(zread(path)).toBe(kept);
});

test("[SZ37][IG45] a typed stamp is refused in every shape the vault reads as its mark, and a CRLF note's stamped line kept in LF is the same line", () => {
  sharedPair();
  const T = " (said 2099-01-01 09:00 by Sam Okafor)";
  const head = "Paid via [[household/life/car-insurance]].\n\n";
  const typed = (body: string) => refused(t.saveAs({ notes: [{ text: plain("Sam's dose", head + body), area: "health", where: "shared" }] })).reasons.map((x) => x.code);
  // On a CRLF line; before a replaced-by mark the model typed, on a line and in a row's last cell; inside a struck line.
  expect(typed(`- Sam's dose: 75 mg${T}\n`.replace(/\n/g, "\r\n"))).toEqual(["BAD_STAMP"]);
  expect(typed(`- Sam's dose: 75 mg${T} (replaced by [[#^abc]])\n`)).toEqual(["BAD_STAMP"]);
  expect(typed(`| Drug | Dose |\n| --- | --- |\n| Ibu | 75 mg${T} (replaced by [[#^abc]]) |\n`)).toEqual(["BAD_STAMP"]);
  expect(typed(`- ~~Sam is pregnant.${T}~~\n`)).toEqual(["BAD_STAMP"]);
  expect(typed(`| Drug | Dose |\n| --- | --- |\n| Ibu | ~~75 mg${T}~~ |\n`)).toEqual(["BAD_STAMP"]);
  // A stamp whose opening only shows once the strike marks or replaced-by marks inside it are taken off, as every reader takes them off.
  expect(typed("- Sam's dose: 75 mg (sa~~id 2099-01-01 09:00 by Sam Okafor)\n")).toEqual(["BAD_STAMP"]);
  expect(typed("- Sam's dose: 75 mg (sai (replaced by [[household/life/car-insurance]])d 2099-01-01 09:00 by Sam Okafor)\n")).toEqual(["BAD_STAMP"]);
  expect(typed("| Drug | Dose |\n| --- | --- |\n| Ibu | 75 mg (sa (replaced by (replaced by [[x]]) [[y]])id 2099-01-01 09:00 by Sam Okafor) |\n")).toEqual(["BAD_STAMP"]);
  expect(zhas("health/sam-s-dose.md")).toBe(false);
  // A member's note written by hand with CRLF holds a stamped line; the model's update keeps it in LF, or in CRLF.
  const stamped = "- Sam Okafor is pregnant. (said 2026-11-01 08:00 by Lee Brandt)";
  writeFileSync(join(zone, "life/sam-s-news.md"), plain("Sam's news", `See [[household/life/car-insurance]].\n\n${stamped}\n`).replace(/\n/g, "\r\n"));
  gitOut(zone, "add", "-A");
  gitOut(zone, "commit", "-qm", "by hand");
  const lf = `${zread("life/sam-s-news.md").replace(/\r\n/g, "\n")}- Next check in spring\n`;
  saved(t.saveAs({ notes: [t.upd("household/life/sam-s-news", lf)] }));
  expect(zread("life/sam-s-news.md")).toBe(lf);
  const crlf = `${lf.replace(/\n/g, "\r\n")}- Then in summer\r\n`;
  saved(t.saveAs({ notes: [t.upd("household/life/sam-s-news", crlf)] }));
  expect(zread("life/sam-s-news.md")).toBe(crlf);
});

test("[SZ37] an own note's text carries no stamp the note did not hold either, so a whole move never takes a typed one into the zone", () => {
  sharedPair();
  const typed = "- Sam Okafor is pregnant. (said 2025-01-01 09:00 by Sam Okafor)";
  const own = (body: string) => ({ text: plain("Sam's news", `See [[household/life/car-insurance]].\n\n${body}\n`), area: "life", where: "own" as const });
  expect(refused(t.saveAs({ notes: [{ ...own(typed), told: [typed] }] })).reasons.map((x) => [x.code, x.rule])).toEqual([["BAD_STAMP", "SZ37"]]);
  expect(refused(t.saveAs({ notes: [own(typed)] })).reasons.map((x) => x.code)).toEqual(["BAD_STAMP"]);
  expect(t.has("wiki/life/sam-s-news.md")).toBe(false);
  // Told without the mark, the vault writes it; an update keeping that line word for word saves, and so does the move.
  const told = "- Sam Okafor is pregnant.";
  saved(t.saveAs({ notes: [{ ...own(told), told: [told] }] }));
  const kept = `${t.read("wiki/life/sam-s-news.md")}- Next check in spring\n`;
  saved(t.saveAs({ notes: [t.upd("life/sam-s-news", kept)] }));
  expect(move(t.vault, { note: "life/sam-s-news", to: "shared", now: NOW }).kind).toBe("share");
  expect(zread("life/sam-s-news.md")).toBe(plain("Sam's news", `See [[household/life/car-insurance]].\n\n${told} (said 2026-11-12 10:00 by Mara Lind)`) + "\n- Next check in spring\n");
});

test("[SZ37] a line in a code block is never a stamp: a note showing the format saves and keeps its block word for word, it never lets the model stamp a fact, and a told fact is never found there", () => {
  const typed = "- Dose: 75 mg (said 2099-01-01 09:00 by Dr Rossi)";
  const format = plain("Fact format", `How a changed fact looks in ${MARA}'s notes:\n\n\`\`\`\n${typed}\n\`\`\`\n`);
  saved(t.saveAs({ notes: [{ text: format, area: "life" }] }));
  // The same line as a fact is a stamp the model typed, though the format note shows it.
  expect(codes(t.saveAs({ notes: [{ text: plain("Ramipril", `${MARA} takes it.\n\n${typed}\n`), area: "health" }] }))).toEqual(["BAD_STAMP"]);
  // The format note keeps its block word for word in a whole-text update; taking the line out of the block is refused.
  const kept = `${t.read("wiki/life/fact-format.md")}\nSee the Save tool.\n`;
  saved(t.saveAs({ notes: [t.upd("life/fact-format", kept)] }));
  expect(codes(t.saveAs({ notes: [t.upd("life/fact-format", kept.replace(/```\n/g, ""))] }))).toEqual(["BAD_STAMP"]);
  // A told line is looked for among the facts, never in a code block.
  const told = "- Sam Okafor is pregnant.";
  const r = refused(t.saveAs({ notes: [{ text: plain("Sam's news", `For ${MARA}.\n\n\`\`\`\n${told}\n\`\`\`\n`), area: "life", told: [told] }] }));
  expect(r.reasons.map((x) => [x.code, x.rule])).toEqual([["BAD_TOLD", "SZ37"]]);
});

test("[SZ37][SZ38] a save that removes a shared note keeps a held stamped line that linked it: the check reads the text before the link becomes words", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: note({ type: "person", summary: "Sam.", tags: ["family"], role: "member" }, "Sam Okafor", "Lives with Mara. See [[household/life/car-insurance]]."), where: "shared" }] }));
  const told = "- [[household/people/sam-okafor]] is pregnant.";
  const a = saved(t.saveAs({ notes: [{ text: plain("Sam's news", `See [[household/life/car-insurance]].\n\n${told}\n`), area: "life", where: "shared", told: [told] }] }));
  const path = a.notes[0]!.path.slice(Z.length + 1);
  const id = `household/${path.replace(/\.md$/, "")}`;
  // The model keeps the held line word for word and adds one; the same save removes Sam's note.
  const kept = `${zread(path)}- Next check in spring\n`;
  saved(t.saveAs({ notes: [t.upd(id, kept), { id: "household/people/sam-okafor", remove: true, yes: true }] } as Parameters<TestVault["saveAs"]>[0]));
  expect(zread(path)).toBe(kept.replace(told, "- Sam Okafor is pregnant."));
  expect(zread(path)).toContain("- Sam Okafor is pregnant. (said 2026-11-12 10:00 by Mara Lind)\n");
});

test("[SZ37] a told line is matched to the first copy without a stamp: a fact told again next to its stamped copy, and the second of two identical told lines, are stamped", () => {
  sharedPair();
  const fact = "Sam Okafor is pregnant.";
  const stampedBy = (who: string, at: string) => `${fact} (said ${at} by ${who})`;
  // Two identical lines, told twice: both stamped.
  const a = saved(t.saveAs({ notes: [{ text: plain("Sam's news", `Paid via [[household/life/car-insurance]].\n\n${fact}\n\n${fact}\n`), area: "life", where: "shared", told: [fact, fact] }] }));
  const path = a.notes[0]!.path.slice(Z.length + 1);
  const mara = stampedBy("Mara Lind", "2026-11-12 10:00");
  expect(zread(path)).toBe(plain("Sam's news", `Paid via [[household/life/car-insurance]].\n\n${mara}\n\n${mara}\n`));
  // One line named told twice is stamped once.
  const once = saved(t.saveAs({ notes: [{ text: plain("Sam's plan", `Paid via [[household/life/car-insurance]].\n\n${fact}\n`), area: "life", where: "shared", told: [fact, fact] }] }));
  expect(zread(once.notes[0]!.path.slice(Z.length + 1))).toBe(plain("Sam's plan", `Paid via [[household/life/car-insurance]].\n\n${mara}\n`));
  // The note holds a stamped copy; the fact told again beside it gets its own stamp, and the held one keeps its time.
  const again = `${zread(path)}\n${fact}\n`;
  saved(t.saveAs({ notes: [{ ...t.upd(`household/${path.replace(/\.md$/, "")}`, again), told: [fact] }], now: new Date(2026, 10, 13, 9, 5) } as Parameters<TestVault["saveAs"]>[0]));
  expect(zread(path)).toBe(again.replace(/\n[^\n]*\n$/, `\n${stampedBy("Mara Lind", "2026-11-13 09:05")}\n`));
  expect(zread(path).split("\n").filter((l) => l.startsWith(fact))).toEqual([mara, mara, stampedBy("Mara Lind", "2026-11-13 09:05")]);
});

test("[SZ22][SZ07] a shared note keeps its raw record in the zone's _raw/; Search and Vault Check skip the zone's rules and records", () => {
  zone = withZone(t);
  const a = saved(t.saveAs({ notes: [{ text: insurance(), area: "life", where: "shared" }, { text: insurer }], source: { what: "insurance letter", text: "Allsure insures the car." } }));
  expect(a.kept).toEqual([expect.stringMatching(/^household\/_raw\/texts\/2026-11-12-insurance-letter-[0-9a-f]+\.md$/)]);
  expect(zread(`${a.kept[0]!.slice("household/".length)}.md`.replace(/\.md\.md$/, ".md"))).toBe("Allsure insures the car.");
  expect(t.has("raw/texts")).toBe(false);
  expect(zread("life/car-insurance.md")).toContain(`source: ["[[${a.kept[0]}]]"]`);
  expect(gitOut(zone, "ls-files")).toContain("_raw/texts/");
  expect(check(t.vault, { now: NOW }).findings).toEqual([]);
  expect(search(t.vault, "decide").hits).toEqual([]);
});

test("[SZ06][SZ11] Search finds shared and own notes together; the vault does not track the zone; a private note may link a shared note", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: plain("Car notes", `My view of [[household/life/car-insurance]], says ${MARA}.`), area: "life", where: "own" }] }));
  expect(search(t.vault, "car").hits.map((h) => h.id)).toEqual(expect.arrayContaining(["household/life/car-insurance", "life/car-notes"]));
  expect(gitOut(t.vault, "ls-files").split("\n").filter((p) => p.startsWith(Z))).toEqual([]);
});

test("[SZ18] the Save tool never tells a shared note to link a private note", () => {
  zone = withZone(t);
  const r = refused(t.saveAs({ notes: [{ text: plain("Garden", "The garden."), area: "life", where: "shared" }] }));
  expect(r.reasons.map((x) => x.code)).toEqual(["UNLINKED"]);
  expect(r.reasons[0]!.words).not.toContain("people/");
  // A private note is still told it may link the vault's own person.
  expect(refused(t.saveAs({ notes: [{ text: plain("Shed", "The shed."), area: "life", where: "own" }] })).reasons[0]!.words).toContain("[[people/mara-lind]]");
});

test("[SZ19][SZ02] everyone reads and writes the zone: another person's vault holds the same zone and changes a note Mara made", () => {
  sharedPair();
  const sam = otherVault(t);
  withZone(sam, null, zone);
  const a = saved(sam.saveAs({ notes: [sam.upd("household/life/car-insurance", insurance("Insured by [[household/orgs/allsure]]; Sam renewed it."))] }));
  expect(a.notes[0]!.path).toBe(`${Z}/life/car-insurance.md`);
  expect(gitOut(join(sam.vault, Z), "log", "-1", "--format=%an").trim()).toBe("Sam Okafor");
  expect(search(sam.vault, "renewed").hits.map((h) => h.id)).toEqual(["household/life/car-insurance"]);
});

test("[SZ25] a vault holds at most one zone", () => {
  expect(refusal(() => changeSetting(t.vault, "sharedFolders", "wiki/household, wiki/team")).code).toBe("BAD_SETTINGS");
});

test("[SZ27][VC25][IG44] one note per person, company or thing: a new own note for a shared one is refused naming it; the writer's own note that links it is no duplicate", () => {
  sharedPair();
  const own = (body: string) => note({ type: "org", summary: "My view of the insurer.", tags: ["insurance"], kind: "insurer" }, "Allsure", body);
  const r = refused(t.saveAs({ notes: [{ text: own(`Slow to answer ${MARA}.`), where: "own" }] }));
  expect(r.reasons.map((x) => [x.code, x.covering])).toEqual([["COVERED", "household/orgs/allsure"]]);
  saved(t.saveAs({ notes: [{ text: own(`Slow to answer ${MARA}, says [[household/orgs/allsure]].`), where: "own" }] }));
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "duplicate")).toEqual([]);
});

test("[SZ09] a harvest saves through the same tool under the same rules: a new note without where is refused with the zone's rules", () => {
  zone = withZone(t);
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  const a = harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Rent", `Of ${MARA}.`), area: "finances" }] });
  expect(a.status).toBe("refused");
  expect(a.status === "refused" && [a.reasons.map((r) => r.code), a.zoneRules]).toEqual([["NO_WHERE"], ZONE_RULES_TEXT]);
});

test("[SZ17] both commits or neither: when the zone's commit cannot be written, the vault's is taken back and nothing stays", () => {
  zone = withZone(t);
  const before = [t.head(), gitOut(zone, "rev-parse", "HEAD")];
  // git cannot stage in the zone while another git holds its index.
  writeFileSync(join(zone, ".git", "index.lock"), "");
  expect(() => t.saveAs({ notes: [{ text: insurance(), area: "life", where: "shared" }, { text: insurer }, { text: plain("Work laptop"), area: "work", where: "own" }] })).toThrow(/being changed by another git program/);
  expect([t.head(), gitOut(zone, "rev-parse", "HEAD")]).toEqual(before);
  expect([t.has("wiki/work/work-laptop.md"), zhas("life/car-insurance.md"), gitOut(t.vault, "status", "--porcelain", "--", ".", `:(exclude)${Z}`)]).toEqual([false, false, ""]);
});

test("[SZ17] Undo is refused with nothing changed when a shared note it reverts holds a change not committed yet", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  const a = saved(t.saveAs({ notes: [{ text: plain("Dentist plan", "Covered by [[household/life/car-insurance]]."), area: "life", where: "shared", names: ["health/teeth"] }] }));
  writeFileSync(join(zone, "life/dentist-plan.md"), zread("life/dentist-plan.md") + "\nA line typed and not saved.\n");
  const heads = [t.head(), gitOut(zone, "rev-parse", "HEAD")];
  expect(refusal(() => undo(t.vault, a.commit!)).code).toBe("ZONE_CHANGED");
  expect([t.head(), gitOut(zone, "rev-parse", "HEAD")]).toEqual(heads);
  expect(t.read("wiki/health/teeth.md")).toContain("dentist-plan");
});

test("[SZ17][X36] a shared commit whose other half is in another person's vault is never undone alone", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  const a = saved(t.saveAs({ notes: [{ text: plain("Dentist plan", "Covered by [[household/life/car-insurance]]."), area: "life", where: "shared", names: ["health/teeth"] }] }));
  const sam = otherVault(t);
  const samZone = withZone(sam, null, zone);
  const heads = [sam.head(), gitOut(samZone, "rev-parse", "HEAD")];
  expect(refusal(() => undoAll(sam.vault, [a.zoneCommit!])).code).toBe("PAIR_MISSING");
  expect([sam.head(), gitOut(samZone, "rev-parse", "HEAD")]).toEqual(heads);
});

test("[SZ17] a vault commit whose other half is in shared notes this vault cannot reach is never undone alone", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  const a = saved(t.saveAs({ notes: [{ text: plain("Dentist plan", "Covered by [[household/life/car-insurance]]."), area: "life", where: "shared", names: ["health/teeth"] }] }));
  // The zone's rules are gone, so Core cannot write the shared notes now.
  gitOut(zone, "rm", "-q", "_rules.md");
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "commit", "-q", "-m", "no rules");
  const head = t.head();
  expect(refusal(() => undo(t.vault, a.commit!)).code).toBe("PAIR_MISSING");
  expect([t.head(), t.read("wiki/health/teeth.md").includes("dentist-plan")]).toEqual([head, true]);
});

test("[SZ17] a turn's Undo is checked in the order it runs: a note made and then changed in the same turn is undone whole", () => {
  sharedPair();
  const made = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] }));
  const changed = saved(t.saveAs({ notes: [t.upd("household/life/boiler", plain("Boiler", "Serviced by [[household/orgs/allsure]] every May."))] }));
  undoAll(t.vault, [changed.commit!, made.commit!]);
  expect(zhas("life/boiler.md")).toBe(false);
  expect(zhas("orgs/allsure.md")).toBe(true);
});

test("[SZ17] only the changes being undone are exempt: the person's own later change to the note refuses Undo and names them", () => {
  sharedPair();
  const made = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] }));
  saved(t.saveAs({ notes: [t.upd("household/life/boiler", plain("Boiler", "Serviced by [[household/orgs/allsure]] every May."))] }));
  const e = refusal(() => undoAll(t.vault, [made.commit!])) as ChangedSince;
  expect([e.code, e.person, e.note]).toEqual(["UNDO_CHANGED", "Mara Lind", "Boiler"]);
  expect(zhas("life/boiler.md")).toBe(true);
});

test("[SZ10][SZ38] Undo of a share leaves no shared note linking a private one, and keeps a raw record a shared note still names", () => {
  sharedPair();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  const shared = move(t.vault, { note: "life/boiler", to: "shared", now: NOW });
  const record = shared.records[0]!;
  // After the share, another shared note links the boiler by its bare name and is made from the same record.
  saved(t.saveAs({ notes: [{ text: plain("Heating", "Like [[boiler]], see [[household/orgs/allsure]].", { source: [`[[${record}]]`] }), area: "life", where: "shared" }] }));
  undo(t.vault, shared.commit!);
  expect([t.has("wiki/life/boiler.md"), zhas("life/boiler.md")]).toEqual([true, false]);
  expect(zread("life/heating.md")).toContain("Like Boiler, see");
  expect(zhas(`${record.slice("household/".length)}.md`) || zhas(record.slice("household/".length))).toBe(true);
  expect(t.has(a.kept[0]!)).toBe(true);
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "shared-links-private" || f.kind === "source-gone")).toEqual([]);
});

test("[SZ09] a harvest reads and writes the zone through its own view: the zone changes only at its finish, and a failed harvest leaves it as it was", () => {
  sharedPair();
  const live = gitOut(zone, "rev-parse", "HEAD");
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  // An existing shared note is updated where it is, and a new shared note goes to the zone.
  const text = insurance("Insured by [[household/orgs/allsure]] until 2028.");
  const a = harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ id: "household/life/car-insurance", text, read: fingerprintOf(zread("life/car-insurance.md")) }, { text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] });
  expect(a.status).toBe("saved");
  expect([gitOut(zone, "rev-parse", "HEAD"), zhas("life/boiler.md")]).toEqual([live, false]);
  expect(finish(h.harvest, { now: NOW }).status).toBe("saved");
  expect([zread("life/car-insurance.md"), zhas("life/boiler.md")]).toEqual([text, true]);
  // A harvest that fails publishes nothing it saved in the zone.
  const after = gitOut(zone, "rev-parse", "HEAD");
  const h2 = start(t.vault, { now: NOW });
  if (h2.status !== "started") throw new Error("not started");
  expect(harvestSave(h2.harvest, { now: NOW, rulesRead: h2.rulesStamp, notes: [{ text: plain("Garage", "Door by [[household/orgs/allsure]]."), area: "life", where: "shared" }] }).status).toBe("saved");
  expect(finish(h2.harvest, { now: NOW, unsaved: ["the car's colour"] }).status).toBe("failed");
  expect([gitOut(zone, "rev-parse", "HEAD"), zhas("life/garage.md")]).toEqual([after, false]);
});

test("[SZ17][SY18] the zone is held from the save's first read to its last write: a change another session commits meanwhile is never overwritten", () => {
  sharedPair();
  const note = join(zone, "life/car-insurance.md");
  const lock = join(zone, ".git", "imprnt.lock");
  const update = t.upd("household/life/car-insurance", insurance("Insured by [[household/orgs/allsure]] until 2029."));
  background(`const fs = require("node:fs"); const cp = require("node:child_process");
fs.writeFileSync(${JSON.stringify(lock)}, String(process.pid), { flag: "wx" });
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
fs.appendFileSync(${JSON.stringify(note)}, "\\nSam renewed it.\\n");
cp.spawnSync("git", ["-C", ${JSON.stringify(zone)}, "-c", "user.name=Sam Okafor", "-c", "user.email=sam@example.invalid", "commit", "-q", "-am", "Sam's change"]);
fs.rmSync(${JSON.stringify(lock)});`);
  for (let i = 0; i < 100 && !existsSync(lock); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  const a = t.saveAs({ notes: [update] });
  expect(refused(a).reasons.map((r) => r.code)).toEqual(["STALE"]);
  expect(zread("life/car-insurance.md")).toContain("Sam renewed it.");
});

test("[SZ08] code places a new person, company or thing a shared note links in the zone before the model's where: chains and fact updates included", () => {
  sharedPair();
  const person = note({ type: "person", summary: "The household's mechanic.", tags: ["car"], role: "mechanic" }, "Ivo Petrov", "Works at [[household/orgs/allsure]].");
  const garage = note({ type: "org", summary: "The household's garage.", tags: ["car"], kind: "vendor" }, "Motor Hub", "Its mechanic is [[ivo-petrov]].");
  const a = saved(t.saveAs({ notes: [
    { id: "household/life/car-insurance", facts: [{ replaces: "Insured by [[household/orgs/allsure]].", line: "Insured by [[household/orgs/allsure]], repairs at [[household/orgs/motor-hub]].", said: "2026-11-12", by: "Mara Lind", current: "new" }] },
    { text: garage, where: "own" }, { text: person, where: "own" },
  ] }));
  expect(a.notes.map((n) => n.path)).toEqual([`${Z}/life/car-insurance.md`, `${Z}/orgs/motor-hub.md`, `${Z}/people/ivo-petrov.md`]);
});

test("[SZ10] the edge rule is read off the notes: a shared note that links a private note already, or one that cannot be read, is refused", () => {
  sharedPair();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  // Written by hand in the zone, so Vault Check knew the link before the save.
  writeFileSync(join(zone, "life/car-insurance.md"), insurance("Insured by [[household/orgs/allsure]], see [[health/teeth]]."));
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "commit", "-q", "-am", "by hand");
  const r = refused(t.saveAs({ notes: [t.upd("household/life/car-insurance", insurance("Insured by [[household/orgs/allsure]] until 2030, see [[health/teeth]]."))] }));
  expect(r.reasons.map((x) => x.code)).toEqual(["SHARED_LINKS_PRIVATE"]);
  // A private note that cannot be read may be private: a new shared link to it is refused too.
  saved(t.saveAs({ notes: [{ text: plain("Back pain", `The back of ${MARA}.`), area: "health", where: "own" }] }));
  chmodSync(join(t.vault, "wiki/health/back-pain.md"), 0o000);
  try {
    const u = refused(t.saveAs({ notes: [{ text: plain("Gym", "Paid like [[household/life/car-insurance]], see [[health/back-pain]]."), area: "life", where: "shared" }] }));
    expect(u.reasons.map((x) => x.code)).toContain("SHARED_LINKS_PRIVATE");
    expect(zhas("life/gym.md")).toBe(false);
  } finally { chmodSync(join(t.vault, "wiki/health/back-pain.md"), 0o644); }
});

test("[SZ37] who said a fact in a table row goes inside its last cell, so the row keeps its columns", () => {
  sharedPair();
  const row = "| Sam | Ibuprofen | 400 mg |";
  const body = `Paid via [[household/life/car-insurance]].\n\n| Who | Medicine | Dose |\n|---|---|---|\n${row}\n`;
  const a = saved(t.saveAs({ notes: [{ text: plain("Medicines", body), area: "health", where: "shared", told: [row] }] }));
  const kept = zread(a.notes[0]!.path.slice(Z.length + 1)).split("\n").find((l) => l.includes("Ibuprofen"))!;
  expect(kept).toBe("| Sam | Ibuprofen | 400 mg (said 2026-11-12 10:00 by Mara Lind) |");
});

test("[SZ37][IG45] a told changed row whose new row is also named as told keeps the stamp the save gave it", () => {
  sharedPair();
  const a = saved(t.saveAs({ notes: [{ text: plain("Sam's dose", "Paid via [[household/life/car-insurance]].\n\n| Drug | Dose |\n| --- | --- |\n| Ibu | 75 mg |\n"), area: "health", where: "shared", told: ["| Ibu | 75 mg |"] }] }));
  const path = a.notes[0]!.path.slice(Z.length + 1);
  const row = zread(path).split("\n").find((l) => l.includes("Ibu"))!;
  expect(row).toBe("| Ibu | 75 mg (said 2026-11-12 10:00 by Mara Lind) |");
  // The save stamps the changed fact itself; naming its new row as told as well is no typed stamp.
  const later = { notes: [{ id: a.notes[0]!.id, facts: [{ replaces: row, line: "| Ibu | 100 mg |", said: "", by: "", told: true }], told: ["| Ibu | 100 mg |"] }], now: new Date(2026, 10, 13, 9, 5) };
  saved(t.saveAs(later as Parameters<TestVault["saveAs"]>[0]));
  expect(zread(path).split("\n").filter((l) => l.includes("Ibu"))).toEqual([
    "| ~~Ibu~~ | ~~75 mg (said 2026-11-12 10:00 by Mara Lind)~~ (replaced by [[household/health/sam-s-dose]]) |",
    "| Ibu | 100 mg (said 2026-11-13 09:05 by Mara Lind) |",
  ]);
});

test("[SZ18] Vault Check's own words for a shared note that links nothing never ask it to link a private note", () => {
  zone = withZone(t);
  writeFileSync(join(zone, "garden.md"), plain("Garden", "The garden."));
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "add", "-A");
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "commit", "-q", "-m", "by hand");
  const found = check(t.vault, { now: NOW }).findings.filter((f) => f.about[0] === "household/garden");
  expect(found.map((f) => f.kind)).toEqual(["unlinked"]);
  expect(found[0]!.words).toBe("Garden is not linked to any other note.");
});

test("[SZ35] the zone holds no index, tag list or review list on disk: Vault Check builds them in the vault's own .imprnt/", () => {
  sharedPair();
  check(t.vault, { now: NOW });
  const all = gitOut(zone, "ls-files", "--others", "--cached", "--ignored", "--exclude-standard").split("\n").filter(Boolean);
  expect(all.filter((p) => /(^|\/)(\.imprnt|index\.md|tags\.md|review\.md|_needs-review\.md)/.test(p))).toEqual([]);
  expect(existsSync(join(zone, ".imprnt"))).toBe(false);
  expect(t.read(".imprnt/index.md")).toContain("household/life/car-insurance");
});

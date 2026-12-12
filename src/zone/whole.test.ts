import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { check } from "../check/check.ts";
import { add } from "../documents/add.ts";
import { remove } from "../documents/use.ts";
import { harvestSave } from "../harvest/calls.ts";
import { harvestTree } from "../harvest/record.ts";
import { finish } from "../harvest/finish.ts";
import { start } from "../harvest/start.ts";
import { Session } from "../mcp/session.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { MARA, note, NOW, plain, refused, saved, testVault, withZone, type TestVault } from "../save/test-vault.ts";
import { gitOut, refusal } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { sha256 } from "../vault/records.ts";
import { noteData } from "../save/facts.ts";
import { MoveRefused, SplitRefused } from "../errors.ts";
import { move } from "./move.ts";
import { locked } from "../vault/lock.ts";
import { PAIR_ASIDE, PAIR_JOURNAL } from "../vault/pair.ts";

// The second fix round's rules on what the note set becomes and on both repositories written whole or not at all.

let t: TestVault;
let zone: string;
beforeEach(() => { t = testVault(); zone = withZone(t); });
afterEach(() => t.s.done());

const Z = "wiki/household";
const zread = (p: string) => readFileSync(join(t.vault, Z, p), "utf8");
const zhas = (p: string) => existsSync(join(t.vault, Z, p));
const zhead = () => gitOut(zone, "rev-parse", "HEAD").trim();
const insurer = note({ type: "org", summary: "The household's insurer.", tags: ["insurance"], kind: "insurer" }, "Allsure", "Insures [[household/life/car-insurance]].");
const insurance = (body = "Insured by [[household/orgs/allsure]].") => plain("Car insurance", body);
const seedZone = () => saved(t.saveAs({ notes: [{ text: insurance(), area: "life", where: "shared" }, { text: insurer }] }));
const byHand = (path: string, text: string) => {
  writeFileSync(join(zone, path), text);
  gitOut(zone, "-c", "user.name=Mara Lind", "-c", "user.email=m@example.invalid", "commit", "-q", "-am", "by hand");
};
const rulesRead = () => rulesStamp(readRules(t.vault));
const ownStatus = () => gitOut(t.vault, "status", "--porcelain", "--", ".", `:(exclude)${Z}`);

test("[SZ17] both or neither when the zone's commit fails after its files are written: the shared note and the private note hold what they held", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  const before = [t.head(), zhead(), zread("life/car-insurance.md"), t.read("wiki/health/teeth.md")];
  const save = [t.upd("health/teeth", plain("Teeth", `The teeth of ${MARA}, checked.`)), t.upd("household/life/car-insurance", insurance("Insured by [[household/orgs/allsure]] until 2031."))];
  // git stages the shared note and then cannot move the zone's branch.
  chmodSync(join(zone, ".git", "refs", "heads"), 0o555);
  try { expect(() => t.saveAs({ notes: save })).toThrow(); } finally { chmodSync(join(zone, ".git", "refs", "heads"), 0o755); }
  expect([t.head(), zhead(), zread("life/car-insurance.md"), t.read("wiki/health/teeth.md")]).toEqual(before);
  expect([gitOut(zone, "status", "--porcelain"), ownStatus()]).toEqual(["", ""]);
});

test("[SZ10] a save that turns a link of an untouched shared note private is refused: a link to nothing becomes a link to the new private note", () => {
  seedZone();
  byHand("life/car-insurance.md", insurance("Insured by [[household/orgs/allsure]], see [[work/topic]]."));
  const r = refused(t.saveAs({ notes: [{ text: plain("Topic"), area: "work", where: "own" }] }));
  expect(r.reasons.map((x) => x.code)).toEqual(["SHARED_LINKS_PRIVATE"]);
  expect(t.has("wiki/work/topic.md")).toBe(false);
});

test("[SZ10] a bare name no note read carries, while a private folder cannot be read, may be a private note: a shared link to it is refused", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }));
  chmodSync(join(t.vault, "wiki/health"), 0o000);
  try {
    const r = refused(t.saveAs({ notes: [{ text: plain("Gym", "Paid like [[household/life/car-insurance]], see [[teeth]]."), area: "life", where: "shared" }] }));
    expect(r.reasons.map((x) => x.code)).toContain("SHARED_LINKS_PRIVATE");
  } finally { chmodSync(join(t.vault, "wiki/health"), 0o755); }
  expect(zhas("life/gym.md")).toBe(false);
});

test("[SZ30] the split keeps a table cell's ID and each table whole: an ID taken out of a cell, or two tables' headers swapped between the halves, is refused", () => {
  seedZone();
  const months = "| Month | Paid |\n|---|---|\n| Jan | 320 ^f4471 |";
  const years = "| Year | Claims |\n|---|---|\n| 2025 | 1 |";
  saved(t.saveAs({ notes: [{ text: plain("Car policy", `${months}\n\n${years}\n\nFor ${MARA}.`), area: "finances", where: "own" }] }));
  const own = (table: string) => plain("Car policy", `${table}\n\nFor ${MARA}. The policy: [[household/finances/car-policy]].`);
  const shared = (table: string) => plain("Car policy", `${table}\n\nWith [[household/orgs/allsure]].`);
  const tries = [
    { shared: shared(months.replace(" ^f4471", "")), own: own(years) },
    { shared: shared("| Year | Claims |\n|---|---|\n| Jan | 320 ^f4471 |"), own: own("| Month | Paid |\n|---|---|\n| 2025 | 1 |") },
  ];
  for (const split of tries) expect(refusal(() => move(t.vault, { note: "finances/car-policy", to: "shared", split, now: NOW })).code).toBe("SPLIT_REFUSED");
  expect(move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: shared(months), own: own(years) }, now: NOW }).kind).toBe("split");
});

test("[SZ12][SZ34] a private note that does not parse may use the record: it stays private, and the shared note needs an excerpt", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  // Its frontmatter never closes, so its source cannot be read as a field.
  writeFileSync(join(t.vault, "wiki/life/heating.md"), `---\ntype: note\nsource: "[[${a.kept[0]!.replace(/\.md$/, "")}]]"\n\n# Heating\n\nWarm.\n`);
  const plan = move(t.vault, { note: "life/boiler", to: "shared", dryRun: true, now: NOW });
  expect(plan.needsExcerpt).toEqual([a.kept[0]!]);
  expect(refusal(() => move(t.vault, { note: "life/boiler", to: "shared", now: NOW })).code).toBe("MOVE_REFUSED");
  expect(t.has(a.kept[0]!)).toBe(true);
});

test("[SZ12][SZ38] Undo of a share keeps a shared record a later note names in its Archive section", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "service letter", text: "The boiler was serviced." } }));
  const r = move(t.vault, { note: "life/boiler", to: "shared", now: NOW });
  const record = r.records[0]!;
  saved(t.saveAs({ notes: [{ text: plain("Service log", `Of ${MARA}.\n\n## Archive\n\n- [[${record}]]`), area: "life", where: "own" }] }));
  undo(t.vault, r.commit!);
  expect([t.has("wiki/life/boiler.md"), zhas(record.slice("household/".length))]).toEqual([true, true]);
});

test("[SZ12][SZ38] Undo of sharing a note made from a photo brings the photo back from the zone's _files/ to files/", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler photo", "Of the boiler, [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "photo", file: new TextEncoder().encode("jpeg bytes"), ext: ".jpg" } }));
  const file = a.kept[0]!;
  const r = move(t.vault, { note: "life/boiler-photo", to: "shared", now: NOW });
  expect([t.has(file), zhas(`_files/${basename(file)}`)]).toEqual([false, true]);
  undo(t.vault, r.commit!);
  expect([t.has(file), zhas(`_files/${basename(file)}`), t.has("wiki/life/boiler-photo.md")]).toEqual([true, false, true]);
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind.startsWith("file") || f.kind === "source-gone")).toEqual([]);
});

test("[SZ38] Undo of a share takes the person's own links back with the note: a private note made after the share links it where it is again", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }] }));
  const r = move(t.vault, { note: "life/boiler", to: "shared", now: NOW });
  saved(t.saveAs({ notes: [{ text: plain("Service log", `For ${MARA}, see [[household/life/boiler]].`), area: "life", where: "own" }] }));
  undo(t.vault, r.commit!);
  expect(t.read("wiki/life/service-log.md")).toContain("[[life/boiler]]");
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[SZ38] removing a shared note a note links by its bare name is never refused: the bare link becomes its name", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Car notes", `My view of [[car-insurance]], for ${MARA}.`), area: "life", where: "own" }] }));
  saved(t.saveAs({ notes: [{ id: "household/life/car-insurance", remove: true, yes: true }] }));
  expect(t.read("wiki/life/car-notes.md")).toContain("My view of Car insurance,");
});

test("[SZ22][SZ08] Documents works on a shared card where it is: a shared evergreen card removed takes its file, and the same file sent again is the shared archive card's", () => {
  seedZone();
  const card = (title: string, evergreen: boolean) => note({ type: "document", summary: `${title}.`, tags: ["papers"], owner: "[[household/orgs/allsure]]", issuer: "Allsure", issued: "2024-03-01" }, title, `With [[household/orgs/allsure]], number 7731.`);
  const ever = add(t.vault, { parts: [{ file: new TextEncoder().encode("scan"), ext: ".pdf", document: "yes", card: card("Car registration", true), evergreen: true, area: "life", where: "shared" }], rulesRead: rulesRead(), now: NOW });
  if (ever.status !== "saved" || !("kept" in ever)) throw new Error(JSON.stringify(ever));
  saved(remove(t.vault, { id: "household/documents/life/car-registration", yes: true, rulesRead: rulesRead(), now: NOW }));
  expect([zhas("documents/life/car-registration.md"), zhas("documents/life/car-registration.pdf")]).toEqual([false, false]);
  const bytes = new TextEncoder().encode("lease");
  const archived = add(t.vault, { parts: [{ file: bytes, ext: ".pdf", document: "yes", card: card("Lease", false), where: "shared" }], rulesRead: rulesRead(), now: NOW });
  if (archived.status !== "saved" || !("kept" in archived)) throw new Error(JSON.stringify(archived));
  const again = add(t.vault, { parts: [{ file: bytes, ext: ".pdf", document: "yes", card: card("Lease copy", false), where: "shared" }], rulesRead: rulesRead(), now: NOW });
  if (!("already" in again)) throw new Error(JSON.stringify(again));
  expect(again.already.map((x) => x.card)).toEqual([archived.kept[0]!.card]);
});

test("[SZ14] a note changed since the person was asked is not moved", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }] }));
  const asked = sha256(Buffer.from(t.read("wiki/life/boiler.md"), "utf8"));
  saved(t.saveAs({ notes: [t.upd("life/boiler", plain("Boiler", "Serviced by [[household/orgs/allsure]] in May."))] }));
  expect(refusal(() => move(t.vault, { note: "life/boiler", to: "shared", expect: asked, now: NOW })).code).toBe("NOTE_CHANGED");
  expect(zhas("life/boiler.md")).toBe(false);
  const now = sha256(Buffer.from(t.read("wiki/life/boiler.md"), "utf8"));
  expect(move(t.vault, { note: "life/boiler", to: "shared", expect: now, now: NOW }).status).toBe("moved");
});

test("[SZ09][SZ10] a harvest's finish checks its shared notes against the zone as it is then: a link that turned private meanwhile fails it, and nothing is published", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] }));
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  expect(harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Heating", "Heated by [[boiler]], see [[household/orgs/allsure]]."), area: "life", where: "shared" }] }).status).toBe("saved");
  // Meanwhile the boiler is taken back into Mara's own notes.
  move(t.vault, { note: "household/life/boiler", to: "own", now: NOW });
  const zoneWas = zhead();
  const f = finish(h.harvest, { now: NOW });
  expect(f.status === "failed" && f.reasons.join(" ")).toContain("Heating is shared, but its link to Boiler does not open for the others.");
  expect([zhead(), zhas("life/heating.md")]).toEqual([zoneWas, false]);
});

test("[SZ09][SZ17] a harvest whose zone cannot take its notes publishes neither: the vault's notes stay out too, and the zone is as it was", () => {
  seedZone();
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  expect(harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }, { text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }).status).toBe("saved");
  const before = [t.head(), zhead()];
  chmodSync(join(zone, ".git", "refs", "heads"), 0o555);
  try { expect(finish(h.harvest, { now: NOW }).status).toBe("failed"); } finally { chmodSync(join(zone, ".git", "refs", "heads"), 0o755); }
  expect([t.head(), zhead(), t.has("wiki/health/teeth.md"), zhas("life/boiler.md")]).toEqual([...before, false, false]);
  expect([gitOut(zone, "status", "--porcelain"), ownStatus()]).toEqual(["", ""]);
});

test("[SZ09][SZ22] a harvest's view of the zone holds the zone's files kept once, so a shared archive card finds its original", () => {
  seedZone();
  const card = note({ type: "document", summary: "The car lease.", tags: ["papers"], owner: "[[household/orgs/allsure]]", issuer: "Allsure", issued: "2024-03-01" }, "Lease", "Lease with [[household/orgs/allsure]], number 7731.");
  const a = add(t.vault, { parts: [{ file: new TextEncoder().encode("lease"), ext: ".pdf", document: "yes", card, where: "shared" }], rulesRead: rulesRead(), now: NOW });
  if (a.status !== "saved" || !("kept" in a)) throw new Error(JSON.stringify(a));
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  expect(existsSync(join(h.tree, a.kept[0]!.file))).toBe(true);
  expect(check(h.tree, { now: NOW }).findings.filter((f) => f.kind.startsWith("file") || f.kind === "card-no-file")).toEqual([]);
  finish(h.harvest, { now: NOW, unsaved: ["nothing"] });
});

test("[SZ09][SZ17] a harvest that saved only shared notes counts them and the zone's commit, and its session's receipt has them for the Hub's line", async () => {
  seedZone();
  const receipts = join(t.s.root, "turn", "core-receipts.jsonl");
  mkdirSync(join(t.s.root, "turn"));
  const s = new Session(t.vault, () => NOW, receipts);
  const before = t.head();
  const h = await s.call("harvest", { action: "start" }) as { harvest: string };
  expect((await s.call("save", { harvest: h.harvest, notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] }) as { status: string }).status).toBe("saved");
  const f = await s.call("harvest", { action: "finish", harvest: h.harvest }) as { status: string; notes: { id: string }[]; commits: string[] };
  expect([f.status, f.notes.map((n) => n.id), f.commits]).toEqual(["saved", ["household/life/boiler"], [zhead()]]);
  const told = readFileSync(receipts, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  // The harvest's own start and finish are told beside the commits, so the Hub judges it by Core's result (HV20).
  expect(told.filter((l) => "commits" in l)).toEqual([{ commits: [...gitOut(t.vault, "rev-list", "--reverse", "--no-merges", `${before}..HEAD`).trim().split("\n").filter(Boolean), zhead()] }]);
  expect(told.filter((l) => "harvest" in l).map((l) => [l.harvest.action, l.harvest.id, l.harvest.status])).toEqual([["start", h.harvest, "started"], ["finish", h.harvest, "saved"]]);
});

test("[SZ17][X32] every call of a session that writes tells each commit it made, what it committed of the writes around core included, a refused save's too", async () => {
  seedZone();
  const receipts = join(t.s.root, "turn", "core-receipts.jsonl");
  mkdirSync(join(t.s.root, "turn"));
  const s = new Session(t.vault, () => NOW, receipts);
  const told = () => readFileSync(receipts, "utf8").trim().split("\n").map((l) => JSON.parse(l).commits as string[]);
  await s.call("rules", {});
  const own = await s.call("save", { notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }) as { commit: string };
  expect(told()).toEqual([[own.commit]]);
  // A note written by hand, then a save the rules refuse: the hand's write is committed first, and told.
  writeFileSync(join(t.vault, "wiki", "hand.md"), plain("Hand"));
  const no = await s.call("save", { notes: [{ text: "no frontmatter at all" }] }) as { status: string; around: { commit: string } };
  expect([no.status, told().at(-1)]).toEqual(["refused", [no.around.commit]]);
  // A removal's commits in both repositories, an Undo's, and a check's of what was written around core in the zone.
  const gone = await s.call("save", { notes: [{ id: "household/life/car-insurance", remove: true, yes: true }] }) as { commit: string; zoneCommit?: string };
  expect(told().at(-1)!.sort()).toEqual([...new Set([gone.commit, gone.zoneCommit].filter((c): c is string => !!c))].sort());
  const back = await s.call("undo", { commit: own.commit }) as { commit: string; around: { commit: string | null } };
  expect(told().at(-1)).toEqual([...(back.around.commit ? [back.around.commit] : []), back.commit]);
  mkdirSync(join(zone, "life"), { recursive: true });
  writeFileSync(join(zone, "life", "by-hand.md"), plain("By hand"));
  const checked = await s.call("check", {}) as { zoneAround: string; commit: string | null };
  expect(checked.zoneAround).toBe(zhead());
  expect(told().at(-1)!.slice().sort()).toEqual([checked.zoneAround, ...(checked.commit ? [checked.commit] : [])].sort());
  // A list of changes writes nothing and tells nothing.
  const n = told().length;
  await s.call("undo", {});
  expect(told().length).toBe(n);
  // Unless the settings file was broken by hand: the list commits that edit first, and tells it.
  writeFileSync(join(t.vault, ".imprnt", "settings.json"), "{");
  const listed = await s.call("undo", {}) as { commit: string }[];
  expect([told().length, told().at(-1)]).toEqual([n + 1, [listed[0]!.commit]]);
});

test("[SZ17][X32] a receipt names exactly the commits a call published: an Undo's audit made before it refused too, never a failed harvest's own copy's, and a harvest's joined commits as Core's changes and Undo take them", async () => {
  seedZone();
  const receipts = join(t.s.root, "turn", "core-receipts.jsonl");
  mkdirSync(join(t.s.root, "turn"));
  const s = new Session(t.vault, () => NOW, receipts);
  const lines = () => readFileSync(receipts, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const told = () => lines().filter((l) => "commits" in l).map((l) => l.commits as string[]);
  await s.call("rules", {});
  // An Undo that audits what was written by hand, then refuses a commit it does not know: the audit's commit is told.
  writeFileSync(join(t.vault, "wiki", "hand.md"), plain("Hand"));
  await expect(s.call("undo", { commit: "abcdef1" })).rejects.toThrow();
  expect(told()).toEqual([[t.head()]]);
  expect(gitOut(t.vault, "log", "-1", "--format=%s")).toContain("Written outside the Save tool");
  // A harvest that fails: what was written into its copy by hand is committed there, and never told.
  const failed = await s.call("harvest", { action: "start" }) as { harvest: string };
  writeFileSync(join(harvestTree({ vault: t.vault, id: failed.harvest }), "wiki", "copied.md"), plain("Copied"));
  const head = t.head();
  expect((await s.call("harvest", { action: "finish", harvest: failed.harvest, unsaved: ["one thing"] }) as { status: string }).status).toBe("failed");
  expect([t.head(), told().length]).toEqual([head, 1]);
  expect(lines().at(-1).harvest).toMatchObject({ action: "finish", id: failed.harvest, status: "failed" });
  // A harvest that publishes its saves joins them with a commit of its own: its saves are told, as Core reads and undoes them.
  const h = await s.call("harvest", { action: "start" }) as { harvest: string };
  for (const name of ["Boat", "Kite"]) expect((await s.call("save", { harvest: h.harvest, notes: [{ text: plain(name, `Of ${MARA}.`), area: "life", where: "own" }] }) as { status: string }).status).toBe("saved");
  expect((await s.call("harvest", { action: "finish", harvest: h.harvest }) as { status: string }).status).toBe("saved");
  const joined = told().at(-1)!;
  expect(joined).toEqual(gitOut(t.vault, "rev-list", "--reverse", "--no-merges", `${head}..HEAD`).trim().split("\n"));
  const CLI = join(import.meta.dir, "..", "cli", "main.ts");
  const cli = (...args: string[]) => Bun.spawnSync([process.execPath, CLI, ...args, "--vault", t.vault], { env: { PATH: process.env.PATH ?? "", HOME: t.s.root }, stdout: "pipe", stderr: "pipe" });
  const changed = JSON.parse(cli("changes", ...joined, "--json").stdout.toString()) as { notes: { title: string }[]; facts: { now: string }[] };
  expect(changed.notes.map((n) => n.title).sort()).toEqual(["Boat", "Kite"]);
  expect(changed.facts.filter((f) => f.now === `Of Mara Lind.`)).toHaveLength(2);
  expect(cli("undo", ...joined.reverse(), "--json").exitCode).toBe(0);
  expect([t.has("wiki/life/boat.md"), t.has("wiki/life/kite.md")]).toEqual([false, false]);
}, 60_000);

test("[SZ17] the receipts file is written only as a file in a real folder: never through a link", async () => {
  seedZone();
  const outside = join(t.s.root, "outside.jsonl");
  writeFileSync(outside, "");
  mkdirSync(join(t.s.root, "turn"));
  symlinkSync(outside, join(t.s.root, "turn", "core-receipts.jsonl"));
  symlinkSync(join(t.s.root, "turn"), join(t.s.root, "linked"));
  for (const receipts of [join(t.s.root, "turn", "core-receipts.jsonl"), join(t.s.root, "linked", "other.jsonl")]) {
    const s = new Session(t.vault, () => NOW, receipts);
    await s.call("rules", {});
    await s.call("save", { notes: [{ text: plain(`Teeth ${basename(receipts)}`, `The teeth of ${MARA}.`), area: "health", where: "own" }] });
  }
  expect([readFileSync(outside, "utf8"), existsSync(join(t.s.root, "turn", "other.jsonl"))]).toEqual(["", false]);
});

test("[SZ09][SZ17] a harvest's file kept once that the zone holds under the same name with other bytes publishes neither: both heads stay", () => {
  seedZone();
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  const a = harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Boiler photo", "Of the boiler, [[household/orgs/allsure]]."), area: "life", where: "shared" }], source: { what: "photo", file: new TextEncoder().encode("jpeg bytes"), ext: ".jpg" } });
  expect(a.status).toBe("saved");
  expect(harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] }).status).toBe("saved");
  const kept = readdirSync(join(h.tree, Z, "_files"));
  expect(kept.length).toBe(1);
  // Meanwhile the zone took another file under that name.
  mkdirSync(join(zone, "_files"), { recursive: true });
  writeFileSync(join(zone, "_files", kept[0]!), "other bytes");
  const before = [t.head(), zhead()];
  expect(finish(h.harvest, { now: NOW }).status).toBe("failed");
  expect([t.head(), zhead(), readFileSync(join(zone, "_files", kept[0]!), "utf8")]).toEqual([...before, "other bytes"]);
});

/** Core's own program, run as the Hub runs it, so a kill ends it between its two commits as a Hub stop would. */
const CLI = join(import.meta.dir, "..", "cli", "main.ts");
const coreRun = (...args: string[]) => Bun.spawnSync([process.execPath, CLI, ...args, "--vault", t.vault], { env: process.env, stdout: "pipe", stderr: "pipe" });
/** A hook in a repository that kills the Core holding the vault as soon as that repository committed. */
const killAfterCommitIn = (repo: string) => {
  const hook = join(repo, ".git", "hooks", "post-commit");
  mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\nkill -9 "$(cat ${JSON.stringify(join(t.vault, ".git", "imprnt.lock"))})"\n`);
  chmodSync(hook, 0o755);
  return () => rmSync(hook);
};
const ownPhoto = () => {
  const a = saved(t.saveAs({ notes: [{ text: plain("Boiler photo", "Of the boiler, [[household/orgs/allsure]]."), area: "life", where: "own" }], source: { what: "photo", file: new TextEncoder().encode("jpeg bytes"), ext: ".jpg" } }));
  return a.kept[0]!;
};

test("[SZ17][SZ14] a share Core is killed in after the vault's commit and before the zone's is taken back whole by the next call that takes the vault", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }] }));
  const before = [t.head(), zhead(), t.read("wiki/life/boiler.md")];
  const unhook = killAfterCommitIn(t.vault);
  const run = coreRun("move", "life/boiler", "shared", "--json");
  unhook();
  // Killed half way: the vault committed the note's leaving, the zone holds nothing of it, the journal is there.
  expect([run.signalCode, t.head() === before[0], zhead() === before[1], t.has(PAIR_JOURNAL)]).toEqual(["SIGKILL", false, true, true]);
  locked(t.vault, () => {});
  expect([t.head(), zhead(), t.read("wiki/life/boiler.md")]).toEqual(before);
  expect([zhas("life/boiler.md"), t.has(PAIR_JOURNAL), ownStatus(), gitOut(zone, "status", "--porcelain")]).toEqual([false, false, "", ""]);
});

test("[SZ17][SZ12] a share of a photo Core is killed in after both commits is finished by the next call: the photo left files/ with its note, no copy stays", () => {
  seedZone();
  const file = ownPhoto();
  const unhook = killAfterCommitIn(zone);
  const run = coreRun("move", "life/boiler-photo", "shared", "--json");
  unhook();
  expect([run.signalCode, t.has(PAIR_JOURNAL)]).toEqual(["SIGKILL", true]);
  const [own, shared] = [t.head(), zhead()];
  locked(t.vault, () => {});
  expect([t.head(), zhead(), t.has("wiki/life/boiler-photo.md"), zhas("life/boiler-photo.md")]).toEqual([own, shared, false, true]);
  expect([t.has(file), zhas(`_files/${basename(file)}`), t.has(PAIR_JOURNAL), t.has(PAIR_ASIDE)]).toEqual([false, true, false, false]);
});

test("[SZ12][SZ14][SZ17] a photo whose folder cannot be changed shares nothing: its removal is part of the pair, so neither repository moves and no copy is made", () => {
  seedZone();
  const file = ownPhoto();
  const before = [t.head(), zhead()];
  chmodSync(join(t.vault, dirname(file)), 0o555);
  try { expect(() => move(t.vault, { note: "life/boiler-photo", to: "shared", now: NOW })).toThrow(); } finally { chmodSync(join(t.vault, dirname(file)), 0o755); }
  expect([t.head(), zhead(), t.has("wiki/life/boiler-photo.md"), zhas("life/boiler-photo.md")]).toEqual([...before, true, false]);
  expect([t.has(file), zhas(`_files/${basename(file)}`), t.has(PAIR_JOURNAL), ownStatus(), gitOut(zone, "status", "--porcelain")]).toEqual([true, false, false, "", ""]);
});

/** A harvest whose one save wrote a shared note and a private note together, finished: that save's commits in both repositories. */
const mixedHarvest = () => {
  seedZone();
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  const a = harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }, { text: plain("Teeth", `The teeth of ${MARA}.`), area: "health", where: "own" }] });
  if (a.status !== "saved" || !a.commit || !a.zoneCommit) throw new Error(`not saved as a pair: ${JSON.stringify(a)}`);
  const f = finish(h.harvest, { now: NOW });
  expect(f.status).toBe("saved");
  return { vault: a.commit, zone: a.zoneCommit, commits: f.status === "saved" ? f.commits : [] };
};

test("[SZ09][SZ17] a harvest's save into both repositories keeps its pair once published: Undo of its vault commit takes back both notes", () => {
  const pair = mixedHarvest();
  expect(pair.commits).toEqual(expect.arrayContaining([pair.vault, pair.zone]));
  expect([t.has("wiki/health/teeth.md"), zhas("life/boiler.md")]).toEqual([true, true]);
  undo(t.vault, pair.vault);
  expect([t.has("wiki/health/teeth.md"), zhas("life/boiler.md")]).toEqual([false, false]);
});

test("[SZ09][SZ17] a harvest's save into both repositories keeps its pair once published: Undo of its zone commit takes back both notes", () => {
  const pair = mixedHarvest();
  undo(t.vault, pair.zone);
  expect([t.has("wiki/health/teeth.md"), zhas("life/boiler.md")]).toEqual([false, false]);
});

test("[SZ09][SZ22] a harvest's view of the zone holds its files without the sync's repository in _files/, so the sync committing there meanwhile changes nothing the harvest publishes", () => {
  seedZone();
  const files = join(zone, "_files");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, "kept.jpg"), "jpeg bytes");
  // The sync's own file store, a repository of its own with what git keeps in it.
  const sync = (m: string) => { gitOut(files, "add", "-A"); gitOut(files, "-c", "user.name=Hub", "-c", "user.email=hub@example.invalid", "commit", "-q", "--allow-empty", "-m", m); };
  gitOut(files, "init", "-q", "-b", "main");
  sync("files");
  const h = start(t.vault, { now: NOW });
  if (h.status !== "started") throw new Error("not started");
  expect([existsSync(join(h.tree, Z, "_files", "kept.jpg")), existsSync(join(h.tree, Z, "_files", ".git"))]).toEqual([true, false]);
  expect(harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] }).status).toBe("saved");
  sync("meanwhile");
  const meta = gitOut(files, "rev-parse", "HEAD");
  expect(finish(h.harvest, { now: NOW }).status).toBe("saved");
  expect([zhas("life/boiler.md"), gitOut(files, "rev-parse", "HEAD"), gitOut(files, "status", "--porcelain")]).toEqual([true, meta, ""]);
});

test("[SZ10] a link under a folder named like the records names a note first: a shared note linking files/warranty, a private note, is refused and found", () => {
  seedZone();
  mkdirSync(join(t.vault, "wiki", "files"), { recursive: true });
  writeFileSync(join(t.vault, "wiki", "files", "warranty.md"), plain("Warranty", `Of the boiler, for ${MARA}.`));
  const r = refused(t.saveAs({ notes: [{ text: plain("Boiler", "Covered by [[files/warranty]], serviced by [[household/orgs/allsure]]."), area: "life", where: "shared" }] }));
  expect(r.reasons.map((x) => x.code)).toEqual(["SHARED_LINKS_PRIVATE"]);
  byHand("life/car-insurance.md", insurance("Insured by [[household/orgs/allsure]], see [[files/warranty]]."));
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "shared-links-private").map((f) => f.about)).toEqual([["household/life/car-insurance", "files/warranty"]]);
});

test("[SZ22] a shared note that names a private raw record in its Archive section is found and refused, as one naming it in its source", () => {
  seedZone();
  const a = saved(t.saveAs({ notes: [{ text: plain("Letter", `To ${MARA}.`), area: "life", where: "own" }], source: { what: "letter", text: "The boiler letter." } }));
  const record = a.kept[0]!.replace(/\.[^./]*$/, "");
  const r = refused(t.saveAs({ notes: [{ text: plain("Boiler", `Serviced by [[household/orgs/allsure]].\n\n## Archive\n\n- [[${record}]]`), area: "life", where: "shared" }] }));
  expect(r.reasons.map((x) => x.words)).toEqual(["The save would leave a new problem that Vault Check finds: Boiler is shared, but the record it was made from is in your notes."]);
  byHand("life/car-insurance.md", insurance(`Insured by [[household/orgs/allsure]].\n\n## Archive\n\n- [[${record}]]`));
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "shared-private-record").map((f) => f.about)).toEqual([["household/life/car-insurance"]]);
});

test("[SZ30] the split counts the data a link shows and every ID: halves that drop either are refused, naming what they lose", () => {
  seedZone();
  const body = `Premium [[household/orgs/allsure|88 EUR]] a month.\n\nPolicy ID: ABCD-EFGH.\n\nMy own note, for ${MARA}.`;
  saved(t.saveAs({ notes: [{ text: plain("Car policy", body), area: "finances", where: "own" }] }));
  const own = plain("Car policy", `My own note, for ${MARA}. The policy: [[household/finances/car-policy]].`);
  const shared = (b: string) => plain("Car policy", b);
  for (const [s, lost] of [[shared("Premium [[household/orgs/allsure]] a month.\n\nPolicy ID: ABCD-EFGH."), "88, EUR"], [shared("Premium [[household/orgs/allsure|88 EUR]] a month.\n\nPolicy ID: none."), "ABCD-EFGH"]] as const) {
    const r = refusal(() => move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: s, own }, now: NOW })) as SplitRefused;
    expect([r.code, r.lost.join(", ")]).toEqual(["SPLIT_REFUSED", lost]);
    expect(r.message).toContain(`The halves leave out ${lost}`);
  }
  expect(move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: shared("Premium [[household/orgs/allsure|88 EUR]] a month.\n\nPolicy ID: ABCD-EFGH."), own }, now: NOW }).kind).toBe("split");
});

test("[SZ38] Undo of a share under a new name takes the person's own links back to the ID the note had, from the move's receipt", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }] }));
  const r = move(t.vault, { note: "life/boiler", to: "household/life/furnace", now: NOW });
  saved(t.saveAs({ notes: [{ text: plain("Service log", `For ${MARA}, see [[household/life/furnace]].`), area: "life", where: "own" }] }));
  undo(t.vault, r.commit!);
  expect([t.has("wiki/life/boiler.md"), zhas("life/furnace.md")]).toEqual([true, false]);
  expect(t.read("wiki/life/service-log.md")).toContain("[[life/boiler]]");
  expect(check(t.vault, { now: NOW }).findings.filter((f) => f.kind === "broken-link")).toEqual([]);
});

test("[SZ38] removing a shared note a thing names as its owner is never refused: the owner field holds the name in plain words, in the same save", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: note({ type: "person", summary: "Sam, of the household.", tags: ["family"], role: "partner" }, "Sam Okafor", "Insured with [[household/orgs/allsure]]."), where: "shared" }] }));
  saved(t.saveAs({ notes: [{ text: note({ type: "thing", summary: "The bike.", tags: ["home"], kind: "asset", owner: "[[household/people/sam-okafor]]", status: "in use" }, "Bike", `Ridden by Sam, kept by ${MARA}.`), where: "own" }] }));
  saved(t.saveAs({ notes: [{ id: "household/people/sam-okafor", remove: true, yes: true }] }));
  expect([zhas("people/sam-okafor.md"), t.field("wiki/things/bike.md", "owner")]).toEqual([false, ["Sam Okafor"]]);
});

test("[SZ22][SZ08] a shared evergreen document replaced takes its card's place in the zone: card and file there once, the old card archived beside them", () => {
  seedZone();
  const card = (title: string) => note({ type: "document", summary: `${title}.`, tags: ["papers"], owner: "[[household/orgs/allsure]]", issuer: "Allsure", issued: "2024-03-01" }, title, `With [[household/orgs/allsure]], number 7731.`);
  const first = add(t.vault, { parts: [{ file: new TextEncoder().encode("scan"), ext: ".pdf", document: "yes", card: card("Car registration"), evergreen: true, area: "life", where: "shared" }], rulesRead: rulesRead(), now: NOW });
  if (first.status !== "saved" || !("kept" in first)) throw new Error(JSON.stringify(first));
  const next = add(t.vault, { parts: [{ file: new TextEncoder().encode("new scan"), ext: ".pdf", document: "yes", card: card("Car registration 2026"), evergreen: true, where: "shared", replaces: "household/documents/life/car-registration" }], rulesRead: rulesRead(), now: NOW });
  if (next.status !== "saved" || !("kept" in next)) throw new Error(JSON.stringify(next));
  expect(next.kept.map((k) => k.card)).toEqual(["household/documents/life/car-registration"]);
  expect([zread("documents/life/car-registration.md"), readFileSync(join(zone, "documents/life/car-registration.pdf"), "utf8")]).toEqual([expect.stringContaining("# Car registration 2026"), "new scan"]);
  expect([existsSync(join(zone, "household")), t.has("wiki/documents/life/car-registration.md")]).toEqual([false, false]);
  expect(gitOut(zone, "grep", "-l", "replaced_by", "HEAD", "--", "documents").trim()).toMatch(/^HEAD:documents\/archive\/.*car-registration\.md$/);
});

test("[SZ17] Core's MCP server, as it starts, takes back a pair a killed Core left half written, before any call", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", "Serviced by [[household/orgs/allsure]]."), area: "life", where: "own" }] }));
  const before = [t.head(), zhead()];
  const unhook = killAfterCommitIn(t.vault);
  coreRun("move", "life/boiler", "shared", "--json");
  unhook();
  expect(t.has(PAIR_JOURNAL)).toBe(true);
  // The server started and given no call: its input ends at once.
  Bun.spawnSync([process.execPath, CLI, "mcp", "--vault", t.vault], { env: process.env, stdin: new Uint8Array(), stdout: "pipe", stderr: "pipe" });
  expect([t.head(), zhead(), t.has(PAIR_JOURNAL), t.has("wiki/life/boiler.md")]).toEqual([...before, false, true]);
});

test("[X32] Maintenance receipts name each turn's own published changes only: a later turn that ends the run never names the approval an earlier turn published, and its Undo leaves that approval in place", async () => {
  seedZone();
  mkdirSync(join(t.vault, "wiki", "life"), { recursive: true });
  writeFileSync(join(t.vault, "wiki", "life", "boiler.md"), note({ type: "note", tags: ["home"] }, "Boiler", `Of ${MARA}.`));
  mkdirSync(join(t.vault, "raw", "texts"), { recursive: true });
  writeFileSync(join(t.vault, "raw", "texts", "unused.md"), "An unused record.");
  // Two turns, each with its own session and receipts: the first starts the run and approves, the second ends it.
  const receipts = [join(t.s.root, "first.jsonl"), join(t.s.root, "second.jsonl")];
  const [one, two] = receipts.map((r) => new Session(t.vault, () => NOW, r));
  const told = (i: number) => existsSync(receipts[i]!) ? readFileSync(receipts[i]!, "utf8").trim().split("\n").flatMap((l) => JSON.parse(l).commits as string[]) : [];
  const start0 = t.head();
  const started = await one!.call("maintenance", { action: "start" }) as any;
  const proposal = started.proposals.find((p: any) => p.id.endsWith("-unrecord"));
  const answer = await one!.call("maintenance", { action: "answer", run: started.run, judgements: [{ candidate: "note:life/boiler", fields: { summary: "The boiler." } }], answers: [{ proposal: proposal.id, answer: "yes" }] }) as any;
  const approved = answer.stayed.map((c: any) => c.commit as string);
  expect(approved).toHaveLength(1);
  // The first turn: what start committed of the writes around Core, then the approval, nothing else.
  expect(told(0)).toEqual([...gitOut(t.vault, "rev-list", "--reverse", `${start0}..${approved[0]}^`).trim().split("\n").filter(Boolean), ...approved]);
  expect(t.has("raw/texts/unused.md")).toBe(false);
  const ended = await two!.call("maintenance", { action: "end", run: started.run }) as any;
  expect(ended.status).toBe("done");
  // The run's own fixes, beside the approval it reports too, and the Vault Check commit its end made.
  const fixes = (ended.changes.map((c: any) => c.commit).filter(Boolean) as string[]).filter((c) => !approved.includes(c));
  expect([fixes.length, gitOut(t.vault, "log", "-1", "--format=%s").trim()]).toEqual([1, "Vault Check: 0 findings"]);
  // The second turn: exactly those, never the approval's twin the join brought in.
  expect(told(1)).toEqual([...fixes, t.head()]);
  // The second turn's Undo takes back its fixes and leaves the first turn's approval as it was.
  for (const c of [...told(1)].reverse()) undo(t.vault, c, NOW);
  expect(t.read("wiki/life/boiler.md")).not.toContain("The boiler.");
  expect(t.has("raw/texts/unused.md")).toBe(false);
  // The same record kept again and approved again in a later run: a change of its own, in its turn's receipt.
  mkdirSync(join(t.vault, "raw", "texts"), { recursive: true });
  writeFileSync(join(t.vault, "raw", "texts", "unused.md"), "An unused record.");
  writeFileSync(join(t.vault, "wiki", "life", "shed.md"), note({ type: "note", tags: ["home"] }, "Shed", `Of ${MARA}.`));
  receipts.push(join(t.s.root, "third.jsonl"));
  const three = new Session(t.vault, () => NOW, receipts[2]!);
  const again = await three.call("maintenance", { action: "start" }) as any;
  const twice = again.proposals.find((p: any) => p.id.endsWith("-unrecord"));
  const yes = await three.call("maintenance", { action: "answer", run: again.run, judgements: [{ candidate: "note:life/shed", fields: { summary: "The shed." } }], answers: [{ proposal: twice.id, answer: "yes" }] }) as any;
  expect(gitOut(t.vault, "log", "-1", "--format=%B", yes.stayed[0].commit).trim()).toBe(gitOut(t.vault, "log", "-1", "--format=%B", approved[0]).trim());
  // Approved and ended in that one turn: the vault's own commit is told, its twin the join brings in never.
  const done = await three.call("maintenance", { action: "end", run: again.run }) as any;
  expect(done.status).toBe("done");
  const body = (c: string) => gitOut(t.vault, "log", "-1", "--format=%B", c).trim();
  const same = gitOut(t.vault, "rev-list", "--no-merges", "HEAD").trim().split("\n").filter((c) => body(c) === body(yes.stayed[0].commit));
  expect(same.length).toBeGreaterThan(2);
  expect(told(2).filter((c) => same.includes(c))).toEqual([yes.stayed[0].commit]);
}, 60_000);

// One mixed note, as a model would split it: what code checks is the numbers and IDs, tables and block marks alone.
const MIXED = [
  "Status: active, I want to cancel it",
  "Called at 10:30, they agreed to pay, and I was rude to them.",
  `Doctor for the claim: ${MARA}`,
  "Premium: 320 EUR a month",
  "Insurer: [[household/orgs/allsure]]",
  "Note: my premium rises in 2027.",
  "**Policy ID:** abcd-efgh",
  "Booking XkQpRt-WzYv",
].join("\n\n");
const mixed = { summary: "Car policy with Allsure and my claim history.", tags: ["car-insurance", "claims"], updated: "2026-11-01" };

test("[SZ30] ordinary splits pass: each half its own summary, a bumped updated, new tags, a link written as plain words or with its label, label lines reworded, and mixed lines divided", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Car policy", MIXED, mixed), area: "finances", where: "own" }] }));
  const shared = plain("Car policy", [
    "Status: active",
    "Called at 10:30, they agreed to pay.",
    "Doctor for the claim: Mara Lind",
    "The premium is 320 EUR a month.",
    "Insurer: [[household/orgs/allsure|Allsure]]",
    "Note: Sam's premium rises in 2027.",
    "Policy ID: abcd-efgh.",
    "Booking XkQpRt-WzYv",
  ].join("\n\n"), { summary: "The household's car policy with Allsure.", tags: ["insurance"], updated: "2026-12-06" });
  // Both halves may keep a number: the premium stays on the own half too.
  const own = plain("Car policy", `I want to cancel it, and I was rude to them. Premium: 320 EUR a month. See [[household/finances/car-policy]].`, { summary: "My claim history on the car policy.", tags: ["insurance"], updated: "2026-11-01" });
  expect(move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared, own }, now: NOW }).kind).toBe("split");
  expect([zread("finances/car-policy.md"), t.read("wiki/finances/car-policy.md")]).toEqual([shared, own]);
});

test("[SZ30] a split refused says what it loses or adds: a number or ID the halves drop, one they invent, a field's number, and a table divided", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Car policy", `${MIXED}\n\n| Month | Paid |\n|---|---|\n| Jan | 320 |`, { ...mixed, summary: "Car policy 4471-A with Allsure and my claim history." }), area: "finances", where: "own" }] }));
  const own = `I want to cancel it. See [[household/finances/car-policy]].`;
  const go = (body: string, fields: Record<string, string | string[]> = { ...mixed, summary: "Car policy 4471-A with Allsure and my claim history." }) => refusal(() => move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: plain("Car policy", body, fields), own: plain("Car policy", own, mixed) }, now: NOW })) as SplitRefused;
  const table = "| Month | Paid |\n|---|---|\n| Jan | 320 |";
  const r1 = go(`${MIXED.replace("Booking XkQpRt-WzYv", "Booking none").replace("10:30", "10:45")}\n\n${table}`);
  expect([r1.code, r1.lost, r1.fewer, r1.added, r1.divided, r1.unlinked]).toEqual(["SPLIT_REFUSED", ["10:30", "XkQpRt-WzYv"], [], ["10:45"], false, false]);
  expect(r1.message).toBe("The halves leave out 10:30, XkQpRt-WzYv: each number and ID of the note stays in at least one half. The halves add 10:45, which the note does not hold. Nothing was moved.");
  expect(go(`${MIXED}\n\n${table}`, mixed).lost).toEqual(["4471-A"]);
  const r2 = go(`${MIXED}\n\n| Month | Paid |\n|---|---|\n\n| Jan | 320 |`);
  expect([r2.divided, r2.message]).toEqual([true, expect.stringContaining("the table under | Month | Paid |")]);
  // An own half with every number but no link to the shared half.
  const r3 = refusal(() => move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: plain("Car policy", `${MIXED}\n\n${table}`, { ...mixed, summary: "Car policy 4471-A with Allsure and my claim history." }), own: plain("Car policy", "I want to cancel it.", mixed) }, now: NOW })) as SplitRefused;
  expect([r3.code, r3.lost, r3.added, r3.divided, r3.unlinked, r3.message]).toEqual(["SPLIT_REFUSED", [], [], false, true, "The own half links the shared half, [[household/finances/car-policy]]. Nothing was moved."]);
  expect(zhas("finances/car-policy.md")).toBe(false);
});

test("[SZ30] the split's data: numbers and IDs of the body and fields, a link's shown words among them, but not source or updated; tables and block marks whole", () => {
  const data = noteData("---\nsource: \"[[raw/2025-letter]]\"\nupdated: 2026-11-01\ntags: [car]\npolicy: AB-12\n---\n# Car 2025\n\n> - **Policy ID:** [[policies/cover-7|abcd__efgh]] ^f1a2b3\nPaid 88 EUR to AbCd-EfGh, long-term.\n\n| Year | Paid |\n|---|---|\n| 2025 | 88 |");
  expect([[...data.fields], [...data.body]]).toEqual([[["AB-12", 1]], [["2025", 2], ["ID", 1], ["f1a2b3", 1], ["88", 2], ["EUR", 1], ["AbCd-EfGh", 1]]]);
  expect([...data.once.keys()]).toEqual(["^f1a2b3", "table | Year | Paid |\n|---|---|\n| 2025 | 88 |"]);
});

test("[SZ30] a field's number counts once and the body's as often as the body holds it: new summaries that drop a restated ID pass, and a refusal names the counts it compared", () => {
  seedZone();
  const body = `Policy 4471-A, premium 320 EUR.\n\nPaid 320 EUR in January. My own claim 88 for ${MARA}.`;
  saved(t.saveAs({ notes: [{ text: plain("Car policy", body, { summary: "Car policy 4471-A with Allsure." }), area: "finances", where: "own" }] }));
  const own = (b: string, summary = "My claim on the car policy.") => plain("Car policy", `${b} See [[household/finances/car-policy]].`, { summary });
  const shared = (b: string, summary = "The household's car policy.") => plain("Car policy", b, { summary });
  const split = (s: string, o: string) => ({ note: "finances/car-policy", to: "shared", split: { shared: s, own: o }, now: NOW });
  // The body's 320 twice, kept once: the counts compared, never "left out".
  const r = refusal(() => move(t.vault, split(shared("Policy 4471-A, premium 320 EUR, paid in January."), own(`My own claim 88 for ${MARA}.`)))) as SplitRefused;
  expect([r.code, r.lost, r.fewer, r.added]).toEqual(["SPLIT_REFUSED", [], [{ value: "320", note: 2, halves: 1 }, { value: "EUR", note: 2, halves: 1 }], []]);
  expect(r.message).toBe("The halves hold 320 1 of the 2 times, EUR 1 of the 2 times the note's body does: each number and ID stays as often as the body holds it. Nothing was moved.");
  // An ID only the summary held, gone from both: left out.
  saved(t.saveAs({ notes: [{ text: plain("Bike policy", `Bike policy for ${MARA}.`, { summary: "Bike policy 77-B." }), area: "finances", where: "own" }] }));
  const r2 = refusal(() => move(t.vault, { note: "finances/bike-policy", to: "shared", split: { shared: plain("Bike policy", "Bike policy."), own: plain("Bike policy", `Mine, for ${MARA}. See [[household/finances/bike-policy]].`) }, now: NOW })) as SplitRefused;
  expect([r2.lost, r2.fewer]).toEqual([["77-B"], []]);
  expect(r2.message).toStartWith("The halves leave out 77-B:");
  // Each half its own summary, neither naming 4471-A, the body line kept word for word in the shared half.
  expect(move(t.vault, split(shared("Policy 4471-A, premium 320 EUR.\n\nPaid 320 EUR in January."), own(`My own claim 88 for ${MARA}.`))).kind).toBe("split");
});

test("[SZ30] a half's summary never stands in for a body line: a dose or a deductible dropped while the summary restates its number is refused; a body value moved into a field still counts", () => {
  seedZone();
  const keep = (id: string, body: string, summary?: string) => saved(t.saveAs({ notes: [{ text: plain(id, `${body}\n\nFor ${MARA}.`, summary ? { summary } : {}), area: "health", where: "own" }] }));
  const own = (id: string, extra: Record<string, string> = {}) => plain(id, `Mine, for ${MARA}. See [[household/health/${id}]].`, extra);
  const split = (id: string, shared: string, extra: Record<string, string> = {}, ownExtra: Record<string, string> = {}) =>
    ({ note: `health/${id}`, to: "shared", split: { shared: plain(id, shared, extra), own: own(id, ownExtra) }, now: NOW });
  keep("dose", "- Dose 20 mg in the morning\n- Dose 20 mg in the evening", "Takes 20 mg.");
  const dose = refusal(() => move(t.vault, split("dose", "- Dose 20 mg in the morning", { summary: "Takes 20 mg." }))) as SplitRefused;
  expect([dose.lost, dose.fewer]).toEqual([[], [{ value: "20", note: 2, halves: 1 }]]);
  keep("cover", "Premium 320 EUR a month.\n\nDeductible 320 EUR.", "Car policy, premium 320 EUR.");
  const cover = refusal(() => move(t.vault, split("cover", "Premium 320 EUR a month.", { summary: "Premium 320 EUR a month." }))) as SplitRefused;
  expect([cover.lost, cover.fewer]).toEqual([[], [{ value: "320", note: 2, halves: 1 }, { value: "EUR", note: 2, halves: 1 }]]);
  // Both halves' summaries restate it and neither body keeps a line: the counts name the bodies alone.
  const both = refusal(() => move(t.vault, split("cover", "Car policy.", { summary: "Premium 320 EUR a month." }, { summary: "My 320 EUR policy." }))) as SplitRefused;
  expect([both.lost, both.fewer]).toEqual([[], [{ value: "320", note: 2, halves: 0 }, { value: "EUR", note: 2, halves: 0 }]]);
  keep("card", "Policy AB-12.");
  expect(move(t.vault, split("card", "Policy card.", { policy: "AB-12" })).kind).toBe("split");
  expect(zread("health/card.md")).toContain(`policy: "AB-12"`);
});

test("[SZ30] only a run with a digit counts as added: a name, a unit or a label the rewording brings passes; a dropped two-capital ID and an added date are refused", () => {
  seedZone();
  const body = `Insurer: Allsure, on the phone. Premium 320 €.\n\n**Kundennummer:** abcd-efgh\n\nBooking XkQpRt-WzYv. Mine, for ${MARA}.`;
  saved(t.saveAs({ notes: [{ text: plain("Car policy", body), area: "finances", where: "own" }] }));
  const own = plain("Car policy", `Mine, for ${MARA}. See [[household/finances/car-policy]].`);
  const go = (b: string) => move(t.vault, { note: "finances/car-policy", to: "shared", split: { shared: plain("Car policy", b), own }, now: NOW, dryRun: true });
  const reworded = "Insurer: Allsure GmbH (AOK), on WhatsApp. Premium 320 EUR.\n\nCustomer ID: abcd-efgh\n\nBooking XkQpRt-WzYv.";
  expect(go(reworded).status).toBe("plan");
  const lost = refusal(() => go(reworded.replace("Booking XkQpRt-WzYv.", "Booking none."))) as SplitRefused;
  expect([lost.lost, lost.added]).toEqual([["XkQpRt-WzYv"], []]);
  // A stamp the model writes itself adds the time it guessed: Core writes that stamp, never the model (SZ37).
  const stamped = refusal(() => go(`${reworded} (said 2026-11-12 09:30 by Sam Okafor)`)) as SplitRefused;
  expect([stamped.lost, stamped.added]).toEqual([[], ["2026-11-12", "09:30"]]);
});

test("[SZ37][SZ30] a split's told lines carry who said them and when, from the vault's person and clock as Save writes them; no person, or a line the shared half lacks, is refused for that", () => {
  seedZone();
  const body = `Sam Okafor starts at the bakery in March.\n\n| Who | Job |\n|---|---|\n| Sam Okafor | baker |\n\nMine, for ${MARA}.`;
  saved(t.saveAs({ notes: [{ text: plain("Sam's job", body), area: "life", where: "own" }] }));
  const shared = plain("Sam's job", "Sam Okafor starts at the bakery in March.\n\n| Who | Job |\n|---|---|\n| Sam Okafor | baker |");
  const own = plain("Sam's job", `Mine, for ${MARA}. See [[household/life/sam-s-job]].`);
  const go = (told: string[]) => move(t.vault, { note: "life/sam-s-job", to: "shared", split: { shared, own, told }, now: NOW });
  const missing = refusal(() => go(["Sam Okafor starts at the bakery in April."])) as MoveRefused;
  expect([missing.code, missing.why]).toEqual(["MOVE_REFUSED", "told-missing"]);
  const settings = JSON.parse(t.read(".imprnt/settings.json"));
  writeFileSync(join(t.vault, ".imprnt/settings.json"), JSON.stringify({ ...settings, person: undefined }));
  const nobody = refusal(() => go(["Sam Okafor starts at the bakery in March."])) as MoveRefused;
  expect([nobody.code, nobody.why]).toEqual(["MOVE_REFUSED", "told-no-person"]);
  writeFileSync(join(t.vault, ".imprnt/settings.json"), JSON.stringify(settings, null, 2) + "\n");
  expect(go(["Sam Okafor starts at the bakery in March.", "| Sam Okafor | baker |"]).kind).toBe("split");
  expect(zread("life/sam-s-job.md")).toBe(plain("Sam's job", "Sam Okafor starts at the bakery in March. (said 2026-11-12 10:00 by Mara Lind)\n\n| Who | Job |\n|---|---|\n| Sam Okafor | baker (said 2026-11-12 10:00 by Mara Lind) |"));
});

test("[SZ37] a split's told lines are looked for in the body alone, and a line that carries a stamp already keeps it, named with or without it", () => {
  seedZone();
  const facts = [
    "Sam Okafor is pregnant. (said 2026-11-01 08:00 by Mara Lind)",
    "- Sam's dose: 75 mg (said 2026-11-01 by Dr Rossi) ^f1a2b3c",
    "| Who | Job |\n|---|---|\n| Sam Okafor | baker (said 2026-11-01 08:00 by Mara Lind) |",
    "Sam Okafor starts in March.",
  ].join("\n\n");
  t.saveHeld({ notes: [{ text: plain("Sam's news", `${facts}\n\nMine, for ${MARA}.`), area: "life", where: "own" }] });
  const shared = plain("Sam's news", facts);
  const own = plain("Sam's news", `Mine, for ${MARA}. See [[household/life/sam-s-news]].`);
  const go = (told: string[]) => move(t.vault, { note: "life/sam-s-news", to: "shared", split: { shared, own, told }, now: NOW });
  // A frontmatter line named as told is no line of the body: refused, nothing written into the frontmatter.
  const front = refusal(() => go([shared.split("\n").find((l) => l.startsWith("type:"))!])) as MoveRefused;
  expect([front.code, front.why]).toEqual(["MOVE_REFUSED", "told-missing"]);
  expect(go([
    "Sam Okafor is pregnant. (said 2026-11-01 08:00 by Mara Lind)",
    "- Sam's dose: 75 mg (said 2026-11-01 by Dr Rossi) ^f1a2b3c",
    "| Sam Okafor | baker |",
    "Sam Okafor starts in March.",
  ]).kind).toBe("split");
  expect(zread("life/sam-s-news.md")).toBe(shared.replace("Sam Okafor starts in March.", "Sam Okafor starts in March. (said 2026-11-12 10:00 by Mara Lind)"));
});

test("[SZ37][SZ30] a split's shared half keeps a stamp only where the note held it on that line: one the model typed from the note's own date, told or not, or a stamped line reworded, is refused and nothing moves", () => {
  seedZone();
  t.saveHeld({ notes: [{ text: plain("Sam's news", `Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant.\n\nSam Okafor moves out. (said 2026-11-01 08:00 by Mara Lind)\n\nMine, for ${MARA}.`), area: "life", where: "own" }] });
  const own = plain("Sam's news", `Mine, for ${MARA}. See [[household/life/sam-s-news]].`);
  const go = (body: string, told: string[]) => move(t.vault, { note: "life/sam-s-news", to: "shared", split: { shared: plain("Sam's news", body), own, told }, now: NOW });
  const before = [t.commits(), zhead()];
  // Every digit of the typed stamp is in the note, so only the stamp's own check stops it.
  const typed = refusal(() => go("Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant. (said 2026-11-01 08:00 by Sam Okafor)\n\nSam Okafor moves out. (said 2026-11-01 08:00 by Mara Lind)", ["Sam Okafor is pregnant."])) as MoveRefused;
  expect([typed.code, typed.why]).toEqual(["MOVE_REFUSED", "stamp-typed"]);
  expect(typed.message).toBe(`The line "Sam Okafor is pregnant. (said 2026-11-01 08:00 by Sam Okafor)" carries who said it and when, which no note held on that line: the vault writes that mark, never the model. Give the line without it, or keep the line the note held word for word. Nothing was moved.`);
  // Named as told or not, the same.
  const quiet = refusal(() => go("Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant. (said 2026-11-01 08:00 by Sam Okafor)\n\nSam Okafor moves out. (said 2026-11-01 08:00 by Mara Lind)", [])) as MoveRefused;
  expect([quiet.why, quiet.message]).toEqual(["stamp-typed", typed.message]);
  const reworded = refusal(() => go("Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant.\n\nSam moves out. (said 2026-11-01 08:00 by Mara Lind)", ["Sam moves out."])) as MoveRefused;
  expect(reworded.why).toBe("stamp-typed");
  expect((refusal(() => go("Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant.\n\nSam moves out. (said 2026-11-01 08:00 by Mara Lind)", [])) as MoveRefused).why).toBe("stamp-typed");
  // A stamp whose opening shows only with the strike marks inside it taken off, as every reader takes them off.
  expect((refusal(() => go("Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant. (sa~~id 2026-11-01 08:00 by Sam Okafor)", [])) as MoveRefused).why).toBe("stamp-typed");
  expect([t.commits(), zhead(), zhas("life/sam-s-news.md")]).toEqual([...before, false]);
  // Kept word for word, the held stamp stays as it is and the fresh line gets the vault's.
  const kept = "Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant.\n\nSam Okafor moves out. (said 2026-11-01 08:00 by Mara Lind)";
  expect(go(kept, ["Sam Okafor is pregnant.", "Sam Okafor moves out."]).kind).toBe("split");
  expect(zread("life/sam-s-news.md")).toBe(plain("Sam's news", kept.replace("pregnant.", "pregnant. (said 2026-11-12 10:00 by Mara Lind)")));
});

test("[SZ37][SZ30] a split's own half keeps a stamp only where the note held it on that line, as the shared half does: a typed one is refused and nothing moves", () => {
  seedZone();
  const held = "Sam Okafor moves out. (said 2026-11-01 08:00 by Mara Lind)";
  t.saveHeld({ notes: [{ text: plain("Sam's news", `Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant.\n\n${held}\n\nMine, for ${MARA}.`), area: "life", where: "own" }] });
  const shared = plain("Sam's news", "Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant.");
  const go = (own: string) => move(t.vault, { note: "life/sam-s-news", to: "shared", split: { shared, own: plain("Sam's news", `Mine, for ${MARA}. See [[household/life/sam-s-news]].\n\n${own}`) }, now: NOW });
  const before = [t.commits(), zhead(), t.read("wiki/life/sam-s-news.md")];
  const typed = refusal(() => go("- Sam Okafor is pregnant. (said 2026-11-01 08:00 by Lee Brandt)")) as MoveRefused;
  expect([typed.why, typed.message]).toEqual(["stamp-typed", `The line "- Sam Okafor is pregnant. (said 2026-11-01 08:00 by Lee Brandt)" carries who said it and when, which no note held on that line: the vault writes that mark, never the model. Give the line without it, or keep the line the note held word for word. Nothing was moved.`]);
  expect([t.commits(), zhead(), t.read("wiki/life/sam-s-news.md"), zhas("life/sam-s-news.md")]).toEqual([...before, false]);
  // The note's own stamped line, kept word for word, stays with its stamp.
  expect(go(held).kind).toBe("split");
  expect(t.read("wiki/life/sam-s-news.md")).toContain(`\n${held}`);
});

test("[SZ37][SZ30] a split's shared half keeps a stamped line another note of the vault holds word for word; the same stamp on other words is refused", () => {
  seedZone();
  const held = "Sam Okafor is pregnant. (said 2026-11-01 08:00 by Sam Okafor)";
  t.saveHeld({ notes: [{ text: plain("Sam's call", `Mine, for ${MARA}.\n\n${held}`), area: "life", where: "own" }] });
  saved(t.saveAs({ notes: [{ text: plain("Sam's news", `Visit on 2026-11-01 at 08:00.\n\nSam Okafor is pregnant.\n\nMine, for ${MARA}.`), area: "life", where: "own" }] }));
  const own = plain("Sam's news", `Mine, for ${MARA}. See [[household/life/sam-s-news]].`);
  const go = (line: string) => move(t.vault, { note: "life/sam-s-news", to: "shared", split: { shared: plain("Sam's news", `Visit on 2026-11-01 at 08:00.\n\n${line}`), own }, now: NOW });
  expect((refusal(() => go("Sam Okafor is pregnant soon. (said 2026-11-01 08:00 by Sam Okafor)")) as MoveRefused).why).toBe("stamp-typed");
  expect(go(held).kind).toBe("split");
  expect(zread("life/sam-s-news.md")).toContain(`\n${held}\n`);
});

test("[SZ37][SZ30] a CRLF note's stamped line kept in an LF shared half is the line the note held: the split goes through with its stamp", () => {
  seedZone();
  const stamped = "Sam Okafor is pregnant. (said 2026-11-01 08:00 by Lee Brandt)";
  saved(t.saveAs({ notes: [{ text: plain("Sam's news", `See [[household/life/car-insurance]].\n\nSam Okafor is pregnant.\n\nMine, for ${MARA}.`), area: "life", where: "own" }] }));
  // The person's editor saves the note with CRLF and the stamp a member's word carried.
  const path = join(t.vault, "wiki/life/sam-s-news.md");
  writeFileSync(path, readFileSync(path, "utf8").replace("Sam Okafor is pregnant.", stamped).replace(/\n/g, "\r\n"));
  gitOut(t.vault, "commit", "-qam", "by hand");
  const shared = plain("Sam's news", `See [[household/life/car-insurance]].\n\n${stamped}`);
  const own = plain("Sam's news", `Mine, for ${MARA}. See [[household/life/sam-s-news]].`);
  expect(move(t.vault, { note: "life/sam-s-news", to: "shared", split: { shared, own }, now: NOW }).kind).toBe("split");
  expect(zread("life/sam-s-news.md")).toBe(shared);
});

test("[SZ30][SZ14] every refused move says its own reason by a code a program reads: a split asked as a move back, a place taken or the zone's own, a note there already", () => {
  seedZone();
  saved(t.saveAs({ notes: [{ text: plain("Boiler", `The boiler of ${MARA}.`), area: "life", where: "own" }] }));
  const why = (req: Parameters<typeof move>[1]) => { const e = refusal(() => move(t.vault, { now: NOW, ...req })) as MoveRefused; return [e.code, e.why]; };
  expect(why({ note: "life/boiler", to: "own", split: { shared: plain("Boiler"), own: plain("Boiler") } })).toEqual(["MOVE_REFUSED", "split-not-shared"]);
  expect(why({ note: "life/boiler", to: "household/life/car-insurance" })).toEqual(["MOVE_REFUSED", "taken"]);
  expect(why({ note: "life/boiler", to: "household/_raw/boiler" })).toEqual(["MOVE_REFUSED", "reserved"]);
  expect(why({ note: "household/life/car-insurance", to: "shared" })).toEqual(["MOVE_REFUSED", "there"]);
});

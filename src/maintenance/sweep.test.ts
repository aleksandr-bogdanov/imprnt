import { permissions } from "../test-permissions.ts";
import { Session } from "../mcp/session.ts";
import { gitOut } from "../test-scratch.ts";
import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { check } from "../check/check.ts";
import { add } from "../documents/add.ts";
import { remove } from "../documents/use.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { MARA, note, NOW, plain } from "../save/test-vault.ts";
import { walk } from "../vault/records.ts";
import { vaultBytes } from "../vault/test-bytes.ts";
import { endRun } from "./run.ts";
import { useMaintenance } from "./test-maintenance.ts";

const k = useMaintenance();

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const stamp = () => rulesStamp(readRules(k.t.vault));
const card = (title: string) =>
  note({ type: "document", summary: `${title}.`, tags: ["papers"], owner: MARA, issuer: "City of Lindau", issued: "2024-03-01" }, title, `Of ${MARA}. Number C4X9-81273.`);

/** Runs with git dating the commits it makes `days` ago. */
function dated<T>(days: number, run: () => T): T {
  process.env.GIT_COMMITTER_DATE = ago(days).toISOString();
  try { return run(); } finally { delete process.env.GIT_COMMITTER_DATE; }
}

/** Keeps a document 200 days ago, its file written then too, so only when a record last named it can keep it. */
function keepDocument(title: string, bytes: string): { card: string; file: string } {
  const a = dated(200, () => add(k.t.vault, { parts: [{ file: new TextEncoder().encode(bytes), ext: ".jpg", document: "yes", card: card(title), area: "life" }], rulesRead: stamp(), now: NOW }));
  if (a.status !== "saved" || !("kept" in a)) throw new Error(JSON.stringify(a));
  const kept = a.kept[0]!;
  utimesSync(join(k.t.vault, kept.file), ago(200), ago(200));
  return kept;
}

/** Deletes a document's card in a commit git dates `days` ago: the last time a record named its file. */
function deleteCard(id: string, days: number): void {
  dated(days, () => expect(remove(k.t.vault, { id, yes: true, rulesRead: stamp(), now: NOW }).status).toBe("saved"));
}

test("[DC02][VU12] two document cards that share a name are never merged: the pair is listed, and each card keeps its own file", () => {
  const add2 = (title: string, bytes: string) => {
    const a = add(k.t.vault, { parts: [{ file: new TextEncoder().encode(bytes), ext: ".jpg", document: "yes", card: card(title), area: "life" }], rulesRead: stamp(), now: NOW });
    if (a.status !== "saved" || !("kept" in a)) throw new Error(JSON.stringify(a));
    // The other name both cards share is written by hand, around the tools.
    const kept = a.kept[0]!;
    k.put(`wiki/${kept.card}.md`, k.t.read(`wiki/${kept.card}.md`).replace("\nsummary:", "\naliases: [Warranty]\nsummary:"));
    return kept;
  };
  const original = add2("Warranty original", "original bytes");
  const scan = add2("Warranty scan", "scan bytes");
  const s = k.start();
  expect(s.candidates.filter((c) => c.notes.some((n) => n.id === original.card) && c.notes.some((n) => n.id === scan.card))).toEqual([]);
  expect(s.listed.filter((l) => l.about.includes(original.card) && l.about.includes(scan.card))).toHaveLength(1);
  k.done(k.end(s));
  expect(k.t.has(`wiki/${original.card}.md`)).toBe(true);
  expect(k.t.has(`wiki/${scan.card}.md`)).toBe(true);
});

test("[VU37][DC22][IG35] the sweep counts from when a record last named a file, read from git: every reference counts, a path into the vault too, and a file no record ever named is never swept, whatever its date", () => {
  const recent = keepDocument("Recent", "recent bytes");
  const old = keepDocument("Old", "old bytes");
  expect(statSync(join(k.t.vault, old.file)).mode & 0o777).toBe(0o444);
  const inBody = keepDocument("Body", "body bytes");
  const byPath = keepDocument("Path", "path bytes");
  k.put("wiki/life/where.md", note({ type: "note", summary: "Where the scan is.", tags: ["home"] }, "Where", `The scan is ${inBody.file}. ${MARA}`));
  k.put("raw/texts/2026-11-01-list-aaaaaa.md", `Kept at ${k.t.vault}/${byPath.file}\n`);
  deleteCard(recent.card, 5);
  deleteCard(old.card, 40);
  for (const c of [inBody.card, byPath.card]) deleteCard(c, 40);
  k.put("files/2026/11/stray-bbbbbb.bin", "never named");
  k.put("files/2026/11/fresh-cccccc.bin", "never named, new");
  utimesSync(join(k.t.vault, "files/2026/11/stray-bbbbbb.bin"), new Date(2020, 2, 1), new Date(2020, 2, 1));
  // A file once named and named no more waits for the sweep, and Vault Check reports nothing about it.
  expect(check(k.t.vault).findings.filter((f) => [recent.file, old.file].some((p) => f.about.includes(p)))).toEqual([]);
  const s = k.start(new Date());
  // A file a record names is never swept, so no removal of one is even tried.
  expect(s.refused).toEqual([]);
  // The sweep needs no yes: its removals are no proposals.
  expect(s.proposals.map((p) => p.what)).toEqual(["remove the raw record 2026-11-01-list-aaaaaa.md"]);
  expect(s.fixed.map((f) => f.key).sort()).toEqual([`sweep:${old.file}`]);
  expect(k.t.has(old.file)).toBe(true);
  const end = k.done(endRun(s.run, { now: new Date() }));
  expect(end.changes.map((c) => c.what)).toContain(`removed ${old.file.split("/").pop()}, which no record has named for 30 days`);
  const left = walk(k.t.vault, "files");
  for (const kept of [recent.file, inBody.file, byPath.file, "files/2026/11/fresh-cccccc.bin", "files/2026/11/stray-bbbbbb.bin"]) expect(left).toContain(kept);
  expect(left).not.toContain(old.file);
  // A file put in by hand that no record ever named stays reported until a card names it or the person removes it.
  expect(check(k.t.vault).findings.filter((f) => f.kind === "file-unnamed").map((f) => f.about[0])).toEqual(["files/2026/11/fresh-cccccc.bin", "files/2026/11/stray-bbbbbb.bin"]);
}, 60_000);

test("[VU37][DC22][DC26] the sweep reads only files/: an evergreen file is never swept, one deleted left with its card, and the archive copy a switch to evergreen leaves is held by the fingerprint its card keeps", () => {
  const evergreen = (title: string, bytes: string) => dated(200, () => add(k.t.vault, { parts: [{ file: new TextEncoder().encode(bytes), ext: ".jpg", document: "yes", evergreen: true, card: card(title), area: "life" }], rulesRead: stamp(), now: NOW }));
  expect(evergreen("Passport", "passport bytes").status).toBe("saved");
  expect(evergreen("Visa", "visa bytes").status).toBe("saved");
  deleteCard("documents/life/visa", 40);
  expect(k.t.has("wiki/documents/life/visa.jpg")).toBe(false);
  const lease = keepDocument("Lease", "lease bytes");
  dated(40, () => expect(add(k.t.vault, { parts: [{ file: new TextEncoder().encode("lease bytes"), ext: ".jpg", document: "yes", evergreen: true, card: card("Lease"), area: "life" }], rulesRead: stamp(), now: NOW }).status).toBe("saved"));
  expect(k.t.has("wiki/documents/life/lease.jpg")).toBe(true);
  // An archive original whose card was deleted 40 days ago is due, and it is the only file swept.
  const due = keepDocument("Payslip", "payslip bytes");
  deleteCard(due.card, 40);
  const s = k.start(new Date());
  expect(s.fixed.filter((f) => f.key.startsWith("sweep:")).map((f) => f.key)).toEqual([`sweep:${due.file}`]);
  k.done(endRun(s.run, { now: new Date() }));
  expect(k.t.has("wiki/documents/life/passport.jpg")).toBe(true);
  expect(k.t.has("wiki/documents/life/lease.jpg")).toBe(true);
  expect(walk(k.t.vault, "files")).toEqual([lease.file]);
}, 60_000);

/** Commits what is in the vault now as a commit git dates `days` ago. */
function commitAgo(days: number): void {
  const env = { ...process.env, GIT_COMMITTER_DATE: ago(days).toISOString(), GIT_AUTHOR_DATE: ago(days).toISOString() };
  for (const args of [["add", "-A"], ["commit", "-q", "-m", "by hand"]]) expect(spawnSync("git", ["-C", k.t.vault, ...args], { env }).status).toBe(0);
}

/** Names a person or a program gives a file: spaces, commas, parentheses, accents, and one name another starts with. */
const bytesByName = new Map<string, string>();
const fingerprinted = (name: string) => {
  const bytes = `bytes of ${name}`;
  const kept = name.replace(/(\.[^.]+)$/, `-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}$1`);
  bytesByName.set(kept, bytes);
  return kept;
};
const NAMES = ['Tax return.pdf', 'Meeting ‘final’.md', "Scan.pdf", "Scan.pdf, old", "Tax return (2025).pdf", "Café menu é.jpg", "plan, final v2.png", "Rechnung März.pdf", "IMG 0042 (1).HEIC", "Meeting notes.txt"];

/** The ways a record holds a file's name, each where it sits: a note's text, its summary or a raw record. */
const spellings = [(s: string) => s, encodeURI, encodeURIComponent,
  (s: string) => JSON.stringify(s).slice(1, -1).replaceAll("/", "\\/")];

const FORMS: ((path: string, name: string) => { note?: string; summary?: string; raw?: string })[] = [
  ...spellings.map((spell) => (p: string) => ({ note: `[scan](${spell(p).toUpperCase()})` })),
  (p) => ({ note: `Kept as [[${p}]].` }),
  (p) => ({ note: `[page two](${p}#page=2) and [[${p}#page=3]]` }),
  (p) => ({ note: `See [[${p}|the scan]].` }),
  (p) => ({ summary: `The scan is ${p}.` }),
  (p) => ({ note: "```\n[[" + p + "]]\n```" }),
  (p) => ({ raw: `Transcript: it is ${p}\n` }),
  (_, n) => ({ note: `The file ${n.toUpperCase()} is in the drawer.` }),
  (p) => ({ raw: `Kept at ${k.t.vault}/${p}\n` }),
  // The link to it changed to a longer name that holds it.
  (p) => { k.put(`${p}, old`, k.t.read(p)); return { note: `Now [[${p}, old]].` }; },
];

const cardOf = (path: string, title: string) => note({ type: "document", summary: `${title}.`, tags: ["papers"], file: `[[${path}]]` }, title, `Of ${MARA}.`);

for (const [group, forms] of [FORMS.slice(0, 5), FORMS.slice(5)].entries())
test(`[VU37][VC39][DC22] the sweep removes only what a card's field named, and anything that holds the name keeps it: generated forms ${group}`, () => {
  const path = (name: string) => `files/2026/11/${name}`;
  // Every name in every form, each file once named by a card's field; and the same names that nothing holds now, of
  // which a card named some long ago, some lately, and none the ones a note named once in prose.
  const held = [...NAMES, "Plan revised.pdf"].flatMap((n) => forms.map((form, j) => ({ name: fingerprinted(`${j} ${n}`), form })));
  const sets = { gone: NAMES.map((n) => fingerprinted(`gone ${n}`)), recent: NAMES.map((n) => fingerprinted(`recent ${n}`)), byHand: NAMES.map((n) => `by hand ${n}`) };
  const card = (name: string, i: number, set: string) => k.put(`wiki/documents/life/${set}-${i}.md`, cardOf(path(name), `Card ${set} ${i}`));
  held.forEach(({ name }, i) => card(name, i, "held"));
  sets.gone.forEach((n, i) => card(n, i, "gone"));
  sets.recent.forEach((n, i) => card(n, i, "recent"));
  // A note names each file put in by hand once; one names only the longer of the two names that start alike.
  sets.byHand.forEach((n, i) => { if (n !== "by hand Scan.pdf") k.put(`wiki/life/by-hand-${i}.md`, plain(`By hand ${i}`, `Once ${path(n)}. ${MARA}`)); });
  for (const n of [...held.map((h) => h.name), ...Object.values(sets).flat()]) k.put(path(n), bytesByName.get(n) ?? `bytes of ${n}`);
  commitAgo(200);
  held.forEach(({ name, form }, i) => {
    rmSync(join(k.t.vault, `wiki/documents/life/held-${i}.md`));
    const h = form(path(name), name);
    if (h.note !== undefined || h.summary !== undefined) k.put(`wiki/life/holds-${i}.md`, note({ type: "note", summary: h.summary ?? `Where file ${i} is.`, tags: ["home"] }, `Holds ${i}`, `${h.note ?? ""} ${MARA}`));
    if (h.raw !== undefined) k.put(`raw/transcripts/2026-11-01-holds-${i}.md`, h.raw);
  });
  sets.gone.forEach((_, i) => rmSync(join(k.t.vault, `wiki/documents/life/gone-${i}.md`)));
  sets.byHand.forEach((n, i) => { if (n !== "by hand Scan.pdf") rmSync(join(k.t.vault, `wiki/life/by-hand-${i}.md`)); });
  commitAgo(40);
  sets.recent.forEach((_, i) => rmSync(join(k.t.vault, `wiki/documents/life/recent-${i}.md`)));
  commitAgo(5);
  const s = k.start(new Date());
  expect(s.refused).toEqual([]);
  // In one run, two names of which one starts the other both go: what a card named and nothing holds.
  expect(s.fixed.filter((f) => f.key.startsWith("sweep:")).map((f) => f.key).sort()).toEqual(sets.gone.map((n) => `sweep:${path(n)}`).sort());
  k.done(endRun(s.run, { now: new Date() }));
  const left = walk(k.t.vault, "files");
  for (const n of [...held.map((h) => h.name), ...sets.recent, ...sets.byHand]) expect(left).toContain(path(n));
  for (const n of sets.gone) expect(left).not.toContain(path(n));
  // The next run sweeps nothing more: a removal never makes another file one to remove.
  const again = k.start(new Date());
  expect(again.fixed.filter((f) => f.key.startsWith("sweep:"))).toEqual([]);
  k.done(endRun(again.run, { now: new Date() }));
  // The removed files leave no finding, since nothing names them, and a file a record held before waits unreported.
  expect(check(k.t.vault).findings.filter((f) => f.kind.startsWith("file-"))).toEqual([]);
}, 120_000);


test("[VU37] recent text changes protect every generated name after its card field has been absent for forty days", () => {
  const names = [...NAMES, "Plan revised.pdf"].flatMap((n) => spellings.map((spell, j) => ({ name: fingerprinted(`${j} ${n}`), spell })));
  names.forEach(({ name, spell }, i) => {
    k.put(`files/2026/11/${name}`, "kept bytes");
    k.put(`wiki/documents/life/card-${i} é.md`, cardOf(`files/2026/11/${name}`, `Card ${i}`));
    k.put(`raw/texts/mention-${i}.md`, `Transcript: ${spell(name).toUpperCase()}`);
  });
  commitAgo(50);
  names.forEach((_, i) => rmSync(join(k.t.vault, `wiki/documents/life/card-${i} é.md`)));
  commitAgo(40);
  names.forEach((_, i) => rmSync(join(k.t.vault, `raw/texts/mention-${i}.md`)));
  commitAgo(5);
  const s = k.start(new Date());
  expect(s.fixed.filter((f) => f.key.startsWith("sweep:"))).toEqual([]);
  k.done(endRun(s.run, { now: new Date() }));
  for (const { name } of names) expect(k.t.has(`files/2026/11/${name}`)).toBe(true);
});

for (const history of [false, true]) test(`[VU37] fingerprint alone protects ${history ? "recently touched" : "current"} text and unmarked files never leave`, () => {
  const names = ["scan-ab12cd.pdf", "other-def456.pdf", "unmarked.pdf"];
  for (const [i, name] of names.entries()) {
    k.put(`files/${name}`, "kept bytes");
    k.put(`wiki/documents/life/card-${i}.md`, cardOf(`files/${name}`, `Card ${i}`));
  }
  k.put("raw/texts/reference.md", "Token AB12CD.\n\nOld context.");
  commitAgo(50);
  names.forEach((_, i) => rmSync(join(k.t.vault, `wiki/documents/life/card-${i}.md`)));
  commitAgo(40);
  if (history) {
    k.put("raw/texts/reference.md", "Token AB12CD.\n\nNew context.");
    commitAgo(5);
    rmSync(join(k.t.vault, "raw/texts/reference.md"));
    commitAgo(40);
  }
  k.put("raw/texts/other-def456.pdf", "No reference inside this text.");
  commitAgo(5);
  const s = k.start(new Date());
  expect(s.fixed.filter((f) => f.key.startsWith("sweep:")).map((f) => f.key)).toEqual(["sweep:files/other-def456.pdf"]);
  k.done(endRun(s.run, { now: new Date() }));
  expect(k.t.has("files/scan-ab12cd.pdf")).toBe(true);
  expect(k.t.has("files/unmarked.pdf")).toBe(true);
  expect(k.t.has("files/other-def456.pdf")).toBe(false);
});

test("[VU37] colored history still protects a recently removed transcript mention", () => {
  const recent = keepDocument("Recent transcript", "recent transcript bytes");
  const old = keepDocument("Old transcript", "old transcript bytes");
  k.put("raw/texts/reference.md", `The scan is ${recent.file}.`);
  commitAgo(50);
  deleteCard(recent.card, 40);
  deleteCard(old.card, 40);
  rmSync(join(k.t.vault, "raw/texts/reference.md"));
  commitAgo(5);
  gitOut(k.t.vault, "config", "color.ui", "always");
  const s = k.start(new Date());
  expect(s.fixed.filter((f) => f.key.startsWith("sweep:")).map((f) => f.key)).toEqual([`sweep:${old.file}`]);
  k.done(endRun(s.run, { now: new Date() }));
  expect(k.t.has(recent.file)).toBe(true);
  expect(k.t.has(old.file)).toBe(false);
});


for (const folder of [false, true]) test.skipIf(process.getuid?.() === 0)(`[VU30][VU37] a pending sweep target whose ${folder ? "folder" : "file"} becomes unreadable refuses publication`, () => {
  const held = keepDocument("Locked original", "locked original bytes");
  deleteCard(held.card, 40);
  k.put("wiki/life/headings.md", plain("Headings", `${MARA}\n\n# Details\nKeep these details.`));
  const s = k.start(new Date());
  expect(s.fixed.map((f) => f.key)).toContain(`sweep:${held.file}`);
  const locked = join(k.t.vault, folder ? held.file.slice(0, held.file.lastIndexOf("/")) : held.file);
  const original = statSync(join(k.t.vault, held.file));
  const before = vaultBytes(k.t.vault), head = k.t.head();
  permissions(locked, 0o000);
  try {
    const end = endRun(s.run, { now: new Date() });
    expect(end.status).toBe("failed");
    if (end.status !== "failed") throw new Error(end.text);
    expect(end.reasons).toEqual([`${folder ? held.file.slice(0, held.file.lastIndexOf("/")) : held.file} cannot be read. Restore read permissions and try again`]);
    expect(k.t.head()).toBe(head);
    expect(() => folder ? readdirSync(locked) : readFileSync(locked)).toThrow();
    expect(k.branches()).toBe("");
  } finally {
    permissions(locked, folder ? 0o755 : 0o444);
  }
  expect(k.t.read(held.file)).toBe("locked original bytes");
  expect(statSync(join(k.t.vault, held.file)).ino).toBe(original.ino);
  expect(vaultBytes(k.t.vault)).toEqual(before);
  k.done(endRun(k.start(new Date()).run, { now: new Date() }));
});

for (const recentOnly of [false, true]) test(`[VU37] a sweep rechecks ${recentOnly ? "recent" : "current"} references saved by another session before ending`, async () => {
  const held = keepDocument("Sweep invoice", "invoice bytes");
  const gone = keepDocument("Sweep spare", "spare bytes");
  deleteCard(held.card, 40);
  deleteCard(gone.card, 40);
  const s = k.start(new Date());
  expect(s.fixed.map((f) => f.key)).toContain(`sweep:${held.file}`);
  const other = new Session(k.t.vault);
  await other.call("rules", {});
  const saved = await other.call("save", { notes: [{ text: plain("Evidence", `Original evidence: ${held.file.split("/").pop()}. ${MARA}`), area: "life" }] }) as { status: string };
  expect(saved.status).toBe("saved");
  if (recentOnly) expect((await other.call("save", { notes: [{ id: "life/evidence", remove: true, yes: true }] }) as { status: string }).status).toBe("saved");
  const end = k.done(endRun(s.run, { now: new Date() }));
  expect(k.t.has(held.file)).toBe(true);
  expect(k.t.has(gone.file)).toBe(false);
  expect(end.changes.map((c) => c.key)).not.toContain(`sweep:${held.file}`);
});

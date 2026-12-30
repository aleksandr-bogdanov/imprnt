import { permissions } from "../test-permissions.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RULES_FILE } from "../rules/change.ts";
import { settingsWith } from "../settings/settings.ts";
import { setup } from "../setup/setup.ts";
import { gitOut, refusal, scratch, type Scratch } from "../test-scratch.ts";
import { writeVault } from "../vault/write.ts";
import { check, type CheckResult } from "./check.ts";
import { findingKey, see, type Kind } from "./findings.ts";
import { line } from "../text/catalog.ts";

let s: Scratch;
let vault: string;
beforeEach(() => { s = scratch(); vault = setup({ fullName: "Mara Lind" }).vault; });
afterEach(() => s.done());

const BODY = "The boiler in the cellar was serviced by a firm the person trusts, and the next visit is due in spring.";

/** Writes a file into the vault by hand, as a person or a script would. */
const put = (path: string, text: string | Buffer) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
/** A note that breaks no rule: tags, a summary, a link to the person note and a real body. */
const note = (title: string, o: { fm?: string[]; body?: string; tags?: string } = {}) =>
  ["---", "type: note", `summary: About ${title}.`, `tags: ${o.tags ?? "[home]"}`, ...(o.fm ?? []), "---", "", `# ${title}`, "", o.body ?? `${BODY} [[people/mara-lind]]`, ""].join("\n");
const run = (): CheckResult => check(vault);
const of = (r: CheckResult, kind: Kind) => r.findings.filter((f) => f.kind === kind).map((f) => f.words);
const settings = (change: object) => put(".imprnt/settings.json", settingsWith(vault, change));
const fp = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, 6);

test("[VC11] a link to a note that does not exist is broken, also in the wrong case; a record link or code is never one", () => {
  const text = note("Boiler", { body: `${BODY} [[people/mara-lind]] [[people/dr-rossi]] [[People/Mara-Lind]] [[raw/texts/gone]] [[files/2026/11/x.pdf]]\n\n\`[[people/inline]]\`\n\n\`\`\`\n[[people/fenced]]\n\`\`\`\n\n    [[people/indented]]\n\n- A list\n\n    - [[people/nested]]` });
  put("wiki/life/boiler.md", text);
  const r = run();
  expect(of(r, "broken-link")).toEqual(["Boiler links People/Mara-Lind, which has no note.", line("brokenLink", { note: "Boiler", name: "people/dr-rossi" }), line("brokenLink", { note: "Boiler", name: "people/nested" })]);
  expect(read("wiki/life/boiler.md")).toBe(text);
  // A bare name stands for the one note with that file name.
  put("wiki/life/boiler.md", note("Boiler", { body: `${BODY} [[mara-lind]]` }));
  expect(of(run(), "broken-link")).toEqual([]);
});

test("[VC12] a note that links no other note is reported; a link to a project counts, a record link does not, the person note never", () => {
  put("wiki/projects/garden.md", note("Garden"));
  put("wiki/life/shed.md", note("Shed", { body: `${BODY} [[projects/garden]]` }));
  expect(of(run(), "unlinked")).toEqual([]);
  put("wiki/life/shed.md", note("Shed", { body: `${BODY} [[raw/texts/a]] [[life/shed]]` }));
  put("wiki/people/mara-lind.md", "---\ntype: person\nsummary: The vault's person.\ntags: [person]\n---\n\n```sh\n# not the title\n```\n\n# Mara Lind\n\nThe person.\n");
  expect(of(run(), "unlinked")).toEqual([line("unlinked", { note: "Shed" })]);
  // The person note links nothing and is not reported.
  expect(read("wiki/people/mara-lind.md")).not.toContain("[[");
});

test("[VC15] a note with no tags, or only tags without a letter or digit, is reported, and the finding leaves once it has one", () => {
  put("wiki/life/a.md", note("Attic", { tags: "[]" }));
  put("wiki/life/b.md", note("Basement", { tags: '["-", "!"]' }));
  expect(of(run(), "untagged")).toEqual([line("untagged", { note: "Attic" }), line("untagged", { note: "Basement" })]);
  expect(read(".imprnt/review.md")).toContain(line("untagged", { note: "- Attic" }));
  put("wiki/life/a.md", note("Attic", { tags: "[attic]" }));
  run();
  expect(read(".imprnt/review.md")).not.toContain("Attic");
});

test("[VC16][IG25] one tag written two ways is reported to the caller, not the review list, until a synonym joins them; tags that only look alike are not", () => {
  put("wiki/life/a.md", note("Attic", { tags: "[finance, Tax-Return, box, health, form, plan, sale, cost, tax-2024, cub]" }));
  put("wiki/life/b.md", note("Basement", { tags: "[finances, tax_return, boxes, healthy, forum, planting, scale, coat, tax-2025, cubes, Health]" }));
  const r = run();
  expect(of(r, "alike-tags")).toEqual([
    line("alikeTags", { a: "Health", b: "health" }),
    line("alikeTags", { a: "Tax-Return", b: "tax_return" }),
    line("alikeTags", { a: "box", b: "boxes" }),
    line("alikeTags", { a: "finance", b: "finances" }),
  ]);
  expect(existsSync(join(vault, ".imprnt/review.md"))).toBe(false);
  put(".imprnt/tags.md", read(".imprnt/tags.md") + "\n- finances = finance\n- box = boxes\n");
  expect(of(run(), "alike-tags")).toEqual([
    line("alikeTags", { a: "Health", b: "health" }),
    line("alikeTags", { a: "Tax-Return", b: "tax_return" }),
  ]);
});

test("[VC16][VC32] once no note carries one of two alike tags, the pair is no longer reported, though the tag list keeps both", () => {
  put("wiki/life/a.md", note("Attic", { tags: "[invoice]" }));
  put("wiki/life/b.md", note("Basement", { tags: "[invoices]" }));
  expect(of(run(), "alike-tags")).toEqual([line("alikeTags", { a: "invoice", b: "invoices" })]);
  put("wiki/life/b.md", note("Basement", { tags: "[invoice]" }));
  expect(of(run(), "alike-tags")).toEqual([]);
  expect(read(".imprnt/tags.md")).toContain("- invoices\n");
});

test("[VC17] a raw record that no note names as its source is reported", () => {
  put("raw/texts/2026-11-01-call-aaaaaa.md", "A call.\n");
  put("raw/texts/2026-11-02-letter-bbbbbb.md", "A letter.\n");
  put("wiki/life/a.md", note("Attic", { fm: ['source: "[[raw/texts/2026-11-01-call-aaaaaa]]"'] }));
  expect(of(run(), "unused-record")).toEqual([line("unusedRecord", { record: "2026-11-02-letter-bbbbbb.md" })]);
});

test("[VC17][VC36] a record kept as a folder is named by the folder, which names every record in it", () => {
  put("raw/transcripts/2026-11-01-call/transcript.md", "A call.\n");
  put("raw/transcripts/2026-11-01-call/page-1.jpeg", "a page");
  put("raw/transcripts/2026-11-02-visit/notes.md", "A visit.\n");
  put("wiki/life/a.md", note("Attic", { fm: ['source: "[[raw/transcripts/2026-11-01-call]]"'] }));
  const seen = run();
  expect(of(seen, "source-gone")).toEqual([]);
  expect(of(seen, "unused-record")).toEqual([line("unusedRecord", { record: "notes.md" })]);
  rmSync(join(vault, "raw/transcripts/2026-11-01-call"), { recursive: true });
  expect(of(run(), "source-gone")).toEqual([line("sourceGone", { note: "Attic", record: "2026-11-01-call" })]);
});

test("[VC36] a note whose source is a raw record or file that is gone is reported", () => {
  put("raw/texts/2026-11-01-call-aaaaaa.md", "A call.\n");
  put("wiki/life/a.md", note("Attic", { fm: ['source: "[[raw/texts/2026-11-01-call-aaaaaa]]"'] }));
  expect(of(run(), "source-gone")).toEqual([]);
  put("files/2026/11/photo-bbbbbb.jpg", "a photo");
  put("wiki/life/b.md", note("Basement", { fm: ['source: "files/2026/11/photo-bbbbbb.jpg"'] }));
  expect(of(run(), "source-gone")).toEqual([]);
  rmSync(join(vault, "raw"), { recursive: true });
  rmSync(join(vault, "files"), { recursive: true });
  expect(of(run(), "source-gone")).toEqual(["Attic was made from 2026-11-01-call-aaaaaa, which is gone.", line("sourceGone", { note: "Basement", record: "photo-bbbbbb.jpg" })]);
});

/** A shared folder: its own git repository inside wiki/, named in the vault's settings. */
function shareHousehold(): string {
  const dir = join(vault, "wiki", "household");
  mkdirSync(join(dir, "people"), { recursive: true });
  gitOut(dir, "init", "-q");
  gitOut(dir, "config", "user.name", "Mara Lind");
  gitOut(dir, "config", "user.email", "mara@example.invalid");
  writeFileSync(join(dir, "people", "dr-rossi.md"), note("Dr Rossi", { body: `${BODY} [[household/people/lena]] [[people/mara-lind]] and again [[people/mara-lind]]`, fm: ['source: "[[raw/texts/2026-11-01-call-aaaaaa]]"'] }));
  writeFileSync(join(dir, "people", "lena.md"), note("Lena", { body: `${BODY} [[household/people/dr-rossi]]`, fm: [`source: "files/2026/11/voice-${fp("a voice")}.m4a"`] }));
  put(`files/2026/11/voice-${fp("a voice")}.m4a`, "a voice");
  gitOut(dir, "add", "-A");
  gitOut(dir, "commit", "-q", "-m", "shared notes");
  put("raw/texts/2026-11-01-call-aaaaaa.md", "A call.\n");
  settings({ sharedFolders: ["wiki/household"] });
  return dir;
}

test("[VC18][VC19][VC20] a shared note that links a private note or comes from a private record is reported once, in the checker's own vault", () => {
  const dir = shareHousehold();
  const shared = readdirSync(join(dir, "people")).map((f) => readFileSync(join(dir, "people", f), "utf8"));
  const r = run();
  expect(of(r, "shared-links-private")).toEqual([line("sharedLinksPrivate", { note: "Dr Rossi", name: "Mara Lind" })]);
  expect(of(r, "shared-private-record")).toEqual([line("sharedPrivateRecord", { note: "Dr Rossi" }), line("sharedPrivateRecord", { note: "Lena" })]);
  expect(of(r, "not-a-note")).toEqual([]);
  expect(read(".imprnt/review.md")).toContain(`${line("sharedLinksPrivate", { note: "- Dr Rossi", name: "Mara Lind" })}\n`);
  expect(read(".imprnt/review.md")).toContain(`${line("sharedPrivateRecord", { note: "- Dr Rossi" })}\n`);
  // Nothing was written into the shared folder, and it is committed only in its own repository.
  expect(gitOut(dir, "status", "--porcelain")).toBe("");
  expect(gitOut(vault, "ls-files", "-s", "wiki/household")).toBe("");
  expect(readdirSync(join(dir, "people")).map((f) => readFileSync(join(dir, "people", f), "utf8"))).toEqual(shared);
});

test("[VC21] a note with clash markers is reported", () => {
  put("wiki/life/a.md", note("Attic", { body: `${BODY} [[people/mara-lind]]\n<<<<<<< HEAD\nThe dose is 50 mg.\n=======\nThe dose is 75 mg.\n>>>>>>> other` }));
  put("wiki/life/b.md", note("Basement", { body: `${BODY} [[people/mara-lind]]\nThe dose is 75 mg.\n>>>>>>> other` }));
  put("wiki/life/c.md", note("Cellar", { body: `${BODY} [[people/mara-lind]]\r\n<<<<<<< HEAD\r\nThe dose is 50 mg.` }));
  expect(of(run(), "clash")).toEqual([line("clash", { note: "Attic" }), line("clash", { note: "Basement" }), line("clash", { note: "Cellar" })]);
});

test("[VC43] a note whose frontmatter does not parse is reported with the parser's reason, and left as it is", () => {
  const bad = "---\ntype: note\nsummary: [unclosed\ntags: [home]\n---\n\n# Attic\n\nSee [[people/mara-lind]].\n";
  put("wiki/life/a.md", bad);
  put("wiki/life/b.md", note("Basement"));
  expect(of(run(), "unparsed")).toEqual(["Attic's frontmatter does not parse: line 3 does not parse: summary: [unclosed."]);
  expect(read("wiki/life/a.md")).toBe(bad);
});

test("[VC24] two notes with the same title, whatever the case or accents, are a duplicate; a shared number is not", () => {
  put("wiki/people/zoe-lind.md", note("Zoë Lind"));
  put("wiki/people/zoe-lind-2.md", note("zoe  LIND"));
  put("wiki/things/car.md", note("Car", { body: `${BODY} Policy number 4711-0815. [[people/mara-lind]]` }));
  put("wiki/things/estate.md", note("Estate", { body: `${BODY} Policy number 4711-0815. [[people/mara-lind]]` }));
  const r = run();
  expect(of(r, "duplicate")).toEqual([line("duplicate", { a: "zoe  LIND", b: "Zoë Lind" })]);
  expect(r.sharedNames).toEqual([]);
});

test("[IG19][VC35] notes that only share another name are no finding, and are listed for Vault Maintenance", () => {
  put("wiki/people/sam-miller-dentist.md", note("Sam Miller (dentist)", { fm: ["aliases: [Sam Miller]"] }));
  put("wiki/people/sam-miller-neighbour.md", note("Sam Miller (neighbour)", { fm: ["aliases:", "  - Sam Miller"] }));
  const r = run();
  expect(r.findings).toEqual([]);
  expect(r.sharedNames).toEqual([{ name: "sam miller", notes: ["people/sam-miller-dentist", "people/sam-miller-neighbour"] }]);
});

test("[VC37][SU24] an unknown item at the top of the vault or among the notes is reported, and neither is moved; .obsidian and an engine's own files are known, and a system's folder files are no item", () => {
  put("scratch/notes.txt", "x");
  put(".obsidian/app.json", "{}");
  // What an engine run in the vault reads from its top: instruction files and its own settings folder.
  for (const p of ["CLAUDE.md", "CLAUDE.local.md", ".claude/settings.json", "AGENTS.md", "GEMINI.md", ".cursor/rules/a.mdc"]) put(p, "x");
  put("wiki/life/boiler.md", note("Boiler"));
  put("wiki/life/boiler.md.bak", "old copy");
  // The system's own folder files, which setup's ignore file leaves out, are no item anywhere in the vault.
  for (const p of [".DS_Store", "wiki/.DS_Store", "wiki/life/Thumbs.db", "raw/desktop.ini", "files/.DS_Store"]) put(p, "x");
  put("wiki/stray/readme.md", note("Stray"));
  const stray = join(vault, "wiki", "stray");
  gitOut(stray, "init", "-q");
  // A declared shared folder whose repository lives elsewhere: its .git is a file, and it is no stray.
  mkdirSync(join(vault, "wiki", "household"));
  gitOut(join(vault, "wiki", "household"), "init", "-q", "--separate-git-dir", join(s.root, "household.git"));
  settings({ sharedFolders: ["wiki/household"] });
  const r = run();
  expect(of(r, "unknown-top")).toEqual([line("unknownTop", { item: "scratch" })]);
  expect(r.findings.filter((f) => f.kind === "not-a-note").map((f) => f.about[0])).toEqual(["wiki/life/boiler.md.bak", "wiki/stray"]);
  expect(r.findings.filter((f) => f.about.some((a) => /\.DS_Store|Thumbs\.db|desktop\.ini/.test(a)))).toEqual([]);
  expect(of(r, "not-a-note")).toContain(line("notANote", { item: "boiler.md.bak" }));
  expect(existsSync(join(vault, "scratch", "notes.txt")) && existsSync(join(vault, "wiki", "life", "boiler.md.bak"))).toBe(true);
  // The stray repository breaks no commit of the vault and never enters one.
  expect(gitOut(vault, "ls-files", "wiki/stray")).toBe("");
  expect(gitOut(vault, "show", "--name-only", "--format=", r.commit!)).not.toContain("wiki/stray");
});

test("[VC39][DC16] a file that is missing, changed or unrecorded is reported once each; a file a record named before is not", () => {
  const [a, b, c, d] = ["contract a", "contract b", "photo c", "photo d"];
  put(`files/2026/11/a-${fp(a)}.pdf`, a);
  put(`files/2026/11/b-${fp(b)}.pdf`, b);
  put(`files/2026/11/c-${fp(c)}.jpg`, c);
  put(`files/2026/11/d-${fp(d)}.jpg`, d);
  put("wiki/documents/life/a.md", note("Contract A", { fm: [`file: "files/2026/11/a-${fp(a)}.pdf"`] }));
  put("wiki/documents/life/b.md", note("Contract B", { fm: [`file: "files/2026/11/b-${fp(b)}.pdf"`] }));
  put("raw/transcripts/2026-11-01-voice-note-eeeeee.md", `Transcript of files/2026/11/d-${fp(d)}.jpg.\n`);
  put("wiki/life/d.md", note("Voice", { fm: ['source: "[[raw/transcripts/2026-11-01-voice-note-eeeeee]]"'] }));
  writeVault(vault, [], "commit the hand-written records");
  rmSync(join(vault, "files", "2026", "11", `a-${fp(a)}.pdf`));
  writeFileSync(join(vault, "files", "2026", "11", `b-${fp(b)}.pdf`), "changed bytes");
  const r = run();
  expect([...of(r, "file-missing"), ...of(r, "file-changed"), ...of(r, "file-unnamed")]).toEqual([
    line("fileMissing", { record: "Contract A", file: `a-${fp(a)}.pdf` }),
    line("fileChanged", { file: `b-${fp(b)}.pdf`, record: "Contract B" }),
    line("fileUnnamed", { file: `c-${fp(c)}.jpg` }),
  ]);
  // A card removed after it named its file: the file waits for the sweep, unreported.
  rmSync(join(vault, "wiki", "documents", "life", "b.md"));
  expect(run().findings.filter((f) => f.about.some((p) => p.includes(`b-${fp(b)}`)))).toEqual([]);
});

/** A document's card as Documents writes it, naming its file (DC02). */
const cardNote = (title: string, file: string) => note(title, { fm: ["type: document", "owner: \"[[people/mara-lind]]\"", "issuer: City of Lindau", "issued: 2024-03-01", `file: ${JSON.stringify(file)}`] }).replace("type: note\n", "");

test("[VC37][VC39][DC26][DC16] a file in wiki/documents/ next to the card of the same name that names it is no unknown item; any other is, and has no card; an evergreen card without its file, or whose file changed, is reported", () => {
  const photo = Buffer.from([0xff, 0xd8, 0x00, 0x0d, 0x0a, 0x1a, 0xff, 0xd9]);
  put("wiki/documents/life/passport.jpg", photo);
  put("wiki/documents/life/passport.md", cardNote("Passport", `[[documents/life/passport.jpg]] (${fp(photo)})`));
  put("wiki/life/travel.md", note("Travel", { body: `${BODY} [[people/mara-lind]] [[documents/life/passport]] [[documents/life/passport.jpg]]` }));
  put("files/2026/11/payslip-" + fp("payslip") + ".pdf", "payslip");
  put("wiki/documents/archive/2024/payslip.md", cardNote("Payslip", `[[files/2026/11/payslip-${fp("payslip")}.pdf]]`));
  let r = run();
  expect(r.findings).toEqual([]);
  // A file with no card beside it, one beside an archive card, an evergreen card whose file is gone, and one that names
  // a file in files/.
  put("wiki/documents/life/stray.pdf", "stray");
  put("wiki/documents/archive/2024/payslip.pdf", "a copy");
  put("wiki/documents/life/lease.md", cardNote("Lease", "[[documents/life/lease.pdf]] (abcdef)"));
  put("files/2026/11/visa-" + fp("visa") + ".pdf", "visa");
  put("wiki/documents/life/visa.md", cardNote("Visa", `[[files/2026/11/visa-${fp("visa")}.pdf]]`));
  r = run();
  expect(of(r, "not-a-note")).toEqual([line("notANote", { item: "payslip.pdf" }), line("notANote", { item: "stray.pdf" })]);
  expect(of(r, "file-no-card")).toEqual([line("fileNoCard", { file: "payslip.pdf" }), line("fileNoCard", { file: "stray.pdf" })]);
  expect(of(r, "card-no-file")).toEqual([line("cardNoFile", { card: "Lease", why: "wiki/documents/life/lease.pdf is not there" }), line("cardNoFile", { card: "Visa", why: `it names files/2026/11/visa-${fp("visa")}.pdf` })]);
  expect(of(r, "broken-link")).toEqual([]);
  // Changed bytes of an evergreen file no longer give the fingerprint its card keeps.
  writeFileSync(join(vault, "wiki/documents/life/passport.jpg"), "edited by a program");
  expect(of(run(), "file-changed")).toEqual(["passport.jpg is not the file Passport kept."]);
});

test("[VC39][DC16][DC26] every card names its one file in its place, whatever its folder: an archive or bundle card a file in files/, an evergreen card the file beside it with its fingerprint", () => {
  const photo = "passport photo";
  put("wiki/documents/life/passport.jpg", photo);
  put("wiki/documents/life/passport.md", cardNote("Passport", "[[documents/life/passport.jpg]]"));
  put("wiki/documents/archive/2024/payslip.md", cardNote("Payslip", "[[documents/life/missing.pdf]] (abcdef)"));
  put("wiki/documents/bundles/pack.md", cardNote("Pack", "[[documents/life/passport.jpg]] (abcdef)"));
  put("wiki/life/travel.md", note("Travel", { body: `${BODY} [[people/mara-lind]] [[documents/life/passport]] [[documents/archive/2024/payslip]] [[documents/bundles/pack]]` }));
  expect(of(run(), "card-no-file")).toEqual([
    line("cardNoFile", { card: "Payslip", why: "it names wiki/documents/life/missing.pdf" }),
    line("cardNoFile", { card: "Pack", why: "it names wiki/documents/life/passport.jpg" }),
    line("cardNoFile", { card: "Passport", why: "it names wiki/documents/life/passport.jpg with no fingerprint in brackets after it" }),
  ]);
});

test("[VC39][DC16] a card's file field names its file whole, whatever the name looks like: a file gone is missing, one there is named", () => {
  put("files/2026/11/Scan 02.pdf", "scan two");
  put("wiki/documents/life/scan-one.md", note("Scan one", { fm: ['file: "files/2026/11/Scan 01.pdf"'] }));
  put("wiki/documents/life/scan-two.md", note("Scan two", { fm: ['file: "files/2026/11/Scan 02.pdf"'] }));
  const r = run();
  expect([...of(r, "file-missing"), ...of(r, "file-unnamed")]).toEqual([line("fileMissing", { record: "Scan one", file: "Scan 01.pdf" })]);
});

test("[VC39][IG05] a link to a file that is gone, whose name holds a space, is one missing file named whole, never a part of its name", () => {
  put("wiki/life/scans.md", note("Scans", { body: `${BODY} [[people/mara-lind]] [[files/2026/11/Scan-abcdef notes.pdf]]` }));
  expect(of(run(), "file-missing")).toEqual(["Scans names Scan-abcdef notes.pdf, which is not there."]);
});

test("[VC39] a file is named by any record that holds its name, in plain words or inside a longer name, now or in git's history; one no record ever held is reported", () => {
  const locale = process.env.LC_ALL;
  process.env.LC_ALL = "C";
  try {
  for (const name of ["café.pdf", "Scan.pdf", "Scan.pdf, old", "Lease.pdf", "Photo.jpg"]) put(`files/2026/11/${name}`, name);
  put("wiki/life/scans.md", note("Scans", { body: `${BODY} [[people/mara-lind]] The old one is files/2026/11/Scan.pdf, old and nothing else.` }));
  put("wiki/life/lease.md", note("Lease", { body: `${BODY} [[people/mara-lind]] The LEASE.PDF is signed.` }));
  put("raw/texts/mention.md", "Kept as CAFÉ.PDF");
  writeVault(vault, [], "the lease");
  rmSync(join(vault, "raw/texts/mention.md"));
  rmSync(join(vault, "wiki", "life", "lease.md"));
  expect(run().findings.filter((f) => f.kind === "file-unnamed").map((f) => f.about[0])).toEqual(["files/2026/11/Photo.jpg"]);
  } finally { if (locale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = locale; }
});

test("[VC40][RL28] a note that breaks a note shape the Vault Rules declare is reported; one that fits is not", () => {
  put(RULES_FILE, read(RULES_FILE) + "\n## Note shapes\n\n- A note tagged transaction needs an amount and a category.\n- A note of project boiler needs a date.\n");
  put("wiki/finances/rent.md", note("Rent", { tags: "[transaction]", fm: ["category: housing"] }));
  put("wiki/finances/salary.md", note("Salary", { tags: "[transaction]", fm: ["amount: 100", "category: income"] }));
  put("wiki/projects/boiler/visit.md", note("Visit"));
  put("wiki/events/2026-11-01-rent.md", note("Rent paid", { tags: "[transaction]" }).replace("type: note", "type: event"));
  expect(of(run(), "shape")).toEqual([
    'Rent breaks the rule A note tagged transaction needs an amount and a category: no amount.',
    'Visit breaks the rule A note of project boiler needs a date: no date.',
  ]);
});

test("[VC42] a note whose body links a raw record for its data is reported; its source and an Archive section are not", () => {
  put("raw/texts/2026-11-01-prices-aaaaaa.md", "| item | price |\n");
  put("wiki/life/prices.md", note("Prices", { body: `${BODY} The table is in [[raw/texts/2026-11-01-prices-aaaaaa]]. [[people/mara-lind]]` }));
  put("wiki/life/fence.md", note("Fence", { body: `${BODY} [[people/mara-lind]]\n\n\`\`\`\n## Archive\n\`\`\`\n\nThe table is in [[raw/texts/2026-11-01-prices-aaaaaa]].` }));
  expect(of(run(), "points-to-raw")).toEqual([
    line("pointsToRaw", { note: "Fence", record: "2026-11-01-prices-aaaaaa" }),
    line("pointsToRaw", { note: "Prices", record: "2026-11-01-prices-aaaaaa" }),
  ]);
  rmSync(join(vault, "wiki", "life", "fence.md"));
  put("wiki/life/prices.md", note("Prices", { fm: ['source: "[[raw/texts/2026-11-01-prices-aaaaaa]]"'] }));
  put("wiki/projects/garden.md", note("Garden", { body: `${BODY} [[people/mara-lind]]\n\n## Archive\n\n- [[raw/texts/2026-11-01-prices-aaaaaa]]\n` }));
  expect(of(run(), "points-to-raw")).toEqual([]);
});

test("[VC31] the index lists every note by folder with its summary, or its title, and its tags, rebuilt whole", () => {
  put(".imprnt/index.md", "stale text\n");
  put("wiki/life/attic.md", note("Attic"));
  put("wiki/life/bare.md", "# Bare\n\nNo frontmatter here.\n");
  put("wiki/top.md", note("Top"));
  run();
  expect(read(".imprnt/index.md")).toBe([
    "# Index", "", "Every note, by folder. Vault Check rebuilds this file whole on every run.", "",
    "## (top)", "", "- [[top]] About Top. Tags: home", "",
    "## life", "", "- [[life/attic]] About Attic. Tags: home", "- [[life/bare]] Bare", "",
    "## people", "", "- [[people/mara-lind]] Mara Lind, the person whose vault this is. Tags: person", "",
  ].join("\n"));
});

test("[IG19] frontmatter is read in the forms notes use: comments, null, quoted and plain values, flow and block lists, folded and literal text", () => {
  put(RULES_FILE, read(RULES_FILE) + "\n## Note shapes\n\n- A note tagged transaction needs an amount.\n");
  const fm = (title: string, lines: string[]) => ["---", ...lines, "---", "", `# ${title}`, "", `${BODY} [[people/mara-lind]]`, ""].join("\n");
  put("wiki/life/attic.md", fm("Attic", ["type: note # a comment", "summary: >-", "  Folded over", "  two lines.", "tags: [] # none yet"]));
  put("wiki/finances/rent.md", fm("Rent", ["type: note", "summary: |", "  Kept as written.", "tags:", "  # the money tag", "  - transaction # money", "  - 'c#'", "amount: null"]));
  put("wiki/finances/fee.md", fm("Fee", ["type: note", 'summary: "A fee, paid: yearly." # quoted', "tags: [transaction, c#]", "amount: ~"]));
  put("wiki/finances/salary.md", fm("Salary", ["type: note", "summary: Salary", "tags: [transaction]", "amount: 100 # gross", "owner: [[people/mara-lind]]", "participants: [[[people/mara-lind]], [[people/mara-lind#Contact]]]", "aliases: [Mara's pay, 'the salary']"]));
  const r = run();
  expect(of(r, "untagged")).toEqual([line("untagged", { note: "Attic" })]);
  expect(of(r, "shape")).toEqual([
    'Fee breaks the rule A note tagged transaction needs an amount: no amount.',
    'Rent breaks the rule A note tagged transaction needs an amount: no amount.',
  ]);
  expect(of(r, "broken-link")).toEqual([]);
  const index = read(".imprnt/index.md");
  expect(index).toContain("- [[life/attic]] Folded over two lines.\n");
  expect(index).toContain("- [[finances/rent]] Kept as written. Tags: transaction, c#\n");
  expect(index).toContain("- [[finances/fee]] A fee, paid: yearly. Tags: transaction, c#\n");
  const seen = see(vault).notes;
  expect(seen.map((n) => n.problem)).toEqual([null, null, null, null, null]);
  const fields = (id: string) => seen.find((n) => n.id === id)!.fields;
  expect([fields("life/attic").summary, fields("finances/rent").summary]).toEqual(["Folded over two lines.", "Kept as written.\n"]);
  expect([fields("finances/salary").participants, fields("finances/salary").aliases]).toEqual([["[[people/mara-lind]]", "[[people/mara-lind#Contact]]"], ["Mara's pay", "the salary"]]);
});

test("[IG19] frontmatter that does not parse is named with its line, never guessed", () => {
  const cases: [string, string][] = [
    ['summary: "unclosed', 'line 3 does not parse: summary: "unclosed'],
    ["tags: [a, b", "line 3 does not parse: tags: [a, b"],
    ["owner:\n  name: Mara", "line 4 does not parse:   name: Mara"],
    ["summary: one\n  two", "line 4 does not parse:   two"],
    ["summary: {a: b}", "line 3 does not parse: summary: {a: b}"],
    ["summary: Note: the car", "line 3 does not parse: summary: Note: the car"],
    ["tags: [a]\ntags: [b]", "line 4 does not parse: tags: [b]"],
  ];
  for (const [i, [lines]] of cases.entries()) put(`wiki/life/bad-${i}.md`, `---\ntype: note\n${lines}\n---\n\n# Bad ${i}\n`);
  put("wiki/life/open.md", "---\ntype: note\n\n# Open\n");
  const notes = see(vault).notes;
  expect(cases.map((_, i) => notes.find((n) => n.id === `life/bad-${i}`)!.problem)).toEqual(cases.map(([, p]) => p));
  expect(notes.find((n) => n.id === "life/open")!.problem).toBe("the frontmatter has no closing --- line");
});

test("[VC32][IG24] every tag in use is added to the tag list; no tag is removed and no synonym changed", () => {
  put("wiki/life/attic.md", note("Attic", { tags: "[attic, storage]" }));
  run();
  put(".imprnt/tags.md", read(".imprnt/tags.md") + "- money = finances\n");
  put("wiki/life/attic.md", note("Attic", { tags: "[loft]" }));
  run();
  expect(read(".imprnt/tags.md")).toBe("# Tags\n\n## Tags\n\n- attic\n- person\n- storage\n- loft\n\n## Synonyms\n- money = finances\n");
  // A list with no Tags section gets one at its end, every line before it kept.
  put(".imprnt/tags.md", "# Tags by hand\n\n\n");
  run();
  expect(read(".imprnt/tags.md")).toBe("# Tags by hand\n\n\n## Tags\n\n- loft\n- person\n");
});

test("[VC33] the check rewrites only its own part of the review list, removes a fixed finding and the empty part, and keeps other lines", () => {
  run();
  expect(existsSync(join(vault, ".imprnt/review.md"))).toBe(false);
  put(".imprnt/review.md", "# Review list\n\nThe person's own line.\n\n\n");
  put("wiki/life/a.md", note("Attic", { tags: "[]" }));
  put("wiki/life/b.md", note("Basement", { tags: "[]" }));
  run();
  expect(read(".imprnt/review.md")).toMatch(/^# Review list\n\nThe person's own line\.\n\n\n<!-- vault-check: begin.*-->\n- Attic has no tags, so only its words can find it\.\n- Basement has no tags, so only its words can find it\.\n<!-- vault-check: end -->\n$/);
  put("wiki/life/a.md", note("Attic"));
  put(".imprnt/review.md", read(".imprnt/review.md") + "A line after the part.\n");
  run();
  expect(read(".imprnt/review.md")).not.toContain("Attic");
  put("wiki/life/b.md", note("Basement"));
  run();
  expect(read(".imprnt/review.md")).toBe("# Review list\n\nThe person's own line.\n\n\nA line after the part.\n");
});

test("[VC02][VC10] the same vault gives the same findings, each with kind, note and words, and the same control-file bytes", () => {
  put("wiki/life/a.md", note("Attic", { tags: "[]", body: "[[people/nobody]]" }));
  const first = run();
  const files = [".imprnt/index.md", ".imprnt/tags.md", ".imprnt/review.md"].map(read);
  const copy = join(s.root, "copy");
  cpSync(vault, copy, { recursive: true });
  const second = run();
  expect(second.findings).toEqual(first.findings);
  expect(second.commit).toBeNull();
  expect([".imprnt/index.md", ".imprnt/tags.md", ".imprnt/review.md"].map(read)).toEqual(files);
  expect(see(copy).findings).toEqual(first.findings);
  expect(first.findings).toEqual([
    { kind: "broken-link", about: ["life/a", "people/nobody"], words: line("brokenLink", { note: "Attic", name: "people/nobody" }) },
    { kind: "unlinked", about: ["life/a"], words: line("unlinked", { note: "Attic" }) },
    { kind: "untagged", about: ["life/a"], words: line("untagged", { note: "Attic" }) },
  ]);
});

test("[VC10][VC18][VC24] two runs tell findings apart by the notes and links they are about, never by their words or the vault's folder name", () => {
  put("wiki/life/a.md", note("Tent"));
  put("wiki/life/b.md", note("Tent"));
  const before = run().findings.filter((f) => f.kind === "duplicate");
  rmSync(join(vault, "wiki", "life", "b.md"));
  put("wiki/life/c.md", note("Tent"));
  const after = run().findings.filter((f) => f.kind === "duplicate");
  expect(after.map((f) => f.words)).toEqual(before.map((f) => f.words));
  expect([before.map((f) => f.about), after.map((f) => f.about)]).toEqual([[["life/a", "life/b"]], [["life/a", "life/c"]]]);
  expect(findingKey(after[0]!)).not.toBe(findingKey(before[0]!));
  // A shared note that links two private notes of the same title: one finding for each link.
  const dir = shareHousehold();
  put("wiki/people/mara-lind-2.md", note("Mara Lind"));
  writeFileSync(join(dir, "people", "lena.md"), note("Lena", { body: `${BODY} [[people/mara-lind]] [[people/mara-lind-2]]` }));
  expect(run().findings.filter((f) => f.kind === "shared-links-private" && f.about[0] === "household/people/lena").map((f) => f.about[1])).toEqual(["people/mara-lind", "people/mara-lind-2"]);
  // A copy under another folder name: the words name the folder, the identities do not.
  put(RULES_FILE, read(RULES_FILE).replace("Search the vault first", "Search when you like"));
  const copy = join(s.root, "joined");
  cpSync(vault, copy, { recursive: true });
  const [here, there] = [see(vault).findings, see(copy).findings];
  expect(there.map(findingKey)).toEqual(here.map(findingKey));
  expect(there.find((f) => f.kind === "core-rules")!.words).toBe(line("coreRules", { vault: "joined", state: "edited" }));
});

test("[VC03][RL13] the check never changes a note or the Vault Rules: it writes only its three files in .imprnt/", () => {
  const text = note("Attic", { tags: "[]", body: "[[people/nobody]]" });
  put("wiki/life/a.md", text);
  put(RULES_FILE, read(RULES_FILE).replace("Search the vault first", "Search when you like"));
  const rules = read(RULES_FILE);
  writeVault(vault, [], "hand edits");
  const r = run();
  expect(r.findings.some((f) => f.kind === "core-rules")).toBe(true);
  expect(gitOut(vault, "show", "--name-only", "--format=", r.commit!).trim().split("\n").sort()).toEqual([".imprnt/index.md", ".imprnt/review.md", ".imprnt/tags.md"]);
  expect(read("wiki/life/a.md")).toBe(text);
  expect(read(RULES_FILE)).toBe(rules);
  // A run that only computes writes nothing at all.
  rmSync(join(vault, ".imprnt", "index.md"));
  see(vault);
  expect(existsSync(join(vault, ".imprnt", "index.md"))).toBe(false);
});

test("[VC05] a check that cannot finish says why in one line and names the files it had already rewritten", () => {
  mkdirSync(join(vault, ".imprnt", "review.md"));
  put("wiki/life/a.md", note("Attic", { tags: "[]" }));
  const e = refusal(run);
  expect(e.code).toBe("CHECK_FAILED");
  expect(e.message).toMatch(/^Vault Check did not finish: .*review\.md.*\. It had rewritten nothing\.$/);
  rmSync(join(vault, ".imprnt", "review.md"), { recursive: true });
  mkdirSync(join(vault, ".imprnt", "index.md"));
  expect(refusal(run).message).toMatch(/^Vault Check did not finish: .*index\.md.*\. It had rewritten nothing\.$/);
  rmSync(join(vault, ".imprnt", "index.md"), { recursive: true });
  // The tag list is read first by the commit of what changed outside core, and that fails the same way.
  rmSync(join(vault, ".imprnt", "tags.md"), { force: true });
  mkdirSync(join(vault, ".imprnt", "tags.md"));
  const tags = refusal(run);
  expect([tags.code, tags.message]).toEqual(["CHECK_FAILED", expect.stringMatching(/^Vault Check did not finish: .*tags\.md.*\. It had rewritten nothing\.$/)]);
  rmSync(join(vault, ".imprnt", "tags.md"), { recursive: true });
  // git cannot store the commit, after the files are in place.
  writeVault(vault, [], "commit the note");
  const objects = join(vault, ".git", "objects");
  const lock = (mode: number) => { for (const d of [objects, ...readdirSync(objects).map((n) => join(objects, n))]) if (statSync(d).isDirectory()) permissions(d, mode); };
  lock(0o555);
  try {
    const failed = refusal(run);
    expect(failed.message).toMatch(/^Vault Check did not finish: .+\. It had already rewritten \.imprnt\/index\.md, \.imprnt\/tags\.md, \.imprnt\/review\.md\.$/);
    expect(failed.message.includes("\n")).toBe(false);
  } finally {
    lock(0o755);
  }
});

test.skipIf(process.getuid?.() === 0)("[VC44][VC12] a folder the check cannot read is named and left out, the check goes on with the rest, and nothing is missing or unlinked for what it holds", () => {
  put("raw/texts/locked/2026-11-01-call-abc123.md", "A call.");
  put("files/2026/11/scan-abc123.pdf", "%PDF");
  put("wiki/life/locked/boiler.md", note("Boiler"));
  // What sits in a folder left out is not reported missing: the record, the file and the note these name. A note whose
  // only link opens a note there, by its ID or by a bare name, is not reported unlinked either.
  put("wiki/life/call.md", note("Call", { fm: ['source: "[[raw/texts/locked/2026-11-01-call-abc123]]"'], body: `${BODY} [[life/locked/boiler]] files/2026/11/scan-abc123.pdf` }));
  put("wiki/life/shed.md", note("Shed", { body: `${BODY} [[boiler]]` }));
  // The owner's note sits in a folder left out too, and the notes linking only it are not unlinked for that.
  put("wiki/life/attic.md", note("Attic", { tags: "[]" }));
  // A link into the raw records is no link to a note, whatever folder is left out.
  put("wiki/life/porch.md", note("Porch", { body: `${BODY} [[raw/texts/locked/2026-11-01-call-abc123]]` }));
  // A bare name two readable notes carry is broken whatever the folder left out holds.
  put("wiki/life/stove.md", note("Stove"));
  put("wiki/work/stove.md", note("Stove at work"));
  put("wiki/life/barn.md", note("Barn", { body: `${BODY} [[stove]]` }));
  const shut = ["raw/texts/locked", "files/2026", "wiki/life/locked", "wiki/people"].map((p) => join(vault, p));
  for (const d of shut) permissions(d, 0o000);
  try {
    const r = run();
    expect(of(r, "unreadable")).toEqual([line("unreadable", { path: "files/2026" }), line("unreadable", { path: "raw/texts/locked" }), line("unreadable", { path: "wiki/life/locked" }), line("unreadable", { path: "wiki/people" })]);
    expect(of(r, "untagged")).toEqual([line("untagged", { note: "Attic" })]);
    expect(of(r, "unlinked").sort()).toEqual([line("unlinked", { note: "Barn" }), line("unlinked", { note: "Porch" })]);
    expect(of(r, "broken-link")).toEqual([line("brokenLink", { note: "Barn", name: "stove" })]);
    expect(r.findings.filter((f) => !["unreadable", "untagged", "unlinked", "broken-link"].includes(f.kind)).map((f) => f.words)).toEqual([]);
    expect(r.commit).not.toBeNull();
    // The owner's note, which git keeps, is not taken for deleted.
    expect(gitOut(vault, "show", "--name-status", "--format=", r.around.commit!).split("\n").filter((l) => l.startsWith("D"))).toEqual([]);
  } finally {
    for (const d of shut) permissions(d, 0o755);
  }
  expect(gitOut(vault, "ls-files", "wiki/people").trim()).toBe("wiki/people/mara-lind.md");
});

test.skipIf(process.getuid?.() === 0)("[VC44][VC17][VC39] while a notes folder is left out, no raw record is reported unused and no stored file unnamed: the note naming it may sit there", () => {
  put("raw/texts/2026-11-01-call-abc123.md", "A call.");
  put(`files/2026/11/scan-${fp("%PDF")}.pdf`, "%PDF");
  put("wiki/life/locked/call.md", note("Call", { fm: ['source: "[[raw/texts/2026-11-01-call-abc123]]"'], body: `${BODY} [[people/mara-lind]] [[files/2026/11/scan-${fp("%PDF")}.pdf]]` }));
  // The note was never committed, so git's history names the file nowhere either.
  const shut = join(vault, "wiki/life/locked");
  permissions(shut, 0o000);
  try {
    const r = run();
    expect(r.findings.map((f) => f.kind)).toEqual(["unreadable"]);
  } finally {
    permissions(shut, 0o755);
  }
  expect(run().findings).toEqual([]);
});

for (const extension of [".md", ""]) test.skipIf(process.getuid?.() === 0)(`[VC44][VC05] unreadable notes, records and originals are named once, resolve links and stay unstaged: extension ${extension}`, () => {
  const notePath = "wiki/life/attic.md", raw = "raw/texts/attic.md";
  const file = `files/2026/11/scan-${fp("scan")}.pdf`;
  put(notePath, note("Attic"));
  put(raw, "Original transcript.");
  put(file, "scan");
  put("wiki/life/reference.md", note("Reference", { fm: [`source: "[[raw/texts/attic${extension}]]"`, `file: "[[${file}]]"`], body: "See [[life/attic]] and [[attic]], plus [[missing]]." }));
  run();
  const original = read(notePath);
  put(notePath, "# Broken and unreadable\n[[missing]]");
  put(raw, "Changed transcript.");
  put("wiki/life/new.md", "# Unreadable new note");
  put("raw/texts/new.md", "Unreadable new transcript.");
  put("files/unnamed.pdf", "Unreadable original.");
  const shut = [notePath, raw, file, "wiki/life/new.md", "raw/texts/new.md", "files/unnamed.pdf"];
  for (const path of shut) permissions(join(vault, path), 0o000);
  try {
    const r = run();
    expect(r.findings.map((f) => f.words).sort()).toEqual([...shut.map((p) => line("unreadable", { path: p })), line("brokenLink", { note: "Reference", name: "missing" })].sort());
    expect(gitOut(vault, "show", `HEAD:${notePath}`)).toBe(original);
    expect(gitOut(vault, "show", `HEAD:${raw}`)).toBe("Original transcript.");
    expect(gitOut(vault, "ls-files", "wiki/life/new.md", "raw/texts/new.md")).toBe("");
    expect(read(".imprnt/index.md")).not.toContain("Broken and unreadable");
    expect(run().findings.map((f) => f.words).sort()).toEqual(r.findings.map((f) => f.words).sort());
  } finally {
    for (const path of shut) permissions(join(vault, path), 0o644);
  }
  expect(of(run(), "broken-link")).toContain("Broken and unreadable links missing, which has no note.");
});

test.skipIf(process.getuid?.() === 0)("[VC05] an unreadable control file still stops the check", () => {
  const path = ".imprnt/index.md";
  run();
  permissions(join(vault, path), 0o000);
  try {
    const e = refusal(run);
    expect(e.code).toBe("CHECK_FAILED");
    // git or the system names the file, the system with its own separators.
    expect(e.message).toMatch(/\.imprnt[\\/]index\.md/);
  } finally { permissions(join(vault, path), 0o644); }
});

test("[RL12] Vault Check reports core's part when it is missing, old or edited, and says to run setup again", () => {
  // A prerelease of this core's version is older than it.
  const current = read(RULES_FILE);
  put(RULES_FILE, current.replace(/version (\d+\.\d+\.\d+)\S*?\. Core keeps/, "version $1-0. Core keeps"));
  expect(of(run(), "core-rules")).toEqual([line("coreRules", { vault: "imprnt", state: "old" })]);
  put(RULES_FILE, current);
  put(RULES_FILE, read(RULES_FILE).replace("Search the vault first", "Search when you like"));
  expect(of(run(), "core-rules")).toEqual([line("coreRules", { vault: "imprnt", state: "edited" })]);
  rmSync(join(vault, RULES_FILE));
  expect(of(run(), "core-rules")).toEqual([line("coreRules", { vault: "imprnt", state: "missing" })]);
});

test("[RL16] Vault Rules over their limit in words are reported", () => {
  const words = read(RULES_FILE).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  settings({ rulesLimit: words });
  expect(of(run(), "rules-over")).toEqual([]);
  put(RULES_FILE, read(RULES_FILE) + "\nmore\n");
  expect(of(run(), "rules-over")).toEqual([line("rulesOver", { vault: "imprnt", n: words + 1, limit: words })]);
});

test("[VC39] a raw record that names a file only in its words makes no file missing, and still holds the name of a file that is there", () => {
  const kept = "a scan";
  put(`files/2026/11/scan-${fp(kept)}.pdf`, kept);
  put("raw/chats/2026-11-03-chat-cccccc/conversation.md", `Files are kept with a fingerprint, such as files/2026/11/lease-abc123.pdf. The scan is files/2026/11/scan-${fp(kept)}.pdf.\n`);
  put("wiki/life/chat.md", note("Chat", { fm: ['source: "[[raw/chats/2026-11-03-chat-cccccc]]"'] }));
  const r = run();
  expect(r.findings.filter((f) => f.kind.startsWith("file-"))).toEqual([]);
});

test("[VC39] whole field and link values are consumed once, while other prose still names missing files", () => {
  const path = `files/2026/11/Scan-${fp("scan")}.pdf, old`;
  put(path, "scan");
  for (const [i, fm] of [[`file: "${path}"`], [`files: ["${path}"]`], ["files:", `  - "${path}"`], ["file: |-", `  ${path}`], [`file: "[[${path}]]"`]].entries())
    put(`wiki/documents/life/scan-${i}.md`, note(`Scan ${i}`, { fm, body: `${BODY} [[people/mara-lind]] [[${path}]]` }));
  put("wiki/life/prose.md", note("Prose", { body: `${BODY} [[people/mara-lind]] Missing files/2026/11/body-abcdef.pdf.` }).replace("summary: About Prose.", 'summary: "Missing files/2026/11/summary-abcdef.pdf."'));
  expect(of(run(), "file-missing").sort()).toEqual([line("fileMissing", { record: "Prose", file: "body-abcdef.pdf" }), "Prose names summary-abcdef.pdf, which is not there."]);
});

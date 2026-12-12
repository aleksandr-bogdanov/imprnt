import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wordCount } from "../notes/note.ts";
import { DEFAULTS } from "../settings/settings.ts";
import { setup } from "../setup/setup.ts";
import { gitOut, scratch, type Scratch } from "../test-scratch.ts";
import { undo } from "../undo/undo.ts";
import { CORE_VERSION } from "../version.ts";
import { writeVault } from "../vault/write.ts";
import { VAULT_BRIEF } from "./brief.ts";
import { RULES_FILE } from "./change.ts";
import { CORE_RULES } from "./core-rules.ts";
import { coreBlock, coreFinding, coreState, installCoreRules, readRules, SHIPPED, splitRules, type CorePart } from "./rules.ts";

let s: Scratch;
let vault: string;
beforeEach(() => { s = scratch(); vault = setup({ fullName: "Mara Lind" }).vault; });
afterEach(() => s.done());

const rulesFile = () => readFileSync(join(vault, RULES_FILE), "utf8");
const putRules = (text: string) => writeFileSync(join(vault, RULES_FILE), text);
const subjects = () => gitOut(vault, "log", "--format=%s").trim().split("\n");
const head = () => gitOut(vault, "rev-parse", "HEAD").trim();
const v = (version: string, text = CORE_RULES): CorePart => ({ version, text });
const OWN_BEFORE = "# Our rules\n\n- Money notes name the account.\n\n";
const OWN_AFTER = "\n## Note shapes\n\n- A note tagged transaction needs an amount and a category.\n";

test("[RL01][RL14] the Vault Rules are one file in the hidden .imprnt/ folder, kept by git, its own part empty at first, and a change to it can be undone", () => {
  expect(existsSync(join(vault, ".imprnt", "rules.md"))).toBe(true);
  expect(splitRules(rulesFile()).own.trim()).toBe("");
  expect(gitOut(vault, "ls-files", RULES_FILE).trim()).toBe(RULES_FILE);
  const before = rulesFile();
  putRules(before + "\n- A rule the person added.\n");
  const commit = writeVault(vault, [{ path: "wiki/a.md", bytes: "# A\n" }], "Saved a").outside!;
  expect(gitOut(vault, "show", "--name-only", "--format=", commit).trim()).toBe(RULES_FILE);
  undo(vault, commit);
  expect(rulesFile()).toBe(before);
});

test("[RL03][SZ30] the Vault Brief is plain commands within its size setting, names only core's tools and no command", () => {
  expect(VAULT_BRIEF.length).toBeLessThanOrEqual(DEFAULTS.vaultBriefChars);
  expect(VAULT_BRIEF).toContain("has a vault");
  expect(VAULT_BRIEF).toContain("Before you say you do not know something about the person, call search.");
  expect(VAULT_BRIEF).toContain("Before you write anything in the vault, call rules");
  expect(VAULT_BRIEF).toContain("A fact is saved only when save answers status saved.");
  // A split's halves are checked by code only for what it can tell; the model keeps every other value (SZ30).
  expect(VAULT_BRIEF).toContain("When you split a note in two, keep every identifier, number and field value of it in one of the halves.");
  const tools = ["save", "search", "rules", "check", "harvest", "documents", "undo", "maintenance"];
  for (const m of VAULT_BRIEF.matchAll(/\bcall (\w+)/g)) expect(tools).toContain(m[1]!);
  expect(VAULT_BRIEF).not.toMatch(/imprnt [a-z]|--|`/);
});

test("[RL05] the Rules tool gives the whole Vault Rules as the file holds them; after an Undo of core's install, no core's part", () => {
  const install = head();
  putRules(OWN_BEFORE + coreBlock(SHIPPED) + OWN_AFTER);
  expect(readRules(vault)).toBe(OWN_BEFORE + coreBlock(SHIPPED) + OWN_AFTER);
  // A file with no core's part gives none: nothing is filled in on read.
  putRules(OWN_BEFORE);
  expect(readRules(vault)).toBe(OWN_BEFORE);
  putRules(coreBlock(SHIPPED));
  undo(vault, install);
  expect(existsSync(join(vault, RULES_FILE))).toBe(false);
  expect(readRules(vault)).toBe("");
});

test("[RL10] the Rules tool gives core's part as the file holds it, an old one too, and changes nothing", () => {
  const old = coreBlock(v("0.0.0-1", "- An old rule of an old core.\n"));
  putRules(OWN_BEFORE + old);
  writeVault(vault, [], "commit the hand edit");
  const at = head();
  expect(readRules(vault)).toBe(OWN_BEFORE + old);
  expect(rulesFile()).toBe(OWN_BEFORE + old);
  expect(head()).toBe(at);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[RL09][RL11] core's part names its version and is replaced in place on an update, one commit with a line, nothing outside touched", () => {
  expect(splitRules(rulesFile()).core!.version).toBe(CORE_VERSION);
  putRules(OWN_BEFORE + coreBlock(v("1.0.0", "- Version one.\n")) + OWN_AFTER);
  writeVault(vault, [], "the person's own rules");
  const at = head();
  const r = installCoreRules(vault, v("1.1.0"));
  expect(r.line).toBe("Core's rules in imprnt are now those of version 1.1.0.");
  expect(gitOut(vault, "rev-list", "--count", `${at}..HEAD`).trim()).toBe("1");
  expect(subjects()[0]).toBe(r.line!);
  expect(rulesFile()).toBe(OWN_BEFORE + coreBlock(v("1.1.0")) + OWN_AFTER);
  // The same version again writes nothing; a file without markers gets core's part added once, at the end.
  expect(installCoreRules(vault, v("1.1.0")).commit).toBeNull();
  putRules(OWN_BEFORE + "\n\n");
  installCoreRules(vault, v("1.2.0"));
  installCoreRules(vault, v("1.3.0"));
  expect(rulesFile()).toBe(OWN_BEFORE + "\n\n" + coreBlock(v("1.3.0")));
  putRules(" \n");
  installCoreRules(vault, v("1.4.0"));
  expect(rulesFile()).toBe(" \n\n" + coreBlock(v("1.4.0")));
  // Markers are found whatever the line endings, so a file saved with CRLF still holds one copy.
  const crlf = (t: string) => t.replace(/\n/g, "\r\n");
  putRules(crlf(OWN_BEFORE + coreBlock(v("1.4.0")) + OWN_AFTER));
  installCoreRules(vault, v("1.5.0"));
  expect(rulesFile()).toBe(crlf(OWN_BEFORE) + coreBlock(v("1.5.0")) + crlf(OWN_AFTER));
});

test("[RL09][RL11] an opening marker with no closing one is refused with the reason, and the vault's lines after it are kept", () => {
  const broken = OWN_BEFORE + coreBlock(v("1.0.0")).replace("<!-- end of imprnt core rules -->\n", "") + OWN_AFTER;
  putRules(broken);
  writeVault(vault, [], "the closing marker deleted by hand");
  const at = head();
  for (const r of [installCoreRules(vault, v("1.1.0"))]) {
    expect(r.line).toBe("Core's rules in imprnt have an opening marker and no closing one, so Core cannot tell its part from the vault's. Put the line <!-- end of imprnt core rules --> back after Core's part. Nothing was changed.");
    expect(r.commit).toBeNull();
  }
  expect(rulesFile()).toBe(broken);
  expect(head()).toBe(at);
  expect(coreFinding(vault, v("1.1.0"))).toBe("old");
});

test("[RL11] an older core leaves a newer core's part as it is and asks for its own update", () => {
  const newer = coreBlock(v("9.0.0", "- A rule of a newer core.\n"));
  putRules(newer);
  writeVault(vault, [], "a newer core");
  const at = head();
  for (const r of [installCoreRules(vault, v("1.0.0"))]) {
    expect(r.line).toBe("The rules of imprnt come from Core version 9.0.0, newer than this Core, 1.0.0. Update Core. Nothing was changed.");
    expect(r.commit).toBeNull();
  }
  expect(rulesFile()).toBe(newer);
  expect(head()).toBe(at);
  // A prerelease is older than its release.
  putRules(coreBlock(v("1.0.0")));
  expect(installCoreRules(vault, v("1.0.0-rc.1")).line).toBe("The rules of imprnt come from Core version 1.0.0, newer than this Core, 1.0.0-rc.1. Update Core. Nothing was changed.");
  putRules(coreBlock(v("1.0.0-rc.9")));
  expect(installCoreRules(vault, v("1.0.0-rc.10")).line).toBe("Core's rules in imprnt are now those of version 1.0.0-rc.10.");
  expect(installCoreRules(vault, v("1.0.0")).line).toBe("Core's rules in imprnt are now those of version 1.0.0.");
});

test("[RL12] running setup again restores an edited or missing part as one commit with a line, and keeps the vault's own lines", () => {
  putRules(OWN_BEFORE + rulesFile().replace("Search the vault first", "Search when you like") + OWN_AFTER);
  expect(coreFinding(vault)).toBe("edited");
  const at = head();
  expect(setup({ fullName: "Mara Lind" }).lines).toContain("Core's rules in imprnt were edited and are restored.");
  // The hand edit is committed first, then the repair is one commit with the line.
  expect(gitOut(vault, "rev-list", "--count", `${at}..HEAD`).trim()).toBe("2");
  expect(subjects()[0]).toBe("Core's rules in imprnt were edited and are restored.");
  expect(rulesFile()).toBe(OWN_BEFORE + coreBlock(SHIPPED) + OWN_AFTER);
  putRules(OWN_BEFORE);
  expect(setup({ fullName: "Mara Lind" }).lines).toContain("Core's rules in imprnt were missing and are restored.");
  expect(coreState(rulesFile(), v("5.0.0"))).toBe("old");
  expect(installCoreRules(vault, v("5.0.0")).line).toBe("Core's rules in imprnt are now those of version 5.0.0.");
  expect(installCoreRules(vault, v("5.0.0")).commit).toBeNull();
});

test("[RL12] after an Undo of core's update, neither setup again nor the same install writes that version again; the next version does", () => {
  installCoreRules(vault, v("1.0.0", "- Version one.\n"));
  const update = installCoreRules(vault, v("1.1.0")).commit!;
  undo(vault, update);
  const undone = rulesFile();
  expect(undone).toBe(coreBlock(v("1.0.0", "- Version one.\n")));
  const at = head();
  expect(installCoreRules(vault, v("1.1.0")).commit).toBeNull();
  expect(coreFinding(vault, v("1.1.0"))).toBeNull();
  expect(head()).toBe(at);
  expect(readRules(vault)).toBe(undone);
  expect(installCoreRules(vault, v("1.2.0")).commit).not.toBeNull();
  expect(rulesFile()).toBe(coreBlock(v("1.2.0")));
});

test("[RL12] after an Undo of setup's update of core's part, running setup again writes nothing", () => {
  putRules(coreBlock(v(`${CORE_VERSION.replace(/-.*$/, "")}-0`)));
  writeVault(vault, [], "an older core's part");
  expect(setup({ fullName: "Mara Lind" }).lines).toContain(`Core's rules in imprnt are now those of version ${CORE_VERSION}.`);
  undo(vault, head());
  const [at, before] = [head(), rulesFile()];
  expect(before).toBe(coreBlock(v(`${CORE_VERSION.replace(/-.*$/, "")}-0`)));
  setup({ fullName: "Mara Lind" });
  expect([head(), rulesFile(), coreFinding(vault)]).toEqual([at, before, null]);
});

test("[RL15] core's part fits in half the rules limit", () => {
  expect(wordCount(coreBlock(SHIPPED))).toBeLessThanOrEqual(DEFAULTS.rulesLimit / 2);
});

test("[RL19] every change to the Vault Rules, a hand edit and an Undo too, is one commit with a line counting the words added and removed", () => {
  putRules(rulesFile().replace("- Save only with the save tool.", "- Save only and always with save tool.") + "\n- Our own rule here.\n");
  writeFileSync(join(vault, "wiki", "people", "mara-lind.md"), "# Mara Lind\n\nEdited by hand.\n");
  const at = head();
  const r = writeVault(vault, [{ path: "wiki/a.md", bytes: "# A\n" }], "Saved a");
  // The hand edits are one outside commit, rules and note together, and its message carries the line.
  expect(gitOut(vault, "rev-list", "--count", `${at}..HEAD`).trim()).toBe("2");
  expect(gitOut(vault, "log", "-1", "--format=%B", r.outside!)).toBe("Written outside the Save tool\n\nThe rules of imprnt changed: 6 words added, 1 removed.\n\n");
  expect(gitOut(vault, "show", "--name-only", "--format=", r.outside!).trim().split("\n").sort()).toEqual([RULES_FILE, "wiki/people/mara-lind.md"]);
  // Core's own update says it too, and so does the Undo of that update.
  const removed = wordCount(splitRules(rulesFile()).core!.text) + 1;
  const update = installCoreRules(vault, v("2.0.0", "- Short.\n")).commit!;
  expect(gitOut(vault, "log", "-1", "--format=%b", update)).toContain(`The rules of imprnt changed: 2 words added, ${removed} removed.`);
  const undone = undo(vault, update).commit;
  expect(gitOut(vault, "log", "-1", "--format=%b", undone)).toContain(`This reverts commit ${update}.`);
  expect(gitOut(vault, "log", "-1", "--format=%b", undone)).toContain(`The rules of imprnt changed: ${removed} words added, 2 removed.`);
  expect(splitRules(rulesFile()).core!.version).toBe(CORE_VERSION);
});

test("[RL17][RL18][RL29] core's part says only a person adds a rule, a rule is edited in its own line, and where a coding rule goes", () => {
  const rules = readRules(vault);
  expect(rules).toContain("Only a person adds, changes or removes a rule, and only when they ask. Never add a rule by yourself and never propose one. What you learn is a fact: put it in a note.");
  expect(rules).toContain("A changed rule is edited in its own line. Never add a second line that corrects an older one");
  expect(rules).toContain("A rule for one code repository only, such as \"here we use pnpm\", belongs in that repository's own agent file");
  expect(rules).toContain("When the person asks, copy it into a repository's agent file yourself: Core writes nothing outside the vault.");
});

test("[X38] core's part says to list what was changed and offer Undo when a request changes mid-way, and never to revert alone", () => {
  expect(readRules(vault)).toContain("When a person changes a request mid-way, list what you already changed and offer Undo. Never revert anything by yourself.");
});

test("[IG08][IG11] core's part says to search first and add to the covering note, and to search for numbers that name one thing", () => {
  const rules = readRules(vault);
  expect(rules).toContain("Search the vault first, and add to the note that already covers the subject. Make a new note only when nothing covers it.");
  expect(rules).toContain("A dated occurrence, such as a car's service, gets a note of its own only when no note covers its subject.");
  expect(rules).toContain("search the vault for every number or code in it that names one thing only, such as a number plate, a policy number or an IBAN");
  expect(rules).toContain("This is your call: code never compares numbers.");
});

test("[IG16][IG17][IG18][IG19] core's part says the data is the note, the lookup test, the two marks and the frontmatter fields", () => {
  const rules = readRules(vault);
  expect(rules).toContain("Copy numbers, IDs, dates, prices, doses, contact details, account and contract numbers, and contract text exactly, in full. Never round them or retell them.");
  expect(rules).toContain("Tables stay tables and lists stay lists.");
  expect(rules).toContain("must be answered from the note alone. Search never reads the raw records");
  expect(rules).toContain("{inferred} after what you concluded, {ambiguous} after what is unclear and needs a person. A line with no mark comes straight from the source.");
  expect(rules).toContain("Every note has these frontmatter fields: type (what it is), summary (one line a reader uses to decide whether to open the note) and tags. The first # heading is its title.");
  expect(rules).toContain("aliases (other names), updated (when it last changed), review_by (when a fact may be out of date) and source (a link to what it was made from)");
});

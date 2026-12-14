import { slug } from "../notes/slug.ts";
import { powerShell } from "../windows.ts";
import { lockFolder } from "../vault/permissions.ts";
import { icacls, userSid } from "../test-permissions.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { harvestSave } from "../harvest/calls.ts";
import { finish } from "../harvest/finish.ts";
import { start } from "../harvest/start.ts";
import { endRun, startRun } from "../maintenance/run.ts";
import { note, NOW, plain, saved, testVault, withZone } from "../save/test-vault.ts";
import { move } from "../zone/move.ts";
import { add } from "../documents/add.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { readSettings } from "../settings/settings.ts";
import { changes, undo } from "../undo/undo.ts";
import { CORE_VERSION } from "../version.ts";
import { gitOut, refusal, scratch, type Scratch } from "../test-scratch.ts";
import { locateVault, machineFile, realPlace } from "../vault/locate.ts";
import { setPerson, setup } from "./setup.ts";

let s: Scratch;
beforeEach(() => { s = scratch(); });
afterEach(() => s.done());

test("[X37] setup tracks settings despite local JSON ignores: harvest, Maintenance and settings Undo work", () => {
  const vault = join(s.root, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, ".gitignore"), "*.json\n");
  setup({ vault, fullName: "Mara Lind" });
  const settings = join(vault, ".imprnt/settings.json");
  const good = readFileSync(settings, "utf8");
  expect(gitOut(vault, "show", "HEAD:.imprnt/settings.json")).toBe(good);
  const h = start(vault, { now: NOW });
  expect(h.status).toBe("started");
  if (h.status !== "started") return;
  saved(harvestSave(h.harvest, { now: NOW, rulesRead: h.rulesStamp, notes: [{ text: plain("Boiler"), area: "life" }] }));
  expect(finish(h.harvest, { now: NOW }).status).toBe("saved");
  expect(readFileSync(join(vault, "wiki/life/boiler.md"), "utf8")).toBe(plain("Boiler"));
  const m = startRun(vault, { now: NOW });
  expect(m.status).toBe("running");
  expect(endRun(m.run, { now: NOW }).status).toBe("done");
  const changed = setPerson(vault, "Mara Rossi");
  expect(changed).not.toBeNull();
  undo(vault, changed!);
  expect(readFileSync(settings, "utf8")).toBe(good);
  writeFileSync(settings, "{");
  const list = changes(vault);
  expect(gitOut(vault, "show", "--name-only", "--format=", list[0]!.commit).trim()).toBe(".imprnt/settings.json");
  undo(vault, list[0]!.commit);
  expect(readFileSync(settings, "utf8")).toBe(good);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[SU03][SU08] setup makes the vault in ~/imprnt: a git repository with an ignore file that leaves out files/ and the system's folder files, one commit, and core's rules in one more", () => {
  const r = setup({ fullName: "Mara Lind" });
  const vault = join(s.home, "imprnt");
  expect(r.vault).toBe(vault);
  expect(r.made).toBe(true);
  expect(r.lines[0]).toBe(`made your vault at ${vault}: a git repository, locked to you, with a README that says what goes where.`);
  expect(gitOut(vault, "log", "--format=%s").trim().split("\n")).toEqual([`Core's rules in imprnt are now those of version ${CORE_VERSION}.`, "Setup: a new vault"]);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
  expect(readFileSync(join(vault, ".gitignore"), "utf8")).toBe("/files/\n.DS_Store\nThumbs.db\ndesktop.ini\n");
  // The system's own folder files, such as the one Finder leaves in every folder it shows, are never committed.
  writeFileSync(join(vault, "wiki", ".DS_Store"), "finder");
  expect(gitOut(vault, "check-ignore", "wiki/.DS_Store").trim()).toBe("wiki/.DS_Store");
  expect(readFileSync(join(vault, ".gitattributes"), "utf8")).toBe("* -text\n");
  mkdirSync(join(vault, "files"));
  writeFileSync(join(vault, "files", "x.bin"), "x");
  expect(gitOut(vault, "check-ignore", "files/x.bin").trim()).toBe("files/x.bin");
});

test("[SU03] setup run again makes only what is missing, refuses a folder in a control file's place, and leaves every note byte for byte", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const note = join(vault, "wiki", "people", "mara-lind.md");
  writeFileSync(note, "---\ntype: person\n---\n\n# Mara Lind\n\nChanged by hand.\n");
  writeFileSync(join(vault, "wiki", "boiler.md"), "a note");
  const readme = join(vault, "README.md");
  rmSync(readme);
  mkdirSync(readme);
  const e = refusal(() => setup({}));
  expect(e.code).toBe("NAME_TAKEN");
  expect(e.message).toContain("README.md");
  rmdirSync(readme);
  const again = setup({ fullName: "Someone Else" });
  expect(again.made).toBe(false);
  expect(again.lines[0]).toBe(`found your vault at ${vault}: 2 notes, left untouched.`);
  expect(readFileSync(note, "utf8")).toContain("Changed by hand.");
  expect(readFileSync(join(vault, "wiki", "boiler.md"), "utf8")).toBe("a note");
  expect(existsSync(readme)).toBe(true);
  expect(existsSync(join(vault, "wiki", "people", "someone-else.md"))).toBe(false);
  expect(readSettings(vault).person).toBe("Mara Lind");
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
});

test("[SU07] setup locks the vault folder to its owner, and says so when it was open", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const privateFolder = () => {
    if (process.platform !== "win32") { expect(statSync(vault).mode & 0o777).toBe(0o700); return; }
    const r = powerShell(`$a = Get-Acl -LiteralPath $env:IMPRNT_ACL_PATH; @{ protected = $a.AreAccessRulesProtected; rules = @($a.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { @{ sid = $_.IdentityReference.Value; rights = $_.FileSystemRights.ToString(); type = $_.AccessControlType.ToString(); inherited = $_.IsInherited; flags = $_.InheritanceFlags.ToString() } }) } | ConvertTo-Json -Depth 4 -Compress`, { IMPRNT_ACL_PATH: vault });
    expect(r.status).toBe(0);
    const acl = JSON.parse(r.stdout);
    expect(acl.protected).toBe(true);
    expect(acl.rules.map((r: any) => r.sid).sort()).toEqual([userSid(), "S-1-5-18"].sort());
    for (const rule of acl.rules) {
      expect(rule.rights).toBe("FullControl");
      expect(rule.type).toBe("Allow");
      expect(rule.inherited).toBe(false);
      expect(rule.flags).toContain("ContainerInherit");
      expect(rule.flags).toContain("ObjectInherit");
    }
  };
  privateFolder();
  if (process.platform === "win32") icacls(vault, "/grant", "*S-1-1-0:(OI)(CI)(RX)");
  else chmodSync(vault, 0o755);
  const again = setup({});
  privateFolder();
  expect(again.lines).toContain(`locked ${vault} to its owner only (was ${process.platform === "win32" ? "open to other accounts" : "755"}).`);
  expect(setup({}).lines.some((l) => l.startsWith("locked "))).toBe(false);
});

// A cold PowerShell module cache, as in every scratch home, writes its progress to stderr, where a refusal would show it.
test.if(process.platform === "win32")("[SU07] a folder that cannot be locked is refused in one plain line, with no PowerShell progress in it", () => {
  const e = refusal(() => lockFolder(join(s.root, "missing")));
  expect(e.code).toBe("VAULT_PERMISSIONS");
  expect(e.message).not.toContain("CLIXML");
  expect(e.message).not.toContain("\n");
});

test("[SU15] setup writes the vault's own person note from the account's full name", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const note = readFileSync(join(vault, "wiki", "people", "mara-lind.md"), "utf8");
  expect(note).toContain("type: person\n");
  expect(note).toContain("\n# Mara Lind\n");
  expect(note).toMatch(/\nsummary: .+\n/);
  expect(note).toMatch(/\ntags: \[.+\]\n/);
  expect(note).toMatch(/\nrole: .+\n/);
  expect(readSettings(vault).person).toBe("Mara Lind");
});

test("[SU15] a rename changes the setting and the person note's heading, adds the old name to its aliases, and keeps its file", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const file = join(vault, "wiki", "people", "mara-lind.md");
  const before = readFileSync(file, "utf8");
  expect(setPerson(vault, "Mara Lind-Rossi")).not.toBeNull();
  expect(setPerson(vault, "Mara Rossi")).not.toBeNull();
  expect(readSettings(vault).person).toBe("Mara Rossi");
  expect(readdirSync(join(vault, "wiki", "people"))).toEqual(["mara-lind.md"]);
  // The summary setup wrote follows the name.
  const expected = before.replace("\n---\n", '\naliases: ["Mara Lind", "Mara Lind-Rossi"]\n---\n').replace("# Mara Lind\n", "# Mara Rossi\n").replace('"Mara Lind, the person', '"Mara Rossi, the person');
  expect(readFileSync(file, "utf8")).toBe(expected);
  expect(gitOut(vault, "status", "--porcelain")).toBe("");
  expect(setPerson(vault, "Mara Rossi")).toBeNull();
  // A heading inside code above the title is not the title: the rename leaves it and finds the note again.
  const coded = readFileSync(file, "utf8").replace("# Mara Rossi\n", "```sh\n# not the title\n```\n\n# Mara Rossi\n");
  writeFileSync(file, coded);
  expect(setPerson(vault, "Mara Lind")).not.toBeNull();
  expect(readFileSync(file, "utf8")).toContain("```sh\n# not the title\n```\n\n# Mara Lind\n");
  expect(setPerson(vault, "Mara Rossi")).not.toBeNull();
  expect(readFileSync(file, "utf8")).toContain("# not the title\n```\n\n# Mara Rossi\n");
  // A note saved with CRLF, its aliases line carrying a comment: the old name joins those aliases, every other byte stays.
  const crlf = (t: string) => t.replace(/\n/g, "\r\n");
  const current = readFileSync(file, "utf8");
  writeFileSync(file, crlf(current.replace(/^aliases: .*$/m, 'aliases: ["M"] # nickname')));
  expect(setPerson(vault, "Mara Lind")).not.toBeNull();
  expect(readFileSync(file, "utf8")).toBe(crlf(current.replace(/^aliases: .*$/m, 'aliases: ["M", "Mara Rossi"]').replace("\n# Mara Rossi\n", "\n# Mara Lind\n").replace('"Mara Rossi, the person', '"Mara Lind, the person')));
  // Aliases as a block list with a blank line and a comment between the items: all of it becomes the one new line.
  const listed = readFileSync(file, "utf8").replace(/^aliases: .*$/m, "aliases:\r\n  - M\r\n\r\n  # old\r\n  - ML");
  writeFileSync(file, listed);
  expect(setPerson(vault, "Mara Rossi")).not.toBeNull();
  expect(readFileSync(file, "utf8")).toBe(listed.replace("aliases:\r\n  - M\r\n\r\n  # old\r\n  - ML", 'aliases: ["M", "ML", "Mara Lind"]').replace("\n# Mara Lind\r", "\n# Mara Rossi\r").replace('"Mara Lind, the person', '"Mara Rossi, the person'));
  expect(setPerson(vault, "Mara Lind")).not.toBeNull();
  // Frontmatter that does not parse is refused with the reason, and nothing is written.
  const broken = readFileSync(file, "utf8").replace("type: person", 'type: "person');
  writeFileSync(file, broken);
  const at = gitOut(vault, "rev-parse", "HEAD");
  const e = refusal(() => setPerson(vault, "Mara Rossi"));
  expect(e.code).toBe("BAD_NOTE");
  expect(e.message).toContain('does not parse: type: "person');
  expect([readFileSync(file, "utf8"), readSettings(vault).person, gitOut(vault, "rev-parse", "HEAD")]).toEqual([broken, "Mara Lind", at]);
});

test("[SU15][SZ27] a rename finds the person note in the shared zone, where the Hub moved it, and changes it there with the setting", () => {
  const t = testVault();
  const zone = withZone(t);
  expect(move(t.vault, { note: "people/mara-lind", to: "household/people/mara-lind", yes: true, now: NOW }).status).toBe("moved");
  const card = join(zone, "people", "mara-lind.md");
  const before = readFileSync(card, "utf8");
  const vaultStatus = gitOut(t.vault, "status", "--porcelain");
  expect(setPerson(t.vault, "Mara Vale")).not.toBeNull();
  expect(readSettings(t.vault).person).toBe("Mara Vale");
  // Its file name is its permanent ID; the old name joins its aliases, and the zone commits it as the person.
  expect(readdirSync(join(zone, "people"))).toEqual(["mara-lind.md"]);
  expect(readFileSync(card, "utf8")).toBe(before.replace("\n---\n", '\naliases: ["Mara Lind"]\n---\n').replace("# Mara Lind\n", "# Mara Vale\n").replace('"Mara Lind, the person', '"Mara Vale, the person'));
  expect([gitOut(zone, "status", "--porcelain"), gitOut(t.vault, "status", "--porcelain")]).toEqual(["", vaultStatus]);
  expect(gitOut(zone, "log", "-1", "--format=%an %s").trim()).toBe("Mara Vale The vault's person is now Mara Vale");
  // A zone without the Hub's rules takes no write of Core's: the setting changes and the card there stays as it is.
  const closed = testVault();
  const closedZone = withZone(closed);
  expect(move(closed.vault, { note: "people/mara-lind", to: "household/people/mara-lind", yes: true, now: NOW }).status).toBe("moved");
  const kept = readFileSync(join(closedZone, "people", "mara-lind.md"), "utf8");
  rmSync(join(closedZone, "_rules.md"));
  gitOut(closedZone, "-c", "user.name=Mara Lind", "-c", "user.email=mara@example.invalid", "commit", "-qam", "No rules");
  expect(setPerson(closed.vault, "Mara Vale")).not.toBeNull();
  expect([readSettings(closed.vault).person, readFileSync(join(closedZone, "people", "mara-lind.md"), "utf8")]).toEqual(["Mara Vale", kept]);
  for (const v of [t, closed]) v.s.done();
});

test.each(["Mara Lind", "Nora Vale", ""])("[SU15] default setup reads the account service's full name: %s", (name) => {
  const bin = join(s.root, "bin");
  mkdirSync(bin);
  const vars: Record<string, string> = {};
  let path = (process.env.PATH ?? "").split(delimiter);
  if (process.platform === "win32") {
    // PowerShell autoloads this scratch account-service module before its installed modules.
    const module = join(bin, "Microsoft.PowerShell.LocalAccounts");
    mkdirSync(module);
    writeFileSync(join(module, "Microsoft.PowerShell.LocalAccounts.psd1"), "@{ RootModule = 'accounts.psm1'; ModuleVersion = '1.0'; FunctionsToExport = @('Get-LocalUser') }");
    writeFileSync(join(module, "accounts.psm1"), `function Get-LocalUser { param($SID) if ($SID.Value -ne [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { throw 'wrong account' }; [pscustomobject]@{ FullName = '${name}' } }; Export-ModuleMember -Function Get-LocalUser`);
    vars.PSModulePath = bin + delimiter + (process.env.PSModulePath ?? "");
    vars.PSExecutionPolicyPreference = "Bypass";
    // Core starts PowerShell from SystemRoot, so the account lookup still works on a PATH that does not name it.
    path = path.filter((dir) => !existsSync(join(dir, "powershell.exe")));
  } else {
    const command = process.platform === "darwin" ? "id" : "getent";
    const flag = process.platform === "darwin" ? "-F" : "passwd";
    const output = process.platform === "darwin" ? name : `mara:x:1000:1000:${name},Office:/tmp:/bin/sh`;
    writeFileSync(join(bin, command), `#!/bin/sh
[ "$#" -eq 2 ] && [ "$1" = '${flag}' ] && [ "$2" = "$EXPECTED_LOGIN" ] || exit 1
printf '%s\\n' '${output}'
`, { mode: 0o755 });
  }
  const script = `import { setup } from ${JSON.stringify(join(import.meta.dir, "setup.ts"))}; setup({});`;
  // Windows spells the variable Path; one key, whatever its case, so the child sees only this PATH.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  const r = spawnSync(process.execPath, ["-e", script], { env: { ...env, EXPECTED_LOGIN: userInfo().username, ...vars, PATH: [bin, ...path].join(delimiter) }, encoding: "utf8" });
  expect(r.status).toBe(0);
  const vault = join(s.home, "imprnt");
  expect(readSettings(vault).person).toBe(name || userInfo().username);
  const person = name || userInfo().username;
  expect(readFileSync(join(vault, "wiki/people", `${slug(person)}.md`), "utf8")).toContain(`\n# ${person}\n`);
});

test("[SU15] an account with no full name gets its login as the person, said in a line", () => {
  const r = setup({ fullName: "" });
  const login = userInfo().username;
  expect(readSettings(r.vault).person).toBe(login);
  expect(r.lines.some((l) => l.includes("has no full name"))).toBe(true);
});

test("[X01] the vault's place and person come from this machine's account, never from fixed values", () => {
  const first = setup({ fullName: "Мара Линд" });
  expect(first.vault).toBe(join(s.home, "imprnt"));
  expect(existsSync(join(first.vault, "wiki", "people", "мара-линд.md"))).toBe(true);
  // A second machine: another home and another account.
  const other = join(s.root, "other-home");
  mkdirSync(other);
  process.env.HOME = other;
  const second = setup({ fullName: "Dr Rossi" });
  expect(second.vault).toBe(join(other, "imprnt"));
  expect(readdirSync(join(second.vault, "wiki", "people"))).toEqual(["dr-rossi.md"]);
  expect(readSettings(second.vault).person).toBe("Dr Rossi");
});

test("[SU24] a new vault holds only the README, .imprnt/, the person note and its git repository", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  expect(readdirSync(vault).sort()).toEqual([".git", ".gitattributes", ".gitignore", ".imprnt", "README.md", "wiki"]);
  expect(readdirSync(join(vault, "wiki"))).toEqual(["people"]);
  expect(readdirSync(join(vault, "wiki", "people"))).toEqual(["mara-lind.md"]);
  expect(gitOut(vault, "ls-files").trim().split("\n").sort()).toEqual([".gitattributes", ".gitignore", ".imprnt/rules.md", ".imprnt/settings.json", "README.md", "wiki/people/mara-lind.md"]);
});

test("[SU24][DC26] binaries sit in files/, outside git, but an evergreen document's file, which sits next to its card in wiki/, in git", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const rulesRead = rulesStamp(readRules(vault));
  const card = (title: string) => note({ type: "document", summary: `${title}.`, tags: ["papers"], owner: "[[people/mara-lind]]", issuer: "City of Lindau", issued: "2024-03-01" }, title, `Of [[people/mara-lind]].`);
  const a = add(vault, { parts: [
    { file: new Uint8Array([0xff, 0xd8, 0x00, 0xd9]), ext: ".jpg", document: "yes", evergreen: true, card: card("Passport"), area: "life" },
    { file: new TextEncoder().encode("bill"), ext: ".pdf", document: "yes", card: card("Bill") },
  ], rulesRead, now: NOW });
  expect(a.status).toBe("saved");
  expect(readdirSync(vault).sort()).toEqual([".git", ".gitattributes", ".gitignore", ".imprnt", "README.md", "files", "wiki"]);
  const tracked = gitOut(vault, "ls-files").trim().split("\n");
  expect(tracked).toContain("wiki/documents/life/passport.jpg");
  expect(tracked.filter((p) => p.startsWith("files/"))).toEqual([]);
  expect(readdirSync(join(vault, "files", "2026", "11"))).toEqual([expect.stringMatching(/^bill-[0-9a-f]{6}\.pdf$/)]);
});

test("[SU26] a new vault's README says what goes where, and its last line is the line for agents", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const readme = readFileSync(join(vault, "README.md"), "utf8").replace(/\n  /g, " ");
  expect(readme).toContain("This folder is one person's memory: their notes, kept as plain text files in a git repository");
  for (const line of [
    "- `wiki/`: the notes. Each note is a markdown file about one person, company, thing, project or subject.",
    "- `raw/`: the raw records, the unchanged text a note was made from, such as a transcript or a pasted message.",
    "An evergreen document, such as a passport, keeps its file next to its card, under the same name, in `wiki/documents/`.",
    "- `files/`: every other binary file, such as voice audio, photos and the originals of archive documents. Git does not keep this folder",
    "- `.imprnt/`: the files imprnt keeps for itself, such as its settings, the index and the tag list.",
  ]) expect(readme).toContain(line);
  expect(readme.trimEnd().split("\n").at(-1)).toBe("Agents: this is the person's memory. Read and change it only through the imprnt tools. Never edit these files directly.");
});

test("[SU10][SU11] one vault per machine: a second setup elsewhere refuses and names the first, and commands use the first", () => {
  const a = join(s.root, "a");
  const b = join(s.root, "b");
  setup({ vault: a, fullName: "Mara Lind" });
  expect(readFileSync(machineFile(), "utf8")).toBe(a + "\n");
  const e = refusal(() => setup({ vault: b, fullName: "Mara Lind" }));
  expect(e.code).toBe("SECOND_VAULT");
  expect(e.message).toBe(`this machine already has a vault at ${a}, and a machine holds one vault. Nothing was made.`);
  expect(existsSync(b)).toBe(false);
  expect(locateVault()).toBe(a);
  expect(existsSync(join(s.home, "imprnt"))).toBe(false);
  // The settings file is what makes the folder a vault: without it, .imprnt/ and .git/ alone are no vault.
  rmSync(join(a, ".imprnt", "settings.json"));
  expect(refusal(() => locateVault()).code).toBe("NO_VAULT");
});

test("[SU11] while ~/imprnt holds a vault and no machine file names one, setup elsewhere refuses and names ~/imprnt", () => {
  setup({ fullName: "Mara Lind" });
  rmSync(machineFile());
  const e = refusal(() => setup({ vault: join(s.root, "b") }));
  expect(e.message).toContain(`a vault at ${join(s.home, "imprnt")}`);
  expect(existsSync(join(s.root, "b"))).toBe(false);
});

test("[SU11] --unsafe-multiple-vaults makes a second vault and leaves the machine file naming the first", () => {
  const a = join(s.root, "a");
  setup({ vault: a, fullName: "Mara Lind" });
  const r = setup({ vault: join(s.root, "b"), unsafeMultipleVaults: true, fullName: "Mara Lind" });
  expect(r.made).toBe(true);
  expect(readFileSync(machineFile(), "utf8")).toBe(a + "\n");
});

test("[SU04] setup refuses a folder inside another vault, judged by where a link really leads", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  // With the override, one vault per machine cannot refuse it, so only the nesting check can.
  const e = refusal(() => setup({ vault: join(vault, "wiki"), unsafeMultipleVaults: true }));
  expect(e.code).toBe("INSIDE_VAULT");
  expect(e.message).toBe(`refusing: ${join(vault, "wiki")} is inside the vault at ${vault}.`);
  const link = join(s.root, "looks-outside");
  symlinkSync(join(vault, "wiki"), link);
  const viaLink = refusal(() => setup({ vault: join(link, "deeper"), unsafeMultipleVaults: true }));
  expect(viaLink.message).toBe(`refusing: ${join(vault, "wiki", "deeper")} is inside the vault at ${vault}.`);
  expect(existsSync(join(vault, "wiki", "deeper"))).toBe(false);
});

test("[SU13] a copied vault becomes another machine's vault when setup names it with --vault, and no note changes", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const copy = join(s.root, "usb", "imprnt");
  cpSync(vault, copy, { recursive: true });
  const note = readFileSync(join(copy, "wiki", "people", "mara-lind.md"));
  const head = gitOut(copy, "rev-parse", "HEAD");
  // Another machine: another home, with no vault yet.
  process.env.HOME = join(s.root, "other-home");
  mkdirSync(process.env.HOME);
  const r = setup({ vault: copy });
  expect(r.made).toBe(false);
  expect(readFileSync(machineFile(), "utf8")).toBe(copy + "\n");
  expect(locateVault()).toBe(copy);
  // No commit and a clean tree: no note changed. The person note is checked byte for byte too.
  expect(readFileSync(join(copy, "wiki", "people", "mara-lind.md")).equals(note)).toBe(true);
  expect(gitOut(copy, "rev-parse", "HEAD")).toBe(head);
  expect(gitOut(copy, "status", "--porcelain")).toBe("");
});

test("[SU13][SU11] a vault moved to another folder on the same machine is taken there by setup --vault, and no note changes", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const moved = join(s.root, "documents", "imprnt");
  mkdirSync(join(s.root, "documents"));
  renameSync(vault, moved);
  const head = gitOut(moved, "rev-parse", "HEAD");
  const r = setup({ vault: moved });
  expect(r.made).toBe(false);
  expect(readFileSync(machineFile(), "utf8")).toBe(moved + "\n");
  expect(locateVault()).toBe(moved);
  expect(existsSync(vault)).toBe(false);
  expect(gitOut(moved, "rev-parse", "HEAD")).toBe(head);
});

test("[X09] a machine file naming a folder with no vault is refused, never swapped for ~/imprnt or made again by a command", () => {
  const gone = join(s.root, "gone");
  mkdirSync(join(s.home, ".config", "imprnt"), { recursive: true });
  writeFileSync(machineFile(), gone + "\n");
  mkdirSync(join(s.home, "imprnt"));
  const e = refusal(() => locateVault());
  expect(e.code).toBe("NO_VAULT");
  expect(e.message).toBe(`no vault at ${gone}.`);
  expect(existsSync(gone)).toBe(false);
  expect(readdirSync(join(s.home, "imprnt"))).toEqual([]);
});

test("[X09] a settings file broken by hand is refused with the reason and left as it is", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  const file = join(vault, ".imprnt", "settings.json");
  writeFileSync(file, "{ \"person\": \"Mara Lind\",");
  for (const call of [() => setup({}), () => setPerson(vault, "Dr Rossi")]) {
    const e = refusal(call);
    expect(e.code).toBe("BAD_SETTINGS");
    expect(e.message).toContain("does not parse as JSON");
    expect(readFileSync(file, "utf8")).toBe("{ \"person\": \"Mara Lind\",");
  }
});

test("[X09] a vault folder whose git repository is gone is refused with what to do, and setup makes the repository again", () => {
  const { vault } = setup({ fullName: "Mara Lind" });
  rmSync(join(vault, ".git"), { recursive: true });
  const e = refusal(() => setPerson(vault, "Dr Rossi"));
  expect(e.code).toBe("NO_VAULT");
  expect(e.message).toBe(`the vault at ${vault} has no git repository, so nothing can be written. Run setup with --vault naming it to make one.`);
  setup({ vault });
  expect(setPerson(vault, "Dr Rossi")).not.toBeNull();
});


test("[SU04][X04] resolving a new vault path terminates even when its Windows drive is absent", () => {
  if (process.platform === "win32") {
    const drive = [..."ZYXWVUTSRQPONMLKJIHGFEDCBA"].find((d) => !existsSync(`${d}:\\`));
    if (!drive) throw new Error("this test needs one unmounted drive letter");
    const script = `import { realPlace } from ${JSON.stringify(join(import.meta.dir, "../vault/locate.ts"))};
try { realPlace(${JSON.stringify(`${drive}:\\Temp\\imprnt-missing-drive`)}); } catch (e) { console.log(e.code); }`;
    const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 5000, env: { ...process.env } });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("NO_VAULT");
  } else {
    expect(realPlace(join(s.root, "missing", "vault"))).toBe(join(s.root, "missing", "vault"));
  }
});

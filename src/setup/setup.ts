import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { CoreError } from "../errors.ts";
import { git, initRepo } from "../git/git.ts";
import { markdownLines, parseNote, valuesOf } from "../notes/note.ts";
import { slug } from "../notes/slug.ts";
import { listWiki } from "../notes/wiki.ts";
import { readSettings, SETTINGS_FILE, settingsWith } from "../settings/settings.ts";
import { defaultVault, enclosingVault, isVault, machineVault, openVault, realPlace, recordedVault, recordMachineVault, type VaultChoice } from "../vault/locate.ts";
import { SYSTEM_FILES } from "../vault/layout.ts";
import { lockFolder } from "../vault/permissions.ts";
import { locked } from "../vault/lock.ts";
import { writeVault, type FileWrite } from "../vault/write.ts";
import { holdingBoth, writePair } from "../zone/write.ts";
import { zoneOf, type Zone } from "../zone/zone.ts";
import { commitAround, type Around } from "../save/around.ts";
import { accountFullName } from "./account.ts";
import { installCoreRules } from "../rules/rules.ts";
import { README } from "./readme.ts";
import { line, type Line } from "../text/catalog.ts";

export interface SetupOptions extends VaultChoice {
  /** The account's full name; read from the machine account when not given. */
  fullName?: string;
  /** The moment of the run, for the check of what was written around core; the clock when not given. */
  now?: Date;
}

export interface SetupResult {
  vault: string;
  made: boolean;
  lines: Line[];
  /** On a vault that existed: what was written around core's tools, committed first, with what it breaks (X39). */
  around?: Around;
}

/**
 * Makes the machine's vault, or finds it and makes only what is missing (SU03). An existing note is never touched, and
 * a setup that stopped half way is finished by running it again.
 */
export function setup(opts: SetupOptions = {}): SetupResult {
  const machine = machineVault();
  const target = realPlace(opts.vault ?? machine ?? defaultVault());
  const outer = enclosingVault(target);
  if (outer) throw new CoreError("INSIDE_VAULT", line("insideVault", { folder: target, vault: outer }));
  // The machine's vault counts only while its folder is still a vault: one moved or copied elsewhere is taken where
  // setup names it now (SU11 SU13).
  const other = machine !== undefined && realPlace(machine) !== target && isVault(realPlace(machine));
  if (other && !opts.unsafeMultipleVaults) throw new CoreError("SECOND_VAULT", line("secondVault", { folder: realPlace(machine) }));

  const existed = isVault(target);
  const lines: Line[] = [];
  mkdirSync(target, { recursive: true });
  const was = lockFolder(target);
  if (existed && was !== null) lines.push(line("locked", { folder: target, mode: was }));

  // The lock lives in the repository, so the repository comes first.
  if (!existsSync(join(target, ".git"))) git(target, ["init", "-q"]);
  let around: Around | undefined;
  locked(target, () => {
    let person = missing(target, SETTINGS_FILE) ? undefined : readSettings(target).person;
    const writes: FileWrite[] = [];
    if (!person) {
      const account = opts.fullName === undefined ? accountFullName() : { name: opts.fullName, login: userInfo().username };
      person = account.name.trim() || account.login;
      if (!account.name.trim()) lines.push(line("noFullName", { person }));
      const note = `wiki/people/${slug(person)}.md`;
      if (missing(target, note)) writes.push({ path: note, bytes: personNote(person) });
      writes.push({ path: SETTINGS_FILE, bytes: settingsWith(target, { person }) });
    }
    if (missing(target, "README.md")) writes.push({ path: "README.md", bytes: README });
    // Only the top files/ is left out of git, never a folder of that name deeper down, and so are the files a system
    // leaves in the folders it shows; git converts no byte.
    for (const [file, wanted] of [[".gitignore", ["/files/", ...SYSTEM_FILES]], [".gitattributes", ["* -text"]]] as const) {
      const now = missing(target, file) ? "" : readFileSync(join(target, file), "utf8");
      const add = wanted.filter((l) => !now.split("\n").includes(l));
      if (add.length) writes.push({ path: file, bytes: (now && !now.endsWith("\n") ? now + "\n" : now) + add.map((l) => l + "\n").join("") });
    }
    initRepo(target, person);
    // Setup writes, so on a vault that exists it first commits what was written around core (X39).
    if (existed) around = commitAround(target, opts.now ?? new Date());
    writeVault(target, writes, existed ? "Setup: added what the vault was missing" : "Setup: a new vault");
    // Setup is how core is installed, so it puts core's part of the Vault Rules in place, as a commit of its own (RL11).
    const rules = installCoreRules(target);
    if (rules.line) lines.push(rules.line);
  });
  // A second vault made with --unsafe-multiple-vaults is never recorded: the machine file keeps naming the first.
  const second = other;
  const recorded = recordedVault();
  if (!second && (recorded === undefined || realPlace(recorded) !== target)) recordMachineVault(target);

  lines.unshift(existed
    ? line("existingVault", { folder: target, n: listWiki(target, readSettings(target).sharedFolders).notes.length })
    : line("newVault", { folder: target }));
  return { vault: target, made: !existed, lines, ...(around ? { around } : {}) };
}

/**
 * Changes whose own notes the vault holds (SU15). The person note keeps its file name, its permanent ID: its heading
 * becomes the new name and the old name joins its aliases. A person note the Hub moved into the shared zone (SZ27) is
 * written there as any shared note is, in the same change.
 */
export function setPerson(folder: string, name: string): string | null {
  const vault = openVault(folder);
  const to = name.trim();
  if (!to) throw new CoreError("BAD_SETTINGS", "the vault's person needs a name.");
  const settings = readSettings(vault);
  const zone = zoneOf(vault, settings);
  return holdingBoth(vault, zone, () => {
    const from = readSettings(vault).person;
    if (from === to) return null;
    const writes: FileWrite[] = [{ path: SETTINGS_FILE, bytes: settingsWith(vault, { person: to }) }];
    const note = from === undefined ? undefined : personNoteOf(vault, from, zone);
    if (note) writes.push({ path: note, bytes: renamed(readFileSync(join(vault, note), "utf8"), from!, to) });
    return writePair(vault, zone, writes, `The vault's person is now ${to}`, to).commit;
  });
}

/**
 * The person note: the note in `wiki/people/` whose heading is the person's name, whatever its file is called, or else
 * the one in the zone's `people/`, where the Hub moves it (SZ27), when Core writes the zone (SZ21).
 */
function personNoteOf(vault: string, person: string, zone: Zone | null): string | undefined {
  for (const folder of ["wiki/people", ...(zone?.rules ? [`${zone.folder}/people`] : [])]) {
    const dir = join(vault, folder);
    if (!existsSync(dir)) continue;
    const file = readdirSync(dir).sort().find((f) => f.endsWith(".md") && parseNote(readFileSync(join(dir, f), "utf8")).title === person);
    if (file) return `${folder}/${file}`;
  }
  return undefined;
}

/**
 * The note with its title set to the new name and the old name added to its aliases, as the parser reads both; every
 * other line keeps its bytes and its line ending. A note whose frontmatter does not parse is refused, never guessed at.
 */
function renamed(note: string, from: string, to: string): string {
  const parsed = parseNote(note);
  if (parsed.problem) throw new CoreError("BAD_NOTE", `the person note's frontmatter does not parse: ${parsed.problem}. Fix it, then change the name again. Nothing was changed.`);
  const lines = note.split("\n");
  const bare = (l: string) => l.replace(/\r$/, "");
  const eol = (l: string) => (l.endsWith("\r") ? "\r" : "");
  let close = bare(lines[0] ?? "") === "---" ? lines.findIndex((l, i) => i > 0 && bare(l) === "---") : -1;
  if (close < 0) { lines.unshift("---", "---", ""); close = 1; }
  const aliases = [...new Set([...valuesOf(parsed.fields.aliases), from])];
  const line = `aliases: [${aliases.map((a) => JSON.stringify(a)).join(", ")}]${eol(lines[close]!)}`;
  const key = lines.findIndex((l, i) => i > 0 && i < close && /^aliases:/.test(l));
  // The aliases field is its key line and the item or text lines under it, blank and comment lines between them
  // included, all replaced by one line; a blank or comment line after the last item stays.
  let span = 1;
  for (let i = 1; key >= 0 && key + i < close; i++) {
    const l = bare(lines[key + i]!);
    if (/^[ \t-]/.test(l) && l.trim() !== "" && !l.trim().startsWith("#")) span = i + 1;
    else if (l.trim() !== "" && !l.trim().startsWith("#")) break;
  }
  lines.splice(key < 0 ? close : key, key < 0 ? 0 : span, line);
  close += key < 0 ? 1 : 1 - span;
  // The summary setup wrote names the person too; one written by hand stays as it is.
  const summary = lines.findIndex((l, i) => i > 0 && i < close && /^summary:/.test(l));
  if (summary >= 0 && valuesOf(parsed.fields.summary)[0] === ownSummary(from)) lines[summary] = `summary: ${JSON.stringify(ownSummary(to))}${eol(lines[summary]!)}`;
  const at = markdownLines(lines.slice(close + 1).join("\n")).findIndex((l) => l.heading?.level === 1);
  if (at >= 0) lines[close + 1 + at] = `# ${to}${eol(lines[close + 1 + at]!)}`;
  const out = lines.join("\n");
  // Whatever the hand-written form was, a note this rename cannot write cleanly is refused, never written broken.
  const again = parseNote(out);
  if (again.problem || again.title !== to) throw new CoreError("BAD_NOTE", `the person note could not be renamed cleanly${again.problem ? `: ${again.problem}` : ""}. Edit its aliases by hand, then change the name again. Nothing was changed.`);
  return out;
}

/** True when nothing holds the name; a folder or a link in its place is refused, never written over. */
function missing(vault: string, path: string): boolean {
  let st;
  try { st = lstatSync(join(vault, path)); } catch { return true; }
  if (st.isFile()) return false;
  throw new CoreError("NAME_TAKEN", line("nameTaken", { file: path, what: st.isDirectory() ? "a folder" : "a link" }));
}

/** The summary setup writes into the vault's own person note. */
const ownSummary = (name: string) => `${name}, the person whose vault this is.`;

function personNote(name: string): string {
  return `---\ntype: person\nsummary: ${JSON.stringify(ownSummary(name))}\ntags: [person]\nrole: the vault's own person\n---\n\n# ${name}\n\nThe person whose notes this vault holds.\n`;
}

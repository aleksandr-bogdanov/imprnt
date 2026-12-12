// Test-only: a scratch vault with its person, and short ways to write notes and save them as a session that read the rules.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseNote, valuesOf } from "../notes/note.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { openNote } from "../search/open.ts";
import { setup } from "../setup/setup.ts";
import { gitOut, scratch, type Scratch } from "../test-scratch.ts";
import { save, type NoteUpdate, type SaveAnswer, type SaveRequest } from "./save.ts";
import { writeVault } from "../vault/write.ts";

export const NOW = new Date(2026, 10, 12, 10, 0);

export interface TestVault {
  s: Scratch;
  vault: string;
  /** Saves as a session that read the current rules. */
  saveAs: (req: Omit<SaveRequest, "rulesRead" | "now"> & { rulesRead?: string | null }) => SaveAnswer;
  /**
   * Saves notes whose lines carry who said them and when, as a note holds them after earlier changed facts: Save takes
   * each text without those marks, since the model never writes them (SZ37), and its commit then holds the text as given.
   */
  saveHeld: (req: Omit<SaveRequest, "rulesRead" | "now"> & { rulesRead?: string | null }) => Extract<SaveAnswer, { status: "saved" }>;
  read: (path: string) => string;
  has: (path: string) => boolean;
  commits: () => number;
  head: () => string;
  status: () => string;
  /** A whole-text update of a note, with the fingerprint of the note as it is now, as Open gives it. */
  upd: (id: string, text: string, removes?: string[]) => NoteUpdate;
  /** The values of a field of a stored note. */
  field: (path: string, name: string) => string[];
}

export function testVault(): TestVault {
  const s = scratch();
  const vault = setup({ fullName: "Mara Lind" }).vault;
  return { s, vault, ...accessors(vault) };
}

/** A mark of who said a line and when, wherever a line holds one. */
const STAMPS = / \(said [0-9][0-9 T:.Z+-]*? by [^()]*\)/g;

function accessors(vault: string): Omit<TestVault, "s" | "vault"> {
  const saveAs: TestVault["saveAs"] = (req) => save(vault, { now: NOW, rulesRead: rulesStamp(readRules(vault)), ...req });
  return {
    saveAs,
    saveHeld: (req) => {
      const given = req.notes.flatMap((n) => ("text" in n && typeof n.text === "string" ? [n.text] : []));
      const a = saved(saveAs({ ...req, notes: req.notes.map((n) => ("text" in n && typeof n.text === "string" ? { ...n, text: n.text.replace(STAMPS, "") } : n)) }));
      for (const text of given.filter((x) => x !== x.replace(STAMPS, ""))) {
        const at = a.notes.find((n) => readFileSync(join(vault, n.path), "utf8") === text.replace(STAMPS, ""));
        if (!at) throw new Error(`saveHeld: no saved note holds ${JSON.stringify(text.replace(STAMPS, ""))}`);
        writeFileSync(join(vault, at.path), text);
      }
      gitOut(vault, "add", "-A");
      gitOut(vault, "commit", "-q", "--amend", "--no-edit");
      return { ...a, commit: gitOut(vault, "rev-parse", "HEAD").trim() };
    },
    read: (p) => readFileSync(join(vault, p), "utf8"),
    has: (p) => existsSync(join(vault, p)),
    commits: () => Number(gitOut(vault, "rev-list", "--count", "HEAD").trim()),
    head: () => gitOut(vault, "rev-parse", "HEAD").trim(),
    status: () => gitOut(vault, "status", "--porcelain"),
    upd: (id, text, removes) => ({ id, text, read: openNote(vault, id).fingerprint, ...(removes ? { removes } : {}) }),
    field: (p, name) => valuesOf(parseNote(readFileSync(join(vault, p), "utf8")).fields[name]),
  };
}

/** A note's text from its fields, written as YAML lines, its title and its body. */
export function note(fields: Record<string, string | string[]>, title: string, body = "Some text."): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n\n# ${title}\n\n${body}\n`;
}

/** The vault's own person, whom a first note can link (SU15). */
export const MARA = "[[people/mara-lind]]";

/** A plain note in an area that links the vault's person. */
export const plain = (title: string, body = `About ${MARA}.`, extra: Record<string, string | string[]> = {}) =>
  note({ type: "note", summary: `${title}, a note.`, tags: ["home"], ...extra }, title, body);

export function saved(a: SaveAnswer): Extract<SaveAnswer, { status: "saved" }> {
  if (a.status !== "saved") throw new Error(`expected saved, got ${JSON.stringify(a, null, 1)}`);
  return a;
}

export function refused(a: SaveAnswer): Extract<SaveAnswer, { status: "refused" }> {
  if (a.status !== "refused") throw new Error(`expected refused, got ${JSON.stringify(a, null, 1)}`);
  return a;
}

/** The rule text the Hub writes at the zone's top, the household's people above it (SZ07 SZ04), for tests. */
export const ZONE_RULES_TEXT = "The household's people: Mara Lind, Sam Okafor.\n\nYou decide where one note from a person's private vault belongs: \"household\" or \"personal\". 6. Anything else: personal.\n\nLanguage: English.\n";

/**
 * The household's shared zone in a test vault: its own repository at wiki/household, declared in the vault's settings,
 * with the zone's rules unless `rules` is null, as the Hub joins a vault to the zone (SZ20).
 */
export function withZone(t: TestVault, rules: string | null = ZONE_RULES_TEXT, from?: string): string {
  const dir = join(t.vault, "wiki", "household");
  if (from) gitOut(t.vault, "clone", "-q", from, dir);
  else {
    mkdirSync(dir, { recursive: true });
    gitOut(dir, "init", "-q", "-b", "main");
    if (rules !== null) writeFileSync(join(dir, "_rules.md"), rules);
    writeFileSync(join(dir, ".gitignore"), "/_files/\n.imprnt/\n");
    gitOut(dir, "add", "-A");
    gitOut(dir, "-c", "user.name=Mara Lind", "-c", "user.email=mara@example.invalid", "commit", "-q", "--allow-empty", "-m", "The shared zone");
  }
  const settings = JSON.parse(readFileSync(join(t.vault, ".imprnt/settings.json"), "utf8"));
  writeVault(t.vault, [{ path: ".imprnt/settings.json", bytes: JSON.stringify({ ...settings, sharedFolders: ["wiki/household"] }, null, 2) + "\n" }], "Join the shared zone");
  return dir;
}

/** A second person's vault on the same machine, in the same scratch folder, for the household's other member. */
export function otherVault(t: TestVault, fullName = "Sam Okafor"): TestVault {
  const vault = setup({ vault: join(t.s.root, "sam-vault"), fullName, unsafeMultipleVaults: true }).vault;
  return { ...t, vault, ...accessors(vault) };
}

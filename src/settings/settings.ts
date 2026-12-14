import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { VAULT_BRIEF } from "../rules/brief.ts";
import { CoreError } from "../errors.ts";

/** The vault's settings file, in git with the vault, so a copy of the vault carries them. */
export const SETTINGS_FILE = ".imprnt/settings.json";

export interface Settings {
  /** Whose own notes the vault holds (SU15). */
  person?: string;
  /** How many hex characters of a fingerprint a kept file's name carries (IG34 DC26). */
  fingerprintLength: number;
  /** How long a call waits for another session to finish with the vault before it refuses (X04). */
  lockWaitSeconds: number;
  /** The folder inside `wiki/` that is the shared folder, its own git repository, as a vault path; at most one (VC18 VC37 SZ25). */
  sharedFolders: string[];
  /** Tags shorter than this are never reported as alike (VC16). */
  shortestTagCompared: number;
  /** How many letters longer a tag may be than the tag it starts with, to be reported as alike (VC16). */
  longestTagStart: number;
  /** How many letters two tags may differ by to be reported as alike (VC16). */
  lettersApart: number;
  /** The most characters the Vault Brief may hold, so engines that cut a server's instructions keep all of it (RL03). */
  vaultBriefChars: number;
  /** The most words the Vault Rules may hold, core's part included (RL16). */
  rulesLimit: number;
  /** A paragraph a search returns longer than this many characters is cut (RC19). */
  longestParagraph: number;
  /** A question longer than this many characters is refused (RC20). */
  longestQuestion: number;
  /** How much a word in the title, file name or other names counts (RC10). */
  titleWeight: number;
  /** How much a word in the tags counts (RC10). */
  tagWeight: number;
  /** How much a word in the summary or the text counts (RC10). */
  textWeight: number;
  /** How fast a word's repeats in one note stop adding score: BM25's k1 (RC09). */
  repeatLimit: number;
  /** How much a long summary or text is held back against a short one: BM25's b for those fields (RC10). */
  lengthFactor: number;
  /** The share of its score a note keeps when it matches one word of many (RC14). */
  partialMatchShare: number;
  /** How close, in words, question words must sit to lift a note (RC14). */
  nearnessWindow: number;
  /** How much close question words lift a note, and the most share of its score they may add (RC14). */
  nearnessWeight: number;
  /** Whether English word forms are folded together (RC13). */
  wordForms: boolean;
  /** The folders inside `wiki/` that notes are put in by subject, the vault's areas (IG20). */
  areaFolders: string[];
  /** The most characters in a note's file name; a longer one is refused, never cut (IG48). */
  longestNoteName: number;
  /** The most characters in a note's summary; a longer one is refused (IG48). */
  longestSummary: number;
  /** The most characters of text one save takes as its source (IG04 X02). */
  largestSource: number;
  /** A harvest that finishes later than this many minutes after its start fails (HV17). */
  harvestTimeLimitMinutes: number;
  /** A Vault Maintenance run that goes on longer than this many minutes after its start stops and fails (VU10 VU30). */
  maintenanceTimeLimitMinutes: number;
  /** The most kilobytes of questions, proposals and listed items one running reply of Vault Maintenance shows (VU49). */
  maintenanceReplyKB: number;
  /** A note whose body holds more words than this is listed for a compaction, a split or deletion (VU43). */
  oversizedNoteWords: number;
  /** A project marked active whose note has not changed for this many days is listed for the person (VU47). */
  quietProjectDays: number;
  /** A file in `files/` that no record has named for this many days is removed (VU37). */
  fileSweepDays: number;
  /** How many findings of one kind the CLI's check shows before it counts the rest (X02). */
  findingLinesPerKind: number;
}

export const DEFAULTS: Settings = {
  fingerprintLength: 6,
  lockWaitSeconds: 10,
  sharedFolders: [],
  shortestTagCompared: 4,
  longestTagStart: 3,
  lettersApart: 1,
  vaultBriefChars: 1000,
  rulesLimit: 8000,
  longestParagraph: 1200,
  longestQuestion: 2000,
  titleWeight: 3,
  tagWeight: 2,
  textWeight: 1,
  repeatLimit: 1.5,
  lengthFactor: 0.5,
  partialMatchShare: 0.5,
  nearnessWindow: 25,
  nearnessWeight: 0.35,
  wordForms: true,
  areaFolders: ["work", "health", "finances", "life"],
  longestNoteName: 60,
  longestSummary: 300,
  largestSource: 2000000,
  harvestTimeLimitMinutes: 60,
  maintenanceTimeLimitMinutes: 60,
  maintenanceReplyKB: 60,
  oversizedNoteWords: 8000,
  quietProjectDays: 90,
  fileSweepDays: 30,
  findingLinesPerKind: 25,
};

/** The folders the note types own inside `wiki/` (IG20), which an area folder can never be. */
export const TYPE_FOLDERS = ["people", "orgs", "things", "projects", "mistakes", "events", "documents"] as const;

/** The folder of the bundles' cards inside `documents/`, beside the area folders (IG49). */
export const BUNDLES = "bundles";

/** The folder of the archive cards inside `documents/`, one folder per year beside the area folders (DC28). */
export const ARCHIVE = "archive";

/** The settings that are whole numbers, with the smallest value each may take. */
const COUNTS: [keyof Settings, number][] = [
  ["shortestTagCompared", 1], ["longestTagStart", 0], ["lettersApart", 0], ["rulesLimit", 1],
  ["longestParagraph", 1], ["longestQuestion", 1], ["nearnessWindow", 1], ["longestNoteName", 1], ["longestSummary", 1],
  ["largestSource", 1], ["harvestTimeLimitMinutes", 1],
  ["maintenanceTimeLimitMinutes", 1], ["maintenanceReplyKB", 1], ["oversizedNoteWords", 1], ["quietProjectDays", 1], ["fileSweepDays", 1], ["findingLinesPerKind", 1],
];

/**
 * Settings whose least value is what Core sends, so a later Core may raise it past a value a vault holds: such a value
 * is read as the least, with a warning, never a refusal of every read; a change to a value below it is refused (RL03).
 */
export const RAISED_LEAST: [keyof Settings, number][] = [["vaultBriefChars", VAULT_BRIEF.length]];

/** Each setting a settings file holds below the least Core takes now, with that value and the least read instead (RL03). */
export function belowLeast(raw: unknown): { name: keyof Settings; was: number; least: number }[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return RAISED_LEAST.flatMap(([name, least]) => {
    const was = (raw as Record<string, unknown>)[name];
    return typeof was === "number" && Number.isInteger(was) && was < least ? [{ name, was, least }] : [];
  });
}

/** What a vault's settings file holds below the least Core takes now; nothing when it does not parse, which its read refuses (RL03). */
export function vaultBelowLeast(vault: string): ReturnType<typeof belowLeast> {
  try { return belowLeast(JSON.parse(readFileSync(join(vault, SETTINGS_FILE), "utf8"))); } catch { return []; }
}

/** The settings that are numbers in a range, with the smallest and largest value each may take. */
const SHARES: [keyof Settings, number, number][] = [
  ["titleWeight", 0, Infinity], ["tagWeight", 0, Infinity], ["textWeight", 0, Infinity], ["repeatLimit", 0, Infinity],
  ["lengthFactor", 0, 1], ["partialMatchShare", 0, 1], ["nearnessWeight", 0, Infinity],
];

/**
 * Whether a name can be an area: a folder inside wiki/ named by one plain path part, not a type's own folder (IG20).
 * Cards sit in `documents/<area>/` next to `documents/bundles/` and `documents/archive/`, so no area is named either (IG49 DC28).
 */
export const isAreaName = (a: unknown): a is string =>
  typeof a === "string" && a.trim() === a && a !== "" && !/[/\\\0]/.test(a) && !/^[._]/.test(a) && !(TYPE_FOLDERS as readonly string[]).includes(a) && a !== BUNDLES && a !== ARCHIVE;

/** Reads the vault's settings. A file that does not parse is refused, never replaced by the defaults in silence (X09). */
export function readSettings(vault: string): Settings {
  const file = join(vault, SETTINGS_FILE);
  if (!existsSync(file)) throw new CoreError("NO_VAULT", `no vault at ${vault}.`);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, "utf8")); } catch {
    throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE} does not parse as JSON. Fix it, or undo the change that broke it.`);
  }
  return checkedSettings(raw);
}

/** The settings, or the defaults when the file does not parse: for the lock and Undo, so Undo can mend the file (X37). */
export function settingsOrDefaults(vault: string): Settings {
  try {
    return readSettings(vault);
  } catch (e) {
    if (e instanceof CoreError && e.code === "BAD_SETTINGS") return DEFAULTS;
    throw e;
  }
}

/** The settings a file's JSON holds, over the defaults, each checked; the first one out of range is refused with why. */
export function checkedSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE} must hold one JSON object.`);
  const s = { ...DEFAULTS, ...(raw as Partial<Settings>) };
  if (!Number.isInteger(s.fingerprintLength) || s.fingerprintLength < 4 || s.fingerprintLength > 64) {
    throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: fingerprintLength must be a whole number from 4 to 64.`);
  }
  if (typeof s.lockWaitSeconds !== "number" || !Number.isFinite(s.lockWaitSeconds) || !(s.lockWaitSeconds >= 0)) {
    throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: lockWaitSeconds must be a number of seconds, 0 or more.`);
  }
  if (s.person !== undefined && (typeof s.person !== "string" || !s.person.trim())) {
    throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: person must be a name.`);
  }
  for (const [key, least] of COUNTS) {
    const v = s[key];
    if (!Number.isInteger(v) || (v as number) < least) throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: ${key} must be a whole number, ${least} or more.`);
  }
  for (const [key, least] of RAISED_LEAST) {
    const v = s[key];
    if (!Number.isInteger(v)) throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: ${key} must be a whole number, ${least} or more.`);
    if ((v as number) < least) (s as unknown as Record<string, number>)[key] = least;
  }
  for (const [key, least, most] of SHARES) {
    const v = s[key];
    // Only a finite number is a value: JSON cannot write any other, so it would break the file (SU20).
    if (typeof v !== "number" || !Number.isFinite(v) || !(v >= least && v <= most)) {
      throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: ${key} must be a number, ${least} or more${most < Infinity ? ` and ${most} or less` : ""}.`);
    }
  }
  if (typeof s.wordForms !== "boolean") throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: wordForms must be true or false.`);
  if (!Array.isArray(s.sharedFolders) || !s.sharedFolders.every((f) => typeof f === "string" && /^wiki\/[^/]/.test(f) && !f.split("/").some((p) => p === "" || p === "." || p === ".."))) {
    throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: sharedFolders must list folders inside wiki/, such as "wiki/household".`);
  }
  // A vault holds at most one zone, the household's (SZ25).
  if (s.sharedFolders.length > 1) throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: sharedFolders names at most one folder, the household's shared zone, such as "wiki/household".`);
  const areas = s.areaFolders;
  if (!Array.isArray(areas) || !areas.length || !areas.every(isAreaName)) {
    throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: areaFolders must list one or more folder names, such as "health", each one plain folder name that does not start with a dot or an underscore, none of them ${[...TYPE_FOLDERS, BUNDLES, ARCHIVE].join(", ")}.`);
  }
  return s;
}

/** The settings file's bytes with one setting changed, keeping every other setting the file holds. */
export function settingsWith(vault: string, change: Partial<Settings>): string {
  const file = join(vault, SETTINGS_FILE);
  const current = existsSync(file) ? (readSettings(vault), JSON.parse(readFileSync(file, "utf8"))) : {};
  return JSON.stringify({ ...current, ...change }, null, 2) + "\n";
}

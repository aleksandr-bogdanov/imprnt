import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gitRun, history, reverts } from "../git/git.ts";
import { CORE_VERSION } from "../version.ts";
import { locked } from "../vault/lock.ts";
import { writeVault } from "../vault/write.ts";
import { RULES_FILE, rulesChangedLine } from "./change.ts";
import { CORE_RULES } from "./core-rules.ts";
import { appended } from "../notes/note.ts";
import { line, type Line } from "../text/catalog.ts";

/** A version of core's part: the core version that writes it and its text. */
export interface CorePart { version: string; text: string }

export const SHIPPED: CorePart = { version: CORE_VERSION, text: CORE_RULES };

// Core's part sits between these two markers; the opening one names the core version that wrote it (RL09 RL11).
const begin = (version: string) => `<!-- imprnt core rules, version ${version}. Core keeps this part; the vault's own rules go outside it. -->`;
const BEGIN = /^<!-- imprnt core rules, version (\S+?)\. .*-->\r?$/;
const END = "<!-- end of imprnt core rules -->";

/** The trailer on every commit in which core writes its part, so an Undo of that commit can be found (RL12). */
const TRAILER = "Core-Rules-Version";

export const coreBlock = (part: CorePart) => `${begin(part.version)}\n${part.text.replace(/\n*$/, "\n")}${END}\n`;

export interface SplitRules {
  /** The vault's own part: everything outside the markers. */
  own: string;
  /** Core's part as the file holds it, or null when the file has no opening marker. */
  core: { version: string; text: string; closed: boolean } | null;
  /** The text before and after core's part, kept as they are when core's part is replaced. */
  before: string;
  after: string;
}

/**
 * Splits the Vault Rules at the markers, whatever the file's line endings, keeping every byte outside them. An opening
 * marker with no closing one runs to the end of the file, and core never writes over such a part (RL09 RL11).
 */
export function splitRules(file: string): SplitRules {
  const lines = file.split("\n");
  const open = lines.findIndex((l) => BEGIN.test(l));
  if (open < 0) return { own: file, core: null, before: file, after: "" };
  const close = lines.findIndex((l, i) => i > open && l.replace(/\r$/, "") === END);
  const end = close < 0 ? lines.length : close;
  const before = lines.slice(0, open).join("\n") + (open ? "\n" : "");
  const after = close < 0 ? "" : lines.slice(close + 1).join("\n");
  const text = lines.slice(open + 1, end).join("\n") + (close < 0 ? "" : "\n");
  return { own: before + after, core: { version: lines[open]!.match(BEGIN)![1]!, text, closed: close >= 0 }, before, after };
}

/**
 * The whole Vault Rules, as the Rules tool gives them: the file as it holds them, so an Undo of core's install or update
 * changes what models get. Nothing is filled in and nothing is written (RL05 RL10).
 */
export const readRules = (vault: string): string => {
  const p = join(vault, RULES_FILE);
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

/**
 * What tells one text of the Vault Rules from another: the server keeps it for the rules a session read, and the Save
 * tool compares it with the rules the file holds now (RL06). It is a note's fingerprint, read the same way.
 */
export { fingerprintOf as rulesStamp } from "../notes/note.ts";

export type CoreState = "current" | "missing" | "old" | "edited" | "newer";

/** How core's part in a rules text stands against this core's part (RL11 RL12). */
export function coreState(file: string | null, part: CorePart = SHIPPED): CoreState {
  const core = file === null ? null : splitRules(file).core;
  if (!core) return "missing";
  const order = compareVersions(core.version, part.version);
  if (order > 0) return "newer";
  if (order < 0) return "old";
  return core.closed && core.text === part.text.replace(/\n*$/, "\n") ? "current" : "edited";
}

/**
 * Compares two package versions: number by number, so 0.10.0 is newer than 0.9.0, and a prerelease such as 1.0.0-rc.1
 * older than its release, its parts compared as numbers where they are numbers.
 */
function compareVersions(a: string, b: string): number {
  const split = (v: string) => [v.split("-")[0]!, v.includes("-") ? v.slice(v.indexOf("-") + 1) : ""] as const;
  const [[ca, pa], [cb, pb]] = [split(a), split(b)];
  const na = ca.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const nb = cb.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const d = (na[i] ?? 0) - (nb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (!pa || !pb) return pa === pb ? 0 : pa ? -1 : 1;
  const [xa, xb] = [pa.split("."), pb.split(".")];
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    const [x, y] = [xa[i], xb[i]];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const [dx, dy] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    const d = dx && dy ? Number(x) - Number(y) : dx !== dy ? (dx ? -1 : 1) : x < y ? -1 : x > y ? 1 : 0;
    if (d) return Math.sign(d);
  }
  return 0;
}

/**
 * The versions of core's part whose write a person undid: a commit carrying core's trailer that a later commit reverts.
 * Core never writes such a version again (RL12).
 */
function undoneVersions(vault: string): Set<string> {
  const log = history(vault);
  const versions = new Map<string, string>();
  for (const { sha, body } of log) {
    const v = body.match(new RegExp(`^${TRAILER}: (\\S+)$`, "m"))?.[1];
    if (v) versions.set(sha, v);
  }
  const reverted = new Set(reverts(log).map((r) => r.undone));
  return new Set([...versions].filter(([sha]) => reverted.has(sha)).map(([, v]) => v));
}

/** The state Vault Check reports: missing, old or edited, unless a person undid core's write of this version (RL12). */
export function coreFinding(vault: string, part: CorePart = SHIPPED): "missing" | "old" | "edited" | null {
  const state = coreState(readRules(vault), part);
  if (state === "current" || state === "newer") return null;
  return undoneVersions(vault).has(part.version) ? null : state;
}

export interface RulesWrite {
  /** The line to show, or null when nothing needed saying. */
  line: Line | null;
  commit: string | null;
}

/**
 * What setup does with core's part, the install, the update and the repair in one (RL11 RL12): a missing, old or edited
 * part is put in place as this core ships it, replaced where the markers are or added at the end, as one commit with a
 * line. Never over a newer core's part, an unclosed one, or a version whose write a person undid.
 */
export function installCoreRules(vault: string, part: CorePart = SHIPPED): RulesWrite {
  return locked(vault, () => {
    const name = basename(vault);
    const file = readRules(vault);
    const state = coreState(file, part);
    if (state === "current") return { line: null, commit: null };
    if (state === "newer") {
      const theirs = splitRules(file!).core!.version;
      return { line: line("rulesNewer", { vault: name, theirs, version: part.version }), commit: null };
    }
    if (splitRules(file).core?.closed === false) {
      return { line: line("rulesUnclosed", { vault: name, end: END }), commit: null };
    }
    if (undoneVersions(vault).has(part.version)) return { line: null, commit: null };
    const next = placed(file, part);
    // A part that was there before and is gone or edited is restored; a first install or a newer version is an update.
    const restored = state === "edited" || (state === "missing" && gitRun(vault, ["log", "-1", "--format=%H", "--", RULES_FILE]).stdout.trim() !== "");
    const said = restored ? line("rulesRestored", { vault: name, state }) : line("rulesInstalled", { vault: name, version: part.version });
    const message = `${said}\n\n${rulesChangedLine(name, file, next)}\n\n${TRAILER}: ${part.version}`;
    return { line: said, commit: writeVault(vault, [{ path: RULES_FILE, bytes: next }], message).commit };
  });
}

/** The rules text with core's part in place: replaced where the markers are, else added at the end. */
function placed(file: string | null, part: CorePart): string {
  const split = splitRules(file ?? "");
  return split.core ? split.before + coreBlock(part) + split.after : appended(file ?? "", coreBlock(part));
}

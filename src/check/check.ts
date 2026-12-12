import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CoreError } from "../errors.ts";
import { engineMemories } from "../setup/engines.ts";
import { commitAround, type Around } from "../save/around.ts";
import { home, openVault } from "../vault/locate.ts";
import { locked } from "../vault/lock.ts";
import { writeVault, type FileWrite } from "../vault/write.ts";
import { commitZoneOutside } from "../zone/write.ts";
import { zoneOf } from "../zone/zone.ts";
import { SETTINGS_FILE, settingsOrDefaults, vaultBelowLeast } from "../settings/settings.ts";
import { indexOf, INDEX_FILE, REVIEW_FILE, reviewWith } from "./control.ts";
import { findingKey, readText, see, type Finding, type SharedName } from "./findings.ts";
import { tagListWith, TAGS_FILE } from "./tags.ts";
import { line } from "../text/catalog.ts";

export interface CheckOptions {
  /** The moment the check runs, for `review_by` dates (VC38); the clock when not given. */
  now?: Date;
}

export interface CheckResult {
  findings: Finding[];
  /** Notes that only share another name, for Vault Maintenance; never a finding (VC35). */
  sharedNames: SharedName[];
  commit: string | null;
  /** What was written around core's tools, committed first, with what it breaks (X39). */
  around: Around;
  /** What was written around core's tools in the vault's copy of the zone, committed there, or null (X32). */
  zoneAround: string | null;
  /** Each note's title by its ID, as the findings name notes. */
  titles: Record<string, string>;
}

/**
 * Vault Check: lists every finding, then rewrites its three files in `.imprnt/` (the index, the tag list and its own part
 * of the review list) in one write, and never a note (VC03). A finding is no failure: it is in the answer.
 */
export function check(folder: string, opts: CheckOptions = {}): CheckResult {
  const vault = openVault(folder);
  return locked(vault, () => {
    const now = opts.now ?? new Date();
    const { around, zoneAround, seen, writes, before } = attempt(() => [], () => {
      const around = commitAround(vault, now);
      // The zone's copy too: Vault Check reads both, so what it reports is what both repositories hold (X32).
      const zoneAround = commitZoneOutside(zoneOf(vault, settingsOrDefaults(vault)), settingsOrDefaults(vault).person);
      const p = plan(vault, now);
      return { around, zoneAround, ...p, before: p.writes.map((w) => readText(vault, w.path)) };
    });
    const rewritten = () => writes.filter((w, i) => before[i] !== w.bytes && onDisk(vault, w)).map((w) => w.path);
    const result = attempt(rewritten, () => writeVault(vault, writes, `Vault Check: ${seen.findings.length} findings`));
    const titles = Object.fromEntries(seen.notes.flatMap((n) => (n.title ? [[n.id, n.title]] : [])));
    return { findings: seen.findings, sharedNames: seen.sharedNames, commit: result.commit, around, zoneAround, titles };
  });
}

/** Where a finding's `about` holds words of the vault's rules or tags rather than a note or a path, by position. */
const WORDS: Partial<Record<Finding["kind"], number[]>> = { "alike-tags": [0, 1], shape: [1], "shape-unread": [1], "setting-below": [1] };

/**
 * Vault Check's answer as the Hub reads it (X32): each finding's kind, what tells it from another across runs, what it
 * is about in a reader's words, a note by its title, a file or record by its name and words as they stand, and its
 * details; the commits of what was written around core's tools in both repositories; and the check's own commit.
 */
export function checkAnswer(r: CheckResult) {
  const named = (a: string, word: boolean) => (word ? a : r.titles[a] ?? (a.includes("/") ? basename(a).replace(/\.md$/, "") : a));
  return {
    // The key's parts on lines of their own, since a store cannot hold the NUL that parts them inside Core.
    findings: r.findings.map((f) => ({ kind: f.kind, key: findingKey(f).replaceAll("\u0000", "\n"), names: f.about.map((a, i) => named(a, !!WORDS[f.kind]?.includes(i))), ...(f.details ? { details: f.details } : {}) })),
    around: [r.around.commit, r.zoneAround].filter((c): c is string => !!c),
    commit: r.commit,
  };
}

function plan(vault: string, now: Date) {
  const seen = see(vault, now);
  // What an engine kept in its own memory, outside the vault, where no search finds it; read, never changed (VC23).
  for (const m of engineMemories({ home: home(), path: "", vars: process.env })) seen.findings.push({ kind: "model-memory", about: [m.id], words: line("modelMemory", { engine: m.engine, count: m.count }), details: { engine: m.engine, count: m.count } });
  // A setting held below the least Core takes now, read as that least: said once, so the person can set it (RL03).
  for (const b of vaultBelowLeast(vault)) seen.findings.push({ kind: "setting-below", about: [SETTINGS_FILE, b.name], words: line("settingBelowLeast", { name: b.name, was: b.was, least: b.least }), details: { name: b.name, was: b.was, least: b.least } });
  const writes: (FileWrite & { bytes: string })[] = [{ path: INDEX_FILE, bytes: indexOf(seen.notes) }];
  const tags = tagListWith(readText(vault, TAGS_FILE), seen.tagsInUse);
  if (tags !== null) writes.push({ path: TAGS_FILE, bytes: tags });
  const review = reviewWith(readText(vault, REVIEW_FILE), seen.findings);
  if (review !== null) writes.push({ path: REVIEW_FILE, bytes: review });
  return { seen, writes };
}

const onDisk = (vault: string, w: FileWrite) => existsSync(join(vault, w.path)) && readFileSync(join(vault, w.path), "utf8") === w.bytes;

/**
 * Runs a step of the check. When it fails, one line says why and names the control files already rewritten, which the
 * caller works out after the failure from what is on disk (VC05). Settings that do not parse keep their own refusal,
 * which says what to fix (X39).
 */
function attempt<T>(rewritten: () => string[], step: () => T): T {
  try {
    return step();
  } catch (e) {
    if (e instanceof CoreError && e.code === "BAD_SETTINGS") throw e;
    const reason = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim().replace(/\.$/, "");
    const done = rewritten();
    throw new CoreError("CHECK_FAILED", `${line("didNotFinish", { reason })} ${done.length ? `It had already rewritten ${done.join(", ")}.` : "It had rewritten nothing."}`);
  }
}

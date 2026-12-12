import { basename } from "node:path";
import { findingKey, see, type Finding, type WikiNoteRead } from "../check/findings.ts";
import { cardReasons } from "../documents/cards.ts";
import { commitOutside, git, head, showBytes, showEach } from "../git/git.ts";
import { isDocumentFile } from "../documents/cards.ts";
import { parseNote, valuesOf } from "../notes/note.ts";
import { noteIdOf } from "../notes/wiki.ts";
import { readRules, splitRules } from "../rules/rules.ts";
import { readShapes } from "../rules/shapes.ts";
import { readSettings } from "../settings/settings.ts";
import { locked } from "../vault/lock.ts";
import type { FileWrite } from "../vault/write.ts";
import { dropped } from "./facts.ts";
import { matchesOf, nameForms } from "./match.ts";
import { reasonOf, REASONS, type Reason } from "./reasons.ts";
import { shapeReasons } from "./shape.ts";

export interface Around {
  /** The commit of everything written around core's tools since the last commit, marked as such, or null (X39). */
  commit: string | null;
  /** The notes of that commit that break a check, each with its reasons; the Undo tool reverts `commit` (X39 RL27). */
  broken: { note: string; reasons: Reason[] }[];
  /** Files in `files/` that are missing, changed or unrecorded: git does not keep them, so the fingerprints tell (X39). */
  files: Reason[];
}

/** Audits worth showing in a tool answer, including files outside git (X39). */
export const hasAround = (a: Around) => !!(a.commit || a.broken.length || a.files.length);

/** Reminders, which never refuse a save: Vault Check reports them, and a person or Vault Maintenance acts (IG05 VC23). */
export const NOT_A_BREAK = new Set<Finding["kind"]>(["alike-tags", "review-due", "model-memory", "setting-below"]);
const FILE_KINDS = new Set<Finding["kind"]>(["file-missing", "file-changed", "file-unnamed"]);
/** A finding about a file in `files/`, which git does not keep; an evergreen file is in git, so its commit's Undo restores it (DC26). */
const outsideGit = (f: Finding) => FILE_KINDS.has(f.kind) && f.about[0]!.startsWith("files/");

/**
 * What every core tool call that writes does first: commits every change made around core's tools since the last commit, as one
 * commit marked as written outside the Save tool, and runs the Save tool's checks on it. Nothing is blocked: the changes
 * that break a check are listed with the reason, for the agent to fix in the same turn or undo (X39 IG02 IG43 RL27).
 */
export function commitAround(vault: string, now: Date): Around {
  return locked(vault, () => {
    // Settings that do not parse refuse the call before anything is committed, so the edits wait for their audit.
    const settings = readSettings(vault);
    const parent = head(vault);
    const commit = commitOutside(vault);
    const after = see(vault, now);
    const files = after.findings.filter(outsideGit).map((f) => ({ ...reasonOf(f), rule: "X39" }));
    if (!commit) return { commit, broken: [], files };

    const changed = changedPaths(vault, parent, commit);
    // Every older version in one git call, since a call per note would take seconds for a thousand notes.
    const kept = parent ? changed.filter((c) => c.status !== "A").map((c) => c.path) : [];
    const shown = new Map(parent ? showEach(vault, parent, kept).map((text, i) => [kept[i]!, text]) : []);
    const was = new Map(changed.map(({ path, status }) => [path, status === "A" ? null : shown.get(path) ?? ""]));
    // An evergreen file is a binary, read as bytes so its old fingerprint is checked against what git held (DC26 VC39).
    const before: FileWrite[] = [...was].map(([path, bytes]) => ({ path, bytes: bytes !== null && isDocumentFile(path) ? showBytes(vault, parent!, path) : bytes }));
    const old = new Set(see(vault, now, before).findings.map(findingKey));
    const byNote = new Map<string, Reason[]>();
    const add = (r: Reason) => byNote.set(r.note, [...(byNote.get(r.note) ?? []), r]);
    for (const f of after.findings) if (!old.has(findingKey(f)) && !NOT_A_BREAK.has(f.kind) && !outsideGit(f)) add(reasonOf(f));

    const shapes = readShapes(splitRules(readRules(vault)).own).shapes;
    let cardFields: Map<string, WikiNoteRead["fields"]> | undefined;
    // What Vault Check read is what the commit holds: each note's text and names are taken from there, made once.
    const read = new Map(after.notes.map((o) => [o.path, o]));
    const forms = nameForms(after.notes.map((o) => ({ id: o.id, title: o.title, aliases: valuesOf(o.fields.aliases) })));
    for (const { path, status } of changed) {
      const id = noteIdOf(path);
      if (status === "D" || id === null) continue;
      const text = read.get(path)?.text ?? git(vault, ["show", `${commit}:${path}`]);
      const said = new Set((byNote.get(id) ?? []).map((r) => r.words));
      // Vault Check may have named the missing tags already; each reason is listed once.
      for (const r of shapeReasons(settings, shapes, id, text, basename(id))) if (!said.has(r.words)) add(r);
      // A new note is looked for in the others by its names, as the Save tool does (IG09).
      if (status === "A") {
        const n = parseNote(text);
        const others = forms.filter((f) => f.n.id !== id);
        if (n.title) for (const m of matchesOf({ title: n.title, fileName: basename(id), aliases: valuesOf(n.fields.aliases) }, others)) {
          add({ code: "COVERED", rule: "IG09", note: id, words: REASONS.covered(`${others.find((f) => f.n.id === m.id)!.n.title ?? m.id} (${m.id})`, m.by) });
        }
      }
      // A card written around Documents still names exactly one original, which no other card names (DC02 DC21).
      for (const r of cardReasons(id, cardFields ??= new Map(after.notes.map((o) => [o.id, o.fields])))) add(r);
      if (status === "M") {
        const lost = dropped(parseNote(was.get(path) ?? "").body, parseNote(text).body);
        if (lost.length) add({ code: "DROPS", rule: "IG14", note: id, words: REASONS.drops(lost) });
      }
    }
    return { commit, broken: [...byNote].map(([note, reasons]) => ({ note, reasons })), files };
  });
}

/** The paths a commit added, changed or deleted, each with git's letter for it; a rename counts as a delete and an add. */
export function changedPaths(vault: string, parent: string | null, commit: string): { path: string; status: "A" | "M" | "D" }[] {
  const args = parent ? ["diff", "--name-status", "--no-renames", "-z", parent, commit] : ["show", "--name-status", "--no-renames", "-z", "--format=", commit];
  const parts = git(vault, args).split("\0").filter(Boolean);
  const out: { path: string; status: "A" | "M" | "D" }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i]![0] as "A" | "M" | "D", path: parts[i + 1]! });
  return out;
}

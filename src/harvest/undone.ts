import { sameTitle } from "../check/findings.ts";
import { gitRun, history, reverts, showEach } from "../git/git.ts";
import { rewriteLinks } from "../maintenance/links.ts";
import { readUnits } from "../maintenance/loss.ts";
import { parseNote } from "../notes/note.ts";
import { spanOf } from "../notes/time.ts";
import type { Reason } from "../save/reasons.ts";
import type { CheckNote } from "../save/save.ts";
import { HARVEST_WORDS } from "./words.ts";

/** Compare fields and body lines across each Undo, excluding headings (HV40). */
const content = (text: string) => readUnits(text, true).filter((u) => !u.block && !u.isHeading);
const key = (u: { text: string; field?: string }) => JSON.stringify([u.field, u.text]);

const startOf = (text: string) => spanOf(text)?.start ?? -Infinity;
function added<T extends { text: string; field?: string }>(before: T[], after: T[], identity: (u: T) => string = key): T[] {
  const counts = new Map<string, number>();
  for (const u of before) counts.set(identity(u), (counts.get(identity(u)) ?? 0) + 1);
  return after.filter((u) => {
    const n = counts.get(identity(u)) ?? 0;
    counts.set(identity(u), n - 1);
    return n <= 0;
  });
}

/** Read each Undo once, across the vault, using the same range and units for start and writes. */
function undone(vault: string, point: string | null) {
  const since = startOf(point ?? "");
  const commits = [...new Map(reverts(history(vault)).map(({ by }) => [by.sha, by])).values()];
  return commits.filter((by) => Date.parse(by.at) >= since).map((by) => {
    const paths = gitRun(vault, ["diff", "--no-renames", "--name-only", "-z", `${by.sha}~1`, by.sha, "--", "wiki"]).stdout.split("\0").filter((p) => p.endsWith(".md"));
    const renamed = gitRun(vault, ["diff", "--find-renames", "--name-status", "-z", `${by.sha}~1`, by.sha, "--", "wiki"]).stdout.split("\0");
    const links = new Map<string, string>();
    for (let i = 0; i < renamed.length - 1;) {
      const status = renamed[i++]!, from = renamed[i++]!;
      if (status.startsWith("R")) links.set(from.slice(5, -3), renamed[i++]!.slice(5, -3));
    }
    const units = (rev: string) => showEach(vault, rev, paths).flatMap((text, i) => content(rewriteLinks(text, (target) => links.get(target) ?? null)).map((u) => ({ ...u, path: paths[i]! })));
    const before = units(`${by.sha}~1`), after = units(by.sha);
    const inNote = (u: typeof before[number]) => JSON.stringify([u.path, key(u)]);
    // Keep each note's unchanged copies first; only an actual addition elsewhere can cancel a removed unit.
    return { by, removed: added(added(before, after, inNote), added(after, before, inNote)) };
  });
}

const label = (u: { text: string; field?: string }) => u.field ? `${u.field}: ${JSON.stringify(u.text)}` : u.text;
/** A readable list for the model; a message point without a date cannot narrow git history. */
export function undoList(vault: string, point: string | null): string {
  return undone(vault, point).map(({ by, removed }) => `- Undo ${by.sha.slice(0, 7)} at ${by.at}\n${removed.map((u) => `  - ${u.path}: ${label(u)}`).join("\n") || "  - No note lines or field values removed."}`).join("\n") || "- None.";
}

/** A timestamp belongs to the exact unit a successful harvest save added, never to later unrelated additions. */
export interface Statement { id: string; text: string; field?: string; said: string }

/** Check only what the planned write adds; an Undo during this harvest counts too (HV40). */
export function leftOut(vault: string, said?: string, point: string | null = null, restated: Statement[] = []): { check: CheckNote; out: Reason[]; dropped: Set<string>; stated: Statement[] } {
  const out: Reason[] = [];
  const stated: Statement[] = [];
  const dropped = new Set<string>();
  const removed = undone(vault, point).flatMap(({ by, removed }) => removed.map((u) => ({ ...u, at: by.at })));
  const check: CheckNote = (p, facts) => {
    let reason: Reason | undefined;
    if (p.after === null) return;
    for (const c of added(content(p.before ?? ""), content(p.after))) {
      const recorded = [...restated].reverse().find((s) => s.id === p.id && s.text === c.text && s.field === c.field)?.said;
      const time = c.field ? [...facts].reverse().find((f) => f.is === "current" && !f.held && f.fact.field === c.field)?.fact.said ?? said ?? recorded : c.said ?? said ?? recorded;
      if (time) stated.push({ id: p.id, text: c.text, field: c.field, said: time });
      const u = removed.find((u) => c.text === u.text && u.path === p.path && u.field === c.field && startOf(time ?? "") <= Date.parse(u.at));
      if (u) { reason = { code: "HARVEST_UNDONE", rule: "HV40", note: p.id, words: HARVEST_WORDS.undone(label(c), u.at) }; break; }
    }
    return reason;
  };
  check.omitted = (item, reason) => {
    out.push(reason);
    dropped.add("id" in item ? `note:${item.id}` : `title:${sameTitle(parseNote(item.text).title ?? "a new note")}`);
  };
  return { check, out, dropped, stated };
}

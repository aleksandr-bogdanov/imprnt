import type { SQL } from "bun";
import { readFileSync, rmSync } from "node:fs";
import type { Clock } from "../clock.ts";
import { basename, dirname, extname, join } from "node:path";
import { claim, ask, registerKind, type QuestionRow, type Subject } from "../chat/questions.ts";
import { entryChat } from "../chat/posts.ts";
import { asJob } from "../chat/jobs.ts";
import { runTurn, type TurnResult } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { findPreset } from "../engines/presets.ts";
import { homeAt, linkFree, vaultPath, writeInHome, type Home } from "../home.ts";
import { gated } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { machineShown, sharedFolder, zoneReference, type Copy } from "./copies.ts";
import { holdingVault, openRepo, unfinished } from "./git.ts";
import { send, type SyncDeps } from "./run.ts";

// Two copies changed the same lines of one note (SY24 SY12): an agent on this machine merges the two versions in a
// one-off turn on the household's default setup, since merging is judging meaning (X13). It gets both versions in its
// prompt and no tool that writes a vault, and answers in one fixed shape that has a way to say it cannot. Code only
// checks its merge: every number with its sign, every ID and every table row of either version must still be there,
// else the merge is refused and both versions stay in the note. A merge that holds is committed with one line and
// Undo to the vault's person, or every person for the zone; Undo reverts that one commit, which brings both versions
// back into the note.

/** How the commit of an agent's merge begins, so a send finds the merges it carries (SY24). */
export const MERGE_SUBJECT = "Merged two versions of ";

/** Both versions of a note as the sync leaves them in it, whole, each under a line that says whose it is. */
export function bothVersions(ours: string, theirs: string): string {
  const ended = (t: string) => (!t || t.endsWith("\n") ? t : t + "\n");
  return `<<<<<<< this machine\n${ended(ours)}=======\n${ended(theirs)}>>>>>>> other machine\n`;
}

/** A file of a copy as it is now, read only when it is a file with no link on its way in the copy; else null (IH22). */
export function readIn(dir: string, path: string): string | null {
  try { return linkFree(dir, join(dir, path), "file") === "ok" ? readFileSync(join(dir, path), "utf8") : null; } catch { return null; }
}

/** A file beside `path` named so it says it is the other machine's version; with `n` above 1, the next such name. */
const otherVersion = (path: string, n: number) => {
  const ext = extname(path);
  return join(dirname(path), `${basename(path, ext)}.other-machine${n > 1 ? `-${n}` : ""}${ext}`);
};

/** The note an entry of a copy's clash list is about: the file itself, or the one whose other version is beside it. */
const noteOf = (entry: string) => entry.replace(/\.other-machine(?:-\d+)?(\.[^./]*)?$/, "$1");

/**
 * Keeps the other machine's version of a file the Hub cannot show as two versions beside it, in a file made new, never
 * one there already: the first free name of `x.other-machine.ext`, `x.other-machine-2.ext` and on (SY04). Its name.
 */
export function besideIt(home: Home, dir: string, path: string, data: Uint8Array): string {
  for (let n = 1; ; n++) {
    try {
      writeInHome(home, join(dir, otherVersion(path, n)), data, { fresh: true });
      return otherVersion(path, n);
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
}

/** Whether a copy's clash entry still holds both versions: the other version's file still beside it, or the note's three marker lines. */
export function stillTwo(dir: string, entry: string): boolean {
  if (noteOf(entry) !== entry) return linkFree(dir, join(dir, entry), "file") !== "absent";
  const text = readIn(dir, entry) ?? "";
  return /^<{7}( |$)/m.test(text) && /^={7}$/m.test(text) && /^>{7}( |$)/m.test(text);
}

/** A note as people call it (X03): its title, the first heading in it; a file without one by its own name. */
export function noteName(dir: string, entry: string): string {
  const note = noteOf(entry);
  if (note.endsWith(".md")) return readIn(dir, note)?.match(/^# +(.+?)\s*$/m)?.[1] ?? basename(note, ".md").replace(/-/g, " ");
  return basename(note);
}

/**
 * Numbers with their sign, as a sign before a number changes its meaning (a balance of -25 is not one of 25), a
 * fraction written without its whole part (-.5, +,5) included, in the digits of any script (Unicode, "Nd").
 */
const NUMBERS = /(?<![\p{L}\p{N}_])[-+\u2212]?(?:\p{Nd}+|(?=[.,]\p{Nd}))(?:[.,:/-]\p{Nd}+)*/gu;
/** IDs: a word of letters and digits together, such as a plate or a policy number, in any alphabet. */
const IDS = /(?<![\p{L}\p{N}_-])(?=[\p{L}\p{N}_-]*\p{N})(?=[\p{L}\p{N}_-]*\p{L})[\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?/gu;

/** A table row as its cells, so a row written with or without its outer pipes is the same row. */
function cells(row: string): string {
  return row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim()).join("|");
}

/**
 * A line with every container it is in taken off, however deep: the markers of block quotes and list items and the
 * indentation that puts a line inside a list item, so a table inside them reads as any other (GitHub Flavored
 * Markdown, "Container blocks": block quotes, list items). A line taken for a row this way only makes the check keep more.
 */
function inner(text: string): string {
  for (let was = ""; was !== text;) { was = text; text = text.replace(/^[ \t]*>[ \t]?/, "").replace(/^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/, ""); }
  return text;
}

/**
 * Every row of every table, its header included: a table is a header row and a delimiter row, then the rows up to a
 * blank line or another block, with or without leading pipes (GitHub Flavored Markdown, "Tables (extension)"), inside
 * a block quote or a list item too.
 */
function tableRows(text: string): string[] {
  const lines = text.split("\n").map(inner);
  const rows: string[] = [];
  const delimiter = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  for (let i = 1; i < lines.length; i++) {
    if (!delimiter.test(lines[i]!) || !lines[i]!.includes("|") || !lines[i - 1]!.includes("|")) continue;
    rows.push(cells(lines[i - 1]!));
    for (let j = i + 1; j < lines.length && lines[j]!.trim() && !/^\s{0,3}(#|```|~~~)/.test(lines[j]!); j++) rows.push(cells(lines[j]!));
  }
  return rows;
}

/** Whether `merged` keeps every number with its sign, every ID and every table row of both versions. */
export function keepsAll(ours: string, theirs: string, merged: string): boolean {
  const words = new Set([...(merged.match(NUMBERS) ?? []), ...(merged.match(IDS) ?? [])]);
  const rows = new Set(tableRows(merged));
  return [ours, theirs].every((v) => [...(v.match(NUMBERS) ?? []), ...(v.match(IDS) ?? [])].every((w) => words.has(w)) && tableRows(v).every((r) => rows.has(r)));
}

/** The merged note from the agent's answer in its fixed shape, `MERGED` on a line of its own and the note after it; else null. */
export function mergedOf(answer: string): string | null {
  const m = answer.replace(/\r/g, "").match(/^\s*MERGED[ \t]*\n([\s\S]*)$/);
  if (!m) return null;
  const text = m[1]!.replace(/^\s*```[a-z]*\n([\s\S]*?)\n```\s*$/i, "$1").trim();
  return text && !/^(<{7}|>{7}) /m.test(text) ? text + "\n" : null;
}

/**
 * The agent's merge of one note, checked: its text; "cannot" when the agent said so, its answer was not in the shape,
 * code refused it, or there is no setup or chat to run it on; "later" when it did not run to its end, held by the gate,
 * stopped, or not answered, so the next run asks again.
 */
export async function agentMerge(d: SyncDeps, c: Copy, note: string, ours: string, theirs: string, signal: AbortSignal): Promise<string | "cannot" | "later"> {
  if (!d.turn || !note.endsWith(".md")) return "cannot";
  const a = readSettings(d.home.settings).agents;
  const preset = a.household ? findPreset(a, a.household) : undefined;
  const chat = await entryChat(d.sql, c.person);
  if (!preset || !a.household || !chat) return "cannot";
  // No person started it, so it runs on the household's own login or key, never a person's (X43).
  const setup = { id: a.household, base: preset, preset, model: preset.model };
  const turn = d.turn;
  const stop = new AbortController();
  const both = AbortSignal.any([stop.signal, signal]);
  const prompt = line("syncMergePrompt", { note: noteName(c.path, note), ours, theirs });
  let ran: { done: TurnResult | undefined } | null;
  try {
    // A job of the person's General (CH17 IH30), through the gate every engine run passes (LG15 LG16): a retire stops it,
    // a held plan holds it, and its end is accounted as every run's.
    ran = await gated({ sql: d.sql, clock: d.clock, machine: d.machine, home: d.home }, setup, "merge", async (pass) => (await asJob(d.sql,
      { chat: Number(chat.id), kind: "merge", label: line("jobMerge"), machine: d.machine, at: d.clock.now(), engine: preset.engine, login: null, ...(d.holder ? { holder: d.holder } : {}) }, stop,
      async (_c, job) => {
        if (!(await pass())) return undefined;
        let folder: string | null = null;
        try {
          return await runTurn(turn, { preset, model: setup.model, prompt, person: String(c.person), vault: vaultPath(d.home, c.person), signal: both, bare: true, job },
            DRIVERS[preset.engine], undefined, (f) => { folder = f; });
        } finally { if (folder) rmSync(folder, { recursive: true, force: true }); }
      }, () => d.clock.now()))?.done, (t) => t);
  } catch { return "later"; }
  const r = ran?.done;
  if (!r || both.aborted || r.ended !== "answered") return "later";
  const text = mergedOf(r.text);
  return text !== null && keepsAll(ours, theirs, text) ? text : "cannot";
}

type MergeSubject = Subject & { copy: string; commit: string; notes: string[] };

/** The line with Undo, in the vault's person's General, or every person's for the zone (SY24). */
export async function askUndo(d: SyncDeps, c: Copy, notes: string[], commit: string): Promise<void> {
  const here = await machineShown(d.sql, d.machine);
  // The other side is the machine that last sent this copy's changes, else the main machine, which holds the reference.
  const other = (await d.sql`select machine from sync_sent where copy = ${c.id} and machine <> ${d.machine} order by id desc limit 1` as { machine: string }[])[0]?.machine
    ?? (await d.sql`select machine from machines where kind = 'main'` as { machine: string }[])[0]?.machine ?? here;
  const shows = line("syncMerged", { note: notes.map((n) => noteName(c.path, n)).join(", "), machine: here, other: await machineShown(d.sql, other) });
  const people = c.kind === "zone" ? (await d.sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id)) : [c.person];
  for (const person of people) {
    const chat = await entryChat(d.sql, person);
    if (!chat) continue;
    await ask({ sql: d.sql, settingsFile: d.home.settings, clock: d.clock }, {
      chat: Number(chat.id), person, kind: "sync-merge", proposal: { copy: c.id, commit, notes, shows },
    }, d.clock.now());
  }
}

/**
 * Undo on the main machine: reverts the merge commit in its copy, with the vault to itself, only while the copy is one
 * the Hub goes into, nothing is half done there and the revert applies cleanly, as a dry run shows first
 * (git-merge-tree, --merge-base): Undo never leaves a change half done, and never aborts one. A copy of the zone then
 * sends the revert to the zone's reference by its path, as every run sends, with its Send tries. "no" when it did not
 * revert; "kept" when the revert is made but not sent, which the next press sends without reverting again; "done".
 */
async function undoMerge(sql: SQL, clock: Clock, settingsFile: string, machine: string, s: MergeSubject): Promise<"no" | "kept" | "done"> {
  const home = homeAt(dirname(settingsFile));
  const settings = readSettings(home.settings).settings;
  const programs = { path: process.env.PATH ?? "", home: process.env.HOME ?? "" };
  const person = Number(s.copy.split(":")[1]);
  const vault = vaultPath(home, person);
  const zone = s.copy.startsWith("zone");
  const folder = zone ? sharedFolder(home, vault) : null;
  if (zone && !folder) return "no";
  const path = folder ? join(vault, folder) : vault;
  const opened = await openRepo({ home, programs, dir: path, remote: zone ? zoneReference(home) : null, signal: AbortSignal.timeout(settings.longestRun * 60_000) });
  if ("refused" in opened || unfinished(path)) return "no";
  const g = opened.git;
  if ((await g(["cat-file", "-e", `${s.commit}^{commit}`])).code !== 0) return "no";
  // A repaired copy's merge of both sides has two parents (SR35): Undo takes back the repaired copy's side, so the
  // other copies are as they were before it, its changes kept in the history and in the copy's snapshot.
  const merge = (await g(["rev-parse", "--verify", "--quiet", `${s.commit}^2`])).code === 0;
  const before = merge ? `${s.commit}^2` : `${s.commit}^`;
  const reverted = await holdingVault(home, path, false, async () => {
    if (await opened.check()) return false;
    if ((await g(["status", "--porcelain", "--", ...s.notes])).out.trim()) return false;
    // Reverted already by a press whose revert was not sent: the notes are as before the merge.
    if ((await g(["diff", "--quiet", before, "HEAD", "--", ...s.notes])).code === 0) return true;
    if ((await g(["merge-tree", "--write-tree", `--merge-base=${s.commit}`, "HEAD", before])).code !== 0) return false;
    return (await g(["revert", "--no-edit", ...(merge ? ["-m", "2"] : []), s.commit])).code === 0;
  });
  if (!reverted) return "no";
  if (!zone) return "done";
  const branch = (await g(["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim();
  const copy: Copy = { id: s.copy, kind: "zone", person, path, remote: zoneReference(home) };
  const sent = await send({ home, sql, clock, machine, programs }, copy, settings, opened, branch, new AbortController().signal);
  return sent.state === "ok" ? "done" : "kept";
}

registerKind("sync-merge", {
  // Asked only by the sync itself: an agent's Ask could otherwise name a commit for Undo to revert.
  ownTool: true, stays: true,
  // A pressed Undo's line says it is being undone, then that it was, or that it could not be (AP15 SY12).
  leads: { pending: "leadUndoing", done: "leadUndone", failed: "leadUndoFailed" },
  build(_deps, p) {
    const subject: MergeSubject = { what: String(p.shows), copy: String(p.copy), commit: String(p.commit), notes: (p.notes as string[]) ?? [] };
    return { shows: String(p.shows), subject, snapshot: "", buttons: [{ label: line("buttonUndo"), role: "approve" }] };
  },
  /**
   * Undo, on the main machine that took the press: the merge commit is reverted in its copy, once however many people
   * were asked and pressed, one press after another per merge, which brings both versions back into the note; the sync
   * then stops on that copy and names the note until it is merged again (SY12 SY13), and every machine is nudged to
   * take the change. The press that reverted, and for the zone sent the revert, marks its question so; every later
   * press of that merge finds it done. A zone's revert not sent leaves the question open, and its next press sends it.
   */
  async run(deps, row: QuestionRow) {
    const commit = String((row.subject as MergeSubject | null)?.commit ?? "");
    await deps.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`sync-merge:${commit}`}))`;
      const mine = await claim(tx, row.id, "sync-merge", deps.clock.now());
      if (!mine) return;
      const s = mine.subject as MergeSubject;
      if ((await tx`select 1 from questions where kind = 'sync-merge' and subject->>'commit' = ${s.commit} and snapshot = 'undone'`).length) {
        await tx`update questions set snapshot = 'undone', version = version + 1 where id = ${row.id}`;
        return;
      }
      const machine = (await tx`select machine from machines where kind = 'main'` as { machine: string }[])[0]?.machine ?? "";
      const undone = await undoMerge(tx, deps.clock, deps.settingsFile, machine, s);
      // An Undo that cannot revert says so on its own line (AP15).
      if (undone === "no") { await tx`update questions set state = 'failed', subject = subject || ${JSON.stringify({ failed: String(line("undoWhyFailed")) })}::text::jsonb where id = ${row.id}`; return; }
      await tx`insert into sync_copies (machine, copy, ok, clash) values (${machine}, ${s.copy}, false, ${tx.array(s.notes, "text")})
               on conflict (machine, copy) do update set clash = excluded.clash, redo = null`;
      // A revert not sent yet leaves the question to press again, which sends it.
      if (undone === "kept") {
        await tx`update questions set state = 'open', answer = null, by_person = null, decided_at = null, done_at = null where id = ${row.id}`;
        return;
      }
      // Done: the question's line is edited again, to say Undone (AP15).
      await tx`update questions set snapshot = 'undone', version = version + 1 where id = ${row.id}`;
      await tx`insert into sync_sent (machine, copy) values (${machine}, ${s.copy})`;
    });
  },
});

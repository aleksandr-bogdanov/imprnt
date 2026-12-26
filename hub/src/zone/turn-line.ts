import type { SQL } from "bun";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Clock } from "../clock.ts";
import { RECEIPTS } from "../engines/driver.ts";
import { linkFree, type Home, vaultPath } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { askSync } from "../sync/requests.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { runCore } from "./core.ts";
import { receiptsTaken, waitInHome, WAITING, waiting } from "./receipts.ts";
import { finalise, writing } from "../chat/cutoff.ts";

// A turn's write line (X32). Before a turn's engine starts, Core's Vault Check commits what was written around Core's
// tools as writes of no turn, and its findings are the turn's before. At the turn's end the same check commits what
// the turn wrote around Core's tools, which joins its receipts and its Undo, and the findings it did not have before
// are the turn's new problems. A chat turn, a worker, a turn a restart cut off and a closed session all end here.
// The line itself names what Core says the turn's commits changed. Writes around Core during two overlapping turns on
// one vault go to the turn that ends first.

export interface CoreChanges {
  notes: { id: string; title: string; change: "new" | "changed" | "removed"; shared: boolean; removed: number }[];
  /** `older`: a value added already replaced, as Save writes a fact said before the one the note holds. */
  facts: { note: string; fact: string | null; was: string | null; /** Null where the fact was taken out. */ now: string | null; older?: boolean }[];
  /** The other files touched, such as raw records, by their paths in the vault. */
  files?: string[];
}

/** A Vault Check finding as Core answers it: its kind, what tells it from another, and what it is about in a reader's words. */
export interface Problem { kind: string; key: string; names: string[]; details?: Record<string, string | number | string[]> }

export interface WriteDeps { home: Home; programs: Machine; bun: string; clock: Clock; sql: SQL; machine?: string; work: string }

const lastJson = (out: string): Record<string, unknown> | null => {
  try { return JSON.parse(out.trim().split("\n").at(-1) ?? "") as Record<string, unknown>; } catch { return null; }
};

/** The machine a turn runs on: the one given, else the main machine. */
const machineOf = async (d: WriteDeps): Promise<string> =>
  d.machine ?? (await d.sql`select machine from machines where kind = 'main'` as { machine: string }[])[0]?.machine ?? "";

/**
 * Vault Check on a person's vault: its findings and the commits of what was written around Core's tools in the vault
 * and its copy of the zone, which the caller has this machine sync at once (SY22) once it has kept them; null when Core
 * could not say. A copy of the zone the Hub does not go into is read, never written, as in a turn (SZ21).
 */
async function vaultCheck(d: WriteDeps, person: number, signal?: AbortSignal): Promise<{ findings: Problem[]; around: string[]; commit?: string } | null> {
  const vault = vaultPath(d.home, person);
  if (!existsSync(join(vault, ".git"))) return { findings: [], around: [] };
  const r = await runCore(d, person, ["check", "--json", "--vault", vault], signal, true);
  const a = r.code <= 1 ? lastJson(r.out) : null;
  if (!a || !Array.isArray(a.findings) || !Array.isArray(a.around)) return null;
  return { findings: a.findings as Problem[], around: a.around.filter((c): c is string => typeof c === "string"),
    ...(typeof a.commit === "string" ? { commit: a.commit } : {}) };
}

/** Has this machine sync a person's vault and zone copies at once after Vault Check committed in them (SY22). */
async function syncNow(d: WriteDeps, person: number, around: string[]): Promise<void> {
  if (!around.length) return;
  const machine = await machineOf(d).catch(() => "");
  for (const copy of [`vault:${person}`, "zone"]) await askSync(d.sql, machine, copy).catch(() => {});
}

/**
 * Before a turn's engine starts: the keys of what Vault Check finds, which the turn's record keeps; null when Core could
 * not say. Each earlier turn of the person on this machine whose writes have not ended yet ends first, so what it wrote
 * around Core is its own and never this check's writes of no turn; a turn of another machine ends there, on its own copy
 * (X32). An earlier turn whose writes cannot end now, as while Core cannot check, holds up nothing: it stays waiting, and
 * what the check commits meanwhile is held for the first such turn to end, as is what it commits while another turn of
 * the vault still runs. A check that cannot run leaves the turn to start with no before.
 */
export async function checkBefore(d: WriteDeps, person: number, signal?: AbortSignal): Promise<string[] | null> {
  const machine = await machineOf(d);
  const left = await d.sql`select r.* from turn_records r join chats c on c.id = r.chat
                           where c.person = ${person} and r.machine = ${machine} and r.unsettled is not null and r.ended is not null order by r.id` as import("../chat/cutoff.ts").RecordRow[];
  for (const r of left) if (!writing(Number(r.id))) await finalise({ ...d, settingsFile: d.home.settings, machine, ending: signal }, r).catch(() => false);
  return (await checkAndHold(d, person, signal))?.map((f) => f.key) ?? null;
}

/**
 * Vault Check on a person's vault outside any turn, as self-repair runs it too (SR10 SR20): what it commits of the
 * writes around Core while a turn of the vault has not ended is held for the first such turn to end, so it is never a
 * turn's writes taken as no turn's, and this machine syncs it at once (X32 SY22). Its findings; null when Core could
 * not say.
 */
export async function checkAndHold(d: WriteDeps, person: number, signal?: AbortSignal): Promise<Problem[] | null> {
  const machine = await machineOf(d);
  const found = await vaultCheck(d, person, signal).catch(() => null);
  if (found && (found.around.length || found.commit)) {
    await d.sql.begin(async (sql) => {
      const turns = await sql`select r.id, r.chat, r.unsettled, r.held from turn_records r join chats c on c.id = r.chat
                               where c.person = ${person} and r.machine = ${machine} and r.unsettled is not null order by r.id for update of r` as
        { id: number; chat: number; unsettled: string; held: string[] | string | null }[];
      const turn = turns[0];
      if (turn) {
        // An intermediate check owns the index changes too; the final check may have nothing left to commit.
        // It checks the whole vault, so writes from any overlapping turn count, not just the holding turn.
        const wrote = found.around.length || turns.some((t) => {
          const held = typeof t.held === "string" ? JSON.parse(t.held) : t.held;
          return held?.length || [...receiptLines(d, join(d.work, t.unsettled), Number(t.chat), Number(t.id))].some((r) => r.commits?.length);
        });
        const commits = [...found.around, ...(wrote && found.commit ? [found.commit] : [])];
        if (commits.length) await sql`update turn_records set held = coalesce(held, '[]'::jsonb) || ${JSON.stringify(commits)}::text::jsonb where id = ${turn.id}`;
      }
    });
  }
  await syncNow(d, person, [...(found?.around ?? []), ...(found?.commit ? [found.commit] : [])]);
  return found?.findings ?? null;
}

/**
 * The commits held for the first turn of the person to end, taken into this turn's own record in one step, so no other
 * turn takes them too and a failed end keeps them (X32).
 */
async function claimHeld(d: WriteDeps, person: number, record: number): Promise<string[]> {
  const machine = await machineOf(d);
  const [row] = await d.sql`with old as (select r.id, r.held from turn_records r join chats c on c.id = r.chat
                                          where c.person = ${person} and r.machine = ${machine} and r.id <> ${record} and r.held is not null for update of r),
                                 taken as (update turn_records t set held = null from old where t.id = old.id returning old.held)
                            update turn_records set held = coalesce(held, '[]'::jsonb) || coalesce((select jsonb_agg(e) from taken, jsonb_array_elements(taken.held) e), '[]'::jsonb)
                            where id = ${record} returning held` as { held: string[] | string | null }[];
  const held = typeof row?.held === "string" ? JSON.parse(row.held) as string[] : row?.held ?? [];
  return held.filter((c) => typeof c === "string");
}

/** The folders whose writes this process is ending now, so none is audited twice at once. */
const SETTLING = new Set<string>();

/** A receipts line as Vault Check after the turn left it: what it committed and found, kept for every later try (X32). */
interface Checked { checked: number; commits: string[]; problems: Problem[] }

/** The turn's receipt lines, in its folder or already taken into its home. */
function* receiptLines(d: WriteDeps, folder: string, chat: number, record: number): Generator<Partial<Checked>> {
  const base = dirname(d.work);
  const home = join(d.home.root, WAITING);
  const files = [[base, join(folder, RECEIPTS)], [base, join(folder, `${RECEIPTS}.taken`)], ...waiting(d.home, chat, tagOf(record)).map((n) => [d.home.root, join(home, n)])];
  for (const [root, file] of files) {
    if (linkFree(root!, file!, "file") !== "ok") continue;
    for (const l of readFileSync(file!, "utf8").split("\n")) {
      try { const c = JSON.parse(l); if (c && typeof c === "object" && !Array.isArray(c)) yield c as Partial<Checked>; } catch { /* a line of another kind */ }
    }
  }
}

function captured(d: WriteDeps, folder: string, chat: number, record: number): Checked | null {
  for (const c of receiptLines(d, folder, chat, record)) if (Number(c.checked) === Number(record)) return c as Checked;
  return null;
}

/**
 * Keeps the after-check's line with the turn's receipts: in its folder, only when neither the work folder nor anything
 * on the way is a link, appended to the receipts there or made new as the only one; a folder gone since waits in the
 * home as the turn's receipts at once.
 */
function keepChecked(d: WriteDeps, folder: string, chat: number, record: number, line: string): boolean {
  const base = dirname(d.work);
  const at = linkFree(base, folder);
  if (at === "refused") return false;
  if (at === "absent") { waitInHome(d.home, chat, tagOf(record), line); return true; }
  const file = join(folder, RECEIPTS);
  const there = linkFree(base, file, "file");
  if (there === "refused") return false;
  writeFileSync(file, line, { flag: there === "ok" ? "a" : "wx", mode: 0o600 });
  return true;
}

/** A turn's receipts in the home are named by its record. */
const tagOf = (record: number) => `r${record}`;

/**
 * The problems a turn brought: those its vault did not have before, about a note or file the turn's own commits touched,
 * since another chat may write the same vault meanwhile. With no check from before, nothing tells old from new, so none
 * is told here; Vault Check's own list has them all. A file Core keeps outside git is in no commit, so what is wrong
 * with one is told as it is found.
 */
async function brought(d: WriteDeps, person: number, commits: string[], findings: Problem[], before: string[] | null, signal?: AbortSignal): Promise<Problem[]> {
  const fresh = before === null ? [] : findings.filter((f) => !before.includes(f.key));
  if (!fresh.length) return [];
  const c = commits.length ? await coreChanges(d, person, commits, signal) : null;
  const touched = new Set([...(c?.notes ?? []).map((n) => n.id), ...(c?.files ?? [])].map((p) => p.replace(/\.[^./]*$/, "")));
  // A finding's key holds its kind, then what it is about, a line each.
  return fresh.filter((f) => f.kind.startsWith("file-") || f.key.split("\n").slice(1).some((a) => touched.has(a.replace(/\.[^./]*$/, ""))));
}

/**
 * The end of a turn's writes, however the turn ended: Vault Check commits what it wrote around Core's tools and finds
 * the problems it brought, once; that is kept with the
 * turn's receipts, which are then taken into the Hub's home for its line, and the turn's record no longer waits for
 * it. A later try only takes what was kept, never checks again. False, with the record still waiting, while Core
 * cannot check or the receipts cannot be taken.
 */
export async function settleWrites(d: WriteDeps, w: { person: number; chat: number; folder: string; record: number; signal?: AbortSignal }): Promise<boolean> {
  const folder = join(d.work, basename(w.folder));
  if (SETTLING.has(folder)) return false;
  SETTLING.add(folder);
  try {
    const rec = (await d.sql`select checked, after_check, unsettled from turn_records where id = ${w.record}`)[0];
    if (!rec) return false;
    if (rec.unsettled === null && rec.after_check !== null) return true;
    // Refuse links before Core can commit anything; the captured receipt survives a later transfer failure.
    if (linkFree(dirname(d.work), d.work) === "refused" || linkFree(dirname(d.work), folder) === "refused" || linkFree(dirname(d.work), join(folder, RECEIPTS), "file") === "refused") return false;
    const stored: Checked | null = typeof rec.after_check === "string" ? JSON.parse(rec.after_check) : rec.after_check;
    // What the receipts captured is read before any audit: a result captured there is never audited again.
    const inReceipts = captured(d, folder, w.chat, w.record);
    let kept = stored ?? inReceipts;
    if (!kept) {
      const held = await claimHeld(d, w.person, w.record);
      const after = await vaultCheck(d, w.person, w.signal).catch(() => null);
      if (!after) return false;
      const before = typeof rec?.checked === "string" ? JSON.parse(rec.checked) as string[] : rec?.checked ?? null;
      // A write turn's Undo includes its final check, just as a check requested through MCP does (IG43).
      // A check alone, with no turn writes, remains maintenance and does not invent a Saved line.
      const saved = [...receiptLines(d, folder, w.chat, w.record)].flatMap((r) => r.commits ?? []);
      const wrote = held.length || after.around.length || saved.length;
      const commits = [...held, ...after.around, ...(wrote && after.commit ? [after.commit] : [])];
      kept = { checked: w.record, commits, problems: await brought(d, w.person, [...new Set([...saved, ...commits])], after.findings, before, w.signal) };
    }
    // Into the receipts before anything is awaited, so a store that fails next loses nothing Core committed.
    if (!inReceipts) {
      if (!keepChecked(d, folder, w.chat, w.record, `${JSON.stringify(kept)}\n`)) return false;
      await syncNow(d, w.person, kept.commits);
    }
    // The held commits it took are its receipts' now; any held for it since stay for the next turn to end.
    if (!stored) await d.sql`update turn_records set after_check = ${JSON.stringify(kept)}::text::jsonb, held = nullif(coalesce(held, '[]'::jsonb) - ${d.sql.array(kept.commits, "text")}::text[], '[]'::jsonb) where id = ${w.record}`;
    if (!receiptsTaken(d.home, folder, w.chat, tagOf(w.record))) return false;
    await d.sql`update turn_records set unsettled = null where id = ${w.record}`;
    return true;
  } catch { return false; } finally { SETTLING.delete(folder); }
}

/**
 * Before a kept-running session's turn: the session's earlier turns whose writes have not ended, such as one a restart
 * cut off, end first, as their own, never as this turn's; this turn starts only once they have (SZ17 X32).
 */
export async function settleLeft(d: WriteDeps, w: { person: number; chat: number; folder: string; signal?: AbortSignal }): Promise<void> {
  const left = await d.sql`select id from turn_records where chat = ${w.chat} and unsettled = ${basename(w.folder)} order by id` as { id: number }[];
  for (const r of left) {
    if (!(await settleWrites(d, { ...w, record: Number(r.id) }))) throw new Error("an earlier turn's writes could not be ended");
  }
}

/** A chat turn's end: its writes settled, and every waiting line told within its job (SZ17 X32). False while they wait. */
export async function endWrites(d: WriteDeps, w: Parameters<typeof settleWrites>[1]): Promise<boolean> {
  const taken = await settleWrites(d, w);
  // Imported here: the line's questions import the chats, which import this file.
  await (await import("./share.ts")).tellReceipts({ ...d, settingsFile: d.home.settings, chat: w.chat, signal: w.signal ?? new AbortController().signal }).catch(() => {});
  return taken;
}

/** What Core says commits of a person's vault changed; null when Core could not say. */
export async function coreChanges(d: Omit<WriteDeps, "work">, person: number, commits: string[], signal?: AbortSignal): Promise<CoreChanges | null> {
  const r = await runCore(d, person, ["changes", ...commits, "--json", "--vault", vaultPath(d.home, person)], signal, true);
  const a = r.code === 0 ? lastJson(r.out) : null;
  return a && Array.isArray(a.notes) && Array.isArray(a.facts) ? a as unknown as CoreChanges : null;
}

/** Each kind of Vault Check finding in its own words, with what it is about (X03 X18); a kind Core adds later in general words. */
const PROBLEMS: Record<string, LineKey> = {
  "broken-link": "problemBrokenLink", unlinked: "problemUnlinked", untagged: "problemUntagged", "alike-tags": "problemAlikeTags",
  "unused-record": "problemUnusedRecord", "source-gone": "problemSourceGone", "shared-links-private": "problemSharedPrivate",
  "shared-private-record": "problemSharedPrivateRecord", clash: "problemClash", unparsed: "problemUnparsed", "unknown-top": "problemUnknownTop",
  "not-a-note": "problemNotANote", "file-missing": "problemFileMissing", "file-changed": "problemFileChanged",
  "file-unnamed": "problemFileUnnamed", "card-no-file": "problemCardNoFile", "file-no-card": "problemFileNoCard", shape: "problemShape",
  "shape-unread": "problemShapeUnread", "points-to-raw": "problemPointsToRaw", duplicate: "problemDuplicate", "core-rules": "problemCoreRules",
  "rules-over": "problemRulesOver", "model-memory": "problemModelMemory", "setting-below": "problemSettingBelow", unreadable: "problemUnreadable",
};

/** The problems a turn brought, each once, in the line's words. */
export function problemWords(problems: Problem[]): string[] {
  const seen = new Set<string>();
  return problems.filter((p) => !seen.has(p.key) && !!seen.add(p.key))
    .map((p) => line(PROBLEMS[p.kind] ?? "problemOther", { a: p.names[0] ?? "", b: p.names[1] ?? "", reason: String(p.details?.reason ?? ""), missing: Array.isArray(p.details?.missing) ? p.details.missing.join(", ") : "", engine: String(p.details?.engine ?? ""), count: String(p.details?.count ?? "") }));
}

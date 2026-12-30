import { serviceBun } from "../service-bun.ts";
import type { SQL, TransactionSQL } from "bun";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ask, claim, follow, lookAt, QuestionRefused, registerKind, type Choice, type KindDeps, type QuestionRow, type Subject } from "../chat/questions.ts";
import { thisMachine } from "../machines/joined.ts";
import { LIMITS, type Platform } from "../chat/app.ts";
import { entryChat, listed, storeLine, storeLong } from "../chat/posts.ts";
import type { Clock } from "../clock.ts";
import { homeAt, inHome, vaultPath, writeInHome, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { referenceOf, sharedFolder } from "../sync/copies.ts";
import { openRepo } from "../sync/git.ts";
import { askSync } from "../sync/requests.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { runCore, zoneJob } from "./core.ts";
import { QUIET_HARVEST, WAITING } from "./receipts.ts";
import { changesBox } from "./changes.ts";
import { coreChanges, problemWords, type CoreChanges, type Problem } from "./turn-line.ts";
import { people } from "./rules.ts";

// Sharing, taking back and Undo in the chat (SZ14 SZ16 SZ17 SZ38 SZ09). A model never moves a note: it proposes, the
// chat shows a Share or Move back button, and on the person's press Hub code runs Core's move command as a job of the
// chat. Every change to the zone shows as one line with Undo, which runs Core's Undo on the commits of both
// repositories, both or neither. Undo acts in the vault of the person whose question it is, the one who pressed (X43);
// the others get the line without the button, since no person's tools edit another person's own notes (X36).

const programsOf = (deps: Pick<KindDeps, "programs">): Machine => {
  if (!deps.programs) throw new Error("Core needs this machine's programs [machine-programs]");
  return deps.programs;
};
const coreDeps = (deps: KindDeps) => ({ home: homeAt(dirname(deps.settingsFile)), programs: programsOf(deps), bun: serviceBun(programsOf(deps).path), clock: deps.clock, sql: deps.sql });

/** What a Share question carries to Core: the note, where to, and the model's excerpt and split halves, as proposed (SZ34 SZ30). */
type ShareSubject = Subject & { machine: string; note: string; to: "shared" | "own"; person: number; excerpts: Record<string, string>; split: { shared: string; own: string; told?: string[] } | null; text?: string };
/** `after`: the last post of the report above the line, which its message waits for (MS22). */
type UndoSubject = Subject & { machine: string; commits: string[]; after?: number; silent?: boolean };

/** The mark the commits of a question's change carry, so a restart can tell whether it was made (SZ17). */
const markOf = (row: Pick<QuestionRow, "id" | "kind">) => createHash("sha256").update(`${row.kind}:${row.id}`).digest("hex").slice(0, 16);

/**
 * A note's file in the person's vault as it is now, or "" when there is none: its fingerprint is what a Share's yes is
 * held to. Core checks it under its own hold as it moves the note, so a note changed since the question moves nothing,
 * on the press as after a restart; the excerpt and the halves are the question's own and never change (AP19).
 */
function noteNow(home: Home, person: number, id: string): string {
  const file = join(vaultPath(home, person), "wiki", `${id}.md`);
  return inHome(home, file, "file") === "ok" ? readFileSync(file, "utf8") : "";
}

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const texts = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === "string")) as Record<string, string> : {};

registerKind("zone-share", {
  /**
   * The note by its ID and its name as the model gives it; in a harvest, the note that links it (SZ09). The model's
   * excerpt of a record that also feeds private notes and its two halves of a mixed note go with it to Core (SZ34 SZ30).
   */
  build(deps, p, person) {
    const note = typeof p.note === "string" ? p.note.trim() : "";
    const to = p.to === "own" ? "own" : "shared";
    const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : note;
    if (!note) throw new QuestionRefused(line("zoneMoveFailed", { note: name, reason: line("syncReasonFailed") }));
    const halves = texts(p.split);
    const told = p.split && typeof p.split === "object" && Array.isArray((p.split as { told?: unknown }).told) ? ((p.split as { told: unknown[] }).told).filter((l): l is string => typeof l === "string" && !!l.trim()) : [];
    const split = typeof halves.shared === "string" && typeof halves.own === "string" ? { shared: halves.shared, own: halves.own, ...(told.length ? { told } : {}) } : null;
    // A split goes to the zone: asked as a move back, it is refused before the person is asked (SZ30).
    if (split && to === "own") throw new QuestionRefused(line("zoneMoveFailed", { note: name, reason: line("zoneReasonSplitNotShared") }));
    const links = typeof p.links === "string" && p.links.trim() ? p.links.trim() : null;
    const shows = links ? line("zoneHarvestMove", { note: links, name }) : line(to === "own" ? "zoneBackAsk" : "zoneShareAsk", { note: name });
    const label = links ? line("zoneShareToo", { name }) : line(to === "own" ? "buttonMoveBack" : "buttonShare");
    // The note's fingerprint as the person is asked about it, which Core holds the note to under its own hold (AP19).
    const subject: ShareSubject = { machine: thisMachine(homeAt(dirname(deps.settingsFile))), what: name, note, to, person, excerpts: texts(p.excerpts), split, text: sha(noteNow(homeAt(dirname(deps.settingsFile)), person, note)) };
    return { shows, subject, snapshot: "", buttons: [{ label, role: "approve" }] };
  },
  /**
   * On the press, Core's move command in the vault of the person who pressed, held to the note as they were asked about
   * it; the press is their yes for transcripts and chat exports (SZ12 AP19).
   */
  async run(deps, row) {
    await durable(deps, row, async (home, mark, core) => {
      const s = row.subject as ShareSubject;
      // The files it hands Core are made again on every run, so one a run before a restart left is never in the way.
      const dir = scratch(home, row.id);
      try {
        let n = 0;
        const file = (name: string, text: string) => { const f = join(dir, `${n++}-${name}`); writeInHome(home, f, text, { fresh: true }); return f; };
        const args = ["move", s.note, s.to, "--yes", "--json", "--mark", mark, "--vault", vaultPath(home, Number(row.person)), ...(s.text ? ["--expect", s.text] : [])];
        for (const [record, text] of Object.entries(s.excerpts ?? {})) args.push("--excerpt", `${record}=${file("excerpt.md", text)}`);
        if (s.split) args.push("--shared-half", file("shared.md", s.split.shared), "--own-half", file("own.md", s.split.own));
        if (s.split?.told?.length) args.push("--told", file("told.txt", s.split.told.join("\n")));
        return await core(args);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }, async (tx, chat, a) => {
      const s = row.subject as ShareSubject;
      if (a?.status !== "moved") {
        // Core's reason by its code, in the catalog's words: its own words name notes by their IDs (X03 X18).
        const reason = a?.code === "RETIRED" ? line("zoneReasonRetired", { machine: String(a.machine) })
          : line(a?.code === "MOVE_REFUSED" ? REFUSED[String(a.why)] ?? "zoneReasonFailed" : a?.code === "NOT_FOUND" ? "zoneReasonGone" : a?.code === "NOTE_CHANGED" ? "zoneReasonChanged" : "zoneReasonFailed");
        await storeLine(tx, undefined, chat, "zoneMoveFailed", { note: s.what, reason }, deps.clock.now());
        return;
      }
      const all = await people(tx);
      const person = Number(row.person);
      const mover = all.find((p) => p.id === person)?.name ?? "";
      const title = String(a.title);
      const records = Array.isArray(a.records) ? a.records.length : Number(a.records ?? 0);
      const shows = a.kind === "back" ? line("zoneBackLine", { note: title, person: mover })
        : line("zoneNowShared", { note: title, records: records ? line("zoneRecords", { n: records }) : line("zoneNoRecords"), people: listed(all.map((p) => p.name)) });
      await undoLine({ ...deps, sql: tx }, chat, person, shows, [a.commit, a.zoneCommit].filter((c): c is string => typeof c === "string"));
      // Taken back: every other person is told in their General (SZ16).
      if (a.kind === "back") await toOthers(tx, deps.clock, person, "zoneBackLine", { note: title, person: mover });
    });
  },
});

const UNDO = (): Choice => ({ label: line("buttonUndo"), role: "approve" });
const SHOW = (): Choice => ({ label: line("buttonShowChanges"), role: "look" });
const HIDE = (): Choice => ({ label: line("buttonHideChanges"), role: "look" });

registerKind("zone-undo", {
  tells: true,
  // Asked only by the Hub, with the commits of the change it shows: an agent's Ask could otherwise name any commit.
  ownTool: true,
  // A pressed Undo's line says it is being undone, then that it was, or why it could not be (AP15 SZ17).
  leads: { pending: "leadUndoing", done: "leadUndone", failed: "leadUndoFailed" },
  build(_deps, p) {
    const subject: UndoSubject = { machine: typeof p.machine === "string" ? p.machine : thisMachine(homeAt(dirname(_deps.settingsFile))), what: String(p.shows), commits: (p.commits as string[]) ?? [], ...(typeof p.after === "number" ? { after: p.after } : {}), ...(p.silent === true ? { silent: true } : {}) };
    // A save's line has Show changes, which opens the changes with Undo under them (X32 SZ17); a share, a move back
    // and a removal have Undo alone (SZ14 SZ16 SZ38).
    return { shows: String(p.shows), subject, snapshot: "", buttons: [p.look === true ? SHOW() : UNDO()] };
  },
  /**
   * Show changes: what the change's commits did to each fact, as Core's own fact reading finds it in the vault of the
   * person whose line it is, as a job of the chat, in a box of the same message with Hide and Undo (X32 X20). Hide
   * folds it back.
   */
  async look(deps, row, index) {
    if (row.buttons[index]?.label === line("buttonHideChanges")) {
      await deps.sql`update questions set subject = subject || '{"quoted":""}'::jsonb, buttons = ${JSON.stringify([SHOW()])}::text::jsonb, version = version + 1 where id = ${row.id} and state = 'open'`;
      return;
    }
    if (!(await onMachine(deps, row))) {
      await deps.sql`update questions set subject = subject || '{"lookRequested":true}'::jsonb where id = ${row.id}`;
      return;
    }
    const s = row.subject as UndoSubject;
    const job = await zoneJob({ ...deps, machine: thisMachine(homeAt(dirname(deps.settingsFile))) }, Number(row.chat), line("writeJob"), (signal) => coreChanges(coreDeps(deps), Number(row.person), s.commits, signal));
    if (!job) return;
    const [chat] = await deps.sql`select platform from chats where id = ${row.chat}` as { platform: Platform }[];
    if (!chat) return;
    // On Telegram the box shares the message's own room.
    const { text, box } = LIMITS[chat.platform];
    const quoted = job.done ? changesBox(job.done.facts, chat.platform, box ?? text - row.shows.length - 10) ?? line("changesNone") : line("changesFailed");
    // Changes Core could not read now keep Show changes, for another press.
    const buttons = job.done ? [HIDE(), UNDO()] : [SHOW()];
    await deps.sql`update questions set subject = (subject - 'lookRequested') || ${JSON.stringify({ quoted })}::text::jsonb, buttons = ${JSON.stringify(buttons)}::text::jsonb, version = version + 1 where id = ${row.id} and state = 'open'`;
    await deps.sql`update questions set subject = subject - 'lookRequested' where id = ${row.id} and state <> 'open'`;
  },
  /** Core's Undo on both repositories' commits, both or neither; refused with the line that names who changed the note since (SZ17). */
  async run(deps, row) {
    await durable(deps, row, async (home, mark, core) => {
      const s = row.subject as UndoSubject;
      return await core(["undo", ...s.commits, "--json", "--mark", mark, "--vault", vaultPath(home, Number(row.person))]);
    }, async (tx, _chat, a) => {
      // Done: the question's line is edited again, to say Undone (AP15).
      if (a?.status === "undone") { await tx`update questions set version = version + 1 where id = ${row.id}`; return; }
      // An Undo that did not happen says so on its own line, with why: who changed the note since, else that it could not.
      const why = a?.code === "UNDO_CHANGED" ? line("undoWhyChanged", { person: String(a.person), note: String(a.note) })
        : a?.code === "RETIRED" ? line("undoWhyRetired", { machine: String(a.machine) }) : line("undoWhyFailed");
      await tx`update questions set state = 'failed', subject = subject || ${JSON.stringify({ failed: String(why) })}::text::jsonb where id = ${row.id}`;
    });
  },
});

/** A folder of the Hub's own for the files a question hands Core, in the home with no link on the way. */
function scratch(home: Home, id: number): string {
  const dir = join(home.root, "zone-moves", String(id));
  const top = inHome(home, dirname(dir));
  if (top === "refused") throw new Error("refused");
  if (top === "absent") mkdirSync(dirname(dir), { mode: 0o700 });
  // What a run before a restart left is its own, gone with it.
  if (inHome(home, dir) === "ok") rmSync(dir, { recursive: true, force: true });
  if (inHome(home, dir) !== "absent") throw new Error("refused");
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

/** The questions this process is carrying out now, so a tick that resumes approved work never starts one twice. */
const RUNNING = new Set<number>();

type Answer = Record<string, unknown> | null;

/**
 * Carries out an approved Share or Undo as durable work (SZ17), as one job of the chat with one deadline and the stop
 * signal: when the change's mark is in the person's repositories already, a run before a restart made it and nothing
 * runs again; else Core runs. Then claiming the question, its outcome and its line commit together, so a yes is never
 * used up without its effect and its line.
 */
async function durable(deps: KindDeps, row: QuestionRow, work: (home: Home, mark: string, core: (args: string[]) => Promise<Answer>) => Promise<Answer>, told: (tx: SQL, chat: Parameters<typeof storeLine>[2], a: Answer) => Promise<void>): Promise<void> {
  if (!(await onMachine(deps, row)) || RUNNING.has(Number(row.id))) return;
  RUNNING.add(Number(row.id));
  try {
    // Only a yes still to carry out: a stale one, or one done already, runs nothing (AP19 AP21).
    const now = (await deps.sql`select state, done_at from questions where id = ${row.id}` as { state: string; done_at: Date | null }[])[0];
    if (now?.state !== "approved" || now.done_at) return;
    const home = homeAt(dirname(deps.settingsFile));
    const mark = markOf(row);
    const d = coreDeps(deps);
    // Made on a machine since retired: nothing runs, with no job, so a chat archived with it ends the question too.
    const retired = await retiredOrigin(deps, row);
    const job = retired !== null ? { done: { code: "RETIRED", machine: retired } as Answer }
      : await zoneJob({ ...deps, machine: thisMachine(homeAt(dirname(deps.settingsFile))) }, Number(row.chat), line("zoneJob"), async (signal) =>
        (await made(home, row, mark, signal, d.programs)) ?? (await work(home, mark, async (args) => parsed((await runCore(d, Number(row.person), args, signal)).out))));
    // A chat that admitted no job, such as one being closed, leaves the yes for a later tick.
    if (!job) return;
    const a = job.done;
    await deps.sql.begin(async (tx) => {
      if (!(await claim(tx, row.id, row.kind, deps.clock.now()))) return;
      if (a && a.status !== "moved" && a.status !== "undone") await tx`update questions set state = 'stale' where id = ${row.id}`;
      const chat = (await tx`select * from chats where id = ${row.chat}` as Parameters<typeof storeLine>[2][])[0]!;
      await told(tx, chat, a);
    });
    if (a?.status === "moved" || a?.status === "undone") await askSync(deps.sql, thisMachine(home), "zone");
  } finally { RUNNING.delete(Number(row.id)); }
}

/**
 * What a run before a restart made, read from the commits that carry the question's mark in the person's vault and
 * zone, through the Hub's one way into a repository: the move's kind, its note, its records and its commits, or an Undo
 * done. Null when no commit carries it, or fewer than its mark counts.
 */
async function made(home: Home, row: QuestionRow, mark: string, signal: AbortSignal, programs: Machine): Promise<Answer> {
  const person = Number(row.person);
  const vault = vaultPath(home, person);
  const folder = sharedFolder(home, vault);
  const found: Record<string, string> = {};
  let records = 0;
  let sides = 0;
  const repos: ["vault" | "zone", string][] = [["vault", vault], ...(folder ? [["zone", join(vault, folder)] as ["zone", string]] : [])];
  for (const [kind, dir] of repos) {
    const o = await openRepo({ home, programs, dir, remote: referenceOf(home, kind, person), signal });
    if ("refused" in o) continue;
    const r = await o.git(["log", "-1", "--format=%H%x00%s%x00%B", "-E", `--grep=^${PAIR}: ${mark}/[0-9]$`]);
    const [sha, subject, body] = r.out.trim().split("\0");
    if (r.code !== 0 || !sha) continue;
    found[kind] = sha;
    sides = Number(new RegExp(`^${PAIR}: ${mark}/([0-9])$`, "m").exec(body ?? "")?.[1] ?? 0);
    found.subject = subject ?? "";
    if (kind === "zone") records = (await o.git(["show", "--name-only", "--diff-filter=A", "--format=", sha, "--", "_raw"])).out.split("\n").filter(Boolean).length;
  }
  // A change is made only when every repository its mark counts holds its commit: one Core was killed between is
  // still to do, and Core's next run finishes it or takes it back first (SZ17).
  if ((!found.vault && !found.zone) || (found.vault ? 1 : 0) + (found.zone ? 1 : 0) !== sides) return null;
  if (row.kind === "zone-undo") return { status: "undone" };
  const said = /^(Shared|Took back|Split and shared|Renamed) (.*)$/.exec(found.subject ?? "");
  return { status: "moved", kind: said?.[1] === "Took back" ? "back" : "share", title: said?.[2] ?? (row.subject as Subject).what, records, commit: found.vault ?? null, zoneCommit: found.zone ?? null };
}

/** Each reason Core refuses a move for, by the key its answer names it with, in the catalog's words (SZ14 SZ30 SZ34 SZ37). */
const REFUSED: Record<string, LineKey> = {
  "no-zone": "zoneReasonNoZone", "split-not-shared": "zoneReasonSplitNotShared", there: "zoneReasonThere", reserved: "zoneReasonReserved",
  taken: "zoneReasonTaken", "needs-yes": "zoneReasonNeedsYes", "needs-excerpt": "zoneReasonNeedsExcerpt", excerpt: "zoneReasonExcerpt",
  unreadable: "zoneReasonUnreadable", links: "zoneReasonRefused", "told-no-person": "zoneReasonToldNoPerson", "told-missing": "zoneReasonToldMissing",
};

/** The trailer Core marks the commits of one change with (SZ17). */
const PAIR = "Imprnt-Pair";

const parsed = (out: string): Answer => {
  try { return JSON.parse(out.trim().split("\n").at(-1) ?? "") as Record<string, unknown>; } catch { return null; }
};

/**
 * The line with Undo in a chat, for the person whose change it was, through the questions' one way to post (SZ17). A
 * line too long for one message with its buttons goes whole in posts of their own first, and the question says it in
 * `short` (X32).
 */
async function undoLine(deps: { sql: SQL; settingsFile: string; clock: Clock; machine?: string }, chat: Parameters<typeof storeLine>[2], person: number, shows: string, commits: string[], long?: { whole: Parameters<typeof storeLong>[2]; slots: Record<string, string>; short: string }, silent = false): Promise<void> {
  let after: number | null = null;
  const fn = (text: string) => async (sp: SQL) => { await ask({ ...deps, sql: sp }, { chat: chat.id, person, kind: "zone-undo", proposal: { machine: deps.machine ?? thisMachine(homeAt(dirname(deps.settingsFile))), shows: text, commits, look: !!long, after, ...(silent ? { silent } : {}) } }, deps.clock.now()); };
  // In a savepoint of the caller's transaction, so a line that does not fit leaves the rest as it was.
  const asking = (text: string) => ("savepoint" in deps.sql ? (deps.sql as TransactionSQL).savepoint(fn(text)) : deps.sql.begin(fn(text)));
  try { await asking(shows); } catch (e) {
    if (!(e instanceof QuestionRefused) || !long) throw e;
    // The short line with the buttons waits until every part above it is delivered (MS22).
    after = await storeLong(deps.sql, chat, long.whole, long.slots, deps.clock.now());
    await asking(long.short);
  }
}

/** A zone line in every other person's General, without Undo (X36). */
async function toOthers(sql: SQL, clock: Clock, except: number, key: LineKey, slots: Record<string, string>): Promise<void> {
  for (const p of await people(sql)) {
    if (p.id === except) continue;
    const chat = await entryChat(sql, p.id);
    if (chat) await storeLine(sql, undefined, chat, key, slots, clock.now());
  }
}

/** Older questions use their chat's machine; new ones keep the originating copy even if the chat moves. */
async function onMachine(deps: KindDeps, row: QuestionRow): Promise<boolean> {
  const origin = row.subject?.machine ?? (await deps.sql`select machine from chats where id = ${row.chat}`)[0]?.machine;
  return origin === thisMachine(homeAt(dirname(deps.settingsFile))) || (await retiredOrigin(deps, row)) !== null;
}

/**
 * The Board name of the machine a question's change was made on, when that machine is retired and this is the main
 * machine: its copy went with it, so nothing can carry the question out there, and the main machine ends it with a
 * line that says so instead of leaving it waiting for good (IH30 IH33 AP15). Null otherwise.
 */
async function retiredOrigin(deps: KindDeps, row: QuestionRow): Promise<string | null> {
  const origin = row.subject?.machine;
  if (typeof origin !== "string" || origin === thisMachine(homeAt(dirname(deps.settingsFile)))) return null;
  const r = await deps.sql`select m.name from machines m where m.machine = ${origin} and m.state = 'retired'
    and exists (select 1 from machines main where main.machine = ${thisMachine(homeAt(dirname(deps.settingsFile)))} and main.kind = 'main')` as { name: string }[];
  return r[0]?.name ?? null;
}

/**
 * Approved Share and Undo questions not carried out yet, such as one a restart cut off: each is settled from its mark
 * or run now (SZ17).
 */
export async function resumeZoneWork(deps: KindDeps): Promise<void> {
  const rows = await deps.sql`select * from questions where kind in ('zone-share', 'zone-undo')
    and ((state = 'approved' and done_at is null) or subject->>'lookRequested' = 'true') order by id` as QuestionRow[];
  for (const row of rows) {
    if (!(await onMachine(deps, row)) || RUNNING.has(Number(row.id))) continue;
    if (row.subject?.lookRequested) await lookAt(deps, row);
    if (row.state === "approved" && !row.done_at) await follow(deps, row);
  }
}


/** One line of a turn's receipts: the commits of one write, or what Vault Check after the turn committed and found that it did not find before. */
interface Receipt { checked?: number; commits?: string[]; problems?: Problem[]; harvest?: { action?: string; status?: string } }

/**
 * Tells every taken receipts file in its chat, as one message with Show changes, and with Undo of all its commits once
 * they are shown (X32 SZ17 SZ05): each note they made new, changed or removed, as Core reads their commits, with a mark
 * when it is shared, and every problem Vault Check found after the turn that it did not find
 * before it. A turn that committed nothing and brought problems, as by changing a file Core keeps outside git, gets its
 * line too, with no Undo, which could take nothing back (DC26). A shared note they removed is told to every other
 * person too (SZ38). What Core says the commits changed is read first, outside the line's transaction; while Core
 * cannot say, the file waits for a later tick. Each file's line is stored once, in one transaction with the mark that it
 * was; the file goes only after it.
 */
export async function tellReceipts(d: { sql: SQL; clock: Clock; home: Home; settingsFile: string; programs?: Machine; machine?: string; chat?: number; signal?: AbortSignal }): Promise<void> {
  const dir = join(d.home.root, WAITING);
  if (inHome(d.home, dir) !== "ok") return;
  for (const name of readdirSync(dir).filter((n) => /^\d+-[A-Za-z0-9-]+\.jsonl$/.test(n)).sort()) {
    const file = join(dir, name);
    if (inHome(d.home, file, "file") !== "ok") continue;
    const receipts = readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Receipt]; } catch { return []; } });
    const chat = Number(name.split("-")[0]);
    const person = (await d.sql`select person from chats where id = ${chat}` as { person: number }[])[0]?.person;
    const commits = [...new Set(receipts.flatMap((r) => r.commits ?? []))];
    const problems = receipts.flatMap((r) => r.problems ?? []);
    const record = receipts.find((r) => Number.isInteger(r.checked))?.checked;
    const identity = record !== undefined ? `record:${record}` : commits.length ? `commits:${[...commits].sort().join(" ")}` : `file:${name}`;
    if (person === undefined || (!commits.length && !problems.length)) { rmSync(file, { force: true }); continue; }
    const said = commits.length ? await changesOf(d, chat, Number(person), commits).catch(() => null) : { notes: [], facts: [] };
    if (!said) continue;
    // A file whose line cannot be stored now waits for a later tick; the files after it are told meanwhile. Its Undo
    // takes the newest first.
    // What a turn saved comes with its answer, which has made the sound; a daily harvest of a person whose report alert
    // is off posts its line silently too, never leaving it out (X32).
    const harvest = receipts.some((r) => r.harvest?.action === "finish" && r.harvest.status === "saved");
    // A harvest that kept nothing leaves one empty commit, which marks how far it read: its chat says so in its own words (HV13).
    if (harvest && !problems.length && !said.notes.length && !said.facts.length && said.files?.length === 0) { rmSync(file, { force: true }); continue; }
    const quiet = harvest ? name.includes(`-${QUIET_HARVEST}-`) : !problems.length;
    try { await d.sql.begin(async (tx) => tell(tx, d, identity, Number(person), chat, commits.reverse(), problems, said, quiet)); } catch { continue; }
    rmSync(file, { force: true });
  }
}

/**
 * What Core says a receipts file's commits changed, in the vault of the chat's person (X32): within the job the caller
 * runs in, with its stop, when the file is of the caller's own chat, as a turn's end is; else as a job of that chat of
 * its own, on this machine, which that chat's stop and archive end and wait for (CH17). Null when a chat admits no job,
 * such as one being closed, or Core cannot say.
 */
async function changesOf(d: { sql: SQL; clock: Clock; home: Home; programs?: Machine; machine?: string; chat?: number; signal?: AbortSignal }, chat: number, person: number, commits: string[]): Promise<CoreChanges | null> {
  const read = (signal: AbortSignal) => coreChanges({ ...d, programs: programsOf(d), bun: serviceBun(programsOf(d).path) }, person, commits, signal);
  if (d.signal && d.chat === chat) return await read(d.signal);
  return (await zoneJob(d, chat, line("writeJob"), read))?.done ?? null;
}

const CHANGES: Record<string, "writeNew" | "writeChanged" | "writeRemoved"> = { new: "writeNew", changed: "writeChanged", removed: "writeRemoved" };

async function tell(tx: SQL, d: { clock: Clock; settingsFile: string; machine?: string }, identity: string, person: number, chat: number, commits: string[], found: Problem[], said: CoreChanges, quiet: boolean): Promise<void> {
  const row = (await tx`select * from chats where id = ${chat}` as Parameters<typeof storeLine>[2][])[0];
  // The turn is marked told with its line, even when a retry copied its receipt under another filename.
  if (!row || !(await tx`insert into told (cause, person, at) values (${`write-line|${identity}`}, ${person}, ${d.clock.now()}) on conflict do nothing returning person`).length) return;
  const problems = problemWords(found);
  const listed = problems.length ? line("writeProblemsList", { problems: problems.join("\n") }) : "";
  if (!commits.length) return void await storeLong(tx, row, "writeProblemsList", { problems: problems.join("\n") }, d.clock.now());
  const notes = said.notes.map((n) => {
    const title = n.title.replace(/\*/g, "");
    const note = row.platform === "discord" ? line("writeDiscordTitle", { title }) : title;
    const saved = line(CHANGES[n.change] ?? "writeChanged", { note });
    return n.shared ? line("writeShared", { saved }) : saved;
  });
  const saved = notes.length ? notes.join("\n") : line("writeNoNote");
  const shows = problems.length ? line("writeSavedProblems", { saved, problems: problems.join("; ") }) : saved;
  // Too long for one message: every note and every problem one a line, in posts of their own (X32).
  const whole = { notes: notes.length ? notes.join("\n") : saved, problems: listed };
  await undoLine({ ...d, sql: tx }, row, person, shows, commits, { whole: "writeSavedList", slots: whole, short: line("writeSavedAbove", { notes: notes.length, problems: problems.length }) }, quiet);
  // Every other person is told of a shared note the turn removed, without Undo (SZ38 X36).
  for (const n of said.notes) if (n.change === "removed" && n.shared) await toOthers(tx, d.clock, person, "zoneRemoved", { note: n.title });
}

import { check } from "../check/check.ts";
import { add, type AddRequest, type DocumentPart } from "../documents/add.ts";
import { find, openDocument, remove, sent } from "../documents/use.ts";
import { CoreError } from "../errors.ts";
import { harvestAdd, harvestCall, harvestSave, itemsOf, newNoteItem, noteItem } from "../harvest/calls.ts";
import { finish } from "../harvest/finish.ts";
import { harvestTree, type HarvestHandle, type Item } from "../harvest/record.ts";
import { start } from "../harvest/start.ts";
import { answerRun, endRun, startRun } from "../maintenance/run.ts";
import type { Answer, AnswerRequest } from "../maintenance/run.ts";
import type { Judgement } from "../maintenance/types.ts";
import { parseNote } from "../notes/note.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import type { Fact } from "../save/facts.ts";
import { save, type CheckNote, type SaveItem, type SaveRequest, type SaveSource } from "../save/save.ts";
import { fileSource, readNamedFile } from "../save/source-file.ts";
import { openNamed } from "../search/open.ts";
import { search } from "../search/search.ts";
import { changes, twinOf, undo } from "../undo/undo.ts";
import { closeSync, constants, fstatSync, lstatSync, openSync, writeSync } from "node:fs";
import { dirname, extname, isAbsolute } from "node:path";
import { gitRun, history } from "../git/git.ts";
import { settingsOrDefaults } from "../settings/settings.ts";
import { holdingBoth } from "../zone/write.ts";
import { zoneOf } from "../zone/zone.ts";
import { checkedArgs } from "./args.ts";
import { TOOLS, type Tool } from "./tools.ts";

// One session of core's server, for one vault (SU16): each tool call turns its arguments into a call of the plain
// function that does the work, and that function's answer is the tool's answer. The writing functions commit what was
// written around core first themselves (X39). The one thing a session remembers is the stamp of the Vault Rules it was
// given, by the Rules tool or a harvest's start, so the Save tool can tell it read them (RL06); it keeps no search
// state and calls no model. Inside a harvest, the call that writes is made whole inside the harvest's own call, so
// whatever stops it counts as that save refused (HV19), and a harvest's reads see its working copy (HV33).

// The arguments, held to the tool's schema already.
type Args = Record<string, any>;

/** The note items of a save or a documents call, as the Save tool takes them. */
function items(notes: Args[]): SaveItem[] {
  return notes.map((n) => {
    if (n.id === undefined) {
      if (typeof n.text !== "string") throw new CoreError("BAD_ARGUMENTS", "notes: a new note needs its text, or a note that exists needs its id.");
      return { text: n.text, area: n.area, different: n.different, where: n.where, names: n.names, told: n.told };
    }
    if (n.remove) return { id: n.id, remove: true, yes: n.yes === true };
    return { id: n.id, text: n.text, read: n.read, facts: n.facts as Fact[] | undefined, removes: n.removes, names: n.names, told: n.told };
  });
}

const absoluteFile = (path: string): string => {
  if (!isAbsolute(path)) throw new CoreError("BAD_SOURCE", `${path} is not an absolute path. Give the file’s full path.`);
  return path;
};

function sourceOf(s: Args | undefined): SaveSource | undefined {
  if (!s) return undefined;
  const given = { what: s.what, text: s.text, folder: s.folder, document: s.document };
  return s.file === undefined ? given : fileSource(absoluteFile(s.file), given);
}

const partsOf = (parts: Args[]): DocumentPart[] =>
  parts.map((p) => ({ ...p, ...(p.file !== undefined ? { file: readNamedFile(absoluteFile(p.file)), ext: extname(p.file) } : {}) }) as DocumentPart);

const needs = (what: unknown, name: string, action: string) => {
  if (what === undefined) throw new CoreError("BAD_ARGUMENTS", `${action} needs ${name}.`);
};

const WRITES = new Set(["add", "sent", "remove"]);
const raw = (v: unknown): Args => (v && typeof v === "object" && !Array.isArray(v) ? v as Args : {});
const cardItem = (card: unknown): Item[] => (typeof card === "string" ? [newNoteItem(parseNote(card).title ?? "a new card")] : []);

/** What a documents call in a harvest is to save, read from its arguments as given: its cards, or the card it changes (HV19). */
function documentItems(a: Args): Item[] {
  if (a.action === "add") return [...(Array.isArray(a.parts) ? a.parts : []).flatMap((p: unknown) => [...cardItem(raw(p).card), ...(typeof raw(p).replaces === "string" ? [noteItem(raw(p).replaces)] : [])]), ...itemsOf({ notes: Array.isArray(a.updates) ? a.updates : [] })];
  return typeof a.id === "string" ? [{ key: `note:${a.id}`, what: `the document ${a.id}` }] : [];
}

/**
 * The commits a repository gained since `from`, oldest first, a join left out. An approved Vault Maintenance change is
 * committed in the vault and in the run's copy alike, and the run's end joins the copy's twin in: one change, told once,
 * by the vault's own commit, so a turn's Undo never takes back another turn's approval (X32). Only a commit a join
 * brings in is a twin, of one the vault made since that join's branch left it, so a change approved again in a later
 * run is told as its own.
 */
function publishedSince(repo: string, from: string): string[] {
  const range = from ? `${from}..HEAD` : "HEAD";
  const list = (args: string[]) => gitRun(repo, ["rev-list", ...args]).stdout.split("\n").filter(Boolean);
  const twins = new Set<string>();
  for (const join of list(["--first-parent", "--merges", range])) {
    // Where the branch left the vault: before the oldest commit of its own line, as the run's copy takes the vault in meanwhile.
    const branch = list(["--first-parent", `${join}^2`, "--not", `${join}^1`]);
    const base = branch.length ? gitRun(repo, ["rev-parse", "-q", "--verify", `${branch.at(-1)}^1`]).stdout.trim() : "";
    for (const e of history(repo, ["--first-parent", "--no-merges", base ? `${base}..${join}^1` : `${join}^1`])) { const twin = twinOf(e.body); if (twin !== null) twins.add(twin); }
  }
  return history(repo, ["--reverse", "--no-merges", range]).filter((e) => !twins.has(twinOf(e.body) ?? "")).map((e) => e.sha);
}

export class Session {
  /** The stamp of the Vault Rules this session was given: for the vault, and for each harvest by its ID (RL06 RL08). */
  private readonly read = new Map<string, string>();

  /** `receipts`: a file each write of this session is told in, one JSON line each, for the Hub's line (SZ17). */
  constructor(readonly vault: string, private readonly now: () => Date = () => new Date(), private readonly receipts?: string) {}

  /** A tool's answer, or a refusal with its stable code and reason (X05). */
  async call(name: string, given: unknown): Promise<unknown> {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) throw new CoreError("BAD_ARGUMENTS", `there is no tool ${name}. The tools are ${TOOLS.map((t) => t.name).join(", ")}.`);
    const g = raw(given);
    // A harvest's write goes into its own copy, which only its finish publishes into the vault.
    if (typeof g.harvest === "string" && (name === "save" || (name === "documents" && WRITES.has(g.action)))) return this.inHarvest(tool, g, { vault: this.vault, id: g.harvest });
    const a: Args = checkedArgs(tool.inputSchema, given);
    const writes = name === "save" || name === "check" || name === "harvest" || name === "maintenance" || (name === "documents" && WRITES.has(a.action)) || name === "undo";
    return writes && this.receipts ? this.published(() => this.run(name, a)) : this.run(name, a);
  }

  private run(name: string, a: Args): unknown {
    switch (name) {
      case "save": return this.heard(save(this.vault, this.saveRequest(a)));
      case "search": return this.search(a);
      case "rules": return this.rules();
      case "check": return check(this.vault, { now: this.now() });
      case "harvest": return this.harvest(a);
      case "documents": return WRITES.has(a.action) ? this.heard(this.documents(this.vault, a)) : this.findDocuments(a);
      case "undo": return a.commit === undefined ? changes(this.vault, { note: a.note, limit: a.limit }) : undo(this.vault, a.commit, this.now());
      case "maintenance": return this.maintenance(a);
    }
  }

  /** A write of a running harvest, its arguments checked and its request made inside the harvest's call (HV19 HV33). */
  private inHarvest(tool: Tool, g: Args, h: HarvestHandle): unknown {
    const args = () => checkedArgs(tool.inputSchema, g);
    // A harvest never deletes, by the Documents tool either: its remove is a save's removal, which is left out (HV34).
    if (tool.name === "documents" && g.action === "remove") return harvestSave(h, () => ({ notes: [{ id: String(args().id), remove: true, yes: true }], rulesRead: this.stamp(h.id) }));
    if (tool.name === "save") {
      return this.heard(harvestSave(h, () => ({ ...this.saveRequest(args()), said: g.said }), itemsOf({ notes: Array.isArray(g.notes) ? g.notes : [] })), h.id);
    }
    if (g.action === "add") return this.heard(harvestAdd(h, () => this.addRequest(args()), documentItems(g)), h.id);
    return this.heard(harvestCall(h, (tree, check) => this.documents(tree, args(), check), documentItems(g), g.said), h.id);
  }

  /** Where a read looks: a harvest's working copy when it names one, else the vault. */
  private folderOf(a: Args): string { return a.harvest === undefined ? this.vault : harvestTree({ vault: this.vault, id: a.harvest }); }

  /**
   * The stamp to hand the Save tool: of the rules this session read for this harvest, else for the vault, so a harvest
   * started by another session saves once this one called the Rules tool (RL06).
   */
  private stamp(harvest?: string) { return (harvest !== undefined ? this.read.get(harvest) : undefined) ?? this.read.get("") ?? null; }

  /**
   * A call that writes, told in the receipts file: the vault and its zone are held from before the call to after it,
   * so the commits their histories gained meanwhile are exactly the ones it published into them, what it committed
   * of the writes around core's tools and those made before an error included. A commit of a copy it threw away, such
   * as a failed harvest's, is in neither history and never told. The Hub reads what they changed from Core, so the
   * turn's one line names all of it and its Undo takes all of it (SZ17 X32).
   */
  private published<A>(call: () => A): A {
    const zone = zoneOf(this.vault, settingsOrDefaults(this.vault));
    const repos = [this.vault, ...(zone?.rules ? [zone.root] : [])];
    return holdingBoth(this.vault, zone, () => {
      const from = repos.map((r) => gitRun(r, ["rev-parse", "-q", "--verify", "HEAD"]).stdout.trim());
      try { return call(); } finally {
        // A harvest's merge commit is left out: its own commits, which it joins, are each told.
        const commits = repos.flatMap((r, i) => publishedSince(r, from[i]!));
        if (commits.length) appendReceipt(this.receipts!, `${JSON.stringify({ commits })}\n`);
      }
    });
  }

  /** A refusal because the rules changed carries the new rules, which the model now has (RL06). */
  private heard<A>(answer: A, harvest?: string): A {
    const a = answer as { status?: string; rules?: { stamp: string } };
    if (a.status === "refused" && a.rules) this.read.set(harvest ?? "", a.rules.stamp);
    return answer;
  }

  private saveRequest(a: Args): SaveRequest {
    return { notes: items(a.notes), source: sourceOf(a.source), message: a.message, now: this.now(), rulesRead: this.stamp(a.harvest) };
  }

  private search(a: Args): unknown {
    const folder = this.folderOf(a);
    if (a.open !== undefined) return openNamed(folder, String(a.open));
    needs(a.question, "a question, or open with a note's ID", "search");
    return search(folder, a.question, { hits: a.hits, paragraphs: a.paragraphs, gapCut: a.gapCut, offset: a.next });
  }

  private rules(): unknown {
    const rules = readRules(this.vault);
    const stamp = rulesStamp(rules);
    this.read.set("", stamp);
    return { rules, stamp };
  }

  private harvest(a: Args): unknown {
    if (a.action === "start") {
      const r = start(this.vault, { conversation: a.conversation, from: a.from, model: a.model, now: this.now() });
      if (r.status !== "started") return r;
      if (this.receipts) appendReceipt(this.receipts, `${JSON.stringify({ harvest: { action: "start", id: r.harvest.id, status: r.status } })}\n`);
      this.read.set(r.harvest.id, r.rulesStamp);
      return { status: r.status, harvest: r.harvest.id, text: r.text, point: r.point, model: r.model, around: r.around };
    }
    needs(a.harvest, "the harvest, as start named it", "finish");
    const r = finish({ vault: this.vault, id: a.harvest }, { unsaved: a.unsaved, now: this.now() });
    // The Hub judges a harvest by Core's result, including a successful empty harvest, never the model's words (HV20).
    if (this.receipts) appendReceipt(this.receipts, `${JSON.stringify({ harvest: { action: "finish", id: a.harvest, ...r } })}\n`);
    this.read.delete(a.harvest);
    return r;
  }

  private findDocuments(a: Args): unknown {
    const folder = this.folderOf(a);
    if (a.action === "find") {
      needs(a.question, "a question", "find");
      return find(folder, a.question, { hits: a.hits });
    }
    needs(a.id, "the card's id", "open");
    return openDocument(folder, a.id);
  }

  private addRequest(a: Args): AddRequest & { said?: string } {
    needs(a.parts, "parts", "add");
    return { parts: partsOf(a.parts), updates: a.updates ? items(a.updates) as AddRequest["updates"] : undefined, message: a.message, rulesRead: this.stamp(a.harvest), now: this.now(), said: a.said };
  }

  /** A documents call that writes, into the vault or a harvest's working copy. */
  private documents(folder: string, a: Args, check?: CheckNote): unknown {
    const now = this.now();
    const rulesRead = this.stamp(a.harvest);
    switch (a.action) {
      case "add":
        return add(folder, this.addRequest(a));
      case "sent":
        needs(a.id, "the card's id", "sent");
        needs(a.to, "to", "sent");
        needs(a.chat, "chat", "sent");
        return sent(folder, { id: a.id, to: a.to, chat: a.chat, at: now, rulesRead }, check);
      default:
        needs(a.id, "the card's id", "remove");
        return remove(folder, { id: a.id, yes: a.yes === true, rulesRead, now });
    }
  }

  private maintenance(a: Args): unknown {
    const now = this.now();
    // A run is named to the model by its id, as a harvest is: the tool takes it back as text, and the vault's path stays here.
    const named = (r: object) => ("run" in r && r.run && typeof r.run === "object" ? { ...r, run: (r.run as { id: string }).id } : r);
    if (a.action === "start") return named(startRun(this.vault, { now }));
    needs(a.run, "the run, as start named it", a.action);
    const run = { vault: this.vault, id: a.run };
    if (a.action === "answer") {
      const req: AnswerRequest = { judgements: a.judgements as Judgement[] | undefined, answers: a.answers as Answer[] | undefined, now };
      return named(answerRun(run, req));
    }
    return named(endRun(run, { modelRefused: a.modelRefused, now }));
  }
}

/**
 * Appends a line to the receipts file the Hub named, never through a link: its folder is a real folder, not a link, and
 * the file is opened without following a link, made only when it is not there. A path that is not so is not written
 * (SZ17).
 */
function appendReceipt(file: string, text: string): void {
  if (!lstatSync(dirname(file), { throwIfNoEntry: false })?.isDirectory()) return;
  const { O_WRONLY, O_APPEND, O_CREAT, O_EXCL, O_NOFOLLOW } = constants;
  let fd: number;
  try { fd = openSync(file, O_WRONLY | O_APPEND | O_NOFOLLOW); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return;
    try { fd = openSync(file, O_WRONLY | O_APPEND | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600); } catch { return; }
  }
  try { if (fstatSync(fd).isFile()) writeSync(fd, text); } finally { closeSync(fd); }
}

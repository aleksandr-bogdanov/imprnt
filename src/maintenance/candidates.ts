import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { isNamed, sameTitle, type Finding, type WikiNoteRead } from "../check/findings.ts";
import { git, gitRun, history } from "../git/git.ts";
import { linksIn, valuesOf, wordCount } from "../notes/note.ts";
import { RULES_FILE } from "../rules/change.ts";
import { readRules, splitRules } from "../rules/rules.ts";
import { readShapes } from "../rules/shapes.ts";
import { ownName } from "../save/names.ts";
import { REASONS } from "../save/reasons.ts";
import { shapeReasons, typeOf } from "../save/shape.ts";
import { searchEach } from "../search/search.ts";
import { ARCHIVE, BUNDLES, isAreaName, readSettings, SETTINGS_FILE, settingsWith, TYPE_FOLDERS } from "../settings/settings.ts";
import { walk } from "../vault/records.ts";
import type { Base } from "./change.ts";
import { bodyOf, recordAt, titleOf } from "./fixes.ts";
import { firstPlain } from "./links.ts";
import type { Candidate, Change, Listed } from "./types.ts";
import { MAINTENANCE_WORDS as W } from "./words.ts";

// Code finds what it can name and lists what it can only suspect, with no model: the questions for the model, each with
// only the notes it is about, and what is left for the person (VU03 VU04).

/** The trailer of the commit that joins a run's branch: the notes changed after it are the notes to read (VU44). */
export const RUN_TRAILER = "Maintenance-Run";

/** A trailer of the same commit, one per note the run handed out to read and that was not judged: it is read next time (VU49). */
export const UNREAD_TRAILER = "Maintenance-Unread";

const ENTITY = new Set(["person", "org", "thing"]);
const byPair = (a: string, b: string) => [a, b].sort().join("|");

/** The findings a run turns into questions or fixes itself; every other finding is listed for the person (VU01). */
const HANDLED = new Set<Finding["kind"]>(["duplicate", "untagged", "unlinked", "unparsed", "shape", "alike-tags", "unknown-top", "not-a-note", "points-to-raw", "rules-over", "unused-record"]);

interface Found { candidates: Candidate[]; listed: Listed[]; proposals: Change[] }

/**
 * Everything a run asks, lists or proposes by code, read from the run's copy as Vault Check read it. `inVault` is the
 * vault's own findings when the run started: an item there that git does not keep never reached the copy, and is
 * listed for the person (VU03 VU40).
 */
export function findAll(tree: string, seen: Base, inVault: Finding[], now: Date): Found {
  const settings = readSettings(tree);
  const inShared = (id: string) => settings.sharedFolders.some((f) => `wiki/${id}`.startsWith(`${f}/`));
  // The notes of a shared folder are the hub's shared zone's to tidy (VU31): no question is about one.
  const notes = seen.notes.filter((n) => !inShared(n.id)) as WikiNoteRead[];
  const all = seen.notes;
  const byId = new Map(notes.map((n) => [n.id, n]));
  const out: Found = { candidates: [], listed: [], proposals: [] };
  const cardPairs = new Set<string>();
  const ask = (c: Candidate) => {
    if (out.candidates.some((x) => x.id === c.id) || cardPairs.has(c.id)) return;
    // Two cards are two documents: each keeps its own, so they are never merged, only listed for the person (DC02).
    const [a, b] = c.notes.map((n) => byId.get(n.id)!);
    if (!c.id.startsWith("pair:") || typeOf(a!) !== "document" || typeOf(b!) !== "document") return void out.candidates.push(c);
    cardPairs.add(c.id);
    out.listed.push({ what: W.twoCards(titleOf(a!), titleOf(b!)), about: [a!.id, b!.id] });
  };
  const show = (n: WikiNoteRead) => ({ id: n.id, text: n.text });

  // Stray folders (VU11).
  for (const folder of strayFolders(tree, settings.areaFolders, settings.sharedFolders, new Set(notes.map((n) => n.id)))) {
    const inside = notes.filter((n) => n.path.startsWith(`${folder}/`));
    if (!inside.length) continue;
    ask({ id: `folder:${folder}`, kind: "stray-folder", question: W.askFolder(folder), notes: inside.map(show), about: [folder] });
    // Keep this folder is the person's own answer, a change of the area list with its own was and now (VU11 VU24).
    const name = folder.slice("wiki/".length);
    if (isAreaName(name)) {
      out.proposals.push({ key: `keep:${folder}`, what: W.keptFolder(folder), small: false, writes: [{ path: SETTINGS_FILE, text: settingsWith(tree, { areaFolders: [...settings.areaFolders, name] }) }], rests: [folder], reads: [], loss: {}, letGo: [SETTINGS_FILE] });
    }
  }

  // Notes with the same title, notes that only share another name, and pairs that rank each other highest (VU12 VU39).
  for (const f of seen.findings.filter((f) => f.kind === "duplicate" && f.about.every((id) => byId.has(id)))) {
    const [a, b] = [...f.about].sort().map((id) => byId.get(id)!);
    ask({ id: `pair:${byPair(a!.id, b!.id)}`, kind: "same-title", question: W.askPair(titleOf(a!), titleOf(b!)), notes: [show(a!), show(b!)] });
  }
  for (const s of seen.sharedNames.map((x) => ({ ...x, notes: x.notes.filter((id) => byId.has(id)) }))) {
    for (let i = 0; i < s.notes.length; i++) for (let j = i + 1; j < s.notes.length; j++) {
      const [a, b] = [byId.get(s.notes[i]!)!, byId.get(s.notes[j]!)!];
      ask({ id: `pair:${byPair(a.id, b.id)}`, kind: "shared-name", question: W.askPair(titleOf(a), titleOf(b)), notes: [show(a), show(b)], about: [s.name] });
    }
  }
  // Notes of every type, but document cards: each card keeps its own document, so two are never merged (DC02).
  for (const [a, b] of rankedPairs(tree, notes.filter((n) => typeOf(n) && typeOf(n) !== "document"), settings.longestQuestion)) {
    const [na, nb] = [byId.get(a)!, byId.get(b)!];
    ask({ id: `pair:${byPair(a, b)}`, kind: "ranked-pair", question: W.askRanked(titleOf(na), titleOf(nb)), notes: [show(na), show(nb)] });
  }

  // Notes that break the rules (VU13): the Save tool's checks of their shape, and Vault Check's findings on them.
  const shapes = readShapes(splitRules(readRules(tree)).own).shapes;
  const found = new Map<string, string[]>();
  const note = (id: string, words: string) => found.set(id, [...(found.get(id) ?? []), words]);
  for (const n of notes) {
    for (const r of shapeReasons(settings, shapes, n.id, n.text, "")) {
      // A missing title is the note's own text, which no repair writes: it is listed for the person.
      if (r.code === "NO_TAGS_OR_TITLE" && !n.title?.trim() && r.words === REASONS.noTagsOrTitle("title")) out.listed.push({ what: W.noTitle(n.id), about: [n.id] });
      else note(n.id, r.words.replace(/\.$/, ""));
    }
    // A status field that holds dated history: more than one date (VU13 X17).
    if ((valuesOf(n.fields.status).join(" ").match(/\d{4}-\d{2}-\d{2}/g)?.length ?? 0) > 1) note(n.id, W.statusHistory());
  }
  for (const f of seen.findings) if (["unlinked", "shape", "unparsed"].includes(f.kind)) note(f.about[0]!, f.words.replace(/\.$/, ""));
  for (const [id, reasons] of found) {
    const n = byId.get(id);
    if (!n) continue;
    const uniq = [...new Set(reasons)];
    ask({ id: `note:${id}`, kind: "rule-break", question: W.askRules(titleOf(n), uniq), notes: [show(n)], about: uniq });
  }

  // Plain names of a person, company or thing in another note, the earliest mention of any of its names (VU14).
  const linksOf = new Map(notes.map((n) => [n.id, new Set(linksIn(n.text))]));
  for (const t of all.filter((n) => ENTITY.has(typeOf(n) ?? ""))) {
    const names = [...new Set([t.title ?? "", ...valuesOf(t.fields.aliases)].map((x) => ownName(x).trim()).filter(Boolean))];
    for (const n of notes) {
      if (n.id === t.id || linksOf.get(n.id)!.has(t.id) || linksOf.get(n.id)!.has(basename(t.id))) continue;
      const first = firstPlain(bodyOf(n), names);
      if (!first) continue;
      ask({ id: `name:${n.id}|${t.id}`, kind: "plain-name", question: W.askName(titleOf(n), first.name, titleOf(t)), notes: [show(n), show(t)], about: [first.name, first.line] });
    }
  }

  // Items Vault Check found in the vault that the run's copy lacks: git does not keep them (VU40 VU03).
  for (const f of inVault) {
    if ((f.kind === "unknown-top" || f.kind === "not-a-note") && !existsSync(join(tree, f.about[0]!))) out.listed.push({ what: W.notKept(f.words), about: f.about });
  }
  // A raw record any note links, not only by `source`, has a note (VU48).
  const linked = new Set(all.flatMap((n) => linksIn(n.text)).map((t) => recordAt(tree, t)).filter(Boolean));
  for (const f of seen.findings) {
    if (f.kind === "alike-tags") ask({ id: `tags:${f.about.join("|")}`, kind: "alike-tags", question: W.askTags(f.about[0]!, f.about[1]!), notes: [], about: f.about });
    // An unknown folder is asked about file by file (VU40).
    if (f.kind === "unknown-top" || f.kind === "not-a-note") {
      const at = join(tree, f.about[0]!);
      for (const item of existsSync(at) && statSync(at).isDirectory() ? walk(tree, f.about[0]!) : existsSync(at) ? [f.about[0]!] : []) {
        ask({ id: `item:${item}`, kind: "unknown-item", question: W.askItem(item), notes: [], texts: [itemText(tree, item)], about: [item] });
      }
    }
    if (f.kind === "points-to-raw") {
      const [id, target] = [f.about[0]!, f.about[1]!];
      const record = recordAt(tree, target);
      if (!byId.has(id) || !record) continue;
      ask({ id: `raw:${id}|${target}`, kind: "points-to-raw", question: W.askRaw(titleOf(byId.get(id)!), basename(record)), notes: [show(byId.get(id)!)], texts: [recordText(tree, record)], about: [target] });
    }
    if (f.kind === "rules-over") ask({ id: "rules", kind: "rules-over", question: W.askShorter(wordCount(readRules(tree)), settings.rulesLimit), notes: [], texts: [{ path: RULES_FILE, text: readRules(tree) }] });
    // A raw record no note names is listed, and its removal waits for the person's yes (VU48 IG35).
    if (f.kind === "unused-record" && !isNamed(linked as Set<string>, f.about[0]!)) {
      const record = f.about[0]!;
      out.listed.push({ what: W.unusedRecord(basename(record)), about: [record] });
      out.proposals.push({ key: `unrecord:${record}`, what: W.removeRecord(basename(record)), small: false, writes: [{ path: record, remove: true }], rests: [record], reads: [], loss: {}, letGo: [record] });
    }
    if (!HANDLED.has(f.kind)) out.listed.push({ what: f.words, about: f.about });
  }

  // Oversized notes, and the notes to read for mixed subjects and stubs: those changed since the last run (VU43 VU44 VU46).
  const big = new Set<string>();
  for (const n of notes) {
    const words = wordCount(n.body);
    if (words <= settings.oversizedNoteWords) continue;
    big.add(n.id);
    ask({ id: `big:${n.id}`, kind: "oversized", question: W.askBig(titleOf(n), words), notes: [show(n)] });
  }
  const changed = changedSinceLastRun(tree);
  for (const n of notes) if (!big.has(n.id) && (changed === null || changed.has(n.path))) ask({ id: `read:${n.id}`, kind: "read", question: W.askRead(titleOf(n)), notes: [show(n)] });

  // Projects marked active whose note has not changed for the set time (VU47).
  for (const n of notes) {
    if (typeOf(n) !== "project" || !/^active$/i.test(valuesOf(n.fields.status)[0]?.trim() ?? "")) continue;
    const last = gitRun(tree, ["log", "-1", "--format=%cI", "--", n.path]).stdout.trim();
    if (last && now.getTime() - Date.parse(last) > settings.quietProjectDays * 86_400_000) out.listed.push({ what: W.quiet(titleOf(n), last.slice(0, 10)), about: [n.id] });
  }
  return out;
}

/**
 * The folders inside `wiki/` the layout does not give: the type folders, the area folders, a project's own folder
 * beside its note, a card's area folder, the bundles' folder and the archive's year folders, and the shared folders,
 * which are not walked (VU11 IG20 DC28).
 */
function strayFolders(tree: string, areas: string[], shared: string[], ids: Set<string>): string[] {
  const out: string[] = [];
  const given = (rel: string) => {
    const parts = rel.split("/");
    if (parts.length === 1) return (TYPE_FOLDERS as readonly string[]).includes(parts[0]!) || areas.includes(parts[0]!);
    if (parts.length === 2 && parts[0] === "projects") return ids.has(`projects/${parts[1]}`);
    if (parts.length === 2 && parts[0] === "documents") return areas.includes(parts[1]!) || parts[1] === BUNDLES || parts[1] === ARCHIVE;
    // The archive keeps its cards by the year each document was issued (DC28).
    if (parts.length === 3 && parts[0] === "documents" && parts[1] === ARCHIVE) return /^\d{4}$/.test(parts[2]!);
    return false;
  };
  const walkDirs = (rel: string) => {
    for (const name of safeList(join(tree, "wiki", rel))) {
      const sub = rel ? `${rel}/${name}` : name;
      const full = join(tree, "wiki", sub);
      if (!lstatSync(full).isDirectory() || shared.includes(`wiki/${sub}`) || existsSync(join(full, ".git"))) continue;
      if (given(sub)) walkDirs(sub);
      else out.push(`wiki/${sub}`);
    }
  };
  walkDirs("");
  return out;
}

const safeList = (dir: string) => { try { return readdirSync(dir).sort(); } catch { return []; } };

/**
 * The pairs of notes of the same type that rank each other highest in search, each note searched by its title and
 * summary: a person and an organisation are never one note. A pair with the same title is Vault Check's duplicate
 * already (VU39).
 */
function rankedPairs(tree: string, notes: WikiNoteRead[], longest: number): [string, string][] {
  const types = new Map(notes.map((n) => [n.id, typeOf(n)]));
  const top = new Map<string, string>();
  const asked = notes.map((n) => ({ n, q: `${n.title ?? ""} ${valuesOf(n.fields.summary).join(" ")}`.slice(0, longest).trim() })).filter((x) => /[\p{L}\p{N}]/u.test(x.q));
  // One read of the vault for every note's search, ranked as any search ranks, kept to the other notes of its type
  // before the best is taken, so notes of other types ranking higher never hide it.
  const results = searchEach(tree, asked.map(({ n, q }) => ({ q, only: (_: unknown, id: string) => id !== n.id && types.get(id) === typeOf(n) })), { hits: 1 });
  asked.forEach(({ n }, i) => {
    const best = results[i]!.hits[0];
    if (best) top.set(n.id, best.id);
  });
  const out: [string, string][] = [];
  for (const [a, b] of top) {
    if (a < b && top.get(b) === a && sameTitle(notes.find((n) => n.id === a)!.title ?? "") !== sameTitle(notes.find((n) => n.id === b)!.title ?? "")) out.push([a, b]);
  }
  return out;
}

/**
 * A raw record's text, so the model can judge what the note lacks (VU42): a folder lists its records, a binary is named,
 * and a long text is cut where the model's question would outgrow what one answer can carry.
 */
function recordText(tree: string, record: string): { path: string; text: string } {
  if (statSync(join(tree, record)).isDirectory()) return { path: record, text: walk(tree, record).join("\n") };
  const bytes = readFileSync(join(tree, record));
  if (bytes.subarray(0, 8000).includes(0)) return { path: record, text: W.binary(record) };
  const text = bytes.toString("utf8");
  return { path: record, text: text.length > RECORD_TEXT_LIMIT ? `${text.slice(0, RECORD_TEXT_LIMIT)}\n${W.cut(record)}` : text };
}
const RECORD_TEXT_LIMIT = 20_000;

/** An item's text, when it is text, so the model can judge it (VU40). */
function itemText(tree: string, item: string): { path: string; text: string } {
  const bytes = readFileSync(join(tree, item));
  return { path: item, text: bytes.includes(0) || bytes.length > 200_000 ? W.binary(item) : bytes.toString("utf8") };
}

/**
 * The notes changed since the last run that joined, and the notes it handed out to read and left unread, or null when
 * no run joined yet, so every note is read (VU44 VU49).
 */
function changedSinceLastRun(tree: string): Set<string> | null {
  const last = history(tree).find((e) => e.body.split("\n").some((l) => l.startsWith(`${RUN_TRAILER}: `)));
  if (!last) return null;
  const unread = last.body.split("\n").filter((l) => l.startsWith(`${UNREAD_TRAILER}: `)).map((l) => l.slice(UNREAD_TRAILER.length + 2).trim());
  return new Set([...git(tree, ["diff", "--name-only", "--no-renames", last.sha, "HEAD", "--", "wiki"]).split("\n").filter(Boolean), ...unread]);
}

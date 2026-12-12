import { UNREADABLE } from "../vault/readable.ts";
import { spanOf } from "../notes/time.ts";
import { wikiLink } from "../notes/links.ts";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { edgeBreaks, findingKey, isNamed, linksTo, recordsNamedBy, sameTitle, see, type WikiNoteRead } from "../check/findings.ts";
import { fingerprintOf, linksIn, parseNote, valuesOf, withFields, type Field } from "../notes/note.ts";
import { slug } from "../notes/slug.ts";
import { readRules, rulesStamp, splitRules } from "../rules/rules.ts";
import { readShapes } from "../rules/shapes.ts";
import { readSettings, settingsOrDefaults, type Settings } from "../settings/settings.ts";
import { openVault } from "../vault/locate.ts";
import { planSource } from "../vault/records.ts";
import type { FileWrite } from "../vault/write.ts";
import { commitAround, NOT_A_BREAK, type Around } from "./around.ts";
import { applyFacts, dropped, factProblem, heldIn, markTold, typedStamps, type Fact, type FactOutcome } from "./facts.ts";
import { matchesOf, nameForms, type Named } from "./match.ts";
import { nameKey, ownName } from "./names.ts";
import { reasonOf, REASONS, type Reason } from "./reasons.ts";
import { shapeReasons, typeOf } from "./shape.ts";
import { CARD_FIELDS, TYPES } from "./types.ts";
import { cardOfBytes, cardReasons } from "../documents/cards.ts";
import { appended } from "../notes/note.ts";
import { isShared, isZoneRecord, toldAt, ZONE_FILES, ZONE_RAW, zoneOf, type Zone } from "../zone/zone.ts";
import { ownNoteOf } from "../check/findings.ts";
import { holdingBoth, writePair } from "../zone/write.ts";
import { unlink } from "../maintenance/links.ts";

/** A new note: the whole note, its frontmatter and body, and for a `note` its area (IG02 IG20). */
export interface NewNote {
  text: string;
  /** The area folder a `note` goes in, when it names no project (IG20). */
  area?: string;
  /** The notes the model says are a different one than this, though a name matched (IG12 IG47). */
  different?: string[];
  /**
   * Where a new note goes when the vault has the shared zone: the household's shared notes or the writer's own. Code
   * settles it for a new person, company or thing a shared note links; the model decides every other by the zone's
   * rules, which a save without it is refused with (SZ08 SZ26).
   */
  where?: "shared" | "own";
  /** A shared note: the writer's own notes it names in plain words, each of which gets the link to it (SZ13). */
  names?: string[];
  /** The lines of the text that are facts the writer tells about another member: each gets who said it and when (SZ37). */
  told?: string[];
}

/**
 * The change to a note that exists, by its ID: its whole new text, with the fingerprint of the text it was read from,
 * or its changed facts, which apply to the note as the vault holds it (IG02 IG13 IG45 X17).
 */
export interface NoteUpdate {
  id: string;
  text?: string;
  /** The fingerprint Open gave for the note this text was made from. */
  read?: string;
  facts?: Fact[];
  /** The numbers, IDs and table rows the person asked to remove, each as often as it is to go (IG14 X11). */
  removes?: string[];
  /** As a new note's: the own notes a shared note names in plain words, and the lines told about another member (SZ13 SZ37). */
  names?: string[];
  told?: string[];
}

/** A note the person asked to remove. It is removed only with their yes on its preview (X11 X10). */
export interface NoteRemoval { id: string; remove: true; yes?: boolean }

export type SaveItem = NewNote | NoteUpdate | NoteRemoval;

/** What the notes were made from: text kept in `raw/`, a binary kept in `files/`, or a voice note's audio with its transcript (IG41 IG38). */
export interface SaveSource {
  /** What it is, in a few words, such as "voice note" or "forwarded letter". */
  what: string;
  text?: string;
  /** The raw records' folder for the text's kind, such as "transcripts"; "texts" when not given (IG34). */
  folder?: string;
  file?: Uint8Array;
  /** The binary's extension, such as ".ogg". */
  ext?: string;
  /** The model's answer that the file is a document by IG29's rule, which the Save tool never takes (IG29). */
  document?: boolean;
}

export interface SaveRequest {
  notes: SaveItem[];
  source?: SaveSource;
  /** What was saved, in the model's words: the commit message, which is the vault's log (IG40). */
  message?: string;
  /** The stamp of the Vault Rules this session read, or none when it read none (RL06). */
  rulesRead?: string | null;
  /** The moment of the save, for the names of kept sources; the clock when not given. */
  now?: Date;
}

export interface SavedNote {
  id: string;
  path: string;
  change: "new" | "changed" | "removed" | "unchanged";
  /** The ID a card had before this save moved it (DC27 DC12 HV19). */
  from?: string;
  /** A note the save changed though no item asked for it: a link to a removed shared note it turned into words (SZ38). */
  repair?: true;
}

export type SaveAnswer =
  | {
    status: "saved";
    /** The commit Undo reverts, or null when nothing changed (IG39 IG06); the zone's when only the zone changed. */
    commit: string | null;
    /** The zone's commit of this save, which the vault's commit's Undo reverts with it (SZ17); null when it wrote no shared note. */
    zoneCommit?: string | null;
    notes: SavedNote[];
    /** Where the source is kept, which every note made from it names (IG28 IG31). */
    kept: string[];
    /** The changed facts applied, each current or kept as replaced because it was said earlier (IG45). */
    facts: FactOutcome[];
    /** The changed facts whose order cannot be told: nothing changed for them; ask the person which is current (IG45). */
    unclear: FactOutcome[];
    around: Around;
  }
  /** Only changed facts whose order cannot be told: nothing was applied or written; ask the person which is current (IG45). */
  | { status: "unclear"; unclear: FactOutcome[]; around: Around }
  | { status: "refused"; reasons: Reason[]; around: Around; rules?: { text: string; stamp: string }; zoneRules?: string }
  | { status: "ask"; remove: { id: string; title: string; summary: string }[]; around: Around };

export type Say = (code: Reason["code"], rule: string, note: string, words: string) => void;

export interface Planned {
  id: string;
  path: string;
  /** What the vault holds there now, or null. */
  before: string | null;
  /** What the save writes there, or null to remove it. */
  after: string | null;
  item: SaveItem | null;
  /** The ID of the card this plan moves here, whose old path the save removes (DC27 DC12). */
  from?: string;
}

const isUpdate = (i: SaveItem | null): i is NoteUpdate => !!i && "id" in i && !("remove" in i);
const isRemoval = (i: SaveItem | null): i is NoteRemoval => !!i && "id" in i && "remove" in i && (i as NoteRemoval).remove === true;
const isNew = (i: SaveItem | null): i is NewNote => !!i && !("id" in i);

/** A harvest checks the fully planned note before any bytes are written (HV40). */
export interface CheckNote {
  (plan: Planned, facts: FactOutcome[]): Reason | undefined;
  /** Every omitted item, including companions whose planning failed (HV19 HV33 HV40). */
  omitted?: (item: SaveItem, reason: Reason) => void;
}

/**
 * The Save tool: the only way a note gets into the vault, in one call that a search finds next (IG02). It commits what
 * was written around it first (X39 IG43), checks every note before it writes any, and writes all of them, their source
 * included, as one commit, or nothing (IG03 IG39). A refusal carries every reason, each naming its rule (RL27).
 */
export function save(folder: string, req: SaveRequest, check?: CheckNote): SaveAnswer {
  const vault = openVault(folder);
  // The zone is held with the vault from the first read to the last write, so no sync changes it in between (SZ17 SY18).
  return holdingBoth(vault, zoneOf(vault, settingsOrDefaults(vault)), () => {
    const now = req.now ?? new Date();
    return saveIn(vault, { ...req, now }, commitAround(vault, now), undefined, [], check);
  });
}

/**
 * What Documents hands the Save tool for its cards, so a card passes the same checks and the same one write as a note
 * (IG29 DC02). Its presence says Documents is the caller, the only one that may write or remove a card (IG29 DC12).
 */
export interface Cards {
  /** For a card in this save: its folder when it is new, the fields code sets on it, and its original's write (IG49 DC26). */
  of: Map<SaveItem, CardWrite>;
  /** A card and the replacement it records are omitted together (HV40 DC12). */
  groups?: SaveItem[][];
}

export interface CardWrite {
  /**
   * A new card's folder inside `wiki/`: its area's in `documents/` for an evergreen document, the archive's year,
   * or `documents/bundles` (IG49 DC11 DC28).
   */
  dir?: string;
  /** A new card's file name, when it takes the name of the card it replaces rather than its title's (DC12). */
  name?: string;
  /** For a card kept already: its new ID, when the card moves, its old path removed in the same write (DC27 DC12). */
  to?: string;
  /** The fields code sets, never the model, such as `file` (DC02 DC20 DC13 DC12). */
  fields: Record<string, Field>;
  /**
   * The original's writes in the save's one write: written once into `files/`, beside an evergreen card, or moved or
   * removed with its card; none when it is kept already (DC26 DC07 DC22).
   */
  writes?: FileWrite[];
}

/**
 * The Save tool's checks and its one write, inside the vault's lock and after the commit of what was written around it.
 * `also` goes into the same write, such as the removal of the unknown item a note is made from, so one Undo brings it
 * back (VU40 VU29).
 */
export function saveIn(vault: string, req: SaveRequest & { now: Date }, around: Around, cards?: Cards, also: FileWrite[] = [], check?: CheckNote): SaveAnswer {
  const now = req.now;
  const refused = (reasons: Reason[], rules?: { text: string; stamp: string }): SaveAnswer => ({
    status: "refused", reasons, around, ...(rules ? { rules } : {}),
    // The zone's rule text comes with a refusal that asks the model where a note goes, as the file holds it (SZ08 RL22).
    ...(reasons.some((r) => r.code === "NO_WHERE") && zone?.rules ? { zoneRules: zone.rules } : {}),
  });
  let zone: Zone | null = null;

  // The rules are read after the outside commit, so a change made to them around core counts as a change (RL06).
  const rules = readRules(vault);
  const stamp = rulesStamp(rules);
  if (!req.rulesRead) return refused([{ code: "RULES_FIRST", rule: "RL06", note: "", words: REASONS.rulesFirst() }]);
  if (req.rulesRead !== stamp) return refused([{ code: "RULES_CHANGED", rule: "RL06", note: "", words: REASONS.rulesChanged() }], { text: rules, stamp });

  const settings = readSettings(vault);
  zone = zoneOf(vault, settings);
  const shapes = readShapes(splitRules(rules).own).shapes;
  // Vault Check's reading of the vault before the save: its notes, and its findings to tell a new problem by (IG05).
  const base = see(vault, now);
  const notes = new Map(base.notes.map((n) => [n.id, n]));
  const reasons: Reason[] = [];
  const say: Say = (code, rule, note, words) => reasons.push({ code, rule, note, words });

  const source = req.source;
  if (source && !sourceFits(source, settings)) say("BAD_SOURCE", "IG04", "", REASONS.badSource(settings.largestSource));
  // A file the model judged a document is never kept in the raw records: it goes to Documents (IG29).
  if (source?.document) say("DOCUMENT", "IG29", "", REASONS.document());
  // The same bytes as a document's original are that document, under any name: the note links its card (IG29 DC10).
  const holder = source?.file?.length ? cardOfBytes(vault, base.notes, source.file) : null;
  if (holder) say("DOCUMENT", "IG29", "", REASONS.document(holder));

  const plans: Planned[] = [];
  const facts: FactOutcome[] = [];
  // The stamped lines of every note as the save found them, read once and only when a line's stamp is not its own note's.
  const heldInVault = heldIn(() => [...notes.values()].map((n) => n.text));
  // The cards this save moves away: a new card may take the path one leaves, and none covers a name there (DC12 DC27).
  const vacated = new Set(req.notes.filter(isUpdate).filter((i) => cards?.of.get(i)?.to).map((i) => i.id));
  const news: [number, NewNote][] = [];
  for (const item of req.notes) {
    if (isNew(item)) { news.push([req.notes.indexOf(item), item]); continue; }
    const n = notes.get(item.id);
    if (!n) { say("NOT_FOUND", "IG02", item.id, REASONS.notFound(item.id)); continue; }
    // A document is deleted only with the Documents tool, on the person's yes, so a harvest never deletes one (DC12).
    if (isRemoval(item) && !cards && typeOf(n) === "document") { say("DOCUMENT", "DC12", item.id, REASONS.documentRemoval()); continue; }
    if (isRemoval(item)) { plans.push({ id: item.id, path: n.path, before: n.text, after: null, item }); continue; }
    const updated = updatedText(item, n, facts, say, { person: settings.person, at: toldAt(now) }, heldInVault);
    const to = cards?.of.get(item)?.to;
    // A card moves only to a path no other note holds: nothing is overwritten, and the refusal names both (IG07 DC12).
    const taken = to && !vacated.has(to) ? notes.get(to) ?? [...notes.values()].find((o) => o.path.toLowerCase() === `wiki/${to}.md`.toLowerCase()) : undefined;
    if (taken) { say("NAME_TAKEN", "IG07", to!, REASONS.nameTaken(`${taken.title ?? taken.id} (${taken.id})`, n.title ?? item.id)); continue; }
    if (updated !== null) plans.push(to ? { id: to, path: `wiki/${to}.md`, before: n.text, after: updated, item, from: item.id } : { id: item.id, path: n.path, before: n.text, after: updated, item });
  }
  // Where a new note goes is settled from the notes as this save leaves them: a new person, company or thing a shared
  // note links goes to the zone, whatever the model said, and so does one such a note links in turn; the model's
  // where decides only the rest (SZ08).
  const forced = mandatory(zone, notes, plans, news.map(([, item]) => item));
  for (const [i, item] of news) {
    const where = forced.has(item) ? "shared" : whereOf(item, zone);
    if (where === "ask") { say("NO_WHERE", "SZ08", parseNote(item.text).title ?? `note ${i + 1}`, REASONS.noWhere()); continue; }
    const placed = placeNew(item, settings, notes, req.notes, say, `note ${i + 1}`, cards?.of.get(item), where === "shared" ? zone : null);
    const unread = placed && base.findings.find((f) => f.kind === "unreadable" && f.about.some((p) => placed.path.toLowerCase() === p.toLowerCase() || placed.path.startsWith(`${p}/`)));
    if (unread) { say("PROBLEM", "X05", placed!.id, `${unread.about[0]} ${UNREADABLE}.`); continue; }
    // On a disk that ignores case, a note whose ID differs only in case holds this path: writing it would overwrite that note (IG07).
    const other = placed && !notes.has(placed.id) && existsSync(join(vault, placed.path)) ? [...notes.values()].find((n) => n.path.toLowerCase() === placed.path.toLowerCase()) : undefined;
    if (placed && other) { say("NAME_TAKEN", "IG07", placed.id, REASONS.nameTaken(`${other.title ?? other.id} (${other.id})`, parseNote(item.text).title ?? placed.id)); continue; }
    if (placed) plans.push({ ...placed, before: vacated.has(placed.id) ? null : notes.get(placed.id)?.text ?? null, after: item.text, item });
  }
  // The notes in the order they were given.
  const order = (p: Planned) => (p.item ? req.notes.indexOf(p.item) : req.notes.length);
  plans.sort((a, b) => order(a) - order(b));
  if (source && !plans.some((p) => p.after !== null)) say("NO_NOTE", "IG28", "", REASONS.noNote());

  // A shared folder is its own repository, which only the hub's shared zone writes: without the zone's rules, which
  // the Hub puts there, core saves nothing there (IG04 SZ21).
  for (const p of plans) {
    if (!zone?.rules && settings.sharedFolders.some((f) => p.path.startsWith(`${f}/`))) say("SHARED_FOLDER", "IG04", p.id, REASONS.sharedFolder());
  }
  // Who said each told fact and when, next to it (SZ37), checked on the text the model gave, before the links to a
  // removed shared note become words below: that rewrite is Core's, never a mark the model typed.
  for (const p of plans) {
    if (p.after === null || !p.item || "remove" in p.item) continue;
    const item = p.item as NewNote | NoteUpdate;
    // A note's text the model gave whole, shared or own, carries no stamp no note held on that line: the vault writes
    // that mark, so an own note never takes a typed one into the zone by a later move.
    const whole = item.text !== undefined;
    if (item.told?.length || whole) {
      if (item.told?.length && !settings.person) say("BAD_TOLD", "SZ37", p.id, REASONS.noPerson());
      else {
        const out = markTold(p.after, item.told ?? [], `${toldAt(now)}`, settings.person ?? "", p.before ?? "", whole, heldInVault);
        if (typeof out === "string") p.after = out;
        else {
          for (const l of out.missing) say("BAD_TOLD", "SZ37", p.id, REASONS.toldMissing(l));
          for (const l of out.stamped) say("BAD_STAMP", "SZ37", p.id, REASONS.stampTyped(l));
        }
      }
    }
  }
  // Removing a shared note is never refused for the links to it: in this vault and the zone they become its words, in
  // the same save. Other people's own notes are in their vaults, which a save never opens (SZ38 X36).
  const worded = new Set<string>();
  for (const p of [...plans]) {
    if (p.after !== null || p.before === null || !isShared(zone, p.id)) continue;
    const title = notes.get(p.id)?.title ?? basename(p.id);
    // A link names it by its ID or by a bare name only it carries (VC11).
    const isIt = linksTo(notes.keys(), p.id);
    for (const o of notes.values()) {
      const q = plans.find((x) => x.id === o.id);
      if (o.id === p.id || (q && q.after === null)) continue;
      const cur = q?.after ?? o.text;
      const next = unlink(cur, isIt, title);
      if (next === cur) continue;
      worded.add(o.id);
      if (q) q.after = next;
      else plans.push({ id: o.id, path: o.path, before: o.text, after: next, item: null });
    }
  }
  // The link a shared note gives each own note it names (SZ13).
  for (const p of [...plans]) {
    if (p.after === null || !p.item || "remove" in p.item) continue;
    const item = p.item as NewNote | NoteUpdate;
    if (!item.names?.length) continue;
    if (!isShared(zone, p.id)) { say("BAD_NAMES", "SZ13", p.id, REASONS.namesNotShared()); continue; }
    for (const id of item.names) {
      const n = notes.get(id);
      const planned = plans.find((q) => q.id === id && q.after !== null);
      if ((!n && !planned) || isShared(zone, id)) { say("BAD_NAMES", "SZ13", p.id, REASONS.namesNotPrivate(id)); continue; }
      const q = planned ?? plans[plans.push({ id, path: n!.path, before: n!.text, after: n!.text, item: null }) - 1]!;
      if (!linksIn(q.after!).includes(p.id)) q.after = appended(q.after!, `Named in ${wikiLink(p.id)}.\n`);
    }
  }

  // The source is kept once, and every note made from it names it in `source` (IG28 IG31 IG30).
  const writes: FileWrite[] = [];
  const kept: string[] = [];
  if (source && !reasons.length) {
    // A save whose notes are all shared keeps its source in the zone, with them (SZ22).
    const made = plans.filter((p) => p.after !== null && p.item);
    const into = zone?.rules && made.length && made.every((p) => isShared(zone, p.id)) ? zone : null;
    if (source.text !== undefined) kept.push(keep(vault, { bytes: source.text, kind: "text", what: source.what, folder: source.folder ?? "texts" }, now, writes, into));
    if (source.file !== undefined) kept.push(keep(vault, { bytes: source.file, kind: "binary", what: source.what, ext: source.ext }, now, writes, into));
  }
  for (const p of plans) {
    const card = cards?.of.get(p.item!);
    if (card?.writes) writes.push(...card.writes);
  }
  const rewrite = (p: Planned, fields: Record<string, Field>) => {
    const out = withFields(p.after!, fields);
    if (out === null) say("UNPARSED", "IG48", p.id, REASONS.unwritable());
    else p.after = out;
  };
  // The frontmatter is written again only when a record joins its source, so a note sent as it is stays byte for byte (IG06).
  const nameRecords = (p: Planned, records: string[]) => {
    const fields = parseNote(p.after!).fields;
    const named = naming(fields, records);
    if (named !== fields) rewrite(p, named);
  };

  for (const p of plans) {
    if (p.after === null) continue;
    const card = cards?.of.get(p.item!);
    if (card) {
      // A card that does not parse is refused as it is, never read in part and written back whole (IG48).
      const problem = parseNote(p.after).problem;
      if (problem) { say("UNPARSED", "IG48", p.id, REASONS.unparsed(problem)); continue; }
      rewrite(p, { ...parseNote(p.after).fields, ...card.fields });
    }
    if (kept.length) nameRecords(p, kept);
    const before = p.before === null ? null : parseNote(p.before);
    if (isUpdate(p.item) && before) {
      const after = parseNote(p.after);
      // A rename keeps the file name, the permanent ID, and the old name joins the other names (IG15 IG47).
      if (!after.problem && before.title && after.title && before.title !== after.title && !valuesOf(after.fields.aliases).includes(before.title)) {
        rewrite(p, { ...after.fields, aliases: [...valuesOf(after.fields.aliases), before.title] });
      }
      // A record the note was made from stays named, even when the new text leaves its source out (IG31).
      const records = valuesOf(before.fields.source).flatMap(linksIn).filter((l) => l.startsWith("raw/") || l.startsWith("files/") || isZoneRecord(zone, l));
      if (!parseNote(p.after).problem) nameRecords(p, records);
      // A note never turns into a card: a new card comes only from Documents, in its folder (IG29 IG49).
      if (typeOf(before) !== "document" && typeOf(parseNote(p.after)) === "document") say("DOCUMENT", "IG29", p.id, REASONS.document());
      // What code recorded on a card changes only through Documents: a save that leaves a field out keeps it, and one
      // that changes it is refused, so the file is never swapped and no bundle or replacement is lost (DC02 DC12 DC13 DC20).
      const upd = parseNote(p.after);
      if (typeOf(before) === "document" && !card && !upd.problem) {
        const same = (f: string) => JSON.stringify(valuesOf(upd.fields[f])) === JSON.stringify(valuesOf(before.fields[f]));
        if (CARD_FIELDS.some((f) => upd.fields[f] !== undefined && !same(f))) say("CARD_FILE", "DC02", p.id, REASONS.cardFields());
        else if (CARD_FIELDS.some((f) => upd.fields[f] === undefined && before.fields[f] !== undefined)) {
          rewrite(p, { ...upd.fields, ...Object.fromEntries(CARD_FIELDS.filter((f) => before.fields[f] !== undefined).map((f) => [f, before.fields[f]!])) });
        }
      }
      const lost = dropped(before.body, parseNote(p.after).body, p.item.removes);
      if (lost.length) say("DROPS", "IG14", p.id, REASONS.drops(lost));
    }
    // A note only mended for a removal holds the removed note's name where its link was, in a field that takes a link
    // too: that is the removal's plain words, and its shape is not this save's to judge (SZ38).
    if (p.item === null && worded.has(p.id)) continue;
    // An update keeps its path, so only a new note's name can be too long (IG48 IG20).
    reasons.push(...shapeReasons(settings, shapes, p.id, p.after, isUpdate(p.item) ? "" : basename(p.id)));
  }
  // One original per card and one card per original, as the save leaves them, and not already so before (DC02).
  const fieldsBefore = new Map([...notes].map(([id, n]) => [id, n.fields]));
  const fieldsAfter = new Map(fieldsBefore);
  for (const p of plans) if (p.from) fieldsAfter.delete(p.from);
  for (const p of plans) if (p.after === null) fieldsAfter.delete(p.id); else fieldsAfter.set(p.id, parseNote(p.after).fields);
  for (const p of plans) {
    if (p.after === null || p.after === p.before) continue;
    const old = new Set(cardReasons(p.id, fieldsBefore, zone?.id).map((r) => r.words));
    reasons.push(...cardReasons(p.id, fieldsAfter, zone?.id).filter((r) => !old.has(r.words)));
  }
  if (!reasons.length) reasons.push(...namesakes(plans, new Map([...notes].filter(([id]) => !vacated.has(id))), zone));
  if (check) {
    const omitted = new Map<SaveItem, Reason>();
    const out: Reason[] = [];
    for (const p of plans) {
      const reason = check(p, facts.filter((f) => isUpdate(p.item) && p.item.facts?.includes(f.fact)));
      if (reason) { out.push(reason); for (const item of p.item ? [p.item] : req.notes) omitted.set(item, reason); }
    }
    for (const group of cards?.groups ?? []) {
      const reason = group.map((i) => omitted.get(i)).find(Boolean);
      if (reason) group.forEach((i) => omitted.set(i, omitted.get(i) ?? reason));
    }
    if (omitted.size) {
      for (const [item, reason] of omitted) {
        const id = plans.find((p) => p.item === item)?.id ?? ("id" in item ? item.id : parseNote(item.text).title ?? "a new note");
        check.omitted?.(item, { ...reason, note: id });
      }
      const notes = req.notes.filter((i) => !omitted.has(i));
      return notes.length ? saveIn(vault, { ...req, notes }, around, cards, also, check) : refused(out);
    }
  }
  if (reasons.length) return refused(reasons);

  // What Vault Check would find after the save and not before is refused, so a save leaves no new problem (IG05).
  for (const p of plans) if (p.after !== p.before || p.from) writes.push({ path: p.path, bytes: p.after });
  // A moved card leaves its old path, unless a card of this save takes it (DC27 DC12).
  for (const p of plans) if (p.from && !plans.some((q) => q.path === `wiki/${p.from}.md`)) writes.push({ path: `wiki/${p.from}.md`, bytes: null });
  writes.push(...also);
  const old = new Set(base.findings.map(findingKey));
  // A record a note this save removes named is left unnamed by the removal the person asked for: no break (IG05 X08).
  const leftByRemoval = new Set(plans.filter((p) => p.after === null && p.before !== null).flatMap((p) => recordsNamedBy(parseNote(p.before!))));
  const after = see(vault, now, writes);
  const fresh = after.findings.filter((f) => !old.has(findingKey(f)) && !NOT_A_BREAK.has(f.kind) && f.kind !== "shared-links-private" && !(f.kind === "unused-record" && isNamed(leftByRemoval, f.about[0]!))
    // A note left linking nothing because a shared note it linked was removed is no reason to refuse the removal (SZ38).
    && !(f.kind === "unlinked" && worded.has(f.about[0]!)));
  // No shared note links a private note once the save is written: one this save writes, a link there already or to a
  // note that cannot be read included, and any other shared note a link of which this save turns private. The edge rule
  // is read off the notes themselves, never off what Vault Check adds (SZ10).
  fresh.unshift(...edgeBreaks(zone, after, new Set(plans.filter((p) => p.after !== null).map((p) => p.id)), base));
  if (fresh.length) {
    const person = base.notes.filter((n) => /^people\/[^/]+$/.test(n.id) || (!!zone && /^[^/]+\/people\/[^/]+$/.test(n.id) && isShared(zone, n.id))).sort((a, b) => a.id < b.id ? -1 : 1).find((n) => n.title === settings.person)?.id;
    // A shared note is never told to link the vault's own person, a private note (SZ18).
    return refused(fresh.map((f) => reasonOf(f, isShared(zone, f.about[0] ?? "") ? undefined : person)));
  }

  // A removal waits for the person's yes on what it removes, even when they asked in words; the preview comes only
  // for a save that would go through (X11 X10).
  const unconfirmed = plans.filter((p) => isRemoval(p.item) && !p.item.yes);
  if (unconfirmed.length) {
    return {
      status: "ask", around, remove: unconfirmed.map((p) => {
        const n = notes.get(p.id)!;
        return { id: p.id, title: n.title ?? basename(p.id), summary: String(n.fields.summary ?? "") };
      }),
    };
  }

  const changed = plans.filter((p) => p.after !== p.before);
  const unclear = facts.filter((f) => f.is === "unclear");
  if (unclear.length && !changed.length && !writes.length) return { status: "unclear", unclear, around };
  const titles = changed.map((p) => (p.after === null ? notes.get(p.id)!.title : parseNote(p.after).title) ?? basename(p.id));
  const message = req.message?.trim() || `${changed.length && changed.every((p) => p.after === null) ? "Deleted" : "Saved"} ${titles.join(", ")}`;
  const result = writePair(vault, zone, writes, message, settings.person);
  return {
    status: "saved",
    commit: result.commit ?? result.zone,
    ...(result.zone ? { zoneCommit: result.zone } : {}),
    notes: plans.map((p) => ({ id: p.id, path: p.path, change: p.after === p.before && !p.from ? "unchanged" : p.after === null ? "removed" : p.before === null ? "new" : "changed", ...(p.from ? { from: p.from } : {}), ...(worded.has(p.id) && p.item === null ? { repair: true as const } : {}) })),
    kept,
    facts: facts.filter((f) => f.is !== "unclear"),
    unclear,
    around,
  };
}

/** A source holds text or a binary, never empty, and its text is no longer than the largest source (IG04 IG28). */
const sourceFits = (s: SaveSource, settings: Settings) =>
  (s.text !== undefined || s.file !== undefined) &&
  (s.text === undefined || (s.text.trim() !== "" && s.text.length <= settings.largestSource)) &&
  (s.file === undefined || s.file.length > 0);

/**
 * Plans a source's file, kept once by its fingerprint, and adds its write to the save's one write (IG28 IG30). Into the
 * zone it is kept under the same name in the zone's `_raw/`, or `_files/` for a binary, and named by its ID there (SZ22).
 */
function keep(vault: string, source: Parameters<typeof planSource>[1], now: Date, writes: FileWrite[], zone: Zone | null = null): string {
  const k = planSource(vault, source, now);
  if (!zone) {
    if (k.write) writes.push(k.write);
    return k.path;
  }
  const path = k.path.startsWith("raw/") ? `${zone.folder}/${ZONE_RAW}/${k.path.slice("raw/".length)}` : `${zone.folder}/${ZONE_FILES}/${basename(k.path)}`;
  writes.push({ path, bytes: typeof source.bytes === "string" ? source.bytes : Buffer.from(source.bytes) });
  return path.slice("wiki/".length);
}

/**
 * Where a new note goes that code does not settle (SZ08): with no zone's rules there is no zone to write, so its own
 * notes, as it always was (SZ21); else the model's answer, and without one the model has to say, by the zone's rules.
 */
function whereOf(item: NewNote, zone: Zone | null): "shared" | "own" | "ask" {
  if (!zone?.rules) return item.where === "shared" ? "shared" : "own";
  return item.where ?? "ask";
}

/**
 * The new notes that go to the zone whatever the model said (SZ08): each new person, company or thing a shared note
 * links, as this save leaves the shared notes, updates and the model's shared new notes included, and in turn each one
 * such a note links. A link names it by its ID in the zone or by its bare name.
 */
function mandatory(zone: Zone | null, notes: Map<string, WikiNoteRead>, plans: Planned[], news: NewNote[]): Set<NewNote> {
  const out = new Set<NewNote>();
  if (!zone?.rules) return out;
  const planned = new Map(plans.map((p) => [p.id, p.after]));
  const texts = [
    ...[...notes.values()].filter((n) => isShared(zone, n.id) && !planned.has(n.id)).map((n) => n.text),
    ...plans.filter((p) => isShared(zone, p.id) && p.after !== null).map((p) => p.after!),
    ...news.filter((x) => x.where === "shared").map((x) => x.text),
  ];
  const links = new Set(texts.flatMap((t) => linksIn(t)));
  for (let grew = true; grew;) {
    grew = false;
    for (const item of news) {
      if (out.has(item)) continue;
      const note = parseNote(item.text);
      const type = typeOf(note);
      if (!type || !["person", "org", "thing"].includes(type) || !note.title) continue;
      const name = slug(note.title);
      const id = `${zone.id}/${TYPES[type]!.folder}/${name}`;
      // A link to a note that is there already is that note's, not the new one's.
      const taken = (t: string) => notes.has(t) || [...notes.keys()].some((k) => basename(k) === t);
      if (!(links.has(id) && !taken(id)) && !(links.has(name) && !taken(name))) continue;
      out.add(item);
      if (item.where !== "shared") for (const l of linksIn(item.text)) links.add(l);
      grew = true;
    }
  }
  return out;
}

/** The fields with every kept path in `source`, after what it named already (IG31). */
function naming(fields: Record<string, Field>, kept: string[]): Record<string, Field> {
  const has = valuesOf(fields.source);
  const named = new Set(has.flatMap((v) => linksIn(v)));
  const add = kept.filter((p) => !named.has(p)).map((p) => wikiLink(p));
  return add.length ? { ...fields, source: [...has, ...add] } : fields;
}

/**
 * Where a new note goes: code picks the path from its type, and for a `note` from the project note it names or its
 * area. An event's file name starts with its date, given once. A note that cannot be placed is refused with every
 * reason, and never left out of the save (IG20 IG48 IG02 IG03).
 */
export function placeNew(item: NewNote, settings: Settings, notes: Map<string, WikiNoteRead>, all: SaveItem[], say: Say, label: string, card?: CardWrite, zone: Zone | null = null): { id: string; path: string } | null {
  const note = parseNote(item.text);
  const type = typeOf(note);
  const name = slug(note.title ?? "");
  if (note.problem || !type || !name) {
    const rs = shapeReasons(settings, [], name || label, item.text, name);
    for (const r of rs) say(r.code, r.rule, r.note, r.words);
    // A title with no letter or digit gives no file name, so it is no title.
    if (!rs.length) say("NO_TAGS_OR_TITLE", "IG04", label, REASONS.noTagsOrTitle("title"));
    return null;
  }
  // A new card comes only from Documents, which gives its folder, and Documents gives only cards (IG29 IG49 DC02).
  if (type === "document" && !card?.dir) { say("DOCUMENT", "IG29", name, REASONS.document()); return null; }
  if (card?.dir && type !== "document") { say("BAD_TYPE", "DC02", name, REASONS.notACard()); return null; }
  // A shared card keeps Documents' places inside the zone (SZ22).
  if (card?.dir) { const id = `${zone ? `${zone.id}/` : ""}${card.dir}/${card.name ?? name}`; return { id, path: `wiki/${id}.md` }; }
  let file = name;
  if (type === "event") {
    const date = valuesOf(note.fields.date)[0]?.trim() ?? "";
    if (!spanOf(date)) { say("MISSING_FIELDS", "IG48", name, REASONS.badDate()); return null; }
    if (!name.startsWith(date.slice(0, 10))) file = `${date.slice(0, 10)}-${name}`;
  }
  let dir = TYPES[type]!.folder;
  if (dir === null) {
    const project = valuesOf(note.fields.project).flatMap(linksIn)[0];
    if (project) {
      // The project a note names is a project note, in the vault or in this save (IG20).
      const isProject = (t: string | null) => !!t && typeOf(parseNote(t)) === "project";
      // In the zone, the same types go into the zone's own folders, a shared note's project too (IG22).
      const projects = zone ? `${zone.id}/projects/` : "projects/";
      const named = notes.get(project)?.text ?? all.filter(isNew).map((i) => i.text).find((t) => isProject(t) && `${projects}${slug(parseNote(t).title ?? "")}` === project) ?? null;
      if (!isProject(named) || !project.startsWith(projects)) { say("NO_AREA", "IG20", file, REASONS.notAProject(project)); return null; }
      dir = project.slice(zone ? zone.id.length + 1 : 0);
    } else if (item.area && settings.areaFolders.includes(item.area)) dir = item.area;
    else { say("NO_AREA", "IG20", file, REASONS.noArea(settings.areaFolders)); return null; }
  }
  const id = `${zone ? `${zone.id}/` : ""}${dir}/${file}`;
  return { id, path: `wiki/${id}.md` };
}

/**
 * An update's new text. Changed facts apply to the note as the vault holds it, never to a text the model sends with
 * them. A whole text names the fingerprint of the note it was read from, so it never writes over a change it did not
 * read (IG13 IG45 X17).
 */
function updatedText(item: NoteUpdate, n: WikiNoteRead, outcomes: FactOutcome[], say: Say, teller: { person?: string; at: string }, vault: () => Set<string>): string | null {
  const bad = (why: string) => say("BAD_FACT", "IG45", item.id, REASONS.badFact(why));
  if (item.text !== undefined && item.facts?.length) { bad("give either the note's whole new text or its changed facts, not both"); return null; }
  if (item.text !== undefined) {
    if (item.read !== fingerprintOf(n.text)) { say("STALE", "X17", item.id, REASONS.stale()); return null; }
    return item.text;
  }
  if (!item.facts?.length) return n.text;
  // A fact the writer tells about another member is said by the vault's person, now (SZ37).
  if (item.facts.some((f) => f.told) && !teller.person) { say("BAD_TOLD", "SZ37", item.id, REASONS.noPerson()); return null; }
  for (const f of item.facts) if (f.told) { f.said = teller.at; f.by = teller.person!; }
  const problems = item.facts.map(factProblem).filter((p): p is string => p !== null);
  if (problems.length) { problems.forEach(bad); return null; }
  if (n.problem) return n.text;
  const applied = applyFacts(n.id, n.body, item.facts);
  if (applied.missing.length) { for (const m of applied.missing) bad(`the note holds no line ${JSON.stringify(m)} to replace`); return null; }
  // The body as put together, the lines Save wrote aside, reads no stamp the note did not hold, such as one shown in a
  // code block that a new line took out of it (SZ37).
  const typed = typedStamps(applied.body, vault, n.text, applied.wrote);
  if (typed.length) { for (const l of typed) say("BAD_STAMP", "SZ37", item.id, REASONS.stampTyped(l)); return null; }
  outcomes.push(...applied.outcomes);
  if (applied.body === n.body && !Object.keys(applied.fields).length) return n.text;
  const out = withFields(`---\n---\n${applied.body}`, { ...n.fields, ...applied.fields });
  if (out === null) { say("UNPARSED", "IG48", item.id, REASONS.unwritable()); return null; }
  return out;
}

/**
 * Look before you write: a new note that a note already covers, in the vault or earlier in this save, by its title,
 * file name or other names, is refused, naming that note and what matched, unless the model says it is a different one.
 * A different one never carries another note's title, both carry words that tell them apart, and both keep the shared
 * name in their other names. A new note never takes the path of a note with other content (IG09 IG12 IG47 IG07).
 */
function namesakes(plans: Planned[], notes: Map<string, WikiNoteRead>, zone: Zone | null = null): Reason[] {
  const out: Reason[] = [];
  const named = (id: string, text: string): Named => {
    const n = parseNote(text);
    return { id, title: n.title, aliases: valuesOf(n.fields.aliases) };
  };
  const others = nameForms([...notes.values()].map((n) => ({ id: n.id, title: n.title, aliases: valuesOf(n.fields.aliases) })));
  const finalTitle = (id: string) => {
    const p = plans.find((q) => q.id === id && q.after !== null);
    return p ? parseNote(p.after!).title : notes.get(id)?.title ?? null;
  };
  const shared: [string, string][] = [];
  for (const p of plans) {
    if (!isNew(p.item) || p.after === null) continue;
    // Saving a note as the vault already holds it writes nothing (IG06).
    if (p.before === p.after) continue;
    const note = parseNote(p.after);
    const title = note.title!;
    const different = new Set(p.item.different ?? []);
    const mine: string[] = [];
    for (const m of matchesOf({ title, fileName: basename(p.id), aliases: valuesOf(note.fields.aliases) }, others)) {
      // The note under this very path is refused below, whatever its name says.
      if (m.id === p.id) continue;
      // A private note that links the shared note it matches is the writer's own note about it (SZ27 IG44).
      if (ownNoteOf(zone, { id: p.id, body: note.body, fields: note.fields }, { id: m.id })) continue;
      const otherTitle = finalTitle(m.id) ?? basename(m.id);
      if (!different.has(m.id) || sameTitle(otherTitle) === sameTitle(title)) {
        out.push({ code: "COVERED", rule: different.has(m.id) ? "IG47" : "IG12", note: p.id, covering: m.id, words: REASONS.covered(`${otherTitle} (${m.id})`, m.by) });
        continue;
      }
      const sharedName = ownName(m.name);
      if (nameKey(title) === nameKey(sharedName)) out.push({ code: "APART", rule: "IG47", note: p.id, words: REASONS.apart(`${title} (${p.id})`, sharedName) });
      if (nameKey(otherTitle) === nameKey(sharedName)) out.push({ code: "APART", rule: "IG47", note: m.id, words: REASONS.apart(`${otherTitle} (${m.id})`, sharedName) });
      shared.push([m.id, sharedName]);
      if (!mine.includes(sharedName) && nameKey(title) !== nameKey(sharedName)) mine.push(sharedName);
    }
    const aliases = valuesOf(note.fields.aliases);
    const add = mine.filter((a) => !aliases.includes(a));
    if (add.length) {
      const next = withFields(p.after, { ...note.fields, aliases: [...aliases, ...add] });
      if (next === null) out.push({ code: "UNPARSED", rule: "IG48", note: p.id, words: REASONS.unwritable() });
      else p.after = next;
    }
    // The path is taken by a note with other content: nothing is overwritten, and the answer names both (IG07).
    if (p.before !== null && p.before !== p.after) out.push({ code: "NAME_TAKEN", rule: "IG07", note: p.id, covering: p.id, words: REASONS.nameTaken(`${notes.get(p.id)!.title ?? p.id} (${p.id})`, title) });
    // A later new note of this save is compared with this one too.
    others.push(...nameForms([named(p.id, p.after)]));
  }
  const paths = plans.map((p) => p.path);
  for (const [i, p] of plans.entries()) {
    if (paths.indexOf(p.path) !== i) out.push({ code: "NAME_TAKEN", rule: "IG07", note: p.id, words: REASONS.nameTaken(p.id, "another note of this save") });
  }
  if (out.length) return out;
  // The shared name stays in the other names of both, the note that was there too (IG47).
  for (const [id, name] of shared) {
    let p = plans.find((q) => q.id === id && q.after !== null);
    if (!p) {
      const n = notes.get(id)!;
      p = { id, path: n.path, before: n.text, after: n.text, item: null };
      plans.push(p);
    }
    const n = parseNote(p.after!);
    const aliases = valuesOf(n.fields.aliases);
    if (n.problem || aliases.includes(name) || n.title === name) continue;
    const next = withFields(p.after!, { ...n.fields, aliases: [...aliases, name] });
    if (next === null) out.push({ code: "UNPARSED", rule: "IG48", note: id, words: REASONS.unwritable() });
    else p.after = next;
  }
  return out;
}

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { followLinks } from "../maintenance/links.ts";
import { wikiLink } from "../notes/links.ts";
import { fingerprintOf, linksIn, parseNote, valuesOf, withFields, type Field } from "../notes/note.ts";
import { listWiki } from "../notes/wiki.ts";
import { dataOf } from "../save/facts.ts";
import { slug } from "../notes/slug.ts";
import { commitAround, type Around } from "../save/around.ts";
import { REASONS, type Reason } from "../save/reasons.ts";
import { saveIn, type CheckNote, type CardWrite, type NewNote, type NoteUpdate, type SaveAnswer, type SaveItem } from "../save/save.ts";
import { ARCHIVE, BUNDLES, readSettings, settingsOrDefaults } from "../settings/settings.ts";
import { openVault } from "../vault/locate.ts";
import { holdingBoth } from "../zone/write.ts";
import { isShared, ZONE_FILES, zoneOf } from "../zone/zone.ts";
import { planSource, sha256 } from "../vault/records.ts";
import type { FileWrite } from "../vault/write.ts";
import { CARD_FIELDS } from "../save/types.ts";
import { cardOfBytes, evergreenValue, fileOfCard, isDocumentFile, isEvergreenPlace, readCards, type CardRead } from "./cards.ts";

/**
 * One part of what the person gave: a file, or pasted text. Code never judges what a part is: the model answers DC19's
 * rule for it, and whether the person said "keep this" (DC19 DC20).
 */
export interface DocumentPart {
  /** The file as received, byte for byte: a scan is never shrunk or retyped (DC07). */
  file?: Uint8Array;
  /** The file's extension, such as ".pdf". */
  ext?: string;
  /** Text the person pasted, which is never a document (DC19). */
  text?: string;
  /** The model's answer to DC19's rule for this part; unsure counts as a document. */
  document: "yes" | "no" | "unsure";
  /** The person said "keep this", which always makes a file a document (DC19). */
  keep?: boolean;
  /** The card: a whole note of type document, its data copied exactly. Code sets its `file` (DC02). */
  card?: string;
  /** The area an evergreen document's card goes in, one of the vault's area folders (DC11 DC27). */
  area?: string;
  /**
   * The model's call by DC27's rule: true for a current paper someone may ask the person to show. Absent or false is
   * archive for a new document; for one kept already, only an explicit word moves it (DC27).
   */
  evergreen?: boolean;
  /** The model's or the person's word that a received file was put together from other documents for one sending (DC20). */
  bundle?: boolean;
  /** The cards of the documents a bundle was made from, in their order, which makes this part a bundle (DC13 DC20). */
  madeFrom?: string[];
  /** The card of the document this one replaces, which then says it was replaced and stays (DC12). */
  replaces?: string;
  /** The fingerprint Open gave for the card of this same file, kept already, so this card text updates it (DC07 X17). */
  read?: string;
  /** The notes the model says this card is a different one than, though a name matched (IG12 IG47). */
  different?: string[];
  /** With the household's shared notes, where a new card goes, as for any new note: its card and file go there (SZ08 SZ22). */
  where?: "shared" | "own";
}

export interface AddRequest {
  /** The file's parts, one per document, split by the caller; a file of one document is one part (DC08). */
  parts: DocumentPart[];
  /** Updates of other notes in the same commit, such as the words that tell a namesake apart (IG47). */
  updates?: NoteUpdate[];
  /** What was kept, in the model's words: the commit message (IG40). */
  message?: string;
  /** The stamp of the Vault Rules this session read (RL06). */
  rulesRead?: string | null;
  now?: Date;
}

export interface KeptDocument { part: number; card: string; file: string }

export type DocumentsAnswer =
  | {
    status: "saved";
    /** The one commit Undo reverts, or null when nothing was written. */
    commit: string | null;
    /** The zone's commit, which Undo of the commit reverts with it, when a card went to the shared notes (SZ17 SZ22). */
    zoneCommit?: string | null;
    /** New documents, each with its card. */
    kept: KeptDocument[];
    /** Documents kept already whose card this call updated (DC07). */
    updated: KeptDocument[];
    /** Documents kept already, written nothing: open the card and add the part again with its fingerprint to update it (DC07). */
    already: (KeptDocument & { fingerprint: string })[];
    /** Parts that are not documents, each with why; what matters in one goes into a note with the Save tool (DC19). */
    notKept: { part: number; why: string }[];
    /** How many documents a file of several parts was split into, or null for one part (DC08). */
    split: number | null;
    /** Cards and companions actually written or kept by Save (HV19 HV40). */
    notes: Extract<SaveAnswer, { status: "saved" }>["notes"];
    /** Applied and unresolved companion facts, as answered by Save (IG45 HV19 HV37). */
    facts: Extract<SaveAnswer, { status: "saved" }>["facts"];
    unclear: Extract<SaveAnswer, { status: "saved" }>["unclear"];
    around: Around;
  }
  | Exclude<SaveAnswer, { status: "saved" }>;

/** Why a part is not kept, for the model to tell the person (DC19). */
const WORDS = {
  pasted: "Pasted text is never a document. Save what matters in it as a note with the Save tool.",
  notADocument: "Not kept as a document. What matters in it goes into a note with the Save tool. Say \"keep this\" to keep it as a document.",
};

/**
 * Adds documents: each part that is one gets its card and its original, an evergreen one's file next to its card in its
 * area, any other's written once into `files/` with its card in the archive, all in one commit through the Save tool's
 * checks and its one write (DC07 DC08 DC26 DC27 DC28 IG29). A refused call writes nothing.
 */
export function add(folder: string, req: AddRequest, check?: CheckNote): DocumentsAnswer {
  const vault = openVault(folder);
  return holdingBoth(vault, zoneOf(vault, settingsOrDefaults(vault)), () => {
    const now = req.now ?? new Date();
    return addIn(vault, req.parts, req, now, commitAround(vault, now), check);
  });
}

/** The card as the model gave it, without the fields only code sets, which code then sets as it recorded them (DC20 DC13 DC12). */
function ownText(card: string): string {
  const n = parseNote(card);
  if (n.problem) return card;
  return withFields(card, Object.fromEntries(Object.entries(n.fields).filter(([k]) => !CARD_FIELDS.includes(k)))) ?? card;
}

/** The fields code recorded on a card, which stay as they are unless code sets them again (DC02 DC12 DC13 DC20). */
const codeFields = (c: CardRead): Record<string, Field> => Object.fromEntries(CARD_FIELDS.filter((f) => c.fields[f] !== undefined).map((f) => [f, c.fields[f]!]));

/** What a bundle's card records it is, whether the model made it or it was received (DC20). */
const BUNDLE = "yes";

function addIn(vault: string, parts: DocumentPart[], req: { updates?: NoteUpdate[]; message?: string; rulesRead?: string | null }, now: Date, around: Around, check?: CheckNote): DocumentsAnswer {
  const settings = readSettings(vault);
  const zone = zoneOf(vault, settings);
  const cards = readCards(vault);
  const reasons: Reason[] = [];
  const say = (code: Reason["code"], rule: string, note: string, words: string) => reasons.push({ code, rule, note, words });
  const items: SaveItem[] = [...(req.updates ?? [])];
  const of = new Map<SaveItem, CardWrite>();
  const groups: SaveItem[][] = [];
  const moves: Move[] = [];
  const answer = { kept: [] as KeptDocument[], updated: [] as KeptDocument[], already: [] as (KeptDocument & { fingerprint: string })[], notKept: [] as { part: number; why: string }[] };
  const titles: string[] = [];
  const seen = new Set<string>();
  const short = (bytes: Uint8Array) => sha256(bytes).slice(0, settings.fingerprintLength);
  // An evergreen file is named after its card, so it needs an extension of its own, never the card's (DC26).
  const evergreenExt = (ext: string | undefined, label: string) => {
    if (ext && /^\.[a-z0-9]+$/i.test(ext) && ext.toLowerCase() !== ".md") return ext;
    say("BAD_SOURCE", "DC26", label, REASONS.evergreenFile());
    return null;
  };
  // A card's original as the vault holds it, which moves with the card unchanged (DC26 DC12).
  const originalOf = (c: CardRead, label: string): { path: string; bytes: Buffer } | null => {
    const path = fileOfCard(c);
    if (path && existsSync(join(vault, path))) return { path, bytes: readFileSync(join(vault, path)) };
    say("CARD_FILE", "DC26", label, REASONS.cardOriginal(`its file ${path ?? "is not named"} is not there`));
    return null;
  };
  // An evergreen card's file leaves git for files/, unchanged, under the usual fingerprinted name (DC12 DC27 IG34).
  // A shared card stays in the zone as it moves, in the same places, its archive file in the zone's `_files/` (SZ08 SZ22).
  const placeOf = (c: { id: string }) => (zone?.rules && isShared(zone, c.id) ? `${zone.id}/` : "");
  const intoFiles = (c: CardRead, original: { path: string; bytes: Buffer }): { path: string; link: string; write: FileWrite | null } => {
    const k = planSource(vault, { bytes: original.bytes, kind: "binary", what: parseNote(c.text).title ?? basename(c.id), ext: extname(original.path) || undefined }, now);
    if (!placeOf(c)) return { path: k.path, link: k.path, write: k.write ?? null };
    const path = `${zone!.folder}/${ZONE_FILES}/${basename(k.path)}`;
    return { path, link: path.slice("wiki/".length), write: existsSync(join(vault, path)) ? null : { path, bytes: original.bytes } };
  };

  for (const [i, part] of parts.entries()) {
    const start = items.length;
    const label = `part ${i + 1}`;
    // Pasted text is never a document; a file is one when the model says so or is unsure, or the person said keep (DC19).
    if (part.text !== undefined) { answer.notKept.push({ part: i, why: WORDS.pasted }); continue; }
    if (part.document === "no" && !part.keep) { answer.notKept.push({ part: i, why: WORDS.notADocument }); continue; }
    if (!part.file?.length) { say("BAD_SOURCE", "DC07", label, REASONS.noFile()); continue; }
    if (!part.card) { say("NOT_A_CARD", "DC02", label, REASONS.notACard()); continue; }
    // Code records a bundle's parts, each one a card (DC02 DC13).
    const missing = part.madeFrom?.filter((p) => !cards.some((c) => c.id === p)) ?? [];
    if (part.madeFrom && (!part.madeFrom.length || missing.length)) { say("NOT_A_CARD", "DC02", label, REASONS.bundleParts(missing)); continue; }
    const bundle = part.madeFrom ? true : part.bundle;
    const madeFrom = part.madeFrom && { parts: part.madeFrom.map((p) => wikiLink(p)) };
    const title = parseNote(part.card).title ?? "";
    const named = part.madeFrom ? `${title}, made from ${part.madeFrom.length} documents` : title;
    const text = ownText(part.card);
    // Code names an archive original by the month it was added, what it is and a short fingerprint, as received (DC26 DC07).
    const planned = planSource(vault, { bytes: part.file, kind: "binary", what: slug(title) ? title : "document", ext: part.ext }, now);
    if (seen.has(planned.fingerprint)) { say("SAME_FILE", "DC02", label, REASONS.sameFile()); continue; }
    seen.add(planned.fingerprint);
    const old = part.replaces === undefined ? undefined : cards.find((c) => c.id === part.replaces);
    if (part.replaces !== undefined && !old) { say("NOT_A_CARD", "DC12", part.replaces, REASONS.noCard(part.replaces)); continue; }

    // The same file already in Documents, by its fingerprint under any name, is not copied again: its one card is
    // updated, or named (DC07 DC02).
    const ownerId = cardOfBytes(vault, cards, part.file) ?? cards.find((c) => fileOfCard(c) === planned.path)?.id;
    const owner = cards.find((c) => c.id === ownerId);
    const isBundle = bundle ?? (!!owner && owner.fields.bundle !== undefined);
    // Only an explicit word moves a kept document between evergreen and archive; a bundle is never evergreen (DC27).
    const switching = !!owner && part.evergreen !== undefined && !isBundle && part.evergreen !== isEvergreenPlace(owner.id, zone?.id);
    const evergreen = !isBundle && (owner && !switching ? isEvergreenPlace(owner.id, zone?.id) : !!part.evergreen);
    // An evergreen document takes the place of the evergreen card it replaces, new or kept already, so its path never
    // changes (DC12).
    const takes = evergreen && old && isEvergreenPlace(old.id, zone?.id) && old.id !== owner?.id ? old.id : undefined;
    // The file at the place taken keeps its spelling when the new name differs only by case: on a disk that ignores
    // case they are one file, so a second spelling would be removed with the old file (DC12 DC26).
    const spelled = (path: string) => { const was = old && fileOfCard(old); return was?.toLowerCase() === path.toLowerCase() ? was : path; };
    let id: string;
    // The file this part's document has after the call, which a replaced card's file never removes (DC12).
    let file: string;
    if (owner) {
      id = owner.id;
      file = fileOfCard(owner)!;
      const moving = switching || !!takes;
      if (part.read === undefined && !moving) answer.already.push({ part: i, card: id, file, fingerprint: fingerprintOf(owner.text) });
      else {
        // What code recorded stays, but for a bundle word given now: the person can say either way (DC20).
        const fields = codeFields(owner);
        if (bundle === true && !fields.bundle) fields.bundle = BUNDLE;
        if (bundle === false) delete fields.bundle;
        const item: NoteUpdate = part.read === undefined ? { id, text: owner.text, read: fingerprintOf(owner.text) } : { id, text, read: part.read };
        const write: CardWrite = { fields: { ...fields, ...madeFrom } };
        if (moving) {
          // A move of its card and its file, in this one commit, which Undo reverts (DC27 DC26 DC12).
          const original = originalOf(owner, label);
          if (!original) continue;
          if (evergreen) {
            if (!takes && !(part.area && settings.areaFolders.includes(part.area))) { say("NO_AREA", "DC11", label, REASONS.cardArea(settings.areaFolders)); continue; }
            const ext = evergreenExt(extname(original.path), label);
            if (!ext) continue;
            write.to = takes ?? `${placeOf(owner)}documents/${part.area}/${basename(owner.id)}`;
            file = spelled(`wiki/${write.to}${ext}`);
            write.fields.file = evergreenValue(write.to, extname(file), short(original.bytes));
            // An archive copy in files/ stays: files/ is written once, and an Undo of this move opens it again. A file
            // beside the card moves with it (DC26).
            write.writes = [{ path: file, bytes: original.bytes }, ...(isDocumentFile(original.path, zone?.folder) ? [{ path: original.path, bytes: null }] : [])];
          } else {
            const kept = intoFiles(owner, original);
            write.to = `${placeOf(owner)}${archiveDir(parseNote(item.text!).fields, now)}/${basename(owner.id)}`;
            file = kept.path;
            write.fields.file = wikiLink(kept.link);
            // Only a file beside its card leaves; one in files/ is written once and stays (DC26).
            write.writes = [...(kept.write ? [kept.write] : []), ...(isDocumentFile(original.path, zone?.folder) ? [{ path: original.path, bytes: null }] : [])];
          }
        } else if (owner.id.startsWith(`${placeOf(owner)}documents/${ARCHIVE}/`)) {
          // A kept archive card whose issued year is not its folder's moves to that year's folder (DC28).
          const year = issuedYear(parseNote(item.text!).fields);
          const at = `${placeOf(owner)}documents/${ARCHIVE}/${year}`;
          if (year && dirname(owner.id) !== at) write.to = `${at}/${basename(owner.id)}`;
        }
        if (write.to) {
          moves.push({ from: owner.id, to: write.to, taken: false, group: groups.length });
          id = write.to;
        }
        items.push(item);
        of.set(item, write);
        answer.updated.push({ part: i, card: id, file });
        titles.push(named);
      }
    } else {
      // An evergreen card sits in its document's area from the vault's own list, or takes the place of the evergreen
      // card it replaces; any other card goes to the archive by its year, and a bundle's to the bundles (DC11 DC27 DC28 IG49 DC20).
      if (evergreen && !takes && !(part.area && settings.areaFolders.includes(part.area))) { say("NO_AREA", "DC11", label, REASONS.cardArea(settings.areaFolders)); continue; }
      // A card that takes another's place goes where that card is, in the zone or not, whatever was asked (SZ08 DC12).
      const where = takes ? (isShared(zone, takes) ? "shared" : "own") : part.where;
      const placed = takes && where === "shared" ? takes.slice(zone!.id.length + 1) : takes;
      const dir = bundle ? `documents/${BUNDLES}` : placed ? dirname(placed) : evergreen ? `documents/${part.area}` : archiveDir(parseNote(text).fields, now);
      const name = placed ? basename(placed) : undefined;
      // A household document's card and file go into the zone, in the same places, its archive file into `_files/` (SZ22).
      const into = zone?.rules && where === "shared" ? zone : null;
      id = `${into ? `${into.id}/` : ""}${dir}/${name ?? slug(title)}`;
      const shared = into && `${into.folder}/${ZONE_FILES}/${basename(planned.path)}`;
      const fields: Record<string, Field> = { file: wikiLink(shared ? shared.slice("wiki/".length) : planned.path), ...(bundle ? { bundle: BUNDLE } : {}), ...madeFrom };
      let writes = shared ? [{ path: shared, bytes: part.file }] : planned.write ? [planned.write] : [];
      file = shared || planned.path;
      if (evergreen) {
        // An evergreen file sits next to its card under the card's name, in git; its card keeps the fingerprint (DC26).
        const ext = evergreenExt(part.ext, label);
        if (!ext) continue;
        file = spelled(`wiki/${id}${ext}`);
        fields.file = evergreenValue(id, extname(file), planned.fingerprint.slice(0, settings.fingerprintLength));
        writes = [{ path: file, bytes: part.file }];
      }
      const item: NewNote = { text, ...(part.different ? { different: part.different } : {}), ...(where ? { where } : {}) };
      items.push(item);
      of.set(item, { dir, ...(name ? { name } : {}), fields, writes });
      answer.kept.push({ part: i, card: id, file });
      titles.push(named);
    }

    // The document it replaces, new or kept already, keeps its card and its file, and the card says what replaced it.
    // A replaced evergreen document leaves the evergreen place: its card moves to the archive and its file leaves git
    // for files/, unchanged, in this one commit (DC12).
    if (old) {
      const upd: NoteUpdate = { id: old.id, text: old.text, read: fingerprintOf(old.text) };
      const write: CardWrite = { fields: { ...codeFields(old), replaced_by: wikiLink(id) } };
      if (isEvergreenPlace(old.id, zone?.id) && owner?.id !== old.id) {
        const original = originalOf(old, old.id);
        if (!original) continue;
        const kept = intoFiles(old, original);
        write.to = `${placeOf(old)}${archiveDir(old.fields, now)}/${basename(old.id)}`;
        write.fields.file = wikiLink(kept.link);
        write.writes = [...(kept.write ? [kept.write] : []), ...(original.path === file || !isDocumentFile(original.path, zone?.folder) ? [] : [{ path: original.path, bytes: null }])];
        moves.push({ from: old.id, to: write.to, taken: !!takes, group: groups.length });
      }
      items.push(upd);
      of.set(upd, write);
    }
    groups.push(items.slice(start));
  }
  if (reasons.length) return { status: "refused", reasons, around };
  followMoves(vault, moves, items, of, groups, cards);

  const kept = answer.kept.length + answer.updated.length + answer.already.length;
  const done = { ...answer, split: parts.length > 1 ? kept : null, around };
  if (!items.length) return { status: "saved", commit: null, ...done, notes: [], facts: [], unclear: [] };
  const saved = saveIn(vault, { notes: items, message: req.message?.trim() || `Kept ${titles.join(", ")}`, rulesRead: req.rulesRead, now }, around, { of, groups }, [], check);
  if (saved.status !== "saved") return saved;
  const written = (d: KeptDocument) => saved.notes.some((n) => n.id === d.card);
  return { status: "saved", commit: saved.commit, ...(saved.zoneCommit ? { zoneCommit: saved.zoneCommit } : {}), ...done, kept: done.kept.filter(written), updated: done.updated.filter(written), notes: saved.notes, facts: saved.facts, unclear: saved.unclear };
}

/** The year a card's `issued` field names, or undefined (DC28). */
const issuedYear = (fields: Record<string, Field>) => /^(\d{4})/.exec(valuesOf(fields.issued)[0]?.trim() ?? "")?.[1];

/** The archive's folder for a card: the year it was issued, else the year it is added (DC28). */
const archiveDir = (fields: Record<string, Field>, now: Date) => `documents/${ARCHIVE}/${issuedYear(fields) ?? now.getFullYear()}`;

/** A card this call moves: its old ID and its new one, whether a successor takes the old place, and its part's group (DC12 DC27). */
interface Move { from: string; to: string; taken: boolean; group: number }

/** The pointers code records on cards, which follow the card they name wherever it moves (DC12 DC14). */
const POINTERS = ["replaced_by", "parts"];

/**
 * Every note's links and pointers to the cards this call moves, followed once by one map, over the vault's notes with
 * this call's updates as it leaves them (DC27 DC12). A link follows its card unless a successor took the card's old place, which the link then
 * opens; a pointer as the vault holds it follows its card always, and one this call sets names its card already. A
 * rewritten link is no data the note dropped (IG14). A note a move rewrites is omitted with that move's part (HV40).
 */
function followMoves(vault: string, moves: Move[], items: SaveItem[], of: Map<SaveItem, CardWrite>, groups: SaveItem[][], cards: CardRead[]): void {
  if (!moves.length) return;
  const links = new Map(moves.filter((m) => !m.taken).map((m) => [m.from, m.to]));
  const pointers = new Map(moves.map((m) => [m.from, m.to]));
  const point = (v: string) => { const to = pointers.get(linksIn(v)[0] ?? ""); return to ? wikiLink(to) : v; };
  const pending = new Map(items.flatMap((i) => ("id" in i && !("remove" in i) ? [[i.id, i] as const] : [])));
  // A note whose update gives only facts keeps its text.
  const notes = listWiki(vault, readSettings(vault).sharedFolders).notes.flatMap((n) => {
    const disk = readFileSync(join(vault, n.path), "utf8");
    const item = pending.get(n.id);
    return item && item.text === undefined ? [] : [{ id: n.id, text: item?.text ?? disk, disk, item }];
  });
  const followed = new Map(followLinks(notes, (t) => links.get(t) ?? null).map(({ note, text }) => [note, text]));
  for (const n of notes) {
    const card = cards.find((c) => c.id === n.id);
    const write = n.item && of.get(n.item);
    const fields = write?.fields ?? (card ? codeFields(card) : {});
    const moved = Object.fromEntries(POINTERS.filter((f) => card && fields[f] !== undefined && JSON.stringify(fields[f]) === JSON.stringify(card.fields[f]))
      .map((f) => [f, valuesOf(fields[f]).map(point)]).filter(([f, v]) => JSON.stringify(v) !== JSON.stringify(valuesOf(fields[f as string]))));
    const text = followed.get(n) ?? n.text;
    if (text === n.text && !Object.keys(moved).length) continue;
    const was = dataOf(parseNote(n.text).body), now = dataOf(parseNote(text).body);
    const removes = [...was].flatMap(([k, c]) => Array<string>(Math.max(0, c - (now.get(k) ?? 0))).fill(k));
    const item = n.item ?? { id: n.id, read: fingerprintOf(n.disk) };
    Object.assign(item, { text, ...(removes.length ? { removes: [...(item.removes ?? []), ...removes] } : {}) });
    // A card's frontmatter links change only through Documents, so its rewrite carries the fields code sets (DC02).
    if (write) Object.assign(write.fields, moved);
    else if (card || !n.item) of.set(item, { fields: { ...fields, ...moved } });
    if (!n.item) {
      items.push(item);
      const named = new Set(linksIn(n.text));
      for (const m of moves) if (named.has(m.from)) groups[m.group]!.push(item);
    }
  }
}

import { wikiLink } from "../notes/links.ts";
import { existsSync } from "node:fs";
import { CoreError } from "../errors.ts";
import { appended, fingerprintOf, parseNote, valuesOf, withFields } from "../notes/note.ts";
import { commitAround } from "../save/around.ts";
import { REASONS } from "../save/reasons.ts";
import { saveIn, type CheckNote, type CardWrite, type SaveAnswer, type SaveItem } from "../save/save.ts";
import { search, type SearchOptions, type SearchResult } from "../search/search.ts";
import { openNote, type Opened } from "../search/open.ts";
import { vaultPath } from "../vault/layout.ts";
import { openVault } from "../vault/locate.ts";
import { settingsOrDefaults } from "../settings/settings.ts";
import { holdingBoth } from "../zone/write.ts";
import { zoneOf } from "../zone/zone.ts";
import { fileOfCard, isDocumentFile, readCards } from "./cards.ts";

/** Finds documents by their cards, the way a search finds notes: the files themselves are never read (DC09 DC03 RC05). */
export function find(folder: string, question: string, opts: SearchOptions = {}): SearchResult {
  return search(folder, question, opts, (fields) => fields.type === "document");
}

export interface OpenedDocument {
  card: Opened;
  /** The original's vault path, which the card names (IG49). */
  file: string;
  /** Where the original is on this machine, to open or send it. */
  at: string;
  /** False when the original is not on this machine, beside its card or in `files/`; Vault Check reports it (DC16). */
  present: boolean;
}

/** Opens a document: its card whole, and where its original is (DC09). */
export function openDocument(folder: string, id: string): OpenedDocument {
  const vault = openVault(folder);
  const card = openNote(vault, id);
  const file = fileOfCard(parseNote(card.text));
  if (!file) throw new CoreError("NOT_FOUND", `${id} is no document's card. Find the document with the documents tool, and open the card it gives.`);
  const at = vaultPath(vault, file);
  return { card, file, at, present: existsSync(at) };
}

export interface SentRequest {
  /** The card of what was sent. */
  id: string;
  /** To whom it was sent. */
  to: string;
  /** Through which chat. */
  chat: string;
  /** When it was sent; the clock when not given. */
  at?: Date;
  rulesRead?: string | null;
}

/**
 * Records a sending on the card: one line, to whom, when and through which chat, added after what the card holds. It
 * is the proof of what was sent and stays when the chat is gone; each sending adds its own line (DC24 DC14).
 */
export function sent(folder: string, req: SentRequest, check?: CheckNote): SaveAnswer {
  const vault = openVault(folder);
  return holdingBoth(vault, zoneOf(vault, settingsOrDefaults(vault)), () => {
    const now = req.at ?? new Date();
    const around = commitAround(vault, now);
    const card = readCards(vault).find((c) => c.id === req.id);
    if (!card) return { status: "refused", around, reasons: [{ code: "NOT_A_CARD", rule: "DC24", note: req.id, words: REASONS.noCard(req.id) }] };
    // The proof names whom and which chat, on its one line (DC24).
    if ([req.to, req.chat].some((v) => !v.trim() || /[\r\n]/.test(v))) return { status: "refused", around, reasons: [{ code: "BAD_SENDING", rule: "DC24", note: req.id, words: REASONS.badSending() }] };
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const line = `Sent to ${req.to} on ${day} at ${pad(now.getHours())}:${pad(now.getMinutes())}, through ${req.chat}.\n`;
    const text = appended(card.text, line);
    return saveIn(vault, { notes: [{ id: card.id, text, read: fingerprintOf(card.text) }], message: `Sent ${parseNote(card.text).title ?? card.id} to ${req.to}`, rulesRead: req.rulesRead, now }, around, { of: new Map() }, [], check);
  });
}

export interface RemoveRequest {
  id: string;
  /** The person's yes on the preview of what goes (DC12 X11). */
  yes?: boolean;
  rulesRead?: string | null;
  now?: Date;
}

/**
 * Deletes a document only when the person asks for it, with a yes: its card goes in one commit. An evergreen file goes
 * with it in the same commit, so Undo brings both back; an archive original stays in `files/` until the sweep, so Undo
 * is a plain revert that brings back the card naming the same file (DC12 DC22). A card another note links is refused by
 * the Save tool's checks, like any note.
 */
export function remove(folder: string, req: RemoveRequest): SaveAnswer {
  const vault = openVault(folder);
  return holdingBoth(vault, zoneOf(vault, settingsOrDefaults(vault)), () => {
    const now = req.now ?? new Date();
    const around = commitAround(vault, now);
    const cards = readCards(vault);
    const card = cards.find((c) => c.id === req.id);
    if (!card) return { status: "refused", around, reasons: [{ code: "NOT_A_CARD", rule: "DC12", note: req.id, words: REASONS.noCard(req.id) }] };
    const title = parseNote(card.text).title ?? card.id;
    // A card that says this one replaced it, or lists it as a bundle's part, drops that pointer in the same save, so the
    // deletion breaks no link and one Undo brings both back (DC12 DC22).
    const of = new Map<SaveItem, CardWrite>();
    const notes: SaveItem[] = [{ id: card.id, remove: true, yes: req.yes }];
    const file = fileOfCard(card);
    // The file goes with the last card that names it: a copy of a card leaves the file to the one still naming it (DC22 DC12).
    // Names are compared case-folded, since on a case-insensitive disk two spellings are one file.
    const same = (other: string | null) => other !== null && other.toLowerCase() === file!.toLowerCase();
    if (file && isDocumentFile(file, zoneOf(vault, settingsOrDefaults(vault))?.folder) && !cards.some((c) => c.id !== card.id && same(fileOfCard(c)))) of.set(notes[0]!, { fields: {}, writes: [{ path: file, bytes: null }] });
    const target = wikiLink(card.id);
    for (const c of cards) {
      const fields = { ...c.fields };
      for (const f of ["replaced_by", "parts"]) {
        if (!valuesOf(fields[f]).includes(target)) continue;
        const left = valuesOf(fields[f]).filter((v) => v !== target);
        if (left.length) fields[f] = left; else delete fields[f];
      }
      if (JSON.stringify(fields) === JSON.stringify(c.fields)) continue;
      const text = withFields(c.text, fields);
      if (text === null) continue;
      const item: SaveItem = { id: c.id, text, read: fingerprintOf(c.text) };
      notes.push(item);
      of.set(item, { fields: {} });
    }
    return saveIn(vault, { notes, message: `Deleted ${title}`, rulesRead: req.rulesRead, now }, around, { of });
  });
}

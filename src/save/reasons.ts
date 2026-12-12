import type { Finding } from "../check/findings.ts";

// Why a save is refused, from page 101's fixed list (X05), each with a stable code, the rule it serves, so the answer
// names the rule the save broke (RL27), and the note it is about. The model fixes the save in the same turn.

export type ReasonCode =
  | "UNPARSED" | "BAD_TYPE" | "UNKNOWN_FIELD" | "BAD_SUMMARY" | "NO_TAGS_OR_TITLE" | "MISSING_FIELDS" | "NOT_A_LINK"
  | "BROKEN_LINK" | "UNLINKED" | "COVERED" | "DROPS" | "NAME_TOO_LONG" | "SHAPE" | "SHARED_LINKS_PRIVATE" | "DOCUMENT"
  | "BAD_SOURCE" | "NAME_TAKEN"
  // Reasons the fixed list has no line for, each from the rule named with it.
  | "PROBLEM" | "SHARED_FOLDER" | "STALE" | "RULES_FIRST" | "RULES_CHANGED" | "NO_AREA" | "NOT_FOUND" | "APART" | "BAD_FACT" | "NO_NOTE"
  | "CARD_FILE" | "NOT_A_CARD" | "SAME_FILE" | "BAD_SENDING" | "BAD_SETTINGS"
  // The shared zone's (page 221).
  | "NO_WHERE" | "BAD_NAMES" | "BAD_TOLD" | "BAD_STAMP"
  // A harvest's own: what it leaves out, which never fails it (HV34 HV40).
  | "HARVEST_NO_DELETE" | "HARVEST_UNDONE";

export interface Reason {
  code: ReasonCode;
  /** The rule the save broke. */
  rule: string;
  /** The note it is about: its ID, or the ID it would get; empty for the save as a whole. */
  note: string;
  words: string;
  /** For a new note an existing one already covers: that note's ID, which the model updates instead (IG12). */
  covering?: string;
}

const list = (xs: string[]) => xs.join(", ");

export const REASONS = {
  unparsed: (why: string) => `The frontmatter does not parse: ${why}.`,
  badType: (types: string[]) => `The note has no type, or a type that is not on the list: ${list(types)}.`,
  unknownField: (fields: string[]) => `The note has a field its type does not have: ${list(fields)}.`,
  badSummary: (most: number) => `The note has no summary, or a summary longer than the longest summary, ${most} characters on one line.`,
  noTagsOrTitle: (what: string) => `The note has no tags, or no title: it has no ${what}.`,
  missingFields: (fields: string[]) => `The note lacks the fields its type needs: ${list(fields)}.`,
  notALink: (fields: string[]) => `A field that names a note holds no link: ${list(fields)}. Write it as [[people/a-name]].`,
  brokenLink: (links: string[]) => `A link points to a note that does not exist: ${list(links)}. Save that note in the same save, or link the note's file name.`,
  unlinked: (person?: string) => person
    ? `The note links no other note. Link the note it is about, such as the person it is about, or [[${person}]] for the vault's own person.`
    : "The note links no other note. Link the note it is about, such as a person or its project.",
  covered: (note: string, by: string) => `A note already covers this: ${note}, found by ${by}. Update that note instead, or say it is a different one and give this note a title that tells them apart.`,
  drops: (items: string[]) => `The update drops ${list(items)}, which the person did not ask to remove. Keep them, mark a changed line as replaced, or name what the person asked to remove.`,
  nameTooLong: (name: string, most: number) => `The name is longer than the longest note name, ${most} characters: ${name}. It is never cut: give the note a shorter title.`,
  shape: (words: string) => `The note breaks a note shape the Vault Rules declare: ${words}`,
  sharedLinksPrivate: (words: string) => `A shared note links a private note: ${words}`,
  document: (card?: string) => card
    ? `The file is a document, kept already with its card ${card}. Save this note without the file, with a link to that card.`
    : "The file is a document, which is added with the documents tool. Add it there, then save this note with a link to its card.",
  documentRemoval: () => "This note is a document's card, which is deleted only with the documents tool, on the person's yes.",
  cardFields: () => "The fields code records on a card, file, bundle, parts and replaced_by, change only through the documents tool. Keep them as they are, or leave them out.",
  cardOriginal: (why: string) => `A card names exactly one original, no other card names it, and it sits in the card's place: an evergreen card's beside it under its name, any other card's in files/: ${why}.`,
  badSending: () => "A sending names to whom and through which chat, each as one line of text.",
  notACard: () => "A card is a note of type document. Give the card with type: document.",
  sameFile: () => "Two parts of this call are the same file. Give each document once.",
  noFile: () => "A document part holds no file. Give the file's bytes as received, or pasted text, which is never a document.",
  cardArea: (areas: string[]) => `An evergreen document's card goes in its document's area, one of ${list(areas)}. Any other document's card goes in the archive, and a bundle's with the bundles.`,
  evergreenFile: () => "An evergreen document's file sits next to its card under the card's name, so it needs its own extension, such as .pdf, never .md.",
  noCard: (id: string) => `No card has the ID ${id}. Find the document's card first, and give its ID.`,
  bundleParts: (missing: string[]) => missing.length
    ? `No card has the ID ${list(missing)}. A bundle is made from documents kept already: find their cards and give their IDs in madeFrom.`
    : "A bundle is made from documents kept already: give their cards' IDs in madeFrom, in order.",
  badSource: (most: number) => `The source is empty, or larger than the largest source, ${most} characters.`,
  nameTaken: (note: string, other: string) => `The name is taken by a note with other content: ${note}, by the name of ${other}. Nothing was overwritten. Update that note by its ID, or give this one a title that tells them apart.`,
  problem: (words: string) => `The save would leave a new problem that Vault Check finds: ${words}`,
  sharedFolder: () => "This note is in a shared folder, which Core does not write: the shared zone comes with the Hub.",
  rulesFirst: () => "Call the rules tool before the first write of this session, follow what it gives, then save again.",
  rulesChanged: () => "The Vault Rules changed after this session read them. Here are the new rules: follow them, then save again.",
  noArea: (areas: string[]) => `A note of type note goes in its area, one of ${list(areas)}, or names its project in its project field.`,
  notFound: (id: string) => `No note has the ID ${id}. Search for the note, or save a new one.`,
  apart: (note: string, name: string) => `${note} has no words yet that tell it apart from the new note with the name ${name}. Add them to its title in the same save, such as "${name} (neighbour)". Its file name stays.`,
  badFact: (why: string) => `A changed fact cannot be applied: ${why}.`,
  unwritable: () => "The frontmatter cannot be written so that it reads back the same. Write its values as plain text or a list of texts.",
  badDate: () => "The note lacks the fields its type needs: date, as a real date, such as 2026-03-04.",
  notAProject: (link: string) => `The note's project field links ${link}, which is no project note. Link the project's note, such as [[projects/kitchen]], or give the note its area.`,
  stale: () => "The note changed since it was read. Open it again, and send the whole new text with the fingerprint Open gives.",
  noNote: () => "A source is kept only with a note made from it. Give the note in the same save.",
  noWhere: () => "Say where this new note goes: where shared, the household's shared notes, or where own, the writer's own notes. Decide by the zone's rules, which this answer gives, and save again.",
  namesNotShared: () => "Only a shared note names private notes in names: this note is not shared.",
  namesNotPrivate: (id: string) => `${id} is no private note of this vault. Name in names only your own notes the shared note mentions in plain words.`,
  toldMissing: (line: string) => `The note holds no line ${JSON.stringify(line)} to mark as told. Give each told fact as the line the note holds.`,
  stampTyped: (line: string) => `The line ${JSON.stringify(line)} carries who said it and when, which no note held on that line: the vault writes that mark, never the model. Give the line without it, or keep the line the note held word for word.`,
  noPerson: () => "The vault names no person, so who told a fact cannot be written. Name the vault's person first.",
};

/** A Vault Check finding a save or a write around it would add, as a refusal reason (IG05 X39). */
export function reasonOf(f: Finding, person?: string): Reason {
  const note = f.about[0] ?? "";
  switch (f.kind) {
    case "broken-link": return { code: "BROKEN_LINK", rule: "IG05", note, words: REASONS.brokenLink([f.about[1]!]) };
    case "unlinked": return { code: "UNLINKED", rule: "IG26", note, words: REASONS.unlinked(person) };
    case "untagged": return { code: "NO_TAGS_OR_TITLE", rule: "IG04", note, words: REASONS.noTagsOrTitle("tags") };
    case "shape": return { code: "SHAPE", rule: "RL28", note, words: REASONS.shape(f.words) };
    case "shared-links-private": return { code: "SHARED_LINKS_PRIVATE", rule: "IG05", note, words: REASONS.sharedLinksPrivate(f.words) };
    default: return { code: "PROBLEM", rule: "IG05", note, words: REASONS.problem(f.words) };
  }
}

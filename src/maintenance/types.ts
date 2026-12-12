import type { Field } from "../notes/note.ts";
import type { LossRules } from "./loss.ts";

/** What code can only suspect, for the model to judge (VU03 VU04). */
export type CandidateKind =
  | "stray-folder" | "same-title" | "shared-name" | "ranked-pair" | "rule-break" | "plain-name" | "alike-tags"
  | "unknown-item" | "points-to-raw" | "oversized" | "read" | "rules-over";

/** One question for the model, with only the notes and texts it is about (VU04). */
export interface Candidate {
  id: string;
  kind: CandidateKind;
  question: string;
  notes: { id: string; text: string }[];
  /** A raw record's, an item's or the Vault Rules' text, when the question is about one. */
  texts?: { path: string; text: string }[];
  /** The note's problems a rule-break question names; the tags, the name or the folder another one is about. */
  about?: string[];
}

/** How the model splits a note: each new note's title, fields, area and the paragraphs of the body that move into it (VU44). */
export interface SplitPart { title: string; fields: Record<string, Field>; area?: string; blocks: number[] }

/**
 * The model's answer to one question. It names its choice, never a path or a file to write: code makes the change
 * (VU04 VU05). Where a choice is text, such as a summary, a merged body or the shorter rules, code checks it before
 * anything is written (VU20 VU21). `uncertain` proposes nothing and lists the question for the person (VU04).
 */
export interface Judgement {
  candidate: string;
  uncertain?: boolean;
  /** Two notes about the same one: which note stays, and the merged body when the model writes it (VU12 VU39). */
  same?: boolean;
  keep?: string;
  body?: string;
  /** Two notes about different ones: each one's new title (VU12). */
  different?: boolean;
  titles?: Record<string, string>;
  /** A stray folder's notes: each one's type, area or project, from which code picks the path (VU11). */
  place?: Record<string, { type?: string; area?: string; project?: string }>;
  /** A note that breaks the rules: fields to set (null removes), fields to rename, repaired frontmatter, a current status, a link to add (VU13). */
  fields?: Record<string, Field | null>;
  rename?: Record<string, string>;
  frontmatter?: string;
  status?: string;
  link?: string;
  /** A plain name: whether it means that note (VU14). */
  means?: boolean;
  /** An unknown item: what it becomes, and for a note or a file the note's text and area (VU40). */
  becomes?: "note" | "file" | "control" | "scratch";
  note?: { text: string; area?: string };
  /** A note that points into a raw record: it holds the data already, or the data to copy in word for word (VU42). */
  holds?: boolean;
  copy?: string;
  /** An oversized note: the history lines to move into the raw archive, a split, or its deletion (VU43). */
  compact?: string[];
  split?: SplitPart[];
  remove?: boolean;
  /** A note read for its subjects and its use: a stub, or nothing to change (VU44 VU46). */
  stub?: boolean;
  fine?: boolean;
  /** The Vault Rules over their limit: the whole shorter file (RL20). */
  rules?: string;
}

/** A file a change writes, kept in the run's record: text, binary bytes, or a removal. */
export interface StoredWrite { path: string; text?: string; base64?: string; remove?: true }

/** One change, as code prepared it: what it writes, what it rests on, and how its loss check reads it (VU20). */
export interface Change {
  /** Which change it is, by its kind and what it is about, without the model's words (VU26 VU35). */
  key: string;
  /** One line that names it, the first line of its commit (VU29). */
  what: string;
  /** A small fix goes in by itself; anything else waits for a yes (VU23). */
  small: boolean;
  writes: StoredWrite[];
  /** The lines it rests on: while they stay as they are, a no or an Undo keeps it from coming back (VU26 VU35). */
  rests: string[];
  /** Paths it reads besides those it writes, which must not change before a yes (VU27). */
  reads: string[];
  loss: LossRules;
  /** Where each original moves when split, archived or made a note; other originals compare with themselves (VU20). */
  becomes?: Record<string, string[]>;
  /**
   * A note made from an unknown item, which goes into the notes through the Save tool on the yes: its text and area,
   * the binary it keeps, the stamp of the Vault Rules the proposal was made under, and the planned writes Save makes
   * itself (VU40 RL06).
   */
  save?: { text: string; area?: string; file?: { base64: string; what: string; ext?: string }; rules: string; leaves: string[] };
  /** Paths whose text a person's yes lets go whole: a note deleted, an item removed, the rules shortened (VU19 VU43 VU40 RL20). */
  letGo?: string[];
  /** A line the commit carries besides its trailers, such as the words a change to the Vault Rules added and removed (RL19). */
  line?: string;
}

/** A change waiting for the person's yes, with what changes, was and now (VU24), and what it read (VU27). */
export interface Proposal {
  id: string;
  change: Change;
  preview: { path: string; was: string | null; now: string | null }[];
  /** Each path it reads or writes, with its fingerprint in the run's copy when it was proposed. */
  read: { path: string; tree: string | null }[];
}

/** A change made: a small fix on the branch, or an approved change in the vault, with the commit the Undo tool reverts. */
export interface Done { key: string; what: string; commit: string | null }

/** Something left for the person: listed, never fixed by the run (VU01). */
export interface Listed { what: string; about: string[] }

/** A change that was refused, and why: it would lose data, add a problem, or came too late (VU20 VU21 VU27). */
export interface Refused { what: string; why: string[] }

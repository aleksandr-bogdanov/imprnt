/** What a run asks about: whether two notes are one, what to do with a note over the size limit, a shorter summary. */
export type CandidateKind = "duplicate" | "length" | "summary";

/** One question for the model. It never carries a note's body: the agent opens a note with the search tool (VU04). */
export interface Candidate {
  id: string;
  kind: CandidateKind;
  question: string;
  notes: { id: string; title: string; summary: string; words?: number }[];
}

/**
 * The model's answer to one question (VU04 VU05). Where a choice is text, such as a merged body, code checks it before
 * anything is written (VU21).
 */
export interface Judgement {
  candidate: string;
  /** Two notes about the same one: which note stays, and the merged body when the model writes it (VU12). */
  same?: boolean;
  keep?: string;
  body?: string;
  /** Two notes about different ones, or too little to tell. */
  different?: boolean;
  uncertain?: boolean;
  /** A long note split: its own new body, and each new note whole, with the area of one of type note (VU43). */
  split?: { body: string; notes: { text: string; area?: string }[] };
  /** A long note's whole shorter body, its deletion, or nothing to change (VU43). */
  trim?: string;
  remove?: boolean;
  fine?: boolean;
  /** The new, shorter summary (VU50). */
  summary?: string;
}

/** A file a change writes, kept in the run's record: its text, or its removal. */
export interface StoredWrite { path: string; text?: string; remove?: true }

/** What is remembered of an answer: what it is about, and the lines it rests on (VU26 VU35). */
export interface Settled { key: string; rests: string[]; what: string }

/** One change, as code prepared it: what it writes, what it rests on, and what it reads. */
export interface Change extends Settled {
  /** A small fix goes in by itself; anything else waits for a yes (VU23). */
  small: boolean;
  writes: StoredWrite[];
  /** Paths it reads besides those it writes, which must not change before a yes (VU27). */
  reads: string[];
  /** The note a merge sends elsewhere, or the target a broken link is pointed away from, so the findings follow (VU12 VU21). */
  moved?: Record<string, string>;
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

/** Something left for the person at the end of a run (VU01). */
export interface Listed { what: string; about: string[] }

/** A change that was refused, and why: it would add a problem, or came too late (VU21 VU27). */
export interface Refused { what: string; why: string[] }

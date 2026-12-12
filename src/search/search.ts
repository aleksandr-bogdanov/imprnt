import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readTagList, TAGS_FILE } from "../check/tags.ts";
import { CoreError } from "../errors.ts";
import { markdownLines, parseNote, valuesOf, type Note } from "../notes/note.ts";
import { listWiki } from "../notes/wiki.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { openVault } from "../vault/locate.ts";
import { cutParagraph, searchParagraphsOf, type Paragraph } from "./paragraphs.ts";
import { termsOf, type Question } from "./question.ts";
import { fieldOf, rarity, score, type Rarity, type Scored } from "./score.ts";
import { synonymsOf, type Synonyms } from "./synonyms.ts";
import { words } from "./words.ts";

/** What a search may ask for itself; everything else is a core setting (RC16 RC17 RC18 RC25). */
export interface SearchOptions {
  /** How many notes to return: 15 unless asked, at most 50 (RC16). */
  hits?: number;
  /** How many best paragraphs each hit carries: 2 unless asked, at most 5 (RC18). */
  paragraphs?: number;
  /** The gap cut: the list stops at the first note scoring under this share of the note above it. Off unless asked (RC17). */
  gapCut?: number;
  /** Where in the ranking this batch starts: 0 for the first, the last answer's `next` for the next batch (RC25). */
  offset?: number;
}

const HITS = { default: 15, most: 50 };
const PARAGRAPHS = { default: 2, most: 5 };

export interface Hit {
  /** The note's ID, which opens it whole (RC24). */
  id: string;
  path: string;
  score: number;
  /** Its best paragraphs, in the note's own order (RC18). */
  paragraphs: Paragraph[];
}

export interface SearchResult {
  hits: Hit[];
  /** How many notes match in all; 0 means no note matches these words, which is no failure (RC20). */
  total: number;
  /** How many matching notes rank after this batch (RC25). */
  more: number;
  /** The offset that asks for the next batch, or null when no note is left (RC25). */
  next: number | null;
  /** The files and folders the search could not read and went on without (RC08). */
  unread: string[];
  /** True when something could not be read, so the hits may be partial (RC08). */
  partial: boolean;
}

/** Which ranked notes a search keeps, by their fields and ID, before the batch is cut. */
export type Only = (fields: Note["fields"], id: string) => boolean;

/**
 * Searches every note in `wiki/`, read again from disk now, and nothing else: the raw records, the files, the control
 * files, hidden names and links are never read, and no option changes that (RC03 RC05 RC06 RC15 IG32). It uses no
 * model, no index and no network, keeps nothing between searches, and writes nothing. `only` keeps the notes it passes,
 * for Documents; the search tool never gives it.
 */
export function search(folder: string, question: string, opts: SearchOptions = {}, only?: Only): SearchResult {
  return rankIn(readAll(openVault(folder)), question, opts, only);
}

/**
 * The same search for each of several questions, the vault read once for all of them, such as Vault Maintenance's
 * search of each note by its title and summary (VU39). Each answer is the one `search` gives with that question's `only`.
 */
export function searchEach(folder: string, questions: { q: string; only?: Only }[], opts: SearchOptions = {}): SearchResult[] {
  const all = readAll(openVault(folder));
  return questions.map(({ q, only }) => rankIn(all, q, opts, only));
}

/**
 * A note as every search reads it: its text without the title line, which is where its paragraphs come from, and its
 * words by field, whatever the question.
 */
interface Prepared { id: string; path: string; body: string; fields: Note["fields"]; item: Scored }

interface ReadAll { s: Settings; syn: Synonyms; notes: Prepared[]; unread: string[]; stems: Map<string, string> }

function readAll(vault: string): ReadAll {
  const s = readSettings(vault);
  const unread: string[] = [];
  const stems = new Map<string, string>();
  const syn = synonymsOf(readTagList(readOrName(vault, TAGS_FILE, unread)), s.wordForms);
  const notes: Prepared[] = [];
  const { notes: listed, strays } = listWiki(vault, s.sharedFolders, { skipHidden: true, unread });
  // A folder with its own repository that is no shared folder is left out, so the answer says it may be partial (RC08).
  unread.push(...strays.filter((p) => existsSync(join(vault, p, ".git"))));
  for (const n of listed) {
    const text = readOrName(vault, n.path, unread);
    if (text === null) continue;
    const { parts, ...read } = prepare(n.id, text, s, stems);
    notes.push({ ...n, ...read, item: itemOf(parts, s, syn) });
  }
  return { s, syn, notes, unread, stems };
}

function rankIn(all: ReadAll, question: string, opts: SearchOptions, only?: Only): SearchResult {
  const { s, syn } = all;
  const hits = count("hits", opts.hits, HITS.default, 1, HITS.most);
  const paragraphs = count("paragraphs", opts.paragraphs, PARAGRAPHS.default, 1, PARAGRAPHS.most);
  const offset = count("offset", opts.offset, 0, 0, Infinity);
  const gap = opts.gapCut;
  if (gap !== undefined && !(typeof gap === "number" && gap > 0 && gap < 1)) {
    throw new CoreError("BAD_SEARCH", "the gap cut is a share between 0 and 1, such as 0.25. Leave it out to keep every hit.");
  }

  const unread = [...all.unread];
  const terms = termsOf(question, syn, s.wordForms, s.longestQuestion);
  const searched = new Set(terms.terms);
  const notes = all.notes;

  const having = new Map<string, number>();
  for (const n of notes) for (const w of searched) if (n.item.fields.some((f) => f.counts.has(w))) having.set(w, (having.get(w) ?? 0) + 1);
  const rare: Rarity = (w) => rarity(notes.length, having.get(w) ?? 0);
  const averages = FIELDS.map((_, i) => notes.reduce((sum, n) => sum + n.item.fields[i]!.length, 0) / (notes.length || 1));

  const ranked = notes
    .map((n) => ({ n, score: score(n.item, terms, rare, averages, s) }))
    // A zero partial-match multiplier changes rank, never eligibility (RC12).
    // Documents finds only cards, ranked among every note and kept before the batch is cut (DC09).
    .filter((r) => terms.terms.some((w) => r.n.item.fields.some((f) => (f.counts.get(w) ?? 0) > 0 && f.weight > 0))
      && (!only || only(r.n.fields, r.n.id)))
    .sort((a, b) => b.score - a.score || (a.n.path < b.n.path ? -1 : a.n.path > b.n.path ? 1 : 0));

  let batch = ranked.slice(offset, offset + hits);
  // A later batch's first hit is compared with the last hit of the batch before, so the cut stops the whole list, not
  // only each batch, and no next batch is offered past it.
  let cut = false;
  if (gap !== undefined) {
    const above = (i: number) => (i > 0 ? batch[i - 1]! : ranked[offset - 1]!).score;
    const stop = batch.findIndex((r, i) => (i > 0 || offset > 0) && r.score < gap * above(i));
    if (stop >= 0) { batch = batch.slice(0, stop); cut = true; }
  }
  const ends = offset + batch.length;
  return {
    hits: batch.map(({ n, score: sc }) => ({ id: n.id, path: n.path, score: sc, paragraphs: best(n.body, paragraphs, terms, rare, s, searched, syn, all.stems) })),
    total: ranked.length,
    more: Math.max(0, ranked.length - ends),
    next: !cut && ends < ranked.length ? ends : null,
    unread,
    partial: unread.length > 0,
  };
}

/** A whole number a search asked for, or its default; anything else is refused with what it may be. */
function count(name: string, v: number | undefined, fallback: number, least: number, most: number): number {
  if (v === undefined) return fallback;
  if (!Number.isInteger(v) || v < least || v > most) {
    throw new CoreError("BAD_SEARCH", `${name} must be a whole number from ${least}${most < Infinity ? ` to ${most}` : " up"}.`);
  }
  return v;
}

/** A file's text, or null with its path named when it cannot be read, so the search goes on without it (RC08). */
function readOrName(vault: string, path: string, unread: string[]): string | null {
  try { return readFileSync(join(vault, path), "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    unread.push(path);
    return null;
  }
}

/** A note's fields, in this order for their average lengths (RC10). */
const FIELDS = ["title", "tags", "summary", "text"] as const;

/** A note's words by field, read once whatever the question: its title and names, tags, summary and paragraphs. */
function prepare(id: string, text: string, s: Settings, stems: Map<string, string>): { body: string; fields: Note["fields"]; parts: string[][][] } {
  const note = parseNote(text);
  const lines = markdownLines(note.body);
  const titleAt = lines.findIndex((l) => l.heading?.level === 1);
  const prose = lines.filter((_, i) => i !== titleAt).map((l) => l.line).join("\n");
  const parts = (texts: string[]) => texts.map((t) => words(t, s.wordForms, stems));
  return {
    body: prose,
    fields: note.fields,
    parts: [parts([note.title ?? "", basename(id), ...valuesOf(note.fields.aliases)]), parts(valuesOf(note.fields.tags)), parts(valuesOf(note.fields.summary)), parts(searchParagraphsOf(prose))],
  };
}

/**
 * A note's fields, each weighed by where its words sit: the title, the file name and the other names (`aliases`) by
 * the title weight, the tags by the tag weight, the summary and the text by the text weight. The title and the tags are
 * never held back by their length, the summary and the text are, by the length factor (RC10). No other field is
 * searched, nor any folder name (RC07 RC10). The title line counts as the title, not again as text. Each title, name,
 * tag and paragraph is its own part, so a synonym of several words is never found across two (RC12).
 */
function itemOf(parts: string[][][], s: Settings, syn: Synonyms): Scored {
  // Read once for every question of one read of the vault: the places of every word, of which a question uses its own.
  const places = new Map<string, number[]>();
  const fields = [
    fieldOf(parts[0]!, s.titleWeight, 0, syn, null),
    fieldOf(parts[1]!, s.tagWeight, 0, syn, null),
    fieldOf(parts[2]!, s.textWeight, s.lengthFactor, syn, null),
    fieldOf(parts[3]!, s.textWeight, s.lengthFactor, syn, null, places),
  ];
  return { fields, places };
}

/**
 * A hit's best paragraphs by the same scoring as the notes, each paragraph one text field held back by its length
 * against the note's average paragraph, in the note's own order, each cut at the setting (RC18 RC19). The title line is
 * the note's title, not one of its paragraphs.
 */
function best(body: string, n: number, terms: Question, rare: Rarity, s: Settings, searched: Set<string>, syn: Synonyms, stems: Map<string, string>): Paragraph[] {
  const all = searchParagraphsOf(body);
  const items: Scored[] = all.map((p) => {
    const places = new Map<string, number[]>();
    return { fields: [fieldOf([words(p, s.wordForms, stems)], s.textWeight, s.lengthFactor, syn, searched, places)], places };
  });
  const average = items.reduce((sum, i) => sum + i.fields[0]!.length, 0) / (items.length || 1);
  const scores = items.map((item) => score(item, terms, rare, [average], s));
  const chosen = all.map((_, i) => i).sort((a, b) => scores[b]! - scores[a]! || a - b).slice(0, n).sort((a, b) => a - b);
  return chosen.map((i) => cutParagraph(all[i]!, s.longestParagraph));
}

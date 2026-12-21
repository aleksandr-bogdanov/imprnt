import { add, type AddRequest, type DocumentsAnswer } from "../documents/add.ts";
import { cardOfBytes, readCards } from "../documents/cards.ts";
import { sameTitle } from "../check/findings.ts";
import { parseNote } from "../notes/note.ts";
import type { Reason } from "../save/reasons.ts";
import { save, type SaveAnswer, type SaveItem, type SaveRequest } from "../save/save.ts";
import { locked } from "../vault/lock.ts";
import { readRecord, writeRecord, type HarvestHandle, type Item } from "./record.ts";
import { HARVEST_WORDS, why } from "./words.ts";

/** What a call of the Save tool or the Documents tool answers, as much of it as a harvest records. */
interface Answer {
  status: string;
  reasons?: Reason[];
  notes?: { id: string; change?: string; from?: string }[];
}

/** Whether a saved answer wrote this note, under its ID or, for a card it moved, under the ID it had (HV19 DC27). */
const wrote = (a: Answer | undefined, id: string) => !!a?.notes?.some((n) => n.id === id || n.from === id);

/** A harvest's save answer, with what the harvest left out of it, which fails nothing (HV34). */
export type HarvestSaveAnswer = SaveAnswer & { leftOut: Reason[] };

/** The item a new note is, by its title, for a call that names what it saves, such as the Documents tool's cards (HV19). */
export const newNoteItem = (title: string): Item => ({ key: `title:${sameTitle(title)}`, what: title });
export const noteItem = (id: string): Item => ({ key: `note:${id}`, what: `the new text of ${id}` });

/**
 * Targets of a save: a new note's title, with the ID Save placed it at, or an existing note's ID. A bare ID saves
 * nothing.
 */
export function itemsOf(req: Pick<SaveRequest, "notes">, answer?: Answer, placed = new Map<SaveItem, string>()): Item[] {
  return req.notes.flatMap((i): Item[] => {
    if (!i || typeof i !== "object" || "remove" in i) return [];
    if (!("id" in i)) {
      if (typeof i.text !== "string") return [];
      const covering = placed.get(i);
      return [{ ...newNoteItem(parseNote(i.text).title ?? "a new note"), ...(covering ? { covering } : {}) }];
    }
    return (i.text !== undefined && (!answer || answer.status !== "saved" || wrote(answer, i.id))) || i.facts?.length ? [noteItem(i.id)] : [];
  });
}

/**
 * A save of a running harvest: into its own working copy, through the Save tool, its outcome recorded so `finish`
 * decides from core's answers and never from the model's words (HV11 HV19 HV20 HV33). A removal is left out, since a
 * harvest never deletes (HV34); the rest is saved.
 */
export function harvestSave(h: HarvestHandle, request: SaveRequest | (() => SaveRequest), items?: Item[]): HarvestSaveAnswer {
  return run<HarvestSaveAnswer>(h, (tree) => {
    // A request made inside the call: whatever stops it being made is this save refused, and recorded (HV19).
    const req = typeof request === "function" ? request() : request;
    const out: Reason[] = [];
    const notes = req.notes.filter((i) => {
      if (!("remove" in i)) return true;
      out.push({ code: "HARVEST_NO_DELETE", rule: "HV34", note: i.id, words: HARVEST_WORDS.noDelete() });
      return false;
    });
    const placed = new Map<SaveItem, string>();
    const answer = notes.length ? save(tree, { ...req, notes }, placed) : { status: "refused" as const, reasons: out, around: { commit: null, broken: [], files: [] } };
    return { answer: { ...answer, leftOut: out }, items: itemsOf(req, answer, placed), skip: !notes.length };
  }, items ?? (typeof request === "function" ? [] : itemsOf(request)));
}

/** Document cards and the updates that go with them, kept through the Documents tool in the harvest's working copy (HV19). */
export function harvestAdd(h: HarvestHandle, request: () => AddRequest, items: Item[]): DocumentsAnswer {
  items = [...items];
  return run<DocumentsAnswer>(h, (tree) => {
    const req = request();
    const cards = readCards(tree);
    const partNotes = req.parts.map((p): SaveItem | null => {
      if (!p.card) return null;
      const id = p.file ? cardOfBytes(tree, cards, p.file) : undefined;
      return id ? { id, text: p.card, read: p.read } : { text: p.card };
    });
    const replacements = (answer?: DocumentsAnswer) => req.parts.flatMap((p) => p.replaces && (answer?.status !== "saved" || wrote(answer, p.replaces)) ? [noteItem(p.replaces)] : []);
    // Once the source is resolved, even an exception belongs to the card's stable ID.
    items.splice(0, items.length, ...itemsOf({ notes: [...partNotes.filter((n): n is SaveItem => n !== null), ...(req.updates ?? [])] }), ...replacements());
    const placed = new Map<SaveItem, string>();
    const answer = add(tree, req, placed);
    // Documents builds its own Save items for new cards, so a card's planned ID is found by its title.
    const plannedId = (card: string) => [...placed].find(([n]) => !("id" in n) && parseNote(n.text).title === parseNote(card).title)?.[1];
    const recorded = req.parts.flatMap((p, i) => {
      if (!p.card || (answer.status === "saved" && ![...answer.kept, ...answer.updated].some((d) => d.part === i))) return [];
      const target = partNotes[i]!;
      const id = "id" in target ? undefined : plannedId(p.card);
      const items = itemsOf({ notes: [target] }, answer).map((x) => (id ? { ...x, covering: id } : x));
      return [...items, ...(answer.status === "saved" && "id" in target ? [newNoteItem(parseNote(p.card).title!)] : [])];
    });
    return { answer, items: [...recorded, ...replacements(answer), ...itemsOf({ notes: req.updates ?? [] }, answer)] };
  }, items);
}

/**
 * Any other call that writes in a harvest, such as the Documents tool's, run on its working copy with its outcome
 * recorded like a save's: `items` names what it is to save (HV19). A call that throws counts as refused.
 */
export function harvestCall<A>(h: HarvestHandle, call: (tree: string) => A, items: Item[] = []): A {
  return run(h, (tree) => ({ answer: call(tree), items }), items);
}

/**
 * Runs a call of the harvest holding its working copy, as `finish` does for its whole length, so no call runs once
 * finish has begun: such a call finds the harvest gone (HV21 HV33).
 */
function run<A>(h: HarvestHandle, call: (tree: string) => { answer: A; items: Item[]; skip?: boolean }, thrown: Item[]): A {
  const r = readRecord(h);
  try {
    return locked(r.tree, () => {
      readRecord(h);
      let out: { answer: A; items: Item[]; skip?: boolean };
      // A call that throws is refused for what it was to save, so a later call that saves it clears it (HV19).
      try { out = call(r.tree); } catch (e) { noted(h, failure(e), thrown); throw e; }
      if (!out.skip) noted(h, out.answer as Answer, out.items);
      return out.answer;
    });
  } catch (e) {
    // A call that waited for the copy while the harvest finished finds it gone, and says so.
    readRecord(h);
    throw e;
  }
}

const failure = (e: unknown): Answer => ({ status: "refused", reasons: [{ code: "PROBLEM", rule: "HV19", note: "", words: e instanceof Error ? e.message : String(e) }] });

/**
 * Why a refused call refused this target, in Core's words on one line: its reasons about the target, else the others,
 * each with the note it is about, since a save is refused whole for any one of its notes (HV19).
 */
function whyRefused(i: Item, reasons: Reason[]): string {
  const id = i.covering ?? /^note:(.*)/.exec(i.key)?.[1];
  const own = reasons.filter((r) => id !== undefined && r.note === id);
  return own.length ? own.map((r) => why(r.words)).join(". ") : reasons.map((r) => (r.note ? `${r.note}: ${why(r.words)}` : why(r.words))).join(". ");
}

/**
 * Records a call's outcome in the harvest's record; the call holds the harvest's copy already. A saved call clears the
 * items it saved; a refused one leaves each of its items outstanding, or its reasons when it names none (HV19).
 */
function noted(h: HarvestHandle, a: Answer, items: Item[]): void {
  const rec = readRecord(h);
  if (a.status === "saved") {
    const written = (a.notes ?? []).filter((n) => n.change !== "unchanged");
    const keys = new Set([...items.map((i) => i.key), ...written.map((n) => noteItem(n.id).key)].filter(Boolean));
    // A written note redoes a refusal about it, including one first requested as a new note at its path (HV19).
    const touched = new Set([...written.map((n) => n.id), ...items.flatMap((i) => /^note:(.*)/.exec(i.key)?.[1] ?? [])]);
    rec.outstanding = rec.outstanding.filter((x) => !keys.has(x.key) && !(x.covering && touched.has(x.covering)));
  } else if (a.status === "refused" && a.reasons?.length) {
    const reasons = a.reasons;
    // A later refusal of the same target replaces the earlier one, so its reason is the one the finish names; the ID an
    // earlier refusal placed it at still lets a save of that note redo it.
    const earlier = (i: Item) => rec.outstanding.find((x) => x.key && x.key === i.key)?.covering;
    const fresh = items.length ? items.map((i) => ({ ...i, covering: i.covering ?? earlier(i), why: whyRefused(i, reasons) })) : [{ key: "", what: reasons.map((x) => x.words).join(" ") }];
    rec.outstanding = [...rec.outstanding.filter((x) => !x.key || !fresh.some((i) => i.key === x.key)), ...fresh];
  }
  writeRecord(h.vault, rec);
}

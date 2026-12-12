import { add, type AddRequest, type DocumentsAnswer } from "../documents/add.ts";
import { cardOfBytes, readCards } from "../documents/cards.ts";
import { sameTitle } from "../check/findings.ts";
import { parseNote } from "../notes/note.ts";
import { lineFact, type FactOutcome } from "../save/facts.ts";
import type { Reason } from "../save/reasons.ts";
import { save, type CheckNote, type SaveAnswer, type SaveItem, type SaveRequest } from "../save/save.ts";
import { locked } from "../vault/lock.ts";
import { readRecord, writeRecord, type HarvestHandle, type HarvestRecord, type Item } from "./record.ts";
import { leftOut, type Statement } from "./undone.ts";
import { HARVEST_WORDS } from "./words.ts";

/** What a call of the Save tool or the Documents tool answers, as much of it as a harvest records. */
interface Answer {
  status: string;
  reasons?: Reason[];
  facts?: FactOutcome[];
  unclear?: FactOutcome[];
  notes?: { id: string; change?: string; from?: string }[];
}

/** Whether a saved answer wrote this note, under its ID or, for a card it moved, under the ID it had (HV19 DC27). */
const wrote = (a: Answer | undefined, id: string) => !!a?.notes?.some((n) => n.id === id || n.from === id);

/** A harvest's save answer, with what the harvest left out of it, which fails nothing (HV34 HV40). */
export type HarvestSaveAnswer = SaveAnswer & { leftOut: Reason[] };

/** The item a new note is, by its title, for a call that names what it saves, such as the Documents tool's cards (HV19). */
export const newNoteItem = (title: string): Item => ({ key: `title:${sameTitle(title)}`, what: title });
export const noteItem = (id: string): Item => ({ key: `note:${id}`, what: `the new text of ${id}` });

/**
 * Targets of a save: a new note's title or an existing note's ID. A bare ID saves nothing. After a saved answer,
 * facts count only when Save applied or kept them; before a call, every requested target counts if the call fails.
 */
export function itemsOf(req: Pick<SaveRequest, "notes">, answer?: Answer, targets = new Map<SaveItem, string>()): Item[] {
  return req.notes.flatMap((i): Item[] => {
    if (!i || typeof i !== "object" || "remove" in i) return [];
    if (!("id" in i)) {
      if (typeof i.text !== "string") return [];
      const id = targets.get(i);
      const covering = answer?.reasons?.find((r) => r.note === id && r.covering)?.covering ?? id;
      return [{ ...newNoteItem(parseNote(i.text).title ?? "a new note"), ...(covering ? { covering } : {}) }];
    }
    const facts = answer?.status === "saved" ? i.facts?.filter((f) => answer.facts?.some((o) => o.fact === f)) : i.facts;
    return (i.text !== undefined && (!answer || answer.status !== "saved" || wrote(answer, i.id))) || facts?.length ? [noteItem(i.id)] : [];
  });
}

/** Track Save's computed IDs, including cards whose Save items Documents constructs internally. */
function trackedCheck(h: HarvestHandle, said?: string) {
  const left = leftOut(h.vault, said, readRecord(h).point);
  const targets = new Map<SaveItem, string>();
  const check: CheckNote = (plan, facts) => {
    if (plan.item) targets.set(plan.item, plan.id);
    return left.check(plan, facts);
  };
  check.omitted = left.check.omitted;
  return { ...left, check, targets };
}

/**
 * A save of a running harvest: into its own working copy, through the Save tool, its outcome recorded so `finish`
 * decides from core's answers and never from the model's words (HV11 HV19 HV20 HV33). Only what the harvest leaves out
 * is taken out of the request; the rest is saved (HV34 HV40).
 */
export function harvestSave(h: HarvestHandle, request: (SaveRequest & { said?: string }) | (() => SaveRequest & { said?: string }), items?: Item[]): HarvestSaveAnswer {
  return run<HarvestSaveAnswer>(h, (tree) => {
    // A request made inside the call: whatever stops it being made is this save refused, and recorded (HV19).
    const req = typeof request === "function" ? request() : request;
    const { check, out, dropped, stated, targets } = trackedCheck(h, req.said);
    const notes = req.notes.filter((i) => {
      if (!("remove" in i)) return true;
      out.push({ code: "HARVEST_NO_DELETE", rule: "HV34", note: i.id, words: HARVEST_WORDS.noDelete() });
      return false;
    });
    const answer = notes.length ? save(tree, { ...req, notes }, check) : { status: "refused" as const, reasons: out, around: { commit: null, broken: [], files: [] } };
    return { answer: { ...answer, leftOut: out }, items: itemsOf(req, answer, targets).filter((i) => !dropped.has(i.key)), skip: omitted(answer), dropped, stated };
  }, items ?? (typeof request === "function" ? [] : itemsOf(request)));
}

/** Document cards and accompanying updates use the same undone-content filter as harvest saves (HV40). */
export function harvestAdd(h: HarvestHandle, request: () => AddRequest & { said?: string }, items: Item[]): DocumentsAnswer & { leftOut: Reason[] } {
  items = [...items];
  return run<DocumentsAnswer & { leftOut: Reason[] }>(h, (tree) => {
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
    const { check, out, dropped, stated, targets } = trackedCheck(h, req.said);
    const answer = add(tree, req, check);
    const recorded = req.parts.flatMap((p, i) => {
      if (!p.card || (answer.status === "saved" && ![...answer.kept, ...answer.updated].some((d) => d.part === i))) return [];
      const target = partNotes[i]!;
      const planned = "id" in target ? target : [...targets.keys()].find((n) => !("id" in n) && parseNote(n.text).title === parseNote(p.card!).title) ?? target;
      // A source that failed before resolution was named only by title. Only a verified write can redo it.
      return [...itemsOf({ notes: [planned] }, answer, targets), ...(answer.status === "saved" && "id" in target ? [newNoteItem(parseNote(p.card).title!)] : [])];
    });
    return { answer: { ...answer, leftOut: out }, items: [...recorded, ...replacements(answer), ...itemsOf({ notes: req.updates ?? [] }, answer, targets)].filter((i) => !dropped.has(i.key)), skip: omitted(answer), dropped, stated };
  }, items);
}

/** Omissions are intentional, so an entirely omitted call leaves no failure outstanding. */
const omitted = (a: Answer) => a.status === "refused" && !!a.reasons?.length && a.reasons.every((r) => r.code === "HARVEST_UNDONE" || r.code === "HARVEST_NO_DELETE");

/**
 * Any other call that writes in a harvest, such as the Documents tool's, run on its working copy with its outcome
 * recorded like a save's: `items` names what it is to save (HV19). A call that throws counts as refused.
 */
export function harvestCall<A>(h: HarvestHandle, call: (tree: string, check: CheckNote) => A, items: Item[] = [], said?: string): A & { leftOut: Reason[] } {
  return run(h, (tree) => {
    const { check, out, dropped, stated } = leftOut(h.vault, said, readRecord(h).point);
    const answer = call(tree, check);
    return { answer: { ...answer, leftOut: out }, items: items.filter((i) => !dropped.has(i.key)), skip: omitted(answer as Answer), dropped, stated };
  }, items);
}

/**
 * Runs a call of the harvest holding its working copy, as `finish` does for its whole length, so no call runs once
 * finish has begun: such a call finds the harvest gone (HV21 HV33).
 */
function run<A>(h: HarvestHandle, call: (tree: string) => { answer: A; items: Item[]; skip?: boolean; dropped?: Set<string>; stated?: Statement[] }, thrown: Item[]): A {
  const r = readRecord(h);
  try {
    return locked(r.tree, () => {
      readRecord(h);
      let out: { answer: A; items: Item[]; skip?: boolean; dropped?: Set<string>; stated?: Statement[] };
      // A call that throws is refused for what it was to save, so a later call that saves it clears it (HV19).
      try { out = call(r.tree); } catch (e) { noted(h, failure(e), thrown); throw e; }
      const { answer, items } = out;
      noted(h, out.skip ? undefined : answer as Answer, items, out.dropped, out.stated);
      return answer;
    });
  } catch (e) {
    // A call that waited for the copy while the harvest finished finds it gone, and says so.
    readRecord(h);
    throw e;
  }
}

const failure = (e: unknown): Answer => ({ status: "refused", reasons: [{ code: "PROBLEM", rule: "HV19", note: "", words: e instanceof Error ? e.message : String(e) }] });

/** Records a call's outcome in the harvest's record; the call holds the harvest's copy already. */
function noted(h: HarvestHandle, a: Answer | undefined, items: Item[], dropped?: Set<string>, stated: Statement[] = []): void {
  const rec = readRecord(h);
  // An intentional omission resolves only that target, even when other targets still fail.
  rec.outstanding = rec.outstanding.filter((i) => !dropped?.has(i.key));
  if (a) note(rec, a, items);
  if (a?.status === "saved") rec.restated = [...(rec.restated ?? []), ...stated.filter((s) => a.notes?.some((n) => n.id === s.id))];
  writeRecord(h.vault, rec);
}

/**
 * Records a call's outcome. A saved call clears the items it saved and the questions its facts answered; a refused one
 * leaves each of its items outstanding, or its reasons when it names none (HV19 HV37).
 */
function note(rec: HarvestRecord, a: Answer, items: Item[]): void {
  if (a.status === "saved") {
    const written = (a.notes ?? []).filter((n) => n.change !== "unchanged");
    const keys = new Set([...items.map((i) => i.key), ...written.map((n) => noteItem(n.id).key)].filter(Boolean));
    // A verified write redoes every refusal about that note, including one first requested as new (HV19).
    const touched = new Set([...written.map((n) => n.id), ...items.map((i) => /^note:(.*)/.exec(i.key)?.[1]).filter(Boolean)]);
    rec.outstanding = rec.outstanding.filter((x) => !keys.has(x.key) && !(x.covering && touched.has(x.covering)));
  }
  // Unclear facts save nothing; their questions still wait for the person (IG45).
  if (a.status === "saved" || a.status === "unclear") {
    const settled = new Set((a.facts ?? []).map((f) => lineFact(f.fact.line)?.text));
    rec.unclear = rec.unclear.filter((u) => !settled.has(u.key));
    for (const u of a.unclear ?? []) {
      if (u.is === "unclear") rec.unclear.push({ key: lineFact(u.fact.line)?.text ?? u.fact.line, words: HARVEST_WORDS.unclear(u.old, u.fact.line) });
    }
  } else if (a.status === "refused" && a.reasons?.length) {
    const fresh = items.length
      ? items
      : [{ key: "", what: a.reasons.map((x) => x.words).join(" ") }];
    rec.outstanding.push(...fresh.filter((i) => !i.key || !rec.outstanding.some((x) => x.key === i.key)));
  }
}

import type { Statement } from "./undone.ts";
import { CoreError } from "../errors.ts";
import { dropRecord, loadRecord, saveRecord, type Branch } from "../vault/branch.ts";

/** What `start` hands back and every later call of the harvest names: the vault and the harvest in it. */
export interface HarvestHandle { vault: string; id: string }

/**
 * One target a call of the harvest was to save: a new note by its title, or an existing note or card by its ID.
 * It stays outstanding from a refusal until a later saved call writes or keeps that target (HV19). One with
 * no key, such as a call that names nothing it saves, never clears.
 * `covering`: the ID a refused new note would have, or the note that already covers it; a later save of it redoes it.
 */
export interface Item { key: string; what: string; covering?: string }

/**
 * What core records of a running harvest, beside its branch's working copy, so `finish` decides from it and the vault,
 * never from the model's words (HV20). It goes with the branch when the harvest ends (HV33).
 */
export interface HarvestRecord extends Branch {
  /** When it started, for the time limit (HV17). */
  started: string;
  limitMinutes: number;
  /** The conversation it harvests, whose next harvest starts at `until` once this one merges (HV07). */
  conversation: string | null;
  until: string;
  point: string | null;
  /** Vault Check's findings before it started, to tell a new problem by (VC09 HV35). */
  findings: string[];
  outstanding: Item[];
  /** Exact additions said again after Undo, for the publication check (HV40). */
  restated?: Statement[];
  /** The changed facts whose order could not be told, by their line, for the person to settle; no failure (HV37). */
  unclear: { key: string; words: string }[];
}

/** The file a running harvest's record is kept in, beside its working copy. */
export const HARVEST_RECORD = "harvest.json";

export const writeRecord = (vault: string, r: HarvestRecord) => saveRecord(vault, r.id, HARVEST_RECORD, r);

export function readRecord(h: HarvestHandle): HarvestRecord {
  const r = loadRecord<HarvestRecord>(h.vault, h.id, HARVEST_RECORD);
  if (!r) throw new CoreError("NO_HARVEST", `no harvest ${h.id} is running in ${h.vault}: it ended, its finish has begun, or it never started. Start a new harvest.`);
  return r;
}

/** The working copy a running harvest writes in, which its own reads search and open (HV33). */
export const harvestTree = (h: HarvestHandle): string => readRecord(h).tree;

/** The harvest is over: its record goes first, still holding its copy, so a call waiting for the copy finds it over. */
export const endRecord = (vault: string, id: string) => dropRecord(vault, id, HARVEST_RECORD);

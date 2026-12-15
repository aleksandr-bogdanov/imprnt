import { CoreError } from "../errors.ts";
import { dropRecord, loadRecord, recordIds, saveRecord, type Branch } from "../vault/branch.ts";
import type { Candidate, Done, Listed, Proposal, Refused } from "./types.ts";

/** What `startRun` hands back and every later call of the run names: the vault and the run in it. */
export interface RunHandle { vault: string; id: string }

/**
 * What core records of a running Vault Maintenance, beside its branch's working copy, so each call decides from it and
 * the vault, never from the model's words. It goes with the branch when the run ends (VU09 VU30).
 */
export interface RunRecord extends Branch {
  /** When it started, for the time limit (VU10). */
  started: string;
  limitMinutes: number;
  /** Vault Check's findings on the vault when it started, to tell a new problem by when the branch joins (VU09 VU21). */
  findings: string[];
  /** The batch's questions still open, and how many more the next run has (VU04 VU49). */
  candidates: Candidate[];
  more: number;
  /** The changes waiting for the person's yes (VU23 VU24). */
  proposals: Proposal[];
  /** The number of the next proposal, which only grows, so an answer never reaches another proposal (X10 VU24). */
  nextProposal: number;
  /** What each approved change left in the vault, by path, which is no outside change to that note (VU23). */
  written: Record<string, string | null>;
  /** The small fixes made on the branch, each its own commit (VU23 VU29). */
  fixed: Done[];
  /** The changes the person approved, each applied to the vault on its own, which stay whatever the run does (VU27 VU30). */
  stayed: Done[];
  /** What is left for the person (VU01). */
  listed: Listed[];
  /** Every change the run refused, so its answer names each one (VU01 VU20 VU21 VU27). */
  refused: Refused[];
}

const RECORD = "maintenance.json";

export const writeRecord = (vault: string, r: RunRecord) => saveRecord(vault, r.id, RECORD, r);

export function readRecord(h: RunHandle): RunRecord {
  const r = loadRecord<RunRecord>(h.vault, h.id, RECORD);
  if (!r) throw new CoreError("NO_MAINTENANCE", `no Vault Maintenance run ${h.id} is going on in ${h.vault}: it ended, failed, or never started. Start a new run.`);
  return r;
}

/** The runs whose record is there: at most one, since a second start is refused while one goes on (VU09). */
export const runningRecords = (vault: string) => recordIds(vault, RECORD).map((id) => readRecord({ vault, id }));

export const endRecord = (vault: string, id: string) => dropRecord(vault, id, RECORD);

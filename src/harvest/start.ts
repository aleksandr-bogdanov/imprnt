import { findingKey, see } from "../check/findings.ts";
import { requireReadable } from "../vault/readable.ts";
import { readRules, rulesStamp } from "../rules/rules.ts";
import { commitAround, type Around } from "../save/around.ts";
import { readSettings, settingsOrDefaults } from "../settings/settings.ts";
import { stageZone } from "../zone/staged.ts";
import { holdingBoth } from "../zone/write.ts";
import { zoneOf } from "../zone/zone.ts";
import { dropBranch, makeBranch, newBranchId, recordIds, type Branch } from "../vault/branch.ts";
import { openVault } from "../vault/locate.ts";
import { locked } from "../vault/lock.ts";
import { lastUntil } from "./point.ts";
import { endRecord, HARVEST_RECORD, readRecord, writeRecord, type HarvestHandle } from "./record.ts";
import { HARVEST_STEPS } from "./steps.ts";
import { undoList } from "./undone.ts";
import { FAILURE, HARVEST_WORDS, why } from "./words.ts";

export interface StartRequest {
  /** Which conversation this is: where its last harvest that merged ended is the default start point (HV07). */
  conversation?: string;
  /** The start point a person named, such as "2026-11-09" for "since Monday" or a message they point at (HV38). */
  from?: string;
  /** The model this harvest runs on, named in its answer; for this harvest only (HV38). */
  model?: string;
  now?: Date;
}

export type StartAnswer =
  | {
    status: "started";
    harvest: HarvestHandle;
    /** The harvest's own working copy: the folder any other tool of the harvest writes in (HV33). */
    tree: string;
    /** Everything the harvester follows: core's harvest steps, this harvest's start point, and the Vault Rules (HV10). */
    text: string;
    /** The Vault Rules as the Rules tool gives them, and their stamp for the harvest's saves (RL08 RL06). */
    rules: string;
    rulesStamp: string;
    /** Where the agent reads its own conversation from: the point named, else where its last harvest ended (HV07). */
    point: string | null;
    model: string | null;
    /** What was written in the vault around core's tools, committed first, with what it breaks and its Undo (X39). */
    around: Around;
  }
  | { status: "failed"; text: string; reasons: string[] };

const failed = (reasons: string[]): StartAnswer => ({ status: "failed", reasons, text: HARVEST_WORDS.failed(reasons) });

/**
 * Starts a harvest: finds its start point, checks the vault, and makes the harvest's own branch in its own working copy,
 * which every save of the harvest writes into (HV07 HV33 VC09). It answers with core's harvest steps and the Vault
 * Rules, and nothing a caller adds (HV10 RL07 RL08). Core keeps no chat: the agent reads its own conversation.
 */
export function start(folder: string, req: StartRequest = {}): StartAnswer {
  try { requireReadable(folder); } catch (e) { return failed([why(e)]); }
  const vault = openVault(folder);
  const now = req.now ?? new Date();
  const conversation = req.conversation?.trim() || null;
  if (conversation && /[\r\n]/.test(conversation)) return failed([FAILURE.couldNotStart("a conversation's name is one line")]);
  const point = req.from?.trim() || (conversation ? lastUntil(vault, conversation) : null);
  const model = req.model?.trim() || null;

  const made = holdingBoth(vault, zoneOf(vault, settingsOrDefaults(vault)), (): { id: string; tree: string; around: Around } | StartAnswer => {
    // A harvest left past its time limit can only fail, so it goes, its copy and branch with it, as an expired Vault
    // Maintenance run does; a harvest still in its time stays (HV33 HV17).
    for (const id of recordIds(vault, HARVEST_RECORD)) {
      const old = readRecord({ vault, id });
      if (now.getTime() - Date.parse(old.started) <= old.limitMinutes * 60_000) continue;
      locked(old.tree, () => endRecord(vault, id));
      dropBranch(vault, old);
    }
    let around: Around;
    try { around = commitAround(vault, now); } catch (e) { return failed([FAILURE.couldNotStart(why(e))]); }
    let keys: string[];
    try { keys = see(vault, now).findings.map(findingKey); } catch (e) { return failed([FAILURE.checkUnfinished(why(e))]); }
    const id = newBranchId(vault, now);
    let b: Branch | undefined;
    try {
      b = makeBranch(vault, id, "harvest");
      // The harvest reads and writes the zone only through its own view of it, joined at its finish (SZ09).
      stageZone(zoneOf(vault, readSettings(vault)), b.tree);
    } catch (e) {
      if (b) dropBranch(vault, b);
      return failed([FAILURE.couldNotStart(why(e))]);
    }
    writeRecord(vault, {
      ...b, started: now.toISOString(), limitMinutes: readSettings(vault).harvestTimeLimitMinutes,
      conversation, point, until: now.toISOString(), findings: keys, outstanding: [], unclear: [],
    });
    return { id, tree: b.tree, around };
  });
  if ("status" in made) return made;

  const rules = readRules(made.tree);
  const text = `${HARVEST_STEPS}\n## This harvest\n\n- Harvest: ${made.id}\n- ${HARVEST_WORDS.reading(point, model)}\n\n## What the person undid\n\n${undoList(made.tree, point)}\n\n## The Vault Rules\n\n${rules}`;
  return { status: "started", harvest: { vault, id: made.id }, tree: made.tree, text, rules, rulesStamp: rulesStamp(rules), point, model, around: made.around };
}

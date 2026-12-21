import { serviceBun } from "../service-bun.ts";
import { stopRecoveredEngine } from "../engines/processes.ts";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { RECEIPTS, runTurn, type TurnDeps, type TurnResult } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { isEffortRefusal } from "../engines/efforts.ts";
import { homeAt, linkFree, personFolder, vaultPath } from "../home.ts";
import { coreCommand } from "../prerequisites.ts";
import { runProgram } from "../runner.ts";
import { line } from "../text/catalog.ts";
import { CORE_MS, coreEnv } from "../zone/core.ts";
import { QUIET_HARVEST, receiptsTaken } from "../zone/receipts.ts";
import type { Harvester } from "./harvest.ts";
import type { HarvestFailure } from "./posts.ts";
import { readSettings } from "../settings/settings.ts";
import { openRecord, recordLeft, registerOwner, survivor } from "./cutoff.ts";
import { processMayRun } from "./jobs.ts";
import { presetId } from "../engines/presets.ts";
import { raiseWarning, settleWarnings } from "../store/store.ts";

// Recovery uses the same Core cleanup as a live run, after its process group is gone.
type HarvestDeps = Pick<TurnDeps, "home" | "programs" | "clock" | "work" | "hub">;

const TALK = "harvest-talk.json";

interface Receipt { action: string; id: string; status: string; notes?: { title: string }[]; reasons?: string[] }

/**
 * Core's failure reasons as the Hub names them, by how Core's answer begins each one, with whether trying again can fix
 * it (HV22 HV36). What follows Core's colon is the notes or saves it names, a refused save with why Core refused it, so
 * the chat, the Board's error and the log all say why; the rest of Core's words go to the log.
 */
const CORE_REASONS: [string, HarvestFailure["key"], string | null, boolean][] = [
  ["it could not save:", "harvestWhyUnsaved", "what", true],
  ["a save failed and was not redone:", "harvestWhyUnsaved", "what", true],
  ["something changed the same lines meanwhile:", "harvestWhySameLines", "notes", true],
  ["its branch changed after the finish step", "harvestWhyVaultChanged", null, true],
  ["Vault Check could not finish", "harvestWhyCheck", null, false],
  ["it ran past", "harvestWhyPastLimit", "time", false],
  ["its notes had problems:", "harvestWhyProblems", "problems", false],
  ["its notes could not be written:", "harvestWhyUnwritten", "notes", false],
];

/** The Hub's reason for Core's failed finish: the first that needs a person, else the first; one Core names no other way tries again. */
function coreFailure(reasons: string[]): HarvestFailure {
  const named = reasons.map((r): HarvestFailure => {
    const hit = CORE_REASONS.find(([start]) => r.startsWith(start));
    if (!hit) return { key: "harvestWhyNoFinish", again: true };
    const [start, key, slot, again] = hit;
    return { key, ...(slot ? { slots: { [slot]: r.slice(start.length).trim() } } : {}), again };
  });
  return named.find((f) => !f.again) ?? named[0] ?? { key: "harvestWhyNoFinish", again: true };
}

function receipts(d: HarvestDeps, folder: string): Receipt[] {
  const file = join(folder, RECEIPTS);
  if (linkFree(dirname(d.work), file, "file") !== "ok") return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((text) => {
    const r = JSON.parse(text).harvest;
    return r && typeof r.id === "string" && typeof r.action === "string" ? [r as Receipt] : [];
  });
}

/** An unfinished harvest is failed by Core after the engine has ended, so only Core drops its branch (HV22 HV33). */
async function abandon(d: HarvestDeps, person: number, folder: string, id: string): Promise<void> {
  const stop = new AbortController();
  const late = d.clock.every(CORE_MS, () => stop.abort());
  try {
    const command = coreCommand(d.programs, d.hub.bun);
    if (!command) return;
    const env = await coreEnv(d, person, stop.signal, true);
    if ("refused" in env) return;
    const messages = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "imprnt-hub", version: "0.0.0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "harvest", arguments: { action: "finish", harvest: id, unsaved: [line("harvestInterrupted")] } } },
    ];
    await runProgram([...command, "mcp", "--vault", vaultPath(d.home, person), "--receipts", join(folder, RECEIPTS)], {
      env, cwd: personFolder(d.home, person), clock: d.clock, withinMs: CORE_MS, signal: stop.signal,
      input: messages.map((m) => JSON.stringify(m)).join("\n") + "\n",
    });
  } finally { late(); }
}

/** A stopped run's branch is gone before its receipt and working folder can go (HV18 HV22). */
async function settle(d: HarvestDeps, chat: { id: number; person: number }, folder: string, quiet = false): Promise<boolean> {
  if (linkFree(dirname(d.work), folder) !== "ok") return false;
  const pending = (rows: Receipt[]) => rows.filter((r) => r.action === "start" && !rows.some((f) => f.action === "finish" && f.id === r.id));
  for (const r of pending(receipts(d, folder))) await abandon(d, Number(chat.person), folder, r.id);
  if (pending(receipts(d, folder)).length) return false;
  // The usual write-report path supplies Show changes and Undo for the actual Core commits (HV13 X32).
  if (!receiptsTaken(d.home, folder, Number(chat.id), `${quiet ? QUIET_HARVEST : "harvest"}-${crypto.randomUUID()}`)) return false;
  rmSync(folder, { recursive: true, force: true });
  return true;
}

/** Production harvest, called inside compact's login gate and admitted job; Core alone decides whether it saved (HV20). */
export function coreHarvester(d: TurnDeps): Harvester {
  return { async run(chat, setup, signal, talk, job, quiet) {
    // A previous Hub process may have ended with Core's branch still open. Only this chat's harvest folders belong
    // here; ordinary turn folders and the folders of other chats are left to their own lifecycle (HV18 CH23).
    if (linkFree(dirname(d.work), d.work) === "ok") for (const name of readdirSync(d.work).filter((n) => n.startsWith(`${chat.id}-`))) {
      const old = join(d.work, name);
      if (linkFree(dirname(d.work), join(old, TALK), "file") === "ok" && !(await settle(d, chat, old))) return { ok: false, saved: [], why: "harvestFailed" };
    }
    if (job === undefined) throw new Error("HARVEST_JOB: a harvest needs its admitted job");
    const record = await openRecord(d.sql, { owner: "harvest", message: null, chat: Number(chat.id), job,
      machine: chat.machine, at: d.clock.now(), preset: setup.preset, presetId: presetId(setup.preset), model: setup.model });
    const stop = new AbortController();
    const ended = AbortSignal.any([signal, stop.signal]);
    const started = d.clock.now().getTime();
    let heard = started;
    // HV15: the silence stop and the time limit, the chat's own longer one where it set one. The engine's actual events
    // renew the silence deadline.
    const s = readSettings(d.home.settings).settings;
    const silence = s.harvestSilence;
    const limit = Math.max(s.harvestLimit, chat.harvest_limit ?? 0);
    let stopped: HarvestFailure | null = null;
    const late = d.clock.every(1000, () => {
      const now = d.clock.now().getTime();
      if (now - started >= limit * 60_000) stopped ??= { key: "harvestWhyPastLimit", slots: { time: line("timeMinutes", { count: limit }) }, again: false };
      else if (now - heard >= silence * 60_000) stopped ??= { key: "harvestWhySilent", slots: { time: line("timeMinutes", { count: silence }) }, again: true };
      if (stopped) stop.abort();
    });
    let folder: string | null = null;
    let result: TurnResult | null = null;
    try {
      result = await runTurn(d, {
        preset: setup.preset, model: setup.model, login: setup.login, person: String(chat.person),
        vault: vaultPath(d.home, Number(chat.person)), readsFor: Number(chat.id), harvest: true, job, record, signal: ended,
        prompt: line("agentHarvest", { conversation: String(chat.id), model: setup.model, file: TALK }),
      }, DRIVERS[setup.preset.engine], () => { heard = d.clock.now().getTime(); }, (dir) => {
        folder = dir;
        if (linkFree(dirname(d.work), join(dir, TALK), "file") !== "absent") throw new Error("HARVEST_TALK: the conversation file is not new");
        writeFileSync(join(dir, TALK), JSON.stringify(talk.map(({ source, ...words }) => words)), { flag: "wx", mode: 0o600 });
      });
      const records = folder ? receipts(d, folder) : [];
      const starts = records.filter((r) => r.action === "start" && r.status === "started");
      const finishes = records.filter((r) => r.action === "finish");
      const saved = starts.length === 1 && finishes.length === 1 && finishes[0]!.id === starts[0]!.id && finishes[0]!.status === "saved" && !ended.aborted;
      const reason = result.reason === null ? null : String(result.reason);
      const effort = isEffortRefusal(reason);
      // Code names the reason from what it saw and Core's result, never the model's words (HV20 HV22 HV36).
      const failure: HarvestFailure | undefined = saved ? undefined
        : stopped ?? (reason === line("turnNoCore") ? { key: "harvestWhyNoCore", again: false }
          : effort || (!starts.length && result.ended === "failed") ? { key: "harvestWhyRefused", again: false }
          : finishes.at(-1)?.reasons?.length ? coreFailure(finishes.at(-1)!.reasons!)
          : starts.length || result.ended === "answered" ? { key: "harvestWhyNoFinish", again: true } : { key: "harvestWhyCut", again: true });
      const said = [reason, ...(finishes.at(-1)?.reasons ?? [])].filter(Boolean).join("; ");
      return { ok: saved, saved: saved ? (finishes[0]!.notes ?? []).map((n) => n.title) : [],
        refused: result.refused, windows: result.windows, keyRevision: result.keyRevision, ...(failure ? { failure, said } : {}),
        // Its engine's refusal of the effort is named where the harvest's failure is told (EN25).
        why: saved ? undefined : effort ? "effort" : "harvestFailed" };
    } finally {
      late();
      try {
        const settled = !folder || linkFree(dirname(d.work), folder) === "absent" || await settle(d, chat, folder, quiet);
        await d.sql`update turn_records set ended = 'over', decided = ${settled ? "harvest" : null},
                    folder = ${settled ? null : folder && basename(folder)}, unsettled = null where id = ${record}`;
      } finally { recordLeft(record); }
    }
  } };
}

registerOwner("harvest", {
  async decide(d, rec, mayRun) {
    const chat = (await d.sql`select id, person, name from chats where id = ${rec.chat}` as { id: number; person: number; name: string }[])[0];
    if (!chat) return;
    if (mayRun) {
      const group = survivor(await d.boot(), rec);
      if (group !== null) {
        if (!(await stopRecoveredEngine(d.sql, d.machine, rec.boot!, group, { job: rec.job, record: Number(rec.id) }))) return;
      }
      // An unknown boot or missing PID is not evidence that the old writer ended (HV16 HV18).
      if (group === null || processMayRun(group)) {
        await raiseWarning(d.sql, d.machine, { kind: "harvest-running", subject: String(chat.id), what: { key: "harvestStillRunning", slots: { chat: chat.name } }, todo: { key: "harvestWait" }, facts: [] }, d.clock.now());
        return;
      }
      await d.sql`update turn_records set ended = 'cut', shown = null where id = ${rec.id}`;
    }
    const home = homeAt(dirname(d.settingsFile));
    const deps: HarvestDeps = { home, work: d.work, clock: d.clock, programs: d.programs ?? { path: "", home: home.root }, hub: { bun: d.bun ?? serviceBun(d.programs?.path ?? ""), cli: "" } };
    if (rec.folder) {
      if (basename(rec.folder) !== rec.folder || !rec.folder.startsWith(`${chat.id}-`)) return;
      const folder = join(d.work, rec.folder);
      if (linkFree(dirname(d.work), folder) !== "absent" && !(await settle(deps, chat, folder))) return;
    }
    await d.sql`update turn_records set decided = 'harvest', folder = null, unsettled = null where id = ${rec.id}`;
    await settleWarnings(d.sql, d.machine, ["harvest-running"], [], d.clock.now(), String(chat.id));
  },
  async choose() { /* A failed harvest retries through the original compact request. */ },
  async retire(d, rec) { await d.sql`update turn_records set decided = 'harvest', folder = null, unsettled = null where id = ${rec.id}`; },
  async question() { return { shows: "", what: "" }; },
});

import type { TurnEvent } from "../../engines/driver.ts";
import type { Agents } from "../../engines/presets.ts";
import { cleaned } from "../../chat/cards.ts";
import { LIVE, STAGES } from "../../councils/councils.ts";
import type { CouncilItem } from "../../councils/board.ts";
import { time, type Page } from "../html.ts";
import { REFRESH, STATES, costWords, inputWords, isLive, setupWords, usageWords, type JobItem, type WorkerItem, type WorkersData } from "../workers.ts";
import { ln, press } from "./kit.ts";
import type { Fact, WorkerView, WorkersView, WorkRow, WorkState } from "./types.ts";

// Workers as data (WK15 WK16 WK17 BD52 BD53): the same rows the page draws, as values, with the page's own Stop and
// Finish. Every text a worker or its engine wrote goes through the cards' redaction, as on the page (X27).

const iso = (at: Date | null | undefined) => (at ? new Date(at).toISOString() : null);

function workerRow(page: Page, a: Agents, w: WorkerItem): WorkRow {
  return {
    id: `worker:${w.id}`, kind: "worker", worker: Number(w.id), task: w.task, chatId: Number(w.chat), chat: w.chat_name, setup: setupWords(a, w), machine: w.machine_name,
    state: w.state, stateLine: ln(page, STATES[w.state]), startedAt: iso(w.started_at), ...(isLive(w) ? {} : { endedAt: iso(w.ended_at) }),
    cost: w.cost === null ? null : Number(w.cost), tokens: { input: Math.round(w.input ?? 0), output: Math.round(w.output ?? 0) },
    controls: isLive(w) ? [press("stop", ln(page, "chatStop"), `/workers/${w.id}/stop`, {}, "quiet")] : [],
  };
}

/** A worker's or council's job with no worker of its own yet, as the page lists it with its Stop (BD52 BD53). */
const jobRow = (page: Page, j: JobItem): WorkRow => ({
  id: `job:${j.id}`, kind: j.kind === "council" ? "council" : "worker", task: j.label, chatId: Number(j.chat_id), chat: j.chat,
  state: "working", startedAt: null, controls: [press("stop", ln(page, "chatStop"), `/jobs/${j.id}/stop`, {}, "quiet")],
});

/** A council's stage as a worker's state: a live one works, an ended one is done or stopped. */
const councilState = (k: CouncilItem): WorkState => (LIVE.includes(k.state) ? "working" : k.state === "stopped" ? "stopped" : "done");

function councilRow(page: Page, k: CouncilItem): WorkRow {
  const live = LIVE.includes(k.state);
  return {
    id: `council:${k.id}`, kind: "council", task: k.label, chatId: Number(k.chat), chat: k.chat_name,
    state: councilState(k), stateLine: ln(page, STAGES[k.state]), startedAt: iso(k.started_at), ...(live ? {} : { endedAt: iso(k.done_at) }),
    controls: [
      ...(live ? [press("stop", ln(page, "chatStop"), `/councils/${k.id}/stop`, {}, "quiet")] : []),
      ...(k.state === "stuck" ? [press("finish", ln(page, "buttonFinish"), `/councils/${k.id}/finish`, {}, "quiet")] : []),
    ],
  };
}

export function workersView(page: Page, d: WorkersData, a: Agents): WorkersView {
  const live = d.councils.filter((k) => LIVE.includes(k.state));
  const running = [...d.live.map((w) => workerRow(page, a, w)), ...d.jobs.map((j) => jobRow(page, j)), ...live.map((k) => councilRow(page, k))];
  const finished = [...d.finished.map((w) => workerRow(page, a, w)), ...d.councils.filter((k) => !LIVE.includes(k.state)).map((k) => councilRow(page, k))];
  return {
    type: "workers", path: "/workers", title: ln(page, "navWorkers"), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    // The page reads itself again while anything on it runs.
    ...(running.length ? { refresh: REFRESH } : {}),
    ...(running.length || finished.length ? {} : { empty: ln(page, "noWorkers") }),
    running, finished,
  };
}

/** A worker's own page as data: its facts in the page's order, its commands, its result or why it has none, and what its engine reported. */
export function workerView(page: Page, w: WorkerItem, a: Agents): WorkerView {
  const live = isLive(w);
  const notRecorded = ln(page, "notRecorded");
  const at = (id: string, label: Parameters<typeof ln>[1], when: Date | null): Fact =>
    when ? { id, label: ln(page, label), value: time(page, new Date(when)), at: new Date(when).toISOString() } : { id, label: ln(page, label), value: notRecorded, missing: true };
  const tools = (w.events ?? []).filter((e): e is Extract<TurnEvent, { kind: "tool" }> => e.kind === "tool");
  return {
    type: "worker", path: `/workers/${w.id}`, title: w.task, zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    ...(live ? { refresh: REFRESH } : {}),
    row: workerRow(page, a, w),
    facts: [
      { id: "name", label: ln(page, "workerFactName"), value: w.name },
      { id: "chat", label: ln(page, "workerFactChat"), value: w.chat_name },
      { id: "setup", label: ln(page, "workerFactSetup"), value: setupWords(a, w) },
      { id: "machine", label: ln(page, "workerFactMachine"), value: w.machine_name },
      { id: "cost", label: ln(page, "workerFactCost"), value: costWords(w), amount: w.cost === null ? null : Number(w.cost) },
      { id: "tokens", label: ln(page, "workerFactTokens"), value: usageWords(w) },
      at("started", "workerFactStarted", w.started_at),
      ...(live ? [] : [at("ended", "workerFactEnded", w.ended_at)]),
    ],
    commands: tools.map((c) => { const input = inputWords(c.input); return { name: c.name, ...(input ? { input: input.whole } : {}) }; }),
    ...(w.result ? { result: String(cleaned(w.result)) } : {}),
    ...(!w.result && w.reason ? { why: String(cleaned(w.reason)) } : {}),
    reported: (w.reported_events ?? []).map((e) => JSON.stringify(cleaned(e))),
  };
}

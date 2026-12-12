import type { SQL } from "bun";
import type { TurnEvent } from "../engines/driver.ts";
import { findPreset, presetName, type Agents, type Preset } from "../engines/presets.ts";
import { cleaned } from "../chat/cards.ts";
import { line, type LineKey } from "../text/catalog.ts";
import type { WorkerRow } from "../workers/workers.ts";
import { esc, layout, layoutNamed, t, time, type Page } from "./html.ts";
import { councilsData, councilsSection, type CouncilItem } from "../councils/board.ts";

// The Board's Workers page and each worker's own page (WK15 WK16 WK17 WK33): the live workers with their chat, task,
// setup, machine, state and cost, each with Stop; the finished ones apart, folded, each with its usage and the commands
// it ran; and on a worker's page its result or why it has none, every command with its input, and everything its engine
// reported, the commands' output among it, each through the cards' redaction, its result too, so no key, token or
// password shows (X27).
// Stop is the only control, and it needs no agent.

const STATES: Record<WorkerRow["state"], LineKey> = { waiting: "workerStateWaiting", working: "workerStateWorking", done: "workerStateDone", failed: "workerStateFailed", stopped: "workerStateStopped" };

export interface WorkerItem extends WorkerRow { chat_name: string; cost: number | null; input: number | null; output: number | null; events: TurnEvent[] | null; ran_preset: Preset | null }

/** A council's or another job's Stop, for a job with no worker of its own (BD52 BD53). */
export interface JobItem { id: number; kind: string; label: string; chat: string }

export interface WorkersData { live: WorkerItem[]; finished: WorkerItem[]; jobs: JobItem[]; councils: CouncilItem[] }

const ITEM = `select w.*, c.name as chat_name, r.events, r.preset as ran_preset,
                (select sum(cost)::float8 from turns t where t.worker = w.id) as cost,
                (select sum(input_tokens)::float8 from turns t where t.worker = w.id) as input,
                (select sum(output_tokens)::float8 from turns t where t.worker = w.id) as output
              from workers w join chats c on c.id = w.chat left join turn_records r on r.id = w.record`;

export async function workersData(sql: SQL): Promise<WorkersData> {
  // A council's seats show only inside their council, never as workers of their own (WK15 CO36).
  const live = await sql.unsafe(`${ITEM} where w.state in ('waiting', 'working') and w.council is null order by w.id`) as WorkerItem[];
  const finished = await sql.unsafe(`${ITEM} where w.state in ('done', 'failed', 'stopped') and w.council is null order by w.ended_at desc, w.id desc limit 100`) as WorkerItem[];
  // A council is stopped here too; a council seat shows only inside its council (BD53 WK15).
  const jobs = await sql`select j.id, j.kind, j.label, c.name as chat from jobs j join chats c on c.id = j.chat
                         where j.kind in ('worker', 'council') and j.stopped_at is null and not exists (select 1 from workers w where w.job = j.id) order by j.id` as JobItem[];
  return { live, finished, jobs, councils: await councilsData(sql) };
}

export async function workerData(sql: SQL, id: number): Promise<WorkerItem | null> {
  return (await sql.unsafe(`${ITEM} where w.id = $1 and w.council is null`, [id]) as WorkerItem[])[0] ?? null;
}

const button = (page: Page, action: string, key: LineKey) => `<form method="post" action="${action}"><button type="submit">${t(page, key)}</button></form>`;

/**
 * The setup a worker runs on, or ran on, in words: the one its run recorded, its chat's effort and its person's
 * fallback included (WK36); else the one it was started on, while the settings hold it (X03).
 */
const setupWords = (a: Agents, w: WorkerItem) => { const p = w.ran_preset ?? findPreset(a, w.preset); return p ? presetName(p) : line("workerSetupGone"); };

/** Its cost as a person reads it: the slot of a line that escapes it once. */
const costWords = (w: WorkerItem) => (w.cost === null ? line("workerNoCost") : line("costWeek", { amount: Number(w.cost).toFixed(2) }));

/** The commands a worker ran, each with what it was given, as its engine reported them (WK16 WK17). */
function commands(page: Page, w: WorkerItem): string {
  const tools = (w.events ?? []).filter((e): e is Extract<TurnEvent, { kind: "tool" }> => e.kind === "tool");
  if (!tools.length) return `<p>${t(page, "workerNoCommands")}</p>`;
  return `<ul>${tools.map((c) => `<li><code>${esc(c.name)}</code> <code>${esc(JSON.stringify(cleaned(c.input ?? {})))}</code></li>`).join("")}</ul>`;
}

function row(page: Page, a: Agents, w: WorkerItem): string {
  const head = `<a href="/workers/${w.id}">${t(page, "workerRow", { name: w.name, chat: w.chat_name, task: w.task })}</a>`;
  const facts = t(page, "workerFacts", { setup: setupWords(a, w), machine: w.machine, state: line(STATES[w.state]), cost: costWords(w) });
  return `${head}<p>${facts}</p>`;
}

export function workersPage(page: Page, d: WorkersData, a: Agents, notice?: string): string {
  const live = [
    ...d.live.map((w) => `<li>${row(page, a, w)}${button(page, `/workers/${w.id}/stop`, "chatStop")}</li>`),
    ...d.jobs.map((j) => `<li><p>${t(page, "workerItem", { job: j.label, chat: j.chat })}</p>${button(page, `/jobs/${j.id}/stop`, "chatStop")}</li>`),
  ];
  const councils = councilsSection(page, d.councils, a);
  const told = notice ? `<p>${esc(notice)}</p>` : "";
  // A press's outcome shows even when nothing is left to list (X19).
  if (!live.length && !d.finished.length && !councils) return layout(page, "navWorkers", `${told}<p>${t(page, "noWorkers")}</p>`);
  const usage = (w: WorkerItem) => t(page, "workerUsage", { input: w.input ?? 0, output: w.output ?? 0 });
  const finished = d.finished.map((w) => `<li>${row(page, a, w)}<p>${usage(w)}</p>${commands(page, w)}</li>`).join("");
  return layout(page, "navWorkers", told +
    `<h2>${t(page, "workersLive")}</h2>${live.length ? `<ul>${live.join("")}</ul>` : `<p>${t(page, "workersNoneLive")}</p>`}` +
    (finished ? `<details><summary>${t(page, "workersFinished")}</summary><ul>${finished}</ul></details>` : "") + councils);
}

/** A worker's own page: its result or why it has none, its commands, and everything its engine reported (WK17). */
export function workerPage(page: Page, w: WorkerItem, a: Agents, notice?: string): string {
  const live = w.state === "waiting" || w.state === "working";
  const result = w.result
    ? `<h2>${t(page, "workerResultHeading")}</h2><p>${esc(String(cleaned(w.result)))}</p>`
    : `<h2>${t(page, "workerResultHeading")}</h2><p>${t(page, "workerNoResult")}</p>` + (w.reason ? `<h2>${t(page, "workerWhyHeading")}</h2><p>${esc(w.reason)}</p>` : "");
  const reported = (w as WorkerItem & { reported_events?: unknown[] }).reported_events ?? [];
  const raw = reported.length ? `<details><summary>${t(page, "workerReportedHeading")}</summary><ul>${reported.map((e) => `<li><code>${esc(JSON.stringify(cleaned(e)))}</code></li>`).join("")}</ul></details>` : "";
  const when = w.ended_at ? `<p>${esc(time(page, new Date(w.ended_at)))}</p>` : "";
  return layoutNamed(page, w.name,
    (notice ? `<p>${esc(notice)}</p>` : "") + row(page, a, w) + when + (live ? button(page, `/workers/${w.id}/stop`, "chatStop") : "") +
    result + `<h2>${t(page, "workerCommandsHeading")}</h2>${commands(page, w)}${raw}`);
}

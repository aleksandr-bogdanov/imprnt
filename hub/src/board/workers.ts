import type { SQL } from "bun";
import type { TurnEvent } from "../engines/driver.ts";
import { findPreset, presetName, type Agents, type Preset } from "../engines/presets.ts";
import { cleaned } from "../chat/cards.ts";
import { line, type LineKey } from "../text/catalog.ts";
import type { WorkerRow } from "../workers/workers.ts";
import { esc, layout, layoutNamed, t, time, toast, kv, dot, type Page } from "./html.ts";
import { councilsData, councilsSection, type CouncilItem } from "../councils/board.ts";
import { LIVE } from "../councils/councils.ts";

// The Board's Workers page and each worker's own page (WK15 WK16 WK17 WK33): the live workers with their chat, task,
// setup, machine, state and cost, each with Stop; the finished ones apart, folded, each with its usage and the commands
// it ran; and on a worker's page its result or why it has none, every command with its input, and everything its engine
// reported, the commands' output among it, each through the cards' redaction, its result too, so no key, token or
// password shows (X27).
// Stop is the only control, and it needs no agent: one press, as an emergency button is (BD52 BD53).

export const STATES: Record<WorkerRow["state"], LineKey> = { waiting: "workerStateWaiting", working: "workerStateWorking", done: "workerStateDone", failed: "workerStateFailed", stopped: "workerStateStopped" };

/** The state as its dot shows it: only a worker at work moves; done is a still teal, failed is ink. */
const DOTS: Record<WorkerRow["state"], string> = { waiting: dot("idle"), working: dot("on"), done: `<span class="dot ok" aria-hidden="true"></span>`, failed: dot("bad"), stopped: dot("idle") };

export interface WorkerItem extends WorkerRow { chat_name: string; machine_name: string; cost: number | null; input: number | null; output: number | null; events: TurnEvent[] | null; ran_preset: Preset | null; reported_events?: unknown[] }

/** A council's or another job's Stop, for a job with no worker of its own (BD52 BD53). */
export interface JobItem { id: number; kind: string; label: string; chat: string; chat_id: number }

export interface WorkersData { live: WorkerItem[]; finished: WorkerItem[]; jobs: JobItem[]; councils: CouncilItem[] }

const ITEM = `select w.*, c.name as chat_name, coalesce((select name from machines m where m.machine = w.machine), w.machine) as machine_name, r.events, r.preset as ran_preset,
                (select sum(cost)::float8 from turns t where t.worker = w.id) as cost,
                (select sum(input_tokens)::float8 from turns t where t.worker = w.id) as input,
                (select sum(output_tokens)::float8 from turns t where t.worker = w.id) as output
              from workers w join chats c on c.id = w.chat left join turn_records r on r.id = w.record`;

export async function workersData(sql: SQL): Promise<WorkersData> {
  // A council's seats show only inside their council, never as workers of their own (WK15 CO36).
  const live = await sql.unsafe(`${ITEM} where w.state in ('waiting', 'working') and w.council is null order by w.id`) as WorkerItem[];
  const finished = await sql.unsafe(`${ITEM} where w.state in ('done', 'failed', 'stopped') and w.council is null order by w.ended_at desc, w.id desc limit 100`) as WorkerItem[];
  // A council is stopped here too; a council seat shows only inside its council (BD53 WK15).
  const jobs = await sql`select j.id, j.kind, j.label, c.name as chat, c.id as chat_id from jobs j join chats c on c.id = j.chat
                         where j.kind in ('worker', 'council') and j.stopped_at is null and not exists (select 1 from workers w where w.job = j.id) order by j.id` as JobItem[];
  return { live, finished, jobs, councils: await councilsData(sql) };
}

export async function workerData(sql: SQL, id: number): Promise<WorkerItem | null> {
  const [w] = await sql.unsafe(`${ITEM} where w.id = $1 and w.council is null`, [id]) as WorkerItem[];
  if (!w) return null;
  return { ...w, reported_events: (await sql`select event from worker_events where worker = ${id} order by id` as { event: unknown }[]).map((r) => r.event) };
}

const button = (page: Page, action: string, key: LineKey) => `<form method="post" action="${action}"><button type="submit" class="quiet">${t(page, key)}</button></form>`;

/**
 * Seconds after which a page with something running reads itself again; never after a press, whose address is a POST's.
 * A read closes every fold, so it comes seldom enough to read a fold opened in between, as on Chats.
 */
export const REFRESH = 20;

/** One shimmer per screen (the one label that is live): the first caller that asks gets it. */
export function shimmerOnce(): () => string {
  let spent = false;
  return () => { if (spent) return ""; spent = true; return " working"; };
}

/** A slot's value drawn with markup around it, the words around it still the catalog's line. */
const MARK = "\u0001";
function marked(page: Page, key: LineKey, slots: Record<string, string | number>, slot: string, wrap: (value: string) => string): string {
  return t(page, key, { ...slots, [slot]: MARK }).replace(MARK, wrap(esc(String(slots[slot]))));
}

/**
 * The setup a worker runs on, or ran on, in words: the one its run recorded, its chat's effort and its person's
 * fallback included (WK36); else the one it was started on, while the settings hold it (X03).
 */
export const setupWords = (a: Agents, w: WorkerItem) => { const p = w.ran_preset ?? findPreset(a, w.preset); return p ? presetName(p) : line("workerSetupGone"); };

/** Its cost as a person reads it: the slot of a line that escapes it once. */
export const costWords = (w: WorkerItem) => (w.cost === null ? line("workerNoCost") : line("workerCostShort", { amount: Number(w.cost).toFixed(2) }));

/** Its tokens in and out as a person reads them. */
export const usageWords = (w: WorkerItem) => line("workerUsage", { input: Math.round(w.input ?? 0).toLocaleString("en-GB"), output: Math.round(w.output ?? 0).toLocaleString("en-GB") });

/** A command's input as a person reads it: one text field is just its text; anything else its redacted JSON (X27). */
export function inputWords(input: Record<string, unknown> | undefined): { line: string; whole: string } | null {
  if (!input || !Object.keys(input).length) return null;
  const shown = cleaned(input) as Record<string, unknown>;
  const only = Object.values(shown);
  if (only.length === 1 && typeof only[0] === "string") return { line: only[0], whole: only[0] };
  return { line: JSON.stringify(shown), whole: JSON.stringify(shown, null, 2) };
}

export const isLive = (w: WorkerItem) => w.state === "waiting" || w.state === "working";

/** An input short enough to read on its line; a longer one folds under the command's name. */
const SHORT_INPUT = 140;

/**
 * The commands a worker ran, in order, each with what it was given, as its engine reported them (WK16 WK17): a run's
 * trail, the last one running while the worker works. What each returned is in the engine's own report, shaped by its
 * engine, so it is shown there whole rather than guessed per command.
 */
function commands(page: Page, w: WorkerItem, shimmer?: () => string): string {
  const tools = (w.events ?? []).filter((e): e is Extract<TurnEvent, { kind: "tool" }> => e.kind === "tool");
  if (!tools.length) return `<p class="soft">${t(page, "workerNoCommands")}</p>`;
  const live = w.state === "working";
  const steps = tools.map((c, i) => {
    const running = live && i === tools.length - 1;
    const input = inputWords(c.input);
    const name = `<span class="tool${running && shimmer ? shimmer() : ""}">${esc(c.name)}</span>`;
    const body = !input ? name
      : input.line.length <= SHORT_INPUT ? `${name} <code class="in">${esc(input.line)}</code>`
      : `<details class="more cmd"><summary>${name} <span class="cut mono">${esc(input.line.slice(0, 60))}</span></summary><pre>${esc(input.whole)}</pre></details>`;
    return `<li data-state="${running ? "running" : "done"}"${running ? ` aria-current="step"` : ""}>${body}</li>`;
  });
  return `<ol class="trail cmds">${steps.join("")}</ol>`;
}

/**
 * A worker's two lines: its task, then its chat, its name (which its chat's lines call it by), setup, machine, state and
 * cost, the state with its dot.
 */
function row(page: Page, a: Agents, w: WorkerItem, shimmer?: () => string): string {
  const head = `<a class="wk-title" href="/workers/${w.id}">${esc(w.task)}</a>`;
  const live = w.state === "working" && shimmer ? shimmer() : "";
  const facts = marked(page, "workerLine", { chat: w.chat_name, name: w.name, setup: setupWords(a, w), machine: w.machine_name, state: line(STATES[w.state]), cost: costWords(w) }, "state", (v) => `<span class="wk-state${live}">${v}</span>`);
  return `${head}<p class="wk-facts">${DOTS[w.state]}${facts}</p>`;
}

/** The count beside a list's label: "1 worker running", "3 workers running". */
const runningWords = (page: Page, n: number) => (n === 1 ? t(page, "workersRunningOne") : t(page, "workersRunningMany", { n }));

/**
 * The Workers page. The finished workers and ended councils sit in a fold that opens by its own address, so a page that
 * reads itself again keeps it shut, and the page opened on it reads itself never: what is finished does not move.
 */
export function workersPage(page: Page, d: WorkersData, a: Agents, notice?: string, open = false): string {
  if (notice) toast(page, esc(notice), notice === line("jobStopNotSent") || notice === line("councilFinishNotStarted") || notice === line("workersUnreadable"));
  const shimmer = shimmerOnce();
  const live = [
    ...d.live.map((w) => `<li class="wk" data-state="${w.state}">${row(page, a, w, shimmer)}<div class="actions">${button(page, `/workers/${w.id}/stop`, "chatStop")}</div></li>`),
    ...d.jobs.map((j) => `<li class="wk" data-state="working"><p class="wk-title">${t(page, "workerItem", { job: j.label, chat: j.chat })}</p><div class="actions">${button(page, `/jobs/${j.id}/stop`, "chatStop")}</div></li>`),
  ];
  const liveCouncils = d.councils.filter((k) => LIVE.includes(k.state));
  const councils = councilsSection(page, liveCouncils, a, shimmer);
  const ended = councilsSection(page, d.councils.filter((k) => !LIVE.includes(k.state)), a);
  // A press's outcome shows even when nothing is left to list (X19).
  if (!live.length && !d.finished.length && !councils && !ended) return layout(page, "navWorkers", `<div class="empty-state"><p>${t(page, "noWorkers")}</p><p>${t(page, "workersAbout")}</p></div>`);
  const running = d.live.filter((w) => w.state === "working").length + d.jobs.length;
  const waiting = d.live.length - d.live.filter((w) => w.state === "working").length;
  const counts = [running ? `${dot("on")}${runningWords(page, running)}` : "", waiting ? `<span>${t(page, "workersWaitingCount", { n: waiting })}</span>` : ""].filter(Boolean);
  if (counts.length) page.aside = `<span class="wk-aside">${counts.join(`<span aria-hidden="true">·</span>`)}</span>`;
  // The list reads itself again while anything on it runs; it has nothing to type into (BD08).
  if ((d.live.length || d.jobs.length || liveCouncils.length) && !notice && !open) page.refresh = REFRESH;
  const usage = (w: WorkerItem) => esc(usageWords(w));
  const commandsFold = (w: WorkerItem) => {
    const n = (w.events ?? []).filter((e) => e.kind === "tool").length;
    if (!n) return `<p class="soft small">${t(page, "workerNoCommands")}</p>`;
    return `<details class="more"><summary>${n === 1 ? t(page, "workerCommandsOne") : t(page, "workerCommandsMany", { n })}</summary>${commands(page, w)}</details>`;
  };
  const finished = d.finished.map((w) => `<li class="wk" data-state="${w.state}">${row(page, a, w)}<p class="soft small">${usage(w)}</p>${commandsFold(w)}</li>`).join("");
  // The fold's title is a link: opened, it is the page's own address with the fold open; pressed again, the plain page.
  const toggle = `<a href="${open ? "/workers" : "/workers?finished=1#finished"}">${t(page, ended ? "workersFinishedAndCouncils" : "workersFinished")}</a>`;
  return layout(page, "navWorkers",
    `<section class="wk-live"><h2 class="lab"><span>${t(page, "workersLive")}</span></h2>` +
    (live.length ? `<ul class="cards wide wk-list">${live.join("")}</ul>` : `<p class="empty">${t(page, "workersNoneLive")}</p>`) + `</section>` + councils +
    (finished || ended ? `<div class="wk-finished" id="finished"><details${open ? " open" : ""}><summary>${toggle}</summary>` +
      (finished ? `<ul class="rows">${finished}</ul>` : "") + (ended ? `<div class="wk-ended">${ended}</div>` : "") + `</details></div>` : ""));
}

/** A result too long to read at a glance is cut where a line or a sentence ends, the rest one press away. */
const RESULT_CUT = 600;
function resultText(page: Page, text: string): string {
  if (text.length <= RESULT_CUT + 200) return `<div class="wk-result">${esc(text)}</div>`;
  const head = text.slice(0, RESULT_CUT);
  // At a line's end, else a sentence's, else a space, so no word is split.
  const cut = [head.lastIndexOf("\n"), head.lastIndexOf(". ") + 1, head.lastIndexOf(" ")].find((at) => at > RESULT_CUT / 2) ?? RESULT_CUT;
  return `<div class="wk-result">${esc(text.slice(0, cut))}</div><details class="more"><summary>${t(page, "workerResultMore")}</summary><div class="wk-result">${esc(text.slice(cut))}</div></details>`;
}

/** A worker's own page: its result or why it has none, its commands, and everything its engine reported (WK17). */
export function workerPage(page: Page, w: WorkerItem, a: Agents, notice?: string): string {
  const live = isLive(w);
  page.here = "/workers";
  page.crumb = `<a href="/workers">${t(page, "navWorkers")}</a>`;
  if (notice) toast(page, esc(notice), notice === line("jobStopNotSent") || notice === line("workersUnreadable"));
  page.aside = `<span class="wk-aside">${DOTS[w.state]}${t(page, STATES[w.state])}</span>`;
  // A worker's page reads itself again while it runs; its one button is Stop (BD08 BD52).
  if (live && !notice) page.refresh = REFRESH;
  const shimmer = shimmerOnce();
  const result = w.result
    ? `<section class="wk-sec"><h2>${t(page, "workerResultHeading")}</h2>${resultText(page, String(cleaned(w.result)))}</section>`
    : `<section class="wk-sec"><h2>${t(page, "workerResultHeading")}</h2><p class="soft">${t(page, live ? "workerNoResultYet" : "workerNoResult")}</p>` + (w.reason ? `<h2>${t(page, "workerWhyHeading")}</h2><p>${esc(String(cleaned(w.reason)))}</p>` : "") + `</section>`;
  const reported = w.reported_events ?? [];
  const raw = reported.length ? `<details class="more wk-raw"><summary>${t(page, "workerReportedHeading")}</summary><ol class="rows">${reported.map((e) => `<li><pre>${esc(JSON.stringify(cleaned(e)))}</pre></li>`).join("")}</ol></details>` : "";
  const when = (at: Date | null) => (at ? `<time>${esc(time(page, new Date(at)))}</time>` : `<span class="soft">${t(page, "notRecorded")}</span>`);
  const facts = kv([
    [t(page, "workerFactName"), esc(w.name)],
    [t(page, "workerFactChat"), `<a href="/chats/${Number(w.chat)}">${esc(w.chat_name)}</a>`],
    [t(page, "workerFactSetup"), esc(setupWords(a, w))],
    [t(page, "workerFactMachine"), esc(w.machine_name)],
    [t(page, "workerFactCost"), esc(costWords(w))],
    [t(page, "workerFactTokens"), esc(usageWords(w))],
    [t(page, "workerFactStarted"), when(w.started_at)],
    ...(live ? [] : [[t(page, "workerFactEnded"), when(w.ended_at)] as [string, string]]),
  ]);
  const side = `<div class="card wk-side">${facts}${live ? `<div class="actions">${button(page, `/workers/${w.id}/stop`, "chatStop")}</div>` : ""}</div>`;
  const main = `<div class="wk-main">${result}<section class="wk-sec"><h2>${t(page, "workerCommandsHeading")}</h2>${commands(page, w, shimmer)}${raw}</section></div>`;
  // The result first on a phone; beside the facts on a wide screen.
  return layoutNamed(page, w.task, `<div class="two wk-page">${main}${side}</div>`);
}

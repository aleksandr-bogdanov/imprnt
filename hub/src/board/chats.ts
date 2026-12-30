import { ln } from "./api/parts.ts";
import type { ChatRow as ChatRowView } from "./api/types.ts";
import { numberInput } from "./settings/fields.ts";
import { effectiveSetup } from "../logins/state.ts";
import type { SQL } from "bun";
import { runnerHealth } from "../machine.ts";
import { chooseSetup, renameBarred, renameRefusal, request } from "../chat/lifecycle.ts";
import { ENGINE_JOBS, stopFromBoard } from "../chat/jobs.ts";
import { compactionText, harvestModeOf, parseCompaction, readSettings, SETTINGS, type Settings } from "../settings/settings.ts";
import { engineName, resolveChange, setupOf, type Asked } from "../chat/setup.ts";
import { hubProgram, startOf, type PermissionRule } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { effortsOf, findPreset, modelsOf, presetFor, presetId, presetName, type Agents, type Preset } from "../engines/presets.ts";
import { vaultPath, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { join } from "node:path";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { ChatRow, HarvestMode } from "../chat/posts.ts";
import { keptRunning } from "../chat/turns.ts";
import { chatWaits } from "../slots/slots.ts";
import { card, dot, esc, field, fold, kv, lab, layout, t, time, type Page } from "./html.ts";
import { when } from "../logins/state.ts";
import { heldMessages, isAgentMessage, speakerOf } from "../messages/messages.ts";
import { talkText } from "../chat/harvest.ts";
import { attachmentLine, attachmentPath, type Attachment } from "./attachments.ts";

// The Board's Chats page and a chat's own page (BD26 to BD41 BD52 to BD59, CH20 CH41 CH53): every chat with its state
// and what it runs on, the archived ones only under Archived with Reopen, and on a chat's page its real setup, its
// history and slowest answers, its cost, and the buttons that work without the chat's agent. The Board makes, archives
// and deletes nothing: each press is a request the chats carry out, or a row of the chat changed in the store.

/** A held message between chats, as the Board lists it, with the id of the chat it waits for (AM17). */
export interface Held { from: string; chat: string; chatId?: number; until: Date | null; plan: string }

/** `ran_on` is the model the chat's last answer really ran on, as its turn recorded it (BD29). */
export interface ChatListRow extends ChatRow {
  person_name: string; server_name?: string | null; ran_on: string | null; answering?: boolean;
  /** A cut-off turn of it waits for its person's answer (CT20). */ cut_off?: boolean;
  /** The preset an open change of it moves it to, until the change is made (EN15 EN22). */ switching?: string | null;
  /** Its machine reports now; false when it has not reported within the in-touch window (X19). */ fresh?: boolean;
  /** Its machine's name, and whether it is an added machine rather than the main one. */ machine_name?: string | null; machine_kind?: string | null;
  /** A reopen or a reconnect of it is asked and not yet carried out (CH53). */ reopening?: boolean; reconnecting?: boolean;
  /** When its running answer, and its open change of setup, began. */ answering_since?: Date | null; switching_since?: Date | null;
  /** Its cost over the Spend period (BD58 LG17). */ cost?: ChatPageData["cost"];
}

const STATES: Record<string, LineKey> = { open: "stateOpen", making: "stateMaking", archiving: "stateArchiving", archived: "stateArchived", deleting: "stateDeleting" };
const platformName = (p: string) => line(p === "discord" ? "platformDiscord" : "platformTelegram");

/** What a chat runs on: the setup's name, then only what differs from it (BD29). */
export function runsOnNow(page: Page, a: Agents, c: ChatListRow): Pick<ChatRowView, "runsOn" | "runsOnMore" | "switching" | "engine" | "model" | "preset" | "effort" | "machine"> {
  const to = c.switching ? findPreset(a, c.switching) : undefined;
  const switching = to ? { switching: ln(page, "chatsSwitchingTo", { setup: presetName(to) }) } : {};
  const machine = c.machine_name ?? c.machine;
  const s = setupOf(a, c);
  if (!s) return { runsOn: ln(page, "chatRunsOnNothing"), runsOnMore: [], ...switching, engine: "", model: "", preset: "", machine };
  // A chat runs its preset whole; only the model its last answer named may differ, such as a newer version (EN03 EN28).
  const model = c.ran_on ?? s.model;
  return {
    runsOn: presetName(s.base),
    runsOnMore: [
      ...(model !== s.base.model ? [ln(page, "chatsRunsOnModel", { model })] : []),
      ...(c.machine_kind === "added" ? [ln(page, "chatsRunsOnMachine", { machine })] : []),
    ],
    ...switching,
    engine: engineName(s.preset.engine), model, preset: presetName(s.base), machine,
  };
}

function runsOn(page: Page, a: Agents, c: ChatListRow): string {
  const x = runsOnNow(page, a, c);
  const name = x.engine ? esc(x.runsOn) : `<span class="soft">${esc(x.runsOn)}</span>`;
  return name + (x.runsOnMore.length ? `<small class="sub">${esc(x.runsOnMore.join(", "))}</small>` : "") +
    (x.switching ? `<small class="sub">${esc(x.switching)}</small>` : "");
}

/**
 * A chat's state beyond its normal one, open and quiet or archived, as one kind and its words, the same on the Chats
 * list, a chat's page and in a program (BD70). The kinds are in the order the worst of several shows. A deleted
 * channel is a normal state, never one that needs a person: the chat keeps its agent and history, and its machine's
 * touch does not matter to it until it is reconnected.
 */
export type ChatStatusKind = "cutOff" | "outOfTouch" | "gone" | "held" | "answering" | "switching" | "reopening" | "reconnecting" | "paused" | "making" | "archiving" | "deleting";
export interface ChatStatus { kind: ChatStatusKind; key: LineKey; state: "bad" | "on" | "idle" }
const STATUS_WORDS: Record<ChatStatusKind, [LineKey, ChatStatus["state"]]> = {
  cutOff: ["stateCutOff", "bad"], outOfTouch: ["stateOutOfTouch", "bad"], gone: ["stateGone", "idle"], held: ["chatsHeldUntil", "idle"],
  answering: ["stateAnswering", "on"], switching: ["stateSwitching", "on"], reopening: ["stateReopening", "on"], reconnecting: ["stateReconnecting", "on"],
  paused: ["statePaused", "idle"], making: ["stateMaking", "idle"], archiving: ["stateArchiving", "idle"], deleting: ["stateDeleting", "idle"],
};

/** Every kind that holds for a chat, worst first; `held` is the earliest reset of a message held for it, null when its plan has not said when. */
export function chatStatuses(c: ChatListRow, held?: Date | null): ChatStatus[] {
  const open = c.state === "open";
  const holds: [ChatStatusKind, unknown][] = [
    ["cutOff", open && c.cut_off], ["outOfTouch", open && !c.gone_at && c.fresh === false], ["gone", c.gone_at], ["held", held !== undefined],
    ["answering", open && c.answering], ["switching", open && c.switching], ["reopening", c.reopening], ["reconnecting", c.reconnecting],
    ["paused", open && c.paused], ["making", c.state === "making"], ["archiving", c.state === "archiving"], ["deleting", c.state === "deleting"],
  ];
  return holds.filter(([, on]) => !!on).map(([kind]) => {
    const [key, state] = STATUS_WORDS[kind];
    return { kind, key: kind === "held" && held === null ? "chatsHeld" : key, state };
  });
}

/** The earliest reset of the messages held for each chat, null where a plan has not said when (AM17). */
export function heldFor(held: Held[]): Map<number, Date | null> {
  const out = new Map<number, Date | null>();
  for (const m of held) {
    if (m.chatId === undefined) continue;
    const was = out.get(m.chatId);
    out.set(m.chatId, was === undefined ? m.until : was === null || m.until === null ? (was ?? m.until) : (m.until < was ? m.until : was));
  }
  return out;
}

/** A chat's state as the Chats list words it: the worst kind, else its normal state's word (BD70). */
export function statusLine(c: ChatListRow, held: Map<number, Date | null>, zone: string): { line: string; state: ChatStatus["state"]; status: ChatStatus | null } {
  const until = held.get(Number(c.id));
  const status = chatStatuses(c, until).at(0) ?? null;
  if (!status) return { line: line(STATES[c.state] ?? "stateOpen"), state: "idle", status };
  return { line: line(status.key, until ? { time: when(until, zone) } : {}), state: status.state, status };
}

/** A chat's place in the list: what needs a person first, then what answers now, then the quiet ones. */
type Group = "needs" | "working" | "open" | "paused" | "changing";
const GROUPS: [Group, LineKey][] = [["needs", "chatsGroupNeeds"], ["working", "chatsGroupWorking"], ["open", "chatsGroupOpen"], ["paused", "chatsGroupPaused"], ["changing", "chatsGroupChanging"]];
// A chat that is not open, archived ones included, is never in a group of the live ones; a deleted channel needs no
// person. A paused or closing chat keeps its own group: nothing it waits for is answered until it is open and running again.
const groupOf = (c: ChatListRow): Group => c.state !== "open" ? "changing" : c.paused ? "paused" : c.switching ? "changing"
  : c.cut_off || (c.fresh === false && !c.gone_at) ? "needs" : c.answering ? "working" : "open";

/** A chat's state as one word with its dot: teal and breathing while it is busy, ink when it needs a person, grey when quiet. */
function listState(page: Page, c: ChatListRow, held: Map<number, Date | null>, zone: string): string {
  const s = statusLine(c, held, zone);
  const cls = s.state === "bad" ? "st-bad" : s.state === "on" ? "st-work" : "st-idle";
  return `<span class="st ${cls}">${dot(s.state)}<span class="w">${esc(s.line)}</span></span>`;
}

/** Whether the Board offers Reconnect for a gone chat: when the person's General is gone too, so General cannot ask (CH53). */
async function boardReconnects(sql: SQL, c: ChatRow): Promise<boolean> {
  if (!c.gone_at) return false;
  const general = (await sql`select gone_at from chats where person = ${c.person} and general order by id limit 1` as { gone_at: Date | null }[])[0];
  return !general || general.gone_at !== null;
}

/** The model of a chat's last answer, as its turn recorded it: a failed turn, a handover or a worker's turn is no answer of the chat's (BD29). */
const RAN_ON = "(select coalesce(t.reported_model, t.model) from turns t where t.chat = c.id and t.ended = 'answered' and not t.handover and t.worker is null order by t.id desc limit 1)";

/** Whether a turn of the chat runs now, as `turnRuns` reads it, for every row of the list at once. */
const ANSWERING = "exists (select 1 from jobs j where j.chat = c.id and j.kind in ('turn', 'handover') and j.stopped_at is null)";

/** Whether a cut-off turn of the chat waits for its person's answer, as Status reads it (CT20). */
const CUT_OFF = "exists (select 1 from questions k where k.chat = c.id and k.kind = 'cut-off' and k.state = 'open')";

/** Whether a reopen or a reconnect of the chat is asked and not yet carried out (CH53). */
const ASKED = (kind: string) => `exists (select 1 from requests q where q.chat = c.id and q.kind = '${kind}' and q.state = 'open')`;
const REQUESTED = `${ASKED("reopen")} as reopening, ${ASKED("reconnect")} as reconnecting`;

/** A chat as the list and its page both read it, so the two cannot word its state differently (BD70). */
const CHAT_LIST_ROW = `c.*, (select name from discord_servers where id = c.server) as server_name, p.name as person_name, ${RAN_ON} as ran_on, ${ANSWERING} as answering,
    ${CUT_OFF} as cut_off, ${REQUESTED}, (select q.args->>'preset' from requests q where q.chat = c.id and q.kind = 'change' and q.state = 'open' order by q.id desc limit 1) as switching, (select name from machines m where m.machine = c.machine) as machine_name, (select kind from machines m where m.machine = c.machine) as machine_kind,
    (select min(j.started_at) from jobs j where j.chat = c.id and j.kind in ('turn', 'handover') and j.stopped_at is null) as answering_since,
    (select q.asked_at from requests q where q.chat = c.id and q.kind = 'change' and q.state = 'open' order by q.id desc limit 1) as switching_since
    from chats c join people p on p.id = c.person`;

export async function chatsData(sql: SQL, now = new Date(), spendDays = 7): Promise<(ChatListRow & { reconnect: boolean })[]> {
  const rows = await sql.unsafe(`select ${CHAT_LIST_ROW} order by p.id, c.id`) as ChatListRow[];
  const since = spendSince(now, spendDays);
  // Each machine's heartbeat once, read as a chat's page reads it.
  const fresh = new Map(await Promise.all([...new Set(rows.map((r) => r.machine))].map(async (m) => [m, (await runnerHealth(sql, m, now)).fresh] as const)));
  return await Promise.all(rows.map(async (r) => ({ ...r, fresh: fresh.get(r.machine), reconnect: await boardReconnects(sql, r), cost: await costOf(sql, r.id, since) })));
}

/** A one-button form; `quiet` for a press that is not the page's main one. */
/** A chat's harvest choices, in the order its card shows them, with what the current one does and the press's answer (HV05). */
export const HARVEST_MODES: [HarvestMode, LineKey][] = [["nightly", "buttonHarvestNightly"], ["compact", "buttonHarvestCompact"], ["never", "buttonHarvestNever"]];
export const HARVEST_NOW: Record<HarvestMode, LineKey> = { nightly: "chatHarvestNightlyNow", compact: "chatHarvestCompactNow", never: "chatHarvestNeverNow" };
const HARVEST_SAVED: Record<HarvestMode, LineKey> = { nightly: "chatHarvestNightlySaved", compact: "chatHarvestCompactSaved", never: "chatHarvestNeverSaved" };
/**
 * A chat's choice with a household default as a row of buttons, Use household default last (BD75): the chat's own
 * value pressed; while it follows, the value it comes to pressed in grey, which a press makes the chat's own.
 */
const followButtons = (page: Page, name: string, own: string, resolved: string, choices: readonly (readonly [string, LineKey])[]) =>
  [...choices, ["default", "buttonHouseholdDefault"] as const].map(([value, key]) => {
    const follows = own === "default";
    const state = value === "default" ? (follows ? " disabled" : "") : value === own ? ` aria-pressed="true" disabled` : follows && value === resolved ? ` aria-pressed="true" class="inherited"` : "";
    return `<button type="submit" name="${name}" value="${value}"${state}>${t(page, key)}</button>`;
  }).join("");

/**
 * A chat's choice with a household default as a list (BD75): its first group, Household default, holds the value it
 * comes to, shown in grey while picked; the chat's own values follow under This chat. Labels come as HTML.
 */
export const followSelect = (page: Page, id: string, name: string, own: string | null, follows: boolean, follow: string, resolved: string, choices: readonly (readonly [string, string])[]) =>
  `<select id="${id}" name="${name}" class="follows">` +
  `<optgroup label="${t(page, "chatGroupHousehold")}"><option value="${esc(follow)}" class="inherit"${follows ? " selected" : ""}>${resolved}</option></optgroup>` +
  `<optgroup label="${t(page, "chatGroupOwn")}">${choices.map(([value, label]) => `<option value="${esc(value)}"${own === value ? " selected" : ""}>${label}</option>`).join("")}</optgroup></select>`;

const button = (page: Page, action: string, key: LineKey, quiet = false) => `<form method="post" action="${action}"><button type="submit"${quiet ? ` class="quiet"` : ""}>${t(page, key)}</button></form>`;

const platformOf = (c: ChatListRow) => c.server_name ? line("discordServerName", { server: c.server_name }) : platformName(c.platform);

/** The chats, each by its own name (BD32 BD33), its state and what it runs on (BD26), grouped by state; archived ones only under Archived (BD31). */
export function chatsPage(page: Page, chats: (ChatListRow & { reconnect: boolean })[], a: Agents, held: Held[] = [], zone = "UTC"): string {
  // Search messages beside the title: the words in every chat's history (BD71).
  page.aside = `<a class="btn quiet" href="/chats/search">${t(page, "searchTitle")}</a>`;
  if (!chats.length) return layout(page, "navChats", `<p class="empty">${t(page, "noChats")}</p>`);
  // A message between chats that its plan holds shows first, with its chat and reset, until it runs (AM17).
  const heldList = held.length ? card(`<h2>${t(page, "boardMessagesHeld")}</h2><ul class="rows">${held.map((m) => `<li>${(m.until === null ? t(page, "boardMessageHeldUnknown", { from: m.from, chat: m.chat, plan: m.plan }) : t(page, "boardMessageHeld", { from: m.from, chat: m.chat, plan: m.plan, time: when(m.until, zone) }))}</li>`).join("")}</ul>`, "chats-held") : "";
  // A gone channel that only the Board can bring back: the one press it needs, above the list (CH53).
  const gone = chats.filter((c) => c.reconnect).map((c) => card(`<p><strong>${t(page, "boardChannelGoneLead")}</strong> ${t(page, "boardChannelGone", { chat: c.name })}</p>` +
    `<div class="row">${button(page, `/chats/${c.id}/reconnect`, "buttonReconnect")}</div>`, "chats-gone")).join("");
  // One list per state, its rows laid out as the same columns from a tablet up, so the groups line up under the one
  // header row of the first; stacked, each value beside its label, on a phone.
  const head = `<li class="chats-h" aria-hidden="true"><span>${t(page, "chatsColChat")}</span><span>${t(page, "chatsColPerson")}</span><span>${t(page, "chatsColState")}</span>` +
    `<span>${t(page, "chatsColRunsOn")}</span><span>${t(page, "chatsColLast")}</span><span></span></li>`;
  const holds = heldFor(held);
  const row = (c: ChatListRow) => `<li class="chats-r${c.state === "archived" ? " arch" : ""}"><div class="c name"><a class="name" href="/chats/${c.id}">${esc(c.name)}</a></div>` +
    `<div class="c" data-k="${t(page, "chatsColPerson")}">${esc(c.person_name)}<small class="sub">${esc(platformOf(c))}</small></div>` +
    `<div class="c" data-k="${t(page, "chatsColState")}">${listState(page, c, holds, zone)}</div>` +
    `<div class="c" data-k="${t(page, "chatsColRunsOn")}">${runsOn(page, a, c)}</div>` +
    `<div class="c" data-k="${t(page, "chatsColLast")}">${c.last_message_at ? `<time>${esc(time(page, new Date(c.last_message_at)))}</time>` : `<span class="soft">${t(page, "chatsLastNone")}</span>`}</div>` +
    // A running turn's Stop, the chat page's same press (BD59).
    `<div class="c act">${c.answering_since ? button(page, `/chats/${c.id}/stop`, "chatStop") : ""}${c.state === "archived" ? button(page, `/chats/${c.id}/reopen`, "buttonReopen") : ""}</div></li>`;
  let first = true;
  const table = (rows: ChatListRow[]) => { const h = first ? head : ""; first = false; return `<ul class="rows chats-t">${h}${rows.map(row).join("")}</ul>`; };
  // The state column holds each row's own word: in a group of one state it repeats the label, so it shows only where
  // the group holds several (the stylesheet hides it elsewhere, keeping the word for a screen reader).
  const mixed = (rows: ChatListRow[]) => new Set(rows.map((c) => statusLine(c, holds, zone).line)).size > 1;
  const live = chats.filter((c) => c.state !== "archived");
  const groups = GROUPS.map(([g, key]) => {
    const rows = live.filter((c) => groupOf(c) === g);
    return rows.length ? `<section class="chats-group${mixed(rows) ? "" : " one-state"}">${lab(t(page, key), `<b>${rows.length}</b>`)}${card(table(rows), "chats-card")}</section>` : "";
  }).join("");
  const archived = chats.filter((c) => c.state === "archived");
  // A list with a chat busy reads itself again, so its state word follows it; the list has no field to type into.
  if (chats.some((c) => chatStatuses(c).some((s) => s.state === "on"))) page.refresh = 20;
  return layout(page, "navChats", `<div class="area-chats chats-list">` + heldList + gone + groups +
    // Archived chats sit folded under a label like the other groups': they are kept, not in use.
    (archived.length ? `<section class="chats-group${mixed(archived) ? "" : " one-state"}" id="archived">${fold(lab(t(page, "chatsArchived"), `<b>${archived.length}</b>`), card(table(archived), "chats-card"), false, "more chats-arch")}</section>` : "") + `</div>`);
}

/**
 * The lists a chat's engine really starts with (BD37): its MCP servers and permissions, from what its driver starts it
 * with, each permission as its rule and as a person reads it.
 */
export function startsWith(home: Home, programs: Machine, a: Agents, c: ChatRow): { servers: string[]; permissions: string[]; rules: PermissionRule[] } {
  const setup = effectiveSetup(a, c);
  if (!setup) return { servers: [], permissions: [], rules: [] };
  const driver = DRIVERS[setup.preset.engine];
  const started = startOf({ home, programs, hub: hubProgram(programs) }, { preset: setup.preset, prompt: "", person: String(c.person), vault: vaultPath(home, Number(c.person)), chat: c.id },
    driver, setup.model, setup.preset.pays === "key" ? driver.keyVariable : null);
  if ("refused" in started) return { servers: [], permissions: [], rules: [] };
  const permissions = started.permissions.map((r) => r.tool === null ? line("permAllow", { rule: r.rule }) : line("permRule", { tool: r.tool, rule: r.rule }));
  return { servers: started.servers, permissions, rules: started.permissions };
}

export interface ChatPageData {
  /** Read as the Chats list reads it, its machine's touch included. */
  chat: ChatListRow;
  /** The earliest reset of a message its plan holds for it, null when the plan has not said when; absent with none held (AM17). */
  held?: Date | null;
  running: boolean;
  agent?: { starting?: boolean; running: boolean; fresh: boolean; at: Date | null };
  /** The model the chat's last turn really ran on, as the engine reported it, else as the Hub asked it (BD29). */
  ranOn: string | null;
  /** `kind` marks the Hub's own lines and a worker's or council's report, which the page shows quieter. */
  history: { id: number; who: string | null; text: string; answer: string | null; at: Date; kind?: string }[];
  more: boolean;
  /** Its slowest answers: the message, its times, and what the Hub said meanwhile, each line at its time (BD41). */
  slowest: { id: number; text: string; received: Date; acked: Date | null; started: Date | null; answered: Date; delivered: Date | null; said: { at: Date; text: string }[] }[];
  cost: { sum: number | null; plan: boolean; any: boolean };
  /** Its cost over its whole life, as `cost` is over the Spend period (BD58). */
  total: ChatPageData["cost"];
  /** The Spend period, as its label names it: "7 days" (LG17). */
  period: string;
  moves: { id: number; label: string; cancellable: boolean }[];
  reconnect: boolean;
  /** Its work waits for a slot or for memory on its machine now (SL20). */
  waits?: boolean;
  /** It was stopped over its own memory limit, and its agent has not started since (SL26). */
  overMemory?: boolean;
  /** The efforts each model's engine, on the version the chat's machine runs, listed, by engine, provider and model: the setup form's choices (EN25). */
  listed?: Record<string, string[]>;
  /** Whether its agent is kept running between messages, by its own switch or the household's (SL01 SL03). */
  kept?: boolean;
  /** The names behind the Discord mentions its history holds, by channel and by account: a page never shows an id (BD32). */
  mentions?: { channels: Record<string, string>; people: Record<string, string> };
  /** Its cut-off turns whose question waits for its person, each with the message it was answering when there is one (CT20). */
  cutOff?: { message: number | null; at: Date | null; person: string }[];
  /** The setup change asked and not yet applied: it applies from the chat's next reply (BD54). */
  pending?: Asked | null;
  /** The message this page of history reads back from, when it is not the newest page (BD40). */
  before?: number | null;
  /** The attachments of the messages its history shows (BD73). */
  attachments?: Attachment[];
}

/** The start of the Spend period: its days back from now, over which each chat's cost is shown (LG17 BD58). */
export const spendSince = (now: Date, days: number): Date => new Date(now.getTime() - days * 86_400_000);

/** A chat's cost over the Spend period from what its turns recorded; a sum of no price is no 0 (BD58 LG17). */
export async function costOf(sql: SQL, chat: number | string, since: Date): Promise<ChatPageData["cost"]> {
  const rows = await sql`select sum(cost)::float8 as sum, count(*)::int as n, bool_or(pays = 'plan') as plan from turns where chat = ${chat} and at >= ${since}` as { sum: number | null; n: number; plan: boolean | null }[];
  return { sum: rows[0]?.sum ?? null, plan: !!rows[0]?.plan, any: (rows[0]?.n ?? 0) > 0 };
}

export function costWords(page: Page, c: ChatPageData["cost"]): string {
  if (c.sum === null) return t(page, "costNone");
  return t(page, c.plan ? "costAtApi" : "costWeek", { amount: c.sum.toFixed(2) });
}

const PAGE_SIZE = 20;

export async function chatData(sql: SQL, id: number, before: number | null, s: Settings, now: Date): Promise<ChatPageData | null> {
  const row = (await sql.unsafe(`select ${CHAT_LIST_ROW} where c.id = $1`, [id]) as ChatListRow[])[0];
  if (!row) return null;
  const health = await runnerHealth(sql, row.machine, now);
  const chat: ChatListRow = { ...row, fresh: health.fresh };
  const running = await turnRuns(sql, id);
  // Another chat's message is named by its chat and its person, a carry-on of it too, read through its original as
  // engine history reads it, and is in the log only once its turn took it (AM22 AM30 CT08). A council's news is named by
  // its council, never with its seats' answers (CO30).
  // Posts use negative cursor IDs so a revealed value and an incoming message never collide.
  const rows = (await sql`with history as (select m.id, p.name as who, coalesce(o.kind, m.kind) as kind, coalesce(o.from_name, m.from_name) as from_name,
                            coalesce(o.from_person_name, m.from_person_name) as from_person_name, m.text, m.answer, m.received_at as at,
                            (select k.label from councils k where k.id = coalesce(o.council, m.council)) as council_label,
                            (select k.question from councils k where k.id = coalesce(o.council, m.council)) as council_question
                          from messages m left join messages o on o.id = m.carry_of left join people p on p.id = m.person
                          where m.chat = ${id} and m.moved_at is null and m.kind != 'replied' and reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id))
                          union all
                          select -p.id, null, p.kind, null, null, p.text, null, p.stored_at, null, null
                          from posts p where p.chat = ${id} and p.kind = 'secretShown'
                        ), cursor_at as (
                          select received_at as at from messages where chat = ${id} and ${before ?? Number.MAX_SAFE_INTEGER} <= id and 0 <= ${before ?? 0} order by id limit 1
                        )
                        select * from history where (at, id) < (
                          coalesce((select at from history where id = ${before ?? 0}), (select at from cursor_at), 'infinity'::timestamptz),
                          ${before ?? Number.MAX_SAFE_INTEGER}::bigint)
                        order by at desc, id desc limit ${PAGE_SIZE + 1}` as
    (ChatPageData["history"][number] & { kind: string; from_name: string | null; from_person_name: string | null; council_label: string | null; council_question: string | null })[])
    .map(({ kind, from_name, from_person_name, council_label, council_question, ...m }) => {
      const text = talkText({ kind, text: m.text, council_label, council_question });
      return isAgentMessage(kind) ? { ...m, kind, text, who: speakerOf({ from_name, from_person_name }) } : { ...m, kind, text };
    });
  const slow = await sql`select m.id, coalesce(o.kind, m.kind) as kind, m.text, m.received_at, m.acked_at, m.started_at, m.answered_at, m.delivered_at,
                           (select k.label from councils k where k.id = coalesce(o.council, m.council)) as council_label,
                           (select k.question from councils k where k.id = coalesce(o.council, m.council)) as council_question
                         from messages m left join messages o on o.id = m.carry_of
                         where m.chat = ${id} and m.moved_at is null and m.answered_at is not null order by (m.answered_at - m.received_at) desc limit 3` as any[];
  const slowest = await Promise.all(slow.map(async (m) => ({
    id: Number(m.id), text: talkText(m), received: m.received_at, acked: m.acked_at, started: m.started_at, answered: m.answered_at, delivered: m.delivered_at,
    // What the Hub said meanwhile: its own lines in the chat while the person waited (BD41).
    said: (await sql`select text, at from (
                      select text, stored_at as at from posts where chat = ${id} and kind not in ('answer', 'secretShown') and stored_at between ${m.received_at} and ${m.answered_at}
                      union all select e.value->>'text', (e.value->>'at')::timestamptz from cards k, jsonb_each(k.explanations) e
                      where k.message = ${m.id} and (e.value->>'at')::timestamptz between ${m.received_at} and ${m.answered_at}
                    ) meanwhile order by at, text` as { text: string; at: Date }[]).map((p) => ({ at: new Date(p.at), text: p.text.replace(/^-# /gm, "") })),
  })));
  const moves = (await sql`select id, label, cancellable from jobs where chat = ${id} and kind = 'move' and stopped_at is null order by id` as ChatPageData["moves"]);
  // The mentions the shown words hold, named as the household knows them.
  const said = [...rows.flatMap((r) => [r.text, r.answer ?? ""]), ...slowest.flatMap((m) => [m.text, ...m.said.map((x) => x.text)])].join("\n");
  const ids = (re: RegExp) => [...new Set([...said.matchAll(re)].map((m) => m[1]!))];
  const channelIds = ids(/<#(\d+)>/g), accountIds = ids(/<@!?(\d+)>/g);
  const mentions = {
    channels: channelIds.length ? Object.fromEntries((await sql`select place, name from chats where platform = 'discord' and place = any(${sql.array(channelIds, "text")})` as { place: string; name: string }[]).map((r) => [r.place, r.name])) : {},
    people: accountIds.length ? Object.fromEntries((await sql`select a.account, p.name from accounts a join people p on p.id = a.person where a.platform = 'discord' and a.account = any(${sql.array(accountIds, "text")})` as { account: string; name: string }[]).map((r) => [r.account, r.name])) : {},
  };
  return {
    chat, running, ranOn: chat.ran_on,
    held: heldFor(await heldMessages(sql)).get(id),
    agent: { ...health,
      starting: (await sql`select 1 from jobs where chat = ${id} and machine = ${chat.machine} and kind = 'session' and stopped_at is null and pid is null limit 1`).length > 0,
      running: (await sql`select 1 from jobs where chat = ${id} and machine = ${chat.machine} and kind = 'session' and stopped_at is null and pid is not null limit 1`).length > 0 },
    history: rows.slice(0, PAGE_SIZE), more: rows.length > PAGE_SIZE, slowest, mentions, kept: keptRunning(chat, s),
    cost: await costOf(sql, id, spendSince(now, s.spendPeriod)), total: await costOf(sql, id, new Date(0)), period: line("periodDays", { days: s.spendPeriod }), moves, reconnect: await boardReconnects(sql, chat),
    waits: await chatWaits(sql, id), before,
    cutOff: (await sql`select r.message, m.received_at as at, p.name as person from questions k join people p on p.id = k.person
                       left join turn_records r on r.question = k.id left join messages m on m.id = r.message
                       where k.chat = ${id} and k.kind = 'cut-off' and k.state = 'open' order by k.id` as { message: number | null; at: Date | null; person: string }[])
      .map((r) => ({ ...r, message: r.message === null ? null : Number(r.message) })),
    pending: (await sql`select args from requests where chat = ${id} and kind = 'change' and state = 'open' order by id desc limit 1` as { args: Asked }[])[0]?.args ?? null,
    // Stopped for memory until an agent of the chat starts again: other work of it, a file's download, is no agent.
    overMemory: (await sql`select 1 from chats c where id = ${id} and over_memory_at is not null
                           and not exists (select 1 from jobs j where j.chat = c.id and j.started_at > c.over_memory_at and j.kind = any(${sql.array(["session", ...ENGINE_JOBS], "text")}))`).length > 0,
    // Only the lists of the engine versions the chat's machine runs: another machine's version offers nothing here (EN25).
    listed: Object.fromEntries((await sql`select l.engine, l.provider, l.model, l.efforts from model_efforts l
      where l.version = coalesce((select e.version from engine_programs e where e.machine = ${chat.machine} and e.engine = l.engine), '')` as { engine: string; provider: string; model: string; efforts: string[] }[])
      .map((r) => [`${r.engine}/${r.provider}/${r.model}`, r.efforts])),
  };
}

/**
 * Whether a turn of the chat runs now, its starting brief's, background work's and a handover's included: what the
 * page's Stop and Restart act on (BD59).
 */
export async function turnRuns(sql: SQL, chat: number): Promise<boolean> {
  return (await sql`select 1 from jobs where chat = ${chat} and kind in ('turn', 'handover') and stopped_at is null limit 1`).length > 0;
}

/**
 * Asks every running turn of the chat to stop, through its job; whether one ran (BD59). The ask is kept as the page's,
 * so a turn whose Hub dies before its end is written is still a turn stopped on request after a restart (CT06).
 */
export async function stopTurns(sql: SQL, chat: number, restart = false): Promise<boolean> {
  return (await sql`update jobs set stop_asked = true, stop_by = coalesce(stop_by, 'page') where chat = ${chat} and (kind in ('turn', 'handover') or (${restart} and kind = 'session')) and stopped_at is null returning id`).length > 0;
}

/** The markers `chatPage` arranges a chat's page by: the end of what needs a person, which leads the page, the side's slot for its Agent and status-in-chat cards, where the person's tools start, the Agent card, the slowest answers. */
export const CHAT_NEEDS = "<!--chat:needs-->", CHAT_SLOT = "<!--chat:slot-->", CHAT_TOOLS = "<!--chat:tools-->", CHAT_ACTIONS = "<!--chat:actions-->", CHAT_SLOW = "<!--chat:slow-->";

/** Its agent's state as the store shows it: paused, stopped over its own memory limit, waiting for a slot, answering a message, or kept running between messages (SL01 SL18 SL20 SL26). */
function agentState(d: ChatPageData): LineKey {
  const c = d.chat;
  return c.paused ? "stateNotRunningPaused" : d.overMemory ? (d.kept ? "stateOverMemoryKept" : "stateOverMemoryPerMessage")
    : !d.agent?.fresh ? "stateOutOfTouch" : d.waits ? "stateWaitingMemory" : d.running ? "stateAnswering" : d.agent.running ? "stateRunning" : d.agent.starting ? "stateStarting" : "stateNotRunning";
}

/** A chat's state on its own page, worded by the one function the Chats list words it with (BD70). */
function chatPageState(d: ChatPageData, zone: string): ReturnType<typeof statusLine> {
  return statusLine(d.chat, d.held === undefined ? new Map() : new Map([[Number(d.chat.id), d.held]]), zone);
}

/**
 * Its agent's state, a fact of its own beside the chat's (X19 SL01): only while the chat is open and has its channel,
 * since otherwise no agent of it runs or is asked to.
 */
function agentPageState(d: ChatPageData): { key: LineKey; state: "bad" | "on" | "idle" } | null {
  const c = d.chat;
  if (c.state !== "open" || c.gone_at) return null;
  const key = agentState(d);
  const state = key === "stateAnswering" || key === "stateStarting" ? "on" : key === "stateOutOfTouch" || key === "stateOverMemoryKept" || key === "stateOverMemoryPerMessage" ? "bad" : "idle";
  return { key, state };
}

/**
 * The state beside a chat's name: the chat's own where it is not the normal one, then its agent's with when it was read
 * and a link that reads it again (X19). The page holds fields, so it never reads itself again, and nothing beside the
 * name moves.
 */
function stateAside(page: Page, d: ChatPageData): string {
  const c = d.chat;
  const s = chatPageState(d, page.zone);
  const a = agentPageState(d);
  const own = (s.status || c.state !== "open") && (!a || s.line !== line(a.key))
    ? `<span class="chat-state">${dot(s.state)}<span class="w${s.state === "on" ? " working" : s.state === "bad" ? " st-bad" : ""}">${esc(s.line)}</span></span>` : "";
  if (!a) return own;
  const word = `<span class="w${a.key === "stateAnswering" ? " working" : a.state === "bad" ? " st-bad" : ""}">${t(page, a.key)}</span>`;
  return own + `<span class="chat-state"><span class="k">${t(page, "chatKeptLabel")}</span>${dot(a.state)}${word}</span>` +
    (d.agent?.at ? `<small class="chat-asof">${t(page, "asOf", { time: time(page, d.agent.at) })} <a href="/chats/${c.id}">${t(page, "chatReadAgain")}</a></small>` : "");
}

/**
 * The presses beside a chat's name after Stop: the one its state needs, Resume while paused or Reopen while archived,
 * and Restart while something of it runs, with what Restart does (BD38 BD59). Restart stays one press.
 */
export function chatHeadPresses(page: Page, d: ChatPageData): string {
  const c = d.chat;
  const main = c.state === "archived" ? button(page, `/chats/${c.id}/reopen`, "buttonReopen") : c.state === "open" && c.paused ? button(page, `/chats/${c.id}/resume`, "buttonResume") : "";
  const restart = c.state === "open" && (d.running || d.agent?.running) ? button(page, `/chats/${c.id}/restart`, "buttonRestart", true) : "";
  return main + restart + (restart ? `<small class="chat-restart-about">${t(page, "chatRestartAbout")}</small>` : "");
}

/** The effort a chat's setup runs with, "default" for the engine's own; undefined where the engine knows no efforts for the model (EN25). */
export function effortOf(setup: { model: string; preset: Preset }, listed: ChatPageData["listed"]): string | undefined {
  const { engine, provider, effort } = setup.preset;
  if (effort !== "default") return effort;
  return effortsOf(engine, listed?.[`${engine}/${provider}/${setup.model}`]).some((e) => e !== "default") ? effort : undefined;
}

/**
 * A chat's own page, its side: what needs a person, its setup as it really runs (BD35 BD36 BD37 BD29), and the forms
 * that change it (BD54 CH49). It also sets the page's head: the trail back to Chats and the state beside the name.
 * Each form's address names its card, so the answer to a press opens at the card that was pressed.
 */
export function chatSetupSection(page: Page, home: Home, programs: Machine, a: Agents, s: Settings, d: ChatPageData): string {
  const c = d.chat;
  const setup = effectiveSetup(a, c);
  const nr = t(page, "notRecorded");
  const lists = startsWith(home, programs, a, c);
  page.here = "/chats";
  page.crumb = `<a href="/chats">${t(page, "navChats")}</a>`;
  page.aside = stateAside(page, d);
  // Its machine out of touch, said with what follows and where the machine is seen; an open chat only.
  const away = c.state === "open" && !c.gone_at && d.agent !== undefined && !d.agent.fresh;
  const status = `<a href="/">${t(page, "chatOutOfTouchSee")}</a>`;
  // What needs a person, before anything else: a gone channel the Board brings back (CH53), a cut-off turn waiting
  // for its person's answer in the chat (CT20), its machine out of touch, a move that can still be cancelled (BD55).
  const needs = (d.reconnect ? card(`<p><strong>${t(page, "boardChannelGoneLead")}</strong> ${t(page, "boardChannelGone", { chat: c.name })}</p>` +
    `<div class="row">${button(page, `/chats/${c.id}/reconnect`, "buttonReconnect")}</div>`, "chat-needs") : "") +
    (d.cutOff ?? []).map((q) => card(`<p><strong>${t(page, "chatCutOffLead")}</strong> ` + (q.at
      ? `${t(page, "chatCutOff", { time: time(page, new Date(q.at)), person: q.person })}`
      : t(page, "chatCutOffNoMessage", { person: q.person })) + `</p>`, "chat-needs chat-cut")).join("") +
    (away ? `<p class="note strong">${t(page, d.agent?.at ? "chatOutOfTouch" : "chatOutOfTouchNever", { machine: c.machine, ...(d.agent?.at ? { time: time(page, d.agent.at) } : {}) })} ${status}</p>` : "") +
    (c.state === "archived" ? `<p class="note">${t(page, "chatArchivedNote")}</p>` : "") +
    // A failed harvest, with why and Try again, until a later harvest of the chat works (HV22 HV36).
    (c.harvest_failed ? card(`<p><strong>${t(page, "chatHarvestFailedLead")}</strong> ${esc(line(c.harvest_failed.key, c.harvest_failed.slots as never))}. ${t(page, c.harvest_failed.again ? "harvestFailedTodoAgain" : "harvestFailedTodoPerson")}</p>` +
      `<div class="row">${button(page, `/chats/${c.id}/harvest-again#harvest`, "buttonTryAgain")}</div>`, "chat-needs") : "") +
    d.moves.map((m) => card(`<div class="row"><p class="spacer">${esc(m.label)}</p>${m.cancellable ? button(page, `/jobs/${m.id}/stop`, "buttonCancel", true) : ""}</div>`, "chat-move")).join("");
  // The model of the last answer shows when nothing recorded it or it differs from the setup's (BD29 BD35).
  const ranOn: [string, string][] = d.ranOn && setup && d.ranOn === setup.model ? [] : [[t(page, "chatRanOn"), d.ranOn ? esc(d.ranOn) : nr]];
  // An engine with no efforts for its model has no row for one.
  const effort = setup ? effortOf(setup, d.listed) : undefined;
  const rows: [string, string][] = [
    [t(page, "chatMachine"), away ? `<a href="/">${esc(c.machine)}</a>` : esc(c.machine)],
    [t(page, "chatEngine"), setup ? esc(presetName(setup.base)) : nr],
    [t(page, "chatEngineLabel"), setup ? esc(engineName(setup.preset.engine)) : nr],
    [t(page, "chatModel"), setup ? esc(setup.model) : nr],
    ...ranOn,
    ...(effort ? [[t(page, "chatEffort"), effort === "default" ? t(page, "chatEffortEngine") : esc(effort)] as [string, string]] : []),
    [t(page, "chatPlatform"), esc(platformOf(c))],
    [t(page, "chatProvider"), setup ? esc(setup.preset.provider) : nr],
    [t(page, "chatCost", { period: d.period }), costWords(page, d.cost)],
    [t(page, "chatCostTotal"), costWords(page, d.total)],
    // The real lists its engine starts with, folded: they are long, and a rule may hold a folder (BD37).
    ...(lists.permissions.length ? [] : [[t(page, "chatPermissions"), nr] as [string, string]]),
    ...(lists.servers.length ? [] : [[t(page, "chatServers"), nr] as [string, string]]),
  ];
  const perms = lists.permissions.length ? fold(t(page, "chatViewPermissions", { n: lists.permissions.length }), `<ul class="chat-rules">${lists.permissions.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`) : "";
  const servers = lists.servers.length ? fold(t(page, "chatServers"), `<ul class="chat-pills">${lists.servers.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`) : "";
  // Its name with Rename, only where a rename can apply, carried out as a rename in words is (BD72 CH63).
  const rename = renameBarred(c) ? "" : card(`<form method="post" action="/chats/${c.id}/rename#name">` +
    field(`name-${c.id}`, t(page, "chatNameLabel"), `<div class="row"><input id="name-${c.id}" class="short" name="name" value="${esc(c.name)}" autocomplete="off" spellcheck="false"><button type="submit">${t(page, "buttonRename")}</button></div>`) +
    `</form>`, "chat-name", "name");
  const facts = card(`<h2>${t(page, "chatSetupHeading")}</h2>` + kv(rows) + (perms || servers ? `<div class="chat-lists">${perms}${servers}</div>` : ""), "chat-facts", "setup");
  // The chat's preset, its only agent choice, which applies from the chat's next reply (BD54 EN03 EN15): another model,
  // effort or compaction is another preset. The form shows the preset it runs now, so a change asked and not yet
  // applied is said above it.
  // While it follows its default preset, the list shows that one in grey (EN37 BD75).
  const fallsTo = presetFor(a, String(c.person))?.preset;
  const presetList = followSelect(page, `preset-${c.id}`, "preset", c.preset_follows || !setup ? null : presetId(setup.base), !!c.preset_follows, "default", fallsTo ? esc(presetName(fallsTo)) : t(page, "notRecorded"),
    a.presets.map((p) => [presetId(p), esc(presetName(p))] as const));
  const asked = d.pending ? resolveChange(a, c, d.pending) : null;
  const pending = asked && !("refused" in asked) ? `<p class="note">${t(page, "chatChangePending", { parts: asked.parts })}</p>` : "";
  const change = card(`<h2>${t(page, "chatChangeHeading")}</h2>${pending}<form method="post" action="/chats/${c.id}/setup#change">` +
    `<label class="field"><span class="k">${t(page, "chatEngine")}</span>${presetList}</label>` +
    `<div class="row"><button type="submit" class="pri">${t(page, "settingsSave")}</button></div></form>`, "chat-change", "change");
  // When the chat is harvested, which is set here only, the current choice pressed, and its own longer time limit (HV05 HV15).
  // A chat with no harvest of its own follows the household's, shown in grey (HV42 BD75).
  const own = c.harvest_mode ?? "default";
  const mode = harvestModeOf(c, s);
  const harvest = card(`<h2>${t(page, "chatHarvestHeading")}</h2><form method="post" action="/chats/${c.id}/harvest#harvest"><div class="chat-mode" role="group" aria-label="${t(page, "chatHarvestHeading")}">` +
    followButtons(page, "mode", own, s.harvestMode, HARVEST_MODES) + `</div></form>` +
    `<p class="hint">${t(page, HARVEST_NOW[mode], { time: s.harvestTime })}</p>` +
    `<form method="post" action="/chats/${c.id}/harvest-limit#harvest"><div class="field"><label for="harvest-limit-${c.id}">${t(page, SETTINGS.harvestLimit.label)}</label>` +
    numberInput(page, `harvest-limit-${c.id}`, "limit", c.harvest_limit ?? "", "unitMinutes", { min: 1, max: 10_080 }, ` placeholder="${s.harvestLimit}"`) +
    `<p class="hint">${t(page, "chatHarvestLimitAbout", { minutes: s.harvestLimit })}</p></div>` +
    `<div class="row"><button type="submit" class="pri">${t(page, "settingsSave")}</button></div></form>`, "chat-harvest", "harvest");
  return needs + CHAT_NEEDS + rename + facts + CHAT_SLOT + change + harvest + CHAT_TOOLS;
}

/**
 * A chat's Agent card, while it is open: its switch for between messages, the current choice pressed (SL01 SL02 SL03),
 * and the presses that need no agent: Pause (BD38) and Compact, with what they do. Resume, Reopen, Stop and Restart
 * sit beside its name (BD59); a chat that is not open has none of these.
 */
export function chatButtons(page: Page, d: ChatPageData): string {
  const c = d.chat;
  if (c.state !== "open") return CHAT_ACTIONS;
  const own = c.kept === null || c.kept === undefined ? "default" : c.kept ? "kept" : "per-message";
  const now = `<p class="hint">${t(page, d.kept ? "chatKeptRunning" : "chatPerMessage")}</p>`;
  const presses: string[] = [];
  if (!c.paused) presses.push(button(page, `/chats/${c.id}/pause#agent`, "buttonPause", true));
  if (!c.gone_at) presses.push(button(page, `/chats/${c.id}/compact#agent`, "buttonCompact", true));
  return CHAT_ACTIONS + card(`<h2>${t(page, "chatKeptHeading")}</h2><form method="post" action="/chats/${c.id}/kept#agent"><div class="chat-mode" role="group" aria-label="${t(page, "chatKeptHeading")}">` +
    followButtons(page, "kept", own, d.kept ? "kept" : "per-message", [["kept", "buttonKeepRunning"], ["per-message", "buttonPerMessage"]]) + `</div></form>${now}` +
    (presses.length ? `<div class="row chat-presses">${presses.join("")}</div><p class="hint">${t(page, "chatPressesAbout")}</p>` : ""), "chat-agent", "agent");
}

/** A message's words as a person reads them: the basic Markdown a chat app shows drawn, and a mention by its name, never an id (BD32). */
function talk(page: Page, text: string, d: ChatPageData): string {
  const m = d.mentions ?? { channels: {}, people: {} };
  const blocks: string[] = [];
  let h = esc(text.replace(/\r\n?/g, "\n").trim())
    // A fenced block keeps its lines as they are.
    .replace(/\x60{3}[\w-]*\n?([\s\S]*?)\x60{3}/g, (_, code: string) => `\u0000${blocks.push(`<pre>${code.replace(/\n$/, "")}</pre>`) - 1}\u0000`)
    .replace(/^-# /gm, "").replace(/^#{1,6} +/gm, "").replace(/^&gt; ?/gm, "")
    .replace(/&lt;#(\d+)&gt;/g, (_, id: string) => m.channels[id] ? `#${esc(m.channels[id]!)}` : t(page, "chatViewOtherChannel"))
    .replace(/&lt;@!?(\d+)&gt;/g, (_, id: string) => m.people[id] ? `@${esc(m.people[id]!)}` : t(page, "chatViewSomeone"))
    .replace(/&lt;@&amp;\d+&gt;/g, () => t(page, "chatViewSomeone"))
    .replace(/&lt;a?:(\w+):\d+&gt;/g, ":$1:")
    // A time past what a date holds stays as written rather than breaking the page.
    .replace(/&lt;t:(\d+)(?::\w)?&gt;/g, (token, s: string) => { const at = new Date(Number(s) * 1000); return Number.isNaN(at.getTime()) ? token : esc(time(page, at)); })
    .replace(/\x60([^\x60\n]+)\x60/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>")
    .replace(/\|\|([^|\n]+)\|\|/g, "$1")
    .replace(/\[([^\]\n]+)\]\((?:https?:\/\/|mailto:)[^)\s]+\)/g, "$1")
    .replace(/\n{3,}/g, "\n\n").replace(/\n/g, "<br>");
  return h.replace(/\u0000(\d+)\u0000/g, (_, i: string) => blocks[Number(i)]!);
}

/** The day and the time of a moment, in the household's zone (BD10): the history heads each day once. */
const dayOf = (page: Page, at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: page.zone, dateStyle: "medium" }).format(at);
const clockOf = (page: Page, at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: page.zone, timeStyle: "short" }).format(at);

/** The Hub's own lines, and a worker's or council's report: quieter than what people and agents said. */
const QUIET_KINDS = new Set(["background", "worker", "council"]);

/** How many of the newest messages the history shows open; the rest of its page sits in a fold. */
const OPEN_MESSAGES = 5;

/**
 * A chat's history, newest first, a day heading each day (BD40 BD57), then its slowest answers (BD41). On its newest
 * page only the newest messages are open, so the cards after it are near on a phone; a page asked for with Older is
 * shown whole, and leads back to the newest.
 */
export function chatHistory(page: Page, d: ChatPageData): string {
  const cut = new Set((d.cutOff ?? []).flatMap((q) => q.message === null ? [] : [q.message]));
  // Its attachments (BD73): a picture drawn and opened whole on a click, anything else a row that downloads it.
  const files = (m: number, side: "in" | "out") => {
    const shown = (d.attachments ?? []).filter((a) => a.message === m && a.side === side).map((a) => {
      const href = esc(attachmentPath(Number(d.chat.id), a));
      return a.kind === "image" ? `<a class="pic" href="${href}" target="_blank"><img src="${href}" alt="${esc(a.name)}" loading="lazy"></a>`
        : `<p class="file"><a href="${href}" download>${esc(a.name)}</a> <span class="hint">${esc(attachmentLine(a))}</span></p>`;
    });
    return shown.length ? `<div class="files">${shown.join("")}</div>` : "";
  };
  // Each message its own anchor, which a chart's link to it opens (GF12); a list restarts its day headings.
  const list = (messages: ChatPageData["history"]) => {
    let day = "";
    return `<ol class="chat-talk">` + messages.map((m) => {
      const at = new Date(m.at);
      const head = dayOf(page, at) === day ? "" : `<li class="day">${esc(day = dayOf(page, at))}</li>`;
      const hub = m.id < 0 || QUIET_KINDS.has(m.kind ?? "");
      const who = m.id < 0 ? t(page, "chatViewHub") : esc(m.who ?? line("agentYou"));
      const isCut = cut.has(Number(m.id));
      const back = files(Number(m.id), "out");
      return head + `<li id="message-${m.id}" class="msg${hub ? " hub" : ""}${isCut ? " cut" : ""}"><p class="meta"><time>${esc(clockOf(page, at))}</time><span class="who">${who}</span></p><div class="text">${talk(page, m.text, d)}</div>` + files(Number(m.id), "in") +
        (isCut ? `<p class="cut-mark">${t(page, "chatCutOffMark")}</p>` : "") +
        (m.answer || back ? `<div class="reply"><p class="meta"><span class="who">${esc(d.chat.name)}</span></p><div class="text">${talk(page, m.answer ?? "", d)}</div>${back}</div>` : "") + `</li>`;
    }).join("") + `</ol>`;
  };
  const folds = !d.before && d.history.length > OPEN_MESSAGES;
  // Older goes on from the last message shown, so it stands after the folded ones and in their fold.
  const older = d.more ? `<a class="btn quiet" href="/chats/${d.chat.id}?before=${d.history.at(-1)!.id}#history">${t(page, "chatOlder")}</a>` : "";
  const shown = folds ? list(d.history.slice(0, OPEN_MESSAGES)) + fold(t(page, "chatHistoryMore", { n: d.history.length - OPEN_MESSAGES }), list(d.history.slice(OPEN_MESSAGES)) + (older ? `<p class="row">${older}</p>` : ""), false, "more chat-earlier")
    : d.history.length ? list(d.history) : "";
  const newest = d.before ? `<a class="btn quiet" href="/chats/${d.chat.id}#history">${t(page, "chatNewest")}</a>` : "";
  const moved = !d.more && d.chat.history_moved_at ? `<p class="hint">${t(page, "chatHistoryMoved", { date: time(page, new Date(d.chat.history_moved_at)) })} <a href="/backup">${t(page, "backupReadHistory")}</a></p>` : "";
  const history = card(`<h2>${t(page, "chatHistoryHeading")}</h2>` + (shown || `<p class="empty">${t(page, "chatsNoMessages")}</p>`) +
    (newest || (older && !folds) ? `<p class="row">${folds ? "" : older}${newest}</p>` : "") + moved, "chat-history", "history");
  const slow = d.slowest.map((m) => {
    const stamps = [m.received, m.acked, m.started, m.answered, m.delivered];
    // Times of one day name the day once; times across days each keep their own date.
    const oneDay = stamps.every((x) => x === null || dayOf(page, new Date(x)) === dayOf(page, new Date(m.received)));
    const at = (x: Date | null) => (x ? esc(oneDay ? clockOf(page, new Date(x)) : time(page, new Date(x))) : t(page, "notRecorded"));
    const times = { received: at(m.received), acked: at(m.acked), started: at(m.started), answered: at(m.answered), delivered: at(m.delivered) };
    const secs = Math.round((new Date(m.answered).getTime() - new Date(m.received).getTime()) / 1000);
    const took = secs < 120 ? t(page, "chatViewTookSeconds", { n: secs }) : t(page, "chatViewTookMinutes", { n: Math.round(secs / 60) });
    return `<li><p class="chat-slow-head"><b class="num">${took}</b><span class="q">${talk(page, m.text, d)}</span></p>` +
      `<p class="hint">${oneDay ? t(page, "chatSlowTimesDay", { day: dayOf(page, new Date(m.received)), ...times }) : t(page, "chatSlowTimes", times)}</p>` +
      (m.said.length ? `<ul class="chat-said">${m.said.map((x) => `<li>${talk(page, x.text, d)}</li>`).join("")}</ul>` : `<p class="hint">${t(page, "chatSlowNothingSaid")}</p>`) + `</li>`;
  }).join("");
  return history + CHAT_SLOW + card(`<h2>${t(page, "chatSlowHeading")}</h2>` + (slow ? `<ul class="rows chat-slow">${slow}</ul>` : `<p class="empty">${t(page, "notRecorded")}</p>`), "chat-slowest");
}

/** A press on a chat's page or the Chats page, carried out with no word from the chat's agent; the line the page then shows. */
export async function chatPress(sql: SQL, home: Home, id: number, what: string, form: { get(name: string): unknown }, now: Date): Promise<Line | null> {
  const chat = (await sql`select * from chats where id = ${id}` as ChatRow[])[0];
  if (!chat) return null;
  const text = (k: string) => { const v = form.get(k); return typeof v === "string" ? v.trim() : ""; };
  switch (what) {
    case "reopen":
      if (chat.state !== "archived") return line("chatNotArchived", { chat: chat.name });
      await request(sql, { chat: chat.id, kind: "reopen", person: chat.person, at: now });
      return line("boardAsked", { chat: chat.name });
    case "compact":
      if (chat.state !== "open") return line("chatNotOpen", { chat: chat.name });
      await request(sql, { chat: chat.id, kind: "compact", person: chat.person, args: { by: "board" }, at: now });
      return line("boardAsked", { chat: chat.name });
    case "rename": {
      // The checks and the steps of a rename in words; the main machine carries it out, and the chat says how it went (BD72 CH63).
      const refused = renameRefusal(chat, text("name"));
      if (refused) return refused;
      await request(sql, { chat: chat.id, kind: "rename", person: chat.person, args: { name: text("name") }, at: now });
      return line("boardAsked", { chat: chat.name });
    }
    case "reconnect":
      if (!chat.gone_at) return line("chatNotGone", { chat: chat.name });
      await request(sql, { chat: chat.id, kind: "reconnect", person: chat.person, at: now });
      return line("boardAsked", { chat: chat.name });
    case "pause":
    case "resume":
      await sql`update chats set paused = ${what === "pause"} where id = ${chat.id}`;
      return line(what === "pause" ? "chatPausedNotice" : "chatResumedNotice", { chat: chat.name });
    case "restart":
      // The running turn's engine ends, as a stall restart ends it; the next message starts the engine again, and the
      // cut-off turn does not carry on by itself (BD59 CT06).
      return line((await stopTurns(sql, chat.id, true)) ? "chatRestarted" : "chatNoTurn");
    case "harvest": {
      // When a chat is harvested is set here alone, never from a chat (HV05).
      // Household default leaves the chat with none of its own, so it follows the household's (HV42).
      const picked = text("mode") === "default" ? null : HARVEST_MODES.find(([value]) => value === text("mode"))?.[0];
      if (picked === undefined) return null;
      const mode = harvestModeOf({ harvest_mode: picked }, readSettings(home.settings).settings);
      // A chat kept out of every harvest has no failed harvest left to try again.
      await sql`update chats set harvest_mode = ${picked}, harvest_failed = case when ${mode === "never"} then null else harvest_failed end where id = ${chat.id}`;
      return line(HARVEST_SAVED[mode], { chat: chat.name });
    }
    case "harvest-limit": {
      // A chat's own time limit counts only where it is longer than the household's (HV15).
      const typed = text("limit");
      if (typed && !/^\d+$/.test(typed)) return line("settingsBad", { setting: line(SETTINGS.harvestLimit.label), reason: line("badMinutes") });
      const minutes = typed ? Number(typed) : null;
      if (minutes !== null && (minutes < 1 || minutes > 10_080)) return line("settingsBad", { setting: line(SETTINGS.harvestLimit.label), reason: line("badMinutes") });
      await sql`update chats set harvest_limit = ${minutes} where id = ${chat.id}`;
      return line("chatHarvestLimitSaved", { chat: chat.name });
    }
    case "harvest-again":
      // Try again: the chat is harvested now, as a person asked it, also after a failure that needs a person. Its error
      // stays until a harvest of it works (HV36).
      if (!chat.harvest_failed) return line("harvestTryAgainNone", { chat: chat.name });
      await request(sql, { chat: chat.id, kind: "harvest", person: chat.person, args: { by: "board" }, at: now });
      return line("harvestTryAgainDone", { chat: chat.name });
    case "kept": {
      // The switch is the chat's own; the runtime starts or ends its agent by it at its next tick (SL01 SL18).
      const v = text("kept");
      if (v !== "kept" && v !== "per-message" && v !== "default") return null;
      const kept = v === "default" ? null : v === "kept";
      await sql`update chats set kept = ${kept} where id = ${chat.id}`;
      const how = keptRunning({ kept, general: chat.general }, readSettings(home.settings).settings);
      return line("chatKeptSaved", { chat: chat.name, how: line(how ? "chatKeptHow" : "chatPerMessageHow") });
    }
    case "setup": {
      const a = readSettings(home.settings).agents;
      // A chat whose approved setup is gone can still be given one that is there (BD54 EN12).
      const now0 = effectiveSetup(a, chat);
      // Use household default makes the chat follow its default preset, its person's else the household's; any other
      // press names the preset that becomes its own (EN37).
      const follow = text("preset") === "default";
      const preset = follow ? presetFor(a, String(chat.person))?.preset : findPreset(a, text("preset"));
      if (!preset) return line("lineSetupChangeRefused", { chat: chat.name, reason: line("presetGone") });
      // A preset is the chat's only agent choice: the press names one (EN03 BD54). The one it runs already only
      // changes whether it follows.
      if (presetId(preset) === (now0 && presetId(now0.base))) {
        if (!!chat.preset_follows === follow) return line("lineSetupChangeRefused", { chat: chat.name, reason: line("reasonNoChange") });
        await sql`update chats set preset_follows = ${follow} where id = ${chat.id}`;
        return line(follow ? "chatPresetFollows" : "chatPresetOwn", { chat: chat.name, preset: presetName(preset) });
      }
      const asked: Asked = { preset: presetId(preset) };
      const c = resolveChange(a, chat, asked);
      if ("refused" in c) return line("lineSetupChangeRefused", { chat: chat.name, reason: c.refused });
      // The press here is the yes: the change is asked at once, and replaces a question about it in the chat (EN15 BD54).
      await chooseSetup(sql, { chat: chat.id, person: chat.person, args: { ...asked }, at: now });
      await sql`update chats set preset_follows = ${follow} where id = ${chat.id}`;
      return line("boardSetupAsked", { chat: chat.name, parts: c.parts });
    }
  }
  return null;
}

export { stopFromBoard };
export { GROUPS, QUIET_KINDS, STATES, agentPageState, chatPageState, clockOf, dayOf, groupOf, platformOf, type Group };

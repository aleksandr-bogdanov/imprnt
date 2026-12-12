import { effectiveSetup } from "../logins/state.ts";
import type { SQL } from "bun";
import { runnerHealth } from "../machine.ts";
import { request } from "../chat/lifecycle.ts";
import { ENGINE_JOBS, stopFromBoard } from "../chat/jobs.ts";
import { compactionText, parseCompaction, readSettings, type Settings } from "../settings/settings.ts";
import { engineName, resolveChange, setupEffortUnlisted, setupOf, type Asked } from "../chat/setup.ts";
import { hubProgram, startOf } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { findPreset, modelsOf, presetId, presetName, type Agents } from "../engines/presets.ts";
import { personFolder, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { join } from "node:path";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import type { ChatRow } from "../chat/posts.ts";
import { keptRunning } from "../chat/turns.ts";
import { chatWaits } from "../slots/slots.ts";
import { esc, layout, t, time, type Page } from "./html.ts";
import { when } from "../logins/state.ts";
import { isAgentMessage, speakerOf } from "../messages/messages.ts";
import { talkText } from "../chat/harvest.ts";

// The Board's Chats page and a chat's own page (BD26 to BD41 BD52 to BD59, CH20 CH41 CH53): every chat with its state
// and what it runs on, the archived ones only under Archived with Reopen, and on a chat's page its real setup, its
// history and slowest answers, its cost, and the buttons that work without the chat's agent. The Board makes, archives
// and deletes nothing: each press is a request the chats carry out, or a row of the chat changed in the store.

/** A held message between chats, as the Board lists it (AM17). */
export interface Held { from: string; chat: string; until: Date | null; plan: string }

/** `ran_on` is the model the chat's last answer really ran on, as its turn recorded it (BD29). */
export interface ChatListRow extends ChatRow { person_name: string; server_name?: string | null; ran_on: string | null }

const STATES: Record<string, LineKey> = { open: "stateOpen", making: "stateMaking", archiving: "stateArchiving", archived: "stateArchived", deleting: "stateDeleting" };
const platformName = (p: string) => line(p === "discord" ? "platformDiscord" : "platformTelegram");

/** What a chat runs on, as a person reads it. */
function runsOn(page: Page, a: Agents, c: ChatRow): string {
  const s = setupOf(a, c);
  if (!s) return t(page, "chatRunsOnNothing");
  return t(page, "chatRunsOn", { setup: presetName(s.base), model: (c as ChatListRow).ran_on ?? s.model, effort: s.preset.effort, machine: c.machine });
}

/** Whether the Board offers Reconnect for a gone chat: when the person's General is gone too, so General cannot ask (CH53). */
async function boardReconnects(sql: SQL, c: ChatRow): Promise<boolean> {
  if (!c.gone_at) return false;
  const general = (await sql`select gone_at from chats where person = ${c.person} and general order by id limit 1` as { gone_at: Date | null }[])[0];
  return !general || general.gone_at !== null;
}

/** The model of a chat's last answer, as its turn recorded it: a failed turn, a handover or a worker's turn is no answer of the chat's (BD29). */
const RAN_ON = "(select coalesce(t.reported_model, t.model) from turns t where t.chat = c.id and t.ended = 'answered' and not t.handover and t.worker is null order by t.id desc limit 1)";

export async function chatsData(sql: SQL): Promise<(ChatListRow & { reconnect: boolean })[]> {
  const rows = await sql.unsafe(`select c.*, (select name from discord_servers where id = c.server) as server_name, p.name as person_name, ${RAN_ON} as ran_on from chats c join people p on p.id = c.person order by p.id, c.id`) as ChatListRow[];
  return await Promise.all(rows.map(async (r) => ({ ...r, reconnect: await boardReconnects(sql, r) })));
}

const button = (page: Page, action: string, key: LineKey) => `<form method="post" action="${action}"><button type="submit">${t(page, key)}</button></form>`;

/** The chats, each by its own name (BD32 BD33), its state and what it runs on (BD26); archived ones only under Archived (BD31). */
export function chatsPage(page: Page, chats: (ChatListRow & { reconnect: boolean })[], a: Agents, held: Held[] = [], zone = "UTC"): string {
  if (!chats.length) return layout(page, "navChats", `<p>${t(page, "noChats")}</p>`);
  // A message between chats that its plan holds shows here, with its chat and reset, until it runs (AM17).
  const heldList = held.length ? `<h2>${t(page, "boardMessagesHeld")}</h2><ul>${held.map((m) => `<li>${(m.until === null ? t(page, "boardMessageHeldUnknown", { from: m.from, chat: m.chat, plan: m.plan }) : t(page, "boardMessageHeld", { from: m.from, chat: m.chat, plan: m.plan, time: when(m.until, zone) }))}</li>`).join("")}</ul>` : "";
  const item = (c: ChatListRow & { reconnect: boolean }) => {
    const link = `<a href="/chats/${c.id}">${t(page, "chatsItem", { chat: c.name, person: c.person_name, platform: c.server_name ? line("discordServerName", { server: c.server_name }) : platformName(c.platform) })}</a>`;
    const state = c.gone_at ? t(page, "stateGone") : t(page, STATES[c.state] ?? "stateOpen") + (c.paused ? ` · ${t(page, "statePaused")}` : "");
    const gone = c.reconnect ? `<p><strong>${t(page, "boardChannelGoneLead")}</strong> ${t(page, "boardChannelGone", { chat: c.name })}</p>${button(page, `/chats/${c.id}/reconnect`, "buttonReconnect")}` : "";
    const reopen = c.state === "archived" ? button(page, `/chats/${c.id}/reopen`, "buttonReopen") : "";
    return `<li>${link}<p>${state} · ${runsOn(page, a, c)}</p>${gone}${reopen}</li>`;
  };
  const open = chats.filter((c) => c.state !== "archived");
  const archived = chats.filter((c) => c.state === "archived");
  return layout(page, "navChats", heldList + `<ul>${open.map(item).join("")}</ul>` + (archived.length ? `<h2>${t(page, "chatsArchived")}</h2><ul>${archived.map(item).join("")}</ul>` : ""));
}

/** The lists a chat's engine really starts with (BD37): its MCP servers and permissions, from what its driver starts it with. */
export function startsWith(home: Home, programs: Machine, a: Agents, c: ChatRow): { servers: string[]; permissions: string[] } {
  const setup = effectiveSetup(a, c);
  if (!setup) return { servers: [], permissions: [] };
  const driver = DRIVERS[setup.preset.engine];
  const started = startOf({ home, programs, hub: hubProgram(programs) }, { preset: setup.preset, prompt: "", person: String(c.person), vault: join(personFolder(home, c.person), "vault"), chat: c.id },
    driver, setup.model, setup.preset.pays === "key" ? driver.keyVariable : null);
  return "refused" in started ? { servers: [], permissions: [] } : { servers: started.servers, permissions: started.permissions };
}

export interface ChatPageData {
  chat: ChatListRow;
  running: boolean;
  agent?: { starting?: boolean; running: boolean; fresh: boolean; at: Date | null };
  /** The model the chat's last turn really ran on, as the engine reported it, else as the Hub asked it (BD29). */
  ranOn: string | null;
  history: { id: number; who: string | null; text: string; answer: string | null; at: Date }[];
  more: boolean;
  slowest: { text: string; received: Date; acked: Date | null; started: Date | null; answered: Date; delivered: Date | null; said: string[] }[];
  cost: { sum: number | null; plan: boolean; any: boolean };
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
  const chat = (await sql.unsafe(`select c.*, (select name from discord_servers where id = c.server) as server_name, p.name as person_name, ${RAN_ON} as ran_on from chats c join people p on p.id = c.person where c.id = $1`, [id]) as ChatListRow[])[0];
  if (!chat) return null;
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
      return isAgentMessage(kind) ? { ...m, text, who: speakerOf({ from_name, from_person_name }) } : { ...m, text };
    });
  const slow = await sql`select m.id, coalesce(o.kind, m.kind) as kind, m.text, m.received_at, m.acked_at, m.started_at, m.answered_at, m.delivered_at,
                           (select k.label from councils k where k.id = coalesce(o.council, m.council)) as council_label,
                           (select k.question from councils k where k.id = coalesce(o.council, m.council)) as council_question
                         from messages m left join messages o on o.id = m.carry_of
                         where m.chat = ${id} and m.moved_at is null and m.answered_at is not null order by (m.answered_at - m.received_at) desc limit 3` as any[];
  const slowest = await Promise.all(slow.map(async (m) => ({
    text: talkText(m), received: m.received_at, acked: m.acked_at, started: m.started_at, answered: m.answered_at, delivered: m.delivered_at,
    // What the Hub said meanwhile: its own lines in the chat while the person waited (BD41).
    said: (await sql`select text from (
                      select text, stored_at as at from posts where chat = ${id} and kind not in ('answer', 'secretShown') and stored_at between ${m.received_at} and ${m.answered_at}
                      union all select e.value->>'text', (e.value->>'at')::timestamptz from cards k, jsonb_each(k.explanations) e
                      where k.message = ${m.id} and (e.value->>'at')::timestamptz between ${m.received_at} and ${m.answered_at}
                    ) meanwhile order by at, text` as { text: string }[]).map((p) => p.text.replace(/^-# /gm, "")),
  })));
  const moves = (await sql`select id, label, cancellable from jobs where chat = ${id} and kind = 'move' and stopped_at is null order by id` as ChatPageData["moves"]);
  return {
    chat, running, ranOn: chat.ran_on,
    agent: { ...await runnerHealth(sql, chat.machine, now),
      starting: (await sql`select 1 from jobs where chat = ${id} and machine = ${chat.machine} and kind = 'session' and stopped_at is null and pid is null limit 1`).length > 0,
      running: (await sql`select 1 from jobs where chat = ${id} and machine = ${chat.machine} and kind = 'session' and stopped_at is null and pid is not null limit 1`).length > 0 },
    history: rows.slice(0, PAGE_SIZE), more: rows.length > PAGE_SIZE, slowest,
    cost: await costOf(sql, id, spendSince(now, s.spendPeriod)), period: line("periodDays", { days: s.spendPeriod }), moves, reconnect: await boardReconnects(sql, chat),
    waits: await chatWaits(sql, id),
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

/** A chat's own page: its setup as it really runs (BD35 BD36 BD37 BD29), the buttons that need no agent (BD38 BD52 to BD59), its history (BD40 BD57) and slowest answers (BD41). */
export function chatSetupSection(page: Page, home: Home, programs: Machine, a: Agents, s: Settings, d: ChatPageData): string {
  const c = d.chat;
  const setup = effectiveSetup(a, c);
  const nr = t(page, "notRecorded");
  const lists = startsWith(home, programs, a, c);
  const rows: [LineKey, string, Record<string, string>?][] = [
    ["chatMachine", esc(c.machine)],
    ["chatEngine", setup ? esc(engineName(setup.preset.engine)) : nr],
    ["chatModel", setup ? esc(setup.model) : nr],
    ["chatRanOn", d.ranOn ? esc(d.ranOn) : nr],
    ["chatEffort", setup ? esc(setup.preset.effort) : nr],
    ["chatPlatform", esc(c.server_name ? line("discordServerName", { server: c.server_name }) : platformName(c.platform))],
    ["chatProvider", setup ? esc(setup.preset.provider) : nr],
    ["chatPermissions", lists.permissions.length ? `<ul>${lists.permissions.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : nr],
    ["chatServers", lists.servers.length ? `<ul>${lists.servers.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : nr],
    ["chatCost", costWords(page, d.cost), { period: d.period }],
  ];
  const dl = `<h2>${t(page, "chatSetupHeading")}</h2><dl>${rows.map(([k, v, slots]) => `<dt>${t(page, k, slots)}</dt><dd>${v}</dd>`).join("")}</dl>`;
  // A change of setup, model or effort, which applies from the chat's next reply (BD54 EN15).
  const presetOptions = a.presets.map((p) => `<option value="${esc(presetId(p))}"${setup && presetId(setup.base) === presetId(p) ? " selected" : ""}>${esc(presetName(p))}</option>`).join("");
  // The effort it runs on stays as it is when an unchanged form is saved (EN15); the efforts its engine listed for the
  // model are the only choices, and another name may be typed for the engine to judge (EN25).
  const listed = setup ? d.listed?.[`${setup.preset.engine}/${setup.preset.provider}/${setup.model}`] ?? [] : [];
  const efforts = setup ? [...new Set([...listed, setup.preset.effort])] : [];
  const change = `<h2>${t(page, "chatChangeHeading")}</h2><form method="post" action="/chats/${c.id}/setup">` +
    `<p><label>${t(page, "chatEngine")} <select name="preset">${presetOptions}</select></label></p>` +
    `<p><label>${t(page, "chatModel")} <input name="model" value="${esc(setup?.model ?? "")}"></label></p>` +
    `<p><label>${t(page, "chatEffort")} <input name="effort" value="${esc(setup?.preset.effort ?? "")}" list="efforts-${c.id}"></label><datalist id="efforts-${c.id}">${efforts.map((e) => `<option value="${esc(e)}">${esc(e)}</option>`).join("")}</datalist></p>` +
    `<p>${t(page, "chatModelsOffered", { models: setup ? modelsOf(setup.preset).join(", ") : "" })}</p>` +
    `<button type="submit">${t(page, "settingsSave")}</button></form>`;
  // The chat's own compaction, or the household's (CH49).
  const compaction = `<h2>${t(page, "settingCompaction")}</h2><p>${t(page, "settingCompactionAbout")}</p><form method="post" action="/chats/${c.id}/compaction">` +
    `<input name="compaction" value="${esc(c.compaction ?? "")}" placeholder="${esc(compactionText(s.compaction))}"><p>${t(page, "chatCompactionDefault", { value: compactionText(s.compaction) })}</p>` +
    `<button type="submit">${t(page, "settingsSave")}</button></form>`;
  return dl + change + compaction + keptSection(page, s, c, d);
}

/** A chat's Kept running switch (SL01 SL02 SL03): what it does now, and the choices; unset follows the household default. */
function keptSection(page: Page, s: Settings, c: ChatRow, d: Pick<ChatPageData, "running" | "waits" | "overMemory" | "agent">): string {
  const kept = keptRunning(c, s);
  // Its agent's state as the store shows it: paused, stopped over its own memory limit, waiting for a slot, answering a
  // message, or kept running between messages (SL01 SL18 SL20 SL26).
  const state = c.paused ? "stateNotRunningPaused" : d.overMemory ? (kept ? "stateOverMemoryKept" : "stateOverMemoryPerMessage")
    : !d.agent?.fresh ? "stateOutOfTouch" : d.waits ? "stateWaitingMemory" : d.running ? "stateAnswering" : d.agent.running ? "stateRunning" : d.agent.starting ? "stateStarting" : "stateNotRunning";
  const choice = (value: string, key: LineKey) => `<form method="post" action="/chats/${c.id}/kept"><input type="hidden" name="kept" value="${value}"><button type="submit">${t(page, key)}</button></form>`;
  const now = `<p>${t(page, kept ? "chatKeptRunning" : "chatPerMessage")}${c.kept === null || c.kept === undefined ? ` ${t(page, "chatKeptDefault")}` : ""}</p>`;
  return `<h2>${t(page, "chatKeptLabel")}</h2>${state ? `<p>${t(page, state)}${d.agent?.at ? ` · ${t(page, "asOf", { time: time(page, d.agent.at) })}` : ""}</p>` : ""}${now}` + (kept ? choice("per-message", "buttonPerMessage") : choice("kept", "buttonKeepRunning")) +
    (c.kept === null || c.kept === undefined ? "" : choice("default", "buttonHouseholdDefault"));
}

export function chatButtons(page: Page, d: ChatPageData): string {
  const c = d.chat;
  const out: string[] = [];
  if (c.state === "archived") out.push(button(page, `/chats/${c.id}/reopen`, "buttonReopen"));
  if (c.state === "open" && !c.gone_at) out.push(button(page, `/chats/${c.id}/compact`, "buttonCompact"));
  if (d.reconnect) out.push(`<p><strong>${t(page, "boardChannelGoneLead")}</strong> ${t(page, "boardChannelGone", { chat: c.name })}</p>` + button(page, `/chats/${c.id}/reconnect`, "buttonReconnect"));
  out.push(button(page, `/chats/${c.id}/${c.paused ? "resume" : "pause"}`, c.paused ? "buttonResume" : "buttonPause"));
  for (const m of d.moves) if (m.cancellable) out.push(`<p>${esc(m.label)}</p>` + button(page, `/jobs/${m.id}/stop`, "buttonCancel"));
  out.push(button(page, `/chats/${c.id}/restart`, "buttonRestart"));
  return `<h2>${t(page, "chatActionsHeading")}</h2>${out.join("")}`;
}

export function chatHistory(page: Page, d: ChatPageData): string {
  // Each message its own anchor, which a chart's link to it opens (GF12).
  const items = d.history.map((m) => `<li id="message-${m.id}"><time>${esc(time(page, new Date(m.at)))}</time> <strong>${esc(m.who ?? line("agentYou"))}</strong> ${esc(m.text)}${m.answer ? `<p>${esc(m.answer)}</p>` : ""}</li>`).join("");
  const older = d.more ? `<p><a href="/chats/${d.chat.id}?before=${d.history.at(-1)!.id}">${t(page, "chatOlder")}</a></p>`
    : d.chat.history_moved_at ? `<p>${t(page, "chatHistoryMoved", { date: time(page, new Date(d.chat.history_moved_at)) })} <a href="/backup">${t(page, "backupReadHistory")}</a></p>` : "";
  const slow = d.slowest.map((m) => {
    const at = (x: Date | null) => (x ? esc(time(page, new Date(x))) : t(page, "notRecorded"));
    return `<li><p>${esc(m.text)}</p><p>${t(page, "chatSlowTimes", { received: at(m.received), acked: at(m.acked), started: at(m.started), answered: at(m.answered), delivered: at(m.delivered) })}</p>` +
      (m.said.length ? `<ul>${m.said.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p>${t(page, "chatSlowNothingSaid")}</p>`) + `</li>`;
  }).join("");
  return `<h2>${t(page, "chatHistoryHeading")}</h2><ul>${items}</ul>${older}<h2>${t(page, "chatSlowHeading")}</h2>${slow ? `<ul>${slow}</ul>` : `<p>${t(page, "notRecorded")}</p>`}`;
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
    case "reconnect":
      if (!chat.gone_at) return line("chatNotGone", { chat: chat.name });
      await request(sql, { chat: chat.id, kind: "reconnect", person: chat.person, at: now });
      return line("boardAsked", { chat: chat.name });
    case "pause":
    case "resume":
      await sql`update chats set paused = ${what === "pause"} where id = ${chat.id}`;
      return line("settingsSaved");
    case "restart":
      // The running turn's engine ends, as a stall restart ends it; the next message starts the engine again, and the
      // cut-off turn does not carry on by itself (BD59 CT06).
      return line((await stopTurns(sql, chat.id, true)) ? "chatRestarted" : "chatNoTurn");
    case "compaction": {
      const typed = text("compaction");
      if (typed) {
        const c = parseCompaction(typed);
        if ("reason" in c) return line("settingsBad", { setting: line("settingCompaction"), reason: c.reason });
        await sql`update chats set compaction = ${compactionText(c.value)} where id = ${chat.id}`;
      } else await sql`update chats set compaction = null where id = ${chat.id}`;
      return line("settingsSaved");
    }
    case "kept": {
      // The switch is the chat's own; the runtime starts or ends its agent by it at its next tick (SL01 SL18).
      const v = text("kept");
      if (v !== "kept" && v !== "per-message" && v !== "default") return null;
      const kept = v === "default" ? null : v === "kept";
      await sql`update chats set kept = ${kept} where id = ${chat.id}`;
      const how = keptRunning({ kept }, readSettings(home.settings).settings);
      return line("chatKeptSaved", { chat: chat.name, how: line(how ? "chatKeptHow" : "chatPerMessageHow") });
    }
    case "setup": {
      const a = readSettings(home.settings).agents;
      // A chat whose approved setup is gone can still be given one that is there (BD54 EN12).
      const now0 = effectiveSetup(a, chat);
      const preset = findPreset(a, text("preset"));
      if (!preset) return line("lineSetupChangeRefused", { chat: chat.name, reason: line("presetGone") });
      // The form shows the whole setup: what differs from it is what the person asked, and only that is kept (EN15).
      const asked: Asked = {};
      if (presetId(preset) !== (now0 && presetId(now0.base))) asked.preset = presetId(preset);
      if (text("model") && text("model") !== now0?.model) asked.model = text("model");
      if (text("effort") && text("effort") !== now0?.preset.effort) asked.effort = text("effort");
      const c = resolveChange(a, chat, asked);
      if ("refused" in c) return line("lineSetupChangeRefused", { chat: chat.name, reason: c.refused });
      const unlisted = asked.effort ? await setupEffortUnlisted(sql, a, c, chat.machine) : null;
      if (unlisted) return line("lineSetupChangeRefused", { chat: chat.name, reason: unlisted });
      await request(sql, { chat: chat.id, kind: "change", person: chat.person, args: { ...asked }, at: now });
      return line("boardSetupAsked", { chat: chat.name, parts: c.parts });
    }
  }
  return null;
}

export { stopFromBoard };

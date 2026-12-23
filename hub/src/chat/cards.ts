import { cleaned, redact } from "../secrets/redact.ts";
export { cleaned, redact } from "../secrets/redact.ts";
import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import type { TurnEvent } from "../engines/driver.ts";
import { presetFor } from "../engines/presets.ts";
import type { Log } from "../log.ts";
import { allowed, readSettings, type AfterAnswer, type Detail, type Settings, type WhileWorking } from "../settings/settings.ts";
import { settleWarnings, warningKey, type Finding, type Said } from "../store/store.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { mediaWait } from "../voice/words.ts";
import { said } from "../text/said.ts";
import type { Button, ChatApp, Done, Platform, Posted } from "./app.ts";
import { blocked, listed, send, type ChatRow, type Sent, type SendDeps } from "./posts.ts";
import { holders, slotCount, waitOf } from "../slots/slots.ts";
import { waitCause } from "../logins/state.ts";
import { readerSubject } from "../voice/images.ts";

// The status card (page 202) and the wait reasons it names (page 201): one card per person's message, kept in the
// store with the platform's id of its post, so it is edited in place and never posted twice, also after a restart
// (PC02). The turn writes what the engine really did (PC04); the posting side renders the card from the store with the
// choices as they are now (PC21) and posts or edits it, beside the answer's posts and never in their way (PC09).

/** One step of the engine, as the card keeps it: a tool with what it was given, or a text (PC04). */
export interface CardEvent { kind: "tool" | "text"; name?: string; input?: Record<string, unknown> }

export interface CardRow {
  message: number; chat: number; started_at: Date | null; events: CardEvent[]; reported: string[]; last_step_at: Date | null;
  reason: Said | null; reason_limit: string | null; spoke: string[]; stop_asked: boolean;
  platform_id: string | null; shown: string | null; shown_state: string | null; edited_at: Date | null; tries: number; next_try_at: Date | null;
  removed: boolean; hourglass: string | null; settled: boolean; stop_cause: string | null; commands?: Record<string, string>;
  /** Whether an edit or a removal of the card is held back by Its own messages being off (X08). */
  held?: boolean;
}

// ---- The turn's side, on the machine the chat runs on ----

/** The card of a turn that starts now: it appears with the turn, before the engine has said anything (PC03). */
export async function openCard(sql: SQL, chat: number, message: number, at: Date): Promise<void> {
  await sql`insert into cards (message, chat, started_at) values (${message}, ${chat}, ${at})
            on conflict (message) do update set started_at = excluded.started_at`;
}

/** One step of the engine onto its card, a tool or a text (PC04): nothing else ever adds one. */
export async function cardEvent(sql: SQL, message: number, e: TurnEvent, at: Date): Promise<void> {
  // A tool's end is a sign of life and ends its own command's clock, and is no step of its own (SR05).
  if (e.kind === "toolEnd") {
    // One the engine named ends its own clock; one it did not name ends the oldest the Hub named for it.
    await sql`update cards set last_step_at = ${at}, commands = commands - coalesce(${e.id ?? null}::text,
              (select min(k) from jsonb_object_keys(commands) k where k like 'hub:%'), '') where message = ${message}`;
    return;
  }
  if (e.kind !== "tool" && e.kind !== "text") return;
  const kept: CardEvent = e.kind === "tool" ? { kind: "tool", name: e.name, ...(e.input ? { input: e.input } : {}) } : { kind: "text" };
  // A tool's start starts its own command's clock, by the engine's ID of it, kept while it runs; a plan's update is no
  // command, and a tool reported only once it ran has no ID to wait for.
  // One the engine gives no ID gets the Hub's own, ordered by its start, so it has its clock all the same (SR05).
  const command = e.kind === "tool" && e.name !== "update_plan" ? e.id ?? `hub:${at.toISOString()}:${Math.random().toString(36).slice(2, 8)}` : null;
  await sql`update cards set events = events || ${JSON.stringify(cleaned([kept]))}::text::jsonb, last_step_at = ${at},
            commands = case when ${command}::text is null then commands else commands || jsonb_build_object(${command}::text, ${at.toISOString()}::text) end where message = ${message}`;
}

/** One event as the engine reported it, kept whole beside the steps for Everything (PC17): as its text, its order of fields kept. */
export async function cardReported(sql: SQL, message: number, event: Record<string, unknown>): Promise<void> {
  await sql`update cards set reported = reported || ${JSON.stringify([JSON.stringify(cleaned(event))])}::text::jsonb where message = ${message}`;
}

/** The messages whose card asked to stop their turn: the turn's machine ends each one's engine (PC30). */
export async function stopsAsked(sql: SQL, messages: number[]): Promise<number[]> {
  if (!messages.length) return [];
  return (await sql`select message from cards where stop_asked and message in ${sql(messages)}` as { message: number }[]).map((r) => Number(r.message));
}

/** A machine that runs chats says it does, every second: the main machine judges it in touch by this (MS24). */
export async function beat(sql: SQL, machine: string, at: Date): Promise<void> {
  await sql`insert into in_touch (machine, at) values (${machine}, ${at}) on conflict (machine) do update set at = excluded.at`;
}

/** How long a machine may go without a beat before the card says it is out of touch. */
export const TOUCH_MS = 10_000;

// ---- What a card says ----

/** The running time as a person reads it: 40s, 1m 10s, 26m, 2h 5m. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
}

/** A tool's name without the engine's way of naming an MCP server's tool: Claude Code's and Codex's `mcp__server__tool`, OpenCode's `server_tool`. */
function toolOf(name: string): { server: string | null; tool: string } {
  const mcp = name.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return { server: mcp[1]!, tool: mcp[2]! };
  const open = name.match(/^(imprnt|hub)_(.+)$/);
  return open ? { server: open[1]!, tool: open[2]! } : { server: null, tool: name };
}

const SHELL = new Set(["Bash", "shell", "bash"]);
const READ = new Set(["Read", "read"]);
const EDIT = new Set(["Edit", "MultiEdit", "NotebookEdit", "edit", "apply_patch", "patch"]);
const WRITE = new Set(["Write", "write"]);
const SEARCH = new Set(["Glob", "Grep", "LS", "glob", "grep", "list"]);
const WEB = new Set(["WebSearch", "WebFetch", "web_search", "webfetch", "websearch"]);
const PLAN = new Set(["TodoWrite", "todowrite", "update_plan"]);

/** What one step is, in the card's words (PC17): its name for each engine's tools, Core's vault tools by what they do. */
export function stepLine(e: CardEvent): Line {
  if (e.kind === "text") return line("stepReply");
  const { server, tool } = toolOf(e.name ?? "");
  if (server === "imprnt") {
    if (tool === "search") return typeof e.input?.open === "string" ? line("stepVaultNote", { note: clean(e.input.open) }) : line("stepVaultSearch");
    if (tool === "save") return line("stepVaultSave");
    if (tool === "undo") return line(typeof e.input?.commit === "string" && e.input.commit ? "stepVaultUndo" : "stepVaultHistory");
    return line("stepTool");
  }
  if (server) return line("stepTool");
  if (SHELL.has(tool)) return line("stepShell");
  if (READ.has(tool)) return line("stepRead");
  if (EDIT.has(tool)) return line("stepEdit");
  if (WRITE.has(tool)) return line("stepWrite");
  if (SEARCH.has(tool)) return line("stepSearch");
  if (WEB.has(tool)) return line("stepWeb");
  if (PLAN.has(tool)) return line("stepPlan");
  return line("stepTool");
}

/** What a step was given that a person recognizes: the command, the file, the search, the address, the note. */
const DETAIL_FIELDS = ["command", "file_path", "filePath", "notebook_path", "path", "pattern", "query", "url", "question", "open"];

/**
 * A link, and anything shaped like a token: a long run of letters and digits, a known key's prefix, a bearer or a
 * password value, a quoted one whole, escaped quotes inside it included.
 */
/** Links and anything shaped like a token removed, on one line, as a step's detail shows it (PC18). */
export const clean = (text: string): string => redact(text).replace(/\s+/g, " ").trim();

/** The detail of a step, cleaned (PC18); a long one is cut on Full and Trail, which may shorten, never on Everything. */
export function detailOf(e: CardEvent, most = 300): string | null {
  if (e.kind !== "tool" || !e.input) return null;
  let raw: string | undefined;
  for (const f of DETAIL_FIELDS) if (typeof e.input[f] === "string" && e.input[f]) { raw = e.input[f] as string; break; }
  if (raw === undefined) return null;
  const c = clean(raw);
  return c ? (c.length > most ? `${c.slice(0, most - 3)}...` : c) : null;
}

/** One event as the engine reported it, one line (PC17 Everything): nothing merged or shortened, links and tokens removed. */
const eventLine = (reported: string): string => JSON.stringify(cleaned(JSON.parse(reported)));

export interface Choices { whileWorking: WhileWorking; afterAnswer: AfterAnswer; detail: Detail }

/** A chat's choices: its own where it has one, else the global default (PC20), read at every edit (PC21). */
export const choicesOf = (chat: { while_working: string | null; after_answer: string | null; detail: string | null }, s: Settings): Choices => ({
  whileWorking: (chat.while_working as WhileWorking | null) ?? s.whileWorking,
  afterAnswer: (chat.after_answer as AfterAnswer | null) ?? s.afterAnswer,
  detail: (chat.detail as Detail | null) ?? s.detail,
});

/** The steps as lines that fit in one message: the newest kept, with how many earlier ones were left out (PC19). */
function fitted(lines: string[], room: number): string[] {
  const kept: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const cost = lines[i]!.length + 5;
    if (size + cost > room) {
      kept.unshift(line("cardEarlier", { count: i + 1 }));
      break;
    }
    size += cost;
    kept.unshift(lines[i]!);
  }
  return kept;
}

/** The card's body under its first line, by the detail level (PC17 PC18 PC19). */
function body(card: Pick<CardRow, "events" | "reported">, detail: Detail, room: number, done: boolean): string[] {
  const steps = card.events;
  if (detail === "off") return [];
  if (detail === "actions" || detail === "full") {
    // Once done, the last step is the last real action: the reply itself is the answer, already there.
    const last = done ? steps.filter((e) => e.kind === "tool").at(-1) ?? steps.at(-1) : steps.at(-1);
    if (!last) return [];
    const out = done ? [line("cardLast", { step: stepLine(last) })] : [];
    const d = detail === "full" ? detailOf(last) : null;
    if (d) out.push(line("cardDetail", { detail: d }));
    return fitted(out, room);
  }
  if (detail === "trail") {
    return fitted(steps.map((e) => { const d = detailOf(e, 200); return d ? line("cardTrailStepWith", { step: stepLine(e), detail: d }) : line("cardTrailStep", { step: stepLine(e) }); }), room);
  }
  return fitted(card.reported.map((e) => line("cardTrailStep", { step: eventLine(e) })), room);
}

/** Where a message stands, for its card. */
type Phase = "waiting" | "working" | "answered" | "undelivered" | "done" | "stopped" | "failed" | "withdrawn";

export interface View { text: string; lead?: string; buttons: Button[]; state: string; final: boolean }

interface Facts {
  card: CardRow;
  message: { id: number; outcome: string | null; answer: string | null; received_at: Date; acked_at: Date | null };
  /** The answer's posts: all delivered and when the last was, or how many tries the oldest undelivered one has had. */
  posts: { delivered: boolean; deliveredAt: Date | null; tries: number; any: boolean };
}

function phaseOf(f: Facts, tellAfter: number): Phase {
  const m = f.message;
  if (m.outcome === "withdrawn") return "withdrawn";
  // A cut-off turn that asks shows the same stopped card as a Stop, with what broke as its cause (CT09 PC16).
  if (m.outcome === "stopped" || (m.outcome === "cut" && f.card.stop_cause?.startsWith("broke"))) return "stopped";
  if (m.outcome !== null) return "failed";
  if (m.answer !== null) {
    if (f.posts.any && f.posts.delivered) return "done";
    return f.posts.tries >= tellAfter ? "undelivered" : "answered";
  }
  return f.card.started_at ? "working" : "waiting";
}

/**
 * What the card says now: null when it shows nothing (Reaction only, with no wait to explain, PC10 PC27). The card
 * says done only once the platform took every part of the answer (PC08); a stopped turn and an undelivered answer show
 * the whole card with a bold lead whatever the choice (PC16).
 */
export function viewOf(f: Facts, c: Choices, s: Settings, now: Date, room: number): View | null {
  const { card } = f;
  const phase = phaseOf(f, s.triesBeforeTelling);
  const since = (at: Date | null) => duration(now.getTime() - new Date(at ?? f.message.received_at).getTime());
  const reaction = c.whileWorking === "reaction";
  const reason = card.reason ? said(card.reason) : null;
  const heading = (text: string) => text.length <= room - 80 ? text : `${text.slice(0, Math.max(0, room - 83)).replace(/[\uD800-\uDBFF]$/, "")}...`;
  const withReason = (first: string) => heading(reason ? line("cardThen", { first, then: reason }) : first);
  const tools = card.events.filter((e) => e.kind === "tool").length;
  const steps = card.events;
  const stop: Button[] = [{ id: `stop:${card.message}`, label: line("buttonStop"), kind: "no" }];
  if (phase === "withdrawn") return { lead: line("leadWithdrawn"), text: line("cardWithdrawn"), buttons: [], state: phase, final: true };
  if (phase === "waiting") {
    if (!reason && (reaction || !card.platform_id)) return null;
    // While the message waits for a machine that is out of touch, the person who sent it can withdraw it (MS32).
    const buttons: Button[] = card.reason_limit === "machine" && !f.message.acked_at ? [{ id: `withdraw:${card.message}`, label: line("buttonWithdrawMessage"), kind: "no" }] : [];
    // While its media comes, the card's line is that wait with its time (VN21).
    const media = card.reason?.key === "waitDownloading" || card.reason?.key === "waitTranscribing" ? card.reason.key : null;
    return { text: media ? line(media, { time: since(null) }) : withReason(line("cardWaiting", { time: since(null) })), buttons, state: `waiting:${card.reason?.key ?? ""}:${buttons.length}`, final: false };
  }
  const ended = phase === "done" ? f.posts.deliveredAt : null;
  const time = since(card.started_at) ;
  if (phase === "working" || phase === "answered") {
    // Reaction only shows no card while it works: a card already there goes at its next update (PC10 PC21).
    if (reaction && !reason) return null;
    const last = steps.at(-1);
    let first = c.detail === "off" || !last || c.detail === "trail" || c.detail === "everything" ? line("cardWorking", { time }) : line("cardStep", { step: stepLine(last), time });
    const quiet = now.getTime() - new Date(card.last_step_at ?? card.started_at ?? f.message.received_at).getTime();
    if (quiet >= s.idleTime * 60_000) first = line("cardThen", { first, then: line("cardIdle", { ago: duration(quiet) }) });
    // The whole first line, its wait reason included, comes off the room before the steps are fitted (PC19).
    const head = withReason(first);
    const lines = [head, ...body(card, c.detail, room - head.length, false)];
    return { text: lines.join("\n"), buttons: phase === "working" ? stop : [], state: `${phase}:${card.reason?.key ?? ""}`, final: false };
  }
  const whole = (text: string, detail = c.detail) => { const head = heading(text); return [head, ...body(card, detail, room - head.length, true)].join("\n"); };
  if (phase === "stopped") {
    const cause = card.stop_cause === "archived" ? line("causeArchived") : card.stop_cause?.startsWith("broke") ? line("causeCutOff", { broke: line(card.stop_cause as LineKey) }) : line("causeStopPressed");
    return { lead: line("leadStopped"), text: whole(line("cardStopped", { cause })), buttons: [], state: phase, final: true };
  }
  if (phase === "undelivered") return { lead: line("leadNotDelivered"), text: whole(line("cardNotDelivered", { time })), buttons: [], state: phase, final: false };
  if (phase === "failed") {
    if (reaction && !card.platform_id) return null;
    return { text: whole(line("cardEnded", { time })), buttons: [], state: phase, final: true };
  }
  // Done: the time runs to the moment the platform took the last part (PC08 PC13).
  const doneTime = duration(new Date(ended ?? now).getTime() - new Date(card.started_at ?? f.message.received_at).getTime());
  const doneLine = tools === 0 ? line("cardDone", { time: doneTime }) : tools === 1 ? line("cardDoneOneCall", { time: doneTime }) : line("cardDoneCalls", { time: doneTime, count: tools });
  // An answer with no real step is the empty-answer line: the card ends with it under done.
  const empty = steps.length === 0 && !f.message.answer ? [line("cardEmptyAnswer")] : [];
  // What stays has its own level, whatever showed while it worked, an hourglass included (PC12).
  const left = c.afterAnswer === "line" || c.afterAnswer === "remove" ? doneLine : whole(doneLine, c.afterAnswer);
  return { text: [left, ...empty].join("\n"), buttons: [], state: "done", final: true };
}

// ---- The posting side, on the main machine ----

export interface CardDeps extends SendDeps { sql: SQL; machine: string; apps: Partial<Record<Platform, ChatApp>> }

export interface PersonLimits { ack_limit: number; start_limit: number; step_limit: number; delivery_limit: number }

/** The chats with a card to keep up, or a person's message still open that a wait may need a card for. */
export async function chatsWithCards(sql: SQL): Promise<number[]> {
  const rows = await sql`select distinct m.chat from messages m left join cards k on k.message = m.id
                         where m.kind = 'person' and ((k.message is not null and not k.settled) or (k.message is null and m.outcome is null and m.answer is null))
                         order by m.chat` as { chat: number }[];
  return rows.map((r) => Number(r.chat));
}

/** Whether a machine that runs chats has shown it does in the last seconds; the machine reading here always is. */
export async function inTouch(sql: SQL, machine: string, here: string, now: Date): Promise<boolean> {
  if (machine === here) return true;
  const rows = await sql`select at from in_touch where machine = ${machine}` as { at: Date }[];
  return !!rows[0] && now.getTime() - new Date(rows[0].at).getTime() < TOUCH_MS;
}

/**
 * Which of its sender's limits a message has passed now (MS13): acked and started are counted from when it came, and
 * after its first step only a stretch with no step longer than the step limit. The card and the Board count alike.
 */
export function passed(m: { received_at: Date; acked_at: Date | null; started_at: Date | null }, card: Pick<CardRow, "last_step_at"> | null, p: PersonLimits, now: number): "acked" | "started" | "step" | null {
  const waited = now - new Date(m.received_at).getTime();
  if (!m.acked_at) return waited >= p.ack_limit * 1000 ? "acked" : null;
  if (!m.started_at) return waited >= p.start_limit * 1000 ? "started" : null;
  const last = new Date(card?.last_step_at ?? m.started_at).getTime();
  return now - last >= p.step_limit * 1000 ? "step" : null;
}

/**
 * The reason a message waits: the first of page 201's fixed list that holds (MS15). The Hub knows these facts so far;
 * each later cause takes its place in this order: a machine out of touch (MS24), the session has it, an earlier
 * message first (MS08), a cause the Hub recorded, in its own words, and only then nothing that explains it (MS17).
 */
export async function reasonFor(sql: SQL, m: { id: number; chat: number; acked_at: Date | null; kind?: string; original_kind?: string | null }, chat: { machine: string; person: number }, s: ReturnType<typeof readSettings>, away: boolean, now: Date): Promise<Said> {
  // The chat's own state, in page 201's order: paused on the Board, being archived (MS15 CH15 BD38).
  const own = (await sql`select state, paused from chats where id = ${m.chat}` as { state: string; paused: boolean }[])[0];
  if (own?.paused) return { key: "waitPaused" };
  if (own?.state === "archiving") return { key: "waitArchiving" };
  if (away) return { key: "waitMachine", slots: { machine: chat.machine } };
  // A refused login, a used-up plan, no credit, a provider whose last try failed: the chat's own setup says (MS25 LG28).
  const row = (await sql`select * from chats where id = ${m.chat}` as ChatRow[])[0];
  const held = row ? await waitCause(sql, s, row, now, m.original_kind ?? m.kind ?? "person") : null;
  if (held) return held;
  // An image reader's effort that its model does not take holds the message with its fix (EN25 MS25).
  const reader = (await sql`select what from warnings where key = ${warningKey(chat.machine, "effort-refused", readerSubject(m.chat))}` as { what: Said }[])[0];
  if (reader) return { key: "waitEffort", slots: { cause: reader.what.slots!.cause! } };
  // No slot free on its machine, or its memory under pressure: it names the chats that hold the slots (SL19 SL15).
  const slot = await waitOf(sql, m.id);
  if (slot) {
    const names = await holders(sql, s, chat.machine, slot === "memory");
    // Under memory pressure with no agent of the Hub's running, what fills the machine is other programs.
    return { key: "waitMachineFull", slots: { slots: slot === "slots" || !names.length ? (await slotCount(sql, s, chat.machine)).total : names.length, holders: names.length ? listed(names) : line("slotsOtherPrograms") } };
  }
  // A compact by the chat's setting runs first, and the message waits for it; a chat never harvested only compacts (CH49 HV05).
  const compacting = await sql`select args->>'harvest' = 'true' as harvest from requests where chat = ${m.chat} and kind = 'compact' and state = 'open' and args->>'by' = 'setting' and step in ('waiting', 'harvesting') limit 1` as { harvest: boolean }[];
  if (compacting.length) return { key: compacting[0]!.harvest ? "waitCompacting" : "waitCompactingOnly" };
  if ((await sql`select 1 from warnings where kind = 'setup-changed' and key like ${`%setup-changed:${m.chat}`}`).length) return { key: "waitSetupChanged" };
  if (m.acked_at) return { key: "waitSessionHas" };
  const earlier = await sql`select 1 from messages where chat = ${m.chat} and id < ${m.id} and kind <> 'replied' and outcome is null
                            and acked_at is not null and (answer is null or exists (select 1 from posts where message = messages.id and kind = 'answer' and delivered_at is null)) limit 1`;
  if (earlier.length) return { key: "waitEarlier" };
  // The message's own media: its download, or a voice note's words (VN21).
  const media = await mediaWait(sql, m.id, now, s.settings.fileWait * 1000);
  if (media) return { key: media };
  // The chat's engine missing on its machine, as the turn recorded it (EN20). A right the bot lacks holds the whole chat,
  // its card included (IH15), so it never comes to this.
  const engine = presetFor(s.agents, String(chat.person))?.preset.engine;
  const recorded = engine ? await sql`select what from warnings where key = ${warningKey(chat.machine, "engine-missing", engine)}` as { what: Said }[] : [];
  if (recorded[0]) return recorded[0].what;
  return { key: "waitUnknown" };
}

/**
 * Keeps one chat's cards up: each open message's wait reason, spoken once per limit (MS14 MS16); each card rendered
 * from the store with the choices as they are now and posted or edited as needed, a routine change at most once per
 * Edit pace and a change of state at once (PC05); Reaction only's ⏳ (PC11); and Remove's deletion once the done
 * line has landed (PC12).
 */
export async function keepCards(deps: CardDeps, chatId: number): Promise<void> {
  const { sql, clock } = deps;
  const read = readSettings(deps.settingsFile);
  const s = read.settings;
  const chat = (await sql`select * from chats where id = ${chatId}` as (ChatRow & { while_working: string | null; after_answer: string | null; detail: string | null })[])[0];
  const app = chat && deps.apps[chat.platform];
  // Where the bot lacks a right, nothing is posted there, a card neither (IH15).
  if (!chat || !app || !chat.place || chat.gone_at || (await blocked(sql, chat.platform, chat.place))) return;
  const now = clock.now();
  const away = !(await inTouch(sql, chat.machine, deps.machine, now));
  // Each message by its own sender's limits (MS13).
  const rows = await sql`select m.id, m.chat, m.platform_id, m.outcome, m.answer, m.received_at, m.acked_at, m.started_at, m.answered_at, m.delivered_at,
                         m.held, exists (select 1 from turn_records r where r.message = m.id and r.ended = 'held') as was_held, p.ack_limit, p.start_limit, p.step_limit, p.delivery_limit, p.transcribe_limit
                         from messages m join people p on p.id = m.person left join cards k on k.message = m.id
                         where m.chat = ${chat.id} and m.kind = 'person' and ((k.message is not null and not k.settled) or (k.message is null and m.outcome is null and m.answer is null))
                         order by m.id` as ({ id: number; chat: number; platform_id: string; outcome: string | null; answer: string | null; delivered_at: Date | null; received_at: Date; acked_at: Date | null; started_at: Date | null; held: string | null; was_held: boolean; transcribe_limit: number } & PersonLimits)[];
  for (const m of rows) {
    let card = (await sql`select * from cards where message = ${m.id}` as CardRow[])[0] ?? null;
    if (m.outcome === null && m.answer === null) {
      let reason: Said | null = null;
      let reasonLimit: string | null = null;
      // A message waiting for a voice note's words has its person's Transcribe limit before its card says so (VN21).
      const limits = !m.acked_at && (await mediaWait(sql, m.id, now, read.settings.fileWait * 1000)) === "waitTranscribing" ? { ...m, ack_limit: m.transcribe_limit } : m;
      const limit = passed(m, card, limits, now.getTime());
      if (away) {
        // A machine out of touch is said each time it is, at once, acked or not (MS24), outside the late limits' bookkeeping.
        reason = await reasonFor(sql, m, chat, read, true, now);
        reasonLimit = "machine";
      } else if (limit) {
        // Each limit speaks once per message, kept in the store so a restart says nothing twice (MS16).
        const spoke = card?.spoke ?? [];
        if (!spoke.includes(limit) || card?.reason_limit === limit) { reason = await reasonFor(sql, m, chat, read, false, now); reasonLimit = limit; }
      } else if (m.held || (m.was_held && (await waitCause(sql, read, chat, now)))) {
        // A message a refusal held says why at once, as long as it waits (MS25), and through its retries until a try
        // works: a provider's last try failed holds from the first failure (MS15).
        reason = await reasonFor(sql, m, chat, read, false, now);
        reasonLimit = "held";
      } else if (await waitOf(sql, m.id)) {
        // So does a message that waits for a slot, while it waits (SL19).
        reason = await reasonFor(sql, m, chat, read, false, now);
        reasonLimit = "slot";
      }
      if (reason && !card) {
        await sql`insert into cards (message, chat) values (${m.id}, ${chat.id}) on conflict (message) do nothing`;
        card = (await sql`select * from cards where message = ${m.id}` as CardRow[])[0]!;
      }
      if (card && (JSON.stringify(card.reason) !== JSON.stringify(reason) || card.reason_limit !== reasonLimit)) {
        const spoke = reasonLimit && reasonLimit !== "machine" && !card.spoke.includes(reasonLimit) ? [...card.spoke, reasonLimit] : card.spoke;
        await sql`update cards set reason = ${reason}, reason_limit = ${reasonLimit}, spoke = ${sql.array(spoke, "text")} where message = ${m.id}`;
        card = { ...card, reason, reason_limit: reasonLimit, spoke };
      }
    } else if (card?.reason) {
      await sql`update cards set reason = null, reason_limit = null where message = ${m.id}`;
      card = { ...card, reason: null, reason_limit: null };
    }
    if (!card) continue;
    await keepCard(deps, app, chat, m, card, s, now);
  }
}

async function keepCard(deps: CardDeps, app: ChatApp, chat: ChatRow & { while_working: string | null; after_answer: string | null; detail: string | null }, m: { id: number; platform_id: string; outcome: string | null; answer: string | null; delivered_at: Date | null; received_at: Date; acked_at: Date | null }, card: CardRow, s: Settings, now: Date): Promise<void> {
  const { sql } = deps;
  if (card.next_try_at && new Date(card.next_try_at) > now) return;
  const posts = await sql`select count(*)::int as n, count(*) filter (where delivered_at is null)::int as open, max(delivered_at) as last,
                          coalesce(max(tries) filter (where delivered_at is null), 0)::int as tries
                          from posts where message = ${m.id} and kind = 'answer'` as { n: number; open: number; last: Date | null; tries: number }[];
  // An answer that posts nothing beside its preview landed when the turn ended.
  const quiet = posts[0]!.n === 0 && m.answer === "" && m.delivered_at ? m.delivered_at : null;
  const p = quiet ? { n: 1, open: 0, last: quiet, tries: 0 } : posts[0]!;
  const facts: Facts = { card, message: m, posts: { any: p.n > 0, delivered: p.n > 0 && p.open === 0, deliveredAt: p.last, tries: p.tries } };
  const c = choicesOf(chat, s);
  const view = viewOf(facts, c, s, now, app.limit - 200);
  // One send of the card's, through the one way out: a failure waits for its own next try, on the card's schedule
  // beside the answer's, which never waits for it (MS20 PC09). A new post renews typing (PC01).
  let pending: Extract<Sent, { ok: false }> | null = null;
  const sent = async (go: () => Promise<Posted>, done: (r: Extract<Sent, { ok: true }>) => Promise<void>, post = false) => (await send(deps, chat, pending?.tries ?? Number(card.tries), go, async (r) => {
    // A deleted target cannot be edited or replaced: PC02 allows only the original card.
    if (!r.ok && r.gone) {
      await sql`update cards set removed = true, settled = (hourglass is null), tries = ${pending?.tries ?? 0}, next_try_at = ${pending?.next ?? null} where message = ${m.id}`;
      return "settled";
    }
    if (!r.ok) { pending = r; await sql`update cards set tries = ${r.tries}, next_try_at = ${r.next} where message = ${m.id}`; return; }
    // A successful done line cannot erase a failed hourglass cleanup in the same pass.
    if (!pending) { card.tries = 0; await sql`update cards set tries = 0, next_try_at = null where message = ${m.id}`; }
    await done(r);
  }, post)).ok;
  const took = (done: Done): Posted => typeof done === "object" ? done : (done === "done" ? { ok: true, id: "" } : { ok: false, cause: line("sendRefused"), unsure: false });
  // Reaction only: ⏳ on the person's message on Discord, a message that is just ⏳ on Telegram, while the turn runs
  // (PC11). It goes once the answer has landed or the turn ended, or once the chat is set back to the card (PC21).
  const working = card.started_at !== null && m.outcome === null && !facts.posts.delivered;
  const glass = c.whileWorking === "reaction" && working;
  // Editing or removing what the Hub already posted, its ⏳ and its card, is the Its own messages permission (X08):
  // off, what is there stays as it is, and self-repair warns of a ⏳ left after the answer (SR07).
  const keep = allowed(deps.settingsFile, "ownMessages");
  const reactionBlocked = app.platform === "discord" && (await sql`select 1 from warnings where kind = 'bot-feature-rights'
    and key like ${`%:discord:%:${chat.place}:reactions`}`).length > 0;
  if (glass && !card.hourglass && !reactionBlocked) {
    const telegram = app.platform === "telegram";
    const ok = await sent(async () => (telegram ? await app.post(chat.place, line("cardHourglass")) : took(await app.react(chat.place, m.platform_id, line("cardHourglass"), true))), async (r) => {
      card.hourglass = telegram ? r.id : "reaction";
      await sql`update cards set hourglass = ${card.hourglass} where message = ${m.id}`;
    }, telegram);
    if (!ok) return;
  } else if (!glass && card.hourglass && keep) {
    // A ⏳ the platform refuses for good to take away, such as Telegram's message after 48 hours, is given up; one that
    // failed for now is tried again at the card's next try. Neither holds up the card itself (PC12 PC16).
    await sent(async () => {
      const gone = card.hourglass === "reaction" ? await app.react(chat.place, m.platform_id, line("cardHourglass"), false) : await app.remove(chat.place, card.hourglass!);
      return took(gone === "refused" ? "done" : gone);
    }, async () => {
      card.hourglass = null;
      await sql`update cards set hourglass = null where message = ${m.id}`;
    });
  }
  const want = view ? JSON.stringify({ text: view.text, lead: view.lead ?? null, buttons: view.buttons }) : null;
  // Remove edits the card to its done line first, and deletes it once that has landed (PC12).
  const remove = !!view && view.state === "done" && c.afterAnswer === "remove";
  // An edit or a removal of the card the switch holds back stays to do, running or done, so the switch on takes it up
  // and self-repair warns of it meanwhile (X08).
  const shows = !!card.platform_id && !card.removed;
  const held = !keep && shows && (!view || want !== card.shown || remove);
  if (held !== !!card.held) {
    await sql`update cards set held = ${held} where message = ${m.id}`;
    card.held = held;
  }
  if (view) {
    const shape = { card: true, ...(view.lead ? { lead: view.lead } : {}), buttons: view.buttons };
    const shown = async (r: Extract<Sent, { ok: true }>) => {
      // Keep each explanation people actually saw, including changed holders or limits for the same cause (BD41).
      const cause = card.reason ? JSON.stringify(card.reason) : null;
      await sql`update cards set platform_id = ${r.id}, shown = ${want}, shown_state = ${view.state}, edited_at = ${r.at},
                explanations = case when ${cause}::text is null or explanations ? ${cause} then explanations
                  else explanations || jsonb_build_object(${cause}::text, ${JSON.stringify({ at: r.at, text: view.text.split("\n")[0] })}::text::jsonb) end
                where message = ${m.id}`;
      Object.assign(card, { platform_id: r.id, shown: want, shown_state: view.state });
    };
    if (!card.platform_id) {
      // Steps posted anew under the reply, as after an hourglass, come without a sound: the reply has just made one.
      const steps = view.state === "done" && c.afterAnswer !== "line" && c.afterAnswer !== "remove";
      if (!(await sent(() => app.post(chat.place, view.text, steps ? { ...shape, silent: true } : shape), shown, true))) return;
    } else if (card.platform_id && !card.removed && want !== card.shown && keep) {
      const routine = card.shown_state === view.state;
      if (routine && card.edited_at && now.getTime() - new Date(card.edited_at).getTime() < s.editPace * 1000) return;
      if (!(await sent(() => app.edit(chat.place, card.platform_id!, view.text, shape), shown))) return;
    }
    if (remove && keep && card.platform_id && !card.removed && card.shown === want) {
      if (!(await sent(async () => took(await app.remove(chat.place, card.platform_id!)), async () => { card.removed = true; await sql`update cards set removed = true where message = ${m.id}`; }))) return;
    }
  } else if (card.platform_id && !card.removed && keep) {
    // Reaction only chosen while the card shows: the card goes, and comes back as a new one if the card is chosen again (PC21).
    if (!(await sent(async () => took(await app.remove(chat.place, card.platform_id!)), async () => {
      card.platform_id = null;
      await sql`update cards set platform_id = null, shown = null, shown_state = null where message = ${m.id}`;
    }))) return;
  }
  // Settled only once nothing is left to do to it: a card still to remove, or still showing after Reaction only was
  // chosen, is not.
  const gone = card.platform_id === null || card.removed;
  const final = view ? view.final && (gone || (card.shown === want && !remove)) : (m.outcome !== null || facts.posts.delivered) && gone;
  if (final && !card.hourglass) await sql`update cards set settled = true where message = ${m.id}`;
}

/** The chats, or the one chat asked for, that have a person's message open now, which show typing until the turn is over (PC01). */
export async function chatsTyping(sql: SQL, chat: number | null = null): Promise<{ id: number; platform: Platform; place: string }[]> {
  return await sql`select distinct c.id, c.platform, c.place from messages m join chats c on c.id = m.chat
                   where m.kind = 'person' and m.outcome is null and (${chat}::bigint is null or c.id = ${chat})
                   and (m.answer is null or exists (select 1 from posts p where p.message = m.id and p.kind = 'answer' and p.delivered_at is null))` as { id: number; platform: Platform; place: string }[];
}

/**
 * The Board's two warnings about waits, kept to what is true each second (X06): "A late message" while a message has
 * passed its person's limit for a stamp, until that stamp lands (MS07), and "A wait with no known reason" while a card
 * says nothing explains its wait (MS17).
 */
export async function waitWarnings(deps: CardDeps): Promise<void> {
  const { sql } = deps;
  const now = deps.clock.now();
  const rows = await sql`select m.id, m.answer, m.received_at, m.acked_at, m.started_at, m.answered_at, k.last_step_at, c.name, p.ack_limit, p.start_limit, p.step_limit, p.delivery_limit
                         from messages m join chats c on c.id = m.chat join people p on p.id = m.person left join cards k on k.message = m.id
                         where m.kind = 'person' and m.outcome is null and m.delivered_at is null` as any[];
  const findings: Finding[] = [];
  const at = now.getTime();
  const late = (id: number, chat: string, stamp: LineKey): Finding => ({ kind: "late-message", subject: String(id), what: { key: "lateWhat", slots: { chat, stamp: { key: stamp } } }, todo: { key: "lateTodo" }, facts: [] });
  const STAMPS = { acked: "stampAcked", started: "stampStarted", step: "stampStep" } as const;
  for (const r of rows) {
    // Until the answer, by the card's own count of the sender's limits, the step limit included (MS07 MS13).
    const limit = r.answer === null ? passed(r, r, r, at) : null;
    if (limit) findings.push(late(r.id, r.name, STAMPS[limit]));
    else if (r.answered_at && at - new Date(r.answered_at).getTime() >= r.delivery_limit * 1000) findings.push(late(r.id, r.name, "stampDelivered"));
  }
  const unknown = await sql`select k.message, c.name from cards k join chats c on c.id = k.chat where not k.settled and k.reason->>'key' = 'waitUnknown'` as { message: number; name: string }[];
  for (const u of unknown) findings.push({ kind: "unknown-wait", subject: String(u.message), what: { key: "unknownWaitWhat", slots: { chat: u.name } }, todo: { key: "unknownWaitTodo" }, facts: [] });
  await settleWarnings(sql, deps.machine, ["late-message", "unknown-wait"], findings, now);
}

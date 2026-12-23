import { KIND_NAMES } from "../../chat/intake.ts";
import { engineName, resolveChange } from "../../chat/setup.ts";
import { effortsOf, modelsOf, presetFor, presetId, presetName, type Agents } from "../../engines/presets.ts";
import type { Home } from "../../home.ts";
import { effectiveSetup } from "../../logins/state.ts";
import type { Machine } from "../../prerequisites.ts";
import { CHAT_HARVEST_LIMIT, suggested } from "../settings/amounts.ts";
import { unitOf } from "../units.ts";
import { afterChoices, DETAILS, SETTINGS, WHILE_WORKING, compactionText, harvestModeOf, parseCompaction, type Settings } from "../../settings/settings.ts";
import type { LineKey } from "../../text/catalog.ts";
import type { Download } from "../../voice/board.ts";
import { time, type Page } from "../html.ts";
import { CHAT_REFUSALS, CHOICE_NAMES, saysLine } from "../pages.ts";
import { HARVEST_MODES, HARVEST_NOW, QUIET_KINDS, agentPageState, chatPageState, clockOf, costWords, dayOf, effortOf, startsWith, type ChatPageData } from "../chats.ts";
import { keptRunning } from "../../chat/turns.ts";
import { renameBarred } from "../../chat/lifecycle.ts";
import { link, ln, noticeOf, plain, press, sd } from "./kit.ts";
import type { AttachmentView, ChatView, Control, Fact, Form, Input, Item, Link, Message } from "./types.ts";
import { attachmentLine, attachmentPath } from "../attachments.ts";
import { householdName } from "../../chat/names.ts";
import { dashboardUrl, SPENDING } from "../../grafana/board.ts";
import type { GrafanaAt } from "../../grafana/grafana.ts";
import type { ToolRow } from "../../tools/board.ts";

// A chat's page as data (BD29 BD35 to BD41 BD54 BD55 BD57 BD59 BD69 BD70 BD72 CH49 CH53 CT20 PC20 SL01): its state, the
// presses that need no agent, its setup and the forms that change it, its history and slowest answers, from the data
// the page draws, and the values behind them a program formats itself.

/** A message's words as the page resolves them, the light Markdown a chat app shows kept: a mention by its name, never an id (BD32). */
function talk(page: Page, text: string, d: ChatPageData): string {
  const m = d.mentions ?? { channels: {}, people: {} };
  const blocks: string[] = [];
  const out = text.replace(/\r\n?/g, "\n").trim()
    // A fenced block keeps its lines as they are.
    .replace(/\x60{3}[\w-]*\n?[\s\S]*?\x60{3}/g, (block) => `\u0000${blocks.push(block) - 1}\u0000`)
    .replace(/^-# /gm, "").replace(/^#{1,6} +/gm, "").replace(/^> ?/gm, "")
    .replace(/<#(\d+)>/g, (_, id: string) => m.channels[id] ? `#${m.channels[id]}` : ln(page, "chatViewOtherChannel"))
    .replace(/<@!?(\d+)>/g, (_, id: string) => m.people[id] ? `@${m.people[id]}` : ln(page, "chatViewSomeone"))
    .replace(/<@&\d+>/g, () => ln(page, "chatViewSomeone"))
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    // A time past what a date holds stays as written, as the page leaves it.
    .replace(/<t:(\d+)(?::\w)?>/g, (token, s: string) => { const at = new Date(Number(s) * 1000); return Number.isNaN(at.getTime()) ? token : time(page, at); })
    .replace(/\|\|([^|\n]+)\|\|/g, "$1")
    .replace(/\n{3,}/g, "\n\n");
  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => blocks[Number(i)]!);
}

/** The chat's state, worded by the function the Chats list words it with, its normal one included (BD70). */
function stateOf(page: Page, d: ChatPageData): ChatView["state"] {
  const s = chatPageState(d, page.zone);
  return { line: s.line, state: s.state, ...(s.status ? { kind: s.status.kind } : {}) };
}

/** Its agent's state as a fact of the overview, with when it was read in its tooltip (X19 SL01): only while it has one. */
function agentFact(page: Page, d: ChatPageData): Fact[] {
  const a = agentPageState(d);
  if (!a) return [];
  return [{ id: "agent", label: ln(page, "chatKeptLabel"), value: ln(page, a.key), state: a.state, ...(d.agent?.at ? { hint: ln(page, "asOf", { time: time(page, d.agent.at) }) } : {}) }];
}

/**
 * Every press of the chat in one list, for a program's toolbar: the one its state needs first (Stop, Resume, Reopen,
 * Reconnect), then Pause, Compact and Restart, quiet. Restart asks first while an answer runs, since that answer stops
 * and does not carry on (BD38 BD59 CH53).
 */
function toolbarOf(page: Page, d: ChatPageData): Control[] {
  const c = d.chat;
  const out: Control[] = [];
  if (d.running) out.push(press("stop", ln(page, "chatStop"), `/chats/${c.id}/stop`));
  if (c.state === "archived") out.push(press("reopen", ln(page, "buttonReopen"), `/chats/${c.id}/reopen`));
  else if (c.state === "open" && c.paused) out.push(press("resume", ln(page, "buttonResume"), `/chats/${c.id}/resume`));
  if (d.reconnect) out.push(press("reconnect", ln(page, "buttonReconnect"), `/chats/${c.id}/reconnect`));
  if (c.state !== "open") return out;
  if (!c.paused) out.push(press("pause", ln(page, "buttonPause"), `/chats/${c.id}/pause`, {}, "quiet"));
  if (!c.gone_at) out.push(press("compact", ln(page, "buttonCompact"), `/chats/${c.id}/compact`, {}, "quiet"));
  if (d.running || d.agent?.running) out.push(press("restart", ln(page, "buttonRestart"), `/chats/${c.id}/restart`, {}, "quiet", d.running ? { confirm: ln(page, "chatRestartConfirm") } : {}));
  return out;
}

/** Stop while a turn runs, then Resume while paused or Reopen while archived, and Restart while something of it runs (BD38 BD59). */
function headOf(page: Page, d: ChatPageData): { head: Control[]; headAbout?: string } {
  const c = d.chat;
  const head: Control[] = [];
  if (d.running) head.push(press("stop", ln(page, "chatStop"), `/chats/${c.id}/stop`));
  if (c.state === "archived") head.push(press("reopen", ln(page, "buttonReopen"), `/chats/${c.id}/reopen`));
  else if (c.state === "open" && c.paused) head.push(press("resume", ln(page, "buttonResume"), `/chats/${c.id}/resume`));
  const restart = c.state === "open" && (d.running || d.agent?.running);
  if (restart) head.push(press("restart", ln(page, "buttonRestart"), `/chats/${c.id}/restart`, {}, "quiet"));
  return { head, ...(restart ? { headAbout: ln(page, "chatRestartAbout") } : {}) };
}

/** What needs a person: a gone channel, a cut-off turn, its machine out of touch, the archived note, a failed harvest, a move to cancel (CH53 CT20 BD55 HV36). */
function needsOf(page: Page, d: ChatPageData): Item[] {
  const c = d.chat;
  const out: Item[] = [];
  if (d.reconnect) out.push({ id: "reconnect", title: ln(page, "boardChannelGoneLead"), lines: [ln(page, "boardChannelGone", { chat: c.name })], controls: [press("reconnect", ln(page, "buttonReconnect"), `/chats/${c.id}/reconnect`)] });
  for (const [i, q] of (d.cutOff ?? []).entries()) {
    out.push({ id: `cut:${q.message ?? `n${i}`}`, title: ln(page, "chatCutOffLead"),
      lines: [q.at ? ln(page, "chatCutOff", { time: time(page, new Date(q.at)), person: q.person }) : ln(page, "chatCutOffNoMessage", { person: q.person })],
      name: ln(page, "stateCutOff"), ...(q.at ? { value: time(page, new Date(q.at)) } : {}), controls: [] });
  }
  const away = c.state === "open" && !c.gone_at && d.agent !== undefined && !d.agent.fresh;
  if (away) {
    out.push({ id: "away", title: ln(page, d.agent?.at ? "chatOutOfTouch" : "chatOutOfTouchNever", { machine: c.machine, ...(d.agent?.at ? { time: time(page, d.agent.at) } : {}) }),
      name: c.machine, value: d.agent?.at ? ln(page, "chatOutOfTouchValue", { time: time(page, d.agent.at) }) : ln(page, "chatOutOfTouchNeverValue"),
      controls: [link("status", ln(page, "chatOutOfTouchSee"), "/", false)] });
  }
  if (c.state === "archived") out.push({ id: "archived", title: ln(page, "chatArchivedNote"), controls: [] });
  // A failed harvest, with why and Try again, until a later harvest of the chat works (HV22 HV36).
  const f = c.harvest_failed;
  if (f) {
    const why = sd(page, { key: f.key, ...(f.slots ? { slots: f.slots } : {}) });
    out.push({ id: "harvest-failed", title: ln(page, "chatHarvestFailedLead"), lines: [`${why}.`, ln(page, f.again ? "harvestFailedTodoAgain" : "harvestFailedTodoPerson")],
      name: ln(page, "chatHarvestFailedName"), value: why,
      controls: [press("again", ln(page, "buttonTryAgain"), `/chats/${c.id}/harvest-again`)] });
  }
  for (const m of d.moves) out.push({ id: `move:${m.id}`, title: m.label, name: m.label, controls: m.cancellable ? [press("cancel", ln(page, "buttonCancel"), `/jobs/${m.id}/stop`, {}, "quiet")] : [] });
  return out;
}

const save = (page: Page, path: string): Control & { type: "press" } => press("save", ln(page, "settingsSave"), path, {}, "primary");

/** Its Agent card while open: between messages as a pick of three, Pause and Compact (SL01 SL02 SL03 BD38). */
function agentOf(page: Page, d: ChatPageData, s: Settings): ChatView["agent"] {
  const c = d.chat;
  if (c.state !== "open") return undefined;
  const own = c.kept === null || c.kept === undefined ? "default" : c.kept ? "kept" : "per-message";
  const choices: [string, LineKey][] = [["kept", "buttonKeepRunning"], ["per-message", "buttonPerMessage"], ["default", "buttonHouseholdDefault"]];
  const presses: Control[] = [];
  if (!c.paused) presses.push(press("pause", ln(page, "buttonPause"), `/chats/${c.id}/pause`, {}, "quiet"));
  if (!c.gone_at) presses.push(press("compact", ln(page, "buttonCompact"), `/chats/${c.id}/compact`, {}, "quiet"));
  return {
    form: { id: "kept", title: ln(page, "chatKeptHeading"), pick: true, submit: save(page, `/chats/${c.id}/kept`),
      inputs: [{ id: "kept", name: "kept", label: ln(page, "chatKeptHeading"), kind: "segmented", value: [own], choices: choices.map(([value, key]) => ({ value, label: ln(page, key) })),
        tip: ln(page, "chatKeptTip"), resolved: keptRunning({ kept: null, general: c.general }, s) ? "kept" : "per-message" }] },
    now: ln(page, d.kept ? "chatKeptRunning" : "chatPerMessage"),
    presses, ...(presses.length ? { about: ln(page, "chatPressesAbout") } : {}),
  };
}

/** Its own choices for While it works, After the answer and Detail, or the default for an empty one, offered last (PC20 BD75). */
const PROGRESS_TIPS: Record<"whileWorking" | "afterAnswer" | "detail", LineKey> = { whileWorking: "chatWhileWorkingTip", afterAnswer: "chatAfterAnswerTip", detail: "chatDetailTip" };

function progressOf(page: Page, d: ChatPageData, s: Settings): Form {
  const c = d.chat as ChatPageData["chat"] & { while_working?: string | null; after_answer?: string | null; detail?: string | null };
  const input = (key: "whileWorking" | "afterAnswer" | "detail", value: string | null | undefined, choices: readonly string[]): Input => ({
    id: key, name: key, label: ln(page, SETTINGS[key].label), kind: "choice", value: [value ?? ""],
    tip: ln(page, PROGRESS_TIPS[key]), resolved: String(s[key]),
    choices: [...choices.map((v) => ({ value: v, label: ln(page, CHOICE_NAMES[v]!) })), { value: "", label: ln(page, "buttonHouseholdDefault") }],
  });
  return { id: "progress", title: ln(page, "chatProgressHeading"), about: ln(page, "chatProgressAbout"), apply: true, submit: save(page, `/chats/${c.id}/progress`),
    inputs: [input("whileWorking", c.while_working, WHILE_WORKING), input("afterAnswer", c.after_answer, afterChoices(c.after_answer, s.afterAnswer)), input("detail", c.detail, DETAILS)] };
}

/** Its setup as it really runs (BD35 BD36 BD37 BD29). */
function setupOf(page: Page, a: Agents, d: ChatPageData, lists: ReturnType<typeof startsWith>, spending: Spending): ChatView["setup"] {
  const c = d.chat;
  const setup = effectiveSetup(a, c);
  const nr = ln(page, "notRecorded");
  const away = c.state === "open" && !c.gone_at && d.agent !== undefined && !d.agent.fresh;
  const fact = (id: string, label: string, value: string, more: Partial<Fact> = {}): Fact => ({ id, label, value, ...more });
  const effort = setup ? effortOf(setup, d.listed) : undefined;
  const facts: Fact[] = [
    fact("machine", ln(page, "chatMachine"), c.machine, away ? { link: link("status", c.machine, "/", false) } : {}),
    fact("setup", ln(page, "chatEngine"), setup ? presetName(setup.base) : nr),
    fact("engine", ln(page, "chatEngineLabel"), setup ? engineName(setup.preset.engine) : nr),
    fact("model", ln(page, "chatModel"), setup ? setup.model : nr),
    ...(d.ranOn && setup && d.ranOn === setup.model ? [] : [fact("ranOn", ln(page, "chatRanOn"), d.ranOn ?? nr)]),
    ...(effort ? [fact("effort", ln(page, "chatEffort"), effort === "default" ? ln(page, "chatEffortEngine") : effort)] : []),
    fact("platform", ln(page, "chatPlatform"), c.server_name ? ln(page, "discordServerName", { server: c.server_name }) : ln(page, c.platform === "discord" ? "platformDiscord" : "platformTelegram")),
    fact("provider", ln(page, "chatProvider"), setup ? setup.preset.provider : nr),
    fact("cost", ln(page, "chatCost", { period: d.period }), plain(costWords(page, d.cost)), { amount: d.cost.sum, plan: d.cost.plan, ...spending.period }),
    fact("costTotal", ln(page, "chatCostTotal"), plain(costWords(page, d.total)), { amount: d.total.sum, plan: d.total.plan, ...spending.total }),
    ...(lists.permissions.length ? [] : [fact("permissions", ln(page, "chatPermissions"), nr)]),
    ...(lists.servers.length ? [] : [fact("servers", ln(page, "chatServers"), nr)]),
  ];
  return {
    title: ln(page, "chatSetupHeading"), facts,
    ...(lists.permissions.length ? { permissions: { label: ln(page, "chatViewPermissions", { n: lists.permissions.length }), list: lists.permissions } } : {}),
    ...(lists.servers.length ? { servers: { label: ln(page, "chatServers"), list: lists.servers } } : {}),
  };
}

/** Each cost's link to Grafana's spending, narrowed to the chat and to the cost's own time, while Grafana answers (GF07 BD58). */
type Spending = { period?: { link: Link }; total?: { link: Link } };
function spendingOf(page: Page, d: ChatPageData, s: Settings, at: GrafanaAt | null | undefined): Spending {
  if (!at) return {};
  const c = d.chat;
  const open = (from: string) => ({ link: link("spending", ln(page, "grafanaOpen"), dashboardUrl(at, SPENDING, { chat: householdName(c, c.person_name) }, { from, to: "now" }), true) });
  return { period: open(`now-${s.spendPeriod}d`), total: open(String(new Date(c.added_at).getTime())) };
}

/**
 * Each tool server that is its person's tool with a sign-in or a key, linked to that tool's login; one that does not
 * work now marked in the words the Board's chat page says it in (LG38).
 */
function serverToolsOf(page: Page, servers: string[], tools: ToolRow[], person: number): ChatView["overview"]["serverTools"] {
  return servers.flatMap((server) => {
    const r = tools.find((t) => t.spec.name === server);
    if (!r) return [];
    const mark = r.state === "ok" ? undefined : r.spec.login === "key" ? r.said[0] : r.said.join(" · ") || ln(page, "toolRowNotSignedIn");
    return [{ server, link: link(`tool:${server}`, server, `/settings/people/${person}#tool-${encodeURIComponent(server)}`, false), ...(mark ? { mark: plain(mark) } : {}) }];
  });
}

/** The facts that are no choice of the chat's settings, with its permissions as rules and its tool servers (BD35 BD37 BD58). */
const OVERVIEW = ["machine", "platform", "engine", "provider", "ranOn", "cost", "costTotal"];
function overviewOf(page: Page, setup: ChatView["setup"], agent: Fact[], lists: ReturnType<typeof startsWith>, tools: ToolRow[], personId: number): ChatView["overview"] {
  return { facts: [...agent, ...OVERVIEW.flatMap((id) => setup.facts.filter((f) => f.id === id))], permissions: lists.rules, servers: lists.servers,
    serverTools: serverToolsOf(page, lists.servers, tools, personId), personId };
}

/**
 * The chat's preset, its only agent choice, applied from the chat's next reply (BD54 EN03 EN15): `default` while it
 * follows its default preset, which `resolved` names (EN37).
 */
function changeOf(page: Page, a: Agents, d: ChatPageData): Form {
  const c = d.chat;
  const setup = effectiveSetup(a, c);
  const asked = d.pending ? resolveChange(a, c, d.pending) : null;
  const pending = asked && !("refused" in asked) ? [ln(page, "chatChangePending", { parts: asked.parts })] : [];
  // A setup no longer on the list selects the first preset, as the page's select does with none marked.
  const ids = a.presets.map(presetId);
  const chosen = setup && ids.includes(presetId(setup.base)) ? presetId(setup.base) : ids[0];
  // A preset of another engine first saves the talk and writes a handover, so a program asks before it applies one (EN15).
  const other = (engine: string) => setup && engine !== setup.preset.engine ? { confirm: ln(page, "chatEngineSwitchConfirm") } : {};
  const fallsTo = presetFor(a, String(c.person))?.preset;
  return {
    id: "change", title: ln(page, "chatChangeHeading"), ...(pending.length ? { lines: pending } : {}),
    apply: true, submit: save(page, `/chats/${c.id}/setup`),
    inputs: [
      { id: "preset", name: "preset", label: ln(page, "chatEngine"), kind: "choice", value: c.preset_follows ? ["default"] : chosen === undefined ? [] : [chosen], tip: ln(page, "chatPresetTip"),
        choices: [...a.presets.map((p) => ({ value: presetId(p), label: presetName(p), ...other(p.engine) })), { value: "default", label: ln(page, "buttonHouseholdDefault"), ...(fallsTo ? other(fallsTo.engine) : {}) }],
        ...(fallsTo ? { resolved: presetId(fallsTo) } : {}) },
    ],
  };
}

/** Its name with Rename, only where a rename can apply (BD72 CH63). */
function renameOf(page: Page, d: ChatPageData): Form | undefined {
  const c = d.chat;
  if (renameBarred(c)) return undefined;
  return { id: "name", title: ln(page, "chatNameLabel"), inputs: [{ id: "name", name: "name", label: ln(page, "chatNameLabel"), kind: "text", value: [c.name] }],
    submit: press("rename", ln(page, "buttonRename"), `/chats/${c.id}/rename`) };
}

const HARVEST_TIPS = { nightly: "chatHarvestNightlyTip", compact: "chatHarvestCompactTip", never: "chatHarvestNeverTip" } as const satisfies Record<string, LineKey>;

/** When it is harvested, a pick of three with what the current one does, and its own longer time limit in minutes (HV05 HV15). */
function harvestOf(page: Page, s: Settings, d: ChatPageData): ChatView["harvest"] {
  const c = d.chat;
  // A chat with no harvest of its own follows the household's, named by what it comes to (HV42).
  const own = c.harvest_mode ?? "default";
  const mode = harvestModeOf(c, s);
  const choices: [string, LineKey][] = [...HARVEST_MODES, ["default", "buttonHouseholdDefault"]];
  return {
    form: { id: "harvest", title: ln(page, "chatHarvestHeading"), pick: true, submit: save(page, `/chats/${c.id}/harvest`),
      inputs: [{ id: "mode", name: "mode", label: ln(page, "chatHarvestHeading"), kind: "segmented", value: [own], choices: choices.map(([value, key]) => ({ value, label: ln(page, key) })),
        tip: ln(page, HARVEST_TIPS[mode], { time: s.harvestTime }), resolved: s.harvestMode }] },
    now: ln(page, HARVEST_NOW[mode], { time: s.harvestTime }),
    limit: { id: "harvest-limit", title: ln(page, SETTINGS.harvestLimit.label), apply: true, submit: save(page, `/chats/${c.id}/harvest-limit`),
      inputs: [{ id: "limit", name: "limit", label: ln(page, SETTINGS.harvestLimit.label), ...unitOf(page, "unitMinutes"), measure: "minutes", suggestions: suggested(CHAT_HARVEST_LIMIT.filter((n) => n > s.harvestLimit)), kind: "number", min: 1, max: 10_080, value: [c.harvest_limit == null ? "" : String(c.harvest_limit)],
        placeholder: String(s.harvestLimit), help: ln(page, "chatHarvestLimitAbout", { minutes: s.harvestLimit }), tip: ln(page, "chatHarvestLimitTip") }] },
  };
}

/** Its history, newest first, and its slowest answers with what the Hub said meanwhile (BD40 BD41 BD57). */
function historyOf(page: Page, d: ChatPageData): Pick<ChatView, "history" | "slowest"> {
  const cut = new Set((d.cutOff ?? []).flatMap((q) => q.message === null ? [] : [q.message]));
  const files = (m: number, side: "in" | "out"): AttachmentView[] => (d.attachments ?? []).filter((a) => a.message === m && a.side === side)
    .map((a) => ({ id: a.id, fileName: a.name, kind: a.kind, size: a.size, path: attachmentPath(Number(d.chat.id), a), ...(a.kind === "image" ? {} : { line: attachmentLine(a) }) }));
  const messages: Message[] = d.history.map((m) => {
    const at = new Date(m.at);
    const isCut = cut.has(Number(m.id));
    const sent = files(Number(m.id), "in"), back = files(Number(m.id), "out");
    return {
      id: `msg:${m.id}`, message: Number(m.id), at: at.toISOString(), day: dayOf(page, at), time: clockOf(page, at),
      who: m.id < 0 ? ln(page, "chatViewHub") : m.who ?? ln(page, "agentYou"), hub: m.id < 0 || QUIET_KINDS.has(m.kind ?? ""), cut: isCut,
      ...(isCut ? { cutMark: ln(page, "chatCutOffMark") } : {}), text: talk(page, m.text, d), ...(sent.length ? { files: sent } : {}),
      ...(m.answer || back.length ? { answer: { who: d.chat.name, text: talk(page, m.answer ?? "", d), ...(back.length ? { files: back } : {}) } } : {}),
    };
  });
  const moved = !d.more && d.chat.history_moved_at
    ? { line: ln(page, "chatHistoryMoved", { date: time(page, new Date(d.chat.history_moved_at)) }), link: link("backup", ln(page, "backupReadHistory"), "/backup", true) } : undefined;
  const slow = d.slowest.map((m, i) => {
    const stamps = [m.received, m.acked, m.started, m.answered, m.delivered];
    const oneDay = stamps.every((x) => x === null || dayOf(page, new Date(x)) === dayOf(page, new Date(m.received)));
    const at = (x: Date | null) => x ? (oneDay ? clockOf(page, new Date(x)) : time(page, new Date(x))) : ln(page, "notRecorded");
    const times = { received: at(m.received), acked: at(m.acked), started: at(m.started), answered: at(m.answered), delivered: at(m.delivered) };
    const secs = Math.round((new Date(m.answered).getTime() - new Date(m.received).getTime()) / 1000);
    const iso = (x: Date | null) => x === null ? null : new Date(x).toISOString();
    return {
      id: `slow:${i}`, took: secs < 120 ? ln(page, "chatViewTookSeconds", { n: secs }) : ln(page, "chatViewTookMinutes", { n: Math.round(secs / 60) }), text: talk(page, m.text, d),
      times: oneDay ? ln(page, "chatSlowTimesDay", { day: dayOf(page, new Date(m.received)), ...times }) : ln(page, "chatSlowTimes", times),
      said: m.said.map((x) => talk(page, x.text, d)), ...(m.said.length ? {} : { nothing: ln(page, "chatSlowNothingSaid") }),
      message: m.id, at: iso(m.received)!, tookSeconds: secs,
      stamps: { came: iso(m.received)!, pickedUp: iso(m.acked), started: iso(m.started), answered: iso(m.answered)!, sent: iso(m.delivered) },
      meanwhile: m.said.map((x) => ({ at: x.at.toISOString(), text: talk(page, x.text, d) })),
    };
  });
  return {
    history: { title: ln(page, "chatHistoryHeading"), ...(d.history.length ? {} : { empty: ln(page, "chatsNoMessages") }), messages,
      ...(d.more ? { older: String(d.history.at(-1)!.id) } : {}), newest: !d.before, ...(moved ? { moved } : {}) },
    slowest: { title: ln(page, "chatSlowHeading"), ...(slow.length ? {} : { empty: ln(page, "notRecorded") }), items: slow },
  };
}

export interface ChatInput {
  page: Page; home: Home; programs: Machine; agents: Agents; settings: Settings; data: ChatPageData;
  notice?: string; downloads?: Download[];
  /** The chat's person's tools with a sign-in or a key, each as its row on the Board decides it (LG38). */
  tools: ToolRow[];
  /** Grafana, while it answers: each cost links to its spending (GF09). */
  grafana?: GrafanaAt | null;
}

export function chatView(i: ChatInput): ChatView {
  const { page, data: d } = i;
  const c = d.chat;
  const stays = i.notice !== undefined && CHAT_REFUSALS.some((k) => saysLine(i.notice!, k));
  const agent = agentOf(page, d, i.settings);
  const lists = startsWith(i.home, i.programs, i.agents, c);
  const setup = setupOf(page, i.agents, d, lists, spendingOf(page, d, i.settings, i.grafana));
  const tools = i.tools.length ? link("tools", ln(page, "toolsHeading"), `/settings/people/${c.person}#tools`, false) : undefined;
  const asked = d.pending ? resolveChange(i.agents, c, d.pending) : null;
  const rename = renameOf(page, d);
  return {
    type: "chat", path: `/chats/${c.id}`, title: c.name, zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    ...(i.notice !== undefined ? { notice: noticeOf(i.notice, stays) } : {}),
    chat: Number(c.id), name: c.name, crumb: link("chats", ln(page, "navChats"), "/chats", false),
    state: stateOf(page, d), ...headOf(page, d), needs: needsOf(page, d),
    ...(agent ? { agent } : {}),
    progress: progressOf(page, d, i.settings),
    ...(rename ? { rename } : {}),
    setup, toolbar: toolbarOf(page, d), overview: overviewOf(page, setup, agentFact(page, d), lists, i.tools, Number(c.person)),
    ...(asked && !("refused" in asked) ? { pending: ln(page, "chatChangePending", { parts: asked.parts }) } : {}),
    change: changeOf(page, i.agents, d),
    harvest: harvestOf(page, i.settings, d),
    ...(tools ? { tools } : {}),
    ...(i.downloads?.length ? { downloads: i.downloads.map((x, n) => ({ id: `download:${n}`, title: ln(page, "stillDownloading", {
      kind: ln(page, KIND_NAMES[x.kind]), time: time(page, new Date(x.received_at)), tries: x.tries, cause: x.cause ?? ln(page, "causeUnknown") }), controls: [] })) } : {}),
    ...historyOf(page, d),
  };
}
